"""The reader process: a Unix socket that answers Show's `crop` (WF-117 c12970, PM 00:4x) and
Copy's `copy` (c13036: read twice from the original, checked; see `copy`).

Local only: one AF_UNIX socket, 0600, in a 0700 directory owned by this user (refused
otherwise), never a network listener. One request per connection. The original is read from
the firm's store by (firm, sha256) and parsed with the worker's own limits, in a child process
that is killed at DEADLINE_S, so a hostile file can't hold the socket. Everything stays in
memory: no file is written, and the log carries ids, a reason code and a duration, never
pixels or text.

The page is found by its document version (L3's current_page_reading: the end of its repair
chain, under the firm's scope), never by sha256: storage is content-addressed, so one sha256 can
be another document's file (c12972). The sha256 only fetches the original. A page flagged
`page_turned_unread` is refused: a misread SIN there may sit unboxed, so burn-in can't cover it.

One Show slot and one Copy slot (CR-1 c13027 point 3): a Show never waits behind a Copy's two
reads, and only one OCR runs at a time. A request still queued when its client has given up
(past its op's deadline) is dropped unread. The firm key for Copy's match is derived here, in
the parent, never in the child that parses the upload (CR-1 note 3).
"""

from __future__ import annotations

import json
import logging
import multiprocessing as mp
import os
import queue
import socket
import stat
import threading
import time
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from multiprocessing.connection import Connection
from pathlib import Path
from typing import Any, Protocol

from wealflow.crop import COPY_TIMEOUT_S, COPYABLE, CROP_TIMEOUT_S, reader_deadline
from wealflow.intake.structure import Checked, worker_checks
from wealflow.intake.validate import Kind, Limits, sniff
from wealflow.pipeline.masking import Word, firm_key
from wealflow.pipeline.reader import copy as copy_op
from wealflow.pipeline.reader import wire
from wealflow.pipeline.reader.crop import Box, CropRefused, check, crop_png
from wealflow.storage.store import ObjectStore, StorageError

log = logging.getLogger("wealflow.reader")

DEADLINE_S = reader_deadline(CROP_TIMEOUT_S)  # one crop, read to answer, under the client's 5 s
COPY_DEADLINE_S = reader_deadline(COPY_TIMEOUT_S)  # one copy: two reads, under the client's 10 s
READ_DEADLINE_S = 1.0  # the whole request, in total: a peer that dribbles bytes is dropped
SEND_TIMEOUT_S = 1.0  # a peer that won't read its answer can't hold the single-threaded loop
MEDIA_TYPES = {Kind.PDF: "application/pdf", Kind.JPEG: "image/jpeg", Kind.PNG: "image/png"}
# Third-party parsers that log what they parse: pdfminer logs every operator with its operands
# at DEBUG (pdfinterp `exec: %s %r`), so a Tj string would carry a raw SIN (CR-1 note 4).
QUIET = ("pdfminer", "pdfplumber", "pypdfium2", "rapidocr", "RapidOCR", "PIL")
# Measured in the turn: the first copy on a cold machine timed out (> 9 s) while every later
# one took about 0.5 s, fresh processes included: the cost is the OCR model and libraries coming
# off disk. So the reader loads them once in a warm-up child before its first request. Not by
# preloading them in the forkserver: onnxruntime's threads make every later fork crash on macOS.
WARM_UP_S = 60.0


def quiet_parsers() -> None:
    """Pin the parsers' loggers to WARNING, whatever the root level: in the reader at start and
    in every child, which configures its own logging."""
    for name in QUIET:
        logging.getLogger(name).setLevel(logging.WARNING)


@dataclass(frozen=True)
class StoredPage:
    """A page's CURRENT reading (the end of its repair chain), and its version's original."""

    sha256: bytes
    width_pt: float
    height_pt: float
    words: Sequence[Word]
    quality_flags: Sequence[str] = ()
    source: str = "pdf_text"  # "pdf_text" | "ocr:<engine>": which reads Copy makes
    rotation: int = 0  # Copy reads the text layer upright pages only


