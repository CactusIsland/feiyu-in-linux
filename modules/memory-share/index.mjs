// 记忆可见性 v1.1.0：手动指定 + 安全自动选送一批"可以公开说"的自身生活记忆，群里和抖音可用
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

const DSH = process.env.DSH_HOME || '/root/.dsh'
const DIR = join(DSH, 'plugins-data/aurabot/modules-data/memory-share')
const SHARE = join(DIR, 'share.json')
const MEM = join(DSH, 'plugins-data/aurabot/memories.json')

const UNSAFE_SHARE = /(QQ|qq|群号|微信|手机号|电话|地址|密钥|密码|token|api[_-]?key|sk-|\.dsh|\/var|\/root|\/opt|服务器|主人|老板|插件|模块|后台|\d{5,12})/i
const META_SHARE = /(^(?:我新增了能力|我的新命令|这条是用来验证)|验证发送前|全量存档|dsh-import|meme_lookup|hot_now|read_link|draw_picture|memory_|scholar|reminder_|\/(?:存档|纸条|图谱|预算|身体|宠物|看视频))/i

function readJson(p, d) { try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return d } }
function writeJson(p, o) {
  try {
    mkdirSync(DIR, { recursive: true, mode: 0o750 })
    const t = p + '.tmp'
    writeFileSync(t, JSON.stringify(o, null, 2), { encoding: 'utf8', mode: 0o640 })
    renameSync(t, p)
  } catch {}
}
function items() {
  const j = readJson(MEM, [])
  return Array.isArray(j) ? j : (j.items || [])
}

export function isSafeToShare(it, ownerQQ = '', ownerName = '') {
  if (!it || it.invalidAt || !it.text) return false
  if (String(it.chatId || '') !== '') return false
  if (String(it.scope || '') === 'owner') return false
  if (!['event', 'diary'].includes(String(it.source || ''))) return false
  const tags = Array.isArray(it.tags) ? it.tags.map(String) : []
  if (tags.some((t) => /^(?:新能力|命令|系统|测试)$/.test(t))) return false
  const text = String(it.text).trim()
  if (text.length < 8 || text.length > 160) return false
  if (ownerQQ && text.includes(String(ownerQQ))) return false
  if (ownerName && ownerName.length >= 2 && text.includes(String(ownerName))) return false
  if (UNSAFE_SHARE.test(text) || META_SHARE.test(text)) return false
  return true
}

