import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
const file = path => fileURLToPath(new URL(path, import.meta.url))
await build({entryPoints:[file('scene.js')],bundle:true,minify:true,format:'iife',outfile:file('../../modules/room/public/house.js'),target:['chrome110','safari16'],legalComments:'eof'})
import {readFileSync,writeFileSync} from 'node:fs'
const out=file('../../modules/room/public/house.js')
writeFileSync(out,readFileSync(out,'utf8').replace(/[ \t]+$/gm,'').trim()+'\n')
