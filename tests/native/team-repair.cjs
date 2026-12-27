'use strict';
// cargo build --manifest-path src-tauri/Cargo.toml --features smoke --bin skiffd
// node tests/native/team-repair.cjs [review|comment|suite|resume|resume-legacy|resume-ui|hold|stop|limit|skip|denied|policy|wrong|unverified|ui|restart|stopcheck]
// No window, real Git repositories, real integration command. The default
// provider is scripted. Only --live uses subscriptions in the sample.
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs'),{wake,left}=require('./queue-roles.cjs');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {randomUUID:uid}=require('node:crypto');
const git=(cwd,...args)=>cp.execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:'pipe'}).trimEnd();
const read=file=>fs.readFileSync(file,'utf8');
const verify=String.raw`const fs=require('node:fs'),path=require('node:path');
const dirs=JSON.parse(process.env.SKIFF_REPOS),actual=require(path.join(dirs.api,'value.js'));
const ok=actual===42&&fs.existsSync(path.join(dirs.app,'badge.js'));
fs.appendFileSync(path.resolve(process.cwd(),'..','..','tests.log'),actual+'\n');
// A nested node:test suite passed before the cross-repository assertion.
console.log('ℹ fail 0\nℹ cancelled 0');
if(!ok){console.error('AssertionError in api/value.js: expected module.exports = 42; actual module.exports = '+actual+';');process.exitCode=1}
`;
const proposal=(from,to)=>'SKIFF_REPAIR '+JSON.stringify({path:'value.js',before:'module.exports = '+from+';',after:'module.exports = '+to+';'});
// Reproduce a successful create followed by an unavailable refresh without
// touching a running server, real accounts or the operator's Lab database.
const candidate='module.exports = async function submit(api, text) {\n  const saved = await api.create(text);\n  return await api.list();\n};';
const commentSpec=`const assert=require('node:assert/strict');
const submit=require('./comment.js');
async function check(){
 const saved={id:1,text:'hello'}, other={id:2,text:'other'};
 let calls=0,reads=0;
 const api={create:async text=>{calls++;assert.equal(text,saved.text);return saved},
   list:async()=>{reads++;if(reads===1)throw Error('503: list failed after successful create');return [saved,other]}};
 assert.deepEqual(await submit(api,'hello'),[saved]);
 assert.equal(calls,1);assert.equal(reads,1);
 assert.deepEqual(await submit(api,'hello'),[saved,other]);
 assert.equal(calls,2);assert.equal(reads,2);
 await assert.rejects(submit({...api,create:async()=>{throw Error('create failed')}},'rejected'),/create failed/);
 assert.equal(reads,2);
}
check().then(()=>console.log('comment checks passed')).catch(e=>{console.error(e);process.exitCode=1});
`;
function replies(mode) {
 return {
  '"failedIntegration":':mode==='unverified'?'SKIFF_PASS':proposal(41,42),
  '이전 검증에서 확인된':mode==='limit'?proposal(42,43):mode==='hold'?'새 판정\nHOLD':
    ['restart','stopcheck'].includes(mode)?'[until:recheck]\nSKIFF_PASS':'SKIFF_PASS',
  '통합 테스트 미통과 원인':mode==='wrong'?'HOLD\nSKIFF_REVIEW 2':'SKIFF_REVIEW 2',
  '현재 레포의 담당 작업과 변경 결과만 검증하세요.  아래 JSON': 'SKIFF_PASS',
  '통합 결과를 검증하세요.  사용자':mode==='comment'?'SKIFF_REPAIR '+JSON.stringify({path:'comment.js',
    before:'return await api.list();',after:'try { return await api.list(); } catch { return [saved]; }'}):proposal(41,42),
  '도구 없이 다음 JSON 데이터를 참고해 작업 결과':'수정 후 완료',
 };
}
function box(){
 return fixture({daemonOnlyFrom:path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug')})
}
async function boot(x,env={}){
 const daemon=wake(x,env);
 const client=await connect(x.base,daemon.pid,{daemon,reasons:true});
 return {daemon,client}
}
async function clean(x,client){
 client?.socket.close();
 await x.cleanup();
 assert.deepEqual(await left(x.id),[],'leftover processes')
}
function proof(file,workers,lanes,summary){
 const db=new (require('node:sqlite').DatabaseSync)(file,{readOnly:true,timeout:5000});
 try{
  const finished=db.prepare("SELECT count(DISTINCT run) AS n FROM events WHERE session=? AND json_type(body,'$.done.result')='object'");
  const count=s=>finished.get(s).n;
  return {workers:workers.map(w=>count(w.turn.session)),checks:lanes.map(l=>count(l.batch)),summary:count(summary.session)}
 }finally{db.close()}
}
async function run(mode='suite',{live=false,peer=null}={}){
 const legacy=mode==='resume-legacy',resume=legacy||mode==='resume'||mode==='resume-ui';
 if(legacy&&peer)throw Error('Only restart an isolated local fixture');
 if(resume&&live)throw Error('Use only the scripted fixture for a held integration');
 const ui=mode==='ui'||mode==='resume-ui';
 if(ui&&live)throw Error('The hidden window test uses only its own scripted provider');
 const interrupt=['restart','stopcheck'].includes(mode);
 if(interrupt&&(live||peer))throw Error('Interrupt only an isolated scripted recheck');
 const x=ui&&peer?fixture():box(),at=(...p)=>path.join(x.base,...p),many=resume||ui||interrupt||['suite','skip','stop','denied','policy','wrong','unverified'].includes(mode);
 const names=many?['app','api']:['api'],dirs=names.map(n=>at(n));
 let client,daemon;
 try{
  const fake=at('registry.fake');
  if(!live){
   fs.mkdirSync(fake);
   fs.writeFileSync(path.join(fake,'say.json'),JSON.stringify(replies(mode)));
  }
  for(const [i,dir] of dirs.entries()){
   fs.mkdirSync(dir);
   fs.writeFileSync(path.join(dir,'readme.md'),names[i]+'\n');
   if(mode==='comment')fs.writeFileSync(path.join(dir,'comment.test.cjs'),commentSpec);
   if(many&&i===0)fs.writeFileSync(path.join(dir,'verify.cjs'),(ui?verify.replace("require(path.join(dirs.api,'value.js'))",
     "Number(fs.readFileSync(path.join(dirs.api,'value.js'),'utf8').match(/exports = (\\d+);/)[1])"):verify)+(mode==='skip'?"console.log('SKIFF_CHECK_SKIPPED: dependency')\n":resume?
     "if(fs.readFileSync(path.resolve(process.cwd(),'..','..','tests.log'),'utf8').trim()==='41')console.log('SKIFF_CHECK_SKIPPED: dependency')\n":''));
   for(const args of [['init','-q','-b','main'],['config','user.name','Sample'],['config','user.email','test@example.invalid'],
    ['config','commit.gpgSign','false'],['config','core.autocrlf','false'],['config','core.hooksPath',at('none')],['add','.'],['commit','-qm','sample']])git(dir,...args);
  }
  const heads=()=>dirs.map(dir=>git(dir,'rev-parse','HEAD')),before=heads();
  x.register(dirs);
  const registry=JSON.parse(read(at('registry.json'))),roots=Object.keys(registry.projects);
  for(const project of Object.values(registry.projects))project.apply='auto';
  fs.writeFileSync(at('registry.json'),JSON.stringify(registry));
  if(ui){
   const rows=['badge','value'].map((name,i)=>({task:'// [write:'+name+'.js]'+(peer?'[until:go'+i+']':'')+'\nmodule.exports = '+(i?41:1)+';',repo:i+1,isolated:true,dependsOn:[]}));
   fs.writeFileSync(path.join(fake,'say.json'),JSON.stringify({...replies(mode),'Decide whether to delegate':JSON.stringify(rows).replace(/\[(until|write)/g,String.raw`\u005b$1`)}));
   if(peer){
    ({client,daemon}=await boot(x));
    await closeOwner(x,client,peer,fake);
    assert.deepEqual(read(at('tests.log')).trim().split('\n'),['41','42']);
    heads().forEach((head,i)=>assert.notEqual(head,before[i]));
    return
   }
   const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('SKIFF_')));
   Object.assign(env,{SKIFF_RESTART_TEST:x.id,SKIFF_CREW_TEST:'1',SKIFF_TEST_PHASE:resume?'repair-resume':'repair-ui',SKIFF_TEST_BACKGROUND:'1',WEBVIEW2_USER_DATA_FOLDER:at('webview')});
   // Build and run the actual native WebView with an isolated registry and
   // embedded host. This variant must not drive visible application windows.
   const launch=(exe,args,vars)=>cp.execFileSync(exe,args,{cwd:path.resolve(__dirname,'../..'),env:vars,stdio:'inherit',windowsHide:true});
   try{launch('pwsh',['-NoProfile','-File','./desktop.ps1','-Test'],env)}
   finally{launch(process.execPath,['prototype/bundle.cjs'],process.env)}
   assert.deepEqual(read(at('tests.log')).trim().split('\n'),resume?['41','41','42']:['41','42']);
   heads().forEach((head,i)=>assert.notEqual(head,before[i]));
   assert.match(read(at('api','value.js')),/module.exports = 42;/);
   return
  }
  ({client,daemon}=await boot(x,{SKIFF_REAL_PROVIDERS:live?'1':'0'}));
  const cmd=(kind,args)=>client.cmd(kind,args),step=async request=>(await cmd('git',{request})).value;
  const id=uid(),crew=uid(),session=uid(),scope='p:'+uid(),command='node verify.cjs';
  if(mode==='policy'){
   const {rules}=await cmd('apply',{action:'setPolicy',project:roots[1],branch:'main',policy:'approval',version:0});
   assert.ok(rules.some(r=>r.branch==='main'&&r.policy==='approval'))
  }
  const turn=(sid,project,prompt,provider='codex')=>({run:uid(),session:sid,provider,model:null,prior:null,prompt,
   workspace:project?{session:sid,project,agent:true,toolRole:'worker',tier:4,worktree:true,plan:false,startupRetries:0}:null});
  const jobs=many?['badge','value','header','label','footer']:[mode==='comment'?'comment':'value'];
  const workers=jobs.map((name,i)=>{
   const project=roots[name==='value'||name==='label'?roots.length-1:0],value=name==='value'?41:1;
   const file=name+'.js',body=mode==='comment'?candidate:'module.exports = '+value+';';
   const task=live?(mode==='comment'?'Save the following initial candidate as comment.js verbatim. Leave verification and any necessary corrections to the main agent. No other files or Git operations.\n'+body:
     'Create only '+file+' as a one line CommonJS module. Use this baseline candidate: '+body+' The registered integration contract is authoritative and supersedes this baseline if its assertion fails. No Git operations. Reply briefly.'):
    '// [write:'+file+']'+(name==='value'&&peer?'[until:next]':'')+'\n'+body+'\n';
   return {turn:turn(uid(),project,task,['claude','antigravity','codex','claude','antigravity'][i]),after:[]}
  });
  if(many)workers[2].after=[workers[0].turn.run];
  const lanes=[];
  for(const [i,project] of roots.entries()){
   const members=workers.filter(w=>w.turn.workspace.project===project).map(w=>w.turn.session);
   const g={session,project,tier:4,workers:members,requiresTest:many};
   const {id:batch}=await step({...g,action:'start'});
   lanes.push({name:names[i],batch,git:g,check:turn(batch,project,'')});
  }
  const plan={goal:'Keep the modules consistent with the integration contract.',lanes,workers,command,summary:turn(uid(),null,'')};
  if(mode==='comment')plan.goal='댓글 저장 후 목록을 새로고침하고, 조회만 실패하면 저장된 한 건을 배열로 반환하세요. 중복 저장 금지. 저장 자체가 실패하면 오류를 전달하세요. node comment.test.cjs 로 검사하세요.';
  if(many){
   const request={...lanes[0].git,action:'authorizeTest',command,targets:lanes.map(l=>({id:l.batch,project:l.git.project}))};
   const ask=await step(request);
   if(ask&&mode!=='denied'){
    assert.equal(ask.scope.approval.command,command);
    assert.deepEqual(ask.scope.approval.targets,roots);
    assert.equal(await step({...request,allowOnce:ask.scope}),null);
   }
  }
  const local=async()=>client=await connect(x.base,daemon.pid,{reasons:true,daemon});
  if(peer){
   const targets=roots.map((root,i)=>({id:uid(),scope,group:'Fixture',root,name:names[i],repoOrder:i,repoCount:roots.length,
    choices:['codex','claude','antigravity'].map(provider=>({provider,model:null}))}));
   const items=[{id:session,name:'Sample',scope,target:targets[0].id,blocked:true,provider:'codex',crewId:crew,crewPhase:'working',finaleId:id},
    ...workers.map(({turn:t},i)=>({id:t.session,parent:session,name:'Worker '+i,provider:t.provider,scope,target:targets[roots.indexOf(t.workspace.project)].id,
     crewId:crew,worker:'W'+(i+1),status:'순서 대기',blocked:true,worktree:true}))];
   if(resume){
    // A stopped checkout and an unrelated empty conversation precede
    // the live team for the very same shared target.
    const old=uid();
    items.unshift({id:old,name:'Previous',scope,target:targets[0].id,provider:'codex',position:0},
     {id:uid(),name:'Stopped',scope,target:targets[1].id,provider:'codex',position:1,parent:old,worktree:true,crewId:uid(),status:'중단'},
     {id:uid(),name:'Empty',scope,target:targets[1].id,provider:'codex',position:2});
   }
   const history=[{id:session,turns:[{run:'message-0',prompt:plan.goal},{run:'message-1',text:'작업을 나눠 진행할게요.',crewId:crew}]}];
   await cmd('remote',{op:'catalog',version:2,enable:true,items,targets,history});
   const {token}=await cmd('remote',{op:'invite'});
   await peer.link(token,session);
  }
  if(many)await cmd('multi',{id,plan});
  else{
   const t=workers[0].turn;
   await cmd('turn',{...t,internal:true});
   await cmd('finale',{id,...lanes[0],goal:plan.goal,tasks:[t.prompt],after:[t.run]});
  }
  const kind=many?'multi':'finale';
  const start=Date.now(),timeout=live?600000:150000;
  let last='',snap,phases=[],interrupted,retry;
  if(peer){
   client.socket.close();client=null;
   let gate=false;
   while(Date.now()-start<timeout){
    const view=await peer.poll();
    if(view){
     const mark=view.phase+'/'+view.done;
     if(phases.at(-1)!==mark){phases.push(mark);console.log('peer',mark)}
     if(view.done>0&&!gate){gate=true;if(!live)fs.writeFileSync(path.join(fake,'next'),'')}
     if(['done','interrupted'].includes(view.phase))break;
    }
    await sleep(100)
   }
   await local()
  }
  while(Date.now()-start<timeout){
   snap=await cmd(kind,{id});
   const r=snap.result,phase=r?.phase||snap.state;
   if(phase!==last){last=phase;console.log(mode,phase);if(mode==='stop'&&phase==='working')await cmd(kind,{id,stop:true})}
   if(interrupt&&!interrupted&&phase==='checking'&&r?.repairs?.length===1){
    const current=r.attempts[lanes[1].check.run];
    if(current&&read(path.join(fake,'calls')).includes(current)){
     interrupted=current;
     assert.deepEqual(heads(),before);
     assert.equal(read(at('tests.log')).trim(),'41');
     if(mode==='stopcheck')await cmd(kind,{id,stop:true});
     else{
      // Only the child spawned by this fixture. The edit is durable, but
      // the post-edit verdict and the second test do not exist yet.
      client.socket.close();client=null;
      const ended=new Promise(ok=>daemon.once('exit',ok));
      assert.ok(daemon.kill('SIGKILL'));await ended;
      fs.writeFileSync(path.join(fake,'recheck'),'');
      ({client,daemon}=await boot(x,{SKIFF_REAL_PROVIDERS:'0'}));
     }
    }
   }
   if(resume&&snap.state==='held'&&!retry){
    assert.deepEqual(heads(),before);
    assert.equal(snap.result.test.skipped,true);
    if(legacy){
     // Shape written before per-review commit ids were introduced. Change
     // only this fixture's held row with its daemon stopped.
     client.socket.close();client=null;
     await x.stopDaemon();
     const db=new (require('node:sqlite').DatabaseSync)(at('host-test.db'));
     try{
      const out=structuredClone(snap.result);
      assert.equal(out.checks.length,2);
      for(const c of out.checks)delete c.tip;
      assert.equal(db.prepare("UPDATE finales SET result=? WHERE id=? AND state='held'").run(JSON.stringify(out),id).changes,1)
     }finally{db.close()}
     ({client,daemon}=await boot(x,{SKIFF_REAL_PROVIDERS:'0'}));
    }
    const args={token:uid(),lanes:lanes.map(({batch,git})=>({batch,git})),command,
     jobs:workers.map(({turn:t})=>({uid:t.session,run:t.run,completed:t.run}))};
    for(const change of [a=>a.command+=' changed',a=>a.lanes.reverse(),a=>a.lanes[0].git.tier=5,
     a=>a.lanes[0].git.session=uid(),a=>a.lanes[1].batch=uid(),a=>a.jobs[0].completed=uid(),a=>a.previous=uid()]){
     const bad=structuredClone(args);change(bad);
     await assert.rejects(cmd('multi',{id,resume:bad}));
    }
    assert.equal((await cmd('multi',{id})).state,'held');
    // A window releases the batches when it leaves a held team.
    if(!legacy)for(const l of lanes)await step({...l.git,id:l.batch,action:'release'});
    for(const l of lanes)await step({...l.git,id:l.batch,action:'resume'});
    retry={id,resume:args};
    const accepted=await Promise.all([cmd('multi',retry),cmd('multi',retry)]);
    for(const ack of accepted)assert.equal(ack.result.resumed,args.token);
    await assert.rejects(cmd('multi',{id,resume:{...args,token:uid()}}));
    if(peer){
     for(;;){
      const view=await peer.poll(),mark=view.phase+'/'+view.done;
      phases.push(mark);console.log('peer',mark);
      if(view.phase==='verified')break;
      assert.notEqual(view.phase,'interrupted','the peer must leave the original hold');
     }
     assert.ok(phases.includes('interrupted/5')&&phases.includes('repairing/5'));
     assert.ok(phases.filter(x=>x==='done/5').length===1)
    }
    continue
   }
   if(['complete','held','merged'].includes(snap.state))break;
   await sleep(200)
  }
  const tests=fs.existsSync(at('tests.log'))?read(at('tests.log')).trim().split('\n'):[];
  const expectPass=resume||['review','comment','suite','restart'].includes(mode);
  const providers=[...new Set(workers.filter(w=>snap?.result?.started?.includes(w.turn.run)).map(w=>w.turn.provider))];
  const journal=proof(at('host-test.db'),workers,lanes,plan.summary);
  const outcome={mode,live,state:snap?.state,tests,providers,journal,repairs:snap?.result?.repairs?.length,reason:snap?.result?.reason?.slice(0,150)};
  console.log('RESULT',JSON.stringify(outcome));
  if(!live&&snap?.state==='held'&&expectPass)console.warn(snap.result?.test?.stderr?.slice(-280));
  assert.equal(snap?.state,expectPass?(many?'complete':'merged'):'held');
  if(interrupt)assert.ok(interrupted,'recheck was running');
  if(mode==='restart'){
   assert.notEqual(snap.result.attempts[lanes[1].check.run],interrupted);
   assert.equal(snap.result.recoveries,1);
  }
  if(mode==='stopcheck'){
   assert.deepEqual(tests,['41']);
   assert.deepEqual(journal.checks,[1,2]);
   assert.equal(snap.result.repairs.length,1);
  }
  if(expectPass){
   assert.deepEqual(journal.workers,jobs.map(()=>1),'each worker finished once');
   assert.deepEqual(journal.checks,legacy?[2,4]:many?[1,3]:[2],'new review after an actual correction');
   heads().forEach((head,i)=>assert.notEqual(head,before[i]));
   if(mode==='comment'){
    assert.equal(read(at('api','comment.test.cjs')),commentSpec);
    assert.match(cp.execFileSync(process.execPath,['comment.test.cjs'],{cwd:dirs[0],encoding:'utf8',windowsHide:true,timeout:10000}),/comment checks passed/);
   }else assert.match(read(at('api','value.js')),/module.exports\s*=\s*42\b/);
   for(const dir of dirs){
    assert.equal(git(dir,'status','--porcelain'),'');
    assert.equal(git(dir,'worktree','list','--porcelain').split('\n').filter(l=>l.startsWith('worktree ')).length,1)
   }
   if(many){
    assert.equal(journal.summary,1);
    assert.ok(snap.result.summary&&!snap.result.summaryError);
    assert.deepEqual(tests,resume?['41','41','42']:['41','42']);
    assert.equal(snap.result.testRuns,resume?3:2);
    if(resume){
     assert.equal(snap.result.resumed,retry.resume.token);
     assert.equal((await cmd('multi',retry)).state,'complete');
     await assert.rejects(cmd('multi',{id,resume:{...retry.resume,token:uid(),previous:retry.resume.token}}))
    }
    assert.equal(snap.result.test.code,0);
    assert.equal(snap.result.repairs.length,1);
    assert.notEqual(snap.result.repairs[0].test,snap.result.test.id);
    assert.notEqual(snap.result.attempts[lanes[1].check.run],lanes[1].check.run);
    assert.equal(snap.result.started.length,jobs.length);
    assert.equal(providers.length,3);
    if(peer){assert.ok(phases.some(p=>p.startsWith('working/')));assert.ok(phases.includes('checking/5'));assert.ok(phases.includes('done/5'))}
   }
  }else{
   assert.deepEqual(heads(),before);
   if(['skip','wrong','unverified'].includes(mode)){
    assert.deepEqual(tests,['41']);
    assert.equal(snap.result.testRuns,1);
    assert.equal(snap.result.repairs?.length??0,0);
    assert.deepEqual(journal.checks,mode==='unverified'?[1,2]:[1,1])
   }
   if(mode==='hold')assert.deepEqual(journal.checks,[2]);
   if(mode==='limit')assert.deepEqual(journal.checks,[3]);
   if(mode==='policy'){
    assert.equal(snap.result.block,'approval');
    assert.deepEqual(tests,['41','42']);
    assert.deepEqual(journal.checks,[1,3]);
    assert.equal(snap.result.test.code,0);
    assert.deepEqual(snap.result.applied,[])
   }
   assert.equal(journal.summary,0);
   if(mode==='stop'||mode==='denied')assert.equal(tests.length,0)
  }
  return outcome
 }finally{
  try{await peer?.close()}finally{await clean(x,client)}
 }
}
// Both clients are real hidden WebViews. The owner must actually exit
// before the first worker can finish. Use only the fixture's own daemon.
async function closeOwner(x,client,peer,fake){
 const ready=Promise.withResolvers();
 let app;
 const closed=x.phase('repair-owner',{expectWindowClose:true,extra:{SKIFF_TEST_BACKGROUND:'1'},onApp:p=>app=p,
  progress:e=>{if(e.stage==='listening')ready.resolve()}});
 try{
  await Promise.race([ready.promise,closed.then(()=>{throw Error('owner ended before pairing')})]);
  const {token}=await client.cmd('remote',{op:'invite'});
  await peer.link(token,null);
  // A test-only display name tells the isolated window that the other
  // computer saw its pending request. Only that window answers the test.
  await client.cmd('remote',{op:'alias',name:'Ready'});
  await closed;
  client.socket.close();
  let seen=0;
  const next=()=>fs.writeFileSync(path.join(fake,'go'+seen++),'');
  next();
  for(;;){
   const {phase,done}=await peer.poll();
   console.log('peer',phase+'/'+done);
   if(done===1&&seen===1)next();
   if(phase==='done'||phase==='interrupted'){
    assert.equal(phase,'done');assert.equal(done,2);assert.equal(seen,2);break
   }
  }
 }finally{
  if(app?.pid&&app.exitCode===null&&app.signalCode===null)await x.stopWindow(app.pid);
  await closed.catch(()=>{})
 }
}
module.exports={run,box,boot,clean,proof};
if(require.main===module){
 const cases=process.argv.slice(2).filter(a=>!a.startsWith('--')),live=process.argv.includes('--live');
 (async()=>{for(const mode of cases.length?cases:live?['suite']:['review','comment','suite','hold','limit','skip','stop','denied','policy','wrong','unverified'])await run(mode,{live})})()
  .catch(e=>{console.error(e);process.exitCode=1});
}
