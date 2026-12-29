'use strict';
// The two computers of the paired queue checks: one that runs the work, with
// its daemon and no window, and one with a window that writes the messages.
// queue-peer.cjs has both here. queue-devices.cjs puts one on another machine.
// The provider is a script. Only sample data, and nothing of it in a log.
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const {extra:debug,shots}=require('./shots.cjs');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const win=process.platform==='win32';

// The clock of the host's plans and what the provider says of them. Only a
// profile of these checks has either.
function plan(base){
 const fake=path.join(base,'registry.fake');let time=Date.now();
 return state=>{
  const hour=36e5,set=(name,value)=>fs.writeFileSync(path.join(fake,name),JSON.stringify(value));
  if(state==='open')time+=2*hour+2*60e3;
  const reset=Math.floor((time+2*hour)/1000),full=state==='full';
  set('reset-codex',reset);
  set('usage-codex.json',{rateLimits:{primary:{usedPercent:full?100:0,resetsAt:full?reset:null},secondary:{usedPercent:7,resetsAt:null}}});
  if(!full)fs.writeFileSync(path.join(fake,'plan'),'');
  const db=new (require('node:sqlite').DatabaseSync)(path.join(base,'host-test.db'),{timeout:5000});
  try{db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('test-now',?)").run(String(time))}finally{db.close()}
 }
}

// A file of the first repository: thirty lines, and `at` are changed. Its first
// line has the provider write it as it is, so that a changed line is a block.
const lines=(...at)=>'[write:list.txt]\n'+Array.from({length:30},(_,i)=>(at.includes(i+1)?'고친 줄 ':'줄 ')+(i+1)).join('\n');
// The combined test of the two repositories. It looks at the files of all
// five workers, writes one line per start to a file beside the repositories
// and waits there for as long as the check says. `joint.here` while it runs.
// Without an argument it is the check of one result: a line with the commit.
const verify=String.raw`'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const base=path.resolve(process.cwd(),'..','..'),repos=JSON.parse(process.env.SKIFF_REPOS);
const wait=name=>{for(let n=0;n<4800&&!fs.existsSync(path.join(base,name));n++)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50)};
const head=dir=>cp.execFileSync('git',['rev-parse','HEAD'],{cwd:dir,encoding:'utf8',windowsHide:true}).trim();
if(!process.argv[2]){fs.appendFileSync(path.join(base,'check.log'),head(process.cwd())+'\n');process.exit()}
const here=path.join(base,'joint.here');fs.writeFileSync(here,'');
wait('joint.begin');
const heads=Object.fromEntries(Object.entries(repos).map(([name,dir])=>[name,head(dir)]));
const files={app:{'a1.txt':'하나','a2.txt':'둘'},api:{'b1.txt':'셋','b2.txt':'넷','b3.txt':'다섯'}},wrong=[];
for(const [name,list] of Object.entries(files))for(const [file,text] of Object.entries(list)){
 const at=path.join(repos[name],file);
 if(!fs.existsSync(at)||!fs.readFileSync(at,'utf8').includes(text))wrong.push(file)
}
fs.appendFileSync(path.join(base,'joint.log'),JSON.stringify({heads,wrong})+'\n');
wait('joint.go');fs.rmSync(here);
process.exitCode=wrong.length?1:0;
`;
function processes(){
 const list=win?cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); Get-CimInstance Win32_Process | ForEach-Object { "$($_.Name) $($_.CommandLine)" }'],{encoding:'utf8',windowsHide:true,maxBuffer:1<<26}):
  cp.execFileSync('ps',['-axo','command='],{encoding:'utf8',maxBuffer:1<<26});
 return list.split(/\r?\n/).filter(x=>x.trim())
}
// What still runs of a profile, by name only. Its programs, their windows and
// the combined test all name it. A window needs a moment to end.
async function left(id){
 let list;
 for(let n=0;n<20;n++){
  list=processes().filter(x=>x.includes(id)).map(x=>path.basename(x.split(' ')[0]));
  if(!list.length)break;
  await sleep(500)
 }
 return list
}

