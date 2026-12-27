// Run from the fishplus work directory. All data is synthetic, external network calls rejected.
import { mkdirSync, writeFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
const home=mkdtempSync(join(tmpdir(),'fish-cross-'))
process.env.DSH_HOME=home
const dir=process.env.AURABOT_DATA_DIR=join(home,'plugins-data/aurabot')
const fcDir=join(dir,'modules-data/fact-cards')
const db=join(fcDir,'cards.json')
const mem=join(dir,'memories.json')
const archive=join(dir,'modules-data/memory-hybrid')
for(const f of [fcDir,archive])mkdirSync(f,{recursive:true})
global.fetch=()=>{throw Error('offline')}
const {default:facts}=await import('../../modules/fact-cards/index.mjs')
const {default:cuePlugin}=await import('../../modules/cue-recall/index.mjs')
const {default:hbrid,cleanTopic}=await import('../../modules/memory-hybrid/index.mjs')
const {planRecall,localStamp}=await import('../../modules/memory-hybrid/time-window.mjs')
const {openHybridStore}=await import('../../modules/memory-hybrid/store.mjs')
const cmd={},hooks={}, cleanups=[], plugins={}
const owner={kind:'private',userId:'owner',chatId:'private:owner'}
const group={kind:'group',groupId:'g',chatId:'group:g'}
const data={ownerQQ:'owner',memory:{enabled:true}}
const mocks={command:o=>cmd[o.name]=o.run,defineTool:x=>x,tool(){},context:f=>hooks.fact=f,
  config:()=>data,use:id=>plugins[id],on(){},rule(){},later(){},every(){},route(){},
  settings:()=>facts.defaults,log:{warn(){},info(){},debug(){}},onDispose:f=>cleanups.push(f)}
const service=plugins['fact-cards']=facts.setup(mocks)
const reset=(rows=[])=>{data.memory.enabled=true;writeFileSync(db,JSON.stringify({version:1,cards:rows,syncedMemIds:[]}));writeFileSync(mem,'{"items":[]}')}
const now=Date.parse('2026-01-05T10:00:00+08:00')
const store=openHybridStore(join(archive,'hybrid.db'))
const hybrid=hbrid.setup({...mocks,settings:()=>({...hbrid.defaults,useEmbedding:false})})
const cue=cuePlugin.setup({...mocks,settings:()=>cuePlugin.defaults})
plugins['memory-hybrid']={...hybrid,planRecall:q=>planRecall(q,now),searchHybrid:p=>hybrid.searchHybrid({...p,localOnly:true,now})}
after(()=>{for(const f of cleanups)f();store.close();rmSync(home,{recursive:true,force:true})})
test('原公开自身卡与后续主人私聊提炼内容合并，不允许把私聊部分转到公开场景',async()=>{
 reset()
 const old=service.upsertCard({entity:'self',slot:'特征',value:'喜欢画插画',scope:'public',evidenceAt:now-60000})
 writeFileSync(mem,JSON.stringify({items:[{id:'private-m',scope:'owner',text:'每周四晚上在湖心岛练琴',type:'fact',chatId:owner.chatId,at:now}]}))
 const r=await service.syncFromMemories({askFn:()=>JSON.stringify([{memId:'private-m',entity:'self',entityName:'大肥鱼',slot:'特征',value:'每周四晚上在湖心岛练琴',scope:'owner',action:'merge'}])})
 assert.equal(r.applied,1)
 assert.doesNotMatch(hooks.fact({chat:group}),/湖心岛/)
})
test('两个活跃同义槽位冲突时，不能让更新较晚的自动提炼覆盖本人确认',()=>{
 reset([{id:'manual',entity:'owner',entityName:'主人',slot:'所在城市',value:'苏州',confirmed:true,scope:'owner',updatedAt:now-60,validFrom:now-60,validTo:0},{id:'old',entity:'owner',entityName:'主人',slot:'城市',value:'成都',scope:'owner',updatedAt:now,validFrom:now,validTo:0}])
 assert.equal(service.activeCards('owner')[0].value,'苏州')
})
test('总记忆关闭后上下文不继续注入确认卡',async()=>{
 reset()
 await cmd.更正记忆('城市=杭州',owner)
 data.memory.enabled=false
 assert.equal(hooks.fact({chat:owner}),'')
})
test('已确认城市在自然对话召回中不被旧冷库优先盖掉',async()=>{
 reset()
 await cmd.更正记忆('城市=苏州',owner)
 plugins['memory-cold']={searchStructured:()=>({items:Array.from({length:3},(_,i)=>({id:'m'+i,chatId:owner.chatId,at:now-3600000*(i+1),text:'住在成都的第'+(i+1)+'个月'}))})}
 const text=await cue.blockForAsync('你还记得我现在住在哪个城市吗？','',owner)
 delete plugins['memory-cold']
 assert.match(text,/苏州/)
})
test('撤回恢复时来源应显示恢复，而非本人新更正',async()=>{
 reset()
 await cmd.更正记忆('城市=杭州',owner)
 await cmd.更正记忆('城市=苏州',owner)
 await cmd.撤回更正(service.activeCards('owner')[0].id,owner)
 const out=await cmd.记忆卡('城市',owner)
 assert.match(out.split('已过期')[0],/恢复/)
})
test('日期里的去年和月日表达同一个范围',()=>{
 const d=planRecall('你还记得去年12月31号的蓝莓吗？',now)
 assert.equal(localStamp(d.from),'2025-12-31 00:00',JSON.stringify(d))
})
test('上个月某一天不能算作整月',()=>{
 const d=planRecall('上个月15号的奶茶',now)
 assert.equal(localStamp(d.from),'2025-12-15 00:00',JSON.stringify(d))
})
test('这周末和上周末兼容，但上周一到周三不能静默只查周一',()=>{
 const d=planRecall('上周一到周三 我们聊的事',now)
 assert(d.error||d.until-d.from===3*86400000,JSON.stringify(d))
})
test('无关键词自然问句不给出语气词检索',()=>{
 const d=planRecall('你还记得昨天我们聊了什么吗？',now)
 assert(!cleanTopic(d.topic)||d.error,JSON.stringify(d))
})

test('第三人称问句遇到真正已入索引的主人同名槽位时不会错答',async()=>{
 reset()
 const st=service.upsertCard({entity:'owner',slot:'城市',value:'苏州',scope:'owner',confirmed:true})
 store.syncTextIndex([{kind:'fact',docKey:'fact:'+st.card.id,refId:st.card.id,text:'主人的所在城市：苏州',chatId:owner.chatId,ownerOnly:true,title:'所在城市',aboutName:'主人',at:now-1}])
 const questions=['我朋友住在哪个城市','她住哪个城市','我妈住在哪里']
 const wrong=[]
 for(const q of questions){
   const r=await hybrid.searchHybrid({query:q,where:{chat:owner,level:'full'},source:'memory',now,localOnly:true})
   if(r.items.some(x=>x.kind==='fact'&&x.refId===st.card.id))wrong.push(q)
 }
 assert.deepEqual(wrong,[])
})
test('主人更正作息后，显式档案检索不能依赖异步索引',async()=>{
 reset()
 store.syncTextIndex([])
 await cmd.更正记忆('作息=晚上十点睡',owner)
 assert.match(await cmd.回想('档案 作息',owner),/晚上十点睡/)
})
test('缺失私聊说话人时不按主人放行全部记忆',async()=>{
 reset()
 store.syncTextIndex([{kind:'hot',docKey:'hot:private',refId:'private',text:'心愿单里的蓝莓蛋糕',chatId:'private:other',ownerOnly:true,at:now-1}])
 const r=await hybrid.searchHybrid({query:'蓝莓',where:{chat:{kind:'private',chatId:'private:owner'},level:'full'},source:'memory',localOnly:true,now})
 assert.equal(r.items.length,0)
})
test('不把没有有效日期的明确历史问题交给全时段冷库',async()=>{
 reset()
 store.syncTextIndex([])
 plugins['memory-cold']={searchStructured:()=>({items:[{id:'a',chatId:owner.chatId,at:now-400*86400000,text:'旧年份的蛋糕'}]})}
 const output=await cue.blockForAsync('你还记得我前两天吃的蛋糕吗？','',owner)
 delete plugins['memory-cold']
 assert.doesNotMatch(output,/旧年份/)
})
test('超出收录的旧卡重用状态时，被撤销的事实不能继续作为当前强锚点',async()=>{
 reset()
 await cmd.更正记忆('城市=成都',owner)
 const id=service.activeCards('owner')[0].id
 store.syncTextIndex([{kind:'fact',docKey:'fact:'+id,refId:id,text:'主人的所在城市：成都',chatId:owner.chatId,ownerOnly:true,title:'所在城市',aboutName:'主人',at:now-1}])
 await cmd.撤回更正(id,owner)
 const r=await cmd.回想('档案 城市',owner)
 assert.doesNotMatch(r,/成都/)
})

test('关闭整体记忆后，定时事实提炼也应当停止',async()=>{
 reset()
 data.memory.enabled=false
 writeFileSync(mem,JSON.stringify({items:[{id:'disable',scope:'owner',text:'本次偏好为白茶',type:'fact',chatId:owner.chatId,at:now}]}))
 let called=0
 await service.syncFromMemories({askFn:()=>{called++;return JSON.stringify([{memId:'disable',entity:'owner',slot:'口味',value:'白茶'}])}})
 assert.equal(called,0)
 assert.equal(service.activeCards().length,0)
})
test('书名中的日期词不充当年月过滤条件',()=>{
 const r=planRecall('你还记得《昨日的美食》吗？',now)
 assert(!r.from&&!r.error&&cleanTopic(r.topic)==='昨日的美食',JSON.stringify(r))
})
test('正常昨日检索与跨年周末正例',async()=>{
 reset()
 const fixture=[
  ['06','2026-01-05T00:00:00','蓝莓货物今天才收到'],
  ['05','2026-01-04T20:00:00','蓝莓货物昨晚已出发'],
  ['04','2026-01-03T10:00:00','蓝莓货物前天预订']
 ]
 store.syncTextIndex(fixture.map(([id,when,text])=>({docKey:'hot:'+id,refId:id,at:Date.parse(when+'+08:00'),chatId:owner.chatId,ownerOnly:true,text,kind:'hot'})))
 const where={chat:owner,level:'full'}
 for(const q of ['你还记得昨天提过的蓝莓吗？','昨晚说的蓝莓','昨晚的蓝莓货物还记得吗？']){
   const r=await hybrid.searchHybrid({query:q,where,localOnly:true,now})
   assert.deepEqual(r.items.map(x=>x.refId),['05'],q)
 }
 assert.equal(localStamp(planRecall('上周末 蓝莓',now).from),'2026-01-03 00:00')
})
