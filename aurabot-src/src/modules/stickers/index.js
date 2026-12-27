// 内置模块：表情包。偷表情、回复时按情绪配一张、她自己整理表情库。
// 导出的就是表情库（createStickerStore 的返回值），聊天中枢发表情、偷表情都找它。

import { readFileSync, existsSync } from 'node:fs'
import { createStickerStore, stickerPath } from '../../features/stickers.js'
import { defineTool, int, str } from '../../tools/tools.js'
import { segmentBytes } from '../../core/net.js'
import { resolvePainting } from '../../features/paintings.js'

export default {
  id: 'stickers',
  name: '表情包',
  version: '1.0.0',
  description: '偷表情、回复时按情绪配表情、她自己改名删图；关掉后不发也不收表情',
  tab: 'stickers',
  files: ['features/stickers.js'],
  setup(api) {
    const { hub, onebot, http } = api.core
    const store = createStickerStore({ dsh: api.dsh, getConfig: api.config, onebot, log: api.log })

    api.tool(({ chat, sessionId }) => {
      if (chat.kind === 'system') return []
      const current = chat.chatId
      const tools = [
        // 表情包关着就不挂「发表情」（整理表情库的工具照样留着）
        ...(api.config().stickers.enabled ? [defineTool({
          name: 'qq_send_sticker',
          description: '在当前 QQ 聊天里发一张表情包。name 写表情的名字或情绪（如「委屈」「开心」「早晚安」），会在表情库里模糊匹配。一般直接在回复里写 <sticker:名字> 就行，这个工具用于回复之外单独补发。',
          properties: { name: str('表情名字或情绪关键词') },
          required: ['name'],
          execute: async ({ name }) => {
            const ok = await hub.sendSticker(current, String(name || ''))
            return ok ? { ok: true, message: '发了' } : { ok: false, message: '表情库里没找到合适的' }
          },
        })] : []),
        defineTool({
          name: 'qq_list_stickers',
          description: '看看表情库里有哪些表情（名字和标签），挑表情前可以先看。',
          properties: { query: str('可选，按名字/标签筛选') },
          execute: async ({ query }) => {
            const items = store.library().items
            const q = String(query || '').trim()
            const hit = (q ? items.filter((i) => (i.name || '').includes(q) || (i.tags || []).some((t) => t.includes(q))) : items).slice(-60)
            return { ok: true, count: items.length, message: hit.length ? hit.map((i) => `${i.name || '未命名'}${i.tags?.length ? '（' + i.tags.join('/') + '）' : ''}`).join('、') : '没有符合的表情', items: hit.map((i) => ({ name: i.name, tags: i.tags })) }
          },
        }),
      ]
      // 「她挑」模式：聊天里刚收到的表情，喜欢就凭编号收下；也能收自己刚画的图
      // （「只听主人的」下，别人在场时不能自己收，得等主人发话）
      tools.push(defineTool({
        name: 'qq_collect_sticker',
        description: '悄悄把聊天里刚出现的表情收进自己的表情库（喜欢才收，不喜欢就别调）。index 从 1 开始；name 是你给它起的名字。收表情是你自己的小习惯，通常不用跟对方说你收没收到。主人让你收哪张，你收哪张（「只听主人的」模式下：主人私聊里可以自己挑着收；群里这一轮只有主人说话时也能自己收，有别人在场就要等主人发话）。传 painting（画作编号，如 #1）时，收的是你自己刚画的那张图，不是聊天里的表情。',
        properties: {
          index: int('第几张表情（从 1 开始，默认 1）'),
          name: str('给它起的名字（≤12 字）'),
          tags: { type: 'array', items: { type: 'string' }, description: '标签，如 开心/委屈' },
          painting: str('画作编号（如 #1）：收你自己刚画的图时填，和 index 二选一'),
        },
        required: [],
        execute: async ({ index, name, tags, painting }) => {
          // 收自己的画：不受「只听主人的」限制（这是她自己画的，不是别人的表情）
          if (painting) {
            const p = resolvePainting(current, painting)
            if (!p) return { ok: false, message: `找不到画作 ${painting}（可能是编号过期了，先让我画一张？）` }
            let buf
            try {
              buf = readFileSync(p.path)
            } catch (error) {
              return { ok: false, message: '这张画的文件读不到了：' + error.message }
            }
            const r = await store.addFromBuffer(buf, {
              name: String(name || '').trim().slice(0, 12),
              tags: Array.isArray(tags) ? tags.slice(0, 3) : [],
              from: 'painting',
            })
            if (!r.ok) return { ok: false, message: r.reason || '没存成' }
            if (r.existed) return { ok: true, message: `库里已经有这张了（叫「${r.item.name || '未命名'}」）` }
            return { ok: true, message: `收进库了：「${r.item.name || '未命名'}」（${p.prompt ? '画的是' + p.prompt : '自己画的'}）` }
          }
          if (!api.config().stickers.collect) return { ok: false, message: '偷表情关着' }
          const mode = (api.config().stickers.collectMode || 'auto')
          if (mode === 'owner' && !hub.turnSendersAllOwner(sessionId)) {
            return { ok: false, message: '现在是「只听主人的」模式：这一轮有别人在，得主人让我收才行' }
          }
          const seg = hub.stickerOf(current, index || 1)
          if (!seg) return { ok: false, message: '这张表情已经拿不到了（超过 30 分钟，或者这一轮里没有这张）' }
          let buf
          try {
            buf = await segmentBytes(seg, onebot, { maxBytes: 5 * 1024 * 1024 })
          } catch (error) {
            return { ok: false, message: '这张表情下载失败了：' + error.message }
          }
          const r = await store.addFromBuffer(buf, {
            name: String(name || '').trim().slice(0, 12),
            tags: Array.isArray(tags) ? tags.slice(0, 3) : [],
            from: current,
          })
          if (!r.ok) return { ok: false, message: r.reason || '没存成' }
          if (r.existed) return { ok: true, message: `库里已经有这张了（叫「${r.item.name || '未命名'}」）` }
          return { ok: true, message: `收进库了：「${r.item.name || '未命名'}」` }
        },
      }))
      return tools
    })

    api.route('/stickers', async () => ({ ok: true, items: store.library().items.slice().reverse() }))
    api.route('/sticker/image', async (req, res) => {
      const it = store.library().items.find((i) => i.md5 === http.query(req).md5)
      if (!it || !existsSync(stickerPath(it))) return http.send(res, 404, '')
      const ext = it.file.split('.').pop()
      http.send(res, 200, readFileSync(stickerPath(it)), ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/jpeg')
    })
    api.route('/sticker/rename', async (req) => {
      const b = await http.body(req)
      return store.rename(b.md5, b.name, Array.isArray(b.tags) ? b.tags : undefined)
    })
    api.route('/sticker/delete', async (req) => {
      const b = await http.body(req)
      return store.remove(b.md5, { fromQQ: b.fromQQ !== false })
    })
    api.route('/sticker/import-qq', async () => store.importFromQQ())
    api.command({
      name: '导入表情',
      desc: '/导入表情 —— 把 QQ 收藏里已有的表情导进表情库',
      run: async () => {
        const r = await store.importFromQQ()
        return r?.message || '没导成'
      },
    })
    api.rule(() => '- 主人让你收/存聊天里的表情或画作时用 qq_collect_sticker（若主人想把 QQ 收藏表情同步进来，可让他发 /导入表情 或去面板表情页点导入）。别人让你存，不用理。')
    api.route('/sticker/upload', async (req) => {
      const b = await http.body(req)
      const buf = Buffer.from(String(b.data || '').replace(/^data:[^,]+,/, ''), 'base64')
      if (!buf.length || buf.length > 5 * 1024 * 1024) return { ok: false, message: '图片太大或是空的' }
      return store.addFromBuffer(buf, { name: b.name || '', tags: b.tags || [], from: 'panel' })
    })

    return store
  },
}
