"""Page reading (WF-49, provisional D-11): the PDF text layer when a page has one, else RapidOCR.

`read_document()` takes the original file's bytes and returns one `PageReading` per page:
page meta, masked page words (JSON v1, plus an optional per-word `mask`), quality flags and
redacted + unredacted PNG renders. It never touches storage or the database: L3's job code
persists the result and L1's storage encrypts the files. The API never parses an untrusted
PDF; only the worker calls this.

Boxes are 0-1 fractions of the displayed page (after /Rotate), origin top-left. pdfplumber and
pypdfium2 both report rotated pages in display orientation (checked by a test). An OCR word also
keeps its `quad` (4 corner points, clockwise from top-left), because on a slanted phone photo the
axis-aligned box is not where the ink is. Redaction fills the quad padded by 15% of the line
height (CR-2 pre-read, product ruling 2026-10-19), so no digit edge survives in a "redacted" image.
"""

from __future__ import annotations

import io
import itertools
import math
import os
import re
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from typing import Any, NamedTuple, Protocol

import numpy as np
import pdfplumber
import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c
from PIL import Image, ImageDraw, ImageOps
from pypdf import PasswordType, PdfReader
from pypdf.errors import PyPdfError
from pypdf.generic import ArrayObject, BooleanObject, DictionaryObject

from wealflow.intake.validate import (
    RENDER_DPI,
    Limits,
    image_too_large,
    page_too_large,
    render_height,
)
from wealflow.intake.validate import RENDER_WIDTHS as RENDER_WIDTHS  # the stored widths
from wealflow.pipeline.masking import (
    GUARD_FLAG,
    GUARD_RULE,
    Word,
    mask_words,
    remask_words,
)

OCR_DPI = RENDER_DPI  # the one resolution intake's page-size check assumes (WF-160)
MIN_TEXT_WORDS = 5
LOW_CONF = 0.80
# A filled form field's answer sits in the file's form, not on the page: neither the text layer
# nor pdfium's render holds it (18 filled fields, 0 drawn). So a page holding one is read from a
# flattened copy (_flat_bytes), where the answer is page content like any printed word, masked and
# covered the same way. A field with no appearance of its own can't be drawn, one that draws no
# text would reach the picture with no word to cover it, and a form asking viewers to rebuild its
# appearances may hold old ones (/NeedAppearances, L1). None of those is flattened: the page is
# flagged `form_values_unread`, value-free, and a missing answer is never silent.
FORM_PARENTS = 8  # /FT and /V can sit on a parent; a longer chain is a loop
FORM_UNSEEN = 2 | 32  # /F's Hidden and NoView
# ZapfDingbats has no Unicode map here, so a tick box's mark arrives as its code: "4" is a tick.
TICKS = str.maketrans("345678", "✓✔✕✖✗✘")
# A checklist's box and its tick are often drawings, not text (Ticket 3, D6, the owner 11-07): a
# page read from its text layer keeps its small drawn shapes, each [x0, top, x1, bottom] as page
# fractions in the words' own frame. Geometry only, no text: a shape under a masked or boxed word
# is never kept. Smaller than SHAPE_PT both ways is a box or a mark, never a rule or a frame; a page
# drawing more than MAX_SHAPES of them is a drawing, not a form's boxes, and keeps none (None, as a
# scan or a page read before this: the T2 reader then reads no tick on it).
SHAPE_PT = 20.0
MAX_SHAPES = 2000
# Hidden text-layer words (PR-5b; WF-106 c12699, amended by c12788 after CR-2's B1): a word is
# visible when some pixel inside its box, shrunk on every side, differs from the median of a ring
# just outside the box by this many grey levels, in EITHER direction, in WF-49's unredacted render.
# 20 of 255 is c12695's "fill within 8% of white": a light text watermark (grey 0.9, 25 levels) is
# seen and stays visible, while white or near-white text (0.92 and lighter) is hidden.
INK_CONTRAST = 20
# One pixel is not ink (CR-2 on the 5b threshold): scanner speckle or JPEG noise under a Tr 3 word
# passes 20 levels on about 1.2% of pixels at sigma 8. A glyph inks 10-30% of its shrunk box,
# even a dash or a period, so ink needs this share of the box (and at least INK_MIN_PIXELS).
INK_MIN_SHARE = 0.04
INK_MIN_PIXELS = 3
# Rotated text (WF-119, after CR-2's B2 on #87). pdfplumber gives a rotated glyph an upright box
# that is mostly empty corners, and neighbouring letters' boxes overlap its ring, so ink cannot be
# judged there. A word turned past ROTATED_DEG is judged inside its glyphs' real OUTLINES instead
# (each glyph's rectangle under its text matrix), with the same ring and the same rule. Where the
# outline cannot be rebuilt from the character's numbers, the word still fails CLOSED (product ruling):
# stored with `hidden`, never sent to a model, and the page flagged `rotated_text_withheld`. At or
# below ROTATED_DEG a word is judged by its box, so a 0.01-degree skew changes nothing.
# A turned word holding a DIGIT stays withheld whatever its ink: pdfplumber splits steeply turned
# text into single characters on different lines, so a turned SIN reaches masking as nine lone
# digits that no identifier rule can see (measured at 35 and 60 degrees). Letters carry no number.
# For the same reason a turned word's digits are STORED as "*" unless masking caught the value,
# and such a word is boxed in the redacted render (product ruling 2026-10-20 19:31). WF-121
# rebuilds turned text along its baseline so masking can read it; this stopgap then retires.
ROTATED_DEG = 10.0
# The same holds for any word pdfplumber may hand masking OUT OF READING ORDER (WF-122, CR-2's N1
# on #126): it is turned for masking, whatever its ink. A glyph is read out of order when
# - its baseline or its up direction turns more than ROTATED_DEG from upright reading, NOT folded
#   to the nearest right angle as the ink check folds it (90, 180, 270 degrees, flipped glyphs);
# - its baseline climbs more than TILT_RISE_PT per em (em x sin(tilt), the em from its matrix).
#   pdfplumber starts a new word when a glyph's top is 3 pt from the last one's: swept from 6 to
#   144 pt and 0 to 10 degrees, a SIN first leaked at 5.43 and was last caught at 5.32 (a digit
#   is 0.56 em, so it then steps 3 pt). 2.0 holds for a glyph up to 1.5 em wide;
# - it is a one- or two-glyph piece holding a digit whose neighbour IN THE CONTENT STREAM (the
#   glyph drawn just before or after it), of the same size, continues it along x but sits more
#   than STEP_Y_PT up or down: upright glyphs on a stepped line. Stream order, not nearness: in
#   text set solid (10 pt on 9 or 10 pt leading) the glyph on the next line is near, but it is
#   never a mid-line glyph's stream neighbour (CR-2 B1 on #129); a cap at half an em would miss a
#   10 pt SIN stepped 6 or 8 pt, which main stores raw. A superscript is smaller, so a footnote
#   number is not one.
# A SIDEWAYS word (turned past SIDEWAYS_DEG) has its digits starred BEFORE masking: masking reads
# them in reverse, and at 180 degrees took "046 454 286" for a SIN "682 454 640" (a false hash).
TILT_RISE_PT = 2.0
SIDEWAYS_DEG = 45.0
# An OCR word is also sideways when its DETECTION line reads vertically (WF-168): RapidOCR returns
# every word quad with its corners sorted upright, so the quad test never fires on it, and on a
# page turned 90 degrees a short word's box is near-square ("SIN" 55 x 54 px), so one pixel decided
# the page vote and a SIN was stored. The line is judged by RapidOCR's own rule for turning a crop
# before reading it (get_rotate_crop_image: the quad's side lengths, height >= 1.5 x width), and
# only when it holds LINE_MIN_CHARS recognised characters, so a lone upright "1" in a box is not
# one. Detection runs before recognition: the recogniser's batch never moves a line.
LINE_TURN_RATIO = 1.5
LINE_MIN_CHARS = 3
STEP_X_PT = 3.0  # pdfplumber's x_tolerance: the neighbour continues the piece along x
STEP_Y_PT = 3.0  # pdfplumber's y_tolerance: farther than this, it started a new word
SAME_SIZE = 0.1  # of the piece's size
SIDEWAYS = "sideways"
TILTED = "tilted"
# The outline is rebuilt from pdfminer's upright box (the hull of the rotated rectangle), so the
# box's second side must agree with it to this many points, or the outline is not trusted.
OUTLINE_TOLERANCE_PT = 0.5
DIGIT = re.compile(r"\d")
READABLE = re.compile(r"[0-9A-Za-zÀ-ÿ]")
INK_SHRINK = 0.15  # of the box's width and height, on each side: neighbours' anti-aliasing
INK_RING_PX = (2, 4)  # the ring's inner and outer distance from the box, at OCR_DPI
MIN_VISIBLE_PT = 1.5  # a word this short (in points) is hidden whatever its ink
REDACT_PAD = 0.15  # padding around a masked word, as a fraction of its line height
MIN_PAD_PX = 2.0
IMAGE_TYPES = {"image/jpeg", "image/png"}
# (text, normalised box, confidence or None, extra word fields such as split_from and quad)
Item = tuple[str, list[float], float | None, dict[str, Any]]
Quad = list[list[float]]  # [[x, y] x 4], normalised, clockwise from top-left


class OcrLine(NamedTuple):
    """The detection line a RapidOCR word sits on (WF-168): its number on the page, whether it
    reads vertically, whether it holds LINE_MIN_CHARS characters (counted in the line vote), and
    its quad, normalised. On a line RapidOCR turned upside down to read (one of the two sideways
    turns), its word boxes are laid along the line in reading order while the ink runs the other
    way, so a word's box can sit on another word's ink (measured: 0% of its own ink at 90
    degrees). A starred number on a vertical line is therefore boxed by its whole line."""

    number: int
    vertical: bool
    counted: bool
    quad: tuple[tuple[float, float], ...] = ()


# An OCR engine returns (text, box, confidence), (text, box, confidence, quad), or, from RapidOCR,
# (text, box, confidence, quad, its detection line).
OcrWord = (
    tuple[str, list[float], float]
    | tuple[str, list[float], float, Quad]
    | tuple[str, list[float], float, Quad, OcrLine]
)
# Name prefixes that are written with an inner capital and must not be split (McDonald, LeBlanc).
NAME_PREFIXES = ("Mc", "Mac", "De", "Di", "Du", "La", "Le", "Van", "Von", "St", "O'")


_RENDERED = object()  # only this module's redacted render may make a RedactedImage


@dataclass(frozen=True)
class RedactedImage:
    """A REDACTED page render: the only kind of image a model provider accepts (WF-30 ruling)."""

    png: bytes
    page_no: int
    width: int
    token: object = field(default=None, repr=False, compare=False)

    def __post_init__(self) -> None:
        if self.token is not _RENDERED:
            raise ValueError("a RedactedImage comes only from WF-49's redacted render")


@dataclass
class PageReading:
    page_no: int
    width_pt: float
    height_pt: float
    rotation: int
    source: str  # "pdf_text" | "ocr:rapidocr"
    words: list[Word]
    flags: list[str] = field(default_factory=list)
    renders: dict[tuple[str, int], bytes] = field(
        default_factory=dict
    )  # ("redacted"|"unredacted", width)
    shapes: list[list[float]] | None = None  # small drawn shapes, a text-layer page's only

    def words_json(self) -> dict[str, Any]:
        """Page words JSON v1 (product ruling 2026-10-19), with the additive per-word `mask`, `quad`,
        `split_from`, `hidden` (PR-5b: a text-layer word with no ink of its own) and `flat` (the
        page was read with its form answers drawn in: Show, Copy and a redraw do the same)."""
        return {"v": 1, "source": self.source, "words": self.words}

    def redacted_image(self, width: int) -> RedactedImage:
        return RedactedImage(self.renders[("redacted", width)], self.page_no, width, _RENDERED)


class OcrEngine(Protocol):
    def read(self, image: Image.Image) -> Sequence[OcrWord]:
        """Words in reading order: (text, [x0, y0, x1, y1] normalised, confidence[, quad])."""
        ...


# How many threads RapidOCR's onnxruntime may use (PM, 2026-10-28): uncapped, it takes every
# core, so two pytest workers on the shared Mac ran it on every core each (an L2 measurement
# drove load1 to 56; a mac-ci worker held ~6 cores). Two by default, everywhere: the app, the
# tests, the evals. WEALFLOW_OCR_THREADS sets another count, a process knob like
# OMP_NUM_THREADS, read where the engine is built (the read job's child has no settings object).
OCR_THREADS_ENV = "WEALFLOW_OCR_THREADS"
OCR_THREADS_DEFAULT = 2
# Parses the reader runs at once (pages_helper.MAX_PARSES is this number): the cores are shared by them.
OCR_PARSES = 3
# No more than this many threads a parse, even on an idle machine. Measured: 2 to 6 threads cut a drawn
# page from 21 s to 13 s; past the cores, threads only fight each other (12 threads was slower).
OCR_THREADS_MAX = 4


