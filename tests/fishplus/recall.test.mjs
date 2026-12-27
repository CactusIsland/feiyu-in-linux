import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openHybridStore } from '../../modules/memory-hybrid/store.mjs'

const root = mkdtempSync(join(tmpdir(), 'fish-recall-'))
const dir = join(root, 'plugins-data/aurabot')
const data = join(dir, 'modules-data/memory-hybrid')
mkdirSync(data, {recursive: true})
process.env.DSH_HOME = root
const { default: plugin } = await import('../../modules/memory-hybrid/index.mjs')
const clock = s => Date.parse(s + '+08:00')
const now = clock('2026-01-05T10:00')
const chat = {kind:'private', userId:'owner', chatId:'private:owner'}
const where = {chat,level:'full'}
const doc = (key, text, when, extra={}) => ({
  kind:'hot', docKey:'hot:'+key, refId:key, text, chatId:chat.chatId,
  at:clock(when), ownerOnly:true, ...extra
})
const baseline = [
  doc('old','蓝莓 预订','2025-12-28T18:00'),
  doc('early','蓝莓 订了两箱','2026-01-04T00:00'),
  doc('evening','蓝莓 送到门口','2026-01-04T23:59:59'),
  doc('today','蓝莓 新订单','2026-01-05T00:00')
]
let cleanup=[]
const use = {}
const commands = {}
const mocks = {
  config:()=>({ownerQQ:'owner'}), settings:()=>({...plugin.defaults,useEmbedding:false}),
  log:{info(){},warn(){},debug(){}}, tool(){}, rule(){}, route(){}, later(){}, every(){},
  use:id=>use[id], command:x=>{commands[x.name]=x}, onDispose:h=>cleanup.push(h)
}
let store, service
before(()=>{
  store=openHybridStore(join(data,'hybrid.db'))
  service=plugin.setup(mocks)
})
beforeEach(()=>{
  store.syncTextIndex(baseline)
  for (const k of Object.keys(use)) delete use[k]
})
after(()=>{
  cleanup.forEach(fn=>fn())
  store?.close()
  rmSync(root,{recursive:true,force:true})
})

test('昨天只在北京时间昨天查询，包含零点，不含今天 00:00',async()=>{
  const result=await service.searchHybrid({query:'昨天的蓝莓',source:'memory',where,now})
  assert.deepEqual(result.items.map(x=>x.refId).sort(),['early','evening'])
})

import { openStore, toFtsText } from '../../modules/message-index/store.mjs'
import { DatabaseSync } from 'node:sqlite'
import { planRecall } from '../../modules/memory-hybrid/time-window.mjs'
test('过滤在原文排序与 limit 之前发生；日历范围内不能被别处的同词顶掉',async()=>{
  const path=join(root,'chat.db')
  const msg=openStore(path)
  const fixture=new DatabaseSync(path)
  try {
    const data=[...Array.from({length:35},(_,i)=>['2026-01-05T03:00','越界'+i]),
      ['2026-01-04T16:30','范围内'], ['2025-12-31T18:00','跨年样本']]
    for (const [i,[time,what]] of data.entries()) {
      const result=fixture.prepare('INSERT INTO messages(chatId,sessionId,role,at,text,hash) VALUES(?,?,?,?,?,?)')
        .run(chat.chatId,'mock','user',clock(time),'橙子 '+what,'test'+i)
      fixture.prepare('INSERT INTO messages_fts(rowid,text,chatId,at) VALUES(?,?,?,?)')
        .run(result.lastInsertRowid,toFtsText('橙子 '+what),chat.chatId,clock(time))
    }
    use['message-index']=msg
    const res=await service.searchHybrid({query:'昨天 橙子',where,now,source:'chat',limit:1})
    assert.equal(res.items.length,1)
    assert.match(res.items[0].text,/范围内/)
    assert.equal((await service.searchHybrid({query:'昨天凌晨 橙子',where,now,source:'chat'})).items.length,0)
    assert.match((await service.searchHybrid({query:'上个月 橙子',where,now,source:'chat'})).items[0].text,/跨年样本/)
  } finally { fixture.close(); msg.close() }
})
test('范围同样限制语义召回，取不到证据时不改查全部时间', async()=>{
  await store.backfillEmbeddings(async batch=>batch.map(()=>[1,0]),{vecModel:'fixture'})
  const a=store.search({query:'不重合关键词',ownerMode:true,now,queryVec:[1,0],...planRecall('昨晚',now)})
  assert.deepEqual(a.items.map(x=>x.refId),['evening'])
  assert.equal((await service.searchHybrid({query:'前天 蓝莓',source:'memory',where,now})).items.length,0)
})
test('跨年周界、闰日、相对日、不可能日期与多时段',()=>{
  const start=(q)=>new Date(planRecall(q,now).from).toISOString()
  assert.equal(start('上周三 图书馆'),new Date(clock('2025-12-31T00:00')).toISOString())
  assert.equal(start('12月31日 图书馆'),start('上周三'))
  assert.equal(start('上周末的照片'),start('2026-01-03'))
  assert.equal(start('最近三天'),start('前天'))
  assert.equal(start('昨晚蓝莓'),start('昨天晚上'))
  assert.ok(planRecall('2024年2月29日',now).from)
  for(const q of ['2025年2月29日','2025年13月1日','昨天和今天','今晚','最近0天']) assert.ok(planRecall(q,now).error,q)
})

