// 真实模块代码，手工控制时间、素材、回执。所有状态只写到当前测试的 Map。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

process.env.TZ = 'Asia/Shanghai'
const here = dirname(fileURLToPath(import.meta.url))
const root = process.env.FISH_SOURCE_ROOT
  ? resolve(process.env.FISH_SOURCE_ROOT)
  : resolve(here, '..')
const load = f => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n')
const engineSrc = load('aurabot-src/src/purpose/engine.js')
const moduleSrc = load('aurabot-src/src/purpose/module.js')
const townSrc = load('modules/town-notify/index.mjs')
const methodNames = Array.from(engineSrc.matchAll(/^export (?:const|function) (\w+)/gm), m => m[1])
const removeExports = s => s.replace(/^export /gm, '')
const owner = { kind: 'private', userId: '1', chatId: 'private:1' }
const minute = 60000
const dateAt = (clock, day = '06') => Date.parse('2030-05-' + day + 'T' + clock + ':00+08:00')
const town = '/fixture/fishbowl-town/state.json'
const notification = '/fixture/plugins-data/aurabot/modules-data/town-notify/state.json'
const purpose = '/fixture/plugins-data/aurabot/purpose/purpose-state.json'
const gossip = (text, ts, notable = false) => ({ tag: 'did', text, ts, notable })
const noop = () => {}
const loadVM = (s, env) => runInNewContext(s, env, { timeout: 2000 })

