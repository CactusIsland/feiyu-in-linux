// Synthetic conversations only. No plugin runtime, model, network, real chat history, or database.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

process.env.TZ = 'Asia/Shanghai'
const root=process.argv[2] || fileURLToPath(new URL('../modules/',import.meta.url))
const load = name => readFileSync(resolve(root, name, 'index.mjs'), 'utf8')
  .replace(/^import .*$/gm, '').replace('export default {', 'const plugin = {') + '\nplugin'
const continuityCode = load('continuity')
const budgetCode = load('session-budget')
const DAY = 86400_000
const NOW = Date.parse('2026-12-28T12:00:00+08:00')
const owner = { kind: 'private', chatId: 'private:31', userId: '31', groupId: '' }
const other = { ...owner, chatId: 'private:32', userId: '32' }
const group = { ...owner, kind: 'group', chatId: 'group:41', groupId: '41' }
const system = { kind: 'system', chatId: 'system:town-notify' }
const row = (text, ago=60000, chat=owner) => ({ chatId: chat.chatId, uid: chat.userId, t: NOW - ago, who: '访客', text })
const answer = (text, ago=50000) => ({ chatId:owner.chatId, who:'bot', text, t:NOW-ago })
const note = (overrides={}) => ({
  kind:'private', source:'auto', at:NOW-80000, lastT:NOW-100000,
  text:'心情：开心；没聊完：要画星空手账封面；细节：选蓝色；下次：想试试银色；猜想：可能喜欢紫色',
  thoughts:'无依据的推测', ...overrides,
})
const noop = () => {}
function fixture({ rows=[], indexed=[], savedNote, chats, failSave=false, oldFiles, settings={} }={}) {
  const store = oldFiles ?? new Map()
  if (savedNote || chats) store.set('c/state.json', JSON.stringify({version:1, chats:chats || { [owner.chatId]: savedNote }}))
  const f = {
    files:store, rows, indexed, sent:[], logs:[], asks:[], delayed:[], reads:[], nameless:[],
    now:NOW, failSave, ownerId:owner.userId, ack:true, disabled:false, active:{[owner.chatId]:{sessionId:'s1'}},
    actions:0, asked: async ()=>'心情：普通\n没聊完：周末如何种薄荷\n细节：花盆放阳台\n下次：选土\n猜想：喜欢下雨',
  }
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [f.now])) }
    static now() { return f.now }
  }
  function setup(code, id) {
    const hooks={cmd:{}, on:{}, route:{}}
    const args={
      Date:Clock, join:(...x)=>x.join('/'), mkdirSync:noop, process:{env:{}},
      execFile:()=>{ throw Error('no child process') },
      promisify:()=>async()=>({stdout:JSON.stringify({ok:true,last:{at:f.now-60000,promptTokens:f.usage??25123}})}),
      readFileSync:key=>store.get(key)??'{}',
      writeFileSync:(key,v)=>{store.set(key,v)},
      renameSync:(from,to)=>{if(f.failSave)throw Error('simulated failure');store.set(to,store.get(from));store.delete(from)},
    }
    const plugin=runInNewContext(code,args,{timeout:1500})
    const api={
      log:{info:v=>f.logs.push(v),warn:v=>f.logs.push(v)}, dataDir:()=>id,
      config:()=>({ownerQQ:f.ownerId,ownerName:'主人',enabled:true,dryRun:f.dryRun || false}),
      command:c=>{hooks.cmd[c.name]=c.run}, route:(name,fn)=>{hooks.route[name]=fn},
      on:(name,fn)=>{hooks.on[name]=fn}, context:fn=>{hooks.context=fn}, tool:fn=>{hooks.tool=fn},defineTool:t=>t,
      settings:()=>({...plugin.defaults,...settings,enabled:!f.disabled}),
      ask:async q=>{f.asks.push(q); return f.asked(q)},
      every:noop, later:(delay,fn)=>{
        if(delay===8000) f.delayed.push(fn)
        if(delay===600000) f.expire=fn
        return ()=>{if(f.expire===fn)f.expire=null}
      },
      reply:async (chat,text)=>{f.sent.push({chat,text});return f.ack?{message_id:'stub'}:null},
      use:key=>key==='continuity'?f.c?.exports:key==='message-index'?{
        recentByChat:(chatId,n)=>{f.reads.push([chatId,n]);return f.indexed},
        search:()=>{throw Error('global search is never allowed')},
      }:null,
      core:{
        hub:{
          chatLogOf:day=>{f.reads.push(['logs',day]);return day==='2026-12-28'?f.rows:[]},
          sessions:()=>f.active,resetChat:chat=>{f.actions++;delete f.active[chat];return true}, groupName:async()=> '测试群',
        },http:{query:req=>req},
      },
    }
    hooks.exports=plugin.setup(api)
    return hooks
  }
  f.c=setup(continuityCode,'c')
  f.b=setup(budgetCode,'b')
  f.resume=(chat=owner,arg='')=>f.c.cmd['接上'](arg,chat)
  f.natural=(text='刚才聊到哪了？',chat=owner)=>f.c.on.message({...chat,text})
  f.prompt=(queryText='继续',info={})=>f.c.on.prompt([],{queryText,chat:owner,senderId:owner.userId,sessionId:'s2',...info})
  f.context=(chat=owner,sessionId='s2')=>f.c.context({chat,sessionId})
  return f
}

