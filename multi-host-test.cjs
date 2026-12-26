// SKIFF_RESTART_TEST=1 SKIFF_MULTI_HOST_TEST=1 smoke bundle; node multi-host-test.cjs <provider>
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto');
const win=process.platform==='win32';
const crash=process.argv.includes('--crash');
const provider=process.argv[2]||'codex',fail=process.argv.includes('--fail');
if(!['codex','claude','antigravity'].includes(provider))throw Error('unknown provider');
process.env.SKIFF_REAL_PROVIDERS='1';
const id=randomUUID(),base=path.join(os.tmpdir(),'skiff-restart-'+id);let dir;
const exe=path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug',win?'skiff.exe':'skiff');
const env={...process.env,SKIFF_CRASH_AT:crash?'advance':'',SKIFF_RESTART_TEST:id,SKIFF_TREE_TEST:id,SKIFF_MULTI_TEST:'1',SKIFF_DAEMON_TEST:'1',WEBVIEW2_USER_DATA_FOLDER:path.join(base,'webview')};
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
  const projects={},probe=fs.readFileSync('src-tauri/src/project/team.rs','utf8').replaceAll('\r\n','\n').split('const PROBE: &str = r#"')[1].split('"#;')[0];
  const roots=['web-client','api-server'];
  for(const name of roots){
   dir=path.join(base,name);fs.mkdirSync(dir,{recursive:true});
   fs.writeFileSync(path.join(dir,'README.md'),'fixture\n');
   if(name===roots[0]){
    fs.writeFileSync(path.join(dir,'probe.js'),probe);
    fs.writeFileSync(path.join(dir,'slow.cjs'),"setTimeout(()=>console.log('SLOW_OK'),12000)\n")
   }
   git('init','-q','-b','main');git('add','.');
   git('-c','user.name=Skiff','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
   projects[randomUUID()]={path:path.toNamespacedPath(fs.realpathSync.native(dir)),level:4}
  }
  fs.writeFileSync(path.join(base,'registry.json'),JSON.stringify({version:2,projects}));
  const first=await phase(crash?'crash':fail?'negative':'start');
  db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
  const row=()=>db.prepare('SELECT state,result FROM finales WHERE id=?').get(first.id);
  check(row()?.state==='multi'&&JSON.parse(row().result).started.length===1,'missed worker handoff');
  console.log('closed after first dispatch');
  let firstHead,secondHead;
  if(crash){
   const daemon=path.join(path.dirname(exe),win?'skiffd.exe':'skiffd');
   for(const point of ['advance','finish']){
    const marker=path.join(base,'checkpoint-'+point);
    for(let i=0;i<3000&&!fs.existsSync(marker)&&['multi','recovering'].includes(row()?.state);i++)await sleep(200);
    check(fs.existsSync(marker),'missed '+point+' '+JSON.parse(row().result).reason);
    const pid=endpoint().pid;
    check(Number(fs.readFileSync(marker,'utf8'))===pid&&pid>1,'wrong test daemon');
    process.kill(pid,'SIGKILL');
    for(let i=0;i<100;i++){try{process.kill(pid,0)}catch{break}await sleep(100)}
    let alive=true;try{process.kill(pid,0)}catch{alive=false}
    check(!alive,'daemon did not exit');
    dir=path.join(base,roots[0]);
    check(git('show','HEAD:page.txt').trim()==='page','first repo missing');
    firstHead??=git('rev-parse','HEAD');
    check(firstHead===git('rev-parse','HEAD'),'first commit changed');
    dir=path.join(base,roots[1]);
    if(point==='advance')check(git('rev-list','--count','HEAD')==='1','second repo advanced early');
    else {check(git('show','HEAD:route.txt').trim()==='route','second repo missing');secondHead=git('rev-parse','HEAD')}
    console.log('killed at '+point+' before SQL checkpoint, verified both HEADs');
    const child=cp.spawn(daemon,[path.join(base,'registry.json')],{windowsHide:true,stdio:'ignore',env:{...env,SKIFF_CRASH_AT:point==='advance'?'finish':''}});
    child.unref();
    for(let i=0;i<200&&endpoint().pid===pid;i++)await sleep(100);
    check(endpoint().pid===child.pid,'daemon restart failed');
   }
  }
  for(let i=0;i<3000&&['multi','recovering'].includes(row()?.state);i++)await sleep(200);
  const {state,result}=row(),out=JSON.parse(result);
  if(fail){
   check(state==='held'&&out.test?.code!==0&&out.test?.status==='failed'&&!out.applied.length,'negative test failed: '+state+' '+out.reason);
   for(const name of roots){dir=path.join(base,name);check(git('rev-list','--count','HEAD')==='1','unexpected merge')}
   console.log('contract exit '+out.test.code+', neither repo merged');
   await phase('held');return
  }
  check(state==='complete',state+' '+out.phase+' '+out.reason+' '+(out.test?.stderr||'').slice(-180));
  if(crash){
   check(out.recoveries===2&&out.testRuns===2,'unexpected recovery count');
   const plan=JSON.parse(db.prepare('SELECT plan FROM finales WHERE id=?').get(first.id).plan);
   check(new Set([...plan.workers.map(w=>w.turn.provider),plan.summary.provider]).size===(provider==='codex'?3:2),'not mixed');
   for(const [i,head] of [firstHead,secondHead].entries()){
    dir=path.join(base,roots[i]);check(git('rev-parse','HEAD')===head,'duplicate merge');
    check(git('worktree','list','--porcelain').split('worktree ').length===2,'worktrees retained')
   }
   console.log('two restarts, one retest, unchanged applied HEADs, mixed providers')
  }
  check(out.test.code===0&&out.test.stdout.includes('contract passed'),'test failed');
  check(out.applied.length===2&&out.checks.length===2&&out.summary&&!out.summaryError,'incomplete summary '+out.summaryError);
  const count=()=>db.prepare("SELECT count(*) n FROM commands WHERE kind='turn' AND device='multi'").get().n;
  check(count()===5,'incorrect turn count '+count());
  for(const name of roots){
   dir=path.join(base,name);
   const file=name===roots[0]?'page':'route';
   check(git('show','HEAD:'+file+'.txt').trim()===file,'merge failed')
  }
  console.log('no window: 2 workers, 2 checks, contract exit 0, both merged, summary');
  await phase('restore');check(count()===5,'repeated turns');
  console.log('restore passed')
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
