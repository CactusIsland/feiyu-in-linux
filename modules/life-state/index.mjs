// 作息 / 精力 / 饥饿 —— 用户模块（Aurabot 扩展接口 v1）
//
// 给她一副会累、会饿、会睡的身体：
//  - 精力：醒着慢慢掉，睡觉慢慢回；
//  - 饥饿：时间越久越饿，吃饭就饱；
//  - 作息：默认 23:30 睡、09:00 醒，到点自动切换状态（不会拦她回话，只影响语气）；
//  - 每轮只注入一句很短的“身体状态”，不报数字，不额外烧 token。
//
// 面板可调作息和衰减速度；主人可以用 /身体 /喂饭 /睡觉 /起床。

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'

const HOUR = 3600_000

function clockMinutes(text, fallback) {
  const m = String(text || '').match(/(\d{1,2})[:：](\d{1,2})/)
  if (!m) return fallback
  return Math.min(23, Math.max(0, Number(m[1]))) * 60 + Math.min(59, Math.max(0, Number(m[2])))
}

// 北京时间的每日边界不依赖服务器进程的 TZ。
const DAY = 24 * HOUR
const MINUTE = 60_000
const MAX_MEALS = 42
const localDay = at => Math.floor((at + 8 * HOUR) / DAY) * DAY - 8 * HOUR
function nextClock(at, minute) {
  const t = localDay(at) + minute * MINUTE
  return t > at ? t : t + DAY
}
function schedule(settings) {
  return {
    start: clockMinutes(settings.sleepStart, 23 * 60 + 30),
    end: clockMinutes(settings.sleepEnd, 9 * 60),
  }
}
function duringSleep(at, plan, override) {
  if (override && at >= override.at && (!override.until || at < override.until)) return override.asleep
  const minute = Math.floor((at - localDay(at)) / MINUTE)
  const { start, end } = plan
  return start < end ? minute >= start && minute < end : start !== end && (minute >= start || minute < end)
}
function napMinutes(raw) {
  const arg = String(raw ?? '').normalize('NFKC').trim().replace(/\s+/g, '')
  if (!arg) return 20
  if (arg === '半小时') return 30
  const hm = arg.match(/^([1-3])小时(?:(\d{1,2})分(?:钟)?)?$/)
  const m = arg.match(/^(\d{1,3})(?:分(?:钟)?)?$/)
  if (hm && Number(hm[2]) >= 60) return null
  const total = hm ? Number(hm[1]) * 60 + Number(hm[2] || 0) : Number(m?.[1])
  return total >= 1 && total <= 180 ? total : null
}
function wakeEstimate(at, now) {
  if (!at) return '可以用 /起床 叫醒我'
  const label = new Date(at + 8 * HOUR).toISOString().slice(11,16)
  return '预计' + (localDay(at) > localDay(now) ? '明天 ' : ' ') + label + ' 醒来'
}
function amount(value, fallback) {
  return value != null && String(value).trim() && Number.isFinite(Number(value)) && Number(value) >= 0
    ? Number(value) : fallback
}

