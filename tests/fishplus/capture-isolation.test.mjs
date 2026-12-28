// Exercise the real QQ hub, transport and account monitor against an in-memory gateway.
import {test, after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const root=mkdtempSync(join(tmpdir(),'fish-capture-'))
process.env.DSH_HOME=root
process.env.AURABOT_DATA_DIR=join(root,'plugins-data/aurabot')
after(()=>rmSync(root,{recursive:true,force:true}))
const {createHub}=await import('../../aurabot-src/src/chat/hub.js')
const {createOneBotClient}=await import('../../aurabot-src/src/onebot/client.js')
const watch=(await import('../../modules/account-watch/index.mjs')).default
const log={info(){},debug(){},warn(){}}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
const owner={kind:'private',userId:'1',chatId:'private:1'}
function fixture(t) {
  t.mock.timers.enable({apis:['Date','setInterval'],now:Date.parse('2026-12-28T12:00:00+08:00')})
  const cfg={ownerQQ:'1',botQQ:'2',enabled:true,dryRun:false,stickers:{faces:false}}
  const dir=mkdtempSync(join(root,'acct-'))
  const f={events:[],calls:[],actions:[],handlers:{},timers:[],closed:[],options:{...watch.defaults},cfg}
  const original=globalThis.fetch
  globalThis.fetch=async (url,options)=>{
    const action=String(url).split('/').at(-1)
    f.calls.push(action)
    let res={status:'ok',data:{}}
    if(action==='get_status')res.data.online=true
    else if(action==='get_login_info')res.data.user_id=2
    else {
      f.actions.push([action,JSON.parse(options.body)])
      res=f.response ?? {status:'ok',data:{message_id:'receipt-'+f.actions.length}}
    }
    return {json:async()=>res}
  }
  let hub
  const bot=f.bot=createOneBotClient({
    endpoint:()=>({httpUrl:'https://offline.invalid'}),log,retryDelays:[],
    isCapturing:()=>hub?.isCapturing?.()===true,
    onSent:info=>{f.events.push(info);f.handlers['onebot/sent']?.(info)}
  })
  hub=f.hub=createHub({
    dsh:{},onebot:bot,log,getConfig:()=>cfg,isMuted:()=>false,
    hooks:{send:(message,info)=>{f.lastSend=info;f.handlers.send?.(message,info);return f.drop?null:message}}
  })
  t.after(()=>{
    f.closed.forEach(cb=>cb())
    hub.disposeRecentMedia?.()
    globalThis.fetch=original
  })
  const setup={
    dataDir:()=>dir,settings:()=>f.options,config:()=>cfg,log,
    onebot:(...args)=>bot.call(...args),
    sendText:(...args)=>hub.sendText(...args),
    on:(name,fn)=>{f.handlers[name]=fn},onDispose:fn=>f.closed.push(fn),
    every:(_ms,fn)=>f.timers.push(fn),command:x=>{f.command=x.run},route(){},
  }
  watch.setup(setup)
  f.state=()=>JSON.parse(readFileSync(join(dir,'state.json'),'utf8'))
  f.seed=x=>writeFileSync(join(dir,'state.json'),JSON.stringify({...f.state(),...x}))
  f.send=()=>hub.sendText(owner.chatId,'测试消息')
  return f
}

test('同一分钟重复捕获 12 条回复不会触发限速告警或向网关发送消息',async t=>{
  const f=fixture(t)
  await tick()
  for(let n=0;n<12;n++){
    const result=await f.hub.capture(()=>f.send())
    assert.equal(result.sent.length,1)
  }
  await tick()
  assert.equal(f.actions.length,0)
  assert.equal(f.state().alerts.length,0)
  assert.deepEqual(f.state().sentByMinute,{})
  assert.equal(f.lastSend.simulated,true)
})

test('只有收到消息编号才累计速率，干跑、被拦截、空回执、网关拒绝都不计数',async t=>{
  const f=fixture(t)
  await tick()
  f.cfg.dryRun=true
  await f.send()
  f.cfg.dryRun=false
  f.drop=true
  await f.send()
  f.drop=false
  for(const failure of [{status:'failed',retcode:1},{status:'ok',data:{}},{status:'ok',data:{message_id:' '}}]){
    f.response=failure
    await f.send()
  }
  assert.deepEqual(f.state().sentByMinute,{})
  assert.deepEqual(f.events,[])
  f.response=null
  for(let n=0;n<11;n++)await f.send()
  await f.bot.call('get_status')
  assert.equal(f.state().alerts.length,0)
  assert.equal(f.events.length,11)
  assert.deepEqual(f.events[0],{action:'send_private_msg'})
  await f.send()
  await tick()
  assert.equal(f.state().alerts.length,1)
  assert.equal(f.actions.filter(([,params])=>JSON.stringify(params).includes('账号提醒')).length,1)
  assert.equal(f.actions.at(-1)[1].user_id,1)
})

test('捕获里直接请求 OneBot 写操作也会被挡住，并发正常回复仍可确认',async t=>{
  const f=fixture(t)
  await tick()
  const active=f.hub.capture(async()=>{
    await tick()
    assert.equal((await f.bot.call('get_status')).online,true)
    for(const action of ['send_private_msg','send_group_msg','send_msg','send_group_forward_msg','send_poke','set_group_ban','upload_private_file']){
      await assert.rejects(f.bot.call(action,{}),/模拟/)
    }
    await f.handlers.message({...owner,simulated:true,messageId:'sim',text:'安全提醒（合成）'})
  })
  await f.send()
  await active
  await tick()
  assert.equal(f.actions.length,1)
  assert.equal(f.events.length,1)
  assert.equal(f.state().alerts.length,0)
})

test('账号监测关掉后不会统计或创建提醒',async t=>{
  const f=fixture(t)
  await tick()
  f.options.enabled=false
  await f.handlers.message({...owner,text:'安全提醒（合成）'})
  await f.send()
  assert.equal(f.state().alerts.length,0)
  assert.deepEqual(f.state().sentByMinute,{})
})

test('卸载会让在线检查和旧事件处理器失效，模拟安全消息不会生成真实提醒',async t=>{
  const f=fixture(t)
  await tick()
  assert.equal(f.timers.length,1)
  await f.handlers.message({...owner,simulated:true,text:'需要验证（合成）'})
  assert.equal(f.actions.length,0)
  f.closed.forEach(cb=>cb())
  const n=f.calls.length
  await f.timers[0]()
  await f.handlers.message({...owner,text:'需要验证（合成）'})
  assert.equal(f.calls.length,n)
  assert.equal(f.state().alerts.length,0)
})
test('已存在的旧版限速提醒不冒充网关回执，账号命令仅回应主人私聊',async t=>{
  const f=fixture(t)
  await tick()
  f.seed({alerts:[{at:Date.now(),text:'发送太快：这一分钟已经 12 条，注意风控'}]})
  assert.match(await f.command('',owner),/旧版.*模拟/)
  assert.equal(await f.command('',{...owner,kind:'group',chatId:'group:fixture'}),'请在主人私聊使用。')
  assert.equal(f.state().alerts[0].text,'发送太快：这一分钟已经 12 条，注意风控')
})
test('捕获中的延迟回调仍受门禁约束，正常读取和后续真实请求不被阻止',async t=>{
  const f=fixture(t)
  await tick()
  let deferred
  await f.hub.capture(()=>{deferred=tick().then(()=>f.bot.call('send_private_msg',{}))})
  await assert.rejects(deferred,/模拟/)
  assert.equal(f.actions.length,0)
  assert.equal(f.hub.isCapturing(),false)
  await f.send()
  assert.equal(f.actions.length,1)
})
test('模拟仍执行出站过滤，但不写统计、样本或真实私聊语料',async()=>{
  const guard=(await import('../../modules/outbound-guard/index.mjs')).default
  const handlers={},routes={},messages=[]
  const config=()=>({ownerQQ:'fixture-owner',enabled:true})
  guard.setup({
    config,settings:()=>guard.defaults,log:{...log,warn:m=>messages.push(m)},rule(){},later(){},
    route:(name,fn)=>{routes[name]=fn},on:(name,fn)=>{handlers[name]=fn}
  })
  const before=JSON.stringify(await routes['/state']())
  const info={chatId:'group:demo',simulated:true}
  const sample='这是一个不能进入真实私聊语料的合成测试句子，仅供测试使用。'
  await handlers.message({...owner,chatId:'private:fixture-owner',text:sample,simulated:true})
  const seg=text=>[{type:'text',data:{text}}]
  const sanitized=await handlers.send(seg('测试内容 fixture-owner'),info)
  assert.doesNotMatch(JSON.stringify(sanitized),/fixture-owner/)
  assert.equal(JSON.stringify(await routes['/state']()),before)
  assert.equal(await handlers.send(seg(sample),{...info,simulated:false}),undefined)
  await handlers.send(seg('测试内容 fixture-owner'),{...info,simulated:false})
  const stats=await routes['/state']()
  assert.equal(stats.maskedOwnerQQ,1)
  assert.doesNotMatch(JSON.stringify([stats,messages]),/fixture-owner|测试内容|group:demo/)
})

test('确认后的统计回调即使抛错，也不改变投递结果或重试',async t=>{
  let calls=0
  const old=globalThis.fetch
  t.after(()=>{globalThis.fetch=old})
  globalThis.fetch=async()=>{calls++;return {json:async()=>({status:'ok',data:{message_id:'accepted'}})}}
  const bot=createOneBotClient({endpoint:()=>({httpUrl:'https://offline.invalid'}),log,
    onSent:()=>{throw Error('统计失败')}})
  assert.equal((await bot.call('send_private_msg',{})).message_id,'accepted')
  assert.equal(calls,1)
})
