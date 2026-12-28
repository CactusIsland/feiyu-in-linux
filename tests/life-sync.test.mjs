// node --test tests/life-sync.test.mjs
// 合成时钟和内存文件。使用实际身体、房间、生活流程、共享适配器，不加载生产插件或外部数据。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { runInNewContext } from 'node:vm'
import { currentMoodValue, moodLabel } from '../aurabot-src/src/features/companion.js'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace(/^export default /gm, 'const plugin = ').replace(/^export /gm, '')
  .replaceAll('import.meta.url', "'file:///fixture/module.mjs'")
const code = {
  body: read('modules/life-state/index.mjs'), room: read('modules/room/index.mjs'),
  kitchen: read('modules/room/lifestyle.mjs'), shared: read('aurabot-src/src/core/fish-life.mjs'),
}
const at = (clock, day = 28) => Date.parse('2026-12-' + day + 'T' + clock + ':00+08:00')
const noop = () => {}
const minute = 60_000

function setup(clock, { settings = {}, auto = {}, existing, day, followBody = true } = {}) {
  const root = '/fixture/plugins-data/aurabot'
  const bodyFile = root + '/modules-data/life-state/state.json'
  const roomDir = root + '/modules-data/room'
  const t = { now: at(clock, day), files: existing || new Map(), commands: {}, timers: {}, contexts: {}, routes: {}, actions: [], gifs: [] }
  const config = { ownerQQ: '1', ext: { 'life-state': settings } }
  t.files.set(root + '/config.json', JSON.stringify(config))
  if (!existing) t.files.set(roomDir + '/home-life.json', JSON.stringify({
    auto: { enabled: true, routine: 'schedule', lastRoutine: '', step: 0, nextAt: 0, pauseUntil: 0, ...auto }, dishes: {}, pantry: {},
  }))
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [t.now])) }
    static now() { return t.now }
  }
  function vm(src, extra = {}) {
    return runInNewContext(src, {
      ...extra, Date: Clock, URL, fileURLToPath: url=>url.pathname, process: { env: { DSH_HOME: '/fixture' } }, join: posix.join,
      createRequire: () => noop, mkdirSync: noop, existsSync: file => t.files.has(file),
      readFileSync: file => { if (!t.files.has(file)) throw Error('fixture missing'); return t.files.get(file) },
      writeFileSync: (file, value) => t.files.set(file, value),
      renameSync: (a, b) => {
        if(t.blockWrite && b===bodyFile) throw Error('synthetic write failure')
        t.files.set(b, t.files.get(a)); t.files.delete(a)
      },
    }, { timeout: 2000 })
  }
  t.shared = vm(code.shared + '\n;({dayPlan,quietNow,scheduleText,commonState})', { currentMoodValue, moodLabel })
  const modules = {
    pet: { dispatch: async a => t.actions.push(a) }, 'pet-shot': { sendGif: async a => t.gifs.push(a) },
  }
  const api = (id, opts) => ({
    core: { dayPlan: t.shared.dayPlan, http: { query: () => ({}), body: async req => req.payload } },
    config: () => config, use: key => modules[key], dataDir: () => root + '/modules-data/' + id, settings: () => opts,
    context: fn => { t.contexts[id] = fn },
    command: cmd => { t.commands[cmd.name] = (arg, msg = { kind: 'private', userId: '1', chatId: 'private:1' }) => cmd.run(arg, msg) },
    route: (path, fn) => { t.routes[id + path] = fn }, every: (_, fn, label) => { t.timers[label] = fn },
    on: noop, later: noop, tool: noop, defineTool: tool => tool, rule: noop, log: { info: noop, warn: text => {
      if (!(t.blockWrite && text.includes('synthetic write failure'))) assert.fail(text)
    }},
  })
  const body = vm(code.body + '\n;plugin')
  t.life = modules['life-state'] = body.setup(api('life-state', { ...body.defaults, ...settings }))
  const createLifestyle = vm(code.kitchen + '\n;createLifestyle')
  const room = vm(code.room + '\n;plugin', { createLifestyle })
  t.room = modules.room = room.setup(api('room', { ...room.defaults, followBody }))
  t.request = (path, payload) => t.routes[path]({ headers: {}, method: payload ? 'POST' : 'GET', socket: { remoteAddress: '127.0.0.1' }, payload })
  t.saved = () => JSON.parse(t.files.get(bodyFile))
  t.home = async () => (await t.request('room/home')).auto
  t.scene = async () => (await t.request('room/state')).room
  t.context = () => t.contexts['life-state']({ chat: { kind: 'private' } })
  t.tick = t.timers['小家自主生活']
  return t
}

