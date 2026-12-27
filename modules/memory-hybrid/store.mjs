// memory-hybrid / store.mjs
//
// SQLite + FTS5 + Float32 向量混合检索引擎（不依赖 Aurabot API，可独立单元测试）。
//
// 设计要点：
// - docs 表与标准 FTS5 表 docs_fts 按 rowid (docs.id) 一一对应，支持 O(1) 增删改不报错；
// - 向量用 L2 归一化 Float32Array BLOB 存储（512 维仅 2KB/条），按安全作用域先用 SQL 过滤再算点积；
// - RRF（Reciprocal Rank Fusion）融合 FTS5 分词排名与向量语义排名，无 API Key 或离线时自动退化为纯 FTS5。

import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { performance } from 'node:perf_hooks'

const SEG = new Intl.Segmenter('zh', { granularity: 'word' })

export function segmentWords(text) {
  const out = []
  const s = String(text || '')
  if (!s) return out
  for (const part of SEG.segment(s)) if (part.isWordLike) out.push(part.segment)
  return out
}

export function toFtsText(text) {
  const seen = new Set()
  const words = []
  for (const w of segmentWords(text)) {
    const k = w.toLowerCase()
    if (!k || seen.has(k)) continue
    seen.add(k)
    words.push(k)
  }
  return words.join(' ')
}

export function sha1(s) {
  return createHash('sha1').update(String(s || '')).digest('hex')
}

export function normalizeVec(arr) {
  if (!arr || !arr.length) return null
  let norm = 0
  for (let i = 0; i < arr.length; i++) norm += Number(arr[i]) * Number(arr[i])
  const inv = norm > 0 ? 1 / Math.sqrt(norm) : 0
  if (!inv) return null
  const out = new Float32Array(arr.length)
  for (let i = 0; i < arr.length; i++) out[i] = Number(arr[i]) * inv
  return Buffer.from(out.buffer)
}

export function dotVec(queryF32, blobBuf) {
  if (!queryF32 || !blobBuf || !blobBuf.length) return 0
  const bytes = blobBuf.byteLength
  if (bytes !== queryF32.byteLength) return 0
  let v
  if (blobBuf.byteOffset % 4 === 0) {
    v = new Float32Array(blobBuf.buffer, blobBuf.byteOffset, bytes / 4)
  } else {
    const copy = new Uint8Array(blobBuf)
    v = new Float32Array(copy.buffer)
  }
  let s = 0
  for (let i = 0; i < queryF32.length; i++) s += queryF32[i] * v[i]
  return s
}

