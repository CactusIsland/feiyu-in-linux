#!/usr/bin/env node
// Local status check. Never sends a QQ message, triggers a model or prints a source object.
import {pathToFileURL} from 'node:url'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
const BJ=8*3600_000
const minute=ms=>Math.floor((ms+BJ)/60000)%1440
function slot(value){
 const m=typeof value==='string' && /^([01]?\d|2[0-3])[:：]([0-5]?\d)$/.exec(value.trim())
 return m ? Number(m[1])*60+Number(m[2]) : null
}
const quantity=n=>Number.isSafeInteger(n)&&n>=0?n:null
const clock=ms=>Number.isFinite(ms)&&ms>0&&ms<8.63e15?new Date(ms+BJ).toISOString().slice(0,16).replace('T',' '):null
function inWindow(ms,from,to){
 if(from==null||to==null)return null
 return from>to ? minute(ms)>=from || minute(ms)<to : minute(ms)>=from&&minute(ms)<to
}
function sameModel(cfg){
 const active=cfg?.model
 if (!active?.provider || !active?.model) return false
 const c=cfg.chatModels || {}
 return [c.privateDefault,c.groupDefault,...Object.values(c.privates||{}),...Object.values(c.groups||{})].every(m=>
  !m?.model || !m.provider || (m.model===active.model && m.provider===active.provider &&
    (!m.reasoningEffort || m.reasoningEffort===active.reasoningEffort)))
}
export function checkShared(core,state,room,life,now=Date.now()){
 const result={sharedVoice:false,modelSelection:false,townRest:false,liveMood:false}
 try{
  const home=process.env.AURABOT_DATA_DIR || join(process.env.DSH_HOME||'/var/lib/dsh','plugins-data/aurabot')
  const cfg=state.config
  const id=String(cfg.persona?.current||'dafeiyu')
  if(!/^[a-z0-9_-]+$/i.test(id))return result
  const card=readFileSync(join(home,'personas',id+'.md'),'utf8')
  const voice=core.sharedVoice(card)
  result.sharedVoice=!!voice && voice===core.currentVoice() && core.qqPersona(card).startsWith(voice)
    && core.townPersona().startsWith(voice)
  result.modelSelection=!!core.primaryModel() && core.primaryModel()===cfg.model.provider+'/'+cfg.model.model
  const [from,to]=core.scheduleText().split('-')
  result.townRest=slot(from)===slot(life.sleepWindow[0]) && slot(to)===slot(life.sleepWindow[1])
    && core.quietNow(now)===state.purpose.sleeping
  result.liveMood=cfg.mood?.enabled===false || cfg.modules?.mood?.enabled===false ||
    (Number.isFinite(room.mood)&&Number.isFinite(state.mood?.value)&&Math.abs(room.mood-state.mood.value)<=1)
 }catch{/* Only fixed booleans cross the diagnostic boundary. */}
 return result
}
export function summarize({state,room,life,health,town},now=Date.now(),core=undefined){
 const onebot=state?.onebot,cfg=state?.config,purpose=state?.purpose
 const start=slot(purpose?.quietStart),end=slot(purpose?.quietEnd)
 const bodySlot=life?.sleepWindow||[]
 const scheduled=inWindow(now,slot(bodySlot[0]),slot(bodySlot[1]))
 const override=life?.sleepOverride
 const expected=override && now>=override.at && (!override.until||now<override.until) ? override.asleep : scheduled
 const criticalTime=inWindow(now,1410,540)||expected===true||life?.asleep===true
 const next=purpose?.status?.nextFireAt
 const modules=Array.isArray(state?.modules)?state.modules:[]
 const alerts=Array.isArray(health?.alerts)?health.alerts:[]
 const queue=health?.metrics?.consolidation
 const profileReasons={}
 for(const kind of ['model','empty','changed','paused','deferred']){
  const n=quantity(queue?.profileReasons?.[kind])
  if(n && n<=quantity(queue.pendingProfiles))profileReasons[kind]=n
 }
 const checks={
  ...(core===undefined?{}:checkShared(core,state,room,life,now)),
  status:state?.ok===true,
  receiving:cfg?.enabled===true && cfg?.dryRun===false,
  connected:onebot?.state==='connected',
  sharedModel:sameModel(cfg),
  account:!!(cfg?.ownerQQ&&cfg?.botQQ&&String(cfg.ownerQQ)!==String(cfg.botQQ)&&String(onebot?.login?.uin)===String(cfg.botQQ)),
  modules:modules.some(m=>m?.enabled && m.running)&&modules.every(m=>!!m&&(!m.enabled||(m.running&&!m.error))),
  sameState:room?.ok===true && life?.ok===true && typeof life.asleep==='boolean' && room.asleep===life.asleep,
  scheduled:typeof expected==='boolean' && life?.asleep===expected,
  quietHours:start!==null && end!==null && scheduled!==null,
  rest:typeof purpose?.sleeping==='boolean' && (!criticalTime || purpose.sleeping),
  planned:next===0 || (clock(next)!==null && !(inWindow(next,start,end)||inWindow(next,1410,540))),
  health:!!(quantity(health?.metrics?.hotActive)!==null && Array.isArray(health.alerts)
    && (health.ok===true||alerts.length>0) && alerts.every(a=>a?.level==='warn')),
  town:town?.ok===true && quantity(town.pendingCount)!==null && quantity(town.heldCount)!==null,
 }
 const ok=Object.values(checks).every(Boolean)
 return {ok,status:!ok?'failed':alerts.length?'attention':'healthy',checks,summary:{
  beijing:clock(now),activeModules:modules.filter(m=>m?.running).length,
  asleep:typeof life?.asleep==='boolean'?life.asleep:null,nextCheck:clock(next),
  pendingTown:quantity(town?.pendingCount),heldTown:quantity(town?.heldCount),
  memory:quantity(health?.metrics?.hotActive),pendingVectors:quantity(health?.metrics?.hybrid?.pending),
  pendingProfiles:quantity(queue?.pendingProfiles),profileReasons,alerts:health?.metrics ? alerts.length:null
 }}
}
export async function inspect({shared=false,coreURL}={}){
 let core
 if(shared){
  try{core=await import(coreURL || new URL('../aurabot-src/src/core/fish-life.mjs',import.meta.url).href)}
  catch{core=null}
 }
 const get=async path=>{
  try{
    const response=await fetch('http://127.0.0.1:5043/aurabot/api/'+path,{redirect:'error',signal:AbortSignal.timeout(12000)})
    return response.ok?await response.json():null
  }catch{return null}
 }
 const sample=async()=>{
  const [state,room,life,health,town]=await Promise.all(['state','ext/room/state','ext/life-state/state','ext/memory-health/report','ext/town-notify/state'].map(get))
  return summarize({state,room,life,health,town},Date.now(),core)
 }
 // The five local routes can straddle a sleep/wake boundary. Confirm once in the new minute.
 const before=Date.now(), result=await sample()
 return !result.ok && minute(before)!==minute(Date.now()) ? sample() : result
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
 const output=await inspect({shared:process.argv.includes('--shared')})
 console.log(JSON.stringify(output,null,2))
 if(!output.ok)process.exitCode=1
}
