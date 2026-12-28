// 线索召回 —— 用户模块（Aurabot 扩展接口 v1）
//
// v1.0.1：
//  - 接入 message-index（SQLite/FTS5）优先秒级检索，减少对全量 JSONL 的同步扫描；
//  - 提取话题关键词再查 FTS5，避免“你还记得上次…”这类虚词把 AND 检索拖成 0 命中；
//  - 找不到冷记忆/归档时，先检查热记忆是否已有命中，避免注入自相矛盾的“没找到具体记录”。
//
// 隐私：群聊只查这个群，私聊只查这个私聊；主人私聊才可以查全部。

const CUE = /(还记得|记不记得|还记不记得|你记得|记得吗|记着吗|以前|之前|上次|那次|那天|那年|小时候|第一次|你说过|我说过|我们说过|提过吗|问过吗|聊过|约好|答应过|旧事|往事|当年|老早|很早以前|好久以前|去年|上个月|前阵子|那天晚上|那天早上)/
const STRIP_FILLERS = /(请问|你还记得|你记不记得|还记不记得|记不记得|还记得|你记得|记得吗|记着吗|记着|以前|之前|上次|那次|那天|那年|小时候|第一次|你说过|我说过|我们说过|提过吗|问过吗|聊过|约好|答应过|旧事|往事|当年|老早|很早以前|好久以前|去年|上个月|前阵子|那天晚上|那天早上|是不是|有没有|叫什么|是什么|在哪儿|在哪里|怎么说|什么的|那个|那件事|那个事)/g

