const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
const ctx={crypto:require('node:crypto'),setTimeout:(f,ms)=>setTimeout(f,ms===1000?4:ms),clearTimeout};
vm.runInNewContext(fs.readFileSync(__dirname+'/client.js','utf8'),ctx);
(async()=>{
 const body=n=>({seq:n,run:'r',body:{delta:n}});
 // A reconnect can replay a durable command but not a page operation,
 // including a release, an open with an unknown outcome or a form submit.
 {
  const sent=[];let disconnect,n=0;
  const client=ctx.hostConnection({async connect(from,receive,closed){
   disconnect=closed;const transport=++n;
   receive({welcome:{head:1}});
   return {send({cmd}){
    sent.push([transport,cmd.args.request?.action||cmd.kind]);
    if(transport===2)receive({reply:{id:cmd.id,result:{ok:true}}})
   }}
  }});
  const web=action=>client.command('remote',{op:'rpc',request:{op:'browser',action}});
  await client.open();
  const durable=client.command('status',{});
  const pending=['open','take','input','release','frame'].map(name=>assert.rejects(web(name),e=>String(e).startsWith('remote_offline:')));
  pending.push(assert.rejects(client.command('tools',{op:'pageView',action:'input',input:{action:'fill',value:'test-only'}}),e=>String(e).startsWith('remote_offline:')));
  disconnect();
  const offline=assert.rejects(web('input'),e=>String(e).startsWith('remote_offline:'));
  await Promise.all([...pending,offline,durable,client.open()]);
  assert.deepEqual(sent.filter(([t])=>t===2),[[2,'status']]);
  assert.equal((await web('frame')).ok,true)
 }
 // Receiving the final event after reconnect must not add time spent offline.
 for(const live of [false,true]){
  const done={seq:3,run:'r',at:206,body:{done:{result:'ok'}}},seen=[];
  let push;
  const client=ctx.hostConnection({async connect(from,receive){
   push=receive;receive({welcome:{head:1}});
   return {send({cmd}){
    const events=[{seq:2,at:200,body:{prompt:'Q'}}];
    if(!live)events.push(done);
    receive({reply:{id:cmd.id,result:{running:live,events}}})
   }}
  }});
  const result=client.resume('s','r',e=>{if(e.elapsedMs!=null)seen.push(e.elapsedMs)});
  if(live){await new Promise(r=>setImmediate(r));push({event:done})}
  assert.equal(await result,'ok');assert.deepEqual(seen,[6000])
 }
 for(const running of [true,false]){
  const seen=[],replayed=[];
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
  const result=client.resume('s','r',(e,old)=>{seen.push(e.delta);if(old)replayed.push(e.delta)});
  if(running){
   await new Promise(r=>setImmediate(r));
   push({event:{seq:4,run:'r',body:{done:{result:'ok'}}}});
   assert.equal(await result,'ok');
   assert.deepEqual(seen,[1,2,3]);
   assert.deepEqual(replayed,[1,2],'what arrived meanwhile is new');
  }else{
   await assert.rejects(result,e=>e==='stopped');
   assert.deepEqual(seen,[1,2]);
  }
 }
 // The host answers in any order. It takes a stop of a run it prepares at once.
 // One that was there before its run finds nothing, and the run would go on.
 for(const kind of ['turn','turnCited','follow'])for(const known of [true,false])for(const taken of [true,false]){
  const sent=[],held=[];
  const client=ctx.hostConnection({async connect(from,receive){
   receive({welcome:{head:1}});
   return {send({cmd}){
    sent.push(cmd.kind);
    held.push(result=>receive({reply:{id:cmd.id,result}}))
   }}
  }});
  await client.open();
  const args={run:'r',session:'s',...(kind==='turnCited'?{cites:[{}]}:{})};
  const run=(kind==='follow'?client.follow('a',args,()=>{}):client.turn(args,()=>{})).then(()=>'done',e=>e);
  const stop=client.command('cancel',{run:'r'}).then(r=>r.ok,e=>e);
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(sent,[kind,'cancel'],'not held back until the run is ready');
  held[1](known?{ok:true}:{error:'unknown'});
  await new Promise(r=>setImmediate(r));
  assert.equal(sent.length,2);
  if(known)assert.equal(await stop,true);
  held[0](taken?{accepted:true}:{error:'refused'});
  await new Promise(r=>setImmediate(r));
  assert.equal(sent.filter(k=>k==='cancel').length,known?1:2,'again once the host has it');
  if(!known){
   held[sent.lastIndexOf('cancel')](taken?{ok:true}:{error:'over'});
   assert.equal(await stop,taken?true:'over')
  }
  if(!taken)assert.equal(await run,'refused');
  // Nothing is left to wait for.
  const late=client.command('cancel',{run:'r'}).catch(e=>e),count=sent.length;
  held.at(-1)({error:'over'});
  assert.equal(await late,'over');assert.equal(sent.length,count)
 }
 // A queued follow-up on the host returns waiting=true with no events yet;
 // resume must stay open until live events and done arrive. An older daemon
 // answers without `coming`. Between taking the run and starting it, it would
 // say that the run neither waits nor runs, so it is not asked again.
 {
  const seen=[];
  let push,asked=0;
  const client=ctx.hostConnection({async connect(from,receive){
   push=receive;
   receive({welcome:{head:5}});
   return {send({cmd}){
    assert.equal(cmd.kind,'resume');
    receive({reply:{id:cmd.id,result:{running:false,waiting:!asked++,events:[]}}});
   }}
  }});
  const result=client.resume('s','q',e=>seen.push(e.delta||e));
  await new Promise(r=>setTimeout(r,40));
  push({event:{seq:6,run:'q',body:{delta:'queued'}}});
  push({event:{seq:7,run:'q',body:{done:{result:'done'}}}});
  assert.equal(await result,'done');
  assert.deepEqual(seen,['queued']);
 }
 // The host publishes nothing when a waiting run begins, or when it restarted
 // and nobody will start it. So it is asked again until the run began.
 for(const lost of [true,false]){
  const seen=[];
  let push,asked=0,now={waiting:true};
  const client=ctx.hostConnection({async connect(from,receive){
   push=receive;receive({welcome:{head:5}});
   return {send({cmd}){asked++;receive({reply:{id:cmd.id,result:{running:false,waiting:false,coming:false,events:[],...now}}})}}
  }});
  const result=client.resume('s','q',e=>seen.push(e)).then(r=>r,e=>'! '+e),told=()=>JSON.stringify(seen);
  const until=async f=>{for(let i=0;i<500&&!f();i++)await new Promise(r=>setTimeout(r,2));assert.ok(f(),String(f)+told())};
  await until(()=>asked>2);
  assert.equal(told(),'[{"waits":true}]','told once');
  now={waiting:true,coming:true};
  await until(()=>seen.length===2);
  assert.equal(told(),'[{"waits":true},{"waits":false}]');
  if(lost){now={};assert.equal(await result,'! stopped')}
  else{
   now={waiting:true};await until(()=>seen.length===3);
   push({event:{seq:6,run:'q',body:{delta:'x'}}});
   assert.equal(JSON.stringify(seen.slice(2)),'[{"waits":true},{"waits":false},{"delta":"x"}]','what it says shows that it began');
   now={running:true};const before=asked;await until(()=>asked>before);await new Promise(r=>setTimeout(r,20));
   const count=asked;await new Promise(r=>setTimeout(r,40));
   assert.equal(asked,count,'asked no more once it runs');
   push({event:{seq:7,run:'q',body:{done:{result:'done'}}}});
   assert.equal(await result,'done')
  }
  const count=asked;await new Promise(r=>setTimeout(r,40));assert.equal(asked,count)
 }
 console.log('Client replay checks passed')
})().catch(e=>{console.error(e);process.exitCode=1});
