// 账号监测 —— 用户模块（Aurabot 扩展接口 v1）
//
// 盯三件事：
//  1. 机器人号在线/离线，掉线多久、今天掉了几次
//  2. 腾讯安全相关消息（10000 / QQ安全中心 / 验证 / 冻结 / 异常登录）→ 立刻私聊主人
//  3. 发送速率（每分钟多少条），太快会提醒
//
// 数据落在 modules-data/account-watch/state.json

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const DAY = 86400_000
const SECURITY_SENDERS = ['10000', '10010', 'qq安全中心', '腾讯', '安全中心', 'qq团队']

/** @type {import('../aurabot').AurabotModule} */
export default {
  id: 'account-watch',
  name: '账号监测',
  version: '1.1.0',
  api: 1,
  description: '盯机器人号在线状态、掉线次数、安全提醒和发送速率，异常时私聊主人',

  defaults: {
    enabled: true,
    checkMinutes: 5,
    alertOwner: true,
    rateWarnPerMinute: 12,
  },

  settings: [
    { key: 'enabled', label: '开启账号监测', type: 'switch' },
    { key: 'checkMinutes', label: '每隔几分钟检查在线状态', type: 'number', min: 1, max: 60, step: 1 },
    { key: 'alertOwner', label: '异常时私聊主人', type: 'switch' },
    { key: 'rateWarnPerMinute', label: '每分钟超过多少条提醒', type: 'number', min: 5, max: 60, step: 1 },
  ],

  setup(api) {
    const owner = () => String(api.config().ownerQQ || '')
    let active = true
    api.onDispose(() => { active = false })
    const watching = () => active && api.settings().enabled !== false
    const file = () => {
      const dir = api.dataDir()
      mkdirSync(dir, { recursive: true })
      return join(dir, 'state.json')
    }
    const load = () => {
      try { return JSON.parse(readFileSync(file(), 'utf8')) || {} } catch (error) { return {} }
    }
    const save = (s) => {
      try { writeFileSync(file(), JSON.stringify(s)) } catch (error) { api.log.warn('账号监测写入失败：' + error.message) }
    }
    const dayKey = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0,10)
    function alertSummary(item) {
      const text = String(item?.text || '')
      if (text.startsWith('发送太快') && item?.basis !== 'receipt') return '旧版发送统计包含模拟回复，不能据此判断真实发送速度。'
      if (text.startsWith('收到疑似')) return '收到疑似账号安全通知，请到 QQ 客户端核实。'
      if (text.startsWith('当前登录')) return '当前登录账号与配置不一致。'
      return text
    }

    const st = load()
    st.day = st.day || dayKey()
    st.offlineCount = st.offlineCount || 0
    st.offlineSince = st.offlineSince || 0
    st.lastOnlineAt = st.lastOnlineAt || 0
    st.sentByMinute = st.sentByMinute || {}
    st.alerts = Array.isArray(st.alerts) ? st.alerts : []
    st.rateWarnedAt = st.rateWarnedAt || 0
    save(st)

    async function alert(text, basis = 'status') {
      if (!watching()) return
      api.log.warn('[账号监测] ' + alertSummary({text,basis}))
      const s = load()
      s.alerts = [...(s.alerts || []), { at: Date.now(), text, basis }].slice(-50)
      save(s)
      if (!api.settings().alertOwner || !owner() || !api.config().enabled || api.config().dryRun) return
      try {
        await api.sendText('private:' + owner(), '【账号提醒】' + text)
      } catch (error) {
        api.log.debug('提醒主人失败：' + error.message)
      }
    }

    // 安全类消息
    api.on('message', async (msg) => {
      if (!watching() || !msg || msg.simulated) return false
      const who = String(msg.nickname || '') + ' ' + String(msg.userId || '')
      const hit = SECURITY_SENDERS.some((s) => who.toLowerCase().includes(s)) ||
        /(异地登录|异常登录|安全提醒|需要验证|人脸|冻结|解封|限制登录|账号异常)/.test(String(msg.text || ''))
      if (hit) alert('收到疑似账号安全通知，请到 QQ 客户端核实。')
      return false
    })

    // 只统计真实网关确认过的消息，改写前的 send 事件还可能被捕获、拦截或丢弃。
    api.on('onebot/sent', () => {
      if (!watching()) return
      const s = load()
      s.sentByMinute ||= {}
      const key = String(Math.floor(Date.now() / 60000))
      s.sentByMinute[key] = (s.sentByMinute[key] || 0) + 1
      const keys = Object.keys(s.sentByMinute).sort().slice(-10)
      s.sentByMinute = Object.fromEntries(keys.map((k) => [k, s.sentByMinute[k]]))
      const limit = Number(api.settings().rateWarnPerMinute || 12)
      const now = s.sentByMinute[key]
      if (now === limit && Date.now() - (s.rateWarnedAt || 0) > 10 * 60_000) {
        s.rateWarnedAt = Date.now()
        save(s)
        alert(`发送太快：这一分钟已经 ${now} 条，注意风控`, 'receipt')
        return undefined
      }
      save(s)
      return undefined
    })

    async function check() {
      if (!watching()) return
      const s = load()
      const today = dayKey()
      if (s.day !== today) {
        s.day = today
        s.offlineCount = 0
        s.offlineSince = 0
        s.alerts = []
        save(s)
      }
      let online = false
      try {
        const r = await api.onebot('get_status', {})
        online = Boolean(r && (r.online !== false))
      } catch (error) {
        online = false
      }
      if (!watching()) return
      if (online) {
        try {
          const info = await api.onebot('get_login_info', {})
          if (!watching()) return
          const uid = String(info?.user_id || '')
          const want = String(api.config().botQQ || '')
          const s2 = load()
          if (want && uid && uid !== want && Date.now() - (s2.wrongAccountAt || 0) > 30 * 60_000) {
            s2.wrongAccountAt = Date.now()
            save(s2)
            alert('当前登录的是 ' + uid + '，不是大肥鱼号（' + want + '），请马上换号')
          }
        } catch (error) {}
      }
      if (!watching()) return
      const next = load()
      if (online) {
        if (next.offlineSince) {
          const mins = Math.round((Date.now() - next.offlineSince) / 60000)
          next.lastOfflineMinutes = mins
          next.offlineSince = 0
          api.log.info(`账号恢复在线，这次掉了约 ${mins} 分钟`)
        }
        next.lastOnlineAt = Date.now()
      } else {
        if (!next.offlineSince) {
          next.offlineSince = Date.now()
          next.offlineCount = (next.offlineCount || 0) + 1
          api.log.warn(`账号离线（今天第 ${next.offlineCount} 次）`)
        }
      }
      save(next)
    }

    const mins = Math.max(1, Number(api.settings().checkMinutes || 5))
    api.every(mins * 60_000, check, '账号在线检查')
    check().catch(() => {})

    api.command({
      name: '账号',
      desc: '看机器人号今天掉线几次、最近有没有安全提醒',
      run: async (_arg, msg) => {
        if (!owner() || msg?.kind !== 'private' || String(msg.userId) !== owner() || msg.chatId !== 'private:' + owner()) return '请在主人私聊使用。'
        const s = load()
        const mins = s.offlineSince ? Math.round((Date.now() - s.offlineSince) / 60000) : 0
        return [
          `今天离线 ${s.offlineCount || 0} 次`,
          s.offlineSince ? `当前离线中，已 ${mins} 分钟` : '当前在线',
          s.alerts?.length ? `最近提醒：${alertSummary(s.alerts.at(-1)).slice(0, 60)}` : '没有安全提醒',
        ].join('；')
      },
    })

    api.route('/status', async () => {
      const s = load()
      return {
        ok: true,
        online: !s.offlineSince,
        offlineCountToday: s.offlineCount || 0,
        offlineMinutes: s.offlineSince ? Math.round((Date.now() - s.offlineSince) / 60000) : 0,
        lastOfflineMinutes: s.lastOfflineMinutes || 0,
        lastOnlineAt: s.lastOnlineAt || 0,
        alerts: (s.alerts || []).slice(-10).map(a => ({at:a.at, text:alertSummary(a)})),
      }
    })

    api.log.info('账号监测已挂上（在线状态 / 掉线 / 安全提醒 / 发送速率）')
    return {}
  },
}
