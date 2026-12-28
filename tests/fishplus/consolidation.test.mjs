import test,{beforeEach,after} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {createMemoryStore,shouldForget} from '../../aurabot-src/src/features/memory.js'

const dir=mkdtempSync(join(tmpdir(),'memory-flow-'))
process.env.AURABOT_DATA_DIR=dir
const file=join(dir,'memories.json')
const cursor=join(dir,'modules-data/memory-health/journal-progress.json')
const rows=()=>JSON.parse(readFileSync(file,'utf8'))
const seed=data=>writeFileSync(file,JSON.stringify({items:[],...data}))
const old='2025-03-06'
const other='2025-03-07'
const marker=Date.parse(old+'T12:00:00+08:00')
const block=(chatId,tag,n=3)=>Array.from({length:n},(_,i)=>({chatId,who:'user',text:tag+' '+i,t:marker+i}))
const cfg={ownerQQ:'owner',botQQ:'fish',model:{provider:'fixture',model:'fixture'},memory:{enabled:true,learnSelfStyle:false}}
const chat={kind:'private',userId:'owner',chatId:'private:owner'}
let data,svc,calls,reply
const fixture=()=>createMemoryStore({
  dsh:{llm:{async *stream(params){
    const input=params.messages[0].content[0].text
    calls.push(input)
    yield {type:'text-delta',text:await reply(input,params.system)}
  }}},
  getConfig:()=>cfg,
  log:{info(){},warn(){}},
  hub:{
    chatLogDays:()=>Object.keys(data), chatLogOf:d=>data[d]||[], deleteChatLog:d=>{delete data[d];return true},
    speakersOf:()=>['owner'],
  }
})
beforeEach(()=>{
  rmSync(cursor,{force:true})
  seed({})
  calls=[]
  data={}
  reply=async()=>'[]'
  svc=fixture()
})
after(()=>rmSync(dir,{force:true,recursive:true}))

test('中途关闭记忆会保留流水，丢弃正在生成的提炼结果，并停止新增请求',async t=>{
 t.after(()=>{cfg.memory.enabled=true})
 data[old]=[...block('group:a','合成一'),...block(chat.chatId,'合成二')]
 reply=async()=>{cfg.memory.enabled=false;return '[{"text":"关闭后不能新增的合成内容"}]'}
 const partial=await svc.consolidate()
 assert.equal(partial.partial,true)
 assert.equal(partial.pendingChats,2)
 assert.equal(calls.length,1)
 assert.equal(rows().items.length,0)
 assert.equal(data[old].length,6)
 assert.equal((await svc.consolidate()).ok,false)
 assert.equal(calls.length,1)
 cfg.memory.enabled=true
 reply=async()=>'[]'
 assert.equal((await svc.consolidate()).pendingChats,0)
 assert.equal(data[old],undefined)
})

test('一条会话失败不能清掉整日流水，重启只重试未完成部分',async()=>{
  data[old]=[...block('group:a','港口船票'),...block(chat.chatId,'秋日计划')]
  reply=async text=>{if(text.includes('秋日计划')) throw Error('模型暂不可用'); return '[]'}
  const failed=await svc.consolidate()
  assert.equal(failed.pendingChats,1)
  assert.equal(data[old]?.length,6)
  assert.ok(calls.some(t=>t.includes('港口船票')))
  assert.ok(!readFileSync(cursor,'utf8').includes('港口船票'))
  calls=[]
  reply=async()=>'[]'
  svc=fixture()
  const done=await svc.consolidate()
  assert.equal(done.pendingChats,0)
  assert.equal(data[old],undefined)
  assert.equal(calls.some(s=>s.includes('港口船票')),false)
  assert.equal(calls.some(s=>s.includes('秋日计划')),true)
})

