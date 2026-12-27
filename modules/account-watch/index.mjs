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
  version: '1.0.1',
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
    const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

    const st = load()
    st.day = st.day || dayKey()
    st.offlineCount = st.offlineCount || 0
    st.offlineSince = st.offlineSince || 0
    st.lastOnlineAt = st.lastOnlineAt || 0
    st.sentByMinute = st.sentByMinute || {}
    st.alerts = Array.isArray(st.alerts) ? st.alerts : []
    st.rateWarnedAt = st.rateWarnedAt || 0
    save(st)

    async function alert(text) {
      api.log.warn('[账号监测] ' + text)
      const s = load()
      s.alerts = [...(s.alerts || []), { at: Date.now(), text }].slice(-50)
      save(s)
      if (!api.settings().alertOwner) return
      try {
        await api.onebot('send_private_msg', { user_id: Number(owner()), message: [{ type: 'text', data: { text: '【账号提醒】' + text } }] })
      } catch (error) {
        api.log.debug('提醒主人失败：' + error.message)
      }
    }

    // 安全类消息
    api.on('message', async (msg) => {
      if (!msg) return false
      const who = String(msg.nickname || '') + ' ' + String(msg.userId || '')
      const hit = SECURITY_SENDERS.some((s) => who.toLowerCase().includes(s)) ||
        /(异地登录|异常登录|安全提醒|需要验证|人脸|冻结|解封|限制登录|账号异常)/.test(String(msg.text || ''))
      if (hit) alert('收到疑似安全消息：' + who.trim() + ' → ' + String(msg.text || '').slice(0, 120))
      return false
    })

    // 发送速率
    api.on('send', (message) => {
      const s = load()
      const key = String(Math.floor(Date.now() / 60000))
      s.sentByMinute[key] = (s.sentByMinute[key] || 0) + 1
      const keys = Object.keys(s.sentByMinute).sort().slice(-10)
      s.sentByMinute = Object.fromEntries(keys.map((k) => [k, s.sentByMinute[k]]))
      const limit = Number(api.settings().rateWarnPerMinute || 12)
      const now = s.sentByMinute[key]
      if (now === limit && Date.now() - (s.rateWarnedAt || 0) > 10 * 60_000) {
        s.rateWarnedAt = Date.now()
        save(s)
        alert(`发送太快：这一分钟已经 ${now} 条，注意风控`)
        return undefined
      }
      save(s)
      return undefined
    })

    let timer = null
    async function check() {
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
      if (online) {
        try {
          const info = await api.onebot('get_login_info', {})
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

    const startLoop = () => {
      if (timer) clearInterval(timer)
      const mins = Math.max(1, Number(api.settings().checkMinutes || 5))
      timer = setInterval(() => { check().catch((error) => api.log.debug('检查在线失败：' + error.message)) }, mins * 60_000)
      check().catch(() => {})
    }
    startLoop()

    api.command({
      name: '账号',
      desc: '看机器人号今天掉线几次、最近有没有安全提醒',
      run: async () => {
        const s = load()
        const mins = s.offlineSince ? Math.round((Date.now() - s.offlineSince) / 60000) : 0
        return [
          `今天离线 ${s.offlineCount || 0} 次`,
          s.offlineSince ? `当前离线中，已 ${mins} 分钟` : '当前在线',
          s.alerts?.length ? `最近提醒：${s.alerts.slice(-1)[0].text.slice(0, 60)}` : '没有安全提醒',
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
        alerts: (s.alerts || []).slice(-10),
      }
    })

    api.log.info('账号监测已挂上（在线状态 / 掉线 / 安全提醒 / 发送速率）')
    return {}
  },
}