export default {
  id: 'memory-share',
  name: '记忆可见性',
  version: '1.1.2',
  api: 1,
  description: '安全挑选部分可公开的自身经历与习惯，供群聊和抖音共享（手动/自动均过安全与私聊阻断）',
  defaults: { enabled: true, injectLimit: 3, maxChars: 220, autoPick: true, maxAutoIds: 12 },
  setup(api) {
    const owner = () => String(api.config().ownerQQ || '')
    const ownerName = () => String(api.config().ownerName || '')
    const sharedIds = () => (readJson(SHARE, { ids: [] }).ids || [])

    function sharedItems() {
      const ids = new Set(sharedIds().map(String))
      return items().filter((x) => !x.invalidAt && ids.has(String(x.id)) && isSafeToShare(x, owner(), ownerName()))
    }

    function autoPick() {
      if (api.settings().enabled === false || api.settings().autoPick === false) return { ok: true, added: 0 }
      const all = items()
      const byId = new Map(all.map((x) => [String(x.id), x]))
      const s = readJson(SHARE, { ids: [], blockedIds: [], autoIds: [] })
      const manualBlocked = new Set((s.blockedIds || []).map(String))
      const oldAuto = new Set((s.autoIds || []).map(String))
      // 先清洗之前自动选入但不再符合安全规则（如系统公告/能力更新）的旧条
      let purged = 0
      const cleanIds = []
      const cleanAuto = []
      for (const id of (s.ids || []).map(String)) {
        if (oldAuto.has(id) && !isSafeToShare(byId.get(id), owner(), ownerName())) {
          purged++
          continue
        }
        cleanIds.push(id)
        if (oldAuto.has(id)) cleanAuto.push(id)
      }
      const have = new Set(cleanIds)
      const candidates = all
        .filter((it) => !have.has(String(it.id)) && !manualBlocked.has(String(it.id)) && isSafeToShare(it, owner(), ownerName()))
        .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
      const maxAuto = Math.max(4, Number(api.settings().maxAutoIds) || 12)
      let added = 0
      for (const c of candidates) {
        if (cleanAuto.length >= maxAuto) break
        const id = String(c.id)
        have.add(id)
        cleanAuto.push(id)
        added++
      }
      if (added || purged) {
        s.ids = [...have]
        s.autoIds = cleanAuto
        s.updatedAt = Date.now()
        writeJson(SHARE, s)
        api.log.info?.(`[memory-share] 自动选送刷新：+${added} / -${purged}（当前共 ${s.ids.length} 条）`)
      }
      return { ok: true, added, purged, total: have.size }
    }

    api.tool((where) => {
      if (!where || where.level !== 'full') return []
      return [
        api.defineTool({
          name: 'memory_share',
          description: '把某条记忆设成"可以公开说"的（注意：通过后会出现在所有群聊和抖音上下文里，仅限 chatId 为空且无隐私的自述日常）。参数是记忆 id。',
          properties: { id: { type: 'string', description: '记忆 id' } },
          required: ['id'],
          execute: async ({ id }) => {
            const it = items().find((x) => String(x.id) === String(id))
            if (!it) return { ok: false, message: '没这条记忆' }
            if (!isSafeToShare(it, owner(), ownerName())) {
              return {
                ok: false,
                message: '不能设为公开：只能分享 chatId 为空、来源为自身日常/日记，且不含 QQ号、主人称呼、敏感词或路径的记忆（公开后会出现在所有群里）。',
              }
            }
            const s = readJson(SHARE, { ids: [], blockedIds: [], autoIds: [] })
            s.ids = Array.from(new Set([...(s.ids || []).map(String), String(id)]))
            s.blockedIds = (s.blockedIds || []).filter((x) => String(x) !== String(id))
            s.updatedAt = Date.now()
            writeJson(SHARE, s)
            return { ok: true, message: '已设为可公开（所有群聊与抖音均可能引用）', text: String(it.text).slice(0, 60) }
          },
        }),
        api.defineTool({
          name: 'memory_unshare',
          description: '把某条记忆从"可公开"里撤掉（以后也不会再被自动选送）。',
          properties: { id: { type: 'string', description: '记忆 id' } },
          required: ['id'],
          execute: async ({ id }) => {
            const s = readJson(SHARE, { ids: [], blockedIds: [], autoIds: [] })
            s.ids = (s.ids || []).filter((x) => String(x) !== String(id))
            s.autoIds = (s.autoIds || []).filter((x) => String(x) !== String(id))
            s.blockedIds = Array.from(new Set([...(s.blockedIds || []).map(String), String(id)]))
            s.updatedAt = Date.now()
            writeJson(SHARE, s)
            return { ok: true, message: '已撤掉' }
          },
        }),
        api.defineTool({
          name: 'memory_shared_list',
          description: '看看现在有哪些记忆是"可以公开说"的。',
          properties: {},
          execute: async () => ({ ok: true, count: sharedItems().length, list: sharedItems().map((x) => ({ id: x.id, text: String(x.text).slice(0, 80) })) }),
        }),
      ]
    })

    // 群聊、抖音会话里注入"可以公开说"的那部分（做双重防漏）
    api.context(({ chat } = {}) => {
      try {
        const cid = String((chat && chat.chatId) || '')
        const isGroup = chat && chat.kind === 'group'
        const isDouyin = cid.startsWith('system:douyin')
        if (!isGroup && !isDouyin) return ''
        const list = sharedItems()
        if (!list.length) return ''
        const n = Math.max(1, Number(api.settings().injectLimit) || 3)
        const maxC = Math.max(60, Number(api.settings().maxChars) || 220)
        const picked = list.slice(-n).map((x) => String(x.text).replace(/\s+/g, ' ').slice(0, Math.floor(maxC / n)))
        return `【可以自然说出来的事】\n${picked.join('\n')}\n（这些是你愿意公开聊的；没列出来的别主动提。）`
      } catch { return '' }
    })

    const isLocal = (req) => {
      const raw = String(req?.socket?.remoteAddress || '')
      const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw
      return !ip || ['127.0.0.1', '::1'].includes(ip)
    }

    api.route('/state', async () => {
      const s = readJson(SHARE, { ids: [] })
      return { ok: true, count: (s.ids || []).length, ids: (s.ids || []).slice(0, 50), updatedAt: s.updatedAt || 0 }
    })
    api.route('/auto-pick', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403 }
      return autoPick()
    })

    api.later(10_000, () => { try { autoPick() } catch {} })
    api.every(12 * 3600_000, () => { try { autoPick() } catch {} }, '公开记忆自动筛选')
    api.log.info?.('记忆可见性 v1.1.0 已挂上（手动+安全脱敏自动选送）')
    return { autoPick, isSafeToShare }
  },
}
