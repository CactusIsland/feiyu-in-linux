// 真实提醒与日程 —— 用户模块（Aurabot 扩展接口 v1）
//
// 兑现人设承诺：主人在意的事（面试、考试、吃药、出门、截止日期）真的去定提醒，
// 持久化存盘，24 小时内临期事项温和放进上下文，到点准时由聊天模型自然口吻或兜底文本私聊送达。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const DSH = process.env.DSH_HOME || '/root/.dsh'
const FILE = join(DSH, 'plugins-data', 'aurabot', 'modules-data', 'reminders', 'reminders.json')
const DAY = 86_400_000
const MIN = 60_000
const HOUR = 3600_000

const PAD = (n) => String(n).padStart(2, '0')
export function fmtAt(ts) {
  const d = new Date(Number(ts) || 0)
  return `${d.getFullYear()}-${PAD(d.getMonth() + 1)}-${PAD(d.getDate())} ${PAD(d.getHours())}:${PAD(d.getMinutes())}`
}
export function fmtShort(ts) {
  const d = new Date(Number(ts) || 0)
  return `${PAD(d.getMonth() + 1)}-${PAD(d.getDate())} ${PAD(d.getHours())}:${PAD(d.getMinutes())}`
}

function readJson(p, d) { try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return d } }
function writeJson(p, o) {
  try {
    mkdirSync(join(DSH, 'plugins-data', 'aurabot', 'modules-data', 'reminders'), { recursive: true, mode: 0o750 })
    const t = p + '.tmp'
    writeFileSync(t, JSON.stringify(o, null, 2), { encoding: 'utf8', mode: 0o640 })
    renameSync(t, p)
    return true
  } catch { return false }
}

const WEEK_MAP = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 0, '天': 0 }

