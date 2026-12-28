"""Run against disposable fixtures only. No SSH, active services, real alerts or deployment config."""
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import tarfile
import tempfile
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "conf" / "scripts"
BASH = os.environ.get("FISH_TEST_BASH") or shutil.which("bash")
assert BASH
PREFIX = """
flock(){ return 0; }
sleep(){ return 0; }
logger(){ return 0; }
"""
if os.name == "nt":
    PREFIX += "python3(){ python -X utf8 -B \"$@\"; }\n"


def execute(script, cwd, **settings):
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1",
               DSH_HOME="dsh", STATE="guard.state", RESTART_LOG="restarts",
               LOCK_FILE="guard.lock", NAPCAT_TOKEN_FILE="stub",
               BACKUP_DIR="archive", COOLDOWN="1800", FISH_CHECK_ASR="1", FISH_CHECK_LLM="1",
               FISH_REQUIRED_DBS="memewiki/memes.db,memory-hybrid/hybrid.db,message-index/messages.db", **settings)
    for name in ["BASH_ENV","ENV"]:
        env.pop(name,None)
    (cwd/"mock.sh").write_bytes(script.encode())
    proc = subprocess.run([BASH,"mock.sh"], cwd=cwd,env=env,capture_output=True,timeout=45)
    return proc.returncode, (proc.stdout+proc.stderr).decode("utf8","replace")


def guard(cwd):
    guard_source=(ROOT/"guard.sh").read_text(encoding="utf8")
    pre = r"""
systemctl(){
  case "$1" in
    show) echo active;;
    is-failed) return 1;;
    *) exit 95;;
  esac
}
curl(){
  case "${!#}" in
    */aurabot/api/state) printf '{"ok":true,"onebot":{"state":"%s"}}\n200' "$GW_STATE";;
    */health)
       case "$MODE" in
         refuse) printf '\n000'; return 7;;
         timeout) printf '\n000'; return 28;;
         bad) printf '{"ok":false}\n200';;
         http) printf '{"ok":true}\n503';;
         malformed) printf 'bad\n200';;
         *) printf '{"ok":true}\n200';;
       esac
       ;;
    *) exit 95;;
  esac
}
"""
    # The only POST call is replaced in memory. The test has no network route.
    fake_send=r"""
class Reply:
    status=200
    def __enter__(self): return self
    def __exit__(self,*args): pass
    def read(self):
        return json.dumps({'status':'ok','retcode':0,'data':{'message_id':1} if os.environ['ACK']=='yes' else {}}).encode()
def fake_open(req,timeout):
    with open('sent','a') as fd: fd.write('attempt\n')
    return Reply()
urllib.request.urlopen=fake_open
"""
    src=PREFIX+pre+guard_source
    src=src.replace("from zoneinfo import ZoneInfo",fake_send)
    src=src.replace("tz=ZoneInfo('Asia/Shanghai')","tz=datetime.timezone(datetime.timedelta(hours=8))")
    src=src.replace("now=int(time.time())","now=int(os.environ['SIM_TIME'])")
    src=re.sub(r"^AVAIL=.*$","AVAIL=500",src,flags=re.M)
    src=re.sub(r"^FREE=.*$","FREE=5000",src,flags=re.M)
    assert "urllib.request.urlopen=fake_open" in src and src.count("urlopen")==2
    base=cwd/"dsh/plugins-data/aurabot"
    life=base/"modules-data/life-state/state.json"
    life.parent.mkdir(parents=True)
    (base/"config.json").write_text('{"ownerQQ":"1","enabled":true,"dryRun":false}')
    (cwd/"stub").write_text("local-fixture")
    pending=cwd/"guard.state.pending"
    def run(mode, hour, asleep=False, gw="connected", ack="yes"):
        life.write_text(json.dumps({"asleep":asleep}))
        # 2026-12-28 00:00 Asia/Shanghai
        return execute(src,cwd,MODE=mode,GW_STATE=gw,ACK=ack,SIM_TIME=str(1798387200+3600*hour))

    rc,out=run("ok",0)
    assert rc==0 and "guard ok " in out, out
    for mode in ("refuse","timeout","http","bad","malformed"):
        rc,out=run(mode,1)
        assert rc==1 and "guard degraded" in out and "notify=deferred" in out, out
        assert "http-5055" in out and "http-8000" in out
    rc,out=run("ok",2,gw="disconnected")
    assert rc==1 and "guard ok " not in out and "ALERT[gateway]" in out, out
    assert len(json.loads(pending.read_text(encoding="utf8")))==3
    rc,out=run("ok",10,asleep=True)
    assert rc==0 and "guard deferred" in out and not (cwd/"sent").exists(),out
    (base/"config.json").write_text('{"ownerQQ":"1","enabled":true,"dryRun":true}')
    rc,out=run("ok",10)
    assert rc==0 and "notify=deferred" in out and not (cwd/"sent").exists(),out
    (base/"config.json").write_text('{"ownerQQ":"1","enabled":false,"dryRun":false}')
    rc,out=run("ok",10)
    assert rc==0 and "notify=deferred" in out and not (cwd/"sent").exists(),out
    (base/"config.json").write_text('{"ownerQQ":"1","enabled":true,"dryRun":false}')
    rc,out=run("ok",10,ack="no")
    assert rc==1 and "notify=unconfirmed" in out and pending.exists(),out
    assert not (cwd/"guard.state").read_text()
    rc,out=run("ok",10)
    assert rc==0 and "notify=sent" in out and not pending.exists(),out
    rc,out=run("ok",10,gw="disconnected")
    assert rc==1 and "notify=none" in out and len((cwd/"sent").read_text().splitlines())==2,out
    print("PASS guard: healthy, transport, timeout, 503, unhealthy JSON, malformed, disconnected, quiet, asleep, retry, receipt and cooldown")


