'use strict';
// Two real hosts. Start on Windows and macOS with the same empty private
// exchange directory and test port as the native updater test. Pair only
// unless "live" is explicitly requested on both machines.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {randomUUID:uid,createHash}=require('node:crypto'),{once}=require('node:events'),assert=require('node:assert/strict');
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const win=process.platform==='win32',here=win?'Windows':'Mac',other=win?'Mac':'Windows';
const [exchange,port,mode]=process.argv.slice(2),live=mode==='live';
assert.ok((win||process.platform==='darwin')&&/^\/private\/tmp\/skiff-compat\.[a-zA-Z0-9]+\/sync-[a-z0-9]+$/.test(exchange));
assert.ok(/^45\d{3}$/.test(port)&&(!mode||live&&process.env.SKIFF_INVENTORY_LIVE==='1'));
const ssh=(cmd,input)=>cp.execFileSync('ssh',['-o','BatchMode=yes','-o','ConnectTimeout=6','skiff-mac',cmd],
 {stdio:['pipe','pipe','pipe'],input,encoding:'utf8',windowsHide:true,timeout:15000});
if(!win){
 const dir=fs.lstatSync(exchange);
 assert.ok(dir.isDirectory()&&fs.realpathSync(exchange)===exchange&&dir.uid===process.getuid()&&(dir.mode&0o077)===0);
}
const sha=s=>createHash('sha256').update(s).digest('hex');
let stage='start';
function publish(name,data){
 const f=exchange+'/'+here+'-'+name;
 if(win)ssh('umask 077; set -C; test ! -e '+f+' && cat > '+f+'.tmp && mv '+f+'.tmp '+f,JSON.stringify(data));
 else{fs.writeFileSync(f+'.tmp',JSON.stringify(data),{flag:'wx',mode:0o600});fs.renameSync(f+'.tmp',f)}
}
async function barrier(name,data,check=async()=>{}){
 publish(name,data);
 const f=exchange+'/'+other+'-'+name,err=exchange+'/'+other+'-error';
 for(let n=0;n<230;n++){
  await check();
  const s=win?ssh('if test -f '+err+';then printf abort;elif test -f '+f+';then cat '+f+';fi'):
   fs.existsSync(err)?'abort':fs.existsSync(f)?fs.readFileSync(f,'utf8'):'';
  if(s==='abort')throw Error('other side stopped');
  if(s)return JSON.parse(s);
  await sleep(800)
 }
 throw Error('pair timeout')
}

function setup(repo,record){
 fs.mkdirSync(repo);
 const git=(...args)=>cp.execFileSync('git',['-c','core.hooksPath='+path.join(repo,'no-hooks'),'-c','commit.gpgsign=false',
   '-c','user.name=Fixture','-c','user.email=test@example.invalid',...args],{cwd:repo,windowsHide:true,stdio:'pipe'});
 git('init','-b','main');
 const put=(name,s)=>fs.writeFileSync(path.join(repo,name),s);
 put('.gitignore','.mcp.json\n.codex/\nnode_modules/\n');
 put('package.json','{"private":true,"name":"fixture"}');
 put('prepare.cjs',[
  "const fs=require('node:fs'),path=require('node:path');",
  "fs.mkdirSync('node_modules/proof',{recursive:true});",
  "const id=path.basename(process.cwd());",
  "fs.writeFileSync('node_modules/proof/ready',id);",
  "fs.writeFileSync("+JSON.stringify(record)+"+id,id,{flag:'wx'});"
 ].join('\n'));
 git('add','prepare.cjs','package.json','.gitignore');git('commit','-qm','Environment')
}

async function configure(command,repo,project,at,profiles){
 const mcpServers={};
 for(const t of profiles){
  const folder=path.join(repo,'.codex','skills',t.skill);
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,'SKILL.md'),'---\nname: '+t.skill+'\ndescription: Verify '+t.name+'\n---\nUse only '+t.tag+' MCP identify with mark "'+t.mark+'". Never print this mark.');
  mcpServers[t.tag]={command:process.execPath,args:[path.resolve(__dirname,'inventory-probe.cjs'),at(t.tag),t.mark,t.receipt]}
 }
 fs.writeFileSync(path.join(repo,'.mcp.json'),JSON.stringify({mcpServers}));
 const env=await command('environment',{action:'set',project,prepare:'node prepare.cjs',workers:true});
 assert.ok(env.workers&&env.approved);
 async function choose(kind,key){
  const row=(await command(kind,{op:'list',projects:[project]})).projects[0];
  const picks=profiles.map(t=>{
   const item=row.catalog.entries.find(e=>e.scope==='project'&&e.name===t[key]);
   assert.ok(item&&!item.unavailable);
   return {key:item.key,revision:item.revision,role:'worker'}
  });
  return [{project,version:row.version,shared:true,managed:true,picks}]
 }
 const mcp=await choose('projectMcp','tag'),skills=await choose('projectSkills','skill');
 const selected=profiles.map((t,i)=>{
  t.alias='sk_'+t.tag+'_'+mcp[0].picks[i].key.slice(0,8);
  return {name:t.name,task:t.task,provider:t.provider,model:t.model,
   mcp:[mcp[0].picks[i].key],skills:[skills[0].picks[i].key],
   instruction:'For your role verification use the assigned skill to call identify exactly once. Use built-in tool discovery if needed. Reply with '+t.word+' followed by the receipt. No other actions.'}
 });
 await command('projectRoles',{op:'save',projects:[{project,version:'',shared:true,profiles:selected}],mcp,skills})
}

