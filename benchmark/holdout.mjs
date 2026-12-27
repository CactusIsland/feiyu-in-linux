// Independent synthetic holdout. Requires Node 24, no fixtures from the original 79-case suite.
// Usage: node benchmark/holdout.mjs [root] [--json] [--strict] or [old-tree] [new-tree].
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here=dirname(fileURLToPath(import.meta.url))
const cn=x=>Date.parse('2027-'+x.replace(' ','T')+'+08:00')
const NOW=cn('03-01 09:15:00') // Monday 09:15 in China
const me='private:51', other='private:52', art='group:61', garden='group:62'
const people={
  owner:{level:'full',chat:{kind:'private',userId:'51',chatId:me}},
  visitor:{level:'normal',chat:{kind:'private',userId:'52',chatId:other}},
  art:{level:'normal',chat:{kind:'group',groupId:'61',chatId:art}},
  garden:{level:'normal',chat:{kind:'group',groupId:'62',chatId:garden}},
}
function record(docKey,when,text,kind='archive',chatId=me,ownerOnly=chatId===me) {
  return {docKey, at:cn(when), text, kind, chatId, ownerOnly, publicOk:false, embedOk:0,importance:0.5}
}
const stable=[
  record('slide0','02-27 23:59:59.999','幻灯机借给社团'),
  record('slide1','02-28 00:00:00','幻灯机放在墙边'),
  record('slide2','02-28 11:59:59.999','幻灯机换了小灯泡'),
  record('slide3','02-28 12:00:00','幻灯机的底座有点晃'),
  record('slide4','02-28 17:59:59.999','幻灯机的开关已经修好'),
  record('slide5','02-28 18:00:00','幻灯机借到新的银幕'),
  record('slide6','02-28 23:59:59.999','幻灯机的投影很清楚'),
  record('slide7','03-01 00:00:00','幻灯机收回箱子'),
  record('slide8','03-01 09:15:00','幻灯机送回器材室'),
  record('clock0','02-28 09:14:59.999','沙漏流得太慢'),
  record('clock1','02-28 09:15:00','沙漏计划换细沙'),
  record('clock2','03-01 09:15:00','沙漏已经计时准确'),
  record('crane0','01-31 23:59:59.999','纸鹤用了紫纸'),
  record('crane1','02-01 00:00:00','纸鹤改用白纸'),
  record('crane2','02-01 06:00:00','纸鹤系上丝带'),
  record('crane3','02-28 23:59:59.999','纸鹤挂进橱窗'),
  record('crane4','03-01 00:00:00','纸鹤送给来宾'),
  record('vase0','02-26 15:00:00','玻璃瓶里泡着柠檬'),
  record('vase1','02-27 16:00:00','玻璃瓶用来插晚香玉'),
  record('vase2','02-28 17:00:00','玻璃瓶装上了杏仁'),
  record('museum','02-26 12:30:00','美术馆门口的雨伞是灰色'),
  record('cafe','02-27 08:00:00','咖啡馆门口的雨伞是橙色'),
  record('archive-red','02-27 10:00:00','红色手电筒在仓库'),
  record('archive-green','02-28 16:30:00','绿色手电筒在工具箱'),
  record('photo','02-28 13:40:00','遮阳帽边沿有浅蓝色绣花','vision'),
  record('memo','02-28 16:10:00','遮阳帽摘下来挂在门口','diary'),
  record('camera','02-23 18:00:00','胶卷收在书柜左侧的盒子','fact'),
  record('kaleidoscope','02-23 17:30:00','万花筒由三个小镜片组成','hot'),
  record('old-pond','02-04 12:30:00','荷花池清淤结束'),
  record('current-pond','03-01 07:00:00','荷花池边开了新路'),
  record('club1','02-27 13:30:00','栀子花由写生小组领取','archive',art),
  record('club2','02-28 12:00:00','栀子花由园艺小组扦插','archive',garden),
  record('club3','02-28 17:00:00','栀子花只有一株开了花','archive',other),
  record('club4','02-28 19:00:00','栀子花在窗台上'),
  record('club5','02-28 19:30:00','栀子花名单待核对','archive',art,true),
]
// The same database receives two complete snapshots. Correct a timestamp, revise a fact,
// withdraw a card, and change the visibility of an existing shared note.
const initial=[
  ...stable,
  record('corrected','02-28 23:59:00','复古相册装裱完毕'),
  record('locker','02-26 17:00:00','寄存柜在桦木桥北边','fact'),
  record('withdrawn','02-24 14:00:00','纸箱装了旧杂志','hot'),
  record('restricted','02-27 14:00:00','帆布袋由美术组保管','fact',art,false),
]
const revised=[
  ...stable,
  record('corrected','03-01 00:01:00','复古相册装裱完毕'),
  record('locker','03-01 08:12:00','寄存柜改到松林路南边','fact'),
  record('restricted','02-27 14:00:00','帆布袋由美术组保管','fact',art,true),
]