test('午间小睡跨重启沿用同一结束时刻，三个入口一同静默，到点安静醒来', async () => {
  const t=setup('12:35')
  assert.match(await t.commands['小睡'](),/12:55/)
  assert.equal(t.life.nextWakeAt(),at('12:55'))
  assert.equal(t.shared.quietNow(),true)
  assert.equal((await t.scene()).mode,'sleep')
  const p=setup('12:45',{existing:t.files})
  assert.equal(p.life.isAsleep(),true)
  assert.equal(p.shared.quietNow(),true)
  assert.match(await p.commands['小睡']('1小时'),/12:55/)
  assert.equal(p.saved().sleepOverride.until,at('12:55'))
  p.now=at('12:55')-1
  assert.equal(p.shared.quietNow(),true)
  p.now+=1
  assert.equal(p.shared.quietNow(),false)
  assert.equal(p.life.state().asleep,false)
  assert.equal((await p.scene()).mode,'idle')
  assert.equal(p.saved().lastWake,at('12:55'))
  assert.equal(p.saved().sleepOverride,undefined)
  assert.equal(p.gifs.length,0)
})

test('主人提前叫醒后旧小睡时间不会再次改动状态，夜间仍受固定勿扰约束',async()=>{
  const t=setup('13:00')
  assert.match(await t.commands['小睡']('半小时'),/13:30/)
  t.now=at('13:06')
  await t.commands['起床']()
  t.now=at('13:30')
  assert.equal(t.life.state().lastWake,at('13:06'))
  assert.equal(t.shared.quietNow(),false)
  t.now=at('23:25')
  assert.match(await t.commands['小睡']('10分钟'),/明天.*09:00/)
  t.now=at('23:36')
  assert.equal(t.shared.quietNow(),true)
  assert.equal(t.life.state().asleep,true)
  assert.equal(t.life.nextWakeAt(),at('09:00',29))
  t.now=at('09:00',29)
  assert.equal(t.life.state().asleep,false)
})

test('小睡只接受主人私聊，时长输入有边界，拒绝时不改身体',async()=>{
  const t=setup('12:25')
  for(const msg of [
    {kind:'group',userId:'1',chatId:'group:demo'},
    {kind:'private',userId:'other',chatId:'private:1'},
    {kind:'private',userId:'1',chatId:'private:other'},null
  ]) assert.match(await t.commands['小睡']('10',msg),/主人私聊/)
  for(const arg of ['-3','0','3.5','181','4小时','1小时90分','睡到明年']) {
    assert.match(await t.commands['小睡'](arg),/分钟/)
    assert.equal(t.life.isAsleep(),false)
  }
  assert.match(await t.commands['小睡']('１小时 ３０ 分钟'),/13:55/)
  assert.equal(t.life.nextWakeAt(),at('13:55'))
})

test('时段配置不自动入睡时，小睡仍可按时结束',async()=>{
  const t=setup('15:00',{settings:{sleepStart:'08:00',sleepEnd:'08:00'}})
  assert.match(await t.commands['小睡']('1'),/15:01/)
  assert.equal(t.shared.quietNow(),true)
  t.now=at('15:01')
  assert.equal(t.life.state().asleep,false)
  assert.equal(t.shared.quietNow(),false)
})

