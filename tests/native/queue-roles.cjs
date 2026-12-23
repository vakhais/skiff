'use strict';
// The two computers of the paired queue checks: one that runs the work, with
// its daemon and no window, and one with a window that writes the messages.
// queue-peer.cjs has both here. queue-devices.cjs puts one on another machine.
// The provider is a script. Only sample data, and nothing of it in a log.
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const {extra:debug,shots}=require('./shots.cjs');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const win=process.platform==='win32';

function host(){
 const x=fixture(),fake=path.join(x.base,'registry.fake'),fault=path.join(x.base,'registry.offline');
 let client,daemon;
 const calls=()=>fs.existsSync(path.join(fake,'calls'))?fs.readFileSync(path.join(fake,'calls'),'utf8').trim().split('\n').map(JSON.parse):[];
 return {
  async start(){
   fs.mkdirSync(fake);const dir=path.join(x.base,'app');fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'README.md'),'app\n');
   for(const args of [['init','-q'],['add','.'],['commit','-qm','sample']])
    cp.execFileSync('git',['-c','core.hooksPath='+path.join(x.base,'none'),'-c','user.name=Sample','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd:dir,stdio:'pipe',windowsHide:true});
   x.register([dir]);
   const registry=path.join(x.base,'registry.json'),root=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects)[0];
   daemon=cp.spawn(path.join(x.base,'bin',win?'skiffd.exe':'skiffd'),[registry],{env:{...process.env,SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:x.id},cwd:x.base,windowsHide:true,stdio:'ignore'});
   client=await connect(x.base,daemon.pid);
   const remote=(op,rest={})=>client.cmd('remote',{op,...rest});
   await remote('catalog',{version:2,enable:true,items:[],history:[],targets:[{id:randomUUID(),group:'Sample',scope:'p:'+randomUUID(),root,name:'app',repoCount:1,choices:[{provider:'codex',model:null}]}]});
   return (await remote('invite')).token
  },
  invite:async()=>(await client.cmd('remote',{op:'invite'})).token,
  gate:name=>fs.writeFileSync(path.join(fake,name),''),
  offline:on=>on?fs.writeFileSync(fault,'drop'):fs.rmSync(fault,{force:true}),
  asked:()=>calls().filter(c=>c.prompt).map(c=>c.prompt.split('\n').at(-1)),
  // Conversations of the daemon, whatever a window shows.
  sessions:async()=>(await client.cmd('remote',{op:'status'})).rooms.filter(r=>r.session).length,
  alive:()=>daemon.exitCode===null,
  async stop(){client?.socket.close();await x.cleanup()}
 }
}
function viewer(){
 const x=fixture();
 return {
  start(token){x.register([]);this.code(token)},
  code(token){fs.writeFileSync(path.join(x.base,'catalog.test'),token)},
  // `cut`: the app is killed when it says that it has reached the point.
  async phase(label,{pictures='',background=false}={},event=()=>{}){
   let app,cut;
   const extra={...(win||background?{SKIFF_TEST_BACKGROUND:'1'}:{}),...(pictures?debug:{})};
   await x.phase((pictures?'shots+':'')+label,{extra,timeout:90000,onApp:a=>{app=a},progress:e=>{
    if(e.cut){cut=e.cut;app.kill('SIGKILL')}
    if(e.capture){if(pictures)shots(x.base,pictures,e.capture).catch(e=>console.log('no picture',String(e)));return}
    event(e)
   }}).catch(e=>{if(!cut)throw e});
   return cut||null
  },
  stopDaemon:()=>x.stopDaemon(),
  stop:()=>x.cleanup()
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
module.exports={host,viewer,scenario,cuts,unpaired,points,sleep};
