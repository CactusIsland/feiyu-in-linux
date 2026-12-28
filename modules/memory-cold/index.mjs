// 冷记忆库 —— 用户模块（Aurabot 扩展接口 v1）
//
// v1.0.1：
//  - 修复 charVector 单字污染与无阈值 cosine 导致任意查询（如“火星飞船”）都能命中的噪声问题；
//  - parseCues 剥离“你记得/以前/那个/什么”等回忆虚词，且向量只用 >=2 字二元组/英文词；
//  - searchStructured 要求至少命中实质词条或明确时空线索，避免误召回无关记录。

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DAY = 86400_000

function whenText(at) {
  const t = Number(at)
  if (!Number.isFinite(t) || t <= 0) return ''
  const d = new Date(t)
  const now = new Date()
  const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  if (d.getFullYear() === now.getFullYear()) return md
  return `${d.getFullYear()}-${md}`
}

const CUE_FILLERS = /(请问|你还记得|你记不记得|还记不记得|记不记得|还记得|你记得|记得吗|记着吗|记着|去年|今年|前年|以前|之前|上次|那次|那天|那年|小时候|第一次|你说过|我说过|我们说过|提过吗|问过吗|聊过|约好|答应过|旧事|往事|当年|老早|很早以前|好久以前|上个月|前阵子|是不是|有没有|叫什么|是什么|在哪儿|在哪里|怎么说|什么的|那个|这个|那件事|那个事|什么)/g

