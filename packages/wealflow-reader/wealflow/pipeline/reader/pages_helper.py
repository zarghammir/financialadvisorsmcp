"""The page helper for the CRM app (#520): main's reader, behind one Unix socket, for Twenty.

Twenty's app sends a document's bytes and a page range; the helper answers each page as a
redacted render (`reading.read_document`'s, every boxed word filled) and its masked words with
boxes. The app re-checks both before any page leaves the machine (its own redactPage), so this
is the first of two passes, not the only one. Both passes see the same words: a SIN the reader
never read (handwriting, a faint scan) is missed by both.

Local only, as WF-117's reader: one AF_UNIX socket, 0600, in a 0700 directory of this user's
(`server.bind`), never a network listener. Before any document byte, the client proves the
socket is this helper's: it sends NONCE_BYTES random bytes and the helper answers
HMAC-SHA256(secret, MAC_CONTEXT + nonce). The client sends the file only on a match, so a socket
swapped in at the path gets a nonce and nothing else (L1 on #520).

Every length is checked against its cap before anything is read into memory. Each connection
gets its own thread and its proof at once, because the app allows 1 s for it (`gate.ts`
HANDSHAKE_MS); at most MAX_PARSES parses run at a time, each in a child killed at its deadline;
nothing is written to disk; the log holds a reason code, a page count and durations, never
pixels, text or a path from the document.

Run: see README.md beside this file ("Run the page helper").
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import io
import json
import logging
import math
import multiprocessing as mp
import os
import secrets
import socket
import stat
import struct
import threading
import time
import zlib
from collections.abc import Sequence
from multiprocessing.connection import Connection
from pathlib import Path
from typing import Any

from PIL import Image

from wealflow.core.logging import configure_logging, register_values
from wealflow.intake.structure import Checked, worker_checks
from wealflow.intake.validate import RENDER_WIDTHS, Limits, Reason, sniff
from wealflow.pipeline import reading
from wealflow.pipeline.masking import Word, whole_sin_hashes
from wealflow.pipeline.reader import wire
from wealflow.pipeline.reader.server import MEDIA_TYPES, InsecureSocketPath, bind, quiet_parsers

log = logging.getLogger("wealflow.reader.pages")

NONCE_BYTES = 32
MIN_SECRET_BYTES = 32
MAC_CONTEXT = b"wealflow-reader-v1"
# #671: a whole SIN's fingerprint, the masker's keyed hash under the fingerprint key file's own
# firm key, as a to p for 0 to f: no digit, so no run of it can pass a SIN check
FINGERPRINT_FIRM = "crm-page-helper"
KEY_ID_CONTEXT = b"wealflow-sin-fingerprint-key-id"
KEY_ID_LETTERS = 8
_AS_LETTERS = str.maketrans("0123456789abcdef", "abcdefghijklmnop")
MAX_HEADER = 1024
MAX_PAGES_PER_REQUEST = 4  # x MAX_PAGE_PNG bounds one answer; the app asks in batches
MAX_PAGE_PNG = 8 * 1024 * 1024
MAX_META = 4 * 1024 * 1024
PAGE_WIDTH = max(RENDER_WIDTHS)  # 1600 px: the viewer zooms (L5), the boxes are fractions
HANDSHAKE_S = 1.0
READ_S = 10.0  # header and file, in total: 50 MB on a local socket takes well under this
SEND_S = 5.0  # a peer that won't read its answer can't hold its thread
MAX_PARSES = reading.OCR_PARSES  # forkserver children at once (B1 on #520): a fourth read waits for a slot
MAX_CONNECTIONS = 8  # connections in hand at once, each up to one file in memory
# The app's answer clock is (APP_ANSWER_BASE_S + 10 x pages) s: sin-gate/gate.ts `answerMs`. Keep the two
# the same number. It was 80; a busy machine needed more, so it is 140 (and the app starts no range
# after 110 s of a 300 s run, so a range started late still ends inside the run).
APP_ANSWER_BASE_S = 140.0
# How long a read may wait for a parse slot on a quiet machine, counted from the start of the request's
# read (the app's answer clock starts as it sends the file). A busy machine waits longer (queue_s), up to
# QUEUE_MAX_S. Queue wait + parse limit + send must always fit the app's clock: a read that would not is
# dropped before it costs a parse, and one that does fit is never given up on by the app first.
QUEUE_S = 18.0
QUEUE_MAX_S = 30.0
# The largest load factor used: a load of 4 per core (or more) gets the most room, and no more.
LOAD_FACTOR_MAX = 4.0
MAX_SOCKET_PATH = 103  # bytes: macOS's sun_path is 104, with its closing NUL
_LEN = struct.Struct(">I")
# Every code the helper logs (core/logging prints a code only from a registered set): its own,
# and intake's reasons, which a refusal passes on as they are.
LOG_CODES = (
    "ok",
    "busy",
    "error",
    "bad_request",
    "timeout",
    "unreadable",
    "too_large",
    "no_words",
    "unsupported_page",
    "page_turned_unread",
    "page_too_large",
    "bad_box",
    "wrong_secret",
    "no_answer",
    "insecure_secret",
    "insecure_socket_folder",
    "socket_path_too_long",
    "not_found",
    "fingerprints_on",
    "fingerprints_off",
    "fingerprint_key_missing",
)
register_values("code", [*LOG_CODES, *Reason])
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def load_factor(cores: int | None, load1: float | None) -> float:
    """How many times busier than its cores the machine is, from 1 (quiet, or unknown) to
    LOAD_FACTOR_MAX. A load that can't be read counts as quiet: the old limits."""
    if load1 is None or not math.isfinite(load1) or load1 < 0:
        return 1.0
    return min(LOAD_FACTOR_MAX, max(1.0, load1 / max(1, cores or 1)))


