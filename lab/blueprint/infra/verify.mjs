// The integration worktrees are clean Git checkouts, without node_modules.
// Exercise every participating repository and any feature-specific checks in
// this repo. The full database/HTTP suite runs separately via lab:check.
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {readFileSync, readdirSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const here=dirname(fileURLToPath(import.meta.url))
const names=['lab.infra','lab.db','lab.api','lab.front']
const roots=process.env.SKIFF_REPOS?JSON.parse(process.env.SKIFF_REPOS):
  Object.fromEntries(names.map(n=>[n,join(dirname(here),n)]))
const file=(name,f)=>readFileSync(join(roots[name],f),'utf8')
assert.ok(roots['lab.infra'],'lab.infra must be the primary repository')
for(const [key,root] of Object.entries(roots)){
  assert.ok(names.includes(key),'Unexpected repository')
  for(const name of readdirSync(root).filter(f=>f.endsWith('.mjs'))){
    execFileSync(process.execPath,['--check',join(root,name)],{windowsHide:true,timeout:15000})
  }
}
if(roots['lab.db']){
  const sql=file('lab.db','001-base.sql')
  for(const table of ['members','tasks','posts','activity','requests'])assert.ok(sql.includes('TABLE IF NOT EXISTS '+table))
  assert.match(file('lab.db','seed.sql'),/generate_series/)
}
if(roots['lab.api']){
  assert.equal(JSON.parse(file('lab.api','package.json')).name,'skiff-lab-api')
  assert.match(file('lab.api','app.mjs'),/\/api\/dashboard/)
}
if(roots['lab.front']){
  assert.match(file('lab.front','index.html'),/src\/main.tsx/)
  assert.match(file('lab.front','src/main.tsx'),/dashboard/)
}
for(const name of readdirSync(here).filter(f=>f.endsWith('.check.mjs')).sort()){
  const {default:check}=await import(pathToFileURL(join(here,name)))
  await check(roots)
}
console.log('Integration checks passed · '+Object.keys(roots).join(', '))