function cleanTopic(text) {
  return String(text || '')
    .replace(CUE_FILLERS, ' ')
    .replace(/[吗呢啊呀吧嘛哇了的么我你他她它？?！!，,。.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function termsOf(text) {
  const out = new Set()
  const s = String(text || '').toLowerCase().trim()
  if (!s) return []
  for (const m of s.matchAll(/[a-z0-9_]{2,}|[\u4e00-\u9fff]+/g)) {
    const w = m[0]
    if (/^[a-z0-9_]+$/.test(w)) { out.add(w); continue }
    if (w.length === 1) continue // 单字不作独立检索词，避免全库噪声
    for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2))
  }
  return [...out]
}

const PLACES = [
  '北京', '上海', '广州', '深圳', '杭州', '西安', '成都', '重庆', '南京', '武汉', '苏州', '长沙',
  '郑州', '天津', '青岛', '大连', '厦门', '昆明', '合肥', '宁波', '无锡', '佛山', '东莞', '沈阳',
  '哈尔滨', '长春', '石家庄', '太原', '南昌', '福州', '南宁', '贵阳', '兰州', '乌鲁木齐', '拉萨',
  '银川', '西宁', '呼和浩特', '海口', '三亚', '香港', '澳门', '台北', '日本', '东京', '大阪',
]

export function parseCues(text, people = []) {
  const q = String(text || '')
  const now = new Date()
  let year = null
  if (/前年/.test(q)) year = now.getFullYear() - 2
  else if (/去年/.test(q)) year = now.getFullYear() - 1
  else if (/今年/.test(q)) year = now.getFullYear()
  else {
    const m = q.match(/(\d{4})\s*年/)
    if (m) year = Number(m[1])
  }
  let month = null
  const mm = q.match(/(\d{1,2})\s*月/)
  if (mm) month = Number(mm[1])
  const place = PLACES.find((p) => q.includes(p))
    || ((q.match(/([\u4e00-\u9fa5]{2,6})(?:市|省|区|县|镇|村|街|路|店|馆|山|河|湖|公园|车站|机场)/) || [])[1] || '')
  const person = (people || []).map((x) => String(x)).filter((x) => x && q.includes(x))[0] || ''
  const topic = cleanTopic(q)
  const terms = termsOf(topic)
  return { year, month, place: String(place), person, topic, terms }
}

function charVector(text) {
  const m = new Map()
  const s = String(text || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
  if (!s) return m
  // 只使用英文/数字整词 + 中文双字词（bigram），不再把单字放进向量
  for (const seg of s.matchAll(/[a-z0-9_]{2,}|[\u4e00-\u9fff]{2,}/g)) {
    const w = seg[0]
    if (/^[a-z0-9_]+$/.test(w)) {
      m.set(w, (m.get(w) || 0) + 1)
    } else {
      for (let i = 0; i < w.length - 1; i++) {
        const bg = w.slice(i, i + 2)
        m.set(bg, (m.get(bg) || 0) + 1)
      }
    }
  }
  return m
}

function cosine(a, b) {
  if (!a.size || !b.size) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (const v of a.values()) na += v * v
  for (const v of b.values()) nb += v * v
  for (const [k, v] of a) if (b.has(k)) dot += v * b.get(k)
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1)
}

/** @type {import('../aurabot').AurabotModule} */
export default {
  id: 'memory-cold',
  name: '冷记忆库',
  version: '1.1.0',
  api: 1,
  description: '淡出热记忆的事先冷存一份（含 14 天 event 下沉），统一共享 retention，供 memory_search 与 cue-recall 检索',

  defaults: {
    enabled: true,
    scanMinutes: 10,
    coldBelow: 0.18,
    eventColdBelow: 0.55,
    coldAfterDays: 30,
    eventColdAfterDays: 14,
    sources: 'auto,tool,event,digest',
    maxMovesPerRun: 5,
    maxSearchResults: 5,
    warnRows: 5000,
    warnBytesMB: 20,
  },

  settings: [
    { key: 'enabled', label: '开启冷记忆库', type: 'switch' },
    { key: 'scanMinutes', label: '每隔几分钟对账', type: 'number', min: 5, max: 120, step: 5 },
    { key: 'coldBelow', label: '清晰度低于多少移入冷库', type: 'number', min: 0.05, max: 0.5, step: 0.01 },
    { key: 'coldAfterDays', label: '至少放多少天才移入冷库', type: 'number', min: 1, max: 180, step: 1 },
    { key: 'sources', label: '哪些来源参与冷存（逗号分隔）', type: 'text', hint: 'auto=每天整理出来的，tool=她自己记的；panel/import 默认不动' },
    { key: 'maxMovesPerRun', label: '每轮最多移几条', type: 'number', min: 1, max: 30, step: 1 },
    { key: 'maxSearchResults', label: '冷库一次最多返回几条', type: 'number', min: 1, max: 15, step: 1 },
    { key: 'warnRows', label: '冷库超过多少条告警', type: 'number', min: 500, max: 100000, step: 500 },
    { key: 'warnBytesMB', label: '冷库超过多少 MB 告警', type: 'number', min: 1, max: 200, step: 1 },
  ],

  setup(api) {
    const dir = api.dataDir()
    mkdirSync(dir, { recursive: true })
    const stateFile = () => join(dir, 'cold-state.json')
    const coldFile = () => join(dir, 'cold-memories.jsonl')

    let state = { version: 1, items: {}, archived: {}, lastScan: 0 }
    try { state = { ...state, ...(JSON.parse(readFileSync(stateFile(), 'utf8')) || {}) } } catch (error) {}
    state.items = state.items || {}
    state.archived = state.archived || {}

    const save = () => {
      try { writeFileSync(stateFile(), JSON.stringify(state)) } catch (error) { api.log.warn('冷记忆状态写入失败：' + error.message) }
    }

    const memory = () => api.use('memory')
    const protectedByMap = (id) => {
      const mm = api.use('memory-map')
      if (!mm || typeof mm.isProtected !== 'function') return true
      try { return Boolean(mm.isProtected(id)) } catch (error) { return true }
    }

    function retention(m, now) {
      const cfg = api.config().ext?.['memory-compact'] || {}
      const halfLife = Number(cfg.halfLifeDays) || 21
      const fn = api.lib?.('features/memory.js')?.computeRetention
      if (typeof fn === 'function') return fn(m, now, { halfLifeDays: halfLife, typeAware: true })
      const last = Math.max(Number(m.at) || 0, Number(m.lastHit) || 0)
      const days = Math.max(0, (now - last) / DAY)
      const isEvent = Boolean(m) && (m.type === 'event' || m.source === 'event') && !m.protected
      const strength = 1 + Math.min(isEvent ? 2 : 10, Number(m.hitDays) || 0)
      const importance = Math.max(0.05, Math.min(1, Number(m.importance) || 0.5))
      const tau = halfLife * strength * (0.5 + importance)
      return Math.exp(-days / tau)
    }

    const sourceKey = (src) => {
      const s = String(src || '')
      return s.startsWith('digest:') ? 'digest' : s
    }

    function snapshot(m) {
      return {
        id: m.id,
        text: String(m.text || ''),
        about: String(m.about || ''),
        aboutName: String(m.aboutName || ''),
        tags: (m.tags || []).slice(0, 6),
        importance: Number(m.importance) || 0.5,
        source: String(m.source || ''),
        protected: m.protected === true,
        scope: String(m.scope || ''),
        eventAt: Number(m.eventAt) || 0,
        chatId: String(m.chatId || ''),
        at: Number(m.at) || 0,
        lastHit: Number(m.lastHit) || 0,
        hitDays: Number(m.hitDays) || 0,
        history: (m.history || []).slice(-3),
      }
    }

    function stageOf(m, now) {
      const age = now - (Number(m.at) || 0)
      if ((m.tags || []).includes('压缩')) return 'summary'
      if (age > 30 * DAY) return 'cold'
      return 'detail'
    }

    function archiveMemory(m, reason = 'manual') {
      if (!m || !m.id) return false
      const id = String(m.id)
      if (state.archived[id]) return false
      const now = Date.now()
      const item = snapshot(m)
      const row = {
        v: 1,
        id,
        reason: String(reason),
        at: now,
        stage: reason === 'cold' ? 'cold' : stageOf(m, now),
        retention: Number(retention(m, now).toFixed(4)),
        item,
      }
      try {
        appendFileSync(coldFile(), JSON.stringify(row) + '\n')
      } catch (error) {
        api.log.warn('写冷记忆失败：' + error.message)
        return false
      }
      state.archived[id] = now
      delete state.items[id]
      return true
    }

    function scan() {
      if (!api.settings().enabled) return { ok: false, message: '没开' }
      const store = memory()
      if (!store || typeof store.list !== 'function') return { ok: false, message: '记忆模块没在跑' }
      const items = store.list('') || []
      const live = items.filter((m) => !m.invalidAt)
      const inactive = new Set([...items.filter(m=>m.invalidAt).map(m=>String(m.id)), ...(store.retiredIds?.()||[])])
      const byId = new Map(live.map((m) => [String(m.id), m]))
      const now = Date.now()
      let removed = 0
      let moved = 0

      const trackedBefore = Object.keys(state.items).length
      const allowRemovedSweep = !(trackedBefore >= 20 && live.length < trackedBefore * 0.5)
      if (!allowRemovedSweep) {
        api.log.warn(`冷记忆对账跳过 removed 归档：热记忆数量异常骤降（tracked=${trackedBefore} -> live=${live.length}）`)
      }

      for (const m of live) state.items[String(m.id)] = snapshot(m)

      for (const [id, snap] of Object.entries(state.items)) {
        if (byId.has(id)) continue
        const src = String(snap?.source || '')
        if (allowRemovedSweep && !inactive.has(id) && !snap?.protected && !protectedByMap(id) && src !== 'panel' && src !== 'import') {
          if (!state.archived[id] && archiveMemory(snap, 'removed')) removed++
        }
        delete state.items[id]
      }

      const cfg = api.settings()
      const srcOk = new Set(String(cfg.sources || 'auto,tool,event,digest').split(',').map((s) => s.trim()).filter(Boolean))
      const coldBelow = Math.max(0.03, Math.min(0.6, Number(cfg.coldBelow) || 0.18))
      const eventColdBelow = Math.max(coldBelow, Math.min(0.85, Number(cfg.eventColdBelow) || 0.55))
      const minAge = Math.max(1, Number(cfg.coldAfterDays) || 30) * DAY
      const minEventAge = Math.max(1, Number(cfg.eventColdAfterDays) || 14) * DAY
      const maxMoves = Math.max(1, Number(cfg.maxMovesPerRun) || 5)
      const mapReady = Boolean(api.use('memory-map'))
      const candidates = !mapReady ? [] : live
        .filter((m) => !m.protected && !protectedByMap(m.id))
        .filter((m) => srcOk.has(sourceKey(m.source)))
        .filter((m) => {
          const isEvent = m.type === 'event' || m.source === 'event'
          const ageOk = now - (Number(m.at) || 0) >= (isEvent ? minEventAge : minAge)
          const rOk = retention(m, now) < (isEvent ? eventColdBelow : coldBelow)
          return ageOk && rOk
        })
        .sort((a, b) => retention(a, now) - retention(b, now))
        .slice(0, maxMoves)
      for (const m of candidates) {
        if (archiveMemory(m, 'cold')) {
          try { store.remove(m.id,{retainCold:true}) } catch (error) { api.log.warn('移入冷库时删热记忆失败：' + error.message) }
          moved++
        }
      }

      state.lastScan = now
      save()
      const st = stats()
      if (st.warning && st.warning.length) {
        const lastWarn = Number(state.lastWarn) || 0
        if (now - lastWarn > 3600_000) {
          state.lastWarn = now
          save()
          api.log.warn('冷记忆库容量告警：' + st.warning.join('；'))
        }
      }
      if (removed || moved) api.log.info(`冷记忆对账：补存 ${removed} 条，移入冷库 ${moved} 条`)
      return { ok: true, removed, moved, tracked: Object.keys(state.items).length, archived: Object.keys(state.archived).length }
    }

    function readCold() {
      if (!existsSync(coldFile())) return []
      try { return readFileSync(coldFile(), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch (error) { return null } }).filter(Boolean) } catch (error) { return [] }
    }

    function peopleNames() {
      try {
        const map = api.use('memory-map')?.map?.()
        return (map?.people || []).map((p) => String(p.name || '')).filter(Boolean)
      } catch (error) { return [] }
    }

    function searchStructured(query, o = {}) {
      const q = String(query || '').trim()
      if (!q) return { items: [], needConfirm: false, candidates: [], cues: {} }
      const cues = parseCues(q, peopleNames())
      const terms = cues.terms
      if (!terms.length && !cues.year && !cues.month && !cues.place && !cues.person) {
        return { items: [], needConfirm: false, candidates: [], cues }
      }
      const limit = Math.max(1, Math.min(15, Number(o.limit) || api.settings().maxSearchResults || 5))
      const topicLower = cues.topic.toLowerCase()
      const qVec = charVector(cues.topic || q)
      const hits = []
      // A hot copy is authoritative even when it is a tombstone. Keep the archive for recovery.
      const hotIds = new Set((memory()?.list?.('')||[]).map(x=>String(x.id)))
      for (const id of memory()?.retiredIds?.() || []) hotIds.add(String(id))
      for (const row of readCold()) {
        const item = row.item || {}
        if (item.invalidAt || hotIds.has(String(row.id||item.id))) continue
        if (typeof o.allow === 'function' && !o.allow(item)) continue
        const text = String(item.text || '')
        if (!text) continue
        const at = Number(item.eventAt || item.at || row.at) || 0
        const d = new Date(at)
        const lower = text.toLowerCase()
        let score = 0
        const matched = { time: false, place: false, person: false, item: false }
        if (topicLower.length >= 2 && lower.includes(topicLower)) score += 8
        let termHits = 0
        for (const t of terms) {
          if (lower.includes(t)) { score += 1.5; termHits++ }
          if (String(item.aboutName || '').toLowerCase().includes(t)) { score += 2; termHits++ }
        }
        if (cues.year && d.getFullYear() === cues.year) { score += 5; matched.time = true }
        if (cues.month && d.getMonth() + 1 === cues.month) { score += 3; matched.time = true }
        if (cues.place && text.includes(cues.place)) { score += 5; matched.place = true }
        if (cues.person && (String(item.aboutName || '').includes(cues.person) || text.includes(cues.person))) { score += 4; matched.person = true }
        if (termHits > 0) matched.item = true

        const cos = cosine(qVec, charVector(text + ' ' + String(item.aboutName || '')))
        score += cos * 6

        // 严格过滤无直接语义/线索命中的全库随机重合
        const hasSignal = matched.item || matched.place || matched.person || matched.time || cos >= 0.25
        if (!hasSignal || score < 1.5) continue
        hits.push({
          id: row.id,
          text,
          about: item.aboutName || item.about || '',
          chatId: String(item.chatId || ''),
          at,
          when: whenText(at),
          stage: row.stage || 'cold',
          reason: row.reason || '',
          score: Number(score.toFixed(2)),
          matched,
        })
      }
      hits.sort((a, b) => b.score - a.score || b.at - a.at)
      const seen = new Set()
      const picked = []
      for (const h of hits) {
        if (seen.has(h.id)) continue
        seen.add(h.id)
        picked.push(h)
      }
      const items = picked.slice(0, limit)
      const top = picked.slice(0, 2)
      const needConfirm = top.length === 2
        && Math.abs(top[0].score - top[1].score) <= 1.5
        && top[0].score >= 5
        && Math.abs(top[0].at - top[1].at) > DAY
        && String(top[0].text) !== String(top[1].text)
      const candidates = needConfirm
        ? top.map((h) => ({ id: h.id, when: h.when, about: h.about, chatId: String(h.chatId || ''), text: String(h.text).slice(0, 70) }))
        : []
      return { items, needConfirm, candidates, cues }
    }

    function search(query, o = {}) {
      return searchStructured(query, o).items
    }

    function stats() {
      let rows = 0
      let bytes = 0
      if (existsSync(coldFile())) {
        try { bytes = statSync(coldFile()).size; rows = readFileSync(coldFile(), 'utf8').split('\n').filter(Boolean).length } catch (error) {}
      }
      const cfg = api.settings()
      const warning = []
      const warnRows = Math.max(500, Number(cfg.warnRows) || 5000)
      const warnBytes = Math.max(1, Number(cfg.warnBytesMB) || 20) * 1024 * 1024
      if (rows > warnRows) warning.push(`条数 ${rows} 超过 ${warnRows}`)
      if (bytes > warnBytes) warning.push(`体积 ${(bytes / 1024 / 1024).toFixed(1)}MB 超过 ${Number(cfg.warnBytesMB) || 20}MB`)
      return {
        ok: true,
        rows,
        bytes,
        warning,
        tracked: Object.keys(state.items).length,
        archived: Object.keys(state.archived).length,
        lastScan: state.lastScan,
      }
    }

    const isLocal = (req) => {
      const raw = String(req?.socket?.remoteAddress || '')
      const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw
      return !ip || ['127.0.0.1', '::1'].includes(ip)
    }

    api.route('/state', async () => ({ ...stats(), settings: api.settings() }))
    api.route('/scan', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403, message: '只允许本机调用' }
      return scan()
    })
    api.route('/search', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403, message: '只允许本机调用' }
      return { ok: true, items: search(String(api.core.http.query(req).q || ''), { limit: Number(api.core.http.query(req).limit) || undefined }) }
    })
    api.route('/structured', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403, message: '只允许本机调用' }
      const q = api.core.http.query(req)
      return { ok: true, ...searchStructured(String(q.q || ''), { limit: Number(q.limit) || undefined }) }
    })
    api.route('/cold', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403, message: '只允许本机调用' }
      const limit = Math.max(1, Math.min(50, Number(api.core.http.query(req).limit) || 10))
      const rows = readCold().slice(-limit).reverse().map((r) => ({ id: r.id, reason: r.reason, at: r.at, text: r.item?.text || '', about: r.item?.aboutName || '', stage: r.stage }))
      return { ok: true, items: rows }
    })

    // memory_search 规则统一收口到 memory-hybrid

    api.every(Math.max(5, Number(api.settings().scanMinutes) || 10) * 60_000, scan, '冷记忆对账')
    api.later(60_000, scan)
    api.on('module/start', (id) => { if (String(id) === 'memory') { try { scan() } catch (error) {} } })
    scan()
    api.log.info('冷记忆库 v1.1.0 已挂上（双字向量严格匹配 + 路由本机权限校验）')

    return { archiveMemory, scan, search, searchStructured, stats }
  },
}
