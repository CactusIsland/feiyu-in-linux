// node tests/room-dining.mjs ./modules [Asia/Shanghai|UTC]
// 使用被测模块、内存文件和模拟时间。测试不读生产配置，不接触 QQ，也不调用模型。
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import { posix, resolve } from 'node:path'
process.env.TZ = process.argv[3] || 'Asia/Shanghai'
const folder = resolve(process.argv[2] || 'modules')
const source = f => readFileSync(resolve(folder,f),'utf8')
  .replace(/^import [^\n]*$/gm,'').replace(/^export default /gm,'const plugin = ').replace(/^export /gm,'')
  .replaceAll('import.meta.url',"'file:///mock/room/index.mjs'")
const lifeJS = source('life-state/index.mjs') + '\nplugin'
const lifestyleJS = source('room/lifestyle.mjs') + '\ncreateLifestyle'
const roomJS = source('room/index.mjs') + '\nplugin'
const at = (hm,day=28) => Date.parse('2026-12-' + day + 'T' + hm + ':00+08:00')
const noop = () => {}
const MIN = 60000
function setup({time=at('11:00'), state={}, settings={}, auto={}, dishes={}, pantry={rice:2,egg:2,milk:2}, bindings={}, existing, dayPlan, noBody=false}={}) {
  let now = time
  const files = existing || new Map([
    ['body/state.json',JSON.stringify(state)],
    ['room/home-life.json',JSON.stringify({auto:{enabled:true,routine:'companion',lastRoutine:'companion',step:0,lastMeal:0,nextAt:0,...auto},dishes,pantry,bindings})],
  ])
  const data = path => JSON.parse(files.get(path))
  const routes = {}, timers = {}, cmds = {}, tools = {}, gifs = [], moods = [], animations = []
  const modules = {mood: {state:()=>({value:60,reason:"mock"}), nudge: (_,s)=>moods.push(s)},pet:{dispatch: async opts=>animations.push(opts)},'pet-shot':{sendGif:async (...opts)=>gifs.push(opts)}}
  class Clock extends Date {
    constructor(...args){super(...(args.length?args:[now]))}
    static now(){return now}
  }
  const env = () => ({
    Date:Clock,join:posix.join,URL,fileURLToPath:url=>url.pathname,process:{env:{DSH_HOME:'/mock'}},mkdirSync:noop,existsSync:f=>files.has(f),
    readFileSync:f=>{if(!files.has(f))throw Error(f);return files.get(f)},writeFileSync:(f,v)=>files.set(f,v),
    renameSync:(f,t)=>{files.set(t,files.get(f));files.delete(f)},
  })
  const api = (dir,opts)=>({
    core:{dayPlan,http:{query:()=>({}),body:async r=>r.payload}},dataDir:()=>dir,settings:()=>opts,config:()=>({ownerQQ:'1'}),use:k=>modules[k],
    on:noop,rule:noop,context:noop,later:noop,every:(_,cb,name)=>timers[name]=cb,
    defineTool:o=>o,tool:builder=>{
      const result=typeof builder==='function'?builder({chat:owner,level:'full',sessionId:'fixture'}):builder
      for(const tool of [].concat(result||[]))tools[tool.name]=tool.execute
    },command:o=>cmds[o.name]=o.run,route:(path,cb)=>routes[dir+path]=cb,
    log:{info:noop,warn:s=>{throw new Error(s)}},
  })
  const lifePlugin = runInNewContext(lifeJS,env())
  const life = modules['life-state']=lifePlugin.setup(api('body',{...lifePlugin.defaults,...settings}))
  const createLifestyle = runInNewContext(lifestyleJS,env())
  if(noBody) delete modules['life-state']
  const homePlugin = runInNewContext(roomJS,{...env(),createLifestyle})
  const home = modules.room = homePlugin.setup(api('room',homePlugin.defaults))
  const request = (path,payload) => routes[path]({method:payload?'POST':'GET',headers:{},payload,socket:{remoteAddress:'127.0.0.1'}})
  return {life,home,cmds,tools,files,request,gifs,moods,animations,
    act:()=>data('room/action.json'),scene:()=>data('room/scene.json'),events:()=>data('room/events.json'),kitchen:()=>data('room/home-life.json'),
    tick:timers['小家自主生活'],sync:timers['房间跟身体同步'],boundary:timers['作息边界'],
    advance:minutes=>{now+=minutes*MIN},time:()=>now}
}
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-6, x+' != '+y)
const cases=[]
const test=(id,fn)=>cases.push([id,fn])
test('B03 sleep clip, custom binding, no GIF',()=>{
 const r=setup({time:at('23:40'),bindings:{'mode:sleep':'睡觉第三段'}})
 r.tick()
 assert.equal(r.act().clip,'睡觉第三段')
 r.advance(21);r.tick()
 assert.equal(r.act().clip,'睡觉第三段')
 assert.equal(r.gifs.length,0)
})
test('身体还未连上时不能假装睡醒，页面显示待同步且不改场景',async()=>{
 const r=setup({noBody:true,time:at('12:45')})
 const initial=(await r.request('room/state')).room.mode
 assert.equal((await r.request('room/state')).asleep,null)
 for(const action of ['sleep','wake']){
  const result=await r.request('room/action',{do:action})
  assert.equal(result.ok,false)
  assert.match(result.error,/同步/)
  assert.equal((await r.request('room/state')).room.mode,initial)
 }
 r.advance(4)
 r.tick()
 assert.equal((await r.request('room/state')).room.mode,initial)
})
test('损坏的旧文件不能被默认作息和动作升级覆盖',()=>{
 for(const file of ['room/home-life.json','body/state.json']){
  const r=setup()
  r.files.set(file,'{"partial":')
  assert.throws(()=>setup({existing:r.files}),/保留/)
  assert.equal(r.files.get(file),'{"partial":')
 }
})
test('B03 kitchen fallback, no purchased ingredients',()=>{
 const r=setup({state:{hunger:70},pantry:{rice:0,egg:1,milk:1}})
 r.tick()
 assert.equal(r.kitchen().cooking.recipe,'breakfast')
 assert.equal(r.kitchen().coins,120)
 assert.equal(r.act().clip,'碎碎念-擦桌碎碎念')
 r.advance(4);r.tick()
 assert.equal(r.act().clip,'吃早餐')
 assert.equal(r.kitchen().dishes.breakfast,0)
 assert.equal(r.life.state().hunger,45)
 assert.equal(r.gifs.length,0)
})
test('B03 never pretend to eat during cooldown',()=>{
 const r=setup({time:at('12:30'),state:{hunger:75,lastMeal:at('12:22')},auto:{routine:'lunch',lastRoutine:'lunch',step:1},dishes:{rice:1}})
 r.tick();assert.equal(r.kitchen().dishes.rice,1)
 assert.notEqual(r.act().do,'eat')
})
test('B03 low energy rest uses matching clip while awake',()=>{
 const r=setup({state:{energy:12},auto:{routine:'focus',lastRoutine:'focus'}})
 r.tick();assert.equal(r.act().do,'sofa');assert.equal(r.act().clip,'摇扇纳凉')
})
test('B04 0 allowed for initial, hourly and feeding values',()=>{
 const settings={energyStart:0,hungerStart:0,energyDecayPerHour:0,hungerGainPerHour:0,energySleepGainPerHour:0,hungerSleepGainPerHour:0,feedEnergy:0,feedHunger:0}
 const r=setup({settings});assert.equal(r.life.state().hunger,0);assert.equal(r.life.state().energy,0)
 for(const time of [at('11:00'),at('02:00')]){
  const p=setup({time,settings,state:{energy:50,hunger:50,lastTick:time-3600000}})
  p.life.feed()
  assert.equal(p.life.state().energy,50);assert.equal(p.life.state().hunger,50)
 }
})
test('B05 Beijing wake transition, each interval clamps',()=>{
 for(const e of [70,100]){
  const r=setup({time:at('09:03'),state:{lastTick:at('08:53'),asleep:true,energy:e,hunger:50}})
  close(r.life.state().energy,Math.min(100,e+7*10/60)-3*2.5/60)
  close(r.life.state().hunger,50+7*1.2/60+3*3.5/60)
  assert.equal(r.life.state().lastWake,at('09:00'))
 }
})
test('B05 bedtime, crossing midnight and >6h offline',()=>{
 const r=setup({time:at('00:10'),state:{lastTick:at('23:20',27),energy:40,hunger:20}})
 close(r.life.state().energy,40-10*2.5/60+40*10/60)
 assert.equal(r.life.state().sleepSince,at('23:30',27))
 const off=setup({time:at('10:00'),state:{lastTick:at('00:00'),energy:40}})
 close(off.life.state().energy,40+10-2.5)
})
test('B09 source, recipe, emotion and clip, no automatic sends',()=>{
 const r=setup({state:{hunger:70},dishes:{fishSoup:1}})
 r.tick()
 assert.equal(r.act().clip,'涮火锅');assert.equal(r.kitchen().dishes.fishSoup,0)
 assert.equal(r.moods.at(-1),'吃到鲜鱼蔬菜汤')
 assert.equal(r.animations.at(-1).anim,'涮火锅')
 assert.ok(r.animations.every(x=>x.noFallback===true));assert.equal(r.gifs.length,0)
 assert.equal(r.events().at(-1).src,'body')
 assert.ok(!r.events().at(-1).text.includes('主人'))
})
for(const sourceName of ['serve','QQ','AI','button']) test('B10 '+sourceName+' cooldown at minute 4 and minute 21',async()=>{
 const r=setup({state:{hunger:95},dishes:{rice:1,fishSoup:1}})
 if(sourceName==='serve')await r.request('room/home',{op:'serve',id:'fishSoup'})
 if(sourceName==='button')await r.request('room/feed',{food:'鲜鱼蔬菜汤'})
 if(sourceName==='AI')await r.tools.room_act({action:'feed',text:'鲜鱼蔬菜汤'})
 if(sourceName==='QQ')await r.cmds['喂饭']('',{chatId:'private:1'})
 if(sourceName!=='QQ'){
  assert.equal(r.events().at(-1).src,sourceName==='AI'?'ai':'owner')
  assert.equal(r.moods.at(-1),'吃到鲜鱼蔬菜汤')
 }
 assert.equal(r.life.state().hunger,70)
 assert.equal((await r.request('room/home')).auto.lastMeal,r.time())
 r.advance(4);r.tick()
 assert.equal(r.kitchen().dishes.rice,1);assert.equal(r.life.state().hunger,70)
 r.advance(17);r.tick()
 // 仍只吃一份。QQ 已喂白米饭时优先换现成的鱼汤，其他三条路径刚吃过鱼汤。
 const remaining=r.kitchen().dishes
 assert.equal(remaining.rice,sourceName==='QQ'?1:0)
 assert.equal(remaining.fishSoup,sourceName==='serve'||sourceName==='QQ'?0:1)
 assert.equal(r.life.state().hunger,45)
 assert.equal(r.gifs.length,sourceName==='QQ'?1:0)
})
test('manual sleep survives ticks and restart until scheduled wake',async()=>{
 const r=setup({state:{hunger:80},dishes:{rice:1}})
 await r.cmds['睡觉']()
 assert.equal(r.scene().mode,'sleep')
 assert.equal(r.life.nextWakeAt(),at('09:00',29))
 r.advance(10);r.life.catchUp();r.tick()
 assert.equal(r.life.state().asleep,true)
 assert.equal(r.kitchen().dishes.rice,1)
 const p=setup({time:at('08:59',29),existing:r.files})
 assert.equal(p.life.state().asleep,true);p.advance(1)
 assert.equal(p.life.isAsleep(),false);assert.equal(p.life.state().asleep,false)
 p.boundary();assert.equal(p.scene().mode,'idle');assert.equal(p.act().do,'wake')
 assert.equal(p.gifs.length,0)
})
test('room sleep and wake command update body immediately, no active GIF at night',async()=>{
 const r=setup({time:at('23:35')})
 await r.cmds['喂饭']('',{chatId:'private:1'})
 assert.equal(r.gifs.length,0)
 await r.request('room/action',{do:'wake'})
 assert.equal(r.life.state().asleep,false)
 r.advance(11);r.life.catchUp();r.tick()
 assert.equal(r.life.state().asleep,false);assert.notEqual(r.scene().mode,'sleep')
 await r.tools.room_act({action:'sleep'})
 assert.equal(r.life.state().asleep,true);assert.equal(r.scene().mode,'sleep')
 await r.cmds['起床']();assert.equal(r.scene().mode,'idle')
 assert.equal(r.life.isAsleep(at('23:30',29)),true)
 assert.equal(r.gifs.length,0)
})
test('no automatic sleep window, manual sleep persists to explicit wake',()=>{
 const r=setup({settings:{sleepStart:'00:00',sleepEnd:'00:00'}})
 r.life.sleep();r.advance(1440);r.life.catchUp()
 assert.equal(r.life.state().asleep,true);assert.equal(r.life.nextWakeAt(),0)
 r.life.wake();assert.equal(r.life.state().asleep,false)
})
test('exact transitions in Beijing, process TZ=' + process.env.TZ,()=>{
 const r=setup({time:at('23:29')})
 assert.equal(r.life.state().asleep,false)
 r.advance(1);assert.equal(r.life.isAsleep(),true)
 r.boundary();assert.equal(r.scene().mode,'sleep')
 assert.equal(r.life.nextWakeAt(),at('09:00',29))
 r.advance(570);r.boundary();assert.equal(r.scene().mode,'idle')
 assert.equal(r.life.state().asleep,false)
})
test('passive heartbeat cannot wake or put body to sleep',async()=>{
 const r=setup({})
 await r.request('room/live',{room:'bedroom',mode:'sleep',open:true})
 assert.equal(r.life.state().asleep,false)
 assert.notEqual((await r.request('room/state')).room.mode,'sleep')
 await r.request('room/action',{do:'sleep'})
 r.advance(2)
 await r.request('room/live',{room:'living',mode:'idle',open:true})
 assert.equal(r.life.state().asleep,true)
 assert.equal((await r.request('room/state')).room.mode,'sleep')
})
test('room sleep button, wake button, bed, passive render and mood meter',async()=>{
 const r=setup({})
 const js=readFileSync(resolve(folder,'room/public/room.js'),'utf8')
 const select=(a,b)=>{const i=js.indexOf(a),j=js.indexOf(b,i+1);assert.ok(i>=0&&j>i);return js.slice(i,j)}
 const button={},elems={},actions=[]
 const env={
  m:await r.request('room/state'), A:0,d:{room:'living'},$:0,F:'',r:{},V:noop,
  T:async(k,v)=>{actions.push(v.do);return r.request('room/'+k,v)},o6:noop,p6:noop,z:s=>{throw Error(s)},
  n:key=>key.includes('data-mode')?button:elems[key]??={style:{},replaceChildren:noop,appendChild:noop,children:[{}]},i:()=>({append:noop}),se:noop,
 }
 assert.equal(env.m.mood,60)
 const ui=runInNewContext(select('let sleepPending=false;','function R6(')+select('function B6()','function c6()')+
  ';({render:B6,mode:onRoomMode,furniture:q6})',env)
 ui.render()
 assert.equal(elems['[data-value=mood]'].textContent,60)
 await ui.mode('work');await ui.furniture({label:'衣柜',mode:'idle'})
 assert.equal(actions.length,0)
 await ui.mode('sleep')
 assert.equal(r.life.state().asleep,true)
 assert.equal(button.textContent,'☀ 叫醒她')
 await ui.mode('sleep')
 assert.equal(r.life.state().asleep,false)
 assert.equal(button.textContent,'☾ 去休息')
 env.m.asleep=null
 ui.render()
 assert.equal(button.disabled,true)
 assert.match(button.textContent,/同步/)
 await ui.mode('sleep')
 assert.equal(actions.length,2)
 env.m.asleep=false
 await ui.furniture({label:'床',mode:'sleep'})
 assert.equal(r.life.state().asleep,true)
 assert.deepEqual(actions,['sleep','wake','sleep'])
 assert.equal(r.gifs.length,0)
})
// 与 dayPlan 的接口保持一致。测试时刻由用例传入，不读系统时间。
const owner = {kind:'private',userId:'1',chatId:'private:1'}
const stocks = {rice:8,egg:8,tomato:8,greens:8,fish:8,milk:8}
const allFoods = () => ({...stocks})
test('午休是醒着的沙发休息，仅迁移旧的睡眠默认动作并保留自选动作',async()=>{
 const r=setup({time:at('12:55'),state:{lastMeal:at('12:52')},auto:{routine:'lunch',lastRoutine:'lunch',step:2}})
 const prior=r.kitchen()
 prior.bindingDefaultsVersion=1
 prior.bindings={'routine:lunch:2':'睡觉第三段','mode:sofa':'迷糊犯困','living:沙发':'睡觉第三段','mode:sleep':'睡觉第三段'}
 r.files.set('room/home-life.json',JSON.stringify(prior))
 const p=setup({time:r.time(),existing:r.files})
 p.tick()
 assert.equal(p.act().do,'sofa')
 assert.equal(p.act().clip,'摇扇纳凉')
 assert.equal(p.life.isAsleep(),false)
 assert.equal(p.kitchen().bindings['mode:sofa'],'迷糊犯困')
 assert.equal(p.kitchen().bindings['living:沙发'],'摇扇纳凉')
 assert.equal(p.kitchen().bindings['mode:sleep'],'睡觉第三段')
 const changed=p.kitchen()
 changed.bindings['routine:lunch:2']='睡觉第三段'
 p.files.set('room/home-life.json',JSON.stringify(changed))
 assert.equal(setup({time:p.time(),existing:p.files}).kitchen().bindings['routine:lunch:2'],'睡觉第三段')
})