test('身体无法落盘时不向页面和小镇报告虚假的小睡或起床',async()=>{
  const t=setup('13:10')
  t.blockWrite=true
  assert.match(await t.commands['小睡']('20'),/没能保存/)
  assert.equal(t.life.isAsleep(),false)
  assert.equal(t.shared.quietNow(),false)
  assert.notEqual((await t.scene()).mode,'sleep')
  t.blockWrite=false
  await t.commands['小睡']('20')
  t.blockWrite=true
  assert.equal((await t.request('room/action',{do:'wake'})).ok,false)
  assert.equal(t.life.isAsleep(),true)
  assert.equal(t.shared.quietNow(),true)
  assert.equal((await t.scene()).mode,'sleep')
})

for (const [clock, asleep] of [['08:59', false], ['23:29', true]]) {
  for (const first of ['身体', '房间', '家', 'context', 'state', 'home', 'petstate']) {
    test(clock + ' 跨界后先读 ' + first + '，定时器尚未执行，所有视图一致', async () => {
      const t = setup(clock)
      t.now += 66_000
      // 小镇仅能看到写入前的快照，须独立判断边界，不能依靠 QQ 先访问。
      assert.equal(t.saved().asleep, !asleep)
      assert.equal(t.shared.quietNow(), asleep)
      assert.match(t.shared.commonState(), asleep ? /睡着，作息安排 睡眠中/ : /醒着，作息安排 起床/)
      if (first === 'context') assert.equal(t.context().includes('正在睡觉'), asleep)
      else if (first === 'state') assert.equal(t.life.state().asleep, asleep)
      else if (first === 'home') assert.equal((await t.home()).phase === '睡眠中', asleep)
      else if (first === 'petstate') assert.equal((await t.request('room/petstate')).do, asleep ? 'sleep' : 'wake')
      else if (first === '身体') assert.match(await t.commands[first](), asleep ? /现在在睡/ : /现在醒着/)
      else assert.equal((await t.commands[first]()).split(/她现在|现在她/)[1].split('。')[0].includes('床上睡觉'), asleep)
      assert.equal(t.saved().asleep, asleep)
      assert.equal(t.life.state()[asleep ? 'sleepSince' : 'lastWake'], t.now - 6000)
      assert.equal((await t.scene()).mode === 'sleep', asleep)
      const count = t.actions.length
      t.timers['作息边界']()
      t.room.syncBody()
      assert.equal(t.actions.length, count)
      assert.equal(t.gifs.length, 0)
    })
  }
}

test('小家定时器先到时，身体同步和自主生活不会互相覆盖睡醒动作', async () => {
  const t = setup('08:50')
  t.now = at('09:00')
  t.tick()
  assert.equal((await t.request('room/petstate')).do, 'wake')
  assert.equal((await t.home()).current, '刚刚醒来')
  assert.equal((await t.scene()).mode, 'idle')
  t.now = at('09:03')
  t.tick()
  assert.equal((await t.scene()).room, 'bath')
})

test('仅走进卧室仍醒着，显式睡觉和起床才改变身体', async () => {
  const t = setup('14:00', { auto: { enabled: false } })
  await t.commands['桌宠']('去卧室')
  t.now += 60 * minute
  t.room.syncBody()
  assert.equal(t.life.state().asleep, false)
  assert.equal((await t.scene()).room, 'bedroom')
  assert.equal((await t.scene()).mode, 'idle')
  assert.match(await t.commands['房间'](), /在卧室里休息，醒着/)
  await t.commands['桌宠']('睡觉')
  assert.equal(t.shared.quietNow(), true)
  assert.equal((await t.scene()).mode, 'sleep')
  await t.request('room/action', { do: 'wake' })
  assert.equal(t.shared.quietNow(), false)
  assert.equal((await t.scene()).mode, 'idle')
  assert.equal((await t.home()).enabled, false)
})

