import test from 'node:test'
import assert from 'node:assert/strict'
import {createOneBotClient} from '../../aurabot-src/src/onebot/client.js'

test('自动发送回执不明时不跨渠道重复提交，普通状态查询可继续使用备用连接',async()=>{
  const fetched=[], written=[]
  let socket
  const originals={fetch:globalThis.fetch,WebSocket:globalThis.WebSocket}
  globalThis.fetch=async url=>{fetched.push(url);throw Error('simulated interrupted response')}
  globalThis.WebSocket=class {
    constructor(){socket=this;this.readyState=1}
    send(content){
      const request=JSON.parse(content)
      written.push(request.action)
      queueMicrotask(()=>this.onmessage({data:JSON.stringify({status:'ok',data:{online:true},echo:request.echo})}))
    }
    close(){this.readyState=3}
  }
  const client=createOneBotClient({endpoint:()=>({httpUrl:'https://unit.invalid',wsUrl:'wss://unit.invalid'}),log:{info(){},warn(){},debug(){}},retryDelays:[1]})
  try {
    client.start()
    socket.onopen()
    await assert.rejects(client.call('send_private_msg',{message:'fixture'},{retries:0,timeoutMs:100}))
    assert.equal(fetched.length,1)
    assert.deepEqual(written,[])
    assert.equal((await client.call('get_status',{}, {timeoutMs:100})).online,true)
    assert.deepEqual(written,['get_status'])
  } finally {
    client.stop()
    Object.assign(globalThis,originals)
  }
})
