"""Show's picture: one fact's box cut from the page as printed (WF-117, product rulings 10-21 00:16
and 00:4x on c12970). Pure: bytes and stored words in, PNG bytes out, all in memory.

Only redacted renders are stored, so the page is rendered again from the original, at the
reading resolution and orientation the stored word boxes use (`reading.page_image`). Then:

- the crop is the fact's box plus CROP_PAD_PT on every side;
- every OTHER boxed word (masked, or a turned number stored starred: `reading.boxed`) whose
  padded polygon reaches the crop is burned in black, the same polygon a redacted render fills;
- the fact's own words are exactly its cited `word_ids` (never "whatever lies in the box"), so a
  wrong or oversized box cannot show a second identifier: those stay burned in;
- a box over the API's size rule is refused, never clipped: `wealflow.crop.too_big` itself
  (MAX_BOX_SHARE, on the unpadded box), the same object the API checks before it asks.
"""

from __future__ import annotations

import io
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from decimal import Decimal

from PIL import Image, ImageDraw

from wealflow.crop import too_big
from wealflow.pipeline import reading
from wealflow.pipeline.masking import Word

__all__ = [
    "CROP_PAD_PT",
    "Box",
    "CropRefused",
    "burn_others",
    "check",
    "crop_png",
    "padded",
    "too_big",
]

CROP_PAD_PT = 6.0  # about half a line of body text, on every side


class CropRefused(Exception):
    """A value-free reason code: `bad_request`, `anchor_not_current` (a cited word is not in the
    page's current reading, or not in the box: the fact's anchor is stale, PM) or
    `crop_too_large`."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Box:
    """A fact's box, normalised to the displayed page (0-1, top-down), as stored words are."""

    x0: float
    y0: float
    x1: float
    y1: float

    @classmethod
    def parse(cls, values: Sequence[float]) -> Box:
        if len(values) != 4:
            raise CropRefused("bad_request")
        x0, y0, x1, y1 = (float(v) for v in values)
        if not (0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1):
            raise CropRefused("bad_request")
        return cls(x0, y0, x1, y1)

    def overlaps(self, other: Sequence[float]) -> bool:
        x0, y0, x1, y1 = (float(v) for v in other)
        return x0 < self.x1 and self.x0 < x1 and y0 < self.y1 and self.y0 < y1


def padded(box: Box, width_pt: float, height_pt: float) -> Box:
    """The box grown by CROP_PAD_PT on every side, kept on the page."""
    dx, dy = CROP_PAD_PT / width_pt, CROP_PAD_PT / height_pt
    return Box(
        max(0.0, box.x0 - dx), max(0.0, box.y0 - dy), min(1.0, box.x1 + dx), min(1.0, box.y1 + dy)
    )


def check(
    box: Box,
    word_ids: Collection[str],
    words: Sequence[Word],
    width_pt: float,
    height_pt: float,
) -> Box:
    """The padded crop, or CropRefused: its own words must exist on this page and each must lie
    in the box, and the box must pass the API's size rule (`too_big`)."""
    by_id = {str(w["id"]): w for w in words}
    if not word_ids or any(i not in by_id or not box.overlaps(by_id[i]["bbox"]) for i in word_ids):
        raise CropRefused("anchor_not_current")
    if too_big(
        (Decimal(str(box.x0)), Decimal(str(box.y0)), Decimal(str(box.x1)), Decimal(str(box.y1)))
    ):
        raise CropRefused("crop_too_large")
    return padded(box, width_pt, height_pt)


def crop_png(
    data: bytes,
    media_type: str,
    page_no: int,
    words: Sequence[Word],
    box: Box,
    word_ids: Collection[str],
    page_size_pt: tuple[float, float],
) -> bytes:
    """The fact's box as printed, every other boxed word in it burned in, as PNG bytes."""
    crop = check(box, word_ids, words, *page_size_pt)
    image = reading.page_image(data, media_type, page_no, words=words).convert("RGB")
    w, h = image.size
    left, top = int(crop.x0 * w), int(crop.y0 * h)
    right, bottom = max(left + 1, round(crop.x1 * w)), max(top + 1, round(crop.y1 * h))
    burn_others(image, words, word_ids, (left, top, right, bottom))
    out = io.BytesIO()
    image.crop((left, top, right, bottom)).save(out, format="PNG")
    return out.getvalue()


def burn_others(
    image: Image.Image,
    words: Sequence[Word],
    own: Collection[str],
    area: tuple[int, int, int, int] | None = None,
) -> Image.Image:
    """Burn in black every boxed word that is not one of `own` (and reaches `area`, in pixels,
    when one is given): the same polygon a redacted render fills. In place; returns the image.
    Show's crop and Copy's picture read share it, so Copy reads the pixels Show displays."""
    w, h = image.size
    left, top, right, bottom = area if area is not None else (0, 0, w, h)
    draw = ImageDraw.Draw(image)
    mine = {str(i) for i in own}
    for word in words:
        if str(word["id"]) in mine or not reading.boxed(word):
            continue
        poly = reading.padded_polygon(reading.word_quad(word), w, h)
        xs, ys = [p[0] for p in poly], [p[1] for p in poly]
        if min(xs) < right and left < max(xs) and min(ys) < bottom and top < max(ys):
            draw.polygon(poly, fill=(0, 0, 0))
    return image
