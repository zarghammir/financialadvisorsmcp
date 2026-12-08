"""Private storage of original files (WF-47).

- Content-addressed per firm: ``firms/<firm_id>/sha256/<aa>/<hex>``. The same bytes in
  one firm are stored once; two firms never share an object or look up each other's
  hashes (product ruling 2026-10-19).
- Encrypted at rest with AES-GCM. Each firm has its own key (HKDF of
  WEALFLOW_STORAGE_ENC_KEY with the firm id); associated data = firm id + sha256, so a
  blob copied to another firm or name does not decrypt.
- Original bytes are kept exactly; every read re-hashes them and must match.
- Writes are atomic (temp file, fsync, rename); folders 700, files 600.
- One method deletes an object: ``LocalEncryptedStore.delete``. Many document versions
  (live or soft-deleted) can share one object, so it may be removed only when NO version
  or render row references it, checked under L3's per-(firm, sha256) lock (PM rule,
  CR-1; CR-2 N1). Its one caller is jobs.erasure.forget_file, which does exactly that
  (WF-162); a guard test pins both, and forbids any other delete path in ``storage/``.
"""

from __future__ import annotations

import hashlib
import logging
import os
import tempfile
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Protocol

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from wealflow.core.keys import KeyRing

if TYPE_CHECKING:
    from wealflow.core.config import Settings

_log = logging.getLogger(__name__)
_FORMAT = 1
_NONCE_BYTES = 12


class StorageError(RuntimeError):
    pass


class ObjectMissing(StorageError):
    pass


class StorageIntegrityError(StorageError):
    """The stored object does not decrypt or does not match its hash. Audit and alert."""


@dataclass(frozen=True)
class StoredObject:
    key: str  # document_versions.storage_key
    sha256: bytes
    byte_size: int
    created: bool  # False when the same bytes were already stored for this firm
    repaired: bool = False  # the stored copy didn't read back; these bytes replaced it


class ObjectStore(Protocol):
    def put(self, firm_id: uuid.UUID, data: bytes) -> StoredObject: ...

    def get(self, firm_id: uuid.UUID, sha256: bytes) -> bytes: ...

    def exists(self, firm_id: uuid.UUID, sha256: bytes) -> bool: ...


def _firm_id(folder: Path) -> uuid.UUID | None:
    try:
        firm_id = uuid.UUID(folder.name)
    except ValueError:
        return None
    return firm_id if folder.is_dir() and str(firm_id) == folder.name else None


def _is_object(blob: Path) -> bool:
    name = blob.name
    return (
        len(name) == 64
        and all(c in "0123456789abcdef" for c in name)
        and blob.parent.name == name[:2]
        and blob.is_file()
    )


def object_key(firm_id: uuid.UUID, sha256: bytes) -> str:
    hexd = sha256.hex()
    return f"firms/{firm_id}/sha256/{hexd[:2]}/{hexd}"


def _firm_key(master: str, firm_id: uuid.UUID, version: int) -> AESGCM:
    info = f"wealflow-storage:v{version}:{firm_id}".encode()
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=info).derive(master.encode())
    return AESGCM(key)


def _aad(firm_id: uuid.UUID, sha256: bytes) -> bytes:
    return firm_id.bytes + sha256


