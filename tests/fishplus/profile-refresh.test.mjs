import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdtempSync, writeFileSync, readFileSync, rmSync} from 'node:fs'

import {tmpdir} from 'node:os'
// Everything below the application storage root is synthetic and disposable.
const root=mkdtempSync(join(tmpdir(),'profile-fixture-'))
const file=join(root,'memories.json')
process.env.DSH_HOME=process.env.AURABOT_DATA_DIR=root
process.env.TZ='Asia/Shanghai'
globalThis.fetch=()=>{throw Error('Offline test')}
const {createMemoryStore}=await import('../../aurabot-src/src/features/memory.js')
after(()=>rmSync(root,{recursive:true,force:true}))
const read=()=>JSON.parse(readFileSync(file,'utf8'))
const write=s=>writeFileSync(file,JSON.stringify(s))
const hour=time=>Date.parse('2026-12-28T'+time+':00+08:00')
const delta=text=>({type:'text-delta',text})
function fixture(t,people=['owner']){
  t.mock.timers.enable({apis:['Date'],now:hour('04:00')})
  const cfg={ownerQQ:'owner',model:{provider:'offline',model:'offline'},memory:{enabled:true,dailyConsolidate:true,consolidateTimes:['04:00','16:00']}}
  const items=people.flatMap(about=>['学画画','会做面','喜欢散步'].map((text,i)=>({
    id:about+i,about,source:'auto',text:about+' '+text,importance:.9,at:hour('03:30')+i
  })))
  write({profiles:Object.fromEntries(people.map(p=>[p,{text:p+' 旧档案',at:hour('01:00')}])),items})
  const calls=[], warnings=[]
  const f={cfg,calls,warnings,answer:()=>[delta('正常新档案')],time:x=>t.mock.timers.setTime(hour(x)),
    restart:()=>createMemoryStore({
      getConfig:()=>cfg,hub:{chatLogDays:()=>[]},log:{info(){},warn:s=>warnings.push(s)},
      dsh:{llm:{async *stream(params){
        calls.push(params.messages[0].content[0].text)
        yield* await f.answer(params)
      }}}
    })}
  f.svc=f.restart()
  return f
}
test('时点对照：04:00 空响应保留旧值，重启后 04:01 不重打，16:00 重试恢复',async t=>{
  const f=fixture(t)
  f.answer=()=>[delta('')]
  await f.svc.tick()
  assert.deepEqual(read().pendingProfiles,['owner'])
 assert.deepEqual(read().lastConsolidate.profileReasons,{empty:1})
  assert.equal(read().profiles.owner.text,'owner 旧档案')
  assert.equal(read().runs['04:00'],'2026-12-28')
  assert.equal(f.warnings.length,1)
  f.answer=()=>[delta('正常新档案')]
  f.time('04:01')
  await f.restart().tick()
  assert.equal(f.calls.length,1)
  f.time('16:00')
  await f.restart().tick()
  assert.equal(f.calls.length,2)
  assert.equal(read().profiles.owner.text,'正常新档案')
  assert.equal(read().pendingProfiles.length,0)
})
test('限额对照：9 份均可正常生成时，首轮也显示待重试 1 份，且没有失败警告',async t=>{
  const f=fixture(t,Array.from({length:9},(_,i)=>'person'+i))
  await f.svc.tick()
  assert.equal(f.calls.length,8)
  assert.equal(read().pendingProfiles.length,1)
 assert.deepEqual(read().lastConsolidate.profileReasons,{deferred:1})
  assert.equal(f.warnings.length,0)
  f.time('16:00')
  await f.restart().tick()
  assert.equal(f.calls.length,9)
  assert.equal(read().pendingProfiles.length,0)
})
test('错误对照：流失败时即使前面已有半段文本，也应保留旧档并排队',async t=>{
  const f=fixture(t)
  f.answer=()=>[delta('未完成的开头'),{type:'finish',reason:{kind:'error',failure:{code:'MOCK_ERROR'}}}]
  const r=await f.svc.consolidate()
  assert.equal(r.pendingProfiles,1)
 assert.deepEqual(r.profileReasons,{model:1})
 assert.doesNotMatch(JSON.stringify(f.warnings),/owner|MOCK_ERROR|未完成的开头/)
  assert.equal(read().profiles.owner.text,'owner 旧档案')
  assert.equal(f.warnings.length,1)
})
test('超时、截断或非文本增量不能写进档案，正常完成标记可用',async t=>{
 const f=fixture(t)
 for(const kind of ['max-tokens','timeout','cancelled','blocked']){
  f.answer=()=>[delta('还没说完'),{type:'finish',reason:{kind}}]
  const result=await f.svc.consolidate()
  assert.equal(read().profiles.owner.text,'owner 旧档案')
  assert.deepEqual(result.profileReasons,{model:1})
 }
 f.answer=()=>[delta(111),delta('无效片段')]
 await f.svc.consolidate()
 assert.equal(read().profiles.owner.text,'owner 旧档案')
 f.answer=()=>[delta('完整档案'),{type:'finish',reason:{kind:'completed'}}]
 assert.equal((await f.svc.consolidate()).profiles,1)
 assert.equal(read().profiles.owner.text,'完整档案')
})
test('只有档案失败时，整理结果仍应标为部分完成',async t=>{
  const f=fixture(t)
  f.answer=()=>[delta('')]
  const r=await f.svc.consolidate()
  assert.equal(r.pendingProfiles,1)
  assert.equal(r.pendingDays,0)
  assert.equal(r.partial,true,JSON.stringify(r))
})
test('04:00 失败后手工改正档案，16:00 不能用未变化的旧依据覆盖人工修订',async t=>{
  const f=fixture(t)
  f.answer=()=>[delta('')]
  await f.svc.tick()
  f.time('08:00')
  f.svc.setProfile('owner','本人手工修订')
 assert.equal(f.svc.lastConsolidate().pendingProfiles,0)
 assert.deepEqual(f.svc.lastConsolidate().profileReasons,{})
  f.answer=()=>[delta('覆盖人工修订的重试值')]
  f.time('16:00')
  await f.restart().tick()
  assert.equal(read().profiles.owner.text,'本人手工修订')
  assert.equal(f.calls.length,1)
  assert.equal(read().pendingProfiles.length,0)
})
test('04:00 失败后经面板重建成功，16:00 不应为同样材料重复生成',async t=>{
  const f=fixture(t)
  f.answer=()=>[delta('')]
  await f.svc.tick()
  f.time('08:00')
  f.answer=()=>[delta('面板已重建')]
  assert.equal(await f.svc.buildProfile('owner'),true)
  f.time('16:00')
  await f.restart().tick()
  assert.equal(f.calls.length,2)
  assert.equal(read().pendingProfiles.length,0)
})
test('生成中用户改了材料，旧回答不能覆盖档案并吞掉下次重试',async t=>{
  const f=fixture(t)
  f.answer=()=>{
    f.svc.update('owner0',{text:'改学游泳'})
    return [delta('学画画的旧答案')]
  }
  await f.svc.tick()
 assert.deepEqual(read().lastConsolidate.profileReasons,{changed:1})
  f.time('16:00')
  f.answer=()=>[delta('改学游泳的新答案')]
  await f.restart().tick()
  assert.equal(read().profiles.owner.text,'改学游泳的新答案')
  assert.match(f.calls.at(-1),/改学游泳/)
})
test('关闭总记忆时不再接受在途档案回复，也不继续请求下一份',async t=>{
  const f=fixture(t,['owner','other'])
  f.answer=()=>{f.cfg.memory.enabled=false;return [delta('关闭后的回答')]}
  await f.svc.tick()
 assert.deepEqual(read().lastConsolidate.profileReasons,{paused:2})
  assert.deepEqual([f.calls.length,read().profiles.owner.text,read().profiles.other.text],
                   [1,'owner 旧档案','other 旧档案'])
})
test('时间顺序和日期标注使用 eventAt，迟到的旧事件不能写成最新',async t=>{
  const f=fixture(t)
  const s=read()
  s.items[0].eventAt=hour('02:00')
  s.items[1].eventAt=hour('01:00')
  s.items[2].eventAt=hour('03:00')-86400_000
  write(s)
  await f.svc.tick()
  const input=f.calls[0]
  assert.match(input,/\[昨天\] owner 喜欢散步[\s\S]*owner 会做面[\s\S]*owner 学画画/)
})
test('模型按 JSON 返回空列表的格式变体仍应保留旧值重试',async t=>{
  const f=fixture(t)
  f.answer=()=>[delta('[ ]')]
  await f.svc.tick()
  assert.equal(read().profiles.owner.text,'owner 旧档案')
  assert.equal(read().pendingProfiles.length,1)
})
test('非文本回复不得转成 [object Object] 覆盖旧档',async t=>{
  const f=fixture(t)
  f.answer=()=>[delta({text:'异常响应'})]
  await f.svc.tick()
  assert.equal(read().profiles.owner.text,'owner 旧档案')
  assert.equal(read().pendingProfiles.length,1)
})
test('引号内只有空白时不得删除旧档并计为成功',async t=>{
  const f=fixture(t)
  f.answer=()=>[delta('「 」')]
  const r=await f.svc.consolidate()
  assert.deepEqual([read().profiles.owner?.text,r.profiles,r.pendingProfiles],['owner 旧档案',0,1])
})
test('全局记忆已关闭时，面板重建不应再调用模型或覆盖',async t=>{
  const f=fixture(t)
  f.cfg.memory.enabled=false
  try {await f.svc.buildProfile('owner')} catch {}
  assert.deepEqual([f.calls.length,read().profiles.owner?.text],[0,'owner 旧档案'])
})
test('主机时区为 UTC 时，北京时间昨夜的条目须写为昨天',async t=>{
  const prev=process.env.TZ
  try{
    process.env.TZ='UTC'
    const f=fixture(t)
    const s=read()
    s.items[0].at=Date.parse('2026-12-27T23:55:00+08:00')
    write(s)
    await f.svc.tick()
    assert.match(f.calls[0],/\[昨天\] owner 学画画/)
  } finally {process.env.TZ=prev}
})
test('在途操作不能把主人刚改过的本条及后续档案重新排入队尾',async t=>{
 const f=fixture(t, Array.from({length:9},(_,i)=>'person'+i))
 const s=read()
 s.pendingProfiles=Object.keys(s.profiles)
 write(s)
 f.answer=()=>{
  if (f.calls.length===1) {
   f.svc.setProfile('person0','第一次人工更正')
   f.svc.setProfile('person1','第二次人工更正')
   f.svc.setProfile('person8','未轮到的人工更正')
   throw Error('离线失败，不能输出敏感内容')
  }
  return [delta('正常新档案')]
 }
 await f.svc.tick()
 assert.equal(f.calls.length,7)
 assert.equal(read().profiles.person0.text,'第一次人工更正')
 assert.equal(read().profiles.person1.text,'第二次人工更正')
 assert.equal(read().profiles.person8.text,'未轮到的人工更正')
 assert.deepEqual(read().pendingProfiles,[])
 assert.deepEqual(f.warnings,[])
})
test('故障重试排在未轮到的档案后面，不会使后来的人一直排队',async t=>{
 const f=fixture(t, Array.from({length:9},(_,i)=>'person'+i))
 f.answer=()=>[delta('')]
 await f.svc.tick()
 assert.equal(read().pendingProfiles[0],'person8')
 assert.deepEqual(read().lastConsolidate.profileReasons,{deferred:1,empty:8})
 f.time('16:00')
 f.answer=()=>[delta('正常新档案')]
 await f.svc.tick()
 assert.equal(read().profiles.person8.text,'正常新档案')
 assert.deepEqual(read().pendingProfiles,['person7'])
})
