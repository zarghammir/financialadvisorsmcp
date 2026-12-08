"""The real answer path, over a socket pair, with the load-tuned limits in force.

This test exists because the pure-function tests in test_load_tuning.py passed while the helper
answered every request with a TypeError: `answer()` added `self.queue_s` (None, meaning "tuned to
the load") to a time. Only a request that goes through `answer()` can catch that.

Ways it could fail, each one a case below:
  1. A bad request answers "bad_request", never "error" (a crash in the helper's own code).
  2. A request that reaches a parse (a slot is taken, the load-tuned limit is read) answers with a
     refusal the app understands, never "error".
  3. A queue wait set by hand still wins over the load-tuned one.
  4. With every slot taken, the read is dropped with no answer (the app reads that as busy), after
     the wait and not before it.
"""

import json
import socket
import threading
import time

import pytest

from wealflow.pipeline.reader import pages_helper as helper
from wealflow.pipeline.reader import wire

SECRET = b"s" * 40


def ask(server: helper.PageHelper, header: dict, data: bytes = b"not a pdf") -> tuple[int, str]:
    """One request through `answer()`: the proof, the request, the answer's kind and code."""
    client, theirs = socket.socketpair()

    def serve() -> None:
        try:
            server.answer(theirs)
        finally:
            theirs.close()  # as the helper's own loop does: no answer is a closed connection

    worker = threading.Thread(target=serve)
    worker.start()
    try:
        client.settimeout(60)
        client.sendall(b"n" * helper.NONCE_BYTES)
        client.recv(helper.NONCE_BYTES)  # the helper's proof of the secret
        client.sendall(helper._frame(json.dumps(header).encode()) + helper._frame(data))
        first = client.recv(1)
        if not first:
            return -1, ""  # dropped with no answer
        kind = first[0]
        length = int.from_bytes(client.recv(4), "big") if kind == wire.REFUSED else 0
        code = client.recv(length).decode() if length else ""
        return kind, code
    finally:
        client.close()
        worker.join(timeout=70)


def logged_codes(caplog) -> list[str]:
    return [getattr(record, "code", "") for record in caplog.records]


@pytest.fixture
def server():
    return helper.PageHelper(SECRET)


def test_bad_request_answers_bad_request_not_error(server):
    kind, code = ask(server, {"op": "nope", "first": 1, "last": 1})
    assert (kind, code) == (wire.REFUSED, "bad_request")


def test_a_request_that_reaches_a_parse_is_refused_not_crashed(server):
    kind, code = ask(server, {"op": "pages", "first": 1, "last": 1})
    assert kind == wire.REFUSED
    assert code != "error"
    assert code != "busy"


def test_hand_set_queue_wait_wins(server):
    server.queue_s = 0.25
    assert server._queue_wait() == 0.25


def test_tuned_queue_wait_is_between_the_quiet_and_the_busy_limit(server):
    assert helper.QUEUE_S <= server._queue_wait() <= helper.QUEUE_MAX_S


def test_every_slot_taken_drops_the_read_after_the_wait(server):
    server.queue_s = 0.5
    for _ in range(helper.MAX_PARSES):
        server._parses.acquire()
    began = time.monotonic()
    kind, code = ask(server, {"op": "pages", "first": 1, "last": 1})
    waited = time.monotonic() - began
    assert (kind, code) == (-1, "")
    assert waited >= 0.5
