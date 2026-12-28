import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync} from 'node:fs'
import { tmpdir } from 'node:os'
import {join} from 'node:path'
import {openHybridStore,segmentWords} from '../../modules/memory-hybrid/store.mjs'
import {planRecall,localStamp} from '../../modules/memory-hybrid/time-window.mjs'
import cuePlugin from '../../modules/cue-recall/index.mjs'
globalThis.fetch=()=>{throw Error('QA has no network')}
const temp=mkdtempSync(join(tmpdir(),'fish-search-test-'))
process.env.DSH_HOME=temp
const pd=join(temp,'plugins-data/aurabot')
const dat=join(pd,'modules-data/memory-hybrid')
mkdirSync(dat,{recursive:true})
const {default:plugin,cleanTopic}=await import('../../modules/memory-hybrid/index.mjs')
const {default:cardPlugin}=await import('../../modules/fact-cards/index.mjs')
const clock=s=>Date.parse(s+'+08:00'), now=clock('2026-01-05T10:00')
const chat={kind:'private',userId:'owner',chatId:'private:owner'}
const where={chat,level:'full'}, use={}, commands={}, cleanup=[]
const cfg={ownerQQ:'owner',memory:{enabled:true}}
const mocks={
  on(){},context(){},route(){},every(){},later(){},rule(){},tool(){},log:{warn(){},info(){},debug(){}},
  config:()=>cfg, use:id=>use[id], onDispose:h=>cleanup.push(h),command:o=>{commands[o.name]=o.run},
  settings:()=>({...plugin.defaults,useEmbedding:false})
}
const storage=openHybridStore(join(dat,'hybrid.db'))
const hybrid=plugin.setup(mocks)
use['memory-hybrid']={localStamp,planRecall:q=>planRecall(q,now),cleanTopic,searchHybrid:params=>hybrid.searchHybrid({...params,now,localOnly:true})}
const cue=cuePlugin.setup({...mocks,settings:()=>cuePlugin.defaults})
const cardFile=join(pd,'modules-data/fact-cards/cards.json')
const resetCards=()=>{
  rmSync(cardFile,{force:true})
  use['fact-cards']=cardPlugin.setup({...mocks,settings:()=>cardPlugin.defaults})
  return use['fact-cards']
}
const mem=(id,text,at,eventAt=at)=>({id,text,at,eventAt,scope:'owner',chatId:chat.chatId,type:'fact',source:'auto'})
const writeMems=(...items)=>writeFileSync(join(pd,'memories.json'),JSON.stringify({items}))
const extract=(memId,value)=>({memId,value,entity:'owner',slot:'城市'})
const row=(refId,text,when)=>({kind:'hot',refId,docKey:'hot:'+refId,ownerOnly:true,chatId:chat.chatId,at:clock(when),text})
storage.syncTextIndex([row('a','蓝莓 订了两箱','2026-01-03T10:00'),row('b','蓝莓 已经吃完','2026-01-04T21:00'),row('c','奶茶 五分糖','2026-01-04T10:00')])
after(()=>{cleanup.forEach(f=>f());storage.close();rmSync(temp,{recursive:true,force:true})})
test('control: direct search finds the record',async()=>{
  assert.match(await cue.blockForAsync('你还记得前天的蓝莓吗？','',chat),/订了两箱/)
})
test('follow-up: 那前天呢？ can actually find the record',async()=>{
  const prev='你还记得昨天的蓝莓吗？', q='那前天呢？'
  const full=cue.cueText(q,prev), r=planRecall(full,now), topic=cleanTopic(r.topic)
  assert.match(await cue.blockForAsync(q,prev,chat),/订了两箱/)
})
test('follow-up: 那奶茶呢？ changes topic, retaining date',async()=>{
  const prev='你还记得昨天的蓝莓吗？', q='那奶茶呢？'
  const full=cue.cueText(q,prev), r=planRecall(full,now), topic=cleanTopic(r.topic)
  assert.match(await cue.blockForAsync(q,prev,chat),/五分糖/)
})
test('follow-up: 昨天说的蓝莓呢？ is a valid previous dated question',()=>{
  const prev='昨天说的蓝莓呢？', q='那前天呢？'
  assert.ok(cue.cueText(prev,''))
  assert.match(cue.cueText(q,prev),/蓝莓/)
})
test('fact cards: delayed processing of prior event must not overwrite a newer event',async()=>{
  const fc=resetCards()
  writeMems(mem('new','现在住杭州',now-10,now-86400000),mem('old','以前住南京',now-5,now-7*86400000))
  const res=await fc.syncFromMemories({askFn:()=>JSON.stringify([extract('new','杭州'),extract('old','南京')])})
  assert.equal(fc.activeCards('owner')[0].value,'杭州')
})
test('fact cards: same ID revised after successful sync must be processed again',async()=>{
  const fc=resetCards()
  writeMems(mem('src','住杭州',now-100))
  await fc.syncFromMemories({askFn:()=>JSON.stringify([extract('src','杭州')])})
  writeMems(mem('src','住南京',now-5))
  const res=await fc.syncFromMemories({askFn:()=>JSON.stringify([extract('src','南京')])})
  assert.equal(fc.activeCards('owner')[0].value,'南京')
})
test('fact cards: sole evidence revoked after sync must not still be valid',async()=>{
  const fc=resetCards()
  const src=mem('src','住杭州',now-100)
  writeMems(src)
  await fc.syncFromMemories({askFn:()=>JSON.stringify([extract('src','杭州')])})
  writeMems({...src,invalidAt:now-2})
  await fc.syncFromMemories({askFn:()=>JSON.stringify([])})
  assert.equal(fc.activeCards('owner').length,0)
})
test('fact_update cannot create a card after owner disabled global memory',async()=>{
  resetCards()
  let builder
  const facts=cardPlugin.setup({...mocks,settings:()=>cardPlugin.defaults,tool:f=>builder=f,defineTool:o=>o})
  const issued=builder(where)
  cfg.memory.enabled=false
  try {
    if (issued?.execute) await issued.execute({entity_name:'主人',slot:'所在城市',value:'苏州'})
    assert.equal(facts.activeCards().length,0)
  } finally {cfg.memory.enabled=true}
})
test('fact_update cannot be offered to a conversation without verified speaker',()=>{
  let builder
  cardPlugin.setup({...mocks,settings:()=>cardPlugin.defaults,tool:f=>builder=f,defineTool:o=>o})
  const possible=builder({level:'full',chat:{kind:'private',chatId:chat.chatId}})
  assert.ok(!possible?.name,possible?.name)
})
test('memory-hybrid does not index memories in the background after global memory disabled',async()=>{
  const original=storage.state().total
  cfg.memory.enabled=false
  try {
    writeMems(mem('new','热记忆测试',now))
    const result=await hybrid.syncNow('offline-qa')
    assert.equal(storage.state().total,original)
  } finally {cfg.memory.enabled=true}
})
test('no keyword question should ask rather than report no results',async()=>{
  const input='你还记得昨天我们聊了什么吗？'
  const response=await cue.blockForAsync(input,'',chat)
  assert.doesNotMatch(response,/没找到/)
  assert.match(response,/补|关键词|主题|问清楚/)
})
test('oral date questions route into date-restricted recall',async()=>{
  const inputs=['帮我翻翻，昨天那个邮票什么图案来着？','能帮我想一下，昨天的遮阳帽是什么颜色？','上个星期的风铃，你还有印象吗？','关于幻灯机，昨晚还有啥记录呀？']
  assert.deepEqual(inputs.filter(q=>!cue.cueText(q,'')),[])
})
test('description-only change to person while extracting does not let stale card survive',async()=>{
  const fc=resetCards()
  const row={...mem('src','住杭州',now-100),aboutName:'主人'}
  writeMems(row)
  const res=await fc.syncFromMemories({askFn:()=>{
    writeMems({...row,aboutName:'小明'})
    return JSON.stringify([extract('src','杭州')])
  }})
  assert.equal(res.applied,0)
})
test('calendar anchored latest evidence should not get relabelled as happening on its extraction day',async()=>{
  const service=resetCards()
  const current=Date.now()
  const oldDay=current-7*86400000
  writeMems(mem('old','住杭州',current-1,oldDay))
  await service.syncFromMemories({askFn:()=>JSON.stringify([extract('old','杭州')])})
  await hybrid.syncNow('offline')
  const retrieved=await hybrid.searchHybrid({query:'今天 杭州',source:'memory',where,kinds:['fact'],localOnly:true})
  assert.equal(retrieved.items.length,0,JSON.stringify(retrieved.items))
})
test('common dated recall phrases should not leave orphan pronouns as required search terms',async()=>{
  const queries=['你还记得我昨天说过的蓝莓吗？','我昨天说的蓝莓呢？','昨天你提过的蓝莓呢？','你昨天聊过的蓝莓呢？','还记得我昨天提到的蓝莓吗？']
  const rows=[row('b','蓝莓 已经吃完','2026-01-04T21:00')]
  storage.syncTextIndex(rows)
  const failures=[]
  for (const q of queries) {
    const topic=cleanTopic(planRecall(q,now).topic)
    if(!(await cue.blockForAsync(q,'',chat)).includes('已经吃完')) failures.push([q,topic])
  }
  assert.deepEqual(failures,[])
})
test('short conversational reply should stop the date rather than inherit old subject',()=>{
  const prev='你还记得昨天的蓝莓吗？'
  const unrelated=['好的','知道了','谢谢','换个话题','今天去散步吧','不说这个了']
  assert.deepEqual(unrelated.map(x=>[x,cue.cueText(x,prev)]).filter(x=>x[1]),[])
})
test('fact cards: concurrent expiration must not be undone by stale background result',async()=>{
  const fc=resetCards()
  const t=Date.now()-10000
  const first=fc.upsertCard({slot:'城市',value:'苏州',evidenceAt:t,evidenceId:'old'})
  writeMems(mem('prior','住杭州',t+10,t+10))
  const r=await fc.syncFromMemories({askFn:()=>{
    assert.equal(fc.expireCard('owner','城市').expired,1)
    return JSON.stringify([extract('prior','杭州')])
  }})
  assert.equal(fc.activeCards('owner').length,0,JSON.stringify(r))
})
test('fact cards: malformed model response names another person but does not specify entity',async()=>{
  const fc=resetCards()
  writeMems({...mem('other','小明现在住杭州',now-20),aboutName:'小明'})
  await fc.syncFromMemories({askFn:()=>JSON.stringify([{memId:'other',entityName:'小明',slot:'城市',value:'杭州'}])})
  assert.equal(fc.activeCards('owner').length,0)
})
test('fact cards: model omits subject and writes a card under owner even if source describes someone else',async()=>{
  const fc=resetCards()
  writeMems({...mem('other','小明现在住杭州',now-20),aboutName:'小明'})
  await fc.syncFromMemories({askFn:()=>JSON.stringify([{memId:'other',slot:'城市',value:'杭州'}])})
  assert.equal(fc.activeCards('owner').length,0)
})
test('fact cards: correction undone after revocation of the old evidence must not revive revoked content',async()=>{
  const fc=resetCards()
  const src=mem('src','住杭州',now-100)
  writeMems(src)
  await fc.syncFromMemories({askFn:()=>JSON.stringify([extract('src','杭州')])})
  await commands.更正记忆('城市=昆明',chat)
  const id=fc.activeCards('owner')[0].id
  writeMems({...src,invalidAt:now})
  await commands.撤回更正(id,chat)
  assert.equal(fc.activeCards('owner').some(x=>x.value==='杭州'),false)
})
