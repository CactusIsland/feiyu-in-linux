// node --test tests/voice-context.test.mjs
// 实际宿主的工具注册、命令、上下文和热重载。所有账号、时间、文件和面板会话均为内存样例。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { parseMessageEvent } from '../aurabot-src/src/chat/inbound.js'
import { defineTool } from '../aurabot-src/src/tools/tools.js'
import { dayPlan } from '../aurabot-src/src/core/fish-life.mjs'
import { currentMoodValue, moodLabel } from '../aurabot-src/src/features/companion.js'

const at = Date.parse('2026-12-28T14:00:00+08:00')
const hour = 3600_000
const message = (type, id) => parseMessageEvent({ message_type: type, user_id: id, group_id: 3, message: '/房间' }, '4')
const owner = message('private', 1)
const peer = message('private', 2)
const group = message('group', 1)
const system = { kind: 'system', chatId: 'system:purpose' }
const noop = () => {}
const code = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace(/^export default /gm, 'const plugin = ').replace(/^export /gm, '')
  .replaceAll('import.meta.url', "'file:///fixture/src/core/module.mjs'")

async function fixture() {
  const root = '/fixture/plugins-data/aurabot'
  const dataDir = (...parts) => posix.join(root, ...parts)
  const files = new Map()
  const t = { now: at, cfg: { ownerQQ: '1', mood: { enabled: true, halfLifeHours: 3 }, modules: {}, ext: {} } }
  const writeJson = (f, v) => files.set(f, JSON.stringify(v))
  const readJson = (f, fallback) => files.has(f) ? JSON.parse(files.get(f)) : typeof fallback === 'function' ? fallback() : fallback
  t.setMood = v => writeJson(dataDir('mood.json'), v)
  t.save = () => writeJson(dataDir('config.json'), t.cfg)
  t.save()
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [t.now])) }
    static now() { return t.now }
  }
  const vm = (expr, extra = {}) => runInNewContext(expr, {
    ...extra, Date: Clock, URL, Buffer, createHmac, timingSafeEqual, defineTool, dataDir, readJson, writeJson,
    join: posix.join, fileURLToPath: url => url.pathname, pathToFileURL, createRequire: () => noop,
    process: { env: { DSH_HOME: '/fixture' } },
    readFileSync: f => { if (!files.has(f)) throw Error('fixture missing'); return files.get(f) },
    writeFileSync: (f, v) => files.set(f, v), renameSync: (a, b) => { files.set(b, files.get(a)); files.delete(a) },
    readdirSync: () => [], existsSync: f => files.has(f), mkdirSync: noop,
    setInterval: () => ({}), setTimeout: () => ({}), clearInterval: noop, clearTimeout: noop,
  }, { timeout: 3000 })

  const companion = vm(code('aurabot-src/src/features/companion.js') + '\n;({createMood,currentMoodValue,moodLabel})')
  t.shared = vm(code('aurabot-src/src/core/fish-life.mjs') + '\n;({commonState,qqPersona,townPersona})', companion)
  const mood = vm(code('aurabot-src/src/modules/mood/index.js') + '\n;plugin', companion)
  const life = vm(code('modules/life-state/index.mjs') + '\n;plugin')
  const createLifestyle = vm(code('modules/room/lifestyle.mjs') + '\n;createLifestyle')
  const room = vm(code('modules/room/index.mjs') + '\n;plugin', { createLifestyle })
  // 把本地模块作为已载入的定义交给真实宿主，给扩展接口补上正常扫描时的模块路径。
  const local = def => ({ ...def, setup: api => def.setup({
    ...api, route: (path, handler) => api.route('/ext/' + def.id + path, handler),
  }) })
  const createModules = vm(code('aurabot-src/src/core/modules.js') +
    "\n;libCache.set('features/companion.js', companion); createModules", { companion })
  const log = { child: () => log, info: noop, debug: noop, warn: (...msg) => assert.fail(msg.join(' ')), error: (...msg) => assert.fail(msg.join(' ')) }
  const host = t.host = createModules({
    ctx: {}, version: 'fixture', getConfig: () => t.cfg, setConfig: cfg => { t.cfg = cfg; t.save() },
    core: { dayPlan, http: { query: () => ({}), body: async req => req.payload, send: (_, status) => ({ status }) } },
    logger: log, builtins: [mood, local(life), local(room)],
  })
  await host.boot()
  assert.ok(host.has('room') && host.has('life-state') && host.has('mood'))
  t.context = chat => host.contextFor({ chat, sessionId: 'test' })
  t.tools = (chat, level = 'full') => host.buildTools({ chat, level, sessionId: 'test' })
  t.command = (name, arg, msg) => host.commands().find(cmd => cmd.name === name).run(arg, msg)
  const key = 'synthetic-local-fixture'
  writeJson(dataDir('modules-data/panel/auth.json'), { secret: key })
  const token = 'test|' + (at + 2 * hour)
  const signature = createHmac('sha256', key).update(token).digest('hex').slice(0, 32)
  const cookie = 'dsh_panel=' + Buffer.from(token).toString('base64url') + '.' + signature
  t.request = (path, payload, authenticated = true) => host.handle('/aurabot/api/ext/room/' + path, {
    headers: authenticated ? { cookie } : {}, method: payload ? 'POST' : 'GET', payload,
  })
  return t
}

