"""Show's crop contract, between the API and L2's reader (WF-117 c12970, product ruling 10-21).

Both sides import this module, so the rules live once: the API refuses a box over
:data:`MAX_BOX_SHARE` before it asks, and the reader refuses it again before it cuts. Every
value in a :class:`CropRequest` is read from the fact's rows on the server, never from the
request. Standard library only: the reader loads this without the API's database or web code.

The request names the document VERSION, never a sha256 (L3 c12972): storage is content
addressed, so one sha256 can be another document's file too. The reader resolves the page with
L3's ``current_page_reading(conn, version_id, page_no)`` under the session's firm scope, and
fetches the original through the version row.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Protocol

# A SIN's box is under 1% of a letter page; a tenth leaves room for large print or a phone
# photo of a form, and is still never a page (PM belt c: "pick and state the number").
MAX_BOX_SHARE = Decimal("0.10")

CROP_PAD_PT = 6.0  # the reader's pad on every side (pipeline.reader.crop; a test keeps them equal)

Box = tuple[Decimal, Decimal, Decimal, Decimal]  # x0, y0, x1, y1: 0-1 of the page, top left


def too_big(box: Box) -> bool:
    """Over a tenth of the page: Show is one field, never a page (open the original instead)."""
    x0, y0, x1, y1 = box
    return (x1 - x0) * (y1 - y0) > MAX_BOX_SHARE


def crop_area(box: Box, width_pt: float, height_pt: float) -> tuple[float, float, float, float]:
    """The rectangle of the displayed page a crop of ``box`` shows: the box plus the reader's pad,
    kept on the page. The screen lays a pressed box's picture exactly here."""
    x0, y0, x1, y1 = (float(c) for c in box)
    dx, dy = CROP_PAD_PT / float(width_pt), CROP_PAD_PT / float(height_pt)
    return max(0.0, x0 - dx), max(0.0, y0 - dy), min(1.0, x1 + dx), min(1.0, y1 + dy)


@dataclass(frozen=True)
class CropRequest:
    """What the reader cuts: a fact's one evidence anchor, or a pressed black box on a page, and
    its version's file. ``fact_id`` is None for a press; the reader never reads it."""

    firm_id: uuid.UUID
    fact_id: uuid.UUID | None
    document_version_id: uuid.UUID  # the file and the page's reading come through this row
    page_no: int
    box: Box
    word_ids: tuple[str, ...]  # the anchor's words, so the reader cuts exactly that field


class CropUnavailable(RuntimeError):
    """The reader gave no crop (not running, timed out, failed). Messages carry ids only."""


class CropRefused(RuntimeError):
    """The reader won't cut this field: a page turned and unread (a misread SIN there isn't
    boxed, L3 c12972), or a box over the size rule. The API answers 422 needs_view_original."""


class Cropper(Protocol):
    def crop(self, request: CropRequest) -> bytes:
        """The PNG of that box, padded, with every other masked box burned in (L2's side)."""
        ...


# How long the API waits for the reader, and the reader's own deadline under it, from ONE
# number (CR-1 on c13014): the reader gives up first, so the API never sends a request the
# reader is still working on. Copy reads the box twice; L2 measures it in the turn.
CROP_TIMEOUT_S = 5.0  # product ruling c12869
COPY_TIMEOUT_S = 10.0
DEADLINE_MARGIN_S = 1.0


def reader_deadline(timeout_s: float) -> float:
    """The reader's deadline for a request the API waits ``timeout_s`` for."""
    return timeout_s - DEADLINE_MARGIN_S


# The kinds Copy answers (c13014). Any other covered field is typed from the picture.
COPYABLE = frozenset({"sin", "account_number", "policy_number"})


@dataclass(frozen=True)
class CopyRequest:
    """What the reader reads: Show's box, and what the fact row says the number is. Every
    value comes from the fact's rows on the server, never from the request (belt a)."""

    crop: CropRequest
    kind: str  # one of COPYABLE
    identifier_hash: str  # the fact's value_hash as hex, as the stored words' mask carries it
    last: str  # the fact's stored last digits (a SIN's 3, an account's up to 4)


class CopyRefused(RuntimeError):
    """The reader can't vouch for the text: the two reads disagree, or don't match the hash
    or the last digits, or a SIN fails Luhn. The API answers 422 copy_refused."""


class Copier(Protocol):
    def copy(self, request: CopyRequest) -> str:
        """The box's text, read twice from the original, checked, once (L2's side). Raises
        CopyRefused, CropRefused (the crop's own refusals) or CropUnavailable."""
        ...
