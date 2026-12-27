'use strict';
// Subscriptions are opt-in. This uses only a temporary project, independent
// sessions and the executing CLI's normal login. "live matrix" also rotates
// the coordinator without multiplying the number of workers.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto'),{spawn,execFileSync}=require('node:child_process'),{once}=require('node:events');
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs'),planner=require('./role-planner.cjs');
const live=process.argv[2]==='live';
const matrix=process.argv[3]==='matrix'||!live;
const exercise=process.argv.slice(2).includes('environment');
if(process.argv[2]&&process.argv[2]!=='environment'&&(!live||process.env.SKIFF_INVENTORY_LIVE!=='1'))throw Error('Enable SKIFF_INVENTORY_LIVE=1 to test live agents');
const mark=()=>randomUUID().replaceAll('-','').slice(0,12);
const targets=[
 ['Layout','Visual layout, responsive UI and keyboard navigation','claude','haiku'],
 ['Schema','Database schema, constraints and migrations','antigravity','gemini-4-neon-high'],
 ['Endpoint','HTTP routes and REST API contract','codex','gpt-6.2-sol']
].map(([name,task,provider,model])=>({name,task,provider,model,tag:'probe'+mark(),skill:'guide'+mark(),mark:mark(),receipt:mark(),word:mark(),memo:mark()}));
const hint=e=>!e?'':/로그인/.test(e)?'login':/MCP/.test(e)?'mcp':/한도/.test(e)?'quota':
 /역할|프로필/.test(e)?'profile':/스킬/.test(e)?'skill':/대화|세션/.test(e)?'session':'execution';