def adaptive_threads(cores: int | None, load1: float | None, parses: int) -> int:
    """Threads a parse gets from the machine's load: the free cores shared between the parses at
    once, at least 1 and at most OCR_THREADS_MAX or the cores. A busy machine gets 1: more threads
    on cores that are taken only thrash. A load that can't be read gets the old default of 2."""
    if load1 is None or not math.isfinite(load1) or load1 < 0:
        return OCR_THREADS_DEFAULT
    have = max(1, cores or 1)
    share = int((have - load1) // max(1, parses))
    return max(1, min(OCR_THREADS_MAX, have, share))


def ocr_threads() -> int:
    """The intra-op threads each onnxruntime session gets: WEALFLOW_OCR_THREADS when it is a
    positive whole number (at most the cores, as RapidOCR ignores more), else tuned to the load
    now (adaptive_threads). Read where the engine is built, so each parse sees the load it runs in."""
    raw = os.environ.get(OCR_THREADS_ENV, "").strip()
    if raw.isdigit() and int(raw) >= 1:
        return min(int(raw), os.cpu_count() or 1)
    try:
        load1: float | None = os.getloadavg()[0]
    except (OSError, AttributeError):
        load1 = None
    return adaptive_threads(os.cpu_count(), load1, OCR_PARSES)


def ocr_params() -> dict[str, int]:
    """RapidOCR's thread params: one EngineConfig that its detector, its orientation classifier and
    its recogniser each copy into their own session (inter-op 1)."""
    return {
        "EngineConfig.onnxruntime.intra_op_num_threads": ocr_threads(),
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
    }


def rapid_ocr(extra: dict[str, Any] | None = None) -> Any:
    """The one place a RapidOCR engine is built (the reader, the copy reader, the tests, the
    scorecard), so no onnxruntime session runs uncapped. `extra`: other RapidOCR params."""
    from rapidocr import RapidOCR

    return RapidOCR(params={**ocr_params(), **(extra or {})})


class RapidOcrEngine:
    """RapidOCR with its bundled PP-OCRv6 models (Apache-2.0); word boxes, no char boxes."""

    def __init__(self) -> None:
        self._engine = rapid_ocr()

    def read(self, image: Image.Image) -> list[OcrWord]:
        w, h = image.size
        # Pass every flag on every call: RapidOCR keeps the last call's settings.
        res = self._engine(
            np.asarray(image.convert("RGB")), return_word_box=True, return_single_char_box=False
        )
        out: list[OcrWord] = []
        if getattr(res, "txts", None) is None:
            # Nothing read (a blank page). RapidOCR's empty output keeps its default
            # word_results, one flat ("", 1.0, None) instead of lines of words, which would
            # not unpack: return no words, never raise.
            return out
        # Each detection line, in pixels, and whether it reads vertically (WF-168). Never paired
        # with a line of words by index: word_results drops a line with no word box while boxes
        # keeps it (CR-2 H1), so a line of words finds its detection line by where its words sit.
        found_boxes = getattr(res, "boxes", None)
        boxes = [] if found_boxes is None else list(found_boxes)
        texts = list(getattr(res, "txts", None) or ())
        lines = (
            [
                (
                    np.asarray(b, dtype=float),
                    OcrLine(i, *line_reads_vertically(b, str(t)), _norm_quad(b, w, h)),
                )
                for i, (b, t) in enumerate(zip(boxes, texts, strict=True))
            ]
            if len(boxes) == len(texts)
            else []
        )  # shapes and texts disagree: no line is trusted
        for k, line in enumerate(getattr(res, "word_results", None) or ()):
            kept = [(text, score, box) for text, score, box in line if text and box is not None]
            found = {line_of(box, lines) for _, _, box in kept}
            # one detection line holds every word; otherwise the line fails closed: sideways
            only = next(iter(found)) if len(found) == 1 else None
            hull = _norm_quad(_hull_px([box for _, _, box in kept]), w, h) if kept else ()
            mark = only if only is not None else OcrLine(len(boxes) + k, True, True, hull)
            for text, score, box in kept:
                # RapidOCR maps word boxes back through the line's perspective transform: a quad.
                quad = [[float(p[0]) / w, float(p[1]) / h] for p in box]
                xs = [p[0] for p in quad]
                ys = [p[1] for p in quad]
                out.append(
                    (str(text), [min(xs), min(ys), max(xs), max(ys)], float(score), quad, mark)
                )
        return out


def line_reads_vertically(points: Any, text: str) -> tuple[bool, bool]:
    """(vertical, counted) for one detection line (WF-168). Vertical by RapidOCR's own rule for
    turning a crop before reading it (get_rotate_crop_image: the quad's side lengths in whole
    pixels, height >= LINE_TURN_RATIO x width); only a line of LINE_MIN_CHARS characters counts."""
    p = np.asarray(points, dtype=float)
    width = int(max(np.linalg.norm(p[0] - p[1]), np.linalg.norm(p[2] - p[3])))
    height = int(max(np.linalg.norm(p[0] - p[3]), np.linalg.norm(p[1] - p[2])))
    counted = len(re.sub(r"\s", "", text)) >= LINE_MIN_CHARS
    return counted and width > 0 and height / width >= LINE_TURN_RATIO, counted


def _norm_quad(points: Any, w: int, h: int) -> tuple[tuple[float, float], ...]:
    """A quad in pixels, normalised and kept on the page (a stored quad lies in 0..1)."""
    return tuple(
        (min(1.0, max(0.0, float(p[0]) / w)), min(1.0, max(0.0, float(p[1]) / h))) for p in points
    )


def _hull_px(boxes: Sequence[Any]) -> list[list[float]]:
    """The upright box around word quads in pixels, as a quad."""
    pts = np.asarray([p for b in boxes for p in b], dtype=float)
    (x0, y0), (x1, y1) = pts.min(axis=0), pts.max(axis=0)
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


def _long_side_first(quad: Sequence[Sequence[float]], size: tuple[int, int]) -> Quad:
    """A line's quad (normalised), its corners turned so it runs along its LONG side: the
    redaction pads by a share of the quad's other side, its line height, so a vertical line is
    padded by its width, never by its length (CR-2 N1: 60 px into the next column)."""
    pts = [[round(float(x), 5), round(float(y), 5)] for x, y in quad]

    def side(a: list[float], b: list[float]) -> float:
        return math.hypot((b[0] - a[0]) * size[0], (b[1] - a[1]) * size[1])

    tl, tr, br, bl = pts
    if side(tl, bl) + side(tr, br) > side(tl, tr) + side(bl, br):
        return [bl, tl, tr, br]  # still clockwise; now along = its length
    return pts


def _holds(quad: np.ndarray, pt: np.ndarray) -> bool:
    """A convex quad holds the point (on its edge counts)."""
    crosses = [
        (b[0] - a[0]) * (pt[1] - a[1]) - (b[1] - a[1]) * (pt[0] - a[0])
        for a, b in zip(quad, np.roll(quad, -1, axis=0), strict=True)
    ]
    return all(c >= 0 for c in crosses) or all(c <= 0 for c in crosses)


def line_of(box: Any, lines: Sequence[tuple[np.ndarray, OcrLine]]) -> OcrLine | None:
    """The detection line holding a word's centre (its quad in pixels); a vertical one first if
    two hold it (fail closed); None if none does."""
    c = np.asarray(box, dtype=float).mean(axis=0)
    holding = [line for quad, line in lines if _holds(quad, c)]
    return max(holding, key=lambda line: line.vertical) if holding else None


# -- re-spacing ---------------------------------------------------------------------------------

_CAMEL = re.compile(r"(?<=[a-zà-ÿ.,])(?=[A-ZÀ-Þ][a-zà-ÿ])")


def _lerp(a: list[float], b: list[float], t: float) -> list[float]:
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]


def split_quad(quad: Quad, start: float, end: float) -> Quad:
    """The part of a word's quad between two fractions of its length (along the top and bottom
    edges, so a slanted word's parts stay slanted)."""
    tl, tr, br, bl = quad
    return [_lerp(tl, tr, start), _lerp(tl, tr, end), _lerp(bl, br, end), _lerp(bl, br, start)]


def respace(text: str, box: list[float]) -> list[tuple[str, list[float]]]:
    """Split an OCR word where a lower-case letter runs into a capitalised word ("InvestmentsInc.").

    Boxes of the parts are interpolated by character count. Name prefixes (McDonald, LeBlanc)
    are kept whole. Measured with scorecard v1: only spacing differed on the misses.
    """
    cuts = [m.start() for m in _CAMEL.finditer(text)]
    cuts = [
        c
        for c in cuts
        if c > 1  # one lower-case letter then a capital is a brand style: iShares, eBay
        and not any(
            text[:c].endswith(p) and (c == len(p) or not text[c - len(p) - 1].isalpha())
            for p in NAME_PREFIXES
        )
    ]
    if not cuts:
        return [(text, box)]
    parts, start = [], 0
    for c in [*cuts, len(text)]:
        parts.append((start, c))
        start = c
    width = box[2] - box[0]
    return [
        (
            text[a:b],
            [box[0] + width * a / len(text), box[1], box[0] + width * b / len(text), box[3]],
        )
        for a, b in parts
    ]


# -- layout -------------------------------------------------------------------------------------


