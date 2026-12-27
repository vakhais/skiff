'use strict';
// One synthetic profile opened by the previous, the new, the previous and the
// new daemon in turn. Pass two folders with a skiffd. No provider, network,
// credential store or real profile is used.
const {fixture}=require('./fixture.cjs');
const {connect}=require('./host-client.cjs');
const {randomUUID,randomBytes}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const name=process.platform==='win32'?'skiffd.exe':'skiffd';
const DOC='skiff-demo-v1';

// Exercise real project settings without starting any CLI, registered MCP,
// or setup command. The first owner is an older daemon that has no worker
// option; enabling it in the candidate requires its own explicit edit.
function projects(dir,project){
 const prepare='node prepare.cjs',tag='probe'+randomUUID().replaceAll('-','').slice(0,8);
 const skill=path.join(dir,'.codex','skills',tag);
 fs.mkdirSync(skill,{recursive:true});
 fs.writeFileSync(path.join(skill,'SKILL.md'),'---\nname: '+tag+'\ndescription: Demo\n---\nUse the fixture.');
 fs.writeFileSync(path.join(dir,'prepare.cjs'),"require('node:fs').writeFileSync('unexpected','1')");
 fs.writeFileSync(path.join(dir,'.mcp.json'),JSON.stringify({mcpServers:{[tag]:{command:process.execPath,args:['prepare.cjs']}}}));
 const list=async(cmd,kind)=>(await cmd(kind,{op:'list',projects:[project]})).projects[0];
 const snapshot=async cmd=>{
  const env=await cmd('environment',{action:'view',project});
  assert.ok(env.prepare===prepare&&env.approved&&env.workers);
  const refs=[];
  for(const kind of ['projectMcp','projectSkills']){
   const row=await list(cmd,kind);
   assert.ok(row.managed&&!row.shared&&row.pins.length===1);
   refs.push([row.version,row.pins])
  }
  const roles=await list(cmd,'projectRoles');
  assert.ok(!roles.shared&&roles.profiles.length===1);
  assert.ok(!fs.existsSync(path.join(dir,'unexpected')));
  return JSON.stringify([refs,roles.version,roles.profiles])
 };
 let saved;
 return {
  async seed(cmd){
   assert.ok((await cmd('environment',{action:'set',project,prepare})).approved)
  },
  async edit(cmd){
   const inherited=await cmd('environment',{action:'view',project});
   assert.ok(inherited.prepare===prepare&&inherited.approved&&inherited.workers===false,'keep earlier approval limited to the main environment');
   const pick=async kind=>{
    const row=await list(cmd,kind);
    assert.ok(!row.managed);
    const item=row.catalog.entries.find(e=>e.name===tag&&e.scope==='project');
    assert.ok(item&&!item.unavailable);
    return [{project,version:row.version,managed:true,shared:false,picks:[{key:item.key,revision:item.revision,role:'worker'}]}]
   };
   const mcp=await pick('projectMcp'),skills=await pick('projectSkills');
   const profile={name:'Review',task:'Code review',provider:'codex',instruction:'Review the example.',
    mcp:[mcp[0].picks[0].key],skills:[skills[0].picks[0].key]};
   await cmd('projectRoles',{op:'save',mcp,skills,projects:[{project,version:'',shared:false,profiles:[profile]}]});
   await cmd('environment',{action:'set',project,prepare,workers:true});
   saved=await snapshot(cmd)
  },
  async verify(cmd){
   assert.ok(saved&&saved===await snapshot(cmd),'changed MCP, skills or worker role after rollback');
   console.log('Legacy setup scope and new project settings survived rollback')
  }
 }
}