// A profile without its programs, set aside and put back where it was: what is
// written in it names full paths.
function aside(base){
 const kept=base+'-kept',bin=path.join(base,'bin');
 const copy=(from,to)=>fs.cpSync(from,to,{recursive:true,preserveTimestamps:true,filter:at=>at!==bin});
 const drop=at=>fs.promises.rm(at,{recursive:true,force:true,maxRetries:12,retryDelay:300});
 return {
  keep:()=>copy(base,kept),
  async back(){for(const name of fs.readdirSync(base))if(name!=='bin')await drop(path.join(base,name));copy(kept,base)},
  drop:()=>drop(kept)
 }
}

// The daemon of a profile, and the way to it. One that ends before it can be
// reached says why.
function wake(x,extra={}){
 const daemon=cp.spawn(path.join(x.base,'bin',win?'skiffd.exe':'skiffd'),[path.join(x.base,'registry.json')],{env:{...process.env,SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:x.id,...extra},cwd:x.base,windowsHide:true,stdio:['ignore','ignore','pipe']});
 daemon.once('error',e=>{daemon.failure=e});
 daemon.said='';daemon.stderr.on('data',b=>{daemon.said=(daemon.said+b).slice(-600)});daemon.stderr.unref();
 return daemon
}
async function meet(x,daemon){
 try{return await connect(x.base,daemon.pid,{reasons:true,daemon})}
 catch(e){throw Error(e.message+', daemon pid '+daemon.pid+', exit code '+daemon.exitCode+' '+daemon.said.trim())}
}

