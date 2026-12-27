#!/usr/bin/env bash
# 每日备份：数据 + 配置；sqlite 热备；排除可重建缓存。
# 备份包内含密钥与会话数据，文件权限必须是 600，目录 700。
set -euo pipefail

DSH_HOME=${DSH_HOME:-/var/lib/dsh}
DEST=${BACKUP_DIR:-/opt/fish/backup}
STAMP=$(date +%Y%m%d-%H%M)
OUT="$DEST/dsh-$STAMP.tgz"
umask 077
mkdir -p "$DEST"
chmod 700 "$DEST"
exec 9>"$DEST/.backup.lock"
flock -n 9 || { echo 'backup already running' >&2; exit 1; }

# 仅在所有预期数据库校验通过后生成清单。必须存在的核心库之外，自动纳入新增库。
snapshot_db() {
  python3 - "$DSH_HOME/plugins-data" "$WORK" "$1" <<'PY'
import json,os,pathlib,sqlite3,sys,time
from contextlib import closing
Path=pathlib.Path
root,work,phase=Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3]
base_names='memewiki/memes.db,memory-hybrid/hybrid.db,message-index/messages.db'
required={'aurabot/modules-data/'+x.strip() for x in os.getenv('FISH_REQUIRED_DBS',base_names).split(',') if x.strip()}
if not required: raise RuntimeError('empty required database list')
def fail(e): raise e
def inventory():
    data=set()
    for path,dirs,files in os.walk(root,onerror=fail):
        if Path(path)==root/'aurabot' and 'backups' in dirs: dirs.remove('backups')
        for name in files:
            if name.endswith('.db'): data.add((Path(path)/name).relative_to(root).as_posix())
    missing=required-data
    if missing: raise RuntimeError('missing required databases: '+', '.join(sorted(missing)))
    result={name:name.replace('/','_') for name in sorted(data)}
    if len(set(result.values()))!=len(result): raise RuntimeError('duplicate database output name')
    return result

dest=work/'db'
manifest=work/'db-manifest.json'
items=inventory()
if phase=='copy':
    for rel,name in items.items():
        source=root/rel
        target=dest/name
        if not source.is_file() or source.stat().st_size<512:
            raise RuntimeError('invalid database file: '+rel)
        until=time.monotonic()+90
        def progress(status,remaining,total):
            if time.monotonic()>until: raise TimeoutError('database backup timeout: '+rel)
        with closing(sqlite3.connect(source.absolute().as_uri()+'?mode=ro',uri=True,timeout=5)) as src, \
             closing(sqlite3.connect(target)) as dst:
            src.backup(dst,pages=256,progress=progress,sleep=0.1)
    manifest.write_text(json.dumps(items,indent=2,ensure_ascii=False)+'\n',encoding='utf8')
elif phase=='verify':
    if json.loads(manifest.read_text(encoding='utf8'))!=items: raise RuntimeError('database inventory changed')
    if set(x.name for x in dest.iterdir())!=set(items.values()): raise RuntimeError('database files differ from manifest')
    for rel,name in items.items():
        target=dest/name
        if target.stat().st_size<512: raise RuntimeError('empty snapshot: '+rel)
        with closing(sqlite3.connect(target.absolute().as_uri()+'?mode=ro&immutable=1',uri=True)) as db:
            if db.execute('PRAGMA quick_check').fetchmany(2)!=[('ok',)]:
                raise RuntimeError('database quick_check failed: '+rel)
    print(len(items))
else:
    raise ValueError('unknown database step')
PY
}