function make(clock = '11:00') {
  const t = {
    now: dateAt(clock), cfg: { ownerQQ: '1', enabled: true, dryRun: false,
      speakUp: { idleMinutes: 40 },
      ext: { purpose: { enabled: true, awakeFrom: 9, awakeTo: 24, minIntervalMinutes: 240, maxIntervalMinutes: 420, maxPerDay: 2 } } },
    settings: { enabled: true, minIntervalMinutes: 45, notableMinMinutes: 15, maxPerDay: 12 },
    answer: '我今天去市集看了小猫。', nextAck: 'sent', calls: [], pushes: [], logs: [],
    fakeFiles: new Map(), dbWrites: 0, sleep: false, muted: false,
  }
  const read = (f, fallback) => t.fakeFiles.has(f) ? JSON.parse(t.fakeFiles.get(f)) : fallback
  const write = (f, data) => { t.dbWrites++; t.fakeFiles.set(f, JSON.stringify(data)) }
  const log = { info: s => t.logs.push(s), warn: s => t.logs.push(s), error: noop, debug: noop }
  t.save = write
  t.load = read
  t.state = () => read(notification)
  t.feed = diary => write(town, { diary })
  t.advance = mins => { t.now += mins * minute }
  t.add = (text, notable = false) => t.feed([...(read(town, {}).diary || []), gossip(text, t.now - 50, notable)])
  write(notification, { lastTs: t.now - 12 * 60 * minute, sentToday: 0, lastSentAt: 0, day: '2030-05-06', recent: [] })
  t.feed([])
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [t.now])) }
    static now() { return t.now }
  }
  const vm = (s, env) => loadVM(s, { Date: Clock, structuredClone, ...env })
  t.restart = () => {
    const engine = vm(removeExports(engineSrc) + '\n;({' + methodNames.join(',') + '})')
    t.engine = engine
    const pu = vm(removeExports(moduleSrc.slice(moduleSrc.indexOf('const MINUTE ='))) + '\n;({createPurpose,purposeConfig})', {
      ...engine, dataDir: (...parts) => posix.join('/fixture/plugins-data/aurabot', ...parts),
      readJson: read, writeJson: write,
    })
    let lock
    const hub = {
      isProactiveQuiet: () => {
        const d = new Date(t.now + 8 * 60 * minute)
        const m = 60 * d.getUTCHours() + d.getUTCMinutes()
        return t.sleep || m >= 1410 || m < 540
      },
      tryStartProactive: src => {
        if (lock || hub.isProactiveQuiet() || t.muted) return null
        lock = src
        return { allowed: () => lock === src && !hub.isProactiveQuiet() && !t.muted, release: () => { lock = null } }
      },
      runSystemTurn: async (key, title, prompt, opts) => {
        t.calls.push({ key, prompt, opts })
        if (t.onGenerate) t.onGenerate()
        if (t.modelError) throw Error('fixture error')
        return t.answer
      },
      deliver: async (_, text, opts) => {
        assert(opts.proactive?.allowed())
        t.pushes.push(text)
        if (t.onDelivery) t.onDelivery()
        const status = t.nextAck
        return { status, sent: ['sent','partial'].includes(status) ? 1 : 0, deliveredText: status === 'sent' ? text : '' }
      },
      chatLogDays: () => ['fixture'],
      chatLogOf: () => [{ t: t.now - 120 * minute, chatId: owner.chatId, who: 'owner', text: '今天我想去看书和玩音乐游戏' }],
    }
    t.hub = hub
    t.pu = pu.createPurpose({ getConfig: () => t.cfg, hub, log,
      personaText: () => '很喜欢和主人聊天，听歌和玩音乐游戏。',
    })
    t.commands = new Map()
    t.routes = new Map()
    const lib = vm(townSrc.replace(/^import .*$/gm, '').replace('export default', 'const factory =').replace(/^export /gm, '') + '\n;factory', {
      join: posix.join, dirname: posix.dirname, process: { env: { DSH_HOME: '/fixture' } },
      mkdirSync: noop, existsSync: k => t.fakeFiles.has(k), readFileSync: k => t.fakeFiles.get(k),
      writeFileSync: (k, s) => { if (t.storageError) throw Error('write'); t.dbWrites++; t.fakeFiles.set(k, s) },
      renameSync: (a,b) => { t.fakeFiles.set(b,t.fakeFiles.get(a)); t.fakeFiles.delete(a) },
    })
    lib.setup({
      core: { hub, mutes: { muted: () => t.muted }, http: { body: async body => body } },
      config: () => t.cfg, settings: () => t.settings, log,
      use: id => id === 'purpose' && !t.solo ? t.pu : null,
      every: (ms, fn) => { assert.equal(ms, minute); t.tick = fn },
      command: m => t.commands.set(m.name, m.run),
      route: (path, handler) => t.routes.set(path, handler),
    })
    t.command = (name, arg = '', msg = owner) => t.commands.get(name)(arg, msg)
    t.report = () => t.routes.get('/state')()
    t.preview = (send = false) => t.routes.get('/preview')({ send })
  }
  t.restart()
  return t
}

test('近似合并识别语气、标点与语序变化，保留数值、否定、计划变化', () => {
  const { engine } = make()
  const index = engine.createTopicIndex(['刚刚去公园散了个步，路上看见一只白猫。'])
  assert.equal(index.seen('去公园散步，路上看见一只白猫啦！'), true)
  assert.equal(index.same('港口的海鸥又飞回来了。','海鸥又飞回港口了！'), true)
  assert.equal(index.same('今天我和小鹿一起去海边捡贝壳。','我和小鹿今天去海边捡贝壳了！'), true)
  assert.equal(index.same('在小镇给小鹿送去了 3 杯奶茶','在小镇给小鹿送去了 4 杯奶茶'), false)
  assert.equal(index.same('今天找到了在海滩丢失的红帽子','今天没有找到在海滩丢失的红帽子'), false)
  assert.equal(index.same('今天和小鹿出发去港口看轮船','明天和小鹿出发去港口看轮船'), false)
  assert.equal(index.same('在港口吹风','在山坡吹风'), false)
})

