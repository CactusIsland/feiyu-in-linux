// Only formatted, allowlisted values leave the existing authenticated /data endpoint.
// No file access, timers, model calls or independent requests are needed here.
const HOUR = 3600000
const DAY = 24 * HOUR
const offset = 8 * HOUR
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 99999999 ? n : null
const instant = x => Number.isSafeInteger(x) && x >= 0 && x < 8.64e15 - offset ? x : null
const iso = ms => new Date(ms + offset).toISOString()
const time = ms => iso(ms).slice(11,16)
const stamp = ms => iso(ms).slice(5,10)
const calendarDay = ms => Math.floor((ms + offset) / DAY)
const validClock = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)

function relative(value, now, zeroText = '暂无记录', next = false) {
  const ms = instant(value)
  if (ms === null) return '待同步'
  if (!ms) return zeroText
  if (next && now && ms <= now) return '待更新'
  if (!next && now && ms > now) return '待核对'
  const gap = now ? calendarDay(ms) - calendarDay(now) : null
  const d = gap === 0 ? '今天' : gap === -1 ? '昨天' : gap === 1 ? '明天' : stamp(ms)
  return d + ' ' + time(ms)
}

function calendarLabel(ms) {
  if (!ms) return ''
  const date = new Date(ms + offset)
  return (date.getUTCMonth()+1)+'月'+date.getUTCDate()+'日  周'+'日一二三四五六'[date.getUTCDay()]
}

function memoryStatus(m, now) {
  const broken = count(m?.unreadable)
  const days = count(m?.pendingDays)
  const chats = count(m?.pendingChats)
  const profiles = count(m?.pendingProfiles)
  const held = count(m?.heldChats)
  const added = count(m?.added)
  const at = instant(m?.at)
  const label = at ? relative(at,now) : ''
  const backlog = chats ? chats+' 个会话' : days ? days+' 天流水' : ''
  if (broken) return ['需检查', broken+' 份读取异常', 'attention']
  if (backlog) return ['待整理',backlog + (profiles ? ' · '+profiles+' 份档案' : ''),'waiting']
  if (profiles) return ['待补档案',profiles+' 份待更新','waiting']
  if (held) return ['稍后整理',held+' 个会话暂存','normal']
  if (at === 0) return ['暂无记录','','normal']
  if (!at) return ['待同步','','normal']
  if (now && at > now) return ['时间待核对','','waiting']
  if ([broken,days,chats,profiles,held].some(v=>v===null)) return [label,'最近一次整理','normal']
  return ['已整理',label + (added ? ' · 新增 '+added+' 条' : ''),'done']
}

// Do not copy arbitrary phase, mood label, names or message text into panel data.
const phases = new Map([
  ['起床、洗漱和早餐','晨间洗漱'],['上午专注时间','上午专注时间'],
  ['午餐和午休','午餐和午休'],['下午专注时间','下午专注时间'],
  ['晚饭和自由活动','自由活动'],['放松，准备休息','准备休息'],
  ['临时醒来，仍在夜间勿扰','夜间醒来'],
])

