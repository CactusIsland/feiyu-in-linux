// 目的机制（主动搭话引擎）的 Aurabot 接线层。
//
// 引擎本体在 ./engine.js（逻辑移植自 Mieksido/surfcore 的 purpose-engine，MIT，
// 署名见 THIRD-PARTY-NOTICES.md；零 import 零 I/O 的纯函数）。
// 本文件负责副作用：状态文件、素材采集（记忆 + 聊天流水适配）、生成（hub.runSystemTurn）、
// 投递（hub.deliver）、心情 nudge、追问、路由。
//
// 使用方式：独立的 purpose 内置模块（src/modules/purpose/index.js），默认关闭；
// 现有的「主动搭话」模块（speakup，src/features/companion.js）保持默认实现不变，
// 想换引擎的主人自己开关，迁移说明见 docs/PURPOSE_MODULE_API.md。

import { dataDir, readJson, writeJson } from '../core/store.js'
import {
  DEFAULT_PURPOSE_CONFIG, PURPOSE_NEEDS, NEED_LABELS,
  normalizePurposeConfig, createPurposeState, normalizePurposeState,
  ensurePurposeDay, ensurePurposeSchedule, planNextFire, evaluatePurposeTick,
  markPurposeDelivered, markPurposeSkip, applyPurposeOutcome,
  collectMaterials, analyzePersona, deriveDrives, formGoalHypotheses,
  minePurposeSeeds, selectPurpose, buildPurposePrompt, parsePurposeMemo,
  summarizePurposeState, createTopicIndex,
} from './engine.js'

const MINUTE = 60_000
// 她的自称：用于聊天流水标注与「名字：」前缀清洗（与 Aurabot 的桌宠形象同名）。
const ROLE = '大肥鱼'
// mood 模块靠 userText 的「【系统提醒」前缀把主动回合判成 origin='speak-up'（mood/index.js 的判定），
// deliver 路径本身没有 userText，这里补一个同款前缀，保住心情判定链路。
const MOOD_PREFIX = '【系统提醒，不是主人说的话】（她主动找你）'
const SILENCE = '[沉默]'

const pad2 = (n) => String(n).padStart(2, '0')
const clampInt = (v, d, lo, hi) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d
}

/**
 * 把 Aurabot 配置映射成引擎配置。
 * 目的引擎优先使用本模块设置。睡眠保底时间与 hub 的北京时间门禁一致。
 */
export function purposeConfig(cfg = {}) {
  const su = cfg.speakUp || {}
  const ext = cfg.ext?.purpose || {}
  const awakeFrom = clampInt(ext.awakeFrom ?? su.awakeFrom, 8, 0, 23)
  const awakeTo = clampInt(ext.awakeTo ?? su.awakeTo, 23, 1, 24)
  const quiet = {
    quietStart: awakeTo === 24 ? '23:30' : pad2(awakeTo) + ':00',
    quietEnd: pad2(Math.max(9, awakeFrom)) + ':00',
  }
  const scale = ext.pacing === 'conservative' ? 1.5 : ext.pacing === 'active' ? 0.75 : 1
  const gap = (n, fallback) => clampInt(Math.round(clampInt(n, fallback, 5, 1440) * scale), fallback, 5, 1440) * MINUTE
  return normalizePurposeConfig({
    // 总开关只看本模块自己的设置（ext.purpose.enabled，默认 false）；
    // 与旧的「主动搭话」互不影响——两套同时开会重复打扰，迁移说明里提醒主人别同时开。
    enabled: cfg.enabled !== false && ext.enabled === true,
    ownerUin: cfg.ownerQQ,
    gapMinMs: gap(ext.minIntervalMinutes ?? su.minIntervalMinutes, 90),
    gapMaxMs: gap(ext.maxIntervalMinutes ?? su.maxIntervalMinutes, 240),
    initialDelayMinMs: clampInt(ext.initialDelayMinutes, 15, 1, 720) * MINUTE,
    dailyMax: clampInt(ext.maxPerDay ?? su.maxPerDay, 3, 0, 20),
    idleThresholdMs: clampInt(ext.idleMinutes ?? su.idleMinutes, 40, 0, 1440) * MINUTE,
    minMaterials: clampInt(ext.minMaterials, DEFAULT_PURPOSE_CONFIG.minMaterials, 0, 20),
    maxMaterials: clampInt(ext.maxMaterials, DEFAULT_PURPOSE_CONFIG.maxMaterials, 6, 80),
    maxCandidates: clampInt(ext.maxCandidates, DEFAULT_PURPOSE_CONFIG.maxCandidates, 3, 10),
    promptMaxChars: clampInt(ext.promptMaxChars, DEFAULT_PURPOSE_CONFIG.promptMaxChars, 4000, 30000),
    ...quiet,
  })
}