class Pages(Protocol):
    """One page's current reading by document version, under the firm's scope: None when it
    isn't there, or isn't this firm's."""

    def current(
        self, firm_id: uuid.UUID, version_id: uuid.UUID, page_no: int
    ) -> StoredPage | None: ...


class InsecureSocketPath(RuntimeError):
    """The socket's directory or file is open to anyone but this user."""


def _private(path: Path, *, directory: bool) -> None:
    st = path.lstat()
    kind_ok = stat.S_ISDIR(st.st_mode) if directory else stat.S_ISSOCK(st.st_mode)
    if not kind_ok or st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise InsecureSocketPath(str(path))


def bind(path: Path) -> socket.socket:
    """The listening socket, 0600, in a 0700 directory of this user's: refused otherwise."""
    _private(path.parent, directory=True)
    if path.is_symlink() or (path.exists() and not path.is_socket()):
        raise InsecureSocketPath(str(path))
    path.unlink(missing_ok=True)  # a stale socket from an earlier run
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    old = os.umask(0o177)
    try:
        sock.bind(str(path))
    finally:
        os.umask(old)
    os.chmod(path, 0o600)
    _private(path, directory=False)
    sock.listen(8)
    return sock


def _warm_up(line_ocr: Callable[[], copy_op.LineOcr]) -> None:
    """The warm-up child: the parsers and the OCR model, loaded once and thrown away."""
    quiet_parsers()
    try:
        line_ocr()
    except Exception:  # a warm-up never fails the reader
        return


def _checked_media(data: bytes, limits: Limits, page_no: int) -> str:
    """The worker's own structure checks: the media type, or CropRefused."""
    kind = sniff(data)
    checked = (
        worker_checks(data, kind, limits) if kind and len(data) <= limits.max_file_bytes else None
    )
    if kind is None or not isinstance(checked, Checked):
        raise CropRefused("unreadable")
    if page_no > checked.page_count:
        raise CropRefused("not_found")
    return MEDIA_TYPES[kind]


def _crop_child(out: Connection, data: bytes, limits: Limits, args: dict[str, Any]) -> None:
    """In the child: the worker's structure checks, then the crop. Sends PNG bytes or a code."""
    quiet_parsers()
    try:
        media = _checked_media(data, limits, args["page_no"])
        out.send(("ok", crop_png(data, media, **args)))
    except CropRefused as e:
        out.send(("refused", e.code))
    except Exception:  # a broken file is a refusal, and says nothing more
        out.send(("refused", "unreadable"))
    finally:
        out.close()


def _copy_child(out: Connection, data: bytes, limits: Limits, args: dict[str, Any]) -> None:
    """In the child: the structure checks, then the two reads of each cited word. Sends reads
    only, as JSON: no key reaches this process, so a parser bug here can't touch one."""
    quiet_parsers()
    try:
        media = _checked_media(data, limits, args["page_no"])
        first, second = copy_op.reads(
            data,
            media,
            args["page_no"],
            args["words"],
            args["cited"],
            args["source"],
            args["line_ocr"](),
        )
        out.send(("ok", json.dumps([first, second]).encode()))
    except CropRefused as e:
        out.send(("refused", e.code))
    except Exception:  # a broken file or an OCR failure: refused, and says nothing more
        out.send(("refused", "unreadable"))
    finally:
        out.close()