test('两个命令只回复主人私聊，夜间也不生成、不主动投递、不改变进度', async () => {
  const t = make('00:12')
  t.feed([gossip('街角开了一家新书店。', dateAt('23:50','05')), gossip('我在港口发现一只海鸥！', dateAt('00:02'))])
  const writes = t.dbWrites
  for (const name of ['小镇近况','补看']) {
    const r = await t.command(name)
    assert.match(r,/昨天[\s\S]+23:50[\s\S]+今天[\s\S]+00:02/)
    assert.match(r,/北京时间/)
    for (const msg of [{...owner, kind:'group'}, {...owner,chatId:'group:3'}, {...owner,userId:'2'}]) {
      assert.doesNotMatch(await t.command(name, '', msg),/海鸥|书店/)
    }
  }
  assert.doesNotMatch(await t.command('小镇近况','昨天'),/海鸥/)
  assert.doesNotMatch(await t.command('小镇近况','今天'),/书店/)
  assert.match(await t.command('小镇近况','1小时'),/书店/)
  assert.match(await t.command('补看','72小时'),/1–48/)
  assert.equal(t.dbWrites,writes)
  assert.equal(t.pushes.length + t.calls.length,0)
})

test('时间线过滤隐私、未来时间、空值，优先返回重要记录，限制长度', async () => {
  const t=make()
  const events=Array.from({length:20}, (_,i) => gossip('跑步得了第' + (i+1) + '名', t.now - (20-i)*minute))
  t.feed([
    { ...gossip('找到了绿宝石 [CQ:at,qq=000000000] https://example.test/z 123456789', t.now - 60 * minute, true),
      quote: {line: '不应转发', name: '朋友'} },
    gossip('未来事件不要出现', t.now + 1000), gossip('过期事件不要出现', t.now - 50 * 60 * minute), ...events,
  ])
  const text=await t.command('小镇近况')
  assert.match(text,/★ 找到了绿宝石/)
  assert.doesNotMatch(text,/CQ:|123456789|example|不应转发|未来事件|过期事件/)
  assert(text.length < 950)
  assert.match(text,/下一页可发 \/小镇近况 第2页/)
})

test('休息期间只留本地摘要，日志滚动后重启仍能补看，零点配额重置', async () => {
  const t = make('23:31')
  t.add('收到一张来自山顶邮局的明信片。',true)
  await t.tick()
  const writes=t.dbWrites
  await t.tick()
  assert.equal(t.dbWrites,writes)
  assert.equal(t.state().pending.length,1)
  t.feed([])
  t.restart()
  t.advance(40)
  assert.match(await t.command('补看'),/昨天[\s\S]+23:30[\s\S]+明信片/)
  assert.equal((await t.preview()).reason,'quiet')
  assert.equal((await t.preview(true)).reason,'quiet')
  await t.tick()
  assert.equal(t.calls.length+t.pushes.length,0)
  t.now=dateAt('09:00','07')
  await t.tick()
  assert.equal(t.pushes.length,1)
  assert.equal(t.state().day,'2030-05-07')
  assert.equal(t.state().sentToday,1)
  assert.equal(t.state().pending.length,0)
  assert.match(await t.command('补看'),/没有待补看/)
})

test('额度已满或禁言时保留待发摘要，关闭模块或试运行时不投递', async () => {
  const t=make()
  t.add('同伴给了我两张电影票。')
  t.save(notification,{...t.state(),sentToday:t.settings.maxPerDay})
  await t.tick()
  assert.equal(t.state().pending.length,1)
  t.save(notification,{...t.state(),sentToday:0})
  t.muted=true;await t.tick();t.muted=false
  t.cfg.dryRun=true;await t.tick();t.cfg.dryRun=false
  t.settings.enabled=false;await t.tick();t.settings.enabled=true
  t.sleep=true;await t.tick()
  assert.equal(t.calls.length+t.pushes.length,0)
})

