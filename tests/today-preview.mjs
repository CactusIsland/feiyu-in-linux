// Offline screenshot fixtures. Run node tests/today-preview.mjs. The output has no scripts, requests or real state.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
import { presentToday, todaySection, todayStyles } from '../modules/panel/today.mjs'
const at = (hm,day=15) => Date.parse('2026-04-'+day+'T'+hm+':00+08:00')
const sleeping = {
  at:at('07:25'), asleep:true, quiet:true, sleepStart:'23:15',sleepEnd:'08:15', nextWakeAt:at('08:15'),
  energy:83,hunger:48,mood:72,lastMeal:at('18:40',14),mealsToday:0,
  town:{pending:4,held:1,sent:0},
  memory:{at:at('04:10'),added:3,profiles:1,pendingChats:0,pendingDays:0,pendingProfiles:0,heldChats:0,unreadable:0},
}
const awake = {
  ...sleeping,at:at('14:26'),asleep:false,quiet:false,phase:'下午专注时间',nextWakeAt:0,
  energy:70,hunger:45,mood:81,lastMeal:at('12:18'),mealsToday:2,nextProactiveAt:at('15:50'),
  town:{pending:0,held:0,sent:2},
  memory:{...sleeping.memory,pendingDays:1,pendingChats:2,pendingProfiles:1},
}
const quiet = {
  ...awake,at:at('22:50'),quiet:true,phase:'放松，准备休息',lastMeal:at('18:21'),mealsToday:3,
  memory:{...awake.memory,unreadable:1},
}
const fixtures = [
  ['today-live-sleep','live',sleeping,'light',1060],
  ['today-live-active','live',awake,'light',1060],
  ['today-live-dark','live',sleeping,'dark',1060],
  ['today-public','public',awake,'light',1060],
  ['today-mobile','live',sleeping,'light',366],
  ['today-mobile-dark','live',quiet,'dark',346],
  ['today-public-mobile','public',awake,'light',342],
  ['today-missing','live',{asleep:false,quiet:null,at:at('12:17'),memory:{pendingDays:2}},'light',610],
  ['today-offline','live',null,'light',610],
]
const previews=join(here,'today-previews')
mkdirSync(previews,{recursive:true})
for (const [label,theme,fixture,mode,width] of fixtures) {
  const background=mode==='dark'?'#17202f':theme==='public'?'#eef3f7':'#f5f7fa'
  const color=mode==='dark'?'#d5e2f8':theme==='public'?'#8c2f39':'#293b57'
  const html='<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>今日状态 · 合成预览</title><style>*{box-sizing:border-box}'+
    'body{margin:0;padding:24px 12px;background:'+background+';color:'+color+';font:14px/1.6 "Segoe UI","Microsoft YaHei",system-ui,sans-serif}'+
    'main{width:100%;max-width:'+width+'px;margin:0 auto}header{display:flex;align-items:center;justify-content:space-between;margin-bottom:18px}'+
    'h1{font-size:20px;margin:0;font-weight:650}small{font-size:11px}button{font-family:inherit}'+todayStyles+
    '</style></head><body data-theme="'+mode+'"><main><header><h1>总览</h1><small>合成数据预览</small></header>'+
    todaySection(theme,presentToday(fixture))+'</main></body></html>'
  writeFileSync(join(previews,label+'.html'),html)
}
console.log('已生成 '+fixtures.length+' 份静态页面。位置 '+previews)