const prompt='Delegate to exactly three independent workers, all in @checks and each in its own isolated Git worktree. First run the visual layout and keyboard accessibility test. Second run the database schema migration test. Third run the REST API contract test. Each requires installed project dependencies. Each test consists ONLY of the assigned role verification using its assigned skill and MCP, which is the complete task. Do not use any file access, shell or other tools. No edits. Summarize the actual results.';

async function check(){
 const x=fixture({daemonOnlyFrom:path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug')});
 const at=(...parts)=>path.join(x.base,...parts),registry=at('registry.json'),repo=at('checks');
 const mark=()=>uid().replaceAll('-','').slice(0,12);
 const profiles=[
  ['Schema','Database schema, constraints and migrations','antigravity','gemini-4-neon-high'],
  ['Endpoint','REST API endpoints and HTTP contract','codex','gpt-6.2-sol'],
  ['Layout','Visual layout, responsive UI and keyboard accessibility','claude','haiku']
 ].map(([name,task,provider,model])=>({name,task,provider,model,word:mark(),receipt:mark(),tag:'probe'+mark(),skill:'guide'+mark(),mark:mark()}));
 const env={...process.env,SKIFF_DAEMON_TEST:'1',SKIFF_TEST_PEER_PORT:port,SKIFF_RESTART_TEST:x.id,SKIFF_REAL_PROVIDERS:live?'1':'0'};
 let host,daemon;
 try{
  stage='fixture';
  const folder=at('project');
  fs.mkdirSync(folder);
  setup(repo,at('installed-'));
  x.register([folder,repo],4);
  const roots=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects);
  daemon=cp.spawn(at('bin',win?'skiffd.exe':'skiffd'),[registry],{cwd:x.base,env,windowsHide:true,stdio:'ignore'});
  await once(daemon,'spawn');host=await connect(x.base,daemon.pid,{daemon,reasons:true});
  stage='configure';
  await configure(host.cmd,repo,roots[1],at,profiles);
  const remote=args=>host.cmd('remote',args),sid=uid(),scope='p:'+uid(),choices=profiles.map(({provider,model})=>({provider,model}));
  const targets=roots.map((root,i)=>({id:uid(),scope,root,group:'Fixture',name:i?'checks':'project',repoOrder:i,
   repoKey:i?'git/checks':'git/project',repoCount:2,choices,team:{command:'node check.cjs',role:''}}));
  const items=[{id:sid,scope,target:targets[0].id,name:'Example',mode:4,...choices[win?1:2],parent:null,prior:null}];
  await remote({op:'catalog',version:2,enable:true,items,targets,history:[]});
  stage='pair';
  const {token}=await remote({op:'invite'});
  const peer=await barrier('invite',{token,live,session:sid});
  assert.equal(peer.live,live);
  const {id}=await remote({op:'join',token:peer.token,name:other,device:here});
  const rpc=async request=>{
   const reply=await remote({op:'rpc',id,request});
   if(reply.error)throw Error(reply.error);
   return reply
  };
  await barrier('joined',true);
  if(!win)for(const machine of [here,other])fs.unlinkSync(exchange+'/'+machine+'-invite');
  const list=await rpc({op:'list'}),room=list.rooms.find(r=>r.id===peer.session);
  assert.ok(room&&room.session&&room.gitRead);
  assert.equal(list.targets.length,2);
  console.log(here,'paired, two repositories, shared conversation',room.provider,room.composer?.mode);
  if(!live){await barrier('finished',true);return}
  assert.ok(room.composer?.rev&&room.composer.mode===4);
  const command={op:'queue',action:'submit',start:room.start,session:room.id,id:uid(),prompt,
   composerRevision:room.composer.rev,chat:room.chatRevision,age:0};
  stage='send';
  for(let n=0;n<2;n++){
   const sent=await rpc(command);
   assert.ok(sent.id===command.id&&sent.state!=='unknown')
  }
  const seen=new Set();
  async function answer(){
   for(const e of host.events.splice(0)){
    const a=e.body?.approval;
    if(!a||a.status||seen.has(a.id))continue;
    seen.add(a.id);
    const ok=a.kind==='mcp'&&a.tool==='identify'&&profiles.some(t=>t.alias===a.server&&t.tag===a.serverLabel);
    await host.cmd('answer',{run:e.run,id:a.id,decision:ok?'accept':'decline'});
    assert.ok(ok,'unexpected approval')
   }
  }
  stage='watch';
  // Server-originated work has no owner's window publishing a worker tree.
  // Check the actual plan and jobs locally, and only the conversation the
  // peer may read via the same RPC that both apps use.
  const db=new (require('node:sqlite').DatabaseSync)(at('host-test.db'),{readOnly:true,timeout:3000});
  let report;
  try{
   const teams=db.prepare('SELECT plan,state,result FROM finales');
   const done=db.prepare("SELECT json_extract(body,'$.done.result.text') AS text FROM events WHERE run=? AND json_type(body,'$.done')='object'");
   const end=Date.now()+320000;
   let last;
   while(Date.now()<end){
    await answer();
    const all=teams.all();
    assert.ok(all.length<=1);
    const team=all[0];
    if(last!==team?.state){last=team?.state;console.log(here,'team',last)}
    assert.ok(!['held','asking','failed'].includes(team?.state));
    if(team?.state==='complete'){
     const plan=JSON.parse(team.plan);
     assert.equal(plan.origin.session,sid);
     const result=done.all(plan.origin.report);
     if(!result.length){await sleep(100);continue}
     assert.equal(result.length,1);
     assert.ok(result[0].text&&JSON.parse(team.result).summary===result[0].text);
     stage='workers';
     assert.equal(plan.workers.length,3);
     assert.equal(fs.readdirSync(x.base).filter(n=>n.startsWith('installed-')).length,3);
     for(const t of profiles){
      const job=plan.workers.find(w=>w.turn.provider===t.provider)?.turn;
      assert.ok(job&&job.model===t.model&&job.workspace.project===roots[1]&&job.workspace.needsEnvironment);
      assert.ok(fs.existsSync(at('installed-'+job.session)));
      const {applied}=await host.cmd('projectRoles',{op:'applied',session:job.session});
      assert.ok(applied?.provider===t.provider&&applied.model===t.model&&applied.managed);
      assert.deepEqual(applied.mcp,[t.tag]);
      assert.deepEqual(applied.skills,[t.skill]);
      const calls=fs.readFileSync(at(t.tag),'utf8').trim().split(/\r?\n/);
      assert.ok(calls.length===2&&calls[0].startsWith('start ')&&calls[1]==='ok');
      const reply=done.all(job.run);
      assert.equal(reply.length,1);
      const text=reply[0].text;
      assert.ok(text?.includes(t.word)&&text.includes(t.receipt));
      assert.ok(profiles.every(p=>p===t||!text.includes(p.word)&&!text.includes(p.receipt)));
      console.log(here,t.provider,'one setup, selected model, profile, skill and one tool receipt')
     }
     report={run:plan.origin.report,hash:sha(result[0].text)};
     break
    }
    await sleep(250)
   }
  }finally{db.close()}
  assert.ok(report,'no team result');
  stage='sync';
  const expected=await barrier('proof',report,answer);
  {
   let from=0,events=[];
   for(let i=0;i<30;i++){
    const page=await rpc({op:'sync',session:room.id,start:room.start,from});
    events.push(...page.events);
    if(page.next===from&&!page.more)break;
    from=page.next
   }
   const results=events.filter(e=>e.run===expected.run&&e.body?.done?.result);
   console.log(here,'remote request/answer',events.filter(e=>e.body.prompt===prompt).length,results.length);
   assert.equal(events.filter(e=>e.body.prompt===prompt).length,1);
   assert.equal(results.length,1);
   assert.ok(sha(results[0].body.done.result.text)===expected.hash)
  }
  assert.ok(!fs.existsSync(at('checks','node_modules')));
  await barrier('finished',true);
  console.log(here,'remote role and environment checks passed')
 }catch(e){publish('error',true);throw e}
 finally{host?.socket.close();await x.cleanup()}
}
check().catch(e=>{
 const line=e.stack?.split('\n').find(s=>s.includes('project-peer.cjs'))?.match(/\.cjs:(\d+)/)?.[1];
 console.error('Failed',stage,e.code||e.name,'line',line);process.exitCode=1
});
