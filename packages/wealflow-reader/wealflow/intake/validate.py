"""Upload checks done in the API process: bytes only (WF-44, product ruling WF-30 Q3).

The API never parses a file's structure: PDF and image parsers are attack surface,
so they run only in the worker (``wealflow.intake.structure``). Here, cheapest first,
trusting nothing the client says:
1. size (the caller stops reading at the limit; see ``read_limited``),
2. empty,
3. type sniffed from the magic bytes, which must agree with the client's type and
   extension,
4. sha256 for the per-firm duplicate check.
A failure here is answered at once and creates no document. Structural failures
(encrypted, corrupt, too many pages, active content, pixel bombs) are found later by
the worker and end as a failed document with a next action.

This module must not import a parser (PIL, pypdf, pypdfium2); a guard test checks it.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import math
import re
import unicodedata
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from enum import StrEnum

from wealflow.pipeline.masking import _is_real_date, fold_number_chars, mask_tail


class Kind(StrEnum):
    PDF = "pdf"
    JPEG = "jpeg"
    PNG = "png"


MIME = {Kind.PDF: "application/pdf", Kind.JPEG: "image/jpeg", Kind.PNG: "image/png"}
EXTENSIONS = {"pdf": Kind.PDF, "jpg": Kind.JPEG, "jpeg": Kind.JPEG, "png": Kind.PNG}
CLIENT_TYPES = {
    "application/pdf": Kind.PDF,
    "image/jpeg": Kind.JPEG,
    "image/jpg": Kind.JPEG,
    "image/pjpeg": Kind.JPEG,
    "image/png": Kind.PNG,
}
# Browsers sometimes send these for any file; they claim nothing.
NO_CLAIM_TYPES = {"", "application/octet-stream", "binary/octet-stream"}


class Reason(StrEnum):
    # Answered by the API at upload time.
    EMPTY = "empty"
    TOO_LARGE = "too_large"
    UNSUPPORTED_TYPE = "unsupported_type"
    TYPE_MISMATCH = "type_mismatch"
    # Found by the worker's structure checks (a failed document, not an upload error).
    CORRUPT = "corrupt"
    ENCRYPTED_PDF = "encrypted_pdf"
    ACTIVE_CONTENT = "active_content"
    TOO_MANY_PAGES = "too_many_pages"
    IMAGE_TOO_LARGE = "image_too_large"
    PAGE_TOO_LARGE = "page_too_large"  # a PDF page that would render past the pixel cap
    SCANNER_REJECTED = "scanner_rejected"


class NextAction(StrEnum):
    """What a person can do about a file the worker refused (parser-free, so the API can
    word a failure without loading a parser)."""

    UPLOAD_NEW_COPY = "upload_new_copy"  # a PDF: save or print a clean copy
    UPLOAD_NEW_PHOTO = "upload_new_photo"  # an image: scan or photograph it again
    RETRY = "retry"  # nothing wrong with the file: read it again (WF-58)


@dataclass(frozen=True)
class Limits:
    max_file_bytes: int = 50 * 1024 * 1024
    max_files: int = 10
    max_pdf_pages: int = 300
    max_image_pixels: int = 50_000_000


# The worker renders a PDF page at this resolution (pipeline/reading.py's OCR_DPI imports it).
RENDER_DPI = 200
# Every page and photo is stored at these widths (pipeline/reading.py imports them), each render
# within page_renders' CHECK (migration 0005: width 16-10000, height 16-20000; a test pins it).
RENDER_WIDTHS = (800, 1200, 1600)
RENDER_HEIGHT_MIN, RENDER_HEIGHT_MAX = 16, 20000


def render_height(width_px: int, height_px: int, width: int) -> int:
    """A picture's height once resized to `width`, keeping its shape (reading._scaled uses it)."""
    return max(1, round(height_px * width / width_px))


