'use strict';
// Build with node tests/native/build.cjs BOT. Default is offline. To also
// exchange turns, start on both peers with the same private directory, port
// and (optionally) 'live'. The opt-in must match on both before any prompt.
// SKIFF_BOT_LIVE=1 and --project perform one manual read per provider with
// one exact, local read of the new sample's readme.txt allowed per turn.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const assert=require('node:assert/strict'),{once}=require('node:events');
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const args=process.argv.slice(2),projectOnly=args.length===1&&args[0]==='--project';
const [exchange,port,mode]=projectOnly?[]:args,live=projectOnly||mode==='live';
if(projectOnly)assert.equal(process.env.SKIFF_BOT_LIVE,'1','Live CLI checks require SKIFF_BOT_LIVE=1');
assert.ok(!mode||live&&process.env.SKIFF_BOT_LIVE==='1');
assert.ok(!exchange&&!port&&!mode||exchange&&/^45\d{3}$/.test(port));
const pair=exchange&&require('./peer-exchange.cjs').exchangeAt(exchange);
// Between fixture processes, model a 0.5 host with indexed bot rows and
// a prior provider room. Keep its event log, including its resume handle.
async function legacyFixture(base){
 // Windows can still be releasing the fixture daemon's WAL handles. Only
 // retry the atomic fixture preparation, never any agent action.
 for(let n=0;;n++){
  try{return writeLegacyRows(base)}
  catch(error){
   if(process.platform!=='win32'||n===4||![5,6,10].includes(error.errcode&255))throw error;
   await sleep(60*(n+1))
  }
 }
}
function writeLegacyRows(base){
 const db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'));
 try{
  db.exec('BEGIN IMMEDIATE');
  const doc='skiff-smoke-v2',key='remote-v1';
  const state=JSON.parse(db.prepare('SELECT value FROM docs WHERE key=?').get(doc).value);
  const data=JSON.parse(db.prepare('SELECT value FROM meta WHERE key=?').get(key).value);
  const bot=state.botProfiles.findIndex(p=>p.name==='Test codex');
  const t=state.botThreads.find(t=>t.home&&t.bot===bot),room=data.rooms[t.roomId];
  assert.equal(room.bot,true);
  data.rooms[t.roomId]={scope:room.scope,name:room.name,provider:room.provider,model:room.model,
   start:room.floor,instruction:room.instruction};
  for(const field of ['uid','botId','roomId','latest'])delete t[field];
  const r=state.routines[0];
  for(const field of ['uid','botId','scheduleState'])delete r[field];
  state.botThreads.push({name:'Legacy result',bot:r.bot,routine:0,date:'2025-06-10',time:'13:31',
   messages:[{text:'OLD_LOCAL_ONLY',time:'13:31'}],draft:'PRIVATE_DRAFT'});
  db.prepare('UPDATE docs SET value=?,rev=rev+1 WHERE key=?').run(JSON.stringify(state),doc);
  db.prepare('UPDATE meta SET value=? WHERE key=?').run(JSON.stringify(data),key)
  db.exec('COMMIT')
 }finally{db.close()}
}
// Check the owner journal after both clients have finished their second
// turn. Neither a matching answer on a new thread nor duplicated messages
// from retrying a paired send count as a successful resume.
function checkLiveResume(base){
 const db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
 try{
  db.exec('PRAGMA busy_timeout=3000;BEGIN');
  const {rooms}=JSON.parse(db.prepare("SELECT value FROM meta WHERE key='remote-v1'").get().value);
  const read=db.prepare('SELECT run,body FROM events WHERE session=? ORDER BY seq');
  for(const provider of ['codex','claude','antigravity']){
   const found=Object.entries(rooms).filter(([,r])=>r.bot&&r.home&&r.provider===provider&&r.name==='Test '+provider);
   assert.equal(found.length,1,provider+' bot home');
   const rows=read.all(found[0][0]).map(e=>({run:e.run,b:JSON.parse(e.body)}));
   const prompts=rows.filter(e=>e.b.prompt);
   assert.equal(prompts.length,2,provider+' prompt count');
   assert.notEqual(prompts[0].run,prompts[1].run);
   const sample=prompts[0].b.prompt.match(/code ([0-9a-f]{8})/)?.[1];
   assert.ok(sample&&!prompts[1].b.prompt.includes(sample),'sample must only be in the first message');
   const ids=prompts.map(({run})=>{
    const events=rows.filter(e=>e.run===run).map(e=>e.b);
    const done=events.filter(e=>e.done);
    assert.ok(done.length===1&&done[0].done.result&&!done[0].done.error,provider+' must finish once');
    const threads=new Set(events.map(e=>e.thread).filter(Boolean));
    assert.equal(threads.size,1,provider+' provider thread per turn');
    return [...threads][0]
   });
   assert.ok(ids[0]===ids[1],provider+' provider thread changed on resume');
   console.log(provider,'same provider thread and two distinct completed turns')
  }
 }finally{db.close()}
}
async function run(){
 const x=fixture(),at=(...p)=>path.join(x.base,...p),repo=at('sample');
 const extra={SKIFF_REAL_PROVIDERS:live?'1':'0',SKIFF_TEST_BACKGROUND:'1',...(pair?{SKIFF_TEST_PEER_PORT:port}:{})};
 const phase=name=>x.phase(['bot',name,live?'live':'scripted',pair?'paired':'single'].join('-'),{extra,timeout:live?380000:120000});
 const fake=at('registry.fake');
 const records=()=>fs.readFileSync(path.join(fake,'calls'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(a=>!a.usage);
 const calls=()=>records().filter(a=>a.prompt);
 let host,daemon;
 try{
  if(pair)assert.equal((await pair.barrier('ready',{live})).live,live);
  const marker='sample-'+require('node:crypto').randomBytes(8).toString('hex');
  fs.mkdirSync(repo);fs.writeFileSync(path.join(repo,'readme.txt'),marker+'\n');
  x.register([repo],2);
  if(projectOnly){
   const checked=await phase('project');
   const results=checked.filter(s=>s.stage==='manual read');
   assert.deepEqual(results.map(s=>s.provider),['codex','claude','antigravity']);
   for(const result of results)assert.equal(result.marker,marker,result.provider+' did not read the project file');
   assert.deepEqual(fs.readdirSync(repo),['readme.txt']);
   assert.equal(fs.readFileSync(path.join(repo,'readme.txt'),'utf8'),marker+'\n');
   console.log('Bot manual project checks passed live');
   return
  }
  if(!live)fs.mkdirSync(fake);
  await phase('local');
  await x.stopDaemon();
  if(!pair&&!live)await legacyFixture(x.base);
  if(!live){
   const seen=calls();
   assert.equal(seen.length,3);
   for(const a of seen){
    assert.doesNotMatch(a.prompt,/BOT_RULE_|BOT_MEMO_|OLD_LOCAL_ONLY|PRIVATE_DRAFT/);
    assert.match(a.botProfile,/BOT_RULE_/);assert.doesNotMatch(a.botProfile,/OLD_LOCAL_ONLY|PRIVATE_DRAFT/);
    assert.equal(a.prior,null);assert.equal(a.tier,null);
    assert.equal(a.botProfile.includes('BOT_MEMO_'),a.provider==='claude')
   }
  }
  if(pair){
   const env={...process.env,...extra,SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:x.id};
   daemon=cp.spawn(at('bin',process.platform==='win32'?'skiffd.exe':'skiffd'),[at('registry.json')],{cwd:x.base,env,windowsHide:true,stdio:'ignore'});
   await once(daemon,'spawn');
   host=await connect(x.base,daemon.pid,{daemon,reasons:true});
   const remote=args=>host.cmd('remote',args);
   for(let n=0;n<40&&!(await remote({op:'status'})).ip;n++)await sleep(100);
   const {token}=await remote({op:'invite'});
   const peer=await pair.barrier('invite',{token});
   const {id}=await remote({op:'join',token:peer.token,name:pair.other,device:pair.here});
   await pair.barrier('joined',true);
   if(process.platform==='darwin')for(const side of [pair.here,pair.other])fs.unlinkSync(exchange+'/'+side+'-invite');
   const catalog=await remote({op:'rpc',id,request:{op:'list'}});
   const rooms=catalog.rooms.filter(v=>v.bot&&v.home&&v.name.startsWith('Test '));
   assert.equal(rooms.length,3);
   assert.doesNotMatch(JSON.stringify(rooms),/BOT_RULE_|BOT_MEMO_|OLD_LOCAL_ONLY|PRIVATE_DRAFT/);
   console.log('Paired',pair.here,rooms.length,'bot homes without private settings');
  }
  await phase('resume');
  if(pair)await pair.barrier('finished',true);
  if(pair&&live)checkLiveResume(x.base);
  if(!live){
   const seen=calls();
   for(const a of seen.slice(0,3)){
    const same=seen.filter(v=>v.session===a.session);
    assert.equal(same.length,2);
    assert.equal(same[1].prior,'fake-'+a.run)
   }
   assert.equal(records().filter(a=>a.decision==='decline').length,1);
   assert.equal(seen.length,10);
   for(const a of seen){
    assert.doesNotMatch(a.prompt,/BOT_RULE_|BOT_MEMO_|OLD_LOCAL_ONLY|PRIVATE_DRAFT/);
    assert.match(a.botProfile,/BOT_RULE_/);
    assert.equal(a.scheduled,false,'only a scheduler slot may change the turn mode')
   }
   assert.equal(seen.filter(a=>a.prompt.includes('ROUTINE_RUN')).length,1);
   const linked=seen.filter(a=>a.tier!==null);
   assert.equal(linked.length,3);
   for(const a of linked){
    assert.equal(a.tier,2);assert.equal(fs.realpathSync.native(a.root),fs.realpathSync.native(repo));
   }
  }
  console.log('Bot chat checks passed',live?'live':'scripted',pair?'paired':'local')
 }catch(e){if(pair)pair.publish('error',true);throw e}
 finally{
  host?.socket.close();
  try{await x.cleanup()}finally{if(daemon&&daemon.exitCode===null&&daemon.signalCode===null)daemon.kill()}
 }
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
