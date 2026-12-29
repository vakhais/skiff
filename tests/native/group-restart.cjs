'use strict';
// Run after building the smoke skiffd. A real command and two original Git
// checkouts. Only the model replies are scripted. No live account or window.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {randomUUID:uid}=require('node:crypto');
const {box,boot,clean}=require('./team-repair.cjs');
const {sleep}=require('./fixture.cjs');
const git=(cwd,...args)=>cp.execFileSync('git',args,{cwd,windowsHide:true,encoding:'utf8'}).trim();
const read=p=>fs.readFileSync(p,'utf8');
const command='node verify.cjs';
const verify=String.raw`
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dirs=JSON.parse(process.env.SKIFF_REPOS);
const log=path.resolve('..','..','attempts');
assert.deepEqual(Object.keys(dirs).sort(),['api','app']);
const stages=Object.values(dirs).map(p=>{
  assert.ok(fs.statSync(path.join(p,'.git')).isFile());
  return fs.readFileSync(path.join(p,'version.txt'),'utf8').includes('second')?'second':'first';
});
assert.equal(stages[0],stages[1]);
fs.appendFileSync(log,stages[0]+'\n');
if(stages[0]==='second'&&!fs.existsSync(log+'.started')){
  fs.writeFileSync(log+'.started',String(process.pid),{flag:'wx'});
  setTimeout(()=>process.exit(8),30000);
}
`;
async function check(){
 const x=box(),at=(...p)=>path.join(x.base,...p),fake=at('registry.fake');
 const names=['app','api'],repos=names.map(name=>at(name));
 let client,daemon,db;
 const start=async(point='')=>({client,daemon}=await boot(x,{SKIFF_REAL_PROVIDERS:'0',SKIFF_CRASH_AT:point}));
 const kill=async()=>{
  assert.equal(x.daemonPid(),daemon.pid);
  client.socket.close();client=null;
  const ended=new Promise(resolve=>daemon.once('exit',resolve));
  assert.ok(daemon.kill('SIGKILL'));await ended;
 };
 const cmd=(kind,args)=>client.cmd(kind,args);
 const step=async request=>(await cmd('git',{request})).value;
 const heads=()=>repos.map(repo=>git(repo,'rev-parse','HEAD'));
 const until=async(label,f)=>{
  const start=Date.now();
  while(Date.now()-start<90000){
   if(f())return;
   const problem=db.prepare("SELECT state,json_extract(result,'$.reason') AS reason FROM finales WHERE state NOT IN ('multi','complete','recovering')").get();
   if(problem)throw Error(label+' '+JSON.stringify(problem));
   await sleep(70);
  }
  throw Error('Timeout: '+label+' '+JSON.stringify(db.prepare('SELECT state,hold FROM requests').all()));
 };
 try{
  fs.mkdirSync(fake);
  const task=stage=>'[write:version.txt] '+stage;
  fs.writeFileSync(at('registry.fake','say.json'),JSON.stringify({
   'Decide whether to delegate':JSON.stringify([1,2].map(repo=>({repo,task:task('second')}))),
   '변경 결과만 검증':'EDIT_REPOS [1,2]\nORDER_NEXT\nSKIFF_PASS',
   '도구 없이 다음 JSON':'Complete'
  }));
  for(const [i,repo] of repos.entries()){
   fs.mkdirSync(repo);
   fs.writeFileSync(path.join(repo,'README'),names[i]+'\n');
   if(!i)fs.writeFileSync(path.join(repo,'verify.cjs'),verify);
   for(const args of [['init','-q','-b','main'],['config','user.name','Sample'],['config','user.email','test@example.invalid'],
    ['config','commit.gpgSign','false'],['config','core.autocrlf','false'],['config','core.hooksPath',at('none')],['add','.'],['commit','-qm','sample']])git(repo,...args);
  }
  x.register(repos);
  const registry=JSON.parse(read(at('registry.json'))),roots=Object.keys(registry.projects);
  for(const project of Object.values(registry.projects))project.apply='auto';
  fs.writeFileSync(at('registry.json'),JSON.stringify(registry));
  await start();
  db=new (require('node:sqlite').DatabaseSync)(at('host-test.db'),{readOnly:true,timeout:4500});
  const id=uid(),session=uid(),next=uid();
  const turn=(sid,project,prompt)=>({run:uid(),session:sid,provider:'codex',model:null,prior:null,prompt,
   workspace:project?{session:sid,project,agent:true,toolRole:'worker',tier:4,worktree:true,plan:false}:null});
  const workers=roots.map(project=>({turn:turn(uid(),project,task('first')+'[until:go]'),after:[]}));
  const lanes=[];
  for(const [i,project] of roots.entries()){
   const g={session,project,tier:4,workers:[workers[i].turn.session],requiresTest:true};
   const {id:batch}=await step({...g,action:'start'});
   lanes.push({name:names[i],batch,git:g,check:turn(batch,project,'')});
  }
  const req={...lanes[0].git,action:'authorizeTest',command,targets:lanes.map(l=>({id:l.batch,project:l.git.project}))};
  const ask=await step(req);
  assert.deepEqual(ask.scope.approval.targets,roots);
  assert.equal(await step({...req,allowOnce:ask.scope}),null);
  await cmd('multi',{id,plan:{goal:'Write first versions.',lanes,workers,command,summary:turn(uid(),null,'')}});
  await cmd('queue',{action:'submit',id:next,session,held:true,request:{text:'Write second versions in @app and @api.',
   window:true,turn:{provider:'codex',session,workspace:{agent:true,session,project:roots[0],tier:4}}}});
  fs.writeFileSync(path.join(fake,'go'),'');
  const status=run=>db.prepare('SELECT state,result FROM finales WHERE id=?').get(run);
  await until('first merge',()=>status(id)?.state==='complete');
  const first=heads();
  await cmd('queue',{action:'hold',session,on:false,ok:true});
  await until('running integration',()=>fs.existsSync(at('attempts.started'))&&read(at('attempts.started')).length>0);
  assert.equal(JSON.parse(status(next).result).phase,'crosscheck');
  assert.deepEqual(heads(),first);
  await kill();
  console.log('Interrupted follow-up while the integration command was running');
  await start('advance');
  await until('first advance',()=>fs.existsSync(at('checkpoint-advance'))&&Number(read(at('checkpoint-advance')))===daemon.pid);
  const partial=heads();
  assert.notEqual(partial[0],first[0]);assert.equal(partial[1],first[1]);
  assert.deepEqual(read(at('attempts')).trim().split('\n'),['first','second','second']);
  await kill();
  console.log('Interrupted after first follow-up fast-forward');
  await start();
  await until('recovered',()=>status(next)?.state==='complete');
  const out=JSON.parse(status(next).result);
  assert.equal(out.test.code,0);assert.equal(out.test.status,'passed');
  assert.equal(out.recoveries,2);assert.equal(out.applied.length,2);
  assert.ok(!out.summaryError&&out.summary);
  const calls=read(path.join(fake,'calls')).trim().split('\n').map(JSON.parse);
  const summaries=calls.filter(c=>c.prompt?.startsWith('도구 없이 다음 JSON'));
  assert.equal(summaries.length,2);
  for(const call of summaries){
   const verdict=JSON.parse(call.prompt.split('\n').at(-1));
   assert.equal(verdict.integrationPassed,true);
   assert.equal(verdict.code,0);
   assert.deepEqual(verdict.merged,names);
  }
  assert.deepEqual(read(at('attempts')).trim().split('\n'),['first','second','second']);
  assert.equal(heads()[0],partial[0]);
  const rows=db.prepare('SELECT id,state,proof FROM applies ORDER BY rowid').all();
  assert.deepEqual(rows.map(r=>[r.id,r.state]),[[id,'applied'],[next,'applied']]);
  for(const [i,repo] of repos.entries()){
   const head=git(repo,'rev-parse','HEAD');
   assert.equal(git(repo,'rev-parse','HEAD^'),first[i]);
   assert.equal(head,JSON.parse(rows[1].proof).lanes[i].commit);
   assert.equal(git(repo,'reflog','show','--format=%H','main').split('\n').filter(h=>h===head).length,1);
   assert.equal(git(repo,'status','--porcelain'),'');
   assert.match(read(path.join(repo,'version.txt')),/second/);
  }
  console.log('Recovered two repositories, retried only the incomplete check, applied each head once');
 }finally{db?.close();await clean(x,client)}
}
check().catch(e=>{console.error(e);process.exitCode=1});