test('中途入睡，跨重启的冷却时间有效，补看不占额度，送达后才推进游标',async()=>{
  const t=make()
  const before=t.state().lastTs
  t.add('在街角小店换了两个橙子。')
  t.onGenerate=()=>{t.sleep=true}
  await t.tick()
  assert.equal(t.calls.length,1)
  assert.equal(t.pushes.length,0)
  assert.equal(t.state().lastTs,before)
  t.sleep=false;t.onGenerate=null
  t.advance(10);t.restart();await t.tick()
  assert.equal(t.calls.length,1)
  t.advance(6)
  const eventTs=t.state().pending[0].ts
  t.nextAck='failed'
  await t.tick()
  assert.equal(t.state().lastTs,before)
  assert.equal(t.state().sentToday,0)
  t.feed([])
  t.restart()
  assert.match(await t.command('补看'),/两个橙子/)
  t.nextAck='sent';t.advance(16);await t.tick()
  assert.equal(t.state().lastTs,eventTs)
  assert.equal(t.state().sentToday,1)
  assert.equal(t.state().pending.length,0)
  const count=t.calls.length;t.restart();t.advance(90);await t.tick()
  assert.equal(t.calls.length,count)
})

test('发送时中断与部分回执不会自动重发，后续新事件正常播报', async () => {
  for (const mode of ['interrupt','partial']) {
    const t = make()
    t.add('带着小船去了南岸。')
    const initial=t.state().lastTs
    if(mode==='interrupt') t.onDelivery=()=>{throw Error('interrupted')}
    else t.nextAck='partial'
    await t.tick()
    t.onDelivery=null;t.nextAck='sent';t.restart();t.advance(20);await t.tick()
    assert.equal(t.state().lastTs,initial)
    assert.equal(t.pushes.length,1)
    assert.equal((await t.report()).heldCount,1)
    assert.match(await t.command('补看'),/南岸/)
    t.advance(20);t.add('山坡的苹果树开花了！');await t.tick()
    assert.equal(t.pushes.length,2)
    assert.equal(t.state().sentToday,1)
    assert.match(await t.command('补看'),/南岸/)
    assert.doesNotMatch(await t.command('补看'),/苹果树/)
  }
})

test('重复来源在调用模型前合并，进度变化不误杀，跨重启、跨日重新判定', async () => {
  const t=make()
  t.add('我在码头给小鹿送去了3杯奶茶。')
  t.answer='小鹿收到了3杯奶茶。'
  await t.tick()
  t.advance(50);t.restart()
  t.add('在码头给小鹿送去了3杯奶茶啦！')
  await t.tick()
  assert.equal(t.calls.length,1)
  assert.equal(t.pushes.length,1)
  t.advance(50);t.add('在码头给小鹿送去了4杯奶茶。');t.answer='小鹿收到了4杯奶茶。';await t.tick()
  assert.equal(t.pushes.length,2)
  t.now=dateAt('10:00','07');t.restart()
  t.add('在码头给小鹿送去了4杯奶茶。');await t.tick()
  assert.equal(t.pushes.length,3)
})

test('同日跨模块检查输出近似度，小镇与主动搭话共享 15 分钟重启冷却', async () => {
  const t=make()
  t.save(purpose,{...t.engine.createPurposeState(t.now), history:[{at:t.now-2*minute,outcome:'sent',text:'我今天去市集看了小猫。'}]})
  t.add('海岸上来了一只白鲸。');await t.tick()
  assert.equal(t.calls.length,0)
  t.advance(15);t.restart();t.answer='我今天去市集看了小猫啦！';await t.tick()
  assert.equal(t.calls.length,1)
  assert.equal(t.pushes.length,0)
  t.advance(50);await t.tick()
  assert.equal(t.calls.length,1)
  t.add('街角的烘焙店开业了。');t.answer='街角的烘焙店开业了。';await t.tick()
  assert.equal(t.pushes.length,1)
  t.restart()
  t.answer='街角的烘焙店开业了！'
  const result=await t.pu.fire()
  assert.equal(result.outcome,'duplicate')
  assert.equal(t.pushes.length,1)
  assert.equal(t.load(purpose).history.at(-1).text,'')
})

