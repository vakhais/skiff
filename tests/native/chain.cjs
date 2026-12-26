'use strict';
// node tests/native/build.cjs QUEUE, then node tests/native/chain.cjs
// One request over two repositories of another computer: a worker in the first
// and two in the second, of which one builds on the other. They share one
// worktree, the first changes the pre-commit hook of the user, and the host
// ends suddenly between them and while the hook waits for its answer. Then the
// same hook again, another one, and what the other computer sees of all files.
// The provider is a script: what it was asked is in `calls` of the host's
// profile. Every hook writes a line to a file of its own, outside Git.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {host,viewer,sleep}=require('./queue-roles.cjs'),{window,desk,until,only}=require('./flow.cjs');
const {fixture,opened}=require('./fixture.cjs');
const {randomInt}=require('node:crypto');

// In a file of the first repository, and never in a message (queue-smoke.js).
const secret='zq7xsealed',hookFile='.githooks/pre-commit';
const ask='워커에게 나눠서 맡겨 줘',report='첫 팀이 끝났습니다.';
const plan=(...tasks)=>JSON.stringify(tasks.map(([task,repo,...dependsOn])=>({task,repo,dependsOn})));

async function check([hostId,viewerId]){
 process.env.SKIFF_TEST_PEER_PORT=String(randomInt(47000,48000));
 const from=Date.now(),home=host({repos:2,profile:opened(hostId)}),options=process.env.SKIFF_QA_BACKGROUND?{background:true}:{};
 const away=viewer({profile:opened(viewerId,app=>process.send({app}))});
 const stage=phase=>process.send({phase});
 const step=(n,what)=>{stage('step '+n);console.log('Step '+n+' ('+Math.round((Date.now()-from)/1000)+' s): '+what)};
 // A prompt names its folder as the system writes it.
 const folder=c=>c.root.split(/[\\/]/).at(-1),at=c=>home.at('worktrees',folder(c));
 const lines=name=>home.has(name)?fs.readFileSync(home.at(name),'utf8').trim().split('\n').length:0;
 const hook=(log,tags='')=>'#!/bin/sh\n'+(tags&&'# '+tags+'\n')+"echo ran >>'"+home.at(log).replaceAll('\\','/')+"'\n";
 const put=(name,file,text,mode)=>{const at=home.at(name,file);fs.mkdirSync(path.dirname(at),{recursive:true});fs.writeFileSync(at,text);if(mode)fs.chmodSync(at,mode)};
 // What was asked, by the first word of its task.
 const asked=()=>home.calls().filter(c=>c.prompt),count=()=>asked().length;
 const kind=({prompt:p})=>p.startsWith('Decide whether')?'plan':p.startsWith('현재 레포의 담당 작업')?'check':p.includes('작업 결과를 한국어로 종합')?'summary':p.split(/\s/)[0];
 const kinds=(since=0)=>asked().slice(since).map(kind).sort();
 const of=name=>only(asked().filter(c=>kind(c)===name));
 const team=async id=>{const r=only(await home.read('SELECT state,plan,result FROM finales WHERE id=?',id));return {...r,plan:JSON.parse(r.plan),result:JSON.parse(r.result||'{}')}};
 const ended=(id,state)=>until(async()=>{const t=await team(id);if(['held','complete'].includes(t.state)&&t.state!==state)throw Error(t.state+' '+JSON.stringify([t.result.block,t.result.reason]));return t.state===state&&t},'the team is '+state,90);
 // Every file below a folder, as the panel of another computer lists it.
 const files=dir=>fs.readdirSync(dir,{recursive:true,withFileTypes:true}).filter(e=>!e.isDirectory()).map(e=>path.relative(dir,path.join(e.parentPath,e.name)).replaceAll('\\','/')).filter(f=>f.split('/')[0]!=='.git').sort();
 const changed=(name,base)=>home.git(name,'diff','--name-only',base,'HEAD').split('\n').sort();
 const own=(main,action,rest={})=>home.owner('apply',{action,session:main.id,project:home.target('app').root,...rest});
 // What the owner's window shows and sends for '바뀐 훅 실행 허용'.
 const question=async main=>{const a=(await own(main,'status')).applies[0],t=only(a.targets);assert.deepEqual([a.block,t.status,t.hooks,t.granted],['hooks','hooks',[hookFile],false]);return {id:a.id,scope:t.scope}};
 let failed;
 try{
  const first={'Decide whether to delegate':plan(['step-app',1],['step-hook',2],['step-next',2,2]),'SKIFF_PASS를 단독으로 쓰세요':'SKIFF_PASS','작업 결과를 한국어로 종합':report,
   'step-app':'[write:a.txt] 하나','step-hook':hook('changed.log','[half:note.txt] [write:'+hookFile+']'),'step-next':'[write:next.txt] 이어서 [until:next]'};
  stage('start host');await home.start({SKIFF_CRASH_AT:'follow'});home.say(first);
  // Both repositories have a hook of the user. The combined test wants what
  // each worker made.
  put('app','verify.cjs',`'use strict';
const fs=require('node:fs'),path=require('node:path'),repos=JSON.parse(process.env.SKIFF_REPOS);
fs.appendFileSync(path.resolve('..','..','test.log'),'ran\\n');
process.exitCode=[['app','a.txt'],['api','note.txt'],['api','next.txt']].every(([name,file])=>fs.existsSync(path.join(repos[name],file)))?0:1;
`);
  put('app','secret.txt',secret+'\n');
  for(const name of ['app','api']){
   put(name,hookFile,hook('own-'+name+'.log'),0o755);
   home.git(name,'config','core.hooksPath','.githooks');home.git(name,'add','.');home.git(name,'update-index','--chmod=+x',hookFile);home.git(name,'commit','-qm','hooks')
  }
  const before=home.repos(),registered={app:files(home.at('app')),api:files(home.at('api'))};
  assert.deepEqual(before.map(r=>r.status),['','']);
  stage('pair viewer');await away.start();await away.link(await home.invite());
  const main=await desk(away).open('app',ask);
  const row=await until(async()=>(await home.owner('remote',{op:'teams'})).teams[0],'planned');
  assert.equal((await home.owner('remote',{op:'teamDecide',id:row.id,allow:true,scope:row.ask})).state,'multi');

  // The host ends when the second of them is about to begin.
  await until(()=>home.has('checkpoint-follow'),'the one before it is done');await home.kill();
  const tree=at(of('step-hook')),trees=()=>home.repos()[1].trees;
  assert.deepEqual(kinds(),['plan','step-app','step-hook']);
  assert.equal(home.git('api','-C',tree,'status','--porcelain','-uall'),' M '+hookFile+'\n?? note.txt','what the first left there');
  const made=trees();assert.deepEqual([made.length,made.includes(folder(of('step-hook')))],[2,true],'one worktree and the one of the integration');
  stage('restart host between workers');await home.restart();
  await until(()=>asked().some(c=>kind(c)==='step-next')&&fs.existsSync(path.join(tree,'next.txt')),'the second one works');
  assert.deepEqual([kinds(),at(of('step-next')),trees()],[['plan','step-app','step-hook','step-next'],tree,made],'the same folder, nobody twice');
  assert.equal(fs.readFileSync(path.join(tree,'note.txt'),'utf8'),first['step-hook'],'and what the first one made is in it');
  step(1,'ended between both workers: one planner call, one worktree, the second goes on in it and the first is not repeated');

  // The conversations of the workers, as the owner's window publishes them.
  const {plan:{workers,lanes}}=await team(row.id),jobs=workers.map(({turn:t},i)=>{
   const lane=lanes.find(l=>l.git.project===t.workspace.project),{id:target,scope}=home.target(lane.name);
   return {id:t.session,target,scope,name:'워커 '+i,untitled:false,mode:4,branch:'skiff/'+(lane.trees[t.session]||t.session),context:null,provider:t.provider,model:null,prior:null,
    parent:main.id,folder:t.session,worktree:true,blocked:true,limited:false,plan:false,queuePending:false,status:'작업 중',time:Date.now(),position:i+1,worker:'W'+i}
  });
  assert.equal(jobs[2].branch,jobs[1].branch);await home.share(['app','api'],jobs);
  // Use the paired device's @ command before there is a worker commit.
  stage('paired worker references');
  for(const [i,file,task] of [[1,'note.txt','step-hook'],[2,'next.txt','step-next']]){
   const r=await desk(away).room(jobs[i].id);
   assert.ok(r,'the worker is shared');
   const cite=more=>away.ask({op:'cite',session:r.id,start:r.start,...more});
   const picked=await cite({action:'pick',kind:'file',source:{path:file}});
   assert.ok(picked.cite,picked.error);
   assert.equal((await cite({action:'open',cites:[picked.cite]})).text,first[task].replaceAll('\r\n','\n'));
  }
  const app=at(of('step-app')),branch=jobs[1].branch;let live;
  // The same rows for both, those of the folder and of no other one.
  const same=(seen,place,text)=>{
   const {W0,W1,W2}=seen,list=live??files(tree);
   assert.deepEqual([W1.place.split(' · ')[0],W1.files.sort(),W1.text],[place,list,text],'the first');
   assert.deepEqual(W2.files.sort(),list,'the second');assert.deepEqual([W2.place,W2.text],[W1.place,W1.text]);
   assert.ok(W0.files.includes('a.txt')&&!W0.files.includes('note.txt'),'the worker of the other repository');
   assert.ok(!list.some(f=>f==='secret.txt'||f==='a.txt')&&list.length===registered.api.length+2)
  };
  let calls;const quiet=label=>assert.deepEqual([lines('changed.log'),lines('own-api.log'),count()],[0,0,calls],label);
  await window(away,options,'flow-chain-team-catalog',{
   async live({seen}){
    // Both workers see their new text in this worktree before the commit.
    same(seen,'독립 작업',{[hookFile]:first['step-hook'],'note.txt':first['step-hook'],'next.txt':first['step-next']});
    assert.deepEqual(seen.W0.files.sort(),files(app));
    step(2,'the panel of both workers has the '+files(tree).length+' files of their worktree');
    live=files(tree);home.gate('next');
    const t=await ended(row.id,'held');calls=count();
    assert.deepEqual([t.result.block,t.result.phase,kinds()],['hooks','integrating',['check','plan','step-app','step-hook','step-next']]);
    assert.deepEqual([lines('own-app.log'),home.git('app','rev-parse','HEAD'),home.git('api','rev-parse','HEAD')],[1,...before.map(r=>r.head)],"the user's own hook asks nothing");
    quiet('while it is held');
    stage('restart host during approval');await home.restart();await sleep(1500);assert.equal((await team(row.id)).state,'held');quiet('after a restart')
   },
   async held(){
    quiet('the answer of the other computer');
    step(3,'held for the changed hook over another restart, which did not run. The other computer hears of one file and cannot answer');
    const {id,scope}=await question(main);
    assert.ok((await own(main,'accept',{id,scope:'0'}).catch(e=>({error:e.message}))).error?.includes('확인한 내용이 바뀌었습니다'));quiet('an answer to something else');
    // Pressed once, and it arrives twice.
    await Promise.allSettled([own(main,'accept',{id,scope}),own(main,'accept',{id,scope})]);
    const {result}=await ended(row.id,'complete');assert.equal(result.applied.length,2);
    const after=home.repos();
    assert.deepEqual([lines('changed.log'),lines('own-api.log'),lines('own-app.log'),lines('test.log')],[1,0,1,1],'one commit each');
    assert.deepEqual(['app','api'].map((name,i)=>home.git(name,'log','--no-merges','--format=%H',before[i].head+'..HEAD').split('\n').length),[1,1]);
    assert.deepEqual([changed('app',before[0].head),changed('api',before[1].head)],[['a.txt'],[hookFile,'next.txt','note.txt']]);
    assert.deepEqual(after.map(r=>[r.status,r.trees.filter(w=>made.includes(w)||w===path.basename(app))]),[['',[]],['',[]]],'the worktrees are gone');
    assert.deepEqual(kinds(),['check','check','plan','step-app','step-hook','step-next','summary']);
    assert.equal(new Set(asked().map(c=>c.run)).size,7);
    step(4,'answered here: the hook ran once, one worker commit in each repository, 7 provider calls and each once')
   },
   async kept({seen}){
    same(seen,'보존된 결과',{[hookFile]:first['step-hook'],'note.txt':first['step-hook'],'next.txt':first['step-next']});
    assert.deepEqual(live,home.git('api','ls-tree','-r','--name-only',branch).split('\n').sort());
    assert.deepEqual([fs.existsSync(tree),fs.existsSync(app),trees()],[false,false,[]],'looking brings no folder back');
    step(5,'the same files of what was kept, no folder came back')
   }
  });

  // Teams in the second repository alone: another content of the hook, and
  // then the one that was allowed before.
  stage('5 / reconnect viewer');
  await away.link();
  const next=async(name,text)=>{
   stage('5 / open '+name);
   home.say({...first,'Decide whether to delegate':plan([name,2],['step-last',2,1]),'step-last':'[write:last.txt] '+count(),[name]:text});
   const since=count(),{head}=home.repos()[1],room=await desk(away).open('app',ask);
   const {id}=await until(async()=>(await home.read("SELECT id FROM finales WHERE json_extract(plan,'$.origin.session')=?",room.id))[0],'planned');
   return {id,room,over:async()=>{
    await ended(id,'complete');
    assert.deepEqual([kinds(since),changed('api',head),home.git('api','log','--no-merges','--format=%H',head+'..HEAD').split('\n').length],[['check','plan','step-last',name,'summary'].sort(),[hookFile,'last.txt'],1])
   }}
  };
  const other=await next('step-other',hook('other.log','[write:'+hookFile+']'));
  stage('5 / wait for hook decision');await ended(other.id,'held');
  assert.deepEqual([lines('changed.log'),lines('other.log')],[1,0],'another content waits');
  stage('5 / approve changed hook');await own(other.room,'accept',await question(other.room));await other.over();
  assert.deepEqual([lines('changed.log'),lines('other.log')],[1,1]);
  const previous=await next('step-back',first['step-hook']);
  stage('5 / verify previously approved hook');await previous.over();
  assert.deepEqual([lines('changed.log'),lines('other.log')],[2,1],'the content that was allowed');
  step(6,'another content of the hook asked again, the first one did not');

  // The host stops sharing Git. What is in files stays there from then on.
  const [device]=Object.keys((await home.owner('remote',{op:'status'})).devices),reads=gitRead=>home.owner('remote',{op:'scope',device,excluded:[],gitRead});
  await window(away,options,'flow-chain-rights-catalog',{
   picked:async()=>{calls=count();await reads(false)},
   async blind({seen}){
    same(seen,'보존된 결과',undefined);assert.equal(seen.W1.place,'보존된 결과','no commit either');
    assert.deepEqual(asked().slice(calls).map(c=>c.prompt.split('\n').at(-1)),['비워 줘 [edit:secret.txt]'],'what was held asked nobody')
   }
  });
  await away.stopDaemon();
  assert.deepEqual(await away.holds(secret),[],'nothing of the file is stored');assert.ok((await away.holds('qx5known')).length,'the search sees what the window stores');
  step(7,'without the Git grant: names only, no text, reference or diff arrived or was stored');
  await reads(true);
  await window(away,options,'flow-chain-again-catalog');
  const sent=asked().at(-1).prompt.split('\n\n').find(p=>p.startsWith('Material the user attached'));
  assert.deepEqual([count()-calls,JSON.parse(sent.slice(sent.indexOf('[{'))).map(m=>[m.type,m.path])],[2,[['file','secret.txt']]],'the file went along once');
  assert.equal(home.text('app','secret.txt'),secret+'\n');
  step(8,'with the grant again: the change is shown, and the file goes along once it was picked again');
 }catch(e){failed=e}
 try{
  try{await away.stop()}finally{await home.stop()}
  assert.deepEqual([await home.left(),await away.left()],[[],[]],'nothing still runs')
 }catch(e){failed??=e}
 if(failed)throw failed;
 process.send({complete:true});
 console.log('Chain passed in '+Math.round((Date.now()-from)/1000)+' s')
}

