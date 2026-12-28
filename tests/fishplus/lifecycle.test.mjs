import {test, beforeEach, after} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdtempSync,mkdirSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import * as lib from '../../aurabot-src/src/features/memory.js'

const home=mkdtempSync(join(tmpdir(),'fish-memory-'))
process.env.DSH_HOME=home
const a=join(home,'plugins-data/aurabot')
const mods=join(a,'modules-data')
const path=id=>join(mods,id)
const config=()=>({ownerQQ:'owner',ext:{},memory:{enabled:true}})
const plugin={}
for(const name of ['memory-map','memory-cold','memory-compact','memory-hybrid','memory-health','memory-scope','shared-context']) {
  plugin[name]=(await import('../../modules/'+name+'/index.mjs')).default
}
const {collectDocsSafe}=await import('../../modules/memory-hybrid/index.mjs')
const group={kind:'group',groupId:'a',chatId:'group:a'}
const make=(id,props={})=>({id,chatId:'private:owner',scope:'owner',source:'auto',type:'fact',
  at:Date.now()-400*86400000,text:'公园茶馆的青梅汤 '+id,importance:.15,...props})
let memory, services, items, events, dropped, handlers
function setup(name,extra={},opts={}) {
  const x=plugin[name]
  mkdirSync(path(name),{recursive:true})
  return services[name]=x.setup({
    config, dataDir:()=>path(name), settings:()=>({...x.defaults,...opts}),use:k=>services[k],
    lib:()=>lib,route(){},tool(){},every(){},later(){},onDispose(){},rule(){},ask:async()=>'',command(){},
    on:(key,handler)=>handlers[key]=handler, context:handler=>handlers.context=handler,
    log:{warn(){},info(){},debug(){}},...extra
  })
}
beforeEach(()=>{
  if(existsSync(a))rmSync(a,{force:true,recursive:true})
  mkdirSync(a,{recursive:true})
  items=[];events=[];dropped=[];handlers={}
  memory={list:()=>structuredClone(items), remove:id=>{dropped.push(id);items=items.filter(x=>x.id!==id)},update(){},profiles:()=>[],insights:()=>[]}
  services={memory,'memory-map':{isProtected:()=>false}}
})
after(()=>rmSync(home,{force:true,recursive:true}))
test('保护标记约束图谱、冷库、压缩和遗忘，即使图谱缓存暂时未刷新',async()=>{
  items=[make('keep',{protected:true})]
  const map=setup('memory-map')
  assert.equal(map.isProtected('keep'),true)
  services['memory-map']={isProtected:()=>false}
  setup('memory-cold')
  const comp=setup('memory-compact')
  await comp.runOnce({force:true})
  assert.deepEqual(dropped,[])
  assert.equal(lib.shouldForget(items[0]),false)
})
test('热库已失效、被替代或已恢复的记忆在冷库和混合索引不会再次出现',()=>{
  items=[make('expired',{invalidAt:Date.now()}),make('same',{at:Date.now(),text:'喝乌龙茶'})]
  const cold=setup('memory-cold')
  const archive=[make('expired'),make('same'),make('eligible')].map(item=>JSON.stringify({id:item.id,item,reason:'cold',at:Date.now()})).join('\n')+'\n'
  writeFileSync(join(path('memory-cold'),'cold-memories.jsonl'),archive)
  writeFileSync(join(a,'memories.json'),JSON.stringify({items}))
  const result=cold.searchStructured('青梅汤')
  assert.deepEqual(result.items.map(r=>r.id),['eligible'])
  const indexed=collectDocsSafe('owner',{visibility:lib.visibility}).docs
  assert.deepEqual(indexed.filter(x=>x.kind==='cold').map(x=>x.refId),['eligible'])
  assert.equal(readFileSync(join(path('memory-cold'),'cold-memories.jsonl'),'utf8'),archive)
})
test('恢复记录写入失败时不从热库移除',async()=>{
  items=[make('retain')]
  services['memory-cold']={archiveMemory:()=>false}
  const c=setup('memory-compact')
  mkdirSync(join(path('memory-compact'),'removed.jsonl'))
  const res=await c.runOnce({force:true})
  assert.equal(res.forgot,0)
  assert.equal(dropped.length,0)
})
test('在同一个聊天里压缩，不遗失该聊天的来源，不混入其他群的记录',async()=>{
  const rows=['a','b'].map(id=>make(id,{chatId:'group:a',scope:'group:a',text:'周末在图书馆读书，记录了几本好书与对应的作者和封面印象。'+id}))
  items=[...rows,make('g2',{chatId:'group:b',scope:'group:b'})]
  let merged
  memory.add=x=>{merged=x;return{id:'new'}}
  services['memory-cold']={archiveMemory:()=>true}
  const c=setup('memory-compact',{ask:async()=> '周末去图书馆看了好几本书。'},{minChars:0,forgetEnabled:false})
  const out=await c.runOnce({force:true})
  assert.equal(out.merged,1)
  assert.equal(merged.chatId,'group:a')
  assert.equal(dropped.includes('g2'),false)
})
test('非主人聊天既不混入其他群文字，也不会得到受保护的私聊或失效片段',()=>{
  const owner={kind:'private',userId:'owner',chatId:'private:owner'}
  const external={...group,groupId:'b',chatId:'group:b'}
  setup('shared-context')
 handlers.message({...external,simulated:true,text:'模拟输入不能留到真实会话'})
 assert.doesNotMatch(handlers.context({chat:owner})||'',/模拟输入/)
  handlers.message({...external,text:'别处群里的合成内容'})
  assert.doesNotMatch(handlers.context({chat:group}),/别处群里/)
  assert.match(handlers.context({chat:owner}),/别处群里/)
  const vis=lib.visibleInChat
  assert.equal(vis(make('focus',{scope:'owner',chatId:'group:a'}),group,'owner'),false)
  assert.equal(vis(make('public',{scope:'global',chatId:'',source:'event'}),group,'owner'),true)
  assert.equal(vis(make('private',{source:'event',chatId:''}),group,'owner'),false)
})
test('健康报告显示未完成的流水与人物档案，只提供计数',()=>{
 writeFileSync(join(a,'memories.json'),JSON.stringify({items:[],pendingProfiles:['nameX'],lastConsolidate:{
  pendingChats:2,pendingDays:1,unreadable:1,pendingProfiles:1,profileReasons:{empty:1,nameX:1,changed:'nameX',model:-1}
 }}))
  const r=setup('memory-health').checkHealth()
  assert.equal(r.metrics.consolidation.pendingChats,2)
  assert.equal(r.metrics.consolidation.pendingProfiles,1)
 assert.deepEqual({...r.metrics.consolidation.profileReasons},{empty:1})
 assert.match(r.alerts.find(a=>a.key==='consolidation').msg,/回复无效 1/)
  assert.ok(r.alerts.some(x=>x.key==='consolidation'))
  assert.ok(!JSON.stringify(r).includes('nameX'))
})
test('记忆体检只在绑定的私人对话里展示，模型错误原文不会转发',async()=>{
 let check
 services['memory-hybrid']={state:()=>({lastError:'合成的模型报文',lastSyncAt:Date.now(),total:10,withVec:10,dbBytes:123,byKind:[]})}
 const report=setup('memory-health',{command:x=>{check=x.run}}).checkHealth()
 assert.doesNotMatch(JSON.stringify(report),/合成的模型报文/)
 const owner={kind:'private',userId:'owner',chatId:'private:owner'}
 const reply=await check('',owner)
 assert.match(reply,/混合检索最近出现错误/)
 assert.doesNotMatch(reply,/合成的模型报文/)
 for(const msg of [{...group,userId:'owner'},{...owner,userId:'other'},{...owner,chatId:'private:other'},null])
  assert.equal(await check('',msg),'请在主人私聊使用。')
})