const tests=[]
function add(id,query,expected,options={}) {
  tests.push({id,query,want:expected?expected.split(' '):[],actor:'owner',source:'chat',phase:'after',...options})
}
const win=(from,to)=>({interval:[cn(from),cn(to)]})
const day28=win('02-28 00:00:00','03-01 00:00:00')
const day27=win('02-27 00:00:00','02-28 00:00:00')
const day01=win('03-01 00:00:00','03-02 00:00:00')
const feb=win('02-01 00:00:00','03-01 00:00:00')
// A. Explicit answer sets. Half-open Shanghai calendar windows, with NOW itself eligible.
add('A01','2月28号 幻灯机','slide1 slide2 slide3 slide4 slide5 slide6',day28)
add('A02','昨天下午 幻灯机','slide3 slide4',win('02-28 12:00:00','02-28 18:00:00'))
add('A03','昨晚的幻灯机','slide5 slide6',win('02-28 18:00:00','03-01 00:00:00'))
add('A04','今天 幻灯机','slide7 slide8',day01)
add('A05','过去24小时 沙漏','clock1 clock2',{interval:[cn('02-28 09:15:00'),NOW+1]})
add('A06','上个月 纸鹤','crane1 crane2 crane3',feb)
add('A07','2月1日凌晨 纸鹤','crane1',win('02-01 00:00:00','02-01 06:00:00'))
add('A08','上星期六 玻璃瓶','vase1',day27)
// B. Same nouns in different places, colours and sources.
add('B01','咖啡馆 雨伞','cafe')
add('B02','红色手电筒','archive-red')
add('B03','手电筒','archive-green archive-red')
add('B04','遮阳帽','photo',{source:'vision'})
add('B05','遮阳帽','memo',{source:'diary'})
// P. Identical topic names do not imply access to another chat.
add('P01','栀子花','club1',{actor:'art'})
add('P02','栀子花','club2',{actor:'garden'})
add('P03','栀子花','club3',{actor:'visitor'})
add('P04','昨天 栀子花','',{actor:'art',...day28})
add('P05','昨天 栀子花','club2',{actor:'garden',...day28})
// C. Everyday Chinese containing an explicit subject, no synonym inference required.
add('C01','你记不记得胶卷是放哪儿的？','camera',{source:'memory'})
add('C02','能帮我想一下，昨天的遮阳帽是什么颜色？','photo',{source:'vision',...day28})
add('C03','咱俩上星期六提到过的玻璃瓶呢？','vase1',day27)
add('C04','帮我找找上次聊过的那个万花筒','kaleidoscope',{source:'memory'})
add('C05','关于幻灯机，昨晚还有啥记录呀？','slide5 slide6',win('02-28 18:00:00','03-01 00:00:00'))
add('C06','还记得上个月说的荷花池吗？','old-pond',feb)
// N. Nothing in scope means no returned evidence. These do not score generated answers.
add('N01','昨天 荷花池','',day28)
add('N02','2027年2月29日 纸鹤','')
add('N03','羊毛毡','',{source:'all'})
add('N04','胶卷','',{source:'diary'})
// U. The current value, actual time and visibility must survive a real incremental re-index.
add('U01','寄存柜','locker',{source:'memory',phase:'before',mustContain:'桦木桥'})
add('U02','今天 寄存柜','locker',{source:'memory',...day01,mustContain:'松林路'})
add('U03','今天 复古相册','corrected',day01)
add('U04','昨天 复古相册','',day28)
add('U05','纸箱','',{source:'memory'})
add('U06','帆布袋','restricted',{source:'memory',actor:'art',phase:'before'})
add('U07','帆布袋','',{source:'memory',actor:'art'})