def page_slope(items: Sequence[Item]) -> float:
    """The page's text slope (dy/dx of the words' top edges) from the OCR quads; 0 without them."""
    slopes = sorted(
        (q[1][1] - q[0][1]) / (q[1][0] - q[0][0])
        for *_, extra in items
        if (q := extra.get("quad")) and q[1][0] - q[0][0] > 1e-6
    )
    return slopes[len(slopes) // 2] if slopes else 0.0


def _x_gap(a: Item, b: Item) -> float:
    """Horizontal gap between two boxes; 0 when they overlap in x."""
    return max(0.0, a[1][0] - b[1][2], b[1][0] - a[1][2])


def assign_lines(page_no: int, items: Sequence[Item], *, upright: bool = False) -> list[Word]:
    """Reading order (top to bottom, then left to right) with line ids; ids p<page>-w<n>.

    On a slanted photo the rows are found after removing the page's slope (y - slope * x):
    grouping raw y would merge neighbouring printed lines, which once hid a split SIN from the
    masking detector (its digits interleaved with the label's words). `upright`: a text-layer
    page, whose rows a tilted picture's OCR quads must not turn (#734)."""
    slope = 0.0 if upright else page_slope(items)

    def band(t: Item) -> tuple[float, float]:
        shift = slope * (t[1][0] + t[1][2]) / 2
        return t[1][1] - shift, t[1][3] - shift

    rows: list[list[Item]] = []
    for item in sorted(items, key=lambda t: (sum(band(t)) / 2, t[1][0])):
        top_i, bottom_i = band(item)
        mid = (top_i + bottom_i) / 2
        if rows:
            # Compare with the row's word NEAREST IN X, both ways. A band grown to the union of
            # the row's words chained a tall glyph ("T1") into the next printed line, and the
            # two lines interleaved by x ("Tax year T1 Income Summary Tax and Benefit ...").
            # The first word alone splits a curved line that drifts (CR-2 B1 on #64): a line is
            # continuous locally, so its neighbour still overlaps it.
            near = min(rows[-1], key=lambda it: _x_gap(it, item))
            top_n, bottom_n = band(near)
            if top_n <= mid <= bottom_n or top_i <= (top_n + bottom_n) / 2 <= bottom_i:
                rows[-1].append(item)
                continue
        rows.append([item])
    words: list[Word] = []
    for li, row in enumerate(rows, start=1):
        for text, box, conf, extra in sorted(row, key=lambda t: t[1][0]):
            words.append(
                {
                    "id": f"p{page_no}-w{len(words) + 1}",
                    "text": text,
                    "bbox": [round(v, 5) for v in box],
                    "conf": conf,
                    "line": f"p{page_no}-l{li}",
                    **extra,
                }
            )
    return _link_split_parts(words)


def _link_split_parts(words: list[Word]) -> list[Word]:
    """A re-spaced OCR token's parts arrive carrying the token ("p1-t3") and their order; its
    stored refs must name WORDS of the reading (L3's check_page_word_refs, 0006): the first part
    names none, every later part names the first part's word id (WF-170)."""
    parts: dict[str, list[tuple[int, Word]]] = {}
    for w in words:
        if "split_from" in w:
            parts.setdefault(str(w.pop("split_from")), []).append((int(w.pop("_part", 0)), w))
    for group in parts.values():
        group.sort(key=lambda p: p[0])
        for _, w in group[1:]:
            w["split_from"] = group[0][1]["id"]
    return words


# -- reading ------------------------------------------------------------------------------------


def _text_layer(page: Any) -> list[Item]:
    return [item for item, _, _ in _text_layer_words(page)]


def _off_axis(matrix: Sequence[float]) -> float:
    """Degrees (0-45) a glyph's text matrix turns or skews away from the nearest right angle.
    A right-angle turn (a /Rotate page, vertical margin text) keeps an exact axis-aligned box, so
    only the angles in between defeat the ink check."""
    a, b, c, d = (float(v) for v in matrix[:4])

    def fold(deg: float) -> float:
        deg = abs(deg) % 90
        return min(deg, 90 - deg)

    return max(fold(math.degrees(math.atan2(b, a))), fold(math.degrees(math.atan2(-c, d))))


def _turn(matrix: Sequence[float]) -> float:
    """Degrees (0-180) a glyph's baseline or up direction turns from upright reading, unfolded:
    90 for vertical text, 180 upside down or flipped. A degenerate matrix counts as 180."""
    a, b, c, d = (float(v) for v in matrix[:4])
    if math.hypot(a, b) < 1e-9 or math.hypot(c, d) < 1e-9:
        return 180.0
    return max(abs(math.degrees(math.atan2(b, a))), abs(math.degrees(math.atan2(-c, d))))


def _climbs(ch: dict[str, Any]) -> bool:
    """The glyph's baseline climbs more than TILT_RISE_PT per em (em x sin(tilt)). The em comes
    from the matrix (a font set at 1 with its scale in Tm is not 1 pt); where the box doesn't fit
    the matrix, from the box's height, which grows with the tilt and so can only overprice."""
    a, b, c, d = (float(v) for v in ch["matrix"][:4])
    fs = _font_size(ch)
    em = fs * math.hypot(c, d) if fs is not None else float(ch["size"])
    return em * abs(b) > TILT_RISE_PT * (math.hypot(a, b) or 1.0)


def _glyph_key(ch: dict[str, Any]) -> tuple[str, float, float]:
    return str(ch["text"]), round(float(ch["x0"]), 3), round(float(ch["top"]), 3)


def _stream_index(stream: Sequence[dict[str, Any]]) -> dict[tuple[str, float, float], int]:
    """Each glyph's place in the stream (the first, if one is drawn twice in the same spot)."""
    return {_glyph_key(ch): i for i, ch in reversed(list(enumerate(stream)))}


def _stepped(
    piece: Sequence[dict[str, Any]],
    stream: Sequence[dict[str, Any]],
    at: dict[tuple[str, float, float], int],
) -> bool:
    """A one- or two-glyph piece cut from a stepped line: the glyph drawn just before its first
    or just after its last (`stream`: the page's non-space glyphs in content-stream order, `at`:
    _stream_index) is of the same size, continues it along x (within STEP_X_PT) but sits more
    than STEP_Y_PT up or down, and no farther than its size."""
    if len(piece) > 2:
        return False
    first, last = piece[0], piece[-1]

    def steps(a: dict[str, Any], b: dict[str, Any]) -> bool:  # b drawn right after a
        size = max(float(a["size"]), float(b["size"]))
        return (
            abs(float(a["size"]) - float(b["size"])) <= SAME_SIZE * size
            and abs(float(b["x0"]) - float(a["x1"])) <= STEP_X_PT
            and STEP_Y_PT < abs(float(b["top"]) - float(a["top"])) <= size
        )

    i, j = at.get(_glyph_key(first)), at.get(_glyph_key(last))
    return (i is not None and i > 0 and steps(stream[i - 1], first)) or (
        j is not None and j + 1 < len(stream) and steps(last, stream[j + 1])
    )


@dataclass(frozen=True)
class Glyph:
    """One glyph's real outline on the page (normalised, top-down), the same shrunk by INK_SHRINK
    on every side, and its height in points along the glyph's own up direction."""

    outline: Quad
    inner: Quad
    height_pt: float


def _font_size(ch: dict[str, Any]) -> float | None:
    """The glyph's font size in text space, or None when its box doesn't fit its matrix.

    pdfminer draws the glyph rectangle (0, lo)-(adv, lo + fs) in text space through `matrix`
    and keeps only its upright hull: width = |a|·adv + |c|·fs, height = |b|·adv + |d|·fs. fs is
    solved from the side where it weighs most and checked on the other."""
    a, b, c, d = (float(v) for v in ch["matrix"][:4])
    adv = float(ch["adv"])
    width, height = float(ch["x1"]) - float(ch["x0"]), float(ch["bottom"]) - float(ch["top"])
    if adv <= 0 or max(abs(c), abs(d)) < 1e-9:
        return None
    if abs(d) >= abs(c):
        fs = (height - abs(b) * adv) / abs(d)
        miss = abs(a) * adv + abs(c) * fs - width
    else:
        fs = (width - abs(a) * adv) / abs(c)
        miss = abs(b) * adv + abs(d) * fs - height
    return None if fs <= 0 or abs(miss) > OUTLINE_TOLERANCE_PT else fs


def glyph_outline(ch: dict[str, Any], page_w: float, page_h: float) -> Glyph | None:
    """Rebuild a pdfplumber character's rotated rectangle, or None when its numbers don't describe
    one (a vertical font, a box that doesn't fit its matrix): the caller then fails closed. The
    hull's corner places the rectangle (_font_size), whatever the descent or rise."""
    fs = _font_size(ch)
    if fs is None:
        return None
    a, b, c, d = (float(v) for v in ch["matrix"][:4])
    adv = float(ch["adv"])

    def corners(s: float) -> list[tuple[float, float]]:
        local = ((s, s), (1 - s, s), (1 - s, 1 - s), (s, 1 - s))
        return [(a * u * adv + c * v * fs, b * u * adv + d * v * fs) for u, v in local]

    full = corners(0.0)
    mx, my = min(x for x, _ in full), min(y for _, y in full)

    def place(points: list[tuple[float, float]]) -> Quad:
        # PDF y runs up, so the hull's lowest y sits on the character's `bottom`
        return [
            [(float(ch["x0"]) + x - mx) / page_w, (float(ch["bottom"]) - (y - my)) / page_h]
            for x, y in points
        ]

    return Glyph(place(full), place(corners(INK_SHRINK)), fs * math.hypot(c, d))


# A form's box divider (WF-177): pdfplumber joins characters closer than x_tolerance (3 pt), and
# a CRA dollars|cents box prints its cents about 2 pt past the divider, so "45178" and "32" came
# out as one word, "4517832" (a T1 line has no split-box rule to save it). A printed vertical
# rule that runs through the word's height in the gap between two of its characters cuts it.
DIVIDER_TOL_PT = 0.5
# dollars and cents either side of one divider: a filed T1 prints its cents 2.5 pt past it, the
# kit's 6 pt; two table columns a rule apart sit farther (CR-2 B2 on #360)
DIVIDER_GAP_PT = 8.0
DIGIT_BOX = re.compile(r"\d+")
# at most 8 plain digits of dollars: a 9-digit run is SIN-shaped and stays its own piece, so the
# masker reads it alone (one word "04645428612" past a divider would otherwise join as an amount)
DOLLARS = re.compile(r"\d{1,3}(?:,\d{3})+|\d{1,8}")
CENTS = re.compile(r"\d{2}")
# One OCR word over a whole dollars|cents box (WF-177 1b's item 6, J14): RapidOCR reads a scanned
# T1's "52,000|00" as "52,00000" and "123|45" as "12345", the divider kept only as ink inside the
# word. The comma form (a number with thousands commas can't end in 5 digits) or a plain run, as
# DOLLARS reads a pair's dollars: at most 8 digits of dollars, and a plain run at most 8 digits in
# all (one word of 9 digits is SIN-shaped and stays as read for the masker), a leading minus or
# brackets kept. Where the cents begin is the page's ink, never the text alone
# (one_word_box); the same standard WF-177 1b's pair join already reads "2024" | "05" by.
ONE_WORD_BOX = re.compile(
    r"(?P<open>[-\u2212(]?)(?P<dollars>\d{1,3}(?:,\d{3})+|\d{1,8})(?P<cents>\d{2})(?P<close>\)?)"
)
ONE_WORD_MAX_DOLLAR_DIGITS = 8
ONE_WORD_MAX_PLAIN_DIGITS = 8


def _rules(page: Any) -> list[tuple[float, float, float]]:
    """The page's vertical rules (x, top, bottom), in points: the boxes' dividers."""
    return [
        (float(e["x0"]), float(e["top"]), float(e["bottom"]))
        for e in page.edges
        if e.get("orientation") == "v"
    ]


def _piece(chars: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "text": "".join(str(c["text"]) for c in chars),
        "x0": min(float(c["x0"]) for c in chars),
        "x1": max(float(c["x1"]) for c in chars),
        "top": min(float(c["top"]) for c in chars),
        "bottom": max(float(c["bottom"]) for c in chars),
        "chars": chars,
    }


def split_at_dividers(
    x: dict[str, Any], rules: Sequence[tuple[float, float, float]], join: bool = True
) -> list[dict[str, Any]]:
    """A text-layer word cut where a box divider runs between two of its characters. Exactly two
    pieces that read as dollars and their 2-digit cents become one amount ("45178.32", over both
    boxes), unless `join` is off; any other cut keeps its pieces apart (a date's year | month |
    day, comb cells)."""
    chars = x["chars"]
    if len(chars) < 2 or not DIGIT.search(str(x["text"])):
        return [x]
    top, bottom = float(x["top"]), float(x["bottom"])
    pieces, cur = [], [chars[0]]
    for a, b in itertools.pairwise(chars):
        lo, hi = float(a["x1"]) - DIVIDER_TOL_PT, float(b["x0"]) + DIVIDER_TOL_PT
        if any(lo <= rx <= hi and rt <= top + 1 and rb >= bottom - 1 for rx, rt, rb in rules):
            pieces.append(cur)
            cur = []
        cur.append(b)
    pieces.append(cur)
    if len(pieces) == 1:
        return [x]
    out = [_piece(c) for c in pieces]
    if (
        join
        and len(out) == 2
        and DOLLARS.fullmatch(out[0]["text"])
        and CENTS.fullmatch(out[1]["text"])
    ):
        return [{**_piece(chars), "text": f"{out[0]['text']}.{out[1]['text']}"}]
    return out


def _norm_box(x: dict[str, Any], w: float, h: float) -> list[float]:
    return [float(x["x0"]) / w, float(x["top"]) / h, float(x["x1"]) / w, float(x["bottom"]) / h]


def drawn_shapes(page: Any, words: Sequence[Word]) -> list[list[float]] | None:
    """A text-layer page's small drawn shapes (pdfplumber's rects, curves and lines, SHAPE_PT):
    page fractions rounded to 4 places (L3: never a long run of digits), top to bottom; none under
    a masked or boxed word, and none not wholly on the page (pdfplumber keeps a plain page's
    objects past its box; 0089 refuses them, CR-1 B1 on #502). None when the page draws more than
    MAX_SHAPES."""
    w, h = float(page.width), float(page.height)
    small = [
        b
        for kind in ("rects", "curves", "lines")
        for o in getattr(page, kind)
        if float(o["x1"]) - float(o["x0"]) < SHAPE_PT
        and float(o["bottom"]) - float(o["top"]) < SHAPE_PT
        for b in [[round(v, 4) for v in _norm_box(o, w, h)]]
        if all(0 <= v <= 1 for v in b)
    ]
    if len(small) > MAX_SHAPES:
        return None
    return clear_of_masks(small, words)


def clear_of_masks(shapes: Iterable[Sequence[float]], words: Sequence[Word]) -> list[list[float]]:
    """The shapes touching no masked or boxed word, top to bottom: the reader's rule, and a
    words repair's (jobs/repair keeps a page's shapes clear of the words it masks more)."""
    covered = [[float(v) for v in x["bbox"]] for x in words if "mask" in x or boxed(x)]
    out = [
        [float(v) for v in b]
        for b in shapes
        if not any(b[0] <= c[2] and c[0] <= b[2] and b[1] <= c[3] and c[1] <= b[3] for c in covered)
    ]
    return sorted(out, key=lambda b: (b[1], b[0], b[3], b[2]))


def _boxes_apart(
    a: dict[str, Any], b: dict[str, Any], rules: Sequence[tuple[float, float, float]]
) -> bool:
    """Two digit words on one line, a divider between them, close: two boxes of one field."""
    return bool(
        DIGIT_BOX.fullmatch(str(a["text"]))
        and DIGIT_BOX.fullmatch(str(b["text"]))
        and abs(float(a["top"]) - float(b["top"])) <= 1.0
        and 0 <= float(b["x0"]) - float(a["x1"]) <= DIVIDER_GAP_PT
        and any(
            float(a["x1"]) - DIVIDER_TOL_PT <= rx <= float(b["x0"]) + DIVIDER_TOL_PT
            and rt <= float(b["top"]) + 1
            and rb >= float(b["bottom"]) - 1
            for rx, rt, rb in rules
        )
    )


def _join_pairs(
    words: Sequence[dict[str, Any]], rules: Sequence[tuple[float, float, float]]
) -> set[int]:
    """Indexes i where words[i] and words[i + 1] are dollars and their cents either side of a
    divider: uncut words, and EXACTLY two boxes, no third digit box across a divider on either
    side (a date's year | month | day never becomes an amount: CR-2 B2 on #360)."""
    out: set[int] = set()
    for i in range(len(words) - 1):
        a, b = words[i], words[i + 1]
        if len(join_across_dividers([a, b], rules)) != 1:
            continue
        # uncut: a word cut once and re-joined as dollars|cents is one piece too (CR-2 B5)
        if split_at_dividers(a, rules) != [a] or split_at_dividers(b, rules) != [b]:
            continue
        if i > 0 and _boxes_apart(words[i - 1], a, rules):
            continue
        if i + 2 < len(words) and _boxes_apart(b, words[i + 2], rules):
            continue
        out.add(i)
    return out


def _beside_a_box(
    words: Sequence[dict[str, Any]], i: int, rules: Sequence[tuple[float, float, float]]
) -> bool:
    """words[i] has a digit box across a divider on either side: with its own cut, three boxes
    or more (a date's year | month, then its day: CR-2 B5 on #360), never dollars|cents."""
    return (i > 0 and _boxes_apart(words[i - 1], words[i], rules)) or (
        i + 1 < len(words) and _boxes_apart(words[i], words[i + 1], rules)
    )


def apply_cuts(words: list[Word], page_no: int) -> tuple[list[Word], bool]:
    """The divider plan's cuts and dollars|cents joins (the text layer's, and an OCR page's joins
    from plan_ocr_joins(), WF-177 1b), on the words masking left whole:
    a masked word is never cut, and a pair with a masked word is never joined (CR-2 B1 on #360:
    masking reads the uncut words first, as main reads them). A plan applies only while the
    word's stored text is still the text it was made from (both words for a join), so a turned
    word's starred digits stay starred (CR-2 B4). Ids are renumbered in order and a mask's group
    label follows its word. The plan's marks never reach storage."""
    out: list[Word] = []
    changed = False
    first_id: dict[str, str] = {}  # old id -> the new id of its first piece
    i = 0
    while i < len(words):
        w = dict(words[i])
        cut, join = w.pop("_cut", None), w.pop("_join", None)
        w.pop("_joined", None)
        old = str(w["id"])
        nxt = words[i + 1] if i + 1 < len(words) else None
        if (
            join is not None
            and "mask" not in w
            and w["text"] == join[0]
            and nxt is not None
            and nxt.get("_joined")
            and "mask" not in nxt
            and nxt["text"] == join[1]
            and nxt.get("line") == w.get("line")
        ):
            first_id[old] = first_id[str(nxt["id"])] = f"p{page_no}-w{len(out) + 1}"
            fields = join[4] if len(join) > 4 else {}  # an OCR join's quad and confidence
            out.append({**w, **fields, "text": join[2], "bbox": [round(v, 5) for v in join[3]]})
            changed = True
            i += 2
            continue
        first_id[old] = f"p{page_no}-w{len(out) + 1}"
        if cut is not None and "mask" not in w and w["text"] == cut[0]:
            out += [{**w, "text": t, "bbox": [round(v, 5) for v in b]} for t, b in cut[1]]
            changed = True
        else:
            out.append(w)
        i += 1
    for k, w in enumerate(out, start=1):
        w["id"] = f"p{page_no}-w{k}"
        group = (w.get("mask") or {}).get("group")
        if isinstance(group, str) and group.startswith("g-") and group[2:] in first_id:
            w["mask"] = {**w["mask"], "group": f"g-{first_id[group[2:]]}"}
        # a re-spaced OCR word's later parts name its first part's word (WF-170): renumbered too
        source = w.get("split_from")
        if isinstance(source, str) and source in first_id:
            w["split_from"] = first_id[source]
    return out, changed


def join_across_dividers(
    words: list[dict[str, Any]], rules: Sequence[tuple[float, float, float]]
) -> list[dict[str, Any]]:
    """Two words on one line with a box divider between them that read as dollars and their
    2-digit cents (a T1 line prints its cents more than 3 pt past the divider, so they come as
    two words, "76038" "89", which the T1's amount rule refuses as ambiguous) joined as one
    amount, "76038.89", over both boxes."""
    out: list[dict[str, Any]] = []
    for x in words:
        prev = out[-1] if out else None
        if (
            prev is not None
            and DOLLARS.fullmatch(str(prev["text"]))
            and CENTS.fullmatch(str(x["text"]))
            and abs(float(prev["top"]) - float(x["top"])) <= 1.0
            and 0 <= float(x["x0"]) - float(prev["x1"]) <= DIVIDER_GAP_PT
            and any(
                float(prev["x1"]) - DIVIDER_TOL_PT <= rx <= float(x["x0"]) + DIVIDER_TOL_PT
                and rt <= float(x["top"]) + 1
                and rb >= float(x["bottom"]) - 1
                for rx, rt, rb in rules
            )
        ):
            out[-1] = {
                **_piece([*prev["chars"], *x["chars"]]),
                "text": f"{prev['text']}.{x['text']}",
            }
            continue
        out.append(x)
    return out


def _text_layer_words(page: Any) -> list[tuple[Item, float, list[Glyph] | None]]:
    """Text-layer words, each with its most off-axis glyph's angle (ROTATED_DEG decides the ink
    check) and, for a word turned past it, its glyph outlines: None (withheld) when the word holds
    a digit or any glyph's outline cannot be rebuilt. A word pdfplumber may read out of order
    carries `_turned` (SIDEWAYS or TILTED) for mark_hidden() and the storage steps."""
    w, h = float(page.width), float(page.height)
    for ch in page.chars:
        if "dingbats" in str(ch["fontname"]).lower():
            ch["text"] = str(ch["text"]).translate(TICKS)
    chars = [ch for ch in page.chars if str(ch["text"]).strip()]
    at = _stream_index(chars)
    out: list[tuple[Item, float, list[Glyph] | None]] = []
    rules = _rules(page)
    words = page.extract_words(return_chars=True)
    # the divider plan (WF-177), carried on the UNCUT words: masking reads them exactly as main
    # does, and apply_cuts() cuts or joins only what it left whole (CR-2 B1 on #360)
    joins = _join_pairs(words, rules)
    for i, x in enumerate(words):
        angle = max((_off_axis(ch["matrix"]) for ch in x["chars"]), default=0.0)
        turn = max((_turn(ch["matrix"]) for ch in x["chars"]), default=0.0)
        digit = DIGIT.search(x["text"])
        extra: dict[str, Any] = {}
        if turn > SIDEWAYS_DEG:
            extra["_turned"] = SIDEWAYS
        elif (
            turn > ROTATED_DEG
            or any(_climbs(ch) for ch in x["chars"])
            or (digit and _stepped(x["chars"], chars, at))
        ):
            extra["_turned"] = TILTED
        # which way the word's own glyphs run, rising right > 0 (masking's wrapped-SIN order,
        # WF-156b): the first glyph's top against the last's, in the page's own units;
        # dropped before storage (star_turned_digits)
        ends = (x["chars"][0], x["chars"][-1]) if len(x["chars"]) > 1 else None
        if ends and float(ends[1]["x0"]) - float(ends[0]["x0"]) > 0:
            dy = (float(ends[0]["top"]) - float(ends[1]["top"])) / h
            extra["_rise"] = dy / ((float(ends[1]["x0"]) - float(ends[0]["x0"])) / w)
        glyphs: list[Glyph] | None = None
        if angle > ROTATED_DEG and not digit:
            built = [glyph_outline(ch, w, h) for ch in x["chars"]]
            glyphs = [g for g in built if g is not None]
            if not glyphs or len(glyphs) != len(built):
                glyphs = None
        # each plan carries the raw text it was made from: apply_cuts() applies it only while the
        # stored text is still that (masking and both starring passes rewrite it: CR-2 B4)
        pieces = split_at_dividers(x, rules, join=not _beside_a_box(words, i, rules))
        if len(pieces) > 1 or pieces[0]["text"] != x["text"]:
            extra["_cut"] = (x["text"], [(str(q["text"]), _norm_box(q, w, h)) for q in pieces])
        if i in joins:
            b = words[i + 1]
            both = _piece([*x["chars"], *b["chars"]])
            joined = f"{x['text']}.{b['text']}"
            extra["_join"] = (x["text"], b["text"], joined, _norm_box(both, w, h))
        if i - 1 in joins:
            extra["_joined"] = True
        item: Item = (
            x["text"],
            [x["x0"] / w, x["top"] / h, x["x1"] / w, x["bottom"] / h],
            None,
            extra,
        )
        out.append((item, angle, glyphs))
    return out


def _has_ink(inner: np.ndarray, ring: np.ndarray) -> bool:
    """The rule both shapes share: enough inner pixels stand out from the ring's median."""
    if inner.size == 0 or ring.size == 0:
        return False
    background = int(np.median(ring))
    inked = int(np.count_nonzero(np.abs(inner.astype(np.int16) - background) >= INK_CONTRAST))
    return inked >= max(INK_MIN_PIXELS, int(np.ceil(INK_MIN_SHARE * inner.size)))


def _grow(quad: list[tuple[float, float]], d: float) -> list[tuple[float, float]]:
    """A convex quad with every edge pushed `d` pixels outward along its normal (corners mitred),
    so a ring is the same distance from a turned glyph as from an upright box. A square max
    filter would reach 1.4 times farther along a 45-degree edge, into the next letter's ink."""
    area2 = sum(
        x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(quad, quad[1:] + quad[:1], strict=True)
    )
    turn = 1.0 if area2 > 0 else -1.0

    def normal(p: tuple[float, float], q: tuple[float, float]) -> tuple[float, float]:
        ex, ey = q[0] - p[0], q[1] - p[1]
        n = math.hypot(ex, ey) or 1.0
        return (turn * ey / n, -turn * ex / n)

    out = []
    for i, p in enumerate(quad):
        n1, n2 = normal(quad[i - 1], p), normal(p, quad[(i + 1) % len(quad)])
        k = d / max(1.0 + n1[0] * n2[0] + n1[1] * n2[1], 0.1)
        out.append((p[0] + k * (n1[0] + n2[0]), p[1] + k * (n1[1] + n2[1])))
    return out


def _ink_shows_outline(grey: np.ndarray, glyphs: Sequence[Glyph]) -> bool:
    """Some pixel inside the word's glyph outlines, each shrunk, stands out from the ring of page
    2-4 px outside their union: the upright rule, on the real shape of rotated text."""
    h, w = grey.shape
    near, far = INK_RING_PX
    px = [[(x * w, y * h) for x, y in g.outline] for g in glyphs]
    reach = [_grow(q, far) for q in px]
    xs, ys = [x for q in reach for x, _ in q], [y for q in reach for _, y in q]
    x0, y0 = max(0, int(min(xs)) - 1), max(0, int(min(ys)) - 1)
    x1, y1 = min(w, int(np.ceil(max(xs))) + 2), min(h, int(np.ceil(max(ys))) + 2)
    if x1 <= x0 or y1 <= y0:
        return False

    def mask(quads: Sequence[Sequence[tuple[float, float]]]) -> np.ndarray:
        img = Image.new("L", (x1 - x0, y1 - y0), 0)
        draw = ImageDraw.Draw(img)
        for q in quads:
            draw.polygon([(x - x0, y - y0) for x, y in q], fill=255)
        return np.asarray(img) > 0

    inner = mask([[(x * w, y * h) for x, y in g.inner] for g in glyphs])
    ring = mask(reach) & ~mask([_grow(q, near) for q in px])
    region = grey[y0:y1, x0:x1]
    return _has_ink(region[inner], region[ring])


def _ink_shows(grey: np.ndarray, box: list[float]) -> bool:
    """Some pixel in the word's shrunk box stands out from the ring of page just outside it."""
    h, w = grey.shape
    x0, y0, x1, y1 = box[0] * w, box[1] * h, box[2] * w, box[3] * h
    dx, dy = (x1 - x0) * INK_SHRINK, (y1 - y0) * INK_SHRINK
    ix0, iy0 = max(0, int(x0 + dx)), max(0, int(y0 + dy))
    ix1, iy1 = min(w, int(np.ceil(x1 - dx))), min(h, int(np.ceil(y1 - dy)))
    inner = grey[iy0:iy1, ix0:ix1]
    near, far = INK_RING_PX
    ox0, oy0 = max(0, int(x0) - far), max(0, int(y0) - far)
    ox1, oy1 = min(w, int(np.ceil(x1)) + far), min(h, int(np.ceil(y1)) + far)
    outer = grey[oy0:oy1, ox0:ox1].astype(np.int16)
    keep = np.ones(outer.shape, dtype=bool)  # the ring: the outer box minus the box + `near`
    kx0, ky0 = max(0, int(x0) - near - ox0), max(0, int(y0) - near - oy0)
    kx1, ky1 = int(np.ceil(x1)) + near - ox0, int(np.ceil(y1)) + near - oy0
    keep[ky0:ky1, kx0:kx1] = False
    return _has_ink(inner, outer[keep])


def mark_hidden(
    items: Sequence[Item],
    image: Image.Image,
    height_pt: float,
    angles: Sequence[float] | None = None,
    outlines: Sequence[Sequence[Glyph] | None] | None = None,
) -> tuple[list[Item], list[str]]:
    """Text-layer words a reader cannot see get `hidden: True`: no ink of their own in the page
    render (invisible render mode, white on white, under an opaque light box), shorter than
    MIN_VISIBLE_PT, or off the page. The render is the UNREDACTED one, so a masked word is judged
    by its printed ink, never by our black box. OCR words are never marked: OCR reads ink.
    A word turned past ROTATED_DEG is judged inside its glyph outlines, its height measured along
    the glyphs; with no outline it is withheld the same way, with its own page flag. So is a
    `_turned` word holding a digit, at any angle (WF-122)."""
    grey = np.asarray(image.convert("L"))
    out: list[Item] = []
    flags: set[str] = set()
    for i, (text, box, conf, extra) in enumerate(items):
        off_page = min(box) < 0 or max(box) > 1
        angle = angles[i] if angles else 0.0
        glyphs = outlines[i] if outlines else None
        if (angle > ROTATED_DEG and not glyphs) or (extra.get("_turned") and DIGIT.search(text)):
            extra = {**extra, "hidden": True}
            flags.add("rotated_text_withheld")
        elif angle > ROTATED_DEG and glyphs:
            tall = max(g.height_pt for g in glyphs)
            if off_page or tall <= MIN_VISIBLE_PT or not _ink_shows_outline(grey, glyphs):
                extra = {**extra, "hidden": True}
                flags.add("hidden_text_layer")
        elif (
            off_page or (box[3] - box[1]) * height_pt <= MIN_VISIBLE_PT or not _ink_shows(grey, box)
        ):
            extra = {**extra, "hidden": True}
            flags.add("hidden_text_layer")
        out.append((text, box, conf, extra))
    return out, sorted(flags)


def _plausible(items: Sequence[Item]) -> bool:
    return sum(1 for t, *_ in items if re.search(r"[0-9A-Za-zÀ-ÿ]", t)) >= MIN_TEXT_WORDS


def _ocr_items(engine: OcrEngine, image: Image.Image, page_no: int) -> list[Item]:
    """OCR words, re-spaced. A split word's parts carry `split_from` = the raw OCR token and their
    order (`_part`) until assign_lines links them by word id, so a split stays traceable. A word
    from RapidOCR carries its detection line (`_line`, an OcrLine) for mark_ocr_sideways, which
    drops it."""
    items: list[Item] = []
    for t, word in enumerate(engine.read(image), start=1):
        text, box, conf = word[0], word[1], word[2]
        quad: Quad | None = word[3] if len(word) > 3 else None
        line: OcrLine | None = word[4] if len(word) > 4 else None
        parts = respace(text, box)
        extra: dict[str, Any] = {"split_from": f"p{page_no}-t{t}"} if len(parts) > 1 else {}
        if line is not None:
            extra["_line"] = line
        start = 0
        for k, (part, part_box) in enumerate(parts):
            item_extra = {**extra, "_part": k} if len(parts) > 1 else {**extra}
            if quad is not None:
                q = split_quad(quad, start / len(text), (start + len(part)) / len(text))
                item_extra["quad"] = [[round(v, 5) for v in pt] for pt in q]
            start += len(part)
            items.append((part, part_box, conf, item_extra))
    return items


def _quad_sideways(quad: Quad | None, size: tuple[int, int]) -> bool:
    """The quad's reading edge (top-left to top-right) turned more than SIDEWAYS_DEG from +x,
    measured in pixels and unfolded."""
    if quad is None:
        return False
    dx, dy = (quad[1][0] - quad[0][0]) * size[0], (quad[1][1] - quad[0][1]) * size[1]
    return math.hypot(dx, dy) > 0 and abs(math.degrees(math.atan2(dy, dx))) > SIDEWAYS_DEG


def _ocr_word_sideways(
    text: str, box: list[float], quad: Quad | None, size: tuple[int, int]
) -> bool:
    """An OCR word that reads sideways: its quad turned (_quad_sideways); or a word of 3+
    characters whose box is taller than wide (in case the engine reorders a turned quad's
    corners)."""
    if _quad_sideways(quad, size):
        return True
    w, h = size
    return len(text.strip()) >= 3 and (box[3] - box[1]) * h > (box[2] - box[0]) * w


def mark_ocr_sideways(items: list[Item], size: tuple[int, int]) -> tuple[list[Item], list[str]]:
    """WF-124: a page read by OCR whose words mostly read sideways is flagged
    `page_turned_unread`, and EVERY word on it is treated as sideways (WF-122): digits starred
    before masking, withheld from the request, boxed. Nothing on such a page is trusted as read;
    a misread SIN may not even look like a number. Letters still reach the model as read.

    WF-168 (product ruling, CR-2 H2): a word votes sideways when ANY test says so: its detection line
    reads vertically, its quad turns, or its box stands tall. The page is flagged when more than
    half its readable words vote sideways OR more than half its counted detection lines read
    vertically (a SIN detected as square groups is missed by every word test). On a page that is
    not flagged, a word holding a digit is still starred, withheld and boxed when its line or its
    quad reads sideways: assign_lines rows words by y, so a vertical line's words land on
    different rows and masking can never see a number printed up a margin. Over-masking,
    reversible through reveal; a leak is not. The box test flags pages, never words."""
    # starred on its own: the line or the quad test; the box test (a near-square "15," on an
    # upright line stands a pixel tall) flags pages, never words (product ruling)
    own = [
        bool(e.get("_line") and e["_line"].vertical) or _quad_sideways(e.get("quad"), size)
        for *_, e in items
    ]
    marks = [
        m or _ocr_word_sideways(t, b, None, size) for (t, b, *_), m in zip(items, own, strict=True)
    ]
    readable = [m for (t, *_), m in zip(items, marks, strict=True) if READABLE.search(t)]
    lines = {
        e["_line"].number: e["_line"].vertical
        for *_, e in items
        if e.get("_line") and e["_line"].counted
    }
    page = (bool(readable) and 2 * sum(readable) > len(readable)) or (
        bool(lines) and 2 * sum(lines.values()) > len(lines)
    )
    out: list[Item] = []
    withheld = False
    for (t, b, c, e), sideways in zip(items, own, strict=True):
        extra = {k: v for k, v in e.items() if k != "_line"}
        if page or sideways:
            extra["_turned"] = SIDEWAYS
            if DIGIT.search(t):
                extra["hidden"] = True
                withheld = True
                line = e.get("_line")
                if line is not None and line.quad and (line.vertical or page):
                    # its own box may sit on another word's ink (a flipped line, even a square
                    # one on a turned page): boxed by its whole line, a quad
                    # star_turned_digits() stores once masking and the rows are done
                    extra["_fill"] = _long_side_first(line.quad, size)
        out.append((t, b, c, extra))
    flags = ["page_turned_unread"] if page else []
    return out, [*flags, *(["rotated_text_withheld"] if withheld else [])]


# -- a text-layer page's pictures and notes (#734) ----------------------------------------------

# pdfium draws a page's pictures and notes, and the text layer holds none of their ink, so a number
# printed in one reached the render as no word: unmasked, never boxed. Their ink is read by OCR
# with the visible text-layer words painted out, so a picture's word never merges with a printed
# one; an OCR word the text layer already holds (under a hidden word: a scan's own text) is left.
PICTURE_PAD_PX = 2  # around a picture or a note, at OCR_DPI: its anti-aliased edge
LAYER_PAD_PX = 1  # around a visible text-layer word painted out
READ_ALREADY = 0.5  # of an OCR word's box under text-layer words holding its digits
UNDRAWN_NOTES = {"Widget", "Popup"}  # a form field's answer is read flattened; a pop-up never draws
# RapidOCR's detector misses a lone short number on a larger, mostly white image (measured: a
# 9 pt "286" found in every place on a 720 px square, in none on 1,200), so the ink is read in
# tiles no larger, plus a margin around it.
OCR_TILE_PX = 720
TILE_MARGIN_PX = 32


def _note_kind(annot: dict[str, Any]) -> str:
    kind = (annot.get("data") or {}).get("Subtype")
    kind = getattr(kind, "name", kind)
    return kind.decode("latin-1") if isinstance(kind, bytes) else str(kind)


def drawn_regions(page: Any) -> list[list[float]]:
    """[x0, top, x1, bottom] page fractions of a pdfplumber page's pictures (every image, inside a
    form XObject too) and drawn notes (every annotation but a form field or a pop-up). Annotations
    pdfplumber can't parse count as the whole page: pdfium may still draw them."""
    w, h = float(page.width), float(page.height)
    try:
        notes = [a for a in page.annots if _note_kind(a) not in UNDRAWN_NOTES]
    except Exception:
        return [[0.0, 0.0, 1.0, 1.0]]
    return [
        [float(b["x0"]) / w, float(b["top"]) / h, float(b["x1"]) / w, float(b["bottom"]) / h]
        for b in [*page.images, *notes]
    ]


def _pixels(box: Sequence[float], size: tuple[int, int], pad: int) -> tuple[int, int, int, int]:
    w, h = size
    return (
        max(0, math.floor(box[0] * w) - pad),
        max(0, math.floor(box[1] * h) - pad),
        min(w, math.ceil(box[2] * w) + pad),
        min(h, math.ceil(box[3] * h) + pad),
    )


def _area(box: Sequence[float]) -> float:
    return max(0.0, box[2] - box[0]) * max(0.0, box[3] - box[1])


def _read_already(item: Item, layer: Sequence[Item]) -> bool:
    """Most of the OCR word's box lies under text-layer words, and their digits hold its digits."""
    box = item[1]
    under = [t for t in layer if _area(_meet(box, t[1])) > 0]
    covered = sum(_area(_meet(box, t[1])) for t in under)
    digits = "".join(DIGIT.findall(item[0]))
    held = "".join(DIGIT.findall("".join(t[0] for t in under)))
    return covered >= READ_ALREADY * _area(box) > 0 and digits in held


def _meet(a: Sequence[float], b: Sequence[float]) -> list[float]:
    return [max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])]


