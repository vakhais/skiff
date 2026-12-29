'use strict';
// Run only the release daemon, with no test feature, development registry or provider.
const {fixture,sleep}=require('./fixture.cjs');
const {connect}=require('./host-client.cjs');
const {randomUUID,randomBytes}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const assert=require('node:assert/strict');
const {once}=require('node:events');

async function run(){
 if(!process.argv[2])throw Error('Pass the directory containing the packaged skiffd');
 const x=fixture({daemonOnlyFrom:fs.realpathSync.native(process.argv[2])});
 const exe=path.join(x.base,'bin',process.platform==='win32'?'skiffd.exe':'skiffd');
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^SKIFF_/i.test(k)));
 const registry=path.join(x.base,'registry.json');
 let child,channel;
 async function start(){
  child=cp.spawn(exe,[registry],{cwd:x.base,windowsHide:true,env,stdio:'ignore'});
  await once(child,'spawn');
  try{channel=await connect(x.base,child.pid)}
  catch(err){throw Error(err.message+' ('+(child.exitCode??child.signalCode??'timeout')+')')}
  return channel
 }
 async function stop(){
  channel?.socket.close();
  if(child?.pid&&child.exitCode===null&&child.signalCode===null){
   const ended=once(child,'exit');
   child.kill('SIGKILL');
   await ended
  }
 }
 try{
  const dir=path.join(x.base,'repo');fs.mkdirSync(dir);x.register([dir]);
  const repo=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects)[0];
  const {cmd,owner}=await start();
  assert.ok(fs.existsSync(path.join(x.base,'host.db')));
  assert.ok(!fs.existsSync(path.join(x.base,'host-test.db')));
  const initial=await cmd('tools',{op:'catalog'});
  assert.equal(initial.owner,owner);
  assert.deepEqual(initial.profiles,[]);
  const id=randomUUID();
  const profile={name:'Lab Terminal',driver:'local',environment:'development',enabled:true,repos:[repo],main:true,workers:false};
  assert.equal((await cmd('tools',{op:'save',owner,id,revision:0,profile})).revision,1);
  assert.equal((await cmd('tools',{op:'check',owner,id,revision:1,repo})).state,'local');
  await stop();
  const next=await start();
  assert.equal(next.owner,owner);
  const {profiles}=await next.cmd('tools',{op:'catalog'});
  assert.equal(profiles.length,1);
  const [stored]=profiles;
  assert.equal(stored.id,id);assert.equal(stored.revision,1);
  for(const key in profile)assert.deepEqual(stored.profile[key],profile[key]);
  assert.equal(stored.health.state,'unknown');
  if(process.argv[3]==='--lab-reader'){
   const key=randomUUID();
   const reader={name:'Skiff Lab',driver:'postgres',environment:'development',enabled:true,repos:[repo],
    address:'127.0.0.1',port:55439,database:'skiff_lab',login:'skiff_lab_reader'};
   await next.cmd('tools',{op:'save',owner,id:key,revision:0,profile:reader});
   const run=sql=>next.cmd('tools',{op:'postgres',owner,id:key,repo,revision:1,request:randomUUID(),action:'query',sql});
   const result=await run("SELECT m.id, count(t.id) AS pending FROM skiff_lab.members m LEFT JOIN skiff_lab.tasks t ON t.owner_id=m.id AND t.state <> 'done' GROUP BY m.id ORDER BY pending DESC,m.id LIMIT 5");
   assert.equal(result.rows.length,5);
   await assert.rejects(run('SELECT email FROM skiff_lab.members'));
   console.log('Release Lab reader: five rows, private column denied')
  }
  const pane=randomUUID(),target={op:'terminal',owner,repo,id,revision:1,pane};
  const shell=(action,args={})=>next.cmd('tools',{...target,action,...args});
  const win=process.platform==='win32';
  let from=0,seq=0,output='',sent=false;
  target.epoch=(await shell('open')).epoch;
  try{
   for(let i=0;i<150&&!output.includes('SKU_37');i++){
    const part=await shell('read',{from});
    const text=Buffer.from(part.data,'base64').toString();
    from=part.next;output+=text;
    if(win&&text.includes('\x1b[6n'))await shell('write',{seq:++seq,text:'\x1b[1;1R'});
    if(!sent&&(win?output.includes('PS '):i>6)){
     sent=true;
     await shell('write',{seq:++seq,text:win?"echo ('SKU_'+(30+7))\r":"echo SKU_$((30+7))\r"})
    }
    await sleep(100)
   }
   assert.ok(output.includes('SKU_37'),'packaged interactive shell output')
  }finally{await shell('close')}
  console.log('Release PTY input and output passed')
  const input=[
   {id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'Lab',version:'1'}}},
   {method:'notifications/initialized'},
   {id:2,method:'tools/list',params:{}}
  ].map(m=>JSON.stringify({jsonrpc:'2.0',...m})+'\n').join('');
  // MCP discovery must work over redirected stdio in the packaged GUI subsystem.
  // No tools/call or network access is required.
  const links=['check_connection','connection_status','database_schema','list_connections','postgres_schema','query_database','query_postgres','run_command'];
  function discover(flags,expected){
   const grants=Object.fromEntries(flags.map(name=>['SKIFF_LOOKUP_'+name,'1']));
   const io=cp.spawnSync(exe,['--tools-stdio'],{cwd:x.base,windowsHide:true,encoding:'utf8',input,timeout:10000,
     env:{...env,...grants,SKIFF_LOOKUP_PORT:'1',SKIFF_LOOKUP_KEY:randomBytes(32).toString('hex')}});
   assert.equal(io.status,0);
   const replies=io.stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line));
   assert.equal(replies.length,2);
   const server=replies[0].result.serverInfo;
   assert.equal(server.name,'skiff_connections');
   assert.deepEqual(replies[1].result.tools.map(t=>t.name).sort(),expected.slice().sort(),flags.join(',')||'no grants');
   return server.version
  }
  const version=discover([],[]);
  discover(['BROWSER'],[]);
  discover(['LINKS'],links);
  discover(['LINKS','BROWSER'],[...links,'browser_action']);
  discover(['CONTEXT'],['search_context','read_context']);
  discover(['CHANGES'],['select_changes','git_action']);
  // The previous release has no skill reader. Do not let a new build
  // silently pass by returning only the legacy connection catalog.
  const skills=version==='0.4.4'?[]:['read_skill'];
  discover(['SKILLS'],skills);
  discover(['LINKS','SKILLS'],[...links,...skills]);
  if(process.argv.includes('--bots')){
   // Exercise feature filtering in the packaged stdio process too. A worker
   // can have links without having permission to launch another worker.
   const team=['delegate_work','worker_results'];
   const shared=['connection_status','database_schema','list_connections','query_database','run_command'];
   discover(['BOT'],[]);
   discover(['BOT','WORKERS'],team);
   discover(['BOT','LINKS'],shared);
   discover(['BOT','LINKS','BROWSER'],[...shared,'browser_action']);
   discover(['BOT','LINKS','BROWSER','WORKERS'],[...shared,'browser_action',...team]);
   console.log('Packaged bot tool catalogs passed',version)
  }
  console.log('Release skiffd passed: production DB, local check, restart, profile retained, health reset, MCP discovery')
 }finally{
  try{await stop()}finally{await x.cleanup()}
 }
}
run().catch(err=>{console.error(err.message);process.exitCode=1})