def image_too_large(width_px: float, height_px: float, limits: Limits) -> bool:
    """Would this picture (a photo, or a page rendered at RENDER_DPI) or one of its stored renders
    pass the caps? WF-160 (CR-2 B4, CR-1 B1 on #325): the picture past the image pixel cap; its
    widest render taller than the CHECK allows or past the pixel cap (a 3 x 40000 px strip asks
    for 1600 x 21 M); its narrowest render shorter than the CHECK allows. So a picture is at
    most 12.5 times taller than it is wide, and 50 times wider than it is tall. Intake and the
    reader both use this one rule, before anything is drawn or resized."""
    if not (math.isfinite(width_px) and math.isfinite(height_px)):
        return True
    w, h = math.ceil(abs(width_px)), math.ceil(abs(height_px))
    if w < 1 or h < 1 or w * h > limits.max_image_pixels:
        return True
    tallest = render_height(w, h, max(RENDER_WIDTHS))
    return (
        tallest > RENDER_HEIGHT_MAX
        or max(RENDER_WIDTHS) * tallest > limits.max_image_pixels
        or render_height(w, h, min(RENDER_WIDTHS)) < RENDER_HEIGHT_MIN
    )


def page_too_large(width_pt: float, height_pt: float, user_unit: float, limits: Limits) -> bool:
    """image_too_large for a PDF page: both axes in points times UserUnit at RENDER_DPI (a
    14400 pt page is a 40000 px square). Intake refuses on pypdf's boxes and the reader
    re-checks before it renders. A UserUnit that isn't positive is too large (the spec's; 0
    would scale any page to nothing, L1 on WF-160)."""
    if not (math.isfinite(user_unit) and user_unit > 0):
        return True
    scale = user_unit * RENDER_DPI / 72
    return image_too_large(width_pt * scale, height_pt * scale, limits)


@dataclass(frozen=True)
class Received:
    """Passed the byte checks; the worker still checks the structure."""

    kind: Kind
    mime_type: str
    sha256: bytes
    byte_size: int
    filename: str


@dataclass(frozen=True)
class Rejected:
    reason: Reason
    message: str
    filename: str


Result = Received | Rejected


def _mb(n: int) -> str:
    return f"{n / (1024 * 1024):.0f} MB" if n >= 1024 * 1024 else f"{n} bytes"


def clean_filename(name: str | None) -> str:
    """For display only: never used as a path."""
    text = unicodedata.normalize("NFC", name or "")
    text = text.replace("\\", "/").rsplit("/", 1)[-1]
    text = "".join(ch for ch in text if unicodedata.category(ch) not in {"Cc", "Cf", "Zl", "Zp"})
    text = " ".join(text.split()).strip(" .")
    if not text:
        return "upload"
    if len(text) > 255:
        stem, dot, ext = text.rpartition(".")
        text = (stem[: 254 - len(ext)] + dot + ext) if dot and len(ext) <= 10 else text[:255]
    return text


# A run of letter-and-digit chunks, each holding a digit, joined by any characters that are
# neither (a space, "-", ".", ",", "+", "(", ")", "~", " -- ", ...): "1234-5678-90", "1234,5678",
# "(1234)5678", "AB12C345678". A chunk of letters alone ("RRSP", "pdf") ends a run, so the
# words and the extension around a number stay as they are (CR-1 on the WF-44 plan).
_NUMBER_RUN = re.compile(r"[^\W_]*\d[^\W_]*(?:[\W_]+[^\W_]*\d[^\W_]*)*")
_MIN_DIGITS = 6  # the same threshold as Ask's question masking (P1), product ruling on WF-44 (b)


def _a_date(run: str) -> bool:
    """A real calendar date stays readable (product ruling (a)): YYYY-MM-DD, DD-MM-YYYY or
    MM-DD-YYYY with a separator (masking's own date check), or YYYYMMDD alone, 1900-2099."""
    if _is_real_date(re.sub(r"[\W_]+", "-", run)):
        return True
    if len(run) == 8 and run.isdigit() and 1900 <= int(run[:4]) <= 2099:
        try:
            dt.date(int(run[:4]), int(run[4:6]), int(run[6:]))
            return True
        except ValueError:
            return False
    return False


# The digits of a run on their own, with the joiners between them: "123456" in
# "JohnSmith123456", "123-456" in "Ref123-456x".
_DIGIT_RUN = re.compile(r"\d+(?:[\W_]+\d+)*")


def _numbers(run: str) -> bool:
    """A run of at least 6 digits that isn't a real date."""
    return sum(c.isdigit() for c in run) >= _MIN_DIGITS and not _a_date(run)


