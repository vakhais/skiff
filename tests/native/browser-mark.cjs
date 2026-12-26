'use strict';
// Opt-in real provider runs, using the PEER_BROWSER smoke build.
const {fixture}=require('./fixture.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
process.env.SKIFF_REAL_PROVIDERS='1';
async function test(){
 const [port,...names]=process.argv.slice(2);
 assert.ok(/^\d+$/.test(port)&&names.length&&names.every(n=>['codex','claude','antigravity'].includes(n)));
 const res=await fetch('http://127.0.0.1:'+port+'/',{redirect:'error'});
 assert.ok(res.ok&&(await res.text()).includes('<title>Skiff Lab</title>'));
 const x=fixture();
 try{
  const dir=path.join(x.base,'lab.front');fs.mkdirSync(dir);x.register([dir]);
  const results=await x.phase(['localmark',port,...names].join('@'),{timeout:160000*names.length,extra:{SKIFF_TEST_BACKGROUND:'1'}});
  for(const n of names)assert.ok(results.some(c=>c.stage===n+'-ok'))
 }finally{await x.cleanup()}
}
test().catch(e=>{console.error(e.message);process.exitCode=1});
