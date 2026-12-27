#!/usr/bin/env python3
"""Idempotently apply the Aurabot QQ owner private-chat bridge to dsh-fishbowl-town."""
import os
import pathlib
import re
import shutil
import subprocess
import sys

BASE = pathlib.Path(os.path.realpath("/var/lib/dsh/profiles/web/node_modules/dsh-fishbowl-town"))
CL_PATH = BASE / "lib" / "chat-link.js"
IDX_PATH = BASE / "lib" / "index.js"


def atomic_write(path: pathlib.Path, content: str) -> None:
    st = path.stat()
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(content, encoding="utf-8")
    os.chown(tmp, st.st_uid, st.st_gid)
    os.chmod(tmp, st.st_mode & 0o777)
    os.replace(tmp, path)


def patch_chat_link(src: str) -> tuple[str, bool]:
    changed = False
    out = src
    if "k === 'aurabot'" not in out:
        pat = "return k === 'qq' || k === 'plugin'"
        if pat in out:
            out = out.replace(pat, "return k === 'aurabot' || k === 'qq' || k === 'plugin'", 1)
            changed = True
        else:
            print("WARN: forwardedChat anchor missing in chat-link.js", file=sys.stderr)

    if "extraAlsoSids" not in out:
        old_sig = "export function createChatLink({ state, saveState = () => {}, config, isTownSession = () => false, now = () => Date.now() }) {"
        new_sig = "export function createChatLink({ state, saveState = () => {}, config, isTownSession = () => false, extraAlsoSids = () => [], now = () => Date.now() }) {"
        old_also = "const alsoSids = () => (Array.isArray(config.alsoSessionIds) ? config.alsoSessionIds : []).map(String).filter(Boolean).slice(0, MAX_ALSO)"
        new_also = (
            old_also
            + "\n  const dynAlsoSids = () => { try { const v = typeof extraAlsoSids === 'function' ? extraAlsoSids() : []; return (Array.isArray(v) ? v : []).map(String).filter(Boolean) } catch { return [] } }"
            + "\n  const allAlsoSids = () => [...new Set([...alsoSids(), ...dynAlsoSids()])]"
        )
        old_bound = "alsoSids().includes(String(sid))"
        new_bound = "allAlsoSids().includes(String(sid))"
        old_life = "...alsoSids()].filter(Boolean)"
        new_life = "...allAlsoSids()].filter(Boolean)"
        if all(x in out for x in (old_sig, old_also, old_bound, old_life)):
            out = out.replace(old_sig, new_sig, 1)
            out = out.replace(old_also, new_also, 1)
            out = out.replace(old_bound, new_bound, 1)
            out = out.replace(old_life, new_life, 1)
            changed = True
        else:
            print("WARN: createChatLink anchors missing in chat-link.js", file=sys.stderr)
    return out, changed


def patch_index(src: str) -> tuple[str, bool]:
    changed = False
    out = src
    if "aurabotOwnerPrivateSids" not in out:
        anchor_top = "export const name = 'fishbowl-town'"
        helper = """let _aurabotCache = { at: 0, sids: [] }
function aurabotOwnerPrivateSids() {
  const t = Date.now()
  if (t - _aurabotCache.at < 5000) return _aurabotCache.sids
  try {
    const base = join(process.env.DSH_HOME || '/var/lib/dsh', 'plugins-data', 'aurabot')
    const cfg = JSON.parse(readFileSync(join(base, 'config.json'), 'utf8'))
    const ownerQQ = String(cfg?.ownerQQ || '').trim()
    if (!ownerQQ) { _aurabotCache = { at: t, sids: [] }; return [] }
    const sess = JSON.parse(readFileSync(join(base, 'sessions.json'), 'utf8'))
    const entry = sess?.chats?.['private:' + ownerQQ]
    const sid = typeof entry === 'string' ? entry : entry?.sessionId
    _aurabotCache = { at: t, sids: sid ? [String(sid)] : [] }
  } catch {
    _aurabotCache = { at: t, sids: [] }
  }
  return _aurabotCache.sids
}

export const name = 'fishbowl-town'"""
        anchor_call = "const chatLink = createChatLink({ state, saveState, config, isTownSession: anyTownSession })"
        new_call = "const chatLink = createChatLink({ state, saveState, config, isTownSession: anyTownSession, extraAlsoSids: () => (id === '1' || entriesNow().length <= 1 ? aurabotOwnerPrivateSids().filter((sid) => !anyTownSession(sid)) : []) })"
        if anchor_top in out and anchor_call in out:
            out = out.replace(anchor_top, helper, 1)
            out = out.replace(anchor_call, new_call, 1)
            changed = True
        else:
            print("WARN: index.js anchors missing for aurabotOwnerPrivateSids", file=sys.stderr)
    return out, changed


def main() -> int:
    if not CL_PATH.exists() or not IDX_PATH.exists():
        print(f"MISSING fishbowl-town files under {BASE}", file=sys.stderr)
        return 1

    orig_cl = CL_PATH.read_text("utf-8")
    orig_idx = IDX_PATH.read_text("utf-8")
    new_cl, ch_cl = patch_chat_link(orig_cl)
    new_idx, ch_idx = patch_index(orig_idx)

    if ch_cl:
        atomic_write(CL_PATH, new_cl)
    if ch_idx:
        atomic_write(IDX_PATH, new_idx)

    for p in (CL_PATH, IDX_PATH):
        r = subprocess.run(["node", "--check", str(p)], capture_output=True, text=True)
        if r.returncode != 0:
            print(f"SYNTAX ERROR in {p}: {r.stderr}", file=sys.stderr)
            atomic_write(CL_PATH, orig_cl)
            atomic_write(IDX_PATH, orig_idx)
            return 1

    subprocess.run([sys.executable, str(pathlib.Path(__file__).with_name("sync-life-town.py"))], check=True)
    print(f"PATCH_OK base={BASE} changed=(chat_link:{ch_cl}, index:{ch_idx})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
