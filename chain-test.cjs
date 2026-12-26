// Live test of a team that carries on with no window open: the next worker
// starts, then the host integrates, checks and merges. node chain-test.cjs
// [codex|claude|antigravity] picks the provider for the main and both workers.
// Build first with node tests/native/build.cjs CHAIN (Node 24).
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {fixture,sleep}=require('./tests/native/fixture.cjs');
const provider=process.argv[2]||'codex';
// --rejoin opens the second window while the host check is live.
// --shared tests a shared checkout with a 3-stage chain plus an unordered independent writer.
// --five runs the 5-worker isolated scenario with windows closed during both execution and merge.
// --profile uses all three subscriptions and the real main planner. See measure-team.ps1.
const rejoin=process.argv.includes('--rejoin');
const shared=process.argv.includes('--shared');
const five=process.argv.includes('--five');
const profile=process.argv.includes('--profile');
const follow=profile&&process.argv.includes('--follow');
if(!['codex','claude','antigravity'].includes(provider))throw Error('unknown provider');
process.env.SKIFF_REAL_PROVIDERS='1';
const run=fixture(),base=run.base,dir=path.join(base,'chain');
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const git=(...a)=>cp.execFileSync('git',['-C',dir,...a],{encoding:'utf8',windowsHide:true}).trim();
async function phase(n){
 const [result]=await run.phase(n+'-'+provider,{timeout:600000,extra:profile&&n==='profile'?{}:{
  SKIFF_TEST_BACKGROUND:'1',WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling'
 }});
 return result
}
(async()=>{
 let db;
 try{
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'README.md'),'chain fixture\n');
  // Long enough that the app has closed before w1 can finish.
  // A cancelled timer must not count as success. In --five the timer
  // itself produces the assigned file, so a safe retry is unambiguous.
  const slow=five?`const w=process.argv[2];
if(!['w1','w5'].includes(w))process.exit(2);
setTimeout(()=>{
 require('node:fs').writeFileSync(w+'.txt',w,{flag:'wx'});
 console.log('SLOW_OK')
}, w==='w1'?23000:4500);
`:"setTimeout(()=>console.log('SLOW_OK'),20000)\n";
  fs.writeFileSync(path.join(dir,'slow.cjs'),slow);
  git('init','-q','-b','main');git('add','.');
  git('-c','user.name=Skiff','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','initial');
  run.register([dir]);
  if(profile){
   const result=await phase('profile');
   console.log('PROFILE',JSON.stringify(result));
   for(const n of ['w1','w2','w3','w4','w5'])check(git('show','HEAD:'+n+'.txt').trim()===n,'invalid file '+n);
   check(!git('status','--porcelain')&&git('worktree','list','--porcelain').split('worktree ').length===2,'dirty tree or extra worktree');
   db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
   const turns=db.prepare("SELECT body FROM events WHERE body LIKE '{\"done\":%'").all().map(r=>JSON.parse(r.body).done);
   check(turns.length>=9&&turns.every(r=>r.result&&!r.error),'incomplete host turns '+turns.length);
   console.log('Verified',turns.length,'host turns, five merged files and one clean worktree');
   if(follow){
    // Keep the memory sample comparable to --profile alone. The second
    // application instance is reported as a separate phase.
    await sleep(2200);
    const outcome=await phase('follow');
    check(outcome?.queued&&outcome.observed.length===3,'Follow-up results');
    const worktrees=git('worktree','list','--porcelain').split('worktree ').slice(1);
    check(worktrees.length===4,'Expected exactly three restored worktrees');
    for(const row of worktrees.slice(1)){
     const location=row.split('\n')[0].trim();
     check(path.resolve(location).startsWith(base+path.sep),'Unexpected tree location');
     const changes=cp.execFileSync('git',['-C',location,'status','--porcelain'],{windowsHide:true,encoding:'utf8'});
     check(!changes.trim(),'Unexpected edits on follow-up')
    }
    const after=db.prepare("SELECT body FROM events WHERE body LIKE '{\"done\":%'").all().map(r=>JSON.parse(r.body).done);
    check(after.length===turns.length+4&&after.every(d=>d.result&&!d.error),'Unexpected follow-up turn count');
    console.log('Verified three restored worktrees and threads, queue and independent drafts')
   }
   return
  }
  const first=await phase(five?'five1':shared?'shared1':rejoin?'prepare':1);
  db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
  const state=db.prepare('SELECT state FROM follows WHERE run=?');
  const events=db.prepare('SELECT count(*) AS n FROM events WHERE run=?');
  const done=db.prepare("SELECT body FROM events WHERE run=? AND body LIKE '{\"done\":%'");
  if(five){
   const runs1=first.runs;
   check(!done.get(runs1[0]),'w1 finished before window closed');
   console.log('phase 1 closed while w1 runs; w4 failed, w5 stopped');
   for(let i=0;i<3000&&!runs1.slice(0,3).every(r=>done.get(r));i++)await sleep(200);
   for(const r of runs1.slice(0,3)){
    const d=done.get(r);
    check(d&&JSON.parse(d.body).done.result,'w1-w3 result failed '+(d?.body||'').slice(0,200));
   }
   check(git('rev-list','--count','HEAD')==='1','premature merge while failed/stopped');
   console.log('daemon finished w1-w3 without window and held merge');
   db.close();db=null;
   const second=await phase('five2');
   db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
   const done2=db.prepare("SELECT body FROM events WHERE run=? AND body LIKE '{\"done\":%'");
   check(JSON.stringify(second.runs.slice(0,3))===JSON.stringify(runs1.slice(0,3)),'w1-w3 repeated on resume');
   check(second.runs[3]!==runs1[3]&&second.runs[4]!==runs1[4],'w4/w5 did not get new runs');
   check(!done2.get(second.runs[4]),'w5 finished before window closed on resume');
   console.log('phase 2 closed while resumed w4/w5 run; finale waiting on daemon');
   const finale=db.prepare('SELECT state,result FROM finales WHERE id=?');
   for(let i=0;i<3000&&!['merged','held'].includes(finale.get(second.finale)?.state);i++)await sleep(200);
   const f=finale.get(second.finale);
   if(f?.state!=='merged'){
    // Only the disposable fixture's command outcome. Never log environment or full CLI output.
    const events=db.prepare('SELECT body FROM events WHERE run=? ORDER BY seq').all(second.runs[4]).map(r=>JSON.parse(r.body));
    console.log('W5',JSON.stringify({commands:events.filter(e=>e.command).map(e=>[e.command.status,e.command.exitCode]),approvals:events.filter(e=>e.approval).length,
     reply:events.at(-1)?.done?.result?.text?.slice(-260)}));
   }
   check(f?.state==='merged','five finale '+(f?.state)+' '+(f?.result||'').slice(0,400));
   for(const n of ['w1','w2','w3','w4','w5'])check(git('show','HEAD:'+n+'.txt').trim()===n,'missing on main: '+n);
   check(git('worktree','list','--porcelain').split('worktree ').length===2,'worktrees left after headless 5-worker merge');
   const checks=db.prepare("SELECT count(*) AS n FROM commands WHERE kind='turn' AND device='finale'").get().n;
   check(checks===1,'check turns '+checks);
   console.log('daemon finished w4/w5, integrated 5 worktrees, checked and merged with no window');
   db.close();db=null;
   const third=await phase('five3');
   check(JSON.stringify(third.runs)===JSON.stringify(second.runs),'worker runs changed on final restore');
   db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
   for(let i=0;i<5;i++){
    const n=db.prepare('SELECT count(DISTINCT run) AS n FROM events WHERE session=?').get(first.members[i]).n;
    const expected=i<3?1:2;
    check(n===expected,'worker '+(i+1)+' run count '+n+' expected '+expected);
   }
   console.log('restored 5-worker team once: headless five-worker test passed');
   return
  }
  if(shared){
   check(db.prepare('SELECT count(*) n FROM follows').get().n===3,'expected 3 follows');
   check(db.prepare('SELECT count(*) n FROM finales').get().n===0,'unexpected finale on shared checkout');
   const all=[first.w1run,first.w2run,first.w3run,first.w4run];
   for(const r of all.slice(1))check(state.get(r)?.state==='waiting'&&events.get(r).n===0,'follow started before window closed: '+r);
   check(!done.get(first.w1run),'w1 finished before window closed');
   console.log('window closed while w1 runs; w2(->w1), w3(->w2), w4(unordered lock) waiting');
   for(let i=0;i<3000&&!all.every(r=>done.get(r));i++)await sleep(200);
   for(const r of all){
    const d=done.get(r);
    check(d&&JSON.parse(d.body).done.result,'run failed '+r+' '+(d?.body||'').slice(0,200));
   }
   for(const r of all.slice(1))check(state.get(r)?.state==='started','follow state '+r);
   const span=db.prepare('SELECT min(seq) AS s, max(seq) AS e FROM events WHERE run=?');
   const spans=all.map((r,i)=>({i,r,...span.get(r)}));
   check(spans[0].e<spans[1].s&&spans[1].e<spans[2].s,'3-stage dependency order broken: '+JSON.stringify(spans));
   const ordered=[...spans].sort((a,b)=>a.s-b.s);
   for(let i=1;i<ordered.length;i++)check(ordered[i-1].e<ordered[i].s,'shared checkout writers overlapped: '+JSON.stringify(ordered));
   // All four worked in the folder of the main, not in the registered one.
   const own=fs.realpathSync.native(dir),folders=git('worktree','list','--porcelain').split('\n').filter(l=>l.startsWith('worktree '))
    .map(l=>fs.realpathSync.native(l.slice(9))).filter(f=>f!==own);
   check(folders.length===1&&!git('status','--porcelain'),'folders '+folders.length+' '+git('status','--porcelain'));
   const text=f=>fs.readFileSync(path.join(folders[0],f),'utf8').trim();
   check(text('step1.txt')==='s1','step1.txt');
   check(text('step2.txt')==='s1+s2','step2.txt');
   check(text('step3.txt')==='s1+s2+s3','step3.txt');
   check(text('indep.txt')==='w4','indep.txt');
   console.log('daemon finished 3-stage chain + unordered shared-checkout writer with zero overlap');
   db.close();db=null;
   const second=await phase('shared2');
   check(JSON.stringify(second.runs)===JSON.stringify(all),'worker run IDs changed after restore');
   db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
   for(const sid of [first.w1,first.w2,first.w3,first.w4]){
    const n=db.prepare('SELECT count(DISTINCT run) AS n FROM events WHERE session=?').get(sid).n;
    check(n===1,'duplicate run for session '+sid+': '+n);
   }
   const turns=db.prepare("SELECT count(*) AS n FROM commands WHERE kind='turn' AND device='follow'").get().n;
   check(turns===3,'follow turns '+turns);
   console.log('restored once without duplicate turns: shared 3-stage chain test passed');
   return
  }
  check(db.prepare('SELECT count(*) n FROM follows').get().n===1,'duplicate follow');
  check(db.prepare('SELECT count(*) n FROM finales').get().n===1,'missing or duplicate finale');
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
  let second;
  if(rejoin){
   for(let i=0;i<3000&&!['checking','merged','held'].includes(finale.get()?.state);i++)await sleep(200);
   check(finale.get()?.state==='checking','missed check turn');
   second=await phase('rejoin');
  }else for(let i=0;i<3000&&!['merged','held'].includes(finale.get()?.state);i++)await sleep(200);
  const f=finale.get();
  check(f?.state==='merged','finale '+(f?.state)+' '+(f?.result||'').slice(0,400));
  check(git('show','HEAD:w1.txt').trim()==='w1'&&git('show','HEAD:w2.txt').trim()==='w2','merged files before reopening');
  const checks=db.prepare("SELECT count(*) AS n FROM commands WHERE kind='turn' AND device='finale'").get().n;
  check(checks===1,'check turns '+checks);
  console.log(rejoin?'joined one live check and merged':'daemon checked and merged with no window');
  db.close();db=null;
  second??=await phase(2);
  check(second.w2run===first.w2run,'w2 run changed');
  db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{readOnly:true});
  const runs=db.prepare('SELECT count(DISTINCT run) AS n FROM events WHERE session=?').get(first.w2).n;
  const turns=db.prepare("SELECT count(*) AS n FROM commands WHERE kind='turn' AND device='follow'").get().n;
  check(runs===1&&turns===1,'w2 runs '+runs+' follow turns '+turns);
  check(git('show','HEAD:w1.txt').trim()==='w1'&&git('show','HEAD:w2.txt').trim()==='w2','merged files');
  console.log('restored once, resumed and merged: chain test passed')
 }finally{
  db?.close();
  await run.cleanup()
 }
})().catch(e=>{console.error(e.message);process.exitCode=1});
