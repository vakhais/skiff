// Live test of a team that carries on with no window open: the next worker
// starts, then the host integrates, checks and merges. node chain-test.cjs
// [codex|claude|antigravity] picks the provider for the main and both workers.
// Build first: SKIFF_RESTART_TEST=1 SKIFF_CHAIN_TEST=1 node prototype/bundle.cjs --smoke
// and cargo build --features smoke. Run with node chain-test.cjs (Node 24).
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto');
const win=process.platform==='win32';
const provider=process.argv[2]||'codex';
if(!['codex','claude','antigravity'].includes(provider))throw Error('unknown provider');
const id=randomUUID(),base=path.join(os.tmpdir(),'skiff-restart-'+id),dir=path.join(base,'chain');
const exe=path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug',win?'skiff.exe':'skiff');
const env={...process.env,SKIFF_RESTART_TEST:id,SKIFF_DAEMON_TEST:'1',WEBVIEW2_USER_DATA_FOLDER:path.join(base,'webview')};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const git=(...a)=>cp.execFileSync('git',['-C',dir,...a],{encoding:'utf8',windowsHide:true}).trim();
const endpoint=()=>JSON.parse(fs.readFileSync(path.join(base,'registry.daemon.json')));
async function phase(n){
 const app=cp.spawn(exe,[],{env:{...env,SKIFF_TEST_PHASE:n+'-'+provider},windowsHide:true,stdio:['ignore','pipe','pipe']});
 let log='';app.stdout.on('data',s=>log+=s);app.stderr.on('data',s=>log+=s);
 const timeout=setTimeout(()=>app.kill(),600000);
 const code=await new Promise(r=>app.on('exit',r));clearTimeout(timeout);
 console.log('phase',n,'app',app.pid,'exit',code);
 if(code!==0||!log.includes('SKIFF "passed"'))throw Error(log.slice(-700));
 return JSON.parse(JSON.parse(log.match(/^CHECK (.*)$/m)[1]))
}
(async()=>{
 let db;
 try{
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'README.md'),'chain fixture\n');
  // Long enough that the app has closed before w1 can finish.
  fs.writeFileSync(path.join(dir,'slow.cjs'),"setTimeout(()=>console.log('SLOW_OK'),20000)\n");
  git('init','-q','-b','main');git('add','.');
  git('-c','user.name=Skiff','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','initial');
  const real=fs.realpathSync.native(dir);
  fs.writeFileSync(path.join(base,'registry.json'),JSON.stringify({version:2,projects:{[randomUUID()]:{path:win?'\\\\?\\'+real:real,level:4}}}));
  const first=await phase(1);
  db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
  const state=db.prepare('SELECT state FROM follows WHERE run=?');
  const events=db.prepare('SELECT count(*) AS n FROM events WHERE run=?');
  const done=db.prepare("SELECT body FROM events WHERE run=? AND body LIKE '{\"done\":%'");
  // The app is gone and w1 still runs: w2 has not started yet.
  check(state.get(first.w2run)?.state==='waiting'&&events.get(first.w2run).n===0,'w2 started before the window closed');
  check(!done.get(first.w1run),'w1 finished before the window closed');
  console.log('window closed while w1 runs, w2 waiting');
  for(let i=0;i<3000&&!done.get(first.w2run);i++)await sleep(200);
  const w1=done.get(first.w1run),w2=done.get(first.w2run);
  check(w1&&JSON.parse(w1.body).done.result,'w1 result '+(w1?.body||'').slice(0,200));
  check(w2&&JSON.parse(w2.body).done.result,'w2 result '+(w2?.body||'').slice(0,200));
  check(state.get(first.w2run).state==='started','follow state');
  console.log('daemon started and finished w2 with no window');
  // Then the host integrates, checks and merges, still with no window.
  const finale=db.prepare('SELECT state,result FROM finales');
  for(let i=0;i<3000&&!['merged','held'].includes(finale.get()?.state);i++)await sleep(200);
  const f=finale.get();
  check(f?.state==='merged','finale '+(f?.state)+' '+(f?.result||'').slice(0,400));
  check(git('show','HEAD:w1.txt').trim()==='w1'&&git('show','HEAD:w2.txt').trim()==='w2','merged files before reopening');
  const checks=db.prepare("SELECT count(*) AS n FROM commands WHERE kind='turn' AND device='finale'").get().n;
  check(checks===1,'check turns '+checks);
  console.log('daemon checked and merged with no window');
  db.close();db=null;
  const second=await phase(2);
  check(second.w2run===first.w2run,'w2 run changed');
  db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
  const runs=db.prepare('SELECT count(DISTINCT run) AS n FROM events WHERE session=?').get(first.w2).n;
  const turns=db.prepare("SELECT count(*) AS n FROM commands WHERE kind='turn' AND device='follow'").get().n;
  check(runs===1&&turns===1,'w2 runs '+runs+' follow turns '+turns);
  check(git('show','HEAD:w1.txt').trim()==='w1'&&git('show','HEAD:w2.txt').trim()==='w2','merged files');
  console.log('restored once, resumed and merged: chain test passed')
 }finally{
  db?.close();
  if(fs.existsSync(path.join(base,'registry.daemon.json'))){
   const pid=endpoint().pid;
   try{process.kill(pid,'SIGTERM')}catch{}
   for(let n=0;n<80;n++){try{process.kill(pid,0)}catch{break}await sleep(100)}
   let alive=true;try{process.kill(pid,0)}catch{alive=false}
   console.log(alive?'daemon still running '+pid:'daemon stopped')
  }
 }
})().catch(e=>{console.error(e.message);process.exitCode=1});
