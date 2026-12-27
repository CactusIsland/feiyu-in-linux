// Chat, owner and intentionally shared events have distinct lifetimes.
// A caller must establish the speaker first; storage/layout is not permission.
export function ownerView(chat,owner) {
  const id=String(owner||'')
  return !!id && chat?.kind==='private' && String(chat.userId||'')===id && chat.chatId==='private:'+id
}
export function visibility(item,owner) {
  const cid=String(item?.chatId||'')
  const scope=String(item?.scope||'')
  const publicOk=!!item && !item.invalidAt && !cid && (scope==='global'||scope==='public') &&
    ['event','import'].includes(item.source) && !item.about && !item.aboutName &&
    !/(?:主人|老爹|QQ号|微信|密码|密钥|验证码|\d{6,})/i.test(item.text||'')
  const local=!!item && !item.invalidAt && /^(?:group|private):[^\s:]+$/.test(cid) &&
    (!scope || scope==='global' || scope===cid) && cid!=='private:'+owner
  return {ownerOnly:!local&&!publicOk, publicOk}
}
export function visibleInChat(item,chat,owner) {
  if (!item||!chat||item.invalidAt||!chat.chatId||!['group','private'].includes(chat.kind))return false
  if (ownerView(chat,owner))return true
  const {ownerOnly,publicOk}=visibility(item,owner)
  return !ownerOnly && (publicOk || item.chatId===chat.chatId)
}
export function stableMemory(item) {
  return !!item && (item.protected===true || item.source==='panel' || item.source==='import')
}
export function pinnedIds(cfg) {
  return new Set(String(cfg?.ext?.['memory-map']?.pinIds||'').split(/[,\s，]+/).filter(Boolean))
}
export function canRevise(item,cid) {
  return !!cid && item?.chatId===cid && !item.invalidAt && !stableMemory(item) &&
    (!item.scope || item.scope!=='owner' || cid.startsWith('private:'))
}
// Numbers, times and negation often carry the entire difference between near-identical statements.
export function qualifiers(text) {
  return (String(text||'').normalize('NFKC').match(/[0-9]+(?:[.:/-][0-9]+)*|[一二两三四五六七八九十百千零]+|不再|不|未|没|否|无|别|禁止|不要|取消|改为|周日|周天|早上|上午|中午|下午|晚上|凌晨|昨天|明天|后天/g)||[]).join('|')
}
