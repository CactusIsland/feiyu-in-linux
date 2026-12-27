// 群聊回复策略：什么时候必回、什么时候插话、什么时候闭嘴。纯函数，便于测试。

export const GROUP_FREQ_LABELS = {
  at_only: '只有@才回复',
  low: '低频率回复',
  high: '高频率回复',
}

export const GROUP_FREQ_MODES = {
  at_only: {
    replyMode: 'at_only',
    interjectChance: 0,
    cooldownSec: 300,
    maxPerHour: 0,
    minRelevance: 0.35,
    burstMax: 4,
    burstWindowSec: 180,
    engagedCooldownSec: 60,
    engagedChance: 0,
  },
  low: {
    replyMode: 'low',
    interjectChance: 0.04,
    cooldownSec: 300,
    maxPerHour: 2,
    minRelevance: 0.35,
    burstMax: 2,
    burstWindowSec: 180,
    engagedCooldownSec: 60,
    engagedChance: 0.2,
  },
  high: {
    replyMode: 'high',
    interjectChance: 0.22,
    cooldownSec: 45,
    maxPerHour: 12,
    minRelevance: 0.2,
    burstMax: 5,
    burstWindowSec: 180,
    engagedCooldownSec: 15,
    engagedChance: 0.65,
  },
}

export const DEFAULT_GROUP_POLICY = {
  wakeWords: ['大肥鱼', '肥鱼'],
  replyMode: 'at_only',
  interjectChance: 0,
  cooldownSec: 300,
  maxPerHour: 0,
  quietHours: [1, 8], // [开始, 结束) 小时，静默时段不插话（必回不受影响）
  minRecentMessages: 3, // 最近 activeWindowSec 内至少有这么多条消息才算「群里在聊」
  activeWindowSec: 300,
  // 话题相关度：群里正在聊的东西和她有关（碰到她感兴趣的话题、或者她记得相关的事），才可能插话
  interests: ['白米饭', '米饭', '吃饭', '好吃', '饿了', '游戏', '追剧', '番剧', '动漫', '猫', '狗', '鲸鱼', '鱼', '睡觉', '熬夜', '困', '天气', '下雨', '表情包', '女仆', '可爱', '奶茶', '甜品'],
  minRelevance: 0.35,
  burstMax: 4,
  burstWindowSec: 180,
  engagedCooldownSec: 60,
  engagedChance: 0,
}

/**
 * 群里最近在聊的内容和她有多相关（0~1）。
 * @param {string[]} recentTexts 最近几条群消息
 * @param {string[]} interests 她感兴趣的话题词
 * @param {number} [memoryScore] 记忆库对这段话题的命中强度（0~1，可选）
 */
export function topicRelevance(recentTexts, interests, memoryScore = 0) {
  const txt = (recentTexts || []).join(' ')
  let hits = 0
  for (const w of interests || []) if (w && txt.includes(w)) hits++
  return Math.min(1, hits * 0.3 + Math.max(0, Math.min(1, memoryScore)) * 0.5)
}

/** 合并全局策略、单群覆盖与明确设置的 3 档群回复模式（默认 at_only 只有@才回复）。 */
export function policyFor(global, overrides, groupId, modeOverride = '') {
  const g = { ...DEFAULT_GROUP_POLICY, ...(global || {}) }
  const o = (overrides && overrides[String(groupId)]) || null
  const mode = GROUP_FREQ_MODES[modeOverride]
    ? modeOverride
    : (o?.replyMode && GROUP_FREQ_MODES[o.replyMode])
      ? o.replyMode
      : (g.replyMode && GROUP_FREQ_MODES[g.replyMode])
        ? g.replyMode
        : 'at_only'
  return { ...g, ...(o || {}), ...GROUP_FREQ_MODES[mode], replyMode: mode }
}

export function inQuietHours(hour, quiet) {
  if (!Array.isArray(quiet) || quiet.length !== 2) return false
  const [a, b] = quiet.map(Number)
  if (a === b) return false
  return a < b ? hour >= a && hour < b : hour >= a || hour < b
}

/**
 * 决定这段群消息要不要回。
 * @param {object} p
 * @param {object} p.policy  policyFor() 的结果
 * @param {boolean} p.mentioned  被 @
 * @param {boolean} p.repliedToBot  引用了机器人的消息
 * @param {boolean} [p.fromOwner]  是主人说的
 * @param {string} p.text  消息正文
 * @param {number} p.now  毫秒时间戳
 * @param {number[]} p.recentTimes  本群最近消息的时间戳（毫秒）
 * @param {number[]} p.interjectTimes  本群最近插话的时间戳（毫秒）
 * @param {number[]} [p.botReplyTimes]  她在本群最近每次说话的时间戳（毫秒）
 * @param {number} p.hour  当前小时
 * @param {() => number} [p.rand]
 * @returns {{reply: boolean, mode: 'must'|'interject'|'engaged'|'none', reason: string}}
 */
