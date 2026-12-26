'use strict';
// Only accept a fresh sql-lab.cjs fixture. No credentials in argv, logs, agent
// prompts or the test repo. An isolated daemon and registry for every run.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto'),assert=require('node:assert/strict');
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const engines={postgres:'PostgreSQL',mysql:'MySQL',mariadb:'MariaDB'};
const sql='SELECT marker FROM qa_records WHERE id = 1';
const providers=['codex','claude','antigravity'];
if(providers.some(v=>process.argv.includes(v)))process.env.SKIFF_REAL_PROVIDERS='1';
async function exerciseAgent(client,repo,rows,provider,role){
 const {cmd,events}=client,session=randomUUID(),run=randomUUID(),seen=new Set(),approved=new Set();
 const model=provider==='claude'?'haiku':provider==='antigravity'?'gemini-4-neon-high':null;
 const prompt='Use only skiff_connections MCP. Call list_connections once. For EACH of the three databases in order (c1, c2, c3), call database_schema ONCE (first page is enough) then query_database with that same connection and this exact SQL (ask means invoke and wait for approval): '+sql+'\nDo not use other tools, shell or files. Report ONLY the three returned marker strings in order, separated by spaces.';
 await cmd('turn',{run,session,workspace:{session,project:repo,agent:true,toolRole:role,tier:2,plan:false},provider,model,prompt,prior:null});
 let done,read=0,schema=0,refused=0;
 try{
  for(let i=0;i<1500&&!done;i++){
   await sleep(120);
   for(const e of events.splice(0)){
    if(e.run!==run)continue;
    const b=e.body,a=b.approval;
    if(a&&!a.status&&!seen.has(a.id)){
     seen.add(a.id);
     const dest=rows.find(row=>a.kind==='tool'&&a.tool==='Skiff · '+engines[row.profile.driver]+' 조회'
       &&a.summary.startsWith(row.profile.name+' · ')&&a.summary.endsWith('\n'+sql));
     const target=dest&&!approved.has(dest.id);
     if(target)approved.add(dest.id);
     const allow=target||a.kind==='mcp'&&a.server==='skiff_connections'&&['list_connections','connection_status','database_schema','query_database'].includes(a.tool);
     if(!allow)refused++;
     await cmd('answer',{run,id:a.id,decision:allow?'accept':'decline'})
    }
    if(b.toolLookup){
     assert.equal(b.toolLookup.actor,role);
     if(b.toolLookup.name==='database_schema')schema++;
     if(b.toolLookup.name==='query_database')read++
    }
    if(b.done)done=b.done
   }
  }
  const found=rows.map(r=>done?.result?.text?.indexOf(r.marker)??-1);
  const matched=found.every((pos,i)=>pos>=0&&(!i||pos>found[i-1]));
  const ok=approved.size===3&&schema>=3&&read===3&&!done?.error&&matched&&!refused;
  console.log(provider,role,JSON.stringify({schema,read,consent:approved.size,matched,refused,done:!!done,error:!!done?.error,ok}));
  if(!ok)process.exitCode=1
 }finally{if(!done)await cmd('cancel',{run}).catch(()=>{})}
}
async function main(){
 const {caPem,profiles}=JSON.parse(fs.readFileSync(path.resolve(process.argv[2]),'utf8'));
 const flags=process.argv.slice(3);
 if(flags.includes('shots')){
  profiles.forEach(p=>{
   p.address='127.0.0.1';p.port=Number(p.localPort);
   assert.ok(p.port>0&&p.port<65536,'Screenshots require local lab ports')
  })
 }
 assert.deepEqual(profiles.map(v=>v.driver),Object.keys(engines));
 assert.ok(profiles.every(p=>p.database==='skiff_test'&&p.login==='reader'&&/^[a-f0-9]{12}$/.test(p.marker)));
 const release=flags.includes('release');
 if(release&&flags.some(f=>['ui','shots'].includes(f)))throw Error('Use the TOOLS build for the UI phases');
 const releaseDir=path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','release');
 const f=fixture(release?{daemonOnlyFrom:releaseDir}:{}),base=f.base,repoDir=path.join(base,'lab.front');
 const registry=path.join(base,'registry.json'),rows=[];
 const pgpass=flags.includes('pgpass')?path.join(base,'pgpass'):null;
 let client,host,repo;
 async function start(){
  const env=release?Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^SKIFF_/i.test(k))):
   {...process.env,SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:f.id};
  if(pgpass)env.PGPASSFILE=pgpass;
  host=cp.spawn(path.join(base,'bin',process.platform==='win32'?'skiffd.exe':'skiffd'),[registry],
   {env,cwd:base,stdio:'ignore',windowsHide:true});
  client=await connect(base,host.pid,{toolsErrors:true});
  assert.ok(fs.existsSync(path.join(base,release?'host.db':'host-test.db')),'Unexpected host profile')
 }
 const tools=(op,args={})=>client.cmd('tools',{op,owner:client.owner,...args});
 const call=(r,sql,args={})=>tools('database',{id:r.id,revision:r.revision,repo,request:randomUUID(),action:'query',sql,confirmed:true,...args});
 async function save(r,changes,dbPassword){
  const profile={...r.profile,...changes};
  const a=await tools('save',{id:r.id,revision:r.revision,profile,dbPassword});
  r.revision=a.revision;r.profile=profile
 }
 try{
  fs.mkdirSync(repoDir);
  const projects=[repoDir];
  if(flags.includes('ui')){const other=path.join(base,'lab.api');fs.mkdirSync(other);projects.push(other)}
  f.register(projects);
  repo=Object.keys(JSON.parse(fs.readFileSync(registry)).projects)[0];
  if(pgpass){
   // Run on the fixture host or with a loopback tunnel to its PostgreSQL port.
   const pg=profiles[0];
   assert.ok(Number.isInteger(pg.localPort)&&pg.localPort>0);
   fs.writeFileSync(pgpass,'127.0.0.1:'+pg.localPort+':skiff_test:reader:'+pg.password+'\n',{mode:0o600,flag:'wx'})
  }
  await start();
  if(pgpass){
   const pg=profiles[0],profile={driver:'postgres',name:'Local PG compatibility',environment:'development',
    address:'127.0.0.1',port:pg.localPort,login:'reader',database:'skiff_test',tls:true,caPem,repos:[repo],enabled:true};
   const legacy={id:randomUUID(),revision:0,profile};
   await save(legacy,{});
   try{
    assert.equal((await tools('catalog')).profiles.find(v=>v.id===legacy.id).hasPassword,false);
    const reply=await tools('postgres',{id:legacy.id,repo,revision:legacy.revision,request:randomUUID(),action:'query',sql,confirmed:true});
    assert.deepEqual(reply.rows,[[pg.marker]]);
    console.log('Local pgpass and previous PostgreSQL command passed')
   }finally{await tools('remove',{id:legacy.id,revision:legacy.revision})}
  }
  for(const {driver,address,port,database,login,password,marker} of profiles){
   const profile={name:'QA '+engines[driver],driver,address,port,database,login,caPem,tls:true,environment:'development',
    repos:[repo],enabled:true,main:true,workers:true,queries:true,overrides:{query:'ask'}};
   const r={id:randomUUID(),revision:0,profile,marker};rows.push(r);
   await save(r,{},password);
   const auth=await call(r,'',{action:'test'});
   assert.equal(auth.tls,true);
   assert.equal(auth.driver,driver);
   const result=await call(r,sql);assert.deepEqual(result.rows,[[marker]]);
   if(flags.includes('direct')){
    const schema=await call(r,'',{action:'schema'});
    assert.ok(schema.rows.some(x=>x[1]==='qa_records'&&x[2]==='marker'));
    assert.equal(schema.rows.length,200);assert.ok(schema.more);
    const page2=await call(r,'',{action:'schema',offset:schema.rows.length});
    assert.ok(!page2.more&&page2.rows.some(x=>x[2]==='field_210'));
    for(const offset of [-1,100001,'1',null,1.2])await assert.rejects(call(r,'',{action:'schema',offset}));
    if(driver==='postgres')assert.equal((await call(r,'SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0][0],'true');
    assert.deepEqual((await call(r,"SELECT 1 AS x, NULL AS x, '한글' AS title")).rows,[['1',null,'한글']]);
    assert.deepEqual((await call(r,'SELECT label FROM qa_records WHERE id=1')).rows,[['검증 1']]);
    const cap=await call(r,'SELECT * FROM qa_records ORDER BY id');
    assert.equal(cap.rows.length,200);assert.equal(cap.more,true);
    const clipped=await call(r,"SELECT REPEAT('김',1200) AS name");
    assert.equal(clipped.clipped,true);assert.equal(clipped.rows[0][0].length,1025);
    for(const s of ['DELETE FROM qa_records','SELECT 1; SELECT 2','DROP TABLE qa_records','UPDATE qa_records SET id=0','WITH d AS (DELETE FROM qa_records RETURNING id) SELECT * FROM d'])
      await assert.rejects(call(r,s));
    for(const args of [{confirmed:false},{revision:0},{repo:'missing'},{owner:randomUUID()}])await assert.rejects(call(r,sql,args));
    const request=randomUUID(),startTime=Date.now(),other=await connect(base,host.pid);
    try{
     const pending=call(r,driver==='postgres'?'SELECT pg_sleep(6)':'SELECT SLEEP(6)',{request}).then(()=>false,()=>true);
     await sleep(550);
     await other.cmd('tools',{op:'database',owner:client.owner,id:r.id,revision:r.revision,repo,request,action:'cancel'});
     assert.ok(await pending);assert.ok(Date.now()-startTime<4300,'cancel')
    }finally{other.socket.close()}
    // Revocation must cancel an in-flight statement and discard its result.
    const inflight=call(r,driver==='postgres'?'SELECT pg_sleep(6)':'SELECT SLEEP(6)').then(()=>false,()=>true);
    const revoker=await connect(base,host.pid),before=Date.now();
    try{
     await sleep(550);
     const denied=await revoker.cmd('tools',{op:'save',owner:client.owner,id:r.id,revision:r.revision,profile:{...r.profile,enabled:false}});
     r.revision=denied.revision;
     assert.ok(await inflight);
     assert.ok(Date.now()-before<4200,'revocation');
     await assert.rejects(call(r,sql));
    }finally{revoker.socket.close()}
    await save(r,{name:r.profile.name+' 2'});
    assert.deepEqual((await call(r,sql)).rows,[[marker]]);
    await save(r,{database:'changed'});
    assert.equal((await tools('catalog')).profiles.find(v=>v.id===r.id).hasPassword,false);
    await assert.rejects(call(r,sql));
    await save(r,{...profile,caPem:'',tls:false},password);
    await assert.rejects(call(r,sql));
    await save(r,profile,randomUUID());await assert.rejects(call(r,sql));
    await save(r,profile,password);
    await assert.rejects(save(r,{},{}));
    await assert.rejects(save(r,{caPem:'-----BEGIN PRIVATE KEY-----'}));
    console.log(driver,'TLS, SQL, schema pagination, revocation, NULL, Unicode, bounds, cancel, policy, rotation, untrusted CA and bad password checks passed')
   }
  }
  client.socket.close();await f.stopDaemon();await start();
  const catalog=await tools('catalog');
  for(const [i,r] of rows.entries()){
   assert.ok(catalog.profiles.find(v=>v.id===r.id).hasPassword);
   assert.ok(!JSON.stringify(catalog).includes(profiles[i].password));
   assert.deepEqual((await call(r,sql)).rows,[[r.marker]]);
  }
  console.log('OS vault and daemon restart passed');
  if(flags.includes('shots')&&process.platform==='win32'){
   await require('./captures.cjs').captureNative(path.resolve(process.env.SKIFF_DB_CAPTURES),'sql-matrix',{fixture:f})
  }
  if(flags.includes('ui'))await f.phase('sql-matrix',{extra:{SKIFF_TEST_BACKGROUND:'1'},timeout:85000});
  for(const provider of providers.filter(v=>flags.includes(v))){
   for(const role of ['main','worker'].filter(v=>!flags.includes('main')&&!flags.includes('worker')||flags.includes(v))){
    await exerciseAgent(client,repo,rows,provider,role)
   }
  }
  const stored=fs.readdirSync(base).filter(p=>/\.db($|-)|\.json$/.test(p));
  for(const name of stored){
   const raw=fs.readFileSync(path.join(base,name));
   for(const v of profiles)assert.ok(!raw.includes(Buffer.from(v.password)),'password persisted in profile');
  }
 }finally{
  try{
   for(const r of rows.filter(r=>r.revision)){
    const ack=await tools('remove',{id:r.id,revision:r.revision});
    assert.ok(!ack.warning,'credential cleanup failed')
   }
  }finally{
   client?.socket.close();
   if(host?.exitCode===null&&!f.daemonPid())host.kill();
   await f.cleanup()
  }
 }
}
main().catch(e=>{console.error(e.stack?.split('\n').slice(0,6).join('\n'));process.exitCode=1})
