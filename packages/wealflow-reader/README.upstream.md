# The page helper (WF-520)

`pages_helper.py` turns an upload in the CRM app (Twenty, `wealflow-documents`) into pages: a
redacted picture of each page and its words with boxes. It is main's reader behind one Unix
socket on this Mac. Nothing reaches it over the network, and it writes nothing to disk.

If the helper is not running, every new upload in the app fails with "Pages couldn't be
prepared just now" (`reader_unavailable`).

## Run the page helper

Run every command below in Terminal, as the same macOS user that runs Twenty. Run it natively,
not in Docker. The examples use `~/Projects/wealflow`, main's clone, and its `.venv` (made by
`make setup`).

**1. The folder.** It holds the socket and the secret. It must be yours, mode 0700:

```sh
mkdir -m 700 ~/.wealflow-reader
```

**2. The secret.** It must be a file of yours, mode 0600, at least 32 bytes, made on this Mac:

```sh
(umask 077 && openssl rand -hex 32 > ~/.wealflow-reader/secret)
```

Then the owner opens Twenty's app settings for `wealflow-documents` and types two settings:

- `WEALFLOW_READER_SECRET`: the text of `~/.wealflow-reader/secret`. Show it with
  `cat ~/.wealflow-reader/secret`, then copy it across. Both sides trim spaces and line ends.
- `WEALFLOW_READER_SOCKET`: the socket's full path, with no `~`, `.` or `..`. For example,
  `/Users/<you>/.wealflow-reader/reader.sock`.

**3. The socket path.** It must be at most 103 bytes. That is the most a Unix socket's
address holds on macOS. The app refuses a longer path, and so does the helper, with a clear
error. `~/.wealflow-reader/reader.sock` is about 45 bytes. Never use a path under
`/private/tmp/...`, because those come close to the limit.

**4. Start it.** Run it from `apps/api` with main's venv:

```sh
cd ~/Projects/wealflow && scripts/reader-helper-start.sh
```

The script checks the folder (yours, 0700), the secret (yours, 0600, at least 32 bytes) and the
path length, then runs this:

```sh
cd ~/Projects/wealflow/apps/api && ../../.venv/bin/python -m wealflow.pipeline.reader.pages_helper \
  --socket ~/.wealflow-reader/reader.sock --secret-file ~/.wealflow-reader/secret
```

It logs JSON lines to the Terminal through main's safe log formatter (`core/logging.py`). Each
answer is one line with a fixed message, a code (`ok` or why it refused), `count` (the pages it
sent) and `duration_ms`. Here is an example:
`{"code": "ok", "count": 1, "duration_ms": 591, "level": "INFO", "logger": "wealflow.reader.pages", "msg": "page helper answered", "ts": "..."}`.
The lines never hold a word, a file name or a path from a document: the formatter drops any
other field.

If the helper refuses to start, it logs one line that says why and exits with code 2. For
example, `"code": "socket_path_too_long"` or `"code": "insecure_socket_folder"`.

**5. Health check.** Run this in a second Terminal window. It does the app's handshake and
sends no document:

```sh
cd ~/Projects/wealflow/apps/api && ../../.venv/bin/python -m wealflow.pipeline.reader.pages_helper \
  --check --socket ~/.wealflow-reader/reader.sock --secret-file ~/.wealflow-reader/secret
```

It exits 0 and logs `"code": "ok"` when the helper is running and holds the same secret.
Otherwise it exits 1, and the code says why:

- `wrong_secret` means the file and the app setting differ.
- `no_answer` means it is not running, or the path is wrong.
- `insecure_secret` means the secret file can't be read, or is open to others.

The helper logs the check as `"code": "bad_request", "count": 0`, because no document follows
the handshake. That line is expected.

**6. Keep it running (optional, the team’s choice).** Nothing restarts the helper by itself.
After a crash, a logout or a reboot, start it again with step 4. A launchd agent can do that
instead. The template is `scripts/com.wealflow.reader-helper.plist.example`. Copy it to
`~/Library/LaunchAgents/com.wealflow.reader-helper.plist` and replace `/Users/YOU` with your
home folder. Then load it with
`launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.wealflow.reader-helper.plist`.
It starts at login, and `KeepAlive` restarts it if it stops. To remove it, run
`launchctl bootout gui/$(id -u)/com.wealflow.reader-helper`.

The script reads `WEALFLOW_PAGES_SOCKET`, `WEALFLOW_PAGES_SECRET_FILE` and `WEALFLOW_PYTHON`
when you need other places. Those names are its own. `WEALFLOW_READER_SOCKET` in `scripts/dev.sh`
is the Show crop reader's socket, which is a different reader.

## Reads at once: the limit

- Each connection gets its own thread and its proof at once. The app allows 1 s for the proof,
  so a second upload never waits behind the first one for it.
- At most **3 reads parse at a time**. Each one runs in its own child process, which is killed
  at its deadline: 15 s plus 10 s a page.
- **A fourth read at once queues.** It must still finish within the app's answer timeout:
  40 s plus 10 s a page, counted from when the app sends the file. So a queued read waits at
  most 18 s for a slot. If no slot frees up in that time, the helper drops it unanswered.
  The app then shows "couldn't be prepared just now, try again" (`reader_unavailable`). It
  never shows "unreadable".
- At most 8 connections are held at once. A ninth waits in the socket's backlog and will likely
  miss the 1 s handshake.

On the demo, two or three uploads at once are fine. Ten scanned documents dropped together
are not: some of them would fail with "try again".

## Security

- The socket is made by main's `bind()`. It is 0600, in a 0700 folder of this user, and never a
  network listener.
- The helper proves itself to the app (HMAC-SHA256 of the app's nonce under the secret) before
  the app sends any byte of a document. It does not check the caller: any process of the same
  user can ask for pages. This is the same model as Show's reader (WF-117).
- Every length is checked against its cap before it is read.
- The app redacts every page again and runs its own SIN check before a page is stored.