class LocalEncryptedStore:
    def __init__(self, root: Path, keys: dict[int, str], current: int) -> None:
        if current not in keys:
            raise ValueError("current key version is not among the keys")
        if not 0 < current < 256:
            raise ValueError("key version must fit in one byte")
        self.root = root.expanduser()
        self._keys = keys
        self.current = current

    def _path(self, firm_id: uuid.UUID, sha256: bytes) -> Path:
        if len(sha256) != 32:
            raise ValueError("sha256 must be 32 bytes")
        return self.root / object_key(firm_id, sha256)

    def _ensure_dir(self, path: Path) -> None:
        path.mkdir(mode=0o700, parents=True, exist_ok=True)
        for parent in [path, *path.parents]:
            if parent == self.root.parent:
                break
            if parent.exists():
                parent.chmod(0o700)

    def delete(self, firm_id: uuid.UUID, sha256: bytes) -> bool:
        """Remove one object; whether it was there. ONLY jobs.erasure.forget_file calls it,
        under L3's per-(firm, sha256) lock and after checking that no document version or
        page render cites it (CR-2 N1, WF-162; the guard pins the caller)."""
        try:
            self._path(firm_id, sha256).unlink()
        except FileNotFoundError:
            return False
        return True

    def exists(self, firm_id: uuid.UUID, sha256: bytes) -> bool:
        return self._path(firm_id, sha256).is_file()

    @classmethod
    def from_ring(cls, root: Path, ring: KeyRing) -> LocalEncryptedStore:
        return cls(root, dict(ring.keys), ring.current)

    def _seal(self, firm_id: uuid.UUID, sha256: bytes, data: bytes) -> bytes:
        nonce = os.urandom(_NONCE_BYTES)
        sealed = _firm_key(self._keys[self.current], firm_id, self.current).encrypt(
            nonce, data, _aad(firm_id, sha256)
        )
        return bytes([_FORMAT, self.current]) + nonce + sealed

    def put(self, firm_id: uuid.UUID, data: bytes) -> StoredObject:
        sha256 = hashlib.sha256(data).digest()
        path = self._path(firm_id, sha256)
        key = object_key(firm_id, sha256)
        if path.is_file():
            try:
                self.get(firm_id, sha256)  # decrypts and re-hashes the stored copy
                return StoredObject(key, sha256, len(data), created=False)
            except StorageIntegrityError:
                # Disk damage, or its key left the ring. Nothing deletes objects, so
                # without this the file would stay broken for the firm for good. The
                # uploaded bytes hash to this key, so they repair it (CR-1 B2 on #39).
                self._write_atomic(path, self._seal(firm_id, sha256, data))
                if self.get(firm_id, sha256) != data:
                    raise StorageIntegrityError("repaired object does not read back") from None
                _log.warning("storage.object_repaired")  # no firm, hash or content
                return StoredObject(key, sha256, len(data), created=False, repaired=True)
        self._write_atomic(path, self._seal(firm_id, sha256, data))
        return StoredObject(key, sha256, len(data), created=True)

    def version_of(self, firm_id: uuid.UUID, sha256: bytes) -> int:
        """The key version an object is encrypted with (the header byte)."""
        with self._path(firm_id, sha256).open("rb") as handle:
            header = handle.read(2)
        if len(header) < 2 or header[0] != _FORMAT:
            raise StorageIntegrityError("unknown storage format")
        return header[1]

    def rewrap(self, firm_id: uuid.UUID, sha256: bytes) -> bool:
        """Re-encrypt one object under the current key; False if it already was.

        The old object is decrypted and its hash checked before the new one replaces
        it (atomically), and the new one is read back and checked again.
        """
        if self.version_of(firm_id, sha256) == self.current:
            return False
        data = self.get(firm_id, sha256)
        self._write_atomic(self._path(firm_id, sha256), self._seal(firm_id, sha256, data))
        if self.get(firm_id, sha256) != data:
            raise StorageIntegrityError("re-encrypted object does not read back")
        return True

    def objects(self) -> Iterator[tuple[uuid.UUID, bytes]]:
        """Every stored (firm id, sha256), from the folder layout. Temp files and strays
        (``.DS_Store``, anything not named as this store names objects) are skipped."""
        for entry in self._layout():
            if entry is not None:
                yield entry

    def strays(self) -> int:
        """How many entries in the layout are not stored objects (CR-1 N1 on #39)."""
        return sum(1 for entry in self._layout() if entry is None)

    def _layout(self) -> Iterator[tuple[uuid.UUID, bytes] | None]:
        firms = self.root / "firms"
        if not firms.is_dir():
            return
        for firm_dir in sorted(firms.iterdir()):
            firm_id = _firm_id(firm_dir)
            if firm_id is None:
                yield None
                continue
            for blob in sorted((firm_dir / "sha256").glob("*/*")):
                if blob.name.startswith(".tmp-"):
                    continue
                yield (firm_id, bytes.fromhex(blob.name)) if _is_object(blob) else None

    def _write_atomic(self, path: Path, blob: bytes) -> None:
        self._ensure_dir(path.parent)
        fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-")
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(blob)
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(tmp, 0o600)
            os.replace(tmp, path)
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise
        dir_fd = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)

    def get(self, firm_id: uuid.UUID, sha256: bytes) -> bytes:
        path = self._path(firm_id, sha256)
        try:
            blob = path.read_bytes()
        except FileNotFoundError:
            raise ObjectMissing(object_key(firm_id, sha256)) from None
        if len(blob) < 2 + _NONCE_BYTES or blob[0] != _FORMAT:
            raise StorageIntegrityError("unknown storage format")
        version = blob[1]
        master = self._keys.get(version)
        if master is None:
            raise StorageIntegrityError(f"no key for version {version}")
        nonce, sealed = blob[2 : 2 + _NONCE_BYTES], blob[2 + _NONCE_BYTES :]
        try:
            data = _firm_key(master, firm_id, version).decrypt(nonce, sealed, _aad(firm_id, sha256))
        except InvalidTag:
            raise StorageIntegrityError("object does not decrypt for this firm and hash") from None
        if hashlib.sha256(data).digest() != sha256:
            raise StorageIntegrityError("object bytes do not match their hash")
        return data


def from_settings(settings: Settings) -> LocalEncryptedStore:
    """The one store every writer and reader builds (the API, the worker, the CLIs)."""
    return LocalEncryptedStore.from_ring(settings.storage_dir, settings.storage_keys)