test('房间页开启、最近自主事件和手动互动只影响主人私聊及已登录诊断页', async () => {
  const t = await fixture()
  assert.equal(t.context(owner), '')
  assert.equal((await t.request('ctx', null, false)).status, 401)
  await t.request('live', { open: true, mode: 'idle', room: 'living' })
  assert.match(t.context(owner), /小家状态.*房间页开着/)
  assert.equal((await t.request('ctx')).ctx, t.context(owner))
  await t.request('live', { open: false })
  assert.equal(t.context(owner), '')
  await t.command('桌宠', '去卧室', owner)
  for (let n = 0; n < 3; n++) await t.request('event', { src: 'body', text: '合成自主事件' + n })
  assert.match(t.context(owner), /小家状态.*走到卧室/)
  assert.doesNotMatch(t.context(owner), /合成自主事件/)
  for (const chat of [peer, group, system, { ...owner, chatId: 'group:3' }, { kind: 'private' }]) {
    assert.doesNotMatch(t.context(chat), /小家|卧室|房间页/)
  }
  assert.ok(t.host.rules('private').some(line => line.includes('room_info')))
  assert.ok(!t.host.rules('social').some(line => /room_(act|info)|小家/.test(line)))
  t.now += 16 * 60_000
  assert.equal(t.context(owner), '')
})

test('主人可关闭提示并继续使用工具、命令和登录后的面板操作', async () => {
  const t = await fixture()
  t.cfg.ext.room = { contextRoom: false }
  await t.request('action', { do: 'sleep' })
  assert.equal(t.host.use('life-state').isAsleep(), true)
  await t.request('action', { do: 'wake' })
  assert.equal(t.host.use('life-state').isAsleep(), false)
  assert.equal(t.context(owner), '')
  assert.equal((await t.request('ctx')).ctx, '')
  const tools = t.tools(owner)
  assert.deepEqual(Array.from(t.host.status().find(m => m.id === 'room').tools).sort(), ['room_act', 'room_info'])
  assert.equal(tools.map(x => x.name).join(','), 'room_info,room_act')
  assert.match((await tools[0].execute({ kind: 'state' })).message, /身体/)
  assert.ok((await tools[1].execute({ action: 'feed', text: '番茄炒蛋' })).ok)
  assert.match(await t.command('三餐', '', owner), /番茄炒蛋/)
  assert.match(await t.command('房间日志', '2', owner), /番茄炒蛋/)
  assert.ok((await t.request('state')).ok)
})