export function extractTopicQuery(text) {
  const s = String(text || '')
    .replace(STRIP_FILLERS, ' ')
    .replace(/[吗呢啊呀吧嘛哇了的么？?！!，,。.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const compact = s.replace(/\s+/g, '')
  return compact.length >= 2 ? s : String(text || '').trim()
}

function whenText(at) {
  const t = Number(at)
  if (!Number.isFinite(t) || t <= 0) return ''
  const d = new Date(t)
  const now = new Date()
  const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  if (d.getFullYear() === now.getFullYear()) return md
  return `${d.getFullYear()}-${md}`
}

/** @type {import('../aurabot').AurabotModule} */
export default {
  id: 'cue-recall',
  name: '线索召回',
  version: '1.2.0',
  api: 1,
  description: '提到旧事时，联动冷记忆库 + SQLite 混合语义检索（Embedding + FTS5）找片段',

  defaults: {
    enabled: true,
    maxItems: 3,
    maxChars: 480,
    months: 12,
  },

  settings: [
    { key: 'enabled', label: '开启线索召回', type: 'switch' },
    { key: 'maxItems', label: '一次最多带几条', type: 'number', min: 1, max: 6, step: 1 },
    { key: 'maxChars', label: '最多多少字', type: 'number', min: 120, max: 1000, step: 20 },
    { key: 'months', label: '全量存档往回查几个月', type: 'number', min: 1, max: 60, step: 1 },
  ],

  setup(api) {
    const ownerQQ = () => String(api.config().ownerQQ || '')
    const lastInjected = new Map() // chatId -> [{ id, at }]

    const isOwnerChat = (chat) => !!ownerQQ() && chat?.kind==='private' && String(chat.userId||'')===ownerQQ() && chat.chatId==='private:'+ownerQQ()

    /** 群聊只认这个群；私聊只认这个私聊；主人私聊放行全部。 */
    function allowed(row, chat) {
      if (!row || !chat) return false
      if (isOwnerChat(chat)) return true
      return Boolean(chat.chatId && row.chatId===chat.chatId && row.scope!=='owner')
    }

    function allowedHot(it, chat) {
      if (!it || !chat) return false
      if (isOwnerChat(chat)) return true
      return api.lib?.('features/memory.js')?.visibleInChat?.(it,chat,ownerQQ()) ?? false
    }

    function recentIds(chatId) {
      const now = Date.now()
      const rows = (lastInjected.get(chatId) || []).filter((x) => now - x.at < 10 * 60_000)
      lastInjected.set(chatId, rows)
      return new Set(rows.map((x) => x.id))
    }

    function markIds(chatId, ids) {
      const rows = lastInjected.get(chatId) || []
      const now = Date.now()
      for (const id of ids) rows.push({ id, at: now })
      lastInjected.set(chatId, rows.slice(-80))
    }

    function cueText(queryText, prevText) {
      const q=String(queryText||'').trim()
      const prev=String(prevText||'').trim()
      if (!q) return ''
      const plan=api.use?.('memory-hybrid')?.planRecall
      const cuePattern=/(?:聊(?:了|的|过)|说(?:了|的|过)|提到|约的|提过|还记|哪天|哪次|发(?:的|了)|还有印象|翻翻|帮我(?:回忆|找|想|查)|有什么记录|还有啥记录)/
      const hasCue=(s,range)=>CUE.test(s) || !!((range?.from||range?.error)&&cuePattern.test(s))
      const fresh=plan?.(q)
      const old=q.length<=22 && prev ? plan?.(prev) : null
      const follow=/^(?:那么|那|换成|再看|再查|还有)/.test(q)||/[吗呢？?]$/.test(q)
      if (old && !old.error && hasCue(prev,old) &&
          !/(?:不说|别提|别查|算了|换个话题|不聊|谢谢|知道了|明白了)/.test(q)) {
        const strip=t=>String(t||'').replace(/^(?:那么|那|换成|再看|再查|还有)\s*/u,'').replace(/[呢吗呀啊嘛？?，,。!\s]+$/gu,'').trim()
        if (fresh?.error && follow) return q
        if (fresh?.from && follow) {
          const named=strip(fresh.topic)
          const topic=named || strip(old.topic)
          if (topic) return (fresh.dateClause||q)+' '+topic
        }
        if (!fresh?.from && old.dateClause && follow && !CUE.test(q)) {
          const topic=strip(q)
          if (topic && topic.length<=12) return old.dateClause+' '+topic
        }
      }
      return hasCue(q,fresh)?q:''
    }

    function hasHotMatch(topicQ, chat) {
      try {
        const mem = api.use?.('memory')
        const lib = api.lib?.('features/memory.js')
        if (!mem || typeof mem.list !== 'function' || !lib?.buildIndex || !lib?.search) return false
        const items = (mem.list('') || []).filter((m) => !m.invalidAt)
        if (!items.length) return false
        const idx = lib.buildIndex(items)
        const hits = lib.search(idx, topicQ, {
          minScore: 1.0,
          limit: 6,
        }) || []
        return hits.some((h) => {
          if (!allowedHot(h.it, chat)) return false
          const realTerms = Array.isArray(h.why) ? h.why.filter((w) => w && w !== '（关于这个人）') : ['term']
          return realTerms.length > 0 && (Number(h.score) || 0) >= 1.0
        })
      } catch {
        return false
      }
    }

    function collect(query, chat) {
      const cfg = api.settings()
      const limit = Math.max(1, Math.min(6, Number(cfg.maxItems) || 3))
      const months = Math.max(1, Number(cfg.months) || 12)
      const cold = api.use('memory-cold')
      const mi = api.use('message-index')
      const archive = api.use('memory-archive')
      const rows = []
      const clean = (s) => String(s || '').replace(/<[^>]{1,40}>/g, '').replace(/\s+/g, ' ').trim()
      const who = (s) => {
        const x = String(s || '').trim()
        return x === '她' || x === 'bot' || x === 'assistant' ? '我' : x === 'user' ? '对方' : x
      }

      const topicQ = extractTopicQuery(query)

      // 1) 冷记忆库（提炼过的结构化条）
      let coldResult = { items: [], needConfirm: false, candidates: [], cues: {} }
      try {
        coldResult = cold?.searchStructured?.(query, { limit: limit + 2, allow:item=>allowedHot(item,chat) })
          || { items: cold?.search?.(topicQ, { limit: limit + 2 }) || [], needConfirm: false, candidates: [], cues: {} }
        for (const h of coldResult.items) {
          if (!allowed(h, chat)) continue
          rows.push({ id: 'c:' + h.id, text: clean(h.text).slice(0, 160), about: who(h.about), at: Number(h.at) || 0, when: h.when || whenText(h.at), source: 'cold' })
        }
      } catch (error) { api.log.debug('查冷库失败：' + error.message) }

      // 2) SQLite FTS5 消息索引（毫秒级，避免每次线性扫 JSONL）
      try {
        if (mi && typeof mi.search === 'function' && chat?.chatId) {
          const chatIds = isOwnerChat(chat) ? null : [String(chat.chatId)]
          const res = mi.search({ q: topicQ, days: Math.min(3650, months * 31), chatIds, limit: limit + 3 })
          for (const h of (res?.rows || [])) {
            if (!allowed(h, chat)) continue
            rows.push({
              id: 'mi:' + String(h.id),
              text: clean(h.snippet).slice(0, 160),
              about: isOwnerChat(chat) && h.chatId ? `${who(h.role)}` : who(h.role),
              at: Number(h.at) || 0,
              when: whenText(h.at),
              source: 'index',
            })
          }
        }
      } catch (error) { api.log.debug('查消息索引失败：' + error.message) }

      // 3) 仅在索引不存在或仍不足 limit 条时兜底全量存档（兼容微信/视频等跨渠道流水）
      if (!mi || rows.length < limit) {
        try {
          for (const h of (archive?.search?.(topicQ, { limit: limit + 3, months }) || [])) {
            if (!allowed(h, chat)) continue
            if (mi && String(h.channel || 'qq') === 'qq' && rows.some((r) => r.source === 'index')) continue
            rows.push({ id: 'a:' + String(h.id || h.at + ':' + h.text.slice(0, 20)), text: clean(h.text).slice(0, 160), about: who(h.nickname), at: Number(h.at) || 0, when: h.when || whenText(h.at), source: 'archive' })
          }
        } catch (error) { api.log.debug('查全量存档失败：' + error.message) }
      }

      const seen = new Set()
      const picked = []
      for (const r of rows) {
        const key = String(r.text || '').replace(/[\s\p{P}\p{S}]/gu, '').slice(0, 40)
        if (!key || seen.has(key)) continue
        seen.add(key)
        picked.push(r)
        if (picked.length >= limit) break
      }
      return {
        picked,
        topicQ,
        needConfirm: Boolean(coldResult.needConfirm),
        candidates: (coldResult.candidates || [])
          .filter((c) => allowed(c, chat))
          .map((c) => ({
            ...c,
            text: clean(c.text),
            about: who(c.about),
            when: c.when || whenText(c.at),
          })),
        cues: coldResult.cues || {},
      }
    }

    async function collectAsync(query, chat) {
      const hybrid = api.use?.('memory-hybrid')
      const range = hybrid?.planRecall?.(query)
      // The old multi-source fallback does not know about dates. Never mix it into a dated answer.
      const dated = Boolean(range?.from || range?.error)
      const base = dated ? { picked:[], candidates:[], topicQ:range.topic || '', range } : collect(query, chat)
      if (range?.error) return base
      const cfg = api.settings()
      const limit = Math.max(1, Math.min(6, Number(cfg.maxItems) || 3))
      if (!hybrid || typeof hybrid.searchHybrid !== 'function') return base
      try {
        const res = await hybrid.searchHybrid({
          query,
          where: { level: isOwnerChat(chat) ? 'full' : 'social', chat },
          kinds: ['cold', 'vision', 'diary', 'bili', 'hot', 'fact', 'archive'],
          limit: limit + 2,
          pureVecMinCos: 0.51, // 自动前置注入要求更高语义把握，避免无词面重合的误招回
          interactive: true,
          embedTimeoutMs: 2500,
        })
        if (dated && res.message && !res.items?.length) base.clarify = true
        if (res.current) {base.picked=[]; base.needConfirm=false; base.candidates=[]}
        const seen = new Set(base.picked.map((r) => String(r.text || '').replace(/[\s\p{P}\p{S}]/gu, '')))
        const extra = []
        for (const it of (res?.items || [])) {
          const t = String(it.text || '').replace(/<[^>]{1,40}>/g, '').replace(/\s+/g, ' ').trim().slice(0, 160)
          const key = t.replace(/[\s\p{P}\p{S}]/gu, '')
          if (!key || seen.has(key)) continue
          seen.add(key)
          extra.push({
            id: 'h:' + String(it.docKey || key.slice(0, 12)),
            text: t,
            about: String(it.aboutName || ''),
            at: Number(it.at) || 0,
            when: dated && hybrid.localStamp ? hybrid.localStamp(it.at) : whenText(it.at),
            source: 'hybrid:' + String(it.kind || ''),
          })
        }
        return { ...base, picked: [...base.picked, ...extra].slice(0, limit) }
      } catch (error) {
        api.log.debug('混合语义召回跳过：' + error.message)
        return base
      }
    }

    function formatBlock(queryText, prevText, chat, result) {
      const cfg = api.settings()
      const { picked, topicQ, needConfirm, candidates } = result
      if (needConfirm && candidates.length >= 2) {
        const labels = candidates.slice(0, 2).map((c, i) => `${i + 1}. ${c.when}${c.about ? ' [' + c.about + ']' : ''} ${String(c.text).slice(0, 55)}`).join('；')
        return '（对方说的旧事有几种可能，先问一句是哪一次：' + labels + '。不要直接编，也不要说“我查一下”。）'
      }
      const seen = recentIds(chat.chatId || '')
      const fresh = picked.filter((h) => !seen.has(h.id))
      if (!picked.length) {
        if (result.clarify) return '（对方提到了过去的事，只给了日期。先问想接着聊哪个主题，请对方补个关键词。）'
        if (result.range?.error) return '（对方提到了过去的事，'+result.range.error+' 先问清楚，别猜。）'
        if (result.range?.from) return '（对方提到了过去的事，但在'+result.range.label+'没找到相关记录。不要用其他日期的事情替代，记不清就说明。）'
        if (hasHotMatch(topicQ, chat)) return ''
        return '（对方提到了过去的事，但你没找到具体记录。先问一句是哪件事，不要编，也不要说“我查一下记录”。）'
      }
      const chosen = (fresh.length ? fresh : picked).slice(0, Math.max(1, Number(cfg.maxItems) || 3))
      markIds(chat.chatId || '', chosen.map((h) => h.id))
      let body = chosen.map((h) => `[${h.when}] ${h.about ? '[' + h.about + '] ' : ''}${h.text}`).join('；')
      const maxChars = Math.max(120, Number(cfg.maxChars) || 480)
      if (body.length > maxChars) body = body.slice(0, maxChars) + '…'
      return '（对方提到了过去的事，你在旧记忆里找到这些片段；只挑这次用得上的说，别全部念出来，也不要说“根据记忆/我查一下”：' + body + '。找不到的部分就问，不要编。）'
    }

    function blockFor(queryText, prevText, chat) {
      const cfg = api.settings()
      if (!cfg.enabled || !chat || chat.kind === 'system' || api.config().memory?.enabled===false) return ''
      const cue = cueText(queryText, prevText)
      if (!cue) return ''
      return formatBlock(queryText, prevText, chat, collect(cue, chat))
    }

    async function blockForAsync(queryText, prevText, chat) {
      const cfg = api.settings()
      if (!cfg.enabled || !chat || chat.kind === 'system' || api.config().memory?.enabled===false) return ''
      const cue = cueText(queryText, prevText)
      if (!cue) return ''
      return formatBlock(queryText, prevText, chat, await collectAsync(cue, chat))
    }

    api.on('prompt', async (content, info) => {
      try {
        if (!Array.isArray(content) || !info || !info.chat) return content
        const block = await blockForAsync(info.queryText || '', info.prevText || '', info.chat)
        if (!block) return content
        return [{ type: 'text', text: block }, ...content]
      } catch (error) {
        api.log.warn('线索召回失败：' + error.message)
        return content
      }
    })

    api.route('/test', async (req) => {
      const q = api.core.http.query(req)
      const chatId = String(q.chat || `private:${ownerQQ()}`)
      const chat = chatId.startsWith('group:')
        ? { kind: 'group', groupId: chatId.slice(6), chatId }
        : { kind: 'private', userId: chatId.slice(8), chatId }
      return { ok: true, block: await blockForAsync(String(q.text || ''), '', chat) }
    })

    // memory_search 规则统一收口到 memory-hybrid

    api.log.info('线索召回 v1.2.0 已挂上（冷库 + SQLite FTS5 + 混合语义召回）')
    return { blockFor, blockForAsync, collect, collectAsync, extractTopicQuery, cueText }
  },
}
