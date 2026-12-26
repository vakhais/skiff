'use strict';
// The loopback SSH fixture only accepts a fresh key and one fixed Lab command.
// Install ssh2 in a scratch folder and set NODE_PATH to that node_modules.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto'),{Server,utils}=require('ssh2');
const assert=require('node:assert/strict');
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
if(process.argv[2]||process.env.SKIFF_TEST_HANDOFF)process.env.SKIFF_REAL_PROVIDERS='1';
const win=process.platform==='win32';
async function test(){
 const f=fixture(),root=f.base,dir=path.join(root,'repo'),remote=path.join(root,'remote');
 let server,host,client,contacts=0;
 const sockets=new Set();
 try{
 for(const d of [dir,remote])fs.mkdirSync(d);
 f.register([dir]);
 const registry=path.join(root,'registry.json'),repo=Object.keys(JSON.parse(fs.readFileSync(registry)).projects)[0];
 const marker=()=>randomUUID().slice(0,10);
 const localMark=marker(),sshMark=marker(),line='node status.cjs';
 for(const [d,tag] of [[dir,localMark],[remote,sshMark]])fs.writeFileSync(path.join(d,'status.cjs'),"console.log('"+tag+"');console.error('LAB_ERROR');process.exitCode=7");
 const key=utils.generateKeyPairSync('ed25519'),identity=utils.generateKeyPairSync('ed25519');
 const pub=utils.parseKey(identity.public);
 server=new Server({hostKeys:[key.private]},s=>{
  sockets.add(s);s.on('close',()=>sockets.delete(s));s.on('error',()=>{});
  s.on('authentication',a=>{
   if(a.username==='lab'&&a.method==='publickey'&&a.key.data.equals(pub.getPublicSSH())&&(!a.signature||pub.verify(a.blob,a.signature)))a.accept();else a.reject()
  });
  s.on('ready',()=>s.on('session',accept=>{
   const session=accept();
   session.on('pty',yes=>yes());
   session.on('shell',yes=>{
    const stream=yes();stream.write('SSH_READY\r\n');
    stream.once('data',data=>{if(data.toString().trim()==='pwd')stream.write('SSH_LAB\r\n');stream.exit(0);stream.end()})
   });
   session.on('exec',(yes,no,{command})=>{
    if(command!==line)return no();
    contacts++;
    const stream=yes(),r=cp.spawnSync(process.execPath,['status.cjs'],{cwd:remote,windowsHide:true});
    stream.write(r.stdout);stream.stderr.write(r.stderr);stream.exit(r.status);stream.end()
   })
  }))
 });
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
 const port=server.address().port;
 const file=name=>path.join(root,name).replaceAll('\\','/');
 fs.writeFileSync(file('identity'),identity.private,{mode:0o600});
 if(win){
 const sid=cp.execFileSync('powershell.exe',['-NoProfile','-Command','[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'],{encoding:'utf8',windowsHide:true}).trim();
 cp.execFileSync('icacls.exe',[path.join(root,'identity'),'/inheritance:r','/grant:r','*'+sid+':F'],{windowsHide:true})
 }
 fs.writeFileSync(file('known'),'[127.0.0.1]:'+port+' '+key.public+'\n');
 fs.writeFileSync(file('config'),'Host 127.0.0.1\n  IdentitiesOnly yes\n  IdentityFile "'+file('identity')+'"\n  UserKnownHostsFile "'+file('known')+'"\n');
 host=cp.spawn(file(win?'bin/skiffd.exe':'bin/skiffd'),[registry],{env:{...process.env,SKIFF_TEST_SSH_CONFIG:file('config'),SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:f.id},cwd:root,windowsHide:true,stdio:'ignore'});
 client=await connect(root,host.pid);
 const {owner,cmd,events}=client;

 for(const driver of ['local','ssh']){
 const id=randomUUID(),name='Lab-'+driver;
 await cmd('tools',{op:'save',owner,id,revision:0,profile:{name,driver,environment:'development',repos:[repo],main:true,workers:true,commands:true,enabled:true,overrides:{command:'ask'},...(driver==='ssh'?{login:'lab',address:'127.0.0.1',port}:{})}});
 const pane=randomUUID(),args={op:'terminal',owner,id,revision:1,repo,pane};
 const op=(action,data={})=>cmd('tools',{...args,action,...data});
 let v=await op('open');args.epoch=v.epoch;
 let from=0,seq=0;
 const read=async token=>{
 let all='';
 for(let i=0;i<110;i++){
  const result=await op('read',{from});from=result.next;
  const chunk=Buffer.from(result.data,'base64').toString();all+=chunk;
  if(win&&chunk.includes('\x1b[6n'))await op('write',{text:'\x1b[1;1R',seq:++seq});
  if(all.includes(token))return;
  if(result.exit!==null)break;
  await sleep(120)
 }
 throw Error(driver+' PTY missing '+token+' '+all.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g,'').replaceAll(root,'TEMP').slice(-210))
 };
 await op('resize',{cols:96,rows:30});
 const local=driver==='local';
 if(!local)await read('SSH_READY');else if(win)await read('PS ');else await sleep(500);
 const text=local?(win?"echo ('LAB_'+(20+22))\r":"echo LAB_$((20+22))\r"):"pwd\r";
 await op('write',{text,seq:++seq});
 await read(local?'LAB_42':'SSH_LAB');
 await assert.rejects(op('write',{text,seq:1}));
 if(local){
 const next=await connect(root,host.pid);
 try{assert.equal((await next.cmd('tools',{...args,action:'read',from})).seq,seq)}finally{next.socket.close()}
 }
 if(local){
  await op('grant',{session:'session',role:'main'});
  await assert.rejects(op('write',{text:'echo refused\\r',seq:seq+1}));
  assert.equal((await op('reclaim')).seq,seq);
  if(process.env.SKIFF_TEST_HANDOFF){
   const provider=process.env.SKIFF_TEST_HANDOFF,run=randomUUID(),session=randomUUID();
   await op('grant',{session,role:'main'});
   const input=win?"echo ('OFFER_'+(4+5))":"echo OFFER_$(expr 4 + 5)";
   const prompt='I explicitly handed off my local terminal. Use skiff_connections list_connections then run_command on the local handle with userTerminal set to true, command exactly '+JSON.stringify(input)+'. Wait for the approval. No other operations or retries. Reply SENT.';
   await cmd('turn',{run,session,workspace:{session,project:repo,agent:true,toolRole:'main',tier:2,plan:false},provider,prompt,prior:null});
   const seen=new Set();let done=false,consent=0;
   for(let i=0;i<900&&!done;i++){
    await sleep(130);
    for(const e of events.splice(0)){
     if(e.run!==run)continue;
     const a=e.body.approval;
     if(a&&!a.status&&!seen.has(a.id)){
      seen.add(a.id);
      const target=a.kind==='tool'&&a.tool==='Skiff · 열린 셸에 한 줄 입력'&&a.summary.endsWith('\n'+input);
      console.log('handoff approval',a.kind,a.tool==='run_command',target,!!a.summary?.endsWith(input));
      if(target)consent++;
      const allow=target||a.kind==='mcp'&&a.server==='skiff_connections'&&['list_connections','connection_status','run_command'].includes(a.tool);
      await cmd('answer',{run,id:a.id,decision:allow?'accept':'decline'})
     }
     if(e.body.toolLookup)console.log('handoff lookup',e.body.toolLookup.name);
     if(e.body.done){done=true;console.log('handoff completed',!e.body.done.error)}
    }
   }
   assert.ok(done);assert.equal(consent,1);await read('OFFER_9');
   assert.equal((await op('read',{from})).granted,false);
   console.log(provider,'live handoff, single consent and automatic reclaim passed')
  }
 }
 await op('close');
 await assert.rejects(op('read',{from}));
 console.log(driver,'user PTY, resize, output and duplicate input guard passed')
 }
 for(const provider of process.argv.slice(2)){
 assert.ok(['codex','claude','antigravity'].includes(provider));
 for(const role of ['main','worker']){
 const run=randomUUID(),session=randomUUID(),before=contacts;
 const prompt='Use only skiff_connections MCP. First list_connections. Then use run_command with command "node status.cjs" once on EACH of the two handles, local and ssh. Both are requested. Ask policy means call the tool now and wait for consent. Exit 7 is expected for both. Report both exact stdout markers, stderr and exit codes. No retries, no other tools, native shell or files.';
 const model=provider==='claude'?'haiku':provider==='antigravity'?'gemini-4-neon-high':null;
 await cmd('turn',{run,session,workspace:{session,project:repo,agent:true,toolRole:role,tier:2,plan:false},provider,model,prompt,prior:null});
 console.log(provider,role,'running');
 let done,count=0;
 const seen=new Set(),approved=new Set();
 for(let i=0;i<1200&&!done;i++){
 await sleep(120);
 for(const e of events.splice(0)){
 if(e.run!==run)continue;
 const b=e.body,a=b.approval;
 if(a&&!a.status&&!seen.has(a.id)){
 seen.add(a.id);
 const tag=['Lab-local','Lab-ssh'].find(t=>a.summary?.startsWith(t+' '));
 let allow=a.kind==='mcp'&&a.server==='skiff_connections'&&['list_connections','connection_status','run_command'].includes(a.tool);
 if(a.kind==='tool'&&tag&&!approved.has(tag)&&a.summary.endsWith('\n'+line)){
 if(tag==='Lab-ssh')assert.equal(contacts,before);
 approved.add(tag);allow=true
 }
 console.log(provider,role,'approval',a.kind,allow?tag||a.tool:'declined');
 await cmd('answer',{run,id:a.id,decision:allow?'accept':'decline'})
 }
 if(b.toolLookup?.name==='run_command'){assert.equal(b.toolLookup.actor,role);count++}
 if(b.done)done=b.done
 }
 }
 if(!done){await cmd('cancel',{run});throw Error('timeout')}
 const text=done.result?.text||'';
 const checks=[count===2,approved.size===2,contacts===before+1,text.includes(localMark),text.includes(sshMark),text.includes('LAB_ERROR'),text.includes('7')];
 if(!checks.every(Boolean)){console.log('checks failed',checks,'provider error',!!done.error);process.exitCode=1}
 else console.log(provider,role,'local + SSH approved, stdout/stderr and exit 7 passed')
 }
 }
 }finally{
 client?.socket.close();
 if(host?.exitCode===null&&!fs.existsSync(path.join(root,'registry.daemon.json')))host.kill();
 for(const c of sockets)c.end();
 server?.close();await f.cleanup()
 }
}
test().catch(e=>{console.error(e.message);process.exitCode=1})
