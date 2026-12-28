import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

process.env.TZ = 'Asia/Shanghai'
const code = path => readFileSync(new URL((path.startsWith('modules/') ? '../' : '../aurabot-src/') + path, import.meta.url), 'utf8')
const between = (str, a, b) => {
  const i = str.indexOf(a), j = str.indexOf(b, i + a.length)
  assert(i >= 0 && j > i, a)
  return str.slice(i, j)
}
const no = () => {}, pass = v => v
const config = () => ({
  ownerQQ: '1', enabled: true, dryRun: false,
  voice: { enabled: true, autoChance: 0 }, stickers: { enabled: true, autoChance: 0 },
  speakUp: { enabled: false, awakeFrom: 8, awakeTo: 23, maxPerDay: 4, idleMinutes: 40 },
  ext: { purpose: { enabled: true, awakeFrom: 0, awakeTo: 24, maxPerDay: 2, minIntervalMinutes: 240, maxIntervalMinutes: 420 } },
})
const time = h => Date.parse('2026-12-28T' + h + ':00+08:00')
let now = time('11:00'), tests = 0
class Clock extends Date {
  constructor(...a) { super(...(a.length ? a : [now])) }
  static now() { return now }
}
const log = { info: no, debug: no, warn: no, error: no }
const vm = (s, env) => runInNewContext(s, { ...env, Date: Clock }, { timeout: 3000 })
const check = (val, expected, label) => { assert.deepEqual(JSON.stringify(val), JSON.stringify(expected), label); tests++ }
function fixture() {
  let cfg=config()
  const calls=[], history=[], activity=[], outcomes=[], hooks={}, state={asleep:false,muted:false,tts:true}
  const env = {
    hooks, getConfig: () => cfg, log, AsyncLocalStorage, captureStore: new AsyncLocalStorage(),
    onebot: { call: async (method,args,options) => {
      state.lastOptions=options
      calls.push(method)
      const ok=outcomes.length?outcomes.shift():'ok'
      if (ok==='timeout') throw Object.assign(Error('timeout'),{transport:true})
    if (ok==='error') throw Error('offline')
      return ok==='ok'?{ message_id: calls.length }:ok
    } },
    tts:{ speak:async()=>{ if (!state.tts) throw Error('tts');return { file:'mock', engine:'tts' }} },
    readFileSync:()=>Buffer.from('voice'),fetchImage:async()=>Buffer.from('img'),
    stickerOf:no, stickers:{match:()=>({md5:'yyy'}),segmentFor:()=>({type:'image'}),pickForReply:no},
    isMuted:()=>state.muted, isVoiceMuted:()=>false,isVoiceForced:()=>false,
    stripFaceTags:pass,speakableText:pass,hasMention:()=>false,
    lastOwnerChatAt:0, lastBotToOwner:{at:0,text:''}, lastChatAt:0,
    sentIds:new Set(),saidElsewhere:new Map(),groupEngaged:new Map(),groupSaid:new Map(),groupRefs:new Map(),ENGAGE_MS:1000,
    mood:()=>({delay:0}),bubbleDelay:()=>0,sleep:async()=>{}, bump:no,
    parseReply:text=>text==='[沉默]'?{silent:true}:{items:Array.isArray(text)?text:[{kind:'text',value:text}]},
    logChat:(_c,_who,body)=>history.push(body),
    onActivity:e=>activity.push(e.reply),
  }
  hooks.asleep=()=>state.asleep
  const source=between(code('src/chat/hub.js'),'  const outbound = new AsyncLocalStorage()', '  // ---------- 盯 DSH')
  const hub=vm(source+'\n;({deliver, sendText, runProactive, isProactiveQuiet, tryStartProactive, get lastBotToOwner(){return lastBotToOwner},get lastOwnerChatAt(){return lastOwnerChatAt}})',env)
  return {cfg, calls, history,activity, outcomes, hooks,state,hub}
}
const chat='private:1'
{
  const {hub,hooks,state,history,activity,outcomes,calls,cfg}=fixture()
 await hub.deliver(chat,'单独模拟，不需要外层捕获',{simulate:true})
 check([calls.length,history.length,activity.length],[0,0,0],'simulated delivery is always captured')
  outcomes.push('error',null,{})
  for (let i=0;i<3;i++) check((await hub.deliver(chat,'不应记录')).status,'failed','failure and missing message id')
  check([history.length, activity.length, hub.lastBotToOwner.at],[0,0,0],'no phantom output')
  outcomes.push('ok','error','ok')
  let res=await hub.deliver(chat,['a','b','c'].map(value=>({kind:'text',value})))
  check([res.status,res.sent,res.failed,history.at(-1),activity.at(-1)],['partial',2,1,'a c','a c'],'partial')
  for(const kind of ['sticker','image','voice','poke']){
    check((await hub.deliver(chat,[{kind,value:'测试'}])).status,'sent',kind)
  }
  state.tts=false
  check((await hub.deliver(chat,[{kind:'voice',value:'降级'}])).status,'sent','voice fallback')
  outcomes.push('error')
  check((await hub.deliver(chat,[{kind:'voice',value:'降级失败'}])).status,'failed','voice fallback offline')
  for(const kind of ['send','reply','items']){
    hooks[kind]=()=>null
    check((await hub.deliver(chat,'拦截')).status,'skipped',kind)
    delete hooks[kind]
  }
  check((await hub.deliver(chat,'[沉默]')).status,'skipped','silent')
  cfg.dryRun=true
  check((await hub.deliver(chat,'试运行')).status,'skipped','dry run')
  cfg.dryRun=false
  for (const [t,q] of [['23:29',false],['23:30',true],['23:59',true],['00:00',true],['08:59',true],['09:00',false]]) check(hub.isProactiveQuiet(time(t)),q,t)
  state.asleep=true
  check((await hub.deliver(chat,'主动',{proactive:true})).status,'skipped','manual sleep')
  check((await hub.deliver(chat,'被动回复')).status,'sent','manual sleep reply')
  state.asleep=false
  for(const t of ['00:00','06:53','08:59','23:30']){
    now=time(t)
    check((await hub.deliver(chat,'主动',{proactive:true})).status,'skipped','proactive '+t)
    check((await hub.deliver(chat,'被动回复')).status,'sent','reactive '+t)
  }
  now=time('11:00')
  outcomes.push(null,{},'timeout')
  for(let i=0;i<3;i++){
    const unconfirmed=await hub.deliver(chat,'只发一次',{proactive:true})
    check(unconfirmed.uncertain,true,'missing or timed-out ACK')
    check(state.lastOptions?.retries,0,'no blind retransmission')
  }
  await hub.deliver(chat,'被动回复保留默认重试')
  check(state.lastOptions?.retries,undefined,'reactive defaults')
  state.asleep=true
  const old=calls.length
  await hub.runProactive(()=>hub.sendText(chat,'免打扰'))
  check(calls.length,old,'async automatic sendText')
  state.asleep=false
  hooks.send=async msg=>{state.asleep=true;return msg}
  check((await hub.deliver(chat,'跨过睡眠',{proactive:true})).status,'skipped','sleep during last async hook')
  check(calls.length,old,'no send after preflight')
}
const engineSrc=code('src/purpose/engine.js')
const symbols=Array.from(engineSrc.matchAll(/^export (?:const|function) (\w+)/gm),m=>m[1])
const engine=vm(engineSrc.replace(/^export /gm,'')+'\n;({'+symbols.join(',')+'})',{})
const memory={}
const puCode=code('src/purpose/module.js')
const pu=vm(puCode.slice(puCode.indexOf('const MINUTE =')).replace(/^export /gm,'')+'\n;({purposeConfig,purposeResult,createPurpose})',{...engine,dataDir:(...a)=>a.join('/'),readJson:(k,d)=>memory[k]??d,writeJson:(k,v)=>{memory[k]=structuredClone(v)}})
{
  let cfg=config()
  const f=fixture()
  const host=code('src/host.js')
  const src=between(host,'  function purposeOverview()', "  route('/state'")+between(host, "  route('/panel/purpose/run',", "  route('/panel/purpose/config',")+between(host,"  route('/panel/purpose/config',","  })\n")+'  })\n'
  const routes={}
  let verdict='sent'
  const load=vm(src+'\n;purposeOverview',{cfg,hub:f.hub, use:()=>({run:()=>({outcome:verdict})}), route:(k,v)=>routes[k]=v,readBody:pass,log,redactTokens:pass,mergeFromPanel:(c,p)=>({...c,ext:{...c.ext,purpose:{...c.ext.purpose,...p.ext.purpose}}}), setConfig:next=>Object.assign(cfg,next), ...pu})
  let r=load()
  check([r.quietStart,r.quietEnd,r.dailyMax],['23:30','09:00',2],'effective gate')
  const save=routes['/panel/purpose/config']
  const run=routes['/panel/purpose/run']
  for(const v of ['sent','partial','silent','muted','quiet','failed','disabled','delivery-failed','busy']){
    verdict=v
    const res=await run()
    check([res.ok,res.outcome],[v==='sent',v],'result '+v)
  }
  for(const [pacing,expected] of [['active',180],['default',240],['conservative',360]]){
    const a=await save({pacing})
    check(a.purpose.gapMinMinutes,expected,pacing)
  }
  check((await save({awakeFrom:11,awakeTo:20,maxPerDay:3})).ok,true,'save')
  r=load()
  check([r.quietStart,r.quietEnd,r.dailyMax,cfg.speakUp.maxPerDay],['20:00','11:00',3,4],'readback + old independent')
  check((await save({awakeFrom:3,awakeTo:7})).ok,false,'reject asleep-only window')
  const sched=pu.purposeConfig(config())
  const testState={nextFireAt:time('06:53')}
  engine.ensurePurposeSchedule(testState,{now:time('00:20'),config:sched})
  check(testState.nextFireAt,time('09:15'),'legacy nextFireAt fixed')
}
{
  const {hub,state,cfg,calls,outcomes}=fixture()
  let runs=0
  hub.runSystemTurn=async()=>{runs++;return '合并测试'}
  hub.chatLogDays=()=>['fixture']
  hub.chatLogOf=()=>[{t:now-7200000,chatId:chat,who:'owner',text:'今天我想去看书和玩音乐游戏'}]
  const p=pu.createPurpose({getConfig:()=>cfg,hub,log,personaText:()=> '很喜欢和主人说话，喜欢听歌和玩音乐游戏，和主人是很好的朋友。'})
  state.asleep=true
  await p.tick()
  check((await p.fire()).outcome,'quiet','manual blocked')
  check(runs,0,'no generation during sleep')
  state.asleep=false
  outcomes.push('error')
  const res=await p.fire()
  check(res.outcome,'delivery-failed','purpose outcome offline')
  check(p.status().lastSentAt,0,'no false lastSent')
  hub.runSystemTurn=async()=>{state.asleep=true;return '睡眠前生成'}
  check((await p.fire()).outcome,'quiet','sleep while purpose composing')
  check(calls.length,1,'suppress after generation')
}
{
  const {hub,state,outcomes,calls}=fixture()
  const fn=code('modules/town-notify/index.mjs').replace(/^import .*$/gm,'').replace(/^export default /m,'const module = ').replace(/^export /gm,'')
  now=time('08:59')
  const before=now-15*3600000
  const data={lastTs:before,day:'2026-12-27',sentToday:12,recent:[]}
  const events=Array.from({length:20},(_,i)=>({text:'素材编号-'+i,ts:before+1000*(i+1),tag:i===0?'game':'did'}))
  const files={state:JSON.stringify(data),town:JSON.stringify({diary:events})}
  const mod=vm(fn+'\n;module',{process:{env:{}},join:(...arr)=>arr.includes('fishbowl-town')?'town':'state',dirname:pass,mkdirSync:no,existsSync:()=>true,readFileSync:k=>files[k],writeFileSync:(k,v)=>{files[k]=v},renameSync:(a,b)=>{files[b]=files[a]}})
  let tick,runs=0,answer='测试|||合并',during=false,lastPrompt
  hub.runSystemTurn=async(k,t,p)=>{ runs++;lastPrompt=p;if(during) state.asleep=true;return answer }
  mod.setup({core:{hub},settings:()=>({enabled:true,maxPerDay:12}),config:config,every:(_ms,f)=>tick=f,route:no,log})
  const current=()=>JSON.parse(files.state)
  await tick()
  check(runs,0,'town asleep no generation')
  now=time('09:00')
  check(hub.tryStartProactive('purpose'),null,'town priority at 09:00')
  const held=hub.tryStartProactive('town-notify')
  await tick()
  check(runs,0,'no simultaneous wake')
  held.release(true)
  await tick()
  check(runs,0,'cooldown after other proactive')
  now=time('09:16')
  outcomes.push('error')
  await tick()
  check([runs,current().lastTs,calls.length],[1,before,1],'failure retains cursor')
  await tick()
  check(runs,1,'throttle retries')
  during=true
  now=time('09:35')
  await tick()
  check([current().lastTs,calls.length],[before,1],'town sleep mid-generation')
  state.asleep=false
  during=false
  now=time('09:54')
  await tick()
  check([current().lastTs,current().sentToday,calls.length],[events.at(-1).ts,1,2],'wake recap acknowledged')
  check(lastPrompt.includes('素材编号-0'),true,'early urgent included')
  check(current().recent[0].total,20,'all events covered by snapshot')
  await tick()
  check(calls.length,2,'not repeated')
}
console.log('PASS',tests,'assertions, offline fixtures only')
