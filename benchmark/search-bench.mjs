// Fixed synthetic workload. No network or user data. Run each tree in a new process.
import { mkdtempSync, rmSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import { strict as assert } from 'node:assert'
const base=resolve(process.argv[2]||'.')
const {openHybridStore}=await import(pathToFileURL(join(base,'modules/memory-hybrid/store.mjs')))
const size=Number(process.argv[3]||3000)
const dir=mkdtempSync(join(tmpdir(),'fish-vec-benchmark-'))
const store=openHybridStore(join(dir,'tmp.db'))
try{
  const texts=Array.from({length:size},(_,id)=>({
    docKey:'hot:'+id,refId:String(id),kind:'hot',chatId:'private:bot',ownerOnly:true,
    text:'合成索引样本 '+id+' 读完两本短篇故事，周末在博物馆看展。'.repeat(5),at:id+1,importance:.7
  }))
  const vector=id=>Array.from({length:512},(_,i)=>Math.cos(.015*Math.sqrt(1+id)*(i+1)))
  store.syncTextIndex(texts)
  const r=await store.backfillEmbeddings(batch=>batch.map(text=>vector(+text.match(/\d+/)[0])),{vecModel:'synthetic',batchSize:50,maxPerRun:size})
  assert.equal(r.embedded,size)
  const times=[]
  let startRss=0,peak=0
  const keys=[]
  for(let i=0;i<30;i++) {
    const id=(i*101)%size
    if(i===4) {global.gc?.();startRss=process.memoryUsage().rss;peak=startRss}
    const vec=Float32Array.from(vector(id)),scale=Math.sqrt(vec.reduce((s,n)=>s+n*n,0))
    const queryVec=vec.map(x=>x/scale)
    const start=performance.now()
    const found=store.search({query:'没有这个关键词',queryVec,ownerMode:true,minCos:.15,pureVecMinCos:.3,limit:6})
    const taken=performance.now()-start
    assert.equal(found.items[0].refId,String(id))
    if(i>=4) {
      keys.push(found.items.map(x=>x.refId).join('/'))
      times.push(taken)
      peak=Math.max(peak,process.memoryUsage().rss)
    }
  }
  times.sort((a,b)=>a-b)
  const pct=p=>Math.round(10*times[Math.floor(times.length*p)])/10
  console.log(JSON.stringify({size,measured:times.length,p50:pct(.5),p95:pct(.95),rssDeltaMiB:Math.round((peak-startRss)/104857.6)/10,keys}))
}finally{store.close();rmSync(dir,{recursive:true,force:true})}