def picture_canvas(
    image: Image.Image, layer: Sequence[Item], regions: Sequence[Sequence[float]]
) -> Image.Image | None:
    """The render's pictures and notes alone, on white, the visible text-layer words painted out;
    None when that leaves no ink to read."""
    if not regions:
        return None
    canvas = Image.new("RGB", image.size, "white")
    for region in regions:
        x0, y0, x1, y1 = _pixels(region, image.size, PICTURE_PAD_PX)
        if x1 > x0 and y1 > y0:
            canvas.paste(image.crop((x0, y0, x1, y1)).convert("RGB"), (x0, y0))
    draw = ImageDraw.Draw(canvas)
    for _, box, _, extra in layer:
        if not extra.get("hidden"):
            x0, y0, x1, y1 = _pixels(box, image.size, LAYER_PAD_PX)
            draw.rectangle((x0, y0, x1 - 1, y1 - 1), fill="white")
    if int(np.asarray(canvas.convert("L")).min()) > 255 - INK_CONTRAST:
        return None
    return canvas


def _tile_starts(low: int, high: int) -> list[int]:
    """Starts of OCR_TILE_PX tiles covering [low, high), each overlapping the next by half or more;
    one tile, as long as the span, when it fits."""
    if high - low <= OCR_TILE_PX:
        return [low]
    count = math.ceil((high - low - OCR_TILE_PX) / (OCR_TILE_PX / 2)) + 1
    step = (high - low - OCR_TILE_PX) / (count - 1)
    return [low + round(k * step) for k in range(count)]


