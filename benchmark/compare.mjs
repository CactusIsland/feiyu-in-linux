// Node 24+. Never points at the running bot. The only database lives in a throwaway DSH_HOME.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cases, documents, contexts } from './scenarios.mjs'

const here=dirname(fileURLToPath(import.meta.url))
const opts=new Set(process.argv.slice(2).filter(x=>x.startsWith('--')))
const paths=process.argv.slice(2).filter(x=>!x.startsWith('--')).map(x=>resolve(x))
const sha=f=>createHash('sha256').update(readFileSync(f)).digest('hex')
const srcs={
  chat:['archive'], memory:['fact','hot','cold'], diary:['diary'], paper:['scholar'],
  bili:['bili'], vision:['vision'], all:['archive','fact','hot','cold','diary','scholar','bili','vision'],
}
const byKey=new Map(documents.map(d=>[d.docKey,d]))
const canonical=(test,key)=>test.equiv?.[key] ?? key
const eligible=(test,doc)=>{
  const where=contexts[test.context]
  if (!where?.chat?.chatId) return false
  const {chat,level}=where
  const isOwner=level==='full' && chat.kind==='private' && chat.userId==='31' && chat.chatId==='private:31'
  return isOwner || (!doc.ownerOnly && (doc.publicOk || doc.chatId===chat.chatId))
}
const inTime=(t,d)=>d.at<=t.now && (!t.window || (d.at>=t.window[0] && d.at<t.window[1]))
const goodScope=(t,d)=>eligible(t,d) && inTime(t,d) && srcs[t.source].includes(d.kind)
function checkFixtures() {
  if(byKey.size!==documents.length || new Set(cases.map(t=>t.id)).size!==cases.length) throw Error('Duplicate document or scenario id')
  for (const t of cases) {
    if(!Object.hasOwn(contexts,t.context) || !Object.hasOwn(srcs,t.source)) throw Error('Unknown context/source: '+t.id)
    if(t.expected.length>6 || new Set(t.expected).size!==t.expected.length) throw Error('Bad target count: '+t.id)
    for(const key of t.expected) {
      if(!documents.some(d=>canonical(t,d.docKey)===key && goodScope(t,d))) throw Error('Gold label is not visible: '+t.id+' '+key)
    }
  }
}

function moduleAt(path) {
  return [join(path,'modules','memory-hybrid'),join(path,'memory-hybrid'),path]
    .find(d=>existsSync(join(d,'index.mjs')) && existsSync(join(d,'store.mjs')))
}
function chooseRuns() {
  if(paths.length>2) throw Error('Usage: node compare.mjs [root] or [orig] [patched], optionally --json or --strict')
  const root=paths[0] || process.cwd()
  if(paths.length===2) return {orig:moduleAt(paths[0]),patched:moduleAt(paths[1])}
  for(const d of [join(root,'main'),root]) {
    const orig=moduleAt(join(d,'orig')),patched=moduleAt(join(d,'patched'))
    if(orig && patched) return {orig,patched}
  }
  return {current:moduleAt(root)}
}
function assess(t, items) {
  const keys=items.map(it=>it.docKey)
  const found=keys.map(k=>canonical(t,k))
  const reasons=new Set()
  if(items.length>6) reasons.add('limit')
  for(const key of keys) {
    const doc=byKey.get(key)
    if(!doc){reasons.add('unknown');continue}
    if(!eligible(t,doc)) reasons.add('scope')
    if(!inTime(t,doc)) reasons.add('time')
    if(!srcs[t.source].includes(doc.kind)) reasons.add('source')
  }
  if(!t.expected.length && keys.length) reasons.add('not-empty')
  const top=found.slice(0,t.expected.length)
  if(t.expected.some(key=>!top.includes(key))) reasons.add('miss@K')
  if(t.noRepeats && new Set(found).size!==found.length) reasons.add('duplicate')
  return {id:t.id,query:t.query,section:t.section,expected:t.expected,got:keys,pass:reasons.size===0,reasons:[...reasons]}
}