test('白天手动叫醒后取消 20 分钟等待，保留操作保护期，三分钟后回到日程', async () => {
  const t = setup('11:00')
  await t.commands['睡觉']()
  t.now += 5 * minute
  t.tick()
  assert.equal((await t.home()).nextAt, t.now + 20 * minute)
  await t.commands['起床']()
  assert.equal((await t.home()).current, '刚刚醒来')
  assert.equal((await t.home()).phase, '上午专注时间')
  t.now += 2 * minute
  t.tick()
  assert.equal((await t.scene()).mode, 'idle')
  t.now += minute
  t.tick()
  assert.equal((await t.home()).lastRoutine, 'focus')
  assert.equal((await t.scene()).mode, 'work')
  assert.equal(t.life.mealHistory().entries.length + t.gifs.length, 0)
})

test('重启和手动唤醒不解除自主生活暂停，不篡改固定流程', async () => {
  const pauseUntil = at('14:20')
  const t = setup('14:00', { auto: { pauseUntil, routine: 'companion' } })
  await t.commands['睡觉']()
  const p = setup('14:10', { existing: t.files })
  assert.equal(p.shared.quietNow(), true)
  assert.equal(p.life.nextWakeAt(), at('09:00', 29))
  await p.commands['起床']()
  p.now += 5 * minute
  p.tick()
  const a = await p.home()
  assert.equal(a.pauseUntil, pauseUntil)
  assert.equal(a.routine, 'companion')
  assert.equal(a.current, '刚刚醒来')
  p.now = pauseUntil
  p.tick()
  assert.equal((await p.home()).lastRoutine, 'companion')
})

test('手动提前唤醒仅改变睡眠，夜间固定勿扰保留至 09:00', async () => {
  const t = setup('02:00')
  await t.commands['起床']()
  assert.equal(t.life.isAsleep(), false)
  assert.equal(t.shared.quietNow(), true)
  assert.match(t.shared.commonState(), /醒着，作息安排 临时醒来/)
  t.now = at('09:00')
  assert.equal(t.shared.quietNow(), false)
  t.now = at('23:30')
  assert.equal(t.shared.quietNow(), true)
  assert.match(t.shared.commonState(), /睡着/)
  assert.equal(t.life.state().asleep, true)
})

test('缩短身体睡眠不能缩短固定勿扰，延长睡眠会扩大勿扰', () => {
  const t = setup('08:30', { settings: { sleepStart: '0：30', sleepEnd: '8:00' } })
  assert.equal(t.shared.scheduleText(), '00:30-08:00')
  assert.equal(t.life.state().asleep, false)
  assert.equal(t.shared.quietNow(), true)
  t.now = at('23:30')
  assert.equal(t.life.state().asleep, false)
  assert.equal(t.shared.quietNow(), true)
  const u = setup('09:20', { settings: { sleepStart: '22:00', sleepEnd: '9：30' } })
  assert.equal(u.shared.quietNow(), true)
  u.now = at('09:30')
  assert.equal(u.shared.quietNow(), false)
  assert.equal(u.life.state().asleep, false)
})

test('缺少身体快照时保持静默，同一时间睡醒的设置允许手动长期睡眠', () => {
  const t = setup('11:00', { settings: { sleepStart: '00:00', sleepEnd: '00:00' } })
  assert.equal(t.shared.quietNow(t.now, null), true)
  assert.equal(t.shared.quietNow(t.now, {}), true)
  assert.equal(t.shared.quietNow(t.now, { asleep: true }), true)
  t.life.sleep()
  t.now += 1440 * minute
  assert.equal(t.shared.quietNow(), true)
  assert.equal(t.life.nextWakeAt(), 0)
  t.life.wake()
  assert.equal(t.shared.quietNow(), false)
})
