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
 console.log('Client replay checks passed')
})().catch(e=>{console.error(e);process.exitCode=1});