def current_load_factor() -> float:
    try:
        load1: float | None = os.getloadavg()[0]
    except (OSError, AttributeError):
        load1 = None
    return load_factor(os.cpu_count(), load1)


def deadline_cap_s(pages: int) -> float:
    """The longest a parse may ever run: queue_s's most, the send and this still fit the app's clock."""
    return 100.0 + 10.0 * pages


def deadline_s(pages: int, load_factor: float = 1.0) -> float:
    """The parse's budget. A text page of a drawn form takes 10 to 20 s on a quiet machine (its
    drawn boxes are read in tiles), and three parses run at once, so a busy one needs room: a parse
    killed at its deadline costs the whole page again. The room grows with the load factor, from
    the old (45 + 10 x pages) s up to deadline_cap_s, never less than the old limit."""
    base = 45.0 + 10.0 * pages
    factor = load_factor if math.isfinite(load_factor) and load_factor >= 1.0 else 1.0
    return min(base * factor, deadline_cap_s(pages))


def queue_s(load_factor: float = 1.0) -> float:
    """How long a read waits for a parse slot: QUEUE_S on a quiet machine, up to QUEUE_MAX_S on a busy one."""
    factor = load_factor if math.isfinite(load_factor) and load_factor >= 1.0 else 1.0
    return min(QUEUE_S * factor, QUEUE_MAX_S)


class PageRefused(Exception):
    """A value-free reason code for the whole request."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class InsecureSecret(RuntimeError):
    """The secret file is open to anyone but this user, or too short."""


class SocketPathTooLong(ValueError):
    """The socket path is longer than a Unix socket's address can hold."""


class Busy(Exception):
    """Every parse slot stayed taken for QUEUE_S: the read is dropped unanswered, so the app
    says "try again in a few minutes" (reader_unavailable), not "unreadable"."""


def check_socket_path(path: Path) -> None:
    n = len(os.fsencode(str(path)))
    if n > MAX_SOCKET_PATH:
        raise SocketPathTooLong(
            f"the socket path is {n} bytes; a Unix socket allows at most {MAX_SOCKET_PATH}"
            " (try ~/.wealflow-reader/reader.sock)"
        )


def read_secret(path: Path) -> bytes:
    """The shared secret: a regular file of this user's, 0600 or tighter, never a symlink."""
    st = path.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise InsecureSecret("the secret file must be this user's own, mode 0600")
    secret = path.read_bytes().strip()
    if len(secret) < MIN_SECRET_BYTES:
        raise InsecureSecret(f"the secret must be at least {MIN_SECRET_BYTES} bytes")
    return secret


