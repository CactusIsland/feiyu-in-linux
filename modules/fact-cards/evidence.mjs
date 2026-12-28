import {createHash} from 'node:crypto'

// A stable record id alone is not a version. Ignore counters and timestamps of incidental reads.
export const sourceTime = m => Number(m?.eventAt || m?.at || m?.updatedAt) || 0
export function revision(m) {
  const fields=[m.text,m.chatId,m.scope,m.about,m.aboutName,m.type,m.source,sourceTime(m),m.invalidAt || 0]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0,32)
}

export function sources(raw) {
  const list=Array.isArray(raw)?raw:raw?.items
  if (!Array.isArray(list)) return null
  const invalid=new Set((raw.retiredIds||[]).map(String))
  const live=new Map()
  for (const item of list) {
    if (!item?.id) continue
    const id=String(item.id)
    if (item.invalidAt) invalid.add(id)
    else live.set(id,item)
  }
  return {invalid,live}
}

// Missing hot evidence may simply have moved to cold storage. Only explicit
// revocation or a changed source version is proof that the previous card is stale.
export function unsupported(card,index,known={}) {
  if (!index || card.confirmed || !card.evidenceIds?.length) return false
  return card.evidenceIds.every(key=>{
    const k=String(key)
    const m=index.live.get(k)
    const v=card.evidenceVersions?.[k] || known[k]
    return index.invalid.has(k) || !!(m && v && revision(m)!==v)
  })
}
export function sameSubject(row) {
  const key=String(row?.entity||'').trim()
  const name=String(row?.entityName||'').trim()
  if (key==='owner') return !name || /^(?:owner|我|主人)$/i.test(name)
  if (key==='self') return !name || /^(?:self|自己|我|大肥鱼)$/i.test(name)
  if (!/^person:[^|:\r\n]{1,32}$/.test(key)) return false
  const subject=key.slice(7).trim()
  return !!subject && (!name || name===subject) &&
    !/^(?:owner|主人|self|我|自己|大肥鱼)$/i.test(subject)
}
// Detect concurrent expiration and edits during extraction. A snapshot is local
// to the running batch and is never written to the memory archive.
export function slotRevisions(cards) {
  const out=new Map()
  for (const c of cards||[]) {
    if (!c || c.validTo) continue
    out.set(c.entity+'\n'+c.slot,JSON.stringify([c.id,c.updatedAt,c.value,c.scope,!!c.confirmed]))
  }
  return out
}