export function presentToday(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null
  const at = instant(s.at)
  const asleep = s.asleep === true ? true : s.asleep === false ? false : null
  const quiet = s.quiet === true ? true : s.quiet === false ? false : null
  const pending = count(s.town?.pending)
  const held = count(s.town?.held)
  const sent = count(s.town?.sent)
  const meals = count(s.mealsToday)
  const mode = ['disabled','trial'].includes(s.operation) ? s.operation :
    asleep === true || quiet === true ? 'reply' :
    asleep === false && quiet === false ? 'active' : 'unknown'
  const rest = validClock(s.sleepStart) && validClock(s.sleepEnd) && s.sleepStart!==s.sleepEnd
    ? s.sleepStart + '–' + s.sleepEnd : ''
  const metrics = [['精力',s.energy],['饥饿',s.hunger],['心情',s.mood]]
    .filter(([,n]) => count(n)!==null && n<=100).map(([key,n]) => key+' '+n)
  if (!at && asleep===null && quiet===null && pending===null && !metrics.length &&
      instant(s.memory?.at)===null && instant(s.lastMeal)===null && meals===null) return null
  const [memory, memoryDetail, memoryTone] = memoryStatus(s.memory,at)
  let planLabel = '作息时间'
  let plan = rest || '待同步'
  let planDetail = rest ? '北京时间' : ''
  if (asleep) {
    planLabel = '预计起床'
    plan = relative(s.nextWakeAt,at,'暂无计划',true)
    planDetail = rest ? '作息 '+rest : ''
  } else if (mode === 'active' && instant(s.nextProactiveAt)) {
    planLabel = '下次主动评估'
    plan = relative(s.nextProactiveAt,at,'暂无计划',true)
    planDetail = '不一定会发消息'
  } else if (mode === 'active' && instant(s.nextReminderAt)) {
    planLabel = '下次提醒'
    plan = relative(s.nextReminderAt,at,'暂无安排',true)
    planDetail = count(s.reminders24h) === null ? '' : '24 小时内 '+s.reminders24h+' 项'
  }
  return {
    state:asleep===true?'sleep':asleep===false?'awake':'unknown',mode,memoryTone,
    date:calendarLabel(at), clock:at ? '北京时间 '+time(at) : '',
    headline:asleep===true?'她睡着了':asleep===false?'她醒着':'睡眠状态待同步',
    phase:asleep===false ? (phases.get(s.phase)||'') : '',
    contact:mode==='disabled'?'机器人已关闭':mode==='trial'?'试运行中':mode==='reply'?'仅回复消息':mode==='active'?'可主动搭话':'主动状态待同步',
    metrics:metrics.join('  ·  '),planLabel,plan,planDetail,
    meal:relative(s.lastMeal,at), mealDetail:meals===null?'':'今天记录 '+meals+' 次',
    town:pending===null?'待同步':pending+' 条',
    townDetail:held ? '暂缓 '+held+' 条' : sent===null?'':'今天已播报 '+sent+' 条',
    memory,memoryDetail,
  }
}

export function readToday(api) {
  try { return presentToday(api.use?.('fish-brief')?.snapshot?.()) }
  catch { return null }
}


const fish = '<svg class="fy-scene" viewBox="0 0 128 86" aria-hidden="true" focusable="false" fill="none" stroke-linejoin="round" stroke-linecap="round">' +
  '<path d="M10 67c16-5 29-3 44-1s35 2 57-3" stroke="var(--fy-wave)" stroke-width="1.8"/>' +
  '<g class="fy-night"><path d="M93 6a15 15 0 1 0 17 18A15 15 0 0 1 93 6" fill="#f4c97d"/>' +
  '<g stroke="var(--fy-lineart)" stroke-width="1.8"><path d="M27 12v8m-4-4h8M116 34v5m-2.5-2.5h5M48 8v5m-2.5-2.5h5"/></g></g>' +
  '<g class="fy-day"><circle cx="97" cy="21" r="11" fill="#f2c575"/>' +
  '<path d="M97 3v3m13 2-2 2m7 11h-3M84 8l2 2m24 24-2-2" stroke="#dbab54" stroke-width="2"/>' +
  '<path d="M13 24h33M18 24a6 6 0 0 1 6-7 8 8 0 0 1 15 2 5 5 0 0 1 5 5" fill="var(--fy-belly)"/></g>' +
  '<ellipse cx="62" cy="74" rx="41" ry="5.5" fill="var(--fy-wave)" opacity=".38"/>' +
  '<g stroke="var(--fy-lineart)" stroke-width="2"><path d="M44 31q6-18 23-9l6 8M35 49Q18 32 9 42l7 11-5 10q13 6 24-7" fill="var(--fy-fin)"/>' +
  '<path d="M28 52c12-27 48-38 65-15 13 17 4 33-21 34-20 1-34-7-44-19Z" fill="var(--fy-fish)"/></g>' +
  '<path d="M38 59c17 0 32 8 60-5-1 10-10 15-26 16-12 1-26-4-34-11Z" fill="var(--fy-belly)"/>' +
  '<path d="M51 41q-13 10-4 17 8 3 12-9" fill="var(--fy-fin)" stroke="var(--fy-lineart)" stroke-width="1.7"/>' +
  '<path d="M55 30q9-4 17-3" stroke="var(--fy-belly)" stroke-width="3.5" opacity=".8"/>' +
  '<ellipse cx="65" cy="52" rx="5" ry="2.8" fill="#ecacac"/><ellipse cx="90" cy="50" rx="4" ry="2.5" fill="#ecacac"/>' +
  '<g class="fy-night" stroke="var(--fy-inkeye)" stroke-width="2"><path d="M65 44q4 5 8 0m9-1q4 5 8 0"/></g>' +
  '<g class="fy-day" fill="var(--fy-inkeye)"><ellipse cx="69" cy="44" rx="2.2" ry="3.2"/><ellipse cx="86" cy="43" rx="2.2" ry="3.2"/></g>' +
  '<path d="M75 51q3 3 6-.5" stroke="var(--fy-inkeye)" stroke-width="1.6"/>' +
  '<g stroke="var(--fy-lineart)" stroke-width="1.4"><circle cx="106" cy="52" r="3"/><circle cx="113" cy="44" r="1.8"/></g>' +
  '<path d="M19 73h9m62-1h17M45 80h29" stroke="var(--fy-lineart)" stroke-width="1.6" opacity=".56"/></svg>'

