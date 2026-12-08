"""Logs that cannot carry client data or secrets (WF-34).

An allowlist, not a mask. A log line holds only:
- a fixed message: our own calls pass a literal (an AST guard checks it), and for
  every logger the message TEMPLATE is written, never the ``%`` arguments;
- fields named in ``FIELDS``, each with a type. Text fields accept only values from a
  closed set registered by code (error codes, task names, route templates, ...), so a
  SIN, an account number or a name is dropped whatever key it is put under;
- for an exception: its class name and its frames (file:line in function), never its
  message. Messages carry values: a pydantic error holds the input, a database error
  holds ``DETAIL: Key (email)=(...)``.

``configure_logging()`` routes the root logger, uvicorn, procrastinate, sqlalchemy and
httpx through this formatter, turns uvicorn's access log off, and catches uncaught
exceptions (``sys.excepthook``, ``threading.excepthook``), warnings and asyncio errors.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import sys
import threading
import traceback
import uuid
from collections.abc import Iterable
from datetime import UTC, datetime
from enum import Enum
from pathlib import Path
from types import TracebackType
from typing import Any, TextIO

# Field kinds. A text field names the closed set its values must come from.
UUID, INT, FLOAT, BOOL = "uuid", "int", "float", "bool"

FIELDS: dict[str, str] = {
    "request_id": UUID,
    "firm_id": UUID,
    "user_id": UUID,
    "job_id": INT,
    "render_id": UUID,  # a page render refused by the read API (WF-48)
    "page_id": UUID,  # a page reading the read API refused to follow (WF-48)
    "attempt": INT,
    "status": INT,
    "duration_ms": FLOAT,
    "count": INT,
    "final": BOOL,
    "task": "set:task",
    "code": "set:code",
    "route": "set:route",
    "method": "set:method",
    "error": "set:exception",
    "action": "set:action",  # procrastinate's own event codes
    "field": "set:field",  # a dictionary field id, e.g. a fact the writer refused (WF-166)
    "geo": "set:geo",  # where a refused AI answer says it ran (P-11): the log's, never the web's
    "document_id": UUID,  # the document an AI vendor's backup read (D9, CR-1 P2 on #574)
    "vendor": "set:vendor",  # an AI vendor's name: anthropic, mistral or gemini
    "reason": "set:reason",  # why the backup was asked: http_error, no_connection, wrong_model
}

# Numbers that mean something have a range, so a SIN can't pass as an int (CR-1 N2 on
# #57). job_id has none: only the queue wrapper sets it, from procrastinate's own id.
_RANGES: dict[str, tuple[float, float]] = {
    "status": (100, 599),
    "attempt": (0, 1000),
    "count": (0, 1_000_000),
    "duration_ms": (0, 86_400_000),
}

_SETS: dict[str, set[str]] = {
    "task": set(),
    "code": set(),
    "field": set(),
    # the provider's `inference_geo` words; "not_said" when the answer names none
    "geo": {"us", "global", "eu", "not_available", "not_said"},
    "route": {"unmatched"},
    "method": {"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"},
    "action": {
        "abort_job",
        "ending_job",
        "finish_task",
        "loaded_job_info",
        "poll_jobs_to_abort_error",
        "side_task_failed",
        "side_task_monitor_failed",
        "start_job",
        "start_worker",
        "stop_worker",
        "stopping_worker",
        "task_not_found",
    },
}

# A third-party message is written only when it is one of these exact templates. The
# others are often f-strings with values already inside: procrastinate's
# "Starting job t[1](firm_id=..., <every task argument>)". Our own messages are kept,
# because the log guard makes them literals.
THIRD_PARTY_TEMPLATES = frozenset(
    {
        "Started server process [%d]",
        "Finished server process [%d]",
        "Waiting for application startup.",
        "Application startup complete.",
        "Application startup failed. Exiting.",
        "Waiting for application shutdown.",
        "Application shutdown complete.",
        "Application shutdown failed. Exiting.",
        "Shutting down",
        "Uvicorn running on %s://%s:%d (Press CTRL+C to quit)",
    }
)
THIRD_PARTY = "<third-party message>"

# LogRecord attributes that are not caller fields.
_RECORD_KEYS = frozenset(vars(logging.LogRecord("", 0, "", 0, "", None, None))) | {
    "message",
    "asctime",
    "taskName",
}

_ROOT = Path(__file__).resolve().parents[1]  # .../wealflow
_WARNING_HEAD = re.compile(r"^(?P<file>.*?):(?P<line>\d+): (?P<category>\w+):")

DROPPED = "<dropped>"


def register_values(name: str, values: Iterable[str | Enum]) -> None:
    """Add code-defined values (an enum, task names, route templates) to a closed set."""
    _SETS.setdefault(name, set()).update(v.value if isinstance(v, Enum) else v for v in values)


def _exception_names() -> set[str]:
    names, stack = set(), [BaseException]
    while stack:
        cls = stack.pop()
        names.add(cls.__name__)
        stack.extend(cls.__subclasses__())
    return names


def _clean(kind: str, value: Any) -> Any:
    """The value if it fits its kind, else ``DROPPED``."""
    if kind == UUID:
        try:
            return str(uuid.UUID(str(value)))
        except ValueError:
            return DROPPED
    if kind == INT:
        return value if type(value) is int else DROPPED
    if kind == FLOAT:
        return value if type(value) in (int, float) else DROPPED
    if kind == BOOL:
        return value if type(value) is bool else DROPPED
    set_name = kind.removeprefix("set:")
    text = value.value if isinstance(value, Enum) else value
    if not isinstance(text, str):
        return DROPPED
    allowed = _exception_names() if set_name == "exception" else _SETS.get(set_name, set())
    return text if text in allowed else DROPPED


def _where(filename: str, lineno: int, name: str) -> str:
    path = Path(filename)
    try:
        shown = "wealflow/" + path.resolve().relative_to(_ROOT).as_posix()
    except ValueError:
        shown = path.name  # third-party or stdlib: the file name is enough
    return f"{shown}:{lineno} in {name}"


def _exception(exc: BaseException) -> dict[str, Any]:
    out: dict[str, Any] = {
        "type": type(exc).__name__,
        "frames": [
            _where(f.filename, f.lineno or 0, f.name)
            for f in traceback.extract_tb(exc.__traceback__)
        ],
    }
    code = getattr(exc, "code", None)  # ApiError / DomainError carry a registered code
    if isinstance(code, Enum) and _clean("set:code", code) is not DROPPED:
        out["code"] = code.value
    cause = exc.__cause__ or exc.__context__
    if cause is not None and cause is not exc:
        out["cause"] = type(cause).__name__
    return out


class SafeJsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        line: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
        }
        if record.name == "py.warnings":
            # captureWarnings logs the formatted warning, text included; keep the
            # category and place only.
            head = _WARNING_HEAD.match(str(record.msg))
            line["msg"] = "warning"
            if head:
                line["warning"] = _clean("set:exception", head["category"])
                line["at"] = _where(head["file"], int(head["line"]), "?")
        elif record.name == "wealflow" or record.name.startswith("wealflow."):
            # The template only: %-arguments are never interpolated.
            line["msg"] = record.msg if isinstance(record.msg, str) else type(record.msg).__name__
        else:
            known = isinstance(record.msg, str) and record.msg in THIRD_PARTY_TEMPLATES
            line["msg"] = record.msg if known else THIRD_PARTY
        dropped = 0
        for key, value in vars(record).items():
            if key in _RECORD_KEYS:
                continue
            kind = FIELDS.get(key)
            cleaned = _clean(kind, value) if kind else DROPPED
            if key in _RANGES and isinstance(cleaned, int | float):
                low, high = _RANGES[key]
                if not low <= cleaned <= high:
                    cleaned = DROPPED
            if cleaned is DROPPED:
                dropped += 1
                continue
            line[key] = cleaned
        if record.args:
            dropped += 1
        if dropped:
            line["dropped"] = dropped
        if record.exc_info and record.exc_info[1] is not None:
            line["exception"] = _exception(record.exc_info[1])
        return json.dumps(line, sort_keys=True)


_QUIET = {"httpx": logging.WARNING, "httpcore": logging.WARNING, "anthropic": logging.WARNING}
_ROUTED = ("uvicorn", "uvicorn.error", "procrastinate", "sqlalchemy")
_log = logging.getLogger("wealflow.uncaught")


def _excepthook(kind: type[BaseException], exc: BaseException, tb: TracebackType | None) -> None:
    _log.critical("uncaught exception", exc_info=(kind, exc, tb))


def _thread_excepthook(args: threading.ExceptHookArgs) -> None:
    if args.exc_value is not None:
        _log.critical(
            "uncaught thread exception",
            exc_info=(args.exc_type, args.exc_value, args.exc_traceback),
        )


def _unraisablehook(unraisable: sys.UnraisableHookArgs) -> None:
    # An exception in __del__, a weakref callback or a generator finaliser. err_msg and
    # object can hold values, so only the exception's type and frames go out (CR-1 B1).
    if unraisable.exc_value is not None:
        _log.error(
            "unraisable exception",
            exc_info=(unraisable.exc_type, unraisable.exc_value, unraisable.exc_traceback),
        )
    else:
        _log.error("unraisable exception")


def asyncio_exception_handler(loop: asyncio.AbstractEventLoop, context: dict[str, Any]) -> None:
    # context["message"] can hold values; only the exception's type and frames go out.
    exc = context.get("exception")
    if isinstance(exc, BaseException):
        _log.error("asyncio error", exc_info=(type(exc), exc, exc.__traceback__))
    else:
        _log.error("asyncio error")


def install_asyncio_handler(loop: asyncio.AbstractEventLoop | None = None) -> None:
    (loop or asyncio.get_running_loop()).set_exception_handler(asyncio_exception_handler)


def configure_logging(stream: TextIO | None = None, level: int = logging.INFO) -> logging.Handler:
    """JSON lines to stdout (product ruling: no log files in Phase 1). Idempotent."""
    handler = logging.StreamHandler(stream or sys.stdout)
    handler.setFormatter(SafeJsonFormatter())
    root = logging.getLogger()
    for old in list(root.handlers):
        if isinstance(old.formatter, SafeJsonFormatter):
            root.removeHandler(old)
    root.addHandler(handler)
    root.setLevel(level)
    for name in _ROUTED:
        logger = logging.getLogger(name)
        logger.handlers.clear()
        logger.propagate = True
    access = logging.getLogger("uvicorn.access")
    access.handlers.clear()
    access.propagate = False
    access.disabled = True  # our middleware writes the access line (route template only)
    logging.getLogger("sqlalchemy.engine").setLevel(logging.WARNING)
    for name, quiet in _QUIET.items():
        logging.getLogger(name).setLevel(quiet)
    logging.captureWarnings(True)
    sys.excepthook = _excepthook
    threading.excepthook = _thread_excepthook
    sys.unraisablehook = _unraisablehook
    return handler