/** 把常见中文/ISO 时间字符串解析成本地毫秒时间戳。 */
export function parseDue(input, nowMs = Date.now()) {
  const raw = String(input || '').trim()
  if (!raw) return { ok: false, error: '时间是空的' }
  if (/^\d{13}$/.test(raw)) return { ok: true, dueAt: Number(raw) }

  // 相对时间
  let m
  if (/^半\s*(?:个)?\s*小时(?:后|以后|之后)?$/.test(raw)) return { ok: true, dueAt: nowMs + 30 * MIN }
  if ((m = raw.match(/^(\d+(?:\.\d+)?)\s*(分钟|分|小时|个小时|天)(?:后|以后|之后)?$/))) {
    const val = Number(m[1])
    const mult = m[2].startsWith('分') ? MIN : m[2].includes('小时') ? HOUR : DAY
    if (val > 0 && Number.isFinite(val)) return { ok: true, dueAt: Math.round(nowMs + val * mult) }
  }

  // ISO / 常规 YYYY-MM-DD HH:MM
  if ((m = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/))) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 9), Number(m[5] ?? 0), Number(m[6] ?? 0), 0)
    if (!Number.isNaN(d.getTime())) return { ok: true, dueAt: d.getTime() }
  }

  // 提取时钟：9点 / 9点半 / 9:30 / 14点20
  let hour = 9
  let minute = 0
  let hasExplicitClock = false
  if ((m = raw.match(/(\d{1,2})\s*[:：]\s*(\d{1,2})/))) {
    hour = Number(m[1]); minute = Number(m[2]); hasExplicitClock = true
  } else if ((m = raw.match(/(\d{1,2})\s*[点时](?:\s*(半|(\d{1,2})\s*分?))?/))) {
    hour = Number(m[1])
    minute = m[2] === '半' ? 30 : Number(m[3] || 0)
    hasExplicitClock = true
  }
  if (/下午|晚上|今晚|明晚|后晚|夜里|凌晨后/.test(raw) && hour >= 1 && hour < 12) hour += 12
  if (/中午/.test(raw) && hour >= 1 && hour < 11) hour += 12
  const hasPeriodOfDay = /早|晨|中午|下午|晚|夜|凌晨/.test(raw)
  if (!hasExplicitClock && hasPeriodOfDay) {
    if (/早|晨/.test(raw)) hour = 8
    else if (/中午/.test(raw)) hour = 12
    else if (/下午/.test(raw)) hour = 15
    else if (/晚|夜/.test(raw)) hour = 20
  }
  hour = Math.min(23, Math.max(0, hour))
  minute = Math.min(59, Math.max(0, minute))

  const base = new Date(nowMs)
  let target = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hour, minute, 0, 0)
  let hasExplicitDay = false

  if ((m = raw.match(/(下(?:个)?|本|这(?:个)?)?月(?:底|末)/))) {
    hasExplicitDay = true
    const monthOffset = m[1] && m[1].startsWith('下') ? 2 : 1
    target = new Date(base.getFullYear(), base.getMonth() + monthOffset, 0, hour, minute, 0, 0)
  } else if ((m = raw.match(/(下(?:个)?|本|这(?:个)?)月\s*(\d{1,2})\s*[日号]?/))) {
    hasExplicitDay = true
    const monthOffset = m[1].startsWith('下') ? 1 : 0
    const y = base.getFullYear()
    const mo = base.getMonth() + monthOffset
    const maxDay = new Date(y, mo + 1, 0).getDate()
    target = new Date(y, mo, Math.min(maxDay, Math.max(1, Number(m[2]))), hour, minute, 0, 0)
  } else if ((m = raw.match(/(\d{1,2})\s*[月/-]\s*(\d{1,2})[日号]?/))) {
    hasExplicitDay = true
    target = new Date(base.getFullYear(), Number(m[1]) - 1, Number(m[2]), hour, minute, 0, 0)
    if (target.getTime() < nowMs - 7 * DAY) target.setFullYear(base.getFullYear() + 1)
  } else if (/大后天/.test(raw)) {
    hasExplicitDay = true; target.setDate(target.getDate() + 3)
  } else if (/后天/.test(raw)) {
    hasExplicitDay = true; target.setDate(target.getDate() + 2)
  } else if (/明天|明早|明晚|明上午|明下午/.test(raw)) {
    hasExplicitDay = true; target.setDate(target.getDate() + 1)
  } else if (/今天|今晚|今早/.test(raw)) {
    hasExplicitDay = true
  } else if ((m = raw.match(/(下?)(?:周|星期)([一二三四五六日天])/))) {
    hasExplicitDay = true
    const want = WEEK_MAP[m[2]]
    const cur = base.getDay()
    let diff = (want - cur + 7) % 7
    if (m[1] === '下') diff += 7
    else if (diff === 0 && target.getTime() <= nowMs) diff = 7
    target.setDate(target.getDate() + diff)
  }

  if (!hasExplicitDay && !hasExplicitClock && !hasPeriodOfDay) {
    return { ok: false, needClarify: true, error: '没看懂具体哪天几点（可以反问主人具体日期或时间）' }
  }

  // 如果只说了“9点/晚上8点”，而今天这个时间已经过了 >5 分钟，自动顺延到明天
  if (!hasExplicitDay && hasExplicitClock && target.getTime() <= nowMs - 5 * MIN) {
    target.setDate(target.getDate() + 1)
  }

  if (Number.isNaN(target.getTime())) return { ok: false, needClarify: true, error: '没看懂这个时间，换成 YYYY-MM-DD HH:MM 或“明天上午9点”试试' }
  return { ok: true, dueAt: target.getTime() }
}

export function advanceRepeat(dueAt, repeat, nowMs) {
  const stepDays = repeat === 'weekly' ? 7 : repeat === 'daily' ? 1 : 0
  if (!stepDays) return 0
  const d = new Date(Number(dueAt))
  while (d.getTime() <= nowMs) d.setDate(d.getDate() + stepDays)
  return d.getTime()
}

