"""Structure checks on an uploaded file, run in the WORKER only (WF-44, product ruling WF-30 Q3).

The API process checks bytes only (``wealflow.intake.validate``). Parsing a hostile
PDF or image is attack surface, so it happens here, in the worker's ``validate`` run:
- PDFs must parse, be unencrypted, have 1..max pages and no active content
  (scripts, automatic actions, embedded files, XFA);
- images must be the sniffed format and fully decode within the pixel limit.

A failure is a machine code plus the next step a person can take. L3 stores the code
on the run (``error_code``); the screen picks its words from the code. No message
text is produced here, so nothing from the file can reach a log or an answer.
"""

from __future__ import annotations

import io
import warnings
from dataclasses import dataclass
from typing import Any

from PIL import Image
from pypdf import PasswordType, PdfReader
from pypdf.errors import PdfReadError, PyPdfError
from pypdf.generic import (
    ArrayObject,
    ByteStringObject,
    DictionaryObject,
    IndirectObject,
    NameObject,
    TextStringObject,
)

from wealflow.intake.validate import (
    Kind,
    Limits,
    NextAction,
    Reason,
    image_too_large,
    page_too_large,
)

# PDF names that start code, actions or embedded content: the usual malware carriers.
ACTIVE_KEYS = frozenset(
    {
        "/JS",
        "/JavaScript",
        "/AA",
        "/Launch",
        "/EmbeddedFile",
        "/EmbeddedFiles",
        "/XFA",
        "/RichMedia",
    }
)
ACTIVE_NAMES = frozenset(
    {
        "/JavaScript",
        "/Launch",
        "/EmbeddedFile",
        "/RichMedia",
        "/FileAttachment",
        "/ImportData",
        "/SubmitForm",
        "/GoToE",
        "/GoToR",
        "/Rendition",
        "/Movie",
        "/Sound",
    }
)
MAX_PDF_OBJECTS = 200_000
# Pillow's names for a sniffed kind. Phones save HDR and depth photos as MPO: a JPEG
# whose first frame is the photo and the rest are gain or depth maps (CR-1 B1 on #39).
PIL_FORMATS = {Kind.JPEG: frozenset({"jpeg", "mpo"}), Kind.PNG: frozenset({"png"})}


@dataclass(frozen=True)
class Checked:
    page_count: int
    # Opened with an empty user password: an owner password only restricts printing or
    # copying (common on statements). The stored original stays exactly as uploaded;
    # readers decrypt in memory (product ruling on #39 N2).
    pdf_permissions_only: bool = False


@dataclass(frozen=True)
class StructureFailure:
    reason: Reason
    next_action: NextAction


StructureResult = Checked | StructureFailure


def _walk_pdf(reader: PdfReader) -> bool:
    """True if any active-content marker is reachable from the trailer."""
    seen: set[tuple[int, int]] = set()
    stack: list[Any] = [reader.trailer]
    visited = 0
    while stack:
        node = stack.pop()
        if isinstance(node, IndirectObject):
            ref = (node.idnum, node.generation)
            if ref in seen:
                continue
            seen.add(ref)
            node = node.get_object()
        visited += 1
        if visited > MAX_PDF_OBJECTS:
            return True  # too many objects to prove clean: treat as active
        if isinstance(node, DictionaryObject):
            for key, value in node.items():
                if key in ACTIVE_KEYS:
                    return True
                if key == "/OpenAction" and not _harmless_open_action(value):
                    return True
                if key == "/Encrypt":
                    continue
                stack.append(value)
        elif isinstance(node, ArrayObject):
            stack.extend(node)
        elif isinstance(node, NameObject) and node in ACTIVE_NAMES:
            return True
    return False


def _harmless_open_action(value: Any) -> bool:
    """An /OpenAction that only says where to open (a destination, or a /GoTo action) is
    common in exported PDFs. Any other action type is active (CR-1 N3 on #39). The
    walk still visits the value, so a chained /Next action is checked too."""
    if isinstance(value, IndirectObject):
        value = value.get_object()
    if isinstance(value, ArrayObject | NameObject | TextStringObject | ByteStringObject):
        return True
    return isinstance(value, DictionaryObject) and value.get("/S") == "/GoTo"


def _pdf_failure(reason: Reason) -> StructureFailure:
    return StructureFailure(reason, NextAction.UPLOAD_NEW_COPY)


def _too_large(page: Any, limits: Limits) -> bool:
    """The larger of the MediaBox and the CropBox, times UserUnit (WF-160): never rendered. A page
    turned a quarter (/Rotate 90 or 270) is drawn on its side, as the reader renders it (CR-1)."""
    boxes = (page.mediabox, page.cropbox)
    width = max(abs(float(b.width)) for b in boxes)
    height = max(abs(float(b.height)) for b in boxes)
    if int(page.rotation) % 180 == 90:
        width, height = height, width
    return page_too_large(width, height, float(page.user_unit), limits)


def _check_pdf(data: bytes, limits: Limits) -> StructureResult:
    try:
        reader = PdfReader(io.BytesIO(data), strict=False)
        permissions_only = False
        if reader.is_encrypted:
            try:
                opened = reader.decrypt("") is not PasswordType.NOT_DECRYPTED
            except NotImplementedError:  # an encryption method pypdf can't open
                opened = False
            if not opened:  # a real password is needed to read it
                return _pdf_failure(Reason.ENCRYPTED_PDF)
            permissions_only = True
        pages = len(reader.pages)
        oversize = pages <= limits.max_pdf_pages and any(
            _too_large(page, limits) for page in reader.pages
        )
        active = _walk_pdf(reader)
    except (PdfReadError, PyPdfError, ValueError, KeyError, TypeError, RecursionError):
        return _pdf_failure(Reason.CORRUPT)
    if pages < 1:
        return _pdf_failure(Reason.CORRUPT)
    if pages > limits.max_pdf_pages:
        return _pdf_failure(Reason.TOO_MANY_PAGES)
    if oversize:
        return _pdf_failure(Reason.PAGE_TOO_LARGE)
    if active:
        return _pdf_failure(Reason.ACTIVE_CONTENT)
    return Checked(page_count=pages, pdf_permissions_only=permissions_only)


def _check_image(data: bytes, kind: Kind, limits: Limits) -> StructureResult:
    corrupt = StructureFailure(Reason.CORRUPT, NextAction.UPLOAD_NEW_PHOTO)
    too_large = StructureFailure(Reason.IMAGE_TOO_LARGE, NextAction.UPLOAD_NEW_PHOTO)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                if (image.format or "").lower() not in PIL_FORMATS[kind]:
                    return corrupt
                image.seek(0)  # an MPO's first frame is the photo
                width, height = image.size
                if image_too_large(width, height, limits):  # its renders too (WF-160)
                    return too_large
                image.load()  # full decode: truncated or malformed data fails here
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        return too_large
    except (OSError, ValueError, SyntaxError):
        return corrupt
    return Checked(page_count=1)


def worker_checks(data: bytes, kind: Kind, limits: Limits) -> StructureResult:
    """Check the structure of bytes that already passed ``api_checks`` as ``kind``."""
    if kind is Kind.PDF:
        return _check_pdf(data, limits)
    return _check_image(data, kind, limits)