def _nearest(starts: Sequence[int], high: int, at: float) -> int:
    """The tile whose middle is nearest `at`: the one tile that keeps a word read twice."""
    return min(
        range(len(starts)),
        key=lambda k: abs((starts[k] + min(starts[k] + OCR_TILE_PX, high)) / 2 - at),
    )


def _moved(item: Item, tile: tuple[int, int, int, int], size: tuple[int, int], tag: str) -> Item:
    """An OCR item read on a tile, in the page's fractions; a split token's name made the tile's."""
    text, box, conf, extra = item
    x0, y0, x1, y1 = tile

    def point(x: float, y: float) -> list[float]:
        return [(x0 + x * (x1 - x0)) / size[0], (y0 + y * (y1 - y0)) / size[1]]

    extra = dict(extra)
    for key in ("quad", "_fill"):
        if extra.get(key):
            extra[key] = [[round(v, 5) for v in point(*p)] for p in extra[key]]
    if "split_from" in extra:
        extra["split_from"] = f"{extra['split_from']}-{tag}"
    return (text, [*point(box[0], box[1]), *point(box[2], box[3])], conf, extra)


def pictured_items(
    engine: OcrEngine,
    canvas: Image.Image,
    page_no: int,
    layer: Sequence[Item],
    *,
    turn_page: bool = False,
) -> tuple[list[Item], list[str]]:
    """The OCR words of picture_canvas() the text layer doesn't already hold, and their flag. Read
    in tiles over the ink (OCR_TILE_PX); a word two tiles read is kept from the one nearest it.
    Sideways digits are starred and withheld as on a scan; the page is never called turned."""
    ink = np.asarray(canvas.convert("L")) <= 255 - INK_CONTRAST
    rows, columns = np.nonzero(ink)
    if rows.size == 0:
        return [], []
    width, height = canvas.size
    left, top = (
        max(0, int(columns.min()) - TILE_MARGIN_PX),
        max(0, int(rows.min()) - TILE_MARGIN_PX),
    )
    right = min(width, int(columns.max()) + 1 + TILE_MARGIN_PX)
    bottom = min(height, int(rows.max()) + 1 + TILE_MARGIN_PX)
    across, down = _tile_starts(left, right), _tile_starts(top, bottom)
    kept: list[Item] = []
    turned_tile = False
    for i, j in itertools.product(range(len(across)), range(len(down))):
        tile = (
            across[i],
            down[j],
            min(across[i] + OCR_TILE_PX, right),
            min(down[j] + OCR_TILE_PX, bottom),
        )
        if not ink[tile[1] : tile[3], tile[0] : tile[2]].any():
            continue
        crop = canvas.crop(tile)
        found, tile_flags = mark_ocr_sideways(_ocr_items(engine, crop, page_no), crop.size)
        turned_tile = turned_tile or "page_turned_unread" in tile_flags
        for item in found:
            moved = _moved(item, tile, canvas.size, f"c{i}-{j}")
            middle_x = (moved[1][0] + moved[1][2]) / 2 * width
            middle_y = (moved[1][1] + moved[1][3]) / 2 * height
            if _nearest(across, right, middle_x) == i and _nearest(down, bottom, middle_y) == j:
                kept.append(moved)
    kept = [item for item in kept if not _read_already(item, layer)]
    withheld = any(extra.get("hidden") for *_, extra in kept)
    flags = ["rotated_text_withheld"] if withheld else []
    # A tile that reads sideways turns the page, as the whole-page pass would (WF-117: a turned page
    # is refused, since a misread SIN may sit on it unboxed). Only a scan's caller asks for it: a
    # text page's own words are trusted (CR-2 on #776).
    return kept, [*flags, "page_turned_unread"] if turned_tile and turn_page else flags


