'use strict';
// Explicit integration test. Each named CLI gets one turn in an empty Lab
// checkout. No project secrets, external data connections or real hosts.
const {fixture,sleep}=require('./fixture.cjs');
const {randomUUID}=require('node:crypto');
const net=require('node:net');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const assert=require('node:assert/strict');
const choices=['codex','claude','antigravity'];
const requested=process.argv.slice(2);
if(!requested.length||!requested.every(p=>choices.includes(p)))throw Error('Pass one or more provider names: '+choices.join(', '));
process.env.SKIFF_REAL_PROVIDERS='1';
// Reverse passes also test the role filter and the three non-DB check paths.
const reverse=process.env.SKIFF_TEST_REVERSE==='1';
const targets=process.platform==='win32'?['local','http','ssh']:['http','ssh','local'];
const roles={codex:'main',claude:'worker',antigravity:'main'};
const tags={local:'Terminal',postgres:'Data',http:'Page',ssh:'Shell'};
const {connect}=require('./host-client.cjs');
async function run(){
 let contacts=0,bytes=0;
 const testServer=net.createServer(socket=>{
  contacts++;socket.on('data',chunk=>bytes+=chunk.length);socket.on('error',()=>{});socket.end()
 });
 const x=fixture();
 let daemon,channel;
 try{
  const dir=path.join(x.base,'repo');fs.mkdirSync(dir);x.register([dir]);
  const registry=path.join(x.base,'registry.json');
  const repo=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects)[0];
  const exe=path.join(x.base,'bin',process.platform==='win32'?'skiffd.exe':'skiffd');
  daemon=cp.spawn(exe,[registry],{env:{...process.env,SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:x.id},cwd:x.base,windowsHide:true,stdio:'ignore'});
  channel=await connect(x.base,daemon.pid);
  const {cmd,owner,events}=channel;
  const suffix=randomUUID().slice(0,8);
  await new Promise((resolve,reject)=>testServer.once('error',reject).listen(0,'127.0.0.1',resolve));
  const testPort=testServer.address().port;
  const connections=Object.keys(tags).map(driver=>({driver,id:randomUUID(),revision:0}));
  for(const provider of requested){
   const role=process.env.SKIFF_TEST_ROLE||(reverse?(roles[provider]==='main'?'worker':'main'):roles[provider]);
   assert.ok(['main','worker'].includes(role));
   const target=reverse?targets[choices.indexOf(provider)]:'postgres';
   const hidden=target==='ssh'?'http':'ssh';
   for(const c of connections){
    const {driver,id,revision}=c,visible=driver!==hidden,port=driver==='local'?null:testPort;
    const result=await cmd('tools',{op:'save',owner,id,revision,profile:{
     name:tags[driver]+'-'+suffix,environment:'development',driver,port,address:port?'127.0.0.1':'',enabled:true,repos:[repo],
     main:reverse?visible===(role==='main'):visible,workers:reverse?visible===(role==='worker'):visible,
     overrides:driver===target?{check:'ask'}:{}
    }});
    c.revision=result.revision
   }
   const run=randomUUID(),session=randomUUID();
   const workspace={session,project:repo,agent:true,toolRole:role,tier:2,plan:false};
   const before=contacts;
   const prompt='Use the skiff_connections MCP server. Call list_connections with {}, then connection_status with the short "connection" handle for '+target+'. I request a live connectivity check. Call check_connection for that '+target+' handle exactly once, even if previously checked. The check policy "ask" means invoke the tool to request approval, then wait for the decision. Report the three exact names, '+(reverse?'check':'query')+' policy and new connection state. Use tool discovery if needed. Do not run shell commands, read local files, modify anything or contact another service.';
   const model=provider==='claude'?'haiku':provider==='antigravity'?'gemini-4-neon-high':null;
   console.log(provider,role,'starting');
   const accepted=await cmd('turn',{run,session,workspace,provider,model,prompt,prior:null});
   assert.equal(accepted.accepted,true);
   const start=Date.now(),seen=new Set(),calls=[];
   let done,authorized=false;
   while(!done&&Date.now()-start<145000){
    await sleep(150);
    for(const e of events.splice(0)){
     if(e.run!==run)continue;
     const body=e.body||{},approval=body.approval;
     if(body.toolLookup){calls.push(body.toolLookup.name);assert.equal(body.toolLookup.actor,role);console.log(provider,'host lookup',body.toolLookup.name)}
     if(approval&&!approval.status&&!seen.has(approval.id)){
      seen.add(approval.id);
      const label=tags[target]+'-'+suffix;
      const test=approval.kind==='tool'&&approval.tool==='Skiff · 연결 확인'&&approval.summary?.includes(label)||
       approval.kind==='mcp'&&approval.skiffCheck===true&&approval.description?.includes(label);
      const allow=(test&&!authorized)||approval.kind==='mcp'&&approval.server==='skiff_connections'&&
       ['list_connections','connection_status','check_connection'].includes(approval.tool);
      if(!allow&&approval.kind==='mcp'){
       const safe=x=>typeof x!=='string'?'missing':/^(?:mcp__)?(?:skiff_connections__)?(?:skiff_connections|check_connection|list_connections|connection_status)$/.test(x)?x:'other';
       console.log(provider,'unrecognized MCP request',safe(approval.server),safe(approval.tool))
      }
      if(test){assert.equal(contacts,before);assert.ok(!authorized,'duplicate scoped consent');authorized=true}
      console.log(provider,'approval',approval.kind,allow?approval.tool:'decline');
      await cmd('answer',{run,id:approval.id,decision:allow?'accept':'decline'})
     }
     if(body.mcp)console.log(provider,'MCP',body.mcp.status);
     if(body.done)done=body.done
    }
   }
   if(!done){await cmd('cancel',{run});await sleep(1500);throw Error('provider timeout')}
   const text=done.result?.text||'';
   const ok=Object.keys(tags).every(d=>text.includes(tags[d]+'-'+suffix)===(d!==hidden))&&(reverse?/ask|승인/i:/auto/i).test(text);
   if(!ok||!['list_connections','connection_status','check_connection'].every(t=>calls.includes(t))||
      !authorized||calls.filter(t=>t==='check_connection').length!==1||contacts!==before+(target==='local'?0:1)||bytes!==0){
    // Do not print arbitrary provider output, configurations or credentials.
    const reason=done.error?'provider error':/NO_ACCESS/.test(text)?'unavailable':'unexpected result';
    console.error(provider,reason,'calls',calls.length,'names verified',ok,'authorized',authorized,'contacts',contacts-before,'bytes',bytes);
    process.exitCode=1
   }else console.log(provider,role,target,'verified 3 names + policy and 1 approved check, 0 bytes, private profile excluded');
   assert.deepEqual(fs.readdirSync(dir).filter(f=>!['.claude','.gemini','.codex'].includes(f)),[])
  }
 }finally{
  if(testServer.listening)await new Promise(resolve=>testServer.close(resolve));
  channel?.socket.close();
  if(daemon&&daemon.exitCode===null&&!fs.existsSync(path.join(x.base,'registry.daemon.json')))daemon.kill();
  await x.cleanup()
 }
}
run().catch(e=>{console.error(e.message);process.exitCode=1})
