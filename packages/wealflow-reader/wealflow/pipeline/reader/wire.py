"""The reader's wire format: one request and one answer per Unix-socket connection.

A request is a 4-byte big-endian length, then at most MAX_REQUEST bytes of JSON. An answer is a
status byte, a 4-byte length, then PNG bytes (OK) or an ASCII reason code (REFUSED). No value
ever travels in a reason code, and the request holds ids and a box only, never a number.
"""

from __future__ import annotations

import json
import socket
import struct
import time
from typing import Any

MAX_REQUEST = 8 * 1024
MAX_ANSWER = 64 * 1024 * 1024  # a crop is far smaller; this only bounds a broken peer
OK, REFUSED = 0, 1
_LEN = struct.Struct(">I")


class WireError(Exception):
    """The peer broke the format: too long, cut short, or not JSON."""


def _read_exact(sock: socket.socket, n: int, deadline: float | None = None) -> bytes:
    """Exactly n bytes, by `deadline` (time.monotonic) when one is given: a peer that sends one
    byte at a time can't hold the reader past it (CR-1 N3 on #147)."""
    chunks, got = [], 0
    while got < n:
        if deadline is not None:
            left = deadline - time.monotonic()
            if left <= 0:
                raise WireError("too slow")
            sock.settimeout(left)
        try:
            chunk = sock.recv(min(n - got, 1 << 16))
        except TimeoutError as e:
            raise WireError("too slow") from e
        if not chunk:
            raise WireError("cut short")
        chunks.append(chunk)
        got += len(chunk)
    return b"".join(chunks)


def send_request(sock: socket.socket, request: dict[str, Any]) -> None:
    body = json.dumps(request, separators=(",", ":")).encode()
    if len(body) > MAX_REQUEST:
        raise WireError("too long")
    sock.sendall(_LEN.pack(len(body)) + body)


def read_request(sock: socket.socket, deadline: float | None = None) -> dict[str, Any]:
    """One request, whole by `deadline` (one total budget, not one per recv)."""
    (n,) = _LEN.unpack(_read_exact(sock, _LEN.size, deadline))
    if n > MAX_REQUEST:
        raise WireError("too long")
    try:
        request = json.loads(_read_exact(sock, n, deadline))
    except ValueError as e:
        raise WireError("not json") from e
    if not isinstance(request, dict):
        raise WireError("not an object")
    return request


def send_answer(sock: socket.socket, status: int, payload: bytes) -> None:
    sock.sendall(bytes([status]) + _LEN.pack(len(payload)) + payload)


def read_answer(sock: socket.socket) -> tuple[int, bytes]:
    head = _read_exact(sock, 1 + _LEN.size)
    status, (n,) = head[0], _LEN.unpack(head[1:])
    if status not in (OK, REFUSED) or n > MAX_ANSWER:
        raise WireError("bad answer")
    return status, _read_exact(sock, n)