test('静默、失败、无回执的候选不记为讲过，带确认的历史仍阻止重讲', () => {
  const t=make()
  const text='要不要去图书馆看一本新书？'
  const testPick=outcome=>t.engine.selectPurpose({seeds:[{text}], history:[{text,planned:text,sourceId:'x',outcome}],random:()=>0})
  for (const outcome of ['quiet','delivery-failed','silent']) assert(testPick(outcome).purpose)
  assert(!testPick('sent').purpose)
  assert(!testPick('partial').purpose)
})

test('同批重复动态只合并一次，保留较早的重要事件，不丢弃前缀相同的不同数字', async () => {
  const t=make()
  const longer='从山顶出发先绕过小卖部再到码头买了凉茶，走到街角小店门前交给朋友'
  t.feed([
    gossip('在街角发现了橙色的小猫！',t.now-30*minute,true),
    gossip('在街角发现了橙色的小猫。',t.now-29*minute,true),
    ...Array.from({length:20},(_,i)=>gossip(longer+(i+1)+'朵花',t.now-2000+i*10)),
  ])
  const report=await t.command('小镇近况')
  assert.match(report,/22 条动态，合并为 21 件事/)
  await t.tick()
  assert.equal(t.calls.length,1)
  assert.equal(t.pushes.length,1)
  assert.match(t.calls[0].prompt,/橙色的小猫/)
  assert.equal(t.calls[0].opts.noTools,true)
  assert.equal(t.state().recent.at(-1).total,22)
})

test('进度文件异常时停止自动投递，不重置进度或覆盖原文件', async () => {
  const t=make()
  t.add('公园里看见了一片白花。')
  t.fakeFiles.set(notification,'{malformed')
  await t.tick()
  assert.equal(t.fakeFiles.get(notification),'{malformed')
  assert.equal((await t.report()).ok,false)
  assert.match(await t.command('补看'),/暂时/)
  assert.equal(t.calls.length+t.pushes.length,0)
})

test('状态不可写时不投递，状态接口不返回未播报内容',async()=>{
  const t=make()
  t.add('这是仅供本地临时保留的待发记录。')
  t.storageError=true
  await t.tick()
  assert.equal(t.calls.length+t.pushes.length,0)
  t.storageError=false;t.advance(16);t.sleep=true
  await t.tick()
  assert.doesNotMatch(JSON.stringify(await t.report()),/临时保留/)
})

test('既有状态和无主动引擎的安装也能正常使用',async()=>{
  const t=make()
  t.solo=true
  t.add('我走到了河畔的凉亭。')
  await t.tick()
  assert.equal(t.state().sentToday,1)
  t.restart();t.advance(60)
  t.add('我走到了河畔的凉亭。');await t.tick()
  assert.equal(t.calls.length,1)
  assert.equal(t.pushes.length,1)
})

test('分页能查到未入选的较早事件，时段和页码可组合，不因跨日合并丢时间', async () => {
  const t = make('10:00')
  t.feed([
    gossip('我去码头照看小船。',dateAt('23:40','05')),
    gossip('我去码头照看小船。',dateAt('09:50')),
    ...Array.from({length:15},(_,n)=>gossip('山坡采摘水果第'+(n+1)+'次',t.now - (n+1)*minute)),
  ])
  const page1=await t.command('补看')
  assert.match(page1,/合并为 17 件事/)
  const page2=await t.command('小镇近况','今天 第2页')
  assert.match(page2,/第 2\/3 页/)
  assert.match(page2,/下一页可发 \/小镇近况 今天 第3页/)
  assert.doesNotMatch(page2,/昨天/)
  assert.match(await t.command('补看','第3页'),/昨天[\s\S]+23:40/)
  assert.match(await t.command('补看','第4页'),/只有 3 页/)
  assert.equal(t.calls.length,0)
})

test('原始日记滚动后还可回看已播报的时间线，超过 48 小时从摘要范围排除', async () => {
  const t=make()
  t.add('街角看到一条小河。')
  await t.tick()
  t.feed([])
  t.restart()
  assert.match(await t.command('小镇近况'),/街角看到一条小河/)
  assert.doesNotMatch(await t.command('补看'),/小河/)
  const report=await t.report()
  assert.equal(report.archivedCount,1)
  assert.equal('archive' in report,false)
  t.advance(48*60+1)
  assert.doesNotMatch(await t.command('小镇近况','48小时'),/小河/)
  assert.equal((await t.report()).archivedCount,0)
})

