// Run on Windows after building the smoke binaries on both hosts. Node 24.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto');
const win=process.platform==='win32',name=win?'Windows':'Mac';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const id=randomUUID(),base=path.join(os.tmpdir(),'skiff-restart-'+id),dir=path.join(base,'daemon-test');
const exe=path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug',win?'skiff.exe':'skiff');
const provider=win?process.argv[2]||'codex':process.argv[3];
// groups checks ownership. catalog uses the real pairing form, then watches
// both explorers, open conversations and name changes without a model turn.
// sessions verifies both directions in real windows. reopen sends through the
// same peer protocol with both windows closed, then resumes both profiles.
// resume walks twelve ways to continue on the other computer, in three starts.
const mode=win?process.argv[3]||'':process.argv[4]||'';
check(['codex','claude','antigravity'].includes(provider),'unknown provider');
// catalog probes the executing computer's model menu without submitting a turn.
if(!['groups','git'].includes(mode))process.env.SKIFF_REAL_PROVIDERS='1';
// lid and wifi wait for a real interruption. pause suspends two disposable
// processes. Other outage cases only affect the temporary test listener.
const physical=mode==='lid'||mode==='wifi';
const wakeMode=physical||['roam','pause','backlog','inflight'].includes(mode);
const autoWorkers=mode==='autoworkers'||mode==='autoback';
check(wakeMode||autoWorkers||['','room','project','delegate','groups','catalog','git','backui','backops','crossops','sqlops','directops','liveops','workerops','tools','workertools','sessions','reopen','resume','relay','relayback','watch','reconnect','multi'].includes(mode),'unknown mode');
const cross=['backui','backops','crossops'].includes(mode);
const ops=cross||['directops','liveops','workerops','sqlops'].includes(mode);
const toolMode=ops||mode==='tools'||mode==='workertools';
const file=path.join(base,'registry.daemon.json');
const info=()=>JSON.parse(fs.readFileSync(file));
async function wait(fn,label){
 for(let i=0;i<(autoWorkers||['delegate','relay','relayback'].includes(mode)?1200:480);i++){const v=fn();if(v)return v;await pause(250)}
 throw Error(label)
}
async function local(args,retry=0){
 const {port,token}=info(),id=randomUUID();
 const ws=new WebSocket('ws://127.0.0.1:'+port);
 let sent=false;
 try{return await new Promise((resolve,reject)=>{
  ws.onopen=()=>ws.send(JSON.stringify({hello:{token}}));
  ws.onmessage=ev=>{
   const data=JSON.parse(ev.data);
   if(data.welcome){sent=true;ws.send(JSON.stringify({cmd:{kind:'remote',id,args}}))}
   if(data.reply?.id===id)resolve(data.reply.result)
  };
  ws.onerror=()=>reject(Error('local connection '+args.op+(sent?' after send':' before send')));
  ws.onclose=()=>reject(Error('closed'))
 })}catch(e){
  if(sent||retry>=3)throw e;
  await pause(250);return local(args,retry+1)
 }finally{ws.close()}
}
const log=s=>console.log(name,s,wakeMode||/owner sends|viewer received prompt/.test(s)?Date.now():'');
const stamp=output=>output.match(/CHECK "transcript ([a-f0-9]{64})"/)?.[1];
async function run(){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 // Same repository over two transports, without contacting a Git server.
 cp.execFileSync('git',['init','-q',dir],{windowsHide:true});
 cp.execFileSync('git',['-C',dir,'remote','add','origin',cross||mode==='catalog'?'https://git.example/team/'+name:win?'git@git.example:team/sample.git':'https://git.example/team/sample'],{windowsHide:true});
 if(mode==='git'){
  fs.mkdirSync(path.join(dir,'files'));
  fs.writeFileSync(path.join(dir,'files',name+' 한글.txt'),'not sent');
  const git=(...args)=>cp.execFileSync('git',['-C',dir,'-c','core.hooksPath='+path.join(base,'no-hooks'),'-c','commit.gpgSign=false','-c','user.name=Lab','-c','user.email=test@example.invalid',...args],{windowsHide:true,stdio:'pipe'});
  const file=path.join(dir,'board.txt');
  fs.writeFileSync(file,name+' committed\n');
  git('add','--','board.txt');git('commit','-qm',name+' fixture');
  git('branch','before');fs.writeFileSync(file,name+' revised\n');git('commit','-qam',name+' update');
  fs.writeFileSync(file,name+' tracked change\n')
 }
 const registry={sample:path.toNamespacedPath(fs.realpathSync.native(dir))};
 if(mode==='catalog'){
  fs.mkdirSync(path.join(dir,'docs'));
  for(const repo of ['api','web','db','ops'])fs.mkdirSync(path.join(base,'four',repo),{recursive:true});
  fs.writeFileSync(path.join(dir,'docs','참조 파일.txt'),'not sent');
  const lab=path.join(base,'lab'),repos=['api','web'].map(folder=>({path:folder}));
  for(const repo of repos){
   const sub=path.join(lab,repo.path);fs.mkdirSync(sub,{recursive:true});
   cp.execFileSync('git',['-C',sub,'init','-q']);
   cp.execFileSync('git',['-C',sub,'remote','add','origin','https://git.example/'+name+'/'+repo.path+'.git'])
  }
  fs.writeFileSync(path.join(lab,'skiff.project.json'),JSON.stringify({version:1,name:'New '+name,repos}))
 }
 if(mode==='multi'){
  const ui=path.join(base,'ui-test');
  cp.execFileSync('git',['init','-q',ui],{windowsHide:true});
  cp.execFileSync('git',['-C',ui,'remote','add','origin','https://git.example/team/ui'],{windowsHide:true});
  registry.ui=path.toNamespacedPath(fs.realpathSync.native(ui))
 }
 fs.writeFileSync(path.join(base,'registry.json'),JSON.stringify(registry));
 // Hold one disposable command until the other computer has actually
 // rendered its running state. A failed test cannot leave an endless child.
 const hold=mode==='inflight'?"const until=Date.now()+45000;while(!require('fs').existsSync('release')){if(Date.now()>until)process.exit(2);Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100)};":'';
 fs.writeFileSync(path.join(dir,'check.cjs'),"require('fs').appendFileSync('count','1');"+hold+"console.log('"+name+"_OK')");
 if(cross){const cwd=path.join(base,'terminal-workspace');fs.mkdirSync(cwd);fs.copyFileSync(path.join(dir,'check.cjs'),path.join(cwd,'check.cjs'))}
 fs.writeFileSync(path.join(dir,'step1.cjs'),"require('fs').appendFileSync('order','1');console.log('"+name+"_S1')");
 fs.writeFileSync(path.join(dir,'step2.cjs'),"require('fs').appendFileSync('order','2');console.log('"+name+"_S2')");
 fs.writeFileSync(path.join(dir,'slow.cjs'),"setTimeout(()=>console.log('"+name+"_SLOW'),12000)");
 let mac,folder=process.argv[2],remoteDone,app,listener,contacts=0,bytes=0,cleanupSql,sqlFailure;
 const phases=['history','settings','owner','offline','back','empty','newchat','renamed','winlabel','maclabel','pinned','changed','follow','private','returned'];
 const deliver=value=>{
  const file=path.join(base,'catalog.test');
  check(!fs.existsSync(file),'unconsumed test input');
  fs.writeFileSync(file+'.tmp',value,{flag:'wx',mode:0o600});fs.renameSync(file+'.tmp',file)
 };
 const ssh=(cmd,input)=>cp.execFileSync('ssh',['skiff-mac',cmd],{input,encoding:'utf8',windowsHide:true,timeout:12000}).trim();
 try{
 if(win){
  folder=ssh('mktemp -d /tmp/skiff-peer.XXXXXXXX');
  check(/^\/tmp\/skiff-peer\.[A-Za-z0-9]+$/.test(folder),'temp');
  const qa=process.env.SKIFF_QA_MAC_ROOT;
  if(qa)check(/^\/private\/tmp\/skiff-[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/.test(qa),'isolated Mac build');
  const repo=qa?qa+'/src':'~/project/skiff22-test',target=qa?qa+'/target':'$HOME/project/skiff/src-tauri/target';
  const command=`export CARGO_TARGET_DIR=${target};node remote-test.cjs ${folder} ${provider} ${mode}`;
  if(wakeMode){
   // The login session and real UI must outlive a broken SSH control channel.
   // Only the single-use test directory contains progress and exit status.
   ssh(`cd ${repo} && (umask 077; nohup sh -c 'sh ./mac-gui.sh "$1"; echo $? > "$2/exit"' skiff '${command}' ${folder} </dev/null >${folder}/report 2>&1 & )`);
   remoteDone=async()=>{
    const code=await wait(()=>ssh('test ! -s '+folder+'/exit || cat '+folder+'/exit'),'detached Mac checks');
    const report=ssh('cat '+folder+'/report');
    console.log(report.replace(/CHECK "transcript [a-f0-9]{64}"/g,'transcript received'));
    if(!Number(code)&&(physical||mode==='pause'||mode==='roam')){
     if(!stamp(output)||!stamp(report)){log('missing transcript comparison data');return 1}
     if(stamp(output)!==stamp(report)){log('transcript mismatch');return 1}
     log('run IDs and every question and answer match in order')
    }
    return Number(code)
   }
  }else{
   mac=cp.spawn('ssh',['-o','BatchMode=yes','skiff-mac',`cd ${repo} && sh ./mac-gui.sh '${command}'`],{windowsHide:true,stdio:['ignore','pipe','pipe']});
   mac.stdout.on('data',b=>process.stdout.write(b));mac.stderr.on('data',b=>process.stderr.write(b));
   const exited=new Promise(r=>mac.on('exit',r));
   remoteDone=()=>exited
  }
 }else check(/^\/tmp\/skiff-peer\.[A-Za-z0-9]+$/.test(folder),'temp');
 if(toolMode){
  if(cross){
   const marker='WEB_'+randomUUID().slice(0,8);
   listener=require('node:http').createServer((q,r)=>{r.setHeader('Content-Type','text/html');r.end('<title>Lab</title><h1>'+marker+'</h1><button type="button" onclick="this.textContent=12345">Check</button>')});
   if(win)ssh('umask 077;cat > '+folder+'/win-marker',marker);else fs.writeFileSync(folder+'/mac-marker',marker)
  }else listener=require('node:net').createServer(socket=>{
   contacts++;socket.on('data',chunk=>bytes+=chunk.length);socket.on('error',()=>{});socket.end()
  });
  await new Promise((resolve,reject)=>listener.once('error',reject).listen(0,'127.0.0.1',resolve))
 }
 // Optional Mac-side Lab reader, kept in the isolated test folder only.
 const pgFile=path.resolve('../panel-reader.json');
 const pg=!win&&['backui','backops','crossops','directops'].includes(mode)&&process.env.CARGO_TARGET_DIR?.startsWith('/private/tmp/skiff-')&&fs.existsSync(pgFile)?JSON.parse(fs.readFileSync(pgFile,'utf8')):null;
 if(pg)check(Number.isInteger(pg.port)&&/^reader_[a-f0-9]+$/.test(pg.login),'test reader');
 let output='';
 function launch(step){
 const phase=name+'-'+provider+(step?'-'+step:'')+(listener?'-'+listener.address().port:'')+(pg?'-'+pg.port+'-'+pg.login:'');
 output='';
 app=cp.spawn(exe,[],{windowsHide:true,env:{...process.env,...(pg?{PGPASSFILE:path.resolve('../panel.pgpass')}:{}),SKIFF_RESTART_TEST:id,SKIFF_DAEMON_TEST:'1',SKIFF_TEST_PEER_PORT:String(45464+['codex','claude','antigravity'].indexOf(provider)),SKIFF_TEST_BACKGROUND:!win&&['backops','backui'].includes(mode)?'0':'1',SKIFF_TEST_PHASE:phase,WEBVIEW2_USER_DATA_FOLDER:path.join(base,'webview')},stdio:['ignore','pipe','pipe']});
 for(const stream of [app.stdout,app.stderr])stream.on('data',b=>{output+=b;for(const line of b.toString().split('\n'))if(/^(CHECK |SKIFF )/.test(line)&&(!win||!stamp(line)))log(line)});
 const exited=new Promise(r=>app.on('exit',r));
 const watchdog=setTimeout(()=>app.kill(),mode==='resume'?900000:mode==='backops'?310000:physical?1050000:wakeMode?360000:autoWorkers||['delegate','sessions','reopen','relay','relayback','watch','multi'].includes(mode)?420000:200000);exited.then(()=>clearTimeout(watchdog));
 return exited
 }
 const link=()=>Object.entries(os.networkInterfaces()).filter(([key])=>/^en\d+$/.test(key))
  .flatMap(([key,items])=>items.filter(i=>i.family==='IPv4'&&!i.internal).map(i=>key+' '+i.address)).sort().join('/');
 const initialLink=!win&&physical?link():'';
 const exited=launch(mode);
 const guard=()=>{if((app.exitCode!==null&&app.exitCode!==0)||app.signalCode)throw Error('native failure')};
 await wait(()=>{guard();return output.includes('listening')},'listener timeout');
 if(mode==='sqlops')cleanupSql=await require('./tests/native/sql-peer.cjs').seed(base,info().pid,
  win?process.env.SKIFF_DB_TEST_FILE:path.resolve('../db-qa.json'));
 const inv=await local({op:'invite'});
 check(inv.token&&inv.qr?.path,'invitation');
 // Transfer one-time invites only through private SSH pipes and a 0700 directory.
 let token;
 if(win){
  ssh('umask 077;cat > '+folder+'/win.tmp && mv '+folder+'/win.tmp '+folder+'/win',inv.token);
  token=await wait(()=>{guard();return ssh('if test -f '+folder+'/mac;then cat '+folder+'/mac;fi')},'mac code')
 }else{
  fs.writeFileSync(folder+'/mac.tmp',inv.token,{mode:0o600});fs.renameSync(folder+'/mac.tmp',folder+'/mac');
  token=await wait(()=>{guard();if(fs.existsSync(folder+'/winabort'))throw Error('peer stopped');return fs.existsSync(folder+'/win')&&fs.readFileSync(folder+'/win','utf8')},'win code')
 }
 const req={op:'join',token,...(cross?{name:win?'Mac':'Windows'}:{})};
 const invalid=JSON.parse(Buffer.from(token,'base64url').toString());
 invalid.code=randomUUID();
 const refused=await local({...req,token:Buffer.from(JSON.stringify(invalid)).toString('base64url')});
 check(refused.error?.includes('페어링'),'invalid invite');
 if(mode==='catalog'){
  deliver(token);
  await wait(()=>{guard();return output.includes('CHECK "paired form"')},'native pairing form')
 }
 const joined=mode==='catalog'?{id:Object.keys((await local({op:'status'})).peers)[0]}:await local(req);
 check(joined.id,'pair failure '+joined.error);
 check((await local(req)).error,'reused code');
 log('one-time invite verified');
 if(mode==='catalog'){
  for(const step of phases){
   await wait(()=>{guard();return output.includes('CHECK "barrier '+step+'"')},'catalog '+step);
   // Fault only the disposable test listener. Existing production sockets
   // and both operating systems' network settings stay untouched.
   const flag=path.join(base,'registry.offline');
   signal(step);await wait(()=>other(step),'both observed '+step);
   // Both viewers must have seen the owner's edit before either listener stops.
   if(step==='owner')fs.writeFileSync(flag,'drop',{flag:'wx'});
   if(step==='offline')fs.unlinkSync(flag);
   deliver(step)
  }
 }
 if(mode==='resume'){
  // Fault only the disposable test listener, on both computers.
  for(let i=0;!output.includes('CHECK "cut"');i++){guard();check(i<3200,'no outage step');await pause(250)}
  const flag=path.join(base,'registry.offline');
  signal('cut');await wait(()=>other('cut'),'both ready for the outage');
  fs.writeFileSync(flag,'drop',{flag:'wx'});
  try{await pause(9000)}finally{fs.unlinkSync(flag)}
  log('dropped test connections for 9 s')
 }
 if((mode==='backlog'||mode==='inflight')&&win){
  for(const step of mode==='backlog'?['history','privacy']:['running','stopped']){
   const flag=path.join(base,'registry.offline');
   await wait(()=>{guard();return output.includes('CHECK "ready for '+step+'"')},'waiting for '+step);
   fs.writeFileSync(flag,'drop',{flag:'wx'});
   try{
    await wait(()=>{guard();return output.includes('CHECK "committed '+step+'"')},'not committed '+step);
    if(step==='running')await wait(()=>{guard();return fs.existsSync(path.join(dir,'count'))},'held command did not run')
   }finally{fs.unlinkSync(flag)}
   log('restored network after '+step);
   if(step==='running'){
    await wait(()=>{guard();return output.includes('CHECK "allow completion"')},'viewer did not see the active task');
    fs.writeFileSync(path.join(dir,'release'),'1',{flag:'wx'})
   }
  }
 }
 if(mode==='roam'&&win){
  await wait(()=>{guard();return output.includes('CHECK "ready for roam"')},'viewer not ready');
  const flag=path.join(base,'registry.offline');
  fs.writeFileSync(flag,'stall',{flag:'wx'});
  log('delaying new test sockets past the read timeout');
  try{
   await pause(10000);
   fs.writeFileSync(flag,'drop');
   log('dropping new test connections');
   await wait(()=>{guard();return output.includes('pending on PC, gap ')},'PC approval did not arrive during outage')
  }finally{fs.unlinkSync(flag)}
  log('test sockets restored')
 }
 if(mode==='pause'&&!win){
  await wait(()=>{guard();return output.includes('CHECK "watching"')},'Mac draft not prepared');
  // Suspend only this profile's processes. The controller keeps running.
  const pid=info().pid;
  check(Number.isSafeInteger(pid)&&pid>1&&path.basename(base)==='skiff-restart-'+id&&(await local({op:'status'})).computer===true,'temporary viewer only');
  await pause(3000);
  const stopped=[];
  try{
   for(const child of [app.pid,pid]){process.kill(child,'SIGSTOP');stopped.push(child)}
   log('suspended Mac test desktop and daemon');
   await pause(50000)
  }finally{
   for(const child of stopped.reverse())try{process.kill(child,'SIGCONT')}catch{}
   log('resumed Mac test desktop and daemon')
  }
 }
 if(mode==='reconnect'){
  await wait(()=>{guard();return output.includes('CHECK "watching"')},'not watching peer');
  signal('watching');await wait(()=>other('watching'),'both viewers ready');
  await pause(600);
  // The endpoint was created in this run's private UUID-named test folder.
  // Do not signal any daemon outside the disposable app profile.
  const pid=info().pid;
  check(Number.isSafeInteger(pid)&&pid>1&&path.dirname(file)===base&&path.basename(base)==='skiff-restart-'+id,'disposable daemon only');
  check((await local({op:'status'})).computer===true,'owner before restart');
  process.kill(pid,'SIGKILL');
  await wait(()=>{guard();try{return info().pid!==pid}catch{return false}},'replacement daemon');
  log('replaced isolated daemon with both windows open')
 }
 if(mode==='git'){
  for(const [step,grant] of [['filesready',false],['gitready',true],['gitread',false]]){
   await wait(()=>{guard();return output.includes('CHECK '+JSON.stringify(step))},step);
   signal(step);await wait(()=>other(step),'pair '+step);
   const client=Object.keys((await local({op:'status'})).devices)[0];
   check(client,'paired device');
   const result=await local({op:'scope',device:client,excluded:[],gitRead:grant,fileRead:grant,browserAccess:grant,directTools:grant});
   check(!result.error,'Git share switch');
   log(grant?'Git allowed':'Git disabled')
  }
 }
 // A failure on one side ends the other at once instead of at its time limit.
 const abort=mode==='resume'&&setInterval(()=>{let gone=true;try{gone=!!other('abort')}catch{}if(gone)app.kill()},10000);
 if(abort)abort.unref();
 let exitStatus=await exited;
 for(const step of mode==='resume'?['app','cold']:[]){
  check(exitStatus===0&&output.includes('SKIFF "passed"'),'native checks before '+step);
  signal('closed'+step);await wait(()=>other('closed'+step),'both windows closed');
  const pid=info().pid;
  if(step==='cold'){
   // This endpoint belongs to the run's own private folder.
   check(Number.isSafeInteger(pid)&&pid>1&&path.basename(base)==='skiff-restart-'+id,'disposable daemon only');
   process.kill(pid,'SIGTERM');
   await wait(()=>{try{process.kill(pid,0);return false}catch{return true}},'daemon stop');
   signal('stopped');await wait(()=>other('stopped'),'both daemons stopped')
  }
  exitStatus=await launch('resume'+step);
  check(step==='cold'?info().pid!==pid:info().pid===pid,'daemon after '+step);
  log(step==='cold'?'started with a new daemon':'started again beside the same daemon')
 }
 clearInterval(abort);
 if(mode==='sessions'){
  check(exitStatus===0&&output.includes('CHECK "closing after final edit"'),'native close');
  const st=await local({op:'status'});
  check(st.rooms.some(r=>r.session&&r.name===name+' last edit')&&st.rooms.some(r=>r.name==='checkpoint 6'),'pending changes on window close');
  log('native close flushed pending session changes')
 }else check(exitStatus===0&&output.includes('SKIFF "passed"'),'native checks');
 if(mode==='reopen'){
  signal('closed');await wait(()=>other('closed'),'both windows closed');
  const rpc=async request=>{
   const res=await local({op:'rpc',id:joined.id,request});
   check(!res.error,'headless '+request.op+': '+res.error);return res
  };
  const {targets,rooms}=await rpc({op:'list'});
  const existing=rooms.find(r=>r.session);
  check(existing&&targets.length===1,'headless existing session');
  const make={op:'create',target:targets[0].id,provider,id:randomUUID()};
  const created=await rpc(make);
  check((await rpc(make)).id===created.id&&created.id!==existing.id,'headless idempotent create');
  const beforeFirst=await rpc({op:'list'});
  async function ask(item,prompt,pending=false){
   const req={session:item.id,start:item.start};
   const question={...req,op:'turn',id:randomUUID(),prompt};
   const sent=await rpc(question);
   check(sent.run&&(await rpc(question)).repeated,'headless exactly-once');
   let from=0;
   for(let i=0;i<350;i++){
    const page=await rpc({...req,op:'sync',from});
    from=page.next;
    for(const e of page.events.filter(t=>t.run===sent.run)){
     if(e.body.approval&&pending){
      check(e.body.approval.command==='node check.cjs','unexpected pending approval');
      const conflict=await local({op:'rpc',id:joined.id,request:{...question,id:randomUUID(),prompt:'Must never execute.'}});
      check(conflict.error,'concurrent same-session turn was accepted');
      return
     }
     if(e.body.done){
      check(!pending&&e.body.done.result,'headless failed: '+e.body.done.error);
      return e.body.done.result.text
     }
    }
    await pause(300)
   }
   throw Error('headless response timeout')
  }
  const marker=randomUUID().slice(0,9);
  check((await ask(created,'No tools. Remember this marker only in this conversation: '+marker+'. Reply SAVED.')).includes('SAVED'),'headless first');
  const named=await rpc({op:'list',since:beforeFirst.revision});
  check(named.rooms?.find(r=>r.id===created.id)?.name.startsWith('No tools. Remember'),'headless first prompt not reflected in explorer');
  log('headless title on a fresh viewer');
  check((await ask(created,'No tools. Return the marker from my previous message, and nothing else.')).includes(marker),'headless resumed marker');
  await ask(existing,'Run exactly node check.cjs once here. Do not run any other commands or use workers. Reply with the output only.',true);
  log('app closed, new session resumed, approval in existing session, concurrent send denied');
  signal('asked');await wait(()=>other('asked'),'both hosts ready for relaunch');
  check(await launch('restored')===0&&output.includes('SKIFF "passed"'),'relaunch checks')
 }
 if(wakeMode){
  if(win)check(fs.readFileSync(path.join(dir,'count'),'utf8')==='1','host command count');
  else check(!fs.existsSync(path.join(dir,'count')),'command ran on viewer');
  if(mode==='inflight')check(!fs.existsSync(path.join(dir,'order')),'stopped command was executed');
  if(physical&&!win)log('local IPv4 interface changed='+!!(initialLink&&link()&&link()!==initialLink));
  log('verified execution on Windows only')
 }else if(!toolMode&&!autoWorkers&&!['delegate','groups','catalog','git','relay','relayback','watch','reconnect','multi','resume'].includes(mode))check(fs.readFileSync(path.join(dir,'count'),'utf8')==='1','command count');
 function signal(tag){
  if(win)ssh('touch '+folder+'/win'+tag);else fs.writeFileSync(folder+'/mac'+tag,'1')
 }
 function other(tag){if(win&&mac?.exitCode!=null&&mac.exitCode!==0)throw Error('peer stopped');if(tag!=='abort'&&(win?ssh('test -f '+folder+'/macabort && echo yes || true'):fs.existsSync(folder+'/winabort')))throw Error('peer aborted');return win?ssh('test -f '+folder+'/mac'+tag+' && echo yes || true'):fs.existsSync(folder+'/win'+tag)}

 if(mode==='resume'){
  // What the provider reported, not what the window shows.
  const db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
  try{
   const found=db.prepare("SELECT session,count(DISTINCT run) AS runs,count(DISTINCT json_extract(body,'$.thread')) AS threads,sum(json_type(body,'$.prompt')='text') AS prompts,sum(json_type(body,'$.done')='object') AS done FROM events WHERE json_type(body,'$.prompt')='text' OR json_type(body,'$.done')='object' OR json_type(body,'$.thread')='text' GROUP BY session ORDER BY runs DESC").all();
   check(found.length===2&&found.every(r=>r.threads===1&&r.prompts===r.runs&&r.done===r.runs),'provider conversations '+JSON.stringify(found.map(({session,...r})=>r)));
   log('main '+found[0].runs+' turns, worker '+found[1].runs+' turns, one provider conversation each')
  }finally{db.close()}
 }
 const st=await local({op:'status'});
 const device=Object.keys(st.devices)[0];
 const items=(await local({op:'rpc',id:joined.id,request:{op:'list'}})).rooms;
 const hidden=items.find(r=>r.scope?.startsWith('b:')&&r.name);
 check(hidden,'bot before device exclusions');
 // Keep both daemons alive until both clients have received the final turn.
 signal('done');await wait(()=>other('done'),'peer checks');
 if(toolMode&&mode!=='backui'&&mode!=='directops'&&mode!=='sqlops'){
  const db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
  try{
   const labels=db.prepare("SELECT json_extract(profile,'$.name') AS label FROM tool_connections").all();
   const role=mode==='workertools'||mode==='workerops'?'worker':'main';
   const calls=db.prepare("SELECT DISTINCT run,json_extract(body,'$.toolLookup.actor') AS actor FROM events WHERE json_extract(body,'$.toolLookup') IS NOT NULL").all();
   check(calls.length===1&&calls[0].actor===role,'only the intended role used tools');
   const answer=db.prepare("SELECT json_extract(body,'$.done.result.text') AS reply FROM events WHERE run=? AND json_extract(body,'$.done.result.text') IS NOT NULL").get(calls[0].run)?.reply;
   if(cross){
    const rows=db.prepare("SELECT json_extract(body,'$.toolLookup.name') AS op,json_extract(body,'$.toolLookup.computer') AS machine FROM events WHERE json_extract(body,'$.toolLookup.computer') IS NOT NULL").all();
    const other=win?'Mac':'Windows';
    const marker=win?ssh('cat '+folder+'/mac-marker'):fs.readFileSync(folder+'/win-marker','utf8');
    check(['run_command','query_database','browser_action'].every(op=>rows.some(r=>(r.op===op||op==='query_database'&&r.op==='query_postgres')&&r.machine===other)),'missing remote calls '+JSON.stringify(rows));
    check(!fs.existsSync(path.join(dir,'count'))&&fs.readFileSync(path.join(base,'terminal-workspace','count'),'utf8')==='1','exact remote invocation');
    check(answer?.includes(other+'_OK')&&answer.includes('DB_OK')&&/^WEB_[a-f0-9]{8}$/.test(marker)&&answer.includes(marker),'result markers');
    log('verified cross-device '+provider+' '+JSON.stringify(rows))
   }else if(ops){
    const names=db.prepare("SELECT DISTINCT json_extract(body,'$.toolLookup.name') AS name FROM events WHERE json_extract(body,'$.toolLookup') IS NOT NULL").all().map(x=>x.name);
    check(names.includes('run_command')&&(!win||names.includes('query_postgres')),'missing host operation');
    check(fs.readFileSync(path.join(dir,'count'),'utf8')==='1','single agent invocation');
    check(answer?.includes(name+'_OK')&&(!win||answer.includes('SSH_OK')&&answer.includes('DB_OK')),'agent result');
    log('verified '+role+' '+names.join(','));
   }else{
   check(labels.length===(role==='worker'?3:2)&&labels.every(({label})=>answer?.includes(label)===label.startsWith('Lab-')),'only host shared profile');
   check(contacts===(win?0:1)&&bytes===0,'browser TCP or terminal path only');
   const approvals=db.prepare("SELECT count(*) AS n FROM approvals WHERE device=? AND decision='\"accept\"' AND (json_extract(body,'$.approval.skiffCheck')=1 OR json_extract(body,'$.approval.tool')='Skiff · 연결 확인')").get(device);
   check(approvals.n===1,'one scoped decision on paired computer');
   log('host opt-in and one paired-device approval verified, '+(win?'local path':'TCP handshake only'))
   }
  }finally{db.close()}
 }
 if(autoWorkers && win!==(mode==='autoback'))check(!fs.existsSync(path.join(dir,'order')),'workers ran on viewer');
 if((autoWorkers&&win===(mode==='autoback'))||((mode==='delegate'||mode==='relay')&&!win)||mode==='relayback'&&win){
  check(fs.readFileSync(path.join(dir,'order'),'utf8')==='12','delegated worker order');
  const db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
  try{
   const workers=db.prepare("SELECT count(DISTINCT run) AS n FROM events WHERE json_extract(body,'$.worker.index') IS NOT NULL").get().n;
   const approved=db.prepare("SELECT count(*) AS n FROM approvals WHERE decision='\"accept\"'").get().n;
   check(workers===2,'delegated worker count '+workers);
   if(autoWorkers)check(db.prepare('SELECT count(*) AS n FROM approvals').get().n===0,'unexpected manual decision');
   else check(approved>=2,'delegated approvals '+approved);
   log(mode+' host verified 2 delegated workers (order=12, approvals='+approved+')')
  }finally{db.close()}
 }
 if(mode==='groups'){
  const key=st.rooms.find(r=>r.scope?.startsWith('p:')).scope;
  const save=async args=>check(!(await local({op:'scope',...args})).error,'save exclusions');
  const excluded=async()=> (await local({op:'status'})).devices[device].excluded;
  await save({excluded:[key],edited:[key]});
  await save({device,excluded:[key],edited:[]});
  await save({excluded:[],edited:[key]});
  check(!(await excluded()).includes(key),'inherited exclusion copied');
  await save({device,excluded:[key],edited:[key]});
  await save({excluded:[key],edited:[key]});
  await save({device,excluded:[],edited:[key]});
  await save({excluded:[],edited:[key]});
  check((await excluded()).includes(key),'explicit exclusion lost');
  await save({device,excluded:[],edited:[key]});
  log('inherited and explicit exclusions verified')
 }
 const blocked=st.rooms.filter(r=>r.scope?.startsWith('b:')).map(r=>r.scope);
 await local({op:'scope',device,excluded:blocked,...(ops?{directTools:false}:{})});
 signal('scope');await wait(()=>other('scope'),'scope');
 const rpc=request=>local({op:'rpc',id:joined.id,request});
 const filtered=(await rpc({op:'list'})).rooms;
 check(filtered.some(r=>r.scope?.startsWith('p:'))&&!filtered.some(r=>r.scope?.startsWith('b:')),'filtered catalog');
 check((await rpc({op:'sync',session:hidden.id})).error?.includes('페어링'),'direct access');
 if(ops){
  const room=filtered.find(r=>r.scope?.startsWith('p:'));
  check(!room.directTools&&(await rpc({op:'projectTool',action:'list',session:room.id,start:room.start})).error?.includes('페어링'),'revoked direct tools')
 }
 log('device exclusions verified');
 signal('checked');await wait(()=>other('checked'),'checked');
 await local({op:'revoke',id:device});
 signal('revoked');await wait(()=>other('revoked'),'peer revoke');
 const denied=await local({op:'rpc',id:joined.id,request:{op:'list'}});
 check(denied.error?.includes('페어링'),'revocation');
 signal('passed');await wait(()=>other('passed'),'peer verify');
 log('device revocation verified')
 }catch(e){log(e.message);try{if(win&&folder)ssh('touch '+folder+'/winabort');else if(folder)fs.writeFileSync(folder+'/macabort','1')}catch{}throw e}finally{
 if(app&&app.exitCode===null)app.kill();
 if(cleanupSql)try{await cleanupSql()}catch(e){sqlFailure=e}
 if(listener?.listening)await new Promise(resolve=>listener.close(resolve));
 if(fs.existsSync(file)){
  const pid=info().pid;
  try{await local({op:'disable'})}catch{}
  try{process.kill(pid,'SIGTERM')}catch{}
  await wait(()=>{try{process.kill(pid,0);return false}catch{return true}},'daemon exit');
  log('daemon stopped')
 }
 // Release this host's disposable WebView even when the other host failed.
 {
  const resolved=fs.realpathSync.native(base);
  check(path.dirname(resolved)===fs.realpathSync.native(os.tmpdir())&&path.basename(resolved)==='skiff-restart-'+id,'temporary profile');
  if(win)await pause(2500);
  await fs.promises.rm(resolved,{recursive:true,force:true,maxRetries:12,retryDelay:300})
 }
 if(win&&remoteDone){
  const code=await remoteDone();
  ssh('cd '+folder+' && rm -f report exit win-marker mac-marker win mac win.tmp mac.tmp winabort macabort winscope macscope winchecked macchecked windone macdone winrevoked macrevoked winpassed macpassed winfilesready macfilesready wingitready macgitready wingitread macgitread winclosed macclosed winasked macasked winwatching macwatching '+['cut','closedapp','closedcold','stopped'].map(t=>'win'+t+' mac'+t).join(' ')+' '+phases.map(step=>'win'+step+' mac'+step).join(' ')+' && rmdir '+folder);
  check(code===0,'mac test failed')
 }
 if(sqlFailure)throw sqlFailure
 }
}
run().catch(e=>{console.error(name,e.message);process.exitCode=1})
