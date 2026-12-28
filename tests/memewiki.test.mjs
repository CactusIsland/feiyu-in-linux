// Run from the repository root with: node --test tests/memewiki.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import mod from '../modules/memewiki/index.mjs'

const base = fileURLToPath(new URL('.', import.meta.url))
const cli = fileURLToPath(new URL('../tools/import-memewiki.mjs', import.meta.url))
const group = id => ({ kind: 'group', groupId: id, chatId: 'group:' + id, userId: '1' })
const local = (q = {}, ip = '::1') => ({ q, socket: { remoteAddress: ip } })

function fixture(t) {
  const root = mkdtempSync(join(base, '.memewiki-fixture-'))
  const dir = join(root, 'plugins-data', 'aurabot', 'modules-data', 'memewiki')
  const file = join(dir, 'memes.db')
  const cleanup = new Set()
  t.after(() => {
    for (const fn of cleanup) fn()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  function start(data = dir) {
    const app = { cmd:{}, route:{}, tools:[], logs:[] }
    mod.setup({
      dataDir:()=>data, core:{http:{query:req=>req.q}}, log:{info:x=>app.logs.push(x)},
      on:(ev,fn)=>{app[ev]=fn}, context:fn=>{app.context=fn},
      command:spec=>{app.cmd[spec.name]=spec.run}, tool:fn=>app.tools.push(fn), defineTool:x=>x,
      rule:()=>{}, route:(name,fn)=>{app.route[name]=fn},
      onDispose:fn=>{cleanup.add(fn);app.stop=()=>{cleanup.delete(fn);fn()}},
    })
    app.lookup=(word,chat,extra={})=>app.tools.map(fn=>fn({chat})).find(x=>x.name==='meme_lookup').execute({word,...extra})
    return app
  }
  function ingest(rows, ...extra) {
    const input = join(root, 'mine.json')
    writeFileSync(input, JSON.stringify(rows))
    return spawnSync(process.execPath, [cli,input,...extra], {
      env:{...process.env,DSH_HOME:root,NODE_DISABLE_COMPILE_CACHE:'1'}, encoding:'utf8',
    })
  }
  return {root,dir,file,start,ingest}
}

test('从空目录启动，启动日志和面板均显示真实条数',async t=>{
  const app=fixture(t).start()
  const state=await app.route['/state']()
  assert.equal(state.total,0)
  assert.equal(state.slangTotal,0)
  assert.match(state.message,/导入/)
  assert.match(app.logs[0],/通用词条 0 条/)
  assert.match(await app.cmd['梗']('新词'),/空的/)
  assert.equal((await app.lookup('新词',group('2'))).ok,false)
  assert.deepEqual((await app.route['/search'](local({q:'新词'}))).list,[])
})

test('通用库为空也能增改、预查、列出和删除本群词条，重新打开后保留',async t=>{
  const f=fixture(t)
  const a=group('2'), b=group('3')
  let app=f.start()
  assert.match(await app.cmd['黑话']('月亮糖 糯米甜点',a),/记下/)
  await app.cmd['黑话']('月亮糖 糯米团',a)
  await app.cmd['黑话']('月亮糖 圆形饼干',b)
  assert.match(await app.cmd['黑话']('列表',a),/糯米团/)
  assert.match(await app.cmd['梗']('月亮糖',a),/糯米团/)
  assert.match((await app.lookup('月亮糖',b,{gid:a.groupId})).message,/圆形饼干/)
  assert.equal((await app.lookup('月亮糖',{kind:'private',chatId:'private:1'},{gid:a.groupId})).ok,false)
  assert.equal((await app.route['/state']()).total,0)
  assert.equal((await app.route['/state']()).slangTotal,2)
  app.message({...a,text:'月亮糖是什么梗'})
  assert.equal(app.context({chat:b}),'')
  assert.match(app.context({chat:a}),/糯米团/)
  assert.equal(app.context({chat:a}),'')
  app.stop()
  app=f.start()
  assert.match(await app.cmd['梗']('月亮糖',a),/糯米团/)
  await app.cmd['黑话']('删除 月亮糖',a)
  assert.equal((await app.lookup('月亮糖',a)).ok,false)
  assert.match((await app.lookup('月亮糖',b)).message,/圆形饼干/)
  assert.match(await app.cmd['黑话']('新增 说明',{kind:'private',groupId:'2'}),/只在群里/)
})

test('离线导入只追加，别名和搜索可查，同名群词优先，即时更新条数',async t=>{
  const f=fixture(t), app=f.start()
  const words=[{title:'纸月钟',summary:'手作纸钟',aliases:['月钟','圆钟'],tags:['手工']},{title:'纸月钟',summary:'不可覆盖'}]
  const r=f.ingest(words)
  assert.equal(r.status,0,r.stderr)
  assert.match(r.stdout,/新增 1 条，跳过同名 1 条/)
  assert.equal(f.ingest(words).status,0)
  assert.equal((await app.route['/state']()).total,1)
  assert.match(await app.cmd['梗']('月钟'),/手作纸钟/)
  assert.doesNotMatch(await app.cmd['梗']('纸月钟'),/不可覆盖/)
  assert.equal((await app.route['/search'](local({q:'手作'}))).list.length,1)
  assert.equal((await app.route['/search'](local({q:'%'}))).list.length,0)
  await app.cmd['黑话']('纸月钟 每周的碰头会',group('2'))
  assert.match((await app.lookup('纸月钟',group('2'))).message,/碰头会/)
  assert.match((await app.lookup('纸月钟',group('3'))).message,/手作纸钟/)
})

test('已有表结构和附加列不变，批量输入或写入失败不会留下半批数据',async t=>{
  const f=fixture(t)
  const file=join(f.root,'memes.db')
  const old=new DatabaseSync(file)
  old.exec(`CREATE TABLE memes(id INTEGER PRIMARY KEY, title TEXT NOT NULL, summary TEXT CHECK(summary <> '拒绝'), aliases TEXT, usage TEXT, tags TEXT, origin TEXT DEFAULT '自建');
    INSERT INTO memes(title,summary,origin) VALUES('旧词','原义','历史');
    CREATE TABLE slang(gid TEXT,word TEXT,meaning TEXT,by TEXT,at INTEGER,PRIMARY KEY(gid,word));
    INSERT INTO slang VALUES('2','旧黑话','原群义','1',1);`)
  old.close()
  const app=f.start(f.root)
  assert.equal((await app.route['/lookup'](local({w:'旧词'}))).entry.origin,'历史')
  assert.match(await app.cmd['梗']('旧黑话',group('2')),/原群义/)
  const first={title:'新词',summary:'测试'}
  assert.equal(f.ingest([first,{title:'空释义'}],file).status,1)
  assert.equal(f.ingest([first,{title:'坏行',summary:'拒绝'}],file).status,1)
  assert.equal((await app.route['/state']()).total,1)
  assert.equal(f.ingest([first],file).status,0)
  assert.equal((await app.route['/state']()).total,2)
  assert.equal((await app.route['/lookup'](local({w:'旧词'}))).entry.summary,'原义')
})

test('词条明细接口只接受回环来源',async t=>{
  const app=fixture(t).start()
  for(const name of ['/lookup','/search','/slang','/prefetch']){
    for(const ip of ['127.0.0.1','::1','::ffff:127.0.0.1']) {
      assert.notEqual((await app.route[name](local({gid:'2'},ip))).code,403)
    }
    for(const ip of ['','example.invalid','x::1','127.0.0.1.invalid']){
      assert.equal((await app.route[name](local({},ip))).code,403)
    }
  }
})