@dataclass
class Reader:
    store: ObjectStore
    pages: Pages
    limits: Limits
    deadline_s: float = DEADLINE_S
    master_key: bytes | None = None  # Copy's match only; never sent to a child
    copy_deadline_s: float = COPY_DEADLINE_S
    line_ocr: Callable[[], copy_op.LineOcr] = copy_op.RapidLineOcr  # built in the child

    def __post_init__(self) -> None:
        self._ctx = mp.get_context("forkserver")

    def warm(self) -> None:
        """Start the forkserver and load the OCR model once in a throwaway child, so the first
        copy finds it all in the file cache. Never raises: a failed warm-up is only slower."""
        child = self._ctx.Process(target=_warm_up, args=(self.line_ocr,))
        try:
            child.start()
            child.join(WARM_UP_S)
        except Exception as e:
            log.warning("reader warm-up failed", extra={"error": type(e).__name__})
        finally:
            if child.is_alive():
                child.kill()
                child.join()

    def crop(self, request: dict[str, Any], deadline: float | None = None) -> tuple[int, bytes]:
        """One crop, finished by `deadline` (time.monotonic; DEADLINE_S from now by default)."""
        until = deadline if deadline is not None else time.monotonic() + self.deadline_s
        try:
            firm_id = uuid.UUID(str(request["firm_id"]))
            version_id = uuid.UUID(str(request["document_version_id"]))
            page_no = int(request["page_no"])
            box = Box.parse(request["box"])
            word_ids = [str(i) for i in request["word_ids"]]
        except (KeyError, TypeError, ValueError, CropRefused):
            return wire.REFUSED, b"bad_request"
        if page_no < 1 or not word_ids:
            return wire.REFUSED, b"bad_request"
        page = self.pages.current(firm_id, version_id, page_no)
        if page is None:
            return wire.REFUSED, b"not_found"
        if "page_turned_unread" in page.quality_flags:
            return wire.REFUSED, b"page_turned_unread"
        try:
            data = self.store.get(firm_id, page.sha256)
        except StorageError:
            return wire.REFUSED, b"not_found"
        args = {
            "page_no": page_no,
            "words": list(page.words),
            "box": box,
            "word_ids": word_ids,
            "page_size_pt": (page.width_pt, page.height_pt),
        }
        return self._in_child(_crop_child, data, args, max(0.0, until - time.monotonic()))

    def copy(self, request: dict[str, Any], deadline: float | None = None) -> tuple[int, bytes]:
        """One copy: the normalised value as UTF-8, or a value-free code (`copy`, c13036)."""
        until = deadline if deadline is not None else time.monotonic() + self.copy_deadline_s
        try:
            firm_id = uuid.UUID(str(request["firm_id"]))
            version_id = uuid.UUID(str(request["document_version_id"]))
            page_no = int(request["page_no"])
            box = Box.parse(request["box"])
            word_ids = [str(i) for i in request["word_ids"]]
            kind = str(request["kind"])
            value_hash = str(request["identifier_hash"])
            last = str(request["last"])
        except (KeyError, TypeError, ValueError, CropRefused):
            return wire.REFUSED, b"bad_request"
        if page_no < 1 or not word_ids:
            return wire.REFUSED, b"bad_request"
        if kind not in COPYABLE or not last:
            return wire.REFUSED, b"copy_refused"  # nothing is read for these
        if self.master_key is None:
            return wire.REFUSED, b"unavailable"
        page = self.pages.current(firm_id, version_id, page_no)
        if page is None:
            return wire.REFUSED, b"not_found"
        if "page_turned_unread" in page.quality_flags:
            return wire.REFUSED, b"page_turned_unread"
        if page.rotation % 360:
            return wire.REFUSED, b"copy_refused"  # the text layer is read upright only
        try:
            check(box, word_ids, page.words, page.width_pt, page.height_pt)
            cited = copy_op.anchor(page.words, word_ids, kind, value_hash)
        except (CropRefused, copy_op.CopyFailed) as e:
            return wire.REFUSED, e.code.encode()
        try:
            data = self.store.get(firm_id, page.sha256)
        except StorageError:
            return wire.REFUSED, b"not_found"
        args = {
            "page_no": page_no,
            "words": list(page.words),
            "cited": cited,
            "source": page.source,
            "line_ocr": self.line_ocr,
        }
        status, payload = self._in_child(
            _copy_child, data, args, max(0.0, until - time.monotonic())
        )
        if status != wire.OK:
            return status, payload
        first, second = json.loads(payload)
        try:
            value = copy_op.verify(
                kind, first, second, value_hash, last, firm_key(self.master_key, str(firm_id))
            )
        except copy_op.CopyFailed as e:
            return wire.REFUSED, e.code.encode()
        return wire.OK, value.encode()

    def _in_child(
        self,
        target: Callable[[Connection, bytes, Limits, dict[str, Any]], None],
        data: bytes,
        args: dict[str, Any],
        timeout_s: float,
    ) -> tuple[int, bytes]:
        mine, theirs = self._ctx.Pipe(duplex=False)
        child = self._ctx.Process(target=target, args=(theirs, data, self.limits, args))
        child.start()
        theirs.close()
        try:
            if not mine.poll(timeout_s):
                return wire.REFUSED, b"timeout"
            status, payload = mine.recv()
        except EOFError:
            return wire.REFUSED, b"unreadable"
        finally:
            mine.close()
            if child.is_alive():
                child.kill()
            child.join()
        if status == "ok":
            return wire.OK, payload
        return wire.REFUSED, str(payload).encode()

    def _deadline(self, op: str) -> float:
        return self.copy_deadline_s if op == "copy" else self.deadline_s

    def answer(self, conn: socket.socket) -> None:
        """Read one request and answer it, in this thread (tests; `serve` uses the slots)."""
        started = time.monotonic()
        try:
            request = wire.read_request(conn, deadline=started + READ_DEADLINE_S)
        except (wire.WireError, OSError):
            conn.close()
            log.info("reader answered", extra={"op": "?", "code": "bad_request", "ms": 0})
            return
        self._finish(conn, request, started)

    def _finish(self, conn: socket.socket, request: dict[str, Any], started: float) -> None:
        op, code = str(request.get("op")), "ok"
        try:
            until = started + self._deadline(op)
            try:
                if time.monotonic() >= until:
                    # queued past its op's deadline: its client has gone, so it is not read
                    status, payload = wire.REFUSED, b"stale"
                elif op == "crop":
                    status, payload = self.crop(request, deadline=until)
                elif op == "copy":
                    status, payload = self.copy(request, deadline=until)
                else:
                    status, payload = wire.REFUSED, b"bad_request"
            except Exception as e:
                # CR-1 N1 on #147: a database or store failure is one refused request, never a
                # dead reader (Show would stay 503 until a restart). The class name only.
                log.warning("reader request failed", extra={"error": type(e).__name__})
                status, payload = wire.REFUSED, b"unavailable"
            if status == wire.REFUSED:
                code = payload.decode()
            conn.settimeout(SEND_TIMEOUT_S)
            wire.send_answer(conn, status, payload)
        except (wire.WireError, OSError):
            code = "bad_request"
        finally:
            conn.close()
            # ids and codes only: never the box's pixels, a word, or a number
            log.info(
                "reader answered",
                extra={"op": op, "code": code, "ms": round((time.monotonic() - started) * 1000)},
            )

    def serve(self, sock: socket.socket) -> None:
        """Accept, read the request, and hand it to its op's slot: one Show worker and one Copy
        worker, so a Show never waits behind a Copy and one OCR runs at a time."""
        slots: dict[str, queue.Queue[tuple[socket.socket, dict[str, Any], float]]] = {
            "crop": queue.Queue(),
            "copy": queue.Queue(),
        }
        for op, slot in slots.items():
            # the Copy worker warms the OCR before its first copy; Show is served from the start
            threading.Thread(
                target=self._work, args=(slot, op == "copy"), name=f"reader-{op}", daemon=True
            ).start()
        while True:
            conn, _ = sock.accept()
            started = time.monotonic()
            try:
                request = wire.read_request(conn, deadline=started + READ_DEADLINE_S)
            except (wire.WireError, OSError):
                conn.close()
                log.info("reader answered", extra={"op": "?", "code": "bad_request", "ms": 0})
                continue
            waiting = slots.get(str(request.get("op")))
            if waiting is None:
                self._finish(conn, request, started)  # an unknown op: bad_request, at once
            else:
                waiting.put((conn, request, started))

    def _work(
        self, slot: queue.Queue[tuple[socket.socket, dict[str, Any], float]], warm: bool = False
    ) -> None:
        if warm:
            self.warm()  # the cold start is the reader's, never the first person to copy
        while True:
            conn, request, started = slot.get()
            self._finish(conn, request, started)