const icons = {
  plan:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>',
  meal:'<path d="M3 11h18c-.7 5-4 8-9 8s-8.3-3-9-8ZM9 21h6M8 8c2-2-2-3 0-5m4 5c2-2-2-3 0-5m4 5c2-2-2-3 0-5"/>',
  town:'<path d="M3 19V9l5-4 5 4v10M2 19h20m-9-7 4-3 4 3v7M7 19v-5h2v5m7-4h2M8 5V2h5"/>',
  memory:'<path d="M12 6c-3-2-6-2-10-1v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1Zm0 0v14M5 9h4m-4 4h4m6-4h4"/>',
}
function icon(key) {
  return '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[key]+'</svg>'
}


const initial = {
  state:'unknown', mode:'unknown', memoryTone:'normal',
  headline:'正在读取今日状态', planLabel:'今日安排',
}
const escapeText = text => String(text ?? '').replace(/[&<>"']/g,c=>({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
})[c])

// The two dashboards share the layout and state logic. Only the live dashboard has a home tab.
export function todaySection(variant = 'public', view = initial) {
  const live = variant === 'live'
  const data = view || { ...initial, headline:'今日状态暂不可用' }
  const field = (key,tag='span') => '<'+tag+' data-fy="'+key+'">'+escapeText(data[key])+'</'+tag+'>'
  const stat = (id,title) => '<div class="fy-item fy-'+id+'"><dt>'+icon(id)+title+'</dt><dd>'+
    field(id,'strong')+field(id+'Detail','small')+'</dd></div>'
  const attrs = 'data-fyready="'+(view===initial?'loading':view?'yes':'no')+
    '" data-fystate="'+escapeText(data.state)+'" data-fymode="'+escapeText(data.mode)+
    '" data-fytone="'+escapeText(data.memoryTone)+'"'
  const home = live ? '<button id="panel-enter-home" type="button" class="fy-home" aria-label="走进她的家">'+
    '<span class="fy-long">走进她的家</span><span class="fy-short">去小家</span>'+
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 13 10-10M4 3h9v9"/></svg></button>' : ''
  return '<div class="fy-fit"><div id="fy-today" class="fy-today '+(live?'fy-live':'fy-public')+'" role="region" aria-label="今日状态" '+attrs+'>'+
    '<div class="fy-top">'+fish+'<div class="fy-copy">'+
    '<div class="fy-meta"><strong>今日状态</strong>'+field('date')+field('clock')+'</div>'+
    '<div class="fy-head">'+field('headline','h2')+field('contact')+field('phase')+'</div>'+
    field('metrics','p')+'</div>'+home+'</div>'+
    '<dl class="fy-stats">'+stat('plan',field('planLabel'))+stat('meal','上一餐')+
    stat('town','小镇待补看')+stat('memory','记忆整理')+'</dl></div></div>'
}

// Only text nodes and fixed presentation attributes change. The home button keeps its original handler.
export const todayClient = [
  'function paintFishToday(view){',
  '  var root=document.getElementById("fy-today");if(!root)return;',
  '  var v=view||{headline:"今日状态暂不可用"};',
  '  root.dataset.fyready=view?"yes":"no";',
  '  root.dataset.fystate=v.state||"unknown";',
  '  root.dataset.fymode=v.mode||"unknown";',
  '  root.dataset.fytone=v.memoryTone||"normal";',
  '  root.querySelectorAll("[data-fy]").forEach(function(el){',
  '    var value=v[el.dataset.fy]||"";',
  '    if(el.textContent!==value)el.textContent=value;',
  '  });',
  '}',
].join('\n')


