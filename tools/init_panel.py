#!/usr/bin/env python3
"""Initialize one local panel account for a fresh installation. Never update existing accounts."""
import argparse
import getpass
import hashlib
import json
import os
from pathlib import Path
import secrets
import sys


def initialize(home, username, password):
    if not home.is_absolute() or not home.is_dir():
        raise ValueError("DSH_HOME must be an existing absolute directory")
    if not username or len(username) > 64 or "|" in username or not username.isprintable():
        raise ValueError("Invalid username")
    if len(password) < 12 or not password.strip():
        raise ValueError("Use a passphrase of at least 12 characters")
    folder = home / 'plugins-data' / 'aurabot' / 'modules-data' / 'panel'
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    auth = folder / 'auth.json'
    salt = secrets.token_hex(16)
    derived = hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1, dklen=32)
    serialized = json.dumps(dict(user=username, salt=salt, hash=derived.hex(), secret=secrets.token_hex(32))) + '\n'
    # Match the panel's Node.js scryptSync(password, salt, 32) and never overwrite an existing file.
    with os.fdopen(os.open(auth, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w', encoding='utf-8') as f:
        f.write(serialized)
        f.flush()
        os.fsync(f.fileno())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--user', required=True, help='New local username')
    args = parser.parse_args()
    if not os.environ.get('DSH_HOME') or not sys.stdin.isatty():
        parser.error("Run interactively with DSH_HOME set. Do not pass a password on the command line.")
    password = getpass.getpass("New passphrase: ")
    if password != getpass.getpass("Confirm passphrase: "):
        parser.error("Passphrases do not match")
    try:
        initialize(Path(os.environ["DSH_HOME"]), args.user.strip(), password)
    except FileExistsError:
        parser.error("The panel is already initialized. No account was changed.")
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print("Local panel account initialized. Sign in at /panel/ui.")


if __name__ == "__main__":
    main()
