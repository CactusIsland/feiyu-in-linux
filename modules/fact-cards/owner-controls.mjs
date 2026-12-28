// Only explicit owner commands may create or undo a confirmed fact. No model or network calls.
const stamp=t=>Number.isFinite(t)&&t>0&&t<8.63e15 ? new Date(t+8*3600_000).toISOString().slice(0,16).replace('T',' ') : '时间未知'
const unsafe = s => /(?:\bBearer\s|\bsk-[\w-]{10,}|https?:\/\/\S+[?&](key|auth|token)=|密码|口令|验证码|密钥|\b(?:cookie|token|password|api[_-]?key)\s*[:=]|\[CQ:|<(?:at|voice|img|image|script)\b)/i.test(s)
const excerpt = value => unsafe(String(value)) ? '（敏感内容不回显）' : String(value).replace(/\s+/g,' ').slice(0,100)
const origin = c => c.restoredFrom ? '撤回恢复' : c.confirmed ? '本人手动更正' :
  c.evidenceIds?.length ? '提炼自 '+c.evidenceIds.length+' 条依据' : '已有档案'
const help = '例如 /更正记忆 城市=苏州\n只改你自己的事实卡，不改聊天原文。'
export function installOwnerCommands(api,{load,save,normalizeSlot,validSlots,upsertCard,nextId,refresh,usableCard}) {
  const valid = s=>normalizeSlot(s,{strict:true})
  const guard = (name,desc,run)=>api.command({name,desc,run:(arg,msg)=>{
    const cfg=api.config()
    const id=String(cfg.ownerQQ||'')
    if (!id||msg?.kind!=='private'||String(msg.userId||'')!==id||msg.chatId!=='private:'+id) return '请在主人私聊中使用。'
    if (api.settings().enabled===false || cfg.memory?.enabled===false) return '记忆功能已关闭。'
    if (msg.simulated) return '模拟测试不会读取或修改真实的个人事实卡。'
    try {return run(String(arg||'').trim())}
    catch {return '暂时读不到完整档案，没改动原文件。'}
  }})
  const ownerCards=()=>load().cards.filter(c=>c.entity==='owner').reverse()
  guard('记忆卡','查询当前有效的个人事实和最近来源，如 /记忆卡 城市',arg=>{
    const slot=arg?valid(arg):''
    if (arg&&!slot) return '可查 '+validSlots.join('、')
    const rows=ownerCards().filter(x=>slot ? x.slot===slot && (x.validTo||usableCard(x)) : !x.validTo&&usableCard(x))
    if (!rows.length) return (slot||'个人档案')+'还没有记录。'+help
    const lines=rows.slice(0,slot?4:8).map(c=>
      (c.validTo?'已过期':'当前')+' · '+c.slot+'  '+excerpt(c.value)+'\n'+stamp(c.validFrom)+' · '+origin(c)+
      (c.confirmed&&!c.validTo?' · '+c.id:''))
    if (!slot && rows.length>8) lines.push('还有 '+(rows.length-8)+' 项，可输入 /记忆卡 具体项目')
    return lines.join('\n')
  })
  guard('更正记忆','把指定个人偏好设为当前准确信息，例如 /更正记忆 口味=少糖',arg=>{
    const m=arg.match(/^([^=＝:：\s]{1,20})\s*[=＝:：]\s*(.+)$/u)
    if (!m||!valid(m[1])) return help+'\n可更正 '+validSlots.join('、')
    const value=m[2].trim()
    if (value.length>140||!value) return '内容需要在 1–140 字以内。'
    if (unsafe(value)) return '不要在记忆卡里存放密码、密钥或验证码。'
    const r=upsertCard({entity:'owner',entityName:'主人',slot:valid(m[1]),value,scope:'owner',confirmed:true})
    if (!r.ok) return r.message||'保存失败，未确认更正。'
    return (r.action==='unchanged'?'已经是这条':'已更正')+' · '+r.card.slot+'  '+excerpt(r.card.value)+
      '\n撤销用 /撤回更正 '+r.card.id
  })
  guard('撤回更正','按更正时返回的编号恢复上一个版本',arg=>{
    const state=load()
    const head=state.cards.find(x=>x.entity==='owner'&&x.confirmed&&!x.validTo&&x.id===arg)
    if (!head) return '编号无效或已经过期，请先查看 /记忆卡。'
    const old=state.cards.find(x=>x.id===head.supersedesId&&x.entity==='owner'&&x.slot===head.slot&&x.validTo)
    if (head.supersedesId&&!old) return '找不到可靠的前一版，未覆盖当前记录。'
    if (old && !usableCard(old)) return '上一版的依据已经改变或无法核对，保留当前更正。'
    const now=Date.now()
    head.validTo=now
    head.invalidatedAt=now
    if (old) {
      // Keep the invalidated rows untouched. A restore is itself a new revision.
      state.cards.push({...old,id:nextId(),scope:'owner',validFrom:now,updatedAt:now,recordedAt:now,
        validTo:0,invalidatedAt:0,restoredFrom:old.id,supersedesId:old.supersedesId || '',restoredOver:head.id})
    }
    if (!save(state)) return '未能保存，撤回没有生效。'
    refresh()
    return old?'已恢复 '+old.slot+'  '+excerpt(old.value):'已撤回新增的 '+head.slot+'，原始聊天保留。'
  })
}