test('同一批模型失败最多三次，材料留给补看，不无限重试', async () => {
  const t=make()
  t.modelError=true;t.add('剧场欢迎大家观看海洋展。')
  const before=t.state().lastTs
  for (let i=0;i<7;i++){ await t.tick();t.advance(16);t.restart() }
  assert.equal(t.calls.length,3)
  assert.equal(t.pushes.length,0)
  assert.equal(t.state().lastTs,before)
  assert.match(await t.command('补看'),/海洋展/)
  assert.equal((await t.report()).heldCount,1)
})

test('跨两晚离线，超过 24 小时的待发事件和新事件醒来合成一条，多次重启不重发', async () => {
  const t=make('23:45')
  t.add('山坡的野花开了。',true)
  await t.tick()
  const first=t.state().pending[0].ts
  t.feed([])
  t.restart()
  t.sleep=true
  t.now=dateAt('22:16','07')
  t.add('刚刚借到一艘木船。')
  await t.tick()
  t.feed([])
  t.restart()
  t.now=dateAt('06:53','08')
  t.sleep=false
  await t.tick()
  assert(t.now-first>24*60*minute && t.now-first<48*60*minute)
  assert.equal(t.pushes.length+t.calls.length,0)
  const missed=await t.command('补看')
  assert.match(missed,/05-06[\s\S]+野花[\s\S]+昨天[\s\S]+木船/)
  assert.doesNotMatch(await t.command('小镇近况'),/野花/)
  t.now=dateAt('09:00','08')
  await t.tick()
  assert.equal(t.calls.length,1)
  assert.match(t.calls[0].prompt,/05-06 23:44[\s\S]+野花[\s\S]+05-07 22:15[\s\S]+木船/)
  assert.equal(t.pushes.length,1)
  assert.equal(t.state().sentToday,1)
  t.feed([gossip('山坡的野花开了。',first,true)])
  for (let n=0;n<3;n++){ t.restart();t.advance(60);await t.tick() }
  assert.equal(t.calls.length,1)
  assert.equal(t.pushes.length,1)
  assert.match(await t.command('补看'),/没有待补看/)
  assert.match(await t.command('小镇近况','48小时'),/野花/)
  t.now=dateAt('00:02','09')
  await t.tick()
  assert(!t.state().archive.some(row=>row.ts===first))
  assert.equal(t.pushes.length,1)
})

test('同日选择沉默后即使有新事件，也要等 45 分钟冷却，重启不会提前触发', async () => {
  const t=make()
  t.add('我在水池边看到两只青蛙。')
  t.answer='[沉默]'
  await t.tick()
  t.restart()
  t.advance(2);t.add('面包店上架了蜂蜜吐司。',true)
  t.answer='我闻到蜂蜜吐司的香气了！'
  await t.tick()
  t.advance(42);await t.tick()
  assert.equal(t.calls.length,1)
  t.advance(2);await t.tick()
  assert.equal(t.calls.length,2)
  assert.equal(t.pushes.length,1)
  assert.doesNotMatch(t.calls[1].prompt,/青蛙/)
  assert.match(await t.command('补看'),/青蛙/)
})

test('句子骨架相同但换了人物、地点、物品时，保留新事件；语气词不能绕过去重',()=>{
  const {engine}=make()
  const index=engine.createTopicIndex()
  const pairs=[
    ['今天我在小镇去书店买了一杯奶茶','今天我在小镇去书店买了一杯咖啡'],
    ['刚才在公园看到了一只白猫正在晒太阳','刚才在公园看到了一只黑猫正在晒太阳'],
    ['我和小东一起去看了花园里的喷泉','我和小西一起去看了花园里的喷泉'],
    ['今天天气真好，一起去海边散步吗','今天天气真好，一起去山顶散步吗'],
  ]
  for(const [a,b] of pairs){
    assert.equal(index.same(a,b),false)
    assert.equal(engine.isDuplicateText(a,[{text:b}]),false)
  }
  assert.equal(index.same('今天我去花园种了一朵向日葵','在花园里我种了一朵向日葵呀'),true)
  assert.equal(index.same('我收到一张来自灯塔的明信片','今天收到灯塔寄来的一张明信片'),true)
})

