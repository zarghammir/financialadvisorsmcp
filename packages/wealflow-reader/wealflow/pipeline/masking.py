"""Identifier masking for page words (WF-49; rules in docs/fields/v0.yaml `masking_detector`).

What is masked:
- a SIN anywhere as one unbroken 9-digit token that passes Luhn (OCR look-alikes O/o->0, I/l/|->1,
  S->5, B->8 mapped first). A labelled 9-digit group that fails Luhn is masked too.
- a SIN split 3-3-3 (over adjacent tokens, or inside one token as "046 454 286" /
  "046-454-286") only with context (CR-2 pre-read, product ruling 10-19:
  about 1 in 10 runs of three 3-digit numbers pass Luhn, and a masked amount is lost data):
  (a) a SIN label on the same line or the line above, or (b) the three tokens sit at normal word
  gaps (a gap over 2x the line's normal gap is a table-column break) with no currency marker
  next to them ($, CAD, a ",dd"/".dd" tail, %). Also split across two lines right after a
  label (F3).
- a SIN WRAPPED over three consecutive lines, one bare 3-digit group on each (WF-123): in one
  column, straight or skewed (each group overlapping the one above it sideways, WF-156; read top
  to bottom) or as a staircase (read left to right, so a line that rises as it
  reads is joined in reading order). With a SIN label just before the first group it is masked
  whatever its checksum; with none, only when the joined digits pass Luhn. Unlabelled, this is
  deliberately STRICTER than the one-line rule above, which leaves a plain 3-3-3 run alone when
  its tokens don't sit at normal word gaps (fail closed, PM; the one-line case is an owner
  question on the pilot gate).
- a SIN label glued to its first group ("SIN:046 454 286", "SIN046-454-286", "NAS046454286",
  "SIN:046" wrapped onto the next lines) is a SIN first, whatever its checksum, before any
  account rule can take it as the value below a label (WF-123: "SIN046454286" was stored as an
  account number showing 4 digits). Unlabelled, a wrapped run counts only when it is isolated.
- account and policy numbers: only after a label, on the same line or in the cell below it.
  After a bare one-word label on its own line, spaced digit groups count as one value when they
  reach 6 digits together ("Account 555 123 456", WF-125).

What is NOT a SIN (F2): a 9-digit root in a business-number context (a BN label, the RP/RT/RC
program suffix, or T4 box 54): real CRA business numbers pass Luhn. Every business number is
masked as kind `business_number`, hashed over its 9-digit ROOT, so a bare root and the RP0001 and
RT0001 accounts of one business are one identifier (WF-166, PM R1): a BARE root (the 9 digits as
their own word or words) shows its last 4 ("****4567"), so no SIN-shaped run reaches storage (PM
ruling on WF-104: L3's SIN backstop checks the page text and the joined words, by shape only); a
FULL 15-character BN ("081234567RP0001", in one word or with the program account as the next
word) shows the same "****4567", its program account masked too (PM R1 (B): the stored tail is
a bare root's, and facts' CHECK allows no more).

Each masked word keeps its box, gets masked text and `mask = {kind, hash, group}` (group =
"g-<first word id>" of the value, also for a one-word value; L3 uses the same), where hash is
HMAC-SHA256(firm key, "<kind>:<normalised value>") and firm key = HKDF-SHA256(master key,
info = "wealflow-identifier:" + firm_id). The raw value lives only in memory here.
"""

from __future__ import annotations

import contextlib
import contextvars
import datetime as dt
import hashlib
import hmac
import itertools
import logging
import re
import statistics
import unicodedata
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from itertools import product, zip_longest
from typing import Any

Word = dict[str, Any]
log = logging.getLogger(__name__)

SIN_LABELS = (
    "sin",
    "s.i.n.",
    "social insurance number",
    "social insurance no",
    "nas",
    "n.a.s.",
    "numero d'assurance sociale",
    "no d'assurance sociale",
    "box 12",
    "case 12",
)
# What a date comb's caption says: a date of birth or a form's date order. Never a bare "date".
DATE_LABELS = (
    "birth",
    "naissance",
    "year month day",
    "annee mois jour",
)
ACCOUNT_LABELS = (
    "account number",
    "account no",
    "account #",
    "acct",
    "account",
    "numero de compte",
    "no de compte",
    "compte",
    # A mortgage's or a loan's number (C1b's report; N5 Part C). Full phrases only: a bare
    # "mortgage", "loan" or "pret" would take the amount after "Montant initial du pret".
    "mortgage number",
    "mortgage no",
    "mortgage #",
    "loan number",
    "loan no",
    "loan #",
    "numero de pret",
    "numero du pret",
    "no de pret",
    "no du pret",
    "numero d'hypotheque",
    "no d'hypotheque",
)
POLICY_LABELS = (
    "policy number",
    "policy no",
    "policy #",
    "contract number",
    "contract no",
    "policy",
    "contract",
    "numero de police",
    "no de police",
    "police",
    "contrat",
)
# Words that name a number as something other than a SIN, beside the account and policy labels
# (#800). Only read to keep a SIN fingerprint off nine digits that pass the check digit by
# chance; no rule that hides a number reads this list.
REFERENCE_LABELS = (
    "reference number",
    "reference no",
    "reference #",
    "reference",
    "ref no",
    "ref #",
    "ref",
    "numero de reference",
    "no de reference",
)
OTHER_NUMBER_LABELS = ACCOUNT_LABELS + POLICY_LABELS + REFERENCE_LABELS
# One of those words alone ("account", "policy", "compte", "reference") also sits inside a SIN's
# own label: "SIN of account holder", "NAS du titulaire du compte" (#806). A label that says
# "number" ("account number", "numero de police", "ref no") names a number of its own.
OTHER_NUMBER_WORDS = tuple(label for label in OTHER_NUMBER_LABELS if " " not in label)
OTHER_NUMBER_NAMES = tuple(label for label in OTHER_NUMBER_LABELS if " " in label)
BN_LABELS = (
    "bn",
    "business number",
    "numero d'entreprise",
    "employer's account number",
    "numero de compte de l'employeur",
    "box 54",
    "case 54",
)
CURRENCY = {"$", "CAD", "USD", "US$", "CA$", "C$", "$CA", "$US", "EUR", "€", "%"}
MONEY_WORDS = {"dollars", "dollar", "cents", "piastres"}  # an amount written out after its digits
FULL_BN_TAIL = re.compile(r"(RP|RT|RC|RR|RZ|RM)\d{4}(?![0-9A-Za-z])", re.IGNORECASE)
# a full BN as one word, separators dropped: the root (look-alikes mapped later), the program
FULL_BN = re.compile(r"([0-9OoIl|SB]{9})(?i:RP|RT|RC|RR|RZ|RM)[0-9]{4}")
GLUED_RUN = re.compile(r"(?<![0-9])([0-9]{9})(?![0-9])")
DECIMAL_TAIL = re.compile(r"^[.,]\d{2}$")
# a SIN label glued to its first group (or to all three), "-" separators and a trailing "-" join
LABEL_HEAD = re.compile(r"^(?:s\.?i\.?n|n\.?a\.?s)\.?[:#\-]?([0-9]{3}(?:-?[0-9]{3}){0,2})-?$")
GROUP_PART = re.compile(r"^[0-9]{3}(?:-?[0-9]{3}){0,2}-?$")
GROUP = re.compile(r"^[0-9]{3}$")
WRAP_GAP = 2.5  # successive wrapped groups at most this many group heights apart
HEADER_LINES = 3  # a label above a wrapped run may itself wrap over this many lines
COLUMN_GAP = 2.0  # a gap over 2x the line's normal word gap is a column break
BN_SUFFIX = re.compile(r"^(RP|RT|RC|RR|RZ|RM)\d{4}$")
LOOKALIKES = str.maketrans({"O": "0", "o": "0", "I": "1", "l": "1", "|": "1", "S": "5", "B": "8"})
# Separators a number can carry besides "-", "." and white space (CR-2 on #210): Word's
# autocorrect turns "-" into an en dash, and pasted or OCR'd text brings the rest. Each folds to
# "-", ONE character for one, so a position found in folded text is the same in the original.
# Unicode white space (NBSP, thin and figure spaces) already matches `\s`.
_SEPARATOR_CODES = (
    0x00AD,  # soft hyphen
    0x2010,  # hyphen
    0x2011,  # non-breaking hyphen
    0x2012,  # figure dash
    0x2013,  # en dash (Word's autocorrect)
    0x2014,  # em dash
    0x2015,  # horizontal bar
    0x2043,  # hyphen bullet
    0x2212,  # minus sign
    0x2E3A,  # two-em dash
    0x2E3B,  # three-em dash
    0xFE58,  # small em dash
    0xFE63,  # small hyphen-minus
    0xFF0D,  # fullwidth hyphen-minus
    0x002F,  # slash
    0x2044,  # fraction slash
    0x2215,  # division slash
    0xFF0F,  # fullwidth solidus
    0x200B,  # zero-width space
    0x200C,  # zero-width non-joiner
    0x200D,  # zero-width joiner
    0x2060,  # word joiner
    0xFEFF,  # zero-width no-break space (BOM)
)
OTHER_SEPARATORS = "".join(chr(c) for c in _SEPARATOR_CODES)
_SEPARATOR_FOLD = {ord(c): "-" for c in OTHER_SEPARATORS}
# Joiners that are a separator only BETWEEN two digits (CR-2 N3 on #210): elsewhere they mean
# something, so they are left alone. ":" ends a label ("SIN:"), "*" is a mask ("****2093"), "'"
# is a possessive ("employer's"). Not "|": between digits it is a look-alike "1" (LOOKALIKES),
# and not ",": commas carry money, so only the SIN-shaped class reads them.
_DIGIT_JOINER_CODES = (
    0x005F,  # underscore
    0x002A,  # asterisk
    0x003A,  # colon
    0x002B,  # plus sign
    0x0027,  # apostrophe
    0x2019,  # right single quotation mark (a curly apostrophe)
    0x00B7,  # middle dot
    0x2022,  # bullet
)
DIGIT_JOINERS = "".join(chr(c) for c in _DIGIT_JOINER_CODES)
# A prompt's word id ("p1-w123:", or "w123:" in short tags) is matched first and kept whole: its
# colon is not a joiner, or "p1-w123:456789" would read as the run 123-456-789.
_JOINED_DIGITS = re.compile(
    rf"(\b(?:p[0-9]+-)?w[0-9]+:)|(?<=[0-9])[{re.escape(DIGIT_JOINERS)}](?=[0-9])"
)
# "|" between 3-3-3 groups folds to "-": a reading rule for every caller of this fold (PM on
# WF-141), since read as look-alikes "ddd|ddd|ddd" is 10 or more digits and no SIN: locate_run,
# repair_words, an upload name's SIN check and identifier matching read it so. One for one.
_BAR_GAP = r"(?:\||\s*-\s*|\s?,\s?|[\s.])?"
_BARRED_SIN = re.compile(rf"(?<![0-9])[0-9]{{3}}{_BAR_GAP}[0-9]{{3}}{_BAR_GAP}[0-9]{{3}}(?![0-9])")


def fold_number_chars(text: str) -> str:
    """`text` with every separator in OTHER_SEPARATORS made "-", every decimal digit of any
    script (a fullwidth or Arabic-Indic digit) made its ASCII digit, and then every DIGIT_JOINERS
    character between two digits made "-" (and "|" in "ddd|ddd-ddd"): one character for one, so
    indexes still match `text`. Detection reads numbers only through this (CR-2 on #210)."""
    folded = text.translate(_SEPARATOR_FOLD)
    if not folded.isascii():
        folded = "".join(
            str(unicodedata.decimal(c)) if c.isdecimal() and not c.isascii() else c for c in folded
        )
    folded = _JOINED_DIGITS.sub(lambda j: j.group(1) or "-", folded)
    return _BARRED_SIN.sub(lambda b: b.group().replace("|", "-"), folded)


class UnmaskedIdentifier(Exception):
    """Fail-closed: an identifier-shaped value was about to leave the pipeline unmasked."""

    code = "UNMASKED_IDENTIFIER"

    def __init__(self, where: str) -> None:
        super().__init__(
            f"{self.code}: an unmasked identifier was found in {where} (value not shown)"
        )
        # what a paid model call that led here spent (an ExtractCost), set by the extract step;
        # None when no call was made. Never a value from the page (CR-1 on #146).
        self.cost: object | None = None


# -- keys --------------------------------------------------------------------------------------


def firm_key(master_key: bytes, firm_id: str) -> bytes:
    """HKDF-SHA256 (RFC 5869), no salt, 32 bytes: one key per firm, so hashes never link firms."""
    prk = hmac.new(b"\x00" * 32, master_key, hashlib.sha256).digest()
    info = b"wealflow-identifier:" + firm_id.encode()
    return hmac.new(prk, info + b"\x01", hashlib.sha256).digest()


def identifier_hash(key: bytes, kind: str, value: str) -> str:
    normalised = re.sub(r"[^0-9A-Za-z]", "", value).upper()
    return hmac.new(key, f"{kind}:{normalised}".encode(), hashlib.sha256).hexdigest()


# The CRM reader's SIN fingerprints (#671): while whole_sin_hashes() is open, the hash of each
# whole SIN masked in this context, its mask marked "whole". Outside one, masks are as before.
_whole_sins: contextvars.ContextVar[set[str] | None] = contextvars.ContextVar(
    "whole_sins", default=None
)


@contextlib.contextmanager
def whole_sin_hashes() -> Iterator[set[str]]:
    """The keyed hashes of every whole SIN masked inside the block: nine digits, a good check
    digit and a settled order. A partial, misread or unsettled one has none, as its hash would
    name no real SIN. Hashes only: the digits never leave masking."""
    found: set[str] = set()
    token = _whole_sins.set(found)
    try:
        yield found
    finally:
        _whole_sins.reset(token)


def _note_whole_sin(h: str, value: str, settled: bool = True) -> dict[str, bool]:
    """Notes a whole SIN's hash, and returns what its own mask then carries: a fingerprint goes
    only to the words of the finding that earned it, never to a word that holds the same hash
    from a longer number or from a reading that was not kept (CR-2 N1 on #776)."""
    found = _whole_sins.get()
    plain = re.sub(r"[^0-9A-Za-z]", "", value)
    if found is not None and settled and len(plain) == 9 and plain.isdigit() and luhn_ok(plain):
        found.add(h)
        return {"whole": True}
    return {}


# -- small helpers ------------------------------------------------------------------------------


def luhn_ok(digits: str) -> bool:
    if not digits.isascii():  # a superscript or circled digit passes isdigit; int() refuses it
        return False
    total = 0
    for i, ch in enumerate(reversed(digits)):
        x = int(ch)
        if i % 2:
            x *= 2
            if x > 9:
                x -= 9
        total += x
    return total % 10 == 0


def _fold(text: str) -> str:
    """Lower case, accents removed, curly apostrophes straightened."""
    text = unicodedata.normalize("NFKD", text.replace("\u2019", "'"))
    return "".join(c for c in text if not unicodedata.combining(c)).lower()


def _digits(text: str) -> str:
    """Digits of a token after the look-alike map, or '' when it is not number-like."""
    core = re.sub(r"[\s\-.,]", "", fold_number_chars(text))
    if not core:
        return ""
    mapped = core.translate(LOOKALIKES)
    if not mapped.isdigit():
        return ""
    # A word like "SIB" must not become a number: require a real digit majority.
    real = sum(c.isdigit() for c in core)
    return mapped if real * 2 > len(core) else ""


def mask_sin_text(digits: str) -> str:
    """A SIN as shown and stored: no digit at all. Only its keyed hash
    is kept, for matching; the picture's box and the audited Show crop are the way to read it."""
    return "***-***-***"