test('主人私聊优先用最新有效原话，跳过播报、自问、口令、无信息回复及其它聊天',async()=>{
  const f=fixture({savedNote:note(),rows:[
    row('原话蓝莓派的配方'),answer('主动播报内容'),row('别的群',40000,group),row('其他私聊',35000,other),
    row('刚才聊到哪了？',30000),row('继续',20000),row('好的',18000),row('验证码是测试样本',10000),
    {...row('错人输入',5000),uid:other.userId},
  ]})
  const result=await f.resume()
  assert.match(result,/私聊原话节选 · 12-28 11:59/)
  assert.match(result,/原话蓝莓派的配方/)
  assert.doesNotMatch(result,/主动播报|别的群|其他私聊|错人|星空|验证码|推测/)
  assert.doesNotMatch(result.split('\n')[0],/蓝莓/)
  assert.equal(f.asks.length+f.sent.length,0)
  assert.equal(f.reads.filter(x=>x[0]!=='logs').length,0)
})
test('摘要有时间与来源，不把猜想、下次计划说成已发生的事',async()=>{
  const f=fixture({savedNote:note({rotation:true})})
  const answer=await f.resume()
  assert.match(answer,/轮转纸条摘要.*11:58/)
  assert.match(answer,/星空手账/)
  assert.doesNotMatch(answer,/猜想|推测|紫色|银色|心情/)
  const detail=fixture({savedNote:note({text:'没聊完：没有；细节：蓝色手账；下次：买个本子'})})
  assert.match(await detail.resume(),/蓝色手账/)
  const blank=fixture({savedNote:note({text:'没聊完：无；细节：没有；下次：编一个话题；猜想：有新计划'})})
  assert.match(await blank.resume(),/没找到/)
})
test('自然问句仅匹配完整短句，不接管引用、多媒体和无关提问',async()=>{
  const f=fixture({savedNote:note()})
  for(const s of ['先别问刚才聊到哪了','接上网线的步骤','上次聊到哪了然后帮我画张图','继续','/接上']) {
    assert.equal(await f.natural(s),false)
  }
  for(const msg of [{...owner,files:[{}]},{...owner,replyId:'test'}]) assert.equal(await f.natural('刚才聊到哪了',msg),false)
  for(const s of ['刚才聊到哪了？','上次我们说到哪儿了','我们刚刚聊到哪里了呢']) assert.equal(await f.natural(s),true)
  assert.equal(f.sent.length,3)
  assert.equal(f.asks.length,0)
  assert.equal(f.sent.every(x=>x.chat.chatId===owner.chatId),true)
})
test('群聊、他人私聊、系统任务、错配账号均拒绝，且不读流水或索引',async()=>{
  const f=fixture({savedNote:note()})
  for(const chat of [group,other,system,{...owner,userId:'32'},{...owner,chatId:group.chatId},{...owner,groupId:'41'},{...group,chatId:owner.chatId}]) {
    assert.doesNotMatch(await f.resume(chat),/星空/)
    assert.equal(await f.natural('刚才聊到哪了',chat),false)
    assert.equal(f.context(chat),'')
    assert.doesNotMatch(await f.c.cmd['纸条']('',chat),/星空/)
  }
  assert.equal(f.sent.length+f.reads.length+f.asks.length,0)
  assert.doesNotMatch(await f.resume(owner,'其他聊天'),/星空/)
  f.disabled=true
  assert.doesNotMatch(await f.resume(),/星空/)
  assert.equal(f.context(),'')
})
test('模拟接续既不输出真实话题，也不会覆盖正在等待确认的真实话题',async()=>{
 const f=fixture({rows:[row('蓝莓怎样冷藏')]})
 await f.natural()
 assert.doesNotMatch(await f.resume({...owner,simulated:true}),/蓝莓/)
 f.prompt()
 assert.match(f.context(),/蓝莓怎样冷藏/)
})
test('精准接续仅在本人确认的下一轮、匹配会话一次生效，不写用户消息',async()=>{
  const f=fixture({rows:[row('蓝莓怎样冷藏')]})
  await f.natural()
  assert.equal(f.context(),'')
  assert.equal(f.prompt(),undefined)
  assert.equal(f.context(group),'')
  assert.equal(f.context(system),'')
  assert.equal(f.context(other),'')
  assert.equal(f.context(owner,'otherSid'),'')
  assert.match(f.context(),/主人确认续聊.*\n.*蓝莓怎样冷藏/)
  assert.equal(f.context(),'')
  assert.equal(f.files.size,0)
  assert.equal(f.asks.length,0)
})
test('超时、未获回执、转话题、重置缓存和主动轮次均不带出接续摘录',async()=>{
  const f=fixture({rows:[row('蓝莓怎样冷藏')]})
  await f.resume(); f.now+=600001; f.prompt(); assert.equal(f.context(),'')
  f.ack=false
  await f.natural();f.prompt();assert.equal(f.context(),'')
  await f.resume();f.prompt('换个话题');f.prompt();assert.equal(f.context(),'')
  await f.resume();f.prompt('继续',{proactive:true});assert.equal(f.context(),'')
  await f.resume();f.prompt('继续',{senderId:'32'});assert.equal(f.context(),'')
  await f.resume();f.prompt('继续',{extraSenders:['32']});assert.equal(f.context(),'')
  await f.resume();await f.c.route['/clear']({chat:owner.chatId});f.prompt();assert.equal(f.context(),'')
})
test('历史纸条时效按实际对话计算，拒绝未来和错域记录',async()=>{
  for(const override of [{lastT:NOW-8*DAY},{lastUserAt:NOW-8*DAY},{lastT:NOW+1000},{kind:'group'},{at:NOW+1}]) {
    const f=fixture({savedNote:note(override)})
    assert.equal(f.context(),'')
    assert.match(await f.resume(),/没找到/)
  }
  const stale=fixture({savedNote:note({lastUserAt:NOW-2*DAY})})
  assert.match(stale.context(),/超过一天/)
  assert.ok(await stale.natural())
  assert.match(stale.sent[0].text,/最近一天没找到/)
  assert.match(await stale.resume(),/星空手账/)
})
test('仅精确会话最近索引可兜底，拒绝助手、错前缀、提示段、群聊及错号',async()=>{
  const at=NOW-80000
  const f=fixture({indexed:[
    {role:'user',at,text:'【私聊】A(31)：栀子花怎么开花\n附加的引用内容'},
    {role:'assistant',at:at+5,text:'【私聊】A(31)：错误角色'},
    {role:'user',at:at+6,text:'【群聊】A(31)：错误前缀'},
    {role:'user',at:at+7,text:'【私聊】B(32)：错误账号'},
    {role:'user',at:at+8,text:'【私聊】A(31)：错误会话',chatId:group.chatId},
    {role:'user',at:at+9,text:'系统内容'},
  ]})
  const ans=await f.resume()
  assert.match(ans,/私聊索引节选.*\n.*栀子花/)
  assert.doesNotMatch(ans,/引用|错误|系统内容/)
  assert.deepEqual(f.reads.at(-1),[owner.chatId,32])
})
test('有效轮转摘要落盘、旧会话重置、模块重载后仍可接上',async()=>{
  const f=fixture({rows:[row('周末要种薄荷'),answer('需要准备什么容器')]})
  const result=await f.b.exports.rotate(owner.chatId,'auto')
  assert.equal(result.ok,true)
  assert.equal(f.asks.length,1)
  assert.equal(f.delayed.length,1)
  f.delayed.shift()()
  assert.equal(f.actions,1)
  const reloaded=fixture({oldFiles:f.files})
  assert.match(await reloaded.resume(),/轮转纸条摘要.*\n.*周末如何种薄荷/)
  assert.equal(reloaded.asks.length,0)
})
test('滚动摘要不串域、不把接续控制句记成主题、不重复请求模型',async()=>{
  const f=fixture()
  const mixed=[row('月光花苗'), row('外群内容',1000,group),row('其他人的私聊',2000,other),
    {...row('错人内容',5000),uid:other.userId}, row('刚才聊到哪了',10000),answer('要注意通风')]
  for(let i=0;i<2;i++) assert.equal(await f.c.exports.updateChat(owner.chatId,mixed,{force:true}),true)
  assert.equal(f.asks.length,1)
  assert.match(f.asks[0].text,/月光花苗/)
  assert.doesNotMatch(f.asks[0].text,/外群|其他人|错人|刚才聊到哪了/)
  assert.equal(f.c.exports.noteOf(owner.chatId).lastUserAt,NOW-60000)
})
test('历史索引轮转保留聊天范围，旧摘要上下文不能被重新刷新',async()=>{
  const f=fixture({savedNote:note({lastT:NOW-12*DAY}),indexed:[
    {role:'user',at:NOW-DAY,text:'【私聊】A(31)：周末种薄荷'},
    {role:'user',at:NOW-10000,text:'【私聊】B(32)：错误账号'},
    {role:'user',at:NOW-5000,text:'【私聊】A(31)：错误会话',chatId:group.chatId},
  ]})
  const r=await f.b.exports.rotate(owner.chatId)
  assert.equal(r.ok,true)
  assert.equal(f.asks.length,1)
  assert.match(f.asks[0].text,/周末种薄荷/)
  assert.doesNotMatch(f.asks[0].text,/错误|星空/)
  assert.match(await f.resume(),/轮转纸条摘要/)
})
test('纸条落盘失败或轮转期间有新消息时保留活跃会话',async()=>{
  const f=fixture({rows:[row('新的故事')],savedNote:note(),failSave:true})
  assert.equal((await f.b.exports.rotate(owner.chatId)).ok,false)
  assert.equal(f.delayed.length,0)
  assert.equal(f.c.exports.noteOf(owner.chatId).text,note().text)
  f.failSave=false
  assert.equal((await f.b.exports.rotate(owner.chatId)).ok,true)
  f.rows.push(row('刚来的转折',1000))
  f.delayed.shift()()
  assert.equal(f.actions,0)
})
test('清除期间未完成的摘要不能复活已删除的纸条',async()=>{
  const f=fixture({savedNote:note()})
  f.asked=async()=>{
    await f.c.route['/clear']({chat:owner.chatId})
    return '没聊完：延迟返回的旧话题'
  }
  assert.equal(await f.c.exports.updateChat(owner.chatId,[row('有效内容')],{force:true}),false)
  assert.equal(f.c.exports.noteOf(owner.chatId),null)
})
test('第一次写纸条时主动清除，同样取消正在进行的生成',async()=>{
  const f=fixture()
  f.asked=async()=>{
    await f.c.route['/clear']({chat:owner.chatId})
    return '没聊完：我不应当重新出现'
  }
  const update=()=>f.c.exports.updateChat(owner.chatId,[row('同一件事')],{force:true})
  assert.deepEqual(await Promise.all([update(),update()]),[false,false])
  assert.equal(f.asks.length,1)
  assert.equal(f.c.exports.noteOf(owner.chatId),null)
})
test('同一轮转与定时摘要撞车时只写一次，入站昵称叫我也可识别',async()=>{
  const f=fixture({settings:{minNewLines:1}})
  const samples=[{...row('用户发了新问题'),who:'我'},answer('我先想一想')]
  const a=f.c.exports.updateChat(owner.chatId,samples)
  const b=f.c.exports.updateChat(owner.chatId,samples,{force:true,rotation:true})
  assert.deepEqual(await Promise.all([a,b]),[true,true])
  assert.equal(f.asks.length,1)
  assert.match(f.asks[0].text,/对方：用户发了新问题/)
})
test('已进入整理冷却期或单纯播报的聊天不会挤占更新名额',async()=>{
  const f=fixture({
    settings:{minNewLines:2,maxChatsPerRun:1},
    rows:[row('主人讨论薄荷',90000),row('主人聊到花盆',80000),
      row('不够阈值',2000,other),row('已在冷却',7000,group),row('无须重复',8000,group)],
    chats:{[group.chatId]:note({kind:'group',at:NOW-50000})},
  })
  await f.c.exports.tick()
  assert.equal(f.asks.length,1)
  assert.match(f.asks[0].text,/主人讨论薄荷/)
  assert.doesNotMatch(f.asks[0].text,/冷却|不够阈值/)
})
test('有可信历史记录但写盘失败，历史轮转不能清空会话',async()=>{
  const f=fixture({indexed:[{role:'user',at:NOW-DAY,text:'【私聊】A(31)：周末种薄荷'}],failSave:true})
  assert.equal((await f.b.exports.rotate(owner.chatId)).ok,false)
  assert.equal(f.asks.length,1)
  assert.equal(f.delayed.length,0)
  assert.ok(f.active[owner.chatId])
})
test('较新的本私聊索引优先于旧摘要，十分钟后释放暂存，不在试运行回显',async()=>{
  const f=fixture({savedNote:note(),indexed:[{role:'user',at:NOW-10000,text:'【私聊】A(31)：向日葵生长环境'}]})
  assert.match(await f.resume(),/向日葵/)
  f.expire()
  f.prompt()
  assert.doesNotMatch(f.context(),/向日葵/)
  f.dryRun=true
  assert.doesNotMatch(await f.resume(),/向日葵|星空/)
})
test('群聊只读取本群纸条，其他群、私聊或嵌套私聊片段都不能参与群摘要',async()=>{
  const f=fixture()
  assert.ok(await f.c.exports.updateChat(group.chatId,[
    row('本群的小树',80000,group),row('主人私密内容',5000),
    {...row('【私聊】A(31)：不允许引用',1000,group),source:'message-index'},
    {...row('另一群',2000,group),chatId:'group:42'},
  ],{force:true}))
  assert.match(f.asks[0].text,/本群的小树/)
  assert.doesNotMatch(f.asks[0].text,/主人私密|引用|另一群/)
  assert.match(f.context(group),/周末如何种薄荷/)
  assert.equal(f.context(owner),'')
  assert.equal(f.context(system),'')
})

test('会话偏大只在越线、明显增长、更换会话和恢复时记一次',async()=>{
  const f=fixture({settings:{autoRotate:false,warnTokens:18000,rotateTokens:24000}})
  const check=async n=>{f.usage=n; f.now+=3660000; await f.b.exports.tick()}
  const warningCount=()=>f.logs.filter(x=>x.includes('会话偏大')).length
  await check(19000)
  await check(19000)
  await check(19430)
  assert.equal(warningCount(),1)
  await check(21600)
  assert.equal(warningCount(),2)
  await check(22000)
  await check(24010)
  assert.equal(warningCount(),3)
  await check(11000)
  await check(10500)
  assert.equal(f.logs.filter(x=>x.includes('恢复正常')).length,1)
  await check(18300)
  assert.equal(warningCount(),4)
  f.active[owner.chatId]={sessionId:'new'}
  await check(18300)
  assert.equal(warningCount(),5)
  assert.equal(f.actions,0)
})