def mask_numbers_in_name(name: str) -> str:
    """WF-44/47: an account or policy number in an upload's file name is masked before it is
    stored, shown or searched; the original never reaches the database. The name is read
    through masking.fold_number_chars (a fullwidth or Arabic-Indic digit is a digit; one
    character for one, so positions still match). A run whose 6 or more digits are most of
    its letters and digits (masking's _digits rule, e.g. "AB12C345678") is masked whole; in
    any other run, 6 or more digits in a row are masked on their own and the letters stay
    ("JohnSmith123456" -> "JohnSmith****456", product ruling on CR-1's N1 on #228). Both use the
    shared short-number form (``mask_tail``). A real date is left alone. A SIN is refused
    before this (the route's has_unmasked_sin check), never masked here."""
    folded = fold_number_chars(name)
    spans: list[tuple[int, int, str]] = []  # (start, end, replacement) in folded positions
    for m in _NUMBER_RUN.finditer(folded):
        run = m.group(0)
        core = [c for c in run if c.isalnum()]
        digits = sum(c.isdigit() for c in core)
        if digits < _MIN_DIGITS:
            continue
        if digits * 2 > len(core) and not _a_date(run):
            spans.append((m.start(), m.end(), mask_tail(run)))
            continue
        for d in _DIGIT_RUN.finditer(run):  # letters glued to it: mask the digits only
            if _numbers(d.group(0)):
                spans.append((m.start() + d.start(), m.start() + d.end(), mask_tail(d.group(0))))
    out, last = [], 0
    for start, end, masked in spans:
        out += [name[last:start], masked]
        last = end
    return "".join([*out, name[last:]])


def sniff(data: bytes) -> Kind | None:
    if data.startswith(b"%PDF-"):
        return Kind.PDF
    if data.startswith(b"\xff\xd8\xff"):
        return Kind.JPEG
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return Kind.PNG
    return None


def _claimed(filename: str, content_type: str | None) -> tuple[Kind | None, Kind | None, bool]:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    by_ext = EXTENSIONS.get(ext)
    ctype = (content_type or "").split(";", 1)[0].strip().lower()
    by_type = CLIENT_TYPES.get(ctype)
    unknown_type = ctype not in NO_CLAIM_TYPES and by_type is None
    return by_ext, by_type, unknown_type


def api_checks(
    data: bytes,
    client_filename: str | None,
    client_content_type: str | None,
    limits: Limits,
    *,
    truncated: bool = False,
) -> Result:
    """Check one uploaded file's bytes. ``truncated`` = the reader stopped at the limit."""
    filename = clean_filename(client_filename)
    if truncated or len(data) > limits.max_file_bytes:
        return Rejected(
            Reason.TOO_LARGE,
            f"This file is larger than the {_mb(limits.max_file_bytes)} limit.",
            filename,
        )
    if not data:
        return Rejected(Reason.EMPTY, "This file is empty.", filename)
    kind = sniff(data)
    if kind is None:
        return Rejected(
            Reason.UNSUPPORTED_TYPE, "Only PDF, JPEG and PNG files can be uploaded.", filename
        )
    by_ext, by_type, unknown_type = _claimed(filename, client_content_type)
    if unknown_type or (by_type and by_type != kind) or (by_ext and by_ext != kind) or not by_ext:
        ext = "jpg" if kind is Kind.JPEG else kind.value
        return Rejected(
            Reason.TYPE_MISMATCH,
            f"This file's name or type does not match its contents (it is a "
            f"{kind.value.upper()} file). Rename it with a .{ext} extension.",
            filename,
        )
    return Received(kind, MIME[kind], hashlib.sha256(data).digest(), len(data), filename)


async def read_limited(
    read: Callable[[int], Awaitable[bytes]], limit: int, chunk: int = 1024 * 1024
) -> tuple[bytes, bool]:
    """Read at most ``limit`` bytes; the flag says the source had more (never buffered)."""
    parts: list[bytes] = []
    total = 0
    while True:
        block = await read(chunk)
        if not block:
            return b"".join(parts), False
        total += len(block)
        if total > limit:
            return b"".join(parts), True
        parts.append(block)
