'use strict';
// Used by team-repair-peer.cjs windows --first [--live]. Unlike --together,
// there is no canned plan or worker response. Both ends run the CREW profile.
const {fixture}=require('./fixture.cjs'),{boot,clean,proof}=require('./team-repair.cjs');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const git=(cwd,...args)=>cp.execFileSync('git',args,{cwd,windowsHide:true,encoding:'utf8',stdio:'pipe'}).trimEnd();
const files={app:{'title.txt':'Comments','empty.txt':'Empty','send.txt':'Post'},api:{'limit.txt':'500','kind.txt':'comment'}};
const expected={'title.txt':'claude','empty.txt':'codex','send.txt':'antigravity','limit.txt':'antigravity','kind.txt':'claude'};
function setup(x){
 const repos=Object.keys(files).map(name=>{
  const dir=path.join(x.base,name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'README.md'),'# '+name+'\n');
  if(name==='app')fs.writeFileSync(path.join(dir,'verify.cjs'),[
   "const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');",
   'const dirs=JSON.parse(process.env.SKIFF_REPOS),files='+JSON.stringify(files)+';',
   'for(const [repo,list] of Object.entries(files))for(const [file,value] of Object.entries(list))',
   " assert.equal(fs.readFileSync(path.join(dirs[repo],file),'utf8').trim(),value,file);",
   "console.log('All five comment resources passed');\n"
  ].join('\n'));
  for(const args of [['init','-q','-b','main'],['config','user.name','Sample'],['config','user.email','test@example.invalid'],
   ['config','commit.gpgSign','false'],['config','core.autocrlf','false'],['config','core.hooksPath',path.join(x.base,'none')],
   ['add','.'],['commit','-qm','sample']])git(dir,...args);
  return {dir,name,head:git(dir,'rev-parse','HEAD')}
 });
 x.register(repos.map(r=>r.dir));
 const config=path.join(x.base,'registry.json'),registry=JSON.parse(fs.readFileSync(config,'utf8'));
 for(const p of Object.values(registry.projects))p.apply='auto';
 fs.writeFileSync(config,JSON.stringify(registry));
 return repos
}
function verify(x,repos,session){
 const file=path.join(x.base,'host-test.db'),db=new (require('node:sqlite').DatabaseSync)(file,{readOnly:true,timeout:5000});
 try{
  const rows=db.prepare("SELECT state,plan,result FROM finales WHERE json_type(plan,'$.lanes')='array'").all();
  assert.equal(rows.length,1,'one durable multi-repository team');
  const [{state}]=rows,plan=JSON.parse(rows[0].plan),result=JSON.parse(rows[0].result);
  const journal=proof(file,plan.workers,plan.lanes,plan.summary);
  console.log('RESULT',JSON.stringify({state,journal,starts:result.started?.length,applied:result.applied?.length,
   tests:result.testRuns,exit:result.test?.code,repairs:result.repairs?.length||0,summary:!!result.summary&&!result.summaryError}));
  assert.equal(state,'complete');assert.equal(plan.lanes.length,2);
  assert.equal(result.applied.length,2);assert.equal(result.test.code,0);assert.ok(result.summary&&!result.summaryError);
  assert.deepEqual(journal.workers,[1,1,1,1,1]);assert.equal(journal.summary,1);
  assert.equal(new Set(result.started).size,5);
  const assignments={};
  for(const {turn} of plan.workers){
   const lane=plan.lanes.find(l=>l.git.project===turn.workspace.project);
   assert.equal(lane.git.session,session);assert.equal(turn.workspace.worktree,true);
   assert.ok(result.started.includes(turn.run));assert.ok(lane.git.workers.includes(turn.session));
   const names=Object.keys(files[lane.name]).filter(f=>turn.prompt.includes(f));
   assert.equal(names.length,1,'one assignment on the right repository');
   assignments[names[0]]=result.agents?.[turn.run]?.provider||turn.provider;
  }
  assert.deepEqual(assignments,expected);
  for(const {dir,name,head} of repos){
   assert.equal(git(dir,'branch','--show-current'),'main');
   git(dir,'merge-base','--is-ancestor',head,'HEAD');
   const changed=git(dir,'diff','--name-only',head,'HEAD').split('\n');
   assert.deepEqual(changed.sort(),Object.keys(files[name]).sort());
   for(const f of changed)assert.equal(git(dir,'show','HEAD:'+f).trim(),files[name][f]);
   assert.equal(git(dir,'status','--porcelain'),'');
   assert.equal(git(dir,'worktree','list','--porcelain').split('\n').filter(s=>s.startsWith('worktree ')).length,1);
   console.log('RESULT',name,changed.length,'files on main, clean, no extra worktrees')
  }
 }finally{db.close()}
}
module.exports=async function first(role,send,poll,live){
 const owner=role==='host',x=fixture(),extra={SKIFF_TEST_BACKGROUND:'1',SKIFF_REAL_PROVIDERS:owner&&live?'1':'0'};
 let client,app,run,repos,session,checked=false;
 try{
  repos=owner?setup(x):x.register([]);
  ({client}=await boot(x,extra));
  const remote=args=>client.cmd('remote',args);
  const opts={extra,timeout:live?960000:90000,onApp:p=>app=p};
  if(!owner){
   const {token}=await poll();
   await remote({op:'join',token,name:'Sample',device:'Viewer'});
   run=x.phase(live?'first-watch':'first-connect',{...opts,progress:c=>{if(c.opened||c.stage==='seen'||c.final)send(c)}});
   const closed=poll().then(()=>false,()=>false);
   const checks=await Promise.race([run,closed]);
   assert.ok(checks,'owner ended before viewer');
   send({closed:true});
   return
  }
  const ready=Promise.withResolvers(),final=Promise.withResolvers();
  run=x.phase(live?'first-live':'first-open',{...opts,progress:c=>{
   if(c.ready)ready.resolve(c.ready);
   if(c.final)final.resolve(c.final)
  }});
  const ended=run.then(()=>{throw Error('owner closed before peer')});
  session=await Promise.race([ready.promise,ended]);
  const {token}=await remote({op:'invite'});
  send({token});
  const next=()=>Promise.race([poll(),ended]);
  assert.equal((await next()).opened,session);
  console.log('RESULT same empty session open on both computers');
  await remote({op:'alias',name:'Ready'});
  if(live){
   assert.equal((await next()).stage,'seen');
   console.log('RESULT original prompt once on both computers');
   await remote({op:'alias',name:'Seen'});
   const [a,b]=await Promise.all([Promise.race([final.promise,ended]),next()]);
   checked=true;verify(x,repos,session);
   assert.deepEqual(b.final,a);
   assert.equal(a.replies,2);
   console.log('RESULT same team, matching visible plan and final answer, provider marks',a.members.join(', '));
   await remote({op:'alias',name:'Compared'})
  }
  assert.ok((await poll()).closed);
  await run
 }finally{
  if(app?.pid&&app.exitCode===null&&app.signalCode===null)await x.stopWindow(app.pid);
  await run?.catch(()=>{});
  if(owner&&live&&session&&!checked){
   try{verify(x,repos,session)}catch(e){console.error('Incomplete fixture:',e.message.slice(0,180))}
  }
  await clean(x,client);
  console.log('RESULT no fixture processes')
 }
};
