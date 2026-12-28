import { createModules } from "../../aurabot-src/src/core/modules.js"
import { dayPlan } from "../../aurabot-src/src/core/fish-life.mjs"
import { readFileSync, readdirSync, appendFileSync } from "node:fs"
import { join } from "node:path"
import assert from "node:assert/strict"
import { Readable } from "node:stream"

const home=process.env.DSH_HOME
const root=process.env.AURABOT_DATA_DIR
assert.ok(process.env.FISH_TEST_NONCE && home && root, 'Run with python3 -B tests/fresh-install.py')
assert.equal(root,join(home,'plugins-data/aurabot'))
assert.equal(readFileSync(join(home,'.synthetic'),'utf8'),process.env.FISH_TEST_NONCE)
const pw=readFileSync(0,"utf8")
const paths=join(root,"modules")
const picked=["life-state","fish-brief","memewiki","panel","room"]
let cfg=JSON.parse(readFileSync("conf/config.example.json","utf8"))
cfg.ownerQQ="1"
cfg.botQQ="2"
let calls=0
globalThis.fetch=async(url)=>{ calls++;return {ok:true,json:async()=>url.endsWith('/aurabot/api/state')?{config:{enabled:false,dryRun:true}}:{}} }
const logger={child:()=>logger,info(){},warn(){},error(){},debug(){}}
const core={dayPlan,hub:{isProactiveQuiet(){return false}},http:{send(res,code,payload){res.status=code;res.payload=payload},query(){return {}}}}
const mods=createModules({ctx:{},core,builtins:[],logger,version:"public",getConfig:()=>cfg,setConfig:c=>{cfg=c}})
try{
 await mods.sync()
 for(const id of picked) assert.ok(mods.has(id),"failed to load "+id)
 console.log("PASS 5 host snapshots")
 const call=async(path,{params,cookie}={})=>{
 const req=Readable.from(params?[new URLSearchParams(params).toString()]:[])
 req.method=params?"POST":"GET"
 req.headers={"x-forwarded-proto":"https",cookie}
 req.socket={remoteAddress:"127.0.0.1"}
 const res={headers:{},writeHead(status,h){this.status=status;this.headers=h},end(payload){this.payload=payload}}
 const data=await mods.handle("/aurabot/api/ext/"+path,req,res)
 return {...res,data}
 }
 assert.equal((await call("panel/data")).status,401)
 assert.equal((await call("room/")).status,401)
 assert.equal((await call("panel/ui")).status,200)
 const result=await call("panel/login",{params:{user:"local-demo",pass:pw}})
 assert.equal(result.status,302)
 const cookie=result.headers["set-cookie"]?.split(";")[0]
 assert.ok(cookie)
 const app=await call("panel/ui",{cookie})
 assert.ok(app.payload.includes("fy-today"))
 const initial=await call("panel/data",{cookie})
 assert.equal(initial.data?.ok,true)
 assert.equal(calls,5)
 assert.equal(initial.data.bot.enabled,false)
 assert.equal(initial.data.bot.dryRun,true)
 assert.ok(initial.data.today)
 assert.equal(initial.data.today.contact,"机器人已关闭")
 console.log("PASS unauthenticated routes, synthetic initialized account and real login + today. Contact label in disabled dry run: "+initial.data.today.contact)
 const room=await call("room/petstate",{cookie})
 assert.equal(room.data.ok,true)
 console.log("PASS shared session via /room/petstate (forwarded)")
 assert.equal((await call("room/",{cookie})).status,200)
 assert.ok(mods.hasRoute("/aurabot/api/ext/panel/avatar"))
 const group={chatId:"group:2",kind:"group",groupId:"2",userId:"1"}
 const cmd=name=>mods.commands().find(c=>c.name===name)
 assert.ok((await cmd("黑话").run("纸月钟 课堂的手工挂钟",group)).includes("记下"))
 assert.ok((await cmd("梗").run("纸月钟",group)).includes("手工挂钟"))
 const def=mods.buildTools({chat:group}).find(t=>t.name==="meme_lookup")
 assert.ok(def)
 assert.equal((await def.execute({word:"纸月钟"})).ok,true)
 console.log("PASS real plugin registry, memewiki group commands and tool")
 appendFileSync(join(paths,"panel","today.mjs"),"\n// reload fixture\n")
 await mods.sync()
 assert.equal((await call("panel/data",{cookie})).data.ok,true)
 assert.ok(readdirSync(join(paths,"panel",".aurabot-cache")).length>=1)
 console.log("PASS panel reload and room asset routes")
}finally{mods.dispose()}
