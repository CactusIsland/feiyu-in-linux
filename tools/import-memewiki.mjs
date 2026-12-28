// Node 24. Import only the supplied local JSON. Existing titles and group entries are preserved.
import { readFileSync } from 'node:fs'
import { defaultDatabase, openMemewiki } from '../modules/memewiki/index.mjs'

const usage = '用法：node tools/import-memewiki.mjs <本地词条.json> [memes.db 路径]'

function parseEntry(row, index) {
  const field = (key, required = false) => {
    let value = row?.[key] ?? ''
    if (['aliases', 'tags'].includes(key) && Array.isArray(value) && value.every(s => typeof s === 'string')) {
      value = value.map(s => s.trim()).filter(Boolean).join('、')
    }
    if (typeof value !== 'string' || (required && !value.trim()) || value.includes('\0')) {
      throw Error(`第 ${index + 1} 条的 ${key} 字段无效`)
    }
    return value.trim()
  }
  return [field('title', true), field('summary', true), field('aliases'), field('usage'), field('tags')]
}

function importFile(input, target = defaultDatabase()) {
  if ([input, target].some(p => /^(?:[a-z]+:\/\/|[\\/]{2})/i.test(p))) throw Error('请使用本地文件路径')
  const rows = JSON.parse(readFileSync(input, 'utf8').replace(/^\uFEFF/, ''))
  if (!Array.isArray(rows)) throw Error('词条文件必须是 JSON 数组')
  const entries = rows.map(parseEntry)
  const db = openMemewiki(target)
  try {
    db.exec('BEGIN IMMEDIATE')
    const insert = db.prepare(`INSERT INTO memes(title, summary, aliases, usage, tags)
      SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM memes WHERE title = ?)`)
    let added = 0
    for (const values of entries) added += insert.run(...values, values[0]).changes
    db.exec('COMMIT')
    console.log(`新增 ${added} 条，跳过同名 ${entries.length - added} 条。`)
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  } finally { db.close() }
}

const [input, target, extra] = process.argv.slice(2)
if (!input || input === '--help' || extra !== undefined) {
  console.log(usage)
  if (input !== '--help') process.exitCode = 1
} else {
  try { importFile(input, target) }
  catch (error) {
    console.error('词条导入失败。' + (error instanceof SyntaxError ? '请检查 JSON 格式。' : error.message))
    process.exitCode = 1
  }
}
