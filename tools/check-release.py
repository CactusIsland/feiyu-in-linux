#!/usr/bin/env python3
"""Read-only verification of layered Aurabot deployments. Pass release directories oldest first."""
from pathlib import Path
import argparse
import hashlib
import json
import re
import sys


def installed_path(name, app, dsh):
    path = Path(name)
    if not name or '..' in path.parts or not path.parts:
        raise ValueError("invalid release path")
    if not path.is_absolute():
        if path.parts[0] == 'modules':
            path = dsh / 'plugins-data/aurabot' / path
        elif path.parts[0] == 'aurabot-src':
            path = app / path
        elif path.parts[:2] == ('conf', 'scripts'):
            path = app / path.relative_to('conf')
        else:
            raise ValueError("unknown release path")
    allowed = (app / 'aurabot-src', app / 'scripts', dsh / 'plugins-data/aurabot/modules',
               dsh / 'profiles/web/node_modules/dsh-fishbowl-town/lib', Path('/etc/logrotate.d'))
    if not any(path.is_relative_to(root) and path.resolve().is_relative_to(root.resolve()) for root in allowed):
        raise ValueError("unexpected release path")
    return path


def audit(releases, app=Path('/opt/fish'), dsh=Path('/var/lib/dsh')):
    app, dsh = Path(app).absolute(), Path(dsh).absolute()
    web = dsh / 'profiles/web/node_modules/dsh-aurabot-qq'
    source = app / 'aurabot-src'
    active = reverted = 0
    plan = {}
    for folder in map(Path, releases):
        if (folder / 'reverted').is_file():
            reverted += 1
            continue
        if not (folder / 'applied').is_file():
            raise ValueError("release was never applied")
        manifest = json.loads((folder / 'manifest.json').read_text(encoding='utf-8-sig'))
        if not isinstance(manifest, dict) or not manifest:
            raise ValueError("invalid manifest")
        active += 1
        for name, item in manifest.items():
            path = installed_path(name, app, dsh)
            digest = item['new']
            if digest is not None and (not isinstance(digest, str) or not re.fullmatch('[0-9a-f]{64}', digest)):
                raise ValueError("invalid file digest")
            plan[path] = digest

    drift = aliases = broken_links = 0
    for path, expected in plan.items():
        if path.is_symlink() or (path.exists() and not path.is_file()):
            drift += 1
            continue
        actual = hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None
        if actual != expected:
            drift += 1
        if path.is_relative_to(source):
            alias = web / path.relative_to(source)
            aliases += 1
            if (alias.is_symlink() or alias.is_file() != path.is_file()
                    or (path.is_file() and not alias.samefile(path))):
                broken_links += 1
    return dict(ok=bool(plan) and not drift and not broken_links, active=active, reverted=reverted,
                locations=len(plan), drift=drift, aliases=aliases, brokenLinks=broken_links)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('releases', nargs='+', type=Path, help="ordered release directories")
    parser.add_argument('--app', type=Path, default=Path('/opt/fish'))
    parser.add_argument('--dsh', type=Path, default=Path('/var/lib/dsh'))
    args = parser.parse_args()
    try:
        report = audit(args.releases, args.app, args.dsh)
    except (KeyError, TypeError, OSError, RuntimeError, ValueError) as error:
        report = {'ok': False, 'error': type(error).__name__}
    print(json.dumps(report))
    return 0 if report['ok'] else 1


if __name__ == '__main__':
    sys.exit(main())
