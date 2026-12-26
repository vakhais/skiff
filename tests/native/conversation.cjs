'use strict';
// Opt-in Codex subscription. Build: node tests/native/build.cjs CONVERSATION
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {fixture,sleep}=require('./fixture.cjs');
process.env.SKIFF_REAL_PROVIDERS='1';
const check=(ok,label)=>{if(!ok)throw Error(label)};
function alive(pid){
 try{process.kill(pid,0);return true}catch(e){if(e.code==='ESRCH')return false;throw e}
}
(async()=>{
 const run=fixture(),dir=path.join(run.base,'guard');
 try{
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'wait.cjs'),
   "const fs=require('node:fs');fs.writeFileSync('started',String(process.pid),{flag:'wx'});setTimeout(()=>console.log('END'),120000)\n");
  const git=(...args)=>cp.execFileSync('git',['-C',dir,...args],{windowsHide:true});
  git('init','-q','-b','main');git('add','wait.cjs');
  git('-c','user.name=Skiff','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
  run.register([dir]);
  const extra={SKIFF_TEST_BACKGROUND:'1',WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling'};
  const [first]=await run.phase('interrupt',{extra});
  const file=path.join(dir,'started');
  for(let i=0;i<600&&!fs.existsSync(file);i++)await sleep(100);
  check(fs.existsSync(file),'Timer did not start');
  const pid=Number(fs.readFileSync(file,'utf8'));
  check(Number.isSafeInteger(pid)&&pid>0&&alive(pid),'No active timer after window exit');
  const start=Date.now();
  await run.stopDaemon();
  for(let i=0;i<80&&alive(pid);i++)await sleep(100);
  check(!alive(pid),'Timer outlived daemon');
  console.log('Live tool exited with the daemon in',Date.now()-start,'ms including executable validation');
  const [second]=await run.phase('recover',{extra});
  check(first?.run&&first.run===second?.run,'Run repeated');
  const db=new (require('node:sqlite').DatabaseSync)(path.join(run.base,'host-test.db'),{readOnly:true});
  try{
   check(db.prepare("SELECT count(*) n FROM commands WHERE kind='turn'").get().n===1,'Queued request started on interruption');
  }finally{db.close()}
  console.log('Recovery passed · one interrupted turn, one unsent follow-up and one draft')
 }finally{await run.cleanup()}
})().catch(e=>{console.error(e);process.exitCode=1});
