// 结构化实体/偏好卡与事实版本 —— 用户模块（Aurabot 扩展接口 v1）
//
// 解决两个痛点：
//  1) 扁平文本回忆不区分 entity/slot，问「我喜欢什么」容易撞到别人的偏好；
//  2) 新旧事实同时留在库里互相打架（换城市/改习惯/换称呼），支持 supersede 标注旧事实 validTo 过期；
//  3) 主人私聊精简注入当前有效卡片（<= 260 字），群聊严格只读 scope='public' 公开卡片。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { installOwnerCommands } from './owner-controls.mjs'
import { sourceTime, revision, sources, unsupported, sameSubject, slotRevisions } from './evidence.mjs'
import { join } from 'node:path'

const DSH = process.env.DSH_HOME || '/root/.dsh'
const PD = join(DSH, 'plugins-data', 'aurabot')
const FILE = join(PD, 'modules-data', 'fact-cards', 'cards.json')
const MEM_FILE = join(PD, 'memories.json')
const CRED = join(DSH, '.credentials.yaml')
const HOUR = 3600_000

function readJson(p, d) { try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return d } }
function writeJson(p, o) {
  try {
    mkdirSync(join(PD, 'modules-data', 'fact-cards'), { recursive: true, mode: 0o750 })
    const t = p + '.tmp'
    writeFileSync(t, JSON.stringify(o, null, 2), { encoding: 'utf8', mode: 0o640 })
    renameSync(t, p)
    return true
  } catch { return false }
}
function qwenKey() {
  try {
    const t = readFileSync(CRED, 'utf8')
    const m = t.match(/QWEN_TOKEN_PLAN_CN_API_KEY:\s*(\S+)/)
    return m ? m[1].replace(/['"]/g, '').trim() : ''
  } catch { return '' }
}

export const VALID_SLOTS = [
  '账号关联',
  '平台状态',
  '称呼身份',
  '食物偏好',
  '作息习惯',
  '兴趣爱好',
  '禁忌',
  '所在城市',
  '在忙的事',
  '环境设定',
  '人际关系',
  '设定目标',
  '特征',
]
const VALID_SLOT_SET = new Set(VALID_SLOTS)

const SLOT_SYNONYMS = {
  居住城市: '所在城市', 常住城市: '所在城市', 居住地: '所在城市', 所在地: '所在城市', 现居城市: '所在城市', 城市: '所在城市',
  饮食偏好: '食物偏好', 口味偏好: '食物偏好', 饮食习惯: '食物偏好', 饮食: '食物偏好', 口味: '食物偏好', 喜欢吃的: '食物偏好',
  睡眠习惯: '作息习惯', 作息时间: '作息习惯', 作息: '作息习惯', 睡觉习惯: '作息习惯',
  忌口: '禁忌', 饮食禁忌: '禁忌', 不能吃: '禁忌',
  称呼: '称呼身份', 身份: '称呼身份', 身份称呼: '称呼身份',
  账号: '账号关联', 账号绑定: '账号关联', 微信绑定: '账号关联', QQ绑定: '账号关联',
  账号状态: '平台状态', 封禁: '平台状态', 禁言: '平台状态', 风控: '平台状态', 平台限制: '平台状态',
  爱好: '兴趣爱好', 喜好: '兴趣爱好', 喜欢做的事: '兴趣爱好',
  目标: '设定目标', 长期目标: '设定目标',
  当前状态: '在忙的事', 近期安排: '在忙的事', 最近在忙: '在忙的事',
  关系: '人际关系',
  环境: '环境设定', 设定: '环境设定', 房间设定: '环境设定', 房间: '环境设定', 小屋: '环境设定',
}

export function normalizeSlot(rawSlot, { strict = false } = {}) {
  const s = String(rawSlot || '').replace(/\s+/g, ' ').trim().slice(0, 24)
  if (!s) return strict ? '' : '特征'
  const mapped = SLOT_SYNONYMS[s] || s
  if (strict && !VALID_SLOT_SET.has(mapped)) return ''
  return mapped
}

export default {
  id: 'fact-cards',
  name: '结构化记忆卡',
  version: '1.3.0',
  api: 1,
  description: '提炼主人/自己/熟人的结构化偏好与事实槽位，强校验槽位枚举、来源过滤、双时间记录与版本链',

  defaults: {
    enabled: true,
    syncHours: 6,
    maxContextChars: 260,
  },

  setup(api) {
    let syncing = false
    const ownerQQ = () => String(api.config?.()?.ownerQQ || '')
    function normalizeEntity(entity, entityName = '') {
      const head = String(entity || '').split('|')[0].trim()
      const unwrapped = head.startsWith('person:') ? head.slice(7).trim() : head
      const cleanName = String(entityName || '').split('|')[0].trim()
      if (/^(?:owner|主人|我)$/i.test(unwrapped) || /^(?:owner|主人)$/i.test(cleanName)) return { entity: 'owner', entityName: '主人' }
      if (/^(?:self|大肥鱼)$/i.test(unwrapped) || /^(?:self|大肥鱼)$/i.test(cleanName)) return { entity: 'self', entityName: '大肥鱼' }
      const pName = unwrapped || cleanName
      if (!pName) return { entity: 'owner', entityName: '主人' }
      return { entity: `person:${pName.slice(0, 32)}`, entityName: pName.slice(0, 24) }
    }

    function isSafePublicText(val) {
      const oqq = ownerQQ()
      if (/(主人|老板|QQ|qq|密钥|密码|token|\.dsh|\/var|\/root|\d{5,12})/i.test(val)) return false
      if (oqq && val.includes(oqq)) return false
      return true
    }

    function load() {
      const st = existsSync(FILE) ? readJson(FILE, null) : { version: 1, syncedMemIds: [], cards: [] }
      if (!st || !Array.isArray(st.cards)) throw new Error('事实卡格式异常，保留原文件')
      let dirty = false
      const activeSlotWinner = new Map()
      for (const c of st.cards || []) {
        const norm = normalizeEntity(c.entity, c.entityName)
        if (c.entity !== norm.entity || c.entityName !== norm.entityName) {
          c.entity = norm.entity; c.entityName = norm.entityName; dirty = true
        }
        const normSlot = normalizeSlot(c.slot)
        if (c.slot !== normSlot) {
          c.slot = normSlot; dirty = true
        }
        if (c.scope === 'public' && (c.entity !== 'self' || !isSafePublicText(String(c.value || '')))) {
          c.scope = 'owner'; dirty = true
        }
        if (!Number(c.validTo)) {
          const key = `${c.entity}|${c.slot}`
          const prev = activeSlotWinner.get(key)
          if (prev) {
            const curTs = Number(c.updatedAt || c.validFrom) || 0
            const prevTs = Number(prev.updatedAt || prev.validFrom) || 0
            if (Boolean(c.confirmed)!==Boolean(prev.confirmed) ? !!c.confirmed : curTs >= prevTs) {
              prev.validTo = curTs || Date.now()
              activeSlotWinner.set(key, c)
            } else {
              c.validTo = prevTs || Date.now()
            }
            dirty = true
          } else {
            activeSlotWinner.set(key, c)
          }
        }
      }
      if (dirty) writeJson(FILE, st)
      return st
    }
    const save = (s) => {
      if ((s.syncedMemIds || []).length > 3000) s.syncedMemIds = s.syncedMemIds.slice(-3000)
      return writeJson(FILE, s)
    }

    function usableCard(c) {
      const index=sources(readJson(MEM_FILE,null))
      if (!index && c.evidenceIds?.length && !c.confirmed) return false
      return !unsupported(c,index,load().syncedVersions)
    }
    function activeCards(filterEntity = '') {
      const st = load()
      const ent = String(filterEntity || '').trim()
      const index=sources(readJson(MEM_FILE,null))
      return (st.cards || []).filter((c) => c && !Number(c.validTo) && (!ent || c.entity === ent || c.entityName === ent) &&
        !unsupported(c,index,st.syncedVersions))
    }

    /** 新增/合并/顶替一条结构化事实卡，禁止跨槽覆盖，记录 validFrom/validTo 与 recordedAt/invalidatedAt。 */
    const nextId = ()=>'fc-'+randomUUID().slice(0,8)
    const refresh = ()=>{try { api.use?.('memory-hybrid')?.scheduleSync?.('fact-cards') } catch {}}
    const saveError = () => ({ok:false,reason:'write',message:'写入失败，保留原记录。'})
    function upsertCard({ entity = 'owner', entityName = '', slot = '特征', value, scope = 'owner', action = 'supersede', evidenceId = '', confirmed = false, evidenceAt = 0, evidenceVersion = '' }) {
      const val = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 140)
      const sl = normalizeSlot(slot, { strict: true })
      const { entity: ent, entityName: entName } = normalizeEntity(entity, entityName)
      const sc = scope === 'public' && ent === 'self' && isSafePublicText(val) ? 'public' : 'owner'
      if (!val) return { ok: false, reason: 'empty-value', message: '内容是空的' }
      if (!sl) return { ok: false, reason: 'invalid-slot', message: `不支持的槽位「${slot}」，允许值：${VALID_SLOTS.join(' / ')}` }

      const st = load()
      st.cards = st.cards || []
      const now = Date.now()
      const existing = st.cards.find((c) => !Number(c.validTo) && c.entity === ent && c.slot === sl)

      if (existing) {
        if (existing.confirmed && !confirmed) return {ok:false,reason:'confirmed',message:'此项已经由本人确认。请让本人通过 /更正记忆 修改。'}
        if (evidenceId && evidenceAt>0 && evidenceAt < (existing.evidenceAt || existing.updatedAt || existing.validFrom || 0))
          return {ok:false,reason:'stale-evidence',message:'已有更新依据。'}
        if (action === 'merge' && existing.value !== val) {
          const merged = existing.value.includes(val) ? existing.value : `${existing.value}；${val}`.slice(0, 140)
          existing.value = merged
          if (existing.scope === 'public' && (sc!=='public' || ent !== 'self' || !isSafePublicText(merged))) {
            existing.scope = 'owner'
          }
          existing.updatedAt = now
          if (evidenceId) existing.evidenceIds = Array.from(new Set([...(existing.evidenceIds || []), evidenceId])).slice(-8)
          if (evidenceAt>0) existing.evidenceAt=evidenceAt
          if (evidenceId && evidenceVersion) existing.evidenceVersions={...existing.evidenceVersions,[evidenceId]:evidenceVersion}
          if (!save(st)) return saveError()
          try { api.use?.('memory-hybrid')?.scheduleSync?.('fact-cards') } catch {}
          return { ok: true, action: 'merged', card: existing }
        }
        if (existing.value === val && (!confirmed || existing.confirmed)) {
          if (sc!=='public') existing.scope='owner'
          existing.updatedAt = now
          if (evidenceId) existing.evidenceIds = Array.from(new Set([...(existing.evidenceIds || []), evidenceId])).slice(-8)
          if (evidenceAt>0) existing.evidenceAt=evidenceAt
          if (evidenceId && evidenceVersion) existing.evidenceVersions={...existing.evidenceVersions,[evidenceId]:evidenceVersion}
          if (!save(st)) return saveError()
          refresh()
          return { ok: true, action: 'unchanged', card: existing }
        }
        // supersede：严格只在同一 (entity, slot) 内过期旧卡片，保留双时间字段与版本链
        existing.validTo = now
        existing.invalidatedAt = now
      }

      const card = {
        id: nextId(),
        confirmed: Boolean(confirmed),
        evidenceAt: Number(evidenceAt)||now,
        entity: ent,
        entityName: entName,
        slot: sl,
        value: val,
        scope: sc,
        validFrom: now,
        validTo: 0,
        recordedAt: now,
        invalidatedAt: 0,
        supersedesId: existing ? existing.id : '',
        evidenceIds: evidenceId ? [evidenceId] : [],
        evidenceVersions: evidenceId && evidenceVersion ? {[evidenceId]:evidenceVersion} : {},
        updatedAt: now,
      }
      st.cards.push(card)
      if (!save(st)) return saveError()
      try { api.use?.('memory-hybrid')?.scheduleSync?.('fact-cards') } catch {}
      return { ok: true, action: existing ? 'superseded' : 'added', card, expiredId: existing?.id || '' }
    }

    function expireCard(entityOrId, slot = '') {
      const st = load()
      const now = Date.now()
      const normSl = slot ? normalizeSlot(slot, { strict: true }) : ''
      if (slot && !normSl) return { ok: false, expired: 0, reason: 'invalid-slot' }
      let count = 0
      for (const c of st.cards || []) {
        if (Number(c.validTo)) continue
        const matchId = c.id === entityOrId
        const matchSlot = (c.entity === entityOrId || c.entityName === entityOrId) && (!normSl || normalizeSlot(c.slot) === normSl)
        if ((matchId || matchSlot) && !c.confirmed) {
          c.validTo = now
          c.invalidatedAt = now
          count++
        }
      }
      if (count) {
        if (!save(st)) return {...saveError(),expired:0}
        try { api.use?.('memory-hybrid')?.scheduleSync?.('fact-cards') } catch {}
      }
      return { ok: true, expired: count }
    }

    async function extractViaQwen(memoriesBatch, existingActive, askFn) {
      const prompt = [
        '从下面几条长期记忆里，抽取值得沉淀成「稳定结构化档案卡」的条目（只收身份、长期偏好、忌口、作息、关系、核心设定、所在城市、当前在忙的事，不要收一次性闲聊事件）。',
        '现有有效卡片（仅供合并/更新比对）：',
        existingActive.slice(0, 25).map((c) => `${c.entity}|${c.entityName}|${c.slot}: ${c.value}`).join('\n') || '(无)',
        '',
        '待处理记忆（JSON）：',
        JSON.stringify(memoriesBatch.map((m) => ({ id: m.id, text: m.text, type: m.type, aboutName: m.aboutName || '', scope: m.scope || '' }))),
        '',
        '对每条候选都必须在 JSON 数组里给出结论：',
        '1) 值得建卡：{"memId":"...", "entity":"owner|self|person:名字", "entityName":"...", "slot":"账号关联|平台状态|称呼身份|食物偏好|作息习惯|兴趣爱好|禁忌|所在城市|在忙的事|环境设定|人际关系|设定目标", "value":"不超过40字的简洁结论", "scope":"owner|public", "action":"merge|supersede"}',
        '2) 不值得建卡：{"memId":"...", "skip":true}',
        '注意：只有关于「大肥鱼自己且无任何主人隐私/QQ号」的设定才能标 scope="public"，其余全部标 "owner"；只输出 JSON 数组，不要多余文字。',
      ].join('\n')

      if (typeof askFn === 'function') {
        const res = await askFn(prompt)
        if (!String(res || '').trim()) throw new Error('提炼返回为空')
        return res
      }
      const key = qwenKey()
      if (!key) throw new Error('未配置 qwen key')
      const r = await fetch('http://127.0.0.1:5055/compatible-mode/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'qwen3.5-flash', enable_thinking: false, max_tokens: 700, messages: [{ role: 'user', content: prompt }] }),
        signal: AbortSignal.timeout(45000),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(String(j.error?.message || `HTTP ${r.status}`))
      const content = String(j.choices?.[0]?.message?.content || '').trim()
      if (!content) throw new Error('qwen 提炼返回空内容')
      return content
    }

    async function syncFromMemories(opts = {}) {
      if (syncing || api.settings().enabled === false || api.config().memory?.enabled===false) return { ok: false, message: '跳过' }
      syncing = true
      try {
        const oqq = ownerQQ()
        const raw = readJson(MEM_FILE, null)
        const before=sources(raw)
        if (!before) return {ok:false,processed:0,applied:0,message:'未取得原始资料，保留现有卡片'}
        const items = (Array.isArray(raw) ? raw : (raw.items || [])).filter((m) => {
          if (!m || m.invalidAt || !m.text) return false
          if (/^(?:我新增了能力|我的新命令|这条是用来验证)/.test(String(m.text).trim())) return false
          // 过滤群聊或他人私聊口嗨记忆，禁止自动升格为事实卡（panel 手写除外）
          if (m.source !== 'panel') {
            const cid = String(m.chatId || '')
            const sc = String(m.scope || '')
            if (cid.startsWith('group:') || sc.startsWith('group:')) return false
            if (cid.startsWith('private:') && oqq && cid !== `private:${oqq}`) return false
            if (sc.startsWith('private:') && oqq && sc !== `private:${oqq}`) return false
          }
          return true
        })
        const st = load()
        const seen = new Set(st.syncedMemIds || [])
        const versions={...(st.syncedVersions||{})}
        let changed=false
        // Adopt an existing installation without re-sending its entire archive to a model.
        for (const id of seen) {
          const item=before.live.get(String(id))
          if (item && !versions[id] && !(sourceTime(item)>Number(st.lastSyncAt||Date.now()))) {
            versions[id]=revision(item)
            changed=true
          }
        }
        for (const c of st.cards) {
          if (!c.validTo && unsupported(c,before,versions)) {
            c.validTo=Date.now()
            c.invalidatedAt=c.validTo
            c.invalidReason='source-replaced'
            changed=true
          }
        }
        if (changed) {
          st.syncedVersions=versions
          if (!save(st)) return {...saveError(),processed:0,applied:0}
          refresh()
        }
        const originalSlots=slotRevisions(st.cards)
        const candidates = items
          .filter(m=>m.id && !before.invalid.has(String(m.id)) && (!seen.has(String(m.id)) || versions[m.id]!==revision(m)) &&
            (['fact','preference'].includes(String(m.type)) || Number(m.importance)>=0.55))
          .slice(0, Number(opts.batch) || 8)
        if (!candidates.length) return { ok: true, processed: 0, applied: 0, activeCount: activeCards().length }

        let out = ''
        try {
          out = await extractViaQwen(candidates, activeCards(), opts.askFn)
        } catch (err) {
          api.log.warn?.(`[fact-cards] 提炼失败，保留待重试：${String(err?.message || err)}`)
          return { ok: false, processed: 0, applied: 0, error: String(err?.message || err), activeCount: activeCards().length }
        }

        let parsed = null
        let parseOk = false
        try {
          const clean = String(out || '').replace(/```json|```/g, '').trim()
          const m = clean.match(/\[[\s\S]*\]/)
          parsed = JSON.parse(m ? m[0] : clean)
          if (Array.isArray(parsed)) parseOk = true
        } catch {}
        if (!parseOk) {
          api.log.warn?.('[fact-cards] 提炼结果非有效 JSON 数组，保留该批待下次重试')
          return { ok: false, processed: 0, applied: 0, error: 'JSON 解析失败', activeCount: activeCards().length }
        }

        // Model extraction is asynchronous. Reject invented ids, changed source text and revoked evidence.
        if (api.config().memory?.enabled===false || api.settings().enabled===false) return {ok:false,processed:0,applied:0,message:'已关闭'}
        const current = readJson(MEM_FILE, null)
        const currentSources=sources(current)
        if (!currentSources) return {ok:false,processed:0,applied:0,message:'依据读取失败，稍后重试'}
        const latest=currentSources.live
        const currentSlots=slotRevisions(load().cards)
        const evidence = new Map(candidates.filter(x=>{
          const v=latest.get(String(x.id))
          return x.id && v && !currentSources.invalid.has(String(x.id)) && revision(v)===revision(x)
        }).map(x=>[String(x.id),x]))
        const timeOf = sourceTime
        const ordered = parsed.filter(x=>evidence.has(String(x?.memId||'').trim()))
          .sort((a,b)=>timeOf(evidence.get(String(a.memId).trim()))-timeOf(evidence.get(String(b.memId).trim())))
        let applied = 0
        const handledIds = new Set()
        for (const it of ordered) {
          if (!it || typeof it !== 'object') continue
          const mid = String(it.memId || '').trim()
          if (!mid || handledIds.has(mid)) continue
          if (it.skip) {
            if (mid) handledIds.add(mid)
            continue
          }
          if (typeof it.value !== 'string' || !it.value.trim() || !it.slot) continue
          if (!sameSubject(it)) continue
          const slotKey=normalizeEntity(it.entity,it.entityName).entity+'\n'+normalizeSlot(it.slot,{strict:true})
          if (originalSlots.get(slotKey)!==currentSlots.get(slotKey)) {
            handledIds.add(mid)
            continue
          }
          const basis=evidence.get(mid)
          if (!timeOf(basis) && activeCards(it.entity || 'owner').some(c=>c.slot===normalizeSlot(it.slot))) {
            handledIds.add(mid)
            continue
          }
          const r = upsertCard({
            entity: it.entity || 'owner',
            entityName: it.entityName || '',
            slot: it.slot,
            value: it.value,
            scope: it.scope === 'public' && it.entity === 'self' && basis.scope === 'global' && !basis.chatId ? 'public' : 'owner',
            action: it.action === 'merge' ? 'merge' : 'supersede',
            evidenceId: mid,
            evidenceAt: timeOf(basis),
            evidenceVersion: revision(basis),
          })
          if (r.ok) applied++
          if (r.ok || r.reason === 'stale-evidence' || r.reason === 'confirmed') handledIds.add(mid)
        }

        if (!handledIds.size) {
          api.log.warn?.('[fact-cards] 提炼未返回任何有效 memId（skip 或卡片），不推进已处理队列')
          return { ok: false, processed: 0, applied, error: '无有效 memId 结论', activeCount: activeCards().length }
        }

        const stAfter = load()
        stAfter.syncedMemIds = Array.from(new Set([...(stAfter.syncedMemIds || []), ...handledIds])).slice(-3000)
        for (const id of handledIds) versions[id]=revision(evidence.get(id))
        stAfter.syncedVersions=Object.fromEntries(stAfter.syncedMemIds.filter(id=>versions[id]).map(id=>[id,versions[id]]))
        stAfter.lastSyncAt = Date.now()
        if (!save(stAfter)) return {...saveError(),processed:0,applied}
        return { ok: true, processed: handledIds.size, applied, activeCount: activeCards().length }
      } finally {
        syncing = false
      }
    }

    installOwnerCommands(api,{load,save,normalizeSlot,validSlots:VALID_SLOTS,upsertCard,nextId,refresh,usableCard})
    const authorized = where => api.config().memory?.enabled!==false && api.settings().enabled!==false &&
      where?.level==='full' && where.chat?.kind==='private' && !!ownerQQ() &&
      where.chat.chatId==='private:'+ownerQQ() && String(where.chat.userId||'')===ownerQQ()
    api.tool((where) => {
      if (!authorized(where)) return []
      return api.defineTool({
        name: 'fact_update',
        description: '更新或废止一条关于主人/自己/熟人的核心长期事实卡（如搬家、改口味、换称呼、改设定），同槽位旧事实会自动标为过时不再冲突。',
        properties: {
          entity_name: { type: 'string', description: '谁：填 主人、大肥鱼 或具体人名' },
          slot: { type: 'string', enum: VALID_SLOTS, description: '维度（固定枚举）：账号关联、平台状态、称呼身份、食物偏好、作息习惯、兴趣爱好、禁忌、所在城市、在忙的事、环境设定、人际关系、设定目标' },
          value: { type: 'string', description: '最新事实结论（废止时可省略）' },
          action: { type: 'string', description: 'replace（默认：替代旧事实）、merge（追加补充）、expire（废止）' },
          scope: { type: 'string', description: 'owner（默认，仅主人私聊可见）或 public（仅限无隐私的大肥鱼自身设定）' },
        },
        required: ['entity_name', 'slot'],
        execute: async ({ entity_name, slot, value = '', action = 'replace', scope = 'owner' }) => {
          if (!authorized(where)) return {ok:false,message:'当前记忆关闭或会话不匹配。'}
          if (where.sessionId === 'sim') return {ok:false,message:'模拟测试不会改动真实的事实卡。'}
          const en = String(entity_name || '').trim()
          const entity = /^(主人|我|owner)$/i.test(en) ? 'owner' : /^(自己|大肥鱼|self)$/i.test(en) ? 'self' : `person:${en}`
          if (action === 'expire') {
            const r = expireCard(entity, slot)
            if (!r.ok || !r.expired) return {...r,ok:false,message:r.message||'没有可废止的普通卡。本人更正过的卡请用 /撤回更正。'}
            return { ok: true, message: '旧卡片已标为过时。' }
          }
          const r = upsertCard({
            entity,
            entityName: entity === 'owner' ? '主人' : entity === 'self' ? '大肥鱼' : en,
            slot,
            value,
            scope: scope === 'public' && entity === 'self' ? 'public' : 'owner',
            action: action === 'merge' ? 'merge' : 'supersede',
          })
          if (!r.ok) return r
          return { ok: true, id: r.card.id, status: r.action, message: `事实卡已更新（${r.action}）：[${r.card.entityName}·${r.card.slot}] ${r.card.value}` }
        },
      })
    })

    // 主人私聊注入简洁有效核心卡；群聊/他人私聊严格只注入 scope='public' 自身公开设定
    api.context(({ chat } = {}) => {
      try {
        if (api.config().memory?.enabled === false || !api.settings().enabled || !chat || chat.kind === 'system') return ''
        const isOwner = ownerQQ() && chat.kind === 'private' && String(chat.userId || '') === ownerQQ() && chat.chatId==='private:'+ownerQQ()
        const cards = activeCards()
        if (!cards.length) return ''
        if (!isOwner) {
          const pub = cards.filter((c) => c.scope === 'public').slice(-4)
          if (!pub.length) return ''
          const txt = pub.map((c) => `${c.slot}：${c.value}`).join('；').slice(0, 120)
          return `【你自己的公开设定】${txt}`
        }
        const ownerCards = cards.filter((c) => c.entity === 'owner')
          .sort((a,b)=>Number(!!b.confirmed)-Number(!!a.confirmed) || b.updatedAt-a.updatedAt).slice(0,6)
        const selfCards = cards.filter((c) => c.entity === 'self').slice(-4)
        const otherCards = cards.filter((c) => c.entity !== 'owner' && c.entity !== 'self').slice(-3)
        const ordered = [...ownerCards, ...selfCards, ...otherCards]
        if (!ordered.length) return ''
        const maxC = Math.max(120, Number(api.settings().maxContextChars) || 260)
        let out = '【核心事实档案（当前有效）】'
        if (ownerCards.some(x=>x.confirmed)) out += '本人确认的内容优先于旧记录。'
        for (const c of ordered) {
          const seg = (c.confirmed ? '本人确认·' : '') + c.entityName+'·'+c.slot+'：'+c.value
          if (out.length + seg.length + 1 > maxC) break
          out += (out.endsWith('】') ? '' : '；') + seg
        }
        return out
      } catch { return '' }
    })

    const isLocal = (req) => {
      const raw = String(req?.socket?.remoteAddress || '')
      const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw
      return !ip || ['127.0.0.1', '::1'].includes(ip)
    }
    api.route('/state', async () => {
      const st = load()
      const act = activeCards()
      return { ok: true, active: act.length, expired: (st.cards || []).length - act.length, syncedMemIds: (st.syncedMemIds || []).length, lastSyncAt: st.lastSyncAt || 0 }
    })
    api.route('/cards', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403 }
      return { ok: true, active: activeCards(), allCount: (load().cards || []).length }
    })
    api.route('/sync', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403 }
      return await syncFromMemories()
    })

    api.every(Math.max(1, Number(api.settings().syncHours) || 6) * HOUR, () => { syncFromMemories().catch(() => {}) }, '结构化记忆卡增量提炼')
    api.log.info('结构化记忆卡 v1.3.0 已挂上（证据校验、主人更正与撤回）')
    return { upsertCard, expireCard, activeCards, syncFromMemories, normalizeSlot, VALID_SLOTS }
  },
}
