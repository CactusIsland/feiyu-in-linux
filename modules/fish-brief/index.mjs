// Owner-initiated, live views only. No JSON mirrors, model calls, timers or sends.
const HOUR=3600_000
const DAY=24*HOUR
const format = ms => new Date(ms+8*HOUR).toISOString().slice(5,16).replace('T',' ')
const midnight = ms => Math.floor((ms+8*HOUR)/DAY)*DAY-8*HOUR
const safe = fn => { try {return fn()} catch {return null} }
const pct = x=>Number.isFinite(x)?Math.round(x)+'/100':'未知'
const help = [
  '想看近况',
  '/小鱼日报   /三餐   /厨房   /口味',
  '/小镇近况 昨天   /补看',
  '想接着聊',
  '/接上，确认后回「继续」',
  '/回想 上周三 电影   /回想 原话 昨晚 旅行',
  '想改正我记错的事',
  '/记忆卡 城市   /更正记忆 城市=苏州',
  '/撤回更正 加上刚才返回的编号',
  '/记忆体检   /身体',
].join('\n')
export default {
  id:'fish-brief', name:'小鱼日报', version:'1.0.0', api:1,
  description:'主人私聊按需查看身体、进食、小镇、近期提醒和记忆进度。没有定时推送。',
  defaults:{enabled:true},
  settings:[{key:'enabled',type:'switch',label:'允许主人私聊查看日报'}],
  setup(api) {
    function compose(now=Date.now()) {
      const from=midnight(now)
      const time=at => at>=from && at<from+DAY ? format(at).slice(-5) : format(at)
      const life=safe(()=>api.use('life-state'))
      const body=safe(()=>life.state())
      const phase=safe(()=>api.core.dayPlan(now,body.asleep))
      const mood=safe(()=>api.use('mood').state())
      const lines=['小鱼日报 · '+format(now)+' 北京时间']
      if (body) {
        const wake=body.asleep && safe(()=>life.nextWakeAt(now))
        lines.push((phase?.label||(body.asleep?'睡眠中':'醒着'))+(wake?'，预计 '+time(wake)+' 醒来':''))
        lines.push('精力 '+pct(body.energy)+' · 饥饿 '+pct(body.hunger)+(mood?.label?' · '+mood.label:''))
      }
      const journal=safe(()=>life.mealHistory())
      if (Array.isArray(journal?.entries)) {
        const today=journal.entries.filter(x=>x.at>=from && x.at<=now)
        lines.push('今日进食记录 '+today.length+' 次'+(today.length?'，最近 '+time(Math.max(...today.map(x=>x.at))):journal.since>from?'（从 '+time(journal.since)+' 开始记录）':''))
      }
      const town=safe(()=>api.use('town-notify').summary(now))
      if (town) lines.push('小镇待补看 '+town.pending+' 条'+(town.lastEventAt?'，最新动态 '+time(town.lastEventAt):''))
      const reminders=safe(()=>api.use('reminders').listReminders(false))
      if (Array.isArray(reminders)) {
        const target='private:'+api.config().ownerQQ
        const due=reminders.filter(x=>x.status==='pending' && x.chatId===target && x.dueAt>=now && x.dueAt<now+DAY).sort((a,b)=>a.dueAt-b.dueAt)
        lines.push('未来 24 小时提醒 '+due.length+' 项'+(due.length?'，下一项 '+time(due[0].dueAt):''))
      }
      const memory=api.config().memory?.enabled!==false && safe(()=>api.use('memory').lastConsolidate())
      if (memory?.at) {
        const pending=Number(memory.pendingDays||0)+Number(memory.pendingProfiles||0)
        lines.push('记忆整理 '+time(memory.at)+(pending?'，下轮还有待处理项':'，新增或更新 '+(Number(memory.added)||0)+' 条'))
      }
      if (lines.length===1) lines.push('暂时读不到近况，稍后再看。')
      return lines.join('\n')
    }
    const privateOnly = action => (_arg,msg)=>{
      const owner=String(api.config().ownerQQ||'')
      if (!owner || msg?.kind!=='private' || String(msg.userId||'')!==owner || msg.chatId!=='private:'+owner) return '请在主人私聊使用。'
      return api.settings().enabled===false?'日报功能已关闭。':action()
    }
    api.command({name:'小鱼日报',desc:'查看小家、小镇、进食和提醒概览',run:privateOnly(()=>compose())})
    api.command({name:'鱼助手',desc:'常用的小鱼命令和示例',run:privateOnly(()=>help)})
    return {compose}
  },
}
