// Local regression checks. No network, plugin loader or real state.
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { strict as assert } from 'node:assert'
const source=readFileSync(new URL('../modules/wallet/index.mjs', import.meta.url),'utf8')
  .replace(/^import .*$/gm,'').replace('export default {','const plugin = {')
  .replace(/function deepseekKey\(\)[\s\S]*?(?=async function summary\()/, 'async function deepseekBalance() { return balance() }\n')
let count=0
const noon=Date.parse('2026-12-28T12:00:00+08:00')
function setup({now=noon,quiet=false,asleep=false,ds=false,fail=false,topup=false,missing=false}={}) {
  let state=missing?null:{count:1,remaining:1.02,spent:0},tmp,check,seen=0
  const sent=[],commands={},hooks={}
  const log=[],files=['1.png','2.jpg']
  const noop=()=>{}
  class Clock extends Date { static now() {return now} }
  const plugin=runInNewContext(source+'\nplugin',{
    Date:Clock,process:{env:{}},join:()=> 'state',resolve:()=> 'images',
    readFileSync:file=>{
      if(file!=='state')return '{}'
      if(!state)throw Object.assign(Error('missing'),{code:'ENOENT'})
      return JSON.stringify(state)
    },writeFileSync:(_,body)=>{tmp=JSON.parse(body)},renameSync:()=>{state=tmp},
    readdirSync:()=>files, balance:async()=>{seen++;return {ok:true,total:1,currency:'CNY'}},
  })
  const service=plugin.setup({
    core:{hub:{isProactiveQuiet:()=>quiet}},log:{info:v=>log.push(v),warn:v=>log.push(v)},
    config:()=>({ownerQQ:'1'}),settings:()=>({...plugin.defaults,deepseekEnabled:ds}),dataDir:()=>'.',
    use:()=>({isAsleep:()=>asleep}),every:(_,fn)=>{check=fn},later:noop,
    route:(name,fn)=>{hooks[name]=fn},command:({name,run})=>{commands[name]=run},
    send:async(id,text)=>{
      sent.push([id,text])
      if(topup)await commands['充值']('3')
      return fail?{status:'failed',sent:0}:{status:'sent',sent:1}
    },
  })
  return {state:()=>state,check,sent,files,service,seen:()=>seen}
}
function checkAmount(f,amount) {
  assert.equal(f.state().count,2)
  assert.ok(Math.abs(f.state().remaining-amount)<0.00001)
  assert.equal(f.state().spent,0.0375)
  count++
}
for(const opt of [{},{ds:true},{quiet:true,ds:true},{asleep:true},{now:noon-4*3600000},{now:noon+11*3600000},{fail:true},{topup:true}]) {
  const f=setup(opt)
  await Promise.all([f.check(),f.check()])
  checkAmount(f,opt.topup?3.9825:0.9825)
  const disabled=opt.quiet||opt.asleep||opt.now
  assert.equal(f.sent.length,disabled?0:opt.ds?2:1)
  assert.equal(f.seen(),opt.ds&&!disabled?1:0)
  assert.equal(Boolean(f.state().alertedAt),!disabled&&!opt.fail)
  await f.check()
  checkAmount(f,opt.topup?3.9825:0.9825)
  assert.equal(f.sent.length,disabled?0:opt.ds||opt.fail?2:1)
}
const first=setup({missing:true})
first.service.settle()
assert.equal(first.state().count,2)
first.files.push('3.png')
first.service.settle()
assert.equal(first.state().count,3)
assert.equal(first.state().spent,0.0375)
console.log('PASS wallet',count,'settlement checks, receipt cooldown, retry, quiet, asleep, recharge and first baseline')
