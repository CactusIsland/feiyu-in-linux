#!/usr/bin/env bash
# 每 5 分钟巡检：服务 / 网关 / 端口探活 / 内存 / 磁盘。
# 含 flock 防并发与每小时重启节流，异常时通过 NapCat + syslog 告警。
set -u

LOCK_FILE=${LOCK_FILE:-/opt/fish/guard.lock}
mkdir -p "$(dirname "$LOCK_FILE")"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "$(date '+%F %T') guard skip: previous run still active"
  exit 0
fi

STATE=${STATE:-/opt/fish/guard.state}
RESTART_LOG=${RESTART_LOG:-/opt/fish/guard.restart}
COOLDOWN=${COOLDOWN:-1800}
MAX_RESTARTS_PER_HOUR=${MAX_RESTARTS_PER_HOUR:-3}
DSH_HOME=${DSH_HOME:-/var/lib/dsh}
NAPCAT_TOKEN_FILE=${NAPCAT_TOKEN_FILE:-/root/.napcat-token}
NAPCAT_API=${NAPCAT_API:-http://127.0.0.1:3000}
DSH_API=${DSH_API:-http://127.0.0.1:5043}
LLM_PROXY_URL=${LLM_PROXY_URL:-http://127.0.0.1:5055/health}
ASR_URL=${ASR_URL:-http://127.0.0.1:8000/health}
umask 077
touch "$STATE" "$RESTART_LOG" || exit 1
events=()
alert() {
  events+=("$1" "$2")
  logger -t fish-guard "ALERT[$1] $2" 2>/dev/null || true
  echo "$(date '+%F %T') ALERT[$1] $2"
}

try_restart() {
  local svc="$1" now cutoff cnt
  now=$(date +%s)
  cutoff=$((now - 3600))
  # 保留最近 1 小时记录并统计次数
  awk -v c="$cutoff" '$2 >= c' "$RESTART_LOG" >"$RESTART_LOG.tmp" 2>/dev/null && mv "$RESTART_LOG.tmp" "$RESTART_LOG" || true
  cnt=$(awk -v s="$svc" '$1 == s {n++} END{print n+0}' "$RESTART_LOG" 2>/dev/null)
  if [ "$cnt" -ge "$MAX_RESTARTS_PER_HOUR" ]; then
    alert "throttle-$svc" "$svc 1小时内已重启 ${cnt} 次，停止自动重启，请人工排查"
    return 1
  fi
  echo "$svc $now" >>"$RESTART_LOG"
  if ! systemctl restart "$svc" >/dev/null 2>&1; then
    alert "restart-$svc" "$svc 尝试重启失败"
    return 1
  fi
  return 0
}

# 服务状态检查（仅对 inactive/failed 执行节流重启；activating 等过渡态只告警不踢）
services=(napcat dsh-web caddy)
if [ "${FISH_CHECK_LLM:-0}" = 1 ]; then services+=(llm-proxy); fi
if [ "${FISH_CHECK_ASR:-0}" = 1 ]; then services+=(asr); fi
for s in "${services[@]}"; do
  st=$(systemctl show -p ActiveState --value "$s" 2>/dev/null || echo "unknown")
  case "$st" in
    active) ;;
    inactive|failed)
      alert "svc-$s" "$s 状态为 $st（准备尝试重启）"
      try_restart "$s" || true
      ;;
    *)
      alert "svc-$s" "$s 处于 $st 状态，未自动重启"
      ;;
  esac
done

# HTTP 检查只接受状态 200 且具备预期业务字段的响应。
probe() {
  local endpoint="$1" kind="$2" raw code
  raw=$(curl -s -m 5 -w '\n%{http_code}' "$endpoint") || { printf 'transport-error'; return; }
  code=${raw##*$'\n'}
  if [ "$code" != 200 ]; then printf 'http-%s' "$code"; return; fi
  printf '%s' "${raw%$'\n'*}" | python3 -c '
import json,sys
try:
    j=json.load(sys.stdin)
    if j.get("ok") is not True:
        print("unhealthy")
    elif sys.argv[1]=="gateway":
        s=j["onebot"]["state"]
        print(s if s in ("connected","connecting","disconnected","stopped") else "unknown")
    else:
        print("healthy")
except Exception:
    print("invalid-json")
' "$kind"
}
GW=$(probe "$DSH_API/aurabot/api/state" gateway)
[ "$GW" = connected ] || alert gateway "QQ 网关状态异常 (${GW:-无响应})"
LLM=disabled
ASR=disabled
if [ "${FISH_CHECK_LLM:-0}" = 1 ]; then
  LLM=$(probe "$LLM_PROXY_URL" health)
  [ "$LLM" = healthy ] || alert http-5055 "模型代理检查失败 (${LLM:-无响应})"
fi
if [ "${FISH_CHECK_ASR:-0}" = 1 ]; then
  ASR=$(probe "$ASR_URL" health)
  [ "$ASR" = healthy ] || alert http-8000 "语音识别检查失败 (${ASR:-无响应})"
fi
for job in fish-backup logrotate; do
  if systemctl is-failed --quiet "$job.service"; then
    alert "$job" "$job 最近一次执行失败"
  fi
done

AVAIL=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)
FREE=$(df -Pm / | awk 'NR==2{print $4}')
[ "${AVAIL:-0}" -ge 120 ] || alert mem "可用内存仅 ${AVAIL:-未知} MB"
[ "${FREE:-0}" -ge 3000 ] || alert disk "可用磁盘仅 ${FREE:-未知} MB"

# 日志即时记录。夜间或无回执时只保留每类最新事件，醒来一起通知。
# 旧 guard.state 是按行追加的成功时间，继续沿用；队列单独持久化。
export STATE COOLDOWN DSH_HOME NAPCAT_TOKEN_FILE NAPCAT_API
notify_result=$(python3 - "${events[@]}" <<'PY'
import datetime, json, os, pathlib, sys, time, urllib.request
from zoneinfo import ZoneInfo

def write_atomic(path,obj):
    tmp=path.with_name(path.name+'.tmp')
    tmp.write_text(json.dumps(obj,ensure_ascii=False),encoding='utf8')
    os.replace(tmp,path)

def asleep(now):
    if now.hour < 9 or (now.hour,now.minute) >= (23,30): return True
    try:
        cfg=json.loads((base/'config.json').read_text(encoding='utf8'))
        if cfg.get('enabled') is not True or cfg.get('dryRun') is not False: return True
    except (OSError,ValueError,TypeError,AttributeError): return True
    body=base/'modules-data/life-state/state.json'
    try: return json.loads(body.read_text())['asleep'] is not False
    except (OSError,ValueError,KeyError,TypeError): return True

def send(text):
    try:
        owner=str(json.loads((base/'config.json').read_text()).get('ownerQQ') or os.getenv('OWNER_QQ',''))
        token=pathlib.Path(os.environ['NAPCAT_TOKEN_FILE']).read_text().strip()
        if not owner.isdigit() or not token: return False
        data=json.dumps(dict(user_id=int(owner),message=text)).encode()
        req=urllib.request.Request(os.environ['NAPCAT_API'].rstrip('/')+'/send_private_msg',data=data,
                headers={'Content-Type':'application/json','Authorization':'Bearer '+token})
        with urllib.request.urlopen(req,timeout=5) as response:
            ack=json.load(response)
            return (response.status==200 and ack.get('retcode')==0 and ack.get('status')=='ok'
                and (ack.get('data') or {}).get('message_id') not in (None,'',0,'0'))
    except Exception: return False

state=pathlib.Path(os.environ['STATE'])
base=pathlib.Path(os.environ['DSH_HOME'])/'plugins-data'/'aurabot'
queue=state.with_name(state.name+'.pending')
now=int(time.time())
tz=ZoneInfo('Asia/Shanghai')
last={}
for row in state.read_text().splitlines():
    parts=row.split()
    if len(parts)==2 and parts[1].isdigit(): last[parts[0]]=int(parts[1])
cooldown=int(os.environ['COOLDOWN'])
pending=json.loads(queue.read_text()) if queue.exists() else {}
active=dict(zip(sys.argv[1::2],sys.argv[2::2]))
for key,msg in active.items():
    if now-last.get(key,0)>=cooldown: pending[key]=[now,msg]
pending={k:v for k,v in pending.items() if now-last.get(k,0)>=cooldown}
if not pending:
    if queue.exists(): queue.unlink()
    print('none')
else:
    write_atomic(queue,pending)
    when=lambda t:datetime.datetime.fromtimestamp(t,tz)
    if asleep(when(now)):
        print('deferred')
    else:
        lines=['【大肥鱼服务巡检】']
        for key,(t,msg) in pending.items():
            prefix='当前异常' if key in active else '此前异常，当前未再检测到'
            lines.append(f"{when(t):%m-%d %H:%M} {prefix} · {msg}")
        if send('\n'.join(lines)):
            with state.open('a') as f:
                for key in pending: f.write(f"{key} {now}\n")
            queue.unlink()
            print('sent')
        else:
            print('unconfirmed')
PY
) || notify_result=queue-error
status=ok
case "$notify_result" in
  queue-error|unconfirmed) status=warning ;;
  deferred) status=deferred ;;
esac
if [ "${#events[@]}" -gt 0 ]; then status=degraded; fi
echo "$(date '+%F %T') guard $status mem=${AVAIL}MB disk=${FREE}MB gw=$GW llm=$LLM asr=$ASR notify=$notify_result"
case "$status" in warning|degraded) exit 1 ;; esac