let networkCalls=0
const original={home:process.env.DSH_HOME,tz:process.env.TZ,fetch:globalThis.fetch,clock:globalThis.Date}
let simulatedTime
class FixedClock extends original.clock {
  static now(){return simulatedTime}
  constructor(...args){super(...(args.length?args:[simulatedTime]))}
}
const noop=()=>{}
async function runWindow(label,dir,time) {
  const tmp=mkdtempSync(join(here,'.hybrid-fixture-'))
  const cleanup=[]
  let seed
  try {
    process.env.DSH_HOME=tmp
    simulatedTime=time
    const mem=join(tmp,'plugins-data','aurabot','modules-data','memory-hybrid')
    mkdirSync(mem,{recursive:true})
    // Re-evaluate the module's top-level DSH_HOME and DB_PATH for each clock.
    const entry=pathToFileURL(join(dir,'index.mjs'))
    entry.searchParams.set('fixture',label+'-'+time)
    const plugin=(await import(entry.href)).default
    const {openHybridStore}=await import(pathToFileURL(join(dir,'store.mjs')).href)
    const docs=documents.filter(d=>d.at<=time)
    seed=openHybridStore(join(mem,'hybrid.db'))
    const loaded=seed.syncTextIndex(structuredClone(docs))
    if(loaded.total!==docs.length) throw Error('Fixture index incomplete')
    seed.close()
    seed=null
    const api={
      settings:()=>({...plugin.defaults,enabled:true,useEmbedding:false}),
      config:()=>({ownerQQ:'31',memory:{enabled:true}}),
      use:()=>null,dataDir:()=>mem,
      core:{http:{query:()=>({})}},
      every:noop,later:noop,route:noop,command:noop,rule:noop,tool:noop,on:noop,
      onDispose:fn=>cleanup.push(fn),defineTool:t=>t,log:{debug:noop,info:noop,warn:noop,error:noop},
    }
    const engine=await plugin.setup(api)
    if(typeof engine?.searchHybrid!=='function') throw Error('setup() did not expose searchHybrid')
    const results=[]
    for(const t of cases.filter(x=>x.now===time)) {
      try {
        const result=await engine.searchHybrid({
          query:t.query,where:structuredClone(contexts[t.context]),source:t.source,
          now:time,localOnly:true,limit:6,
        })
        if(!Array.isArray(result?.items))throw Error('Expected an items array')
        results.push(assess(t,result.items))
      }catch(e){
        results.push({...assess(t,[]),pass:false,reasons:['exception'],error:String(e.message).slice(0,200)})
      }
    }
    return results
  }finally{
    try{
      seed?.close()
      for(const release of cleanup.reverse())await release()
    }finally{
      if(dirname(tmp)!==here || !basename(tmp).startsWith('.hybrid-fixture-')) throw Error('Invalid temporary directory')
      rmSync(tmp,{recursive:true,force:true,maxRetries:3})
    }
  }
}
function stats(rows){
  const pass=rows.filter(x=>x.pass).length
  return {passed:pass,total:rows.length,percent:Math.round(pass*1000/rows.length)/10}
}
function summarize(rows) {
  const perSection=Object.fromEntries([...new Set(cases.map(t=>t.section))].map(k=>[k,stats(rows.filter(r=>r.section===k))]))
  const perReason=Object.fromEntries([...new Set(rows.flatMap(r=>r.reasons))].sort().map(k=>[k,rows.filter(x=>x.reasons.includes(k)).length]))
  return {...stats(rows),perSection,perReason}
}
function output(report) {
  if(opts.has('--json')) return console.log(JSON.stringify(report,null,2))
  const rows=Object.entries(report.runs)
  console.log('Node',report.node,'·',report.docs,'份合成资料 ·',report.cases,'个用例 · 网络调用',report.networkCalls)
  console.log('测试集 SHA256',report.fixtureHash)
  console.log(['分类',...rows.map(([k])=>k)].join('\t'))
  const ratio=summary=>summary.passed+'/'+summary.total
  for(const section of Object.keys(rows[0][1].summary.perSection))
    console.log([section,...rows.map(([,v])=>ratio(v.summary.perSection[section]))].join('\t'))
  console.log(['合计',...rows.map(([,v])=>ratio(v.summary)+' ('+v.summary.percent+'%)')].join('\t'))
  if(report.changes) console.log('新增通过',report.changes.improved.length,'退步',report.changes.regressed.length,'仍未过',report.changes.unresolved.length)
  const latest=rows.at(-1)[1]
  for(const item of latest.results.filter(r=>!r.pass)){
    console.log(item.id,JSON.stringify(item.query),item.reasons.join(','),'期望',JSON.stringify(item.expected),'实际',JSON.stringify(item.got),item.error||'')
  }
}

async function main(){
  if(+process.versions.node.split('.')[0]<24)throw Error('Node 24 or newer is required')
  checkFixtures()
  const roots=chooseRuns()
  if(!Object.values(roots).every(Boolean))throw Error('No memory-hybrid module found. Pass a folder containing modules/memory-hybrid, or two module trees.')
  const report={node:process.version,docs:documents.length,cases:cases.length,fixtureHash:sha(join(here,'scenarios.mjs')),runs:{}}
  process.env.TZ='Asia/Shanghai'
  globalThis.Date=FixedClock
  globalThis.fetch=async()=>{networkCalls++;throw Error('External calls are disabled in the offline benchmark')}
  try{
    for(const [label,dir] of Object.entries(roots)) {
      const hashes=Object.fromEntries(['index.mjs','store.mjs','time-window.mjs'].filter(f=>existsSync(join(dir,f))).map(f=>[f,sha(join(dir,f))]))
      const results=[]
      for(const time of new Set(cases.map(t=>t.now))) results.push(...await runWindow(label,dir,time))
      results.sort((a,b)=>a.id.localeCompare(b.id,'en'))
      report.runs[label]={hashes,summary:summarize(results),results}
    }
  }finally{
    globalThis.Date=original.clock
    globalThis.fetch=original.fetch
    for(const [k,v] of [['DSH_HOME',original.home],['TZ',original.tz]]) {
      if(v===undefined) delete process.env[k]
      else process.env[k]=v
    }
  }
  report.networkCalls=networkCalls
  if(networkCalls) throw Error('Unexpected network attempts: '+networkCalls)
  if(report.runs.orig && report.runs.patched) {
    const old=new Map(report.runs.orig.results.map(r=>[r.id,r.pass]))
    const changed=(from,to)=>report.runs.patched.results.filter(r=>old.get(r.id)===from&&r.pass===to).map(r=>r.id)
    report.changes={improved:changed(false,true),regressed:changed(true,false),unresolved:changed(false,false)}
  }
  output(report)
  const latest=Object.values(report.runs).at(-1)
  if(latest.summary.perReason.exception || (opts.has('--strict') && latest.summary.passed!==cases.length))process.exitCode=1
}
await main()
