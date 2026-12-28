// 她的家 —— 一套 100㎡ 的房子（玄关 / 卧室 / 书房 / 客厅 / 厨房 / 卫生间 / 阳台）+ 桌宠
//
// 三件事：
//   1) 给面板/网页看：户型图点进房间，房间里点家具她就过去躺 / 坐 / 吃 / 泡澡 / 吹风；
//   2) 喂饭：面板上的 🍚 和她的 room_feed 都能喂，真扣饥饿度；
//   3) 房间里发生的事都记下来，每轮聊天前把「她现在在哪间房、在干嘛」塞进上下文；
//   4) 她自己在私聊里也能查、能控：room_state / room_log / room_pet / room_feed / room_house。

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createLifestyle } from './lifestyle.mjs'

const DSH = process.env.DSH_HOME || '/root/.dsh'
const P = DSH + '/plugins-data/aurabot'
const PUB = fileURLToPath(new URL('./public/', import.meta.url))
const TZ = 'Asia/Shanghai'
const AUTH_COOKIE = 'dsh_panel'
const LOGIN_PAGE = `<!doctype html><meta charset=utf-8><title>需要登录</title>
<body style="font-family:system-ui;background:#0d1220;color:#dfe7f5;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
<div style="text-align:center"><h2>需要先登录控制台</h2>
<p style="color:#8fa3c8">请先在 <a href="/panel/ui" style="color:#5aa9ff">/panel/ui</a> 登录，再回来打开小家。</p></div>`

/* 房子：7 个空间，面积加起来正好 100㎡ */
const HOUSE = [
  { id: 'hall', name: '玄关', area: 8, w: 2.0, d: 4.0 },
  { id: 'bedroom', name: '卧室', area: 22, w: 5.5, d: 4.0 },
  { id: 'study', name: '书房', area: 16, w: 4.0, d: 4.0 },
  { id: 'living', name: '客厅', area: 28, w: 5.6, d: 5.0 },
  { id: 'kitchen', name: '厨房', area: 12, w: 4.0, d: 3.0 },
  { id: 'bath', name: '卫生间', area: 6, w: 2.0, d: 3.0 },
  { id: 'balcony', name: '阳台', area: 8, w: 4.0, d: 2.0 },
]
const TOTAL = HOUSE.reduce((n, r) => n + r.area, 0)   // 100

const MODE_TEXT = {
  sleep: '在卧室的床上睡觉',
  work: '在书房的电脑前玩电脑',
  eat: '在厨房的餐桌边吃饭',
  sofa: '在客厅的沙发上歇着',
  bath: '在卫生间泡澡',
  balcony: '在阳台吹风发呆',
  idle: '在家里站着',
}
const MODE_ROOM = {
  sleep: 'bedroom', work: 'study', eat: 'kitchen',
  sofa: 'living', bath: 'bath', balcony: 'balcony', idle: null,
}
/* 去某处：名字 -> 房间（她用 room_pet 说「去客厅」时用） */
const ALIAS = {
  玄关: 'hall', 门口: 'hall', 门厅: 'hall',
  卧室: 'bedroom', 床: 'bedroom', 房间: 'bedroom',
  书房: 'study', 电脑: 'study', 电脑桌: 'study', 桌子: 'study',
  客厅: 'living', 沙发: 'living', 电视: 'living',
  厨房: 'kitchen', 餐桌: 'kitchen', 饭桌: 'kitchen', 冰箱: 'kitchen',
  卫生间: 'bath', 浴室: 'bath', 厕所: 'bath', 浴缸: 'bath',
  阳台: 'balcony',
}

function readJson(p, d) { try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return d } }
function writeJson(p, o) { try { writeFileSync(p, JSON.stringify(o, null, 2)) } catch {} }
function send(res, code, buf, type, cache) {
  try {
    const h = { 'content-type': type }
    h['cache-control'] = cache || 'no-cache'
    res.writeHead(code, h)
    res.end(buf)
  } catch {}
}
const CACHE_ASSET = 'public, max-age=604800, immutable'

function hhmm(ts) {
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: TZ })
  } catch { return '' }
}
function ago(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 60) return s + ' 秒'
  const m = Math.round(s / 60)
  if (m < 60) return m + ' 分钟'
  const h = Math.floor(m / 60)
  return h + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : '')
}

