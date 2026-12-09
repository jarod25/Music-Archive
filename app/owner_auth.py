"""Owner-only HTTP authentication, separate from the public archive."""
import argparse
import hashlib
import os
import re
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit
from .owner_sessions import OwnerSessions

_DIGEST = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True)
class OwnerAuth:
    origin: str
    digest: bytes

    sessions: OwnerSessions = field(default_factory=OwnerSessions, compare=False, repr=False)

def load_owner_auth(origin, hash_file):
    if not origin or not hash_file:
        raise RuntimeError("HTTP admin requires MUSIC_ARCHIVE_ADMIN_ORIGIN and MUSIC_ARCHIVE_ADMIN_HASH_FILE")
    try:
        url = urlsplit(origin)
        if (url.scheme not in ("https", "http") or not url.hostname or url.username or url.password
                or url.path or url.query or url.fragment or origin != f"{url.scheme}://{url.netloc}"
                or (url.scheme == "http" and url.hostname not in ("127.0.0.1", "localhost", "::1"))):
            raise ValueError("invalid origin")
        _ = url.port
        with Path(hash_file).open("r", encoding="ascii") as file:
            digest = file.read(128).strip()
        if not _DIGEST.fullmatch(digest):
            raise ValueError("invalid digest")
    except (OSError, UnicodeError, ValueError) as exc:
        raise RuntimeError("Invalid owner authentication configuration") from exc
    return OwnerAuth(origin, bytes.fromhex(digest))


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hash_file", type=Path, help="New private file; never commit it")
    args = parser.parse_args()
    token = secrets.token_urlsafe(32)
    # The digest is safe only for the generated high-entropy credential,
    # not for a human-chosen password. Never overwrite an existing file.
    fd = os.open(args.hash_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="ascii") as file:
        file.write(hashlib.sha256(token.encode("ascii")).hexdigest() + "\n")
    print("Username: owner")
    print("Generated password (save in your password manager):", token)


if __name__ == "__main__":
    run()