test('提炼返回空串不等于没有要记的内容，文件必须保留', async()=>{
  for (const answer of ['', '我没有按格式返回', '前缀[缺少末尾']) {
    data[old]=block(chat.chatId,'样例')
    reply=async()=>answer
    const result=await svc.consolidate()
    assert.equal(result.pendingDays,1)
    assert.ok(data[old])
  }
})
test('遇到不完整的流水仍能整理另一天，不清理不完整的那一天', async()=>{
  data[old]=[{text:'损坏'}]
  data[other]=block(chat.chatId,'完整')
  const res=await svc.consolidate()
  assert.equal(res.unreadable,1)
  assert.equal(res.pendingDays,1)
  assert.equal(res.days,1)
  assert.ok(data[old])
  assert.equal(data[other],undefined)
})
test('处理期间新增的消息下一轮会单独处理，不丢失原文和时间',async()=>{
  data[old]=block(chat.chatId,'第一批')
  let once=false
  reply=async()=>{
    if(!once) {once=true;data[old].push(...block(chat.chatId,'第二批'))}
    return '[]'
  }
  assert.equal((await svc.consolidate()).pendingDays,1)
  calls=[]
  const result=await svc.consolidate()
  assert.equal(result.days,1)
  assert.ok(calls.every(x=>!x.includes('第一批')))
  assert.ok(calls.some(x=>x.includes('第二批')))
})
test('兼容旧进度，超过 240 条不会跳过最早一批，重启后从剩余部分继续',async()=>{
  seed({processed:{[old]:4}})
  data[old]=[...block(chat.chatId,'以前已处理',4),...block(chat.chatId,'多条',243)]
  const res=await svc.consolidate()
  assert.equal(res.pendingChats,1)
  assert.equal(calls.filter(x=>x.includes('多条 0\n')).length,1)
  assert.ok(calls.every(x=>!x.includes('以前已处理')&&!x.includes('多条 242')))
  calls=[]
  assert.equal((await fixture().consolidate()).pendingDays,0)
  assert.ok(calls.some(x=>x.includes('多条 242')))
  assert.equal(data[old],undefined)
})
test('两个聊天的相似记忆不合并，尤其不能重写另一方的原文',()=>{
  const a=svc.add({text:'周四早上一起去图书馆拿新书',source:'auto',chatId:'group:a'})
  const b=svc.add({text:'周四早上一起去图书馆拿新书',source:'auto',chatId:'group:b'})
  assert.ok(a.id && b.id)
  assert.notEqual(a.id,b.id)
  assert.equal(rows().items.length,2)
})
test('有保护标记的低权重记忆不因久远被自动删除，也不被自动提炼覆盖',async()=>{
  const item={id:'pin',source:'auto',text:'会弹手风琴',at:1,importance:0.1,protected:true,chatId:chat.chatId,about:'owner'}
  assert.equal(shouldForget(item),false)
  seed({items:[item]})
  data[old]=block(chat.chatId,'手风琴')
  reply=async()=>JSON.stringify([{id:'pin',op:'outdated',about:'主人',text:'不再弹手风琴'}])
  await svc.consolidate()
  assert.equal(rows().items.find(x=>x.id==='pin')?.text,item.text)
  assert.ok(!rows().items.find(x=>x.id==='pin')?.invalidAt)
})
test('旧日记和主人档案不能作为群聊或他人私聊的背景',()=>{
  seed({items:[{id:'memo',text:'主人私人日记',source:'diary',scope:'owner',at:Date.now()}],
    profiles:{owner:{name:'本人',text:'个人偏好'},guest:{name:'其他人',text:'跨会话材料'}}})
  const group=svc.contextFor({kind:'group',groupId:'x',chatId:'group:x'},'mock')
  const otherDm=svc.contextFor({kind:'private',userId:'guest',chatId:'private:guest'},'mock')
  assert.doesNotMatch(group+otherDm,/主人私人日记|个人偏好|跨会话材料/)
  assert.match(svc.contextFor(chat,'mock'),/个人偏好/)
})
test('库不可解析时不允许把旧文件覆盖为空库',()=>{
  writeFileSync(file,'{"items":[')
  try{svc.add({text:'这条不能破坏损坏的存档'})}catch{}
  assert.equal(readFileSync(file,'utf8'),'{"items":[')
})

test('已有人物档案时，空响应保留旧内容，只在下一轮重试未更新的对象',async()=>{
  seed({profiles:{owner:{text:'原档案',at:Date.now()-60000}},items:[
    {id:'fruit',at:Date.now()-2000,source:'auto',text:'在上绘画课',about:'owner',importance:.8},
    {id:'garden',at:Date.now()-2000,source:'auto',text:'周末种菜',about:'owner',importance:.7},
    {id:'ticket',at:Date.now()-2000,source:'auto',text:'暑假坐高铁',about:'owner',importance:.9}
  ]})
  reply=async()=> ''
  const first=await svc.consolidate()
  assert.equal(first.pendingProfiles,1)
  assert.equal(rows().profiles.owner.text,'原档案')
  reply=async()=> '正在学画画，周末爱种菜。'
  const next=await fixture().consolidate()
  assert.equal(next.pendingProfiles,0)
  assert.equal(next.profiles,1)
  assert.equal(rows().profiles.owner.text,'正在学画画，周末爱种菜。')
  assert.equal((await svc.consolidate()).profiles,0)
  assert.equal(calls.length,2)
})
test('同一句话的数字和否定发生变化时，不能经模糊去重篡改旧证据',()=>{
  const first=svc.add({text:'一起做项目的会议安排在周三晚上七点，地点是小花园1号',source:'auto',chatId:chat.chatId})
  const second=svc.add({text:'一起做项目的会议安排在周三晚上七点，地点是小花园2号',source:'auto',chatId:chat.chatId})
  assert.ok(first.id && second.id)
  assert.notEqual(first.id,second.id)
  const yes=svc.add({text:'主人喜欢白桃奶茶，平时喝的时候都选择三分糖',source:'auto',chatId:chat.chatId})
  const no=svc.add({text:'主人不喜欢白桃奶茶，平时喝的时候都选择三分糖',source:'auto',chatId:chat.chatId})
  assert.ok(yes.id && no.id)
})
test('模型提出不合格的新记录时不先废止有效旧记录',async()=>{
  const entry={id:'orig',at:Date.now()-3600000,about:'owner',source:'auto',text:'周三晚上一起去开会',importance:.8,chatId:chat.chatId}
  seed({items:[entry]})
  data[old]=block(chat.chatId,'开会')
  reply=async()=>JSON.stringify([{op:'outdated',id:'orig',text:'你好',about:'主人'}])
  await svc.consolidate()
  assert.ok(!rows().items[0].invalidAt)
})

