// This integration command is owned by the test harness. Do not execute any
// worker-supplied tests until the files have passed the cross-repo checks.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const roots=JSON.parse(process.env.SKIFF_REPOS)
const read=(repo,f)=>readFileSync(join(roots['lab.'+repo],f),'utf8')
const schema=read('db','002-priority.sql').trim().replace(/\s+/g,' ')
assert.match(schema,/^ALTER TABLE tasks ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'normal' CHECK\s*\(priority IN\s*\('normal',\s*'urgent'\)\);$/i)
const config=JSON.parse(read('infra','priority.json'))
assert.deepEqual(config.allowed.sort(),['normal','urgent'])
assert.equal(config.default,'normal')
for(const [repo,file] of [['front','src/priority.ts'],['api','priority.mjs'],['api','priority.test.mjs']]){
 const text=read(repo,file)
 for(const word of config.allowed)assert.ok(text.includes(word),file+' misses '+word)
 assert.ok(text.includes(repo==='front'?'defaultPriority':'isPriority'),file)
}
console.log('Priority contract passed in all four worktrees')