test('待发队列有上限，很多旧重要事项也不能挤掉最新事件',async()=>{
  const t = make()
  t.sleep=true
  t.feed([
    ...Array.from({length:130},(_,i)=>gossip('沿河看展，第'+(i+1)+'站',t.now-20000+i*10,true)),
    gossip('最后到达河畔的终点。',t.now-2000),
  ])
  await t.tick()
  assert.equal(t.state().pending.length,96)
  assert.match(t.state().pending.at(-1).text,/终点/)
  const writes=t.dbWrites
  await t.tick()
  assert.equal(t.dbWrites,writes)
  assert.equal(t.calls.length,0)
})

test('并发定时检查和明确请求发送共用同一任务，防止生成和投递两次',async()=>{
  const t=make()
  t.add('码头上发现一只灰色小鸟。')
  await Promise.all([t.tick(),t.tick(),t.preview(true)])
  assert.equal(t.calls.length,1)
  assert.equal(t.pushes.length,1)
})

test('小镇确认回执后重启，目的引擎仍等待冷却；无回执后不得编造送达记录',async()=>{
  const t=make()
  t.add('海边晚霞快出现了。')
  await t.tick()
  const st=t.engine.createPurposeState(t.now)
  st.nextFireAt=t.now-1
  t.save(purpose,st)
  t.advance(2)
  t.restart()
  await t.pu.tick()
  assert.equal(t.calls.length,1)
  assert.equal(t.pushes.length,1)
  assert.equal(t.load(purpose).lastSentAt,0)
  assert.equal(t.pu.topicWindow(t.now).lastAckAt,t.state().lastSentAt)
})

test('未收到有效消息编号时仅保留待补看，不在跨重启后重发',async()=>{
 const t=make('09:01')
 t.add('在图书馆遇到一只三花猫')
 let sends=0
 t.hub.deliver=async()=>{sends++;return {status:'failed',uncertain:true,failed:1,sent:0}}
 await t.tick()
 assert.equal(t.state().pending[0].hold,'uncertain')
 t.restart();t.advance(46);await t.tick()
 assert.equal(sends,1)
 assert.equal(t.pushes.length,0)
 assert.match(await t.command('补看'),/投递待确认/)
})
test('新进来的消息不继承前三次失败，旧消息单独保留',async()=>{
 const t=make('09:01')
 t.add('山脚下开了书店')
 t.nextAck='failed'
 await t.tick()
 t.advance(16);await t.tick()
 t.advance(16);t.add('剧团拿到了金牌',true);await t.tick()
 const newer=t.state().pending.find(r=>r.text.includes('剧团'))
 assert.ok(newer)
 assert.equal(Boolean(newer.hold),false)
 t.advance(16);t.nextAck='sent';await t.tick()
 assert.match(t.calls.at(-1).prompt,/剧团/)
 assert.equal(t.state().pending.length,1)
})
test('超过单轮上限的未选中事件不能记为已播报',async()=>{
 const t=make('08:59')
 t.feed(Array.from({length:17},(_,i)=>gossip('在第'+(i+1)+'号小屋发现一支画笔',t.now-(17-i)*minute)))
 await t.tick()
 t.advance(1)
 await t.tick()
 assert.equal(t.state().archive.length,12)
 assert.equal(t.state().pending.length,5)
 assert.ok(t.state().pending.every(x=>x.hold==='omitted'))
 assert.match(await t.command('补看'),/未入选/)
 t.restart();t.advance(60);await t.tick()
 assert.equal(t.pushes.length,1)
})
