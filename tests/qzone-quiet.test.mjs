// node --test tests/qzone-quiet.test.mjs
// 只在 VM 中载入两份源码。时钟、存储、配图、文字生成和网关均使用内存桩。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

process.env.TZ = process.env.QZONE_TEST_TZ || 'UTC'
const source = file => readFileSync(new URL('../aurabot-src/src/features/' + file, import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace(/^export /gm, '')
const diaryCode = source('qzone.js') + '\n;createQzone'
const socialCode = source('qzone-social.js') + '\n;createQzoneSocial'
const at = (clock, day = 28) => Date.parse('2026-12-' + day + 'T' + clock + ':00+08:00')
const minute = clock => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))
const noop = () => {}

function fixture(clock = '14:05', mode = 'friends') {
  const t = { now: at(clock), asleep: false, files: new Map(), calls: [], turns: [], remembered: [], notices: [], logDays: [], images: 0 }
  const cfg = t.cfg = {
    enabled: true, dryRun: false, botQQ: '1', ownerQQ: '2', speakUp: { awakeFrom: 0, awakeTo: 24 },
    diary: { enabled: true, timesPerDay: 1, windowStart: '10:00', windowEnd: '23:30', minGapMinutes: 180,
      minChars: 10, maxChars: 140, attachImage: true, visibility: 'friends' },
    qzoneSocial: { enabled: true, replyOwn: mode === 'own', commentFriends: mode !== 'own', like: true,
      friendChance: 1, ownerChance: 1, replyChance: 1, intervalMin: 30, maxPerDay: 8 },
  }
  t.plan = (...times) => t.files.set('diary.json', { plan: { day: '2026-12-28', times: times.map(minute), done: [] }, history: [] })
  t.plan(clock)
  if (mode === 'watch') {
    t.files.set('qzone-social.json', { day: '2026-12-28', count: 0, lastRun: 0, replied: {}, seen: [], history: [],
      watch: [{ tid: 'watched', uin: '3', name: '同伴', at: t.now - 60_000 }] })
  }
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [t.now])) }
    static now() { return t.now }
  }
  const quiet = () => {
    const m = Math.floor((t.now + 8 * 3600_000) / 60_000) % 1440
    return t.asleep || m < 540 || m >= 1410
  }
  const make = code => runInNewContext(code, {
    Date: Clock, dataDir: file => file, stripMarkdown: s => s, isSilence: s => s === '[沉默]',
    readJson: (file, fallback) => structuredClone(t.files.get(file) ?? fallback()),
    writeJson: (file, value) => t.files.set(file, structuredClone(value)),
    resolveAudience: (cfg, requested) => ({ visibility: requested || cfg.diary.visibility, ugc_right: requested === 'self' ? 64 : 4 }),
    fetchImage: async () => { t.images++; t.onImage?.(); return Buffer.from('fake') },
  }, { timeout: 2000 })
  const onebot = { async call(action, params, opts) {
    t.calls.push({ action, params, opts, quiet: quiet() })
    t.onCall?.(action, params)
    if (action === 'get_qzone_feeds') return { feeds: mode === 'friends'
      ? [{ appid: 311, uin: 3, key: 'friend', time: t.now / 1000, html: '合成动态' }] : [] }
    if (action === 'get_qzone_msg_list') return { msglist: [{ tid: 'own', comment_num: 1, time: t.now / 1000, content: '虚构日记' }] }
    if (action === 'get_qzone_msg_detail') return { content: '合成动态', comments: [
      { comment_id: 1, uin: mode === 'watch' ? '1' : '3', name: '同伴', time: 1, content: '你好',
        replies: mode === 'watch' ? [{ comment_id: 2, uin: '3', name: '同伴', time: 2, content: '在吗' }] : [] },
    ] }
    return { tid: 'ack' }
  } }
  const deps = {
    getConfig: () => cfg, onebot, log: { info: noop, warn: noop, debug: noop },
    hub: { isProactiveQuiet: quiet, chatLogOf: day => {
      t.logDays.push(day)
      return [{ t: t.now, chatId: 'private:2', who: '主人', text: '合成聊天' }]
    }, runSystemTurn: async (name, title, prompt, opts) => {
      t.turns.push({ name, prompt, opts, quiet: quiet() })
      t.onTurn?.(name)
      return '这是一条合成示例。'
    } },
    memory: { addEvent: memo => t.remembered.push(memo) },
    pickImage: async () => { t.onPick?.(); return 'mock.png' },
    onDiary: text => t.notices.push(text),
  }
  t.restart = () => {
    t.diary = make(diaryCode)(deps)
    t.social = make(socialCode)(deps)
  }
  t.restart()
  t.sent = () => t.calls.filter(c => ['send_qzone_msg', 'like_qzone', 'comment_qzone'].includes(c.action))
  t.actions = () => t.sent().map(c => c.action)
  return t
}

for (const [clock, manual] of [['23:30', false], ['00:00', false], ['08:59', false], ['14:05', true]]) {
  test('定时日记与空间互动静默 ' + clock + (manual ? ' 手动睡眠' : ''), async () => {
    const t = fixture(clock)
    t.asleep = manual
    await t.diary.tick()
    await t.social.tick()
    await t.social.run()
    assert.equal(t.turns.length + t.calls.length + t.notices.length + t.images, 0)
    assert.deepEqual(t.files.get('diary.json').plan.done, [minute(clock)])
    assert.equal(t.social.state().count, 0)
  })
}