/** @type {import('../aurabot').AurabotModule} */
export default {
  id: 'room',
  name: '她的家',
  version: '3.3.0',
  api: 1,
  description: '她的一套 100㎡ 小房子（玄关/卧室/书房/客厅/厨房/卫生间/阳台）：点家具她就过去，房间里的事都会记下来，聊天时她知道，也能自己操控她',

  defaults: {
    enabled: true,
    contextRoom: true,
    followBody: true,
  },

  settings: [
    { key: 'contextRoom', label: '聊天时告诉她现在在哪间房、在干嘛', type: 'switch', hint: '每轮只塞一两句，不报数字' },
    { key: 'followBody', label: '作息到点她自己回卧室上床', type: 'switch', hint: '配合「作息与身体」模块：说睡就躺到床上，醒了自动起来' },
  ],

  setup(api) {
    const DIR = api.dataDir ? api.dataDir() : join(P, 'modules-data/room')
    try { mkdirSync(DIR, { recursive: true }) } catch {}
    const EV_FILE = join(DIR, 'events.json')
    const SCENE_FILE = join(DIR, 'scene.json')
    const LIVE_FILE = join(DIR, 'live.json')
    const ACT_FILE = join(DIR, 'action.json')
    const EV_MAX = 120
    const LIVE_TTL = 45_000

    const roomName = (id) => (HOUSE.find((r) => r.id === id) || {}).name || '家里'
    const isRoom = (id) => HOUSE.some((r) => r.id === id)

    /* ---------------- 房间状态 ---------------- */
    let scene = readJson(SCENE_FILE, { mode: 'idle', room: 'hall', since: Date.now(), by: 'init', at: Date.now() })
    if (!MODE_TEXT[scene.mode]) scene.mode = 'idle'
    if (!isRoom(scene.room)) scene.room = MODE_ROOM[scene.mode] || 'hall'
    if (!(Number(scene.since) > 1e12)) scene.since = Date.now()
    const sceneSave = () => writeJson(SCENE_FILE, scene)

    function setScene(mode, by, note, room) {
      const m = MODE_TEXT[mode] ? mode : 'idle'
      const r = isRoom(room) ? room : (MODE_ROOM[m] || scene.room)
      const changed = m !== scene.mode || r !== scene.room
      scene = {
        mode: m,
        room: r,
        since: changed ? Date.now() : scene.since,
        by: by || 'system',
        at: Date.now(),
      }
      sceneSave()
      if (changed && note) logEvent(note, by)
      return scene
    }

    /* ---------------- 事件流水 ---------------- */
    let events = readJson(EV_FILE, [])
    if (!Array.isArray(events)) events = []
    events = events.filter((e) => e && e.at).slice(-EV_MAX)

    function logEvent(text, src) {
      const t = String(text || '').trim().slice(0, 140)
      if (!t) return null
      const last = events[events.length - 1]
      if (last && last.text === t && Date.now() - last.at < 4000) return last
      const e = { at: Date.now(), text: t, src: src || 'room' }
      events.push(e)
      if (events.length > EV_MAX) events = events.slice(-EV_MAX)
      writeJson(EV_FILE, events)
      return e
    }

    /* ---------------- 页面心跳 ---------------- */
    let live = readJson(LIVE_FILE, { at: 0, open: false })
    const liveOpen = () => Boolean(live && live.open && live.at && Date.now() - live.at < LIVE_TTL)

    /* ---------------- 给页面下指令 ---------------- */
    let lastAct = readJson(ACT_FILE, { at: 0, do: 'jump' })
    function setAct(a) {
      lastAct = { ...a, at: Date.now() }
      writeJson(ACT_FILE, lastAct)
      return lastAct
    }
    let lastCmdAt = 0
    let lastFeedAt = 0
    let lastMealSeen = null

    function feedRice(src, food, clip) {
      const what = String(food || '白米饭').trim().slice(0, 24) || '白米饭'
      const source = ['owner', 'ai', 'body'].includes(src) ? src : 'owner'
      const recipe = homeLife.findRecipe(what)
      const animation = clip || recipe?.clip || '吃午餐'
      const life = api.use('life-state')
      if (!life?.feed) return '身体模块暂时没接上，等会儿再喂吧。'
      const reply = life.feed(undefined, {
        src: source, food: what, recipeId: recipe?.id || 'other', clip: animation, replyGif: false,
      })
      lastFeedAt = Date.now()
      lastMealSeen = Number(life?.state?.()?.lastMeal) || lastFeedAt
      const note = source === 'body' ? '自主生活：自己吃了一份' + what
        : source === 'ai' ? '我给她准备了' + what : '主人给她喂了' + what
      if (source !== 'body') setAct({ do: 'eat', room: 'kitchen', clip: animation, text: what })
      if (scene.mode === 'eat' && scene.room === 'kitchen') logEvent(note, source)
      setScene('eat', source, note, 'kitchen')
      return reply || note
    }

    function bodyAction(key) {
      const body = api.use('life-state')
      if (typeof body?.[key] !== 'function') throw new Error('身体状态尚未同步')
      body[key]()
    }
    function command(action, where, text, source = 'ai') {
      lastCmdAt = Date.now()
      const a = String(action || '').trim()
      const low = a.toLowerCase()
      const target = String(where || '').trim()
      const goRoom = ALIAS[target] || (isRoom(target) ? target : '')

      if (low === 'sleep' || a === '睡' || a === '睡觉') {
        bodyAction('sleep')
        setAct({ do: 'sleep', room: 'bedroom', clip: homeLife.sleepClip() })
        setScene('sleep', source, '她走回卧室睡觉了', 'bedroom')
        return '她走回卧室，躺到床上睡了'
      }
      if (low === 'work' || a === '工作' || a === '玩电脑' || a === '电脑') {
        setAct({ do: 'work', room: 'study' })
        setScene('work', 'ai', '她被我安排去书房坐到电脑前', 'study')
        return '她走进书房，坐到电脑前开始玩了'
      }
      if (low === 'eat' || a === '吃饭' || a === '吃' || a === '去吃饭') {
        setAct({ do: 'eat', room: 'kitchen' })
        setScene('eat', 'ai', '她被我喊去厨房餐桌边吃饭了', 'kitchen')
        return '她走进厨房，在餐桌边吃起来了'
      }
      if (low === 'sofa' || a === '沙发' || a === '躺沙发') {
        setAct({ do: 'sofa', room: 'living' })
        setScene('sofa', 'ai', '她窝到客厅沙发上去了', 'living')
        return '她走进客厅，窝到沙发上歇一会儿'
      }
      if (low === 'bath' || a === '泡澡' || a === '洗澡' || a === '浴室') {
        setAct({ do: 'bath', room: 'bath' })
        setScene('bath', 'ai', '她去卫生间泡澡了', 'bath')
        return '她进卫生间泡澡去了'
      }
      if (low === 'balcony' || a === '阳台' || a === '吹风') {
        setAct({ do: 'balcony', room: 'balcony' })
        setScene('balcony', 'ai', '她去阳台吹风了', 'balcony')
        return '她去阳台吹风了'
      }
      if (low === 'feed' || a === '喂饭' || a === '喂') return feedRice(source, text)
      if (low === 'wake' || a === '醒' || a === '起床' || a === '站' || a === '站起来') {
        bodyAction('wake')
        setAct({ do: 'wake', room: scene.room })
        setScene('idle', source, '她被叫起来了', scene.room)
        return '她站起来了'
      }
      if (low === 'say') {
        const t = String(text || '').trim().slice(0, 40)
        if (!t) return '要让她说什么？'
        setAct({ do: 'say', text: t })
        logEvent('我让她在家里说「' + t + '」', 'ai')
        return '她在家里冒出了一句「' + t + '」'
      }
      if (low === 'go' || a.startsWith('去') || a === '过去') {
        const want = goRoom || ALIAS[String(text || '').trim()] || 'living'
        if (!isRoom(want)) return '家里没这个地方（有：' + HOUSE.map((r) => r.name).join('、') + '）'
        // 走进卧室不等于执行睡觉命令。
        const modes = { bedroom: 'idle', study: 'work', kitchen: 'eat', living: 'sofa', bath: 'bath', balcony: 'balcony' }
        setAct({ do: 'go', room: want })
        setScene(modes[want] || 'idle', 'ai', '她走到' + roomName(want) + '去了', want)
        return '她走到' + roomName(want) + '去了'
      }
      const simple = { pat: '被摸头', walk: '溜达', jump: '跳一下' }
      if (simple[low]) {
        setAct({ do: low })
        logEvent('我让她' + simple[low], 'ai')
        return '她' + simple[low] + '去了'
      }
      setAct({ do: 'jump' })
      logEvent('我让她跳了一下', 'ai')
      return '她跳了一下'
    }

    /* ---------------- 文字化 ---------------- */
    function sceneLine() {
      if (api.settings().followBody) api.use('life-state')?.state?.()
      const since = Number(scene.since) || 0
      const label = scene.mode === 'idle' && scene.room === 'bedroom' ? '在卧室里休息，醒着' : MODE_TEXT[scene.mode]
      if (!since || since < 1e12) return label
      return label + '（' + hhmm(since) + ' 开始，' + ago(since) + '）'
    }
    function openLine() { return liveOpen() ? '房间页开着' : '房间页没开' }

    function recentEvents(n, withinMs, skipPage) {
      const cut = Date.now() - (withinMs || 6 * 3600_000)
      return events.filter((e) => e.at >= cut && (!skipPage || e.src !== 'page')).slice(-n)
    }

    function houseLine() {
      return '她的家 ' + TOTAL + '㎡：' + HOUSE.map((r) => r.name + ' ' + r.area).join(' · ')
    }

    function houseText() {
      const desc = {
        hall: '入户门、鞋柜、换鞋凳、衣帽架，一进门就是这儿',
        bedroom: '双人床、床头柜、衣柜、地毯，朝西的窗',
        study: '电脑桌、显示器、人体工学椅、整面书架',
        living: '沙发、茶几、电视柜、落地灯、书架，家里最大的房间',
        kitchen: 'L 型灶台、水槽、双头灶、冰箱、小餐桌和两张高脚凳',
        bath: '浴缸、马桶、洗手台、镜子、洗衣机',
        balcony: '小圆桌、藤椅、一排绿植、玻璃栏杆，能看见夜里的城市',
      }
      const lines = ['她的家一共 ' + TOTAL + '㎡。']
      for (const r of HOUSE) lines.push('- ' + r.name + ' ' + r.area + '㎡（' + r.w + '×' + r.d + ' 米）：' + (desc[r.id] || ''))
      lines.push('现在她' + sceneLine() + '。')
      return lines.join('\n')
    }

    function stateText() {
      const life = api.use('life-state')
      const st = (life && life.state && life.state()) || {}
      const hasLife = Boolean(life && life.state)
      const lines = []
      lines.push('家：' + houseLine() + '。')
      lines.push('她现在' + sceneLine() + '，' + openLine() + '。')
      if (hasLife) {
        const energy = Math.round(Number(st.energy) || 0)
        const hunger = Math.round(Number(st.hunger) || 0)
        lines.push('身体：精力 ' + energy + '/100，肚子 ' + hunger + '/100' + (st.asleep ? '，作息上正在睡' : '') + '。')
      }
      const evs = recentEvents(6, 6 * 3600_000, true)
      if (evs.length) {
        lines.push('最近发生：')
        evs.forEach((e) => lines.push('- ' + hhmm(e.at) + ' ' + e.text))
      } else {
        lines.push('最近没有发生什么。')
      }
      return lines.join('\n')
    }

    /* ---------------- 上下文 ---------------- */
    let active = true
    api.onDispose?.(() => { active = false })
    function ownerPrivate(chat) {
      const owner = String(api.config().ownerQQ || '')
      return active && !!owner && chat?.kind === 'private' &&
        String(chat.userId) === owner && chat.chatId === 'private:' + owner
    }
    // 仅供主人私聊和已通过鉴权的面板预览。
    function contextLine() {
      if (!api.settings().contextRoom) return ''
      // 仅当房间页正开着、或最近 15 分钟内有主人/AI 主动房间互动时才注入，避免后台自动做饭状态绑架正常聊天
      const manualEvs = recentEvents(EV_MAX, 15 * 60_000, true).filter((e) => e.src === 'owner' || e.src === 'ai').slice(-2)
      if (!liveOpen() && !manualEvs.length) return ''
      const bits = ['（小家状态：你现在' + sceneLine() + '，' + openLine() + '。']
      if (manualEvs.length) bits.push('刚才 ' + manualEvs.map((e) => hhmm(e.at) + ' ' + e.text).join('；') + '。')
      bits.push('对方没问小家就别主动提，需要互动再调 room_act / room_info。）')
      return bits.join('')
    }
    api.context(({ chat } = {}) => ownerPrivate(chat) ? contextLine() : '')

    /* ---------------- 鉴权（复用 panel 的 dsh_panel cookie） ---------------- */
    const ROOM_DSH_HOME = process.env.DSH_HOME || '/var/lib/dsh'
    const PANEL_DIR = join(ROOM_DSH_HOME, 'plugins-data/aurabot/modules-data/panel')
    const AUTH_FILE = join(PANEL_DIR, 'auth.json')
    const SECRET_FILE = join(PANEL_DIR, 'secret')
    const panelSecret = () => {
      const a = readJson(AUTH_FILE, null)
      if (a && a.secret) return String(a.secret)
      try { return readFileSync(SECRET_FILE, 'utf8').trim() } catch { return '' }
    }
    const signPanel = (p) => createHmac('sha256', panelSecret()).update(p).digest('hex').slice(0, 32)
    const cookieOf = (req) => {
      for (const part of String(req?.headers?.cookie || '').split(';')) {
        const i = part.indexOf('=')
        if (i > 0 && part.slice(0, i).trim() === AUTH_COOKIE) return decodeURIComponent(part.slice(i + 1).trim())
      }
      return ''
    }
    const who = (req) => {
      const raw = cookieOf(req)
      if (!raw) return null
      const [b, s] = raw.split('.')
      if (!b || !s) return null
      let p
      try { p = Buffer.from(b, 'base64url').toString() } catch { return null }
      const want = signPanel(p)
      if (s.length !== want.length || !timingSafeEqual(Buffer.from(s), Buffer.from(want))) return null
      const [u, exp] = p.split('|')
      return Number(exp) > Date.now() ? u : null
    }
    const isDirectLoopback = (req) => {
      const h = req?.headers || {}
      if (h['x-forwarded-for'] || h['x-forwarded-proto'] || h['x-forwarded-host']) return false
      const addr = String(req?.socket?.remoteAddress || '')
      return /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(addr)
    }
    const isAllowed = (req) => isDirectLoopback(req) || Boolean(who(req))
    const denyPage = (res) => api.core.http.send(res, 401, LOGIN_PAGE, 'text/html; charset=utf-8')
    const denyApi = (res) => api.core.http.send(res, 401, { ok: false, message: '未登录' })

    // Additive home simulation routes; the original room contracts remain intact.
    const homeLife = createLifestyle({api, dir: DIR, getScene: () => scene,
      setScene, setAct: (action) => { lastCmdAt = Date.now(); return setAct(action) }, feedRice, logEvent, getLastCommand: () => lastCmdAt})
    api.route('/home', async (req, res) => {
      if (!isAllowed(req)) return denyApi(res)
      try {
        if (String(req.method).toUpperCase() !== 'POST') return homeLife.snapshot()
        const origin = req.headers?.origin
        if (origin) {
          const allowedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim()
          if (new URL(origin).host !== allowedHost) return send(res, 403, JSON.stringify({ok:false,error:'跨站请求已拒绝'}), 'application/json')
        }
        const body = await api.core.http.body(req)
        return homeLife.handle(body)
      } catch (error) {
        send(res, 400, JSON.stringify({ok:false,error:String(error.message || '操作失败').slice(0,120)}), 'application/json; charset=utf-8')
      }
    })

    /* ---------------- 页面接口 ---------------- */
    api.route('/', async (req, res) => {
      if (!isAllowed(req)) return denyPage(res)
      try { send(res, 200, readFileSync(join(PUB, 'index.html')), 'text/html; charset=utf-8') }
      catch { send(res, 500, 'room.html missing', 'text/plain') }
    })
    api.route('/room.js', async (req, res) => {
      if (!isAllowed(req)) return denyApi(res)
      try { send(res, 200, readFileSync(join(PUB, 'room.js')), 'application/javascript; charset=utf-8') } catch { send(res, 404, '', 'text/plain') }
    })
    api.route('/house.js', async (req, res) => {
      if (!isAllowed(req)) return denyApi(res)
      try { send(res, 200, readFileSync(join(PUB, 'house.js')), 'application/javascript; charset=utf-8') } catch { send(res, 404, '', 'text/plain') }
    })
    api.route('/room.jpg', async (req, res) => {
      if (!isAllowed(req)) return denyApi(res)
      try { send(res, 200, readFileSync(join(PUB, 'room.jpg')), 'image/jpeg', CACHE_ASSET) } catch { send(res, 404, '', 'text/plain') }
    })
    api.route('/pet', async (req, res) => {
      if (!isAllowed(req)) return denyApi(res)
      const q = api.core.http.query(req) || {}
      const name = String(q.f || '')
      if (!/^[\w\u4e00-\u9fa5（）() \-]+\.webm$/.test(name)) return send(res, 400, '', 'text/plain')
      const p = join(PUB, 'pet', name)
      if (!existsSync(p)) return send(res, 404, '', 'text/plain')
      send(res, 200, readFileSync(p), 'video/webm', CACHE_ASSET)
    })

    api.route('/live', async (req, res) => {
      if (!isAllowed(req)) return denyApi(res)
      let b = {}
      try { b = await api.core.http.body(req) } catch {}
      const wasOpen = liveOpen()
      const mode = MODE_TEXT[b.mode] ? b.mode : null
      const room = isRoom(b.room) ? b.room : null
      const closing = b.open === false
      live = {
        at: Date.now(),
        open: !closing,
        mode: mode || scene.mode,
        room: room || scene.room,
        view: String(b.view || 'room').slice(0, 12),
        clip: String((closing ? live.clip : b.clip) || '').slice(0, 40),
      }
      writeJson(LIVE_FILE, live)
      // 心跳只汇报页面正在展示的内容。旧标签页和预览不能盖掉真实的睡醒状态。
      const bodyAsleep = api.settings().followBody ? api.use('life-state')?.state?.()?.asleep : undefined
      const conflicts = bodyAsleep === true ? mode !== 'sleep' || room !== 'bedroom'
        : bodyAsleep === false && mode === 'sleep'
      if (!closing && !conflicts && (mode || room) && Date.now() - lastCmdAt > 8000) {
        if ((mode && mode !== scene.mode) || (room && room !== scene.room)) setScene(mode || scene.mode, 'owner', null, room || scene.room)
      }
      if (closing) logEvent('房间页关掉了', 'page')
      else if (!wasOpen) logEvent('有人打开了房间页', 'page')
      return { ok: true, mode: scene.mode, room: scene.room, since: scene.since }
    })

    api.route('/event', async (req, res) => {
      if (!isAllowed(req)) return denyApi(res)
      let b = {}
      try { b = await api.core.http.body(req) } catch {}
      const text = String(b.text || '').trim().slice(0, 140)
      const src = ['owner', 'ai', 'body', 'page'].includes(b.src) ? b.src : 'owner'
      if (text) logEvent(text, src)
      return { ok: true }
    })

    function currentMood() {
      const live = api.use('mood')?.state?.()?.value
      if (Number.isFinite(live)) return live
      // 内置模块重载的短暂空档只取数值，使用同一衰减规则。
      try {
        const snapshot = readJson(join(process.env.AURABOT_DATA_DIR || P, 'mood.json'), null)
        return api.lib('features/companion.js').currentMoodValue(snapshot, api.config().mood?.halfLifeHours)
      } catch { return 60 }
    }
    api.route('/state', async (req, res) => {
      if (!isAllowed(req)) return denyApi(res)
      const life = api.use('life-state')
      const st = (life && life.state && life.state()) || {}
      let lastImg = ''
      try {
        const files = readdirSync(P + '/imagegen').filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
        const newest = files.map((f) => ({ f, t: statSync(P + '/imagegen/' + f).mtimeMs })).sort((a, b) => b.t - a.t)[0]
        lastImg = newest ? newest.f : ''
      } catch {}
      const know = readJson(P + '/modules-data/bili-study/knowledge.json', { items: [] })
      const items = know.items || []
      const lastVideo = items[items.length - 1] || {}
      const diary = readJson(P + '/diary.json', { history: [] })
      const lastDiary = (diary.history || [])[(diary.history || []).length - 1] || {}
      return {
        ok: true, now: Date.now(),
        mood: currentMood(), moodReason: '',
        energy: Math.round(Number(st.energy) || 0),
        hunger: Math.round(Number(st.hunger) || 0),
        asleep: typeof st.asleep === 'boolean' ? st.asleep : null,
        sleepSince: Number(st.sleepSince) || 0,
        lastWake: Number(st.lastWake) || 0,
        lastMeal: Number(st.lastMeal) || 0,
        lastVideo: { title: lastVideo.title || '', up: lastVideo.up || '', at: lastVideo.at || 0 },
        lastDiary: { text: String(lastDiary.text || '').slice(0, 240), at: lastDiary.at || 0 },
        lastImage: lastImg, videoCount: items.length,
        house: { total: TOTAL, rooms: HOUSE },
        room: { mode: scene.mode, room: scene.room, roomName: roomName(scene.room), since: scene.since, by: scene.by, open: liveOpen(), liveAt: live.at },
        events: recentEvents(12).map((e) => ({ at: e.at, text: e.text, src: e.src })),
        text: stateText(),
      }
    })

    api.route('/petstate', async (req, res) => {
      if (!isAllowed(req)) return denyApi(res)
      if (api.settings().followBody) api.use('life-state')?.state?.()
      return { ok: true, ...lastAct }
    })
    api.route('/action', async (req, res) => {
      if (!isAllowed(req)) return denyApi(res)
      const q = api.core.http.query(req) || {}
      let b = {}
      try { b = await api.core.http.body(req) } catch {}
      const act = String(b.do || q.do || 'jump')
      try {
        const msg = command(act, b.where || q.where, b.text || q.text, 'owner')
        return { ok: true, message: msg, action: lastAct }
      } catch {
        return { ok: false, error: '小家和身体还没同步好，请稍后再试。' }
      }
    })
    api.route('/feed', async (req, res) => {
      if (!isAllowed(req)) return denyApi(res)
      let b = {}
      try { b = await api.core.http.body(req) } catch {}
      return { ok: true, message: feedRice('owner', b.what || b.food), action: lastAct }
    })
    api.route('/ctx', async (req, res) => { if (!isAllowed(req)) return denyApi(res); return { ok: true, ctx: contextLine() } })

    /* ---------------- 工具 ---------------- */
    function ownerTool(def) {
      const builder = ({ chat, level, sessionId }) => {
        if (level === 'chat' || !ownerPrivate(chat)) return []
        return api.defineTool({
          ...def,
          // 生成期间可能切换主人或重载模块，执行前再检查一次。
          execute: (args, exec) => {
            if (!ownerPrivate(chat)) return { ok: false, message: '请在当前主人私聊里操作小家。' }
            if (sessionId === 'sim' && def.name === 'room_act') return { ok: false, message: '模拟测试不会实际操作小家。' }
            return def.execute(args, exec)
          },
        })
      }
      builder.declaredToolName = def.name
      api.tool(builder)
    }
    ownerTool({
      name: 'room_info',
      description: '查看 100㎡ 七间房小家的信息。kind 可选：state(她现在在哪/状态/最近几件事，默认) / house(户型与7间房介绍) / log(近期家里事件日志)。',
      properties: {
        kind: {
          type: 'string',
          enum: ['state', 'house', 'log'],
          description: '查看类型，默认 state',
        },
        limit: {
          type: 'number',
          description: 'kind=log 时看几条，默认 10，最多 40',
        },
      },
      required: [],
      execute: async ({ kind = 'state', limit } = {}) => {
        const k = String(kind || 'state').trim().toLowerCase()
        if (k === 'house') return { ok: true, message: houseText() }
        if (k === 'log') {
          const n = Math.max(1, Math.min(40, Number(limit) || 10))
          const evs = recentEvents(n, 7 * 24 * 3600_000)
          if (!evs.length) return { ok: true, message: '家里还没记下什么事。' }
          return { ok: true, message: evs.map((e) => hhmm(e.at) + ' ' + e.text).join('\n') }
        }
        return { ok: true, message: stateText() }
      },
    })

    ownerTool({
      name: 'room_act',
      description: '控制小家里的那个她做动作或喂饭：睡/工作/吃饭/沙发/泡澡/阳台/站起/去某间房/摸头/溜达/跳/说一句话/喂饭（会真降饥饿回精力）。',
      properties: {
        action: {
          type: 'string',
          description: 'sleep 卧室睡 / work 书房玩电脑 / eat 厨房吃饭 / sofa 客厅沙发 / bath 泡澡 / balcony 阳台 / wake 站起 / go 去某间房 / pat 摸头 / walk 溜达 / jump 跳 / say 说话 / feed 喂饭',
        },
        where: { type: 'string', description: 'action=go 时填房间：玄关 / 卧室 / 书房 / 客厅 / 厨房 / 卫生间 / 阳台' },
        text: { type: 'string', description: 'action=say 时填她说的话；action=feed 时填喂的食物（默认白米饭）' },
      },
      required: ['action'],
      execute: async ({ action, where, text }) => {
        const msg = command(action, where, text)
        const a = String(action || '').trim().toLowerCase()
        return { ok: true, message: (a === 'feed' || a === '喂' || a === '喂饭') ? msg + '（她已去厨房餐桌边）' : msg }
      },
    })

    /* ---------------- 命令 ---------------- */
    // 宿主也会转发主人在群内的命令，小家信息和操作只在主人私聊开放。
    function ownerCommand({ name, desc, run }) {
      api.command({
        name,
        desc: '主人私聊 · ' + desc,
        run: async (arg, msg) => {
          if (!ownerPrivate(msg)) return '请在主人私聊里查看或操作小家。'
          if (msg.simulated && (name === '桌宠' || name === '口味')) return '模拟测试不会实际操作小家。'
          return run(String(arg || '').trim())
        },
      })
    }
    ownerCommand({ name: '三餐', desc: '/三餐 只看今天，可加“昨天”或“近七天”', run: homeLife.mealReport })
    ownerCommand({ name: '厨房', desc: '/厨房，查看餐柜、食材及下一餐建议', run: homeLife.kitchenReport })
    ownerCommand({ name: '口味', desc: '/口味 常吃、少做或随意，后接菜名', run: homeLife.tasteCommand })

    ownerCommand({
      name: '房间',
      desc: '/房间 —— 看她在家里的哪儿、在干什么、最近发生了什么',
      run: async () => stateText(),
    })
    ownerCommand({
      name: '家',
      desc: '/家 —— 看她家多大、有几间房',
      run: async () => houseText(),
    })
    ownerCommand({
      name: '房间日志',
      desc: '/房间日志 [条数] —— 家里最近发生的事',
      run: async (arg) => {
        const n = Math.max(1, Math.min(40, Number(String(arg || '').trim()) || 10))
        const evs = recentEvents(n, 7 * 24 * 3600_000)
        return evs.length ? evs.map((e) => hhmm(e.at) + ' ' + e.text).join('\n') : '家里还没记下什么事。'
      },
    })
    ownerCommand({
      name: '桌宠',
      desc: '/桌宠 睡|坐|吃|沙发|泡澡|阳台|醒|喂|摸|去客厅|说xxxx —— 操控家里的她',
      run: async (arg) => {
        const a = String(arg || '').trim()
        if (!a) return '要她干嘛？睡 / 坐 / 吃 / 沙发 / 泡澡 / 阳台 / 醒 / 喂 / 去客厅 / 说句话'
        if (/^说/.test(a)) return command('say', null, a.slice(1))
        if (/^喂/.test(a)) return command('feed', null, a.slice(1), 'owner')
        if (/^去/.test(a)) return command('go', a.slice(1) || '客厅')
        return command(a, null, null, 'owner')
      },
    })

    /* ---------------- 规则 ---------------- */
    api.rule((kind) => kind !== 'private' ? '' : (api.settings().contextRoom
      ? '你有100㎡七间房小家(/room/)。如果有「小家状态」提示，那是当前实况，别照念。查细况/户型/日志用 room_info，控制动作或喂饭用 room_act。'
      : '你有100㎡七间房小家(/room/)。查状况/户型/日志用 room_info，控制动作或喂饭用 room_act。'))

    /* ---------------- 跟身体联动 ---------------- */
    let lastAsleep = null
    function syncBody(force = false) {
      const life = api.use('life-state')
      const st = life?.state?.()
      if (!st) return
      const asleep = Boolean(st.asleep)
      const lm = Number(st.lastMeal) || 0
      const fed = lastMealSeen !== null && lm > lastMealSeen
      lastMealSeen = lm
      const firstSync = lastAsleep === null
      const changed = !firstSync && lastAsleep !== asleep
      lastAsleep = asleep
      if (api.settings().followBody) {
        if (asleep && (force || changed || scene.mode !== 'sleep' || scene.room !== 'bedroom' ||
            (firstSync && lastAct.clip !== homeLife.sleepClip()))) {
          lastCmdAt = Date.now()
          setAct({ do: 'sleep', room: 'bedroom', clip: homeLife.sleepClip() })
          setScene('sleep', 'body', st.sleepOverride?.asleep ? '她回卧室睡觉了' : '作息到点了，她回卧室睡觉了', 'bedroom')
          homeLife.syncSleep(true)
        } else if (!asleep && (force || changed || scene.mode === 'sleep')) {
          lastCmdAt = Date.now()
          setAct({ do: 'wake', room: scene.room })
          setScene('idle', 'body', '睡醒了，她自己从床上起来了', scene.room)
          homeLife.syncSleep(false)
        }
      }
      if (fed && !asleep && Date.now() - lastFeedAt > 6000) {
        const food = st.lastMealFood || '白米饭'
        const src = st.lastMealSource || 'owner'
        const note = (src === 'body' ? '她自己吃了' : src === 'ai' ? '我给她准备了' : '主人给她喂了') + food
        setAct({ do: 'eat', room: 'kitchen', clip: st.lastMealClip || '吃白饭' })
        if (scene.mode === 'eat' && scene.room === 'kitchen') logEvent(note, src)
        setScene('eat', src, note, 'kitchen')
      }
    }
    api.every(30_000, () => syncBody(), '房间跟身体同步')
    try { syncBody() } catch {}
    api.log.info?.('她的家已挂上（100㎡ / 7 间 / room_state · room_house · room_log · room_pet · room_feed）')
    return { syncBody }
  },
}
