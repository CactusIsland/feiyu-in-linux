import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { isOwner } from '../aurabot-src/src/chat/access.js'
import { checkShared } from '../tools/check-life.mjs'

const src = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8')
const root = mkdtempSync(join(tmpdir(), 'fish-voice-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.DSH_HOME = root
const home = process.env.AURABOT_DATA_DIR = join(root, 'plugins-data', 'aurabot')
const save = (name, value) => writeFileSync(join(home, name), typeof value === 'string' ? value : JSON.stringify(value))
for (const folder of ['modules/memory-share', 'modules-data/memory-share', 'modules-data/life-state']) {
  mkdirSync(join(home, folder), { recursive: true })
}
globalThis.fetch = () => { throw new Error('offline only') }
const core = await import('../aurabot-src/src/core/fish-life.mjs')
const cards = await import('../aurabot-src/src/persona/personas.js')
const defaults = { ownerQQ: 'fixture-owner', persona: {current:'dafeiyu'}, model: {provider:'offline', model:'local'} }
const config = patch => save('config.json', {...defaults,...patch})
config({})
const bundled = src('aurabot-src/personas/dafeiyu.md')
const sample = src('personas/dafeiyu.md')

test('仓库示例和新装默认卡完全相同，主对话与岛上使用同一段可用语气',()=>{
  const tone = core.sharedVoice(bundled)
  assert.ok(tone.length > 30)
  assert.equal(bundled, sample)
  cards.seedPersonas()
  assert.equal(core.currentVoice(), tone)
  assert.ok(cards.currentPersonaText('dafeiyu').startsWith(tone))
  assert.ok(core.townPersona().startsWith(tone))
  assert.equal(core.primaryModel(), 'offline/local')
})

test('本机巡检同时核对人格、模型、作息和心情，只输出布尔结果',()=>{
  cards.seedPersonas()
  const now=Date.parse('2026-12-28T08:59:59+08:00')
  const state={config:structuredClone(defaults),purpose:{sleeping:true},mood:{value:53}}
  const room={mood:53}, life={sleepWindow:['23:30','9:00']}
  const read=()=>checkShared(core,state,room,life,now)
  assert.deepEqual(read(),{sharedVoice:true,modelSelection:true,townRest:true,liveMood:true})
  state.config.model.model='other'
  state.config.persona.current='invalid/path'
  assert.ok(Object.values(read()).every(v=>v===false))
  state.config.persona.current='dafeiyu'
  state.purpose.sleeping=false
  room.mood=10
  assert.deepEqual(read(),{sharedVoice:true,modelSelection:false,townRest:false,liveMood:false})
  assert.doesNotMatch(JSON.stringify(read()),/fixture|other|offline|大肥鱼/)
})

test('运行中修改共享段对两个入口立即生效，私有段不会外传，重装不会覆盖用户编辑',()=>{
  const common = '回答要自然，遇到认真问题说清楚。'
  cards.savePersona('dafeiyu', {name:'测试', tags:[], body:'<!-- shared-voice -->'+common+'<!-- /shared-voice -->\n仅本端的合成说明'})
  cards.seedPersonas()
  assert.equal(core.currentVoice(), common)
  assert.ok(cards.currentPersonaText('dafeiyu').startsWith(common))
  assert.ok(core.townPersona().startsWith(common))
  assert.match(cards.currentPersonaText('dafeiyu'), /仅本端的合成说明/)
  assert.doesNotMatch(core.townPersona(), /仅本端的合成说明/)
  assert.equal(core.sharedVoice('<!-- shared-voice -->这是私聊内容<!-- /shared-voice -->'), '')
  assert.equal(core.sharedVoice('<!-- shared-voice -->A<!-- shared-voice -->B<!-- /shared-voice -->'), '')
})

test('关闭模块、扩展、记忆或打开安全模式后，公共记忆立即停止注入',()=>{
  const policy='modules/memory-share/index.mjs'
  save(policy,src(policy))
  const item={id:'example',text:'在屋檐下看见一只蓝色海鸥',source:'diary',scope:'global',at:Date.now()}
  save('memories.json',{items:[item,{...item,id:'other',text:'合成私密资料',scope:'owner'}]})
  save('modules-data/memory-share/share.json',{ids:['example','other']})
  config({})
  assert.match(core.commonMemories(),/蓝色海鸥/)
  assert.doesNotMatch(core.commonMemories(),/合成私密资料/)
  for (const patch of [{modules:{'memory-share':{enabled:false}}}, {ext:{'memory-share':{enabled:false}}}, {memory:{enabled:false}}, {safeMode:true}]) {
    config(patch)
    assert.equal(core.commonMemories(),'')
  }
  config({})
  assert.match(core.commonMemories(),/蓝色海鸥/)
  save('modules-data/memory-share/share.json',{ids:['example'],blockedIds:['example']})
  assert.equal(core.commonMemories(),'')
})

test('身体热重载的间隙优先看手动睡眠快照，缺少快照时停发，正常回复入口不受影响',()=>{
  const host = src('aurabot-src/src/host.js')
  const start=host.indexOf('asleep: (now) =>')
  const end=host.indexOf('message: (msg) =>',start)
  assert.ok(start>0&&end>start)
  let life
  const hook=runInNewContext('({'+host.slice(start,end)+'}).asleep',{use:()=>life,quietNow:core.quietNow})
  const now=Date.parse('2026-12-28T14:00:00+08:00')
  assert.equal(hook(now),true)
  save('modules-data/life-state/state.json',{asleep:true,lastTick:now,sleepOverride:{asleep:true,at:now-1,until:now+1000}})
  assert.equal(hook(now),true)
  assert.equal(hook(now+1000),false)
  life={isAsleep:()=>false}
  assert.equal(hook(now),false)
  life={state:()=>({asleep:true})}
  assert.equal(hook(now+1000),true)
})

test('消息交给会话时保留真实发言身份，空来源和混合发言不能被认成主人',async()=>{
  const code=src('aurabot-src/src/chat/hub.js')
  const start=code.indexOf('async function pushToSession(')
  const end=code.indexOf('\n  }',start)
  assert.ok(start>0&&end>start)
  const sent=[]
  const capture=message=>sent.push(message.source.speaker.role)
  const agent={steer:capture,followup:capture}
  const push=runInNewContext('('+code.slice(start,end+4)+')',{
    agentFor:()=>({agent,sessionId:'fake'}),sessionKey:x=>x,turnState:new Map(),saidElsewhere:new Map(),
    imageSkipUntil:new Map(),running:new Set(),hooks:{},startTyping(){},dsh:{},log:{info(){}},
    admit:(_agent,content)=>content,randomUUID:()=>'fake', SOURCE_KIND:'fixture',isOwner,getConfig:()=>defaults
  })
  const owner=defaults.ownerQQ
  const chat={kind:'private',chatId:'private:'+owner,userId:owner}
  const content=[{type:'text',text:'合成消息'}]
  await push(chat,content,owner)
  await push(chat,content,owner,{steer:true})
  await push(chat,content,'other')
  await push(chat,content,'')
  await push({kind:'group',chatId:'group:demo'},content,owner,{extraSenders:['other']})
  assert.deepEqual(sent,['owner','owner','guest','guest','guest'])
})
