#!/usr/bin/env python3
"""Idempotent integration run by the existing town upgrade hook. Validate all changed files first."""
import os,sys,re,subprocess,tempfile
from pathlib import Path
BASE=Path('/var/lib/dsh/profiles/web/node_modules/dsh-fishbowl-town/lib')
SHARED='/opt/fish/aurabot-src/src/core/fish-life.mjs'
MARK='// fish-life integration 20261228.1\n'
def once(s,old,new):
    if s.count(old)!=1: raise RuntimeError('town source has changed; review anchor '+old[:66])
    return s.replace(old,new,1)
def patch(name,src):
    if MARK in src:return src
    s=src
    def replace(a,b):
        nonlocal s
        s=once(s,a,b)
    def before(start,addition):
        replace(start,addition+start)
    imports='quietNow'
    if name=='index.js':
        imports='quietNow, scheduleText, primaryModel, townPersona, currentVoice'
        before('    return merged\n', '    merged.quietHours = scheduleText()\n    merged.townModel = primaryModel() || merged.townModel\n')
        before("const mainSid = chatLink?.mainChat?.()?.sid || config.reportSessionId || ''",
               "if (id === '1') return resolvePersona({ explicit: townPersona() })\n      ")
        replace('persona: entry.persona,',"persona: entry.id === '1' ? '' : entry.persona,")
        replace('if (!config.tellMe || !diary.mayTell()) return','if (quietNow() || !config.tellMe || !diary.mayTell()) return')
        replace('if (config.townBrief === false || !line) return','if (quietNow() || config.townBrief === false || !line) return')
        replace('if (!cur || config.nightSummary !== true) return','if (!cur || quietNow() || config.nightSummary !== true) return')
        replace("persona: config.persona || '',","persona: f.id === '1' ? currentVoice() : (config.persona || ''),")
        assert "townModel: config.townModel || ''," in s
        s=s.replace("townModel: config.townModel || '',","townModel: primaryModel() || config.townModel || '',")
        replace("quietHours: config.quietHours || '',","quietHours: scheduleText(),")
        before("if (existsSync(file)) { try { copyFileSync(file, file + '.bak') }",
               "if (value && typeof value === 'object') {\n    value.quietHours = scheduleText()\n    value.townModel = primaryModel() || value.townModel\n    if (Array.isArray(value.fish)) for (const x of value.fish) if (x?.id === '1') x.persona = ''\n    value.persona = ''\n  }\n  ")
        replace("if (typeof data.persona === 'string') e.persona = data.persona.slice(0, 2000)", "if (e.id !== '1' && typeof data.persona === 'string') e.persona = data.persona.slice(0, 2000)")
        # Do not allow town-originated narration to claim stale physical activity during sleep.
        before("const st = await live.client.status()\n        return { line: nowWithIsle(st)" if 'const st = await live.client.status()\n        return { line: nowWithIsle(st)' in s else "return { line: nowWithIsle(st)", "if (quietNow()) return { line: '正在休息，暂停岛上自主活动', at: Date.now() }\n        ")
    elif name=='dsh-brain.js':
        imports='quietNow, primaryModel, modelEffort'
        replace("const want = String(config.townModel || '').trim()","const want = primaryModel() || String(config.townModel || '').trim()")
        replace("const cfgModel = String(config.townModel || '').trim()","const cfgModel = primaryModel() || String(config.townModel || '').trim()")
        replace("const sel = { provider: want.slice(0, cut), model: want.slice(cut + 1) }","const sel = { provider: want.slice(0, cut), model: want.slice(cut + 1) }\n    const effort = modelEffort()\n    if (effort) sel.reasoningEffort = effort")
        for target in ["async function tellOwnerChat(text) {", "async function askOwnerChat(text, { timeoutMs = 120_000 } = {}) {"]:
            replace(target,target+"\n    if (quietNow()) return "+('false' if 'tell' in target else 'null'))
        assert s.count('const agent = await resolveRaw(main.sid)')==2
        i=s.index('async function tellOwnerChat(text)')
        a,b=s[:i],s[i:]
        for val in ['false','null']:
            stmt='const agent = await resolveRaw(main.sid)'
            i=b.index(stmt)+len(stmt)
            a+=b[:i]+'\n    if (quietNow()) return '+val
            b=b[i:]
        s=a+b
        before("const started = Date.now()\n    const note0 =", "if (quietNow()) throw Object.assign(new Error('休息中'), { code: 'FISH_ASLEEP' })\n    ")
        before("const initialModel = modelNameOf(agent)", "if (quietNow()) throw Object.assign(new Error('休息中'), { code: 'FISH_ASLEEP' })\n    ")
        # Do not resume model contexts just to keep them warm while asleep.
        replace("if (e && e.turns < limitFor(slot)) await agentFor(slot, { resumeOnly: true })","if (!quietNow() && e && e.turns < limitFor(slot)) await agentFor(slot, { resumeOnly: true })")
    elif name=='runner.js':
        before('let left = msLeft(turn, receivedAt)',
            """if (quietNow(now())) {
        if (turn.kind === 'agency' && schedule) {
          const rest = schedule.skip(turn) || { minutes: 15 }
          await answerThroughBlips(id, schedule.skipAnswer(rest), turn, receivedAt, true)
        } else if (isBuild(turn) || turn.kind === 'activity') {
          await passActivity(turn, receivedAt, 'quiet')
        }
        stats.skipped = (stats.skipped || 0) + 1
        return
      }
      """)
        replace('async function answerThroughBlips(id, answer, turn, receivedAt) {','async function answerThroughBlips(id, answer, turn, receivedAt, resting = false) {')
        before("try { return await client.answer(id, answer) }", "if (!resting && quietNow(now())) return null\n      ")
        replace('if (!tell.length) return','if (!tell.length || quietNow(now())) return')
        # Keep the event connection alive. Sleeping turns stop before the model or the owner can be called.
    elif name=='schedule.js':
        imports='quietNow, scheduleText'
        replace('quiet: parseQuiet(c.quietHours)','quiet: parseQuiet(scheduleText())')
        before("if (reasons && reasons.includes('pulled')) return null","if (quietNow(t)) return { why: '跟随身体休息', minutes: clampMin((quietLeftMs(floors().quiet,t) || 14*60_000)/60_000+1) }\n    ")
        replace('return !inQuiet(quiet, t) && !(state.wake.at', 'return !quietNow(t) && !inQuiet(quiet, t) && !(state.wake.at')
        replace('inQuiet: inQuiet(quiet, t),','inQuiet: quietNow(t) || inQuiet(quiet, t),')
    elif name=='client.js':
        imports=''
        def linespan(key,nextkey,new):
            nonlocal s
            a=s.index(key)
            b=s.index(nextkey,a)
            s=s[:a]+new+',\n'+s[s.rindex('\n',a,b)+1:]
        linespan("Field('鱼的人设（可不填）'",'newsToBlock(),',"""Field('共同人设', '跟随 Aurabot 的当前人格，在 QQ 人格卡中修改。这里只显示允许带到岛上的部分。', h('textarea', { rows: 5, value: persona, readOnly: true, style: S.input }))""")
        linespan("Field('勿扰时段（北京时间）'","h('div', { style: { ...S.h, marginTop: 4 } }, '和鱼一起盖楼')","""Field('共同作息（北京时间）', '跟随身体作息和手动小睡。睡觉时暂停自主行动，仍可回复主人。', h('input', { value: quiet, readOnly: true, style: { ...S.input, maxWidth: 200 } }))""")
        linespan("Field('小镇用的模型（可不填）'","h('label', { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 } }","""Field('共同模型', '跟随 Aurabot 的主对话模型。', h('input', { value: townModel, readOnly: true, style: S.input }))""")
    else:raise ValueError(name)
    return MARK+("import { "+imports+" } from '"+SHARED+"'\n" if imports else '')+s
NAMES=['index.js','runner.js','dsh-brain.js','schedule.js','client.js']
def main():
    staged=[]
    try:
        for name in NAMES:
            f=BASE/name
            orig=f.read_text('utf8')
            changed=patch(name,orig)
            if changed==orig:continue
            st=f.stat()
            with tempfile.NamedTemporaryFile(dir=f.parent,suffix='.mjs',delete=False) as temp:
                tmp=Path(temp.name);staged.append((tmp,f))
                temp.write(changed.encode())
            os.chown(tmp,st.st_uid,st.st_gid)
            os.chmod(tmp,st.st_mode&0o777)
            subprocess.run(['/usr/local/bin/node','--check',str(tmp)],check=True)
        for tmp,f in staged:os.replace(tmp,f)
        print('FISH_LIFE_PATCH_OK',len(staged))
    finally:
        for tmp,_ in staged:tmp.unlink(missing_ok=True)
if __name__=='__main__':main()