test('相同长度的流水在提炼过程中被更换，下一轮须读到变化的行',async()=>{
  data[old]=block(chat.chatId,'初次')
  let once=false
  reply=async()=>{if(!once){once=true;data[old]=block(chat.chatId,'替换')}return '[]'}
  assert.equal((await svc.consolidate()).pendingDays,1)
  calls=[]
  await fixture().consolidate()
  assert.equal(data[old],undefined)
  assert.ok(calls.some(t=>t.includes('替换')))
})
test('不接受结构无效的列表，也不允许无效的修订文本',async()=>{
  seed({items:[{id:'seed',at:10,eventAt:2,importance:.9,chatId:chat.chatId,about:'owner',source:'auto',text:'喜欢周末运动'}]})
  data[old]=block(chat.chatId,'旧事')
  reply=async()=> '[{}]'
  assert.equal((await svc.consolidate()).pendingDays,1)
  reply=async()=>JSON.stringify([{id:'seed',op:'update',text:'你好'}])
  await svc.consolidate()
  assert.equal(rows().items[0].text,'喜欢周末运动')
})
test('较老的依据不得改写近期事实，允许更新时保留实际事件时间',async()=>{
  const first={id:'seed',at:100,importance:.9,chatId:chat.chatId,about:'owner',source:'auto',text:'喜欢周末运动'}
  reply=async()=>JSON.stringify([{id:'seed',op:'update',text:'新的兴趣是种花'}])
  seed({items:[{...first,eventAt:marker+100}]})
  data[old]=block(chat.chatId,'旧事')
  await svc.consolidate()
  assert.equal(rows().items[0].text,first.text)
  seed({items:[{...first,eventAt:marker-100}]})
  data[old]=block(chat.chatId,'新事')
  await svc.consolidate()
  assert.equal(rows().items[0].text,'新的兴趣是种花')
  assert.equal(rows().items[0].eventAt,marker+2)
})
test('容量已满时不能声称新记录保存成功',()=>{
  seed({items:Array.from({length:3000},(_,i)=>({source:'panel',id:'p'+i,text:'已保护事项 '+i,protected:true}))})
  const r=svc.add({source:'auto',text:'合成临时记忆',chatId:chat.chatId})
  assert.equal(r.ok,false)
  assert.equal(rows().items.length,3000)
})
test('手动固定不被自动改写、遗忘，自动遗忘须留恢复副本',async()=>{
  const x={id:'manual',at:1,importance:.01,chatId:chat.chatId,about:'owner',source:'auto',text:'喜欢周末运动'}
  seed({items:[x,{...x,id:'other',text:'不用的旧记忆'}]})
  cfg.ext={'memory-map':{pinIds:x.id}}
  try {
    data[old]=block(chat.chatId,'旧事')
    reply=async()=>JSON.stringify([{id:'manual',op:'update',text:'无依据变更'}])
    await svc.consolidate()
    assert.equal(rows().items.length,1)
    assert.equal(rows().items[0].text,x.text)
    assert.match(readFileSync(join(dir,'modules-data/memory-compact/removed.jsonl'),'utf8'),/"other"/)
  } finally {delete cfg.ext}
})

test('同一天只有一两句话属于等待补齐，不告警也不丢弃',async()=>{
  const today=new Date(Date.now()+8*3600_000).toISOString().slice(0,10)
  data[today]=block(chat.chatId,'少量',2)
  const a=await svc.consolidate({includeToday:true})
  assert.equal(a.heldChats,1)
  assert.equal(a.pendingDays,0)
  assert.equal(calls.length,0)
  data[today].push(...block(chat.chatId,'补足',1))
  const b=await fixture().consolidate({includeToday:true})
  assert.equal(b.heldChats,0)
  assert.ok(calls.some(x=>x.includes('少量')&&x.includes('补足')))
  assert.equal(data[today].length,3)
})
test('关闭整理时保留已有进度的原始文件',async()=>{
  seed({consolidation:{[old]:{count:1,through:{}}}})
  data[old]=block(chat.chatId,'等待补齐')
  await svc.tick()
  assert.ok(data[old])
})
test('读取进度异常宁可保留，不得把待重试文件视为整日已完成', async()=>{
  mkdirSync(join(dir,'modules-data/memory-health'),{recursive:true})
  writeFileSync(cursor,'{')
  data[old]=block(chat.chatId,'进度异常')
  const result=await svc.consolidate()
  assert.equal(result.ok,false)
  assert.ok(data[old])
  assert.equal(calls.length,0)
})