test('只更正日期和可信度也能立即生效，向量无需再次付费生成',async()=>{
  await store.backfillEmbeddings(async batch=>batch.map(()=>[0,1]),{vecModel:'fixture'})
  const changed = baseline.map(row=>row.refId==='old'?{...row,at:clock('2026-01-04T21:00'),importance:0.99,meta:{source:'corrected'}}:row)
  store.syncTextIndex(changed)
  assert.equal(store.state().pending,0)
  const a=store.search({query:'蓝莓',ownerMode:true,now,...planRecall('昨晚 蓝莓',now)})
  const x=a.items.find(row=>row.refId==='old')
  assert.ok(x)
  assert.equal(x.importance,0.99)
  assert.equal(x.meta.source,'corrected')
})

test('主人可用 /回想 找带日期的证据；群聊、其他私聊、后台不返回',async()=>{
  const cmd=commands['回想']
  assert.ok(cmd)
  const oldFetch=globalThis.fetch
  let calls=0
  globalThis.fetch=async()=>{calls++;throw Error('离线命令不需要模型')}
  try {
    const result=await cmd.run('2025-12-28 蓝莓',chat)
    assert.match(result,/12-28/)
    assert.match(result,/预订/)
    assert.doesNotMatch(result,/送到|新订单/)
    assert.match(await cmd.run('2024-10-03 蓝莓',chat),/没找到/)
    for (const msg of [{...chat,userId:'visitor'},{...chat,kind:'group',chatId:'group:g'},{kind:'system'},null]) {
      assert.doesNotMatch(String(await cmd.run('蓝莓',msg)),/订了两箱|预订|新订单|送到/)
    }
    assert.equal(calls,0)
  }finally{globalThis.fetch=oldFetch}
})
test('错误的会话映射不能扩大召回范围',async()=>{
  const stranger={...where,chat:{kind:'private',userId:'visitor',chatId:'private:visitor'}}
  for (const w of [null,stranger,{level:'full',chat:{kind:'private'}},{...where,chat:{...chat,userId:'visitor'}}]) {
    const result=await service.searchHybrid({query:'蓝莓',where:w,now})
    assert.equal(result.items.length,0)
  }
})