test('群聊、他人私聊、后台任务和身份不匹配的消息不能读写小家', async () => {
  const t = await fixture()
  await t.command('桌宠', '说合成私有事件', owner)
  assert.match(t.context(owner), /合成私有事件/)
  for (const chat of [group, peer, system, { ...owner, chatId: 'private:2' }, { ...owner, userId: '2' }, null]) {
    assert.equal(t.tools(chat, 'social').length, 0)
    assert.equal(t.tools(chat).length, 0)
    assert.doesNotMatch(t.context(chat), /合成私有事件/)
    for (const name of ['家', '房间', '房间日志', '桌宠', '三餐', '厨房', '口味']) {
      assert.match(await t.command(name, '睡觉', chat), /^请在主人私聊/)
    }
  }
  assert.equal(t.tools(owner, 'chat').length, 0)
  assert.equal(t.host.use('life-state').isAsleep(), false)
})
test('模拟的吃饭、睡觉和移动只显示提示，不改真实身体和小家',async()=>{
  const t=await fixture()
  const life=t.host.use('life-state')
  const original=JSON.stringify([life.state(),life.mealHistory(),(await t.request('state')).room])
  for(const name of ['喂饭','睡觉','小睡','起床','桌宠','口味']) {
    const answer=await t.command(name,'睡觉',{...owner,simulated:true})
    assert.match(answer,/模拟/)
  }
  const act=t.host.buildTools({chat:owner,level:'full',sessionId:'sim'}).find(x=>x.name==='room_act')
  assert.equal((await act.execute({action:'feed',text:'米饭'})).ok,false)
  assert.equal(JSON.stringify([life.state(),life.mealHistory(),(await t.request('state')).room]),original)
})

test('更换绑定或热重载后旧工具不能继续执行，新绑定可正常操作', async () => {
  const t = await fixture()
  const old = t.tools(owner)
  t.cfg.ownerQQ = '2'
  assert.equal(t.tools(owner).length, 0)
  assert.equal((await old[1].execute({ action: 'sleep' })).ok, false)
  const current = t.tools(peer)
  assert.equal(current.length, 2)
  await t.host.reload('room')
  assert.equal((await current[0].execute({})).ok, false)
  assert.equal((await current[1].execute({ action: 'sleep' })).ok, false)
  assert.equal(t.host.use('life-state').isAsleep(), false)
  assert.equal((await t.tools(peer)[1].execute({ action: 'sleep' })).ok, true)
  assert.equal(t.host.use('life-state').isAsleep(), true)
  t.cfg.ownerQQ = ''
  assert.equal(t.tools(peer).length, 0)
  assert.equal(t.context(peer).includes('小家状态'), false)
})

test('心情记录中的昵称、原因、聊天原文不写入任何提示，小家只显示即时值', async () => {
  const t = await fixture()
  for (const chatId of [owner.chatId, group.chatId, peer.chatId, '']) {
    t.setMood({ value: 10, at: t.now, reason: '合成昵称说「合成句子」', chatId })
    for (const chat of [owner, group, peer]) {
      assert.match(t.context(chat), /不太开心/)
      assert.doesNotMatch(t.context(chat), /合成昵称|合成句子/)
    }
    assert.equal(t.context(system), '')
    assert.match(t.host.use('mood').state().reason, /合成句子/)
    const card = '<!-- shared-voice -->简短自然地用中文回复。<!-- /shared-voice -->'
    for (const text of [t.shared.qqPersona(card), t.shared.townPersona(), JSON.stringify(await t.request('state'))]) {
      assert.doesNotMatch(text, /合成昵称|合成句子/)
    }
  }
})

test('心情半衰期、标签和关停设置在 QQ、小家、岛上使用同一规则', async () => {
  const t = await fixture()
  for (const [value, hours, elapsed, expected] of [[10, 3, 6, 48], [100, 1, 1, 80], [10, 1, 4, 57], [90, 3, 0, 90]]) {
    t.cfg.mood.halfLifeHours = hours
    t.save()
    const snapshot = { value, at: t.now - elapsed * hour }
    t.setMood(snapshot)
    assert.equal(currentMoodValue(snapshot, hours, t.now), expected)
    assert.equal(t.host.use('mood').current(), expected)
    assert.equal((await t.request('state')).mood, expected)
    const expectedText = '心情 ' + expected + '（' + moodLabel(expected) + '）'
    assert.ok(t.shared.townPersona().includes(expectedText))
    assert.ok(t.shared.qqPersona('').includes(expectedText))
  }
  t.cfg.mood.enabled = false
  t.save()
  assert.equal(t.context(owner), '')
  assert.doesNotMatch(t.shared.commonState(), /心情/)
  t.cfg.mood.enabled = true
  t.cfg.modules.mood = { enabled: false }
  t.save()
  await t.host.sync()
  assert.equal(t.host.has('mood'), false)
  assert.doesNotMatch(t.shared.commonState(), /心情/)
  t.setMood({ value: 10, at: t.now - 6 * hour })
  assert.equal((await t.request('state')).mood, 48)
})
