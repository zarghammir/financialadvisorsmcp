#!/bin/sh
# Starts the local page reader from this folder. The app talks to it over one Unix socket.
#   WEALFLOW_READER_PYTHON  a Python 3.12 with the reader's libraries (pillow, numpy, rapidocr,
#                           pdfplumber, pypdfium2). Required.
#   WEALFLOW_READER_DIR     the folder for the socket and secret. Default: $HOME/.wealflow-reader
#   WEALFLOW_OCR_THREADS    OCR threads a parse gets. Unset: tuned to the machine's load.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
python=${WEALFLOW_READER_PYTHON:?set WEALFLOW_READER_PYTHON to a Python with the reader libraries}
dir=${WEALFLOW_READER_DIR:-$HOME/.wealflow-reader}
cd "$here"
PYTHONPATH=. exec "$python" -m wealflow.pipeline.reader.pages_helper \
  --socket "$dir/reader.sock" --secret-file "$dir/secret"