def _masks(words: Sequence[Word]) -> Counter[tuple[tuple[float, ...], bool]]:
    # the kind counts too: an added "RT0001" turns a SIN into a business number, still masked
    # but with 4 digits shown (CR-2 B1 on #772)
    return Counter(
        (tuple(w["bbox"]), isinstance(w["mask"], dict) and w["mask"].get("kind") == "sin")
        for w in words
        if "mask" in w
    )


def keep_base_masks(
    page_no: int,
    added: Sequence[Item],
    alone: tuple[list[Word], list[str]],
    joined: tuple[list[Word], list[str]],
    *,
    flat: bool,
) -> tuple[list[Word], list[str]]:
    """A page read with the words a second pass `added` (a text page's pictures, #734; a scan's
    unread ink, #774), unless the page read `alone` masks a word that reading leaves showing: an
    added word inside a SIN's run broke the run (CR-2 N1 on #772). Then `alone`, and after it, on
    lines of their own, the added words with every digit starred and boxed: never fewer masks
    than the page read without them, and no added digit shown."""
    if not _masks(alone[0]) - _masks(joined[0]):
        return joined
    words, flags = alone
    withheld = [
        (t, b, c, {**e, "_turned": SIDEWAYS, "hidden": True} if DIGIT.search(t) else e)
        for t, b, c, e in added
    ]
    after = star_turned_digits(star_sideways_digits(assign_lines(page_no, withheld, upright=True)))
    ids = {str(w["id"]): f"p{page_no}-w{len(words) + k}" for k, w in enumerate(after, start=1)}
    lines = len({w["line"] for w in words})
    for w in after:
        w["id"] = ids[str(w["id"])]
        w["line"] = f"p{page_no}-l{lines + int(str(w['line']).rsplit('-l', 1)[1])}"
        if w.get("split_from") in ids:
            w["split_from"] = ids[str(w["split_from"])]
        if flat:
            w["flat"] = True
    return [*words, *after], flags


# Around a word the whole-page pass read, as a share of its height: OCR's box is tight, so its
# ink's edge is read again in a tile, as a piece of it ("anada" beside "Canada").
NEAR_READ = 0.6


def _near(box: Sequence[float], size: tuple[int, int]) -> list[float]:
    dy = (box[3] - box[1]) * NEAR_READ
    dx = dy * size[1] / size[0]
    return [box[0] - dx, box[1] - dy, box[2] + dx, box[3] + dy]


def unread_ink(
    engine: OcrEngine, image: Image.Image, page_no: int, items: Sequence[Item], *, turned: bool
) -> tuple[list[Item], list[str]]:
    """The words read in tiles over a scan's ink that none of its OCR `items` covers: the
    whole-page pass misses a lone short number on a large, mostly white page, so a sparse scan
    went out with a SIN no word held, unmasked and unboxed (#774). Beside a read word, a found
    word of letters is a piece of it and a found "1" is a box's rule ("45178 1 32"): both are
    dropped, as main never had them; one holding any other digit is kept. On a page flagged
    turned (WF-124), or one where a found word overlaps another word, every found word's digits
    are withheld: two readings of the same ink make a run of 10 or 11 digits that no SIN mask
    fits, so the SIN went out readable (CR-2 B1 on #776)."""
    read = [(t, b, c, {k: v for k, v in e.items() if k != "hidden"}) for t, b, c, e in items]
    canvas = picture_canvas(image, read, [[0.0, 0.0, 1.0, 1.0]])
    if canvas is None:
        return [], []
    found, flags = pictured_items(engine, canvas, page_no, items, turn_page=True)
    turned = turned or "page_turned_unread" in flags  # a tile read sideways (CR-2 on #776)
    near = [_near(b, image.size) for _, b, _, _ in items]
    found = [
        item
        for item in found
        if set(DIGIT.findall(item[0])) - {"1"}
        or not any(_area(_meet(item[1], box)) > 0 for box in near)
    ]
    boxes = [b for _, b, _, _ in found]
    overlap = any(_area(_meet(a, b)) > 0 for a, b in itertools.combinations(boxes, 2)) or any(
        _area(_meet(a, b)) > 0 for a in boxes for _, b, _, _ in items
    )
    if turned or overlap:
        found = [
            (t, b, c, {**e, "_turned": SIDEWAYS, **({"hidden": True} if DIGIT.search(t) else {})})
            for t, b, c, e in found
        ]
        if turned and any(e.get("hidden") for *_, e in found):
            flags = list(dict.fromkeys([*flags, "rotated_text_withheld"]))
    return found, flags


def _page_words(
    page_no: int,
    items: Sequence[Item],
    image: Image.Image,
    size_pt: tuple[float, float],
    *,
    scan: bool,
    flat: bool,
) -> list[Word]:
    """A PDF page's words before masking: a text page's rows upright, whatever a picture's OCR
    quads say (#734); a scan's along its slope, its dividers found in its ink (WF-177 1b)."""
    words = star_sideways_digits(assign_lines(page_no, items, upright=not scan))
    if scan:
        words = plan_ocr_joins(words, image, *size_pt, page_slope(items))
    return [{**w, "flat": True} for w in words] if flat else words


def _photo_words(items: Sequence[Item], image: Image.Image) -> list[Word]:
    words = star_sideways_digits(assign_lines(1, items))
    scale = photo_plan_size(words, image)  # the plan's bars in the photo's own scale
    if scale is not None:
        words = plan_ocr_joins(words, image, *scale, page_slope(items), PHOTO_GAP_PT)
    return words


# -- a scan's box dividers (WF-177 1b) ----------------------------------------------------------

# A scanned or photographed page has no vector rules, so a dollars|cents box's divider is found in
# the ink: a thin column in the gap between two OCR words, darker than the page on most rows of
# the words' height and past them (a box's divider is taller than its digits; a digit's stem is
# not). The gap, two-box and masking rules are the text layer's (#360). The bars are set from the
# kit's scans and photos (WF-177 1b Step 0, product rulings 1 and D1): 101 of its 128 two-word money
# boxes join, and none of the 286 other dollars|cents-shaped pairs on those pages. A digit's stem
# as tall as its OCR box darkens 1 / (1 + 2 x reach) = 0.67 of the rows, a tick half of them: so
# 0.7 (0.6 joins two more boxes but lets the stem through).
INK_RULE_ROWS = 0.7  # share of the rows the column must darken
INK_RULE_REACH = 0.25  # of the words' height, above and below them, the rows also cover
INK_RULE_WIDTH_PT = 1.5  # at most this wide: a wider dark band is not a divider
# OCR word boxes sit up to 1.8 pt apart on the kit: 1.5 pt joins 20 more, none falsely (the text
# layer keeps its 1 pt)
OCR_LEVEL_PT = 1.5  # the two words' facing tops, at most this far apart
# A photo has no physical size: read_document gives it points at OCR_DPI, so on a photo taken
# closer or farther those points are really pixels (CR-2 B1 on #372: at 130 dpi two columns 12 pt
# apart measured 7.8 pt and joined; at 300 dpi the kit's 6.5 pt box measured 9.75 pt and never
# did). The join plan reads a photo in the page's own scale instead: its median OCR word height
# against the same median in real points on the kit's scans, a ratio no distance changes. A photo
# with too few words for a median plans no join, as main. Measured on the kit's photos at 130, 200
# and 300 dpi (Step 0): the page median reads the scale at most 10.7% too large, the pair's own
# height 20%, so the page median it is.
OCR_TEXT_HEIGHT_PT = 13.5  # the kit scans' page-median OCR word height (10 pt print, boxes 1.35x)
PHOTO_SCALE_MIN_WORDS = 20  # the kit's photos hold 342 to 1,509 words a page; under 20, no median
# Print larger than the kit's reads a photo's scale too large, so its gaps too small: 12 pt print
# at the worst measured over-estimate reads two columns 10 pt apart as 7.53 pt (CR-2 on the B1
# plan). Up to 8 pt no other pair joined on the kit's photos; the nearest sat 49 pt apart.
PHOTO_GAP_PT = 7.5