export const todayStyles = `
.fy-fit{min-width:0;container:fy-panel / inline-size}
.fy-today{
  --fy-bg:#edf3ff;--fy-rule:#d3e0f4;--fy-text:#203d6b;--fy-muted:#526a8b;--fy-main:#345ca4;
  --fy-action:#365fb1;--fy-badge:#dae6fc;--fy-ok:#226859;--fy-ok-bg:#d8f0e8;
  --fy-caution:#925016;--fy-error:#aa334d;--fy-fish:#92c9ee;--fy-fin:#69b3e6;
  --fy-wave:#a9cbe8;--fy-belly:#fbfdff;--fy-inkeye:#234567;--fy-lineart:#497aa7;
  background:var(--fy-bg);color:var(--fy-text);border:1px solid var(--fy-rule);
  border-radius:16px;padding:18px 24px 20px;margin:0 0 22px;min-width:0;
  font-size:13px;line-height:1.45;font-variant-numeric:tabular-nums;overflow-wrap:anywhere
}
.fy-today.fy-public{
  --fy-bg:#fff;--fy-rule:#d8e4eb;--fy-text:#38272d;--fy-muted:#586f80;--fy-main:#8c2f39;
  --fy-badge:#f7e9eb;--fy-wave:#b2d9ed;--fy-fish:#a6d4ed;--fy-fin:#7bbbdc;--fy-lineart:#5282a2;
  border-radius:14px;padding:15px 18px 17px;margin-bottom:10px
}
body[data-theme=dark] .fy-today{
  --fy-bg:#23344f;--fy-rule:#3b5070;--fy-text:#edf4ff;--fy-muted:#bbcae1;--fy-main:#b6ceff;
  --fy-action:#456eb7;--fy-badge:#354d73;--fy-ok:#9be1ce;--fy-ok-bg:#204e4b;
  --fy-caution:#ffd387;--fy-error:#ffadb8;--fy-lineart:#86b5e4;--fy-wave:#6281ab
}
.fy-today .fy-top{display:grid;align-items:center;grid-template-columns:auto minmax(0,1fr) auto;gap:18px}
.fy-today .fy-scene{display:block;width:108px;height:auto;flex:none}
.fy-today[data-fystate=sleep] .fy-day,.fy-today:not([data-fystate=sleep]) .fy-night{display:none}
.fy-today .fy-meta,.fy-today .fy-head,.fy-today dt{display:flex;align-items:center;flex-wrap:wrap}
.fy-today .fy-meta{font-size:11px;line-height:1.5;gap:0 12px;color:var(--fy-muted)}
.fy-meta strong{font-weight:650;color:var(--fy-main);letter-spacing:.065em}
.fy-today .fy-head{gap:5px 10px;margin:5px 0 4px}
.fy-today .fy-head h2{margin:0;font-size:22px;line-height:1.25;font-weight:650;letter-spacing:.01em;color:var(--fy-text)}
.fy-today [data-fy=contact]{display:inline-flex;align-items:center;gap:6px;color:var(--fy-main);background:var(--fy-badge);padding:4px 9px;border-radius:7px;font-size:11px;line-height:1.25;white-space:nowrap}
.fy-today [data-fy=contact]::before{content:"";width:6px;height:6px;background:currentColor;border-radius:50%}
.fy-today[data-fymode=active] [data-fy=contact]{color:var(--fy-ok);background:var(--fy-ok-bg)}
.fy-today [data-fy=phase],.fy-today [data-fy=metrics]{font-size:12px;color:var(--fy-muted)}
.fy-today [data-fy=metrics]{margin:0;white-space:pre-wrap;line-height:1.5}
.fy-today .fy-home{display:inline-flex;gap:9px;align-items:center;justify-content:center;min-height:44px;padding:10px 16px;background:var(--fy-action);color:#fff;cursor:pointer;font-size:13px;font-weight:600;border-radius:10px;border:0}
.fy-today .fy-home:hover{filter:brightness(1.08)}
.fy-today .fy-short{display:none}
.fy-today .fy-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) minmax(0,1.25fr);margin:16px 0 0;padding-top:15px;border-top:1px solid var(--fy-rule)}
.fy-today .fy-item{min-width:0;padding:0 clamp(10px,1.6vw,28px);border-left:1px solid var(--fy-rule)}
.fy-today .fy-item:first-child{padding-left:0;border:0}
.fy-today .fy-item:last-child{padding-right:0}
.fy-today dt,.fy-today dd{margin:0;padding:0}
.fy-today dt{font-size:12px;gap:6px;color:var(--fy-muted)}
.fy-today dt svg{color:var(--fy-main)}
.fy-today dd strong,.fy-today dd small{display:block}
.fy-today dd strong{font-size:16px;line-height:1.4;font-weight:650;margin-top:4px;color:var(--fy-text)}
.fy-today dd small{font-size:11px;line-height:1.45;margin-top:3px;color:var(--fy-muted)}
.fy-today[data-fytone=attention] .fy-memory strong{color:var(--fy-error)}
.fy-today[data-fytone=waiting] .fy-memory strong{color:var(--fy-caution)}
.fy-today[data-fytone=done] .fy-memory strong{color:var(--fy-ok)}
.fy-today [data-fy]:empty,.fy-today:not([data-fyready=yes]) .fy-stats{display:none}
.fy-today:not([data-fyready=yes]) .fy-scene{width:70px}
.fy-today:not([data-fyready=yes]) .fy-head h2{font-size:16px}
@container fy-panel (max-width:725px){
  .fy-today,.fy-today.fy-public{padding:16px 18px}
  .fy-today .fy-top{gap:12px}
  .fy-today .fy-scene{width:86px}
  .fy-today .fy-stats{grid-template-columns:repeat(2,minmax(0,1fr));row-gap:16px}
  .fy-today .fy-item:nth-child(odd){border-left:none;padding:0 12px 0 0}
  .fy-today .fy-item:nth-child(even){padding:0 0 0 15px}
}
@container fy-panel (max-width:530px){
  .fy-today,.fy-today.fy-public{padding:12px 14px 14px;border-radius:13px;margin-bottom:14px}
  .fy-today .fy-top{grid-template-columns:60px minmax(0,1fr) auto;gap:0 8px}
  .fy-today .fy-copy{display:contents}
  .fy-today .fy-top .fy-scene{grid-column:1;grid-row:1/4;width:64px}
  .fy-today .fy-meta{grid-column:2;grid-row:1;gap:0 7px;font-size:10px;min-height:26px}
  .fy-today .fy-head{grid-column:2/-1;grid-row:2;margin:2px 0 4px;gap:5px 7px}
  .fy-today .fy-head h2{font-size:18px}
  .fy-today [data-fy=metrics]{grid-column:2/-1;grid-row:3;font-size:11px;white-space:normal}
  .fy-today [data-fy=phase],.fy-today [data-fy=clock],.fy-today .fy-long{display:none}
  .fy-today .fy-short{display:inline}
  .fy-today [data-fy=contact]{font-size:10px;padding:4px 7px}
  .fy-today .fy-home{grid-column:3;grid-row:1;background:transparent;color:var(--fy-main);font-size:12px;padding:0 2px;min-height:40px;margin:-6px 0;gap:3px}
  .fy-today .fy-stats{margin-top:12px;padding-top:12px;row-gap:12px}
  .fy-today dt{font-size:11px}
  .fy-today dd strong{font-size:15px;margin-top:2px}
  .fy-today dd small{margin-top:1px}
}
@container fy-panel (max-width:311px){
  .fy-today .fy-top{grid-template-columns:45px minmax(0,1fr) auto;column-gap:6px}
  .fy-today .fy-top .fy-scene{width:48px}
  .fy-today [data-fy=date]{display:none}
}
@supports not (container-type:inline-size){
  @media(max-width:970px){
    .fy-today .fy-stats{grid-template-columns:repeat(2,minmax(0,1fr));row-gap:12px}
    .fy-today .fy-item:nth-child(odd){border-left:none;padding-left:0}
  }
  @media(max-width:560px){
    .fy-today,.fy-today.fy-public{padding:12px}
    .fy-today .fy-top{grid-template-columns:1fr auto;gap:5px}
    .fy-today .fy-scene,.fy-today .fy-long,.fy-today [data-fy=clock],.fy-today [data-fy=phase]{display:none}
    .fy-today .fy-head h2{font-size:16px}
    .fy-today .fy-short{display:inline}
    .fy-today .fy-home{font-size:11px;padding:8px}
  }
}
`