function fixMode(dbPath) {
  for (const p of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try { if (existsSync(p)) chmodSync(p, 0o640) } catch {}
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS docs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  docKey     TEXT    NOT NULL UNIQUE,
  kind       TEXT    NOT NULL,
  refId      TEXT    NOT NULL DEFAULT '',
  chatId     TEXT    NOT NULL DEFAULT '',
  ownerOnly  INTEGER NOT NULL DEFAULT 0,
  publicOk   INTEGER NOT NULL DEFAULT 0,
  aboutName  TEXT    NOT NULL DEFAULT '',
  title      TEXT    NOT NULL DEFAULT '',
  text       TEXT    NOT NULL,
  metaJson   TEXT    NOT NULL DEFAULT '{}',
  at         INTEGER NOT NULL DEFAULT 0,
  importance REAL    NOT NULL DEFAULT 0.5,
  textHash   TEXT    NOT NULL,
  vec        BLOB,
  vecModel   TEXT    NOT NULL DEFAULT '',
  embedOk    INTEGER NOT NULL DEFAULT 1,
  updatedAt  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS docs_kind_at ON docs(kind, at DESC);
CREATE INDEX IF NOT EXISTS docs_scope ON docs(ownerOnly, publicOk, chatId);
CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(ftsText);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

export function openHybridStore(dbPath) {
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o750 })
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA temp_store = MEMORY')
  db.exec(SCHEMA)
  const cols = db.prepare('PRAGMA table_info(docs)').all().map((r) => r.name)
  if (!cols.includes('embedOk')) {
    db.exec('ALTER TABLE docs ADD COLUMN embedOk INTEGER NOT NULL DEFAULT 1')
  }
  fixMode(dbPath)

  const stmt = {
    getAllKeys: db.prepare('SELECT id, docKey, kind, refId, at, importance, metaJson, textHash FROM docs'),
    updateMeta: db.prepare('UPDATE docs SET refId=?, at=?, importance=?, metaJson=?, updatedAt=? WHERE id=?'),
    insertDoc: db.prepare(`
      INSERT INTO docs(docKey, kind, refId, chatId, ownerOnly, publicOk, aboutName, title, text, metaJson, at, importance, textHash, vec, vecModel, embedOk, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', ?, ?)
    `),
    updateDoc: db.prepare(`
      UPDATE docs SET
        kind = ?, refId = ?, chatId = ?, ownerOnly = ?, publicOk = ?, aboutName = ?, title = ?,
        text = ?, metaJson = ?, at = ?, importance = ?, textHash = ?, vec = NULL, vecModel = '', embedOk = ?, updatedAt = ?
      WHERE id = ?
    `),
    deleteDoc: db.prepare('DELETE FROM docs WHERE id = ?'),
    insertFts: db.prepare('INSERT INTO docs_fts(rowid, ftsText) VALUES (?, ?)'),
    deleteFts: db.prepare('DELETE FROM docs_fts WHERE rowid = ?'),
    updateVec: db.prepare('UPDATE docs SET vec = ?, vecModel = ?, updatedAt = ? WHERE id = ? AND textHash = ? AND embedOk = 1'),
    updateScope: db.prepare('UPDATE docs SET chatId=?, ownerOnly=?, publicOk=?, textHash=?, refId=?, at=?, importance=?, metaJson=?, updatedAt=? WHERE id=? AND embedOk=? AND kind=? AND title=? AND aboutName=? AND text=?'),
    pendingEmbeds: db.prepare(`
      SELECT id, docKey, kind, title, aboutName, text, textHash FROM docs
      WHERE vec IS NULL AND embedOk = 1
      ORDER BY CASE WHEN kind IN ('hot','cold','fact','bili','scholar','vision') THEN 0 ELSE 1 END, importance DESC, at DESC
      LIMIT ?
    `),
    countMissingVec: db.prepare('SELECT COUNT(*) AS n FROM docs WHERE vec IS NULL AND embedOk = 1'),
    countAll: db.prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN vec IS NOT NULL THEN 1 ELSE 0 END) AS withVec, SUM(CASE WHEN embedOk = 1 THEN 1 ELSE 0 END) AS embeddable FROM docs'),
    byKind: db.prepare('SELECT kind, COUNT(*) AS n, SUM(CASE WHEN vec IS NOT NULL THEN 1 ELSE 0 END) AS vecN, SUM(CASE WHEN embedOk = 1 THEN 1 ELSE 0 END) AS embeddableN FROM docs GROUP BY kind ORDER BY n DESC'),
    resetMismatchedVecs: db.prepare("UPDATE docs SET vec = NULL, vecModel = '' WHERE vec IS NOT NULL AND (embedOk = 0 OR vecModel != ?)"),
    getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
    setMeta: db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
  }

  function dbBytes() {
    let n = 0
    for (const p of [dbPath, `${dbPath}-wal`]) {
      try { n += statSync(p).size } catch {}
    }
    return n
  }

  function state() {
    const c = stmt.countAll.get() || { total: 0, withVec: 0, embeddable: 0 }
    const total = Number(c.total || 0)
    const pending = Number(stmt.countMissingVec.get()?.n || 0)
    return {
      total,
      withVec: Number(c.withVec || 0),
      embeddable: Number(c.embeddable || 0),
      pending,
      dbBytes: dbBytes(),
      vecModel: String(stmt.getMeta.get('vecModel')?.value || ''),
      vecLimit: 10000,
      nearLimit: total >= 8000,
      byKind: stmt.byKind.all().map((r) => ({ kind: r.kind, count: Number(r.n), withVec: Number(r.vecN || 0), embeddable: Number(r.embeddableN || 0) })),
      lastSyncAt: Number(stmt.getMeta.get('lastSyncAt')?.value || 0),
      lastEmbedAt: Number(stmt.getMeta.get('lastEmbedAt')?.value || 0),
      lastError: String(stmt.getMeta.get('lastError')?.value || ''),
    }
  }

  function ensureVecModel(vecModel = 'text-embedding-v4') {
    const m = String(vecModel || '').trim()
    if (!m) return { cleared: 0 }
    const info = stmt.resetMismatchedVecs.run(m)
    stmt.setMeta.run('vecModel', m)
    fixMode(dbPath)
    return { cleared: Number(info?.changes || 0) }
  }

  function syncTextIndex(items, syncKinds = null) {
    const existing = new Map()
    for (const r of stmt.getAllKeys.all()) existing.set(r.docKey, r)

    const kindSet = Array.isArray(syncKinds) ? new Set(syncKinds) : null
    const keepKeys = new Set()
    const now = Date.now()
    let inserted = 0
    let updated = 0
    let deleted = 0

    db.exec('BEGIN IMMEDIATE')
    try {
      for (const item of items) {
        if (!item || !item.docKey || !item.text) continue
        const kStr = String(item.kind || 'hot')
        if (kindSet && !kindSet.has(kStr)) continue
        keepKeys.add(item.docKey)
        const embedOk = item.embedOk === 0 || item.embedOk === false ? 0 : 1
        const searchable = [item.title, item.aboutName, item.text].filter(Boolean).join(' ')
        const textHash = sha1(`${kStr}|${item.chatId || ''}|${item.ownerOnly ? 1 : 0}|${item.publicOk ? 1 : 0}|${embedOk}|${searchable}`)
        const prev = existing.get(item.docKey)
        const metaJson = JSON.stringify(item.meta || {})
        const stamp = Number(item.at) || 0
        const importance = Number.isFinite(item.importance) ? item.importance : 0.5
        if (prev && prev.textHash === textHash) {
          // A corrected date, citation or priority changes ranking but not the text embedding.
          if (prev.at !== stamp || prev.metaJson !== metaJson || prev.importance !== importance || prev.refId !== String(item.refId || '')) {
            stmt.updateMeta.run(String(item.refId || ''), stamp, importance, metaJson, now, prev.id)
            updated++
          }
          continue
        }
        if (prev && stmt.updateScope.run(String(item.chatId||''),item.ownerOnly?1:0,item.publicOk?1:0,textHash,
          String(item.refId||''),stamp,importance,metaJson,now,prev.id,embedOk,kStr,
          String(item.title||''),String(item.aboutName||''),String(item.text||'')).changes) {
          updated++
          continue
        }
        const fts = toFtsText(searchable)
        if (!prev) {
          const info = stmt.insertDoc.run(
            item.docKey,
            kStr,
            String(item.refId || ''),
            String(item.chatId || ''),
            item.ownerOnly ? 1 : 0,
            item.publicOk ? 1 : 0,
            String(item.aboutName || ''),
            String(item.title || ''),
            String(item.text || ''),
            metaJson,
            stamp,
            importance,
            textHash,
            embedOk,
            now,
          )
          if (fts) stmt.insertFts.run(Number(info.lastInsertRowid), fts)
          inserted++
        } else {
          stmt.updateDoc.run(
            kStr,
            String(item.refId || ''),
            String(item.chatId || ''),
            item.ownerOnly ? 1 : 0,
            item.publicOk ? 1 : 0,
            String(item.aboutName || ''),
            String(item.title || ''),
            String(item.text || ''),
            metaJson,
            stamp,
            importance,
            textHash,
            embedOk,
            now,
            prev.id,
          )
          stmt.deleteFts.run(prev.id)
          if (fts) stmt.insertFts.run(prev.id, fts)
          updated++
        }
      }

      for (const [key, prev] of existing) {
        if (keepKeys.has(key)) continue
        if (kindSet && !kindSet.has(prev.kind)) continue
        stmt.deleteFts.run(prev.id)
        stmt.deleteDoc.run(prev.id)
        deleted++
      }

      stmt.setMeta.run('lastSyncAt', String(now))
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch {}
      throw error
    }
    fixMode(dbPath)
    return { inserted, updated, deleted, total: keepKeys.size }
  }

  async function backfillEmbeddings(embedBatchFn, { vecModel = 'text-embedding-v4', maxPerRun = 40, batchSize = 10 } = {}) {
    if (typeof embedBatchFn !== 'function') return { embedded: 0, error: '' }
    const todo = stmt.pendingEmbeds.all(maxPerRun)
    if (!todo.length) return { embedded: 0, error: '' }

    let embedded = 0
    let lastError = ''
    for (let i = 0; i < todo.length; i += batchSize) {
      const batch = todo.slice(i, i + batchSize)
      const texts = batch.map((r) => [r.title, r.aboutName, r.text].filter(Boolean).join(' · ').slice(0, 1200))
      try {
        const vecs = await embedBatchFn(texts)
        if (!Array.isArray(vecs) || vecs.length !== batch.length) {
          throw new Error('embedding 数量不匹配')
        }
        const now = Date.now()
        db.exec('BEGIN IMMEDIATE')
        try {
          for (let j = 0; j < batch.length; j++) {
            const blob = normalizeVec(vecs[j])
            if (!blob) continue
            const applied=stmt.updateVec.run(blob,vecModel,now,batch[j].id,batch[j].textHash)
            if (applied.changes) embedded++
          }
          stmt.setMeta.run('lastEmbedAt', String(now))
          stmt.setMeta.run('lastError', '')
          db.exec('COMMIT')
        } catch (err) {
          try { db.exec('ROLLBACK') } catch {}
          throw err
        }
      } catch (err) {
        lastError = String(err?.message || err).slice(0, 240)
        try { stmt.setMeta.run('lastError', lastError) } catch {}
        break
      }
    }
    fixMode(dbPath)
    const pending = Number(stmt.countMissingVec.get()?.n || 0)
    return { embedded, pending, error: lastError }
  }

  function scopeClause({ ownerMode, chatId, kinds, since, until }) {
    const clauses = []
    const params = []
    if (!ownerMode) {
      const cid = String(chatId || '')
      if (!cid) return { sql: '1=0', params: [] }
      clauses.push('d.ownerOnly = 0 AND (d.publicOk = 1 OR d.chatId = ?)')
      params.push(cid)
    }
    if (Array.isArray(kinds) && kinds.length) {
      clauses.push(`d.kind IN (${kinds.map(() => '?').join(',')})`)
      params.push(...kinds)
    }
    if (since > 0) {
      clauses.push('d.at >= ?')
      params.push(since)
    }
    if (until > 0) {
      clauses.push('d.at < ?')
      params.push(until)
    }
    return { sql: clauses.length ? clauses.join(' AND ') : '1=1', params }
  }

  function ftsSearch({ query, tokens, scope, fetchN = 24 }) {
    if (!tokens.length) return []
    const run = (matchExpr) => {
      const sql = `
        SELECT d.id, d.docKey, d.kind, d.refId, d.chatId, d.aboutName, d.title, d.text, d.metaJson, d.at, d.importance
        FROM docs_fts JOIN docs d ON d.id = docs_fts.rowid
        WHERE docs_fts MATCH ? AND (${scope.sql})
      ORDER BY bm25(docs_fts), d.at DESC, d.id DESC
        LIMIT ?
      `
      return db.prepare(sql).all(matchExpr, ...scope.params, fetchN)
    }

    const andExpr = tokens.map((t) => `"${t.replace(/"/g, '""')}"${t.length >= 2 ? '*' : ''}`).join(' ')
    let rows = run(andExpr)
    if (!rows.length && tokens.length > 1) {
      const orExpr = tokens.map((t) => `"${t.replace(/"/g, '""')}"${t.length >= 2 ? '*' : ''}`).join(' OR ')
      const cand = run(orExpr)
      const need = Math.max(2, Math.ceil(tokens.length / 2))
      rows = cand.filter((r) => {
        const hay = `${r.title} ${r.aboutName} ${r.text}`.toLowerCase()
        let hit = 0
        for (const tok of tokens) if (hay.includes(tok)) hit++
        return hit >= need
      })
    }
    return rows
  }

  function vectorSearch({ queryVec, scope, fetchN = 24, minCos = 0.34 }) {
    if (!queryVec || !queryVec.length) return []
    const qF32 = queryVec instanceof Float32Array ? queryVec : new Float32Array(queryVec)
    // Score vectors inside the allowed scope, retaining only a bounded set of ids.
    // Document bodies and metadata are fetched once, only for the final shortlist.
    const vectors=db.prepare('SELECT d.id, d.vec FROM docs d WHERE d.vec IS NOT NULL AND ('+scope.sql+')')
    const top=[]
    const rank=(a,b)=>b.cos-a.cos||a.id-b.id
    for (const row of vectors.iterate(...scope.params)) {
      const cos=dotVec(qF32,row.vec)
      if (!Number.isFinite(cos) || cos<minCos) continue
      if (top.length===fetchN && (cos<top.at(-1).cos || (cos===top.at(-1).cos && row.id>top.at(-1).id))) continue
      top.push({id:row.id,cos})
      top.sort(rank)
      if (top.length>fetchN) top.pop()
    }
    if (!top.length) return []
    const sql='SELECT d.id, d.docKey, d.kind, d.refId, d.chatId, d.aboutName, d.title, d.text, d.metaJson, d.at, d.importance FROM docs d WHERE ('+scope.sql+') AND d.id IN ('+top.map(()=>'?').join(',')+')'
    const docs=new Map(db.prepare(sql).all(...scope.params,...top.map(x=>x.id)).map(row=>[row.id,row]))
    return top.filter(x=>docs.has(x.id)).map(x=>({row:docs.get(x.id),cos:x.cos}))
  }

  function search({ query, topicQ = '', queryVec = null, kinds = null, chatId = '', ownerMode = false, days = 0, from = 0, until = 0, now = Date.now(), limit = 6, minCos = 0.44, pureVecMinCos = 0.49 }) {
    const t0 = performance.now()
    const since = Math.max(Number(from)||0,days > 0 ? now - days * 86_400_000 : 0)
    const scope = scopeClause({ ownerMode, chatId, kinds, since, until })
    if (scope.sql === '1=0') return { items: [], tookMs: 0, ftsHits: 0, vecHits: 0 }

    const qText = String(topicQ || query || '').trim()
    const tokens = [...new Set(segmentWords(qText).map((w) => w.toLowerCase()).filter(Boolean))].slice(0, 12)
    const max = Math.max(1, Math.min(20, Number(limit) || 6))
    const fetchN = Math.max(24, max * 3)

    const ftsRows = ftsSearch({ query: qText, tokens, scope, fetchN })
    const vecHits = vectorSearch({ queryVec, scope, fetchN, minCos })

    const byId = new Map()
    ftsRows.forEach((r, idx) => {
      byId.set(r.id, { row: r, ftsRank: idx + 1, vecRank: 0, cos: 0 })
    })
    vecHits.forEach(({ row, cos }, idx) => {
      const cur = byId.get(row.id)
      if (cur) {
        cur.vecRank = idx + 1
        cur.cos = cos
      } else if (cos >= pureVecMinCos) {
        byId.set(row.id, { row, ftsRank: 0, vecRank: idx + 1, cos })
      }
    })

    const scored = []
    for (const entry of byId.values()) {
      const ftsScore = entry.ftsRank ? 1 / (60 + entry.ftsRank) : 0
      const vecScore = entry.vecRank ? 1.25 / (60 + entry.vecRank) : 0
      const imp = Math.max(0, Math.min(1, Number(entry.row.importance ?? 0.5)))
      const rrf = ftsScore + vecScore + 0.0015 * imp
      let meta = {}
      try { meta = JSON.parse(entry.row.metaJson || '{}') } catch {}
      scored.push({
        id: Number(entry.row.id),
        docKey: entry.row.docKey,
        kind: entry.row.kind,
        refId: entry.row.refId,
        chatId: entry.row.chatId,
        aboutName: entry.row.aboutName,
        title: entry.row.title,
        text: entry.row.text,
        meta,
        at: Number(entry.row.at) || 0,
        importance: imp,
        ftsRank: entry.ftsRank,
        vecRank: entry.vecRank,
        cos: Number(entry.cos.toFixed(4)),
        score: Number(rrf.toFixed(6)),
      })
    }

    scored.sort((a, b) => b.score - a.score || b.at - a.at)
    const tookMs = Math.round((performance.now() - t0) * 10) / 10
    return {
      items: scored.slice(0, max),
      tookMs,
      ftsHits: ftsRows.length,
      vecHits: vecHits.length,
    }
  }

  function close() {
    try { db.close() } catch {}
    fixMode(dbPath)
  }

  return { state, syncTextIndex, ensureVecModel, backfillEmbeddings, search, close, dbPath }
}
