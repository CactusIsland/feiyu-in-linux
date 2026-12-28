// Run from the repository root with node --test tests/fishplus/install-config.test.mjs.
// Only the public example is read. Do not load the running service's configuration.
import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeChatModels, resolveChatModel } from '../../aurabot-src/src/chat/chat-model.js'
import { summarize } from '../../tools/check-life.mjs'

const sample = () => JSON.parse(readFileSync(new URL('../../conf/config.example.json', import.meta.url), 'utf8'))
const main = { provider: 'fixture', model: 'main' }
const alternate = { provider: 'fixture', model: 'alternate' }
const dm = { kind: 'private', userId: '1' }
const group = { kind: 'group', groupId: '2' }
const shared = config => summarize({ state: { config } }, Date.UTC(2026, 0, 1)).checks.sharedModel

test('新安装先关闭投递和自动放行，使用 OneBot 网关', () => {
  const cfg = sample()
  assert.equal(cfg.enabled, false)
  assert.equal(cfg.dryRun, true)
  assert.equal(cfg.gateway, 'onebot')
  assert.equal(cfg.ext['auto-allow'].enabled, false)
  assert.equal(cfg.ext['session-budget'].autoRotate, false)
})

test('只切换主模型后，私聊和群聊都继续继承，不受模型列表加载顺序影响', () => {
  const cfg = sample()
  const prior = cfg.model
  cfg.model = { ...prior, ...main }
  cfg.chatModels = normalizeChatModels(cfg.chatModels)
  for (const chat of [dm, group]) {
    for (const available of [null, [], [prior, main]]) {
      // Returning null tells the host to keep its global selection.
      assert.equal(resolveChatModel(cfg, chat, available), null)
    }
  }
  assert.equal(shared(cfg), true)
})

test('已有私聊和群聊的单独选择仍然优先，巡检能提示差异且不改配置', () => {
  const cfg = sample()
  cfg.model = { ...cfg.model, ...main }
  cfg.chatModels = normalizeChatModels({
    privates: { [dm.userId]: alternate },
    groupDefault: alternate,
  })
  const before = JSON.stringify(cfg)
  const available = [main, alternate]
  assert.equal(resolveChatModel(cfg, dm, available).source, 'private')
  assert.equal(resolveChatModel(cfg, group, available).source, 'groupDefault')
  assert.equal(resolveChatModel(cfg, { ...dm, userId: '3' }, available), null)
  assert.equal(shared(cfg), false)
  assert.equal(JSON.stringify(cfg) === before, true)
})