function plan(at, asleep) {
  const day = Math.floor((at + 8*60*MIN) / (1440*MIN)) * 1440*MIN - 8*60*MIN
  const min = (at-day)/MIN
  const r = (routine, start=0)=>({routine,mealAt:start ? day+start*MIN : 0,label:routine})
  if(asleep||min<540||min>=1350)return r('night')
  if(min<600)return r('morning',540)
  if(min>=720&&min<840)return r('lunch',720)
  if(min>=1080)return r('leisure',1080)
  return r('focus')
}
test('journal · preserve old inventory and never invent earlier meals',async()=>{
 const state={hunger:80,lastMeal:at('10:50'),lastMealFood:'旧值'}
 const r=setup({state,dayPlan:plan,pantry:allFoods(),dishes:{eggRice:1}})
 const p=await r.request('room/home')
 assert.equal(p.dining.recentCount,0)
 assert.equal(r.life.mealHistory().entries.length,0)
 assert.equal(p.auto.lastMeal,state.lastMeal)
 assert.equal(p.coins,120)
 assert.equal(JSON.stringify(p.pantry),JSON.stringify(stocks))
 assert.equal(p.dishes.eggRice,1)
 assert.ok((await r.cmds['三餐']('',owner)).includes('暂无记录'))
 r.tick()
 assert.equal(r.kitchen().dishes.eggRice,1)
 assert.equal(r.life.mealHistory().entries.length,0)
})
test('journal · buying, cooking, checking and displaying a meal are not eating', async()=>{
 const r=setup({dayPlan:plan})
 await r.request('room/home',{op:'buy',id:'milk',qty:1})
 await r.request('room/home',{op:'cook',id:'breakfast'})
 r.advance(1)
 await r.request('room/home')
 await r.request('room/action',{do:'eat'})
 await r.cmds['厨房']('',owner)
 assert.equal(r.life.mealHistory().entries.length,0)
 const response=await r.request('room/home',{op:'serve',id:'breakfast'})
 assert.equal(response.dining.recentCount,1)
 const event=r.life.mealHistory().entries[0]
 assert.equal(event.at,r.time());assert.equal(event.source,'owner');assert.equal(event.dishId,'breakfast')
 assert.equal((await r.request('room/home')).dishes.breakfast,0)
})
test('journal · owner, AI, QQ and autonomous events each count once',async()=>{
 const r=setup({state:{hunger:90},dishes:{fishSoup:1},dayPlan:plan})
 r.tick()
 await r.request('room/feed',{food:'番茄炒蛋'})
 await r.tools.room_act({action:'feed',text:'黄金蛋炒饭'})
 await r.cmds['喂饭']('',owner)
 r.sync()
 const log=r.life.mealHistory()
 assert.equal(log.entries.map(e=>e.source).join(','),'body,owner,ai,owner')
 assert.equal(log.entries.map(e=>e.dishId).join(','),'fishSoup,tomatoEgg,eggRice,rice')
 assert.equal(r.gifs.length,1)
 log.entries[0].dishId='bad'
 const next=setup({time:r.time(),existing:r.files,dayPlan:plan})
 assert.equal(next.life.mealHistory().entries[0].dishId,'fishSoup')
 assert.equal(next.life.mealHistory().entries.length,4)
 assert.equal((await next.request('room/home')).dining.varieties,4)
})
test('journal · only canonical IDs are retained, no chat text or private identifiers',async()=>{
 const r=setup({dayPlan:plan})
 await r.tools.room_act({action:'feed',text:'超特别的神秘食材'})
 const log=r.life.mealHistory()
 assert.equal(log.entries[0].dishId,'other')
 assert.equal(Object.keys(log.entries[0]).sort().join(','),'at,dishId,source')
 const report=await r.cmds['三餐']('',owner)
 assert.ok(report.includes('自选'))
 assert.ok(!report.includes('神秘'))
 assert.equal((await r.request('room/home')).dining.varieties,0)
 assert.equal('mealLog' in await r.request('body/state'),false)
})
test('journal · retain at most 42 records and seven Beijing calendar days',()=>{
 const r=setup({time:at('23:58')})
 for(let i=0;i<45;i++)r.life.feed()
 assert.equal(r.life.mealHistory().entries.length,42)
 r.advance(6*1440)
 assert.equal(r.life.mealHistory().entries.length,42)
 r.advance(3);r.life.catchUp()
 assert.equal(r.life.mealHistory().entries.length,0)
 assert.equal(setup({time:r.time(),existing:r.files}).life.mealHistory().entries.length,0)
})
test('journal · meal grouping follows day plan and midnight',async()=>{
 const r=setup({time:at('08:50'),dayPlan:plan})
 r.life.feed()
 r.advance(201);await r.request('room/feed',{food:'番茄炒蛋'})
 r.advance(370);await r.request('room/feed',{food:'鲜鱼蔬菜汤'})
 r.advance(283);await r.request('room/feed',{food:'黄金蛋炒饭'})
 const text=await r.cmds['三餐']('',owner)
 assert.match(text,/早餐[^\n]*08:50[^\n]*白米饭/)
 assert.match(text,/午餐[^\n]*12:11[^\n]*番茄炒蛋/)
 assert.match(text,/晚餐[^\n]*18:21[^\n]*鲜鱼蔬菜汤/)
 assert.match(text,/加餐[^\n]*23:04[^\n]*黄金蛋炒饭/)
 r.advance(60)
 assert.match(await r.cmds['三餐']('',owner),/暂无记录/)
 assert.match(await r.cmds['三餐']('昨天',owner),/番茄炒蛋/)
})
test('preference · only private owner commands can read or change food details',async()=>{
 const r=setup({dayPlan:plan,state:{hunger:80},pantry:allFoods()})
 for (const msg of [{kind:'group',userId:'1',chatId:'group:1'},{kind:'private',userId:'2',chatId:'private:2'}]){
  for(const name of ['三餐','厨房','口味']){
   const reply=await r.cmds[name]('常吃 番茄炒蛋',msg)
   assert.ok(!/鱼币|番茄炒蛋|最近一餐|食材库存/.test(reply))
  }
 }
 assert.equal(Object.keys((await r.request('room/home')).tastes).length,0)
 assert.match(await r.cmds['口味']('常吃 番茄炒蛋',owner),/番茄炒蛋/)
 const a=await r.request('room/home')
 assert.equal(a.tastes.tomatoEgg,'like')
 assert.equal(a.dining.recommendation.id,'tomatoEgg')
 assert.match(await r.cmds['厨房']('',owner),/番茄炒蛋/)
 assert.match(await r.cmds['口味']('少做 鱼汤',owner),/少做/)
 assert.equal((await r.request('room/home')).tastes.fishSoup,'less')
 await r.cmds['口味']('随意 番茄炒蛋',owner)
 assert.equal((await r.request('room/home')).tastes.tomatoEgg,undefined)
 await r.cmds['口味']('常吃 陌生输入',owner)
 assert.equal(Object.keys((await r.request('room/home')).tastes).length,1)
 assert.equal(r.kitchen().coins,120)
 assert.equal(JSON.stringify(r.kitchen().pantry),JSON.stringify(stocks))
 assert.equal(r.life.mealHistory().entries.length,0)
})
test('preference · UI persists only allowlisted choices; avoid repeating even favorite',async()=>{
 const r=setup({state:{hunger:95},dayPlan:plan,pantry:allFoods()})
 await r.request('room/home',{op:'taste',id:'fishSoup',value:'like'})
 const first=(await r.request('room/home')).dining.recommendation
 assert.equal(first.id,'fishSoup')
 await r.request('room/home',{op:'taste',id:'__proto__',value:'like'})
 await r.request('room/home',{op:'taste',id:'rice',value:'bad'})
 const kept=setup({time:r.time(),existing:r.files,dayPlan:plan})
 assert.equal(Object.keys((await kept.request('room/home')).tastes).join(','),'fishSoup')
 await kept.request('room/feed',{food:'鲜鱼蔬菜汤'})
 const second=(await kept.request('room/home')).dining.recommendation
 assert.notEqual(second.id,first.id)
})
test('selection · ready dishes take priority and repeat only when unavoidable',async()=>{
 const r=setup({state:{hunger:95},dayPlan:plan,pantry:allFoods(),dishes:{rice:2,fishSoup:1}})
 await r.request('room/feed',{food:'白米饭'})
 r.advance(21)
 const recommendation=(await r.request('room/home')).dining.recommendation
 assert.equal(recommendation.id,'fishSoup')
 assert.equal(recommendation.ready,true)
 r.tick()
 assert.equal(r.kitchen().dishes.fishSoup,0)
 assert.equal(r.kitchen().dishes.rice,2)
 assert.equal(JSON.stringify(r.kitchen().pantry),JSON.stringify(stocks))
 assert.equal(r.life.mealHistory().entries.at(-1).dishId,'fishSoup')
})
test('selection · no money spent when nothing cookable, no phantom meals',async()=>{
 const r=setup({state:{hunger:99},dayPlan:plan,pantry:{milk:3}})
 for(let i=0;i<12;i++){r.tick();r.advance(10)}
 const snap=await r.request('room/home')
 assert.equal(snap.coins,120)
 assert.equal(snap.pantry.milk,3)
 assert.equal(snap.dining.recommendation,null)
 assert.equal(snap.dining.recentCount,0)
 assert.equal(r.gifs.length,0)
})
test('selection · exact ingredients once; respecting customized clip for new dish',async()=>{
 const r=setup({state:{hunger:80},pantry:{egg:1,greens:1},bindings:{'recipe:eggSoup':'吃晚餐'},dayPlan:plan})
 r.tick()
 assert.equal(r.kitchen().cooking.recipe,'eggSoup')
 assert.equal(r.kitchen().pantry.egg,0);assert.equal(r.kitchen().pantry.greens,0)
 assert.equal(r.life.mealHistory().entries.length,0)
 r.advance(4);r.tick()
 assert.equal(r.life.mealHistory().entries[0].dishId,'eggSoup')
 assert.equal(r.act().clip,'吃晚餐')
 assert.equal(r.kitchen().dishes.eggSoup,0)
 assert.equal(r.kitchen().coins,120)
})
test('schedule · companion and fixed routines cannot drain the same slot',async()=>{
 for(const routine of ['companion','morning','lunch','schedule']){
  const r=setup({time:at('12:01'),state:{hunger:55},dayPlan:plan,auto:{routine,step:0,lastRoutine:routine},pantry:allFoods()})
  for(let i=0;i<19;i++){r.tick();r.advance(6);r.life.catchUp()}
  assert.equal(r.life.mealHistory().entries.length,1,routine)
  assert.equal(r.kitchen().coins,120)
  assert.equal(r.gifs.length,0)
 }
})
test('schedule · a meal 15 minutes early counts, daytime snack does not preempt dinner',async()=>{
 const r=setup({time:at('11:45'),state:{hunger:65},pantry:allFoods(),dayPlan:plan,auto:{routine:'lunch'}})
 await r.request('room/feed',{food:'番茄炒蛋'})
 for(let i=0;i<7;i++){r.advance(8);r.tick()}
 assert.equal(r.life.mealHistory().entries.length,1)
 r.advance(336);r.life.catchUp();r.tick();r.advance(4);r.tick()
 assert.equal(r.life.mealHistory().entries.length,2)
})
test('schedule · multi-day autonomous menu rotation, bounded meals, no QQ sends',()=>{
 const r=setup({time:at('09:00'),state:{hunger:70},dayPlan:plan,pantry:allFoods()})
 for(let i=0;i<2*24*10;i++){
  r.life.catchUp();r.tick();r.advance(6)
 }
 const events=r.life.mealHistory().entries
 assert.ok(events.length>=5 && events.length<=8,events.length)
 assert.ok(new Set(events.map(e=>e.dishId)).size>=4)
 for(let i=1;i<events.length;i++)assert.notEqual(events[i].dishId,events[i-1].dishId)
 assert.ok(events.every(e=>e.source==='body' && plan(e.at,false).routine!=='night'))
 assert.equal(r.kitchen().coins,120)
 assert.ok(Object.values(r.kitchen().pantry).every(x=>x>=0))
 assert.equal(r.gifs.length,0)
})
test('schedule · high hunger with zero feed effect is capped',()=>{
 const r=setup({time:at('09:00'),state:{hunger:100},settings:{feedHunger:0},pantry:allFoods(),dayPlan:plan})
 for(let i=0;i<145;i++){r.life.catchUp();r.tick();r.advance(6)}
 const log=r.life.mealHistory().entries
 assert.ok(log.length>0 && log.length<=4,log.length)
 for(let i=1;i<log.length;i++)assert.ok(log[i].at-log[i-1].at>=90*MIN)
})
test('schedule · no eating during sleep, owner pause, or disconnected body',async()=>{
 for(const opts of [{noBody:true},{auto:{enabled:false}},{auto:{pauseUntil:at('13:00')}},{time:at('23:45')}]){
  const r=setup({time:at('12:30'),state:{hunger:90},dayPlan:plan,dishes:{rice:3},...opts})
  for(let i=0;i<6;i++){r.tick();r.advance(4)}
  assert.equal(r.kitchen().dishes.rice,3)
  assert.equal(r.life.mealHistory().entries.length,0)
  assert.equal(r.gifs.length,0)
 }
})