export function decideGroupReply(p) {
  const pol = p.policy || DEFAULT_GROUP_POLICY
  const text = String(p.text || '')
  const rand = p.rand || Math.random
  const said = p.botReplyTimes || []
  // 刹车：短时间里说太多了就歇一会儿，只有主人 @ 能叫动
  const burst = said.filter((t) => p.now - t < (pol.burstWindowSec ?? 120) * 1000).length
  if (burst >= (pol.burstMax ?? 8) && !(p.fromOwner && (p.mentioned || p.repliedToBot))) {
    return { reply: false, mode: 'none', reason: `刚说了太多（${burst} 次），歇一会儿` }
  }
  if (p.mentioned) return { reply: true, mode: 'must', reason: '被 @' }
  if (p.repliedToBot) return { reply: true, mode: 'must', reason: '引用了她的消息' }
  if ((pol.replyMode || 'at_only') === 'at_only') return { reply: false, mode: 'none', reason: '当前为只有@才回复模式' }
  const hit = (pol.wakeWords || []).find((w) => w && text.includes(w))
  if (hit) return { reply: true, mode: 'must', reason: `叫到了「${hit}」` }
  const rel = typeof p.relevance === 'number' ? p.relevance : 1

  if (!(pol.interjectChance > 0)) return { reply: false, mode: 'none', reason: '插话关着' }
  if (inQuietHours(p.hour, pol.quietHours)) return { reply: false, mode: 'none', reason: '静默时段' }
  const minRel = Number(pol.minRelevance) || 0
  const times = p.interjectTimes || []
  const lastHour = times.filter((t) => p.now - t < 3600_000).length
  // 已经加入了这个话题：同样受每小时上限、短冷却和接话概率约束，防止连环刷屏
  if (p.engagedUntil && p.now < p.engagedUntil && rel >= Math.max(minRel, 0.35)) {
    if (lastHour >= pol.maxPerHour) return { reply: false, mode: 'none', reason: '这小时说话够多了' }
    const lastSaid = said.length ? Math.max(...said) : 0
    if (p.now - lastSaid < (pol.engagedCooldownSec ?? 35) * 1000) {
      return { reply: false, mode: 'none', reason: '刚接过话，先歇几十秒' }
    }
    if (rand() >= (pol.engagedChance ?? 0.35)) {
      return { reply: false, mode: 'none', reason: '顺着看两眼，不每条都接' }
    }
    return { reply: true, mode: 'engaged', reason: `正聊得起劲，接着说（相关度 ${rel.toFixed(2)}）` }
  }
  if (lastHour >= pol.maxPerHour) return { reply: false, mode: 'none', reason: '这小时插话够多了' }
  const last = times.length ? Math.max(...times) : 0
  if (p.now - last < pol.cooldownSec * 1000) return { reply: false, mode: 'none', reason: '插话冷却中' }
  const recent = (p.recentTimes || []).filter((t) => p.now - t < pol.activeWindowSec * 1000).length
  if (recent < pol.minRecentMessages) return { reply: false, mode: 'none', reason: '群里没在聊' }
  // 话题和她有关才插，越相关越容易插（不传 relevance 时按「不看话题」处理，兼容旧调用）
  if (minRel > 0 && rel < minRel) return { reply: false, mode: 'none', reason: `话题和她关系不大（相关度 ${rel.toFixed(2)}）` }
  const chance = minRel > 0 ? Math.min(0.8, pol.interjectChance * (1 + 4 * rel)) : pol.interjectChance
  if (rand() < chance) return { reply: true, mode: 'interject', reason: `话题相关，插一句（相关度 ${rel.toFixed(2)}）` }
  return { reply: false, mode: 'none', reason: '这次不插话' }
}

