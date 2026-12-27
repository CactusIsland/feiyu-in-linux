// 鱼缸岛动态只在清醒时段合并播报。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const DSH = process.env.DSH_HOME || '/var/lib/dsh'
const TOWN_STATE = join(DSH, 'fishbowl-town', 'state.json')
const DATA_DIR = join(DSH, 'plugins-data', 'aurabot', 'modules-data', 'town-notify')
const STATE_FILE = join(DATA_DIR, 'state.json')
const MINUTE = 60_000

const URGENT_TAGS = new Set(['heart', 'crime', 'game', 'media', 'visit'])
const DIARY_TAGS = new Set(['visit', 'did', 'social', 'media', 'game', 'heart', 'moment', 'tie', 'thing', 'crime'])
const IDLE_NOTE_RE = /^(?:歇着|睡一觉|先不动|接着睡|上午先在家缓着)/

const todayKey = (ms = Date.now()) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function cleanText(raw) {
  return String(raw || '')
    .replace(/\ue000/g, '我')
    .replace(/小镇鱼/g, '我')
    .replace(/\s+/g, ' ')
    .trim()
}

function readJsonSafe(file, fallback) {
  try {
    if (!existsSync(file)) return fallback
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function saveState(st) {
  mkdirSync(dirname(STATE_FILE), { recursive: true })
  const tmp = STATE_FILE + '.tmp'
  writeFileSync(tmp, JSON.stringify(st, null, 2), 'utf8')
  renameSync(tmp, STATE_FILE)
}

function cleanReply(raw) {
  let s = String(raw ?? '')
  const cut = /(^|\n)\s*(?:(?:#+\s*|[*_]{1,2})?[【\[]?\s*内部备忘\s*[】\]]?)/.exec(s)
  if (cut) s = s.slice(0, cut.index)
  s = s.replace(/^[「“"'']+/, '').replace(/[」”"'']+$/, '').trim()
  if (!s || s.replace(/\s/g, '').startsWith('[沉默]')) return ''
  return s
}

export function collectNewItems(townState, sinceTs = 0, { maxItems = 5 } = {}) {
  if (!townState || typeof townState !== 'object') return []
  const items = []
  const seen = new Set()

  const pushItem = (ts, text, urgent, kind) => {
    const t = cleanText(text)
    if (!t || t.length < 4) return
    const key = t.replace(/[，。！？、；：\s]/g, '').slice(0, 28)
    if (seen.has(key)) return
    seen.add(key)
    items.push({ ts: Number(ts) || 0, text: t.slice(0, 140), urgent: Boolean(urgent), kind })
  }

  for (const e of (Array.isArray(townState.diary) ? townState.diary : [])) {
    if (!e || Number(e.ts) <= sinceTs) continue
    if (e.tag && !DIARY_TAGS.has(e.tag)) continue
    const txt = e.quote?.line ? `${e.text}（${e.quote.name || '对方'}说：「${e.quote.line}」）` : e.text
    const urgent = Boolean(e.notable) || URGENT_TAGS.has(String(e.tag || ''))
    pushItem(e.ts, txt, urgent, `diary:${e.tag || 'event'}`)
  }

  for (const j of (Array.isArray(townState.journal) ? townState.journal : [])) {
    if (!j || Number(j.ts) <= sinceTs) continue
    const ev = String(j.ev || '')
    if (ev === 'town_notice') continue
    if (j.kind === 'decision') {
      const act = String(j.action || '')
      const note = cleanText(j.note || j.say || j.activity || j.place || '')
      if (act === 'none' && (!note || IDLE_NOTE_RE.test(note))) continue
      if (note) pushItem(j.ts, `在小镇决定：${note}`, act !== 'none', `decision:${act || 'plan'}`)
      continue
    }
    if (j.kind === 'event' && (ev === 'chat_decide' || ev === 'outside_receipt' || ev === 'social' || ev === 'held' || ev === 'jingyu')) {
      const txt = cleanText(j.text || '')
      if (!txt || /MAKE_NO_DO/.test(txt)) continue
      pushItem(j.ts, txt, ev === 'social' || ev === 'held', `journal:${ev}`)
    }
  }

  items.sort((a, b) => a.ts - b.ts)
  return items.slice(-maxItems)
}

export default {
  id: 'town-notify',
  name: '鱼缸岛动态播报',
  version: '1.0.0',
  api: 1,
  tab: 'general',
  description: '睡眠期间暂存动态，醒来后优先合并重要事项，获得 QQ 回执后更新进度。',
  defaults: { enabled: true, minIntervalMinutes: 15, notableMinMinutes: 3, maxPerDay: 24, pollSeconds: 60 },
  settings: [
    { key: 'enabled', label: '启用清醒时段鱼缸岛播报', type: 'boolean' },
    { key: 'minIntervalMinutes', label: '普通动态最短间隔（分钟）', type: 'number', min: 1, max: 240 },
    { key: 'notableMinMinutes', label: '重要/互动事件最短间隔（分钟）', type: 'number', min: 1, max: 60 },
    { key: 'maxPerDay', label: '每天最多主动分享次数', type: 'number', min: 1, max: 100 },
  ],
  setup(api) {
    const { hub } = api.core
    let busy = false
    let retryAfter = 0

    function loadState() {
      const hasFile = existsSync(STATE_FILE)
      const st = readJsonSafe(STATE_FILE, {})
      const day = todayKey()
      if (!hasFile) {
        const init = { lastTs: Date.now(), lastSentAt: 0, day, sentToday: 0, recent: [] }
        saveState(init)
        return init
      }
      return {
        lastTs: Number(st.lastTs) || Date.now(),
        lastSentAt: Number(st.lastSentAt) || 0,
        day,
        sentToday: st.day === day ? (Number(st.sentToday) || 0) : 0,
        recent: Array.isArray(st.recent) ? st.recent.slice(-10) : [],
      }
    }

    async function composeAndSend(items, { send = true, lease, total = items.length, urgentCount = 0 } = {}) {
      const cfg = api.config()
      const ownerQQ = String(cfg.ownerQQ || '').trim()
      const ready = () => !hub.isProactiveQuiet() && (!send || (ownerQQ && lease?.allowed() && api.settings().enabled !== false))
      if (!ready()) return { ok: false, sent: false, reason: 'quiet' }
      const list = items.map((x) => '- ' + (x.urgent ? '重要 · ' : '') + x.text).join('\n')
      const prompt = [
        '【鱼缸岛近况分享】按当前 QQ 人格说一句，刚睡醒时也不用补发每一条旧动态。',
        '这段时间有 ' + total + ' 条候选，含 ' + urgentCount + ' 条重要动态。以下是重点素材：\n' + list,
        '只挑最想说的事情合成一条 25 到 100 字的 QQ 消息。重视互动和重要消息，以第一人称说，避免把先前发生的事说成刚刚发生。',
        '不写列表、引号、心理旁白或系统提示。不要带语音、图片、表情包与分条标记。全是无意义的空转才只回 [沉默]。',
      ].join('\n\n')
      const raw = await hub.runSystemTurn('town-notify', '鱼缸岛动态分享', prompt, { timeoutMs: 90000, noTools: true })
      const text = cleanReply(raw).replace(/\|{3,}/g, ' ').replace(/\s*\n+\s*/g, ' ').trim()
      if (!text) return { ok: true, silent: true, text: '', sent: false }
      if (!send) return { ok: true, text, sent: false }
      if (!ready()) return { ok: false, sent: false, reason: 'quiet' }
      const r = await hub.deliver('private:' + ownerQQ, text, {
        own: true, proactive: lease, plain: true,
        userText: '【系统提醒，不是主人说的话】（鱼缸岛动态分享）',
      })
      const sent = r?.status === 'sent' && r.sent > 0
      return { ok: sent, silent: false, text: r?.deliveredText || '', sent, reason: r?.status || 'failed' }
    }

    async function tick() {
      if (busy || hub.isProactiveQuiet() || Date.now() < retryAfter) return
      const s = api.settings()
      if (s.enabled === false) return
      const cfg = api.config()
      if (!cfg.enabled || cfg.dryRun || !cfg.ownerQQ) return
      const ownerChatId = 'private:' + String(cfg.ownerQQ)
      try { if (api.core.mutes?.muted?.(ownerChatId)) return } catch {}

      busy = true
      let lease, acknowledged = false
      try {
        const st = loadState()
        const maxPerDay = Math.max(1, Number(s.maxPerDay) || 24)
        if (st.sentToday >= maxPerDay) return

        const town = readJsonSafe(TOWN_STATE, null)
        if (!town) return
        const all = collectNewItems(town, st.lastTs, { maxItems: Infinity })
        // 合并整段积压。优先保留互动，再按发生时间取最近素材，避免旧的紧急事件被普通事件挤掉。
        const items = [...all].sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.ts - a.ts)
          .slice(0, 12).sort((a, b) => a.ts - b.ts)
        if (!items.length) return

        const now = Date.now()
        // 最近十五分钟内主人刚发过消息，暂不打扰。
        if (now - (Number(hub.lastOwnerChatAt) || 0) < 15 * MINUTE) return

        const hasUrgent = items.some((x) => x.urgent)
        const minGap = (hasUrgent ? Math.max(1, Number(s.notableMinMinutes) || 3) : Math.max(1, Number(s.minIntervalMinutes) || 15)) * MINUTE
        if (st.lastSentAt && now - st.lastSentAt < minGap) return

        lease = hub.tryStartProactive('town-notify')
        if (!lease) return
        const maxTs = all[all.length - 1].ts
        const r = await composeAndSend(items, { send: true, lease, total: all.length, urgentCount: all.filter(x => x.urgent).length })
        if (!r.sent) {
          // 沉默和故障都不越过游标。限制空转，防止每分钟重复调用模型。
          retryAfter = Date.now() + (r.silent ? 45 : 15) * MINUTE
          api.log.info?.('鱼缸岛本轮未发出，保留进度：' + (r.reason || 'silent'))
          return
        }
        acknowledged = true
        st.lastTs = maxTs
        st.lastSentAt = Date.now()
        st.sentToday += 1
        st.recent = [...st.recent, { at: st.lastSentAt, items: items.map(x => x.text), total: all.length, text: r.text }].slice(-10)
        saveState(st)
        api.log.info?.('鱼缸岛动态已主动告诉主人，合并候选 ' + all.length + ' 条')
      } catch (e) {
        retryAfter = Date.now() + 15 * MINUTE
        api.log.warn?.('鱼缸岛动态播报出错：' + (e?.message || e))
      } finally {
        lease?.release(acknowledged)
        busy = false
      }
    }

    api.every(60_000, () => tick(), '鱼缸岛动态播报')

    api.route('/state', async () => ({ ok: true, ...loadState(), settings: api.settings() }))
    api.route('/preview', async (req) => {
      const b = await api.core.http.body(req).catch(() => ({}))
      const send = Boolean(b && b.send === true)
      const town = readJsonSafe(TOWN_STATE, null)
      if (!town) return { ok: false, message: '读不到鱼缸小镇 state.json' }
      const since = Date.now() - 24 * 3600_000
      const items = collectNewItems(town, since, { maxItems: 3 })
      if (!items.length) return { ok: true, items: [], message: '最近 24 小时暂无可分享的鱼缸岛动态' }
      const lease = send ? hub.tryStartProactive('town-preview', { manual: true }) : null
      if (send && !lease) return { ok: false, sent: false, message: '睡眠或忙碌中' }
      let res
      try {
        res = await composeAndSend(items, { send, lease })
        return { items, ...res }
      } finally { lease?.release(res?.sent) }
    })

    api.log.info?.('鱼缸岛动态播报已挂上（睡眠期间不生成、不投递）')
  },
}