// `repos` 2: a project of two repositories, whose requests are split between
// workers and tested together.
function host({repos=1,profile}={}){
 const x=profile||fixture(),fake=path.join(x.base,'registry.fake'),fault=path.join(x.base,'registry.offline'),registry=path.join(x.base,'registry.json');
 const names=['app','api'].slice(0,repos),dirs=names.map(name=>path.join(x.base,name)),scope='p:'+randomUUID(),copy=aside(x.base),here=path.join(x.base,'joint.here');
 let client,daemon,targets;
 const calls=()=>fs.existsSync(path.join(fake,'calls'))?fs.readFileSync(path.join(fake,'calls'),'utf8').trim().split('\n').map(JSON.parse):[];
 const git=(dir,...args)=>cp.execFileSync('git',['-c','core.hooksPath='+path.join(x.base,'none'),'-c','user.name=Sample','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd:dir,encoding:'utf8',stdio:'pipe',windowsHide:true}).trimEnd();
 const remote=(op,rest={})=>client.cmd('remote',{op,...rest});
 async function run(extra={}){
  daemon=wake(x,extra);client=await meet(x,daemon)
 }
 async function kill(){
  client?.socket.close();client=null;
  if(!daemon||daemon.exitCode!==null||daemon.signalCode)return;
  const ended=new Promise(r=>daemon.once('exit',r));daemon.kill('SIGKILL');await ended
 }
 const me={
  async start(extra,models){
   fs.mkdirSync(fake);
   if(models)fs.writeFileSync(path.join(fake,'models.json'),JSON.stringify(models));
   for(const [i,dir] of dirs.entries()){
    fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'README.md'),names[i]+'\n');
    if(repos>1&&!i){fs.writeFileSync(path.join(dir,'verify.cjs'),verify);fs.writeFileSync(path.join(dir,'list.txt'),lines())}
    for(const args of [['init','-q'],['config','core.autocrlf','false'],['add','.'],['commit','-qm','sample']])git(dir,...args)
   }
   x.register(dirs);
   const roots=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects);
   const choices=(models?Object.keys(models):['codex','claude']).map(provider=>({provider,model:null}));
   if(models)Object.assign(choices.find(c=>c.provider==='codex'),{model:'gpt-test',effort:'low',preferred:true});
   targets=roots.map((root,i)=>({id:randomUUID(),group:'Sample',scope,root,name:names[i],repoCount:repos,choices,
    ...(models?{workerDefault:{provider:'claude',model:'test-claude',effort:'high'}}:{}),
    ...(repos>1?{repoKey:'git/'+names[i],repoOrder:i,team:{command:'node verify.cjs '+x.id,role:''}}:{})}));
   await run(extra);await me.share(names);
   return (await remote('invite')).token
  },
  invite:async()=>(await remote('invite')).token,
  gate:name=>fs.writeFileSync(path.join(fake,name),''),
  // How a main splits a request up. The marks are for the workers alone.
  split:tasks=>fs.writeFileSync(path.join(fake,'say.json'),JSON.stringify({'Decide whether to delegate':JSON.stringify(tasks.map(task=>({task}))).replaceAll(' [',' \\u005b')})),
  offline:on=>on?fs.writeFileSync(fault,on===true?'drop':on):fs.rmSync(fault,{force:true}),
  limit:plan(x.base),
  // Which agents a request reached, in order.
  by:text=>calls().filter(c=>c.root&&c.prompt?.includes(text)).map(c=>c.provider),
  told:text=>calls().filter(c=>c.prompt?.includes(text)).at(-1).prompt,
  asked:()=>calls().filter(c=>c.prompt).map(c=>c.prompt.split('\n').at(-1)),
  // Conversations of the daemon, whatever a window shows.
  sessions:async()=>(await remote('status')).rooms.filter(r=>r.session).length,
  alive:()=>daemon.exitCode===null,
  async stop(){client?.socket.close();if(repos>1)await kill();await copy.drop();await x.cleanup()},

  // The rest is for the flow through two repositories (flow.cjs).
  kill,
  async restart(extra){await kill();await run(extra)},
  async keep(){await kill();fs.rmSync(here,{force:true});copy.keep()},
  async back(){await kill();await copy.back()},
  // What the window of the owner publishes: these repositories and no other,
  // and its conversations.
  share:(list,items=[])=>remote('catalog',{version:2,enable:true,items,history:[],targets:targets.filter(t=>list.includes(t.name))}),
  target:name=>targets.find(t=>t.name===name),
  owner:(kind,args)=>client.cmd(kind,args),
  calls,
  say:map=>fs.writeFileSync(path.join(fake,'say.json'),JSON.stringify(map)),
  at:(...names)=>path.join(x.base,...names),
  file:name=>fs.writeFileSync(path.join(x.base,name),''),
  has:name=>fs.existsSync(path.join(x.base,name)),
  testing:()=>fs.existsSync(here),
  joint:()=>me.has('joint.log')?fs.readFileSync(path.join(x.base,'joint.log'),'utf8').trim().split('\n').map(JSON.parse):[],
  read(sql,...params){
   const db=new (require('node:sqlite').DatabaseSync)(path.join(x.base,'host-test.db'),{timeout:5000,readOnly:true});
   try{return db.prepare(sql).all(...params).map(r=>({...r}))}finally{db.close()}
  },
  // Both repositories as a user would find them.
  repos:()=>dirs.map(dir=>({head:git(dir,'rev-parse','HEAD'),moves:git(dir,'reflog','--format=%H').split('\n').length,index:git(dir,'write-tree'),tree:git(dir,'rev-parse','HEAD^{tree}'),
   status:git(dir,'status','--porcelain'),files:git(dir,'ls-files').split('\n'),trees:git(dir,'worktree','list','--porcelain').split('\n').filter(l=>l.startsWith('worktree ')).map(l=>path.basename(l.slice(9))).slice(1)})),
  git:(name,...args)=>git(dirs[names.indexOf(name)],...args),
  // Every folder the project has by now, also those of conversations but not
  // those of checks: HEAD and its moves, the index and what the files hold.
  disk(){
   const own=path.join(x.base,'worktrees'),made=fs.existsSync(own)?fs.readdirSync(own).map(name=>path.join(own,name)).filter(dir=>fs.existsSync(path.join(dir,'.git'))&&!me.has('checks/'+path.basename(dir)+'.json')):[];
   return Object.fromEntries([...dirs,...made].map(dir=>[path.basename(dir),{head:git(dir,'rev-parse','HEAD'),moves:git(dir,'reflog','--format=%H %gs'),index:git(dir,'ls-files','--stage'),
    files:Object.fromEntries(fs.readdirSync(dir,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()&&!path.relative(dir,e.parentPath).startsWith('.git')&&e.name!=='.git').map(e=>path.join(e.parentPath,e.name))
     .map(at=>[path.relative(dir,at).replaceAll('\\','/'),createHash('sha256').update(fs.readFileSync(at)).digest('hex')]))}]))
  },
  checked:()=>me.has('check.log')?fs.readFileSync(path.join(x.base,'check.log'),'utf8').trim().split('\n'):[],
  text:(name,file)=>fs.readFileSync(path.join(dirs[names.indexOf(name)],file),'utf8'),
  write:(name,file,text)=>fs.writeFileSync(path.join(dirs[names.indexOf(name)],file),text),
  left:()=>left(x.id)
 };
 return me
}
function viewer({profile}={}){
 const x=profile||fixture(),copy=aside(x.base);let client,peer,daemon;
 return {
  start(token){x.register([]);if(token)this.code(token)},
  // This device without its window: only what its daemon may ask of the host.
  async link(token){
   await this.unlink();
   daemon=wake(x);client=await meet(x,daemon);
   if(token)await client.cmd('remote',{op:'join',token,name:'집 PC',device:'노트북'});
   [peer]=Object.keys((await client.cmd('remote',{op:'status'})).peers)
  },
  // The answer, or {error} with the reason the host gave.
  ask:request=>client.cmd('remote',{op:'rpc',id:peer,request}).catch(e=>({error:e.message})),
  async unlink(){
   client?.socket.close();client=null;
   if(daemon&&daemon.exitCode===null&&!daemon.signalCode&&daemon.pid){
    const ended=new Promise(r=>daemon.once('exit',r));
    if(daemon.kill('SIGKILL'))await ended
   }
   daemon=null;
   // A viewer launched by the native window owns its daemon itself.
   await x.stopDaemon()
  },
  async keep(){await this.unlink();copy.keep()},
  async back(){await this.unlink();await copy.back()},
  code(token){fs.writeFileSync(path.join(x.base,'catalog.test'),token)},
  // `cut`: the app is killed when it says that it has reached the point.
  async phase(label,{pictures='',background=false}={},event=()=>{}){
   let app,cut;
   if(client)await this.unlink();
   const extra={...(win||background?{SKIFF_TEST_BACKGROUND:'1'}:{}),...(pictures?debug:{})};
   await x.phase((pictures?'shots+':'')+label,{extra,timeout:90000,onApp:a=>{app=a},progress:e=>{
    if(e.cut){cut=e.cut;app.kill('SIGKILL')}
    if(e.capture){if(pictures)shots(x.base,pictures,e.capture).catch(e=>console.log('no picture',String(e)));return}
    event(e)
   }}).catch(e=>{if(!cut)throw e});
   return cut||null
  },
  stopDaemon:()=>x.stopDaemon(),
  // Files of this device that have the word: its daemon's and its window's.
  // WebKit keeps the latter elsewhere, under an id of the profile (main.rs).
  async holds(word){
   const dirs=[x.base];if(win)await sleep(2500);
   if(process.platform==='darwin'){
    const hash=seed=>{let h=seed;for(const b of Buffer.from(path.join(x.base,'webview')))h=BigInt.asUintN(64,(h^BigInt(b))*0x100000001b3n);const out=Buffer.alloc(8);out.writeBigUInt64LE(h);return out};
    const id=Buffer.concat([hash(0xcbf29ce484222325n),hash(0x84222325cbf29ce4n)]).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/,'$1-$2-$3-$4-');
    dirs.push(path.join(require('node:os').homedir(),'Library','WebKit','skiff','WebsiteDataStore',id))
   }
   return dirs.flatMap(dir=>fs.readdirSync(dir,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>path.join(e.parentPath,e.name)).filter(at=>!at.startsWith(path.join(x.base,'bin')+path.sep)))
    .filter(at=>{const data=fs.readFileSync(at);return ['utf8','utf16le'].some(as=>data.includes(Buffer.from(word,as)))}).map(at=>path.basename(at))
  },
  left:()=>left(x.id),
  async stop(){await this.unlink();await copy.drop();await x.cleanup()}
 }
}