test('menu · every pantry subset is cookable exactly once or produces a no-cost hint',async()=>{
 const ids=Object.keys(stocks)
 for(let mask=0;mask<2**ids.length;mask++){
  const pantry=Object.fromEntries(ids.map((id,i)=>[id,(mask>>i)&1 ? (id==='tomato'?2:1) : 0]))
  const r=setup({state:{hunger:70},pantry,dayPlan:plan})
  const snap=await r.request('room/home')
  const possible=snap.recipes.filter(rec=>Object.entries(rec.ingredients).every(([id,n])=>pantry[id]>=n))
  const chosen=snap.dining.recommendation
  assert.equal(!!chosen,possible.length>0,'mask '+mask)
  r.tick()
  if(!chosen){
   assert.match(snap.dining.shopping,/鱼币/)
   assert.equal(JSON.stringify(r.kitchen().pantry),JSON.stringify(pantry))
   assert.equal(r.life.mealHistory().entries.length,0)
  }else{
   assert.equal(snap.dining.shopping,'')
   const selected=possible.find(rec=>rec.id===chosen.id)
   assert.ok(selected)
   assert.equal(r.kitchen().cooking.recipe,chosen.id)
   r.advance(4);r.tick()
   assert.equal(r.life.mealHistory().entries[0].dishId,chosen.id)
   for(const id of ids)assert.equal(r.kitchen().pantry[id],pantry[id]-(selected.ingredients[id]||0))
  }
  assert.equal(r.gifs.length,0);assert.equal(r.kitchen().coins,120)
 }
})
test('menu · recommendation and restock calls never buy or spend coins',async()=>{
 const r=setup({pantry:{greens:2},dayPlan:plan})
 const first=await r.cmds['厨房']('',owner)
 assert.match(first,/青菜拌饭.*大米×1.*3 鱼币/)
 assert.match(first,/不会自动购买/)
 assert.equal(await r.cmds['厨房']('',owner),first)
 assert.equal(r.kitchen().pantry.greens,2)
 assert.equal(r.kitchen().coins,120)
})
test('menu · a single remaining dish can repeat, avoid less-preferred alternatives when possible',async()=>{
 const r=setup({pantry:{rice:2},dayPlan:plan})
 await r.request('room/feed',{food:'白米饭'})
 await r.cmds['口味']('少做 白米饭',owner)
 assert.equal((await r.request('room/home')).dining.recommendation.id,'rice')
 const p=setup({dishes:{eggRice:1,breakfast:1},dayPlan:plan})
 await p.cmds['口味']('少做 黄金蛋炒饭',owner)
 assert.equal((await p.request('room/home')).dining.recommendation.id,'breakfast')
})
test('menu · repeated kitchen queries never double-count cooking or register eating',async()=>{
 const r=setup({state:{hunger:85},pantry:{egg:1,milk:1},dayPlan:plan})
 r.tick()
 assert.equal((await r.request('room/home')).dining.recommendation.cooking,true)
 r.advance(1)
 for(let i=0;i<5;i++)await r.cmds['厨房']('',owner)
 assert.equal(r.kitchen().dishes.breakfast,1)
 assert.equal(r.life.mealHistory().entries.length,0)
 r.life.sleep()
 r.advance(4);r.tick()
 assert.equal(r.kitchen().dishes.breakfast,1)
 assert.equal(r.gifs.length,0)
})
test('schedule · late night manual wake and zero hunger cannot trigger an extra meal',()=>{
 const r=setup({time:at('02:00'),state:{hunger:92},dishes:{rice:2},dayPlan:plan})
 r.life.wake();r.advance(5);r.tick()
 assert.equal(r.kitchen().dishes.rice,2)
 const p=setup({time:at('18:02'),state:{hunger:0},auto:{routine:'leisure',step:2,lastRoutine:'leisure'},dishes:{rice:2},dayPlan:plan})
 p.tick()
 assert.equal(p.kitchen().dishes.rice,2)
})
test('schedule · no second automatic dinner even after 90 minutes while still hungry',()=>{
 const r=setup({time:at('18:00'),state:{hunger:100},dishes:{rice:2,fishSoup:2},dayPlan:plan,settings:{feedHunger:0}})
 r.tick();r.advance(110);r.tick();r.advance(110);r.tick()
 assert.equal(r.life.mealHistory().entries.length,1)
})
test('UI · kitchen rendering, recipe preferences, rejection rollback and no passive writes',async()=>{
 const js=readFileSync(resolve(folder,'room/public/room.js'),'utf8')
 const begin=js.indexOf('function renderDining('),end=js.indexOf('function Q(',begin)
 assert.ok(begin>=0&&end>begin)
 assert.equal(js.split('renderDining(b.appendChild(').length,2)
 assert.equal(js.split('addTasteSelect(x,s)').length,2)
 const r=setup({pantry:allFoods(),dayPlan:plan})
 const node=(tag,css='',text='')=>({
  tag,css,textContent:text,children:[],appendChild(v){this.children.push(v);return v},
  replaceChildren(...rows){this.children=rows},setAttribute(k,v){this[k]=v},
  querySelector(name){return this.children.find(row=>row.tag===name||'.'+row.css===name)}
 })
 const holder=node('section','rx-dining'),card=node('div'),modal=node('dialog');modal.appendChild(holder)
 let calls=0, reject=false
 const ctx={i:node,b:modal,z:noop,r:await r.request('room/home'),B:async op=>{
  calls++
  if(reject)return null
  return ctx.r=await r.request('room/home',op)
 }}
 const ui=runInNewContext(js.slice(begin,end)+';({renderDining,addTasteSelect})',ctx)
 ui.renderDining(holder)
 holder.querySelector('details').open=true
 ui.addTasteSelect(card,ctx.r.recipes.find(x=>x.id==='fishSoup'))
 const selector=card.querySelector('select')
 assert.equal(calls,0)
 assert.equal(selector.children.length,3)
 assert.ok(selector['aria-label'].includes('鲜鱼蔬菜汤'))
 selector.value='like';await selector.onchange()
 assert.equal(calls,1)
 assert.equal(ctx.r.tastes.fishSoup,'like')
 assert.ok(holder.querySelector('details').open)
 assert.match(holder.querySelector('strong').textContent,/鲜鱼蔬菜汤/)
 reject=true;selector.value='less';await selector.onchange()
 assert.equal(selector.value,'like')
 assert.equal(selector.disabled,false)
 assert.equal(r.kitchen().coins,120)
 assert.equal(r.life.mealHistory().entries.length,0)
})

test('owner diary · weekly digest crosses date boundaries and clips unknown names',async()=>{
 const r=setup({time:at('12:20'),dayPlan:plan})
 await r.request('room/feed',{food:'蛋花汤'})
 r.advance(1440)
 await r.request('room/feed',{food:'番茄炖鱼'})
 await r.request('room/feed',{food:'临时手写菜名'})
 const text=await r.cmds['三餐']('近七天',owner)
 assert.match(text,/3 次进食，2 种/)
 assert.match(text,/12-28[^\n]*青菜蛋花汤/)
 assert.match(text,/12-29[^\n]*番茄炖鱼[^\n]*自选餐/)
 assert.ok(!text.includes('临时手写菜名'))
 assert.equal(r.gifs.length,0)
})
let failures=0
for (const [id,fn] of cases) {
 try{ await fn(); console.log('PASS',id) }
 catch(error){console.log('FAIL',id,error.message);failures++}
}
console.log('Tests:',cases.length,'passed:',cases.length-failures,'failed:',failures)
if(failures)process.exitCode=1