/** 模型回包清洗：去掉备忘段、引号、「大肥鱼：」前缀；空/沉默返回 ''。 */
export function cleanReply(raw) {
  let s = String(raw ?? '')
  const cut = /(^|\n)\s*(?:(?:#+\s*|[*_]{1,2})?[【\[]?\s*内部备忘\s*[】\]]?(?:[*_]{1,2})?\s*[:：]?(?:\n|$)|[【\[]\s*(?:目的|需求|情绪|类型|状态|待续)\s*[】\]])/.exec(s)
  if (cut) s = s.slice(0, cut.index) // 内部备忘不发到 QQ
  s = s.replace(/^[「“"'']+/, '').replace(/[」”"'']+$/, '')
  s = s.replace(new RegExp(`^${ROLE}\\s*[:：]\\s*`), '')
  s = s.trim()
  if (!s || s.replace(/\s/g, '').startsWith(SILENCE)) return ''
  return s
}

export function isSafePurposeMemory(m, ownerQQ = '') {
  if (!m || m.invalidAt || !m.text) return false
  const src = String(m.source || '')
  if (/^(?:capability-notice|dsh-import|system|test)$/i.test(src)) return false
  const tags = Array.isArray(m.tags) ? m.tags.map(String) : []
  if (tags.some((t) => /^(?:新能力|命令|系统|测试)$/.test(t))) return false
  const text = String(m.text).trim()
  if (/^(?:我新增了能力|我的新命令|这条是用来验证)/.test(text)) return false
  if (/(?:api[_-]?key|token|sk-|\.dsh|\/var\/lib|\/root\/)/i.test(text)) return false
  if (ownerQQ && text.includes(String(ownerQQ))) return false
  const cid = String(m.chatId || '')
  if (cid.startsWith('private:') && ownerQQ && cid !== `private:${ownerQQ}`) return false
  return true
}

export function createPurpose({ getConfig, setConfig, hub, log, isMuted, mood, memory, personaText, pet: petOf }) {
  const moodOf = () => { try { return mood?.() || null } catch { return null } }
  const memoryOf = () => { try { return memory?.() || null } catch { return null } }
  let runningLease = null
  const chatIdOf = (cfg) => `private:${cfg.ownerQQ}`
  const lastPrivateAt = (cfg) => Math.max(hub?.lastOwnerChatAt || 0, hub?.lastBotToOwner?.at || 0)
  const stateFile = () => dataDir('purpose', 'purpose-state.json')
  const nudgeFile = () => dataDir('purpose', 'nudge.json')

  // 两个主动模块共享已送达记录。保持单写者，不在两个定时器间改写对方的文件。
  function topicWindow(now = Date.now(), state = null) {
    const current = state || readJson(stateFile(), {}) || {}
    const town = readJson(dataDir('modules-data', 'town-notify', 'state.json'), {}) || {}
    const nudges = readJson(nudgeFile(), {}) || {}
    const start = Math.floor((now + 8 * 3600_000) / 86400_000) * 86400_000 - 8 * 3600_000
    const texts = []
    let lastAckAt = 0
    const add = row => {
      const at = Number(row?.at)
      if (!Number.isFinite(at) || at <= 0 || at > now) return
      lastAckAt = Math.max(lastAckAt, at)
      if (at >= start && row.text) texts.push(row.text)
    }
    for (const row of Array.isArray(current.history) ? current.history : []) {
      if (row?.outcome === 'sent' || row?.outcome === 'partial') add(row)
    }
    for (const row of Array.isArray(town.recent) ? town.recent : []) add(row)
    for (const row of Array.isArray(nudges.delivered) ? nudges.delivered : []) add(row)
    add({ at: current.lastSentAt })
    add({ at: town.lastSentAt })
    add({ at: town.lastPartialAt })
    return { ...createTopicIndex(texts), lastAckAt }
  }

  // ---------- 状态 ----------
  function loadState(config, now = Date.now()) {
    const raw = readJson(stateFile(), null)
    const state = normalizePurposeState(raw, now)
    if (raw?.usedMaterials && typeof raw.usedMaterials === 'object') {
      state.usedMaterials = { ...raw.usedMaterials }
    }
    if (!raw) {
      // 旧 speakup.json 只读迁移当日次数，之后弃用
      const legacy = readJson(dataDir('speakup.json'), null)
      const legacyCount = Number(legacy?.count) || 0
      if (legacy?.day === new Date(now).toDateString() && legacyCount > 0) state.countToday = legacyCount
    }
    if (state.lastOutcome === 'pending') { // 重启不补发：上次在途改判 interrupted，归零重排
      state.lastOutcome = 'interrupted'
      state.nextFireAt = 0
    }
    ensurePurposeDay(state, now)
    ensurePurposeSchedule(state, { now, config })
    return state
  }
  const saveState = (state) => writeJson(stateFile(), state)

  const MATERIAL_COOLDOWN_MS = 7 * 86400_000
  const normMaterialId = (id) => String(id || '').replace(/^mem:/, '').trim()
  const isMaterialCooling = (state, id, now = Date.now()) => {
    const key = normMaterialId(id)
    const u = key ? state?.usedMaterials?.[key] : null
    if (!u) return false
    if ((Number(u.count) || 0) >= 2) return true
    return Boolean(u.lastUsedAt) && now - Number(u.lastUsedAt) < MATERIAL_COOLDOWN_MS
  }
  const recordUsedMaterial = (state, sourceId, now = Date.now()) => {
    const id = normMaterialId(sourceId)
    if (!id) return
    state.usedMaterials = state.usedMaterials && typeof state.usedMaterials === 'object' ? state.usedMaterials : {}
    const prev = state.usedMaterials[id] || { count: 0, lastUsedAt: 0 }
    state.usedMaterials[id] = { count: (Number(prev.count) || 0) + 1, lastUsedAt: now }
    const entries = Object.entries(state.usedMaterials)
    if (entries.length > 500) {
      entries.sort((a, b) => (Number(b[1]?.lastUsedAt) || 0) - (Number(a[1]?.lastUsedAt) || 0))
      state.usedMaterials = Object.fromEntries(entries.slice(0, 500))
    }
  }

  // ---------- 素材（记忆 importance 0~1 → 引擎 0~100；过滤系统公告/导入/敏感路径与他人私聊 + 7天/最多复用1次冷却） ----------
  function memoryRecords(state = null, now = Date.now()) {
    try {
      const ownerQQ = String(getConfig()?.ownerQQ || '')
      const items = memoryOf()?.list?.('') || []
      return items
        .filter((m) => isSafePurposeMemory(m, ownerQQ))
        .filter((m) => !isMaterialCooling(state, m.id, now))
        .map((m) => ({
          id: m.id,
          title: '',
          text: String(m.text),
          importance: Math.round((Number(m.importance) || 0) * 100),
          emotional: 0, // aurabot 记忆没有情绪分字段，留 0
          lastSeenAt: m.lastHit || m.at,
          createdAt: m.at,
          pinned: false, anchor: false, isInitial: false,
        }))
    } catch {
      return []
    }
  }

  // 聊天流水（hub.chatLogOf）→ 引擎的 conversations 结构：只看主人私聊 + 最近群
  function conversations(cfg, now = Date.now()) {
    const ownerKey = chatIdOf(cfg)
    const per = new Map()
    const pick = (chatId) => {
      let c = per.get(chatId)
      if (!c) { c = { key: chatId, recentMessages: [], activeTopics: [], pendingThoughts: [] }; per.set(chatId, c) }
      return c
    }
    try {
      const days = hub.chatLogDays?.() || []
      for (const day of days.slice(-2)) {
        for (const e of hub.chatLogOf?.(day) || []) {
          if (!e?.chatId) continue
          if (e.chatId !== ownerKey && !String(e.chatId).startsWith('group:')) continue
          pick(e.chatId).recentMessages.push({
            text: String(e.text || ''),
            time: Number(e.t) || 0,
            isSelf: e.who === 'bot',
            isOwner: e.chatId === ownerKey && e.who !== 'bot',
            sender: e.who === 'bot' ? ROLE : String(e.uid || '群友'),
          })
        }
      }
    } catch {}
    // 只保留窗口内有内容的会话
    const windowStart = now - 72 * 60 * MINUTE
    return [...per.values()].filter((c) => c.recentMessages.some((m) => m.time >= windowStart))
  }

  const personaOf = (cfg) => {
    try { return analyzePersona(personaText?.() || '') } catch { return analyzePersona('') }
  }

  // ①~④ 收素材 → 驱动 → 目标假设 → 候选（只读，不落盘）
  function prepare(cfg, config, state, now = Date.now()) {
    const materials = collectMaterials({
      now, config,
      ownerUin: cfg.ownerQQ,
      roleName: ROLE,
      conversations: conversations(cfg, now),
      biliEntries: [], // 首期不接 B站/Qzone 素材，字段留扩展
      memoryRecords: memoryRecords(state, now),
    })
    const persona = personaOf(cfg)
    const lastMasterAt = lastPrivateAt(cfg)
    const { drives } = deriveDrives({
      drives: state.drives, drivesAt: state.drivesAt,
      materials: materials.items, now, lastMasterAt, personaBias: persona.bias,
    })
    const { goals, observations } = formGoalHypotheses({
      materials: materials.items, goals: state.goals, observations: state.observations,
      drives, now, lastMasterAt, config, roleName: ROLE, persona,
    })
    const seeds = minePurposeSeeds({
      materials: materials.items, now, roleName: ROLE, config,
      drives, history: state.history, lastMasterAt,
    })
    return { materials, persona, lastMasterAt, drives, goals, observations, seeds }
  }

  function promptFor(cfg, config, selected, ctx, state, now = Date.now()) {
    return buildPurposePrompt({
      now, config, mode: 'auto', // 模型直接输出那句话（Aurabot 没有 QQ 发送工具）
      ownerUin: cfg.ownerQQ,
      ownerName: cfg.ownerName || '主人',
      contextBlocks: [],
      materials: ctx.materials.items,
      candidates: ctx.candidates,
      selected,
      pending: state.pending,
      history: state.history,
      stats: ctx.materials.stats,
      drives: ctx.drives,
    }) + `\n6) 这一轮不能用任何工具：直接输出你要发的那句话即可（会自动转发给${cfg.ownerName || '主人'}）。不想说就整段只输出 ${SILENCE}。`
  }

  // ---------- 载体分发（互斥铁律：一轮只发一处，永不双发） ----------
  // 配置真相：cfg.ext.purpose.carrier / petFallbackToQQ（host.js /panel/purpose/config 聚合写入）。
  // carrier=pet 只有在装了并开启「桌宠」模块后才会真正走气泡；桌宠模块是独立的 PR/模块，
  // 没装时 petOf() 为 null，一律按离线回落处理（默认回 QQ，行为与从前一致）。
  function carrierSettings() {
    const ext = (getConfig().ext && getConfig().ext.purpose) || {}
    return { carrier: ext.carrier === 'pet' ? 'pet' : 'qq', petFallbackToQQ: ext.petFallbackToQQ !== false }
  }
  function syncPetCarrierMirror(su) {
    if (su.carrier !== 'pet' || typeof setConfig !== 'function') return
    try {
      const cfg = getConfig()
      const cur = (cfg.ext && cfg.ext.pet) || {}
      if (cur.carrier === su.carrier && (cur.petFallbackToQQ !== false) === su.petFallbackToQQ) return
      setConfig({ ...cfg, ext: { ...(cfg.ext || {}), pet: { ...cur, carrier: su.carrier, petFallbackToQQ: su.petFallbackToQQ } } })
    } catch {}
  }
  /**
   * carrier=pet 时的投递决策。返回 'pet'（已推气泡）| 'qq'（调用方走原 hub.deliver）| 'silent'（本轮不发）。
   * 在线才调 pet.dispatch（避免它内部回落路径绕过 own/userText 心情链路）；离线由 purpose 自己决定回落或静默；
   * dispatch 返回非 ok（如专注模式 focus：不发也不回落）按契约映射，绝不在一个回合里两头都发。
   */
  async function deliverByCarrier(text, purposeLabel) {
    const su = carrierSettings()
    if (su.carrier !== 'pet') return 'qq' // carrier=qq（默认）：行为与从前完全一致
    const pet = typeof petOf === 'function' ? petOf() : null
    let online = false
    try { online = Boolean(pet?.online?.()?.online) } catch {}
    if (online && typeof pet.dispatch === 'function') {
      syncPetCarrierMirror(su)
      let r = null
      try {
        r = await pet.dispatch({ text, noFallback: true, purpose: String(purposeLabel || '').slice(0, 40) })
      } catch (error) {
        log.warn?.('目的：桌宠气泡投递出错：', error?.message)
      }
      if (r && r.ok) return r.via === 'qq' ? 'already-qq' : 'pet'
      if (r && r.reason === 'focus') return 'silent' // 专注模式开着：不发也不回落
      return su.petFallbackToQQ ? 'qq' : 'silent'
    }
    // pet 离线 / 模块没在跑：按回落开关决定 purpose 自己走 QQ（带 own/userText，保住心情与流水链路）或静默
    return su.petFallbackToQQ ? 'qq' : 'silent'
  }

  // ---------- 生成 + 投递 + 回执（hub.deliver 内部吞错，成功判定看返回值） ----------
  async function runOnce({ reason = '定时', config, state, force = false } = {}) {
    const cfg = getConfig()
    const now = Date.now()
    ensurePurposeDay(state, now)
    const ctx = prepare(cfg, config, state, now)
    state.drives = ctx.drives
    state.drivesAt = now
    state.goals = ctx.goals
    state.observations = ctx.observations

    const hasEnough = ctx.materials.items.length >= config.minMaterials
      || state.pending.length > 0 || ctx.persona.hasText
    if (!hasEnough) {
      markPurposeSkip(state, { now, reason: 'materials', nextFireAt: planNextFire({ now, config, lastRunAt: state.lastRunAt, countToday: state.countToday }) })
      saveState(state)
      log.info?.(`目的（${reason}）：素材太少，改约下一次`)
      return { outcome: 'skipped-materials' }
    }

    const topics = topicWindow(now, state)
    const picked = selectPurpose({
      skipTopic: topics.seen,
      seeds: ctx.seeds, goals: ctx.goals, pending: state.pending, history: state.history,
      config, drives: ctx.drives, now, lastMasterAt: ctx.lastMasterAt,
    })
    state.lastMaterialCount = ctx.materials.items.length
    state.lastCandidateCount = picked.candidates.length
    if (!picked.purpose) {
      markPurposeSkip(state, { now, reason: 'no-candidate', nextFireAt: planNextFire({ now, config, lastRunAt: state.lastRunAt, countToday: state.countToday }) })
      saveState(state)
      log.info?.(`目的（${reason}）：这轮没选出目的，改约下一次`)
      return { outcome: 'skipped-no-candidate' }
    }

    const prompt = promptFor(cfg, config, picked.purpose, { ...ctx, candidates: picked.candidates }, state, now)
    // 投递即占今日次数（模型回合已经花钱了）；引擎随后按真结局结算
    markPurposeDelivered(state, { now, planned: picked.purpose })
    saveState(state)

    let raw = ''
    let genError = null
    try {
      log.info?.(`目的（${reason}）：${picked.purpose.text}`)
      raw = await hub.runSystemTurn('purpose', 'QQ · 主动搭话（目的回合）', prompt, { timeoutMs: 180000, noTools: true })
    } catch (error) {
      genError = error
      log.warn?.('目的：生成出错：', error?.message)
    }
    const memo = parsePurposeMemo(raw)
    const text = cleanReply(raw)
    let outcome, via = '', deliveredText = ''
    if (!text) {
      outcome = genError ? 'failed' : 'silent' // 模型有权跳过（【状态】跳过 / [沉默]），silent 不硬发
    } else if (!runningLease?.allowed() || !purposeConfig(getConfig()).enabled ||
               (!force && inQuietWindow(Date.now(), purposeConfig(getConfig()).quietStart, purposeConfig(getConfig()).quietEnd))) {
      outcome = 'quiet'
    } else if (topics.seen(text)) {
      outcome = 'duplicate'
    } else {
      const where = await deliverByCarrier(text, picked.purpose.text)
      if (where === 'pet' || where === 'already-qq') {
        via = where === 'pet' ? 'pet' : 'qq'
        deliveredText = text
        outcome = 'sent' // 气泡已推桌宠：本轮不发 QQ，正常结算次数与心情
      } else if (where === 'silent') {
        outcome = 'silent' // carrier=pet 且关闭回落（或专注模式）：静默，不硬补
      } else {
        try {
          const r = await hub.deliver(chatIdOf(cfg), text, { own: true, userText: MOOD_PREFIX, proactive: runningLease })
          via = 'qq'
          outcome = r?.status === 'sent' ? 'sent' : r?.status === 'partial' ? 'partial'
            : r?.reason === 'quiet' ? 'quiet' : r?.status === 'skipped' ? 'skipped' : 'delivery-failed'
          deliveredText = r?.deliveredText || ''
        } catch (error) {
          outcome = 'delivery-failed'
          log.warn?.('目的：投递失败：', error?.message)
        }
      }
    }
    applyPurposeOutcome(state, { now: Date.now(), config, outcome, text: deliveredText, memo, planned: picked.purpose })
    if (outcome === 'sent') {
      const matId = picked?.purpose?.sourceId || state.goals?.find((g) => g.id === picked?.purpose?.goalId)?.evidence?.[0]?.id
      if (matId) recordUsedMaterial(state, matId, Date.now())
    }
    nudgeMood(picked.purpose, outcome)
    saveState(state)
    log.info?.(`目的：回合结束 ${outcome}（今天第 ${state.countToday} 次）`)
    return { outcome, via, text: deliveredText, memo }
  }

  // 9 维驱动 → mood 单标量。mood 关闭时 nudge 自静默。
  function nudgeMood(purpose, outcome) {
    if (outcome !== 'sent') return
    const m = moodOf()
    if (!m?.nudge) return
    const table = { affectionate: 5, excited: 5, proud: 4, amused: 4, lonely: -3, bored: -2, worried: -2, envious: -2, content: 0 }
    const delta = table[purpose?.emotion]
    if (!delta) return
    try { m.nudge(delta, `主动搭话：${String(purpose?.text || '').slice(0, 20)}`) } catch {}
  }

  function inQuietWindow(now, quietStart, quietEnd) {
    if (!quietStart || !quietEnd || quietStart === quietEnd) return false
    const toMin = (hhmm) => {
      const [h, m] = String(hhmm).split(':').map(Number)
      return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : -1
    }
    const s = toMin(quietStart)
    const e = toMin(quietEnd)
    if (s < 0 || e < 0) return false
    const d = new Date(now)
    const cur = d.getHours() * 60 + d.getMinutes()
    return s > e ? (cur >= s || cur < e) : (cur >= s && cur < e)
  }

  // ---------- 追问（沿用旧 speakup 的「轻轻追一句」，同一轮主人对话只追一次） ----------
  async function maybeNudge(cfg, config, state, now = Date.now()) {
    const su = cfg.speakUp || {}
    if (!su.nudge) return false
    if (inQuietWindow(now, config?.quietStart, config?.quietEnd)) return false
    const lb = hub.lastBotToOwner || { at: 0, text: '' }
    const ownerAt = Number(hub.lastOwnerChatAt || 0)
    const quietMs = now - (lb.at || 0)
    const flag = readJson(nudgeFile(), {})
    if (!ownerAt || !lb.at || lb.at <= ownerAt) return false
    if (lb.at - ownerAt > 10 * MINUTE) return false
    if (flag.nudgedFor === lb.at || flag.nudgedOwnerAt === ownerAt) return false
    if (!/([？?]|吗|呢|嘛|没)[！!。.~～\s]*$/.test(String(lb.text || '').trim())) return false
    if (!(quietMs > 35 * MINUTE && quietMs < 90 * MINUTE)) return false
    const delivered = Array.isArray(flag.delivered) ? flag.delivered.filter(x => x?.at > now - 86400_000).slice(-12) : []
    const nextFlag = { nudgedFor: lb.at, nudgedOwnerAt: ownerAt, delivered }
    writeJson(nudgeFile(), nextFlag) // 引擎状态文件会被 normalize 洗字段，追问标记单独存
    if (Math.random() >= 0.3) return true
    const idle = Math.round(quietMs / MINUTE)
    const owner = cfg.ownerName || '主人'
    const prompt = `【系统提醒，不是${owner}说的话】你刚才跟${owner}说「${String(lb.text || '').slice(-60)}」，${owner}已经 ${idle} 分钟没回了。可以轻轻追一句（比如换个轻松话题），别催、别抱怨；觉得${owner}在忙就只回 ${SILENCE}。这一轮不能用工具，直接输出那句话。`
    try {
      const raw = await hub.runSystemTurn('purpose-nudge', 'QQ · 主动搭话（追问）', prompt, { timeoutMs: 120000, noTools: true })
      const text = cleanReply(raw)
      if (text && runningLease?.allowed() && !inQuietWindow(Date.now(), config.quietStart, config.quietEnd)
          && !topicWindow(Date.now(), state).seen(text)) {
        const r = await hub.deliver(chatIdOf(cfg), text, { own: true, userText: MOOD_PREFIX, proactive: runningLease })
        if (r?.sent > 0 && r.deliveredText) {
          delivered.push({ at: Date.now(), text: r.deliveredText.slice(0, 200) })
          writeJson(nudgeFile(), nextFlag)
        }
      }
    } catch (error) {
      log.warn?.('目的：追问出错：', error?.message)
    }
    return true
  }

  // ---------- 对外 ----------
  async function withLease(manual, run) {
    if (hub.isProactiveQuiet()) return { outcome: 'quiet' }
    const target = chatIdOf(getConfig())
    if (isMuted?.(target)) return { outcome: 'muted' }
    const lease = hub.tryStartProactive('purpose', { manual })
    if (!lease) return { outcome: 'busy' }
    runningLease = lease
    let result
    try { result = await run(); return result }
    finally { runningLease = null; lease.release(['sent', 'partial'].includes(result?.outcome)) }
  }
  async function tick() {
    const config = purposeConfig(getConfig())
    if (!config.enabled || runningLease) return
    if (hub.isProactiveQuiet()) {
      const prev = readJson(stateFile(), null)
      if (prev && prev.lastOutcome !== 'pending') {
        const state = loadState(config)
        if (prev.nextFireAt !== state.nextFireAt) saveState(state)
      }
      return { outcome: 'quiet' }
    }
    return withLease(false, tickAwake)
  }
  async function tickAwake() {
    const cfg = getConfig()
    const config = purposeConfig(cfg)
    if (!config.enabled || !cfg.ownerQQ) return
    const chatId = chatIdOf(cfg)
    if (isMuted?.(chatId)) return
    const now = Date.now()
    const state = loadState(config, now)
    // 重启会清空 hub 的短时冷却，仍需尊重持久化的最近主动发送时间。
    const { lastAckAt } = topicWindow(now, state)
    if (now - lastAckAt < 15 * MINUTE) return
    if (await maybeNudge(cfg, config, state, now)) return
    const env = {
      enabled: true, modeOk: true, dshReady: true, paused: false, ownerAllowed: true,
      busy: false, friendOk: true, budgetBlocked: false, // Aurabot 无 token 预算/好友探测服务，恒可用（留 env 位）
      ownerIdleMs: now - Math.max(lastPrivateAt(cfg), lastAckAt),
    }
    const verdict = evaluatePurposeTick({ now, config, state, env })
    if (verdict.action !== 'run') {
      if (verdict.reason !== 'waiting') markPurposeSkip(state, { now, reason: verdict.reason, nextFireAt: verdict.nextFireAt || state.nextFireAt })
      saveState(state)
      return
    }
    return runOnce({ reason: '定时', config, state })
  }

  /** 手动触发（面板「现在就让她来找我」）：跳过排程类闸门，不跳过总开关/禁言。 */
  async function fire(reason = '手动') {
    const cfg = getConfig()
    const config = purposeConfig(cfg)
    if (!config.enabled) return { outcome: 'disabled' }
    if (isMuted?.(chatIdOf(cfg))) return { outcome: 'muted' }
    if (!cfg.ownerQQ) return { outcome: 'no-owner' }
    if (cfg.dryRun) return { outcome: 'dry-run' }
    return withLease(true, () => runOnce({ reason, config, state: loadState(config), force: true }))
  }

  /** 同步返回（host.js:401 / 概览页依赖），至少含 count。 */
  function state() {
    const normalized = loadState(purposeConfig(getConfig()))
    return {
      count: normalized.countToday,
      countToday: normalized.countToday,
      day: normalized.day,
      nextFireAt: normalized.nextFireAt,
      lastOutcome: normalized.lastOutcome,
      lastPurpose: normalized.lastPurpose,
    }
  }

  /** 面板摘要（不含提示词全文）。 */
  function status() {
    const config = purposeConfig(getConfig())
    return summarizePurposeState(loadState(config), { config })
  }

  /** 零副作用预览：真收素材、真拼提示词，但不写状态、不生成、不投递。 */
  function preview() {
    const cfg = getConfig()
    const config = purposeConfig(cfg)
    const now = Date.now()
    const state = structuredClone(loadState(config, now))
    const ctx = prepare(cfg, config, state, now)
    const lastMasterAt = ctx.lastMasterAt
    const picked = selectPurpose({
      skipTopic: topicWindow(now, state).seen,
      seeds: ctx.seeds, goals: ctx.goals, pending: state.pending, history: state.history,
      config, drives: ctx.drives, now, lastMasterAt,
    })
    const prompt = picked.purpose ? promptFor(cfg, config, picked.purpose, { ...ctx, candidates: picked.candidates }, state, now) : ''
    return {
      stats: ctx.materials.stats,
      materials: ctx.materials.items.map((m) => ({ kind: m.kind, source: m.source, who: m.who, text: m.text })),
      drives: ctx.drives,
      goals: ctx.goals.slice(0, 5).map((g) => ({ owner: g.owner, domain: g.domain, intent: g.intent, confidence: g.confidence, risk: g.risk, status: g.status })),
      candidates: picked.candidates.map((c) => ({ owner: c.goalOwner, need: c.need, action: c.action, text: c.text, confidence: c.confidence, risk: c.risk })),
      selected: picked.purpose && { text: picked.purpose.text, need: picked.purpose.need, action: pAction(picked.purpose), owner: picked.purpose.goalOwner, confidence: picked.purpose.confidence },
      prompt,
    }
  }
  const pAction = (p) => p.action || ''

  /** 每轮系统提示词里的驱动提示（零风险的提示层对接：只影响语气倾向，不改变工具与权限）。 */
  function drivesRule() {
    const cfg = getConfig()
    if (cfg.enabled === false) return ''
    if (!((cfg.ext && cfg.ext.purpose) || {}).enabled) return '' // 引擎没开就不往提示词里掺驱动
    const s = readJson(stateFile(), null)
    if (!s) return ''
    const drives = s.drives || {}
    const top = PURPOSE_NEEDS
      .map((need) => ({ need, label: NEED_LABELS[need] || need, score: Number(drives[need]) || 0 }))
      .filter((x) => x.score >= 0.35)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
    if (!top.length) return ''
    return `（你最近心里比较想要：${top.map((t) => t.label).join('、')}。它会自然影响你想聊什么，不用说出来。）`
  }

  return { tick, fire, state, status, preview, run: fire, drivesRule, topicWindow }
}


export function purposeResult(r) {
  const outcome = r?.outcome || 'no-result'
  const messages = {
    sent: r?.via === 'pet' ? '桌宠气泡已推送' : 'QQ 网关已接收',
    partial: '只发出部分内容，请检查发送日志',
    duplicate: '同一话题今天说过了，未重复发送',
    silent: '她这次决定不说话', muted: '主人开启了禁言', disabled: '目的引擎未开启',
    quiet: '正在睡眠或免打扰时段，未发送', busy: '正在处理其他主动消息，请稍后再试',
    'dry-run': '试运行模式，未发送', 'no-owner': '还未设置主人账号',
    failed: '生成失败', 'delivery-failed': '未获得投递回执', skipped: '发送被跳过',
    'skipped-materials': '积攒的素材还不够', 'skipped-no-candidate': '没有合适的话题',
  }
  return { ok: outcome === 'sent', outcome, message: messages[outcome] || '没有成功投递' }
}
