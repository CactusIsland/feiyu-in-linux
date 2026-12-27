// A per-chat cursor is an exclusive offset into one append-only daily JSONL file.
// Never store the message body in the checkpoint. A failed source stays available
// for the next scheduled run even if all other sources for this day succeeded.
import { createHash } from 'node:crypto'
const fingerprint = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex')
export async function collectDays({hub, load, save, progress, storeProgress, today, includeToday, extract, log, maxParts=3}) {
  const counts = {days:0, added:0, insights:0, pendingChats:0, pendingDays:0, heldChats:0, unreadable:0}
  const cursors=progress()
  if (!cursors || Array.isArray(cursors) || typeof cursors!=='object') throw new Error('进度无法读取，保留流水')
  const checkpoint = (day, through, count, prefix) => {
    cursors[day]={ through, count, prefix, checkedAt:Date.now() }
    storeProgress(cursors)
  }
  for (const day of hub.chatLogDays()) {
    if (day>today || day===today && !includeToday) continue
    const prior=load()
    let done=Number(prior.processed?.[day]) || 0
    const saved=cursors[day]
    let through=Object.assign(Object.create(null),saved?.through)
    let all
    try {
      all=hub.chatLogOf(day,{strict:true}).map(x=>({...x}))
      if (!Array.isArray(all) || all.some(r=>!r || typeof r.chatId!=='string' || !r.chatId || typeof r.text!=='string') ||
          all.length<Math.max(done,saved?.count||0)) throw new Error('unreadable or shortened')
    } catch {
      counts.unreadable++
      counts.pendingDays++
      log.warn('有一份聊天流水无法完整读取，保留文件，下次重试')
      continue
    }
    if (saved && saved.prefix !== fingerprint(all.slice(0,saved.count))) {
      // An edited/replaced file is not a plain append. Never trust offsets for another snapshot.
      done=0
      through=Object.create(null)
    }
    const prefix=fingerprint(all)
    const batches=new Map()
    for (let i=done;i<all.length;i++) {
      const row=all[i], id=row.chatId
      if (id.startsWith('system:') || i < (through[id]||0)) continue
      if (!batches.has(id)) batches.set(id,[])
      batches.get(id).push({row,offset:i+1})
    }
    let waiting=0, held=0
    for (const [id, batch] of batches) {
      let cursor=0, small=false
      for (let chunk=0; chunk<maxParts && cursor<batch.length;chunk++) {
        const part=batch.slice(cursor,cursor+80)
        const lines=part.map(x=>x.row)
        const n=lines.filter(l=>l.who!=='bot' && l.text.trim() && !l.text.startsWith('【系统')).length
        const final=cursor+part.length===batch.length
        // A few recent lines are more useful with the next block of the same day.
        if (day===today && final && n>0 && n<3) {
          small=true
          break
        }
        if (n) {
          const r=await extract(id,lines,{ minimum:1, reflectOnSuccess:final, eventAt:Math.max(0,...lines.map(l=>Number(l.t)||0)) })
          if (!r?.ok) break
          counts.added+=Number(r.added)||0
          counts.insights+=Number(r.insights)||0
        }
        through[id]=part.at(-1).offset
        cursor+=part.length
        if (n) checkpoint(day,through,all.length,prefix)
      }
      if (small) held++
      else if (cursor<batch.length) waiting++
    }
    if (waiting || held) {
      checkpoint(day,through,all.length,prefix)
      counts.heldChats+=held
      counts.pendingChats+=waiting
      if (waiting) counts.pendingDays++
      continue
    }
    // No await between the final read and deletion. Preserve any concurrent tail.
    if (day<today) {
      let removed=false
      try {
        const current=hub.chatLogOf(day,{strict:true})
        if (current.length===all.length && current.every((r,i)=>r.t===all[i].t && r.chatId===all[i].chatId &&
          r.text===all[i].text && r.who===all[i].who && r.uid===all[i].uid)) {
          removed=hub.deleteChatLog(day)!==false
        }
      } catch { /* retained for the next run */ }
      if (!removed) {
        checkpoint(day,through,all.length,prefix)
        counts.pendingDays++
        log.warn('聊天流水出现变动或暂时不能清理，保留已完成进度')
        continue
      }
    }
    const state=load()
    state.processed ||= {}
    if (day<today) delete state.processed[day]
    else state.processed[day]=all.length
    save(state)
    if (day<today) delete cursors[day]
    else cursors[day]={through:{},count:all.length,prefix,checkedAt:Date.now()}
    storeProgress(cursors)
    counts.days++
  }
  return counts
}