/** 解析主人的自然语言闭嘴 / 解除闭嘴指令（群聊/私聊通用，不依赖斜杠）。 */
export function parseOwnerMute(text, { now = Date.now(), allowGroups = [] } = {}) {
  const s = String(text || '').trim()
  if (!s) return null
  if (/(?:让他|叫他|让她|叫她|别人|你们|大家|我今天|我自己)\s*(?:闭嘴|别说话|不要说话|静音)/.test(s)) return null
  const allowSet = new Set((allowGroups || []).map(String))
  const nums = s.match(/\b\d{6,12}\b/g) || []
  const targetGroupId = nums.find((n) => allowSet.has(n)) || ''

  if (/(?:说话吧|可以说话了|解除静音|解除闭嘴|出来说话|解禁)/.test(s)) {
    return { action: 'unmute', targetGroupId }
  }
  if (!/(?:闭嘴|不要说话|别说话|别讲话|不要讲话|别吱声|给我静音)/.test(s)) return null

  let minutes = 180
  const mMin = s.match(/(\d+)\s*(?:分钟|分)/)
  const mHour = s.match(/(\d+)\s*(?:小时|钟头)/)
  const mMonth = s.match(/(\d+)\s*月前/)
  if (mMin) {
    minutes = Math.max(1, Math.min(10080, Number(mMin[1])))
  } else if (mHour) {
    minutes = Math.max(1, Math.min(10080, Number(mHour[1]) * 60))
  } else if (mMonth) {
    const mon = Number(mMonth[1])
    if (mon >= 1 && mon <= 12) {
      const d = new Date(now)
      let year = d.getFullYear()
      if (mon - 1 <= d.getMonth()) year += 1
      const until = new Date(year, mon - 1, 1, 0, 0, 0).getTime()
      minutes = Math.max(60, Math.min(10080, Math.ceil((until - now) / 60_000)))
    }
  } else if (/(?:今天(?:之内|以内)?|今晚|今日)/.test(s)) {
    const end = new Date(now)
    end.setHours(23, 59, 59, 999)
    minutes = Math.max(60, Math.min(1440, Math.ceil((end.getTime() - now) / 60_000)))
  } else if (/明天/.test(s)) {
    minutes = 1440
  }
  return { action: 'mute', minutes, targetGroupId }
}

/** 解析主人的自然语言「不要发语音 / 可以发语音」指令（私聊/群聊通用，持久化生效）。 */
export function parseOwnerVoiceMute(text, { now = Date.now(), allowGroups = [] } = {}) {
  const s = String(text || '').trim()
  if (!s) return null
  if (/(?:别人|他们|大家|我自己)\s*(?:别|不要|全部|只)\s*(?:发|说|用)?(?:语音|文字)/.test(s)) return null
  // 排除明显不是在控制机器人回复方式的日常讨论（比如「我在学语音识别」「这段文字写得好」）
  if (/(?:语音识别|语音合成|语音包|语音转文字|文字游戏|文字狱|文字识别)/.test(s)) return null
  const allowSet = new Set((allowGroups || []).map(String))
  const nums = s.match(/\b\d{6,12}\b/g) || []
  const targetGroupId = nums.find((n) => allowSet.has(n)) || ''
  const isGlobal = /(?:所有群|全群|全部群|全局|哪都|全都不|都别发|都不发)/.test(s)

  // 1) 取消全部语音 -> 回到正常模式（先于「全部语音」和「不要说语音」判定）
  const cancelAll = /(?:不要|别|取消|关闭|关掉|退出|不用)\s*(?:全部|全|全都|一直|只)\s*(?:发|说|用)?语音/.test(s)
  if (cancelAll) {
    return { action: 'unmute', targetGroupId, global: isGlobal }
  }

  // 2) 全部语音模式（全部语音 / 全说语音 / 全发语音 / 以后都说语音 / 只发语音 / 用语音回复吧 / 语音模式）
  const wantAll = (
    /(?:全部|全都|全程|全|一直|以后都|以后全|接下来都|都|只)\s*(?:发|说|用)?语音(?:回复|条|模式)?/.test(s)
    || /^(?:你)?(?:全|都|只)?(?:用|发|说)?语音(?:回复|回|聊|吧|呗|模式)?[吧呗啊呀了。！!]*$/i.test(s)
    || /^(?:全部语音|全语音|全发语音|全说语音|只发语音|只说语音|语音模式)$/i.test(s)
  )
  if (wantAll && !/(?:不要|别|不准|禁止|停止|关掉|关闭|取消|勿|不发|不说|不用)/.test(s)) {
    return { action: 'all', targetGroupId, global: isGlobal }
  }

  // 3) 禁发语音 / 改用文字回复（覆盖「不要说语音」「你用文字回复吧」「用文字回」「改打字」「只发文字」等全部自然说法）
  const wantMute = (
    /(?:不要|别|不准|禁止|停止|关掉|关闭|取消|先别|以后别|以后不要|不用|勿|不许|不让|不能|不).{0,8}(?:(?:发|说|用)?语音条?|语音回复|念语音)/i.test(s)
    || /(?:只|纯|全|都|改|换|先|以后|还是|你|请)?\s*(?:用|发|改用|换成|改为|切换成)?(?:纯)?(?:文字|打字)(?:回复|回我|回|聊|说话|吧|呗|算了)/i.test(s)
    || /^(?:你)?(?:只|纯|改|先)?(?:用|发)?(?:文字|打字)(?:回复|回)?[吧呗啊呀了。！!]*$/i.test(s)
    || /^(?:只发文字|纯文字回复|别发语音|别说语音|不要说语音|不要发语音|不发语音|不说语音)$/i.test(s)
  )
  if (wantMute) {
    let minutes = 0
    const mMin = s.match(/(\d+)\s*(?:分钟|分)/)
    const mHour = s.match(/(\d+)\s*(?:小时|钟头)/)
    if (mMin) {
      minutes = Math.max(1, Math.min(10080, Number(mMin[1])))
    } else if (mHour) {
      minutes = Math.max(1, Math.min(10080, Number(mHour[1]) * 60))
    } else if (/(?:今天(?:之内|以内)?|今晚|今日)/.test(s)) {
      const end = new Date(now)
      end.setHours(23, 59, 59, 999)
      minutes = Math.max(15, Math.min(1440, Math.ceil((end.getTime() - now) / 60_000)))
    } else if (/明天/.test(s)) {
      minutes = 1440
    }
    return { action: 'mute', minutes, targetGroupId, global: isGlobal }
  }

  // 4) 恢复正常语音（可以说语音 / 可以发语音 / 恢复语音 / 正常语音 / 允许说语音）
  const wantUnmute = /(?:可以|允许|恢复|开启|打开|重新|正常).{0,8}(?:(?:发|说|用)?语音条?|语音)|(?:解禁|解除).{0,6}语音|^(?:可以说语音|可以发语音|正常语音|恢复语音)$/i.test(s)
  if (wantUnmute) {
    return { action: 'unmute', targetGroupId, global: isGlobal }
  }
  return null
}