test('自然提问不能用时间外的旧回忆覆盖昨日，也不暗中退回全库',async()=>{
  const {default: cuePlugin}=await import('../../modules/cue-recall/index.mjs')
  const requests=[]
  use['memory-hybrid']={planRecall:(q)=>planRecall(q,now),searchHybrid:params=>{
    requests.push(params.query)
    return service.searchHybrid({...params,now,localOnly:true})
  },cleanTopic:service.cleanTopic}
  use['memory-cold']={searchStructured:()=>({items:[{id:'old',chatId:chat.chatId,at:clock('2024-12-21T04:00'),text:'旧资料在别的年份'}]})}
  const cue=cuePlugin.setup({...mocks,settings:()=>cuePlugin.defaults,on(){}})
  const a=await cue.blockForAsync('你还记得昨天的蓝莓吗','',chat)
  assert.match(a,/订了两箱|送到门口/)
  assert.doesNotMatch(a,/旧资料|新订单/)
  const b=await cue.blockForAsync('昨天聊过的法语教材呢','',chat)
  assert.doesNotMatch(b,/旧资料/)
  assert.match(b,/没找到|记不清/)
  assert.equal(requests.length,2)
  assert.match(requests[0],/昨天/)
  assert.equal(await cue.blockForAsync('今天去散步吧','',chat),'')
})

test('主人明确更正后即使索引尚未同步，也不会把旧卡当成现状', async()=>{
  store.syncTextIndex([doc('wrong', '主人现在住成都', '2026-01-04T00:00', {kind:'fact',docKey:'fact:wrong'})])
  const correct = {id:'right',value:'苏州',entity:'owner',entityName:'主人',slot:'所在城市',
    confirmed:true,supersedesId:'wrong',scope:'owner',updatedAt:now-10,validFrom:now-10}
  use['fact-cards']={activeCards:()=>[correct]}
  const res=await service.searchHybrid({query:'我现在住在哪个城市',where,source:'memory',now})
  assert.equal(res.items[0]?.refId,'right')
  assert.match(res.items[0].text,/苏州/)
  const revoked=await service.searchHybrid({query:'成都',where,source:'memory',now})
  assert.deepEqual(revoked.items,[])
  const old=await service.searchHybrid({query:'昨天 城市',where,source:'memory',now})
  assert.deepEqual(old.items,[])
  const external=await service.searchHybrid({query:'我现在住在哪个城市',where:{level:'social',chat:{kind:'group',chatId:'group:a'}},now})
  assert.deepEqual(external.items,[])
})
test('关键词锚定不能把第三人称提问错答成主人资料',async()=>{
  use['fact-cards']={activeCards:()=>[{id:'ownerFact',entity:'owner',value:'苏州',slot:'所在城市',scope:'owner',confirmed:true}]}
  for(const q of ['她住哪个城市','我朋友住在哪个城市','他现在住哪','我妈住在哪里']) {
    assert.equal((await service.searchHybrid({query:q,where,source:'memory',now})).items.length,0)
  }
})

test('可见范围改变时保留相同文本的本地向量，关闭向量许可时清空',async()=>{
  const only=baseline[0]
  store.syncTextIndex([only])
  await store.backfillEmbeddings(async batch=>batch.map(()=>[1,0]),{vecModel:'demo'})
  store.syncTextIndex([{...only,ownerOnly:false,publicOk:true}])
  assert.equal(store.state().withVec,1)
  assert.equal(store.search({query:'语义',chatId:'group:a',queryVec:[1,0]}).items.length,1)
  store.syncTextIndex([{...only,embedOk:false}])
  assert.equal(store.state().withVec,0)
  assert.equal(store.state().pending,0)
})
test('向量请求期间被更新的正文不能拿到旧向量',async()=>{
  const first={...baseline[0],text:'蓝莓'}
  store.syncTextIndex([first])
  const r=await store.backfillEmbeddings(async ()=>{
    store.syncTextIndex([{...first,text:'新内容'}])
    return [[0,1]]
  },{vecModel:'fixture'})
  assert.equal(r.embedded,0)
  assert.equal(store.state().pending,1)
  assert.equal(store.search({query:'旧含义',queryVec:[0,1],ownerMode:true}).items.length,0)
})
