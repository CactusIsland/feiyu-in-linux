// The profile is a derived view. Never replace a newer edit with a late model answer.
const brief = {
  paused: '记忆已暂停，已保留原档案',
  changed: '生成期间依据发生变化，已保留原档案',
  empty: '没有生成可用的档案，已保留原档案',
  model: '生成未完成，已保留原档案',
}

export class ProfileRetry extends Error {
  constructor(kind) {
    super(brief[kind])
    this.kind = kind
  }
}

export function profileText(output) {
  const text = typeof output === 'string'
    ? output.trim().replace(/^[「"“『]|[」"”』]$/g, '').trim()
    : ''
  if (!text || /^(?:null|undefined|无|无法判断|暂无|没有足够信息)[。.!！]?$/iu.test(text)
    || /^[\[{]/.test(text) || text.includes('[object Object]') || /\x60{3}/.test(text)
    || !/[\p{L}\p{N}]/u.test(text)) throw new ProfileRetry('empty')
  return text
}

export function profileInput(state, qq) {
  const latest = state.items.filter(m => !m.invalidAt && String(m.about) === qq)
    .map(m => ({ id: m.id, time: m.eventAt || m.at, text: m.text, name: m.aboutName || '' }))
    .sort((a, b) => a.time - b.time)
  return { name: latest.findLast(m => m.name)?.name || '', facts: latest.slice(-40) }
}

const version = (state, qq) => JSON.stringify(state.profiles?.[qq] || null)
export const unchangedProfile = (before, after, qq) => version(before, qq) === version(after, qq)

export function pendingProfiles(state) {
  return Array.isArray(state.pendingProfiles) ? state.pendingProfiles.map(String) : []
}

function candidates(state, startedAt) {
  const count = new Map()
  const touched = new Set()
  for (const m of state.items) {
    if (!m.about) continue
    const id = String(m.about)
    if (!m.invalidAt) count.set(id, (count.get(id) || 0) + 1)
    const last = state.profiles?.[id]?.at || 0
    const change = Math.max(m.at || 0, m.invalidAt || 0)
    if (change > last && (change >= startedAt || (last && m.source === 'auto' && !m.invalidAt))) touched.add(id)
  }
  const missing = [...count.keys()].filter(id => !state.profiles?.[id])
    .sort((a, b) => count.get(b) - count.get(a))
  return [...new Set([...pendingProfiles(state), ...touched, ...missing])].filter(id => count.get(id) >= 3)
}

// Rotate errors behind untouched work. Recheck manual edits even for items outside this round's budget.
export async function refreshProfiles({ load, startedAt, enabled, build, log, budget = 8 }) {
  const before = load()
  const queue = candidates(before, startedAt)
  const waiting = new Map(queue.slice(budget).map(id => [id, 'deferred']))
  let profiles = 0
  for (const id of queue.slice(0, budget)) {
    if (!enabled()) {
      waiting.set(id, 'paused')
      continue
    }
    if (!unchangedProfile(before, load(), id)) continue
    try {
      if (await build(id)) profiles++
    } catch (error) {
      const kind = error instanceof ProfileRetry ? error.kind : 'model'
      waiting.set(id, kind)
    }
  }
  const live = load()
  const retry = []
  const reasons = {}
  const counts = new Map()
  if (waiting.size) for (const m of live.items) {
    const id = String(m.about)
    if (!m.invalidAt && waiting.has(id)) counts.set(id, (counts.get(id) || 0) + 1)
  }
  for (const [id, kind] of waiting) {
    if (!unchangedProfile(before, live, id)) continue
    if (!(counts.get(id) >= 3)) continue
    retry.push(id)
    reasons[kind] = (reasons[kind] || 0) + 1
  }
  // Only fixed categories and counts go into logs. No names, prompts, provider errors or raw output.
  for (const [kind, n] of Object.entries(reasons)) {
    if (kind !== 'deferred' && kind !== 'paused') log.warn('人物小档案待重试 ' + n + ' 份，' + brief[kind])
  }
  return { profiles, retry, reasons }
}
