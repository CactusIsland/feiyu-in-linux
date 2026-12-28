// node --test tests/today-panel.test.mjs
// Only the overview template and its existing data handler are exercised with synthetic dependencies.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Script, runInNewContext } from 'node:vm'
const here=dirname(fileURLToPath(import.meta.url))
const folders=[resolve(here,'../modules/panel')]
const read=(folder,name)=>readFileSync(join(folder,name),'utf8')
const {presentToday,readToday,todaySection,todayClient,todayStyles}=await import(pathToFileURL(join(folders[0],'today.mjs')).href)
const at=(hm,day=15)=>Date.parse('2026-04-'+day+'T'+hm+':00+08:00')
const fresh=()=>({
  at:at('07:25'),asleep:true,quiet:true,sleepStart:'23:15',sleepEnd:'08:15',nextWakeAt:at('08:15'),
  energy:82,hunger:48,mood:50,lastMeal:at('18:30',14),mealsToday:0,
  town:{pending:5,held:1,sent:0},
  memory:{at:at('04:00'),added:0,pendingDays:0,pendingChats:0,pendingProfiles:0,heldChats:0,unreadable:0},
})

test('snapshot is synchronous, read once, detached and restricted to safe display data',()=>{
  let n=0
  const source = {...fresh(),phase:'<svg>fixture-text',moodLabel:'fixture-text',extra:'fixture-text'}
  source.town.debug='fixture-text'
  source.memory.person='fixture-text'
  const before=JSON.stringify(source)
  const view=readToday({use:id=>{assert.equal(id,'fish-brief');return {snapshot(){n++;return source}}}})
  assert.equal(n,1)
  assert.equal(JSON.stringify(source),before)
  assert.equal(view.state,'sleep')
  assert.equal(view.mode,'reply')
  assert.equal(view.meal,'昨天 18:30')
  assert.equal(view.plan,'今天 08:15')
  assert.equal(view.town,'5 条')
  assert.equal(view.memory,'已整理')
  assert.doesNotMatch(JSON.stringify(view),/fixture-text|<svg>|extra|debug|person/)
  source.town.pending=600
  assert.equal(view.town,'5 条')
})
test('missing plugin, bad shape or a throwing source degrades safely',()=>{
 for(const api of [{},{use:()=>null},{use:()=>({snapshot:()=>null})},{use:()=>({snapshot(){throw Error('sample')}})}]){
   assert.equal(readToday(api),null)
 }
 for(const s of [null,[],{},false,'x'])assert.equal(presentToday(s),null)
 const view=presentToday({at:at('00:20'),town:{pending:null},memory:{pendingDays:null}})
 assert.equal(view.state,'unknown')
 assert.equal(view.mode,'unknown')
 assert.equal(view.metrics,'')
 assert.equal(view.meal,'待同步')
 assert.equal(view.town,'待同步')
 assert.equal(view.memory,'待同步')
 assert.doesNotMatch(todaySection('live',view),/NaN|undefined|null|0 次|0 条|已整理/)
})
test('null, zero and impossible timestamps or counts remain distinct',()=>{
 const view=presentToday({...fresh(),lastMeal:0,mealsToday:0,nextWakeAt:0,energy:0,hunger:null,mood:-1,town:{pending:0},memory:{at:0}})
 assert.equal(view.meal,'暂无记录')
 assert.match(view.mealDetail,/0 次/)
 assert.equal(view.town,'0 条')
 assert.equal(view.metrics,'精力 0')
 assert.equal(view.memory,'暂无记录')
 assert.equal(view.plan,'暂无计划')
 const bad=presentToday({...fresh(),lastMeal:Infinity,mealsToday:-1,nextWakeAt:at('06:00'),town:{pending:'3'},memory:{at:at('09:00')},sleepEnd:'09:99'})
 assert.equal(bad.plan,'待更新')
 assert.equal(bad.meal,'待同步')
 assert.equal(bad.town,'待同步')
 assert.equal(bad.memory,'时间待核对')
 assert.equal(bad.planDetail,'')
})
test('Shanghai midnight, midnight UTC and year boundary',()=>{
 const previous=process.env.TZ
 try{
  for(const zone of ['Asia/Shanghai','UTC','America/Los_Angeles']){
   process.env.TZ=zone
   const sample=presentToday({...fresh(),at:Date.parse('2026-12-31T16:20:00Z'),lastMeal:Date.parse('2026-12-31T15:58:00Z'),nextWakeAt:Date.parse('2027-01-02T00:00:00Z')})
   assert.equal(sample.clock,'北京时间 00:20')
   assert.equal(sample.meal,'昨天 23:58')
   assert.equal(sample.plan,'明天 08:00')
   assert.match(sample.date,/1月1日/)
  }
 }finally{if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous}
})
test('awake, quiet and active are independent states',()=>{
 const awake={...fresh(),asleep:false,quiet:false,phase:'下午专注时间',nextProactiveAt:at('15:00')}
 const open=presentToday(awake)
 assert.equal(open.contact,'可主动搭话');assert.equal(open.phase,'下午专注时间')
 assert.equal(open.planLabel,'下次主动评估');assert.equal(open.plan,'今天 15:00')
 const quiet=presentToday({...awake,quiet:true})
 assert.equal(quiet.contact,'仅回复消息');assert.equal(quiet.plan,'23:15–08:15')
 const unknown=presentToday({...awake,quiet:null,phase:'arbitrary-input'})
 assert.equal(unknown.mode,'unknown');assert.equal(unknown.phase,'')
 const reminder=presentToday({...awake,nextProactiveAt:0,nextReminderAt:at('10:30'),reminders24h:1})
 assert.equal(reminder.planLabel,'下次提醒');assert.equal(reminder.plan,'今天 10:30')
})
test('read failures, backlog, profiles, held chats and missing counts are differentiated',()=>{
 const sample=fresh()
 const status=m=>presentToday({...sample,memory:{...sample.memory,...m}})
 assert.equal(status({unreadable:1,pendingChats:3}).memoryTone,'attention')
 const queue=status({pendingChats:3,pendingDays:2,pendingProfiles:1})
 assert.equal(queue.memoryTone,'waiting')
 assert.match(queue.memoryDetail,/3 个会话/)
 assert.doesNotMatch(queue.memoryDetail,/5 个会话/)
 assert.equal(status({pendingProfiles:2}).memory,'待补档案')
 assert.equal(status({heldChats:3}).memoryTone,'normal')
 assert.notEqual(status({pendingChats:null}).memory,'已整理')
})
test('browser fragment reuses the host tick and replaces stale values without parsing markup',()=>{
 const texts=['headline','contact','meal','town','memory','metrics','phase','clock','date','plan']
 const nodes=texts.map(key=>({textContent:'',dataset:{fy:key}}))
 const root={dataset:{},querySelectorAll:s=>{assert.equal(s,'[data-fy]');return nodes}}
 const apply=runInNewContext(todayClient+'\npaintFishToday',{document:{getElementById:id=>id==='fy-today'?root:null}})
 apply(presentToday(fresh()))
 assert.equal(root.dataset.fystate,'sleep')
 assert.equal(nodes[3].textContent,'5 条')
 apply(presentToday({...fresh(),asleep:false,quiet:false}))
 assert.equal(root.dataset.fymode,'active')
 apply(null)
 assert.equal(root.dataset.fyready,'no')
 assert.equal(nodes[3].textContent,'')
 assert.doesNotMatch(todayClient,/innerHTML|setInterval|setTimeout|fetch|XMLHttpRequest/)
})
test('responsive composition and home entry use the same component in both editions',()=>{
 for(const f of folders)assert.equal(read(f,'today.mjs'),read(folders[0],'today.mjs'))
 const live=todaySection('live',presentToday(fresh())),pub=todaySection('public',presentToday(fresh()))
 assert.equal((live.match(/id="panel-enter-home"/g)||[]).length,1)
 assert.ok(!pub.includes('panel-enter-home'))
 assert.match(live,/aria-label="今日状态"/)
 assert.match(todayStyles,/@container fy-panel \(max-width:725px\)/)
 assert.match(todayStyles,/repeat\(2,minmax\(0,1fr\)\)/)
 assert.match(todayStyles,/body\[data-theme=dark\]/)
 assert.doesNotMatch(todayStyles,/url\(|@import/)
})
for(const [n,folder] of folders.entries()){
 const src=read(folder,'index.mjs')
 const variant=src.includes("todaySection('live')")?'live':'public'
 test('overview template and refresh integration '+n+' '+variant,()=>{
  const marker='const APP = '
  const pos=src.indexOf(marker);assert.ok(pos>0)
  const html=runInNewContext(src.slice(pos+marker.length),{CSS:'',todayStyles,todaySection,todayClient})
  assert.equal((html.match(/id="fy-today"/g)||[]).length,1)
  assert.equal((html.match(/id="panel-enter-home"/g)||[]).length,variant==='live'?1:0)
  assert.ok(html.indexOf('id="fy-today"')>html.indexOf('id="s-o"'))
  assert.ok(html.indexOf('id="fy-today"')<html.indexOf('id="s-c"'))
  const script=html.split('<script>')[1].split('</script>')[0]
  new Script(script)
  assert.equal((script.match(/setInterval\(tick,10000\)/g)||[]).length,1)
  assert.equal((script.match(/paintFishToday\(d && d.ok \? d.today : null\)/g)||[]).length,1)
 })
 test('protected data handler '+n+' '+variant,async()=>{
  const a=src.indexOf("api.route('/data'"),b=src.indexOf("api.route('/chats'",a)
  assert.ok(a>0 && b>a)
  let handler, calls=0, reads=0
  const api={route:(path,cb)=>{assert.equal(path,'/data');handler=cb},
   core:{http:{send:(_,code)=>({code})}},
   use:id=>{assert.equal(id,'fish-brief');return {snapshot:()=>{reads++;return fresh()}}}}
  runInNewContext(src.slice(a,b),{api,who:req=>req.allowed,sys:()=>({}),liveItems:()=>[],j:async()=>{calls++;return {}},readToday})
  assert.equal((await handler({allowed:false},{})).code,401)
  assert.equal(reads,0);assert.equal(calls,0)
  const result=await handler({allowed:true},{})
  assert.equal(result.ok,true);assert.equal(result.today.town,'5 条')
  assert.equal(reads,1);assert.equal(calls,5)
  api.use=()=>null
  assert.equal((await handler({allowed:true},{})).today,null)
 })
}

test('关闭或试运行时不会显示主动可用',()=>{
 const awake={...fresh(),asleep:false,quiet:false,nextProactiveAt:at('11:00')}
 for(const [flag,label] of [['disabled','机器人已关闭'],['trial','试运行中']]){
  const state=presentToday({...awake,operation:flag})
  assert.equal(state.contact,label)
  assert.notEqual(state.mode,'active')
  assert.notEqual(state.planLabel,'下次主动评估')
 }
})
