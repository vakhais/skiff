'use strict';
// Build TOOLS first. Explicit opt-in uses one short account-backed prompt per
// provider. Only the CLI reads its existing sign-in. No real project or chat.
const assert=require('node:assert/strict');
const {fixture}=require('./fixture.cjs');
async function check(){
 assert.equal(process.env.SKIFF_TEST_PROVIDER_SETUP,'1');
 assert.equal(process.env.SKIFF_REAL_PROVIDERS,'1');
 const run=fixture(),events=[];
 try{
  run.register();
  await run.phase('agent-setup-live',{extra:{SKIFF_TEST_BACKGROUND:'1'},timeout:800000,progress:e=>events.push(e)});
  for(const provider of ['codex','claude']){
   const rows=events.filter(e=>e.provider===provider);
   assert.equal(rows.filter(e=>e.installed&&e.signedIn).length,1);
   assert.equal(rows.filter(e=>e.replyInConversation).length,1)
  }
 }finally{await run.cleanup()}
}
check().catch(error=>{console.error(error.message);process.exitCode=1});
