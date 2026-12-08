"""Copy: one identifier as text, read twice from the original and checked (WF-117 c13036).

Copy is checked, not trusted (c12870). The reader puts a number on someone's clipboard only
when ALL of these hold, refusing at the first that fails:

1. the crop's own checks (the page by version, not turned, every cited word current and in the
   box, the size rule) — in the server, before anything is read;
2. the anchor is one number: every cited word is masked, in ONE mask group, whose kind and
   hash are the fact's (CR-1 N2 on #147); a kind Copy doesn't answer (a bare business-number
   root) is refused; a cited word stored `hidden` is refused (CR-1 B1: never type what the
   picture doesn't show);
3. two independent reads of each cited word's OWN box (CR-1 note 2), one of them always from
   the pixels (CR-1 B1): on a text-layer page the text layer and OCR of the rendered word; on
   a scanned page OCR at two settings. A font whose ToUnicode map turns a printed 7 into "1"
   fools every text parser alike, never the picture;
4. both reads give the same value through masking's own functions: a SIN is exactly 9 digits
   that pass Luhn (so a partial or checksum-failed SIN is never copied), an account or policy
   number is letters and digits only, 5 characters or more (product ruling 2026-10-21);
5. the value's tail is the stored one and its keyed hash is the fact's, compared in constant
   time. The key is derived in the PARENT: the child that parses the upload gets the file and
   the word boxes and returns reads only (CR-1 note 3).
Then the NORMALISED value, exactly what was hashed, goes back once (CR-1 note 1). Nothing here
logs, writes or keeps it.
"""

from __future__ import annotations

import hmac
import io
import re
from collections.abc import Sequence
from typing import Any, Protocol

import numpy as np
from PIL import Image

from wealflow.crop import COPYABLE
from wealflow.intake.validate import RENDER_WIDTHS
from wealflow.pipeline import reading
from wealflow.pipeline.masking import (
    GLUED_RUN,
    LABEL_HEAD,
    Word,
    _digits,
    _fold,
    identifier_hash,
    luhn_ok,
    mask_tail,
)
from wealflow.pipeline.reader.crop import burn_others

WORD_PAD = 0.15  # of the word's height, on every side: the word, not its neighbours
OCR_HEIGHT_PX = 48  # RapidOCR's recognition input height: smaller words are scaled up to it
# A word's picture is never stretched past this width: a thin box across a page would otherwise
# grow by OCR_HEIGHT_PX / its height (WF-160, CR-1 B1 on #325). No word is this wide.
WORD_MAX_WIDTH_PX = 4 * max(RENDER_WIDTHS)
SECOND_SCALE = 1.5  # a scanned page's second read: larger, with a fixed threshold
THRESHOLD = 160
MIN_CHARS = 5  # an account or policy number under this has no stored tail: never copied


class CopyFailed(Exception):
    """A value-free reason: `copy_refused` (type it from the picture) or `anchor_not_current`."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class LineOcr(Protocol):
    def read_line(self, image: Image.Image) -> str:
        """The text of one word's image (a single line), as recognised."""
        ...


class RapidLineOcr:
    """RapidOCR's recogniser alone on one word's image: no detection, no rotation (Apache-2.0,
    the PP-OCRv6 models the reader already runs)."""

    def __init__(self) -> None:
        self._engine = reading.rapid_ocr()  # its threads capped, as the reader's

    def read_line(self, image: Image.Image) -> str:
        # every flag on every call: RapidOCR keeps the last call's settings
        res = self._engine(
            np.asarray(image.convert("RGB")),
            use_det=False,
            use_cls=False,
            use_rec=True,
            return_word_box=False,
            return_single_char_box=False,
        )
        return " ".join(str(t) for t in (getattr(res, "txts", None) or ()))


# -- 2. the anchor -------------------------------------------------------------------------------


def anchor(
    words: Sequence[Word], word_ids: Sequence[str], kind: str, value_hash: str
) -> list[Word]:
    """The cited words in reading order, or CopyFailed: one mask group of the fact's kind and
    hash, a kind Copy answers, and no word stored hidden."""
    if kind not in COPYABLE:
        raise CopyFailed("copy_refused")
    order = {str(w["id"]): n for n, w in enumerate(words)}
    if not word_ids or any(i not in order for i in word_ids):
        raise CopyFailed("anchor_not_current")
    cited = [words[order[i]] for i in sorted(set(word_ids), key=order.__getitem__)]
    masks: list[dict[str, Any]] = []
    for w in cited:
        mask = w.get("mask")
        if not isinstance(mask, dict):
            raise CopyFailed("anchor_not_current")  # an unmasked word is not this number
        masks.append(mask)
    groups = {str(m.get("group")) for m in masks}
    first = masks[0]
    if (
        len(groups) != 1
        or first.get("kind") != kind
        or not hmac.compare_digest(str(first.get("hash", "")), value_hash)
    ):
        raise CopyFailed("anchor_not_current")
    if any(w.get("hidden") for w in cited):
        raise CopyFailed("copy_refused")
    return cited


# -- 3. the two reads (in the child) -------------------------------------------------------------