/** 解析主人对群回复频率的自然语言设定 / 查询（只有@才回复 / 低频率回复 / 高频率回复）。 */
export function parseOwnerGroupMode(text, { allowGroups = [], groupNames = null } = {}) {
  const s = String(text || '').trim()
  if (!s) return null
  if (/(?:别人|他们|大家).{0,4}(?:回复频率|高回复|低回复)/.test(s)) return null

  const allowSet = new Set((allowGroups || []).map(String))
  const nums = s.match(/\b\d{6,12}\b/g) || []
  let targetGroupId = nums.find((n) => allowSet.has(n)) || ''

  if (!targetGroupId && groupNames) {
    const entries = groupNames instanceof Map ? [...groupNames.entries()] : Object.entries(groupNames)
    for (const [gid, name] of entries) {
      const nm = String(name || '').trim()
      if (nm.length >= 2 && s.includes(nm)) {
        targetGroupId = String(gid)
        break
      }
    }
  }

  const allGroups = /(?:所有群|全部群|全群|每个群|各个群)/.test(s)

  const wantAtOnly = /(?:只有|仅|只|默认|恢复默认|改回默认).{0,6}(?:@|艾特|at)|(?:@|艾特|at)\s*才\s*(?:回复|回|恢复|说话)|仅\s*(?:@|艾特|at)/i.test(s)
  const wantHigh = /(?:设成|设为|设定|设置|改成|改为|调成|调为|切换成|切换为|换成|是|为|开成|调到)\s*高(?:频|频率|回复|一点)?|高(?:频|频率)回复|高回复(?:频率|模式)?/.test(s)
  const wantLow = /(?:设成|设为|设定|设置|改成|改为|调成|调为|切换成|切换为|换成|是|为|开成|调到)\s*低(?:频|频率|回复|一点)?|低(?:频|频率)回复|低回复(?:频率|模式)?/.test(s)

  let mode = ''
  if (wantAtOnly) mode = 'at_only'
  else if (wantHigh && !wantLow) mode = 'high'
  else if (wantLow && !wantHigh) mode = 'low'

  const hasIntent = Boolean(
    targetGroupId || allGroups
    || /(?:这个群|本群|群里|设成|设为|设定|设置|改成|改为|调成|调为|切换|换成|恢复默认|回复频率|回复模式)/.test(s)
    || mode === 'at_only'
  )

  if (mode && hasIntent) {
    return { action: 'set', mode, targetGroupId, allGroups }
  }

  if (/(?:查看|查一下|看看|现在|当前|查下).{0,8}(?:群)?回复(?:频率|模式)|各群回复(?:频率|模式)/.test(s)) {
    return { action: 'status', targetGroupId, allGroups }
  }
  return null
}
