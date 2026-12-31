'use strict';
// node tests/native/build.cjs BOT, then node tests/native/bot-schedule.cjs
// Use SKIFF_BOT_LIVE=1 with --live to spend exactly one real turn per provider.
const {fixture,sleep}=require('./fixture.cjs');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const live=process.argv.includes('--live');
const recover=process.argv.includes('--recover');
const [mode,exchange,port]=process.argv.slice(2);
const pair=mode==='--paired'&&require('./peer-exchange.cjs').exchangeAt(exchange);
if(pair)assert.ok(/^45\d{3}$/.test(port)&&!recover);
assert.ok(!(live&&recover),'Daemon downtime uses isolated scripted providers');
assert.ok(!live||process.env.SKIFF_BOT_LIVE==='1','Live CLI checks require SKIFF_BOT_LIVE=1');
const providers=['codex','claude','antigravity'];
// Only exchange invitations for two private fixtures. Compare actual room
// IDs and command runs in both directions, without sending a peer turn.
async function join(x,pid){
 const host=await require('./host-client.cjs').connect(x.base,pid);
 const remote=args=>host.cmd('remote',args);
 try{
  const {token}=await remote({op:'invite'});
  const other=await pair.barrier('invite',{token});
  const {id}=await remote({op:'join',token:other.token,name:pair.other,device:pair.here});
  await pair.barrier('joined',true);
  if(process.platform==='darwin')for(const side of [pair.here,pair.other])fs.unlinkSync(path.join(exchange,side+'-invite'));
  return id
 }finally{host.socket.close()}
}
async function verifyPeer(x,pid,id,done){
 const expected=await pair.barrier('finished',done.events.filter(e=>e.prompt).map(e=>({session:e.session,run:e.run})));
 const host=await require('./host-client.cjs').connect(x.base,pid);
 try{
  const rpc=request=>host.cmd('remote',{op:'rpc',id,request});
  const catalog=await rpc({op:'list'});
  assert.ok(!catalog.schedules,'peer received clocks');
  const runs=catalog.rooms.filter(r=>r.bot&&r.runAt);
  assert.equal(runs.length,3,'peer results');
  for(const {session,run} of expected){
   const row=runs.find(r=>r.id===session);
   assert.ok(row&&!row.routineId&&!row.scheduledAt&&!row.scheduleCommand,'peer received private clock fields or wrong session');
   const {events}=await rpc({op:'sync',session,start:row.start,from:0});
   assert.equal(events.filter(e=>e.run===run&&e.body.prompt).length,1,'mirrored prompt');
   assert.equal(events.filter(e=>e.run===run&&e.body.done).length,1,'mirrored result');
   assert.ok(!/BOT_RULE_|BOT_MEMO_/.test(JSON.stringify(events)),'private bot settings were published')
  }
  await pair.barrier('seen',true);
  console.log('Peer saw all 3 conversations with matching run IDs and no private clocks')
 }finally{host.socket.close()}
}
async function run(){
 const x=fixture(),sample=path.join(x.base,'sample'),fake=path.join(x.base,'registry.fake');
 const extra={SKIFF_REAL_PROVIDERS:live?'1':'0',SKIFF_TEST_BACKGROUND:'1'};
 if(pair)extra.SKIFF_TEST_PEER_PORT=port;
 const phase=(kind,options)=>x.phase(['bot',kind,live?'live':'scripted',pair?'paired':'single'].join('-'),{extra,...options});
 function journal(){
  const db=new DatabaseSync(path.join(x.base,'host-test.db'),{readOnly:true});
  try{
   db.exec('PRAGMA busy_timeout=1500;BEGIN');
   const catalog=JSON.parse(db.prepare("SELECT value FROM meta WHERE key='remote-v1'").get().value);
   const events=db.prepare("SELECT at,session,run,body FROM events WHERE json_type(body,'$.prompt')='text' OR json_type(body,'$.done')='object' ORDER BY seq").all()
    .map(e=>({...e,...JSON.parse(e.body)}));
   const pending=db.prepare('SELECT count(*) AS n FROM active_turns').get().n;
   const scheduled=Object.entries(catalog.rooms).filter(([,r])=>r.scheduledAt);
   return {events,pending,scheduled,notices:Object.values(catalog.schedules||{}).map(p=>p.notice).filter(Boolean)}
  }finally{db.close()}
 }
 try{
  if(pair){
   const peer=await pair.barrier('mode',{live});
   assert.equal(peer.live,live,'Both test runners must opt in to the same mode')
  }
  fs.mkdirSync(sample);x.register([sample],2);
  if(!live)fs.mkdirSync(fake);
  let window;
  const receipts=(await phase('clock',{onApp:app=>{window=app},expectWindowClose:true,timeout:65000})).filter(v=>v.stage==='armed');
  const exitAt=Date.now(),due=receipts[0].due;
  assert.equal(window.exitCode,0);
  assert.deepEqual(receipts.map(v=>v.provider),providers);
  assert.ok(receipts.every(r=>r.due===due)&&due>exitAt,'close must precede due time');
  let daemon=x.daemonPid();assert.ok(daemon);
  assert.equal(journal().events.length,0,'no turns in preview or before the deadline');
  console.log('Native app exited',new Date(exitAt).toISOString(),'scheduled',new Date(due).toISOString());
  const peer=pair&&await join(x,daemon);
  if(pair)assert.ok(Date.now()<due,'pairing must finish before the deadline');
  if(recover){
   await x.stopDaemon();
   await sleep(Math.max(0,due+3000-Date.now()));
   assert.equal(journal().events.length,0,'work fired during downtime');
   const exe=path.join(x.base,'bin',process.platform==='win32'?'skiffd.exe':'skiffd');
   const env={...process.env,...extra,SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:x.id};
   const child=require('node:child_process').spawn(exe,[path.join(x.base,'registry.json')],{env,cwd:x.base,windowsHide:true,stdio:'ignore'});
   await require('node:events').once(child,'spawn');
   daemon=child.pid;
   console.log('Only the daemon relaunched at',new Date().toISOString())
  }
  const until=due+(live?240000:45000);
  let done;
  while(Date.now()<until){
   await sleep(450);
   const state=journal();
   if(state.notices.length&&!state.pending)throw Error('Schedule: '+state.notices.join(', ').slice(0,170));
   if(state.events.filter(v=>v.done).length>=3&&!state.pending){done=state;break}
  }
  if(!done){
   const {pending,events,scheduled,notices}=journal();
   throw Error('Clock timeout '+JSON.stringify({pending,events:events.length,scheduled:scheduled.length,notices}))
  }
  assert.equal(x.daemonPid(),daemon,'owner daemon unexpectedly changed');
  assert.equal(done.scheduled.length,3);
  assert.equal(done.events.length,6,'exactly one prompt and one response per provider');
  const errors=[];
  for(const {provider,receipt,model} of receipts)try{
   const [sid,r]=done.scheduled.find(([,v])=>v.provider===provider)||[];
   assert.equal(r?.model,model,provider);
   assert.equal(r.scheduledAt,due);
   const [input,answer]=done.events.filter(v=>v.session===sid);
   assert.ok(input.prompt&&answer.done&&input.run===answer.run,provider);
   assert.ok(input.at*1000>=due&&input.at*1000<due+15000,provider+' timing');
   if(recover)assert.ok(input.at*1000>=due+3000,provider+' must catch up on restart');
   assert.ok(!answer.done.error,provider+' failed: '+String(answer.done.error).slice(0,130));
   if(live)assert.ok(answer.done.result.text.toLowerCase().includes(receipt),provider+' did not use its receipt');
   console.log(provider,'started +'+(input.at-due/1000)+'s, completed +'+(answer.at-due/1000)+'s, confirmed while closed')
  }catch(error){errors.push(provider+': '+error.message)}
  assert.deepEqual(errors,[],'provider checks: '+errors.join(', '));
  if(pair)await verifyPeer(x,daemon,peer,done);
  await x.stopDaemon();
  const restored=await phase('wake');
  assert.deepEqual(restored.filter(v=>v.stage==='recovered').map(v=>v.provider),providers);
  await sleep(2600);
  assert.equal(journal().events.length,6,'replayed on restart');
  assert.deepEqual(fs.readdirSync(sample),[]);
  if(!live){
   const calls=fs.readFileSync(path.join(fake,'calls'),'utf8').trim().split('\n').map(s=>JSON.parse(s)).filter(v=>v.prompt);
   assert.equal(calls.length,3);
   for(const v of calls){
    assert.ok(!v.prior&&v.scheduled);
    assert.doesNotMatch(v.prompt,/BOT_RULE_|BOT_MEMO_/);
    assert.match(v.botProfile,/BOT_RULE_/);
   }
  }
  console.log('Closed app bot schedule checks passed',live?'live':'scripted')
 }catch(error){if(pair)pair.publish('error',true);throw error}
 finally{await x.cleanup()}
}
module.exports={join};
if(require.main===module)run().catch(e=>{console.error(e);process.exitCode=1});
