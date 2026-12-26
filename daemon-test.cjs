const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const provider=process.argv[2]||'codex',offset=['codex','claude','antigravity'].indexOf(provider)*10;
if(offset<0)throw Error('unknown provider');
process.env.SKIFF_REAL_PROVIDERS='1';
const force=process.platform==='darwin';
console.log(process.platform,provider,'SIGKILL');
const id=require('node:crypto').randomUUID(),base=path.join(os.tmpdir(),'skiff-restart-'+id);
const dir=path.join(base,'daemon-test'),win=process.platform==='win32';
const exe=path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug',win?'skiff.exe':'skiff');
const env={...process.env,SKIFF_RESTART_TEST:id,SKIFF_DAEMON_TEST:'1',WEBVIEW2_USER_DATA_FOLDER:path.join(base,'webview')};
fs.mkdirSync(dir,{recursive:true});
const write=(file,data)=>fs.writeFileSync(path.join(dir,file),data);
const has=file=>fs.existsSync(path.join(dir,file));
fs.writeFileSync(path.join(base,'registry.json'),JSON.stringify({sample:path.toNamespacedPath(fs.realpathSync.native(dir))}));
write('wait.cjs',`const fs=require('fs');fs.writeFileSync('started',String(process.pid));setTimeout(()=>{fs.writeFileSync('completed','yes');console.log('BACKGROUND_OK')},16000)`);
write('closed.cjs',`setTimeout(()=>{require('fs').writeFileSync('closed','yes');console.log('CLOSED_OK')},4500)`);
write('hold.cjs',`require('fs').appendFileSync('calls','1');require('fs').writeFileSync('holding',String(process.pid));setTimeout(()=>{},90000)`);
write('pending.cjs',`require('fs').writeFileSync('unexpected','yes')`);
write('approve.cjs',`require('fs').writeFileSync('approved','yes',{flag:'wx'});console.log('APPROVED_OK')`);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const endpoint=()=>JSON.parse(fs.readFileSync(path.join(base,'registry.daemon.json')));
async function phase(n){
 const app=cp.spawn(exe,[],{env:{...env,SKIFF_TEST_PHASE:String(offset+n)},windowsHide:true,stdio:['ignore','pipe','pipe']});
 let log='';app.stdout.on('data',s=>log+=s);app.stderr.on('data',s=>log+=s);
 const timeout=setTimeout(()=>app.kill(),280000);
 const code=await new Promise(r=>app.on('exit',r));clearTimeout(timeout);
 if(n===1)console.log(log.match(/CHECK .*frames=.*/)?.[0]||'no stream metrics');
 console.log('phase',n,'app',app.pid,'exit',code);
 if(code!==0||!log.includes('SKIFF "passed"'))throw Error(log.slice(-500));
}
(async()=>{
 try{
  await phase(1);
  const pid=endpoint().pid;
  const second=cp.spawnSync(path.join(path.dirname(exe),win?'skiffd.exe':'skiffd'),[path.join(base,'registry.json')],{env,timeout:8000,windowsHide:true});
  if(second.error||second.status===0||endpoint().pid!==pid)throw Error('singleton check');
  console.log('second daemon refused');
  for(let i=0;i<600&&!has('started');i++)await sleep(100);
  if(!has('started')||has('completed'))throw Error('background run missing');
  console.log('background child',fs.readFileSync(path.join(dir,'started'),'utf8'),'daemon',pid);
  await phase(2);
  if(!has('completed')||has('approved')||endpoint().pid!==pid)throw Error('approval not waiting');
  await phase(3);
  if(!has('approved')||endpoint().pid!==pid)throw Error('not approved');
  for(let i=0;i<900&&!has('closed');i++)await sleep(100);
  if(!has('closed'))throw Error('offline completion missing');
  const db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
  try{
   const done=db.prepare("SELECT count(*) AS n FROM events WHERE json_extract(body,'$.done.result.text') LIKE '%CLOSED_OK%'");
   for(let i=0;i<600&&!done.get().n;i++)await sleep(100);
   if(!done.get().n)throw Error('missing offline done event');
   console.log('confirmed offline completion before reopening');
  }finally{db.close()}
  await phase(4);
  for(let i=0;i<600&&!has('holding');i++)await sleep(100);
  if(!has('holding')||endpoint().pid!==pid)throw Error('shutdown fixture');
  console.log('offline result restored, active child',fs.readFileSync(path.join(dir,'holding'),'utf8'))
  await stop();
  await phase(5);
  if(endpoint().pid===pid||fs.readFileSync(path.join(dir,'calls'),'utf8')!=='1')throw Error('replayed interrupted command');
  console.log('new daemon, continuation and document conflict passed');
  const old=endpoint().pid;
  const live=phase(6);
  live.catch(()=>{});
  const db2=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
  try{
   const waiting=db2.prepare("SELECT count(*) AS n FROM approvals WHERE decision IS NULL AND body LIKE '%pending.cjs%'");
   for(let i=0;i<600&&!waiting.get().n;i++)await sleep(100);
   if(!waiting.get().n)throw Error('no pending fixture');
   await sleep(500);
   process.kill(old,'SIGKILL');
   await live;
   if(endpoint().pid===old||has('unexpected')||waiting.get().n)throw Error('stale approval');
   console.log('live restart, stale approval expired without execution')
  }finally{db2.close()}
 }finally{await stop()}
 async function stop(){
  if(fs.existsSync(path.join(base,'registry.daemon.json'))){
   const pid=endpoint().pid;try{process.kill(pid,'SIGKILL')}catch(e){if(e.code==='ESRCH')return;throw e}
   for(let n=0;n<80;n++){try{process.kill(pid,0)}catch{break}await sleep(100)}
   let alive=true;try{process.kill(pid,0)}catch{alive=false}
   if(alive)throw Error('daemon still running');console.log('daemon exited',pid);
   if(has('holding')&&!has('checked')){
    write('checked','1');
    const child=Number(fs.readFileSync(path.join(dir,'holding'),'utf8'));
    for(let n=0;n<40;n++){
     try{process.kill(child,0)}catch{console.log('daemon restart test passed, child gone');break}
     if(n===39){if(force&&cp.execFileSync('/bin/ps',['-p',String(child),'-o','command='],{encoding:'utf8'}).trim()==='node hold.cjs')process.kill(child);throw Error('child left running '+child)}
     await sleep(200)
    }
   }
  }
 }
})().catch(e=>{console.error(e);process.exitCode=1});