"""Versioned key rings, so a key can be rotated without losing old data (WF-32).

A key setting holds either one key (version 1) or a ring, newest first:

    WEALFLOW_STORAGE_ENC_KEY=v2:<new key>,v1:<old key>

The first key encrypts; every key in the ring decrypts what was written with it. To
rotate: put the new key in front, run the re-encrypt command, and remove the old key
only when the command reports no object left on it (docs/security/keys.md).

Errors name the problem, never a key.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

MIN_KEY_CHARS = 32
_ENTRY = re.compile(r"^v(\d{1,3}):(.+)$", re.S)


class KeyRingError(ValueError):
    pass


@dataclass(frozen=True)
class KeyRing:
    current: int
    keys: dict[int, str]

    def __repr__(self) -> str:  # never show the keys
        return f"KeyRing(current={self.current}, versions={sorted(self.keys)})"


def parse_key_ring(value: str) -> KeyRing:
    text = value.strip()
    if "," not in text and not _ENTRY.match(text):
        entries = [(1, text)]  # a single key is version 1
    else:
        entries = []
        for part in text.split(","):
            match = _ENTRY.match(part.strip())
            if not match:
                raise KeyRingError("each ring entry must look like v<number>:<key>")
            entries.append((int(match.group(1)), match.group(2)))
    keys: dict[int, str] = {}
    for version, key in entries:
        if not 1 <= version <= 255:
            raise KeyRingError("key versions must be 1..255")
        if version in keys:
            raise KeyRingError(f"key version v{version} appears twice")
        if len(key) < MIN_KEY_CHARS:
            raise KeyRingError(f"key v{version} is shorter than {MIN_KEY_CHARS} characters")
        keys[version] = key
    current = entries[0][0]
    if current != max(keys):
        raise KeyRingError("the first (current) key must have the highest version")
    return KeyRing(current=current, keys=keys)
