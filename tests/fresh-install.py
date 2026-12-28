"""Exercise an empty installation with a temporary, generated panel account."""
from pathlib import Path
import os
import secrets
import shutil
import subprocess
import sys
import tempfile

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / 'tools'))
from init_panel import initialize


def main():
    with tempfile.TemporaryDirectory(prefix="fish check ") as td:
        home = Path(td).resolve()
        nonce = secrets.token_hex(8)
        password = secrets.token_urlsafe(25)
        (home / '.synthetic').write_text(nonce, encoding='ascii')
        initialize(home, "local-demo", password)
        for name in ('life-state','fish-brief','memewiki','panel','room'):
            shutil.copytree(REPO / 'modules' / name,home / 'plugins-data/aurabot/modules' / name,
                            ignore=shutil.ignore_patterns('.aurabot-cache','node_modules'))
        run = subprocess.run(
            ["node", "tests/fixtures/fresh-install.mjs"], cwd=REPO,
            input=password.encode(), timeout=50, capture_output=True,
            env=dict(os.environ, DSH_HOME=str(home), FISH_TEST_NONCE=nonce,
                     AURABOT_DATA_DIR=str(home / "plugins-data/aurabot"),
                     NODE_NO_WARNINGS="1"))
        print(run.stdout.decode("utf8","replace").replace(password,"***"))
        if run.returncode:
            print('\n'.join(line for line in run.stderr.decode("utf8","replace").replace(password,"***").splitlines()
                          if line.startswith(("Error","TypeError","AssertionError","SyntaxError","ReferenceError","    at file:"))))
        return run.returncode


if __name__ == '__main__':
    sys.exit(main())