def mask_tail(value: str) -> str:
    """An account, policy or business number as shown: '****' plus its last min(4, len // 2)
    letters and digits, and NONE when it has under 5 (product ruling with L3, CR-1 on #26): a short
    number must never be readable whole. 'QL-4471-2093' -> '****2093', '123456' -> '****456',
    '12345' -> '****45', '1234' -> '****'."""
    chars = re.sub(r"[^0-9A-Za-z]", "", value).upper()
    keep = 0 if len(chars) < 5 else min(4, len(chars) // 2)
    return "****" + (chars[-keep:] if keep else "")


mask_tail4 = mask_tail  # the old name, kept for callers on other branches


# -- detection ----------------------------------------------------------------------------------


@dataclass
class Finding:
    kind: str  # sin | policy_number | account_number | business_number
    word_ids: list[str]
    value: str  # raw, in memory only; never logged or returned by the masking API
    checksum_failed: bool = False
    partial: bool = False  # fewer than 9 digits after a SIN label: no digit is shown (WF-126)
    # a wrapped SIN whose order the page can't settle: no digit is shown (WF-156b, CR-2)
    no_tail: bool = False
    # a full BN's program account is its own (last) word, masked "****"; `value` is the root
    program_word: bool = False
    # a comb (one digit or a few per printed cell, WF-177): every cell word is masked, no digit
    comb: bool = False
    # a labelled comb's black box starts here (its label's left edge): see CombRun.reach
    cover_x0: float | None = None
    cover_x1: float | None = None  # and ends no earlier than here (9 pitches on)
    # an unlabelled split root read as a business number (M1) that main read as a SIN: the words
    # main hid. The stored re-mask, SIN only, writes main's finding from them (CR-2 on #413)
    sin_ids: list[str] | None = None


@dataclass
class MaskResult:
    words: list[Word]
    findings: list[tuple[str, list[str], bool]] = field(
        default_factory=list
    )  # kind, ids, checksum_failed


def _lines(words: Sequence[Word]) -> list[list[int]]:
    out: dict[str, list[int]] = {}
    for i, w in enumerate(words):
        out.setdefault(str(w.get("line", "")), []).append(i)
    return list(out.values())


def _label_end(folded: list[str], labels: Iterable[str]) -> list[tuple[int, int]]:
    """(start, end) token spans where a label phrase occurs (trailing ':', '#', '.' ignored; a
    phrase's own '#' matches a '#' token: "Mortgage # 4471")."""
    spans = []
    toks = [t.rstrip(":#.") for t in folded]
    for label in sorted(labels, key=lambda s: -len(s.split())):
        parts = label.split()
        for i in range(len(toks) - len(parts) + 1):
            if all(
                toks[i + j] == parts[j].rstrip(".") or folded[i + j].rstrip(":") == parts[j]
                for j in range(len(parts))
            ):
                spans.append((i, i + len(parts)))
    return spans


def _has_label(text: str, labels: Iterable[str]) -> int:
    """The end position of the LAST label occurrence in text (word-bounded), or -1."""
    best = -1
    for lbl in labels:
        for m in re.finditer(rf"(?:^|\W)({re.escape(lbl)})(?=\W|$)", text):
            best = max(best, m.end(1))
    return best


def _bn_line(words: Sequence[Word], line: list[int]) -> bool:
    """A BN label anywhere on the line: only used to stop an account label on that line from
    taking the business number as an account number ("Employer's account number")."""
    folded = " ".join(_fold(str(words[i]["text"])) for i in line)
    return _has_label(folded, BN_LABELS) >= 0


def _cell_above(words: Sequence[Word], idxs: list[int], above: list[int]) -> str:
    """The label cell over a run, folded: the words over it on the line above, plus the next few
    to the right (a label is left-aligned over its value and may run past it: "Business
    Number")."""
    x0 = min(words[i]["bbox"][0] for i in idxs)
    x1 = max(words[i]["bbox"][2] for i in idxs)
    row = sorted(above, key=lambda i: words[i]["bbox"][0])
    hits = [k for k, i in enumerate(row) if words[i]["bbox"][0] < x1 and words[i]["bbox"][2] > x0]
    cell = row[hits[0] : hits[-1] + 4] if hits else []
    return " ".join(_fold(str(words[i]["text"])) for i in cell)


def _sin_labelled(words: Sequence[Word], i: int, line: list[int], above: list[int] | None) -> bool:
    """A SIN label LOCAL to this word, as _bn_context reads a BN label: in the 1-3 words right
    before it with no BN label nearer, or in the cell right above it with no BN label there."""
    start = line.index(i)
    before = " ".join(_fold(str(words[j]["text"])) for j in line[max(0, start - 3) : start])
    sin_at, bn_at = _has_label(before, SIN_LABELS), _has_label(before, BN_LABELS)
    if sin_at >= 0 or bn_at >= 0:
        return sin_at > bn_at
    text = _cell_above(words, [i], above) if above else ""
    return _has_label(text, SIN_LABELS) >= 0 and _has_label(text, BN_LABELS) < 0


S50_LINE_CODES = frozenset({"100", "200", "300", "350", "400", "500"})


def _s50_code_row(words: Sequence[Word], line: list[int]) -> bool:
    """Schedule 50's row of line codes, where "300" heads the SIN column. Some returns print the
    codes with no words over them. The row must hold 350, the trust-number code, which no other
    schedule's table prints beside 300 (on Schedule 9, 300 is the business number), and at least
    four of the six codes."""
    codes = {str(words[i]["text"]).strip() for i in line} & S50_LINE_CODES
    return "350" in codes and len(codes) >= 4


def _sin_column(words: Sequence[Word], lines: list[list[int]], li: int, idxs: list[int]) -> bool:
    """A run in a table column headed by a SIN label ("Social insurance number" over the column,
    on one line or wrapped over up to HEADER_LINES; CR-2 N1 on #419), or by Schedule 50's line
    code "300" alone on its code row (_s50_code_row). Up the page from the run,
    each line's words over its span are the column's body (another row's value, a masked cell,
    a blank, or a short mark such as "NR") until the first that holds words: that cell, alone or
    joined with the lines over it, must name a SIN, and the words right over the run no business
    number (the cell may run on into the next column's header, so that is never read for the BN).
    A run there that fails Luhn is a SIN with a misread digit, as it is beside a SIN label."""
    if any("bbox" not in words[i] for i in idxs):
        return False
    x0 = min(words[i]["bbox"][0] for i in idxs)
    x1 = max(words[i]["bbox"][2] for i in idxs)
    top = min(words[i]["bbox"][1] for i in idxs)
    placed = [ln for k, ln in enumerate(lines) if k != li and all("bbox" in words[i] for i in ln)]
    above = sorted(
        (ln for ln in placed if max(words[i]["bbox"][3] for i in ln) <= top),
        key=lambda ln: -min(words[i]["bbox"][1] for i in ln),
    )

    def over(ln: list[int]) -> list[int]:
        return sorted(
            (i for i in ln if words[i]["bbox"][0] < x1 and words[i]["bbox"][2] > x0),
            key=lambda i: words[i]["bbox"][0],
        )

    for k, ln in enumerate(above):
        cell = " ".join(str(words[i]["text"]) for i in over(ln))
        if cell.strip() == "300" and _s50_code_row(words, ln):
            return True  # Schedule 50's SIN column, headed by its line code alone
        letters = "".join(re.findall(r"[^\W\d_]", cell))
        head = above[k : k + HEADER_LINES]  # this line, then the ones over it
        wrapped = " ".join(_fold(str(words[i]["text"])) for h in reversed(head) for i in over(h))
        sin = _has_label(_cell_above(words, idxs, ln), SIN_LABELS) >= 0
        if (sin or _has_label(wrapped, SIN_LABELS) >= 0) and _has_label(wrapped, BN_LABELS) < 0:
            return True
        if len(letters) > 3:
            return False  # another column's header, or text: not a SIN column
    return False


def _bn_context(
    words: Sequence[Word], idxs: list[int], line: list[int], above: list[int] | None = None
) -> bool:
    """Is this 9-digit run a business-number root? Context must be LOCAL (CR-2 #25 C2): a BN
    label in the 1-3 words right before it (or the cell right above it), with no SIN label
    nearer to it; or the RP/RT/RC suffix right after it. A BN label elsewhere on the line, as
    in a T4 row holding box 54 and box 12, does not make a SIN a business number."""
    start = line.index(idxs[0]) if idxs[0] in line else 0
    before = " ".join(_fold(str(words[i]["text"])) for i in line[max(0, start - 3) : start])
    bn_at, sin_at = _has_label(before, BN_LABELS), _has_label(before, SIN_LABELS)
    if bn_at >= 0 and bn_at > sin_at:
        return True
    if above and bn_at < 0 and sin_at < 0:
        text = _cell_above(words, idxs, above)
        if _has_label(text, BN_LABELS) >= 0 and _has_label(text, SIN_LABELS) < 0:
            return True
    last = idxs[-1]
    nxt = line.index(last) + 1 if last in line else len(line)
    if nxt < len(line) and BN_SUFFIX.match(str(words[line[nxt]]["text"]).upper()):
        return True
    joined = "".join(str(words[i]["text"]) for i in idxs).upper()
    return bool(re.search(r"\d{9}(RP|RT|RC|RR|RZ|RM)\d{4}$", re.sub(r"[\s\-]", "", joined)))


def _normal_gap(words: Sequence[Word], line: list[int]) -> float:
    """The line's normal word gap: its median gap, but never more than one character width, so
    a row made only of table cells (every gap wide) still shows its column breaks."""
    xs = sorted(line, key=lambda i: words[i]["bbox"][0])
    gaps = [max(0.0, words[b]["bbox"][0] - words[a]["bbox"][2]) for a, b in itertools.pairwise(xs)]
    chars = sorted(
        (words[i]["bbox"][2] - words[i]["bbox"][0]) / max(1, len(str(words[i]["text"])))
        for i in line
    )
    char_w = float(chars[len(chars) // 2])
    if not gaps:
        return char_w
    median = float(sorted(gaps)[len(gaps) // 2])
    return min(median, char_w) if median > 0 else char_w


def _split_sin_in_context(
    words: Sequence[Word], idxs: list[int], line: list[int], labelled: bool
) -> bool:
    """CR-2 rule for the split 3-3-3 form: a label nearby, or a plain run that is not money and
    does not cross table columns."""
    if labelled:
        return True
    limit = COLUMN_GAP * _normal_gap(words, line)
    for a, b in itertools.pairwise(idxs):
        if words[b]["bbox"][0] - words[a]["bbox"][2] > limit:
            return False
    pos0, pos1 = line.index(idxs[0]), line.index(idxs[-1])
    before = str(words[line[pos0 - 1]]["text"]) if pos0 > 0 else ""
    after = str(words[line[pos1 + 1]]["text"]) if pos1 + 1 < len(line) else ""
    near = {before.upper(), after.upper()}
    if (
        near & CURRENCY
        or _fold(after).rstrip(".") in MONEY_WORDS  # "123,456,789 dollars" (CR-2 N1 on #213)
        or DECIMAL_TAIL.match(after)
        or before.endswith("$")
    ):
        return False
    return not any(str(words[i]["text"]).endswith(("$", "%")) for i in idxs)


def _words_sin(words: Sequence[Word], idxs: list[int]) -> tuple[SinSpan, list[int]] | None:
    """The words `idxs`, joined by single spaces, read by the one SIN rule as one run, and the
    words that hold its digits (a lone separator word between groups is crossed, never
    masked); None if they are not one run."""
    texts = [str(words[j]["text"]) for j in idxs]
    runs = sin_spans(" ".join(texts), whole=True, rules=False)
    if not runs:
        return None
    starts = list(itertools.accumulate((len(t) + 1 for t in texts[:-1]), initial=0))
    held = [
        j
        for j, at, t in zip(idxs, starts, texts, strict=True)
        if any(a < at + len(t) and at < b for a, b in runs[0].groups)
    ]
    return runs[0], held


def _glued_labels(words: Sequence[Word], lines: list[list[int]], taken: set[int]) -> list[Finding]:
    """A SIN label glued to its first group ("SIN:046", "SIN046-454-286", "NAS046454286"): the
    groups that follow it in reading order (the rest of its line, then up to two wrapped lines)
    complete the 9 digits. A SIN, whatever its checksum: the label says so."""
    out = []
    place = {i: (li, k) for li, line in enumerate(lines) for k, i in enumerate(line)}
    for i, w in enumerate(words):
        m = LABEL_HEAD.match(_fold(str(w["text"])))
        if i in taken or not m or i not in place:
            continue
        ids, digits = [i], m.group(1).replace("-", "")
        li, k = place[i]
        rest = lines[li][k + 1 :] + [j for line in lines[li + 1 : li + 3] for j in line]
        for j in rest:
            if len(digits) >= 9 or j in taken or not GROUP_PART.match(str(words[j]["text"])):
                break
            ids.append(j)
            digits += str(words[j]["text"]).replace("-", "")
        if len(digits) == 9:
            out.append(
                Finding("sin", [str(words[j]["id"]) for j in ids], digits, not luhn_ok(digits))
            )
            taken.update(ids)
    return out


def _group(words: Sequence[Word], line: list[int], taken: set[int]) -> int | None:
    """The line's one bare 3-digit group (digits only, no money next to it), or None."""
    nums = [i for i in line if i not in taken and _digits(str(words[i]["text"]))]
    if len(nums) != 1 or not GROUP.match(str(words[nums[0]]["text"])):
        return None
    pos = line.index(nums[0])
    before = str(words[line[pos - 1]]["text"]) if pos > 0 else ""
    after = str(words[line[pos + 1]]["text"]) if pos + 1 < len(line) else ""
    if (
        {before.upper(), after.upper()} & CURRENCY
        or before.endswith("$")
        or DECIMAL_TAIL.match(after)
    ):
        return None
    return nums[0]


def _label_near(
    words: Sequence[Word], lines: list[list[int]], li: int, own: int, first: int, groups: list[int]
) -> str | None:
    """'sin' or 'bn' when a label sits just before the wrapped run: in up to three header lines
    above it (a wrapped "Social / Insurance / Number"), taking words that overlap the run's
    x-range or sit left of it, with one run-width of slack to the right for a centred header
    (CR-2 B1 on #132: a label wider than "048" was missed); before the first group on its own
    line; or left of it on the line below a rising staircase. A SIN label wins over a BN one."""
    box = [words[i]["bbox"] for i in groups]
    x0, x1 = float(min(b[0] for b in box)), float(max(b[2] for b in box))
    reach = x1 + (x1 - x0)
    start = float(words[first]["bbox"][0])

    def text(line: int, keep: Callable[[Word], bool]) -> str:
        if not 0 <= line < len(lines):
            return ""
        return " ".join(
            _fold(str(words[i]["text"])) for i in lines[line] if i not in groups and keep(words[i])
        )

    def header(line: int) -> str:
        """The words that start within reach, and the phrase they begin: the words after them
        at normal word gaps ("Social Insurance Number" runs past a narrow column)."""
        if not 0 <= line < len(lines):
            return ""
        xs = sorted((i for i in lines[line] if i not in groups), key=lambda i: words[i]["bbox"][0])
        limit = COLUMN_GAP * _normal_gap(words, lines[line])
        kept: list[int] = []
        for i in xs:
            near = float(words[i]["bbox"][0]) < reach
            joined = (
                bool(kept)
                and kept[-1] == xs[xs.index(i) - 1]
                and (words[i]["bbox"][0] - words[kept[-1]]["bbox"][2] <= limit)
            )
            if near or joined:
                kept.append(i)
        return " ".join(_fold(str(words[i]["text"])) for i in kept)

    def left(w: Word) -> bool:
        return float(w["bbox"][2]) <= start + (x1 - x0) / 9  # a hair of overlap: kerning

    places = [
        " ".join(header(k) for k in range(max(0, li - HEADER_LINES), li)),
        text(own, left),
        text(li + 3, left),
    ]
    found = {
        kind
        for place in places
        for kind, labels in (("sin", SIN_LABELS), ("bn", BN_LABELS))
        if _has_label(place, labels) >= 0
    }
    return "sin" if "sin" in found else ("bn" if found else None)


RISE_MIN = 0.05  # rising text climbs at least this (dy/dx, page units) above the page's own text
RISE_AGREE = 0.5  # and each group's climb is within half of the run's step from group to group


def _rise(w: Word) -> float | None:
    """Which way a word runs, rising right > 0: the reader's glyph measure (text layer), or the
    OCR quad's top edge. None when it can't be measured."""
    if "_rise" in w:
        return float(w["_rise"])
    q = w.get("quad")
    if q and float(q[1][0]) - float(q[0][0]) > 1e-6:
        return -(float(q[1][1]) - float(q[0][1])) / (float(q[1][0]) - float(q[0][0]))
    return None


def _page_rise(words: Sequence[Word]) -> float | None:
    """The page's own text angle: the median rise of its words of 3 or more characters."""
    rises = [r for w in words if len(str(w["text"])) >= 3 and (r := _rise(w)) is not None]
    return statistics.median(rises) if len(rises) >= 3 else None


def _rising_text(words: Sequence[Word], left_to_right: Sequence[int]) -> bool:
    """A left-stepping run is rising text only on direct evidence (WF-156b; CR-2, PM): every
    group's own glyphs climb (measured as rising, never a taller box: a run turned clockwise
    has tall boxes that DESCEND), relative to the page's text angle (a tilted scan makes every
    group "climb"), and as fast as the run steps from group to group, as one straight line."""
    page = _page_rise(words)
    own = [_rise(words[i]) for i in left_to_right]
    if page is None or any(r is None for r in own):
        return False
    centres = [
        (
            (words[i]["bbox"][0] + words[i]["bbox"][2]) / 2,
            (words[i]["bbox"][1] + words[i]["bbox"][3]) / 2,
        )
        for i in left_to_right
    ]
    steps = [(ay - by) / (bx - ax) for (ax, ay), (bx, by) in itertools.pairwise(centres) if bx > ax]
    if len(steps) != len(centres) - 1:
        return False
    step = statistics.mean(steps) - page
    return step > RISE_MIN and all(
        (rel := float(r) - page) > RISE_MIN and abs(rel - step) <= RISE_AGREE * step
        for r in own
        if r is not None
    )


def _joined(words: Sequence[Word], order: Sequence[int]) -> str:
    return "".join(str(words[i]["text"]) for i in order)


def _wrapped(words: Sequence[Word], lines: list[list[int]], taken: set[int]) -> list[Finding]:
    """Three bare 3-digit groups on three consecutive lines, in one column or a staircase."""
    out = []
    li = 0
    while li + 2 < len(lines):
        groups = [_group(words, lines[li + k], taken) for k in range(3)]
        if any(g is None for g in groups):
            li += 1
            continue
        g = [int(i) for i in groups if i is not None]
        box = [words[i]["bbox"] for i in g]
        char_w = min(b[2] - b[0] for b in box) / 3
        height = max(b[3] - b[1] for b in box)
        tops = sorted(b[1] for b in box)
        close = all(b - a <= WRAP_GAP * height for a, b in itertools.pairwise(tops))
        # a column, straight or skewed (WF-156): each group overlaps the one above it sideways,
        # so it reads top to bottom; a 6 or 12 pt step per line was neither column nor stair,
        # and its unmasked digits made assert_masked refuse the whole document
        column = all(min(a[2], b[2]) - max(a[0], b[0]) > 0 for a, b in itertools.pairwise(box))
        order = g if column else sorted(g, key=lambda i: words[i]["bbox"][0])
        stair = all(
            words[b]["bbox"][0] >= words[a]["bbox"][2] - char_w / 2
            for a, b in itertools.pairwise(order)
        )
        if not close or not (column or stair):
            li += 1
            continue
        # Lines that STEP LEFT read two ways: wrapped lines (top line first) or text rising to
        # the right (leftmost group first), and the page can't tell which (WF-156b, CR-2, PM).
        # The checksum can't either: reversing the groups moves each digit 6 places, keeping its
        # Luhn weight, so both orders pass or neither does. So the hash is line order and NO
        # digit shows: a wrong order's "tail" would be the SIN's first three digits, and beside
        # a correctly masked copy the page would show 6 of 9.
        left = all(b[0] < a[0] for a, b in itertools.pairwise(box))
        rising = left and _rising_text(words, g[::-1])
        if rising:  # rising text: leftmost group first, the normal tail (N2 on #132)
            order, left = g[::-1], False
        elif left:
            order = g
        label = None
        for o in [g, g[::-1]] if left else [order]:  # a label beside either end of the run
            first_line = next(k for k in range(li, li + 3) if o[0] in lines[k])
            label = label or _label_near(words, lines, li, first_line, o[0], g)
        digits = _joined(words, order)
        ids = [str(words[i]["id"]) for i in order]
        # Unlabelled, only an ISOLATED run of three (CR-2): a column of N bare 3-digit numbers
        # has N - 2 windows, each passing Luhn about 1 time in 10.
        alone = all(
            not (0 <= k < len(lines)) or _group(words, lines[k], taken) is None
            for k in (li - 1, li + 3)
        )
        if label == "bn":
            out.append(Finding("business_number", ids, digits))
        elif label == "sin" or (alone and luhn_ok(digits)):
            out.append(Finding("sin", ids, digits, not luhn_ok(digits), no_tail=left))
        else:
            li += 1
            continue
        taken.update(g)
        li += 3
    return out


def _partial_after(
    words: Sequence[Word],
    line: list[int],
    end: int,
    below: list[int],
    taken: set[int],
    handed: list[list[int]] | None = None,
) -> list[int]:
    """The digit tokens right after a SIN label ending at `end` (a ':' / '#' / 'No' mark
    skipped), continuing into the next line's leading digits when they end this line: masked
    when the first holds at least 3 digits and all of them hold fewer than 9."""
    rest = line[end:]
    if rest and _fold(str(words[rest[0]]["text"])).rstrip(":") in LABEL_MARKS | {"", ":"}:
        rest = rest[1:]
    run: list[int] = []
    crossed: list[int] = []  # the same run read across lone separator words
    for k, i in enumerate(rest):
        nxt = str(words[rest[k + 1]]["text"]) if k + 1 < len(rest) else ""
        if crossed and str(words[i]["text"]).strip() in SPLIT_SEPARATORS and _digits(nxt):
            continue
        if i in taken or not _digits(str(words[i]["text"])):
            break
        crossed.append(i)
    # N5: 9 digits across a lone "|", "-" or "/" ("0464542" "|" "86") is a SIN split by its
    # divider: the split rule masks all of it, so this rule must not take its first piece. A real
    # date keeps main's reading ("2024 / 10 / 15" after the label: "2024" only).
    total_crossed = sum(len(_digits(str(words[j]["text"]))) for j in crossed)
    if total_crossed == 9 and len(crossed) > 1:
        if handed is not None:  # find_identifiers masks what the split rule leaves of it
            handed.append(crossed)
        return []
    # Fewer than 9 across separators ("046 | 454 | 28", OCR dropped a digit): all of it, fail
    # closed as the rule below is, unless it reads as a real date (CR-2 on N5)
    if (
        len(crossed) > 1
        and 3 <= total_crossed < 9
        and len(_digits(str(words[crossed[0]]["text"]))) >= 3
        and not _is_real_date("-".join(str(words[j]["text"]) for j in crossed))
    ):
        return crossed
    for i in rest:
        if i in taken or not _digits(str(words[i]["text"])):
            break
        run.append(i)
    if run and run[-1] == line[-1]:
        for i in below:
            if i in taken or not _digits(str(words[i]["text"])):
                break
            run.append(i)
    total = sum(len(_digits(str(words[j]["text"]))) for j in run)
    if not run or len(_digits(str(words[run[0]]["text"]))) < 3 or not 3 <= total < 9:
        return []
    return run


def _full_bns(words: Sequence[Word], lines: list[list[int]], taken: set[int]) -> list[Finding]:
    """A full 15-character BN in one word ("081234567RP0001", a T4's box 54), wherever it sits:
    its shape is unambiguous, so no checksum is needed (WF-166). Hashed over the root. Unless a
    SIN label is local to it (CR-2 N1 on #330): then its 9 digits are a SIN, masked as one, so no
    SIN-labelled number ever shows 4 digits."""
    out: list[Finding] = []
    for li, line in enumerate(lines):
        for i in line:
            compact = re.sub(r"[\s\-.]", "", str(words[i]["text"])).strip(_EDGE)
            m = FULL_BN.fullmatch(compact)
            if i in taken or m is None:
                continue
            root = m.group(1).translate(LOOKALIKES)
            if not root.isdigit() or sum(c.isdigit() for c in m.group(1)) * 2 <= len(root):
                continue  # a word like "SIBSIBSIB..." is not a number
            wid = [str(words[i]["id"])]
            if _sin_labelled(words, i, line, lines[li - 1] if li > 0 else None):
                out.append(Finding("sin", wid, root, not luhn_ok(root)))
            else:
                out.append(Finding("business_number", wid, root))
            taken.add(i)
    return out


# -- combs (WF-177) ------------------------------------------------------------------------------
# A comb prints a number one digit (or a few) per printed cell, as the T1 prints the client's
# and the spouse's SIN, the date of birth and the postal code. Each cell is its own word, so no
# rule above sees the number whole: 9 one-digit words are never one run (the in-line rule joins
# at most 5). A comb is a run, on one line, of words of 1-3 digits at an even pitch (measured per
# digit, so OCR merging two cells into "04" keeps the pitch). The run breaks where a step leaves
# COMB_DRIFT of the run's median pitch, so two combs side by side, or a number just past the last
# cell, never chain (CR-2 H3); a printed comb is exactly even and a photo's pitch drifts by a few
# percent from cell to cell. A cell border OCR reads as "|", "l", "I" or "!" is a separator, and
# a "1" at about half the pitch is a border too (CR-2 H1). Its label is the text on its own line
# before it, or the header above it (the T1 prints "Social insurance number (SIN)" four lines up).
CARD_DIGITS = (13, 19)  # a payment card's length, its last digit Luhn's
COMB_MIN_CELLS = 4
COMB_FIRST_STEP = 4.0  # neighbouring pieces at most this many cell heights apart
COMB_WIDE_STEP = 12.0  # nine single digits under a SIN label, spaced out across a form
COMB_HEADER = 6.0  # a header label within this many cell heights above the comb
COMB_WORD_GAP = 0.02  # a header phrase continues past the comb across gaps up to this (page width)
# A step, as a share of the run's pitch: about one is the next box; about two or three is one or two
# boxes OCR dropped (CR-2 #346: a dropped box must not split a comb); about half is a border read
# as a character. Anything else ends the run: the T1's marital "2" sits 1.43 pitches past the
# SIN's last box (measured), and two combs side by side never chain (CR-2 H3).
COMB_STEPS = ((0.75, 1.25, 0), (1.7, 2.3, 1), (2.65, 3.35, 2))
COMB_HALF = 0.72  # a border-like piece this close (or closer) to a box is a border
# OCR reads a box's digit as a look-alike (the one map every rule here uses, plus "!" and "?" for a
# glyph it can't name): such a piece is still a box, of an unknown or mapped digit (CR-2 #346).
COMB_BOX = re.compile(r"^[0-9OoIl|SB!?]{1,3}$")
COMB_BORDER_LIKE = frozenset({"|", "l", "I", "!", "¦", "1"})
COMB_SPLIT = re.compile(r"[|!¦]")
COMB_BORDER_GAP = 0.75  # of the line's word gap: a border hugs box 1, a word keeps its gap


@dataclass(frozen=True)
class CombRun:
    """A comb on one line: its words (indices into the words, left to right), the digits its boxes
    read as ("?" for a box OCR misread past mapping or dropped), how many boxes were look-alikes or
    missing, and its label: sin | account | policy | bn, or None."""

    cells: tuple[int, ...]
    digits: str
    label: str | None
    unsure: int = 0
    # where a SIN label's black box starts: its label's left edge, at most 9 pitches before the
    # first box OCR read, so boxes OCR never read are covered in the picture too (fail closed)
    reach: float | None = None
    cover_x1: float | None = None  # and where it ends: 9 pitches from the first box's left edge
    # a wide row of singles (_wide_singles): a comb inside it masked first leaves the rest to it
    wide: bool = False


def _cx(w: Word) -> float:
    return (float(w["bbox"][0]) + float(w["bbox"][2])) / 2


# OCR reads a comb's printed borders as characters INSIDE its words too: a scan of the T1 gives
# the whole SIN as one word "0|4|8|1|2|7|3|1|0", a photo "0|4|8", "|1|2", "|7|3|1|0" (measured,
# WF-177). A word is split at its border marks into pieces, each placed by its share of the word's
# width; the mask covers the whole words.
Piece = tuple[int, float, str]  # word index, centre x, the piece's characters as read


def _pieces(words: Sequence[Word], i: int) -> list[Piece] | None:
    """A word's comb pieces (a lone border mark is a piece too: its place decides what it is), or
    None when the word can't be part of a comb (a real word, a long number)."""
    text = str(words[i]["text"]).strip()
    if not text:
        return None
    if len(text) == 1 or (len(text) <= 3 and COMB_BOX.match(text) and not COMB_SPLIT.search(text)):
        return [(i, _cx(words[i]), text)] if COMB_BOX.match(text) or text == "¦" else None
    x0, x1 = float(words[i]["bbox"][0]), float(words[i]["bbox"][2])
    share = (x1 - x0) / len(text)
    out: list[Piece] = []
    start = 0
    for k in [m.start() for m in COMB_SPLIT.finditer(text)] + [len(text)]:
        seg = text[start:k]
        if seg:
            if not COMB_BOX.match(seg):
                return None
            out.append((i, x0 + share * (start + k) / 2, seg))
        if k < len(text):
            out.append((i, x0 + share * (k + 0.5), text[k]))  # the border mark itself
        start = k + 1
    return out if any(any(c.isdigit() for c in p[2]) for p in out) else None


def _sequences(words: Sequence[Word], line: list[int]) -> list[list[Piece]]:
    """Runs of pieces on a line with nothing else between them and no wide gap."""
    seqs: list[list[Piece]] = []
    cur: list[Piece] = []
    for i in sorted(line, key=lambda j: float(words[j]["bbox"][0])):
        pieces = _pieces(words, i)
        height = float(words[i]["bbox"][3]) - float(words[i]["bbox"][1])
        if pieces is None or (
            cur and pieces and pieces[0][1] - cur[-1][1] > 3.5 * COMB_FIRST_STEP * height
        ):
            if cur:
                seqs.append(cur)
            cur = [] if pieces is None else list(pieces)
            continue
        cur += pieces
    if cur:
        seqs.append(cur)
    return seqs


def _step_for(seq: list[Piece]) -> float:
    """Nine single digits and nothing else may sit wide apart. Anything looser stays at the comb
    step, or a look-alike and a wrapped number's first pieces read as a comb of their own and
    the next line prints."""
    nine = len(seq) == 9 and all(len(t) == 1 and t in DIGITS for _, _, t in seq)
    return COMB_WIDE_STEP if nine else COMB_FIRST_STEP


def _pitch(seq: list[Piece]) -> float | None:
    """The comb's pitch per box, from its clear digit boxes only, so a border read as "1" half a
    pitch on can't set it (CR-2 #346: the first step took a half-pitch border)."""
    clear = [(cx, len(t)) for _, cx, t in seq if t.isdigit() and t != "1"]
    steps = [
        (b[0] - a[0]) / ((a[1] + b[1]) / 2) for a, b in itertools.pairwise(clear) if b[0] > a[0]
    ]
    if not steps:
        boxes = [(cx, len(t)) for _, cx, t in seq if t not in COMB_BORDER_LIKE or t == "1"]
        steps = [
            (b[0] - a[0]) / ((a[1] + b[1]) / 2) for a, b in itertools.pairwise(boxes) if b[0] > a[0]
        ]
    if not steps:
        return None
    steps.sort()
    small = steps[: max(1, (len(steps) + 1) // 2)]  # a dropped box only ever lengthens a step
    return small[len(small) // 2]


@dataclass
class _Run:
    pieces: list[Piece] = field(default_factory=list)
    ids: list[int] = field(default_factory=list)
    digits: str = ""
    unsure: int = 0

    def start(self, i: int, cx: float, text: str) -> None:
        self.pieces = [(i, cx, text)]
        self.ids.append(i)
        self.digits, self.unsure = _box(text)

    def boxes(self) -> int:
        """How many boxes OCR gave as pieces (a dropped box adds none): a comb has COMB_MIN_CELLS,
        so three words of three digits ("046 454 286") stay the in-line rule's."""
        return len(self.pieces)


def _comb_cells(
    words: Sequence[Word], line: list[int], gaps: bool = True
) -> list[tuple[list[int], str, int, float, float]]:
    """The combs on one line: (word indices, digits with "?" for an unreadable or dropped box, how
    many boxes were unsure). `gaps`: a step of two or three pitches is a dropped box (a labelled
    comb); without, it ends the run (an unlabelled one, judged on its own exact 9 digits)."""
    steps = COMB_STEPS if gaps else COMB_STEPS[:1]
    out: list[tuple[list[int], str, int, float, float]] = []
    for seq in _sequences(words, line):
        pitch = _pitch(seq)
        if pitch is None:
            continue
        height = max(float(words[i]["bbox"][3]) - float(words[i]["bbox"][1]) for i, _, _ in seq)
        if pitch > COMB_FIRST_STEP * height:
            continue
        run = _Run()
        for k, (i, cx, text) in enumerate(seq):
            border_like = text in COMB_BORDER_LIKE
            # a "|" split from inside a word is a border, wherever it lands (CR-2's N5 on #346: a
            # word's leading "|" at 0.73-0.75 of a pitch fell between the border and box windows)
            inside = (
                COMB_SPLIT.fullmatch(text) is not None and len(str(words[i]["text"]).strip()) > 1
            )
            if not run.pieces:
                nxt = seq[k + 1][1] - cx if k + 1 < len(seq) else pitch
                if inside or (border_like and nxt < COMB_HALF * pitch):
                    run.ids.append(i)  # a border before the first box: boxed, not a digit
                else:
                    run.start(i, cx, text)
                continue
            last = run.pieces[-1]
            ratio = (cx - last[1]) / ((len(last[2]) + len(text)) / 2) / pitch
            if inside or (border_like and ratio < COMB_HALF):
                run.ids.append(i)  # a border mark between boxes
                continue
            gap = next((g for lo, hi, g in steps if lo <= ratio <= hi), None)
            if gap is None:
                if run.boxes() >= COMB_MIN_CELLS:
                    out.append(
                        (
                            list(dict.fromkeys(run.ids)),
                            run.digits,
                            run.unsure,
                            pitch,
                            run.pieces[0][1],
                        )
                    )
                run = _Run()
                run.start(i, cx, text)
                continue
            digits, unsure = _box(text)
            run.pieces.append((i, cx, text))
            run.ids.append(i)
            run.digits += "?" * gap + digits
            run.unsure += gap + unsure
        if run.boxes() >= COMB_MIN_CELLS:
            out.append(
                (list(dict.fromkeys(run.ids)), run.digits, run.unsure, pitch, run.pieces[0][1])
            )
    return out


def _box(text: str) -> tuple[str, int]:
    """A box's digits as read: look-alikes mapped (O -> 0, I/l/| -> 1...), "?" kept for a glyph
    OCR couldn't name; and how many characters were not plain digits."""
    mapped = text.replace("!", "1").translate(LOOKALIKES)
    return mapped, sum(1 for c in text if not c.isdigit())


def _words_before(words: Sequence[Word], line: Sequence[int], cells: Sequence[int]) -> list[int]:
    """The words before a comb's first cell on its own line, after any earlier digits."""
    x0 = float(words[cells[0]]["bbox"][0])
    before: list[int] = []
    for i in sorted(line, key=lambda j: float(words[j]["bbox"][0])):
        if float(words[i]["bbox"][2]) > x0:
            break
        before = [] if _digits(str(words[i]["text"])) else [*before, i]
    return before


def _line_label_edge(
    words: Sequence[Word], line: Sequence[int], cells: Sequence[int]
) -> float | None:
    """The right edge of a label on the comb's own line, before it: a cover never starts left of
    it (CR-2's N6 on #346). A header is on another line, so it never bounds a cover."""
    before = _words_before(words, line, cells)
    text = " ".join(_fold(str(words[i]["text"])) for i in before)
    labels = (*SIN_LABELS, *ACCOUNT_LABELS, *POLICY_LABELS, *BN_LABELS)
    if not before or _has_label(text, labels) < 0:
        return None
    return max(float(words[i]["bbox"][2]) for i in before)


def _header_rows(words: Sequence[Word], line: list[int], cells: list[int]) -> list[list[int]]:
    """The header words over a comb, row by row, nearest first."""
    first = words[cells[0]]
    x0 = float(first["bbox"][0])
    x1 = max(float(words[i]["bbox"][2]) for i in cells)
    top = min(float(words[i]["bbox"][1]) for i in cells)
    height = max(float(words[i]["bbox"][3]) - float(words[i]["bbox"][1]) for i in cells)
    slack = (x1 - x0) / max(1, len(cells))
    # header lines just above: the words over the comb, and the phrase they begin (words after
    # them at word gaps), so a box partly filled still reads "Social insurance number"
    header: dict[str, list[int]] = {}
    for i, w in enumerate(words):
        if (
            i not in line
            and float(w["bbox"][3]) <= top + height / 4
            and top - float(w["bbox"][3]) <= COMB_HEADER * height
        ):
            header.setdefault(str(w.get("line", "")), []).append(i)
    above: list[list[int]] = []
    # nearest line first, up to the first line with digits over the comb: that is another field's
    # value (the T1's date-of-birth comb sits under the SIN's row, and the SIN label above that
    # row is not its own; measured on the kit's photos). A masked row has no digits left, so a
    # second pass climbs past it, which a second SIN needs: _date_comb lets a date go
    rows = sorted(header.values(), key=lambda r: -max(float(words[j]["bbox"][1]) for j in r))
    for row in rows:
        row.sort(key=lambda j: float(words[j]["bbox"][0]))
        if any(
            _digits(str(words[j]["text"]))
            and float(words[j]["bbox"][2]) >= x0 - slack
            and float(words[j]["bbox"][0]) <= x1 + slack
            for j in row
        ):
            break
        kept: list[int] = []
        for j in row:
            over = (
                float(words[j]["bbox"][2]) >= x0 - slack
                and float(words[j]["bbox"][0]) <= x1 + slack
            )
            joined = (
                bool(kept)
                and float(words[j]["bbox"][0]) - float(words[kept[-1]]["bbox"][2]) <= COMB_WORD_GAP
            )
            if over or joined:
                kept.append(j)
            elif kept:
                break
        if kept:
            above.append(kept)
    return above


def _comb_label(
    words: Sequence[Word], line: list[int], cells: list[int]
) -> tuple[str | None, float | None]:
    """The comb's label: the words before its first cell on its own line (after any earlier
    digits), else the header words just above it over its width. A SIN label wins (fail closed);
    otherwise an account, policy or business-number label is trusted. The
    second value is where a mask may start: a header's left edge, or a same-line label's RIGHT
    edge, so the cover never hides the label (CR-2's N6 on #346)."""
    before = _words_before(words, line, cells)
    # read top to bottom, as a wrapped label is printed
    above = [j for row in reversed(_header_rows(words, line, cells)) for j in row]
    found: set[str] = set()
    left: float | None = None
    for place in (before, above):
        text = " ".join(_fold(str(words[i]["text"])) for i in place)
        for kind, labels in (
            ("sin", SIN_LABELS),
            ("account", ACCOUNT_LABELS),
            ("policy", POLICY_LABELS),
            ("bn", BN_LABELS),
        ):
            if _has_label(text, labels) >= 0:
                found.add(kind)
        if found:
            if place is before:  # N6: the label on the comb's own line ends where a mask may start
                left = max(float(words[i]["bbox"][2]) for i in place)
            else:
                left = min(float(words[i]["bbox"][0]) for i in place)
            break  # the nearest label decides: its own line first
    if "sin" in found:
        return "sin", left
    return next((k for k in ("account", "policy", "bn") if k in found), None), left


def _past_date(digits: str) -> bool:
    """8 digits as a form's date boxes print one: year first, 19xx or 20xx, not after today."""
    return (
        digits[:2] in ("19", "20")
        and _is_real_date(f"{digits[:4]}-{digits[4:6]}-{digits[6:]}")
        and dt.date(int(digits[:4]), int(digits[4:6]), int(digits[6:])) <= dt.date.today()
    )


def _date_comb(
    words: Sequence[Word],
    raw: Sequence[Word],
    line: list[int],
    cells: list[int],
    whole: list[int],
    pitch: float,
) -> bool:
    """Whether a comb the SIN label took is a date that only borrowed the label. A masked row has
    no digits left, so a second pass reaches the label of the SIN it hides (_header_rows): the T1's
    date of birth, under or beside the SIN's boxes, was masked as a SIN on every pass after the
    first (CR-2 on #388). A second SIN reads the same label and must stay masked, so only positive
    evidence lets go (PM 10-31), read over `whole`, the comb with its region (CR-2: the parse can
    stop short of box 9): 8 digits with no box dropped, a past date, no 9-digit SIN once look-alikes
    are read, and a date caption nearer than any SIN label, with the label past a masked row or a
    masked SIN earlier on the line. Nothing tells a date from a SIN that starts with one, box 9
    dropped, under a date caption (accepted by the owner, 10-31)."""
    shown = "".join(c for i in whole for c in str(words[i]["text"]) if c.isdigit())
    if len(shown) != 8 or not _past_date(shown):
        return False
    boxes = [(_cx(words[i]), n) for i in whole if (n := len(_digits(str(words[i]["text"]))))]
    for (a, n), (b, k) in itertools.pairwise(boxes):
        if (b - a) / ((n + k) / 2) / pitch >= COMB_STEPS[1][0]:
            return False  # a dropped box, as the parse reads one
    read = "".join(c for i in whole for c in _box(str(raw[i]["text"]))[0] if c.isdigit())
    if len(read) == 9 and luhn_ok(read):
        return False

    def masked_sin(i: int) -> bool:
        mask = words[i].get("mask")
        return isinstance(mask, dict) and mask.get("kind") == "sin"

    def says(place: Sequence[int], labels: Iterable[str]) -> bool:
        return _has_label(" ".join(_fold(str(words[i]["text"])) for i in place), labels) >= 0

    before = _words_before(words, line, cells)
    if says(before, SIN_LABELS):
        return False
    caption = says(before, DATE_LABELS)
    left = float(words[cells[0]]["bbox"][0])
    beside = any(masked_sin(i) and float(words[i]["bbox"][2]) <= left for i in line)
    for row in _header_rows(words, line, cells):
        if any(masked_sin(i) for i in row):
            return caption
        if says(row, SIN_LABELS):
            break  # its own label, unless a caption nearer says otherwise beside a masked SIN
        caption = caption or says(row, DATE_LABELS)
    return beside and caption


# Under a SIN label the comb is masked BY POSITION too (CR-2's second round on #346): every
# comb-like word on its line, from the box's left edge to 9 pitches on (a quarter pitch of
# slack), whatever the parse made of it, so a split the parser placed off by a share of a pitch,
# or a word it could not read as boxes, never leaves digits. A long comb-like word the parser
# could not split at all ("0l4l8l1l2l7l3l1l0", borders read as l/I/1) is masked whole under a
# SIN label. A plain number of up to 9 digits is the other rules' (a one-word SIN keeps its
# in-line form).
COMB_LIKE = re.compile(r"^[0-9OoIl|SB!?¦]+$")
COMB_REGION = 9.25  # pitches from the first box's left edge


def _comb_like(text: str) -> bool:
    return bool(COMB_LIKE.match(text.strip()))


def _region(first_cx: float, pitch: float, left: float | None) -> tuple[float, float, float]:
    """Under a SIN label, (start, end) of the comb's region and where its cover ends.
    - From one pitch before the first box OCR read: on a steep photo the pitch grows across the
      comb, so box 1 sits under a shorter step of its own and parses alone (CR-2's N7 on #346).
    - Back to the label when it is within 9 pitches (the first box read may not be the first
      box): a header's left edge, or a same-line label's right edge, so the label is never
      covered (N6).
    - The region and the cover end 9.25 and 9 pitches past the first read box's left edge,
      wherever the start is: box 9 dropped, the cover still reaches its ink (N6)."""
    box0 = first_cx - pitch / 2
    start = first_cx - pitch
    if left is not None and first_cx - 9 * pitch <= left < box0:
        start = left
    return start, box0 + COMB_REGION * pitch, box0 + 9 * pitch


GROW_TOL = 1e-4  # page width: a cover stored at 5 decimals is the same cover (L1 on N5)


COMB_BORDER_SHARE = 0.25  # of the comb's span / 9: a border's line is under it, a digit's ink over


def _border_width(words: Sequence[Word], cells: Sequence[int]) -> float:
    """Under this width a comb's cell is a border, not a box. Main's comb rule keeps border words
    in the run (before the first box, between boxes, after the last), so a stored comb's masked
    group can hold more borders than boxes, and its median cell can be a border (L1 on N5).
    - A comb read now (raw cells): half the width at the cells' upper quarter, which holds while
      borders are under 3/4 of the cells (CR-2's sweep: an ink-tight first box stays a box).
    - A stored comb (masked cells, whose widths are all there is): against the comb's own span,
      a ninth of which is about a box: a border is a line, under a quarter of it, and a digit's
      ink is half of it or more. A photo's merged cell (two or three digits in one OCR word) is
      wide, but never turns a single box into a border, as the upper quarter did (N5's kit)."""
    if any("mask" in words[i] for i in cells):
        x0 = min(float(words[i]["bbox"][0]) for i in cells)
        x1 = max(float(words[i]["bbox"][2]) for i in cells)
        return COMB_BORDER_SHARE * (x1 - x0) / 9
    widths = sorted(float(words[i]["bbox"][2]) - float(words[i]["bbox"][0]) for i in cells)
    return widths[3 * len(widths) // 4] / 2


def _box_centres(words: Sequence[Word], cells: Sequence[int]) -> list[float]:
    """The comb's box centres, left to right: a cell's digit pieces, or a masked box's own centre
    (whatever its masked text: a one-word group reads "***-***-***")."""
    centres = []
    narrow = _border_width(words, cells)
    for i in cells:
        if float(words[i]["bbox"][2]) - float(words[i]["bbox"][0]) < narrow:
            continue  # a border, masked "***" like a box or raw: no box of its own (L1 on N5)
        pieces = [cx for _, cx, t in _pieces(words, i) or [] if any(c.isdigit() for c in t)]
        if pieces:
            centres += pieces
        elif (words[i].get("mask") or {}).get("kind") == "sin":
            centres.append(_cx(words[i]))  # a masked box
    return sorted(centres)


def _end_steps(centres: Sequence[float], pitch: float) -> tuple[float, float]:
    """One box's step at each end of the comb (a step over a dropped box, divided by the boxes it
    spans). A steep photo's pitch grows across the comb, so box 9 sits a longer step past box 8
    than the comb's pitch, and box 1 a shorter one before box 2 (N5's perspective probe)."""

    def one(d: float) -> float:
        n = round(d / pitch)
        return d / n if n >= 1 else pitch

    if len(centres) < 2:
        return pitch, pitch
    return one(centres[1] - centres[0]), one(centres[-1] - centres[-2])


COMB_REACH = 1.35  # last steps past the last box: a steep photo's box 9, never the "2" at 1.43
COMB_STEEP = 1.15  # a last step this many pitches long or more: the pitch grows across the comb


def _reach(words: Sequence[Word], cells: Sequence[int], pitch: float, end: float) -> float:
    """The region's right end. On a steep photo, whose last step is longer than the comb's pitch,
    out to COMB_REACH of that step past the last box: box 9 lies past 9.25 of the comb's pitches
    (main left it raw too). On a flat comb the region keeps its end: the T1's marital "2" sits
    1.43 pitches past box 9, a tenth of a pitch past the reach, and a border read as a tenth
    digit, or a piece's estimated centre, would close that."""
    centres = _box_centres(words, cells)
    if len(centres) < 2:
        return end
    last_step = _end_steps(centres, pitch)[1]
    if last_step < COMB_STEEP * pitch:
        return end
    return max(end, centres[-1] + COMB_REACH * last_step)


def _nine_boxes(
    words: Sequence[Word], cells: Sequence[int], cands: Sequence[int], pitch: float
) -> list[int]:
    """The region's words that may join a comb: a SIN comb never holds more than 9 boxes (L1 on
    N5). On a steep photo the region is anchored on box 2 (box 1 parsed alone), so it reaches
    9.75 pitches past box 1, and the next field's first box (a date of birth 1.43 pitches past box
    9) sat inside it. Each word takes a box slot, counted step by step from box to box (one
    division across the comb drifts on a steep photo, whose pitch grows across it); past an end,
    in that end's own step (_end_steps). A word on box 1's side joins while the comb spans at
    most 10 boxes: a raw digit there is a SIN digit (fail closed), one slot spare for a step
    misjudged. A word on the far side joins only while the comb still spans 9 boxes, nearest
    first."""
    centres = _box_centres(words, cells)
    if not centres:
        return list(cands)
    slots = [0]
    for a, b in itertools.pairwise(centres):
        slots.append(slots[-1] + round((b - a) / pitch))
    first, last, hi = centres[0], centres[-1], slots[-1]
    first_step, last_step = _end_steps(centres, pitch)

    def slot(i: int) -> int:
        cx = _cx(words[i])
        if cx > last:
            return hi + round((cx - last) / last_step)
        if cx < first:
            return -round((first - cx) / first_step)
        j = max(k for k, c in enumerate(centres) if c <= cx)
        return slots[j] + round((cx - centres[j]) / pitch)

    kept = [i for i in cands if 0 <= slot(i) <= hi]
    kept += [i for i in cands if slot(i) < 0 and hi - slot(i) <= 9]
    lo = min([0, *(slot(i) for i in kept)])
    # a comb read now knows its digits: a border misread as a narrow box can make the slots
    # overcount, and box 9 fall on a tenth slot (CR-2's B1 on #384), so a far-side word also
    # joins while the comb holds 9 digits or fewer. A stored comb's "***" cells hold none to count
    digits = (
        None if any("mask" in words[i] for i in cells) else _comb_digits(words, [*cells, *kept])
    )
    for i in sorted((i for i in cands if slot(i) > hi), key=slot):
        n = _comb_digits(words, [i])
        if slot(i) - lo <= 8 or (digits is not None and digits + n <= 9):
            kept.append(i)
            digits = None if digits is None else digits + n
    return kept


def _comb_digits(words: Sequence[Word], cells: Sequence[int]) -> int:
    return sum(c.isdigit() for i in cells for c in str(words[i]["text"]))


def _region_words(
    words: Sequence[Word],
    cells: Sequence[int],
    eligible: Sequence[int],
    start: float,
    end: float,
    pitch: float,
    adjacent: bool = False,
) -> list[int]:
    """The `eligible` words joining a comb: those in its region out to its reach (_reach), at most
    9 boxes (_nine_boxes). On a steep photo the parse can stop at box 7 and the region take box 8,
    and box 9 lies a longer step past box 8 than any step the parse read, so the reach is re-read
    from each box that joins. Rightwards only: the region's start already bounds the left.
    `adjacent` (the growth of a stored comb): a word between its ends, or within COMB_REACH of an
    end's own step beyond it, joins, re-read as each one joins, either side. A stored comb's
    masked cells may each hold several digits, so the nine-box cap can't count its boxes: on the
    real set, a raw digit 2.4 cells past a comb N5 had masked whole joined it on remask's own
    re-pass."""

    def inside(members: Sequence[int], after: float) -> list[int]:
        x0, x1 = start, _reach(words, members, pitch, end)
        if adjacent:
            centres = _box_centres(words, members)
            first_step, last_step = _end_steps(centres, pitch)
            x0 = max(x0, centres[0] - COMB_REACH * first_step)
            x1 = min(x1, centres[-1] + COMB_REACH * last_step)
            return [i for i in eligible if i not in members and x0 <= _cx(words[i]) <= x1]
        return [
            i
            for i in eligible
            if i not in members and x0 <= _cx(words[i]) <= x1 and _cx(words[i]) > after
        ]

    if adjacent:
        region: list[int] = []
        while more := _nine_boxes(words, [*cells, *region], inside([*cells, *region], 0.0), pitch):
            region += more
        return region
    region = _nine_boxes(words, cells, inside(cells, -1.0), pitch)
    while True:
        members = [*cells, *region]
        more = _nine_boxes(
            words, members, inside(members, max(_cx(words[i]) for i in members)), pitch
        )
        if not more:
            return region
        region += more


def _cover_reach(
    words: Sequence[Word],
    line: Sequence[int],
    cells: Sequence[int],
    pitch: float,
    x0: float,
    x1: float,
) -> tuple[float, float]:
    """A fresh SIN comb's cover, (x0, x1) widened over boxes OCR dropped at its ends."""
    ends = _dropped_ends(words, cells, pitch, _line_label_edge(words, line, cells))
    return (x0, x1) if ends is None else (min(x0, ends[0]), max(x1, ends[1]))


def _late_box_9(
    words: Sequence[Word], line: Sequence[int], cells: list[int], boxes: int, pitch: float
) -> list[int]:
    """A SIN comb of 8 `boxes` takes a lone digit up to 3 boxes past its last word: box 9 on a
    stretched page, or the next field's when OCR dropped a box. They look alike, and showing the
    first is the worse mistake (CR-2's atk3 and atk4)."""
    if boxes != 8:
        return cells
    right = float(words[cells[-1]]["bbox"][2])
    later = [i for i in line if float(words[i]["bbox"][0]) >= right]
    if not later:
        return cells
    nxt = min(later, key=lambda i: float(words[i]["bbox"][0]))
    if (
        len(_digits(str(words[nxt]["text"]))) == 1
        and float(words[nxt]["bbox"][0]) - right <= COMB_STEPS[-1][1] * pitch
    ):
        return [*cells, nxt]
    return cells


def comb_runs(words: Sequence[Word]) -> list[CombRun]:
    """Every comb on the page, labelled. The one comb detector: find_identifiers masks with it,
    and L1's re-mask of stored readings (R1-A) finds comb SINs through remask_words."""
    raw, words = words, [{**w, "text": fold_number_chars(str(w["text"]))} for w in words]
    out: list[CombRun] = []
    for line in _lines(words):
        strict = _comb_cells(words, line, gaps=False)
        seen: set[int] = set()
        for cells, digits, unsure, pitch, first_cx in _comb_cells(words, line):
            label, left = _comb_label(words, line, cells)
            seen.update(cells)
            if label == "sin":
                start, end, cover_x1 = _region(first_cx, pitch, left)
                # the words may start 9 pitches back: a fragmented parse's run can sit under a
                # header that starts right of box 1 (CR-2's B1 on #384); the cover keeps `start`
                region = _region_words(
                    words,
                    cells,
                    [i for i in line if _comb_like(str(words[i]["text"]))],
                    min(start, first_cx - 9 * pitch),
                    end,
                    pitch,
                )
                seen.update(region)
                cells_all = sorted({*cells, *region}, key=lambda j: float(words[j]["bbox"][0]))
                if not _date_comb(
                    words, raw, line, cells, _with_beside(words, line, cells_all), pitch
                ):
                    boxes = len(digits) + sum(len(_digits(str(words[i]["text"]))) for i in region)
                    cells_all = _late_box_9(words, line, cells_all, boxes, pitch)
                    x0, x1 = _cover_reach(words, line, cells_all, pitch, start, cover_x1)
                    out.append(
                        CombRun(tuple(cells_all), digits, label, unsure + len(region), x0, x1)
                    )
                    continue
                label = None  # as a first pass reads it, the row above still showing digits
            if label is not None:
                out.append(CombRun(tuple(cells), digits, label, unsure))
                continue
            # unlabelled: no dropped boxes; each strict run is judged on its own (a SIN 2-3
            # pitches from a date stays exactly 9 digits)
            for s_cells, s_digits, s_unsure, _, _ in strict:
                if set(s_cells) <= set(cells):
                    out.append(CombRun(tuple(s_cells), s_digits, None, s_unsure))
        # B2 (CR-2's N5 on #346: no anchor): under a SIN label, a sequence at a steady pitch whose
        # pieces never made a run of COMB_MIN_CELLS boxes is anchored on its own pitch, its
        # region from its first digit piece, as a parsed run's is
        for seq in _sequences(words, line):
            ids = list(dict.fromkeys(i for i, _, _ in seq))
            digit_pieces = [(cx, t) for _, cx, t in seq if any(c.isdigit() for c in t)]
            seq_pitch = _pitch(seq)
            height = max(float(words[i]["bbox"][3]) - float(words[i]["bbox"][1]) for i in ids)
            if (
                any(i in seen for i in ids)
                or len(digit_pieces) < COMB_MIN_CELLS
                or seq_pitch is None
                or seq_pitch > _step_for(seq) * height
            ):
                continue
            label, left = _comb_label(words, line, ids)
            if label != "sin":
                continue
            start, end, cover_x1 = _region(digit_pieces[0][0], seq_pitch, left)
            region = _region_words(
                words,
                ids,
                [i for i in line if _comb_like(str(words[i]["text"]))],
                min(start, digit_pieces[0][0] - 9 * seq_pitch),
                end,
                seq_pitch,
            )
            cells_all = sorted({*ids, *region}, key=lambda j: float(words[j]["bbox"][0]))
            seen.update(cells_all)
            digits = "".join(_box(t)[0] for _, t in digit_pieces)
            x0, x1 = _cover_reach(words, line, cells_all, seq_pitch, start, cover_x1)
            out.append(CombRun(tuple(cells_all), digits, "sin", len(cells_all), x0, x1))
        # a long comb-like word no parse split (its borders read as l, I or 1), under a SIN label
        for i in line:
            text = str(words[i]["text"]).strip()
            if (
                i in seen
                or len(text) < 7
                or not _comb_like(text)
                or (text.isdigit() and len(text) < 10)
                or sum(c.isdigit() for c in text) < 4
            ):
                continue
            label, left = _comb_label(words, line, [i])
            if label == "sin":
                x0 = float(words[i]["bbox"][0])
                reach = left if left is not None and left < x0 else None
                out.append(CombRun((i,), re.sub(r"[^0-9]", "", text), "sin", 1, reach))
                seen.add(i)
        out += _wide_singles(words, line)
    return out


def _wide_singles(words: Sequence[Word], line: list[int]) -> list[CombRun]:
    """A SIN row of single digits, nine or more on its line (CR-2 N2 on #411; owner, 11-02): the
    boxes spaced wide, or at two pitches, with one more digit before or after them (the T1's
    marital "2" past box 9), so no pitch reads them as one comb, and a digit before box 1 cuts the
    row from its label. Each run of single digits with nothing else between them, at any gap,
    under a SIN label, is masked whole when any nine of its digits in a row pass Luhn. A run that
    holds a comb is still judged: _combs leaves an unlabelled comb that is not exactly nine
    Luhn-valid digits, so the SIN around it showed (CR-2 N1 on #433). Where _combs masked a comb
    inside the run first, the run masks what is left of each Luhn window it reaches (CR-2's k34:
    161 rows showed 1 to 7 digits). Nine counts as wide: at two pitches a nine-digit SIN parses as
    no comb or a short one (71 of k34's 610 showed)."""
    runs: list[list[int]] = [[]]
    for i in sorted(line, key=lambda j: float(words[j]["bbox"][0])):
        if str(words[i]["text"]).strip() in DIGITS:
            runs[-1].append(i)
        elif runs[-1]:
            runs.append([])
    out = []
    for run in runs:
        digits = "".join(str(words[i]["text"]).strip() for i in run)
        if len(run) < 9 or not any(luhn_ok(digits[k : k + 9]) for k in range(len(digits) - 8)):
            continue
        label, left = _comb_label(words, line, run)
        if label is None and _sin_label_up_left(words, line, run):
            label, left = "sin", None
        if label == "sin":
            x0 = float(words[run[0]]["bbox"][0])
            reach = left if left and left < x0 else None
            out.append(CombRun(tuple(run), digits, "sin", 0, reach, wide=True))
    return out


def _sin_label_up_left(words: Sequence[Word], line: list[int], run: list[int]) -> bool:
    """A wide row's SIN label on the line just above it, starting left of its first digit: a short
    one at the margin, the boxes further in (CR-2's k34 on #433: 116 rows printed whole), or a
    phrase running on over the row, which _comb_label reads only from where it meets the row
    ("insurance number": 20 rows). The phrase (words at word gaps) is the last one on that line
    to start left of the row; it ends past the row's first digit or within the row's own width
    before it, and no other phrase and no digit is printed over the row. Wide rows only: read for
    every comb, a T1's date-of-birth comb took the SIN caption beside its own."""
    x0 = float(words[run[0]]["bbox"][0])
    x1 = float(words[run[-1]]["bbox"][2])
    top = min(float(words[i]["bbox"][1]) for i in run)
    height = max(float(words[i]["bbox"][3]) - float(words[i]["bbox"][1]) for i in run)
    rows: dict[str, list[int]] = {}
    for i, w in enumerate(words):
        if (
            i not in line
            and float(w["bbox"][3]) <= top + height / 4
            and top - float(w["bbox"][3]) <= COMB_HEADER * height
        ):
            rows.setdefault(str(w.get("line", "")), []).append(i)
    if not rows:
        return False
    # the nearest line only: a label further up belongs to another field
    row = sorted(
        max(rows.values(), key=lambda r: max(float(words[j]["bbox"][1]) for j in r)),
        key=lambda j: float(words[j]["bbox"][0]),
    )

    def over(group: list[int]) -> bool:
        return any(
            float(words[j]["bbox"][2]) > x0 and float(words[j]["bbox"][0]) < x1 for j in group
        )

    if over([j for j in row if _digits(str(words[j]["text"]))]):
        return False  # another field's value over the row: the label above it is not ours
    phrases: list[list[int]] = []
    for j in row:
        if phrases and (
            float(words[j]["bbox"][0]) - float(words[phrases[-1][-1]]["bbox"][2]) <= COMB_WORD_GAP
        ):
            phrases[-1].append(j)
        else:
            phrases.append([j])
    starts = [p for p in phrases if float(words[p[0]]["bbox"][0]) <= x0]
    if not starts:
        return False
    phrase = starts[-1]
    if x0 - max(float(words[j]["bbox"][2]) for j in phrase) > x1 - x0:
        return False
    if any(over(p) for p in phrases if p is not phrase):
        return False  # another caption over the row: the row is its field's
    return _has_label(" ".join(_fold(str(words[j]["text"])) for j in phrase), SIN_LABELS) >= 0


def _combs(words: Sequence[Word], taken: set[int]) -> list[Finding]:
    """A comb that is a SIN.
    - Under a SIN label: masked WHOLE at any length, whatever its checksum (a box partly filled, a
      misread or dropped box, a border read as "1": CR-2 H1, H7 and #346). It is fingerprinted
      only as exactly 9 plain digits passing Luhn; otherwise checksum_failed, and its hash (of
      a value no real 9-digit SIN has) can never match a person.
    - Unlabelled: exactly 9 plain digits passing Luhn, never a window cut from a longer run
      (CR-2 H3/H4).
    - Labelled as an account, policy or business number: left to those rules (trust the label)."""
    out: list[Finding] = []
    for run in comb_runs(words):
        if run.wide and any(i in taken for i in run.cells):
            # a comb inside the wide row was masked first: the boxes it left of each Luhn window
            # it reaches. Fail closed (PM, 11-02): a comb that hid one window may have taken a
            # nine passing Luhn by chance beside the SIN, whose edge then printed (13 of k34's
            # rows); the cost is a digit beside a hidden SIN (the marital "2") hidden whenever a
            # shifted nine passes Luhn, counted on its own false-hide line
            rest = list(
                dict.fromkeys(
                    i
                    for k in range(len(run.cells) - 8)
                    if luhn_ok(run.digits[k : k + 9])
                    and any(j in taken for j in run.cells[k : k + 9])
                    for i in run.cells[k : k + 9]
                    if i not in taken
                )
            )
            if rest:
                value = "".join(run.digits[run.cells.index(i)] for i in rest)
                ids = [str(words[i]["id"]) for i in rest]
                out.append(Finding("sin", ids, value, True, partial=True, comb=True))
                taken.update(rest)
            continue
        if any(i in taken for i in run.cells):
            continue
        clean = len(run.digits) == 9 and run.digits.isdigit() and run.unsure == 0
        if run.label == "sin":
            ok = clean and luhn_ok(run.digits)
        elif run.label is None and clean and luhn_ok(run.digits):
            ok = True
        else:
            continue
        ids = [str(words[i]["id"]) for i in run.cells]
        out.append(
            Finding(
                "sin",
                ids,
                run.digits,
                not ok,
                partial=not ok,
                comb=True,
                cover_x0=run.reach,
                cover_x1=run.cover_x1,
            )
        )
        taken.update(run.cells)
    return out


SPLIT_PIECE = re.compile(r"^[0-9OoIl|SB]+$")  # a piece of a split run: digits (look-alikes too)
SPLIT_SEPARATORS = frozenset({"|", "¦", "-", "/"})  # a lone word between two pieces
SPLIT_MOST = 5  # a labelled split run's most pieces; unlabelled, 3 (N5's follow-ups, Part A)
# Under a label, a digit word continues the run only within this many of the run's own digit
# widths (its span / 9): the T1's marital "2" sits 1.25-1.4 of them past box 9 of a comb OCR read
# as plain words, and in-line text's next word is under one (N5's follow-ups, Part A)
SPLIT_RHYTHM = 1.15


def _date_inside(texts: Sequence[str]) -> bool:
    """Three adjacent pieces of a run read as a real calendar date as a form prints one, year
    first or last in 4 digits, day and month in 2 ("1987 08 15" and a fourth piece): a date beside
    a number, not one split SIN."""
    return any(
        [len(t) for t in trio] in ([4, 2, 2], [2, 2, 4])
        and any(t.startswith(("19", "20")) and len(t) == 4 for t in trio)
        and _is_real_date("-".join(trio))
        for trio in (texts[k : k + 3] for k in range(len(texts) - 2))
    )


def _border_read_as_digit(words: Sequence[Word], line: Sequence[int], at: int) -> bool:
    """Whether the word at `at` is a comb's left border OCR read as a character ("1", "l", "|"):
    no digit of the run and no longer run's (CR-2's atk4 on main: the whole SIN showed). It hugs
    the next word, closer than the line's word gap (a real digit keeps its gap: "7" "0464"), AND
    the words after it hold 9 digits at the run's own rhythm without it. Otherwise it is a SIN's
    first digit: "1" "5552" "1735" (CR-2's atk6), and "1" "5552" "1735" with the marital "2"."""
    if at + 1 >= len(line) or str(words[line[at]]["text"]).strip() not in COMB_BORDER_LIKE:
        return False
    gap = float(words[line[at + 1]]["bbox"][0]) - float(words[line[at]]["bbox"][2])
    if gap >= COMB_BORDER_GAP * _normal_gap(words, list(line)):
        return False
    run: list[int] = []
    digits = 0
    for i in line[at + 1 : at + 1 + SPLIT_MOST]:
        text = str(words[i]["text"])
        if not SPLIT_PIECE.match(text):
            return False
        run.append(i)
        digits += len(_digits(text))
        if digits >= 9:
            break
    if digits != 9 or len(_digits(str(words[run[-1]]["text"]))) == 1:
        return False  # a lone last digit may be the next field's, or box 9: _split_runs' `both`
    # no slack: the run's span grows with the word being judged (CR-2's atk7: the printed "2")
    step = (float(words[run[-1]]["bbox"][2]) - float(words[run[0]]["bbox"][0])) / 9
    return all(
        float(words[b]["bbox"][0]) - float(words[a]["bbox"][2]) <= step
        for a, b in itertools.pairwise(run)
    )


def _span(words: Sequence[Word], idxs: Sequence[int]) -> float:
    return float(words[idxs[-1]]["bbox"][2]) - float(words[idxs[0]]["bbox"][0])


def _with_beside(words: Sequence[Word], line: Sequence[int], idxs: Sequence[int]) -> list[int]:
    """A run of the line with the digit word on either side at its own rhythm: what _date_comb
    reads, so box 9 past a date-shaped 8 digits makes it no date (CR-2's atk8: a real SIN starting
    with a date showed whole). A region can stop short of it: "1209" and "2" aren't comb-like."""
    first, last = list(line).index(idxs[0]), list(line).index(idxs[-1])
    reach = COMB_STEPS[1][1] * _span(words, idxs) / 8
    left, right = float(words[idxs[0]]["bbox"][0]), float(words[idxs[-1]]["bbox"][2])
    before = line[first - 1] if first > 0 else None
    after = line[last + 1] if last + 1 < len(line) else None
    out = list(idxs)
    if (
        before is not None
        and _digits(str(words[before]["text"]))
        and left - float(words[before]["bbox"][2]) <= reach
    ):
        out = [before, *out]
    if (
        after is not None
        and _digits(str(words[after]["text"]))
        and float(words[after]["bbox"][0]) - right <= reach
    ):
        out = [*out, after]
    return out


def _split_runs(
    words: Sequence[Word],
    lines: list[list[int]],
    taken: set[int],
    combed: frozenset[int],
    raw_words: Sequence[Word],
) -> list[Finding]:
    """N5 Part A: a 9-digit run that OCR split over 2 or 3 adjacent words in no 3-3-3 grouping
    ("0464542" "86", "04645" "4286", "04" "645428" "6"), which no rule above reads. Run last, so
    it sees only what they left. Exactly 9 digits, each piece digits only (a "," or "." makes it
    money's) and no digit word on either side (a longer run is a phone or account number).
    - Labelled (_comb_label: a SIN label before it on its line, or a header just above it, as
      the T1 prints its boxes): masked whole whatever its checksum, fail closed as a comb is.
      Also over 4 or 5 pieces ("0464" "54" "28" "6", a comb OCR read as plain words: N5's
      follow-ups, Part A), unless three of them read as a real date. A neighbour digit word
      counts only within the run's own rhythm too (SPLIT_RHYTHM), so the T1's marital "2" past
      box 9 never keeps a SIN raw.
    - Unlabelled: 2 or 3 pieces only, masked only when Luhn-valid and not money or across
      columns (_split_sin_in_context). An unlabelled 7 | 2 amount of a million or more is masked
      too 1 time in 10 (the Luhn rate): the product’s Q1, fail closed.
    - The nearest label decides: an account or policy label leaves it to those rules. Under a BN
      label, 2 or 3 pieces that pass Luhn, as a real root does, are a business number (M1: Taxprep
      prints a Schedule 50's BN as "99999 9999 RC9999", and no other rule reads it). One that
      fails is left as main leaves it: L2's M1 probe, a SIN header above it.
    - A BN program account right after it ("RC0001", FULL_BN's codes only) makes it a business
      number, unless a SIN label is local to it (_sin_labelled), as _full_bns reads the one-word
      form. With no BN label it shows no digit (PM on M1): main hid it as a SIN, and a SIN split
      5-4 before a code-shaped word must not show 4 digits.
    - `combed`: words a SIN comb already masked. A labelled run may cross them, and its words
      the comb left raw are masked too, fail closed (a comb OCR read as "0" "46454" "2" "8"
      "6": its region, counting the marital "2" as a box, stopped short of box 1). A raw word
      PAST a comb holding its 9 digits is none of its (a window from box 2 reached the "2")."""
    out: list[Finding] = []
    for li, full in enumerate(lines):
        above = lines[li - 1] if li > 0 else None
        # a lone separator word between two pieces is crossed, never masked, as the in-line rule
        # crosses it ("0464542" "|" "86": a divider OCR read as its own word)
        line = [
            i
            for k, i in enumerate(full)
            if not (
                str(words[i]["text"]).strip() in SPLIT_SEPARATORS
                and 0 < k < len(full) - 1
                and SPLIT_PIECE.match(str(words[full[k - 1]]["text"]))
                and SPLIT_PIECE.match(str(words[full[k + 1]]["text"]))
            )
        ]
        combed_here = [i for i in line if i in combed]
        for pos in range(len(line)):
            for span in range(2, SPLIT_MOST + 1):
                idxs = line[pos : pos + span]
                if len(idxs) < span or any(j in taken and j not in combed for j in idxs):
                    break
                raw = [j for j in idxs if j not in taken]
                if not raw:
                    continue  # all a comb's: a longer span may reach what it left
                texts = [str(words[j]["text"]) for j in idxs]
                pieces = [_digits(t) if SPLIT_PIECE.match(t) else "" for t in texts]
                if not all(pieces):
                    # a lone "l" for a 1 is no digit to _digits; under a SIN label it is a box
                    read = [
                        q or (_box(t)[0] if len(t) == 1 else "")
                        for q, t in zip(pieces, texts, strict=True)
                    ]
                    if (
                        len("".join(read)) == 9  # first: a page of lone "l"s asks for every span
                        and "".join(read).isdigit()
                        and all(read)
                        and (_comb_label(words, full, idxs)[0] == "sin")
                    ):
                        pieces = read
                if not all(pieces) or len("".join(pieces)) != 9:
                    continue
                kind, _ = _comb_label(words, full, idxs)
                if kind == "bn" and span <= 3 and raw == idxs and luhn_ok("".join(pieces)):
                    out.append(_split_bn(words, full, idxs, "".join(pieces), taken, tail=True))
                    break
                if kind in ("account", "policy", "bn"):
                    break
                if raw != idxs and kind != "sin":
                    continue  # a comb's masked words join a labelled run only
                if (
                    raw != idxs
                    and words[raw[0]]["bbox"][0] >= words[combed_here[-1]]["bbox"][2]
                    and sum(len(_digits(str(words[j]["text"]))) for j in combed_here) == 9
                ):
                    continue  # past a comb that holds its 9 digits: nothing is left of it
                if span > 3 and (kind != "sin" or _date_inside(pieces)):
                    continue  # 4 or 5 pieces only under a SIN label (Part A)
                if kind == "sin" and _date_comb(
                    words,
                    raw_words,
                    full,
                    idxs,
                    _with_beside(words, line, idxs),
                    _span(words, idxs) / 8,
                ):
                    continue  # the label is borrowed: the comb rule let this date go
                if kind == "sin" and _border_read_as_digit(words, line, pos):
                    continue  # the run starts at box 1, one word on
                # a digit word at a word gap on either side makes it part of a longer run; one past
                # a column break (the T1's date-of-birth boxes beside its SIN) does not
                limit = COLUMN_GAP * _normal_gap(words, line)
                a, b = words[idxs[0]]["bbox"][0], words[idxs[-1]]["bbox"][2]
                if kind == "sin":
                    limit = min(limit, SPLIT_RHYTHM * (b - a) / 9)
                border = kind == "sin" and pos > 0 and _border_read_as_digit(words, line, pos - 1)
                sides = (
                    [(line[pos - 1], a - words[line[pos - 1]]["bbox"][2])]
                    if pos > 0 and not border
                    else []
                )
                if pos + span < len(line):
                    sides.append((line[pos + span], words[line[pos + span]]["bbox"][0] - b))
                near = [j for j, gap in sides if _digits(str(words[j]["text"])) and gap <= limit]
                # 9 digits from a lone digit, with a lone digit next: either end may be the stray
                # ("1" "09" "4687" "60" "5"), and box 9 and the marital "2" look alike. Under a SIN
                # label both are masked, fail closed: refused, the whole SIN showed (CR-2's atk7)
                after = line[pos + span] if pos + span < len(line) else None
                gap_first = words[idxs[1]]["bbox"][0] - words[idxs[0]]["bbox"][2]
                both = (
                    kind == "sin"
                    and len(pieces[0]) == 1
                    and after is not None
                    and after not in taken
                    and len(_digits(str(words[after]["text"]))) == 1
                    and words[after]["bbox"][0] - b <= COMB_STEPS[-1][1] * (b - a) / 9
                    and (after in near or gap_first < COMB_BORDER_GAP * _normal_gap(words, line))
                )
                if near and not (both and near == [after]):
                    continue
                if both and after is not None:
                    raw = sorted({*raw, after}, key=lambda j: float(words[j]["bbox"][0]))
                digits, ok = "".join(pieces), luhn_ok("".join(pieces))
                span_all = full[full.index(idxs[0]) : full.index(idxs[-1]) + 1]  # with a separator
                if (
                    kind is None
                    and ok
                    and raw == idxs
                    and _program_word(words, full, idxs, taken) is not None
                    and not _sin_labelled(words, idxs[0], full, above)
                ):
                    found = _split_bn(words, full, idxs, digits, taken, tail=False)
                    if _split_sin_in_context(words, span_all, full, False):  # main's SIN, below
                        found.sin_ids = [str(words[j]["id"]) for j in idxs]
                    out.append(found)
                    break
                if kind == "sin" or (ok and _split_sin_in_context(words, span_all, full, False)):
                    ids = [str(words[j]["id"]) for j in raw]
                    if raw != idxs:  # what a comb left of it: no fingerprint of its own
                        ok = False
                    out.append(Finding("sin", ids, digits, not ok, partial=not ok))  # as _combs
                    taken.update(raw)
                    break
    return out


def _program_word(
    words: Sequence[Word], line: list[int], idxs: list[int], taken: set[int]
) -> int | None:
    """The word right after a split root when it is a BN program account ("RC0001"), else None."""
    nxt = line.index(idxs[-1]) + 1
    if (
        nxt < len(line)
        and line[nxt] not in taken
        and BN_SUFFIX.match(str(words[line[nxt]]["text"]).strip(_EDGE).upper())
    ):
        return line[nxt]
    return None


def _split_bn(
    words: Sequence[Word],
    line: list[int],
    idxs: list[int],
    root: str,
    taken: set[int],
    tail: bool,
) -> Finding:
    """A business number split over words, its program account joining the group as the in-line
    rule's does: "****", "****4567", "****" (WF-166). Without `tail`, every word "****"."""
    found = Finding("business_number", [str(words[j]["id"]) for j in idxs], root, no_tail=not tail)
    program = _program_word(words, line, idxs, taken)
    if program is not None:
        found.word_ids.append(str(words[program]["id"]))
        found.program_word = True
        taken.add(program)
    taken.update(idxs)
    return found


def _valid_from_later_word(
    words: Sequence[Word], line: list[int], pos: int, idxs: list[int], taken: set[int]
) -> bool:
    """Whether a Luhn-valid SIN run starts at a later word of this one. A run the SIN column takes
    though it fails Luhn must not take the first words of a valid SIN after a look-alike ("SOS"
    reads 505): the valid one's tail would print (L2's differential, attack seed 77, on N1)."""
    for q in range(pos + 1, pos + len(idxs)):
        for span in range(1, 6):
            later = line[q : q + span]
            if len(later) < span or any(j in taken for j in later):
                break
            run = _words_sin(words, later)
            if run is not None and luhn_ok(run[0].digits):
                return True
    return False


def find_identifiers(words: Sequence[Word]) -> list[Finding]:
    # Every rule below reads the words with their separators and digits folded (an en dash is
    # "-", a fullwidth digit is ASCII); mask_words still masks the original words.
    raw_words, words = words, [{**w, "text": fold_number_chars(str(w["text"]))} for w in words]
    taken: set[int] = set()
    handed: list[list[int]] = []  # 9 digits after a SIN label across separators (_partial_after)
    lines = _lines(words)
    # WF-166: a full BN first, so no rule reads its root as a SIN or an account number
    findings: list[Finding] = _full_bns(words, lines, taken)
    # WF-177: a comb next, before any rule can take a few of its cells as something else
    findings += _combs(words, taken)
    # WF-123: first, so no line's account or policy rule can take these digits as its value
    findings += _glued_labels(words, lines, taken) + _wrapped(words, lines, taken)
    for li, line in enumerate(lines):
        folded = [_fold(str(words[i]["text"])) for i in line]
        sin_labelled = bool(_label_end(folded, SIN_LABELS))
        above_labelled = li > 0 and bool(
            _label_end([_fold(str(words[i]["text"])) for i in lines[li - 1]], SIN_LABELS)
        )
        # SIN: one word, or the one SIN rule over up to five adjacent words (three groups and a
        # lone separator word in each gap, "123 | 456 | 789"); the split form needs context.
        for pos, i in enumerate(line):
            if i in taken:
                continue
            for span in range(1, 6):
                idxs = line[pos : pos + span]
                if len(idxs) < span or any(j in taken for j in idxs):
                    break
                sin_run = _words_sin(words, idxs)
                if sin_run is None:
                    continue
                shape, held = sin_run
                if _bn_context(words, held, line, lines[li - 1] if li > 0 else None):
                    # A bare BN root (its own word or words): masked, last 4 kept, kind
                    # business_number, hashed from the raw value before masking (product ruling,
                    # WF-104: L3's SIN backstop would refuse it unmasked). A full 15-character
                    # BN in one word never gets here (_full_bns took it). Its program account
                    # as the next word joins the group, so a fact citing both words is one
                    # masked identifier, shown as the one-word form is (WF-166).
                    ids = [str(words[j]["id"]) for j in held]
                    found = Finding("business_number", ids, shape.digits)
                    nxt = line.index(held[-1]) + 1
                    if nxt < len(line) and line[nxt] not in taken:
                        suffix = str(words[line[nxt]]["text"]).strip(_EDGE).upper()
                        if BN_SUFFIX.match(suffix):
                            found.word_ids.append(str(words[line[nxt]]["id"]))
                            found.program_word = True
                            taken.add(line[nxt])
                    findings.append(found)
                    taken.update(idxs)
                    break
                ok = luhn_ok(shape.digits)
                # under a SIN column header (CR-2 N1 on #419): as labelled as beside the label;
                # looked for only where it can change the answer
                column = (
                    not sin_labelled
                    and (shape.split or not ok)
                    and _sin_column(words, lines, li, held)
                )
                if column and not ok and _valid_from_later_word(words, line, pos, idxs, taken):
                    break  # a Luhn-valid SIN starts inside this run: the scan takes it there
                labelled = sin_labelled or above_labelled or column
                if shape.split and (
                    not _split_sin_in_context(words, idxs, line, labelled)
                    or (shape.money_gap and not labelled)
                ):
                    break
                if ok or sin_labelled or column:
                    ids = [str(words[j]["id"]) for j in held]
                    findings.append(Finding("sin", ids, shape.digits, not ok))
                    taken.update(idxs)
                break
        # A Luhn-valid 9-digit core glued to letters in one word ("046454286Exp", "SIN046454286",
        # OCR gluing): the whole word is masked; only a full BN ("081234567RP0001") is left.
        for i in line:
            text = str(words[i]["text"])
            if i in taken or text.isdigit() or not re.search(r"[A-Za-z]", text):
                continue
            gm = GLUED_RUN.search(text)
            if not gm or not luhn_ok(gm.group(1)) or FULL_BN_TAIL.match(text, gm.end()):
                continue
            kind = "business_number" if _bn_context(words, [i], line, None) else "sin"
            findings.append(Finding(kind, [str(words[i]["id"])], gm.group(1)))
            taken.add(i)
        # F3: a SIN label at the end of this line, groups continuing on the next line.
        # The digit tokens that END this line, then the next line's digit tokens from its start
        # until 9 digits: words after the last group ("310 on file") are not part of it (CR-2
        # c12975: the next line's first three words were taken, so "on" broke the join).
        if sin_labelled and li + 1 < len(lines):
            tail: list[int] = []
            for i in reversed(line):
                if i in taken or not _digits(str(words[i]["text"])):
                    break
                tail.insert(0, i)
            head: list[int] = []
            count = sum(len(_digits(str(words[j]["text"]))) for j in tail)
            for i in lines[li + 1]:
                if count >= 9 or i in taken or not _digits(str(words[i]["text"])):
                    break
                head.append(i)
                count += len(_digits(str(words[i]["text"])))
            idxs = (tail + head)[:3]
            ds = [_digits(str(words[j]["text"])) for j in idxs]
            if (
                tail
                and head
                and all(ds)
                and len("".join(ds)) == 9
                and not _bn_context(words, idxs, line)
            ):
                digits = "".join(ds)
                findings.append(
                    Finding("sin", [str(words[j]["id"]) for j in idxs], digits, not luhn_ok(digits))
                )
                taken.update(idxs)
        # WF-126 (CR-2 N1 on #132, PM: fail closed): digits right after a SIN/NAS label that are
        # fewer than nine, a misprint or an OCR drop, are masked whole with no digit shown. The
        # first token holds at least 3 digits, so "SIN 1 of 2" and a box number stay as printed.
        if sin_labelled:
            for _, end in _label_end(folded, SIN_LABELS):
                run = _partial_after(
                    words, line, end, lines[li + 1] if li + 1 < len(lines) else [], taken, handed
                )
                if run:
                    digits = "".join(_digits(str(words[j]["text"])) for j in run)
                    ids = [str(words[j]["id"]) for j in run]
                    findings.append(Finding("sin", ids, digits, True, partial=True))
                    taken.update(run)
        # Account / policy numbers after a label, same line first, else the cell below.
        bn_line = _bn_line(words, line)  # e.g. "Employer's account number": a BN
        for kind, labels in (("policy_number", POLICY_LABELS), ("account_number", ACCOUNT_LABELS)):
            if bn_line:
                continue
            for start, end in _label_end(folded, labels):
                # An explicit label ('Account number', 'Account:', 'Policy #', 'Account No.')
                # masks its value whatever it looks like, a real date included. Only a bare
                # one-word header ('Account') lets a REAL calendar date through (product ruling on
                # CR-2 #25 D1): a date column under it is a date, '12-34-5678' is not.
                explicit = end - start > 1 or _marked_label(words, line, start)
                rest = line[end:]
                if rest and _fold(str(words[rest[0]]["text"])).rstrip(":") in LABEL_MARKS:
                    rest = rest[1:]  # "Policy # QL-...": the mark is not part of the value
                cand = _value_after(words, rest, taken, date_exempt=not explicit)
                if not cand and not explicit:
                    cand = _joined_groups(words, rest, taken)
                if not cand and li + 1 < len(lines):
                    lab = [line[k] for k in range(max(0, end - 1), end)]
                    cand = _value_below(words, lab, lines[li + 1], taken, not explicit)
                    if not cand:
                        # then under the whole phrase: a phrase-only label ("Mortgage number",
                        # N5 Part C) has no one-word label standing over its value. Its last
                        # word first, so every cell main took is the one taken (L1 on N5)
                        lab = line[start:end]
                        cand = _value_below(words, lab, lines[li + 1], taken, not explicit)
                if cand:
                    raw = "".join(str(words[j]["text"]) for j in cand)
                    findings.append(Finding(kind, [str(words[j]["id"]) for j in cand], raw))
                    taken.update(cand)
    # N5 Part A: a SIN split over 2-3 words in no 3-3-3 grouping, from what every rule left
    comb_ids = {wid for f in findings if f.comb for wid in f.word_ids}
    combed = frozenset(i for i, w in enumerate(words) if str(w["id"]) in comb_ids)
    findings += _split_runs(words, lines, taken, combed, raw_words)
    # 9 digits after a SIN label across separators went to the split rule, which takes only 2-3
    # plain pieces: what it leaves is masked whole, fail closed as WF-126 masks fewer than 9, its
    # separators as printed ("SIN 0464 | 54 | 28 | 6", "SIN 046-4542 | 86": CR-2's B2 on #384)
    for run in handed:
        left = [j for j in run if j not in taken]
        if left:
            digits = "".join(_digits(str(words[j]["text"])) for j in left)
            ids = [str(words[j]["id"]) for j in left]
            findings.append(Finding("sin", ids, digits, True, partial=True))
            taken.update(left)
    return findings


LABEL_MARKS = {"no", "no.", "number", "num", "numero", "#", "n°", "n.", "nº"}
DATE_LIKE = re.compile(r"\d{4}[/\-.]\d{1,2}[/\-.]\d{1,2}|\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4}")
MONEY_LIKE = re.compile(r"[$€]|^\d{1,3}(,\d{3})*\.\d{2}$|^\d+\.\d{2}$|^\d+,\d{2}$")
# An identifier token: letters/digits with inner '-', '/' or '.' ('5C-7718-2204', '12/34/5678').
ID_TOKEN = re.compile(r"[0-9A-Za-z](?:[0-9A-Za-z\-/.]*[0-9A-Za-z])?")


def _is_real_date(text: str) -> bool:
    """A real calendar date (1900-2100), read every way it could be written: year first, day
    first or month first. Shape alone is not enough (CR-2 #25 D1): '12-34-5678' after an
    account label is an account number, since month 34 does not exist."""
    m = DATE_LIKE.fullmatch(text)
    if not m:
        return False
    parts = [int(x) for x in re.split(r"[/\-.]", text)]
    if len(text.split("-")[0]) == 4 or len(text.split("/")[0]) == 4:
        orders = [(parts[0], parts[1], parts[2])]  # y, m, d
    else:
        y = parts[2] + (2000 if parts[2] < 50 else 1900) if parts[2] < 100 else parts[2]
        orders = [(y, parts[1], parts[0]), (y, parts[0], parts[1])]  # d-m-y, m-d-y
    for year, month, day in orders:
        if 1900 <= year <= 2100:
            try:
                dt.date(year, month, day)
                return True
            except ValueError:
                continue
    return False


def _identifier_shaped(text: str) -> bool:
    """Under a bare header only an identifier-looking value counts: a letter or separator
    inside, or at least 6 digits. A quantity, a year or a term ('1500', '2025', '36') does
    not (CR-2 #25)."""
    return bool(re.search(r"[A-Za-z\-/.]", text)) or sum(c.isdigit() for c in text) >= 6


def _marked_label(words: Sequence[Word], line: list[int], pos: int) -> bool:
    """A one-word account/policy label counts only as 'Account:' / 'Policy #' or when 'No' /
    'number' follows (CR-2 #25 C3): a bare column header must not take the cell below."""
    text = str(words[line[pos]]["text"]).strip()
    if text.endswith((":", "#")):
        return True
    nxt = _fold(str(words[line[pos + 1]]["text"])).rstrip(":") if pos + 1 < len(line) else ""
    return nxt in LABEL_MARKS


def _value_after(
    words: Sequence[Word], rest: list[int], taken: set[int], date_exempt: bool = False
) -> list[int]:
    out: list[int] = []
    for i in rest[:3]:
        text = str(words[i]["text"])
        if (
            i in taken
            or not ID_TOKEN.fullmatch(text)
            or not re.search(r"\d", text)
            or (date_exempt and _is_real_date(text))
            or (date_exempt and not _identifier_shaped(text))
            or MONEY_LIKE.search(text)
        ):
            break
        out.append(i)
    return out if sum(c.isdigit() for j in out for c in str(words[j]["text"])) >= 4 else []


def _joined_groups(words: Sequence[Word], rest: list[int], taken: set[int]) -> list[int]:
    """After a BARE label on its own line, spaced digit groups judged as one value (WF-125, CR-2):
    "Account 555 123 456" was stored as printed, since no one group reaches 6 digits. At least
    two pure-digit tokens in a row, 6 digits in all; a year or a term ("Account 2025",
    "Account 36 months") is still not a value. The cell below a bare header is unchanged."""
    run: list[int] = []
    for i in rest[:3]:
        if i in taken or not str(words[i]["text"]).isdigit():
            break
        run.append(i)
    digits = sum(len(str(words[i]["text"])) for i in run)
    if len(run) < 2 or digits < 6:
        return []
    # An amount in spaced thousands ("Compte 1 250 000 $", "Policy 125 000 $": a face amount)
    # or a date ("Account 2025 12 31") is not an identifier (CR-2 B1 on #133): a currency mark
    # right after the run, or a run that reads as a real calendar date, leaves it as printed.
    nxt = rest[len(run)] if len(run) < len(rest) else None
    after = str(words[nxt]["text"]) if nxt is not None else ""
    if (
        after.upper() in CURRENCY
        or _fold(after).rstrip(".") in MONEY_WORDS
        or after.startswith(("$", "€", "%"))
        or DECIMAL_TAIL.match(after)
        or _is_real_date("-".join(str(words[i]["text"]) for i in run))
    ):
        return []
    return run


def _value_below(
    words: Sequence[Word],
    label: list[int],
    below: list[int],
    taken: set[int],
    date_exempt: bool = False,
) -> list[int]:
    if not label:
        return []
    x0, x1 = words[label[0]]["bbox"][0], words[label[-1]]["bbox"][2]
    under = [i for i in below if words[i]["bbox"][0] < x1 and words[i]["bbox"][2] > x0]
    return _value_after(words, under, taken, date_exempt)


# -- the API ------------------------------------------------------------------------------------


def _masked_texts(f: Finding) -> list[str]:
    """What each of a finding's words shows once masked."""
    if f.kind == "sin":  # no digit (R1-A); a partial, unsettled or comb one is '***' per word
        whole = len(f.word_ids) == 1 and not (f.partial or f.no_tail or f.comb)
        return [mask_sin_text(f.value)] if whole else ["***"] * len(f.word_ids)
    if f.no_tail:  # a business number with no BN label to say so: no digit (PM on M1)
        return ["****"] * len(f.word_ids)
    if f.program_word:  # a full BN over its words: "****4567" then "****" (WF-166)
        return ["****"] * (len(f.word_ids) - 2) + [mask_tail(f.value), "****"]
    masked = mask_tail(f.value)  # a full BN in one word too: "****4567" (WF-166)
    return ["****"] * (len(f.word_ids) - 1) + [masked]


MIXED_BARS, MAX_READINGS = 5, 4096  # past these a ruled line or a table stops being tried
RULES, DIGITS = re.compile(r"[|Il]"), frozenset("0123456789")
# a balance beside a number, no part of it: "1,234.56" or "$789.00", never a bare "7.40"
AMOUNT = re.compile(r"[(-]*(\$[0-9]+|\$?[0-9]{1,3}(,[0-9]{3})+)\.[0-9]{2}\)?")


def _read(w: Word) -> str:
    """A word as the last guards read it: OCR's look-alikes are digits ("O464")."""
    return fold_number_chars(str(w["text"])).translate(LOOKALIKES)


def _readings(w: Word) -> set[str]:
    """Every way a word's digits can read: look-alikes are digits, and a printed rule, read as "|",
    "I", "l" or a lone "1", is a 1 or nothing. So is a word with no digit of its own. With more
    than MIXED_BARS, it's a ruled line: all 1s or all nothing, or a page hangs."""
    raw = str(w["text"]).strip()
    parts = ["", ""] if raw == "1" else RULES.split(raw)
    n = len(parts) - 1
    ways = product(("1", ""), repeat=n) if n <= MIXED_BARS else (("1",) * n, ("",) * n)
    reads = {
        "".join(c for c in fold_number_chars(text).translate(LOOKALIKES) if c in DIGITS)
        for bars in ways
        for text in ["".join(a + b for a, b in zip_longest(parts, bars, fillvalue=""))]
    }
    alone = len(raw) == 1 or not any(c in DIGITS for c in fold_number_chars(raw))
    return reads | {""} if alone else reads  # a lone digit between two groups can be no part of it


def _reads_hidden(run: Sequence[Word]) -> bool:
    """Whether any unbroken stretch of these words can read as nine digits or a card's length and
    pass Luhn, with any one word in it skipped. A stretch, never the whole run: a word beside the
    number can fold to digits ("IS", a lone "|") and mustn't push it past the length, and one word
    between the groups mustn't hide what it splits. Too many readings to try stays hidden."""
    reads: set[tuple[str, bool]] = set()  # what's read so far, and whether a word has been skipped
    for w in run:
        reads.add(("", False))  # any word can start a stretch
        texts = _readings(w)
        kept = {(r + t, s) for r, s in reads for t in texts if len(r + t) <= CARD_DIGITS[1]}
        reads = kept | {(r, True) for r, s in reads if r and not s}
        if len(reads) > MAX_READINGS:
            return True
        long = {r for r, _ in reads if len(r) == 9 or CARD_DIGITS[0] <= len(r)}
        if any(luhn_ok(r) and r.strip("0") for r in long):  # all zeros is a blank row
            return True
    return False


def _take_the_rest(found: Sequence[Finding], words: Sequence[Word]) -> None:
    """A first word with no plain digit, like "o" or a circled 1, can shift a SIN's window ("o"
    "58297086" "9"), and every SIN on that line with it, so the digits straight after them are
    hidden too, as main hides them. Only then: after a plain SIN a T4 prints box labels, and after a
    T1's comb, misread or not, its marital status."""
    taken = {wid for f in found for wid in f.word_ids}
    at = {str(w["id"]): k for k, w in enumerate(words)}
    sins = [f for f in found if f.kind == "sin"]
    firsts = [words[at[f.word_ids[0]]] for f in sins]
    shifted = {w.get("line") for w in firsts if not any(c in DIGITS for c in str(w["text"]))}
    for f, first in zip(sins, firsts, strict=True):
        if first.get("line") not in shifted:
            continue
        for w in words[at[f.word_ids[-1]] + 1 :]:
            same = w.get("line") == words[at[f.word_ids[-1]]].get("line")
            if same and not any(c.isalnum() for c in _read(w)):
                continue  # a separator: the digits go on after it
            if not same or not _read(w).isdigit() or str(w["id"]) in taken:
                break
            f.word_ids = [*f.word_ids, str(w["id"])]


def _is_starred(w: Word) -> bool:
    return "mask" in w and "*" in str(w["text"])


def _in_doubt(found: Sequence[Finding], words: Sequence[Word]) -> set[str]:
    """The word ids of every number that could be a SIN or a card, read whole: a split number's
    findings are decided together, so no piece of one shows. In reading order, a number runs over
    separators, line breaks, and any word tagged or reading as digits, and one word with letters
    stands inside it: two in a row end it, so label and value rows can chain. A run already holding
    stars is the rest of a hidden number (the reader's second pass). In doubt a number stays as
    main stores it: a SIN stays hidden first (PM, 11-01)."""
    tagged = {wid for f in found for wid in f.word_ids}
    doubt: set[str] = set()
    run: list[Word] = []
    through = False  # one word with letters may stand inside a number, and reads as nothing

    def settle() -> None:
        nonlocal run
        if any(_is_starred(w) for w in run) or _reads_hidden(run):
            doubt.update(str(w["id"]) for w in run if str(w["id"]) in tagged)
        run = []

    for w in words:
        read = _read(w)
        if (
            str(w["id"]) in tagged
            or _is_starred(w)
            or (
                any(c.isdigit() for c in read)
                and not any(c.isalpha() for c in read)
                and not AMOUNT.fullmatch(read)
            )
        ):
            run.append(w)
            through = False
        elif any(c.isalnum() for c in read) and not AMOUNT.fullmatch(read):
            if run and not through:
                run.append({**w, "text": ""})
                through = True
            else:
                settle()
                through = False
    settle()
    return doubt


def _starred(f: Finding, words: Sequence[Word], doubt: set[str]) -> bool:
    """Whether a finding's words are hidden. Only the SIN is (10-31): an account, policy or
    business number keeps its text and its mask, which ties it to its fact and its hash. Two stay
    starred, failing closed: a card number (PM 10-31), and a number the last guards read as a SIN.
    assert_masked refuses that before every model call and the pages' WF001 won't store it: every
    bare BN root, whose check digit is Luhn's, and about 1 in 10 nine-digit accounts. A real
    account number that passes is the accepted cost: a SIN stays hidden first (PM, 11-01). A
    finding that may show no digit (`no_tail`) is starred whatever its kind."""
    if f.kind == "sin" or f.no_tail or doubt & set(f.word_ids):
        return True
    ids = set(f.word_ids)
    starred = " ".join("****" if str(w["id"]) in ids else str(w["text"]) for w in words)
    return len(sin_runs(" ".join(str(w["text"]) for w in words))) > len(sin_runs(starred))


def _stored_texts(
    f: Finding, words: Sequence[Word], by_id: Mapping[str, Word], doubt: set[str]
) -> list[str]:
    """What each of a finding's words stores: as masked, or as printed (_starred)."""
    hidden = _starred(f, words, doubt)
    return _masked_texts(f) if hidden else [str(by_id[w]["text"]) for w in f.word_ids]


def _settled(f: Finding) -> bool:
    """A SIN read whole and in order, so its hash names the printed number (#671)."""
    return not (f.checksum_failed or f.partial or f.no_tail)


def _own_value(w: Word) -> bool:
    """A word that is a value, not part of a label: hidden, or three digits or more."""
    return "mask" in w or len(_digits(str(w["text"]))) >= 3


def _labelled_otherwise(words: Sequence[Word], ids: Sequence[str]) -> bool:
    """#800: the nine digits are labelled as some other number: an account, policy or reference
    label in the one to three words right before them, with no SIN label nearer; or, with no
    label there, such a label in the cell right above and no SIN label in it. The same local
    reading _bn_context gives a business number label. The check digit passes for one number in
    ten, so a labelled account number can be hidden as a SIN: the mask stays, as it always did,
    but that hash names no SIN and earns no fingerprint.
    #806: a SIN's own label can hold one of those words: "SIN of account holder", "NAS du
    titulaire de la police". So a lone word (OTHER_NUMBER_WORDS) counts only when no SIN label
    sits anywhere in the label before the digits, read back to the line's start or to the value
    before it. A label that names a number of its own (OTHER_NUMBER_NAMES: "SIN on file Account
    number") counts wherever a SIN label further back may be. And a line above that holds a
    value of its own ("Account 4471 RRSP") is no header cell for the digits under it."""
    held = set(ids)
    lines = _lines(words)
    for li, line in enumerate(lines):
        idxs = [i for i in line if str(words[i]["id"]) in held]
        if not idxs:
            continue
        start = line.index(idxs[0])
        before = " ".join(_fold(str(words[i]["text"])) for i in line[max(0, start - 3) : start])
        other_at = _has_label(before, OTHER_NUMBER_LABELS)
        sin_at = _has_label(before, SIN_LABELS)
        if other_at >= 0 or sin_at >= 0:
            if other_at <= sin_at:
                return False
            if _has_label(before, OTHER_NUMBER_NAMES) > sin_at:
                return True
            first = next((k + 1 for k in range(start - 1, -1, -1) if _own_value(words[line[k]])), 0)
            label = " ".join(_fold(str(words[i]["text"])) for i in line[first:start])
            return _has_label(label, SIN_LABELS) < 0
        above = lines[li - 1] if li > 0 else []
        if above and all("bbox" in words[i] for i in (*idxs, *above)):
            text = _cell_above(words, idxs, above)
            if "*" in text or re.search(r"[0-9]{3}", text):
                return False
            return _has_label(text, OTHER_NUMBER_LABELS) >= 0 and _has_label(text, SIN_LABELS) < 0
        return False
    return False


def _digit_group(w: Word) -> bool:
    """A group a longer number could go on with: three digits or more, no amount. A shorter one
    is a form's box number or the box after a comb (a T4's "12", a T1's marital status)."""
    core = fold_number_chars(str(w["text"])).strip("-.,")
    return _masked_sin(w) or (len(_digits(core)) >= 3 and "." not in core and "," not in core)


def _stands_alone(words: Sequence[Word], ids: Sequence[str]) -> bool:
    """#794: nine digits that are no part of a longer number. Their words hold no tenth digit,
    and no group of three or more digits sits right before or after on the line, within twice
    the line's normal word gap or the run's own. Twelve digits in threes can pass the check digit
    by chance: the mask stays, but that hash names no SIN. An amount or a number a column away is
    no part. Another SIN right beside it is such a group, hidden or not: of two SINs side by side
    neither stands alone, as it is not clear whose each is (#803).
    Before and after are read from where the words are, left to right, whenever every word of
    the line has a box: a reader may list a line in another order (#803). With no boxes the
    listed order is all there is, and a missing gap reads as touching. A group of digits found
    between the run's own words is part of something longer either way."""
    held = set(ids)
    if _whole_sins.get() is None:  # nothing is noted: masking runs no line of this
        return False
    if sum(c.isdigit() for w in words if str(w["id"]) in held for c in str(w["text"])) > 9:
        return False
    for line in _lines(words):
        if not any(str(words[i]["id"]) in held for i in line):
            continue
        placed = all("bbox" in words[i] for i in line)
        if placed:  # a stable sort: words at one left edge keep their listed order
            line = sorted(line, key=lambda i: float(words[i]["bbox"][0]))
        at = [k for k, i in enumerate(line) if str(words[i]["id"]) in held]
        if any(_digit_group(words[line[k]]) for k in range(at[0], at[-1]) if k not in at):
            return False
        gaps = [0.0] * len(line)  # gaps[k]: from word k to the next; no box reads as touching
        reach = 0.0
        if placed:
            for k, (a, b) in enumerate(itertools.pairwise(line)):
                gaps[k] = float(words[b]["bbox"][0]) - float(words[a]["bbox"][2])
            own = max((gaps[k] for k in at[:-1]), default=0.0)
            reach = COLUMN_GAP * max(_normal_gap(words, line), own)
        for k, between in ((at[0] - 1, at[0] - 1), (at[-1] + 1, at[-1])):
            if 0 <= k < len(line) and _digit_group(words[line[k]]) and gaps[between] <= reach:
                return False
    return True


def _is_lone_sin(words: Sequence[Word], ids: Sequence[str]) -> bool:
    """What a fingerprint asks of nine digits already held as a SIN: no part of a longer number
    (#794), and not labelled as some other number (#800)."""
    return _stands_alone(words, ids) and not _labelled_otherwise(words, ids)


def mask_words(words: Sequence[Word], master_key: bytes, firm_id: str) -> MaskResult:
    """Return a copy of the words with every identifier hashed and tied to its mask, and the SIN
    hidden (_starred; inputs unchanged)."""
    key = firm_key(master_key, firm_id)
    out = [dict(w) for w in words]
    by_id = {str(w["id"]): w for w in out}
    result = MaskResult(out)
    found = list(find_identifiers(words))
    _take_the_rest(found, words)
    doubt = _in_doubt(found, words)
    for f in found:
        h = identifier_hash(key, f.kind, f.value)
        alone = f.kind == "sin" and _settled(f) and _is_lone_sin(words, f.word_ids)
        whole = _note_whole_sin(h, f.value, settled=alone)
        group = f"g-{f.word_ids[0]}"  # matches L3's redact_page_words: g-<first word id>
        for wid, text in zip(f.word_ids, _stored_texts(f, out, by_id, doubt), strict=True):
            w = by_id[wid]
            w["text"] = text
            w["mask"] = {"kind": f.kind, "hash": h, "group": group, **whole}
        _cover(by_id[f.word_ids[0]], by_id[f.word_ids[-1]], f)
        result.findings.append((f.kind, list(f.word_ids), f.checksum_failed))
        f.value = ""  # drop the raw value as soon as it is hashed
    return result


def remask_words(
    words: Sequence[Word],
    master_key: bytes,
    firm_id: str,
    grow: bool = True,
    kinds: Collection[str] | None = None,
) -> tuple[list[Word], list[dict[str, Any]]]:
    """Mask what stored words still show (L1's R1-A re-mask of every current reading): the same
    find_identifiers mask_words runs, comb rule included, keeping only identifiers none of whose
    words is masked yet (a masked word counts as taken). Returns the corrected copy and one
    repair per changed word in WF-56's PageRepair shape {word_id, kind, hash, group, text}.
    `grow` grows a comb an older pass masked in part (_grow_combs): the stored re-mask only. The
    reader's own re-read after a cut passes False, as its masks are this reading's own (product ruling
    (a) on N5). `kinds`, when given, are the only identifiers it touches: the stored re-mask's is
    the SIN, so a stored page takes no new mask on anything else (10-31). A business
    number main read as a SIN (`sin_ids`, M1) is written as main's SIN finding, so a stored page
    and its facts' clean-up are main's byte for byte (CR-2 on #413). Idempotent: a second pass
    finds nothing."""
    key = firm_key(master_key, firm_id)
    out = [dict(w) for w in words]
    by_id = {str(w["id"]): w for w in out}
    masked = {str(w["id"]) for w in words if "mask" in w}
    repaired: list[dict[str, Any]] = []
    found = list(find_identifiers(words))
    doubt = _in_doubt(found, words)
    for f in found:
        if kinds is not None and f.kind not in kinds and f.sin_ids is not None:
            main = Finding("sin", f.sin_ids, f.value)
            f.value = ""
            f = main
        if any(wid in masked for wid in f.word_ids) or (kinds is not None and f.kind not in kinds):
            f.value = ""
            continue
        h = identifier_hash(key, f.kind, f.value)
        alone = f.kind == "sin" and _settled(f) and _is_lone_sin(words, f.word_ids)
        whole = _note_whole_sin(h, f.value, settled=alone)
        group = f"g-{f.word_ids[0]}"
        for wid, text in zip(f.word_ids, _stored_texts(f, out, by_id, doubt), strict=True):
            w = by_id[wid]
            w["text"] = text
            w["mask"] = {"kind": f.kind, "hash": h, "group": group, **whole}
            repaired.append(
                {"word_id": wid, "kind": f.kind, "hash": h, "group": group, "text": text}
            )
        _cover(by_id[f.word_ids[0]], by_id[f.word_ids[-1]], f)
        f.value = ""
    if grow:
        repaired += _grow_combs(out)
    # the words as OCR read them: nothing opens a "|" first (CR-1 B1 on #487: a SIN's "1" read
    # as "|" at a group's start would lose its run, PM 11-05)
    if kinds is None or "sin" in kinds:
        guarded = mask_refused_runs(out, key)
        taken = {r["word_id"] for r in guarded}
        repaired = [r for r in repaired if r["word_id"] not in taken] + guarded
    return out, repaired


GUARD_RULE = "guard_run"  # a repair's `rule`: masked because the last guard would refuse it
GUARD_FLAG = "number_hidden_as_sin"  # the page's quality flag when one was (the review's note)


def laid_out(lines: Sequence[Sequence[Word]], sep: str) -> tuple[str, list[tuple[int, int, str]]]:
    """Words as one text, a space between words and `sep` between lines, and where each word
    sits in it: (start, end, id)."""
    parts: list[str] = []
    places: list[tuple[int, int, str]] = []
    at = 0
    for n, line in enumerate(lines):
        for k, w in enumerate(line):
            gap = (sep if n else "") if k == 0 else " "
            text = str(w["text"])
            parts += [gap, text]
            at += len(gap)
            places.append((at, at + len(text), str(w["id"])))
            at += len(text)
    return "".join(parts), places


def page_lines(words: Sequence[Word]) -> tuple[str, list[tuple[int, int, str]]]:
    """The page's visible words, one printed line per line of text (the page text read_step
    checks and stores, steps.visible_text), and where each word sits in it."""
    lines: dict[str, list[Word]] = {}
    for w in words:
        if not w.get("hidden"):
            lines.setdefault(str(w.get("line", "")), []).append(w)
    return laid_out(list(lines.values()), "\n")


def mask_refused_runs(words: list[Word], key: bytes) -> list[dict[str, Any]]:
    """F1b (b) (product ruling 11-04): mask as a SIN, in place, every run assert_masked would refuse
    in either text the last guards read a page as: its visible lines (read_step, and the stored
    page text) and every word joined (the stored words). The guard refused the whole document
    before; now only the run is hidden, boxed on the picture and kept as a SIN everywhere after
    (Show audits it as one, and no number may be read from it). Run last, on the words as
    stored, so the guard reads what was masked. Returns WF-56's repair shape, each with `rule`
    GUARD_RULE. A run whose digits sit only in words already masked as a SIN is left: the guard
    still refuses it, fail closed."""
    repaired: list[dict[str, Any]] = []
    for _ in range(len(words) + 1):  # each round masks at least one word
        by_id = {str(w["id"]): w for w in words}
        order = {wid: n for n, wid in enumerate(by_id)}
        run: tuple[str, list[str]] | None = None
        for text, places in (page_lines(words), laid_out([words], "\n")):
            for span in sin_spans(text):
                held = {wid for a, b, wid in places for ga, gb in span.groups if a < gb and ga < b}
                ids = [i for i in sorted(held, key=order.__getitem__) if not _masked_sin(by_id[i])]
                if ids:
                    run = (span.digits, ids)
                    break
            if run:
                break
        if run is None:
            return repaired
        digits, ids = run  # one at a time: masking one run can end another
        h = identifier_hash(key, "sin", digits)
        whole = _note_whole_sin(h, digits, settled=_is_lone_sin(words, ids))
        group = f"g-{ids[0]}"
        texts = [mask_sin_text(digits)] if len(ids) == 1 else ["***"] * len(ids)
        for wid, text in zip(ids, texts, strict=True):
            by_id[wid]["text"] = text
            by_id[wid]["mask"] = {"kind": "sin", "hash": h, "group": group, **whole}
            repaired.append(
                {
                    "word_id": wid,
                    "kind": "sin",
                    "hash": h,
                    "group": group,
                    "text": text,
                    "rule": GUARD_RULE,
                }
            )
    return repaired


def _masked_sin(w: Word) -> bool:
    mask = w.get("mask")
    return isinstance(mask, dict) and mask.get("kind") == "sin"


GROW_ROUNDS = 12  # a grown comb is re-read until nothing joins: each round adds a word
# pitches: a last box ending this close to box 9's slot is box 9, read, and its own word covers
# it (main's whole T1 combs are never redrawn); a dropped box 9's comb ends on box 8, a pitch or
# more short. Then the cover must reach within COVER_SLACK of the slot: a digit's ink is at most
# 3/5 of its box, so none of it shows (L1 on (a): 0.75 left a sliver).
COVER_SHORT = 0.75
COVER_SLACK = 0.2
COVER_REACH = 1.5  # an end's own steps past its box centre: a dropped end box's slot, no more
COMB_IRREGULAR = (
    0.2  # a step this far from a whole number of pitches: the cells aren't one box each
)


def _irregular(centres: Sequence[float], pitch: float) -> bool:
    """Whether a comb's box steps stray from whole boxes: a photo's merged cells (their centres
    sit between boxes) or a steep photo's growing pitch. A regular comb's steps, a dropped box's
    included, are whole boxes within a fifth (COMB_IRREGULAR)."""
    steps = [(b - a) / pitch for a, b in itertools.pairwise(centres)]
    return any(abs(r - round(r)) > COMB_IRREGULAR for r in steps)


COVER_MERGED = 0.6  # a stored masked cell wider than this many of its comb's pitches: merged cells


def _box_slots(words: Sequence[Word], cells: Sequence[int], pitch: float) -> list[float] | None:
    """Each box's centre, left to right, one per box read: a raw piece of n digits (a photo's
    merged cells) spans n boxes around its centre. A stored masked cell is one box when narrow;
    None when one is wider than COVER_MERGED pitches, as merged cells hide how many they hold."""
    narrow = _border_width(words, cells)
    slots: list[float] = []
    for i in cells:
        width = float(words[i]["bbox"][2]) - float(words[i]["bbox"][0])
        if width < narrow:
            continue  # a border
        if "mask" in words[i]:
            if width > COVER_MERGED * pitch:
                return None
            slots.append(_cx(words[i]))
            continue
        for _, cx, t in _pieces(words, i) or []:
            if any(c.isdigit() for c in t):
                slots += [cx + (k - (len(t) - 1) / 2) * pitch for k in range(len(t))]
    return sorted(slots)


def _dropped_ends(
    words: Sequence[Word], cells: Sequence[int], pitch: float, floor: float | None
) -> tuple[float, float] | None:
    """N5's follow-ups, Part B: where a SIN comb's cover must reach when OCR dropped boxes at its
    ends, or None when its boxes span all 9. Which end lost them the page can't say, so both
    ends reach past their last box read over as many boxes as are missing, to the far one's
    border, in that end's own step (_end_steps: a steep photo's last step is longer). Box 1
    dropped under a header that starts right of it, or a same-line label more than 9 pitches
    back, left part of its ink outside the cover; box 9 (or 8 and 9) dropped on a steep photo
    the same at the other end (CR-2's probe4 and probe6). The start never passes `floor`, a
    same-line label's right edge. A cell joined across a step that is no whole number of
    pitches is not one of its boxes (the T1's marital "2", 1.43 pitches past box 9's border)."""
    slots = _box_slots(words, cells, pitch)
    if not slots or len(slots) < 2:
        return None

    def whole(a: int, b: int) -> bool:
        r = (slots[b] - slots[a]) / pitch
        return abs(r - round(r)) <= COMB_IRREGULAR

    lo, hi = 0, len(slots) - 1
    while hi > lo and not whole(hi - 1, hi):
        hi -= 1
    while lo < hi and not whole(lo, lo + 1):
        lo += 1
    core = slots[lo : hi + 1]
    boxes = 1 + sum(max(1, round((b - a) / pitch)) for a, b in itertools.pairwise(core))
    missing = 9 - boxes
    if missing <= 0 or len(core) < 2:
        return None
    first_step, last_step = _end_steps(core, pitch)
    x0 = core[0] - (missing + 0.5) * first_step
    return (x0 if floor is None else max(x0, floor)), core[-1] + (missing + 0.5) * last_step


SIN_GROUP_WORDS = 12  # redact_page_words' most words in one SIN group (0057)
JOINER = re.compile(r"[0-9OoIlSB!?]")  # a digit or a look-alike: a bare "|" border holds none


def _rect(quad: Sequence[Sequence[float]]) -> tuple[float, float, float, float]:
    xs, ys = [float(q[0]) for q in quad], [float(q[1]) for q in quad]
    return min(xs), min(ys), max(xs), max(ys)


def _covered_cells(words: Sequence[Word], cover: int, line: Sequence[int]) -> list[int] | None:
    """The cells under `cover`'s quad, left to right: the SIN words on its line with its hash
    whose centre lies inside the quad's x-extent. None when one of them reaches past the quad,
    which then spans no comb. A T4's slips print 2-up, the same SIN twice on one line, so only
    the quad tells the two combs apart."""
    x0, _, x1, _ = _rect(words[cover]["quad"])
    h = words[cover]["mask"]["hash"]
    cells = [
        i
        for i in line
        if (words[i].get("mask") or {}).get("kind") == "sin"
        and words[i]["mask"].get("hash") == h
        and x0 - GROW_TOL <= _cx(words[i]) <= x1 + GROW_TOL
    ]
    if any(
        float(words[i]["bbox"][0]) < x0 - GROW_TOL or float(words[i]["bbox"][2]) > x1 + GROW_TOL
        for i in cells
    ):
        return None
    return sorted(cells, key=lambda i: _cx(words[i]))


def _grow_combs(words: list[Word]) -> list[dict[str, Any]]:
    """A comb SIN an older pass masked only in part is grown to N5's region (L1 on N5, product ruling
    (a)): box 1 left raw under a steep photo's shorter step (CR-2's N7 on #346), or a cover that
    ends short of a dropped box 9 (N6). find_identifiers can't see such a comb again (its cells
    read "***"), so each comb, a SIN word's quad spanning at least COMB_MIN_CELLS cells
    (_covered_cells), is read from its cells: their pitch, its label, N5's region, at most 9
    boxes. A comb find_identifiers masked in this same pass is read too: its next pass sees it
    stored, and must find it settled (the real set: a comb N5 masked whole, re-read on remask's
    own re-pass, moved its cover and the page would have been withheld).
    - Raw words in the region holding a digit or a look-alike join, with the comb's stored hash
      (its digits are gone, so the hash can't be recomputed, and a partial comb's hash matches no
      one, as _combs does). Only they are repaired, in groups of their own under
      redact_page_words' cap: the comb's own group, up to 12 words already, is never rewritten.
    - The cover stays on its word and only widens, to hold the joiners and N5's region out to box
      9's slot. The repair refuses a cover that shrinks or moves (L3), so a label an older cover
      hid stays hidden. A cover that only widened is no repair: the caller compares the quads.
    The read is repeated on the grown comb until nothing more joins and the cover holds (L1 on
    N5: its anchor moves with box 1), so a second pass changes nothing."""
    repairs: list[dict[str, Any]] = []
    line_of = {i: line for line in _lines(words) for i in line}
    done: set[int] = set()
    for cover, w in enumerate(words):
        mask = w.get("mask") or {}
        if cover in done or mask.get("kind") != "sin" or not w.get("quad"):
            continue
        line = line_of[cover]
        cells = _covered_cells(words, cover, line)
        if cells is None or len(cells) < COMB_MIN_CELLS:
            continue
        joined: list[int] = []
        for _ in range(GROW_ROUNDS):
            done.update(cells)
            narrow = _border_width(words, cells)
            boxes = [
                i
                for i in cells
                if float(words[i]["bbox"][2]) - float(words[i]["bbox"][0]) >= narrow
            ]
            # a bordered comb's "|" cells, masked, would halve the steps and the region with them
            steps = sorted(_cx(words[b]) - _cx(words[a]) for a, b in itertools.pairwise(boxes))
            if not steps:
                break
            small = steps[: max(1, (len(steps) + 1) // 2)]  # a dropped box only lengthens a step
            pitch = small[len(small) // 2]
            height = max(float(words[i]["bbox"][3]) - float(words[i]["bbox"][1]) for i in cells)
            if pitch <= 0 or pitch > COMB_FIRST_STEP * height:
                break
            label, left = _comb_label(words, line, cells)
            if label != "sin":
                break
            # anchored on the first BOX: a leading border sits half a pitch before it, and the
            # cover would end on box 9's centre (L1 on N5)
            start, end, cover_x1 = _region(_cx(words[boxes[0]]), pitch, left)
            grow = _region_words(
                words,
                cells,
                [
                    i
                    for i in line
                    if "mask" not in words[i]
                    and _comb_like(str(words[i]["text"]))
                    and JOINER.search(str(words[i]["text"]))
                ],
                start,
                end,
                pitch,
                adjacent=True,
            )
            # on a comb whose steps aren't whole boxes (a photo's merged "***" cells, which hide
            # how many digits they hold, or a steep photo), 9 of the pitch read from its cells
            # overshot by 4 to 8 boxes (N5's kit photos): there the cover reaches one box past
            # each end, in that end's own step. A regular comb keeps the 9-pitch reach, which
            # covers box 9 when OCR dropped both box 8 and box 9 (L1 on f1dec9eb)
            centres = _box_centres(words, cells)
            cover_x0 = start
            if _irregular(centres, pitch):
                first_step, last_step = _end_steps(centres, pitch)
                cover_x1 = min(cover_x1, centres[-1] + COVER_REACH * last_step)
                cover_x0 = max(start, centres[0] - COVER_REACH * first_step)
            # end boxes OCR dropped (N5's follow-ups, Part B): the cover reaches over them too
            ends = _dropped_ends(words, cells, pitch, _line_label_edge(words, line, cells))
            if ends is not None:
                cover_x0, cover_x1 = min(cover_x0, ends[0]), max(cover_x1, ends[1])
            x0, y0, x1, y1 = _rect(words[cover]["quad"])
            slack = max(GROW_TOL, COVER_SLACK * pitch)
            read_9 = (
                max(float(words[i]["bbox"][2]) for i in boxes) >= cover_x1 - COVER_SHORT * pitch
            )
            short_1 = ends is not None and x0 > ends[0] + slack
            if not grow and not short_1 and (read_9 or x1 >= cover_x1 - slack):
                break
            for i in grow:
                words[i]["text"] = "***"
                words[i]["mask"] = {"kind": "sin", "hash": mask["hash"], "group": ""}
            members = [*cells, *grow]
            x0 = min(x0, cover_x0, *(float(words[i]["bbox"][0]) for i in members))
            x1 = max(x1, cover_x1, *(float(words[i]["bbox"][2]) for i in members))
            y0 = min(y0, *(float(words[i]["bbox"][1]) for i in members))
            y1 = max(y1, *(float(words[i]["bbox"][3]) for i in members))
            words[cover]["quad"] = [
                [round(x0, 5), round(y0, 5)],
                [round(x1, 5), round(y0, 5)],
                [round(x1, 5), round(y1, 5)],
                [round(x0, 5), round(y1, 5)],
            ]
            joined += grow
            regrown = _covered_cells(words, cover, line)  # as the next pass will read it
            if regrown is None:
                break
            cells = regrown
        else:
            # the rounds ran out before the comb settled: remask's own re-pass then refuses the
            # mark (fail closed); the log is a fixed message, never a value (L1 on N5; WF-34)
            log.warning("comb_growth_unsettled")
        joined.sort()  # reading order: a group is named by its first word (as_redacted)
        for n in range(0, len(joined), SIN_GROUP_WORDS):
            chunk = joined[n : n + SIN_GROUP_WORDS]
            group = f"g-{words[chunk[0]]['id']}"
            for i in chunk:
                words[i]["mask"]["group"] = group
                repairs.append(
                    {"word_id": str(words[i]["id"]), "kind": "sin", "hash": mask["hash"],
                     "group": group, "text": "***"}
                )  # fmt: skip
    return repairs


def _cover(first: Word, last: Word, f: Finding) -> None:
    """A comb SIN is boxed as ONE span, its first word's quad (which the redacted render, a redraw
    and Show's burn-in fill): from its label's left edge (or its first box) to its last box, so a
    box OCR never read, at the start or in the middle, shows no ink (CR-2 N1 on #346)."""
    if not f.comb:
        return
    x0, y0, x1, y1 = (float(v) for v in first["bbox"])
    _, ly0, lx1, ly1 = (float(v) for v in last["bbox"])
    left = min(x0, f.cover_x0) if f.cover_x0 is not None else x0
    top, bottom, right = min(y0, ly0), max(y1, ly1), max(x1, lx1, f.cover_x1 or 0.0)
    first["quad"] = [
        [round(left, 5), round(top, 5)],
        [round(right, 5), round(top, 5)],
        [round(right, 5), round(bottom, 5)],
        [round(left, 5), round(bottom, 5)],
    ]


# -- the one SIN rule (product ruling on CR-2 N2 of #225, WF-141) -------------------------------------
# A SIN is three groups of three digits (OCR look-alikes mapped), each gap between two groups 0
# to 3 characters that are neither letters nor digits, a run of white space (a line break too)
# counting as one, so a doubled space can't hide one. The page masker, assert_masked, sin_runs
# and the Ask route all read SINs through sin_spans, never a list of separators.
_SIN_GROUP = r"([0-9OoIl|SB]{3})"
_SIN_GAP = r"((?:\s++|[^\w\s]|_){0,3})"
SIN_SHAPE = re.compile(
    rf"(?<![0-9]){_SIN_GROUP}{_SIN_GAP}{_SIN_GROUP}{_SIN_GAP}{_SIN_GROUP}(?![0-9])"
)
# Questions (product ruling after #234; qa/ask.py reads them so): privacy first, so a gap is also any
# run of joiners (white space, "-", ".", "/", ",", "|"), however long, and no money or
# comma-number exception applies; after a SIN label, a run that fails Luhn is still one.
_QUESTION_GAP = r"((?:[\s\-./,|]++|(?:\s++|[^\w\s]|_){1,3})?)"
SIN_SHAPE_QUESTION = re.compile(
    rf"(?<![0-9]){_SIN_GROUP}{_QUESTION_GAP}{_SIN_GROUP}{_QUESTION_GAP}{_SIN_GROUP}(?![0-9])"
)
# A question's digits are also read in stretches (WF-141 (B), CR-2 N1 on #242): whole digit
# groups joined as the Ask route joined them (any run of joiners or "|", or 1-3 characters that
# are not ASCII letters or digits), so any window of whole groups holding exactly 9 digits that
# passes Luhn, or follows a SIN label, is a SIN ("0464#54286", "04, 6454286"). A SIN found masks
# its whole stretch, so "675-<9 digits>" never leaves "675" readable, and a labelled piece of a
# longer number is masked with the whole number (product rulings, WF-141 comment 13111; CR-2 N2 on #256).
_STRETCH = re.compile(r"[0-9]++(?:(?:[\s\-./,|]+|[^0-9A-Za-z]{1,3})[0-9]++)*+")
_DIGIT_GROUP = re.compile(r"[0-9]+")
_CENTS_GROUP = 2  # a stretch's last group of 2 after a "." is cents, never a SIN's group
_WORD_ID_ANY = re.compile(r"\b(?:p[0-9]+-)?w[0-9]+:")
MONEY_MARKS = frozenset("$%\u20ac")
# what a page word may carry before or after its digits ("782,", "(046", "286)"; CR-2 N2 on
# #234: a SIN in brackets or quotes is masked by the page masker, not refused by the backstop)
_EDGE = "-.,()[]{}<>\"'#;:"


@dataclass(frozen=True)
class SinSpan:
    """One SIN-shaped run: where it sits in the text (one for one with the original), its nine
    digits (look-alikes mapped), and where each of its groups sits (three, or in a question any
    whole groups; a question's span covers the whole stretch around them)."""

    start: int
    end: int
    digits: str
    groups: tuple[tuple[int, int], ...]
    gaps: tuple[str, ...]

    @property
    def split(self) -> bool:
        return any(self.gaps)

    @property
    def money_gap(self) -> bool:
        return any(c in MONEY_MARKS for gap in self.gaps for c in gap)


def sin_spans(
    text: str, *, whole: bool = False, rules: bool = True, question: bool = False
) -> list[SinSpan]:
    """Every SIN in `text` under the one rule. A prompt's word ids ("p1-w2:", "w2:") are read as
    white space, so "p1-w1:046 p1-w2:454 p1-w3:286" is one run. With `rules`, only a run that
    passes Luhn and none of the exceptions (a full BN; a longer comma number, money in or beside
    the run, unless a SIN label comes before it). With `whole`, the text must be one run, a
    page word's "-", "." or "," allowed at either end; the page masker then applies its own
    rules on the words around it (rules=False). With `question`, the question rule instead
    (SIN_SHAPE_QUESTION and whole-group windows, see _STRETCH): what a person types is masked
    privacy first."""
    with_ids = fold_number_chars(text)  # the money windows read this, the ids removed (CR-2 B2)
    folded = _WORD_ID_ANY.sub(lambda w: " " * len(w.group()), with_ids)
    if whole:
        start = len(folded) - len(folded.lstrip(_EDGE))
        end = len(folded.rstrip(_EDGE))
        m = SIN_SHAPE.fullmatch(folded, start, end)
        span = _span_of(m) if m else None
        return [span] if span and (not rules or _is_sin(folded, span, with_ids)) else []
    if question:
        return _question_spans(folded)

    spans: list[SinSpan] = []
    pos = 0
    while (m := SIN_SHAPE.search(folded, pos)) is not None:
        span = _span_of(m)
        if span and (not rules or _is_sin(folded, span, with_ids)):
            spans.append(span)
            pos = m.end()
        else:
            pos = m.start() + 1  # a run that is not one may hide one that starts inside it
    return spans


def _question_spans(text: str) -> list[SinSpan]:
    """A question's SINs: 3-3-3 runs (look-alikes mapped) and windows of whole digit groups,
    each widened to the stretches it touches; overlapping ones merge into one span, which keeps
    the digits of the SIN found furthest right (the Ask route shows none of them since R1-A:
    ``***-***-***``)."""
    stretches = []  # (start, end, groups with a cents tail dropped)
    for st in _STRETCH.finditer(text):
        groups = [(g.start(), g.end()) for g in _DIGIT_GROUP.finditer(text, st.start(), st.end())]
        a, b = groups[-1]
        if len(groups) > 1 and b - a == _CENTS_GROUP and text[a - 1] == ".":
            groups.pop()  # "$1,250,000.00" is no 9-digit window (CR-2 N1 on #216)
        stretches.append((st.start(), st.end(), groups))

    found: list[SinSpan] = []
    pos = 0
    while (m := SIN_SHAPE_QUESTION.search(text, pos)) is not None:
        span = _span_of(m)
        if span and _is_question_sin(text, span):
            found.append(span)
            pos = m.end()
        else:
            pos = m.start() + 1  # a run that is not one may hide one that starts inside it
    for _, _, groups in stretches:
        for i in range(len(groups)):
            j, n = i, 0
            while j < len(groups) and n < 9:
                n += groups[j][1] - groups[j][0]
                j += 1
            if n != 9:
                continue
            window = groups[i:j]
            span = SinSpan(
                window[0][0],
                window[-1][1],
                "".join(text[a:b] for a, b in window),
                tuple(window),
                tuple(text[b:a] for (_, b), (a, _) in itertools.pairwise(window)),
            )
            if _is_question_sin(text, span):
                found.append(span)

    widened = []
    for span in found:
        start, end = span.start, span.end
        for s, e, _ in stretches:
            if s < span.end and span.start < e:
                start, end = min(start, s), max(end, e)
        widened.append((start, end, span))
    merged: list[tuple[int, int, SinSpan]] = []
    for start, end, span in sorted(widened, key=lambda w: (w[0], w[2].end)):
        if merged and start < merged[-1][1]:
            first, last, shown = merged[-1]
            merged[-1] = (first, max(end, last), span if span.end >= shown.end else shown)
        else:
            merged.append((start, end, span))
    return [replace(span, start=start, end=end) for start, end, span in merged]


def _span_of(m: re.Match[str]) -> SinSpan | None:
    raw = m.group(1) + m.group(3) + m.group(5)
    digits = raw.translate(LOOKALIKES)
    if not digits.isdigit() or sum(c.isdigit() for c in raw) * 2 <= len(raw):
        return None  # a word like "SIB" is no group: a real digit majority
    groups = tuple(m.span(g) for g in (1, 3, 5))
    return SinSpan(m.start(), m.end(), digits, groups, (m.group(2), m.group(4)))


def _is_question_sin(text: str, span: SinSpan) -> bool:
    """A question's run is a SIN when it passes Luhn, or when a SIN label comes before it; only a
    full BN ("081234567RP0001") is not SIN-shaped. No money or comma-number exception."""
    if FULL_BN_TAIL.match(text, span.end):
        return False
    window = text[max(0, span.start - 80) : span.start]
    return luhn_ok(span.digits) or _sin_label_before(_fold(" ".join(window.split())))


def _is_sin(text: str, span: SinSpan, with_ids: str) -> bool:
    """`text` has the prompt's word ids blanked to white space; `with_ids` is the same text, one
    for one, with them in place."""
    if not luhn_ok(span.digits) or FULL_BN_TAIL.match(text, span.end):
        return False  # a full 15-character BN is not SIN-shaped
    # white space collapsed, so a label split over blanked ids ("p1-w1:social p1-w2:insurance
    # p1-w3:number") reads as the one-space label (CR-2 B1 on #234)
    if _sin_label_before(_fold(" ".join(text[max(0, span.start - 80) : span.start].split()))):
        return True  # a SIN label wins over every exception below (CR-2 N2 on #218)
    if "," in "".join(span.gaps) and (
        re.search(r"\d\s?,\s?$", text[max(0, span.start - 4) : span.start])
        or re.match(r"\s?,\s?\d", text[span.end :])
    ):
        return False  # three groups of a longer comma number ("1,123,456,789"): an amount
    return not (span.split and (span.money_gap or _money_next_to(with_ids, span.start, span.end)))


_WORD_ID = re.compile(r"\bp\d+-w\d+:")  # a stored word id, as the money-word window drops it
_MONEY_WORD = re.compile(r"(?:" + "|".join(sorted(MONEY_WORDS, key=len, reverse=True)) + r")\b")


def assert_masked(text: str, where: str = "text") -> None:
    """Fail closed: raise if any SIN-shaped group (9 digits that pass Luhn) is present.

    Call it on the exact text a prompt or a search chunk is about to carry. This is the LAST
    guard, so it has no business-number exception (product ruling on #25 C1, as for L3's backstop):
    the masking step already masked every bare BN root. Only one shape is not a SIN: the 9
    digits run straight into a program suffix and reference ("081234567RP0001", a full BN). Any
    other letter glued before or after the digits ("SIN046454286", "046454286Exp", OCR gluing)
    still counts (CR-2 #25).
    """
    if sin_runs(text):
        raise UnmaskedIdentifier(where)


def sin_runs(text: str) -> list[str]:
    """The 9-digit runs (look-alikes mapped) that `assert_masked` refuses in `text`, so WF-56
    can find the exact page words that hold a leak (CR-2 C2 on #41). In memory only."""
    return [span.digits for span in sin_spans(text)]


def _sin_label_before(before: str) -> bool:
    return any(re.search(rf"(^|\W){re.escape(lbl)}(\W|$)", before) for lbl in SIN_LABELS)


def _money_next_to(text: str, start: int, end: int) -> bool:
    """A currency marker, cents or a money word right beside the run, exactly as main reads it
    (CR-2 B2 on #234; product ruling): 4-character windows on the text as written, word ids and all,
    so 5 spaces, a line break or another word's id before "$52,000" are not "right beside", and
    a money word with only a stored id ("p1-w7:dollars") before it still is."""
    after = text[end : end + 4].lstrip(" \u00a0")
    before = text[max(0, start - 4) : start].rstrip(" \u00a0")
    # an amount written out ("123,456,789 dollars"; CR-2 N1 on #213), stored word ids dropped
    word = _fold(_WORD_ID.sub("", text[end : end + 32])).lstrip(" \u00a0")
    return (
        after[:1] in ("$", "%", "\u20ac")
        or bool(_MONEY_WORD.match(word))
        or bool(re.match(r"(CAD|USD|EUR)\b", after.upper()))
        or bool(re.match(r"[.,]\d{2}(?!\d)", after))
        or before.endswith("$")
        or before.upper().endswith(("CAD", "USD"))
    )


def repair_words(
    words: list[Word], word_ids: Sequence[str], kind: str, master_key: bytes, firm_id: str
) -> list[str]:
    """F1: mask and hash words in place that evidence showed were missed; return the changed ids.

    The caller (WF-56) then re-indexes the search chunks that hold them (L5). Idempotent.
    """
    key = firm_key(master_key, firm_id)
    wanted = set(word_ids)
    targets = [w for w in words if str(w["id"]) in wanted and "mask" not in w]
    if not targets:
        return []
    raw = fold_number_chars("".join(str(w["text"]) for w in targets))
    if kind == "sin":  # map look-alikes exactly as detection does (CR-2 #25 N1)
        raw = re.sub(r"[\s\-.]", "", raw).translate(LOOKALIKES)
    h = identifier_hash(key, kind, raw)
    for i, w in enumerate(targets):
        last = i == len(targets) - 1
        if kind == "sin":  # no digit (R1-A)
            w["text"] = mask_sin_text(raw) if len(targets) == 1 else "***"
        else:
            w["text"] = mask_tail(raw) if last else "****"
        w["mask"] = {"kind": kind, "hash": h, "group": f"g-{targets[0]['id']}"}
    return [str(w["id"]) for w in targets]
