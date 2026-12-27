// Additional cross-component cases. Uses fabricated messages only. No timers or persistent data.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as lib from '../../aurabot-src/src/features/memory.js'
import scopePlugin from '../../modules/memory-scope/index.mjs'
import cuePlugin from '../../modules/cue-recall/index.mjs'
import {planRecall,localStamp} from '../../modules/memory-hybrid/time-window.mjs'
const when=Date.parse('2026-01-05T10:00:00+08:00')
const hybrid={planRecall:q=>planRecall(q,when)}
const base={on(){},route(){},log:{info(){},warn(){},debug(){}}}
test('关总记忆后不继续注入群记忆和计命中',()=>{
  let marks=0
  const group={kind:'group',groupId:'sample',chatId:'group:sample'}
  const mem={list:()=>[{text:'群里约好明天吃蓝莓蛋糕',chatId:group.chatId,scope:group.chatId,source:'auto',importance:.9,at:when,id:'abc'}],markHits:a=>{marks+=a.length}}
  const cfg={ownerQQ:'owner',memory:{enabled:true}}
  const p=scopePlugin.setup({...base,settings:()=>scopePlugin.defaults,config:()=>cfg,lib:()=>lib,use:id=>id==='memory'?mem:null})
  assert.match(p.scopedHint(group,'蓝莓蛋糕',''),/蓝莓蛋糕/)
  const prior=marks
  cfg.memory.enabled=false
  assert.equal(p.scopedHint(group,'蓝莓蛋糕',''),'')
  assert.equal(marks,prior)
})
test('日期简短追问继承主题，替换旧日期，不能拼成多个时段',()=>{
  const cue=cuePlugin.setup({...base,settings:()=>cuePlugin.defaults,config:()=>({ownerQQ:'owner'}),use:id=>id==='memory-hybrid'?hybrid:null})
  for(const [query,prev,topic,expected] of [
    ['那前天呢？','你还记得昨天的蓝莓吗？','蓝莓','2026-01-03 00:00'],
    ['那上周呢？','你还记得上个月聊过的奶茶吗？','奶茶','2025-12-29 00:00'],
    ['那今早呢？','昨晚说的早餐还记得吗？','早餐','2026-01-05 05:00'],
  ]) {
    const r=hybrid.planRecall(cue.cueText(query,prev))
    assert.equal(localStamp(r.from),expected,JSON.stringify(r))
    assert(r.topic.includes(topic),r.topic)
  }
  const r=hybrid.planRecall(cue.cueText('前天聊过的奶茶呢？','你还记得昨天的蓝莓吗？'))
  assert.match(r.topic,/奶茶/)
  assert.doesNotMatch(r.topic,/蓝莓/)
  assert.equal(cue.cueText('那昨天呢？','今天去买菜吧'),'')
})
