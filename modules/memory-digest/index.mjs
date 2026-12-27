// 记忆整理：每天夜里从当天日记里提炼新记忆，去重后原子入库
// v1.0.1：
//  - 统一改用本地日历日期（与 world 日记一致），避免 UTC 跨日偏移；
//  - 默认关闭周日自动覆写 world/self.md（由 world 每晚统一维护 self.md，避免竞写冲突）；
//  - 优先通过 memory.add(...) 入库，同步更新 memories.json 的 rev 与检索缓存，并触发 orchestrator 补齐字段。

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

const DSH = process.env.DSH_HOME || '/root/.dsh'
const PD = join(DSH, 'plugins-data/aurabot')
const MEM = join(PD, 'memories.json')
const WORLD = join(PD, 'modules-data/world')
const DIARY = join(WORLD, 'diary')
const SELF = join(WORLD, 'self.md')
const DATA = join(PD, 'modules-data/memory-digest')
const STATE = join(DATA, 'state.json')

const pad = (n) => String(n).padStart(2, '0')
export function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function readJson(p, d) { try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return d } }
function writeJson(p, o) {
  try {
    mkdirSync(DATA, { recursive: true })
    const t = p + '.tmp'
    writeFileSync(t, JSON.stringify(o, null, 2), { encoding: 'utf8', mode: 0o640 })
    renameSync(t, p)
  } catch {}
}
function qwenKey() {
  try { const t = readFileSync(join(DSH, '.credentials.yaml'), 'utf8'); const m = t.match(/QWEN_TOKEN_PLAN_CN_API_KEY:\s*(\S+)/); return m ? m[1] : '' } catch { return '' }
}
function norm(s) { return String(s || '').replace(/[\s，。！？、,.!?;；:："'“”（）()]/g, '').slice(0, 24) }

function memList(raw) {
  if (Array.isArray(raw)) return { arr: raw, save: (a) => a }
  const arr = raw.items || raw.memories || []
  return { arr, save: (a) => ({ ...raw, rev: (Number(raw.rev) || 0) + 1, items: a }) }
}

function bigrams(s) {
  const out = new Set()
  const clean = String(s || '').toLowerCase().replace(/[\s，。！？、,.!?;；:："'“”（）()]/g, '')
  for (let i = 0; i < clean.length - 1; i++) out.add(clean.slice(i, i + 2))
  return out
}

function topLocalNearest(candidateText, activeItems, k = 3) {
  const q = bigrams(candidateText)
  if (!q.size) return []
  const scored = []
  for (const m of activeItems) {
    if (!m || m.invalidAt || !m.text) continue
    const t = bigrams(m.text)
    if (!t.size) continue
    let inter = 0
    for (const bg of q) if (t.has(bg)) inter++
    const sim = inter / (q.size + t.size - inter)
    if (sim >= 0.18) scored.push({ m, sim })
  }
  scored.sort((a, b) => b.sim - a.sim)
  return scored.slice(0, k).map((x) => x.m)
}

export default {
  id: 'memory-digest',
  name: '记忆整理',
  version: '1.0.3',
  api: 1,
  description: '每天夜里从日记里提炼新记忆（默认归主人 scope=owner + 批量写入冲突消解 + 失败降级 ADD），不再与 world 竞写 self.md',
  defaults: { enabled: true, digestHour: 23, digestMinute: 20, weeklyDay: 0, weeklyHour: 23, allowWeeklySelf: false, maxPerDay: 4 },
  setup(api) {
    const isLocal = (req) => {
      const raw = String(req?.socket?.remoteAddress || '')
      const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw
      return !ip || ['127.0.0.1', '::1'].includes(ip)
    }
    async function ask(prompt, maxTokens = 900) {
      const key = qwenKey()
      if (!key) return ''
      const r = await fetch('http://127.0.0.1:5055/compatible-mode/v1/chat/completions', {
        method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'qwen3.5-flash', enable_thinking: false, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
        signal: AbortSignal.timeout(90000),
      })
      const j = await r.json()
      return String(j.choices?.[0]?.message?.content || '').trim()
    }

    function todayDiary(day) {
      const f = join(DIARY, day + '.md')
      try { return readFileSync(f, 'utf8') } catch { return null }
    }

    async function digest(day, opts = {}) {
      const d = opts.diaryText ?? todayDiary(day)
      if (!d) return { ok: false, message: '今天还没写日记' }
      const raw = readJson(MEM, { items: [] })
      const { arr, save } = memList(raw)
      const existing = new Set(arr.map((x) => norm(x.text || x.content)))
      const maxPerDay = Math.max(1, Math.min(8, Number(api.settings().maxPerDay) || 4))
      const prompt = [
        `从下面这篇日记里提炼今天值得长期记住的事，最多 ${maxPerDay} 条。`,
        '只输出 JSON 数组，每项 {"type":"fact|event|preference","text":"不超过40字，第一人称"}。',
        '只要具体的事、决定、约定、喜好；不要心情描述，不要重复常识。',
        '', String(d).slice(0, 2500),
      ].join('\n')
      const out = typeof opts.askFn === 'function' ? await opts.askFn(prompt) : await ask(prompt)
      let items = []
      try { items = JSON.parse(String(out || '').replace(/```json|```/g, '').trim()) } catch { items = [] }
      if (!Array.isArray(items) || !items.length) return { ok: false, message: '没提炼出东西' }

      const mem = api.use?.('memory')
      const ownerQQ = String(api.config?.()?.ownerQQ || '')
      const ownerChatId = ownerQQ ? `private:${ownerQQ}` : ''
      const activeList = (typeof mem?.list === 'function' ? mem.list('') : arr).filter((m) => m && !m.invalidAt && m.text)

      // 筛选通过基本长度和前缀去重的候选，准备批量做 Mem0 式写前冲突消解
      const candidates = []
      for (const it of items.slice(0, maxPerDay)) {
        const text = String(it.text || '').trim()
        if (text.length < 6) continue
        const k = norm(text)
        if (existing.has(k)) continue
        existing.add(k)
        const type = ['fact', 'event', 'preference'].includes(it.type) ? it.type : 'event'
        const nearest = topLocalNearest(text, activeList, 3)
        candidates.push({ idx: candidates.length, type, text, nearest })
      }
      if (!candidates.length) return { ok: true, added: 0, total: mem?.list?.('')?.length ?? arr.length }

      // 若有局部近邻旧记忆，做一次批量冲突判定（超时/JSON失败时安全降级为低置信 ADD，不静默丢弃）
      const decisions = new Map()
      const withNeighbors = candidates.filter((c) => c.nearest.length > 0)
      const askConflict = typeof opts.conflictAskFn === 'function' ? opts.conflictAskFn : (typeof opts.askFn === 'function' ? null : ask)
      if (withNeighbors.length && askConflict) {
        const conflictPrompt = [
          '下面是要新增的日记提炼记忆，以及库里最相近的旧记忆。请为每条判断动作，只输出 JSON 数组：',
          '[{"idx":0,"action":"ADD|UPDATE|INVALIDATE|NOOP","targetId":"旧记忆id(UPDATE/INVALIDATE必填)","text":"合并或修正后的句子(<=60字)"}]',
          '规则：完全重复选 NOOP；补充合并选 UPDATE；旧事实过时被推翻选 INVALIDATE；确实是新事选 ADD。',
          JSON.stringify(withNeighbors.map((c) => ({
            idx: c.idx,
            candidate: c.text,
            nearest: c.nearest.map((m) => ({ id: m.id, text: m.text })),
          }))),
        ].join('\n')
        try {
          const cout = await askConflict(conflictPrompt, 700)
          const cm = String(cout || '').replace(/```json|```/g, '').trim().match(/\[[\s\S]*\]/)
          const carr = JSON.parse(cm ? cm[0] : '[]')
          if (Array.isArray(carr)) {
            for (const d of carr) {
              if (d && Number.isInteger(d.idx)) decisions.set(d.idx, d)
            }
          }
        } catch {
          // 降级标记：模型超时或解析失败，后面按低置信待复核 ADD 落库
          for (const c of withNeighbors) decisions.set(c.idx, { idx: c.idx, action: 'ADD', degraded: true })
        }
      }

      let added = 0
      let updatedCount = 0
      let invalidatedCount = 0
      for (const c of candidates) {
        const dec = decisions.get(c.idx)
        const act = String(dec?.action || 'ADD').toUpperCase()
        if (act === 'NOOP') continue

        const now = Date.now()
        const finalText = String(dec?.text || c.text).trim().slice(0, 200) || c.text
        const importance = dec?.degraded ? 0.45 : (c.type === 'preference' ? 0.6 : 0.55)
        const tags = dec?.degraded ? ['提炼', day, '待复核'] : ['提炼', day]
        const targetId = String(dec?.targetId || '').trim()

        if (act === 'UPDATE' && targetId && typeof mem?.update === 'function') {
          const ur = mem.update(targetId, { text: finalText, importance: Math.max(0.55, importance) })
          if (ur?.ok) { updatedCount++; continue }
        }
        if (act === 'INVALIDATE' && targetId) {
          const targetObj = activeList.find((x) => String(x.id) === targetId)
          if (targetObj && typeof mem?.update === 'function') {
            mem.update(targetId, { invalidAt: now, invalidatedBy: 'digest:' + day })
            invalidatedCount++
          } else {
            const rawTarget = arr.find((x) => String(x.id) === targetId)
            if (rawTarget) { rawTarget.invalidAt = now; rawTarget.invalidatedBy = 'digest:' + day; invalidatedCount++ }
          }
        }

        if (mem && typeof mem.add === 'function') {
          const r = mem.add({
            text: finalText,
            about: '',
            aboutName: '',
            tags,
            importance,
            source: 'digest:' + day,
            chatId: ownerChatId,
          })
          if (r && r.ok) added++
        } else {
          arr.push({
            id: 'digest-' + now + '-' + added,
            type: c.type,
            text: finalText,
            about: '',
            aboutName: '',
            tags,
            importance,
            source: 'digest:' + day,
            chatId: ownerChatId,
            at: now,
            hits: 0,
            hitDays: 0,
            lastHit: now,
            confidence: dec?.degraded ? 0.5 : 0.8,
            scope: 'owner',
            protected: false,
            createdAt: now,
            updatedAt: now,
          })
          added++
        }
      }

      if (added || updatedCount || invalidatedCount) {
        if (!mem || typeof mem.add !== 'function') writeJson(MEM, save(arr))
        else { try { api.use?.('memory-orchestrator')?.backfill?.() } catch {} }
      }
      return { ok: true, added, updated: updatedCount, invalidated: invalidatedCount, total: mem?.list?.('')?.length ?? arr.length }
    }

    async function weekly() {
      const files = []
      for (let i = 1; i <= 7; i++) {
        const d = dayKey(new Date(Date.now() - i * 86400000))
        try { files.push(readFileSync(join(DIARY, d + '.md'), 'utf8')) } catch {}
      }
      if (!files.length) return { ok: false, message: '这周没日记' }
      const cur = existsSync(SELF) ? readFileSync(SELF, 'utf8') : ''
      const out = await ask([
        '这是「大肥鱼」这一周的日记和现在的自我认知。',
        '写一段新的自我认知（第一人称，200-320 字），保留原来稳定的人格底色，把这一周真实发生的变化融进去。',
        '不要罗列日程，不要写"作为AI"。只输出正文。',
        '', '现在的自我认知：', cur.slice(0, 1200), '', '这一周：', files.join('\n---\n').slice(0, 4000),
      ].join('\n'), 1200)
      if (!out) return { ok: false, message: '没写出来' }
      try {
        mkdirSync(join(WORLD, 'self-versions'), { recursive: true })
        if (cur) writeFileSync(join(WORLD, 'self-versions', dayKey() + '-' + Date.now() + '.md'), cur)
      } catch {}
      writeFileSync(SELF, out)
      return { ok: true, chars: out.length }
    }

    api.every(30 * 60000, async () => {
      try {
        if (api.settings().enabled === false) return
        const now = new Date()
        const day = dayKey(now)
        const st = readJson(STATE, {})
        const dm = Number(api.settings().digestMinute ?? 20)
        if (now.getHours() === Number(api.settings().digestHour ?? 23) && now.getMinutes() >= dm && st.digestDay !== day) {
          const r = await digest(day)
          if (r.ok) { st.digestDay = day; st.lastAdded = r.added; writeJson(STATE, st); api.log.info?.(`记忆整理：新增 ${r.added} 条`) }
        }
        if (api.settings().allowWeeklySelf && now.getDay() === Number(api.settings().weeklyDay ?? 0) && now.getHours() === Number(api.settings().weeklyHour ?? 23) && st.weekDone !== day) {
          const r = await weekly()
          if (r.ok) { st.weekDone = day; writeJson(STATE, st); api.log.info?.('自我认知已按周更新') }
        }
      } catch (e) { api.log.warn?.('记忆整理失败：' + (e && e.message)) }
    }, '记忆整理')

    api.route('/digest', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403, message: '只允许本机调用' }
      let day = dayKey()
      try { const q = api.core.http.query(req); if (q && q.day) day = String(q.day) } catch {}
      return digest(day)
    })
    api.route('/weekly', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403, message: '只允许本机调用' }
      return weekly()
    })
    api.route('/state', async () => ({ ok: true, state: readJson(STATE, {}), today: dayKey() }))
    api.log.info?.('记忆整理 v1.0.2 已挂上（本地日期 + memory.add 同步入库 + 触发路由仅限本机）')
    return { digest, dayKey }
  },
}