/** @type {import('../aurabot').AurabotModule} */
export default {
  id: 'life-state',
  name: '作息与身体',
  version: '1.3.0',
  api: 1,
  description: '管理精力、饥饿和睡眠。睡觉时暂停主动活动，仍可回复主人。',

  defaults: {
    enabled: true,
    energyStart: 80,
    hungerStart: 40,
    sleepStart: '23:30',
    sleepEnd: '09:00',
    energyDecayPerHour: 2.5,
    energySleepGainPerHour: 10,
    hungerGainPerHour: 3.5,
    hungerSleepGainPerHour: 1.2,
    feedHunger: 25,
    feedEnergy: 8,
    feedGif: true,
  },

  settings: [
    { key: 'enabled', label: '开启作息与身体', type: 'switch' },
    { key: 'energyStart', label: '初始精力', type: 'number', min: 0, max: 100, step: 5 },
    { key: 'hungerStart', label: '初始饥饿', type: 'number', min: 0, max: 100, step: 5 },
    { key: 'sleepStart', label: '几点睡', type: 'text', hint: '例如 23:30；跨午夜会自动处理' },
    { key: 'sleepEnd', label: '几点醒', type: 'text', hint: '例如 09:00' },
    { key: 'energyDecayPerHour', label: '醒着每小时掉多少精力', type: 'number', min: 0, max: 20, step: 0.5 },
    { key: 'energySleepGainPerHour', label: '睡觉每小时回多少精力', type: 'number', min: 0, max: 30, step: 0.5 },
    { key: 'hungerGainPerHour', label: '醒着每小时增加多少饥饿', type: 'number', min: 0, max: 20, step: 0.5 },
    { key: 'hungerSleepGainPerHour', label: '睡觉每小时增加多少饥饿', type: 'number', min: 0, max: 10, step: 0.5 },
    { key: 'feedHunger', label: '喂一次降多少饥饿', type: 'number', min: 0, max: 100, step: 5 },
    { key: 'feedEnergy', label: '喂一次回多少精力', type: 'number', min: 0, max: 50, step: 1 },
    { key: 'feedGif', label: '喂饭时发吃白饭 GIF', type: 'switch' },
  ],

  setup(api) {
    const dir = api.dataDir()
    mkdirSync(dir, { recursive: true })
    const file = () => join(dir, 'state.json')
    const cfg = () => api.settings()
    const clamp = (v) => Math.max(0, Math.min(100, Number(v) || 0))

    let state = {
      version: 1,
      at: Date.now(),
      lastTick: 0,
      energy: clamp(amount(cfg().energyStart, 80)),
      hunger: clamp(amount(cfg().hungerStart, 40)),
      asleep: false,
      sleepSince: 0,
      lastWake: 0,
      lastMeal: 0,
      lastMoodNudge: 0,
    }
    if (existsSync(file())) {
      let saved
      try { saved = JSON.parse(readFileSync(file(), 'utf8').replace(/^\uFEFF/, '')) } catch {}
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
        throw new Error('身体状态无法读取，已保留原文件')
      }
      state = { ...state, ...saved }
    }
    // 只从当前版本起记实际进食。旧版 lastMeal 继续约束间隔，不据此推测早先吃过什么。
    // 与身体数值同一次落盘；明细只给本地厨房，避免发到普通状态页或聊天上下文。
    const previous = state.mealLog
    delete state.mealLog
    const journal = {
      since: Number.isFinite(previous?.since) && previous.since > 0 ? previous.since : Date.now(),
      entries: Array.isArray(previous?.entries) ? previous.entries.slice(-MAX_MEALS) : [],
    }
    function journalRow(at, dishId, source) {
      const id = typeof dishId === 'string' && /^[a-z][a-zA-Z0-9]{0,23}$/.test(dishId) ? dishId : 'other'
      return { at, dishId: id, source: ['owner', 'ai', 'body'].includes(source) ? source : 'other' }
    }
    function recentMeals() {
      const now = Date.now()
      const cutoff = localDay(now) - 6 * DAY
      return journal.entries
        .filter(row => Number.isFinite(row?.at) && row.at >= cutoff && row.at <= now)
        .slice(-MAX_MEALS)
        .map(row => journalRow(row.at, row.dishId, row.source))
    }
    function mealHistory() {
      return { since: journal.since, entries: recentMeals() }
    }
    const save = () => {
      state.at = Date.now()
      journal.entries = recentMeals()
      const path = file()
      try {
        writeFileSync(path + '.tmp', JSON.stringify({ ...state, mealLog: journal }, null, 2), { mode: 0o600 })
        renameSync(path + '.tmp', path)
        return true
      } catch (error) {
        api.log.warn('身体状态写入失败：' + error.message)
        return false
      }
    }

    const petAnim = (text, anim) => {
      try {
        api.use('pet')?.dispatch?.({ text, anim, via: 'pet', noFallback: true, force: true, purpose: 'life' }).catch?.(() => {})
      } catch (error) {}
    }

    let pendingHunger = 0
    let pendingEnergy = 0
    api.on('activity', (a) => {
      try {
        if (!a || a.kind !== 'in' || !String(a.text || '').trim()) return
        // 干活/聊天也会消耗：每条消息一点点，10 分钟内封顶，避免群里刷屏把饥饿拉爆
        pendingHunger = Math.min(0.5, pendingHunger + 0.02)
        pendingEnergy = Math.min(0.2, pendingEnergy + 0.01)
      } catch (error) {}
    })

    const isAsleep = (at = Date.now()) => duringSleep(at, schedule(cfg()), state.sleepOverride)
    function nextWakeAt(at = Date.now()) {
      if (!isAsleep(at)) return 0
      const plan = schedule(cfg())
      const boundary = state.sleepOverride?.until
      if (boundary > at && !isAsleep(boundary)) return boundary
      return plan.start === plan.end ? 0 : nextClock(Math.max(at, boundary || 0), plan.end)
    }
    function syncBoundary() {
      // 在两次定时检查之间读取身体，也要结算同一条睡醒边界并同步小家。
      if (Boolean(state.asleep) !== isAsleep() || (state.sleepOverride?.until && Date.now() >= state.sleepOverride.until)) catchUp()
    }
    function currentState() {
      syncBoundary()
      return state
    }
    function syncRoom() {
      try { api.use('room')?.syncBody?.(true) } catch (error) { api.log.warn('同步小家失败：' + error.message) }
    }
    function catchUp() {
      const now = Date.now()
      const settings = cfg()
      const plan = schedule(settings)
      const override = state.sleepOverride
      let cursor = Math.min(now, Number(state.lastTick) || now)
      // 保留原有离线保护：超过 6 小时只结算最近 2 小时。
      if (now - cursor > 6 * HOUR) cursor = now - 2 * HOUR
      let previous = Boolean(state.asleep)
      let changedAt = now
      while (cursor < now) {
        const resting = duringSleep(cursor, plan, override)
        if (previous !== resting) changedAt = cursor
        previous = resting
        let end = Math.min(now, nextClock(cursor, plan.start), nextClock(cursor, plan.end))
        if (override?.at > cursor) end = Math.min(end, override.at)
        if (override?.until > cursor) end = Math.min(end, override.until)
        const hours = (end - cursor) / HOUR
        const energyRate = resting ? amount(settings.energySleepGainPerHour, 10) : -amount(settings.energyDecayPerHour, 2.5)
        const hungerRate = resting ? amount(settings.hungerSleepGainPerHour, 1.2) : amount(settings.hungerGainPerHour, 3.5)
        state.energy = clamp(state.energy + energyRate * hours)
        state.hunger = clamp(state.hunger + hungerRate * hours)
        cursor = end
      }
      if (override?.until && override.until <= now) delete state.sleepOverride
      const asleepNow = isAsleep(now)
      const changed = asleepNow !== Boolean(state.asleep)
      if (changed) {
        state.asleep = asleepNow
        if (previous !== asleepNow) changedAt = now
        if (asleepNow) {
          state.sleepSince = changedAt
          petAnim('困了，先眯一会儿', '原地小憩沉眠')
          api.log.info('进入睡觉状态')
        } else {
          state.lastWake = changedAt
          petAnim('醒了，伸个懒腰', '超大伸懒腰')
          api.log.info('醒来')
        }
      }
      state.lastTick = now
      if (pendingHunger || pendingEnergy) {
        state.hunger = clamp(state.hunger + pendingHunger)
        state.energy = clamp(state.energy - pendingEnergy)
        pendingHunger = 0
        pendingEnergy = 0
      }
      // 饿到 85 以上、两小时没推过心情：轻轻推到低落
      if (state.hunger > 85 && now - (Number(state.lastMoodNudge) || 0) > 2 * HOUR) {
        state.lastMoodNudge = now
        try { api.use('mood')?.nudge?.(-0.15, '饿了') } catch (error) {}
      }
      save()
      if (changed) syncRoom()
    }

    function label() {
      const e = Number(state.energy) || 0
      const h = Number(state.hunger) || 0
      const energy = e >= 80 ? '精神很好' : e >= 60 ? '还行' : e >= 35 ? '有点累' : '快撑不住了'
      const hunger = h <= 25 ? '刚吃饱' : h <= 60 ? '有点想吃东西' : h <= 85 ? '肚子饿了' : '饿得慌'
      return { energy, hunger }
    }

    function contextLine() {
      if (!cfg().enabled) return ''
      syncBoundary()
      // 仅在极端状态（真睡着/极度困倦/极度饥饿）才轻量提示，平时不往上下文里硬塞饥饿状态
      if (!state.asleep && state.hunger < 85 && state.energy > 12) return ''
      const l = label()
      return `（身体参考：${l.energy}，${l.hunger}，${state.asleep ? '正在睡觉' : '醒着'}。对方没问就别主动提饿了或做饭。）`
    }

    api.context(({ chat }) => (chat?.kind === 'system' ? '' : contextLine()))

    api.rule(() => '不要主动报精力或饥饿数值，对方没问起吃喝就别动不动扯自己饿了或正在做饭。')

    function feed(chatId, opts = {}) {
      syncBoundary()
      const food = String(opts.food || '白米饭').trim().slice(0, 24) || '白米饭'
      const source = ['body', 'ai', 'owner'].includes(opts.src) ? opts.src : 'owner'
      const clip = opts.clip || (food.includes('白米饭') ? '吃白饭' : '吃午餐')
      state.hunger = clamp(state.hunger - amount(cfg().feedHunger, 25))
      state.energy = clamp(state.energy + amount(cfg().feedEnergy, 8))
      state.lastMeal = Date.now()
      state.lastMealFood = food
      state.lastMealSource = source
      state.lastMealClip = clip
      const dishId = opts.recipeId || (food === '白米饭' ? 'rice' : 'other')
      journal.entries.push(journalRow(state.lastMeal, dishId, source))
      save()
      try { api.use('mood')?.nudge?.(0.2, '吃到' + food) } catch (error) {}
      if (!isAsleep()) {
        petAnim('开饭！' + food + '！', clip)
        // 仅对用户直接发起的 QQ 喂饭命令回复动图。自主行为和小家按钮不主动发 QQ。
        if (chatId && source === 'owner' && opts.replyGif !== false && cfg().feedGif) {
          try { api.use('pet-shot')?.sendGif?.(chatId, clip).catch?.(() => {}) } catch (error) {}
        }
      }
      return '吃饱了：精力 ' + Math.round(state.energy) + '/100，肚子 ' + Math.round(state.hunger) + '/100。'
    }

    function setManualSleep(asleep, minutes = 0) {
      catchUp()
      const previous = { ...state }
      const now = Date.now()
      const plan = schedule(cfg())
      const until = minutes ? now + minutes * MINUTE
        : plan.start === plan.end ? 0 : nextClock(now, asleep ? plan.end : plan.start)
      if (asleep || until) state.sleepOverride = { asleep, at: now, until }
      else delete state.sleepOverride
      state.asleep = asleep
      if (asleep) state.sleepSince = now
      else state.lastWake = now
      if (!save()) {
        state = previous
        throw new Error('作息暂时无法保存，已保留原来的状态')
      }
      syncRoom()
    }
    function nap(arg, msg) {
      const owner = String(api.config().ownerQQ || '')
      if (!owner || msg?.kind !== 'private' || String(msg.userId || '') !== owner ||
        msg.chatId !== 'private:' + owner) return '请在主人私聊使用。'
      const minutes = napMinutes(arg)
      if (minutes == null) return '小睡可以选 1 到 180 分钟，例如 /小睡 20分钟。不填时长默认 20 分钟。'
      syncBoundary()
      if (isAsleep()) return '已经在睡啦，' + wakeEstimate(nextWakeAt(), Date.now()) + '。'
      try { setManualSleep(true, minutes) }
      catch { return '刚才没能保存小睡时间，等会儿再试。' }
      const now = Date.now(), wakeAt = nextWakeAt(now)
      const merged = wakeAt > state.sleepOverride.until
      return (merged ? '我先眯一会儿，接着按作息睡，' : '那我眯 ' + minutes + ' 分钟，') +
        wakeEstimate(wakeAt, now) + '。想提前叫醒我就发 /起床。'
    }
    function sleep() {
      setManualSleep(true)
      petAnim('我先睡了，晚安', '原地小憩沉眠')
      return '睡了。作息：' + cfg().sleepStart + ' - ' + cfg().sleepEnd + '。'
    }
    function wake() {
      setManualSleep(false)
      petAnim('醒了，伸个懒腰', '超大伸懒腰')
      return '醒了。精力 ' + Math.round(state.energy) + '/100，肚子 ' + Math.round(state.hunger) + '/100。'
    }

    function statusText() {
      syncBoundary()
      const l = label()
      return `精力 ${Math.round(state.energy)}/100（${l.energy}），肚子 ${Math.round(state.hunger)}/100（${l.hunger}），现在${state.asleep ? '在睡' : '醒着'}；作息 ${cfg().sleepStart} - ${cfg().sleepEnd}。`
    }

    api.command({
      name: '身体',
      desc: '看她的精力、饥饿和作息',
      run: async () => statusText(),
    })
    api.command({
      name: '喂饭',
      desc: '喂她一顿白米饭；会降饥饿、回精力，可能发一张吃白饭 GIF',
      run: async (arg, msg) => msg?.simulated ? '模拟测试不会实际喂饭。' : feed(msg?.chatId),
    })
    api.command({
      name: '睡觉',
      desc: '让她去睡',
      run: async (arg, msg) => msg?.simulated ? '模拟测试不会改变作息。' : sleep(msg?.chatId),
    })
    api.command({
      name: '小睡',
      desc: '/小睡 20分钟，暂停主动活动，到点按作息恢复。只在主人私聊使用',
      run: (arg, msg) => msg?.simulated ? '模拟测试不会改变作息。' : nap(arg, msg),
    })
    api.command({
      name: '起床',
      desc: '让她起床',
      run: async (arg, msg) => msg?.simulated ? '模拟测试不会改变作息。' : wake(msg?.chatId),
    })

    api.route('/state', async () => ({ ok: true, ...currentState(), nextWakeAt: nextWakeAt(), labels: label(), sleepWindow: [cfg().sleepStart, cfg().sleepEnd] }))
    api.route('/feed', async () => feed(undefined, { replyGif: false }))
    api.route('/sleep', async () => sleep())
    api.route('/wake', async () => wake())

    api.every(10 * 60_000, catchUp, '作息与身体')
    api.every(30_000, syncBoundary, '作息边界')
    api.later(60_000, catchUp)
    catchUp()
    api.log.info('作息与身体已挂上（精力/饥饿/睡眠，只影响语气）')

    return { state: currentState, isAsleep, nextWakeAt, feed, mealHistory, sleep, wake, catchUp, statusText }
  },
}
