// 记忆健康自检 —— 用户模块（Aurabot 扩展接口 v1）
//
// 职责：
//  - 汇总 L0~L4 各层真实运行时体量，生成可一键复核的状态快照；
//  - 检测同步滞后(>30m)、待嵌入积压(>120)、10k 向量软上限逼近(>=8000)、
//    提醒 pending/failed 堆积、冷库周暴涨(>200/周)、share 池条数异常(>20)；
//  - 正常时静默，只在真正出现异常时按 24h 冷却发一条私聊告警或日志提醒。

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'

const DSH = process.env.DSH_HOME || '/root/.dsh'
const PD = join(DSH, 'plugins-data', 'aurabot')
const DIR = join(PD, 'modules-data', 'memory-health')
const STATE = join(DIR, 'state.json')
const DAY = 86_400_000
const MIN = 60_000

function readJson(p, d) {
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return d }
}

function writeJson(p, o) {
  try {
    mkdirSync(DIR, { recursive: true, mode: 0o750 })
    const t = p + '.tmp'
    writeFileSync(t, JSON.stringify(o, null, 2), { encoding: 'utf8', mode: 0o640 })
    renameSync(t, p)
  } catch {}
}

function countLines(p) {
  if (!existsSync(p)) return 0
  try { return readFileSync(p, 'utf8').split('\n').filter(Boolean).length } catch { return 0 }
}