def read_fingerprint_key(path: Path) -> bytes | None:
    """The fingerprint key, or None when its file is missing or can't be read: the reader then
    starts with fingerprints off (PM on #780). A file that is there but unsafe (shared mode, a
    symlink, a folder, too short) is still refused, as the secret is."""
    try:
        return read_secret(path)
    except InsecureSecret:
        raise
    except OSError:
        return None


def as_letters(hex_digest: str) -> str:
    return hex_digest.lower().translate(_AS_LETTERS)


def key_id(fingerprint_key: bytes) -> str:
    """Names the key without revealing it, so the app compares only fingerprints of one key."""
    digest = hmac.new(fingerprint_key, KEY_ID_CONTEXT, hashlib.sha256).hexdigest()
    return as_letters(digest[:KEY_ID_LETTERS])


def mac(secret: bytes, nonce: bytes) -> bytes:
    return hmac.new(secret, MAC_CONTEXT + nonce, hashlib.sha256).digest()


def encode_png(width: int, height: int, rgba: bytes) -> bytes:
    """8-bit RGBA, no interlace, filter 0 on every row: the one form the app's reader accepts,
    so it needs no PNG library (L1 on #520)."""
    if len(rgba) != width * height * 4:
        raise ValueError("pixels do not match the size")
    stride = width * 4
    rows = b"".join(b"\x00" + rgba[y * stride : (y + 1) * stride] for y in range(height))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return _LEN.pack(len(data)) + kind + data + _LEN.pack(zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        _PNG_SIGNATURE
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rows, 6))
        + chunk(b"IEND", b"")
    )


def _clamp(v: float) -> float:
    return min(1.0, max(0.0, v))


def _box(word: Word) -> list[float] | None:
    """The word's upright bounding box on the page, 0-1 from the top left. Each side is clamped
    whole, so a word partly or wholly off the page collapses onto its edge and never has
    left > right or top > bottom (N5 on #520). None for a word with no place at all."""
    quad = reading.word_quad(word)
    xs, ys = [p[0] for p in quad], [p[1] for p in quad]
    if not all(math.isfinite(v) for v in xs + ys):
        return None
    return [_clamp(min(xs)), _clamp(min(ys)), _clamp(max(xs)), _clamp(max(ys))]


def _word_out(
    word: Word, fingerprint_key_id: str | None = None, whole: frozenset[str] = frozenset()
) -> dict[str, Any] | None:
    # `masked`: filled in the render; the app fills the same words again before its own check
    box = _box(word)
    if box is None:
        return None
    out: dict[str, Any] = {
        "id": str(word["id"]),
        "text": str(word.get("text", "")),
        "line": str(word.get("line", "")),
        "box": box,
        "masked": reading.boxed(word),
    }
    # #671: only a whole SIN's words, and only with a key: never a partial or misread one
    mask = word.get("mask")
    if fingerprint_key_id is not None and isinstance(mask, dict) and mask.get("kind") == "sin":
        digest = mask.get("hash")
        if isinstance(digest, str) and digest in whole and mask.get("whole") is True:
            out["fingerprint"] = {"keyId": fingerprint_key_id, "hash": as_letters(digest)}
    return out


def _refusal(page: reading.PageReading) -> str | None:
    """A page the app must not show or send: value-free code, or None."""
    if "unsupported_page" in page.flags:
        return "unsupported_page"
    if "page_turned_unread" in page.flags:
        return "page_turned_unread"  # a misread SIN there may sit unboxed (WF-117's rule)
    if not page.words:
        return "no_words"  # the app's after-check needs words: a page with none fails closed
    return None


def _page_count(data: bytes, media_type: str, limits: Limits) -> int:
    if media_type in reading.IMAGE_TYPES:
        return 1
    pdf = reading._open_pdf(data, limits)
    try:
        return len(pdf)
    finally:
        pdf.close()


