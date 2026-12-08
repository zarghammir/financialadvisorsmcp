"""How the reader tunes itself to the machine's load. Written before the code.

Ways it could fail, each one a case below:
  1. The load can't be read (a platform without getloadavg): fall back to the old default of 2 threads.
  2. The load is NaN or negative: same fallback, never a crash.
  3. The core count is unknown: treat the machine as one core, so one thread.
  4. The load is above the core count (a busy machine): one thread. More threads only thrash.
  5. A quiet machine gets more threads, but never more than 4 a parse, and never more than its cores.
  6. WEALFLOW_OCR_THREADS set by hand always wins, still capped at the cores.
  7. A bad WEALFLOW_OCR_THREADS (letters, 0, negative) is ignored, not obeyed.
  8. The parse limit on a quiet machine is the old one (45 s + 10 s a page).
  9. The parse limit grows with load but stops at a cap, so it never outlasts the app's clock.
 10. The parse limit never drops below the old one.
 11. Queue wait + parse limit + send always fit inside the app's answer clock, for 1 to 4 pages
     and for any load. If they didn't, the app would give up on a read the reader still answers.
"""

import math

import pytest

from wealflow.pipeline import reading
from wealflow.pipeline.reader import pages_helper as helper

PARSES = helper.MAX_PARSES


def test_load_unreadable_falls_back_to_default():
    assert reading.adaptive_threads(12, None, PARSES) == reading.OCR_THREADS_DEFAULT


@pytest.mark.parametrize("load", [math.nan, -1.0, math.inf])
def test_load_not_a_real_number_falls_back_to_default(load):
    assert reading.adaptive_threads(12, load, PARSES) == reading.OCR_THREADS_DEFAULT


def test_unknown_core_count_means_one_thread():
    assert reading.adaptive_threads(None, 0.5, PARSES) == 1


@pytest.mark.parametrize("load", [12.0, 13.0, 32.0, 61.0])
def test_busy_machine_gets_one_thread(load):
    assert reading.adaptive_threads(12, load, PARSES) == 1


def test_quiet_machine_gets_more_threads_but_capped_at_four():
    assert reading.adaptive_threads(12, 0.0, PARSES) == 4
    assert reading.adaptive_threads(64, 0.0, PARSES) == 4


def test_never_more_threads_than_cores():
    assert reading.adaptive_threads(2, 0.0, PARSES) == 1
    assert reading.adaptive_threads(1, 0.0, PARSES) == 1


def test_half_busy_machine_in_between():
    assert reading.adaptive_threads(12, 6.0, PARSES) == 2


def test_hand_set_threads_win_over_load(monkeypatch):
    monkeypatch.setenv(reading.OCR_THREADS_ENV, "6")
    monkeypatch.setattr(reading.os, "cpu_count", lambda: 12)
    monkeypatch.setattr(reading.os, "getloadavg", lambda: (60.0, 60.0, 60.0))
    assert reading.ocr_threads() == 6


def test_hand_set_threads_capped_at_cores(monkeypatch):
    monkeypatch.setenv(reading.OCR_THREADS_ENV, "64")
    monkeypatch.setattr(reading.os, "cpu_count", lambda: 8)
    assert reading.ocr_threads() == 8


@pytest.mark.parametrize("raw", ["abc", "0", "-3", "", " "])
def test_bad_hand_set_value_is_ignored(monkeypatch, raw):
    monkeypatch.setenv(reading.OCR_THREADS_ENV, raw)
    monkeypatch.setattr(reading.os, "cpu_count", lambda: 12)
    monkeypatch.setattr(reading.os, "getloadavg", lambda: (0.0, 0.0, 0.0))
    assert reading.ocr_threads() == 4


def test_getloadavg_missing_uses_default(monkeypatch):
    monkeypatch.delenv(reading.OCR_THREADS_ENV, raising=False)

    def broken():
        raise OSError("no load average here")

    monkeypatch.setattr(reading.os, "getloadavg", broken)
    assert reading.ocr_threads() == reading.OCR_THREADS_DEFAULT


@pytest.mark.parametrize("pages", [1, 2, 3, 4])
def test_quiet_parse_limit_is_the_old_one(pages):
    assert helper.deadline_s(pages, load_factor=1.0) == 45.0 + 10.0 * pages


@pytest.mark.parametrize("pages", [1, 4])
def test_parse_limit_grows_with_load_then_stops(pages):
    quiet = helper.deadline_s(pages, load_factor=1.0)
    busy = helper.deadline_s(pages, load_factor=2.0)
    jammed = helper.deadline_s(pages, load_factor=100.0)
    assert quiet < busy <= jammed
    assert jammed == helper.deadline_cap_s(pages)


@pytest.mark.parametrize("factor", [0.0, 0.5, -3.0, math.nan])
def test_parse_limit_never_below_the_old_one(factor):
    assert helper.deadline_s(1, load_factor=factor) == 55.0


@pytest.mark.parametrize("pages", [1, 2, 3, 4])
@pytest.mark.parametrize("load", [None, 0.0, 12.0, 61.0, 1e9])
def test_everything_fits_inside_the_app_clock(pages, load):
    factor = helper.load_factor(12, load)
    worst = helper.queue_s(factor) + helper.deadline_s(pages, load_factor=factor) + helper.SEND_S
    assert worst < helper.APP_ANSWER_BASE_S + 10.0 * pages
