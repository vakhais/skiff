const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
const ctx={crypto:require('node:crypto'),setTimeout,clearTimeout};
vm.runInNewContext(fs.readFileSync(__dirname+'/client.js','utf8'),ctx);
(async()=>{
 const body=n=>({seq:n,run:'r',body:{delta:n}});
 for(const running of [true,false]){
  const seen=[];
  let push;
  const client=ctx.hostConnection({async connect(from,receive){
   push=receive;
   receive({welcome:{head:1}});
   return {send({cmd}){
    assert.equal(cmd.kind,'resume');
    if(running)for(const n of [2,3])receive({event:body(n)});
    receive({reply:{id:cmd.id,result:{running,events:[body(1),body(2)]}}});
   }}
  }});
  const result=client.resume('s','r',e=>seen.push(e.delta));
  if(running){
   await new Promise(r=>setImmediate(r));
   push({event:{seq:4,run:'r',body:{done:{result:'ok'}}}});
   assert.equal(await result,'ok');
   assert.deepEqual(seen,[1,2,3]);
  }else{
   await assert.rejects(result,e=>e==='stopped');
   assert.deepEqual(seen,[1,2]);
  }
 }
 // A queued follow-up on the host returns waiting=true with no events yet;
 // resume must stay open until live events and done arrive.
 {
  const seen=[];
  let push;
  const client=ctx.hostConnection({async connect(from,receive){
   push=receive;
   receive({welcome:{head:5}});
   return {send({cmd}){
    assert.equal(cmd.kind,'resume');
    receive({reply:{id:cmd.id,result:{running:false,waiting:true,events:[]}}});
   }}
  }});
  const result=client.resume('s','q',e=>seen.push(e.delta));
  await new Promise(r=>setImmediate(r));
  push({event:{seq:6,run:'q',body:{delta:'queued'}}});
  push({event:{seq:7,run:'q',body:{done:{result:'done'}}}});
  assert.equal(await result,'done');
  assert.deepEqual(seen,['queued']);
 }
 console.log('Client replay checks passed')
})().catch(e=>{console.error(e);process.exitCode=1});