def read_pages(
    data: bytes, limits: Limits, first: int, last: int, fingerprint_key: bytes | None = None
) -> tuple[dict[str, Any], list[bytes]]:
    """The answer's meta and one PNG per page shown, in page order. In the child only. With a
    fingerprint key, each word of a whole SIN carries its fingerprint (#671); without, none."""
    kind = sniff(data)
    if kind is None or len(data) > limits.max_file_bytes:
        raise PageRefused("unreadable")
    checked = worker_checks(data, kind, limits)
    if not isinstance(checked, Checked):
        raise PageRefused(checked.reason.value)  # intake's own code: too_many_pages, ...
    media_type = MEDIA_TYPES[kind]
    try:
        count = _page_count(data, media_type, limits)  # pdfium's count, as it renders
    except (reading.TooManyPages, reading.EncryptedPdf, reading.PageTooLarge) as e:
        raise PageRefused(str(e)) from None
    if not 1 <= first <= last <= count or last - first + 1 > MAX_PAGES_PER_REQUEST:
        raise PageRefused("bad_request")
    # with no fingerprint key, a key of this request's own: its hashes never leave
    with whole_sin_hashes() as whole:
        readings = reading.read_document(
            data,
            media_type,
            fingerprint_key or secrets.token_bytes(32),
            FINGERPRINT_FIRM,
            widths=(PAGE_WIDTH,),
            limits=limits,
            first_page=first,
            last_page=last,
        )
    named = key_id(fingerprint_key) if fingerprint_key else None
    pages: list[dict[str, Any]] = []
    pngs: list[bytes] = []
    for page in readings:
        entry: dict[str, Any] = {"pageNumber": page.page_no, "source": page.source}
        code = _refusal(page)
        png = b""
        words = [_word_out(w, named, frozenset(whole)) for w in page.words]
        if code is None and any(w is None for w in words):
            code = "bad_box"  # a word with no place can't be filled: the page fails closed
        if code is None:
            image = Image.open(io.BytesIO(page.redacted_image(PAGE_WIDTH).png)).convert("RGBA")
            png = encode_png(image.width, image.height, image.tobytes())
            entry.update(widthPx=image.width, heightPx=image.height)
            if len(png) > MAX_PAGE_PNG:
                code = "page_too_large"
        if code is not None:
            entry["refused"] = code
        else:
            entry.update(pngBytes=len(png), words=words)
            pngs.append(png)
        pages.append(entry)
    return {"pageCount": count, "pages": pages}, pngs


def _pages_child(
    out: Connection,
    data: bytes,
    limits: Limits,
    first: int,
    last: int,
    fingerprint_key: bytes | None = None,
) -> None:
    quiet_parsers()
    try:
        out.send(("ok", read_pages(data, limits, first, last, fingerprint_key)))
    except PageRefused as e:
        out.send(("refused", e.code))
    except Exception:  # a hostile or broken file: a code, never its message
        out.send(("refused", "unreadable"))


def _read_frame(conn: socket.socket, cap: int, deadline: float) -> bytes:
    """One length-prefixed frame, its length checked against `cap` before reading the body."""
    (n,) = _LEN.unpack(wire._read_exact(conn, _LEN.size, deadline))
    if n > cap:
        raise wire.WireError("too long")
    return wire._read_exact(conn, n, deadline)


def _frame(payload: bytes) -> bytes:
    return _LEN.pack(len(payload)) + payload


