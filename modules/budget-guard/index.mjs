// 请求前预算 —— 用户模块（Aurabot 扩展接口 v1）
//
// 会话历史的大头靠 session-budget 轮转；这里管“每轮额外塞进去的记忆块”：
// 记忆、线索召回、连续性纸条、跨聊天摘要加起来太长时，按优先级丢掉最低的几块。
// v1.0.1：同步识别 memory-scope 包装的「【本聊天范围内的记忆…】」记忆块。

const SHARED = ['【最近别处聊到的】']
const CONTINUITY = ['（刚才你给自己留的纸条', '（几天前你给自己留的纸条']
const CUE = ['（对方提到了过去的事', '（对方说的旧事有几种可能']
const MEMORY = ['（你记得这些事', '【本聊天范围内的记忆']
const FACTS = ['【核心事实档案', '【你自己的公开设定']

const starts = (text, arr) => arr.some((p) => String(text || '').startsWith(p))
const normSeg = (s) => String(s || '').replace(/^\[[^\]]+\]\s*/g, '').replace(/[\s，。！？、,.!?;；:："'“”（）()\[\]]/g, '')

function dedupeBlocks(content) {
  const seen = []
  const priorityOrder = ['facts', 'continuity', 'memory', 'cue']
  const byKind = (item) => {
    const t = String(item?.text || '')
    if (starts(t, FACTS)) return 'facts'
    if (starts(t, CONTINUITY)) return 'continuity'
    if (starts(t, MEMORY)) return 'memory'
    if (starts(t, CUE)) return 'cue'
    return ''
  }
  const hasSimilar = (norm) => norm.length >= 10 && seen.some((s) => s === norm || s.includes(norm) || norm.includes(s))
  const addSeen = (text) => {
    for (const part of String(text || '').split(/[；;\n]+/)) {
      const n = normSeg(part)
      if (n.length >= 10) seen.push(n)
    }
  }
  for (const kind of priorityOrder) {
    if (kind === 'facts' || kind === 'continuity') {
      for (const item of content) if (item?.type === 'text' && byKind(item) === kind) addSeen(item.text)
    }
  }
  if (!seen.length) return content
  return content.map((item) => {
    if (!item || item.type !== 'text') return item
    const k = byKind(item)
    if (k !== 'cue' && k !== 'memory') return item
    const raw = String(item.text || '')
    const m = raw.match(/^(（[^：:]+[：:]|【本聊天范围内的记忆[^】]*】\n（[^：:]+[：:])([\s\S]*?)(\）(?:\n【结束】)?)$/)
    if (!m) return item
    const parts = m[2].split('；').map((p) => p.trim()).filter(Boolean)
    const kept = []
    for (const p of parts) {
      const n = normSeg(p)
      if (hasSimilar(n)) continue
      if (n.length >= 10) seen.push(n)
      kept.push(p)
    }
    if (kept.length === parts.length) return item
    if (!kept.length) return null
    return { ...item, text: `${m[1]}${kept.join('；')}${m[3]}` }
  }).filter(Boolean)
}

/** @type {import('../aurabot').AurabotModule} */
export default {
  id: 'budget-guard',
  name: '请求前预算',
  version: '1.2.0',
  api: 1,
  description: '协调每轮 prompt 注入与 context 摘要字符预算，分通道预算 + 跨块去重避免上下文虚胖',

  defaults: {
    enabled: true,
    maxInjectedChars: 1200,
    dropMemory: false,
  },

  settings: [
    { key: 'enabled', label: '开启请求前预算', type: 'switch' },
    { key: 'maxInjectedChars', label: '额外注入最多多少字', type: 'number', min: 400, max: 4000, step: 100 },
    { key: 'dropMemory', label: '实在超了就丢内置记忆块', type: 'switch', hint: '默认不丢；先丢跨聊天摘要、连续性、线索召回' },
  ],

  setup(api) {
    const lastLog = new Map()
    const stats = { trimmedCount: 0, savedChars: 0, contextCapped: 0 }

    const kindOf = (item) => {
      if (!item || item.type !== 'text') return ''
      const text = String(item.text || '')
      if (starts(text, SHARED)) return 'shared'
      if (starts(text, CONTINUITY)) return 'continuity'
      if (starts(text, CUE)) return 'cue'
      if (starts(text, MEMORY)) return 'memory'
      return ''
    }

    const totalChars = (content) => content.reduce((n, item) => n + (item && item.type === 'text' ? String(item.text || '').length : 0), 0)

    function contextCap(kind, fallbackMax = 400) {
      if (!api.settings().enabled) return fallbackMax
      const max = Math.max(400, Number(api.settings().maxInjectedChars) || 1200)
      const channelCaps = {
        facts: Math.min(fallbackMax, 120),
        episodic: Math.min(fallbackMax, 220),
        continuity: Math.min(fallbackMax, 320),
        shared: Math.min(fallbackMax, Math.max(160, Math.floor(max * 0.35))),
      }
      const cap = channelCaps[kind] ?? fallbackMax
      if (cap < fallbackMax) stats.contextCapped += 1
      return cap
    }

    api.on('prompt', (content, info) => {
      try {
        if (!api.settings().enabled || !Array.isArray(content)) return content
        content = dedupeBlocks(content)
        const max = Math.max(400, Number(api.settings().maxInjectedChars) || 1200)
        if (totalChars(content) <= max) return content

        const order = api.settings().dropMemory ? ['shared', 'cue', 'continuity', 'memory'] : ['shared', 'cue', 'continuity']
        for (const kind of order) {
          const before = totalChars(content)
          const filtered = content.filter((item) => kindOf(item) !== kind)
          if (filtered.length !== content.length) {
            const after = totalChars(filtered)
            stats.trimmedCount += 1
            stats.savedChars += Math.max(0, before - after)
            const chatId = String((info && info.chat && info.chat.chatId) || '')
            const now = Date.now()
            const last = Number(lastLog.get(chatId)) || 0
            if (now - last > 10 * 60_000) {
              lastLog.set(chatId, now)
              api.log.info(`请求前预算：${chatId || '这个聊天'} 超过 ${max} 字，丢掉 ${kind} 块（${before} → ${after}）`)
            }
            content = filtered
          }
          if (totalChars(content) <= max) break
        }
        return content
      } catch (error) {
        api.log.warn('请求前预算失败：' + error.message)
        return content
      }
    })

    api.route('/stats', async () => ({ ok: true, settings: api.settings(), ...stats }))

    api.log.info('请求前预算 v1.2.0 已挂上（分通道预算 + 跨块去重 + 优先保事实与连续性纸条）')
    return { kindOf, totalChars, contextCap, dedupeBlocks, stats }
  },
}
