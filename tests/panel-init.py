"""Local interoperability check. Everything is generated under a disposable, synthetic DSH_HOME."""
from pathlib import Path
import json
import os
import secrets
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1] / 'tools'))
from init_panel import initialize

class TestInit(unittest.TestCase):
    def test_first_run(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td).resolve()
            secret = secrets.token_urlsafe(30)
            initialize(home, 'local-admin', secret)
            file = home / 'plugins-data/aurabot/modules-data/panel/auth.json'
            data = file.read_bytes()
            self.assertNotIn(secret.encode(), data)
            self.assertEqual(json.loads(data)['user'], 'local-admin')
            if os.name == 'posix':
                self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            script = """const {scryptSync,timingSafeEqual}=require('node:crypto')
const info=JSON.parse(require('node:fs').readFileSync('plugins-data/aurabot/modules-data/panel/auth.json'))
const pw=require('node:fs').readFileSync(0,'utf8')
if(!timingSafeEqual(scryptSync(pw,info.salt,32),Buffer.from(info.hash,'hex'))) process.exit(1)"""
            subprocess.run(['node','-e',script],cwd=home,check=True,input=secret.encode())
            with self.assertRaises(FileExistsError):
                initialize(home,'another-admin',secrets.token_urlsafe(24))
            self.assertEqual(file.read_bytes(),data)
if __name__ == '__main__':
    unittest.main()