class PageHelper:
    def __init__(
        self,
        secret: bytes,
        limits: Limits | None = None,
        parses: int = MAX_PARSES,
        fingerprint_key: bytes | None = None,
    ) -> None:
        if len(secret) < MIN_SECRET_BYTES:
            raise InsecureSecret(f"the secret must be at least {MIN_SECRET_BYTES} bytes")
        if fingerprint_key is not None and (
            len(fingerprint_key) < MIN_SECRET_BYTES or hmac.compare_digest(fingerprint_key, secret)
        ):
            raise InsecureSecret("the fingerprint key must be its own, at least 32 bytes")
        self._secret = secret
        self._fingerprint_key = fingerprint_key
        self.limits = limits or Limits()
        self.handshake_s = HANDSHAKE_S
        self.read_s = READ_S
        # None: tuned to the load as each read comes (queue_s); a number set by hand wins
        self.queue_s: float | None = None
        self._ctx = mp.get_context("forkserver")
        self._parses = threading.BoundedSemaphore(parses)
        self._connections = threading.BoundedSemaphore(MAX_CONNECTIONS)

    def pages(
        self, header: dict[str, Any], data: bytes, slot_by: float | None = None
    ) -> tuple[str, Any]:
        """("ok", (meta, pngs)) or ("refused", code), from a child killed at its deadline.
        Busy when no parse slot frees up by `slot_by` (time.monotonic; QUEUE_S from now)."""
        try:
            if header.get("op") != "pages":
                raise PageRefused("bad_request")
            first, last = int(header["first"]), int(header["last"])
        except (KeyError, TypeError, ValueError, PageRefused):
            return "refused", "bad_request"
        if not 1 <= first <= last or last - first + 1 > MAX_PAGES_PER_REQUEST:
            return "refused", "bad_request"  # before any parse
        until = slot_by if slot_by is not None else time.monotonic() + self._queue_wait()
        if not self._parses.acquire(timeout=max(0.0, until - time.monotonic())):
            raise Busy
        try:
            return self._parse(data, first, last)
        finally:
            self._parses.release()

    def _queue_wait(self) -> float:
        """How long a read waits for a parse slot now: the hand-set queue_s, else tuned to the load."""
        return self.queue_s if self.queue_s is not None else queue_s(current_load_factor())

    def _parse(self, data: bytes, first: int, last: int) -> tuple[str, Any]:
        mine, theirs = self._ctx.Pipe(duplex=False)
        child = self._ctx.Process(
            target=_pages_child,
            args=(theirs, data, self.limits, first, last, self._fingerprint_key),
        )
        child.start()
        theirs.close()
        try:
            if not mine.poll(deadline_s(last - first + 1, load_factor=current_load_factor())):
                return "refused", "timeout"
            status, payload = mine.recv()
        except EOFError:
            return "refused", "unreadable"
        finally:
            mine.close()
            if child.is_alive():
                child.kill()
            child.join()
        return ("ok", payload) if status == "ok" else ("refused", str(payload))

    def answer(self, conn: socket.socket) -> None:
        """One connection: the proof, one request, one answer. A broken peer gets no answer."""
        started = time.monotonic()
        code, shown, error = "ok", 0, ""
        try:
            nonce = wire._read_exact(conn, NONCE_BYTES, started + self.handshake_s)
            conn.sendall(mac(self._secret, nonce))
            read_began = time.monotonic()
            until = read_began + self.read_s
            header = json.loads(_read_frame(conn, MAX_HEADER, until))
            data = _read_frame(conn, self.limits.max_file_bytes, until)
            if not isinstance(header, dict):
                raise wire.WireError("not an object")
            status, payload = self.pages(header, data, slot_by=read_began + self._queue_wait())
            conn.settimeout(SEND_S)
            if status != "ok":
                code = str(payload)
                conn.sendall(bytes([wire.REFUSED]) + _frame(code.encode()))
                return
            meta, pngs = payload
            body = json.dumps(meta, separators=(",", ":")).encode()
            if len(body) > MAX_META:
                code = "too_large"
                conn.sendall(bytes([wire.REFUSED]) + _frame(code.encode()))
                return
            conn.sendall(bytes([wire.OK]) + _frame(body) + b"".join(_frame(p) for p in pngs))
            shown = len(pngs)  # counted once sent: a peer gone mid-answer logs bad_request, 0
        except Busy:
            code = "busy"
        except (wire.WireError, ValueError, OSError):
            code = "bad_request"
        except Exception as e:
            # N1 on #520: one bad request is one dropped connection, never a dead helper. The
            # class name only: an exception's message may hold a word of the document.
            code, error = "error", type(e).__name__
        finally:
            # value-free (N3 on #520): core/logging prints these three fields (and the exception's
            # class name) and drops anything else, so never a word, a file name or a path
            fields: dict[str, Any] = {
                "code": code,
                "count": shown,
                "duration_ms": round((time.monotonic() - started) * 1000),
            }
            if error:
                fields["error"] = error
            log.info("page helper answered", extra=fields)

    def _one(self, conn: socket.socket) -> None:
        try:
            self.answer(conn)
        finally:
            conn.close()
            self._connections.release()

    def serve(self, sock: socket.socket, stop: threading.Event | None = None) -> None:
        """Every connection in its own thread, so each gets its proof at once (B1 on #520);
        MAX_PARSES bounds the parses and MAX_CONNECTIONS the connections in hand. Until `stop`
        is set and one more connection wakes the loop (tests), or forever."""
        while stop is None or not stop.is_set():
            self._connections.acquire()
            try:
                conn, _ = sock.accept()
            except BaseException:
                self._connections.release()
                raise
            threading.Thread(target=self._one, args=(conn,), daemon=True).start()


