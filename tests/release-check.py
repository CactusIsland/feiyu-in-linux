"""Offline checks for overlapping patches and the plugin's hard links."""
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib
import json
import os
import runpy
import unittest

audit = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'tools/check-release.py'))['audit']


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.dsh = self.root / 'dsh'
        self.app = self.root / 'app'
        self.src = self.app / 'aurabot-src/src/host.js'
        self.alias = self.dsh / 'profiles/web/node_modules/dsh-aurabot-qq/src/host.js'
        self.plugin = self.dsh / 'plugins-data/aurabot/modules/room/index.mjs'
        self.guard = self.app / 'scripts/guard.sh'
        for p in (self.src, self.alias, self.plugin, self.guard):
            p.parent.mkdir(parents=True)
        self.src.write_bytes(b'latest')
        self.plugin.write_bytes(b'stable')
        self.guard.write_bytes(b'guard')
        os.link(self.src, self.alias)
        self.first = self.release('old', {str(self.src): 'first', str(self.plugin): 'stable'})
        self.last = self.release('new', {'aurabot-src/src/host.js': 'latest', 'conf/scripts/guard.sh': 'guard'})

    def release(self, name, items):
        folder = self.root / name
        folder.mkdir()
        (folder / 'applied').touch()
        data = {key: {'new': digest(value) if value is not None else None} for key, value in items.items()}
        (folder / 'manifest.json').write_text(json.dumps(data), encoding='utf-8')
        return folder

    def report(self, *extra):
        return audit([self.first, self.last, *extra], self.app, self.dsh)

    def test_newest_digest_wins(self):
        r = self.report()
        self.assertTrue(r['ok'])
        self.assertEqual((r['locations'], r['aliases']), (3, 1))
        self.plugin.write_bytes(b'changed')
        self.assertEqual(self.report()['drift'], 1)

    def test_hard_links_matter_even_when_bytes_are_identical(self):
        self.alias.unlink()
        self.alias.write_bytes(self.src.read_bytes())
        r = self.report()
        self.assertEqual(r['drift'], 0)
        self.assertEqual(r['brokenLinks'], 1)
        self.assertFalse(r['ok'])

    def test_deletion_and_revert(self):
        d = self.release('delete', {'modules/room/index.mjs': None})
        self.assertFalse(self.report(d)['ok'])
        (d / 'reverted').touch()
        self.assertTrue(self.report(d)['ok'])
        (d / 'reverted').unlink()
        self.plugin.unlink()
        self.assertTrue(self.report(d)['ok'])

    def test_unapplied_empty_and_malformed_are_not_success(self):
        self.assertFalse(audit([], self.app, self.dsh)['ok'])
        (self.last / 'applied').unlink()
        with self.assertRaises(ValueError):
            self.report()
        (self.last / 'applied').touch()
        (self.last / 'manifest.json').write_text('{"modules/example":{"new":""}}', encoding='utf-8')
        with self.assertRaises(ValueError):
            self.report()

    def test_unrelated_paths_are_rejected(self):
        for i, key in enumerate(('modules/../config.json', 'other/state', str(self.root / 'outside'))):
            with self.assertRaises(ValueError):
                self.report(self.release('other' + str(i), {key: 'fixture'}))


if __name__ == '__main__':
    unittest.main()
