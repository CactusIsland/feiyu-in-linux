// 混合语义检索 —— 用户模块（Aurabot 扩展接口 v1）
//
// 把分散的 7 类知识/记忆源（热记忆、冷记忆、日记自述、B站笔记、学者论文、识图记录、跨端聊天）
// 与 message-index 原话索引收口进同一个统一工具 `memory_search`：
//  - SQLite FTS5 中文分词 + DashScope `text-embedding-v4`(512d) + RRF 融合排序；
//  - 严格按会话隔离（群聊只搜本群 + 公开 B站笔记 + 公开事件；只有主人私聊能查全库）；
//  - API 不可用或离线时自动退化为纯 FTS5，绝不阻塞对话，内存占用仅几 MB。

import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { openHybridStore, sha1 } from './store.mjs'

const DSH = process.env.DSH_HOME || '/root/.dsh'
const PD = join(DSH, 'plugins-data', 'aurabot')
const DB_PATH = join(PD, 'modules-data', 'memory-hybrid', 'hybrid.db')
const CRED = join(DSH, '.credentials.yaml')
const EMBED_URL = 'http://127.0.0.1:5055/compatible-mode/v1/embeddings'
const EMBED_MODEL = 'text-embedding-v4'
const EMBED_DIM = 512

const FILLERS = /(请问|你还记得|你记不记得|还记不记得|记不记得|还记得|你记得|记得吗|记着吗|记着|以前|之前|上次|那次|那天|那年|小时候|第一次|你说过|我说过|我们说过|提过吗|问过吗|聊过|约好|答应过|是不是|有没有|叫什么|是什么|在哪儿|在哪里|怎么说|什么的|那个|那件事|那个事)/g