def check(path: Path, secret: bytes) -> str:
    """The health check: the app's handshake alone, no document. "ok" when the helper at
    `path` proves it holds `secret` within the app's 1 s, else "wrong_secret" or "no_answer"."""
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        try:
            s.connect(str(path))
            began = time.monotonic()
            nonce = secrets.token_bytes(NONCE_BYTES)
            s.sendall(nonce)
            proof = wire._read_exact(s, len(mac(secret, nonce)), began + HANDSHAKE_S)
        except (OSError, wire.WireError):
            return "no_answer"
    return "ok" if hmac.compare_digest(proof, mac(secret, nonce)) else "wrong_secret"


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m wealflow.pipeline.reader.pages_helper")
    ap.add_argument("--socket", type=Path, required=True, help="in a 0700 directory of this user")
    ap.add_argument("--secret-file", type=Path, required=True, help="0600, at least 32 bytes")
    ap.add_argument(
        "--fingerprint-key-file",
        type=Path,
        help="0600, at least 32 bytes, not the secret: whole SINs get a fingerprint (#671)",
    )
    ap.add_argument(
        "--check", action="store_true", help="ask the running helper for its proof, then exit"
    )
    args = ap.parse_args(argv)
    # JSON lines to stdout, through core/logging: fixed messages and registered codes only. The
    # outcome is the exit code and one fixed line; nothing is printed (the log guard, WF-34).
    configure_logging()
    quiet_parsers()
    socket_path: Path = args.socket.expanduser()
    if args.check:
        try:
            verdict = check(socket_path, read_secret(args.secret_file.expanduser()))
        except (InsecureSecret, OSError):
            verdict = "insecure_secret"
        if verdict == "ok":
            log.info(
                "page helper check passed: it proved it holds the secret", extra={"code": verdict}
            )
            return 0
        log.error(
            "page helper check failed: wrong_secret, no_answer (not running, or another path)"
            " or insecure_secret (the secret file)",
            extra={"code": verdict},
        )
        return 1
    try:
        check_socket_path(socket_path)
        fingerprint_file: Path | None = args.fingerprint_key_file
        secret = read_secret(args.secret_file.expanduser())
        fingerprint_key = (
            read_fingerprint_key(fingerprint_file.expanduser()) if fingerprint_file else None
        )
        helper = PageHelper(secret, fingerprint_key=fingerprint_key)
        sock = bind(socket_path)
    except SocketPathTooLong:
        log.error(
            "page helper not started: the socket path is over 103 bytes",
            extra={"code": "socket_path_too_long"},
        )
        return 2
    except InsecureSecret:
        log.error(
            "page helper not started: the secret file and any fingerprint key file must be this"
            " user's own regular files, mode 0600, at least 32 bytes, and not the same",
            extra={"code": "insecure_secret"},
        )
        return 2
    except InsecureSocketPath:
        log.error(
            "page helper not started: the socket's folder must be this user's own, mode 0700,"
            " and the socket path must not be a file or a symlink",
            extra={"code": "insecure_socket_folder"},
        )
        return 2
    except FileNotFoundError:
        log.error(
            "page helper not started: the secret file or the socket's folder is missing",
            extra={"code": "not_found"},
        )
        return 2
    if fingerprint_file and fingerprint_key is None:
        # never the path, its contents or the error: only that the key was not there to read
        log.warning(
            "page helper started with fingerprints off: the fingerprint key file is missing or"
            " can't be read",
            extra={"code": "fingerprint_key_missing"},
        )
    # whether fingerprints are on, as a code: the key and its id are never logged
    log.info(
        "page helper listening",
        extra={
            "count": MAX_PARSES,
            "code": "fingerprints_on" if fingerprint_key else "fingerprints_off",
        },
    )
    try:
        helper.serve(sock)
    finally:
        sock.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
