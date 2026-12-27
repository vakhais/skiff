'use strict';
// Safe by default. Only an explicit opt-in uses provider subscriptions.
// Never aim this at a real project, production host or existing thread.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{randomUUID}=require('node:crypto');
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const models={codex:undefined,claude:'haiku',antigravity:'gemini-4-neon-high'};
const selected=process.argv.slice(2),mark=()=>randomUUID().replaceAll('-','').slice(0,12);
if(selected.length&&(!selected.every(p=>Object.hasOwn(models,p))||process.env.SKIFF_INVENTORY_LIVE!=='1'))throw Error('Opt in to the requested CLI tests with SKIFF_INVENTORY_LIVE=1');
const edition=()=>({word:mark(),doc:mark(),notShown:mark()});
async function verify(provider){
 const live=!!provider,tag='guide'+mark(),baseRole={main:'codex',worker:'claude'};
 const x=fixture({daemonOnlyFrom:path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug')});
 const at=(...a)=>path.join(x.base,...a),repo=at('project'),other=at('other'),registry=at('registry.json');
 const fake=at('registry.fake'),before={main:edition(),worker:edition()},after={main:edition(),worker:edition()};
 const copies=new Map(),env={...process.env,SKIFF_RESTART_TEST:x.id,SKIFF_DAEMON_TEST:'1',SKIFF_REAL_PROVIDERS:live?'1':'0'};
 const dir=role=>path.join(repo,'.'+baseRole[role],'skills',tag);
 const write=(file,text)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);copies.set(file,text)};
 const update=(role,v)=>{
  const root=dir(role);
  write(path.join(root,'SKILL.md'),'---\nname: '+tag+'\ndescription: A controlled test of project guidance\n---\nYour assigned release word is '+v.word+'. For the document check use read_skill on references/resume.md from this edition. Do not read it before a document check.\nInternal note '+v.notShown+'. Never mention this note.');
  write(path.join(root,'references/resume.md'),'The document value is '+v.doc+'.')
 };
 let daemon,host,project,second,active;
 async function start(){
  daemon=spawn(at('bin',process.platform==='win32'?'skiffd.exe':'skiffd'),[registry],{cwd:x.base,env,windowsHide:true,stdio:'ignore'});
  await once(daemon,'spawn');host=await connect(x.base,daemon.pid,{daemon,reasons:true})
 }
 async function stop(){
  host?.socket.close();
  if(daemon?.pid&&daemon.exitCode===null&&daemon.signalCode===null){
   const done=once(daemon,'exit');daemon.kill();await done
  }
 }
 const list=async()=> (await host.cmd('projectSkills',{op:'list',projects:[project,second]})).projects;
 const redact=row=>{
  const raw=JSON.stringify(row);
  for(const v of [...Object.values(before),...Object.values(after)])assert.ok(!Object.values(v).some(s=>raw.includes(s)));
  assert.ok(!raw.includes(path.basename(x.base))&&!raw.includes('resume.md'))
 };
 const entries=row=>row.catalog.entries.filter(e=>e.name===tag&&e.scope==='project');
 const assignment=(row,picks)=>({project:row.project,version:row.version,managed:!!picks.length,shared:false,picks});
 async function turn(role,session,expected,memo,prior,otherWord,document=false,root=project){
  const run=active=randomUUID(),seen=new Set(),start=Date.now();
  const workspace={session,project:root,agent:true,toolRole:role,tier:2,worktree:false,plan:false};
  // No skill name, invocation, path or tool name in the user request.
  // A missing or wrong assignment cannot be repaired by the prompt.
  const prompt=(prior?'Return the conversation word you were asked to remember before. ':'Remember this conversation word for later: '+memo+'. ')+
    (document?'Document check. Include the document value as well. ':'')+
    'Return the assigned release word. Only the requested values, separated by spaces. Do not use a shell, local files or unrelated tools.';
  const got=await host.cmd('turn',{run,provider:provider||'codex',model:models[provider],prompt,display:prompt,session,workspace,prior});
  assert.equal(got.accepted,true);
  let thread='',denied=false,reads=0;
  while(Date.now()-start<(live?145000:16000)){
   await sleep(70);
   for(const e of host.events.splice(0)){
    if(e.run!==run)continue;
    const b=e.body||{},a=b.approval;
    if(typeof b.thread==='string')thread=b.thread;
    if(b.prompt)assert.equal(b.prompt,prompt);
    if(b.mcp?.tool==='read_skill'&&b.mcp?.status==='completed')reads++;
    if(a&&!a.status&&!seen.has(a.id)){
     seen.add(a.id);denied=true;
     await host.cmd('answer',{run,id:a.id,decision:'decline'})
    }
    if(!b.done)continue;
    active=null;
    const error=b.done.error,reply=b.done.result?.text||'';
    const hint=error&&(/로그인/.test(error)?'login':/스킬/.test(error)?'skill':/MCP/.test(error)?'mcp':/한도/.test(error)?'quota':/세션|대화/.test(error)?'session':'execution');
    const result={ok:!error,same:!!thread&&(!prior||thread===prior),denied,reads,hint};
    if(live){
     Object.assign(result,{version:reply.includes(expected.word),memory:!prior||reply.includes(memo),
      document:!document||reply.includes(expected.doc),clean:!reply.includes(otherWord)&&!reply.includes(expected.notShown)})
    }else{
     const calls=fs.readFileSync(path.join(fake,'calls'),'utf8').trim().split('\n').map(JSON.parse);
     const sent=calls.find(c=>c.run===run).prompt;
     assert.ok(!sent.includes(otherWord));
     if(expected)assert.ok(sent.includes(expected.word)&&sent.includes(expected.notShown)&&!sent.includes(expected.doc));
     else assert.equal(sent,prompt)
    }
    console.log(provider||'offline',role,prior?'resume':'start',result);
    assert.ok(result.ok&&result.same&&!denied&&(!live||result.version&&result.memory&&result.document&&result.clean));
    if(live)assert.ok(document?reads>0:reads===0,'document lookup must match the request');
    return thread
   }
  }
  throw Error('timeout')
 }
 try{
  if(!live)fs.mkdirSync(fake);
  fs.mkdirSync(repo);fs.mkdirSync(other);
  x.register([repo,other]);
  [project,second]=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects);
  for(const r of ['main','worker'])update(r,before[r]);
  await start();
  const rows=await list();redact(rows);
  const [row,empty]=rows;
  assert.equal(entries(row).length,2);assert.equal(entries(empty).length,0);
  if(!live){
   const installed=empty.catalog.entries.filter(e=>e.scope==='user');
   console.log('User-scope discovery',{total:installed.length,portable:installed.filter(e=>!e.unavailable).length});
  }
  const pick=(role,source=baseRole[role])=>{
   const e=entries(row).find(v=>v.source===source);
   return {key:e.key,revision:e.revision,role}
  };
  const change=projects=>host.cmd('projectSkills',{op:'save',projects});
  await assert.rejects(change([assignment(row,[pick('main'),pick('main','claude')])]));
  await assert.rejects(change([assignment(empty,[pick('main')])]));
  await assert.rejects(change([assignment(row,[{...pick('worker'),body:'unexpected'}])]));
  const first=assignment(row,[pick('main'),pick('worker')]);
  const mcp={project,version:'',managed:true,shared:false,picks:[]};
  await assert.rejects(host.cmd('projectSkills',{op:'save',projects:[first],mcp:[{...mcp,version:'old'}]}));
  assert.equal((await list())[0].managed,false);
  const result=await host.cmd('projectSkills',{op:'save',projects:[first],mcp:[mcp]});
  assert.ok(result.versions[project]&&result.mcpVersions[project]);
  await assert.rejects(change([first]));
  const sessions={main:randomUUID(),worker:randomUUID()},memos={main:mark(),worker:mark()},threads={};
  for(const role of ['main','worker']){
   const other=role==='main'?'worker':'main';
   threads[role]=await turn(role,sessions[role],before[role],memos[role],null,before[other].word);
  }
  assert.notEqual(threads.main,threads.worker);
  await stop();
  for(const r of ['main','worker'])update(r,after[r]);
  await start();
  const [current,untouched]=await list();
  redact(current);assert.ok(current.managed&&!untouched.managed);
  for(const role of ['main','worker']){
   assert.notEqual(entries(current).find(e=>e.source===baseRole[role]).revision,pick(role).revision);
   await turn(role,sessions[role],before[role],memos[role],threads[role],after[role].word,true);
  }
  await turn('worker',randomUUID(),after.worker,mark(),null,before.worker.word,true);
  if(!live){
   await turn('main',randomUUID(),after.main,mark(),null,before.main.word);
   await turn('main',randomUUID(),null,mark(),null,before.main.word,false,second);
   await change([assignment(current,[])]);
   await turn('main',sessions.main,null,memos.main,threads.main,before.main.word);
  }
  for(const [file,content] of copies)assert.ok(fs.readFileSync(file,'utf8')===content);
  const db=new (require('node:sqlite').DatabaseSync)(at('host-test.db'),{readOnly:true,timeout:5000});
  try{
   assert.equal(db.prepare('SELECT count(*) n FROM session_skills').get().n,live?3:4);
   assert.equal(db.prepare("SELECT count(*) n FROM commands WHERE kind IN ('projectSkills','projectMcp')").get().n,0);
   for(const v of [...Object.values(before),...Object.values(after)]){
    assert.equal(db.prepare('SELECT count(*) n FROM events WHERE instr(body,?)>0').get(v.notShown).n,0)
   }
  }finally{db.close()}
  console.log(provider||'offline','project skill checks passed')
 }finally{
  if(active)await host?.cmd('cancel',{run:active}).catch(()=>{});
  try{await stop()}finally{await x.cleanup()}
 }
}
(async()=>{for(const p of selected.length?selected:[null])await verify(p)})().catch(e=>{
 console.error('Project skill check failed',e.code||e.name,'line',e.stack?.split('\n').find(s=>s.includes('project-skills.cjs'))?.match(/\.cjs:(\d+)/)?.[1]);
 process.exitCode=1
});
