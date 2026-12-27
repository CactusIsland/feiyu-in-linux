import { test } from 'node:test'
import assert from 'node:assert/strict'
import plugin from '../../modules/fish-brief/index.mjs'
const t=Date.parse('2026-12-28T01:30:00+08:00')
const dm={userId:'demo',chatId:'private:demo',kind:'private'}
function fixture(extra={}) {
  const commands={}
  const use={
    'life-state':{state:()=>({energy:73.6,hunger:22.5,asleep:true,lastMeal:t-1800000}),mealHistory:()=>({entries:[{at:t-1800000},{at:t-7200000}]}),nextWakeAt:()=>Date.parse('2026-12-28T09:00:00+08:00')},
    mood:{state:()=>({value:60,label:'平平常常',reason:'未公开原因'})},
    'town-notify':{summary:()=>({pending:2,held:1,sent:1,lastEventAt:t-4*3600_000})},
    reminders:{listReminders:()=>[{dueAt:t+15*60000,chatId:dm.chatId,status:'pending',text:'敏感的实际提醒内容'},{chatId:'private:other',status:'pending',dueAt:t+60000}]},
    memory:{lastConsolidate:()=>({pendingChats:0,at:t-4*3600_000,profiles:2,added:3})},
    ...extra
  }
  const service=plugin.setup({config:()=>({ownerQQ:'demo'}),settings:()=>({enabled:true}),command:cmd=>{commands[cmd.name]=cmd.run},
    core:{dayPlan:()=>({label:'睡眠中'})},use:id=>use[id],log:{info(){}}})
  return {commands,service}
}
test('日报按北京时间汇总真实计数，不主动发送、调用模型或输出隐私文本',()=>{
  const {service}=fixture()
  const reply=service.compose(t)
  for(const word of ['睡眠中','09:00','74','23','1 次','2 条','1 项','01:45','平平常常'])assert.ok(reply.includes(word),word)
  assert.doesNotMatch(reply,/敏感|未公开原因|private:|group:/)
  assert.ok(reply.length<360)
})
test('模块缺失时如实省略，不把取不到的数据报作零，帮助只限主人',async()=>{
  const {commands,service}=fixture({'life-state':undefined,'town-notify':undefined,reminders:undefined,memory:{lastConsolidate:()=>{throw Error('offline')}}})
  assert.doesNotMatch(service.compose(t),/0 次|0 项|0 条|undefined|NaN|07:00/)
  assert.match(await commands.鱼助手('',dm),/回想/)
  for(const msg of [{...dm,kind:'group',chatId:'group:g'},{...dm,userId:'x'},null]){
    assert.doesNotMatch(await commands.小鱼日报('',msg),/平平常常/)
    assert.doesNotMatch(await commands.鱼助手('',msg),/回想/)
  }
})
