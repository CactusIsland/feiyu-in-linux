import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root=mkdtempSync(join(tmpdir(),'fish-fact-'))
const dir=join(root,'plugins-data/aurabot')
const db=join(dir,'modules-data/fact-cards/cards.json')
mkdirSync(dir,{recursive:true})
process.env.DSH_HOME=root
const {default:plugin}=await import('../../modules/fact-cards/index.mjs')
const chat={kind:'private', userId:'owner', chatId:'private:owner'}
const cmd={}, mocks={
  command:c=>{cmd[c.name]=c.run}, defineTool:x=>x, tool:fn=>{mocks.t=fn},context:fn=>{mocks.hint=fn},
  use(){}, on(){},rule(){},route(){},every(){},later(){},config:()=>({ownerQQ:'owner'}),
  settings:()=>plugin.defaults, log:{info(){},warn(){}}
}
let service
function current(slot='所在城市') {
  return service.activeCards('owner').find(x=>x.slot===slot)
}
beforeEach(()=>{
  if (existsSync(db)) rmSync(db)
  writeFileSync(join(dir,'memories.json'),'{"items":[]}')
  service=plugin.setup(mocks)
})
after(()=>rmSync(root,{recursive:true,force:true}))

test('面板模拟不会读写真实的个人卡片',async()=>{
 service.upsertCard({slot:'城市',value:'杭州',evidenceId:'paper'})
 const sim={...chat,simulated:true}
 for(const name of ['更正记忆','记忆卡','撤回更正']){
  const result=await cmd[name]('城市=苏州',sim)
  assert.match(result,/模拟/)
  assert.doesNotMatch(result,/杭州/)
 }
 const tool=mocks.t({chat,level:'full',sessionId:'sim'})
 assert.equal((await tool.execute({entity_name:'主人',slot:'所在城市',value:'苏州'})).ok,false)
 assert.equal(current().value,'杭州')
})

test('主人的更正立即覆盖旧说法，保留来源，可以按编号撤回一次',async()=>{
  service.upsertCard({slot:'城市',value:'杭州',evidenceId:'paper'})
  const before=current().id
  assert.equal(typeof cmd.更正记忆,'function')
  const answer=await cmd.更正记忆('城市=苏州',chat)
  const latest=current()
  assert.equal(latest.value,'苏州')
  assert.equal(latest.supersedesId,before)
  assert.equal(latest.scope,'owner')
  assert.ok(answer.includes(latest.id))
  const history=await cmd.记忆卡('城市',chat)
  assert.match(history,/杭州/)
  assert.match(history,/苏州/)
  assert.match(history,/手动|本人|你确认/)
  assert.match(mocks.hint({chat}),/苏州/)
  assert.doesNotMatch(mocks.hint({chat}),/杭州/)
  assert.ok(!service.upsertCard({slot:'城市',value:'合肥',evidenceId:'old'}).ok)
  assert.equal(current().value,'苏州')
  assert.match(await cmd.撤回更正(latest.id,chat),/杭州|恢复/)
  assert.equal(current().value,'杭州')
  assert.match(await cmd.撤回更正(latest.id,chat),/无效|已经|没有|不能|过期/)
  assert.equal(current().value,'杭州')
})

const writeRows = (...items) => writeFileSync(join(dir,'memories.json'),JSON.stringify({items}))
const row = (id,at,text) => ({id,at,text,chatId:chat.chatId,scope:'owner',type:'preference'})
const conclusion = (memId,value) => ({memId,value,entity:'owner',entityName:'主人',slot:'城市'})
test('不接受提炼批次外的 ID、过期的源记录或旧事实回写', async()=>{
  const t=Date.now()-3600_000
  writeRows(row('v2',t+30,'我已经搬到南京'),row('v1',t,'从前住宁波'))
  const result=await service.syncFromMemories({askFn:()=>JSON.stringify([
    conclusion('v2','南京'),conclusion('v1','宁波'),conclusion('fantasy','捏造地名'),{memId:'extra',skip:true}
  ])})
  assert.equal(result.ok,true)
  assert.equal(current().value,'南京')
  const data=JSON.parse(readFileSync(db))
  assert.deepEqual([...data.syncedMemIds].sort(),['v1','v2'])
  assert.equal(data.cards.some(x=>x.value==='捏造地名'),false)
})
test('提炼期间原始依据发生变更时不可确认旧值，仍能重试',async()=>{
  writeRows(row('edit',Date.now(),'住在南京'))
  const response=await service.syncFromMemories({askFn:()=>{
    writeRows(row('edit',Date.now(),'住在成都'))
    return JSON.stringify([conclusion('edit','南京')])
  }})
  assert.equal(response.applied,0)
  assert.equal(current(),undefined)
  await service.syncFromMemories({askFn:()=>JSON.stringify([conclusion('edit','成都')])})
  assert.equal(current().value,'成都')
})
test('只许主人本人私聊，格式无效和没有证据的更正不会写入',async()=>{
  for(const msg of [{...chat,chatId:'group:g',kind:'group'},{...chat,userId:'other'},null]){
    await cmd.更正记忆('城市=珠海',msg)
    assert.equal(current(),undefined)
  }
  await cmd.更正记忆('乱七八糟=城市',chat)
  await cmd.更正记忆('城市=我的密码',chat)
  assert.equal(service.activeCards().length,0)
  await cmd.更正记忆('城市=南通',chat)
  const first=current().id
  await cmd.更正记忆('城市=昆明',chat)
  await cmd.撤回更正(first,chat)
  assert.equal(current().value,'昆明')
  assert.equal(service.expireCard('owner','城市').expired,0)
  assert.equal(current().value,'昆明')
  assert.doesNotMatch(mocks.hint({chat:{kind:'group',chatId:'group:g'}}),/南通|昆明/)
  assert.doesNotMatch(await cmd.记忆卡('城市',{...chat,userId:'other'}),/南通|昆明/)
})
test('卡片损坏时禁止空库覆盖',async()=>{
  mkdirSync(join(dir,'modules-data/fact-cards'),{recursive:true})
  writeFileSync(db,'{"cards":')
  assert.match(await cmd.更正记忆('城市=南京',chat),/读不到|未保存/)
  assert.equal(readFileSync(db,'utf8'),'{"cards":')
})
test('大肥鱼本人的资料和他人的资料不可混为一谈',()=>{
  const created=service.upsertCard({entity:'self',slot:'特征',scope:'public',value:'会做番茄炖鱼'})
  assert.equal(created.card.entity,'self')
  assert.equal(created.card.scope,'public')
  assert.ok(mocks.hint({chat:{kind:'group',chatId:'group:g'}}).includes('番茄'))
  assert.equal(service.activeCards('owner').length,0)
})
