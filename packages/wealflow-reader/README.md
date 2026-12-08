# WealFlow page reader

The page reader is a local helper. It renders each PDF page, reads the text, and masks any SIN
before a page leaves the machine. The app (`packages/twenty-apps/wealflow-documents`) calls it over
a Unix socket. This folder holds the reader's source, taken from the older WealFlow API (ADR 0002).
`README.upstream.md` is that project's own note.

## Run it

```sh
export WEALFLOW_READER_PYTHON=/path/to/python3.12   # has pillow, numpy, rapidocr, pdfplumber, pypdfium2
./run-reader.sh
```

### Run it as a macOS background job

macOS blocks a launchd job from running files in `~/Documents`, and `run-reader.sh` fails there with
"Operation not permitted". Copy the folder out first, then submit the job from the copy:

```sh
mkdir -p ~/.wealflow-reader/app
rsync -a --exclude tests --exclude __pycache__ ./ ~/.wealflow-reader/app/
launchctl submit -l wf-reader -o /tmp/wealflow-logs/reader.log -e /tmp/wealflow-logs/reader.log -- \
  /bin/sh -c "cd $HOME/.wealflow-reader/app && PYTHONPATH=. exec $WEALFLOW_READER_PYTHON \
  -m wealflow.pipeline.reader.pages_helper --socket $HOME/.wealflow-reader/reader.sock \
  --secret-file $HOME/.wealflow-reader/secret"
```

Run `rsync` again after each change to this folder, then `launchctl remove wf-reader` and submit again.
Do this when no document is being read: a restart ends the reads in progress.

## Test it

```sh
PYTHONPATH=. "$WEALFLOW_READER_PYTHON" -m pytest tests -q
```

## Tuning to the machine's load

A drawn T1 page takes 10 to 20 seconds to read on a quiet machine. The reader tunes itself to the load,
so a busy machine does not fail a document.

| Setting | Quiet machine | Busy machine |
| --- | --- | --- |
| OCR threads for each parse | up to 4 | 1 |
| Parse limit for 1 page | 55 s | up to 110 s |
| Wait for a free parse slot | 18 s | up to 30 s |

- `WEALFLOW_OCR_THREADS` overrides the thread count. It still stops at the number of cores.
- The app waits `140 s + 10 s a page` for an answer. This is `ANSWER_BASE_MS` in
  `sin-gate/gate.ts` and `APP_ANSWER_BASE_S` in `pages_helper.py`. Keep them the same number.
  `tests/test_load_tuning.py` proves that wait, parse and send always fit inside it.
- Twenty stops a run at 300 s, so the app starts no page range after 110 s
  (`RANGE_START_LIMIT_MS`).

### Why not just use more threads

On 3 Dec 2026 the load average on a 12-core Mac was 32 to 61. A full T1 failed with 6 fixed threads:
page 14 waited 18 s for a slot, and the reader refused it as busy. Twelve threads was slower than two.
On a loaded machine, more threads fight each other. On a quiet machine, 6 threads cut a page from about 21 s to
13 s. The numbers are noisy because other processes shared the CPU. Measure again on a quiet machine
before you trust them.