async function run(){
 const [before,after]=process.argv.slice(2,4).map(p=>fs.realpathSync.native(p));
 if(!after)throw Error('Pass the folders of the previous and the new skiffd');
 const x=fixture({daemonOnlyFrom:before});
 const exe=path.join(x.base,'bin',name),registry=path.join(x.base,'registry.json');
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^SKIFF_/i.test(k)));
 let child,link;
 // Renamed over the old file, as the updater does. macOS ends a signed
 // executable that was overwritten in place.
 async function open(source){
  fs.copyFileSync(path.join(source,name),exe+'.next');
  fs.renameSync(exe+'.next',exe);
  child=cp.spawn(exe,[registry],{cwd:x.base,windowsHide:true,env,stdio:['ignore','ignore','inherit']});
  await once(child,'spawn');
  link=await connect(x.base,child.pid);
  return link.cmd
 }
 async function close(){
  link?.socket.close();link=null;
  if(child?.pid&&child.exitCode===null&&child.signalCode===null){
   const ended=once(child,'exit');child.kill('SIGKILL');await ended
  }
 }
 const db=fn=>{const d=new DatabaseSync(path.join(x.base,'host.db'));try{return fn(d)}finally{d.close()}};
 const tables=['docs','session_messages','session_history','session_lifecycle','tool_connections'];
 const dump=()=>db(d=>JSON.stringify([
  ...tables.map(t=>d.prepare('SELECT * FROM '+t).all()),
  JSON.parse(d.prepare("SELECT value FROM meta WHERE key='remote-v1'").get().value),
  d.prepare("SELECT value FROM meta WHERE key='host'").get(),
  fs.readFileSync(registry,'utf8')
 ]));
 try{
  const dir=path.join(x.base,'repo');fs.mkdirSync(dir);x.register([dir]);
  const repo=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects)[0];
  const session=randomUUID(),tool=randomUUID(),peer=randomUUID();
  const doc={theme:{id:3,custom:'#334455'},keys:{palette:'Ctrl+K'},sessions:[{uid:session,project:repo,model:'sample-model',mode:'plan',title:'예시 대화'}]};
  const put=(cmd,key,value)=>cmd('put',{entries:[{key,value:JSON.stringify(value)}]});
  const store=(cmd,from,...messages)=>cmd('transcript',{op:'store',groups:[{session,from,messages,turns:[]}]});
  // Previous version: an ordinary profile.
  const projectSettings=process.argv[4]==='--projects'?projects(dir,repo):null;
  let cmd=await open(before);const owner=link.owner;
  await projectSettings?.seed(cmd);
  await put(cmd,DOC,doc);await put(cmd,DOC+'.draft.'+session,{text:'초안'});
  await store(cmd,0,{me:true,text:'질문',runId:'r1'},{text:'답변',runId:'r1'});
  await cmd('tools',{op:'save',owner,id:tool,revision:0,profile:{name:'Sample DB',driver:'postgres',environment:'development',enabled:true,repos:[repo],address:'127.0.0.1',port:55439,database:'sample',login:'reader'}});
  await close();
  // Pairing without any listener, and a reference to a password kept elsewhere.
  db(d=>{
   const device={name:'Sample Mac',id:peer,pk:randomBytes(32).toString('base64url'),ip:'192.0.2.10',computer:true,gitRead:true,fileRead:true,browserAccess:false,directTools:false};
   const remote={seed:randomBytes(32).toString('base64url'),computer:false,excluded:[],devices:{[peer]:device},alias:'작업실',
    peers:{[peer]:{...device,name:'맥북',sharedName:'Sample Mac',namePinned:true}},rooms:{},targets:{},private:[],generation:1};
   d.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('remote-v1',?)").run(JSON.stringify(remote));
   assert.equal(d.prepare('UPDATE tool_connections SET credential_ref=? WHERE id=?').run('os:'+randomUUID(),tool).changes,1)
  });
  const base=dump();
  const check=async(cmd,count)=>{
   assert.equal(link.owner,owner);
   const status=await cmd('remote',{op:'status'});
   assert.equal(status.machine,'작업실');assert.equal(status.peers[peer].name,'맥북');assert.equal(status.devices[peer].browserAccess,false);
   const {profiles}=await cmd('tools',{op:'catalog'});
   assert.equal(profiles.length,1);assert.equal(profiles[0].hasPassword,true);assert.equal(profiles[0].profile.login,'reader');
   const page=await cmd('transcript',{op:'page',session,before:count,limit:50});
   assert.equal(page.messages.length,count);
   const {docs}=await cmd('docs',{since:0});
   const saved=JSON.parse(docs.find(d=>d.key===DOC).value);
   for(const k of ['theme','keys'])assert.deepEqual(saved[k],doc[k]);
   assert.equal(saved.sessions[0].model,'sample-model');assert.equal(saved.sessions[0].mode,'plan');
   return page.messages
  };
  // New version: opening alone changes nothing, then it adds its own data.
  cmd=await open(after);await check(cmd,2);assert.equal(dump(),base);
  await projectSettings?.edit(cmd);
  await store(cmd,2,{me:true,text:'새 버전 질문',runId:'r2'},{text:'새 버전 답변',runId:'r2',steers:[{text:'추가 지시',at:1}]});
  await put(cmd,DOC,{...doc,laterSetting:{kept:true}});
  await close();
  db(d=>{
   d.exec('CREATE TABLE IF NOT EXISTS peer_queue(id TEXT PRIMARY KEY, body TEXT NOT NULL)');
   d.prepare('INSERT INTO peer_queue VALUES(?,?)').run('q1','{"text":"대기"}')
  });
  const changed=dump();
  // Rolled back: what the new version wrote is readable and stays as it was.
  cmd=await open(before);
  const messages=await check(cmd,4);
  assert.deepEqual(messages[3].steers,[{text:'추가 지시',at:1}]);
  assert.equal(dump(),changed);
  await store(cmd,4,{me:true,text:'되돌린 뒤 질문',runId:'r3'},{text:'되돌린 뒤 답변',runId:'r3'});
  await cmd('remote',{op:'alias',name:'작업실'});
  await close();
  // Upgraded again: nothing from any of the three sessions is missing.
  cmd=await open(after);
  const final=await check(cmd,6);
  await projectSettings?.verify(cmd);
  assert.equal(final[3].steers[0].text,'추가 지시');assert.equal(final[5].text,'되돌린 뒤 답변');
  await close();
  db(d=>{
   assert.equal(d.prepare('SELECT body FROM peer_queue').get().body,'{"text":"대기"}');
   assert.equal(d.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  });
  console.log('Rollback profile passed: previous, new, previous, new')
 }finally{
  try{await close()}finally{await x.cleanup()}
 }
}
run().catch(err=>{console.error(err);process.exitCode=1});
