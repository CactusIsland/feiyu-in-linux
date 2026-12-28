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
  '/小睡 20分钟   /起床',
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
  id:'fish-brief', name:'小鱼日报', version:'1.1.1', api:1,
  description:'主人私聊按需查看身体、进食、小镇、近期提醒和记忆进度。没有定时推送。',
  defaults:{enabled:true},
  settings:[{key:'enabled',type:'switch',label:'允许主人私聊查看日报'}],
  setup(api) {
    const number = n=>Number.isFinite(n) ? Math.round(n) : null
    const numeric = (obj,keys)=>obj ? Object.fromEntries(keys.split(' ').map(k=>[k,number(obj[k])])) : null
    function snapshot(now=Date.now()) {
      const cfg=api.config()
      if (api.settings().enabled===false) return null
      const life=safe(()=>api.use('life-state'))
      const body=safe(()=>life.state())
      const asleep=typeof body?.asleep==='boolean' ? body.asleep : null
      const phase=safe(()=>api.core.dayPlan(now,asleep))
      const localQuiet=safe(()=>api.core.hub.isProactiveQuiet(now))
      const times=cfg.ext?.['life-state']
      const mood=safe(()=>api.use('mood').state())
      const journal=safe(()=>life.mealHistory())
      const meals=Array.isArray(journal?.entries) ? journal.entries.filter(x=>x.at>=midnight(now)&&x.at<=now) : null
      const town=safe(()=>api.use('town-notify').summary(now))
      const reminders=safe(()=>api.use('reminders').listReminders(false))
      const target='private:'+cfg.ownerQQ
      const due=Array.isArray(reminders) ? reminders.filter(x=>x.status==='pending' && x.chatId===target && x.dueAt>=now && x.dueAt<now+DAY).sort((a,b)=>a.dueAt-b.dueAt) : null
      const memory=cfg.memory?.enabled!==false && safe(()=>api.use('memory').lastConsolidate())
      const next=safe(()=>api.use('purpose').status().nextFireAt)
      return {
        at:now, operation:cfg.enabled===false ? 'disabled' : cfg.dryRun ? 'trial' : 'running',
        phase:phase?.label ?? null, asleep, quiet:asleep===true ? true : (localQuiet ?? null),
        sleepStart:times?.sleepStart ?? '23:30', sleepEnd:times?.sleepEnd ?? '09:00',
        nextWakeAt:asleep===true ? number(safe(()=>life.nextWakeAt(now))) : (asleep===false ? 0 : null),
        energy:number(body?.energy), hunger:number(body?.hunger),
        mood:number(mood?.value), moodLabel:mood?.label ?? null, lastMeal:number(body?.lastMeal),
        mealsToday:meals?.length ?? null, lastMealToday:meals?.length ? number(Math.max(...meals.map(x=>x.at))) : null,
        journalSince:number(journal?.since), reminders24h:due?.length ?? null, nextReminderAt:due ? number(due[0]?.dueAt||0) : null,
        town:numeric(town,'pending held sent lastEventAt lastAckAt'),
        memory:numeric(memory,'at added profiles pendingChats pendingDays pendingProfiles heldChats unreadable'),
        nextProactiveAt:number(next)
      }
    }
    function compose(now=Date.now()) {
      const s=snapshot(now)
      if (!s) return '日报功能已关闭。'
      const from=midnight(now)
      const time=at=>at>=from && at<from+DAY ? format(at).slice(-5) : format(at)
      const lines=['小鱼日报 · '+format(now)+' 北京时间']
      if (s.asleep!==null) {
        lines.push((s.phase||(s.asleep?'睡眠中':'醒着'))+(s.nextWakeAt?'，预计 '+time(s.nextWakeAt)+' 醒来':''))
        lines.push('精力 '+pct(s.energy)+' · 饥饿 '+pct(s.hunger)+(s.moodLabel?' · '+s.moodLabel:''))
      }
      if (s.mealsToday!==null) lines.push('今日进食记录 '+s.mealsToday+' 次'+(s.lastMealToday?'，最近 '+time(s.lastMealToday):s.journalSince>from?'（从 '+time(s.journalSince)+' 开始记录）':''))
      if (s.town?.pending!=null) lines.push('小镇待补看 '+s.town.pending+' 条'+(s.town.lastEventAt?'，最新动态 '+time(s.town.lastEventAt):''))
      if (s.reminders24h!=null) lines.push('未来 24 小时提醒 '+s.reminders24h+' 项'+(s.nextReminderAt?'，下一项 '+time(s.nextReminderAt):''))
      if (s.memory?.at) {
        const pending=Number(s.memory.pendingDays||0)+Number(s.memory.pendingProfiles||0)
        lines.push('记忆整理 '+time(s.memory.at)+(pending?'，下轮还有待处理项':'，新增或更新 '+(s.memory.added||0)+' 条'))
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
    return {compose,snapshot}
  },
}