def backup(cwd):
    raw=(ROOT/"backup.sh").read_text(encoding="utf8")
    # Supply fake files only. Never copy /etc, /opt or any external configuration.
    src=PREFIX+raw[:raw.index("# 4)")]+"printf test > \"$WORK/conf/demo\"\n"+raw[raw.index("# 5)"):]
    assert "cp -a" not in src and "/etc/" not in src
    src=src.replace("STAMP=$(date +%Y%m%d-%H%M)","STAMP=20261228-0430")
    files=("memewiki/memes.db","memory-hybrid/hybrid.db","message-index/messages.db",
           "otoge/songs.db","style-corpus/style-bank.db","new-service/other.db")
    (cwd/"dsh/sessions").mkdir(parents=True)
    (cwd/"dsh/sessions/thread").write_text("fixture")
    dest=cwd/"archive"
    dest.mkdir()
    for i in range(1,8):
        f=dest/f"dsh-2026120{i}-0430.tgz"
        f.write_bytes(b"previous sample")
        os.utime(f,(1700000000+i,1700000000+i))
    dbdir=cwd/"dsh/plugins-data/aurabot/modules-data"
    for i,db in enumerate(files):
        path=dbdir/db
        path.parent.mkdir(parents=True)
        with closing(sqlite3.connect(path)) as conn:
            if i%2: conn.execute("PRAGMA journal_mode=wal")
            conn.execute("CREATE TABLE fixture(n INTEGER)")
            conn.execute("INSERT INTO fixture VALUES (?)",(i,))
            conn.commit()
    def hashes():
        return {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in dest.glob("*.tgz")}
    initial=hashes()
    def expect_fail(script, expected):
        rc,out=execute(script,cwd)
        assert rc!=0 and out.count("backup failed attempt=")==3,out
        assert expected in out,out
        assert "backup ok" not in out and hashes()==initial and not list(dest.glob(".staging.*")),out
    one=dbdir/files[0]
    off=one.with_suffix(".off")
    one.rename(off)
    expect_fail(src, "missing required databases")
    off.rename(one)
    corrupt="python3 -c \"from pathlib import Path;next(Path('$WORK/db').glob('*.db')).write_bytes(b'bad'*4096)\""
    expect_fail(src.replace("db_ok=$(snapshot_db verify)",corrupt+"\ndb_ok=$(snapshot_db verify)"), "not a database")
    expect_fail(src.replace("db_ok=$(snapshot_db verify)","printf 'bogus' > \"$WORK/db/extra.db\"\ndb_ok=$(snapshot_db verify)"), "files differ from manifest")
    # One simulated transient tar failure. Only a subsequent successful run may prune the oldest fixture.
    rc,out=execute(src.replace("snapshot_db copy\n","snapshot_db copy\n  if [ \"$attempt\" = 1 ]; then false; fi\n"),cwd)
    assert rc==0 and out.count("backup failed attempt=")==1 and "dbs=6" in out,out
    assert len(hashes())==7 and "dsh-20261201-0430.tgz" not in hashes(),out
    result=dest/"dsh-20261228-0430.tgz"
    with tarfile.open(result) as archive:
        manifest=json.load(archive.extractfile("./db-manifest.json"))
        assert len(manifest)==6
        assert all("./db/"+v in archive.getnames() for v in manifest.values())
    print("PASS backup: required DB list, extra DB discovery, WAL, corruption, manifest mismatch, transient retry, retention and old archives preserved")


if __name__=="__main__":
    for script in ["guard.sh","backup.sh"]:
        subprocess.run([BASH,"-n",script],cwd=ROOT,check=True)
    for test in (guard,backup):
        with tempfile.TemporaryDirectory(dir=ROOT) as sample:
            test(Path(sample))
    merged=(ROOT.parent/"logrotate/dafeiyu").read_text()
    assert merged.count("/var/log/napcat.log")==1 and not (ROOT.parent/"logrotate/napcat").exists()
    assert all(k in merged for k in ("rotate 7","maxsize 50M","copytruncate","compress"))
    print("PASS rotation: single NapCat stanza, merged retention options")
