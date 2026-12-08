"""The local reader process (WF-117): Show's crop, later Copy's re-read, over a Unix socket.

The API imports only `client` (and through it `wire`), which load no parser: the guard in
tests/guards/test_parser_imports.py keeps the API parser-free, and test_reader_wire checks the
client against it. Keep this file free of imports.
"""