# 每次重试都从全新的暂存目录开始，失败路径不会进入历史包清理。
backup_once() (
  set -euo pipefail
  STAGE=$(mktemp -d "$DEST/.staging.XXXXXXXX")
  trap 'rm -rf -- "$STAGE"' EXIT
  WORK="$STAGE/work"
  mkdir -p "$WORK/dsh" "$WORK/conf" "$WORK/db"
  snapshot_db copy

# 2) 主数据（排除可重建缓存、缩略图、旧备份、git 镜像、日志与全部 *.db*）
tar czf "$WORK/data.tgz" -C "$(dirname "$DSH_HOME")" \
  --exclude="$(basename "$DSH_HOME")/plugins-data/aurabot/imagegen" \
  --exclude="$(basename "$DSH_HOME")/plugins-data/aurabot/stickers" \
  --exclude="$(basename "$DSH_HOME")/plugins-data/aurabot/backups" \
  --exclude="$(basename "$DSH_HOME")/plugins-data/aurabot/modules-data/pet" \
  --exclude="$(basename "$DSH_HOME")/plugins-data/aurabot/modules-data/voice*" \
  --exclude="$(basename "$DSH_HOME")/plugins-data/aurabot/modules-data/*/thumbs" \
  --exclude="$(basename "$DSH_HOME")/plugins-data/aurabot/modules-data/web-tools/cache.json" \
  --exclude='*.db*' \
  --exclude="$(basename "$DSH_HOME")/*-git" \
  --exclude="$(basename "$DSH_HOME")/backup-*" \
  --exclude='*.bak*' \
  --exclude='.aurabot-cache' \
  --exclude="$(basename "$DSH_HOME")/sessions" \
  --exclude='*.log' \
  "$(basename "$DSH_HOME")"

# 3) 会话单独打（压缩比高，不含日志）
tar czf "$WORK/sessions.tgz" -C "$(dirname "$DSH_HOME")" "$(basename "$DSH_HOME")/sessions"

# 4) 配置与密钥（含 dsh-web.service.d 降权/限额配置、fish-guard、ufw）
for f in /etc/caddy/Caddyfile /etc/dsh/tts.env /root/.napcat-token; do
  [ -e "$f" ] && cp --parents -a "$f" "$WORK/conf/"
done
mkdir -p "$WORK/conf/systemd"
for f in /etc/systemd/system/dsh-web.service /etc/systemd/system/napcat.service /etc/systemd/system/llm-proxy.service /etc/systemd/system/asr.service /etc/systemd/system/fish-backup.* /etc/systemd/system/fish-guard.*; do
  [ -e "$f" ] && cp -a "$f" "$WORK/conf/systemd/"
done
for d in /etc/systemd/system/dsh-web.service.d /etc/systemd/system/ssh.socket.d; do
  [ -d "$d" ] && cp -a "$d" "$WORK/conf/systemd/"
done
cp -a /opt/fish/scripts "$WORK/conf/"
for f in /etc/logrotate.d/dafeiyu /etc/logrotate.d/napcat; do
  [ -e "$f" ] && cp -a "$f" "$WORK/conf/"
done
[ -d /etc/caddy/certs ] && cp -a /etc/caddy/certs "$WORK/conf/certs"
[ -d /etc/ufw ] && cp -a /etc/ufw "$WORK/conf/ufw"

# 5) 勿在 && 的左侧做关键校验，确保子进程在异常时立即停止。
for part in data sessions; do
  test -s "$WORK/$part.tgz"
  tar -tzf "$WORK/$part.tgz" >/dev/null
done
db_ok=$(snapshot_db verify)
test "$db_ok" -gt 0
tar czf "$STAGE/bundle.tgz" -C "$WORK" .
tar -tzf "$STAGE/bundle.tgz" >/dev/null
chmod 600 "$STAGE/bundle.tgz"
mv -f -- "$STAGE/bundle.tgz" "$OUT"
echo "$(date '+%F %T') backup ok: $(du -h "$OUT" | cut -f1) (dbs=$db_ok) -> $OUT"
)

# 外层直接调用子进程，不放进 if 或 ||，避免 Bash 忽略子进程内的 errexit。
success=0
for attempt in 1 2 3; do
  set +e
  backup_once
  rc=$?
  set -e
  if [ "$rc" -eq 0 ]; then success=1; break; fi
  echo "$(date '+%F %T') backup failed attempt=$attempt rc=$rc" >&2
  if [ "$attempt" -lt 3 ]; then sleep "$((attempt * 30))"; fi
done
if [ "$success" != 1 ]; then
  echo 'backup failed after retries, retained previous archives' >&2
  exit 1
fi
# 发布和校验完成后再执行原有保留策略。
ls -1t "$DEST"/dsh-*.tgz | tail -n +8 | xargs -r rm -f --

# 热重载快照清理：每个模块只留最近 3 个
for d in "$DSH_HOME"/plugins-data/aurabot/modules/*/.aurabot-cache; do
  [ -d "$d" ] || continue
  ls -1t "$d" | tail -n +4 | xargs -r -I{} rm -rf "$d/{}"
done
