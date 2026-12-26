'use strict';
// Opt in with real subscriptions: node tests/native/build.cjs SESSION_RESUME
// then node tests/native/session-resume.cjs [codex|claude|antigravity ...].
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {fixture}=require('./fixture.cjs');
process.env.SKIFF_REAL_PROVIDERS='1';
const supported=['codex','claude','antigravity'];

// Independent of the renderer: count actual turn commands, completed runs,
// and distinct provider threads without logging prompts or identifiers.
function verifyJournal(base,provider,expected){
 const db=new DatabaseSync(path.join(base,'host-test.db'),{readOnly:true});
 try{
  const count=sql=>db.prepare(sql).get().n;
  const totals={
   commands:count("SELECT count(*) n FROM commands WHERE kind='turn'"),
   prompts:db.prepare("SELECT count(*) n FROM events WHERE json_extract(body,'$.provider')=? AND json_type(body,'$.prompt')='text'").get(provider).n,
   finished:count("SELECT count(DISTINCT run) n FROM events WHERE json_type(body,'$.done')='object'"),
   active:count('SELECT count(*) n FROM active_turns'),
   approvals:count('SELECT count(*) n FROM approvals'),
   threads:count("SELECT count(DISTINCT json_extract(body,'$.thread')) n FROM events")
  };
  console.log('journal',provider,JSON.stringify(totals));
  assert.deepEqual(totals,{commands:expected,prompts:expected,finished:expected,active:0,approvals:0,threads:expected===5?2:1});
  const groups=db.prepare("SELECT count(DISTINCT run) n FROM events WHERE json_type(body,'$.prompt')='text' GROUP BY session ORDER BY n").all();
  assert.deepEqual(groups.map(r=>r.n),expected===5?[1,4]:[expected])
 }finally{db.close()}
}

async function exercise(provider){
 const run=fixture(),dir=path.join(run.base,'continuity');
 const extra={SKIFF_TEST_BACKGROUND:'1',WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling'};
 try{
  fs.mkdirSync(dir);
  const git=(...args)=>cp.execFileSync('git',['-C',dir,...args],{windowsHide:true,encoding:'utf8'});
  git('init','-q','-b','main');
  git('-c','user.name=Skiff','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','--allow-empty','-qm','Empty fixture');
  run.register([dir]);
  const launches=new Set();
  const phase=async(stage,events,expected)=>{
   console.log('starting',process.platform,provider,stage);
   const result=await run.phase(provider+'/'+stage,{extra,timeout:360000,expectWindowClose:true,onApp:app=>launches.add(app.pid)});
   assert.deepEqual(result.map(r=>r.stage),[...events,'close-requested']);
   if(stage==='start')assert.equal(result.find(r=>r.stage==='reopened').retry,true,'Expected a rejected submission followed by one retry');
   assert.equal(result.at(-1).viewClosed,stage==='app');
   verifyJournal(run.base,provider,expected);
   assert.equal(git('status','--porcelain','--ignored').trim().length,0,'Unexpected file change in empty checkout')
  };
  await phase('start',['seed','reopened'],2);
  const daemon=run.daemonPid();assert.ok(daemon,'Test daemon must outlive the first app');
  await phase('app',['app-restarted'],3);
  assert.equal(run.daemonPid(),daemon,'Daemon restarted during app-only test');
  await run.stopDaemon();
  assert.ok(!run.daemonPid(),'Test daemon still alive');
  await phase('cold',['daemon-restarted','new-chat'],5);
  const next=run.daemonPid();assert.ok(next&&next!==daemon,'Expected a fresh test daemon');
  assert.equal(launches.size,3);
  console.log('passed',process.platform,provider,'3 app launches, 2 daemon processes, 4 linked turns + 1 independent chat')
 }finally{
  await run.cleanup();
  assert.ok(!fs.existsSync(run.base),'Fixture was not removed')
 }
}

(async()=>{
 const selected=process.argv.length>2?process.argv.slice(2):supported;
 assert.ok(new Set(selected).size===selected.length&&selected.every(p=>supported.includes(p)),'Invalid provider selection');
 for(const provider of selected){
  try{await exercise(provider)}catch(e){
   console.error('failed',process.platform,provider,e.message);process.exitCode=1
  }
 }
})().catch(e=>{console.error(e.message);process.exitCode=1});