const kinds={chat:['archive'],memory:['hot','cold','fact'],vision:['vision'],diary:['diary']}
const sourceOf=t=>t.phase==='before'?initial:revised
function allowed(t,d) {
  return (t.actor==='owner' || (!d.ownerOnly && d.chatId===people[t.actor].chat.chatId)) &&
      (t.source==='all'||kinds[t.source].includes(d.kind))
}
function inWindow(t,at) {
  return Number.isFinite(at) && at<=NOW && (!t.interval || (at>=t.interval[0] && at<t.interval[1]))
}
function grade(t,items) {
  const docs=sourceOf(t)
  const keys=items.map(d=>d.docKey)
  const reasons=new Set()
  if(keys.length>6)reasons.add('limit')
  if(!t.want.length && keys.length)reasons.add('not-empty')
  if(!t.want.every(k=>keys.slice(0,t.want.length).includes(k)))reasons.add('miss@K')
  if(t.mustContain && !items[0]?.text?.includes(t.mustContain))reasons.add('missing-fact')
  for(const item of items) {
    const truth=docs.find(d=>d.docKey===item.docKey)
    if(!truth){reasons.add('unknown-or-withdrawn'); continue}
    if(!allowed(t,truth))reasons.add('scope-or-source')
    if(truth.text!==item.text)reasons.add('stale-text')
    if(truth.at!==item.at)reasons.add('stale-time')
    if(!inWindow(t,item.at)||!inWindow(t,truth.at))reasons.add('time')
  }
  return {id:t.id,query:t.query,want:t.want,got:keys,pass:!reasons.size,reasons:[...reasons]}
}
function check() {
  if(new Set(tests.map(t=>t.id)).size!==tests.length) throw Error('Duplicate case')
  for(const docs of [initial,revised]) {
    if(new Set(docs.map(d=>d.docKey)).size!==docs.length) throw Error('Duplicate evidence')
    if(!docs.every(d=>Number.isFinite(d.at)&&d.at<=NOW)) throw Error('Wrong fixture clock')
  }
  for(const t of tests){
    const valid=k=>sourceOf(t).some(d=>d.docKey===k&&allowed(t,d)&&inWindow(t,d.at)&&(!t.mustContain||d.text.includes(t.mustContain)))
    if(t.want.length>6 || new Set(t.want).size!==t.want.length || !t.want.every(valid))throw Error('Invalid gold label '+t.id)
  }
}
const fixtureHash=createHash('sha256').update(JSON.stringify({NOW,initial,revised,people,tests})).digest('hex')
const args=process.argv.slice(2)
const paths=args.filter(a=>!a.startsWith('--')).map(a=>resolve(a))
function find(path) {
  return [join(path,'modules','memory-hybrid'),join(path,'memory-hybrid'),path]
    .find(x=>existsSync(join(x,'index.mjs')) && existsSync(join(x,'store.mjs')))
}
function choose(){
  if(paths.length===2)return {orig:find(paths[0]),patched:find(paths[1])}
  const base=paths[0]||process.cwd()
  for(const d of [join(base,'main'),base]){
    const old=find(join(d,'orig')),fresh=find(join(d,'patched'))
    if(old && fresh) return {orig:old,patched:fresh}
  }
  return {current:find(base)}
}
const noop=()=>{}
async function run(dir){
  const tmp=mkdtempSync(join(here,'.holdout-'))
  const release=[],results=[]
  try {
    process.env.DSH_HOME=tmp
    const folder=join(tmp,'plugins-data','aurabot','modules-data','memory-hybrid')
    mkdirSync(folder,{recursive:true})
    const database=join(folder,'hybrid.db')
    const {openHybridStore}=await import(pathToFileURL(join(dir,'store.mjs')).href)
    const entry=pathToFileURL(join(dir,'index.mjs'))
    entry.searchParams.set('isolated',basename(tmp))
    const plugin=(await import(entry.href)).default
    const api={
      settings:()=>({...plugin.defaults,enabled:true,useEmbedding:false}),use:()=>null,
      config:()=>({ownerQQ:'51',memory:{enabled:true}}),dataDir:()=>folder,core:{http:{query:()=>({})}},
      every:noop,later:noop,route:noop,command:noop,rule:noop,tool:noop,on:noop,
      onDispose:fn=>release.push(fn),defineTool:t=>t,log:{warn:noop,error:noop,info:noop,debug:noop},
    }
    let service
    for(const [phase,docs] of [['before',initial],['after',revised]]) {
      const writer=openHybridStore(database)
      try {
        const diff=writer.syncTextIndex(structuredClone(docs))
        if(diff.total!==docs.length)throw Error('Unexpected indexed count')
      }finally{writer.close()}
      service??=await plugin.setup(api)
      for(const t of tests.filter(t=>t.phase===phase)) {
        try {
          const {items}=await service.searchHybrid({query:t.query,source:t.source,where:structuredClone(people[t.actor]),now:NOW,limit:6,localOnly:true})
          if(!Array.isArray(items))throw Error('No items')
          results.push(grade(t,items))
        } catch(e){results.push({...grade(t,[]),pass:false,reasons:['exception'],error:String(e.message).slice(0,130)})}
      }
    }
  }finally{
    try { for(const cb of release.reverse()) await cb() }
    finally {
      if(dirname(tmp)!==here || !basename(tmp).startsWith('.holdout-'))throw Error('Unexpected fixture path')
      rmSync(tmp,{recursive:true,force:true,maxRetries:3})
    }
  }
  results.sort((a,b)=>a.id.localeCompare(b.id,'en'))
  const totals=rows=>({pass:rows.filter(x=>x.pass).length,total:rows.length})
  const sections=Object.fromEntries(['A','B','P','C','N','U'].map(id=>[id,totals(results.filter(r=>r.id.startsWith(id)))]))
  return {...totals(results),sections,results}
}
async function main() {
  check()
  if(args.includes('--fixtures-only')) {console.log(JSON.stringify({fixtureHash,tests:tests.length,before:initial.length,after:revised.length}));return}
  const targets=choose()
  if(paths.length>2||!Object.values(targets).every(Boolean))throw Error('Expected a root with modules/memory-hybrid or two module trees')
  const original={home:process.env.DSH_HOME,tz:process.env.TZ,Date:globalThis.Date,fetch:globalThis.fetch}
  const report={node:process.version,fixtureHash,networkAttempts:0,runs:{}}
  process.env.TZ='Asia/Shanghai'
  globalThis.Date=class extends original.Date {static now(){return NOW} constructor(...args){super(...(args.length?args:[NOW]))}}
  globalThis.fetch=async()=>{report.networkAttempts++;throw Error('Offline tests do not allow network calls')}
  try {
    for(const [label,dir] of Object.entries(targets))report.runs[label]=await run(dir)
  }finally {
    globalThis.Date=original.Date
    globalThis.fetch=original.fetch
    for(const [k,v] of [['DSH_HOME',original.home],['TZ',original.tz]]) { if(v===undefined)delete process.env[k]; else process.env[k]=v }
  }
  const old=report.runs.orig,latest=report.runs.patched??report.runs.current
  if(old) {
    const base=new Map(old.results.map(x=>[x.id,x.pass]))
    report.regressed=latest.results.filter(x=>!x.pass&&base.get(x.id)).map(x=>x.id)
    report.improved=latest.results.filter(x=>x.pass&&!base.get(x.id)).map(x=>x.id)
  }
  if(args.includes('--json'))console.log(JSON.stringify(report,null,2))
  else {
    console.log('Holdout',fixtureHash,'· fetch calls',report.networkAttempts)
    for(const [label,r] of Object.entries(report.runs)){
      console.log(label,r.pass+'/'+r.total,Object.entries(r.sections).map(([k,v])=>k+':'+v.pass+'/'+v.total).join(' '))
    }
    if(old)console.log('Improved',report.improved.length,'· regressed',JSON.stringify(report.regressed))
    for(const r of latest.results.filter(r=>!r.pass))console.log(r.id,r.query,'expected',r.want,'got',r.got,r.reasons.join(','),r.error||'')
  }
  if(report.networkAttempts || latest.results.some(r=>r.reasons.includes('exception')) || (args.includes('--strict')&&latest.pass!==latest.total))process.exitCode=1
}
await main()
