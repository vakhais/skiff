'use strict';
// Two native installs, each with its own temporary profile and signed update.
// Run in the isolated staging directories described in docs/48-update-validation.md.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {randomUUID,createHash}=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const win=process.platform==='win32',role=win?'Windows':'Mac',peer=win?'Mac':'Windows';
const [exchange,port,first='Windows',option]=process.argv.slice(2),home=fs.realpathSync(__dirname);
const check=(ok,label)=>{if(!ok)throw Error(label)};
check(/^skiff-compat[.-][A-Za-z0-9]+$/.test(path.basename(home)),'use a staged test copy');
check(/^\/private\/tmp\/skiff-compat\.[a-zA-Z0-9]+\/sync-[a-z0-9]+$/.test(exchange)&&/^45\d{3}$/.test(port),'test exchange or port');
check(['Windows','Mac'].includes(first),'update order');
check(option===undefined||option==='--offline','unknown option');
const id=randomUUID(),parent=fs.realpathSync.native(os.tmpdir()),base=path.join(parent,'skiff-restart-'+id);
const here=(...parts)=>path.join(base,...parts),file=(...parts)=>path.join(home,'packages',...parts);
const folder=win?'Skiff':'Skiff.app',dest=here('install',folder);
const main=win?'Skiff.exe':'Contents/MacOS/Skiff',service=win?'skiffd.exe':'Contents/MacOS/skiffd';
const exe=path.join(dest,main),endpoint=here('registry.daemon.json'),verified=here('registry.verified');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8')),sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const {old:oldVersion,next:nextVersion}=read(file('versions.json'));
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),log=(...a)=>console.log(role,...a);
const opts={windowsHide:true,encoding:'utf8',timeout:20000,stdio:['pipe','pipe','pipe']};
const ssh=(command,input)=>cp.execFileSync('ssh',['-o','BatchMode=yes','-o','ConnectTimeout=6','skiff-mac',command],{...opts,input});
function signal(stage,data='1'){
 const f=exchange+'/'+role+'-'+stage;
 if(win)ssh('umask 077; cat > '+f+'.tmp && mv '+f+'.tmp '+f,data);
 else{fs.writeFileSync(f+'.tmp',data,{mode:0o600,flag:'wx'});fs.renameSync(f+'.tmp',f)}
}
function receive(stage){
 const f=exchange+'/'+peer+'-'+stage,stop=exchange+'/'+peer+'-error';
 const s=win?ssh('if test -f '+stop+';then printf abort; elif test -f '+f+';then cat '+f+';fi'):
  fs.existsSync(stop)?'abort':fs.existsSync(f)?fs.readFileSync(f,'utf8'):'';
 check(s!=='abort','other machine stopped at '+stage);
 return s
}
async function wait(f,label,ms=75000,delay=180){
 const end=Date.now()+ms;
 do{const value=await f();if(value)return value;await sleep(delay)}while(Date.now()<end);
 throw Error('timeout '+label)
}
const barrier=async(stage,data)=>{signal(stage,data);return wait(()=>receive(stage),stage,120000,650)};
const dbPath=here('host-test.db');
function query(sql){
 const db=new DatabaseSync(dbPath,{readOnly:true,timeout:3000});
 try{return db.prepare(sql).all()}finally{db.close()}
}
function maybe(p){
 try{return read(p)}catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)return;throw e}
}
function status(){
 if(!fs.existsSync(dbPath))return;
 try{
  const v=query("SELECT value FROM docs WHERE key='upgrade-profile-marker'")[0];
  return v&&JSON.parse(v.value)
 }catch(e){if(/no such table|database is locked/.test(e.message))return;throw e}
}
async function ready(test,label,ms){
 return wait(()=>{
  const report=status();
  if(report?.stage==='failed')throw Error('window '+report.reason);
  return report&&test(report)&&report
 },label,ms)
}
async function op(action){
 const cmd=here('catalog.test'),seq=randomUUID();
 check(!fs.existsSync(cmd),'unconsumed '+action);
 fs.writeFileSync(cmd+'.tmp',JSON.stringify({op:action,seq}),{flag:'wx'});
 fs.renameSync(cmd+'.tmp',cmd);
 const result=await ready(r=>r.seq===seq,action);
 check(result.stage===(action==='update'?'installing':action==='close'?'closing':'done'),'unexpected '+action);
 return result.result
}
async function rpc(args,kind='remote'){
 const {port,token}=read(endpoint),id=randomUUID(),socket=new WebSocket('ws://127.0.0.1:'+port);
 let timer;
 try{return await new Promise((resolve,reject)=>{
  timer=setTimeout(()=>reject(Error('timeout '+args.op)),20000);
  socket.onopen=()=>socket.send(JSON.stringify({hello:{token}}));
  socket.onmessage=e=>{
   const m=JSON.parse(e.data);
   if(m.welcome)socket.send(JSON.stringify({cmd:{kind,args,id}}));
   if(m.reply?.id===id){
    const value=m.reply.result;
    if(!value||value.error)reject(Error('daemon '+args.op));else resolve(value)
   }
  };
  socket.onclose=socket.onerror=()=>reject(Error('socket '+args.op))
 })}finally{clearTimeout(timer);socket.close()}
}
const tools=args=>rpc(args,'tools');
async function seedTools(){
 const {owner,profiles}=await tools({op:'catalog'});
 check(owner&&!profiles.length,'unexpected tool profiles');
 const repo=Object.keys(read(here('registry.json')).projects)[0];
 const base={enabled:true,environment:'development',repos:[repo],main:true,workers:false};
 for(const profile of [
  {...base,name:'Terminal',driver:'local'},
  {...base,name:'Reader',driver:'postgres',address:'127.0.0.1',port:55439,database:'sample',login:'reader'}
 ]){
  const saved=await tools({op:'save',owner,id:randomUUID(),revision:0,profile});
  check(saved.revision===1,'save tool profile');
 }
}
async function savedTools(){
 const {owner,profiles}=await tools({op:'catalog'});
 check(profiles.length===2&&profiles.some(x=>x.profile.driver==='postgres')&&profiles.some(x=>x.profile.driver==='local'),'tool profiles');
 return {owner,profiles:profiles.map(({id,revision,profile})=>({id,revision,profile})).sort((a,b)=>a.id.localeCompare(b.id))}
}
// Read directly through the other daemon as well as the window. Never count a
// cached conversation as proof that the pairing still authenticates.
async function fresh(id){
 const ask=request=>rpc({op:'rpc',id,request});
 const rooms=(await ask({op:'list'})).rooms.filter(r=>r.session);
 check(rooms.length===3,'fresh remote catalog');
 const result=[];
 for(const [name,count] of [['active',2],['long',65],['archive',2]]){
  const room=rooms.find(r=>r.name===peer+' '+name);
  check(room,'missing remote '+name);
  const data=await ask({op:'sync',session:room.id,start:room.start,from:0,historyAfter:0});
  check(data.history?.length===count,'fresh history '+name);
  check(!JSON.stringify(data).includes('저장한 초안'),'remote received draft');
  result.push({id:room.id,name:room.name,provider:room.provider,turns:data.history.map(({prompt,text},i)=>{
   const tag=room.name+' #'+(i+1);
   check(prompt==='질문 '+tag&&text?.includes('답변 **'+tag+'**'),'fresh turn '+name);
   return [prompt,text]
  })})
 }
 return result
}
const installed=slot=>{
 for(const rel of [main,service,...(win?['WebView2Loader.dll','desktop-guide.md']:['Contents/Info.plist'])])
  check(sha(path.join(dest,rel))===sha(file(slot,folder,rel)),'installed bytes '+rel);
 if(!win)cp.execFileSync('codesign',['--verify','--strict','--deep',dest],opts)
};
const env={...process.env,SKIFF_RESTART_TEST:id,SKIFF_TEST_BACKGROUND:'1',SKIFF_UPDATE_TEST:'1',SKIFF_DAEMON_TEST:'1',
 SKIFF_UPDATE_FIXTURE:here('feed'),SKIFF_TEST_PEER_PORT:port,SKIFF_TEST_PHASE:role+'-catalog',
 WEBVIEW2_USER_DATA_FOLDER:here('webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-timer-throttling'};
delete env.SKIFF_REAL_PROVIDERS;
// main.rs test_store() creates a named WebKit profile outside the fixture.
// Derive only this run's ID. Never enumerate or clear the default data store.
function webkitStore(){
 if(win)return;
 const hash=seed=>{
  for(const byte of Buffer.from(env.WEBVIEW2_USER_DATA_FOLDER))seed=BigInt.asUintN(64,(seed^BigInt(byte))*0x100000001b3n);
  const out=Buffer.alloc(8);out.writeBigUInt64LE(seed);return out
 };
 const uuid=Buffer.concat([hash(0xcbf29ce484222325n),hash(0x84222325cbf29ce4n)]).toString('hex')
  .replace(/^(.{8})(.{4})(.{4})(.{4})/,'$1-$2-$3-$4-');
 const root=path.join(os.homedir(),'Library','WebKit','local.skiff.workspace','WebsiteDataStore');
 const dir=path.join(root,uuid);
 check(!fs.existsSync(dir),'WebKit test ID already exists');
 return async()=>{
  if(!fs.existsSync(dir))return;
  check(path.dirname(dir)===root&&fs.realpathSync.native(dir)===dir,'WebKit test profile path');
  await fs.promises.rm(dir,{recursive:true,maxRetries:5,retryDelay:300});
  check(!fs.existsSync(dir),'WebKit test profile still present');
  log('removed isolated WebKit store')
 }
}
const live=pid=>{try{process.kill(pid,0);return true}catch(e){if(e.code==='ESRCH')return false;throw e}};
const seen=new Set();
async function identify(version,previous){
 const info=await wait(()=>{
  if(status()?.stage==='failed')throw Error('window failed before native boot');
  const app=maybe(verified),daemon=maybe(endpoint);
  return app?.version===version&&daemon?.pid&&daemon.pid!==previous?.daemon&&app.pid!==previous?.app&&{app:app.pid,daemon:daemon.pid}
 },'native boot '+version);
 check(Object.values(info).every(pid=>Number.isSafeInteger(pid)&&pid>0&&live(pid)&&!seen.has(pid)),'new processes');
 for(const pid of Object.values(info))seen.add(pid);
 if(previous)await wait(()=>!live(previous.app)&&!live(previous.daemon),'old processes',12000);
 const r=await ready(r=>r.stage==='ready'&&r.version===version,'webview '+version);
 check(r.stored===(version!==oldVersion),'WebView storage continuity');
 log(version,'window and daemon started',info.app,info.daemon);
 return info
}
function launch(){
 const app=cp.spawn(exe,[],{cwd:base,env,windowsHide:true,stdio:'ignore'});
 check(app.pid,'app launch');return app
}
async function stop(pid,relative){
 if(!Number.isInteger(pid)||pid<1||!live(pid))return;
 const expected=path.join(dest,relative);
 const pathNow=win?cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new();(Get-Process -Id '+pid+' -ErrorAction SilentlyContinue).Path;exit 0'],opts).trim():
  cp.spawnSync('ps',['-p',String(pid),'-o','comm='],opts).stdout.trim();
 if(!pathNow&&!live(pid))return;
 check(pathNow&&fs.realpathSync.native(pathNow)===fs.realpathSync.native(expected),'process identity');
 process.kill(pid,'SIGTERM');await wait(()=>!live(pid),'fixture shutdown',12000)
}
function files(){
 const projects={};
 for(const repo of ['api','web','solo']){
  const dir=here(repo);fs.mkdirSync(dir);
  cp.execFileSync('git',['init','-q','-b','main',dir],opts);
  fs.writeFileSync(path.join(dir,'README.md'),repo+' '+role+'\n');
  projects[randomUUID()]={path:path.toNamespacedPath(fs.realpathSync.native(dir)),level:repo==='solo'?2:4}
 }
 fs.writeFileSync(here('registry.json'),JSON.stringify({version:2,projects}),{flag:'wx'});
 fs.cpSync(file('feed'),here('feed'),{recursive:true});
 fs.mkdirSync(here('install'));fs.cpSync(file('old',folder),dest,{recursive:true});
 installed('old')
}
function disk(){
 const registry=read(here('registry.json'));
 const stored=query("SELECT value FROM docs WHERE key='skiff-smoke-v2'")[0];
 check(stored,'missing isolated workspace document');
 const app=JSON.parse(stored.value);
 const messages=query('SELECT session,pos,run,body FROM session_messages ORDER BY session,pos');
 const remote=JSON.parse(query("SELECT value FROM meta WHERE key='remote-v1'")[0].value);
 for(const d of Object.values(remote.devices))delete d.last;
 const {seed,alias,devices,peers,computer,excluded,private:privateIds}=remote;
 check(Object.keys(peers).length===1&&Object.keys(devices).length===1&&!!seed&&computer&&alias==='QA '+role,'stored pair');
 const named=Object.values(peers)[0];
 check(named.namePinned===true&&named.name==='Pinned '+peer,'pinned peer alias');
 const tools=query('SELECT id,revision,profile,credential_ref FROM tool_connections ORDER BY id');
 check(tools.length===2,'stored tool profiles');
 check(Object.keys(registry.projects).length===3&&app.repoGroups?.[0]?.ids?.length===2,'stored repositories');
 check(messages.length===140,'stored message count '+messages.length);
 check(!query('SELECT * FROM active_turns').length&&!query('SELECT * FROM approvals').length,'not idle');
 check(query('PRAGMA quick_check')[0].quick_check==='ok','SQLite integrity');
 return {registry,theme:app.theme,keys:app.keys,groups:app.repoGroups,messages,tools,
  pairing:{seed,alias,devices,peers,computer,excluded,privateIds}}
}
// Compare all existing keys. An upgrade may introduce new defaults. Do not
// print private values, names of peers or any token, even on assertion failure.
function compare(before,after,field){
 if(Array.isArray(before))check(Array.isArray(after)&&before.length===after.length,'size '+field);
 if(before!==null&&typeof before==='object'){
  check(after&&typeof after==='object','type '+field);
  for(const [k,v] of Object.entries(before))
   compare(v,after[k],field+'.'+(/^[A-Za-z_]{1,24}$|^\d+$/.test(k)?k:'entry'))
 }else check(before===after,'changed '+field)
}
async function pair(){
 const invite=await rpc({op:'invite'});check(invite.token,'invite');
 const token=await barrier('invite',invite.token);
 const joined=await rpc({op:'join',token,name:'Pinned '+peer});
 check(joined.id,'paired');
 await barrier('joined');
 const s=await rpc({op:'status'}),device=Object.keys(s.devices)[0];
 check(device&&Object.keys(s.peers).length===1,'mutual pairing');
 await rpc({op:'scope',device,excluded:[],gitRead:false,fileRead:false,browserAccess:false,directTools:false});
 await barrier('restricted');
 const d=(await rpc({op:'status'})).devices[device];
 check([d.gitRead,d.fileRead,d.browserAccess,d.directTools].every(v=>v===false),'test restrictions');
 log('paired once, with pinned name and restricted tools')
}
async function update(old){
 await op('update');
 const now=await identify(nextVersion,old);
 installed('current');
 await wait(()=>fs.readdirSync(here('install')).length===1,'installer stage cleanup',15000);
 const entries=fs.readFileSync(here('update.jsonl'),'utf8').trim().split(/\r?\n/).map(s=>JSON.parse(s));
 const events=entries.map(e=>e.event);
 check(entries.find(e=>e.event==='prepare')?.pid===old.app&&entries.find(e=>e.event==='restart_ack')?.pid===now.app,'updater process identity');
 let pos=-1;
 for(const event of ['prepare','download_signature','download_zip','verify_signature','extract','prepared','save','sync','daemon_stop','helper_started','restart_ack']){
  pos=events.indexOf(event,pos+1);check(pos>=0,'update log '+event)
 }
 check(!events.some(x=>/rolled_back|invalid_signature|install_blocked|failed/.test(x)),'unsuccessful update');
 await op('current');
 log('old updater verified, replaced, restarted and acknowledged, lock retries',events.filter(e=>e==='lock_busy').length);
 return now
}
async function shutdown(old){
 await op('close');await wait(()=>!live(old.app),'window close',15000);
 await stop(old.daemon,service);
 fs.unlinkSync(verified)
}
async function reopen(old){
 const child=launch(),now=await identify(nextVersion,old);
 check(child.pid===now.app,'cold process');return now
}
async function run(){
 const cleanWebKit=webkitStore();
 fs.mkdirSync(base,{mode:0o700});
 let child;
 try{
  files();child=launch();
  let instance=await identify(oldVersion);
  check(child.pid===instance.app,'starting old');
  await op('seed');await seedTools();await pair();
  const other=await op('paired'),before=await op('snapshot'),original=disk();
  const liveBaseline=await fresh(other.peer),profiles=await savedTools();
  check(other.rooms.length===3&&before.groups.length===2&&before.marker&&before.settings.auto==='off','nonempty samples');
  check(before.settings.appearance==='Tiled'&&before.settings.keys.search==='Ctrl+Shift+F'&&before.settings.trees[0]===279,'nondefault settings');
  check(before.sessions.every(s=>s.mode===2&&s.thread&&s.model),'mode and model');
  log('baseline: 140 messages, 4 drafts, archive, private chat, 2 projects, 3 repositories');
  const verify=async label=>{
   compare(other,await op('paired'),label+'.peer');
   compare(liveBaseline,await fresh(other.peer),label+'.live');
   compare(profiles,await savedTools(),label+'.tools');
   compare(before,await op('snapshot'),label+'.window');
   compare(original,disk(),label+'.disk');
   log('verified',label,'in native view, SQLite, project registry, 2 tools and 69 live remote turns');
   await barrier(label)
  };
  await barrier('baseline');
  if(first===role)instance=await update(instance);
  await barrier('one');
  await verify('mixed');
  // The second machine may update while the first is unavailable. Stop
  // only the isolated peer, leaving the OS, VPN and real desktop untouched.
  if(option==='--offline'){
   if(first===role)await shutdown(instance);
   await barrier('away')
  }
  if(first!==role)instance=await update(instance);
  if(option==='--offline'){
   if(first!==role){
    compare(original,disk(),'offline.disk');
    compare(profiles,await savedTools(),'offline.tools');
    compare(before,await op('snapshot'),'offline.window');
    log('verified local data and pairing with peer offline')
   }
   await barrier('awayVerified');
   if(first===role)instance=await reopen(instance)
  }
  await barrier('both');
  await verify('upgraded');
  await shutdown(instance);instance=await reopen(instance);
  await barrier('cold');
  await verify('reopened');
  await shutdown(instance);
  check([...seen].every(pid=>!live(pid)),'fixture still running');
  log('passed, no surviving app or daemon PID')
 }catch(e){
  try{signal('error')}catch{}
  throw e
 }finally{
  await stop(maybe(verified)?.pid,main);
  if(child?.pid&&live(child.pid))await stop(child.pid,main);
  await stop(maybe(endpoint)?.pid,service);
  check(path.dirname(base)===parent&&path.basename(base)==='skiff-restart-'+id&&fs.realpathSync.native(base)===base,'profile path');
  if(win)await sleep(2500);
  await fs.promises.rm(base,{recursive:true,force:true,maxRetries:12,retryDelay:300});
  await cleanWebKit?.()
 }
}
run().catch(e=>{console.error(role,e.code||e.message);process.exitCode=1});