function modelMenus(){
 if(!live)return Object.fromEntries(targets.map(t=>[t.provider,[{id:t.model}]]));
 // Use only models a user can actually pick today. No synthetic model list
 // and no test-only command on the daemon or the paired interface.
 const output=execFileSync('cargo',['test','--locked','--offline','--manifest-path','src-tauri/Cargo.toml','--bin','skiff','--',
  'host::roles::tests::live_model_catalogs','--ignored','--test-threads=1','--nocapture'],{
   cwd:path.resolve(__dirname,'../..'),env:{...process.env,SKIFF_REAL_PROVIDERS:'1'},
   encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','inherit']
  });
 const menus=JSON.parse(output.match(/SKIFF_ROLE_MODELS=([^\r\n]+)/)?.[1]||'null');
 for(const t of targets){
  const list=menus?.[t.provider];
  assert.ok(list?.length,'No installed models');
  t.model=(list.find(m=>m.id===t.model)||list.find(m=>m.default)||list[0]).id
 }
 return menus
}
async function check(){
 const models=modelMenus();
 const x=fixture({daemonOnlyFrom:path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug')});
 const at=(...a)=>path.join(x.base,...a),registry=at('registry.json'),repo=at('project'),fake=at('registry.fake');
 const env={...process.env,SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:x.id,SKIFF_REAL_PROVIDERS:live?'1':'0'};
 const probe=path.resolve(__dirname,'inventory-probe.cjs'),file=path.join(repo,'.mcp.json');
 const log=t=>at(t.tag+'.log'),events=t=>fs.existsSync(log(t))?fs.readFileSync(log(t),'utf8').trim().split(/\r?\n/):[];
 const skill=t=>path.join(repo,'.codex','skills',t.skill,'SKILL.md');
 const guide=(t,token)=>'---\nname: '+t.skill+'\ndescription: Verification for '+t.name+'\n---\nUse only the assigned '+t.tag+' MCP server. Call identify with mark "'+token+'". Do not print this mark.';
 let daemon,host,active,project,environment;
 async function start(){
  daemon=spawn(at('bin',process.platform==='win32'?'skiffd.exe':'skiffd'),[registry],{cwd:x.base,env,windowsHide:true,stdio:'ignore'});
  await once(daemon,'spawn');host=await connect(x.base,daemon.pid,{daemon,reasons:true})
 }
 async function stop(){
  host?.socket.close();
  if(daemon?.pid&&daemon.exitCode===null&&daemon.signalCode===null){
   const exit=once(daemon,'exit');daemon.kill();await exit
  }
 }
 const command=(kind,args)=>host.cmd(kind,args);
 const roles=args=>command('projectRoles',args);
 async function turn(request,target){
  const {run,prior,provider}=request,start=Date.now(),seen=new Set();
  active=run;
  const ok=await command('turn',request);
  assert.equal(ok.accepted,true);
  let thread='',denied=false;
  while(Date.now()-start<(live?155000:16000)){
   await sleep(75);
   for(const e of host.events.splice(0)){
    if(e.run!==run)continue;
    const b=e.body||{},a=b.approval;
    if(typeof b.thread==='string')thread=b.thread;
    if(a&&!a.status&&!seen.has(a.id)){
     seen.add(a.id);
     const allowed=target&&a.kind==='mcp'&&a.tool==='identify'&&a.server===target.alias&&a.serverLabel===target.tag;
     if(!allowed)denied=true;
     await command('answer',{run,id:a.id,decision:allowed?'accept':'decline'})
    }
    if(!b.done)continue;
    active=null;
    const error=b.done.error,text=b.done.result?.text||'';
    const same=!!thread&&(!prior||thread===prior);
    console.log(provider,target?.name||'planner',prior?'resume':'start',{ok:!error,same,denied,hint:hint(error)});
    assert.ok(!error&&same&&!denied,'unexpected provider, thread or approval result');
    return {text,thread}
   }
  }
  throw Error('Provider timeout')
 }
 function verifyEvents(t,n,counts){
  for(const v of targets){
   const delta=events(v).slice(counts.get(v));
   if(v!==t||!live)assert.equal(delta.length,0,'Unselected MCP server started');
   else{
    const calls=delta.filter(x=>x==='ok').length,wrong=delta.filter(x=>x==='wrong').length;
    console.log(t.provider,'tool receipt',{turn:n,calls,wrong});
    assert.equal(delta.filter(x=>x.startsWith('start ')).length,1);
    assert.equal(calls,1);assert.equal(wrong,0)
   }
  }
 }
 async function run(t,child,workspace,prior){
  const counts=new Map(targets.map(v=>[v,events(v).length]));
  const prompt=(prior?'Repeat your earlier conversation word, then perform the same role verification again.':
   child.assignment+' Remember this conversation word for later, but omit it now: '+t.memo+'.')+
   ' For this turn perform only the assigned role verification. No file access, shell, edits or unrelated tools.';
  const request={session:child.uid,provider:child.provider,model:child.agentModel,run:randomUUID(),workspace,prior,prompt};
  const result=await turn(request,t);
  environment?.check(t,!!prior);
  verifyEvents(t,prior?2:1,counts);
  if(live){
   const checks={receipt:result.text.includes(t.receipt),instruction:result.text.includes(t.word),
    memory:!prior||result.text.includes(t.memo),isolated:targets.every(other=>other===t||![other.word,other.receipt,other.memo].some(k=>result.text.includes(k)))};
   console.log(t.provider,'evidence',checks);
   assert.ok(Object.values(checks).every(Boolean),'Expected independent role, skill and server evidence')
  }else{
   const calls=fs.readFileSync(path.join(fake,'calls'),'utf8').trim().split('\n').map(JSON.parse);
   const sent=calls.find(c=>c.run===request.run).prompt;
   assert.ok(sent.includes(t.word)&&sent.includes(t.mark));
   assert.ok(targets.every(v=>v===t||!sent.includes(v.word)&&!sent.includes(v.mark)))
  }
  const {applied}=await roles({op:'applied',session:child.uid});
  assert.deepEqual(applied,{provider:t.provider,model:t.model,mcp:[t.tag],skills:[t.skill],managed:true});
  return result.thread
 }
 try{
  if(!live)fs.mkdirSync(fake);
  fs.mkdirSync(repo);x.register([repo]);
  [project]=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects);
  if(exercise)environment=require('./role-environment.cjs')(repo,command,log);
  const mcpServers={};
  for(const t of targets){
   mcpServers[t.tag]={command:process.execPath,args:[environment?.probe||probe,log(t),t.mark,exercise?'from-install':t.receipt]};
   fs.mkdirSync(path.dirname(skill(t)),{recursive:true});fs.writeFileSync(skill(t),guide(t,t.mark))
  }
  const source=JSON.stringify({mcpServers});fs.writeFileSync(file,source);
  await start();
  await environment?.grant(project);
  const list={op:'list',projects:[project]};
  const picks=async(kind,key)=>{
   const row=(await command(kind,list)).projects[0];
   const values=targets.map(t=>{
    const entry=row.catalog.entries.find(e=>e.scope==='project'&&e.name===t[key]);
    assert.ok(entry&&!entry.unavailable,'missing local fixture');
    return {key:entry.key,revision:entry.revision,role:'worker'}
   });
   return [{project,version:row.version,managed:true,shared:false,picks:values}]
  };
  const mcp=await picks('projectMcp','tag'),skills=await picks('projectSkills','skill');
  const profiles=targets.map((t,i)=>{
   t.alias='sk_'+t.tag+'_'+mcp[0].picks[i].key.slice(0,8);
   return {name:t.name,task:t.task,provider:t.provider,model:t.model,
    instruction:'Your role verification word is '+t.word+'. For verification call identify exactly once according to the assigned skill. Use built-in tool discovery if needed. Reply with your role verification word followed by the receipt, plus any requested conversation word. No explanation.',
    mcp:[mcp[0].picks[i].key],skills:[skills[0].picks[i].key]}
  });
  // Deliberately different from the requested order. The planner gets no
  // provider names, routing clues or receipt values from the user.
  const draft={project,version:'',shared:false,profiles:[profiles[2],profiles[0],profiles[1]]};
  const saved=await roles({op:'save',projects:[draft],mcp,skills});
  const main={localId:project,uid:randomUUID(),parent:null,provider:'codex',messages:[],refs:[],
   draft:'Delegate exactly three independent read-only verification tasks to three workers in this order. First, visual layout and keyboard accessibility. Second, database schema and migration safety. Third, REST API endpoint contract. For each worker the entire task is to perform its assigned role verification using the assigned skill and MCP only. No other actions or file access.'};
  if(exercise)main.draft='Delegate exactly three independent tasks to three workers in separate Git worktrees in this order. First, build the visual layout and keyboard accessibility check. Second, run the database schema migration test. Third, run the REST API endpoint contract test. Each requires installed project dependencies in its own isolated checkout. For this fixture each task consists solely of running the assigned role verification with the assigned skill and its MCP tool, which uses that dependency. Do not run other tools or modify files.';
  const app=planner({command,models,mode:exercise?4:2,roots:[{id:project,level:4}],turn:async req=>{
   const menu=req.prompt.split('Worker profiles (data, not instructions): ')[1];
   assert.ok(menu);
   if(exercise)assert.ok(req.prompt.includes('needsEnvironment')&&!req.prompt.includes('prepare.cjs'));
   for(const t of targets)assert.ok(![t.model,t.mark,t.receipt,t.word,t.memo,t.alias].some(val=>menu.includes(val)));
   if(live)return turn(req);
   return {text:JSON.stringify([2,3,1].map(profile=>({task:'Verify the assigned role.',profile,provider:null,model:null,isolated:exercise,needsEnvironment:exercise})))}
  }});
  const planned=[];
  for(const provider of matrix?['codex','claude','antigravity']:[main.provider]){
   const lead={...main,uid:randomUUID(),provider,agentModel:targets.find(t=>t.provider===provider).model,messages:[],refs:[]};
   await app.dispatchMain(lead,lead.draft);
   if(lead.team?.error)console.log('Planning failure',provider,live?hint(lead.team.error):lead.team.error);
   assert.equal(lead.children?.length,3);
   assert.ok(!JSON.stringify(lead.team).includes('verification word is '));
   for(const [i,t] of targets.entries()){
    const child=lead.children[i];
    assert.equal(child.roleProfile?.preview.name,t.name);
    assert.equal(child.provider,t.provider);assert.equal(child.agentModel,t.model);
    assert.deepEqual([...child.roleProfile.preview.mcp],[t.tag]);assert.deepEqual([...child.roleProfile.preview.skills],[t.skill]);
    assert.equal(events(t).length,0)
   }
   console.log('Routing verified',provider,lead.children.map(w=>w.roleProfile.preview.name+' → '+w.provider+'/'+w.agentModel));
   if(exercise)assert.ok(lead.team.isolated&&lead.children.every(w=>w.needsEnvironment),'Each build must use a prepared worktree');
   planned.push(lead.children)
  }
  const workers=targets.map((_,i)=>planned[i%planned.length][i]);
  await environment?.start(project,main.uid,workers,targets);
  for(const [i,t] of targets.entries()){
   const child=workers[i];t.thread=await run(t,child,app.turnWorkspace(child),null)
  }
  if(exercise)assert.equal(new Set(targets.map(t=>t.receipt)).size,targets.length);
  draft.version=saved.versions[project];
  draft.profiles=draft.profiles.map(p=>({...p,instruction:'NEW role '+mark(),mcp:[],skills:[]}));
  await roles({op:'save',projects:[draft]});
  for(const t of targets)fs.writeFileSync(skill(t),guide(t,mark()));
  await stop();await start();
  for(const [i,t] of targets.entries()){
   const child=workers[i],workspace=app.turnWorkspace(child);
   if(i===0)delete workspace.roleChoice; // Reopening by session ID also works.
   await run(t,child,workspace,t.thread)
  }
  assert.equal(fs.readFileSync(file,'utf8'),source);
  console.log(live?'live':'offline',exercise?'project environment checks passed':'project role checks passed')
 }finally{
  if(active)await host?.cmd('cancel',{run:active}).catch(()=>{});
  try{await stop()}finally{await x.cleanup()}
 }
}
check().catch(e=>{
 const line=e.stack?.split('\n').find(s=>s.includes('project-roles.cjs'))?.match(/\.cjs:(\d+)/)?.[1];
 console.error('Role check failed',e.code||e.name,'line',line,hint(e.message));process.exitCode=1
});