def photo_plan_size(words: Sequence[Word], image: Image.Image) -> tuple[float, float] | None:
    """A photo's width and height in points at its own scale, for the join plan's bars: each word's
    height along its own up direction (a slanted or sideways word too), the page's median of them
    against OCR_TEXT_HEIGHT_PT. None when the page has too few words to say."""
    heights = []
    for w in words:
        q = word_quad(w)
        sides = [
            math.hypot((q[b][0] - q[a][0]) * image.width, (q[b][1] - q[a][1]) * image.height)
            for a, b in ((0, 3), (1, 2))
        ]
        if min(sides) > 0:
            heights.append(sum(sides) / 2)
    if len(heights) < PHOTO_SCALE_MIN_WORDS:
        return None
    heights.sort()
    px_per_pt = heights[len(heights) // 2] / OCR_TEXT_HEIGHT_PT
    return image.width / px_per_pt, image.height / px_per_pt


def _ink_divider(
    grey: np.ndarray, x0: float, x1: float, y0: float, y1: float, slope: float, px_per_pt: float
) -> bool:
    """A thin column of ink between x0 and x1 (pixels, at the middle row) on INK_RULE_ROWS of the
    rows from y0 to y1 widened by INK_RULE_REACH, each row's column moved along the page's slope
    (a divider stands perpendicular to its line), against the page's own grey around it."""
    h, w = grey.shape
    reach = INK_RULE_REACH * (y1 - y0)
    top, bottom = max(0, int(y0 - reach)), min(h, math.ceil(y1 + reach))
    lo, hi = math.floor(x0), math.ceil(x1) + 1
    if bottom - top < 2 or hi <= lo:
        return False
    rows = np.arange(top, bottom)
    # the line rises `slope` (normalised dy/dx): a perpendicular moves -slope px of x per px of y
    shift = np.rint(-slope * (h / w) * (rows - (top + bottom) / 2)).astype(int)
    xs = np.arange(lo, hi)[None, :] + shift[:, None]
    patch = np.where((xs >= 0) & (xs < w), grey[rows[:, None], np.clip(xs, 0, w - 1)], 255)
    span = bottom - top  # the page around the gap: mostly paper, some of the words' ink
    page = grey[top:bottom, max(0, lo - span) : min(w, hi + span)]
    dark = (int(np.median(page)) - patch.astype(np.int16)) >= INK_CONTRAST
    hit = np.concatenate([[False], dark.mean(axis=0) >= INK_RULE_ROWS, [False]])
    starts, ends = np.flatnonzero(hit[1:] & ~hit[:-1]), np.flatnonzero(~hit[1:] & hit[:-1])
    widest = max(1, round(INK_RULE_WIDTH_PT * px_per_pt))
    return bool(np.any(ends - starts <= widest))


def _ocr_divided(
    a: Word,
    b: Word,
    grey: np.ndarray,
    slope: float,
    width_pt: float,
    height_pt: float,
    gap_pt: float = DIVIDER_GAP_PT,
) -> bool:
    """Two OCR words on one line, level and close (the text layer's 1 pt and DIVIDER_GAP_PT),
    with an ink divider in the gap: measured where the two words face each other, a's right edge
    and b's left, so a slanted photo's slope never reads as a step."""
    if a.get("line") != b.get("line") or a.get("hidden") or b.get("hidden"):
        return False
    qa, qb = word_quad(a), word_quad(b)
    if abs(qa[1][1] - qb[0][1]) * height_pt > OCR_LEVEL_PT:
        return False
    ax, bx = (qa[1][0] + qa[2][0]) / 2, (qb[0][0] + qb[3][0]) / 2
    if not 0 <= (bx - ax) * width_pt <= gap_pt:
        return False
    h, w = grey.shape
    tol = DIVIDER_TOL_PT * w / width_pt
    top, bottom = min(qa[1][1], qb[0][1]) * h, max(qa[2][1], qb[3][1]) * h
    return _ink_divider(grey, ax * w - tol, bx * w + tol, top, bottom, slope, w / width_pt)


def _divider_inside(word: Word, grey: np.ndarray, slope: float, width_pt: float) -> bool:
    """An ink divider inside the word's own box: one OCR word over two boxes (a date's year and
    month), which the text layer would have cut (CR-2 B5 on #360): never dollars|cents."""
    q = word_quad(word)
    h, w = grey.shape
    x0, x1 = (q[0][0] + q[3][0]) / 2 * w, (q[1][0] + q[2][0]) / 2 * w
    d = (x1 - x0) * INK_SHRINK
    top, bottom = (q[0][1] + q[1][1]) / 2 * h, (q[3][1] + q[2][1]) / 2 * h
    return _ink_divider(grey, x0 + d, x1 - d, top, bottom, slope, w / width_pt)


def plan_ocr_joins(
    words: list[Word],
    image: Image.Image,
    width_pt: float,
    height_pt: float,
    slope: float,
    gap_pt: float = DIVIDER_GAP_PT,
) -> list[Word]:
    """The divider plan on an OCR page (WF-177 1b): words[i] and words[i + 1] read as dollars and
    their 2-digit cents either side of an ink divider, EXACTLY two boxes (no third digit box
    across a divider on either side, no divider inside either word). Marked as the text layer's
    plan is (#360's `_join` and `_joined`, with the raw text it was made from) BEFORE masking,
    so apply_cuts() joins the pair only while masking left both words whole and unchanged. Then
    ONE word read over a whole box ("52,00000") is planned as that amount (one_word_box, J14)."""
    grey = np.asarray(image.convert("L"))

    def boxes(i: int, j: int) -> bool:
        return (
            i >= 0
            and j < len(words)
            and bool(DIGIT_BOX.fullmatch(str(words[i]["text"])))
            and bool(DIGIT_BOX.fullmatch(str(words[j]["text"])))
            and _ocr_divided(words[i], words[j], grey, slope, width_pt, height_pt, gap_pt)
        )

    for i in range(len(words) - 1):
        a, b = words[i], words[i + 1]
        if not (DOLLARS.fullmatch(str(a["text"])) and CENTS.fullmatch(str(b["text"]))):
            continue
        if not _ocr_divided(a, b, grey, slope, width_pt, height_pt, gap_pt):
            continue
        if boxes(i - 1, i) or boxes(i + 1, i + 2):
            continue
        if any(_divider_inside(x, grey, slope, width_pt) for x in (a, b)):
            continue
        qa, qb = word_quad(a), word_quad(b)
        ba, bb = a["bbox"], b["bbox"]
        box = [min(ba[0], bb[0]), min(ba[1], bb[1]), max(ba[2], bb[2]), max(ba[3], bb[3])]
        fields: dict[str, Any] = {}
        if "quad" in a or "quad" in b:  # the redaction fills the joined word's quad: both boxes
            fields["quad"] = [[round(v, 5) for v in p] for p in (qa[0], qb[1], qb[2], qa[3])]
        if a.get("conf") is not None and b.get("conf") is not None:
            fields["conf"] = min(float(a["conf"]), float(b["conf"]))
        a["_join"] = (a["text"], b["text"], f"{a['text']}.{b['text']}", box, fields)
        b["_joined"] = True
    for w in words:
        if "_join" in w or w.get("_joined"):
            continue
        cents = one_word_box(w, grey, slope, width_pt)
        if cents is not None:
            # planned as a one-piece cut on the raw word, applied by apply_cuts() only while
            # masking left it whole and unchanged, as every plan is
            w["_cut"] = (w["text"], [(cents, list(w["bbox"]))])
    return words


def one_word_box(word: Word, grey: np.ndarray, slope: float, width_pt: float) -> str | None:
    """The word read as one amount ("52,000.00", "123.45") when it is ONE OCR word over a
    dollars|cents box (ONE_WORD_BOX): an ink divider inside it where its cents begin, and no
    other divider inside it from half a character in (a word over three boxes is a date or a
    number, never one amount; a sign or digit merged in from outside the box sits past its own
    divider). Where the cents begin is the share of its characters before them, give or take one
    character: the box's gap only widens a word a little. A number beside a box (a step or line
    number past its border) is a word of its own and is never read here. None: the word stays
    as read."""
    text = str(word["text"])
    m = ONE_WORD_BOX.fullmatch(text)
    if m is None or bool(m["open"] == "(") != bool(m["close"]):
        return None
    if sum(ch.isdigit() for ch in m["dollars"]) > ONE_WORD_MAX_DOLLAR_DIGITS:
        return None
    if "," not in m["dollars"] and len(m["dollars"]) + 2 > ONE_WORD_MAX_PLAIN_DIGITS:
        return None
    if word.get("hidden") or word.get("_turned"):
        return None
    q = word_quad(word)
    h, w = grey.shape
    x0, x1 = (q[0][0] + q[3][0]) / 2 * w, (q[1][0] + q[2][0]) / 2 * w
    top, bottom = (q[0][1] + q[1][1]) / 2 * h, (q[3][1] + q[2][1]) / 2 * h
    span, n = x1 - x0, len(text)
    at = m.start("cents") / n  # where the cents begin, as a share of the word
    lo, hi = x0 + (at - 1 / n) * span, x0 + (at + 1 / n) * span
    # every other divider is searched for from half a character in, never a fixed share of the
    # word: a sign or a stray digit OCR merged in from outside the box ("-|1,234|56", "1|5,000|00")
    # sits past ITS divider, one character from the edge, and the word then stays as read
    # (CR-1 B1 and N1 on #613)
    inner = span / n / 2
    px_per_pt = w / width_pt

    def divider(a: float, b: float) -> bool:
        return _ink_divider(grey, a, b, top, bottom, slope, px_per_pt)

    if not divider(lo, hi) or divider(x0 + inner, lo) or divider(hi, x1 - inner):
        return None
    return f"{m['open']}{m['dollars']}.{m['cents']}{m['close']}"


def _flags(source: str, words: Sequence[Word], rotation: int) -> list[str]:
    flags = []
    if not words:
        flags.append("no_text")
    confs = [float(w["conf"]) for w in words if w.get("conf") is not None]
    if source.startswith("ocr") and confs and sum(confs) / len(confs) < LOW_CONF:
        flags.append("low_conf")
    if rotation:
        flags.append("rotated")
    return flags


def _form_key(field: Any, key: str) -> Any:
    """A form field's own `key`, or its nearest parent's: a group's kids share its /FT and /V."""
    for _ in range(FORM_PARENTS):
        if not isinstance(field, DictionaryObject):
            break
        if key in field:
            return field[key]
        if "/Parent" not in field:
            break
        field = field["/Parent"]
    return None


def _form_answer(widget: DictionaryObject) -> bool:
    """A field a person filled: typed or chosen text, or a ticked box. A digital signature, a
    push button and a field nobody can see aren't answers."""
    shown = _form_key(widget, "/F")
    if isinstance(shown, int) and shown & FORM_UNSEEN:
        return False
    kind = _form_key(widget, "/FT")
    if kind == "/Btn":
        return _form_key(widget, "/AS") not in (None, "/Off")
    return kind in ("/Tx", "/Ch") and _form_key(widget, "/V") not in (None, "", [])


def _draws_text(appearance: Any) -> bool:
    """Whether a field's appearance shows its answer as text. Paths or an image would reach the
    picture with no word under them, so no cover over a SIN (CR-2 on the flattened read)."""
    try:
        data = appearance.get_data()
    except (AttributeError, PyPdfError, ValueError, KeyError, TypeError, NotImplementedError):
        return False  # NotImplementedError: a stream filter pypdf can't decode
    return b"Tj" in data or b"TJ" in data


def _form_pages(data: bytes) -> tuple[set[int], set[int]]:
    """The 1-based pages holding an answer in a form field: those to read flattened, then those
    with an answer that can't be drawn, covered or trusted, which stay unread. A page with one
    that can't be covered or trusted is never flattened, as flattening takes the whole page. A
    tick draws no number, so any appearance will do. After _open_pdf() has checked the file: a
    broken form is no answer, and never fails a page that reads."""
    drawn: set[int] = set()
    unread: set[int] = set()
    uncovered: set[int] = set()
    reader = PdfReader(io.BytesIO(data), strict=False)
    if reader.is_encrypted:
        reader.decrypt("")
    form = _form_key(reader.trailer["/Root"], "/AcroForm")
    if form is None:
        return drawn, unread
    stale = _form_key(form, "/NeedAppearances") == BooleanObject(True)
    for n, page in enumerate(reader.pages, start=1):
        annots = _form_key(page, "/Annots")
        for annot in annots if isinstance(annots, ArrayObject) else ():
            widget = annot.get_object()
            if _form_key(widget, "/Subtype") == "/Widget" and _form_answer(widget):
                seen = _form_key(_form_key(widget, "/AP"), "/N")
                if stale:
                    uncovered.add(n)
                elif seen is None:
                    unread.add(n)
                elif _form_key(widget, "/FT") == "/Btn" or _draws_text(seen):
                    drawn.add(n)
                else:
                    uncovered.add(n)
    return drawn - uncovered, unread | uncovered


def word_quad(word: Word) -> Quad:
    """The word's OCR quad, or its box as a quad (text-layer words are upright)."""
    if word.get("quad"):
        return [list(map(float, p)) for p in word["quad"]]
    x0, y0, x1, y1 = (float(v) for v in word["bbox"])
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


def padded_polygon(
    quad: Quad, width: int, height: int, pad: float = REDACT_PAD
) -> list[tuple[float, float]]:
    """The quad in pixels, grown outwards by `pad` x its line height along both of its own axes."""
    pts = [np.array([p[0] * width, p[1] * height]) for p in quad]
    tl, tr, br, bl = pts
    along = (tr - tl) + (br - bl)
    down = (bl - tl) + (br - tr)
    u = along / (np.linalg.norm(along) or 1.0)
    v = down / (np.linalg.norm(down) or 1.0)
    line_h = (np.linalg.norm(bl - tl) + np.linalg.norm(br - tr)) / 2
    d = max(MIN_PAD_PX, pad * float(line_h))
    grown = [tl - d * u - d * v, tr + d * u - d * v, br + d * u + d * v, bl - d * u + d * v]
    return [(float(p[0]), float(p[1])) for p in grown]


def render_pair(
    image: Image.Image, words: Sequence[Word], widths: Sequence[int] = RENDER_WIDTHS
) -> dict[tuple[str, int], bytes]:
    """PNG bytes per width: the page as is, and with every boxed() word's padded quad filled."""
    out: dict[tuple[str, int], bytes] = {}
    for width in widths:
        scaled = _scaled(image, width)
        out[("unredacted", width)] = _png(scaled)
        out[("redacted", width)] = _png(_redact(scaled, words))
    return out


def _scaled(image: Image.Image, width: int) -> Image.Image:
    """The picture at `width`, its shape kept: the height intake's image_too_large bounded."""
    return image.convert("RGB").resize(
        (width, render_height(image.width, image.height, width)), Image.Resampling.LANCZOS
    )


def star_sideways_digits(words: list[Word]) -> list[Word]:
    """Before masking: a sideways word keeps no digit, so masking never reads a number backwards."""
    for w in words:
        if w.get("_turned") == SIDEWAYS:
            w["text"] = DIGIT.sub("*", str(w["text"]))
    return words


def star_turned_digits(words: list[Word]) -> list[Word]:
    """Drop the reader's `_turned` and `_rise` marks; a turned word that masking did not catch
    keeps no digit. Over-masks a turned amount or date: the original stays viewable through the
    reveal path. A boxed word on a vertical OCR line stores its line's quad (`_fill`, WF-168), so
    the render, a redraw and Show's burn-in cover the whole line: its own box may be mirrored."""
    for w in words:
        w.pop("_rise", None)
        w.pop("_line", None)  # mark_ocr_sideways drops it; never stored either way
        fill = w.pop("_fill", None)
        if w.pop("_turned", False) and "mask" not in w:
            w["text"] = DIGIT.sub("*", str(w["text"]))
        if fill is not None and boxed(w):
            w["quad"] = fill
    return words


def mask_page(words: list[Word], master_key: bytes, firm_id: str, page_no: int) -> list[Word]:
    """A page's words as stored: masked, turned digits starred, the divider plan's cuts and joins
    applied, then the same detector over those final words, ALWAYS (N5's follow-ups, Part C). Each
    step after masking changes text, and the stored re-mask (L1's R1-A) reads only the result: a
    turned digit word starred beside "1987|08" "16" lifted the split rule's longer-run exclusion,
    so the stored re-mask masked a date of birth the reader had left, and the two disagreed. It
    can only add masks; grow=False, as this reading's masks are its own (product ruling (a) on N5)."""
    return read_page_words(words, master_key, firm_id, page_no)[0]


def read_page_words(
    words: list[Word], master_key: bytes, firm_id: str, page_no: int
) -> tuple[list[Word], list[str]]:
    """mask_page's words, and the page's quality flags from masking: GUARD_FLAG when a run the
    last guard would refuse was masked as a SIN (F1b (b)), so the review says a number is hidden."""
    masked = star_turned_digits(mask_words(words, master_key, firm_id).words)
    masked, _ = apply_cuts(masked, page_no)
    masked, repaired = remask_words(masked, master_key, firm_id, grow=False)
    return masked, [GUARD_FLAG] if any(r.get("rule") == GUARD_RULE for r in repaired) else []


def boxed(word: Word) -> bool:
    """Filled in a redacted render: a word that shows stars, masked or a turned number
    star_turned_digits() hid (hidden, with starred digits). Stored words keep no matrix, so the
    stars are the sign, and a redraw from stored words boxes the same words: a number shown as
    printed carries a mask and no stars, and an old stored page keeps its boxes (10-31).
    Other hidden words are NOT boxed: upright text hidden behind a picture or a printed area would
    take that visible content with it (PM). A SIN is boxed whatever its text shows, fail closed."""
    mask = word.get("mask")
    if isinstance(mask, dict) and mask.get("kind") == "sin":
        return True
    return ("mask" in word or bool(word.get("hidden"))) and "*" in str(word.get("text", ""))


def _redact(scaled: Image.Image, words: Sequence[Word]) -> Image.Image:
    img = scaled.copy()
    draw = ImageDraw.Draw(img)
    for w in words:
        if boxed(w):
            draw.polygon(padded_polygon(word_quad(w), img.width, img.height), fill=(0, 0, 0))
    return img


def _png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=False)
    return buf.getvalue()


class EncryptedPdf(ValueError):
    """A PDF that needs a real password to read: reason code `encrypted_pdf`, as L1's intake."""

    reason = "encrypted_pdf"


