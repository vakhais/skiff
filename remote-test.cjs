// Run on Windows after building the smoke binaries on both hosts. Node 24.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto');
const win=process.platform==='win32',name=win?'Windows':'Mac';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const id=randomUUID(),base=path.join(os.tmpdir(),'skiff-restart-'+id),dir=path.join(base,'daemon-test');
const exe=path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug',win?'skiff.exe':'skiff');
const provider=win?process.argv[2]||'codex':process.argv[3];
// Optional share mode: room (one conversation) or project (the computer). Default by provider.
const mode=win?process.argv[3]||'':process.argv[4]||'';
check(['codex','claude','antigravity'].includes(provider),'unknown provider');
check(['','room','project'].includes(mode),'unknown mode');
const file=path.join(base,'registry.daemon.json');
const info=()=>JSON.parse(fs.readFileSync(file));
async function wait(fn,label){
 for(let i=0;i<480;i++){const v=fn();if(v)return v;await pause(250)}
 throw Error(label)
}
async function local(args){
 const {port,token}=info(),id=randomUUID();
 const ws=new WebSocket('ws://127.0.0.1:'+port);
 try{return await new Promise((resolve,reject)=>{
  ws.onopen=()=>ws.send(JSON.stringify({hello:{token}}));
  ws.onmessage=ev=>{
   const data=JSON.parse(ev.data);
   if(data.welcome)ws.send(JSON.stringify({cmd:{kind:'remote',id,args}}));
   if(data.reply?.id===id)resolve(data.reply.result)
  };
  ws.onerror=()=>reject(Error('local connection'));
  ws.onclose=()=>reject(Error('closed'))
 })}finally{ws.close()}
}
const log=s=>console.log(name,s);
async function run(){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 fs.writeFileSync(path.join(base,'registry.json'),JSON.stringify({sample:path.toNamespacedPath(fs.realpathSync.native(dir))}));
 fs.writeFileSync(path.join(dir,'check.cjs'),"require('fs').appendFileSync('count','1');console.log('"+name+"_OK')");
 let mac,folder=process.argv[2],remoteDone,app;
 const ssh=(cmd,input)=>cp.execFileSync('ssh',['skiff-mac',cmd],{input,encoding:'utf8',windowsHide:true,timeout:12000}).trim();
 try{
 if(win){
  folder=ssh('mktemp -d /tmp/skiff-peer.XXXXXXXX');
  check(/^\/tmp\/skiff-peer\.[A-Za-z0-9]+$/.test(folder),'temp');
  mac=cp.spawn('ssh',['skiff-mac',`cd ~/project/skiff22-test && ./mac-gui.sh 'export CARGO_TARGET_DIR=$HOME/project/skiff/src-tauri/target;node remote-test.cjs ${folder} ${provider} ${mode}'`],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  mac.stdout.on('data',b=>process.stdout.write(b));mac.stderr.on('data',b=>process.stderr.write(b));
  remoteDone=new Promise(r=>mac.on('exit',r))
 }else check(/^\/tmp\/skiff-peer\.[A-Za-z0-9]+$/.test(folder),'temp');
 app=cp.spawn(exe,[],{windowsHide:true,env:{...process.env,SKIFF_RESTART_TEST:id,SKIFF_DAEMON_TEST:'1',SKIFF_TEST_PHASE:name+'-'+provider+(mode?'-'+mode:''),WEBVIEW2_USER_DATA_FOLDER:path.join(base,'webview')},stdio:['ignore','pipe','pipe']});
 let output='';
 for(const stream of [app.stdout,app.stderr])stream.on('data',b=>{output+=b;for(const line of b.toString().split('\n'))if(/^(CHECK |SKIFF )/.test(line))log(line)});
 const exited=new Promise(r=>app.on('exit',r));
 const watchdog=setTimeout(()=>app.kill(),200000);exited.then(()=>clearTimeout(watchdog));
 const guard=()=>{if(app.exitCode!==null&&app.exitCode!==0)throw Error('native failure')};
 await wait(()=>{guard();return output.includes('listening')},'listener timeout');
 const inv=await local({op:'invite'});
 check(inv.token&&inv.qr?.path,'invitation');
 // Transfer one-time invites only through private SSH pipes and a 0700 directory.
 let token;
 if(win){
  ssh('umask 077;cat > '+folder+'/win.tmp && mv '+folder+'/win.tmp '+folder+'/win',inv.token);
  token=await wait(()=>{guard();return ssh('if test -f '+folder+'/mac;then cat '+folder+'/mac;fi')},'mac code')
 }else{
  fs.writeFileSync(folder+'/mac.tmp',inv.token,{mode:0o600});fs.renameSync(folder+'/mac.tmp',folder+'/mac');
  token=await wait(()=>fs.existsSync(folder+'/win')&&fs.readFileSync(folder+'/win','utf8'),'win code')
 }
 const req={op:'join',token};
 const invalid=JSON.parse(Buffer.from(token,'base64url').toString());
 invalid.code=randomUUID();
 const refused=await local({...req,token:Buffer.from(JSON.stringify(invalid)).toString('base64url')});
 check(refused.error?.includes('페어링'),'invalid invite');
 const joined=await local(req);
 check(joined.id,'pair failure '+joined.error);
 check((await local(req)).error,'reused code');
 log('one-time invite verified');
 check(await exited===0&&output.includes('SKIFF "passed"'),'native checks');
 check(fs.readFileSync(path.join(dir,'count'),'utf8')==='1','command count');
 function signal(tag){
  if(win)ssh('touch '+folder+'/win'+tag);else fs.writeFileSync(folder+'/mac'+tag,'1')
 }
 function other(tag){if(win&&mac.exitCode!=null&&mac.exitCode!==0)throw Error('peer stopped');return win?ssh('test -f '+folder+'/mac'+tag+' && echo yes || true'):fs.existsSync(folder+'/win'+tag)}

 const st=await local({op:'status'});
 const device=Object.keys(st.devices)[0];
 const items=(await local({op:'rpc',id:joined.id,request:{op:'list'}})).rooms;
 const hidden=items.find(r=>r.scope?.startsWith('b:')&&r.name);
 signal('done');await wait(()=>other('done'),'peer checks');
 const blocked=st.rooms.filter(r=>r.scope?.startsWith('b:')).map(r=>r.scope);
 await local({op:'scope',device,excluded:blocked});
 signal('scope');await wait(()=>other('scope'),'scope');
 const rpc=request=>local({op:'rpc',id:joined.id,request});
 const filtered=(await rpc({op:'list'})).rooms;
 check(filtered.some(r=>r.scope?.startsWith('p:'))&&!filtered.some(r=>r.scope?.startsWith('b:')),'filtered catalog');
 check((await rpc({op:'sync',session:hidden.id})).error?.includes('페어링'),'direct access');
 log('device exclusions verified');
 signal('checked');await wait(()=>other('checked'),'checked');
 await local({op:'revoke',id:device});
 signal('revoked');await wait(()=>other('revoked'),'peer revoke');
 const denied=await local({op:'rpc',id:joined.id,request:{op:'list'}});
 check(denied.error?.includes('페어링'),'revocation');
 signal('passed');await wait(()=>other('passed'),'peer verify');
 log('single execution, revoked key denied')
 }catch(e){log(e.message);throw e}finally{
 if(app&&app.exitCode===null)app.kill();
 if(fs.existsSync(file)){
  const pid=info().pid;
  try{await local({op:'disable'})}catch{}
  try{process.kill(pid,'SIGTERM')}catch{}
  await wait(()=>{try{process.kill(pid,0);return false}catch{return true}},'daemon exit');
  log('daemon stopped')
 }
 if(win&&remoteDone){
  const code=await remoteDone;
  ssh('cd '+folder+' && rm -f win mac win.tmp mac.tmp winscope macscope winchecked macchecked windone macdone winrevoked macrevoked winpassed macpassed && rmdir '+folder);
  check(code===0,'mac test failed')
 }
 }
}
run().catch(e=>{console.error(name,e.message);process.exitCode=1})
