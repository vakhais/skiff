'use strict';
// Opt-in two-device test. Run in a disposable checkout on Windows and macOS.
// Build PEER_BROWSER on both, set SKIFF_QA_MAC_ROOT, then, on Windows:
// node tests/native/browser-peer.cjs <host-lab-port> outage codex claude antigravity
// SKIFF_QA_MAC_HOST=1 reverses direction. Use a Lab port unused on the viewer.
// Only explicit provider names start subscription turns. Never reuse real data.
const assert=require('node:assert/strict'),cp=require('node:child_process'),fs=require('node:fs');
const path=require('node:path'),{randomUUID}=require('node:crypto');
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const models={codex:null,claude:'haiku',antigravity:'gemini-4-neon-high'};
const win=process.platform==='win32';
const [arg,...cases]=process.argv.slice(2);
const mark=cases[0]==='--mark';if(mark)cases.shift();
const reuse=cases[0]==='--reuse';if(reuse)cases.shift();
if(cases.some(c=>c in models))process.env.SKIFF_REAL_PROVIDERS='1';
let gate;
const reverse=process.env.SKIFF_QA_MAC_HOST==='1',hosting=win!==reverse;
const port=Number(win?arg:process.env.SKIFF_QA_LAB_PORT);
const hostName=reverse?'Mac QA':'Windows QA';
let dir,macJob,log='',code;
const signal=text=>{
 if(win)ssh('umask 077; cat >> '+dir+'/signals',text+'\n');
 console.log(text)
};
const recovery=cases[0]==='draft';
const names=cases.map(k=>['expiry','outage','draft'].includes(k)?'manual':k);
const family=k=>k.replace(/-worker$/,'');
const workers=names.some(k=>k.endsWith('-worker'));
assert.ok(cases.length&&cases.every(k=>['manual','expiry','outage','draft'].includes(k)||Object.hasOwn(models,family(k)))&&new Set(names).size===names.length);
const ssh=(line,input)=>cp.execFileSync('ssh',['-o','BatchMode=yes','-o','ConnectTimeout=8','skiff-mac',line],{input,windowsHide:true,encoding:'utf8',timeout:30000,stdio:['pipe','pipe','pipe']}).trim();
const until=async(fn,sec,label)=>{
 for(const end=Date.now()+sec*1000;Date.now()<end;){
  const result=await fn();if(result)return result;await sleep(180)
 }
 throw Error('Timeout '+label)
};
async function isolated(fn){
 const x=fixture(),dir=path.join(x.base,'repo'),registry=path.join(x.base,'registry.json');
 let daemon,client;
 try{
  fs.mkdirSync(dir);
  x.register([dir]);
  const repo=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects)[0];
  daemon=cp.spawn(path.join(x.base,'bin',win?'skiffd.exe':'skiffd'),[registry],{
   // A failed viewer can force-stop the daemon before the profile guard runs.
   // Keep disposable browser data inside the fixture even in that case.
   env:{...process.env,TMPDIR:x.base,TEMP:x.base,TMP:x.base,SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:x.id},cwd:x.base,windowsHide:true,stdio:'ignore'
  });
  client=await connect(x.base,daemon.pid,{toolsErrors:true});
  await fn(x,client,repo);
  if(hosting)assert.deepEqual(fs.readdirSync(dir).filter(f=>!['.claude','.gemini','.codex'].includes(f)),[])
 }finally{
  client?.socket.close();
  if(daemon&&daemon.exitCode===null&&!fs.existsSync(path.join(x.base,'registry.daemon.json')))daemon.kill();
  await x.cleanup()
 }
}
async function viewer(x,{cmd}){
 const file=dir+'/pair';
 const raw=await until(()=>{
  if(code!==undefined)throw Error('Host failed before pairing');
  if(win)return ssh('if test -f '+file+'; then cat '+file+' && rm -f '+file+'; fi');
  if(!fs.existsSync(file))return;
  const value=fs.readFileSync(file,'utf8');fs.unlinkSync(file);return value
 },35,'test invitation');
 const invitation=JSON.parse(raw);
 assert.equal(invitation.port,port);
 const address='http://127.0.0.1:'+invitation.port+'/';
 assert.equal(await fetch(address,{redirect:'manual',signal:AbortSignal.timeout(1200)}).then(()=>true,()=>false),false,'Lab must be available only on the host');
 const {id}=await cmd('remote',{op:'join',token:invitation.token,name:hostName,device:win?'Windows QA':'Mac QA'});
 const rpc=request=>cmd('remote',{op:'rpc',id,request});
 const {rooms}=await rpc({op:'list'});
 assert.equal(rooms.length,names.length+Number(workers));
 const {id:session,start,browserAccess,directTools}=rooms[0];
 assert.ok(browserAccess&&directTools);
 const list=()=>rpc({op:'browser',session,start,action:'list'});
 await list();
 signal('BROWSER-QA gated');
 await until(async()=>{const r=(await rpc({op:'list'})).rooms[0];return r?.browserAccess&&!r.directTools},35,'browser-only permission');
 const profiles=await list();
 assert.deepEqual(profiles.connections.map(c=>c.name),['Browser Lab']);
 assert.ok(!JSON.stringify(profiles).includes('127.0.0.1'));
 await assert.rejects(()=>rpc({op:'browser',session,start:start-1,action:'list'}));
 // A static Lab page should not resend the same pixels on each poll.
 if(cases.includes('outage')){
  const {connection,revision}=profiles.connections[0];
  const send=(action,fields)=>rpc({op:'browser',session,start,action,connection,revision,confirmed:true,...fields});
  const {page,control}=await send('open',{width:1260,height:800});
  const frames=[];
  let previous;
  try{
   for(let i=0;i<4;i++){
    await sleep(i?1800:400);
    const begin=Date.now(),v=await send('frame',{page,control,previous});
    assert.ok(v.content&&v.width===1260&&v.height===800);
    assert.equal(Boolean(v.jpeg),previous!==v.content);
    frames.push({ms:Date.now()-begin,bytes:Buffer.byteLength(JSON.stringify(v)),pixels:!!v.jpeg});
    previous=v.content
   }
   assert.ok(frames.some(f=>!f.pixels));
   console.log('Static frame replies',JSON.stringify(frames))
  }finally{await send('close',{page,control})}
 }
 const run=label=>x.phase(label,{
  timeout:60000+cases.length*255000,extra:{SKIFF_TEST_BACKGROUND:'1'},
  progress:({stage})=>{
   if(win&&['drop-socket','offline-cleared','reconnected','revoked'].includes(stage))signal(stage)
  }
 });
 const first=recovery?await run('draft-ready'):null;
 const checks=await run(recovery?'draft-restart':cases.map(k=>k==='manual'&&!mark&&!reuse?'manual-'+port:mark?'mark-'+k:reuse?'reuse-'+k:k).join('@'));
 if(recovery)assert.deepEqual(checks.find(c=>c.stage==='draft-restored').pixels,first.find(c=>c.stage==='draft-ready').pixels);
 for(const k of names)assert.ok(checks.some(c=>c.stage===k+'-ok'),k+' result');
 await until(async()=>!(await list()).pages.length,10,'browser reclamation');
 signal('BROWSER-QA passed')
}
async function host(x,{cmd,events,owner},root){
 const lab=await fetch('http://127.0.0.1:'+port+'/',{redirect:'error',signal:AbortSignal.timeout(4000)});
 assert.ok(lab.ok&&(await lab.text()).includes('<title>Skiff Lab</title>'),'Expected Skiff Lab');
 const remote=(op,rest={})=>cmd('remote',{op,...rest});
 if(reuse)gate=await require('./browser-gate.cjs')(port);
 const profile={environment:'development',driver:'http',address:'127.0.0.1',port:gate?.port||port,repos:[root],
  enabled:true,main:true,workers:true,automation:true,shared:true,overrides:{interact:'auto',submit:'ask',capture:'auto'}};
 for(const peerBrowser of [false,true]){
  await cmd('tools',{op:'save',owner,id:randomUUID(),revision:0,profile:{...profile,peerBrowser,name:peerBrowser?'Browser Lab':'Private Lab',shared:peerBrowser}})
 }
 const scope='p:'+randomUUID(),target=randomUUID(),group='Lab';
 const parent=randomUUID();
 const items=names.map((key,position)=>{
  const provider=key==='manual'?'codex':family(key);
  const child=key.endsWith('-worker');
  return {id:randomUUID(),scope,target,name:'Lab '+key,position,provider,model:models[provider],parent:child?parent:null,worker:child?'W'+(position+1):null}
 });
 if(workers)items.push({id:parent,scope,target,name:'Lab parent',position:items.length,provider:'codex',parent:null});
 await remote('catalog',{version:2,enable:true,items,history:[],targets:[{id:target,group,scope,root,name:'Lab Web',repoCount:1,choices:items.map(({provider,model})=>({provider,model}))}]});
 assert.equal((await remote('status')).rooms.length,items.length);
 const {token}=await remote('invite');
 assert.ok(token);
 let granted=false,device,fault=0;
 const file=path.join(x.base,'registry.offline');
 const active=new Set(),runs=new Map();
 try{
  const data=JSON.stringify({port,token});
  if(win)ssh('umask 077; cat > '+dir+'/pair.tmp && mv '+dir+'/pair.tmp '+dir+'/pair',data);
  else{
   fs.writeFileSync(dir+'/pair.tmp',data,{mode:0o600,flag:'wx'});
   fs.renameSync(dir+'/pair.tmp',dir+'/pair')
  }
  await until(async()=>{
   if(!win&&fs.existsSync(dir+'/signals')){
    log=fs.readFileSync(dir+'/signals','utf8');
    if(log.includes('BROWSER-QA abort'))code=1;
    else if(log.includes('BROWSER-QA passed'))code=0
   }
   if(!granted&&log.includes('BROWSER-QA gated')){
    const devices=Object.keys((await remote('status')).devices);
    assert.equal(devices.length,1);
    device=devices[0];
    await remote('scope',{device,excluded:[],browserAccess:true,directTools:false});
    granted=true;console.log(hostName+' authorized browser only')
   }
   if(recovery||cases.includes('outage')){
    if(fault===0&&log.includes('drop-socket')){fs.writeFileSync(file,'drop',{flag:'wx'});fault++}
    if(fault===1&&log.includes('offline-cleared')){fs.unlinkSync(file);fault++}
    if(fault===2&&log.includes('reconnected')){await remote('scope',{device,excluded:[],browserAccess:false});fault++}
    if(fault===3&&log.includes('revoked')){await remote('scope',{device,excluded:[],browserAccess:true});fault++}
   }
   for(const e of events.splice(0)){
    const item=items.find(t=>t.id===e.session);
    if(!item||!e.run)continue;
    const b=e.body||{};
    if(b.prompt)active.add(e.run);
    if(b.done)active.delete(e.run);
    assert.ok(!JSON.stringify(b).includes('/9j/'),'frame in events');
    if(!b.toolLookup&&!b.done)continue;
    const key=item.name.slice(4);
    const row=runs.get(key)||{steps:[]};runs.set(key,row);
    if(b.toolLookup){
     const k=b.toolLookup;
     assert.equal(k.actor,item.parent?'worker':'main');
     row.steps.push(k.action||k.name);
     console.log(item.provider,k.actor,row.steps.at(-1))
    }
    if(b.done){
     const reply=b.done.result?.text||'';
     row.ok=!b.done.error&&(mark?/^(NW|NE|SW|SE)$/.test(reply.trim()):reply.includes('배송 일정 표시 조정')&&reply.includes('릴리스 노트 작성'));
     console.log(item.provider,'finished',{ok:row.ok,error:!!b.done.error,first:reply.includes('배송 일정 표시 조정'),second:reply.includes('릴리스 노트 작성')});

    }
   }
   return code!==undefined
  },110+cases.length*260,'peer browser');
  assert.equal(code,0,'Viewer QA status');
  assert.ok(granted&&log.includes('BROWSER-QA passed'));
  for(const name of names.filter(k=>k!=='manual')){
   const row=runs.get(name);
   assert.ok(row?.ok,name+' result');
   if(mark){assert.deepEqual(row.steps,[]);continue}
   assert.deepEqual(row.steps.filter(k=>!['list_connections','connection_status','inspect','wait','close'].includes(k)),reuse?['attach','click','fill','fill','capture']:['open','handoff','click','fill','fill','capture'])
  }
  if(recovery||cases.includes('outage'))assert.equal(fault,4);
  assert.equal(active.size,0);
  console.log('Paired Lab browser verified',hostName,cases.join(' '))
 }finally{
  for(const run of active)await cmd('cancel',{run}).catch(()=>{});
  if(active.size)await sleep(1000);
 }
}
async function main(){
 assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535);
 assert.ok(win||process.platform==='darwin');
 const mac=process.env.SKIFF_QA_MAC_ROOT,src=process.env.SKIFF_QA_MAC_SOURCE||mac+'/src';
 if(win)for(const folder of [mac,src])assert.ok(/^\/(private\/)?tmp\/[A-Za-z0-9_./-]+$/.test(folder)&&!folder.includes('..'),'Use isolated Mac source and target folders');
 dir=win?ssh('umask 077; mktemp -d /private/tmp/skiff-peer-web.XXXXXXXX'):arg;
 assert.match(dir,/^\/private\/tmp\/skiff-peer-web\.[A-Za-z0-9]+$/);
 try{
  if(win){
   const line=`cd ${src} && sh mac-gui.sh 'export CARGO_TARGET_DIR=${mac}/target SKIFF_QA_MAC_HOST=${reverse?'1':'0'} SKIFF_QA_LAB_PORT=${port}; node tests/native/browser-peer.cjs ${dir} ${mark?'--mark ':reuse?'--reuse ':''}${cases.join(' ')}'`;
   macJob=cp.spawn('ssh',['-o','BatchMode=yes','-o','ServerAliveInterval=10','skiff-mac',line],{windowsHide:true,stdio:['ignore','pipe','pipe']});
   for(const pipe of [macJob.stdout,macJob.stderr]){pipe.setEncoding('utf8');pipe.on('data',s=>{log+=s;process.stdout.write(s)})}
   macJob.once('close',v=>code=v??1)
  }
  await isolated(hosting?host:viewer);
  if(win){
   await until(()=>code!==undefined,25,'Mac fixture cleanup');
   assert.equal(code,0,'Mac QA status')
  }
 }finally{
  gate?.close();
  if(win){
   if(macJob?.exitCode===null&&code===undefined){
    if(reverse)signal('BROWSER-QA abort');
    await until(()=>code!==undefined,10,'stop peer').catch(()=>macJob.kill())
   }
   ssh('cd '+dir+' && rm -f pair pair.tmp signals && rmdir '+dir)
  }
 }
}
main().catch(e=>{console.error(String(e).slice(0,325),e.stack?.split('\n').find(s=>s.includes('browser-peer.cjs:'))||'');process.exitCode=1});