test('跳过睡眠时段的日记，重启后不补发，今天下一篇仍正常发送', async () => {
  const t = fixture('08:59')
  t.plan('07:30', '08:59', '10:30')
  await t.diary.tick()
  t.now = at('09:00')
  t.restart()
  await t.diary.tick()
  assert.equal(t.turns.length, 0)
  assert.equal(t.diary.nextTime(), '10:30')
  t.now = at('10:30')
  await t.diary.tick()
  await t.diary.tick()
  assert.deepEqual(t.actions(), ['send_qzone_msg'])
  assert.equal(t.notices.length, 1)
  assert.equal(t.diary.history().length, 1)
  assert.equal(t.sent()[0].params.images.length, 1)
})

test('睡眠期间程序离线，恢复时不追发旧计划，也不把昨天日记排到今天', async () => {
  const t = fixture('09:00')
  t.plan('03:00', '08:59')
  await t.diary.tick()
  assert.equal(t.turns.length, 0)
  t.plan('23:29')
  t.now = at('00:01', 29)
  await t.diary.tick()
  assert.equal(t.files.get('diary.json').plan.day, '2026-12-29')
  assert.equal(t.turns.length + t.calls.length, 0)
})

for (const stage of ['onTurn', 'onPick', 'onImage']) {
  test('日记在 ' + stage + ' 进入睡眠，不发文字或配图，不生成虚假回执', async () => {
    const t = fixture('23:29')
    t[stage] = () => { t.now += 61_000 }
    await t.diary.tick()
    assert.equal(t.turns.length, 1)
    assert.equal(t.sent().length + t.notices.length + t.diary.history().length, 0)
    assert.equal(t.images, stage === 'onImage' ? 1 : 0)
  })
}

test('带图失败时清醒可降级，入睡则停止，不重复记录', async () => {
  for (const asleep of [false, true]) {
    const t = fixture()
    t.onCall = (action, payload) => {
      if (action === 'send_qzone_msg' && payload.images) { t.asleep = asleep; throw Error('模拟图片被拒') }
    }
    await t.diary.tick()
    assert.equal(t.sent().length, asleep ? 1 : 2)
    assert.ok(t.sent().every(c => !c.quiet && c.opts.retries === 0))
    if (!asleep) assert.equal(t.sent()[1].params.images, undefined)
    assert.equal(t.notices.length, asleep ? 0 : 1)
    assert.equal(t.diary.history().length, asleep ? 0 : 1)
  }
})

test('显式日记、面板巡看和直接发说说可在休息时执行，自动任务随后仍静默', async () => {
  const t = fixture('01:00')
  assert.equal((await t.diary.writeDiary({ visibility: 'self' })).ok, true)
  assert.equal(t.sent()[0].params.ugc_right, 64)
  assert.equal((await t.diary.post('用户明确要求的说说')).ok, true)
  assert.equal((await t.social.run({ force: true })).ok, true)
  await t.social.tick()
  await t.diary.tick()
  assert.deepEqual(t.actions(), ['send_qzone_msg', 'send_qzone_msg', 'like_qzone', 'comment_qzone'])
  assert.ok(t.sent().every(c => c.opts.retries === undefined))
  assert.ok(t.turns.every(c => !c.opts?.noTools))
})

for (const mode of ['own', 'friends', 'watch']) {
  test('评论生成中手动睡觉，后续停止且不记为已评论 ' + mode, async () => {
    const t = fixture('14:05', mode)
    t.onTurn = () => { t.asleep = true }
    await t.social.tick()
    assert.equal(t.turns.length, 1)
    assert.deepEqual(t.actions(), mode === 'friends' ? ['like_qzone'] : [])
    assert.equal(t.social.state().count + t.remembered.length, 0)
    assert.equal(t.social.state().history.some(item => item.kind !== 'like'), false)
  })

  test('清醒时可自动互动，使用北京时间，生成禁用工具且没有底层自动重试 ' + mode, async () => {
    const t = fixture('09:00', mode)
    t.cfg.speakUp = { awakeFrom: 9, awakeTo: 23 }
    await t.social.tick()
    await t.social.tick()
    assert.deepEqual(t.actions(), mode === 'friends' ? ['like_qzone', 'comment_qzone'] : ['comment_qzone'])
    assert.equal(t.social.state().count, 1)
    assert.equal(t.remembered.length, 1)
    assert.ok(t.sent().every(c => !c.quiet && c.opts.retries === 0))
    assert.ok(t.turns.every(c => c.opts.noTools))
  })
}

test('拉取动态后入睡，不能点赞、生成评论或记为已点赞', async () => {
  const t = fixture()
  t.onCall = action => { if (action === 'get_qzone_msg_detail') t.asleep = true }
  await t.social.tick()
  assert.equal(t.turns.length + t.sent().length + t.social.state().history.length, 0)
})

test('日记时间与流水日期使用北京时间，白天按设定开启或关闭配图', async () => {
  const t = fixture('23:29')
  t.cfg.diary.attachImage = false
  await t.diary.tick()
  assert.equal(t.images, 0)
  assert.equal(t.turns[0].opts.noTools, true)
  assert.match(t.turns[0].prompt, /12 月 28 日 23:29/)
  assert.match(t.turns[0].prompt, /23:29 主人/)
  assert.deepEqual(t.logDays, ['2026-12-28'])
  assert.equal(t.sent()[0].params.images, undefined)
})

test('主动生成中关闭对应模块也停止投递', async () => {
  const t = fixture()
  t.onTurn = name => { if (name === 'diary') t.cfg.diary.enabled = false; else t.cfg.qzoneSocial.enabled = false }
  await t.diary.tick()
  await t.social.tick()
  assert.deepEqual(t.actions(), ['like_qzone'])
  assert.equal(t.notices.length + t.remembered.length, 0)
})
