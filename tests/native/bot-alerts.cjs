'use strict';
// After node tests/native/build.cjs BOT. Use --approval for commands; default
// is text-only questions. --paired PATH PORT and --live match bot-schedule.
// --expire advances a single deadline. --race submits competing replies. --relay lets Mac and Windows answer in turn.
const {fixture,sleep}=require('./fixture.cjs');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('./bot-schedule.cjs');
const [mode,exchange,port]=process.argv.slice(2);
const pair=mode==='--paired'&&require('./peer-exchange.cjs').exchangeAt(exchange);
const live=process.argv.includes('--live'),approval=process.argv.includes('--approval');
const expiry=process.argv.includes('--expire');
if(expiry)assert.ok(!pair&&!live,'Expiry uses local scripted runs only');
const competing=process.argv.includes('--race'),relay=process.argv.includes('--relay');
if(relay)assert.ok(pair&&!live&&!competing&&!approval,'Relay requires isolated paired scripted providers');
if(competing)assert.ok(pair&&!live,'Racing decisions use paired scripted providers only');
const type=approval?'approval':'question',label=approval?'승인 대기':'질문 대기';
const providers=['codex','claude','antigravity'];
async function run(){
 const x=fixture();
 const extra={SKIFF_REAL_PROVIDERS:live?'1':'0',SKIFF_TEST_BACKGROUND:'1',SKIFF_TEST_WAIT_NOTICES:'1'};
 if(pair)extra.SKIFF_TEST_PEER_PORT=port;
 const phase=(kind,options,step=type)=>x.phase(['bot',kind,step,live?'live':relay?'relay':'scripted',pair?'paired':'single'].join('-'),{extra,...options});
 const logfile=path.join(x.base,'registry.notices');
 function notices(){
  if(!fs.existsSync(logfile))return [];
  const rows=fs.readFileSync(logfile,'utf8').split('\n');
  return rows.slice(0,-1).map(line=>JSON.parse(line))
 }
 function journal(){
  const db=new DatabaseSync(path.join(x.base,'host-test.db'),{readOnly:true});
  try{
   db.exec('PRAGMA busy_timeout=1500;BEGIN');
   const catalog=JSON.parse(db.prepare("SELECT value FROM meta WHERE key='remote-v1'").get().value);
   const events=db.prepare('SELECT at,session,run,body FROM events ORDER BY seq').all().map(e=>({...e,...JSON.parse(e.body)}));
   const decisions=db.prepare('SELECT a.session,a.run,a.device,a.decision,f.state FROM approvals a JOIN approval_flow f ON a.id=f.id').all();
   const active=db.prepare('SELECT count(*) AS n FROM active_turns').get().n;
   return {events,decisions,active,rooms:Object.entries(catalog.rooms).filter(([,r])=>r.scheduledAt)}
  }finally{db.close()}
 }
 // Two independent clients can see the same card. Race the local reply
 // against a different reply from the peer. Then retry the accepted RPC.
 async function race(daemon,peer,state){
  const cli=await require('./host-client.cjs').connect(x.base,daemon);
  try{
   const own=state.rooms.map(([session,r])=>{
    const event=state.events.find(e=>e.session===session&&e[type]);
    return {op:'answer',session,start:r.start,run:event.run,approval:event[type].id}
   });
   const other=await pair.barrier('asks',own);
   const send=async(request,remote)=>{
    const decision=approval?(remote?'accept':'decline'):{answers:{choice:[remote?'Beta':'Alpha']}};
    const msg={...request,id:randomUUID(),decision};
    const call=()=>cli.cmd('remote',remote?{op:'rpc',id:peer,request:msg}:{op:'here',request:msg});
    const ok=await call().then(res=>!res.error,()=>false);
    if(ok)await call();
    return {session:request.session,remote,ok}
   };
   const outcomes=await Promise.all([...other.map(q=>send(q,true)),...own.map(q=>send(q,false))]);
   const both=outcomes.concat(await pair.barrier('outcomes',outcomes));
   for(const key of own.concat(other))assert.equal(both.filter(v=>v.session===key.session&&v.ok).length,1,'one winning click');
   for(let n=0;n<60&&journal().active;n++)await sleep(100);
   return state.rooms.map(([session,r])=>{
    const winner=both.find(v=>v.session===session&&v.ok);
    const log=journal().events.filter(e=>e.session===session);
    if(approval){
     assert.deepEqual(log.filter(e=>e.command).map(e=>e.command.status),[winner.remote?'completed':'declined']);
    }else{
     assert.equal(log.find(e=>e.done)?.done?.result?.text,winner.remote?'Beta':'Alpha','which reply the provider received')
    }
    return {key:'/'+session+'/'+r.start,provider:r.provider,peer:winner.remote}
   })
  }finally{cli.socket.close()}
 }
 // Run a question and a later command approval on the same three runs.
 // Only the answering computer opens its UI, and it exits before the
 // other request is released. No live provider is used in this scenario.
 async function handoff(daemon,messages){
  const keys=messages.map(n=>n.key).sort();
  const until=async f=>{
   for(let i=0;i<100&&!f();i++)await sleep(150);
   assert.ok(f(),'incomplete delivery or dismissal')
  };
  for(const [kind,who] of [['question','Mac'],['approval','Windows']]){
   const second=kind==='approval',offset=second?2*keys.length:0;
   if(second){
    fs.writeFileSync(path.join(x.base,'registry.fake','next'),'');
    await until(()=>notices().length>=offset+keys.length);
    const another=notices().slice(offset);
    assert.deepEqual(another.map(r=>r.key).sort(),keys);
    assert.ok(another.every(r=>r.message[1].startsWith('승인 대기')));
    await pair.barrier('second',true)
   }
   let taps=[];
   if(pair.here===who){
    const checks=await phase('answer',{timeout:100000},kind);
    taps=checks.filter(v=>v.stage==='continued').map(r=>r.key)
   }
   const other=await pair.barrier(kind+'-closed',taps);
   assert.equal(other.length,pair.here===who?0:keys.length);
   // The same room has a peer prefix only on the receiving computer.
   if(pair.here===who)assert.deepEqual(taps.sort(),keys);
   const ids=list=>list.map(key=>key.split('/')[1]).sort();
   assert.deepEqual(ids(taps.concat(other)),ids(keys));
   await until(()=>notices().length>=offset+2*keys.length);
   const retired=notices().slice(offset+keys.length);
   assert.ok(retired.every(r=>!r.message));
   assert.deepEqual(retired.map(r=>r.key).sort(),keys);
   await until(()=>journal().decisions.filter(d=>d.state==='delivered').length===(second?6:3));
   if(second)await until(()=>journal().active===0);
   const {events,decisions,active,rooms}=journal();
   assert.equal(x.daemonPid(),daemon);
   assert.equal(active,second?0:3);
   for(const [session] of rooms){
    const log=events.filter(e=>e.session===session);
    assert.equal(log.filter(e=>e.prompt).length,1);
    assert.equal(log.filter(e=>e.resolved).length,second?2:1);
    assert.equal(log.filter(e=>e.done).length,second?1:0);
    const first=log.find(e=>e.prompt);
    const request=log.find(e=>e[kind]);
    assert.equal(request.run,first.run);
    const rows=decisions.filter(d=>d.session===session);
    const decision=rows.find(d=>second?JSON.parse(d.decision)==='accept':JSON.parse(d.decision)?.answers?.choice?.[0]==='Beta');
    assert.equal(decision?.run,first.run);
    assert.equal(decision.device==='local',pair.here===who);
    if(second){
     assert.equal(log.find(e=>e.done).run,first.run);
     assert.ok(log.find(e=>e.done).done.result);
     assert.deepEqual(log.filter(e=>e.command).map(e=>e.command.status),['completed'])
    }
   }
   await pair.barrier(kind+'-delivered',true);
   console.log(kind,'processed on',who,'alone, same scheduled runs on both hosts')
  }
 }
 // Bring the first saved deadline forward only in this isolated journal.
 // The other two agents must stay alive and still take their own replies.
 async function expire(daemon,state,messages){
  const requests=state.rooms.map(([session,r])=>{
   const e=state.events.find(e=>e.session===session&&e[type]);
   assert.ok(Math.abs(e[type].expires-Date.now()-86400000)<120000);
   return {op:'answer',session,start:r.start,run:e.run,approval:e[type].id,
     id:randomUUID(),decision:approval?'accept':{answers:{choice:['Beta']}}}
  });
  const [late,...valid]=requests;
  const db=new DatabaseSync(path.join(x.base,'host-test.db'));
  try{
   db.exec('PRAGMA busy_timeout=1500');
   assert.equal(db.prepare("UPDATE approval_flow SET expires=1 WHERE id=? AND state='open'").run(late.approval).changes,1)
  }finally{db.close()}
  const cli=await require('./host-client.cjs').connect(x.base,daemon,{reasons:true});
  const send=request=>cli.cmd('remote',{op:'here',request});
  try{
   await assert.rejects(send(late),/만료/);
   for(let n=0;n<100&&journal().active!==2;n++)await sleep(100);
   assert.equal(journal().active,2);
   for(const request of valid)await send(request);
   for(let n=0;n<100&&(journal().active||notices().length<6);n++)await sleep(100);
   const {events,decisions,active}=journal();
   assert.equal(active,0);
   const closed=events.filter(e=>e.run===late.run);
   assert.match(closed.find(e=>e.done).done.error,/기한/);
   assert.ok(!closed.some(e=>e.command));
   assert.equal(decisions.find(d=>d.run===late.run).state,'closed');
   assert.equal(decisions.filter(d=>d.state==='delivered').length,2);
   assert.equal(events.filter(e=>e.done?.result).length,2);
   assert.deepEqual(notices().filter(r=>!r.message).map(r=>r.key).sort(),messages.map(r=>r.key).sort());
   console.log('Deadline enforced, no late delivery, independent runs completed')
  }finally{cli.socket.close()}
 }
 function report(){
  const {events,decisions,active,rooms}=journal();
  console.log('Journal',{active,decisions:decisions.map(d=>d.state),alerts:notices().map(n=>n.message?.[0]||'withdrawn')});
  for(const [sid,r] of rooms){
   const log=events.filter(e=>e.session===sid),end=log.find(e=>e.done)?.done;
   console.log(r.provider,'asked',log.filter(e=>e.question||e.approval).map(e=>e.question?'question':e.approval.kind),
    'last',String(end?.error||end?.result?.text||'').slice(0,115))
  }
 }
 try{
  // A release or probe in the same Cargo output directory must never open
  // the default user profile. Check the isolated CLI markers before launch.
  for(const [exe,marker] of [['skiff','SKIFF_TEST_PHASE'],['skiffd','SKIFF_TEST_WAIT_NOTICES']]){
   const file=path.join(x.base,'bin',exe+(process.platform==='win32'?'.exe':''));
   assert.ok(fs.readFileSync(file).includes(marker),'build the isolated BOT fixture first')
  }
  if(pair)assert.deepEqual(await pair.barrier('mode',{live,type,competing,relay}),{live,type,competing,relay});
  const code='sk'+randomUUID().slice(0,8);
  const dirs=providers.map(provider=>{
   const dir=path.join(x.base,'sample-'+provider);
   fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'check.cjs'),'console.log('+JSON.stringify(code)+')\n');return dir
  });
  x.register(dirs,2);
  if(!live)fs.mkdirSync(path.join(x.base,'registry.fake'));
  let window;
  const receipts=(await phase('clock',{onApp:app=>{window=app},expectWindowClose:true,timeout:60000})).filter(v=>v.stage==='armed');
  const exitAt=Date.now(),due=receipts[0].due;
  assert.equal(window.exitCode,0);
  assert.deepEqual(receipts.map(r=>r.provider),providers);
  assert.ok(receipts.every(r=>r.due===due)&&due>exitAt);
  console.log(type,'app exited',new Date(exitAt).toISOString(),'due',new Date(due).toISOString());
  const daemon=x.daemonPid();assert.ok(daemon);
  const peer=pair&&await join(x,daemon);
  assert.ok(Date.now()<due&&!journal().events.some(e=>e.prompt||e.done));
  const expected=pair?6:3;
  let announced=0;
  while(Date.now()<due+(live?160000:40000)){
   await sleep(450);
   const rows=notices();
   if(rows.length!==announced){console.log('While closed, relative to due time ' +Math.round((Date.now()-due)/1000)+'s',rows.map(n=>n.message?.[0]));announced=rows.length}
   if(rows.some(r=>!r.message))throw Error('Request was withdrawn before a decision');
   if(rows.length>=expected)break;
   if(Date.now()>due&&journal().events.some(e=>e.done))throw Error('Run ended without waiting')
  }
  const messages=notices();
  assert.equal(messages.length,expected,'missing or duplicate alerts');
  assert.ok(messages.every(n=>n.message[1].startsWith(label)&&!/(Alpha|Beta|check\.cjs|BOT_RULE_|BOT_MEMO_)/.test(JSON.stringify(n))));
  assert.equal(new Set(messages.map(n=>n.key)).size,expected);
  const before=journal();
  assert.equal(before.active,3);
  assert.equal(before.decisions.filter(d=>d.state==='open').length,3);
  assert.equal(before.rooms.length,3);
  assert.equal(before.events.filter(e=>e[type]).length,3);
  const local=before.rooms.map(([id,r])=>({id,name:r.name}));
  for(const {id,name} of local)assert.ok(messages.some(n=>n.key.startsWith('/'+id+'/')&&n.message[0]===name));
  if(pair){
   const other=await pair.barrier('waiting',local);
   for(const {id,name} of other)assert.ok(messages.some(n=>n.key.startsWith(peer+'/'+id+'/')&&n.message[0]===name))
  }
  console.log('Observed every '+type+' before restarting UI');
  await sleep(2500);
  if(expiry)return await expire(daemon,before,messages);
  if(relay)return await handoff(daemon,messages);
  const responses=competing?await race(daemon,peer,before):(await phase('answer',{timeout:200000})).filter(v=>v.stage==='continued');
  assert.equal(responses.length,3);
  for(const {key,provider,peer} of responses){
   assert.ok(messages.some(n=>n.key===key&&n.message[0]===type+' '+provider),'notification key must open the same request');
   console.log(provider,peer?'remote':'local','continued')
  }
  if(pair)await pair.barrier('answered',true);
  for(let i=0;i<45&&notices().length<expected*2;i++)await sleep(400);
  assert.equal(x.daemonPid(),daemon);
  const {events,active,decisions,rooms}=journal();
  assert.equal(active,0);assert.equal(decisions.length,3);
  assert.equal(events.filter(e=>e.prompt).length,3);
  assert.equal(events.filter(e=>e.done).length,3);
  for(const [sid,r] of rooms){
   const log=events.filter(e=>e.session===sid);
   const input=log.find(e=>e.prompt),end=log.find(e=>e.done);
   assert.ok(end.done.result&&!end.done.error&&input.run===end.run);
   const d=decisions.find(v=>v.session===sid&&v.run===input.run);
   assert.ok(d?.decision&&d.state==='delivered','answer not delivered '+d?.state);
   assert.equal(d.device==='local',!responses.find(res=>res.provider===r.provider).peer);
   assert.equal(log.filter(e=>e.resolved).length,1,'single resolution');
   if(live)assert.ok(end.done.result.text.toLowerCase().includes(approval?code:'beta'),'outcome '+r.provider)
  }
  assert.deepEqual(notices().filter(n=>!n.message).map(n=>n.key).sort(),messages.map(n=>n.key).sort());
  assert.equal(notices().length,expected*2,'repeat notification');
  if(pair)await pair.barrier('cleared',true);
  console.log('Scheduled '+type+' passed, posted and withdrawn once per device, same runs',live?'live':'scripted')
 }catch(e){if(pair)pair.publish('error',true);try{report()}catch{}throw e}
 finally{await x.cleanup()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