export function cleanTopic(text) {
  const s = String(text || '')
    .replace(FILLERS, ' ')
    .replace(/[吗呢啊呀吧嘛哇了的么？?！!，,。.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return s.replace(/\s+/g, '').length >= 2 ? s : String(text || '').trim()
}

function readQwenKey() {
  try {
    const t = readFileSync(CRED, 'utf8')
    const m = t.match(/QWEN_TOKEN_PLAN_CN_API_KEY:\s*(\S+)/)
    return m ? m[1].replace(/['"]/g, '').trim() : ''
  } catch { return '' }
}

const DEFAULT_EMBED_KINDS = ['hot', 'cold', 'fact', 'bili', 'scholar', 'vision']

function readJsonStrict(p, d) {
  if (!existsSync(p)) return { ok: true, data: d, missing: true }
  try {
    return { ok: true, data: JSON.parse(readFileSync(p, 'utf8')) }
  } catch (err) {
    return { ok: false, data: d, error: String(err?.message || err) }
  }
}

function readJsonlStrict(p) {
  if (!existsSync(p)) return { ok: true, data: [], missing: true }
  const out = []
  try {
    const raw = readFileSync(p, 'utf8')
    let bad = 0
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try { out.push(JSON.parse(line)) } catch { bad++ }
    }
    return { ok: true, data: out, badLines: bad }
  } catch (err) {
    return { ok: false, data: [], error: String(err?.message || err) }
  }
}

const PAD = (n) => String(n).padStart(2, '0')
function fmtWhen(ms) {
  if (!ms) return ''
  const d = new Date(Number(ms))
  const now = new Date()
  const md = `${PAD(d.getMonth() + 1)}-${PAD(d.getDate())}`
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}-${md}`
}

const KIND_LABELS = {
  fact: '档案',
  hot: '记忆',
  cold: '旧记忆',
  diary: '日记',
  bili: 'B站',
  scholar: '论文',
  vision: '图片',
  archive: '消息',
  chat: '聊天',
}

/** 从本地各模块数据安全收集待索引文档，逐源标记采集是否成功（失败源不触发删除）。 */
export function collectDocsSafe(ownerQQ, opts = {}) {
  const docs = []
  const okKinds = []
  const errors = {}
  const ownerChat = ownerQQ ? `private:${ownerQQ}` : ''
  const embedSet = new Set(Array.isArray(opts.embedKinds) ? opts.embedKinds.map(String) : DEFAULT_EMBED_KINDS)
  const embedOtherPrivate = Boolean(opts.embedOtherPrivate)
  const calcEmbedOk = (kind, chatId) => {
    if (!embedSet.has(kind)) return 0
    if (!embedOtherPrivate && chatId && String(chatId).startsWith('private:') && String(chatId) !== ownerChat) return 0
    return 1
  }

  // 1) 热记忆 memories.json
  const memR = readJsonStrict(join(PD, 'memories.json'), { items: [] })
  if (memR.ok) {
    okKinds.push('hot')
    const memItems = Array.isArray(memR.data) ? memR.data : (memR.data.items || memR.data.memories || [])
    for (const m of memItems) {
      if (!m || m.invalidAt || !m.text) continue
      const chatId = String(m.chatId || '')
      const publicOk = (String(m.source || '') === 'event' || String(m.source || '') === 'import') && chatId === ''
      const ownerOnly = String(m.scope || '') === 'owner' || chatId === ownerChat || (chatId === '' && !publicOk)
      docs.push({
        docKey: 'hot:' + String(m.id || sha1(m.text).slice(0, 12)),
        kind: 'hot',
        refId: String(m.id || ''),
        chatId,
        ownerOnly,
        publicOk,
        embedOk: calcEmbedOk('hot', chatId),
        aboutName: String(m.aboutName || m.about || ''),
        title: Array.isArray(m.tags) ? m.tags.slice(0, 4).join(' ') : '',
        text: String(m.text),
        at: Number(m.at || m.updatedAt) || 0,
        importance: Number(m.importance) || 0.5,
        meta: { source: String(m.source || ''), type: String(m.type || '') },
      })
    }
  } else errors.hot = memR.error

  // 2) 冷记忆 cold-memories.jsonl
  const coldR = readJsonlStrict(join(PD, 'modules-data/memory-cold/cold-memories.jsonl'))
  if (coldR.ok) {
    okKinds.push('cold')
    for (const r of coldR.data) {
      const it = r.item || {}
      if (!it.text) continue
      const chatId = String(it.chatId || '')
      const publicOk = String(it.source || '') === 'event' && chatId === ''
      const ownerOnly = chatId === ownerChat || (chatId === '' && !publicOk)
      docs.push({
        docKey: 'cold:' + String(r.id || sha1(it.text).slice(0, 12)),
        kind: 'cold',
        refId: String(r.id || ''),
        chatId,
        ownerOnly,
        publicOk,
        embedOk: calcEmbedOk('cold', chatId),
        aboutName: String(it.aboutName || it.about || ''),
        title: Array.isArray(it.tags) ? it.tags.slice(0, 4).join(' ') : '',
        text: String(it.text),
        at: Number(it.at || r.at) || 0,
        importance: Number(it.importance) || 0.4,
        meta: { stage: String(r.stage || 'cold') },
      })
    }
  } else errors.cold = coldR.error

  // 3) 日记 + 自我认知 (严格仅主人私聊可见；默认不送外部向量化)
  const diaryDir = join(PD, 'modules-data/world/diary')
  if (!existsSync(diaryDir)) {
    okKinds.push('diary')
  } else {
    try {
      const files = readdirSync(diaryDir).filter((x) => /^\d{4}-\d{2}-\d{2}\.md$/.test(x))
      for (const f of files) {
        const body = readFileSync(join(diaryDir, f), 'utf8').trim()
        if (!body) continue
        const date = f.replace('.md', '')
        const at = new Date(`${date}T23:00:00`).getTime() || Date.now()
        docs.push({
          docKey: 'diary:' + date,
          kind: 'diary',
          refId: date,
          chatId: ownerChat,
          ownerOnly: true,
          publicOk: false,
          embedOk: calcEmbedOk('diary', ownerChat),
          aboutName: '她',
          title: `${date} 日记`,
          text: body.slice(0, 1500),
          at,
          importance: 0.75,
          meta: { date },
        })
      }
      okKinds.push('diary')
    } catch (err) {
      errors.diary = String(err?.message || err)
    }
  }

  // 4) B站学习笔记 (公开知识，群聊与主人均可用)
  const biliR = readJsonStrict(join(PD, 'modules-data/bili-study/knowledge.json'), { items: [] })
  if (biliR.ok) {
    okKinds.push('bili')
    for (const b of (biliR.data.items || [])) {
      if (!b || !b.title) continue
      const summary = String(b.note || b.desc || '').trim()
      if (!summary) continue
      docs.push({
        docKey: 'bili:' + String(b.bvid || sha1(b.title).slice(0, 12)),
        kind: 'bili',
        refId: String(b.bvid || ''),
        chatId: '',
        ownerOnly: false,
        publicOk: true,
        embedOk: calcEmbedOk('bili', ''),
        aboutName: String(b.up || ''),
        title: String(b.title),
        text: summary.slice(0, 600),
        at: Date.parse(b.at || '') || 0,
        importance: 0.55,
        meta: { url: String(b.url || '') },
      })
    }
  } else errors.bili = biliR.error

  // 5) 学者论文与笔记 (仅主人私聊)
  const schR = readJsonStrict(join(PD, 'modules-data/scholar/papers.json'), { items: [] })
  if (schR.ok) {
    okKinds.push('scholar')
    for (const p of (schR.data.items || [])) {
      if (!p || !p.title) continue
      const text = [p.title, String(p.abstract || '').slice(0, 400), ...(p.notes || []).map((n) => n.text || n)].filter(Boolean).join('；')
      docs.push({
        docKey: 'scholar:' + String(p.arxivId || p.slug || sha1(p.title).slice(0, 12)),
        kind: 'scholar',
        refId: String(p.arxivId || ''),
        chatId: ownerChat,
        ownerOnly: true,
        publicOk: false,
        embedOk: calcEmbedOk('scholar', ownerChat),
        aboutName: Array.isArray(p.authors) ? p.authors.slice(0, 2).join(', ') : '',
        title: String(p.title).slice(0, 200),
        text: text.slice(0, 1200),
        at: Number(p.addedAt) || 0,
        importance: 0.6,
        meta: { status: String(p.status || '') },
      })
    }
  } else errors.scholar = schR.error

  // 6) 识图沉淀 captions.jsonl (按原始 chatId 严格隔离)
  const visR = readJsonlStrict(join(PD, 'modules-data/vision/captions.jsonl'))
  if (visR.ok) {
    okKinds.push('vision')
    for (const v of visR.data) {
      if (!v || !v.desc || !v.chatId) continue
      const at = Number(v.at) || 0
      docs.push({
        docKey: 'vision:' + String(at) + ':' + sha1(`${v.chatId}|${v.desc}`).slice(0, 8),
        kind: 'vision',
        refId: String(at),
        chatId: String(v.chatId),
        ownerOnly: String(v.chatId) === ownerChat,
        publicOk: false,
        embedOk: calcEmbedOk('vision', v.chatId),
        aboutName: String(v.nickname || ''),
        title: '发图识图',
        text: String(v.desc),
        at,
        importance: 0.55,
        meta: { count: Number(v.count) || 1 },
      })
    }
  } else errors.vision = visR.error

  // 7) 近 3 个月存档中的非 QQ 非 vision 跨渠道原话（默认不送外部向量化）
  const archDir = join(PD, 'modules-data/memory-archive')
  if (!existsSync(archDir)) {
    okKinds.push('archive')
  } else {
    try {
      let allFilesOk = true
      for (const f of readdirSync(archDir).filter((x) => /^\d{4}-\d{2}\.jsonl$/.test(x)).sort().slice(-3)) {
        const ar = readJsonlStrict(join(archDir, f))
        if (!ar.ok) { allFilesOk = false; errors.archive = ar.error; continue }
        for (const r of ar.data) {
          if (!r || !r.text || !r.chatId || String(r.channel || 'qq') === 'qq') continue
          if (String(r.channel) === 'vision') continue
          docs.push({
            docKey: 'arch:' + String(r.id || sha1(`${r.chatId}|${r.at}|${r.text}`).slice(0, 12)),
            kind: 'archive',
            refId: String(r.id || ''),
            chatId: String(r.chatId),
            ownerOnly: String(r.chatId) === ownerChat,
            publicOk: false,
            embedOk: calcEmbedOk('archive', r.chatId),
            aboutName: String(r.nickname || ''),
            title: String(r.channel || ''),
            text: String(r.text).slice(0, 500),
            at: Number(r.at) || 0,
            importance: 0.5,
            meta: { channel: String(r.channel || '') },
          })
        }
      }
      if (allFilesOk) okKinds.push('archive')
    } catch (err) {
      errors.archive = String(err?.message || err)
    }
  }

  // 8) 结构化有效事实卡 (只收 validTo === 0 的最新事实)
  const fcR = readJsonStrict(join(PD, 'modules-data/fact-cards/cards.json'), { cards: [] })
  if (fcR.ok) {
    okKinds.push('fact')
    for (const c of (fcR.data.cards || [])) {
      if (!c || Number(c.validTo) || !c.value) continue
      const pub = c.scope === 'public'
      docs.push({
        docKey: 'fact:' + String(c.id || sha1(`${c.entity}|${c.slot}|${c.value}`).slice(0, 12)),
        kind: 'fact',
        refId: String(c.id || ''),
        chatId: pub ? '' : ownerChat,
        ownerOnly: !pub,
        publicOk: pub,
        embedOk: calcEmbedOk('fact', pub ? '' : ownerChat),
        aboutName: String(c.entityName || ''),
        title: String(c.slot || ''),
        text: `${c.entityName || c.entity}的${c.slot}：${c.value}`,
        at: Number(c.updatedAt || c.validFrom) || 0,
        importance: 0.92,
        meta: { entity: String(c.entity || ''), slot: String(c.slot || '') },
      })
    }
  } else errors.fact = fcR.error

  return { docs, okKinds, errors }
}

/** 向后兼容：只返回文档列表。 */
export function collectAllDocs(ownerQQ, opts = {}) {
  return collectDocsSafe(ownerQQ, opts).docs
}

export default {
  id: 'memory-hybrid',
  name: '混合语义检索',
  version: '1.0.2',
  api: 1,
  description: 'SQLite FTS5 + Embedding RRF 混合检索（含数据出境控制、2.5s交互超时与读失败防删保护）',

  defaults: {
    enabled: true,
    useEmbedding: true,
    embedKinds: DEFAULT_EMBED_KINDS,
    embedOtherPrivate: false,
    queryEmbedTimeoutMs: 2500,
    backfillEmbedTimeoutMs: 15000,
    minCos: 0.44,
    pureVecMinCos: 0.49,
    syncMinutes: 5,
    embedPerRun: 40,
  },

  settings: [
    { key: 'enabled', label: '启用混合检索', type: 'switch' },
    { key: 'useEmbedding', label: '开启语义向量（DashScope text-embedding-v4）', type: 'switch' },
    { key: 'embedOtherPrivate', label: '允许将他人私聊内容送外部向量化', type: 'switch' },
    { key: 'queryEmbedTimeoutMs', label: '对话查询向量超时（毫秒，超时退化FTS5）', type: 'number', min: 500, max: 10000, step: 500 },
    { key: 'minCos', label: '混合排序向量最低门槛', type: 'number', min: 0.25, max: 0.85, step: 0.02 },
    { key: 'pureVecMinCos', label: '纯语义命中阈值（无词面重合时）', type: 'number', min: 0.35, max: 0.85, step: 0.02 },
    { key: 'syncMinutes', label: '同步周期（分钟）', type: 'number', min: 1, max: 60, step: 1 },
  ],

  setup(api) {
    mkdirSync(join(PD, 'modules-data', 'memory-hybrid'), { recursive: true, mode: 0o750 })
    let store = null
    let syncTimer = null
    let syncing = null
    let pausedUntil = 0
    const qVecCache = new Map() // query -> { at, vec }

    const getStore = () => {
      if (!store) store = openHybridStore(DB_PATH)
      return store
    }

    const ownerQQ = () => String(api.config?.()?.ownerQQ || '')

    async function callEmbeddingApi(texts, { timeoutMs = 15000 } = {}) {
      if (!api.settings().useEmbedding) return null
      if (Date.now() < pausedUntil) return null
      const key = readQwenKey()
      if (!key) return null
      const list = Array.isArray(texts) ? texts.map((x) => String(x || '').slice(0, 1400)) : [String(texts || '').slice(0, 1400)]
      try {
        const res = await fetch(EMBED_URL, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
          body: JSON.stringify({ model: EMBED_MODEL, dimensions: EMBED_DIM, input: list }),
          signal: AbortSignal.timeout(Math.max(500, Number(timeoutMs) || 15000)),
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const j = await res.json()
        const arr = (j.data || []).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((d) => d.embedding)
        if (arr.length !== list.length) throw new Error('向量条数不对')
        return arr
      } catch (err) {
        pausedUntil = Date.now() + 3 * 60_000 // 连续异常退避 3 分钟，不阻塞聊天
        api.log.warn(`[memory-hybrid] Embedding 接口暂时跳过（退避 3m）：${String(err?.message || err).slice(0, 160)}`)
        return null
      }
    }

    async function queryEmbed(text, { timeoutMs = null } = {}) {
      const q = String(text || '').trim().slice(0, 400)
      if (!q || !api.settings().useEmbedding) return null
      const now = Date.now()
      const hit = qVecCache.get(q)
      if (hit && now - hit.at < 10 * 60_000) return hit.vec
      const tmo = Number(timeoutMs) || Number(api.settings().queryEmbedTimeoutMs) || 2500
      const arr = await callEmbeddingApi([q], { timeoutMs: tmo })
      if (!arr || !arr[0]) return null
      let norm = 0
      for (const x of arr[0]) norm += x * x
      const inv = norm > 0 ? 1 / Math.sqrt(norm) : 0
      if (!inv) return null
      const f32 = new Float32Array(arr[0].length)
      for (let i = 0; i < arr[0].length; i++) f32[i] = arr[0][i] * inv
      qVecCache.set(q, { at: now, vec: f32 })
      if (qVecCache.size > 64) qVecCache.delete(qVecCache.keys().next().value)
      return f32
    }

    async function syncNow(reason = 'manual') {
      if (syncing) return syncing
      syncing = (async () => {
        try {
          const cfg = api.settings()
          const { docs, okKinds, errors } = collectDocsSafe(ownerQQ(), {
            embedKinds: Array.isArray(cfg.embedKinds) ? cfg.embedKinds : DEFAULT_EMBED_KINDS,
            embedOtherPrivate: Boolean(cfg.embedOtherPrivate),
          })
          if (Object.keys(errors).length) {
            api.log.warn(`[memory-hybrid] 部分数据源读取失败，保留原有索引不删除：${JSON.stringify(errors)}`)
          }
          const st = getStore()
          const diff = st.syncTextIndex(docs, okKinds)
          const modelReset = st.ensureVecModel(EMBED_MODEL)
          let emb = { embedded: 0, error: '' }
          if (cfg.useEmbedding) {
            const backfillTmo = Number(cfg.backfillEmbedTimeoutMs) || 15000
            emb = await st.backfillEmbeddings((batch) => callEmbeddingApi(batch, { timeoutMs: backfillTmo }), {
              vecModel: EMBED_MODEL,
              maxPerRun: Number(cfg.embedPerRun) || 40,
              batchSize: 10,
            })
          }
          if (diff.inserted || diff.updated || diff.deleted || emb.embedded || modelReset.cleared) {
            api.log.info(`[memory-hybrid] ${reason} 同步完成：+${diff.inserted} ~${diff.updated} -${diff.deleted}，清无效向量 ${modelReset.cleared}，新增向量 ${emb.embedded}`)
          }
          return { ok: true, ...diff, ...emb, cleared: modelReset.cleared, errors, state: st.state() }
        } catch (err) {
          api.log.warn('[memory-hybrid] 同步失败：' + String(err?.message || err))
          return { ok: false, message: String(err?.message || err) }
        }
      })().finally(() => { syncing = null })
      return syncing
    }

    function scheduleSync(reason = 'event') {
      if (syncTimer) clearTimeout(syncTimer)
      syncTimer = setTimeout(() => { syncNow(reason).catch(() => {}) }, 2000)
    }

    function scopeForWhere(where) {
      const chat = where?.chat || {}
      const kind = chat.kind || (String(chat.chatId || '').startsWith('group:') ? 'group' : String(chat.chatId || '').startsWith('private:') ? 'private' : '')
      const ownerMode = where?.level === 'full' && kind === 'private'
      const chatId = chat.chatId || (kind === 'group' && chat.groupId ? `group:${chat.groupId}` : kind === 'private' && chat.userId ? `private:${chat.userId}` : '')
      return { ownerMode, chatId, kind }
    }

    function sourceToKinds(source) {
      switch (String(source || 'all')) {
        case 'memory': return ['fact', 'hot', 'cold']
        case 'diary': return ['diary']
        case 'bili': return ['bili']
        case 'vision': return ['vision']
        case 'paper': return ['scholar']
        case 'chat': return ['archive']
        default: return ['fact', 'hot', 'cold', 'diary', 'bili', 'scholar', 'vision', 'archive']
      }
    }

    async function searchHybrid({ query, where = null, source = 'all', kinds = null, days = 0, limit = 6, minCos = null, pureVecMinCos = null, embedTimeoutMs = null, interactive = true } = {}) {
      const q = String(query || '').trim()
      if (!q) return { items: [], tookMs: 0, message: '给一个要找的问题或关键词。' }
      const { ownerMode, chatId } = where ? scopeForWhere(where) : { ownerMode: false, chatId: '' }
      if (!ownerMode && !chatId) return { items: [], tookMs: 0 }

      const topicQ = cleanTopic(q)
      const qVec = await queryEmbed(topicQ || q, {
        timeoutMs: embedTimeoutMs || (interactive ? (Number(api.settings().queryEmbedTimeoutMs) || 2500) : (Number(api.settings().backfillEmbedTimeoutMs) || 15000)),
      })
      const wantKinds = kinds || sourceToKinds(source)
      const max = Math.max(1, Math.min(12, Number(limit) || 6))
      const cfg = api.settings()
      const effMinCos = Number(minCos) || Number(cfg.minCos) || 0.44
      const effPureMinCos = Number(pureVecMinCos) || Number(cfg.pureVecMinCos) || 0.49

      const hybridRes = getStore().search({
        query: q,
        topicQ,
        queryVec: qVec,
        kinds: wantKinds,
        chatId,
        ownerMode,
        days: Number(days) || 0,
        limit: max,
        minCos: effMinCos,
        pureVecMinCos: effPureMinCos,
      })

      const chatRows = []

      // 当查全部或聊天原文时，同步并入 message-index FTS5 的聊天记录
      if (source === 'all' || source === 'chat') {
        const mi = api.use?.('message-index')
        if (mi && typeof mi.search === 'function') {
          try {
            const miRes = mi.search({
              q: topicQ || q,
              days: Number(days) || 90,
              chatIds: ownerMode ? null : [chatId],
              limit: Math.min(6, max),
            })
            for (const r of (miRes?.rows || [])) {
              chatRows.push({
                docKey: 'chat:' + r.id,
                kind: 'chat',
                chatId: r.chatId,
                aboutName: r.role === 'assistant' ? '她' : (ownerMode && r.chatId === `private:${ownerQQ()}` ? '主人' : '聊天对象'),
                title: r.chatId?.startsWith('group:') ? `群${r.chatId.slice(6)}` : '',
                text: r.snippet,
                at: Number(r.at) || 0,
                score: 0.015,
              })
            }
          } catch {}
        }
      }

      // 混合排序与去重：source='all' 时优先保留语义高分，并为聊天原话预留最多 2 条代表坑位
      const hybridItems = hybridRes.items || []
      const reserveChat = source === 'all' && chatRows.length ? Math.min(2, Math.floor(max / 3) || 1) : 0
      const hybridPrimary = reserveChat ? hybridItems.slice(0, Math.max(1, max - reserveChat)) : hybridItems
      const hybridRest = reserveChat ? hybridItems.slice(Math.max(1, max - reserveChat)) : []
      const candidates = source === 'chat' ? [...chatRows, ...hybridItems] : [...hybridPrimary, ...chatRows.slice(0, 2), ...hybridRest]

      const seen = new Set()
      const finalItems = []
      for (const it of candidates) {
        const norm = String(it.text || '').replace(/[\s\p{P}\p{S}]/gu, '').slice(0, 32)
        if (!norm || seen.has(norm)) continue
        seen.add(norm)
        finalItems.push(it)
        if (finalItems.length >= max) break
      }
      return { items: finalItems, tookMs: hybridRes.tookMs, ftsHits: hybridRes.ftsHits, vecHits: hybridRes.vecHits }
    }

    api.tool((where) => {
      const { ownerMode, chatId, kind } = scopeForWhere(where)
      if (!kind || kind === 'system') return []
      if (!ownerMode && !chatId) return []
      return api.defineTool({
        name: 'memory_search',
        description: '统一回忆与检索：用混合语义+分词搜索记忆库、历史聊天原话、自己写的日记、B站学过的视频、对方之前发过的图片、读过的论文。群里会自动严格限制为本群和公开资料，放心按需调用；回答时别说「根据记忆/我查一下记录」。',
        properties: {
          query: { type: 'string', description: '想找的事、人、物品或语义描述，比如「你发过那张猫的照片」「谁喜欢吃白米饭」' },
          source: { type: 'string', description: '限定来源（可不填默认 all）：all | memory | chat | diary | bili | vision | paper' },
          days: { type: 'number', description: '往前查多少天（可选，默认不限/消息90天）' },
          limit: { type: 'number', description: '最多返回几条（默认 6，最多 12）' },
        },
        required: ['query'],
        execute: async ({ query, source = 'all', days = 0, limit = 6 }) => {
          const res = await searchHybrid({ query, where, source, days, limit })
          if (!res.items.length) return { ok: true, count: 0, message: `没找到和「${query}」相关的记录。` }
          const lines = res.items.map((it, i) => {
            const tag = KIND_LABELS[it.kind] || it.kind
            const when = fmtWhen(it.at)
            const who = it.aboutName ? ` [${it.aboutName}]` : ''
            const title = it.title && it.kind === 'bili' ? `《${it.title}》` : it.title && it.kind === 'scholar' ? `论文《${it.title}》` : ''
            return `${i + 1}. [${tag}${when ? ' · ' + when : ''}]${who}${title} ${String(it.text || '').replace(/\s+/g, ' ').slice(0, 220)}`
          })
          return {
            ok: true,
            count: res.items.length,
            message: `找到 ${res.items.length} 条相关记录：\n` + lines.join('\n'),
          }
        },
      })
    })

    api.rule(() => '想不起过去的事、聊天原话、发过的图、自己日记或 B 站学过的东西，统一调用 memory_search（自动按聊天权限过滤；找不到就说记不清，别编）。')

    const LOCAL_IPS = new Set(['127.0.0.1', '::1'])
    const isLocal = (req) => {
      const raw = String(req?.socket?.remoteAddress || '')
      const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw
      return !ip || LOCAL_IPS.has(ip)
    }

    api.route('/state', async () => ({ ok: true, settings: api.settings(), ...getStore().state() }))
    api.route('/sync', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403, message: '只允许本机调用' }
      return syncNow('manual')
    })
    api.route('/search', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403, message: '只允许本机调用' }
      const q = api.core.http.query(req) || {}
      const query = String(q.q || '').trim()
      if (!query) return { ok: false, message: '缺少 q 参数' }
      const chatId = String(q.chat || q.chatId || '').trim()
      if (!chatId) return { ok: false, items: [], message: '缺少 chat 参数' }
      const where = chatId === `private:${ownerQQ()}`
        ? { level: 'full', chat: { kind: 'private', userId: ownerQQ(), chatId: `private:${ownerQQ()}` } }
        : { level: 'social', chat: { kind: chatId.startsWith('group:') ? 'group' : 'private', chatId } }
      return await searchHybrid({ query, where, source: String(q.source || 'all'), days: Number(q.days) || 0, limit: Number(q.limit) || 6 })
    })

    api.later(6000, () => { syncNow('startup').catch(() => {}) })
    api.every(Math.max(1, Number(api.settings().syncMinutes) || 5) * 60_000, () => { syncNow('timer').catch(() => {}) }, '混合语义索引增量同步')

    api.onDispose(() => {
      if (syncTimer) clearTimeout(syncTimer)
      try { store?.close() } catch {}
      store = null
    })

    api.log.info('混合语义检索 v1.0.2 已挂上（fail-closed 默认 + 2.5s交互向量超时 + 源读保护 + embedKinds 出境管控）')
    return { searchHybrid, syncNow, scheduleSync, queryEmbed, state: () => getStore().state(), cleanTopic }
  },
}