const written=['원격 첫 요청','원격 긴 작업 [until:p]','다 고침','나','끊긴 동안','원격 닫기 전 [until:q]','뷰어 없이','오프라인 새 대화','둘째 지시','셋째 지시'];
const taken=['가','취소할 지시'];
// One run: ten requests, two of them written before a restart of the viewer,
// two cancelled ones and two conversations.
async function scenario(home,away,{options={},log=()=>{}}={}){
 const until=async(f,label)=>{for(let i=0;i<300;i++){if(await f())return;await sleep(50)}throw Error(label+' '+(await home.asked()).length)};
 const phase=async label=>{
  let work=Promise.resolve();
  log(label,'app starts');
  try{
   return await away.phase(label,options,e=>{
    log(label,e.diag??e);
    work=work.then(async()=>{
     if(e.gate)await home.gate(e.gate);
     if('offline' in e){await home.offline(e.offline);log(label,'host '+(e.offline?'drops connections':'accepts connections'))}
    })
   })
  }finally{await work;log(label,'app ended, provider calls '+(await home.asked()).length)}
 };
 await away.start(await home.start());
 await phase('peer-catalog');
 await away.stopDaemon();log('viewer daemon stopped');
 await home.gate('q');await until(async()=>(await home.asked()).includes('뷰어 없이'),'the host goes on without its viewer');
 await phase('peer-two');await away.stopDaemon();log('viewer daemon stopped');
 assert.ok(!(await home.asked()).includes('오프라인 새 대화'));
 await phase('peer-three');
 const all=await home.asked(),counts=Object.fromEntries(written.map(text=>[text,all.filter(x=>x===text).length]));
 const result={requests:all.length,once:Object.values(counts).filter(n=>n===1).length,twice:all.length-new Set(all).size,
  cancelled:all.filter(x=>taken.includes(x)).length,missing:written.filter(x=>!all.includes(x)).length,conversations:await home.sessions(),order:JSON.stringify(all)===JSON.stringify(written)};
 assert.ok(await home.alive());
 assert.deepEqual(result,{requests:10,once:10,twice:0,cancelled:0,missing:0,conversations:2,order:true});
 return result
}
// The app is killed on the way from a conversation that was written offline
// to the one the host made, and opened again. docs/45 has the points.
// `late` is no kill: a list from before the conversation arrives after it.
const points=['accepted','named','before','during','saved','undeleted','deleted','followed','late'];
async function cuts(home,away,which=points,{options={}}={}){
 const events=e=>{
  if(e.gate)home.gate(e.gate);
  if('offline' in e)home.offline(e.offline)
 };
 await away.start(await home.start());
 await away.phase('peer-join-catalog',options,events);
 for(const [i,point] of which.entries()){
  await home.offline(true);
  await away.phase('peer-away:'+point,options,events);await away.stopDaemon();
  const late=point==='late';
  assert.equal(await away.phase((late?'peer-late:':'peer-cut:')+point,options,events),late?null:point,'reached');await away.stopDaemon();
  await away.phase('peer-after:'+point,options,events);await away.stopDaemon();
  const ran=home.asked().filter(x=>x.endsWith(' '+point));
  assert.deepEqual(ran,['하나','둘','셋'].map(x=>x+' '+point),point);
  assert.equal(await home.sessions(),i+1,'one conversation for '+point);
  console.log((late?'List from before':'Killed at "'+point+'"')+': one conversation, three requests, each once and in order')
 }
}
// Unpaired with messages of this device waiting, and their removal failed.
// `kept`: the window went on for a while. `killed`: it ended at once.
async function unpaired(home,away,{options={}}={}){
 const events=e=>{
  if(e.gate)home.gate(e.gate);
  if('offline' in e)home.offline(e.offline)
 };
 await away.start(await home.start());
 await away.phase('peer-join-catalog',options,events);
 for(const point of ['kept','killed']){
  assert.equal(await away.phase('peer-unpair:'+point,options,events),point);await away.stopDaemon();
  away.code(await home.invite());
  await away.phase('peer-again:'+point+'-catalog',options,events);await away.stopDaemon();
  assert.deepEqual(home.asked().filter(x=>x.endsWith(' '+point)),['먼저 '+point,'해제 후 '+point],point);
  console.log('Unpaired, '+point+', and paired again: nothing from before ran, the new request ran once')
 }
}
// A request at the other computer whose plan is used up (docs/39 F9).
async function limited(home,away,{options={}}={}){
 const events=e=>{
  if(e.gate)home.gate(e.gate);
  if(e.limit)home.limit(e.limit);
  if(e.split)home.split(e.split);
  if('offline' in e)home.offline(e.offline)
 };
 await away.start(await home.start());
 home.limit('full');home.gate('hand.claude');
 await away.phase('peer-join-catalog',options,events);await away.stopDaemon();
 await away.phase('peer-limit',options,events);
 assert.deepEqual([home.by('빌드 [work]'),home.by('배포 [work]')],[['codex','codex'],['codex','claude']]);
 assert.equal(home.asked().filter(x=>x==='화면 정리').length,1,'a worker that is done is not made again');
 const heard=JSON.parse(home.told('정리 [limit:next]').match(/^\{.*"workers":.*\}$/m)[0]).workers;
 assert.deepEqual(heard.map(w=>[w.name,w.state,w.task]),[['W1','완료','화면 정리'],['W2','중단','API 연결 [until:crew]']]);
 assert.equal(await home.sessions(),1)
}
// Run in either direction. The real native window and the paired daemon use
// different private profiles. Only the computer running these turns knows
// the test models. No accounts or installed CLIs are involved.
async function modelScenario(home,away,{options={},log=()=>{}}={}){
 const models={
  codex:[{id:'gpt-test',name:'GPT Test',efforts:['low','medium','high','xhigh']}],
  claude:[{id:'test-claude',name:'Test Claude',efforts:['low','high','max']}],
  antigravity:['low','high','xhigh'].map(level=>({id:'gemini-4-neon-'+level,name:'Neon ('+level+')'}))
 };
 await away.start(await home.start({},models));
 let gate=Promise.resolve();
 await away.phase('peer-models-catalog',options,e=>{
  log(e.diag??e);
  if(e.gate==='graph')gate=home.gate('graph')
 });
 await gate;
 await away.stopDaemon();
 await away.phase('peer-models-back',options,e=>log(e.diag??e));
 const calls=(await home.calls()).filter(c=>c.prompt);
 const expected=[
  ['codex','gpt-test','low'],['codex','gpt-test','xhigh'],
  ['claude','test-claude','high'],['claude','test-claude','max'],
  ['antigravity','gemini-4-neon-low',null],['antigravity','gemini-4-neon-xhigh',null],
  ['codex','gpt-test','medium']
 ];
 assert.deepEqual(calls.map(c=>[c.provider,c.model,c.effort]),expected);
 for(const i of [0,2,4]){
  assert.equal(calls[i].session,calls[i+1].session);
  assert.ok(calls[i+1].prior)
 }
 assert.equal(calls[6].session,calls[0].session);
 assert.equal(await home.sessions(),3);
 return {providers:3,requests:calls.length,resumed:true}
}
module.exports={host,viewer,scenario,modelScenario,cuts,unpaired,limited,plan,points,lines,sleep,wake,left};
