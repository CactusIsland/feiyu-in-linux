import {test} from 'node:test'
import assert from 'node:assert/strict'
import {summarize} from '../../tools/check-life.mjs'

const state={
  ok:true,onebot:{state:'connected',login:{uin:'demo-bot'}},
 config:{enabled:true,dryRun:false,botQQ:'demo-bot',ownerQQ:'demo-owner',model:{provider:'offline',model:'one'}},
  purpose:{quietStart:'23:30',quietEnd:'09:00',sleeping:true,status:{lastText:'private message',nextFireAt:Date.parse('2026-12-28T09:15:00+08:00')}},
  sessions:{'private:demo-owner':{title:'private title'}},
  modules:[{id:'one',enabled:true,running:'user'},{id:'two',enabled:false}]
}
const sample={
 state,room:{ok:true,asleep:true},life:{ok:true,asleep:true,sleepWindow:['23:30','09:00']},
 health:{ok:false,metrics:{hotActive:11,hybrid:{pending:0},consolidation:{pendingProfiles:1,profileReasons:{demo:1,empty:1,model:'secret'}}},alerts:[{level:'warn',msg:'demo name'}]},
  town:{ok:true,pendingCount:3,heldCount:1,recent:[{text:'secret text'}]}
}
const now=Date.parse('2026-12-28T00:00:00+08:00')
test('输出只有数量与检查结果，不包含账号、聊天、告警正文或会话标题',()=>{
 const a=summarize(sample,now)
 assert.equal(a.ok,true)
 assert.equal(a.status,'attention')
 assert.equal(a.checks.account,true)
 assert.equal(a.summary.pendingProfiles,1)
 assert.deepEqual(a.summary.profileReasons,{empty:1})
 assert.equal(a.summary.activeModules,1)
 assert.equal(a.summary.alerts,1)
 assert.doesNotMatch(JSON.stringify(a),/demo|secret|private|message|title/)
})
test('在睡眠窗口仍允许主动发送、账号不符或房间显示不同均须被发现',()=>{
 for (const change of [
   x=>{x.life.asleep=false},
   x=>{x.state.purpose.sleeping=false},
   x=>{x.state.onebot.login.uin='demo-owner'},
  x=>{x.state.config.chatModels={privateDefault:{provider:'offline',model:'two'}}},
  x=>{x.state.config.chatModels={groups:{demo:{provider:'offline',model:'one',reasoningEffort:'high'}}}},
   x=>{x.state.modules[0].running=null},
   x=>{x.state.purpose.status.nextFireAt=now+3600_000},
   x=>{x.health.alerts[0].level='error'},
   x=>{x.room=null}
 ]) {
  const x=structuredClone(sample);change(x)
  assert.equal(summarize(x,now).ok,false)
 }
})
test('白天手动打盹仍须阻止主动发送，普通白天无此限制',()=>{
 const x=structuredClone(sample)
 const daytime=now+12*3600_000
 x.life.sleepOverride={asleep:true,at:daytime-1,until:daytime+60_000}
 x.state.purpose.sleeping=false
 assert.equal(summarize(x,daytime).ok,false)
 delete x.life.sleepOverride
 x.room.asleep=x.life.asleep=false
 assert.equal(summarize(x,daytime).ok,true)
})
test('房间和身体一起卡在旧状态也应报警，合法的手动唤醒保留夜间勿扰',()=>{
 const x=structuredClone(sample)
 x.room.asleep=x.life.asleep=false
 assert.equal(summarize(x,now).ok,false)
 x.life.sleepOverride={asleep:false,at:now-1000,until:now+1000}
 assert.equal(summarize(x,now).ok,true)
 assert.equal(summarize(x,now+1000).ok,false)
 x.state.purpose.sleeping=false
 assert.equal(summarize(x,now).ok,false)
})
test('检查不接受缺数据的健康响应、异常计划和丢失模块',()=>{
 for(const change of [
  x=>{x.state.purpose.status.nextFireAt='demo secret'},
  x=>{x.health={ok:false,metrics:{},alerts:[]}},
  x=>{x.health={ok:true,metrics:{},alerts:[]}},
  x=>{x.state.modules=[null]},
  x=>{x.state.modules=[{enabled:false,running:false}]},
  x=>{x.life.sleepWindow=['03:00']},
  x=>{x.town={ok:true}},
  x=>{x.health.alerts=[null]}
 ]){
  const x=structuredClone(sample);change(x)
  const report=summarize(x,now)
  assert.equal(report.status,'failed')
  assert.doesNotMatch(JSON.stringify(report),/demo|secret/)
 }
})
test('健康、提醒、失败三种结果可区分，允许身体时段使用非补零的中文钟点',()=>{
 const x=structuredClone(sample)
 x.life.sleepWindow=['23：30','9:00']
 x.health.alerts=[]
 x.health.metrics.consolidation.pendingProfiles=0
 x.health.ok=true
 assert.equal(summarize(x,now).status,'healthy')
 x.health.alerts.push({level:'error'})
 assert.equal(summarize(x,now).status,'failed')
})