class PageTooLarge(ValueError):
    """A page that would render past the image pixel cap: reason `page_too_large`, as intake."""

    reason = "page_too_large"


class ImageTooLarge(ValueError):
    """A photo past the pixel cap, or whose renders would be (WF-160): `image_too_large`."""

    reason = "image_too_large"


class TooManyPages(ValueError):
    """More pages than the cap, counted by the parser that renders them (CR-2 N16)."""

    reason = "too_many_pages"


def _check_render(page: pdfium.PdfPage, limits: Limits) -> None:
    """Right before a render: pdfium's own size is the bitmap's, render(scale) of get_size."""
    if page_too_large(float(page.get_width()), float(page.get_height()), 1.0, limits):
        raise PageTooLarge("page_too_large")


def _check_bitmap(image: Image.Image, limits: Limits) -> Image.Image:
    """After the render and before any resize: the bitmap's exact size, which _scaled resizes."""
    if image_too_large(image.width, image.height, limits):
        raise PageTooLarge("page_too_large")
    return image


_EXIF_ORIENTATION = 0x0112
_QUARTER_TURNS = (5, 6, 7, 8)  # the EXIF values that swap a photo's width and height


def _open_photo(data: bytes, limits: Limits) -> Image.Image:
    """A photo, its size checked from the header before its pixels are decoded (WF-160)."""
    image = Image.open(io.BytesIO(data))
    # A phone keeps its turn in the EXIF Orientation tag, not in the pixels (#515). Pillow doesn't
    # apply it, so a photo taken upright would be read sideways. The size rule is not symmetric (50
    # times wider than tall, only 12.5 times taller than wide), so it is judged on the upright size.
    quarter_turn = image.getexif().get(_EXIF_ORIENTATION) in _QUARTER_TURNS
    width, height = (image.height, image.width) if quarter_turn else (image.width, image.height)
    if image_too_large(width, height, limits):
        image.close()
        raise ImageTooLarge("image_too_large")
    image.load()
    upright = ImageOps.exif_transpose(image)
    if upright is not image:
        image.close()
    return upright


def _open_pdf(data: bytes, limits: Limits) -> pdfium.PdfDocument:
    """Open with the EMPTY user password, exactly as L1's intake worker checks it (CR-1 F1 on #39).
    An owner password only restricts printing or copying (common on statements), so such a file
    reads normally; one that needs a real password raises EncryptedPdf before any parse.

    Then intake's other two refusals again, before any render (WF-160, CR-2 B4 and N16): the page
    count by pypdf and by pdfium, and every page's declared size (the larger of its MediaBox and
    CropBox, times UserUnit) under the same rule intake uses."""
    reader = PdfReader(io.BytesIO(data), strict=False)
    if reader.is_encrypted:
        try:
            opened = reader.decrypt("") is not PasswordType.NOT_DECRYPTED
        except NotImplementedError:  # an encryption method pypdf can't open
            opened = False
        if not opened:
            raise EncryptedPdf("encrypted_pdf")
    if len(reader.pages) > limits.max_pdf_pages:
        raise TooManyPages("too_many_pages")
    for page in reader.pages:
        boxes = (page.mediabox, page.cropbox)
        width = max(abs(float(b.width)) for b in boxes)
        height = max(abs(float(b.height)) for b in boxes)
        if int(page.rotation) % 180 == 90:  # drawn on its side, as intake checks it
            width, height = height, width
        if page_too_large(width, height, float(page.user_unit), limits):
            raise PageTooLarge("page_too_large")
    pdf = pdfium.PdfDocument(data, password="")
    if len(pdf) > limits.max_pdf_pages:
        pdf.close()
        raise TooManyPages("too_many_pages")
    if len(reader.pages) != len(pdf):  # WF-48: the job's batches come from pypdf's count
        pdf.close()
        raise ValueError("the parsers count different pages")
    return pdf


def _flat_bytes(data: bytes, pages: Iterable[int], limits: Limits) -> tuple[bytes, set[int]]:
    """The file with the form answers on `pages` (1-based) drawn into those pages, as a viewer
    shows them, and the pages that took. A copy in memory: the stored original, whose hash is the
    document, never changes. pdfium copies each field's own appearance; no form environment
    starts and no script runs."""
    pdf = _open_pdf(data, limits)
    done: set[int] = set()
    try:
        sizes = [pdf.get_page_size(i) for i in range(len(pdf))]
        for n in pages:
            page = pdf[n - 1]
            if pdfium_c.FPDFPage_Flatten(page, pdfium_c.FLAT_NORMALDISPLAY) == (
                pdfium_c.FLATTEN_SUCCESS
            ):
                done.add(n)
            page.close()
        out = io.BytesIO()
        pdf.save(out)
    finally:
        pdf.close()
    flat = out.getvalue()
    check = _open_pdf(flat, limits)
    try:
        if [check.get_page_size(i) for i in range(len(check))] != sizes:
            raise ValueError("a flattened form changed its pages")
    finally:
        check.close()
    return flat, done


def page_pdf(
    data: bytes, page_no: int, words: Sequence[Word], limits: Limits | None = None
) -> bytes:
    """The PDF a stored page was read from: the upload itself, or that same flattened copy. A
    reading from before flattening keeps the upload: drawing the answers into it now would show
    what its words never covered."""
    if not any(w.get("flat") for w in words):
        return data
    return _flat_bytes(data, [page_no], limits or Limits())[0]


def page_image(
    data: bytes,
    media_type: str,
    page_no: int,
    limits: Limits | None = None,
    words: Sequence[Word] = (),
) -> Image.Image:
    """The page as read_document saw it (PDF pages at OCR_DPI, a photo as is), given its stored
    `words` where it was read flattened. Worker only.
    Show and Copy pass no limits yet, so they check the default caps (WF-160 follow-up)."""
    caps = limits or Limits()
    if media_type in IMAGE_TYPES:
        return _open_photo(data, caps)
    if media_type != "application/pdf":
        raise ValueError(f"unsupported media type {media_type!r}")
    pdf = _open_pdf(page_pdf(data, page_no, words, caps), caps)
    try:
        ppage = pdf[page_no - 1]
        _check_render(ppage, caps)
        page: Image.Image = ppage.render(scale=OCR_DPI / 72).to_pil()
        return _check_bitmap(page, caps)
    finally:
        pdf.close()


def redact_render(
    data: bytes,
    media_type: str,
    page_no: int,
    words: Sequence[Word],
    widths: Sequence[int] = RENDER_WIDTHS,
) -> dict[int, bytes]:
    """The redacted PNG set of one page, re-made from (corrected) words: after an F1 repair L3's
    job stores these for the NEW reading and deletes the superseded set (product ruling 2026-10-19).
    Renders the original file, so it runs only in the worker."""
    image = page_image(data, media_type, page_no, words=words)
    return {width: _png(_redact(_scaled(image, width), words)) for width in widths}


def read_document(
    data: bytes,
    media_type: str,
    master_key: bytes,
    firm_id: str,
    *,
    ocr: OcrEngine | None = None,
    widths: Sequence[int] = RENDER_WIDTHS,
    limits: Limits | None = None,
    first_page: int = 1,
    last_page: int | None = None,
) -> list[PageReading]:
    """Read every page of a PDF (or one JPEG/PNG photo). OCR only where there is no text layer.
    `limits`: the firm's upload caps (the job passes them); None is the defaults.
    `first_page`..`last_page` (1-based, inclusive; None is the last): one batch of the job's
    (WF-48), each in its own child with its own deadline. The whole file's checks still run on
    every batch; only the pages in range are rendered and read. A range past the file's end is
    an error, never a shorter reading."""
    engine = ocr
    pages: list[PageReading] = []
    caps = limits or Limits()
    if first_page < 1 or (last_page is not None and last_page < first_page):
        raise ValueError("pages must be 1-based and in order")
    if media_type in IMAGE_TYPES:
        if first_page > 1:
            return pages  # a photo is page 1 only
        image = _open_photo(data, caps)
        engine = engine or RapidOcrEngine()
        items, sideways_flags = mark_ocr_sideways(_ocr_items(engine, image, 1), image.size)
        turned = "page_turned_unread" in sideways_flags
        found, unread_flags = unread_ink(engine, image, 1, items, turned=turned)
        sideways_flags = list(dict.fromkeys([*sideways_flags, *unread_flags]))
        # A photo has no physical size: points assume 200 dpi, so boxes and renders stay consistent.
        width_pt, height_pt = image.width * 72 / OCR_DPI, image.height * 72 / OCR_DPI
        words = _photo_words([*items, *found], image)
        masked, mask_flags = read_page_words(words, master_key, firm_id, 1)
        if found:
            alone = read_page_words(_photo_words(items, image), master_key, firm_id, 1)
            masked, mask_flags = keep_base_masks(1, found, alone, (masked, mask_flags), flat=False)
        source = "ocr:rapidocr" if masked else "none"
        pages.append(
            PageReading(
                1,
                width_pt,
                height_pt,
                0,
                source,
                masked,
                _flags(source, masked, 0) + sideways_flags + mask_flags,
                render_pair(image, masked, widths),
            )
        )
        return pages
    if media_type != "application/pdf":
        raise ValueError(f"unsupported media type {media_type!r}")
    pdf = _open_pdf(data, caps)
    try:
        drawn, unread = _form_pages(data)
        if drawn:
            pdf.close()
            data, flattened = _flat_bytes(data, drawn, caps)
            unread |= drawn - flattened  # a page pdfium wouldn't take: said, never silent
            drawn = flattened
            pdf = _open_pdf(data, caps)
        with pdfplumber.open(io.BytesIO(data), password="") as plumber:
            if len(plumber.pages) != len(pdf):
                raise ValueError("the two parsers count different pages")
            last = len(pdf) if last_page is None else last_page
            if last > len(pdf) or first_page > last:
                raise ValueError("pages must be 1-based and in order")
            for n in range(first_page, last + 1):  # pages outside the batch: never rendered or read
                page, ppage = pdf[n - 1], plumber.pages[n - 1]
                rotation = int(page.get_rotation())
                width_pt, height_pt = float(page.get_width()), float(page.get_height())
                _check_render(page, caps)  # a refusal, never an unsupported_page: before the try
                try:
                    image = page.render(scale=OCR_DPI / 72).to_pil()
                except Exception:
                    pages.append(
                        PageReading(
                            n, width_pt, height_pt, rotation, "none", [], ["unsupported_page"]
                        )
                    )
                    continue
                _check_bitmap(image, caps)  # its exact size, before mark_hidden or _scaled
                layer = _text_layer_words(ppage)
                items, extra_flags = mark_hidden(
                    [item for item, _, _ in layer],
                    image,
                    height_pt,
                    [a for _, a, _ in layer],
                    [g for _, _, g in layer],
                )
                sideways = sum(1 for *_, e in items if e.get("_turned") == SIDEWAYS)
                source = "pdf_text"
                # Only VISIBLE words make a text layer (CR-2 B1 on #87): a scan under an invisible
                # layer of 5+ words would otherwise skip OCR and read as a blank page.
                added: list[Item] = []  # a second pass's words: a scan's unread ink, or pictures
                if not _plausible([i for i in items if not i[3].get("hidden")]):
                    engine = engine or RapidOcrEngine()
                    items, source = _ocr_items(engine, image, n), "ocr:rapidocr"
                    items, ocr_flags = mark_ocr_sideways(items, image.size)  # WF-124
                    turned = "page_turned_unread" in ocr_flags
                    added, unread_flags = unread_ink(engine, image, n, items, turned=turned)
                    extra_flags = list(dict.fromkeys([*extra_flags, *ocr_flags, *unread_flags]))
                elif 2 * sideways > len(items):
                    # value-free: the review screen says the page is sideways and its numbers
                    # hidden until WF-121 can read it
                    extra_flags = [*extra_flags, "page_turned_unread"]
                if source == "pdf_text":  # its pictures and notes, beside its text (#734)
                    canvas = picture_canvas(image, items, drawn_regions(ppage))
                    if canvas is not None:
                        engine = engine or RapidOcrEngine()
                        added, picture_flags = pictured_items(engine, canvas, n, items)
                        extra_flags = list(dict.fromkeys([*extra_flags, *picture_flags]))
                scan, flat, size_pt = source == "ocr:rapidocr", n in drawn, (width_pt, height_pt)
                words = _page_words(n, [*items, *added], image, size_pt, scan=scan, flat=flat)
                masked, mask_flags = read_page_words(words, master_key, firm_id, n)
                if added:
                    own_words = _page_words(n, items, image, size_pt, scan=scan, flat=flat)
                    masked, mask_flags = keep_base_masks(
                        n,
                        added,
                        read_page_words(own_words, master_key, firm_id, n),
                        (masked, mask_flags),
                        flat=flat,
                    )
                if not masked:
                    source = "none"  # no words from either: an empty page, never a failure (0017)
                pages.append(
                    PageReading(
                        n,
                        width_pt,
                        height_pt,
                        rotation,
                        source,
                        masked,
                        _flags(source, masked, rotation)
                        + extra_flags
                        + mask_flags
                        + (["form_values_unread"] if n in unread else []),
                        render_pair(image, masked, widths),
                        drawn_shapes(ppage, masked) if source == "pdf_text" else None,
                    )
                )
    finally:
        pdf.close()
    return pages