// An abrupt exit of Node itself never reaches check().catch or its cleanup.
// Keep the two fixture handles outside that process. An exit, even 0, before
// the last assertion is a failure. Never repeat a possibly completed action.
async function watch(child,profiles){
 const start=Date.now(),windows=new Map();
 let phase='startup',complete=false;
 const exited=new Promise((resolve,reject)=>{
  child.once('error',reject);
  child.once('exit',(code,signal)=>resolve({code,signal}));
  child.on('message',m=>{
   if(m.phase)phase=m.phase;
   if(m.complete)complete=true;
   if(m.app){
    if(m.app.pid)windows.set(m.app.id,m.app.pid);
    else windows.delete(m.app.id)
   }
  })
 });
 child.send(profiles.map(x=>x.id));
 const {code,signal}=await exited;
 if(code!==0||signal||!complete||windows.size){
  let why='Chain runner pid '+child.pid+' at '+phase+' ('+(Date.now()-start)+' ms, code '+code+', signal '+signal+')';
  for(const p of profiles)if(windows.has(p.id)){
   const pid=windows.get(p.id);
   why+=', window pid '+pid;
   try{await p.stopWindow(pid)}catch(e){why+=': '+e.message}
  }
  throw Object.assign(Error(why),{exitCode:code||1})
 }
}
async function run(){
 const profiles=[];
 try{
  profiles.push(fixture());profiles.push(fixture());
  const child=require('node:child_process').fork(__filename,['--runner'],{windowsHide:true,stdio:['ignore','inherit','inherit','ipc']});
  await watch(child,profiles)
 }finally{
  for(const p of profiles)if(fs.existsSync(p.base))await p.cleanup().catch(e=>{console.error('Chain cleanup:',e.message);process.exitCode=1})
 }
}
module.exports={watch};
if(require.main===module){
 const fail=e=>{console.error(e);process.exitCode=e.exitCode||1};
 if(process.send&&process.argv[2]==='--runner')process.once('message',ids=>check(ids).catch(fail));
 else run().catch(fail)
}