export default {
  id: 'memory-health',
  name: '记忆健康自检',
  version: '1.2.0',
  api: 1,
  description: '定期体检记忆同步滞后、向量积压/上限、冷库增长、提醒失败堆积与公开池异常，提供 /report 一键快照',

  defaults: {
    enabled: true,
    checkHours: 6,
    syncLagMinutes: 30,
    pendingEmbedWarn: 120,
    vecWarnAt: 8000,
    vecSoftCap: 10000,
    coldWeeklyWarn: 200,
    reminderPendingWarn: 20,
    shareMaxWarn: 20,
    alertOwner: true,
  },

  setup(api) {
    const startedAt = Date.now()
    const ownerQQ = () => String(api.config?.()?.ownerQQ || '')

    function collectMetrics() {
      const hybridMod = api.use?.('memory-hybrid')
      const coldMod = api.use?.('memory-cold')
      const miMod = api.use?.('message-index')
      const memMod = api.use?.('memory')
      const shareMod = api.use?.('memory-share')
      const hybrid = hybridMod?.state?.() || null
      const cold = coldMod?.stats?.() || null
      const mi = miMod?.state?.() || null

      const memRaw = readJson(join(PD, 'memories.json'), { items: [] })
      const memItems = Array.isArray(memRaw) ? memRaw : (memRaw.items || memRaw.memories || [])
      const hotActive = memItems.filter((m) => m && !m.invalidAt).length
      const profilesCount = !Array.isArray(memRaw) && memRaw.profiles ? Object.keys(memRaw.profiles).length : 0
      const insightsCount = !Array.isArray(memRaw) && memRaw.insights
        ? (Array.isArray(memRaw.insights) ? memRaw.insights.length : Object.keys(memRaw.insights).length)
        : 0

      const fc = readJson(join(PD, 'modules-data/fact-cards/cards.json'), { cards: [], syncedMemIds: [] })
      const fcActive = (fc.cards || []).filter((c) => c && !Number(c.validTo)).length
      const fcExpired = (fc.cards || []).length - fcActive

      const rem = readJson(join(PD, 'modules-data/reminders/reminders.json'), { items: [] })
      const remPending = (rem.items || []).filter((x) => x.status === 'pending').length
      const remFailed = (rem.items || []).filter((x) => x.status === 'failed').length

      const share = readJson(join(PD, 'modules-data/memory-share/share.json'), { ids: [] })
      const shareIds = Array.isArray(share.ids) ? share.ids.map(String) : []
      let shareUnsafe = 0
      if (typeof shareMod?.isSafeToShare === 'function') {
        const byId = new Map(memItems.map((x) => [String(x.id), x]))
        for (const id of shareIds) {
          if (!shareMod.isSafeToShare(byId.get(id), ownerQQ(), String(api.config?.()?.ownerName || ''))) shareUnsafe++
        }
      }

      // 冷库最近 7 天增长
      let coldRecent7d = 0
      const coldPath = join(PD, 'modules-data/memory-cold/cold-memories.jsonl')
      if (existsSync(coldPath)) {
        try {
          const cutoff = Date.now() - 7 * DAY
          for (const line of readFileSync(coldPath, 'utf8').split('\n')) {
            if (!line.trim()) continue
            try {
              const row = JSON.parse(line)
              if (Number(row.at) >= cutoff) coldRecent7d++
            } catch {}
          }
        } catch {}
      }

      // archive 行数
      let archiveLines = 0
      const archDir = join(PD, 'modules-data/memory-archive')
      if (existsSync(archDir)) {
        try {
          for (const f of readdirSync(archDir).filter((x) => /^\d{4}-\d{2}\.jsonl$/.test(x))) {
            archiveLines += countLines(join(archDir, f))
          }
        } catch {}
      }

      const diaryDir = join(PD, 'modules-data/world/diary')
      const diaries = existsSync(diaryDir)
        ? readdirSync(diaryDir).filter((x) => /^\d{4}-\d{2}-\d{2}\.md$/.test(x)).length
        : 0
      let selfChars = 0
      try { selfChars = readFileSync(join(PD, 'modules-data/world/self.md'), 'utf8').trim().length } catch {}

      const contData = readJson(join(PD, 'modules-data/continuity/state.json'), { chats: {} })
      const continuityCount = Object.keys(contData.chats || {}).length
      const scData = readJson(join(PD, 'modules-data/shared-context/recent.json'), { items: [] })
      const sharedContextItems = Array.isArray(scData.items) ? scData.items.length : 0
      const pendingProfiles = Array.isArray(memRaw.pendingProfiles) ? memRaw.pendingProfiles.length : 0
      const profileReasons = {}
      if (pendingProfiles && pendingProfiles === memRaw.lastConsolidate?.pendingProfiles) {
        for (const key of ['model', 'empty', 'changed', 'paused', 'deferred']) {
          const n = memRaw.lastConsolidate.profileReasons?.[key]
          if (Number.isSafeInteger(n) && n > 0 && n <= pendingProfiles) profileReasons[key] = n
        }
      }

      return {
        nodeVersion: process.version,
        checkedAt: Date.now(),
        hotActive: memMod?.list ? memMod.list('').filter((x) => !x.invalidAt).length : hotActive,
        profilesCount,
        consolidation: {
          pendingDays: Number(memRaw.lastConsolidate?.pendingDays)||0,
          pendingChats: Number(memRaw.lastConsolidate?.pendingChats)||0,
          heldChats: Number(memRaw.lastConsolidate?.heldChats)||0,
          pendingProfiles, profileReasons,
          unreadable: Number(memRaw.lastConsolidate?.unreadable)||0,
        },
        insightsCount,
        factCards: { active: fcActive, expired: fcExpired, syncedMemIds: (fc.syncedMemIds || []).length },
        reminders: { pending: remPending, failed: remFailed, total: (rem.items || []).length },
        cold: { rows: cold?.rows ?? countLines(coldPath), recent7d: coldRecent7d, bytes: cold?.bytes ?? 0 },
        archiveLines,
        messageIndex: mi ? { total: mi.total, chats: mi.byChat?.length || 0, files: mi.files } : null,
        hybrid: hybrid ? { ...hybrid, lastError: Boolean(hybrid.lastError) } : null,
        share: { count: shareIds.length, unsafe: shareUnsafe },
        world: { diaries, selfChars },
        continuityCount,
        sharedContextItems,
      }
    }

    function checkHealth(now = Date.now()) {
      const cfg = api.settings()
      const m = collectMetrics()
      const alerts = []
      const queue=m.consolidation
      if (queue.unreadable || queue.pendingProfiles || queue.pendingDays) {
        const labels={model:'生成失败',empty:'回复无效',changed:'依据有变',paused:'暂停',deferred:'排队'}
        const detail=Object.entries(queue.profileReasons).map(([key,n])=>labels[key]+' '+n).join('、')
        alerts.push({level:queue.unreadable?'error':'warn',key:'consolidation',
          msg:'待整理 '+queue.pendingDays+' 天，待处理会话 '+queue.pendingChats+' 个，档案 '+queue.pendingProfiles+' 份'+(detail?'（'+detail+'）':'')+'，读取异常 '+queue.unreadable+' 份'})
      }

      // 1) Node 版本 (node:sqlite experimental 警告/兼容锚点)
      const major = Number(String(process.version || '').replace(/^v/, '').split('.')[0]) || 0
      if (major < 22) alerts.push({ level: 'warn', key: 'node', msg: `Node 版本过低 (${process.version})，需要 >=22.5 / 24.x` })

      // 2) hybrid 同步滞后
      const syncLagMs = (Number(cfg.syncLagMinutes) || 30) * MIN
      if (m.hybrid) {
        if (m.hybrid.lastSyncAt > 0 && now - m.hybrid.lastSyncAt > syncLagMs) {
          alerts.push({ level: 'warn', key: 'syncLag', msg: `memory-hybrid 同步已滞后 ${Math.round((now - m.hybrid.lastSyncAt) / MIN)} 分钟` })
        } else if (m.hybrid.lastSyncAt === 0 && now - startedAt > syncLagMs) {
          alerts.push({ level: 'warn', key: 'syncNever', msg: 'memory-hybrid 启动至今未完成同步' })
        }
        if ((m.hybrid.pending || 0) > (Number(cfg.pendingEmbedWarn) || 120)) {
          alerts.push({ level: 'warn', key: 'embedBacklog', msg: `待嵌入向量积压 ${m.hybrid.pending} 条` })
        }
        if ((m.hybrid.total || 0) >= (Number(cfg.vecSoftCap) || 10000)) {
          alerts.push({ level: 'error', key: 'vecCap', msg: `hybrid 索引已达 ${m.hybrid.total} 条（超过 1 万条单机内存软上限）` })
        } else if ((m.hybrid.total || 0) >= (Number(cfg.vecWarnAt) || 8000)) {
          alerts.push({ level: 'warn', key: 'vecNearCap', msg: `hybrid 索引已达 ${m.hybrid.total} 条，接近 1 万条软上限` })
        }
        if (m.hybrid.lastError) {
          alerts.push({ level: 'warn', key: 'hybridErr', msg: '混合检索最近出现错误，请查看本机日志' })
        }
      }

      // 3) 冷库周增长
      if (m.cold.recent7d > (Number(cfg.coldWeeklyWarn) || 200)) {
        alerts.push({ level: 'warn', key: 'coldGrowth', msg: `冷记忆近 7 天新增 ${m.cold.recent7d} 条，关注内存与淘汰阈值` })
      }

      // 4) 提醒堆积与失败
      if (m.reminders.failed > 0) {
        alerts.push({ level: 'warn', key: 'remFailed', msg: `有 ${m.reminders.failed} 条提醒连续发送失败已停止重试` })
      }
      if (m.reminders.pending > (Number(cfg.reminderPendingWarn) || 20)) {
        alerts.push({ level: 'warn', key: 'remPending', msg: `pending 提醒堆积 ${m.reminders.pending} 条` })
      }

      // 5) share 公开池异常
      if (m.share.count > (Number(cfg.shareMaxWarn) || 20)) {
        alerts.push({ level: 'warn', key: 'shareMany', msg: `memory-share 公开池达 ${m.share.count} 条，请检查是否过多` })
      }
      if (m.share.unsafe > 0) {
        alerts.push({ level: 'error', key: 'shareUnsafe', msg: `memory-share 公开池中仍有 ${m.share.unsafe} 条未过安全校验` })
      }

      const st = readJson(STATE, { lastCheckAt: 0, lastAlerts: {} })
      st.lastCheckAt = now
      st.lastAlertCount = alerts.length
      writeJson(STATE, st)
      return { ok: alerts.length === 0, alerts, metrics: m, checkedAt: now }
    }

    async function periodicCheck() {
      if (api.settings().enabled === false) return
      const res = checkHealth()
      if (!res.alerts.length) return
      const st = readJson(STATE, { lastCheckAt: 0, lastAlerts: {} })
      st.lastAlerts = st.lastAlerts || {}
      const now = Date.now()
      const fresh = []
      for (const a of res.alerts) {
        api.log.warn?.(`[memory-health] ${a.msg}`)
        if (now - Number(st.lastAlerts[a.key] || 0) >= DAY) {
          fresh.push(a.msg)
          st.lastAlerts[a.key] = now
        }
      }
      writeJson(STATE, st)
      if (fresh.length && api.settings().alertOwner !== false && ownerQQ()) {
        try {
          await api.sendText(`private:${ownerQQ()}`, `【记忆系统体检提醒】\n· ${fresh.join('\n· ')}`)
        } catch {}
      }
    }

    const isLocal = (req) => {
      const raw = String(req?.socket?.remoteAddress || '')
      const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw
      return !ip || ['127.0.0.1', '::1'].includes(ip)
    }

    api.route('/report', async (req) => {
      if (!isLocal(req)) return { ok: false, code: 403, message: '只允许本机调用' }
      return checkHealth()
    })

    api.command({
      name: '记忆体检',
      desc: '/记忆体检 —— 查看记忆各层实时统计与健康状态',
      run: async (_arg, msg) => {
        const owner = ownerQQ()
        if (!owner || msg?.kind !== 'private' || String(msg.userId || '') !== owner || msg.chatId !== 'private:' + owner) return '请在主人私聊使用。'
        const r = checkHealth()
        const m = r.metrics
        const byKind = (m.hybrid?.byKind || []).map((x) => `${x.kind}:${x.withVec}/${x.count}`).join(' ')
        const lines = [
          `状态：${r.ok ? '全部健康' : `发现 ${r.alerts.length} 项提醒`}`,
          `热记忆 ${m.hotActive}｜事实卡 ${m.factCards.active}(过期${m.factCards.expired})｜提醒待办 ${m.reminders.pending}(失败${m.reminders.failed})`,
          `冷记忆 ${m.cold.rows}(7d+${m.cold.recent7d})｜归档 ${m.archiveLines}行｜消息索引 ${m.messageIndex?.total ?? '-'}条｜连续纸条 ${m.continuityCount}｜公开池 ${m.share.count}`,
          m.hybrid ? `混合库 ${m.hybrid.total} 条(已向量${m.hybrid.withVec}/待嵌${m.hybrid.pending}/${(m.hybrid.dbBytes / 1024 / 1024).toFixed(2)}MB)：${byKind}` : '混合库：未就绪',
          ...r.alerts.map((a) => `⚠ ${a.msg}`),
        ]
        return lines.join('\n')
      },
    })

    api.later(90_000, () => { periodicCheck().catch(() => {}) })
    api.every(Math.max(1, Number(api.settings().checkHours) || 6) * 3600_000, () => { periodicCheck().catch(() => {}) }, '记忆系统健康体检')
    api.log.info('记忆健康自检 v1.2.0 已挂上（/report 与每 6 小时自检）')
    return { checkHealth, collectMetrics }
  },
}
