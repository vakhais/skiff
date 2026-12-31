'use strict';
// Local opt-in upgrade check. No daemon, network, model or calls to save().
// Exercise the real front-end migration in memory. Never print private values.
const {DatabaseSync}=require('node:sqlite');
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
class CheckFailed extends Error{}
const check=(ok,msg)=>{if(!ok)throw new CheckFailed(msg)};
function verify(){
 const file=process.env.SKIFF_COMPAT_DB;
 check(file&&path.isAbsolute(file),'set SKIFF_COMPAT_DB to a local v0.5.x host.db');
 const db=new DatabaseSync(file,{readOnly:true});
 let data,rooms;
 try{
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN');
  check(!db.prepare('SELECT 1 FROM active_turns LIMIT 1').get(),'check an idle profile');
  const doc=db.prepare('SELECT value FROM docs WHERE key=?').get('skiff-demo-v1');
  check(doc?.value,'missing user document');
  data=JSON.parse(doc.value);
  const remote=db.prepare('SELECT value FROM meta WHERE key=?').get('remote-v1');
  rooms=Object.entries(JSON.parse(remote?.value||'{}').rooms||{}).filter(([,r])=>r.bot)
   .map(([id,r])=>({id,scope:r.scope,home:r.home,provider:r.provider,bot:r.bot}));
 }finally{db.close()}
 const ui=vm.createContext({});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../../prototype/bot-data.js'),'utf8'),ui);
 const clock=require('../../prototype/bot-schedule.js'),providers=['antigravity','claude','codex'];
 check(Array.isArray(data.botProfiles),'no saved bots');
 const before=structuredClone(data);
 const expectedProfiles=before.botProfiles.length;
 check(expectedProfiles>0,'no existing bot to verify');
 check((before.botThreads||[]).length>0,'no saved bot conversations');
 const activate=()=>{
  ui.botIdentities(data,randomUUID);
  ui.bindBotRooms(data,{},rooms,providers,randomUUID);
  const list=ui.botCatalog(data,providers,()=>null);
  check(list.filter(r=>r.home).length===expectedProfiles,'bot home count');
  check(new Set(list.map(r=>r.id)).size===list.length,'duplicate bot room');
  for(const {id,scope} of rooms)check(list.some(r=>r.id===id&&r.scope===scope),'missing existing room');
  check(!list.some(r=>r.workerLimit),'worker limit changed on older profile');
  for(const room of list){
   const profile=data.botProfiles.find(p=>'b:'+p.shareId===room.scope);
   const enabled=profile&&(!Object.hasOwn(profile,'deviceTools')||profile.deviceTools===true);
   check(room.home?room.deviceTools===enabled:!Object.hasOwn(room,'deviceTools'),'bot tool policy mismatch')
  }
  for(const r of data.routines)check(r.scheduleState!=='active','old routine armed');
  check(!clock.catalog(data,'sample').length,'unexpected clock');
 };
 activate();
 for(const [k,v] of Object.entries(before)){
  if(['botProfiles','botThreads','routines'].includes(k)){
   for(const [i,entry] of v.entries())for(const [name,old] of Object.entries(entry)){
    check(isDeepStrictEqual(data[k][i][name],old),'existing '+k+' changed')
   }
  }else check(isDeepStrictEqual(data[k],v),'other settings or conversation changed')
 }
 const first=JSON.stringify(data);data=JSON.parse(first);activate();
 check(JSON.stringify(data)===first,'non-idempotent migration');
 console.log('v0.5 profile check passed',JSON.stringify({profiles:data.botProfiles.length,threads:data.botThreads.length,
  localMessages:data.botThreads.reduce((n,t)=>n+t.messages.length,0),routines:data.routines.length,rooms:rooms.length,
  additionalSchedules:0,additionalWorkers:0,
  pairedByDefault:before.botProfiles.filter(p=>!Object.hasOwn(p,'deviceTools')).length}))
}
try{verify()}catch(e){
 console.error('Profile check failed',e instanceof CheckFailed?e.message:'Could not inspect an existing local profile');
 process.exitCode=1
}