export default {
  id: 'reminders',
  name: '定时提醒',
  version: '1.0.1',
  api: 1,
  description: '答应主人的提醒事项真落盘、真准时触发：支持月度/月末时间解析、失败退避缓存与 24h 临期感知',

  defaults: {
    enabled: true,
    graceHours: 12,
    contextHours: 24,
  },

  setup(api) {
    let busy = false
    const ownerQQ = () => String(api.config?.()?.ownerQQ || '')
    const load = () => readJson(FILE, { version: 1, items: [] })
    const save = (s) => {
      if ((s.items || []).length > 400) {
        const keepPending = s.items.filter((x) => x.status === 'pending')
        const done = s.items.filter((x) => x.status !== 'pending').slice(-200)
        s.items = [...keepPending, ...done]
      }
      return writeJson(FILE, s)
    }

    function addReminder({ text, when, repeat = '', chatId = '' }) {
      const cleanText = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160)
      if (!cleanText) return { ok: false, message: '提醒内容是空的' }
      const parsed = parseDue(when)
      if (!parsed.ok) return { ok: false, needClarify: Boolean(parsed.needClarify), message: parsed.error }
      const now = Date.now()
      if (parsed.dueAt <= now - 5 * MIN) {
        return { ok: false, message: `解析出来的时间 ${fmtAt(parsed.dueAt)} 已经过去了，换个未来时间` }
      }
      const rep = ['daily', 'weekly'].includes(String(repeat || '')) ? String(repeat) : ''
      const targetChat = String(chatId || (ownerQQ() ? `private:${ownerQQ()}` : ''))
      if (!targetChat) return { ok: false, message: '还没配主人 QQ，不知道发到哪' }

      const st = load()
      st.items = st.items || []
      const dup = st.items.find((x) =>
        x.status === 'pending' &&
        x.chatId === targetChat &&
        Math.abs(Number(x.dueAt) - parsed.dueAt) <= 30 * MIN &&
        (x.text === cleanText || x.text.includes(cleanText) || cleanText.includes(x.text)),
      )
      if (dup) {
        dup.dueAt = parsed.dueAt
        dup.repeat = rep || dup.repeat
        dup.text = cleanText
        save(st)
        return { ok: true, updated: true, item: dup, when: fmtAt(dup.dueAt) }
      }

      const item = {
        id: 'rem-' + randomUUID().slice(0, 8),
        text: cleanText,
        dueAt: parsed.dueAt,
        repeat: rep,
        chatId: targetChat,
        createdAt: now,
        status: 'pending',
        remindedAt: 0,
      }
      st.items.push(item)
      save(st)
      return { ok: true, item, when: fmtAt(item.dueAt) }
    }

    function listReminders(includeDone = false) {
      const items = load().items || []
      return items
        .filter((x) => includeDone || x.status === 'pending')
        .sort((a, b) => Number(a.dueAt) - Number(b.dueAt))
    }

    function updateStatus(query, status = 'done') {
      const q = String(query || '').trim().toLowerCase()
      const st = load()
      const hit = (st.items || []).find((x) =>
        x.status === 'pending' && (String(x.id).toLowerCase() === q || String(x.text || '').toLowerCase().includes(q)),
      )
      if (!hit) return { ok: false, message: `没找到待处理的提醒「${query}」` }
      hit.status = status === 'cancelled' ? 'cancelled' : 'done'
      hit.remindedAt = Date.now()
      save(st)
      return { ok: true, item: hit }
    }

    const RETRY_DELAYS = [5 * MIN, 10 * MIN, 20 * MIN]

    async function fireItem(item, now) {
      let msg = String(item.cachedMsg || '').trim()
      if (!msg) {
        const prompt = [
          `现在是 ${fmtAt(now)}，你之前答应记住的提醒到点啦：`,
          `「${item.text}」（原定时间：${fmtAt(item.dueAt)}）`,
          '用大肥鱼自己的口吻直接发一条简短提醒（1-2 句，35 字以内，别提系统/闹钟模块），自然贴心点；只输出你要说的话。',
        ].join('\n')
        try {
          msg = String(await api.core.hub.runSystemTurn('reminder', '定时提醒', prompt, { noTools: true, timeoutMs: 60000 }) || '').trim()
        } catch {}
        if (!msg) msg = `到点了呀，别忘了：${item.text}`
        item.cachedMsg = msg.slice(0, 200)
      }
      await api.sendText(item.chatId, msg.slice(0, 200))
      return msg
    }

    async function tick(now = Date.now()) {
      if (busy || api.settings().enabled === false) return { ok: true, fired: 0 }
      busy = true
      let fired = 0
      try {
        const graceMs = Math.max(1, Number(api.settings().graceHours) || 12) * HOUR
        const st = load()
        let changed = false
        for (const it of st.items || []) {
          if (it.status !== 'pending' || Number(it.dueAt) > now) continue
          if (Number(it.nextRetryAt || 0) > now) continue
          // 超出宽限期的老过期任务不突兀补发
          if (now - Number(it.dueAt) > graceMs) {
            if (it.repeat) {
              it.dueAt = advanceRepeat(it.dueAt, it.repeat, now)
              it.attempts = 0; it.nextRetryAt = 0; it.cachedMsg = ''; it.lastError = ''
            } else {
              it.status = 'missed'
              it.remindedAt = now
            }
            changed = true
            continue
          }
          const hadCache = Boolean(it.cachedMsg)
          try {
            await fireItem(it, now)
            fired++
            it.remindedAt = now
            it.attempts = 0
            it.nextRetryAt = 0
            it.lastError = ''
            it.cachedMsg = ''
            if (it.repeat) it.dueAt = advanceRepeat(it.dueAt, it.repeat, now)
            else it.status = 'done'
            changed = true
            api.log.info?.(`[reminders] 已送达提醒：${it.text} (${fmtAt(now)})`)
          } catch (err) {
            it.attempts = (Number(it.attempts) || 0) + 1
            it.lastAttemptAt = now
            it.lastError = String(err?.message || err).slice(0, 120)
            if (!hadCache && it.cachedMsg) changed = true
            if (it.attempts >= 3) {
              if (it.repeat) {
                it.dueAt = advanceRepeat(it.dueAt, it.repeat, now)
                it.attempts = 0
                it.nextRetryAt = 0
                it.cachedMsg = ''
              } else {
                it.status = 'failed'
              }
              api.log.warn?.(`[reminders] 发送连续 3 次失败，已终止重试 ${it.id}：${it.lastError}`)
            } else {
              const backoff = RETRY_DELAYS[Math.min(it.attempts - 1, RETRY_DELAYS.length - 1)]
              it.nextRetryAt = now + backoff
              api.log.warn?.(`[reminders] 送达失败(${it.attempts}/3) ${it.id}，${Math.round(backoff / MIN)}m 后重试：${it.lastError}`)
            }
            changed = true
          }
        }
        if (changed) save(st)
        return { ok: true, fired }
      } finally {
        busy = false
      }
    }

    // 仅主人私聊提供提醒工具（防群友恶搞定闹钟）
    api.tool((where) => {
      if (!where || where.level !== 'full' || where.chat?.kind !== 'private') return []
      return [
        api.defineTool({
          name: 'reminder_set',
          description: '真的帮主人定一个定时提醒。只要你嘴上答应了「到时候提醒你」，就必须调这个工具落地；支持「明天上午9点」「2小时后」「2026-11-20 14:30」或 daily/weekly 循环。',
          properties: {
            text: { type: 'string', description: '要提醒的事，简明具体，比如「计算机网络考试」「吃药」「交周报」' },
            when: { type: 'string', description: '提醒时间，如「明天早上8点半」「30分钟后」「2026-11-20 09:00」' },
            repeat: { type: 'string', description: '可选循环周期：不填为单次，或传 daily / weekly' },
          },
          required: ['text', 'when'],
          execute: async ({ text, when, repeat }) => {
            const r = addReminder({ text, when, repeat, chatId: where.chat.chatId })
            if (!r.ok) return r
            return {
              ok: true,
              id: r.item.id,
              when: r.when,
              repeat: r.item.repeat || 'once',
              message: `${r.updated ? '已更新' : '已定好'}提醒：${r.when}（${r.item.text}）`,
            }
          },
        }),
        api.defineTool({
          name: 'reminder_list',
          description: '看现在还有哪些待提醒事项或日程。',
          properties: { include_done: { type: 'boolean', description: '是否包含已完成的，默认 false' } },
          execute: async ({ include_done = false }) => {
            const list = listReminders(Boolean(include_done))
            if (!list.length) return { ok: true, count: 0, message: '目前没有待提醒的事项。' }
            return {
              ok: true,
              count: list.length,
              message: list.slice(0, 15).map((x) => `· [${x.id}] ${fmtAt(x.dueAt)}${x.repeat ? `(${x.repeat})` : ''} [${x.status}] ${x.text}`).join('\n'),
            }
          },
        }),
        api.defineTool({
          name: 'reminder_done',
          description: '把某条待提醒事项标为已完成或取消。',
          properties: {
            query: { type: 'string', description: '提醒 id 或关键词' },
            action: { type: 'string', description: 'done（默认）或 cancel' },
          },
          required: ['query'],
          execute: async ({ query, action = 'done' }) => {
            const r = updateStatus(query, action === 'cancel' ? 'cancelled' : 'done')
            if (!r.ok) return r
            return { ok: true, message: `已处理提醒「${r.item.text}」→ ${r.item.status}` }
          },
        }),
      ]
    })

    // 24h 内临期提醒轻量注入主人私聊上下文
    api.context(({ chat } = {}) => {
      try {
        if (!api.settings().enabled || !chat || chat.kind !== 'private') return ''
        if (String(chat.userId || '') !== ownerQQ()) return ''
        const now = Date.now()
        const winMs = Math.max(1, Number(api.settings().contextHours) || 24) * HOUR
        const upcoming = listReminders(false)
          .filter((x) => x.chatId === chat.chatId && Number(x.dueAt) >= now - 2 * HOUR && Number(x.dueAt) <= now + winMs)
          .slice(0, 3)
        if (!upcoming.length) return ''
        const body = upcoming.map((x) => `${fmtShort(x.dueAt)} ${x.text}`).join('；').slice(0, 220)
        return `【即将到点的提醒（顺口关心一句，不用像闹钟报数）】${body}`
      } catch { return '' }
    })

    api.command({
      name: '提醒',
      desc: '/提醒 —— 看待提醒日程',
      run: async () => {
        const list = listReminders(false)
        if (!list.length) return '还没有待办提醒呢，直接跟我说「明天几点提醒我…」就行。'
        return '待提醒列表：\n' + list.slice(0, 10).map((x) => `· ${fmtAt(x.dueAt)} ${x.text}`).join('\n')
      },
    })

    const isLocal = (req) => {
      const raw = String(req?.socket?.remoteAddress || '')
      const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw
      return !ip || ['127.0.0.1', '::1'].includes(ip)
    }
    api.route('/state', async () => {
      const all = load().items || []
      return { ok: true, pending: all.filter((x) => x.status === 'pending').length, total: all.length, list: listReminders(false).slice(0, 20) }
    })
    api.route('/add', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403 }
      const b = await api.core.http.body(req).catch(() => ({}))
      return addReminder({ text: b?.text, when: b?.when, repeat: b?.repeat, chatId: b?.chatId })
    })
    api.route('/check', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403 }
      return tick()
    })

    api.rule((kind) => (kind === 'private'
      ? '主人在意的大事或托你记住的时间（考试、面试、吃药、出门等），如果答应了“到时候提醒你”，必须立刻调用 reminder_set 真正存下来；没调就别嘴上答应。'
      : ''))

    api.every(MIN, () => { tick().catch(() => {}) }, '定时提醒扫描')
    api.log.info('定时提醒 v1.0.1 已挂上（月度时间解析 + 失败退避与文案缓存 + 24h 临期上下文）')
    return { addReminder, listReminders, updateStatus, tick, parseDue }
  },
}
