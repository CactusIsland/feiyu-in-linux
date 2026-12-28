// All bounds are millisecond instants. Calendar dates are interpreted in Asia/Shanghai.
const OFFSET = 8 * 3600_000
const DAY = 86_400_000
const dateAt = (year, month, day) => Date.UTC(year, month, day) - OFFSET
export const localStamp = ms => Number.isFinite(ms) && ms > 0 && ms < 8.64e15 - OFFSET
  ? new Date(ms + OFFSET).toISOString().slice(0,16).replace('T',' ') : ''
const num = s => {
  if (/^\d+$/.test(s)) return Number(s)
  const digit = t => '零一二三四五六七八九'.indexOf(t.replace('两','二'))
  if (s.length===1 && s!=='十') return digit(s)
  const [left,right] = s.split('十')
  return (left ? digit(left) : 1)*10 + (right ? digit(right) : 0)
}
const parts = {
  凌晨:[0,6], 早上:[5,10], 上午:[6,12], 中午:[11,14], 下午:[12,18],
  傍晚:[17,20], 晚上:[18,24], 夜里:[18,24], 深夜:[22,24],
}
const quantity = /(?:\d{1,4}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])/.source
const periods = new RegExp([
  /(?:20\d{2}年)?\d{1,2}月\d{1,2}[日号]?/.source,
  /20\d{2}[-/]\d{1,2}[-/]\d{1,2}/.source,
  /(?:20\d{2}年)?\d{1,2}月|20\d{2}年|去年|今年|前年/.source,
  /大前天|前天|昨天|昨日|昨晚|今早|今天|今日|今晚/.source,
  /(?:上上|上|本|这)个?(?:周|星期|礼拜)(?:[一二三四五六日天末])?|(?:上上|上|本|这)个?月/.source,
  quantity+'\\s*天前',
  '(?:最近|过去|近|前|这)\\s*'+quantity+'\\s*(?:天|周|小时)',
].join('|'),'gu')
const partPattern = /^(?:的)?(凌晨|早上|上午|中午|下午|傍晚|晚上|夜里|深夜)/
const fullDay = ms => [ms,ms+DAY]
const days = {今天:0,今日:0,今早:0,今晚:0,昨天:1,昨日:1,昨晚:1,前天:2,大前天:3}
const recent = /^(?:最近|过去|近|前|这)(.+?)(小时|天|周)$/
const explicitDate = /^(?:(20\d{2})[年/-])?(\d{1,2})[月/-](\d{1,2})[日号]?$/
function boundsOf(label, now) {
  const today=Math.floor((now + OFFSET)/DAY)*DAY-OFFSET
  const d=new Date(today+OFFSET)
  if (Object.hasOwn(days,label)) return fullDay(today-days[label]*DAY)
  if (label.endsWith('天前')) {
    const n=num(label.slice(0,-2))
    return n>=1 && n<=3650 ? fullDay(today-n*DAY) : null
  }
  if (label.endsWith('年')) {
    const year=Number(label.slice(0,-1)) || d.getUTCFullYear()-({今年:0,去年:1,前年:2})[label]
    return [dateAt(year,0,1),dateAt(year+1,0,1)]
  }
  const namedMonth=label.match(/^(?:(20\d{2})年)?(\d{1,2})月$/)
  if (namedMonth) {
    const month=Number(namedMonth[2])-1
    if (month<0 || month>11) return null
    const year=Number(namedMonth[1]) || d.getUTCFullYear()-Number(month>d.getUTCMonth())
    return [dateAt(year,month,1),dateAt(year,month+1,1)]
  }
  let match=label.match(recent)
  if (match) {
    const n=num(match[1])
    if (!(n>=1 && n<=365)) return null
    if (match[2]==='小时') return [now-n*3600_000,now+1]
    const length=n*(match[2]==='周'?7:1)
    return label.startsWith('前')?[today-length*DAY,today]:[today-(length-1)*DAY,now+1]
  }
  match=label.match(explicitDate)
  if (match) {
    let year=Number(match[1]) || d.getUTCFullYear()
    const month=Number(match[2])-1, day=Number(match[3])
    if (!match[1] && dateAt(year,month,day)>today) year--
    const t=dateAt(year,month,day)
    const check=new Date(t+OFFSET)
    if (check.getUTCMonth()!==month || check.getUTCDate()!==day) return null
    return fullDay(t)
  }
  const back=label.startsWith('上上')?2:label.startsWith('上')?1:0
  if (label.endsWith('月')) {
    const month=d.getUTCMonth()-back
    return [dateAt(d.getUTCFullYear(),month,1),dateAt(d.getUTCFullYear(),month+1,1)]
  }
  const monday=today-((d.getUTCDay()+6)%7+back*7)*DAY
  if (label.endsWith('末')) return [monday+5*DAY,monday+7*DAY]
  const weekday='一二三四五六日'.indexOf(label.slice(-1).replace('天','日'))
  return weekday<0 ? [monday,monday+7*DAY] : fullDay(monday+weekday*DAY)
}
export function planRecall(query,now=Date.now()) {
  const today=new Date(now+OFFSET)
  const q=String(query||'').normalize('NFKC').trim().slice(0,500)
    .replace(/(去年|今年|前年)(?=\d{1,2}月)/g,(_,year)=>String(today.getUTCFullYear()-({今年:0,去年:1,前年:2})[year])+'年')
    .replace(/(上上|上|这|本)个?月(?=\d{1,2}[号日])/g,(_,when)=>{
      const d=new Date(Date.UTC(today.getUTCFullYear(),today.getUTCMonth()-(when==='上上'?2:when==='上'?1:0),1))
      return d.getUTCFullYear()+'年'+(d.getUTCMonth()+1)+'月'
    })
    .replace(/(\d+)月份/g,'$1月')
  // Preserve string offsets but never interpret a book/film title as a calendar hint.
  const scan=q.replace(/《[^《》]*》/gu,s=>' '.repeat(s.length))
  if (/(?:前几天|最近几天|几天前|前些天)/.test(scan)) return {error:'你说的是哪几天？给个大概日期就好。'}
  const hits=[...scan.matchAll(periods)]
  if (!hits.length) return {topic:q}
  if (hits.length>1) return {error:'一次请指定一个时间范围，这样不会把两段经历混在一起。'}
  const hit=hits[0], term=hit[0].replace(/\s+/g,'')
  const bounds=boundsOf(term,now)
  if (!bounds) return {error:'这个日期或范围无效，换个日期再试。'}
  let [from,until]=bounds
  let right=q.slice(hit.index+hit[0].length).trimStart()
  const weekdayRange=right.match(/^(?:到|至|–|-)\s*(?:周|星期|礼拜)?([一二三四五六日天])/u)
  if (weekdayRange && /(?:周|星期|礼拜)[一二三四五六日天]$/.test(term)) {
    const last=boundsOf(term.slice(0,-1)+weekdayRange[1],now)
    if (!last || last[0]<from) return {error:'请确认起止星期，结束不能早于开始。'}
    until=last[1]
    right=right.slice(weekdayRange[0].length).trimStart()
  } else if (/^(?:到|至|–|-)\s*(?:周|星期|礼拜|\d{1,2}[号日月])/.test(right)) {
    return {error:'请确认要查找的日期范围。'}
  }
  const part=right.match(partPattern)
  const slot=part?.[1] || ({昨晚:'晚上',今早:'早上',今晚:'晚上'})[term]
  if (slot) {
    if (until-from!==DAY) return {error:'请给一个具体日期再指定早晚。'}
    const [a,b]=parts[slot]
    until=from+b*3600_000
    from+=a*3600_000
  }
  until=Math.min(until,now+1)
  if (until<=from) return {error:'这个时段还没到，不能拿过去的记录来补。'}
  const topic=(q.slice(0,hit.index)+' '+right.slice(part?.[0].length||0))
    .replace(/(?:(?:我们|咱俩|我俩|你和我|我和你|咱们|我|你)\s*)?(?:聊过|聊了|说起|说的|说过|提到过?|提过)(?:的|什么|啥|哪些事)?/gu,' ')
    .replace(/(?:你?还?记不记得|你?还记得|记得吗|回忆一下|帮我找一下)/gu,' ')
    .replace(/^[的，。？\s]+/gu,'').trim()
  const dateClause=term+(weekdayRange?.[0]||'')+(part?.[0]||'')
  return {from,until,dateClause,label:localStamp(from).slice(0,10)+(slot?' '+slot:'')+
      (until-from>DAY?' 至 '+localStamp(until-1).slice(0,10):''), topic}
}
