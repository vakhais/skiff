'use strict';
// Device-only shortcuts. Resolve against today's catalog on every paint so
// a removed bot or a withdrawn share cannot leave a name or an action behind.
function botShortcuts(storage,key){
 let ids=new Set();
 try{
  const saved=JSON.parse(storage.getItem(key));
  if(Array.isArray(saved))ids=new Set(saved.filter(v=>typeof v==='string'))
 }catch{}
 const idOf=(peer,scope)=>JSON.stringify([peer||'',scope]);
 return {
  has:(peer,scope)=>ids.has(idOf(peer,scope)),
  toggle(peer,scope){
   const id=idOf(peer,scope);
   if(!ids.delete(id))ids.add(id);
   try{storage.setItem(key,JSON.stringify([...ids]))}catch{}
  },
  list(profiles,rooms){
   if(!ids.size)return [];
   const available=new Map();
   profiles.forEach((p,i)=>available.set(idOf('','b:'+p.shareId),i));
   for(const r of rooms)if(r.peer&&r.bot&&r.home)available.set(idOf(r.peer,r.scope),r);
   return Array.from(ids,id=>available.get(id)).filter(v=>v!=null)
  }
 }
}
// The old arrays and their indexes stay readable. Stable keys are for persisted
// links, not a reason to rebuild a list or to replay a demonstration as a turn.
function botIdentities(data,id){
 const profiles=data.botProfiles,routines=data.routines??=[],threads=data.botThreads??=[];
 const unique=()=>{const seen=new Set();return key=>{
  if(!key||seen.has(key))key=id();
  seen.add(key);return key
 }};
 const botKey=unique(),routineKey=unique(),threadKey=unique(),runKey=unique();
 for(const p of profiles){
  p.shareId=botKey(p.shareId);
  p.projects??=[];p.projectLinks??=[];
 }
 const botFor=row=>{
  if(row.botId)row.bot=profiles.findIndex(p=>p.shareId===row.botId);
  else if(profiles[row.bot])row.botId=profiles[row.bot].shareId
 };
 for(const r of routines){
  r.uid=routineKey(r.uid);botFor(r);
  // enabled was a demo preference. It is never an executable schedule.
  r.scheduleState??='draft'
 }
 for(const [bot,p] of profiles.entries())if(!threads.some(t=>t.home&&(t.botId?t.botId===p.shareId:t.bot===bot))){
  threads.push({bot,name:'기본 대화',home:true,messages:[],draft:''})
 }
 for(const t of threads){
  t.uid=threadKey(t.uid);botFor(t);
  t.messages??=[];t.draft??='';
  if(t.routineId)t.routine=routines.findIndex(r=>r.uid===t.routineId);
  if(t.routine!=null){
   t.routineId??=routines[t.routine]?.uid;
   t.runId=runKey(t.runId)
  }
 }
}

// Before 0.6, the same bot could have a different shared room per provider.
// Keep every such room. Never upload the old local messages, drafts or files.
function bindBotRooms(data,ids,known,order,id){
 const used=new Set(data.botThreads.map(t=>t.roomId).filter(Boolean));
 let changed=false;
 for(const [bot,p] of data.botProfiles.entries()){
  const scope='b:'+p.shareId,provider=order[p.model]||'codex';
  const home=data.botThreads.find(t=>t.botId===p.shareId&&t.home);
  const old=known.filter(v=>v.scope===scope&&(!v.bot||v.home));
  const key='bot/'+p.shareId+'/';
  if(!home.roomId){
   home.roomId=old.find(v=>v.provider===provider)?.id||ids[key+provider]||old[0]?.id||home.uid;
   if(used.has(home.roomId))home.roomId=home.uid;
   used.add(home.roomId);changed=true
  }
  // A linked project has its own conversation even when the first person
  // to use it opens the bot from a paired computer.
  for(const link of p.projectLinks){
   const exists=data.botThreads.some(t=>t.botId===p.shareId&&t.projectHome&&sameBotLink(t.projectLink,link));
   if(exists)continue;
   data.botThreads.push({uid:id(),bot,botId:p.shareId,projectHome:true,name:link.name,projectLink:{...link},
    live:true,messages:[],draft:''});
   changed=true
  }
  for(const prior of order){
   const roomId=ids[key+prior];
   if(!roomId||used.has(roomId))continue;
   data.botThreads.push({uid:id(),roomId,botId:p.shareId,bot,name:'이전 대화 · '+prior,
    legacyProvider:prior,messages:[],draft:''});
   used.add(roomId);changed=true
  }
 }
 return changed
}

// A project topic or routine run is another room of the same bot.
function botRoomCounts(rooms){
 const bots=new Set();
 let conversations=0;
 for(const r of rooms){
  if(r.scope?.startsWith('b:'))bots.add(r.scope);
  else conversations++
 }
 return {bots:bots.size,conversations}
}

function sameBotLink(a,b){return !!a&&!!b&&a.id===b.id&&a.root===b.root}
// A conversation may override its own model, never another thread's
// provider or the bot's profile. An old room keeps its original provider.
function botSettingsFor(t,p,provider,base){
 const selected=!t.legacyProvider&&t.picks?.[provider];
 if(selected?.agentModel)return {model:selected.agentModel,effort:selected.effort||null};
 return {model:!t.legacyProvider&&p.agentModel||base||null,effort:!t.legacyProvider&&p.effort||null}
}
function botCatalog(data,order,model){
 const items=[];
 for(const t of data.botThreads){
  const p=data.botProfiles[t.bot];
  if(!p||p.shareId!==t.botId||(!t.home&&!t.live&&!t.roomId))continue;
  const provider=t.legacyProvider||order[p.model]||'codex',link=t.projectLink;
  const bound=!link||p.projectLinks.some(v=>sameBotLink(v,link));
  const choice=botSettingsFor(t,p,provider,model(provider));
  const memory=p.useMemory&&p.memory?.trim();
  const instruction=[p.prompt,memory&&'봇 전용 메모\n'+memory].filter(Boolean).join('\n\n');
  items.push({id:t.roomId||t.uid,scope:'b:'+p.shareId,botName:p.name,icon:p.icon,
   home:!!t.home,projectHome:!!t.projectHome,runAt:t.runAt,routineId:t.routineId,
   ...(t.home?{deviceTools:botDeviceAccess(p),workerLimit:botWorkerLimit(p)}:{}),
   ...(t.home||t.projectHome?{profileModel:p.agentModel||model(provider)||null,profileEffort:p.effort||null}:{}),
   name:t.home?p.name:t.wasLocal?'이전 대화':t.name,provider,
   model:choice.model,...(choice.effort?{effort:choice.effort}:{}),instruction,
   ...(link?{botProject:link.root,projectScope:'p:'+link.id}:{}),
   blocked:!bound||!!p.host})
 }
 return items
}
// The owner's catalog is the one place that applies the pairing default.
// Keep an explicit opt-out and never interpret a malformed value as consent.
function botDeviceAccess(p){
 return !Object.hasOwn(p,'deviceTools')||p.deviceTools===true
}
// Only a saved, explicit limit on this bot enables work delegation.
function botWorkerLimit(p){
 return Number.isInteger(p.workerLimit)&&p.workerLimit>0&&p.workerLimit<=5?p.workerLimit:0
}