def word_image(
    image: Image.Image, word: Word, *, scale: float = 1.0, binarise: bool = False
) -> Image.Image:
    """One word's own box from the page render, a little padded, at OCR height."""
    w, h = image.size
    x0, y0, x1, y1 = (float(v) for v in word["bbox"])
    pad = (y1 - y0) * h * WORD_PAD
    left, top = max(0, int(x0 * w - pad)), max(0, int(y0 * h - pad))
    right, bottom = min(w, round(x1 * w + pad)), min(h, round(y1 * h + pad))
    part = image.crop((left, top, max(left + 1, right), max(top + 1, bottom)))
    target = max(OCR_HEIGHT_PX, round(part.height * scale))
    if part.height != target:
        ratio = min(target / part.height, WORD_MAX_WIDTH_PX / part.width)
        size = (max(1, round(part.width * ratio)), max(1, round(part.height * ratio)))
        part = part.resize(size, Image.Resampling.LANCZOS)
    if binarise:
        part = part.convert("L").point(lambda v: 255 if v > THRESHOLD else 0).convert("RGB")
    return part


def text_layer_reads(data: bytes, page_no: int, cited: Sequence[Word]) -> list[str]:
    """Each cited word's characters from the PDF text layer: every glyph whose centre lies in
    the word's box, left to right. Upright pages only (the server refuses a rotated one)."""
    import pdfplumber

    with pdfplumber.open(io.BytesIO(data)) as pdf:
        page = pdf.pages[page_no - 1]
        width, height = float(page.width), float(page.height)
        chars = list(page.chars)
    out = []
    for word in cited:
        x0, y0, x1, y1 = (float(v) for v in word["bbox"])
        inside = [
            c
            for c in chars
            if x0 * width <= (float(c["x0"]) + float(c["x1"])) / 2 <= x1 * width
            and y0 * height <= (float(c["top"]) + float(c["bottom"])) / 2 <= y1 * height
        ]
        out.append("".join(str(c["text"]) for c in sorted(inside, key=lambda c: float(c["x0"]))))
    return out


def reads(
    data: bytes,
    media_type: str,
    page_no: int,
    words: Sequence[Word],
    cited: Sequence[Word],
    source: str,
    ocr: LineOcr,
) -> tuple[list[str], list[str]]:
    """The two independent reads of every cited word. No key, no hash: reads only."""
    image = reading.page_image(data, media_type, page_no, words=words).convert("RGB")
    burn_others(image, words, [str(w["id"]) for w in cited])  # the pixels Show displays
    seen = [ocr.read_line(word_image(image, w)) for w in cited]
    if source == "pdf_text":
        return text_layer_reads(reading.page_pdf(data, page_no, words), page_no, cited), seen
    second = [ocr.read_line(word_image(image, w, scale=SECOND_SCALE, binarise=True)) for w in cited]
    return seen, second


# -- 4 and 5. the value and the match (in the parent) ---------------------------------------------


def sin_value(texts: Sequence[str]) -> str | None:
    """The 9 digits of a SIN read word by word, through masking's own rules: a glued label
    ("SIN:046", "NAS046454286") stripped by LABEL_HEAD, a run glued to a word ("046454286Exp")
    found by GLUED_RUN, look-alikes mapped by _digits. None unless 9 digits that pass Luhn."""
    parts = [t.strip() for t in texts]
    if not parts:
        return None
    head = LABEL_HEAD.match(_fold(parts[0]))
    if head:
        parts[0] = head.group(1)
    digits = ""
    for part in parts:
        d = _digits(part)
        if not d and len(parts) == 1:
            glued = GLUED_RUN.search(part)
            d = glued.group(1) if glued else ""
        if not d:
            return None
        digits += d
    return digits if len(digits) == 9 and luhn_ok(digits) else None


def account_value(texts: Sequence[str]) -> str | None:
    """Letters and digits only, upper case: exactly what masking hashes. None under 5."""
    value = re.sub(r"[^0-9A-Za-z]", "", "".join(texts)).upper()
    return value if len(value) >= MIN_CHARS else None


def value_of(kind: str, texts: Sequence[str]) -> str | None:
    return sin_value(texts) if kind == "sin" else account_value(texts)


def tail_of(kind: str, value: str) -> str:
    """The last characters a copy is checked against: a SIN's last 3, in memory only (a SIN keeps
    no digit since R1-A, so the API's Copy is gone and no SIN copy is ever asked; this op goes
    with R1-B), else masking's own display rule."""
    return value[-3:] if kind == "sin" else mask_tail(value)[4:]


def verify(
    kind: str,
    first: Sequence[str],
    second: Sequence[str],
    value_hash: str,
    last: str,
    key: bytes,
) -> str:
    """The normalised value both reads agree on, matching the stored tail and hash."""
    a, b = value_of(kind, first), value_of(kind, second)
    if a is None or b is None or not hmac.compare_digest(a, b):
        raise CopyFailed("copy_refused")
    if not last or not hmac.compare_digest(tail_of(kind, a), last):
        raise CopyFailed("copy_refused")
    if not hmac.compare_digest(identifier_hash(key, kind, a), value_hash):
        raise CopyFailed("copy_refused")
    return a
