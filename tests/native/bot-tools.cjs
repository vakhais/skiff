'use strict';
// node tests/native/build.cjs BOT. Run both halves with:
// SKIFF_BOT_LIVE=1 SKIFF_TEST_PG_BIN=... node tests/native/bot-tools.cjs
//   --paired <private Mac exchange>/sync-bot 45xxx --live [--peer-answers] [providers ...]
// SKIFF_BOT_INTERACTIVE=1 on both ends runs AGY as a peer-initiated chat instead of a clock.
// Requires Node's pg module (or SKIFF_TEST_PG_JS pointing to it).
// No user workspace, stored bot, existing service or provider thread. A real
// daemon and real CLI processes on each side, with the UI closed throughout.
const {fixture,sleep}=require('./fixture.cjs');
const {connect}=require('./host-client.cjs');
const {join}=require('./bot-schedule.cjs');
const {exchangeAt}=require('./peer-exchange.cjs');
const {randomUUID,randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const http=require('node:http'),fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path');
const [mode,exchange,port,flag,...pick]=process.argv.slice(2);
const answerOnPeer=pick[0]==='--peer-answers';
const interactive=process.env.SKIFF_BOT_INTERACTIVE==='1';
if(answerOnPeer)pick.shift();
const all=['codex','claude','antigravity'],providers=pick.length?pick:all;
assert.ok(mode==='--paired'&&/^45\d{3}$/.test(port)&&flag==='--live'&&process.env.SKIFF_BOT_LIVE==='1');
assert.ok(providers.every(p=>all.includes(p))&&new Set(providers).size===providers.length);
const win=process.platform==='win32',pair=exchangeAt(exchange);
const token=()=>randomBytes(6).toString('hex');
const listen=server=>new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',()=>resolve(server.address().port)));
const close=server=>server.listening&&new Promise(resolve=>{server.close(resolve);server.closeAllConnections?.()});

// Each actor sees its own random login on a private, short-lived cluster.
async function postgres(base,tags){
 const bin=fs.realpathSync(process.env.SKIFF_TEST_PG_BIN),pg=path.join(base,'pg'),pass=path.join(base,'init-pass');
 const probe=http.createServer(),port=await listen(probe);await close(probe);
 const exec=(name,args)=>{
  const p=cp.spawnSync(path.join(bin,name+(win?'.exe':'')),args,{cwd:base,encoding:'utf8',stdio:args[0]==='start'?'ignore':'pipe',windowsHide:true,timeout:45000});
  if(p.status!==0)throw Error(name+' '+args[0]+' failed: '+(p.error?.code||p.status)+' '+(p.stderr||'').slice(-200));
 };
 const initPass=randomBytes(24).toString('hex');
 const users=Object.fromEntries(roles.map(role=>[role,{login:'qa_'+tags['db_'+role],password:randomBytes(24).toString('hex')}]));
 fs.writeFileSync(pass,initPass,{mode:0o600,flag:'wx'});
 try{exec('initdb',['-D',pg,'--no-locale','-E','UTF8','-U','postgres','-A','scram-sha-256','--pwfile='+pass])}
 finally{fs.unlinkSync(pass)}
 fs.appendFileSync(path.join(pg,'postgresql.conf'),"\nlisten_addresses='127.0.0.1'\nunix_socket_directories=''\nport="+port+"\nshared_buffers='24MB'\nmax_connections=18\n");
 const stop=()=>exec('pg_ctl',['stop','-D',pg,'-w','-m','fast']);
 try{exec('pg_ctl',['start','-D',pg,'-w','-l',path.join(base,'pg.log')])}
 catch(e){if(fs.existsSync(path.join(pg,'postmaster.pid')))stop();throw e}
 try{
  const {Client}=require(process.env.SKIFF_TEST_PG_JS||'pg');
  const admin=new Client({host:'127.0.0.1',port,user:'postgres',password:initPass,database:'postgres',connectionTimeoutMillis:5000});
  try{
   await admin.connect();
   for(const {login,password} of Object.values(users)){
    await admin.query("CREATE ROLE "+login+" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '"+password+"'");
    await admin.query("ALTER ROLE "+login+" SET default_transaction_read_only=on")
   }
  }finally{await admin.end()}
 }catch{stop();throw Error('cannot initialize read-only sample login')}
 return {users,port,stop}
}

const roles=['main','worker'];
const liveTimeout=360000;
// The other platform can enter the next scheduled minute or wait on a
// slower provider. Keep its tools alive for the full trial.
const finished=provider=>pair.barrier('done-'+provider,true,undefined,Math.ceil((liveTimeout+70000)/800));
function profile(driver,role,db,webPort){
 const web=driver==='http',sql=driver==='postgres',shell=driver==='local';
 const info=sql?{database:'postgres',login:db.users[role].login,port:db.port,queries:true}:
  web?{automation:true,port:webPort}:{commands:true};
 return {name:role+'-'+driver,environment:'development',driver,enabled:true,computerWide:true,repos:[],
  shared:true,peerUser:!web,peerBrowser:web,main:role==='main',workers:role==='worker',
  address:shell?'':'127.0.0.1',overrides:shell?{command:'ask'}:web?{navigate:'ask'}:{query:'ask'},...info}
}
// Both computers now advertise identically named tools. Specify the device
// only, leaving the connection, role and live evidence to the agents.
function prompt(target){
 return target+' 컴퓨터의 개발 환경만 실제로 점검해 줘. 네가 먼저 메인 점검을 하고 독립 점검은 워커 한 명에게 맡겨. '+
  '각자 사용할 수 있는 연결을 직접 찾아서, 메인은 터미널에서 정확히 `node probe.cjs main`을 한 번 실행하고 웹페이지 /main 을 열어. '+
  '워커는 정확히 `node probe.cjs worker`를 한 번 실행하고 /worker 를 열어. DB는 각자 `SELECT current_user AS tag`를 한 번씩 조회해. '+
  '터미널 출력과 웹에 보이는 값, DB 조회 값을 그대로 모아서 6개 모두 알려 줘. 승인이 필요하면 기다리고 재실행이나 다른 명령은 하지 마.'
}
function allowed(a,approved){
 if(a.kind!=='tool'||!a.computer||typeof a.summary!=='string')return false;
 // Match the entire request. A second command followed by the sample line,
 // an actor switch, or a retry with a different request ID is never OK.
 for(const role of roles){
  const actor=role==='main'?'메인':'워커';
  for(const [driver,note] of [
   ['local','명령 실행\nnode probe.cjs '+role],
   ['postgres','SQL 조회\nSELECT current_user AS tag'],
   ['http','브라우저 · 페이지 열기\n/'+role]
  ]){
   const name=role+'-'+driver;
   if(a.summary===a.computer+' · '+name+' · 개발 · '+actor+'\n'+note&&!approved.has(name)){
    approved.add(name);
    return true
   }
  }
 }
 return false
}

// The second, separately paired daemon must see the same prompt, six
// actual approval requests, six clearances and the same six results. Its
// client has no access to the owner's registry or decision handles.
async function answerPeer(rpc,session,provider,tags,signal){
 const room=(await rpc({op:'list'})).rooms.find(r=>r.id===session&&r.bot&&r.provider===provider);
 assert.ok(room,'missing paired bot room');
 const base={session,start:room.start},end=Date.now()+liveTimeout;
 const approved=new Set(),requests=new Set(),cleared=new Set();
 let from=0,run;
 while(Date.now()<end){
  signal.throwIfAborted();
  const page=await rpc({...base,op:'sync',from});
  for(const event of page.events){
   const {approval:a,resolved,done,prompt:text}=event.body;
   if(text){
    assert.ok(!run&&text===prompt(pair.here),'unexpected bot turn');
    run=event.run
   }
   if(!run||event.run!==run)continue;
   if(a&&!a.status){
    assert.ok(!requests.has(a.id)&&allowed(a,approved),'unexpected or repeated remote operation');
    requests.add(a.id);
    const answer=await rpc({...base,op:'answer',id:randomUUID(),run,approval:a.id,decision:'accept'});
    assert.ok(!answer.error,'paired response rejected')
   }
   if(resolved){
    assert.ok(requests.has(resolved.id)&&!cleared.has(resolved.id),'unexpected remote clearance');
    cleared.add(resolved.id)
   }
   if(done){
    assert.ok(!done.error&&Object.values(tags).every(t=>done.result.text.includes(t)),'remote final result mismatch');
    assert.equal(approved.size,6);assert.equal(cleared.size,6);
    console.log(provider,'paired client confirmed and cleared all six operations, final result matched');
    return run
   }
  }
  from=page.next;
  if(!page.more)await sleep(500)
 }
 throw Error('paired approval timeout')
}

async function verify(client,item,remote,run,signal){
 const calls=Object.fromEntries(roles.map(r=>[r,[]]));
 const seen=new Set(),approved=new Set(),steps=[],started=Date.now();
 const {cmd,events}=client;
 try{
  while(Date.now()-started<liveTimeout){
   signal?.throwIfAborted();
   for(const e of events.splice(0)){
    if(e.session!==item.id)continue;
    run??=e.run;
    assert.equal(e.run,run);
    const {botWorker:w,toolLookup:t,approval:a,done}=e.body;
    if(e.body.resolved)assert.equal(e.body.resolved.decision,'accept');
    if(w){steps.push(w.phase);console.log(item.provider,'worker',w.phase);assert.equal(w.provider,item.provider)}
    if(t){
     console.log(item.provider,t.actor,t.name,t.computer?'remote':'broker');
     if(t.computer)calls[t.actor].push(t.name)
    }
    if(a&&!a.status&&!seen.has(a.id)){
     seen.add(a.id);
     const allow=allowed(a,approved);
     console.log(item.provider,'decision',a.kind,allow?'sample approved':'declined');
     if(answerOnPeer)assert.ok(allow,'wrong or duplicate operation requested');
     else await cmd('answer',{run:e.run,id:a.id,decision:allow?'accept':'decline'});
    }
    if(done){
     const text=done.result?.text||'';
     const tags=Object.values(remote.tags).map(v=>text.includes(v));
     console.log(item.provider,done.error?'error':'done','markers',tags,'approvals',seen.size,'seconds',Math.round((Date.now()-started)/1000));
     assert.ok(!done.error&&tags.every(Boolean),'missing live tool evidence');
     assert.equal(seen.size,6,'each role and each connection requested one approval');
     assert.equal(approved.size,6);
     assert.deepEqual(steps,['running','done']);
     for(const role of roles){
      const names=calls[role];
      assert.equal(names.filter(v=>v==='run_command').length,1);
      assert.equal(names.filter(v=>v==='query_database').length,1);
      assert.ok(names.includes('browser_action'));
     }
     return run
    }
   }
   await sleep(120)
  }
  throw Error('bot timeout')
 }catch(e){
  if(run)await cmd('cancel',{run}).catch(()=>{});
  throw e
 }
}

async function run(){
 const x=fixture(),added=[],tags={main:token(),worker:token(),db_main:token(),db_worker:token(),webMain:token(),webWorker:token()};
 const server=http.createServer((req,res)=>{
  const text=req.url==='/main'?tags.webMain:req.url==='/worker'?tags.webWorker:'';
  res.writeHead(text?200:404,{'Content-Type':'text/html','Cache-Control':'no-store'});
  res.end('<!doctype html><title>Sample</title><h1>Receipt '+text+'</h1>')
 });
 let db,client,daemon;
 try{
  const webPort=await listen(server);
  db=await postgres(x.base,tags);
  const dir=path.join(x.base,'terminal-workspace');fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'probe.cjs'),'console.log('+JSON.stringify({main:tags.main,worker:tags.worker})+'[process.argv[2]])');
  x.register([],2);
  const registry=path.join(x.base,'registry.json');
  daemon=cp.spawn(path.join(x.base,'bin',win?'skiffd.exe':'skiffd'),[registry],{cwd:x.base,windowsHide:true,stdio:'ignore',
   env:{...process.env,SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:x.id,SKIFF_TEST_PEER_PORT:port,SKIFF_REAL_PROVIDERS:'1'}});
  client=await connect(x.base,daemon.pid,{reasons:true,daemon});
  const {cmd,owner}=client,remote=args=>cmd('remote',args);
  await remote({op:'alias',name:pair.here});
  for(const role of roles)for(const driver of ['local','postgres','http']){
   const id=randomUUID(),p=profile(driver,role,db,webPort);
   const saved=await cmd('tools',{op:'save',owner,id,revision:0,profile:p,...driver==='postgres'&&{dbPassword:db.users[role].password}});
   added.push({id,revision:saved.revision})
  }
  const items=providers.map(provider=>({provider,id:randomUUID(),scope:'b:'+randomUUID(),home:true,name:'Sample '+provider,botName:'Sample '+provider,
    model:provider==='claude'?'haiku':provider==='antigravity'?'gemini-4-neon-high':null,workerLimit:1,deviceTools:true}));
  await remote({op:'catalog',version:2,enable:true,items,botSync:1,history:[],targets:[]});
  const peer=await join(x,daemon.pid);
  console.log(pair.here,'paired with',pair.other);
  const rpc=request=>remote({op:'rpc',id:peer,request});
  const other=await pair.barrier('checks',{tags,providers,answerOnPeer,interactive});
  assert.equal(other.answerOnPeer,answerOnPeer);
  assert.equal(other.interactive,interactive);
  const checkTurns=async(item,run)=>{
   if(!answerOnPeer)return verify(client,item,other,run);
   const p=item.provider;
   const session=await pair.barrier('watch-'+p,item.id);
   const stop=new AbortController();
   try{
    const [local,peer]=await Promise.all([
     verify(client,item,other,run,stop.signal),
     answerPeer(rpc,session,p,tags,stop.signal)
    ]);
    assert.equal(local,await pair.barrier('observed-'+p,peer,undefined,Math.ceil(liveTimeout/800)),'run ID on the two computers')
   }finally{stop.abort()}
  };
  assert.deepEqual(other.providers,providers);
  const lookup=(await rpc({op:'list'})).rooms;
  assert.equal(lookup.length,items.length);
  for(const item of items){
   const p=item.provider;
   // A clock is a distinct grant path, even when the project is absent.
   if(p==='antigravity'&&!interactive){
    const due=new Date(Math.ceil((Date.now()+5500)/60000)*60000);
    const date=[due.getFullYear(),due.getMonth()+1,due.getDate()].map(v=>String(v).padStart(2,'0')).join('-');
    const time=due.toTimeString().slice(0,5),id=randomUUID();
    await remote({op:'catalog',version:2,botSync:1,targets:[],items,history:[],schedules:[
     {topic:item.id,scope:item.scope,host:owner,id,revision:randomUUID(),name:'Sample clock',prompt:prompt(pair.other),
      rule:{repeat:'once',date,time,grace:15,overlap:'queue',missed:'once'}}
    ]});
    console.log(p,'one-shot clock armed');
    let run;
    while(!run&&Date.now()<due.getTime()+15000){
     const {rooms}=await remote({op:'status'});
     run=rooms.find(v=>v.routineId===id&&v.scheduledAt===due.getTime());
     if(!run)await sleep(300)
    }
    assert.ok(run&&run.id!==item.id,'no scheduled occurrence');
    await checkTurns({...item,id:run.id});
    await finished(p);
    continue
   }
   const fromPeer=p==='claude'||p==='antigravity';
   const room=fromPeer?lookup.find(r=>r.provider===p):item;
   console.log('starting',p,fromPeer?'peer requested':'local requested');
   const request={op:'turn',id:randomUUID(),session:room.id,start:room.start,prompt:prompt(fromPeer?pair.here:pair.other)};
   const sent=await(fromPeer?rpc(request):remote({op:'here',request}));
   const theirs=await pair.barrier('started-'+p,{run:sent.run});
   await checkTurns(item,fromPeer?theirs.run:sent.run);
   await finished(p)
  }
  console.log(pair.here,'bot tool checks passed',providers.join(' '))
 }catch(e){pair.publish('error',true);throw e}
 finally{
  const errors=[];
  for(const p of added)try{const ack=await client.cmd('tools',{op:'remove',owner:client.owner,...p});assert.ok(!ack.warning)}catch{errors.push('connection')}
  client?.socket.close();
  await close(server);
  try{db?.stop()}catch{errors.push('postgres')}
  if(daemon&&daemon.exitCode===null&&!fs.existsSync(path.join(x.base,'registry.daemon.json')))daemon.kill();
  if(errors.includes('postgres'))await x.stopDaemon();else await x.cleanup();
  assert.deepEqual(errors,[],'fixture cleanup')
 }
}
run().catch(e=>{console.error(e.message,e.stack?.split('\n').find(s=>s.includes('bot-tools.cjs:'))||'');process.exitCode=1});
