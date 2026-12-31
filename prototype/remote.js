'use strict';
// Peer conversations never replace the local project registry, drafts or tools.
// Only the paired public key identifies a device in both directions.
function computerConnections({peers,devices}){
 const incoming=new Map(Object.entries(devices));
 const rows=Object.entries(peers).map(([id,peer])=>{
  const device=incoming.get(peer.pk);
  if(device)incoming.delete(peer.pk);
  return {id,peer,device}
 });
 return rows.concat(Array.from(incoming,([id,device])=>({id,device})))
}
function computerLabel(peer,name){
 return peer?'<span data-peer-name="'+esc(peer)+'">'+esc(name)+'</span>':esc(name)
}
const remoteUI=(()=>{
 const api=(op,args={})=>localHost().command('remote',{op,...args});
 const rpc=(id,request,pairing)=>!id&&request.session?.startsWith('@computer:')?api('localTool',{args:request}):api(id?'rpc':'here',{id,request,...(pairing==null?{}:{pairing})});
 const machine=()=>status?.machine||(mac?'Mac':'Windows');
 const registeredAt=id=>status?.registrations?.['p:'+id];
 const offline=id=>!!id&&!!feeds.get(id)?.offline;
 const pendingPeer=id=>!status||!!status.peers[id]&&!feeds.get(id)?.loaded;
 const rpcId=()=>crypto.randomUUID();
 const button=(action,title,cls='softBtn')=>btn('peer:'+action,title,cls);
 const screens=new Map(),titles=new Map(),drafts=new Map(),imports=new Map(),unsent=new Map();
 let status,active,timer,busy=false,rooms=[];
 const input=(id,title,type='text')=>'<label class="setting row">'+title+'<input class="end" type="'+type+'" id="'+id+'" autocomplete="off"></label>';
 const share=s=>api('share',{session:s.uid,name:s.name,provider:s.provider,project:s.localId,model:modelOf(s),effort:s.effort,prior:threadOf(s)});
 const cursors=new Map(),feeds=new Map(),privacyBusy=new Set(),composerAcks=new WeakMap();
 // Only conversations of another computer keep a queue here. Shared bots of
 // this one have no reader that could go on with it.
 const queue=createPeerQueue({
  store:{load:browserDrafts.queues,put:browserDrafts.putQueue},id:rpcId,time:Date.now,clock:now,
  // The daemon refuses what was written under another pairing than today's.
  rpc:(r,request)=>rpc(r.peer,{...request,session:r.id,start:r.start},queue.pair(r.key)),
  pairing:peer=>status?status.peers[peer]?status.peers[peer].pairing||'':null:undefined,
  offline:e=>isOffline(e),editing:()=>editingQueue(),notify:e=>toast(String(e?.message??e)),
  cites:r=>feeds.get(r.peer)?.loaded?takesCites(r.peer):undefined,
  later:run=>setTimeout(run,5000),soon:run=>setTimeout(run,700),wait:queueWait,
  made:(r,room)=>{const item=roomOf(feeds.get(r.peer),room);return {...item,key:keyOf(item),rows:[]}},
  switched(old,next,accepted){
   const {key,rows,...item}=next,text=drafts.get(old.key),shown=active?.key===old.key;
   rooms=rooms.filter(r=>keyOf(r)!==old.key&&keyOf(r)!==key).concat(item);
   // A list that is already on its way does not know this conversation.
   const feed=feeds.get(item.peer);(feed.made||=new Map()).set(key,feed.order);
   if(text){drafts.set(key,text);drafts.delete(old.key)}
   pickedRefs.move(old.key,key);
   repaintTree();refreshPeer(feed);
   if(shown&&!ui.botPage)view(item,null,accepted)
  },current:key=>active?.key===key?active:null,sync:r=>sync(r),
  payload(r,item){
   const request=pairedTurnPayload({...r,run:null,loadingImages:null,imageScope:browserDrafts.remote(r),...(r.hosted?{blocked:false}:{})},item.text,
    item.refs.length?{items:item.refs,...item.shots}:null);
   return request&&item.cites?.length?{...request,cites:item.cites}:request
  },
  changed(key){
   if(active?.key!==key)return;
   updatePeerDock(active);
   if(active.rows&&$('#peerLog'))paint(active,active.rows);
   if(dialog.open&&ui.modal==='queue'){const list=queue.items(key);list.length?modal('queue','대기열',queueItems(list,queueView(active))):closeModal()}
  },
  failed(r,e){
   // What was written for a conversation that is not made yet is not its host's.
   if(active?.key===r.key&&(isOffline(e)||!r.unmade&&/공유 권한|공유 범위|호스트 키/.test(String(e))))connectionFailure(active,e);
   else if(feeds.has(r.peer)&&!isOffline(e))refreshPeer(feeds.get(r.peer))
  },
  started(r,run){
   if(active?.key!==r.key)return;
   if(run){active.run=run;active.started={run,at:Date.now()}}
   clearTimeout(timer);timer=setTimeout(()=>poll(active),150)
  }
 });
 const peerTeam=createPeerTeam({phases:teamPhases,button:btn,escape:esc,offline:e=>isOffline(e),
  rpc:(r,request)=>rpc(r.peer,{op:'queue',session:r.id,start:r.start,...request},queue.pair(r.key)),
  usable:r=>paired(r)&&!!r.hosted&&!r.unmade&&!r.parent,writable:r=>!readOnlyRoom(r),
  changed(r){if(active===r){if(r.rows&&$('#peerLog'))paint(r,r.rows);else updatePeerDock(r)}},notify:e=>toast(String(e?.message??e))});
 const paired=r=>!!(r?.session&&r.peer);
 const queues=r=>paired(r)&&!readOnlyRoom(r);
 const steerable=r=>{
  const running=r.turns?.get(r.run),started=running?.selection;
  return !!r.live&&!running?.side&&steerProviders.includes(r.provider)&&
   (!started||started.model===r.composer?.model)&&(started?.effort??null)===(r.composer?.effort??null)
 };
 const shots=r=>screens.get(r.key)?.items.length||0;
 // A correction takes the place of the original or is the next request.
 const wayOf=r=>r.run&&queues(r)&&!queue.edit(r.key)?pickedWay(r.run,steerable(r),shots(r)):'';
 const queueView=r=>{const {reason,go}=queue.status(r);return {live:true,reason,waiting:!go,ready:go,drop:r.hosted,go:'peer:q:',title:titleIn(r)}};
 // Conversations of the same computer, as far as they are shared.
 const titleIn=r=>id=>{const t=rooms.find(x=>x.peer===r.peer&&x.id===id);return t?t.name||'':''};
 const linkChoices=r=>rpc(r.peer,{op:'queue',action:'choices',session:r.id,start:r.start},queue.pair(r.key));
 const waitingRooms=peer=>rooms.filter(r=>r.peer&&r.session&&(peer==null||r.peer===peer)).map(r=>({...r,key:keyOf(r)}));
 const reviewable=r=>paired(r)&&!!(r.gitRead&&r.live);
 const reviewing=r=>reviewable(r)&&lay().mode===3;
 let catalogKey='',privateIds=new Set(),flushTimer,writing=Promise.resolve(),reading=Promise.resolve(),refreshTimer;
 function catalog(localOnly=false){
  const items=[],targets=[],byRoot=new Map(),sessions=new Map(localOnly?[]:state.sessions.map(s=>[s.uid,s]));
  const linked=localOnly?new Set(profiles.flatMap(p=>p.projectLinks.map(l=>l.root))):null;
  const ids=JSON.parse(localStorage.getItem('skiff.shared.ids')||'{}');
  const ready=localOnly?[]:agentProviders.filter(p=>p.ready);
  if(!localOnly||linked.size)for(const g of projectCatalog())for(const [repoOrder,root] of g.roots.entries()){
   if(root.level<2||localOnly&&!linked.has(root.id))continue;
   const main=!localOnly&&modelDefault(g),worker=!localOnly&&modelDefault(g,true);
   const choices=ready.map(p=>main?.provider===p.id?
    {provider:p.id,model:main.model,effort:main.effort,preferred:true}:
    {provider:p.id,model:state.startModels?.[p.id]||modelOf({provider:p.id})||null});
   const target={id:ids['target/'+g.id+'/'+root.id]??=rpcId(),scope:'p:'+g.id,group:g.name,name:root.name,
    ...(worker?{workerDefault:{provider:worker.provider,model:worker.model,effort:worker.effort}}:{}),
    repoKey:root.repoKey||null,repoCount:g.ids.length,repoOrder,registeredAt:g.registeredAt,root:root.id,branch:root.branch,choices,
    ...(g.remoteTeam&&g.testCommand&&g.ids.length>1?{team:{command:g.testCommand,role:g.roles?.[root.id]||''}}:{})};
   targets.push(target);byRoot.set(root.id,target)
  }
  if(!localOnly)for(const [position,s] of state.sessions.entries()){
   const target=byRoot.get(s.localId);
   if(!s.provider||!target)continue;
   const main=s.parentUid?sessions.get(s.parentUid):s.parent!==null?state.sessions[s.parent]:s;
   if(!main?.provider||main.parent!==null||unusedAssignment(s,main)||target.scope!==byRoot.get(main.localId)?.scope)continue;
   const usage=contextUsage(s);
   items.push({id:s.uid,target:target.id,scope:target.scope,name:s.name,untitled:!!s.awaitingTitle,
    mode:modeOf(s),composerAck:composerAcks.get(s),branch:s.worktree?s.branch:target.branch,
    context:usage?{used:usage.used,limit:usage.limit}:null,
    provider:s.provider,model:modelOf(s)||null,effort:s.effort,efforts:s.efforts,prior:threadOf(s),
    parent:main===s?null:main.uid,folder:places.owner(s).uid,worktree:!!s.worktree,blocked:teamBusy(main)||!!s.workerWaiting,
    ...(main!==s?{verification:verificationOf(main,s),crewId:s.crewId}:
      s.team?.crewId?{crewId:s.team.crewId,crewSize:s.team.tasks?.length,crewPhase:teamBusy(s)?(testDecisions.has(s.team)?'approval':s.team.phase):null,
       finaleId:s.team.multi?.id||(s.team.batches?.length===1?s.team.batches[0].finale:null)}:{}),
    limited:modeOf(s)<2,plan:planSessions.has(s.uid),queuePending:!!s.queue.length,
    ...(main!==s&&s.waitsUntil?{status:'재개 대기',waitsUntil:s.waitsUntil}:{status:main===s?mainState(s):workerState(s)}),time:sessionTime(s),position,worker:main===s?null:tag(position)})
  }
  if(bindBotRooms(state,ids,status?.rooms||[],providerOrder,rpcId))save();
  items.push(...botCatalog(state,providerOrder,provider=>modelOf({provider})));
  const next=JSON.stringify(ids);
  if(localStorage.getItem('skiff.shared.ids')!==next)localStorage.setItem('skiff.shared.ids',next);
  return {items,targets,sessions}
 }
 function publish(enable=false){
  async function flush(){
   // Older hosts treat every b: item as a projectless bot and cannot
   // enforce a linked topic's project scope. Never send them that catalog.
   const host=status||await api('status');
   if(host.sessionSync!==2||host.botSync!==1)throw Error('대화 동기화를 위해 이 컴퓨터의 Skiff 데몬을 업데이트해 주세요.');
   const localOnly=!enable&&!host.computer;
   const {items,targets,sessions}=catalog(localOnly);
   if(items.some(v=>v.home&&(v.deviceTools||v.workerLimit))&&host.botTools!==1)throw Error('봇의 기기 도구와 워커 설정을 적용하려면 Skiff 데몬을 업데이트하세요.');
   const schedules=botClock.catalog(state,host.id);
   if(schedules.length&&host.routineSync!==1)throw Error('예약을 실행하려면 Skiff 데몬을 업데이트하세요.');
   const key=JSON.stringify([localOnly,items,targets,schedules]),history=[],advance=[];
   for(const {id,parent} of items){
    const s=sessions.get(id);
    if(localOnly||!s||privateIds.has(id)||privateIds.has(parent))continue;
    const seen=cursors.get(id),messages=s.messages;
    const offset=chatMemory.offset(s);
    const from=seen?.messages.deref()===messages&&seen.index<=offset+messages.length?
     Math.max(chatMemory.retained(s),seen.index-offset):chatMemory.retained(s);
    if(from===messages.length)continue;
    const index=sessionCursor(messages,from)+offset,turns=sessionHistory(messages,from,offset);
    if(turns.length)history.push({id,turns});
    advance.push([id,{messages:new WeakRef(messages),index}])
   }
   if(enable||key!==catalogKey||history.length){
    const result=await api('catalog',{version:2,botSync:1,items,targets,history,enable,localOnly,schedules});
    if(result.disabled){catalogKey='';return}
    if(result.sessionSync!==2)throw Error('이 컴퓨터의 Skiff 데몬을 업데이트해 주세요.');
    catalogKey=key;
    const included=new Set(items.map(t=>t.id));
    for(const id of cursors.keys())if(!included.has(id))cursors.delete(id);
    for(const [id,cursor] of advance)cursors.set(id,cursor)
   }
  }
  return writing=writing.catch(()=>{}).then(flush)
 }
 function changed(){
  if(!(status?.computer||status?.botSync)||flushTimer||desktop.child)return;
  flushTimer=setTimeout(()=>{
   flushTimer=null;
   publish().catch(e=>{catalogKey='';console.warn('session sync',String(e))})
  },100)
 }
 // Never leave the last rename, completed message or new session in a
 // WebView timer after the user closes the owner window.
 async function flushPending(force=false){
  if(!(status?.computer||status?.botSync)||desktop.child)return;
  if(force===true)catalogKey='';
  clearTimeout(flushTimer);flushTimer=null;
  await publish()
 }
 const privacyId=s=>s?.parentUid||(s?.parent!=null?state.sessions[s.parent]?.uid:s?.uid);
 const isPrivate=s=>privateIds.has(privacyId(s));
 function privacyButton(s){
  if(!nativeProjects()||!s.provider||!localRoot(s))return '';
  const id=privacyId(s),hidden=isPrivate(s);
  const g=projectFor(s),available=status?.computer&&status.ip&&g&&!status.excluded.includes('p:'+g.id)&&localRoot(s).level>=2;
  const label=hidden?'비공개 · 대화와 워커의 전체 기록에 프로젝트 공유 설정 적용':available?'프로젝트 공유 중 · 대화와 워커를 비공개로 변경':'현재 공유 안 함 · 비공개로 고정';
  return btn('peer:privacy:'+id,ic(hidden?'Lock':available?'Link2':'Monitor',13)+(hidden?'<span>비공개</span>':available?'<span>공유 중</span>':''),'flatBtn sessionPrivacy'+(hidden?' gold':''),label,
   'aria-pressed="'+hidden+'" '+(!status||privacyBusy.has(id)?'disabled':''))
 }
 // Would a new conversation in this repository be visible on paired computers?
 function sharesLocal(root){
  const g=projectCatalog().find(g=>g.ids.includes(root.id));
  return !!(status?.computer&&status.ip&&g&&!status.excluded.includes('p:'+g.id)&&root.level>=2)
 }
 async function makePrivate(session){
  const result=await api('privacy',{session,private:true});
  privateIds=new Set(result.private)
 }
 async function privacy(id){
  const s=state.sessions.find(t=>t.uid===id&&t.parent===null&&t.provider&&t.localId);
  if(!s||!status||privacyBusy.has(id))return;
  const privateValue=!isPrivate(s);
  privacyBusy.add(id);
  try{
   const result=await api('privacy',{session:id,private:privateValue});
   privateIds=new Set(result.private);
   for(const t of state.sessions)if(privacyId(t)===id)cursors.delete(t.uid);
   catalogKey='';
   if(status.computer)await publish();
   toast(privateValue?'이 대화와 워커를 비공개로 전환했어요.':'대화와 워커에 프로젝트 공유 설정을 적용했어요.')
  }finally{privacyBusy.delete(id);render()}
 }
 function repaintTree(){
  chatMarks.sync();chatFind.refresh();peerSearch.check();
  const intro=$('#landingIntro');
  if(intro)patchLiveContent(intro,landingIntro(),true);
  const archive=$('.conversationArchive');
  if(archive){
   const html=conversationArchive();
   if(html&&archive.renderedArchive!==html){
    const go=archive.contains(document.activeElement)?document.activeElement.dataset.go:null;
    patchLiveContent(archive,html);archive.renderedArchive=html;
    if(go)$$('[data-go]',archive).find(el=>el.dataset.go===go)?.focus({preventScroll:true})
   }
  }
  for(const el of $$('[data-computers]')){
   const html=el.dataset.computers==='pins'?botPins.rows():el.dataset.computers==='bots'?tree(true):localTree();
   if(el.renderedTree===html&&el.innerHTML===el.renderedDom)continue;
   const go=el.contains(document.activeElement)?document.activeElement.dataset.go:null;
   // The periodic catalog refresh may arrive between pointerdown and
   // click. Retain buttons with the same session identity under the mouse.
   patchLiveContent(el,html,true);
   el.renderedTree=html;el.renderedDom=el.innerHTML;
   if(go)$$('[data-go]',el).find(n=>n.dataset.go===go)?.focus({preventScroll:true})
  }
  refreshRequests()
 }
 // What is in the files, their names alone, or neither.
 const sees=r=>r.gitRead?2:r.fileRead?1:0;
 function reconcile(){
  for(const [key,entry] of recentRooms){
   const r=rooms.find(x=>keyOf(x)===key);
   if(!r||!entry.matches(r))recentRooms.delete(key)
  }
  paintComputers();
  syncProjectOwners();
  browserComputer.reconcile();
  const visible=new Set(rooms.map(keyOf));
  if(dialog.open&&((ui.modal==='search'&&ui.searchIndex?.groups.some(g=>g.rooms.some(r=>!visible.has(keyOf(r)))))||
   (ui.modal==='realInbox'&&active&&!visible.has(active.key)))){
   closeModal();dialog.replaceChildren()
  }
  for(const map of [titles,drafts,unsent,screens])for(const key of map.keys()){
   if(!visible.has(key)&&!feeds.get(key.split('/')[0])?.offline)map.delete(key)
  }
  if(active){
   const room=rooms.find(r=>keyOf(r)===active.key);
   if(room){
    const before=delivery(active),phaseChanged=active.status!==room.status||active.crewPhase!==room.crewPhase,
     renamed=active.host!==room.host||active.name!==room.name,reviewed=reviewable(active),seen=sees(active);
    if(active.browserGeneration!==room.browserGeneration||!room.browserAccess){
     screens.delete(active.key);active.imageScope=null
    }
    Object.assign(active,room);
    // What was read before says too little now, or what may not be shown.
    if(seen!==sees(active)){active.reread=true;if(active.rows)paint(active,active.rows)}
    if(reviewed!==reviewable(active))render();
    if(active.bot&&active.peer)refreshTasks();
    if(active.rows&&(before!==delivery(room)||active.rows.some(t=>t.crewId)))paint(active,active.rows);
    else if(phaseChanged)refreshTasks();
    updatePeerDock(active)
    paintTitle(active);
    if(renamed){
     const host=$('[data-dock-host]');
     if(host){host.title=active.host;host.querySelector('.cut').textContent=active.host}
     refreshTasks()
    }
    updateTools()
   }else if(active.botThread){
    const t=active.botThread;
    leave();
    if(liveBots.owns(t))loadBot(t).catch(e=>liveBots.problem(t,e))
   }else if(!feeds.get(active.peer)?.offline){
    connectionFailure(active,'공유가 중단됐거나 대화가 삭제됐어요.');
    clearTimeout(timer);leave();render();toast('공유가 중단됐거나 대화가 삭제됐어요.')
   }
  }
  repaintTree()
 }
 // The host name is presentation, never part of a room, tool or draft key.
 function peerLabel(feed,label,fromCatalog=false){
  const record=status?.peers[feed.peer];
  if(!record||!label?.name)return;
  Object.assign(record,label);
  // A pinned display name stays put when the other computer renames itself.
  // Its authenticated catalog can arrive before the reverse connection updates.
  const device=status.devices?.[record.pk];
  if(fromCatalog&&device&&label.sharedName&&device.name!==label.sharedName){
   device.name=label.sharedName;
   for(const el of $$('[data-device-name]'))if(el.dataset.deviceName===record.pk)el.textContent=device.name
  }
  if(feed.host===record.name)return;
  feed.host=record.name;
  for(const r of [...rooms,...feed.targets])if(r.peer===feed.peer)r.host=record.name;
  for(const el of $$('[data-peer-name]'))if(el.dataset.peerName===feed.peer)el.textContent=record.name;
  browserComputer.renamed(feed.peer,record.name)
 }
 // One conversation of a paired computer, with what its host supports.
 // A worker that waits for its plan, in the clock of whoever looks.
 const statusOf=r=>r.waitsUntil?limitText({state:'reserved',reset:r.waitsUntil}):r.status;
 const roomOf=(feed,r)=>({...r,peer:feed.peer,host:feed.host,live:feed.live===1,hosted:feed.hosted===1,composer:r.composer??null,branch:r.gitRead?r.branch:null});
 // Written while that computer is away, and not made there yet.
 const unmadeOf=feed=>queue.unmade(feed.peer).map(r=>({...roomOf(feed,r),hosted:true}));
 function applyFeed(feed,result,order=Infinity){
  if(feeds.get(feed.peer)!==feed)return;
  const reconnected=feed.offline;
  feed.offline=false;feed.loaded=true;feed.denied=!!result.denied;
  if(result.unchanged){if(reconnected)reconcile();queue.tick(waitingRooms(feed.peer),active?.key);return}
  feed.rev=result.revision;
  peerLabel(feed,result.peerLabel,true);
  feed.live=result.live;feed.hosted=result.queue;feed.search=result.search;feed.cites=result.cites;feed.restore=result.restore;feed.fileText=result.fileText;feed.fileWork=result.fileWork;
  pickedRefs.changed(feed.peer);
  const wrap=r=>roomOf(feed,r);
  feed.targets=(result.targets||[]).map(wrap);
  const made=rooms.filter(r=>r.peer===feed.peer&&feed.made?.get(keyOf(r))>=order&&!result.rooms.some(x=>x.id===r.id&&x.start===r.start));
  if(!made.length)delete feed.made;
  rooms=rooms.filter(r=>r.peer!==feed.peer).concat(made,result.rooms.map(wrap).sort((a,b)=>(a.position??Infinity)-(b.position??Infinity)),unmadeOf(feed));
  conversations.migrate(rooms.filter(r=>r.peer===feed.peer));
  if(active?.peer===feed.peer&&!(active.chatRevision>0)&&rooms.find(r=>keyOf(r)===active.key)?.chatRevision>0){
   leave();render()
  }
  if(feed.peer&&result.revision!=null){
   const scopes=new Set(rooms.filter(r=>r.peer===feed.peer&&r.browserAccess).map(r=>browserDrafts.remote({...r,key:keyOf(r)})));
   for(const [key,entry] of screens)if(key.startsWith(feed.peer+'/')&&!scopes.has(entry.scope)){
    screens.delete(key);unsent.delete(key)
   }
   if(!feed.scopes||scopes.size!==feed.scopes.size||[...scopes].some(s=>!feed.scopes.has(s))){
    feed.scopes=scopes;browserDrafts.prune(feed.peer,scopes)
   }
   queue.dropShots(feed.peer,scopes);
   queue.prune(feed.peer,new Set(waitingRooms(feed.peer).map(r=>r.key)))
  }
  reconcile();
  queue.tick(waitingRooms(feed.peer),active?.key)
 }
 async function readPeer(feed,watch=false){
  const order=++feed.order;
  try{
   const result=await rpc(feed.peer,{op:'list',...(watch&&feed.rev!=null?{since:feed.rev}:{})});
   if(order===feed.order)applyFeed(feed,result,order)
  }catch(e){
   if(order!==feed.order||feeds.get(feed.peer)!==feed)return;
   if(isOffline(e)){
    if(!feed.offline){
     forgetPeerHistory(feed.peer);
     feed.offline=true;paintComputers();
     await queue.ready;
     const known=new Set(rooms.map(keyOf)),more=unmadeOf(feed).filter(r=>!known.has(keyOf(r)));
     if(more.length){rooms=rooms.concat(more);repaintTree()}
     syncProjectOwners()
    }
    if(active?.peer===feed.peer)connectionFailure(active,e)
   }
   else applyFeed(feed,{rooms:[],denied:true})
  }
 }
 // A background watch must not supersede the explicit read following a
 // successful create. Serialize full reads per host, never behind a long poll.
 async function refreshPeer(feed){
  const read=(feed.refreshing||Promise.resolve()).catch(()=>{}).then(()=>{
   if(feeds.get(feed.peer)===feed)return readPeer(feed)
  });
  feed.refreshing=read;
  try{await read}finally{if(feed.refreshing===read)feed.refreshing=null}
 }
 async function followPeer(feed){
  if(feeds.get(feed.peer)!==feed||feed.waiting)return;
  feed.waiting=true;
  try{await (feed.refreshing||readPeer(feed,true))}
  finally{
   feed.waiting=false;
   if(feeds.get(feed.peer)===feed)
    feed.timer=setTimeout(()=>followPeer(feed),feed.offline?3000:feed.rev==null?5000:60)
  }
 }
 async function adopt(st){
  const runs=st.routineSync===1&&botClock.adopt(state,st.rooms);
  let added=false;
  for(const r of st.rooms){
   if(!r.session||(!r.pending&&!r.pendingComposer&&!r.pendingProvider)||!localRoots.some(t=>t.id===r.root))continue;
   let s=state.sessions.find(s=>s.uid===r.id);
   if(!s){
    if(!r.pending)continue;
    s={...newSession(r.name,providerIndex(r.provider),null,cur().p,0,r.repo),
     uid:r.id,provider:r.provider,localId:r.root,agentModel:r.model,awaitingTitle:true};
    setMode(s,r.composer?.mode??2);initRun(s);state.sessions.push(s);added=true
   }
   // Handed over while this window was closed. The next list it publishes says
   // that it knows.
   if(r.pendingProvider&&s.provider!==r.provider&&s.localId===r.root){takeOver(s,r.provider,r.model);added=true}
   const c=r.composer;
   if(!r.pendingComposer||!c?.rev||s.provider!==r.provider||s.localId!==r.root||composerAcks.get(s)===c.rev)continue;
   // An owner can restrict a session to selected files while a peer edit
   // is in flight. Publishing that choice must never switch it back.
   if(agentOn(s)){
    setMode(s,c.mode<=localRoot(s).level?c.mode:defaultMode(localRoot(s).level));
    if(c.model){
     s.agentModel=c.model;delete s.codexModel;
     if(c.effortSupport){s.efforts={...c.efforts};s.effort=c.effort||undefined}
    }
    if(c.plan)planSessions.add(s.uid);else planSessions.delete(s.uid);
    if(!active&&cur()===s&&$('#draft')){
     refreshDock(s);refreshContext(s);refreshInspector()
    }
   }
   composerAcks.set(s,c.rev);added=true
  }
  if(runs){
   await save();
   routineUI.repaint()
  }
  if(added){
   // Store the host session before acknowledging a peer-created identity.
   await save();await hostStore.flush();catalogKey=''
  }
 }
 async function readLocal(){
  let st=await api('status');
  const wasReady=!!status,previousClocks=status?.schedules;
  status=st;privateIds=new Set(st.private||[]);queue.sift();
  conversations.status(st);
  await adopt(st);
  if(st.computer||st.botSync){
   const old=catalogKey;await publish();
   if(old!==catalogKey){st=await api('status');status=st;await adopt(st)}
  }else catalogKey='';
  if(wasReady&&JSON.stringify(previousClocks)!==JSON.stringify(st.schedules))routineUI.repaint();
  for(const el of $$('[data-device-name]')){
   const device=st.devices[el.dataset.deviceName];
   if(device)el.textContent=device.name
  }
  for(const [peer,feed] of feeds)if(!st.peers[peer]){
   if(peer){browserDrafts.prune(peer,new Set());queue.prune(peer,new Set(),true)}
   clearTimeout(feed.timer);feeds.delete(peer);rooms=rooms.filter(r=>r.peer!==peer)
  }
  for(const [peer,p] of Object.entries(st.peers)){
   if(!feeds.has(peer))feeds.set(peer,{peer,host:p.name,order:0,targets:[]});
   peerLabel(feeds.get(peer),p)
  }
  rooms=rooms.filter(r=>r.peer).concat(st.rooms.filter(r=>!r.session&&r.scope).map(r=>({...r,peer:'',host:machine()})));
  reconcile();
  // A daemon from before this has no such teams.
  if(st.sessionSync===2)adoptTeams().catch(()=>{});
  if(st.sessionSync===2&&wasReady)catchUp().catch(e=>console.warn('session replay',String(e)));
  const toggle=$('.sessionPrivacy');
  if(toggle&&!active)toggle.outerHTML=privacyButton(cur());
  if(!wasReady&&privateIds.size)repaintTree();
  return st
 }
 function reloadLocal(){
  return reading=reading.catch(()=>{}).then(readLocal)
 }
 async function refresh(afterLoad){
  const st=await reloadLocal();
  await Promise.all([...feeds.values()].map(async feed=>{
   await refreshPeer(feed);
   afterLoad?.(feed);
   if(!feed.timer&&!feed.waiting)followPeer(feed)
  }));
  return st
 }
 async function tick(afterLoad){
  clearTimeout(refreshTimer);
  try{return await refresh(afterLoad)}catch(e){console.warn('computer refresh',String(e))}
  finally{refreshTimer=setTimeout(tick,document.hidden?60000:15000)}
 }
 document.addEventListener('visibilitychange',()=>{
  if(document.hidden||!refreshTimer)return;
  tick();if(active)poll(active)
 });
 const keyOf=r=>r.peer+'/'+r.id+'/'+r.start;
 const targets=()=>[...feeds.values()].flatMap(f=>f.targets);
 // start() comes from the new-conversation screen: the same id makes a retry
 // reopen the conversation it already created, and here() keeps a late reply
 // from replacing what the user opened meanwhile.
 // opened(key,sent) hands the draft over. `sent`: the queue has the message and
 // its references already.
 async function start(peer,target,provider,{id,text,cites=[],first,here,opened}){
  await queue.ready;
  const feed=feeds.get(peer),place=feed?.targets.find(t=>t.id===target&&t.choices.includes(provider));
  if(first&&(!place?.first||feed.hosted!==1))throw Error('실행 컴퓨터의 연결과 Skiff 버전을 확인하세요.');
  // Stored here first, also while that computer is there. If the app ends at
  // any point the same draft gives the same request: it is found in the queue,
  // or that computer answers for the one it has.
  if(text&&feed?.hosted===1&&place){
   const {scope,group,repoKey,repoCount,name:repo}=place;
   const room={peer,id,start:0,session:true,unmade:true,untitled:true,target,provider,first,scope,group,repoKey,repoCount,repo,name:promptTitle(text,[]),status:'대기'};
   const away=!!feed.offline,request=await firstRequestId(id,[target,provider,text,cites]);
   const item={...roomOf(feed,room),offline:away};
   let shown;
   // The queue delivered it while the draft was still on the screen. The
   // conversation is there, and its computer knows the request by its id.
   const was=queue.made(keyOf(room)),real=was&&rooms.find(r=>keyOf(r)===was.key);
   if(real){
    await queue.send({...real,key:was.key,offline:away},{id:request,text,cites},'queue',()=>{shown=here();opened(was.key,true)});
    if(shown)await view(real);
    return real
   }
   await queue.begin({...room,key:keyOf(room),offline:away},{id:request,text,cites},()=>{
    // Before it is handed over: the answer looks for this conversation.
    shown=here();
    rooms=rooms.filter(r=>keyOf(r)!==keyOf(item)).concat(item);
    opened(keyOf(room),true)
   });
   repaintTree();
   if(!shown){toast(away?'연결되면 새 대화를 시작해요.':'새 대화를 시작했어요. 프로젝트 목록에서 열 수 있어요.');return null}
   // It can have become the real one already.
   if(!rooms.includes(item))return null;
   await view(item,null,{id:request,text,picked:cites.length});$('#peerDraft')?.focus();
   return item
  }
  // A computer from before the queue: it makes the conversation, then gets the
  // message once. It has no place for references.
  if(cites.length)throw Error('실행 컴퓨터의 Skiff를 업데이트해야 참조를 보낼 수 있어요.');
  const item=await create(peer,target,provider,{id,first,here,opened:key=>{if(text)drafts.set(key,text);opened(key,false)}});
  if(item&&text&&active?.key===keyOf(item))await action('send');
  return item
 }
 async function create(peer,target,provider,{id=rpcId(),first,here,opened}={}){
  const feed=feeds.get(peer);
  if(!feed||feed.offline||!feed.targets.some(t=>t.id===target&&t.choices.includes(provider)))
   throw Error('실행 컴퓨터와 저장소 연결을 다시 확인하세요.');
  const request={op:first?'createFirst':'create',target,provider,id,composer:true,first};
  const room=await rpc(peer,request);
  await refreshPeer(feed);
  const item=rooms.find(r=>r.peer===peer&&r.id===room.id&&r.start===room.start&&r.target===target);
  if(!item||feeds.get(peer)!==feed||feed.offline)throw Error('대화를 만들었어요. 다시 연결한 뒤 프로젝트 목록에서 열어 주세요.');
  if(here&&!here()){toast('대화를 만들었어요. 프로젝트 목록에서 열 수 있어요.');return null}
  opened?.(keyOf(item));
  await view(item);$('#peerDraft')?.focus();
  return item
 }
 // A bot of this computer keeps its own character in its shared conversation.
 function roomBot(r){
  const b=r.peer?-1:profiles.findIndex(p=>r.scope==='b:'+p.shareId);
  return b<0?liveBots.icon(r,16):botIcon(b,16,active?.key===keyOf(r)&&!!active.run)
 }
 function tree(bot){
  if(!bot)return localTree();
  const groups=new Map();
  // A bot occupies one row per host. Extra conversations and run history
  // stay in the bot's inspector, including on a paired computer.
  const homes=new Set(rooms.filter(r=>r.bot&&r.home).map(r=>r.peer+'/'+r.scope));
  for(const r of rooms){
   if(!!r.scope?.startsWith('b:')!==bot||!r.peer)continue;
   if(r.bot&&!r.home&&homes.has(r.peer+'/'+r.scope))continue;
   const name=r.peer?r.host:machine()+' · 공유';
   const key=r.peer+'/'+(r.group?r.scope:'');
   if(!groups.has(key))groups.set(key,{name:r.group?r.group+' · '+name:name,rows:[]});
   const label=r.bot&&!r.home?r.botName+' · '+r.name:r.name;
   groups.get(key).rows.push(btn('peer:room:'+keyOf(r),(bot?roomBot(r):ic('MessageSquare',13))+'<span class="cut">'+esc(label)+'</span><small class="end">'+esc(providerNames[r.provider]||r.provider)+'</small>','treeItem'+selected(active?.key===keyOf(r)||r.bot&&r.home&&active?.peer===r.peer&&active.scope===r.scope),r.host+' · '+label))
  }
  return [...groups.values()].map(g=>pane(esc(g.name),g.rows.join(''))).join('')
 }
 function scope(device){
  if(device&&!status.devices[device])return open();
  const toggle=(title,control)=>setLine(title,control,'','label');
  const excluded=device?status.devices[device].excluded||[]:status.excluded;
  const {targets,items}=catalog();
  const choices=new Map([...targets,...items.filter(i=>i.scope.startsWith('b:'))].map(r=>[r.scope,(r.group?'프로젝트 · '+r.group:'봇 · '+(r.botName||r.name))]));
  const page=detail(device?esc(status.devices[device].name)+'에 공유':'공유 예외',
   '<p>새 항목도 자동으로 포함됩니다. 컴퓨터에서 제외한 항목은 모든 기기에 적용됩니다.</p>'+
   [...choices].map(([id,name])=>{const blocked=device&&status.excluded.includes(id);
   return toggle(esc(name),'<input class="setSwitch" type="checkbox" role="switch" data-scope="'+esc(id)+'" '+(blocked?'disabled':excluded.includes(id)?'':'checked')+'>')}).join('')+
   (device?toggle('파일 탐색<small>공유 레포의 폴더와 파일 이름을 표시합니다.</small>',
    '<input id="peerFileRead" class="setSwitch" type="checkbox" role="switch" '+(status.devices[device].fileRead?'checked':'')+'>')+
    toggle('Git 조회 허용<small>브랜치 이력과 추적 파일의 변경을 표시합니다. 파일 탐색도 허용하면 워커 전용 폴더의 새 텍스트 파일도 열 수 있습니다.</small>',
    '<input id="peerGitRead" class="setSwitch" type="checkbox" role="switch" '+(status.devices[device].gitRead?'checked':'')+'>')+
    toggle('브라우저 보기·조작<small>허용한 웹 연결의 화면을 이 기기에 표시하고 직접 입력할 수 있게 합니다.</small>',
    '<input id="peerBrowserGrant" class="setSwitch" type="checkbox" role="switch" '+(status.devices[device].browserAccess?'checked':'')+'>')+
    toggle('도구 직접 실행<small>별도로 허용한 연결에서 호스트 계정으로 셸·SSH 명령 실행과 DB 조회를 허용합니다.</small>',
    '<input id="peerDirectTools" class="setSwitch" type="checkbox" role="switch" '+(status.devices[device].directTools?'checked':'')+'>'):'')+
   button('apply:'+(device||''),'저장','primary act')+button('home','취소'));
  // An inherited exclusion is not a device choice.
  if(page)page.scopeEdit={device:device||null,excluded:[...excluded]}
 }
 function scopeChanges(page,device){
  const edit=page?.scopeEdit;
  if(!edit||edit.device!==device)throw Error('공유 설정을 다시 열어 주세요.');
  const excluded=new Set(edit.excluded),edited=[];
  for(const el of page.querySelectorAll('[data-scope]')){
   const id=el.dataset.scope;
   if(el.disabled||el.checked===el.defaultChecked)continue;
   edited.push(id);
   if(el.checked)excluded.delete(id);else excluded.add(id)
  }
  const args={device,excluded:[...excluded],edited};
  for(const [key,id] of Object.entries({fileRead:'peerFileRead',directTools:'peerDirectTools',browserAccess:'peerBrowserGrant',gitRead:'peerGitRead'})){
   const el=page.querySelector('#'+id);
   if(el&&el.checked!==el.defaultChecked)args[key]=el.checked
  }
  return args
 }
 function detail(title,html){
  return settingsDetail(7,title,html)
 }
 function manage(){
  const st=status,on=st.computer&&st.ip;
  detail(esc(st.machine)+' 공유',setGroup('',
   setLine('다른 기기 연결<small>연결한 기기는 내 계정으로 작업을 실행하고 승인할 수 있어요.</small>'+ (st.ip?'<small>'+esc(st.ip)+'</small>':''),
    button(on?'invite':'enable',on?'연결 코드 만들기':'공유 시작','flatBtn'))+
   (st.computer?setLine('공유 예외',button('scope','편집'+ic('ChevronRight',12),'flatBtn')):'')+
   st.rooms.filter(r=>!r.scope).map(r=>setLine(esc(r.name),button('confirm:unshare:'+r.id,'개별 공유 해제'))).join('')+
   (st.ip?setLine('이 컴퓨터 공유',button('confirm:disable','공유 중지','flatBtn red')):''))+
   button('home',ic('ChevronLeft',13)+'컴퓨터','flatBtn'))
 }
 function peerMenu(id){
  const anchor=$('[data-go="peer:options:'+CSS.escape(id)+'"]'),p=status.peers[id];
  if(!anchor)return;
  const key=p?p.pk:id,d=status.devices[key],items=[];
  if(p)items.push({label:'별칭 편집',go:'peer:alias:'+id,icon:'Pencil'});
  if(d)items.push({label:d.computer?'공유 예외':'컴퓨터 공유 허용',go:'peer:scope:'+key,icon:'SlidersHorizontal'});
  items.push({label:'세부 정보',go:'peer:info:'+id,icon:'Info'});
  if(p)items.push({label:'목록에서 제거…',description:machine()+'에서 '+p.name+'에 접속하는 연결을 지웁니다.',go:'peer:confirm:forget:'+id,divider:true});
  if(d)items.push({label:'상대 기기 접근 해제…',description:d.name+'에서 '+machine()+'에 접속하지 못하게 합니다.',go:'peer:confirm:revoke:'+key,divider:!p});
  skiffMenus.list(anchor,items,{choice:true,name:'컴퓨터 관리',end:true,width:254})
 }
 function peerInfo(id){
  const p=status.peers[id],d=status.devices[p?p.pk:id];
  if(!p&&!d)return open();
  const {bots,conversations}=botRoomCounts(p?rooms.filter(r=>r.peer===id):[]);
  detail(esc(p?.name||d.name),setGroup('',
   setLine('주소',esc(p?.ip||d?.ip||'확인 중'))+
   (p?setLine('공유 이름','<span data-device-name="'+esc(p.pk)+'">'+esc(p.sharedName||d?.name||p.name)+'</span>'):'')+
   (p&&feeds.get(id)?.loaded&&!feeds.get(id).denied?setLine(feeds.get(id).offline?'마지막 동기화':'공유 항목',
    '대화 '+conversations+' · 봇 '+bots+' · 레포 '+feeds.get(id).targets.length):''))+
   button('home',ic('ChevronLeft',13)+'컴퓨터','flatBtn'))
 }
 function confirmPeer(op,id){
  const st=status,peer=st.peers[id],device=st.devices[id];
  const entry={
   disable:['공유 중지','연결한 모든 기기에서 이 컴퓨터에 접근할 수 없게 됩니다.'],
   revoke:['상대 기기 접근 해제',device&&device.name+'에서 '+machine()+'에 더 이상 접속할 수 없습니다. 이 기기에 저장한 연결은 유지됩니다.'],
   forget:['목록에서 제거',peer&&machine()+'에서 '+peer.name+'에 접속하는 연결을 지웁니다. 상대 기기의 접근 권한은 유지됩니다.'],
   unshare:['개별 공유 해제','이 대화의 개별 공유를 해제합니다.']
  }[op];
  if(!entry?.[1])return open();
  detail(entry[0],'<p>'+esc(entry[1])+'</p><div class="row">'+button('home','취소')+button(op+(id?':'+id:''),entry[0],'flatBtn red')+'</div>')
 }
 function computerRows(){
  const rows=computerConnections(status);
  return rows.map(({id,peer,device})=>{
   const feed=peer&&feeds.get(id),name=peer?.name||device.name;
   const direction=peer&&device?'양방향':peer?'내가 접속':status.ip?'이 컴퓨터에 접근 허용':'이 컴퓨터 공유 중지됨';
   const state=feed?(feed.offline?'연결 끊김':feed.denied?'연결 확인 필요':feed.loaded?'연결됨':'확인 중'):'';
   return computerRow('Monitor',name,direction,state,!!feed?.loaded&&!feed.offline&&!feed.denied,
    ib('peer:options:'+id,'MoreHorizontal',name+' 관리','flatIc',16),peer?'data-peer-row':'data-device-row')
  }).join('')||'<p class="small">연결된 컴퓨터가 없습니다.</p>'
 }
 function computerRow(icon,name,sub,state,on,actions,attrs=''){
  return '<div class="computerRow" '+attrs+'>'+ic(icon,17)+
   '<div class="computerName">'+(attrs?'<strong>'+esc(name)+'</strong>':
    btn('peer:alias','<strong>'+esc(name)+'</strong>'+ic('Pencil',12),'computerAlias',name+' · 별칭 편집'))+'<small>'+esc(sub)+'</small></div>'+
   '<span class="computerStatus'+(on?' online':'')+'">'+esc(state)+'</span>'+actions+'</div>'
 }
 function paintComputers(){
  const page=$('#computerPage'),st=status;
  if(!st||!page?.querySelector('#peerRooms'))return;
  const shared=!!st.ip&&st.computer;
  const body=setGroup('이 컴퓨터',computerRow(mac?'Laptop':'Monitor',st.machine,mac?'macOS':'Windows',
   shared?'공유 중':st.ip?'개별 공유 중':'공유 안 함',!!st.ip,
   button('manage',(st.ip?'공유 관리':'공유')+ic('ChevronRight',12),'flatBtn')))+
   '<section class="setGroup"><h3 class="row">연결된 컴퓨터'+button('add',ic('Plus',14)+'컴퓨터 추가','flatBtn end')+'</h3><div id="peerRooms" class="computerList">'+computerRows()+'</div></section>';
  if(page.rendered===body)return;
  const focused=page.contains(document.activeElement)&&document.activeElement.dataset.go;
  if(page.querySelector('[data-menu-open]'))skiffMenus.close();
  page.innerHTML=page.rendered=body;
  if(focused)($('[data-go="'+CSS.escape(focused)+'"]',page)||$('button',page))?.focus({preventScroll:true})
 }
 async function open(){
  if(!desktop.enabled||desktop.child)return;
  const page=detail('','<div id="peerRooms" role="status">연결 확인 중…</div>');
  page.rendered=null;
  paintComputers();
  try{
   await refresh();
   if(page.isConnected)paintComputers()
  }catch(e){
   if(page.querySelector('#peerRooms'))detail('','<p class="red" role="alert">'+esc(String(e))+'</p>'+button('home','다시 시도'))
  }
 }
 // Keep only completed history in memory. Never restore live approvals,
 // tool/browser state, form inputs or a cursor from another grant.
 const recentRooms=new Map();
 function forgetPeerHistory(peer){
  for(const key of recentRooms.keys())if(key.startsWith(peer+'/'))recentRooms.delete(key)
 }
 const historyScope=r=>JSON.stringify([status?.peers[r.peer]?.pairing,r.scope,r.chatRevision,
  r.gitRead,r.fileRead,r.browserGeneration,r.directGeneration,r.browserAccess,r.directTools,r.provider]);
 function rememberRoom(r){
  if(!paired(r)||r.offline||r.unmade||r.bot||r.reread||r.run||!r.synced||!r.turns||!r.rows?.length||
    r.rows.length>50||r.rows.some(t=>t.streaming||t.open.size||t.unsure?.size)||!status?.peers[r.peer]?.pairing)return;
  const feed=feeds.get(r.peer),scope=historyScope(r);
  if(!feed||feed.offline||feed.denied||!rooms.some(item=>keyOf(item)===r.key&&historyScope(item)===scope))return;
  const {rows,turns,seq,historyAfter,historyBefore}=r;
  if(rows.reduce((n,t)=>n+(t.prompt?.length||0)+(t.text?.length||0),0)>250000)return;
  // Invalidate any previous long poll before moving its projection.
  r.version=(r.version||0)+1;
  const stamp=Symbol(),entry={stamp,data:{rows,turns,seq,historyAfter,historyBefore},
   matches:item=>feeds.get(item.peer)===feed&&!feed.offline&&!feed.denied&&!item.offline&&scope===historyScope(item)};
  recentRooms.set(r.key,entry);
  if(recentRooms.size>3)recentRooms.delete(recentRooms.keys().next().value);
  expireRoom(r.key,stamp)
 }
 function expireRoom(key,stamp){
  setTimeout(()=>{if(recentRooms.get(key)?.stamp===stamp)recentRooms.delete(key)},90000)
 }
 // Bot chats have no project tool tray. Show the requested tab in place
 // of the inspector, without touching the user's saved project selection.
 function closeBotPage(room,temporary=false){
  const pin=room?.botPage;
  if(!pin)return;
  // A brief interruption of chat sync should clear the picture and queued
  // input. Keep the tab receipt for the normal, short reconnect window.
  if(!temporary){room.botPage=null;pin.browserAccess=false}
  peerBrowser.leave(pin);
  pin.box?.remove();pin.box=null
 }
 function showBotPage(room){
  const pair=$('.botPair');
  if(!room.botBrowser||room.offline||!pair)return closeBotPage(room);
  if(dialog.open||desktop.child||room.scheduledAt)return;
  const hint=room.browserPanel;
  if(hint&&hint.tab!==room.seenBotTab){
   const pin=browserComputer.pagePin(hint,room);
   if(!pin)return closeBotPage(room);
   closeBotPage(room);
   room.seenBotTab=pin.tab;room.botPage=pin
  }
  const pin=room.botPage;
  if(!pin||pin.box?.isConnected)return;
  const box=document.createElement('aside');
  box.id='peerBrowser';box.className='botPreview col';box.setAttribute('aria-label','봇 브라우저');
  pair.append(box);pin.box=box;pin.tabOnly=true;
  pin.closed=()=>{if(room.botPage===pin&&pin.box===box)closeBotPage(room)};
  peerBrowser.mount(box,pin,args=>{
   if(room!==active||!box.isConnected||room.botPage!==pin||room.offline||!room.botBrowser||
      pin.peer&&!status?.peers?.[pin.peer])throw Error('브라우저 연결이 바뀌었습니다.');
   return rpc(pin.peer,{op:'browser',session:pin.id,start:0,...args})
  })
 }
 function leave(){
  closeBotPage(active);
  if(active)rememberRoom(active);
  peerBrowser.leave(active);clearTimeout(timer);active=null
 }
 // Keep peer input and results out of local terminal tabs and conversation snapshots.
 async function mountDirect(r,box){
  const sql=r.tool==='sql',start=r.start,grant=r.directGeneration;
  const call=args=>rpc(r.peer,{op:'projectTool',session:r.id,start,...args});
  // Tools taken away and given back are another grant: an answer from before is not shown.
  const valid=()=>(r.borrowed?box.isConnected:active===r)&&r.start===start&&r.directGeneration===grant&&r.directTools&&!r.offline;
  if(r.borrowed)box.onclick=e=>{if(e.target.closest('[data-go="peer:reloadTools"]')){e.stopPropagation();mountDirect(r,box)}};
  box.textContent='연결 확인 중…';
  try{
   const {connections}=await call({action:'list'});
   if(!valid())return;
   const rows=connections.filter(c=>sql?['postgres','mysql','mariadb'].includes(c.driver):['local','ssh'].includes(c.driver));
   const computer=computerLabel(r.peer,r.host);
   const heading='<div class="row"><b class="cut">'+computer+' · '+esc(r.repo||r.name)+'</b>'+button('reloadTools','새로고침','softBtn end')+'</div>';
   if(!rows.length){
    box.innerHTML=heading+'<p>'+computer+'에서 사용할 수 있는 '+(sql?'데이터베이스':'터미널')+'이 없습니다.</p>';
    return
   }
   const label=c=>c.id==='@terminal'?c.name:[c.name,c.driver,c.environment==='production'?'운영':c.environment==='staging'?'스테이징':''].filter(Boolean).join(' · ');
   box.className='col '+(sql?'pgQuery':'termLeaf liveLeaf');
   box.innerHTML='<div class="row termTop">'+ic(sql?'Database':'SquareTerminal',13)+
    '<select aria-label="원격 연결">'+rows.map(c=>'<option>'+esc(label(c))+'</option>').join('')+'</select>'+
    ib('peer:reloadTools','RefreshCw','연결 새로고침','flatIc',13)+'</div>'+
    '<section class="pgEditor"><div class="row small cut">'+esc(r.repo||r.name)+' · '+(sql?'읽기 전용':'명령마다 새 셸에서 실행')+'</div>'+
    '<textarea aria-label="'+(sql?'SQL':'명령')+'" rows="6" spellcheck="false" maxlength="'+(sql?16000:4096)+'" placeholder="'+(sql?'SELECT …':'명령 입력')+'"></textarea>'+
    '<div class="row pgActions"><button type="button" class="flatBtn" hidden disabled>취소</button><button type="button" class="primary act end">'+(sql?'조회':'실행')+'</button></div></section>'+
    '<div class="pgResult"><div class="row"><div class="small" role="status"></div><button type="button" class="softBtn end" data-add-result title="선택한 부분, 없으면 전체를 대화에 추가" hidden>대화에 추가</button></div><div class="scroll peerOutput"></div></div>';
   const select=box.querySelector('select'),edit=box.querySelector('textarea'),[cancel,run]=box.querySelectorAll('.pgActions button');
   // What the other computer showed here, for the conversation beside it. Only
   // rows, columns or lines are named: that computer has the result.
   const adder=box.querySelector('[data-add-result]');
   let shown=null,part=null;
   const show=x=>{shown=x;part=null;adder.hidden=!x||!!r.borrowed||!takesCites(r.peer)};
   const chosen=()=>sql?citedCells(out.querySelector('table')):pickedRefs.linesIn(out.querySelector('pre'));
   adder.onpointerdown=()=>{part={of:shown,some:chosen()}};
   adder.onkeydown=()=>{part=null};
   adder.onclick=()=>{
    const x=shown,{of,some}=part||{of:x,some:chosen()};part=null;
    if(!x||!valid()||active!==r)return;
    if(of!==x)return toast('결과가 바뀌었어요. 다시 선택하세요.');
    if(some?.bad)return toast(sql?noCells:pickedRefs.noLines);
    if((some?.rows||some?.cells||[]).length>200)return toast('한 번에 200행까지 추가할 수 있어요.');
    if(sql&&!some&&x.rows>200)return toast('한 번에 200행까지 추가할 수 있어요.');
    const range=sql?some||{rows:[...Array(x.rows).keys()],columns:[...Array(x.columns).keys()]}:some||{from:1,to:x.lines};
    return pickedRefs.add({kind:sql?'rows':'output',source:{id:x.id,revision:x.revision,result:x.result,...range}})
   };
   const info=box.querySelector('[role=status]'),out=box.querySelector('.peerOutput');
   const draft=r.toolDrafts??=new Map();
   let armed=false;
   const key=()=>rows[select.selectedIndex].id;
   const reset=()=>{armed=false;cancel.hidden=cancel.disabled=true;run.textContent=sql?'조회':'실행';info.textContent=''};
   select.onchange=()=>{reset();show(null);out.replaceChildren();edit.value=draft.get(key())||''};
   select.onchange();
   edit.oninput=()=>{reset();draft.set(key(),edit.value)};
   cancel.onclick=reset;
   const disarm=e=>{
    if(e.key==='Escape'&&armed&&!e.isComposing&&e.keyCode!==229){e.preventDefault();e.stopPropagation();reset()}
   };
   run.onkeydown=cancel.onkeydown=disarm;
   edit.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229)return;
    disarm(e);
    if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.repeat){e.preventDefault();e.stopPropagation();run.click()}
   };
   run.onclick=async()=>{
    if(!box.isConnected||!valid()||run.disabled||!edit.value.trim())return;
    const c=rows[select.selectedIndex];
    // The user just requested this specific command/query. Only production,
    // an explicit ask rule or an older host requires another confirmation.
    if(!armed&&c.confirm!==false){
     armed=true;cancel.hidden=cancel.disabled=false;info.innerHTML=computerLabel(r.peer,r.host)+' · '+esc(label(c));run.textContent=sql?'이번만 조회':'이번만 실행';return
    }
    reset();box.querySelector('[data-go]').disabled=run.disabled=edit.disabled=select.disabled=true;
    info.textContent='실행 중…';show(null);out.replaceChildren();
    try{
     const data=await call({action:sql?'query':'command',connection:c.id,revision:c.revision,confirmed:true,[sql?'sql':'command']:edit.value});
     if(!valid())return;
     if(sql){
      info.textContent=data.rows.length+'행'+(data.more||data.clipped?' · 일부만 표시':'');
      const tr=(row,tag)=>'<tr>'+row.map(v=>'<'+tag+'>'+esc(String(v??'NULL'))+'</'+tag+'>').join('')+'</tr>';
      out.innerHTML='<table class="mono"><thead>'+tr(data.columns,'th')+'</thead><tbody>'+data.rows.map(row=>tr(row,'td')).join('')+'</tbody></table>'
     }else{
      info.textContent=(data.timedOut?'시간 초과':'종료 코드 '+(data.exitCode??'미확인'))+' · '+data.durationMs+'ms'+(data.truncated?' · 일부만 표시':'');
      out.appendChild(document.createElement('pre')).textContent=[data.stdout,data.stderr].filter(Boolean).join('\n').replaceAll('\r\n','\n')
     }
     const text=sql?'':out.textContent;
     if(data.result&&(sql?data.rows.length:text.trim()))
      show({id:c.id,revision:c.revision,result:data.result,...(sql?{rows:data.rows.length,columns:data.columns.length}:{lines:text.split('\n').length})})
    }catch(e){if(valid())info.textContent=String(e)+' · 실행 여부를 확인한 뒤 다시 시도하세요.'}
    finally{box.querySelector('[data-go]').disabled=run.disabled=edit.disabled=select.disabled=false}
   };
  }catch(e){if(valid())box.textContent=String(e)}
 }
 const peerTabs=['tasks','git','browser','shell','sql','files'];
 // An older host has the registered folder there in place of a worker's own.
 const working=r=>!r.parent&&!r.worktree||feeds.get(r.peer)?.fileWork===1;
 function available(r,id){
  if(id==='tasks')return true;
  if(['browser','shell','sql'].includes(id)&&r.peer&&r.scope?.startsWith('p:'))return true;
  if(id==='browser')return !!r.browserAccess;
  return !r.offline&&!!({git:r.gitRead,files:r.fileRead&&working(r),shell:r.directTools,sql:r.directTools})[id]
 }
 function sharedTools(r){
  const current=available(r,r.tool)?r.tool:'tasks';
  const content={browser:current==='browser'&&browserComputer.selected()?browserComputer.panel():'<div id="peerBrowser" class="col" role="region" aria-label="원격 브라우저"></div>',
   files:'<div id="peerFiles" class="scroll workBody"></div>',git:current==='git'?reviewing(r)?reviewView.side():gitView.slot():''};
  const independent=['browser','shell','sql'].includes(current),pinned=independent&&browserComputer.selected(current);
  if(current==='browser'&&!pinned&&liveBrowser.device()===r)
   content.browser=liveBrowser.panel([],'<div id="peerBrowser" data-linked-web class="col" role="region" aria-label="브라우저"></div>');
  if(current==='browser'&&!pinned&&!r.browserAccess||['shell','sql'].includes(current)&&!pinned&&(!r.directTools||r.offline))content[current]='<p class="pad">현재 컴퓨터에서 사용할 수 없습니다. 위에서 실행 컴퓨터를 선택하세요.</p>';
  if(pinned&&current!=='browser')content[current]=browserComputer.panel(current);
  const order=[...new Set([...lay().order,...peerTabs.keys()])];
  const tabs=order.map(i=>{
   const id=peerTabs[i];
   if(!id||(!r.scope?.startsWith('p:')&&i))return '';
   const reason=r.offline?'연결 중단':id==='files'&&r.fileRead&&!working(r)?'실행 컴퓨터의 Skiff를 업데이트하세요.':'실행 컴퓨터의 공유 범위와 대화 권한을 확인하세요.';
   return toolTab(i,'peer:tool:'+id,current===id,'',available(r,id)?'':toolNames[i]+' · '+reason)
  }).join('');
  return '<div class="toolHead row"><div class="tools row">'+tabs+'</div>'+
   '<span class="toolCaption row">'+ic(toolIcons[peerTabs.indexOf(current)],14)+toolNames[peerTabs.indexOf(current)]+'</span>'+
   (current==='browser'&&!pinned&&!content.browser.includes('data-device-browser')?'':ib('peer:wide',$('.sharedPair')?.classList.contains('peerWide')?'Minimize2':'Maximize2','도구 전체 화면 전환','flatIc',13))+toolTray.close()+'</div>'+
   (independent?browserComputer.button(r.host,r.offline,current,r.peer,r.synced):toolPlace(r))+
   (content[current]??(current==='tasks'?'':'<div id="peerToolForm" class="scroll pad"></div>'))+
   '<div id="peerTasks" class="scroll workBody pad liveInspector"'+(current!=='tasks'?' hidden':'')+'></div>'
 }
 // Only refresh a visible tree. Rotate through expanded directories without
 // re-fetching the entire repository or disturbing the current draft.
 async function refreshPeerTree(){
  const r=active,t=r?.tree;
  if(!t||r.tool!=='files'||!available(r,'files')||document.hidden||!document.hasFocus()||!$('#peerFiles')||t.checking)return;
  const dirs=shownDirs(t);
  if(!dirs.length)return;
  const dir=dirs[(t.cursor||0)%dirs.length],before=t.dirs.get(dir);
  t.cursor=(t.cursor||0)+1;
  if(before?.loading)return;
  t.checking=true;
  try{showPeerDir(r,t,dir,before,await listPeer(r,dir))}
  finally{t.checking=false}
 }
 const listPeer=(r,dir)=>rpc(r.peer,{op:'fileTree',session:r.id,start:r.start,dir}).catch(()=>({error:'폴더를 열지 못했습니다. 목록을 새로고침하세요.'}));
 function showPeerDir(r,t,dir,old,next){
  if(active!==r||r.tree!==t||!available(r,'files'))return;
  const did=takeDir(t,dir,old,next),read=centre.read();
  if(did)paintPeerFiles(r);
  // Its row tells that the open file changed as well.
  if(did==='moved'||did&&!old.loading&&read?.peer&&read.path.split('/').slice(0,-1).join('/')===dir)centre.refresh(r.id)
 }
 window.setInterval(refreshPeerTree,5000);
 function paintPeerFiles(r){
  const box=$('#peerFiles'),start=r.start;
  if(!box||active!==r||!available(r,'files'))return;
  const t=r.tree??={dirs:new Map(),open:new Set()},name=r.repo||r.name;
  const valid=()=>active===r&&r.start===start&&r.tree===t&&available(r,'files');
  async function load(dir){
   if(!valid()||t.dirs.has(dir))return;
   const mark={loading:true};t.dirs.set(dir,mark);
   const next=await listPeer(r,dir);
   if(valid())showPeerDir(r,t,dir,mark,next)
  }
  const filter=box.querySelector('.fileSearch'),typing=filter===document.activeElement;
  const focus=box.contains(document.activeElement)&&document.activeElement.dataset.go;
  box.innerHTML='<div class="pad localFiles">'+renderFileTree(name,t,load,true,null,'peer:file',r.branch||'')+'</div>';
  markPreview(box.querySelector('.localFiles'));
  if(filter)filterFiles(box.querySelector('.localFiles'),filter,typing);
  if(focus)Array.from(box.querySelectorAll('[data-go]')).find(el=>el.dataset.go===focus)?.focus({preventScroll:true})
 }
 // SQL and terminal forms stay mounted in memory between tab switches.
 // An armed confirmation may have missed a rename while detached.
 function restoreDirect(box,form,r){
  for(const el of form.querySelectorAll('[data-peer-name]'))if(el.dataset.peerName===r.peer)el.textContent=r.host;
  box.replaceWith(form)
 }
 // The text of a tracked file there needs both reading grants.
 const texts=r=>!!r&&paired(r)&&feeds.get(r.peer)?.fileText===1&&!!r.gitRead&&available(r,'files');
 async function text({peer,room,start,path}){
  if(active?.key!==room||active.peer!==peer||active.start!==start)throw '파일을 열 수 없어요.';
  const got=await read(active,{op:'fileText',path}).catch(e=>{throw isOffline(e)?'연결이 끊겨 파일을 열 수 없어요.':e});
  if(typeof got.text!=='string')throw '파일을 열 수 없어요.';
  return {text:got.text,place:active?.tree?.place}
 }
 function openFile(r,path){
  if(!texts(r))return;
  centre.open({kind:'file',peer:r.peer,room:r.key,start:r.start,repo:r.id,path,key:JSON.stringify([r.key,r.start,path]),title:path.split('/').at(-1),icon:'FileText',hint:path})
 }
 function updateTools(){
  const panel=$('#peerTools'),r=active;
  // A text that may not be read any more leaves the screen at once.
  if(r&&$('[data-read="file"],[data-read="git"]')&&!centre.read())return render();
  if(!panel||!r)return;
  if(!available(r,r.tool))r.tool='tasks';
  if(!available(r,'files')||r.treeStart!==r.start){r.tree=null;r.treeStart=r.start}
  if(!r.browserAccess)peerBrowser.leave(r);
  if(!r.directTools||r.offline||r.directStart!==r.start||r.directGrant!==r.directGeneration){
   r.directForms=new Map();r.directStart=r.start;r.directGrant=r.directGeneration;
   if(!r.directTools)r.toolDrafts?.clear()
  }
  const key=[r.tool||'tasks',reviewing(r),browserComputer.selected(r.tool)?.key,!!r.gitRead,!!r.fileRead,working(r),texts(r),!!r.directTools,r.directGeneration,!!r.browserAccess,r.browserGeneration,r.start,!!r.offline].join('/');
  if(panel.dataset.key!==key){
   peerBrowser.unmount();
   if(r.offline||!r.browserAccess){
    r.imageScope=null;
    if(dialog.open&&dialog.querySelector('[data-peer-image]'))closeModal()
   }
   else if(r.peer&&r.imageScope!==browserDrafts.remote(r))restoreScreens(r);
   paintScreens(r);
   panel.dataset.key=key;panel.innerHTML=sharedTools(r);toolTray.sync();refreshTasks();
   if(r.tool==='files')paintPeerFiles(r);
   if(r.tool==='browser'&&r.browserAccess&&!browserComputer.selected()&&$('#peerBrowser:not([data-device-browser])')){
    const start=r.start;
    r.nativeUrl=liveBrowser.device()===r?url=>liveBrowser.openDevice(r,url):null;
    r.attach=data=>addScreen(r,start,data);
    peerBrowser.mount($('#peerBrowser'),r,args=>rpc(r.peer,{op:'browser',session:r.id,start,browserGeneration:r.browserGeneration,...args}))
   }
   const box=$('#peerToolForm');
   if(box){
    const forms=r.directForms??=new Map(),saved=forms.get(key);
    if(saved?.querySelector('textarea'))restoreDirect(box,saved,r);
    else{forms.set(key,box);mountDirect(r,box)}
   }
  }
  gitView.mount()
 }
 const titleOf=r=>r.session&&!r.untitled?r.name:titles.get(keyOf(r))||r.name;
 const heading=r=>[explorerModel().forRoom(r)?.name||r.group||r.host,titleOf(r),r.peer?r.host:machine()].join(' / ');
 const delivery=r=>r.scope?.startsWith('b:')?(r.repo?'승인 요청':'대화 전용'):r.worktree?'독립 워크트리 · 조회 중':
  r.limited?'선택 파일 · 조회 중':r.blocked?(r.status===teamPhases.approval?r.status:['done','interrupted'].includes(r.crewPhase)?r.status:'팀 작업 중'):isArchived(r)?'보관됨 · 전송 시 복원':
  r.composer?.rev?(r.untitled&&!r.rows?.length?'새 대화':'이전 대화 이어서'):(r.plan?'계획 먼저 · 승인 요청':'승인 요청');
 // A team only delays a message for a host that keeps it.
 const readOnlyRoom=r=>r.worktree||r.limited||r.blocked&&!r.hosted;
 // Restore only on a live, authorized room. Recheck the web profile even
 // when the user stays on the task panel and never opens the browser.
 function saveScreens(r,items,finish=false){
  if(!r.peer||!r.browserAccess)return;
  const text=items?.length||screens.has(r.key)?drafts.get(r.key):null;
  return browserDrafts.compose(browserDrafts.remote(r),items,text,text!=null?unsent.get(r.key):null,finish)
 }
 async function restoreScreens(r){
  const scope=browserDrafts.remote(r),ticket=Symbol();
  r.loadingImages=ticket;
  const valid=()=>active===r&&r.loadingImages===ticket&&r.browserAccess&&!r.offline&&scope===browserDrafts.remote(r);
  try{
   const [saved,entry]=await Promise.all([browserDrafts.get(scope,'images'),browserDrafts.get(scope,'text')]);
   if(!valid())return;
   const list=screens.get(r.key)?.items||saved?.items||[];
   if(list.length){
    const {connections}=await rpc(r.peer,{op:'browser',action:'list',session:r.id,start:r.start,browserGeneration:r.browserGeneration});
    if(!valid())return;
    const filtered=list.filter(i=>browserDrafts.allows(connections,i));
    const items=filtered.length===list.length?list:filtered;
    if(items.length){
     screens.set(r.key,{scope,start:r.start,items});
     if(entry?.text!=null&&!drafts.has(r.key)){
      drafts.set(r.key,entry.text);$('#peerDraft').value=entry.text;
      if(entry.pending)unsent.set(r.key,entry.pending)
     }
    }else screens.delete(r.key);
    if(items.length!==list.length){unsent.delete(r.key);saveScreens(r,items)}
   }
   r.imageScope=scope
  }catch(e){
   if(valid()&&isOffline(e))connectionFailure(r,e);
   else if(valid())toast('화면 첨부 권한을 다시 확인해 주세요.')
  }finally{
   if(r.loadingImages===ticket){r.loadingImages=null;paintScreens(r)}
  }
 }
 function paintScreens(r){
  const panel=$('#peerScreens');
  if(active!==r||!panel)return;
  const data=screens.get(r.key);
  if(data&&(data.start!==r.start||!r.browserAccess)){
   screens.delete(r.key);unsent.delete(r.key)
  }
  const list=r.offline||r.loadingImages||r.peer&&r.imageScope!==browserDrafts.remote(r)?[]:screens.get(r.key)?.items||[];
  if(panel.rendered===list)return;
  panel.rendered=list;
  panel.replaceChildren();
  list.forEach(({jpeg,label},i)=>{
   const item=document.createElement('div');item.className='row';
   item.innerHTML=button('screen:'+i,'<img alt="'+esc(label)+'">','flatBtn')+ib('peer:removeScreen:'+i,'X',label+' 삭제','flatIc',13);
   item.querySelector('img').src='data:image/jpeg;base64,'+jpeg;panel.append(item)
  });
  updatePeerDock(r)
 }
 function addScreen(r,start,data){
  if(r!==active||start!==r.start||!r.browserAccess||r.offline||readOnlyRoom(r))throw Error('대화 또는 브라우저 권한을 확인하세요.');
  const items=screens.get(r.key)?.items||[];
  if(items.length>=4)throw Error('화면은 최대 4개까지 첨부할 수 있어요.');
  if(busy||r.loadingImages||r.imageScope!==browserDrafts.remote(r))throw Error('초안을 불러오고 있어요. 잠시 후 다시 시도하세요.');
  const next=[...items,data];
  screens.set(r.key,{scope:browserDrafts.remote(r),start,items:next});unsent.delete(r.key);
  drafts.set(r.key,$('#peerDraft').value);saveScreens(r,next,true);
  paintScreens(r);$('#peerDraft')?.focus()
 }
 const editable=r=>!!r.composer?.rev&&executionModes.includes(r.composer.mode)&&!readOnlyRoom(r)&&!r.blocked;
 // The conversation runs on this computer, repository and branch.
 function peerLocation(r){
  const part=(icon,text,id,label)=>!text?'':available(r,id)?btn('peer:tool:'+id,ic(icon,13)+'<span class="cut">'+esc(text)+'</span>','cut',label+' · '+text):
   '<span class="row cut" title="'+esc(text)+'">'+ic(icon,13)+'<span class="cut">'+esc(text)+'</span></span>';
  const privacy=r.offline?'<span class="gold">오프라인</span>':r.peer?'<span class="row sessionPrivacy" title="공유 설정은 실행 컴퓨터에서 변경할 수 있습니다">'+ic('Link2',13)+'<span>공유 중</span></span>':'';
  return '<div class="row dockLocation" role="group" aria-label="실행 위치">'+btn('host',ic('Monitor',13)+'<span class="cut" id="peerHost">'+esc(r.peer?r.host:machine())+'</span>','cut','실행 컴퓨터 · '+(r.peer?r.host:machine()))+
   part('Folder',r.repo||r.name,'files','파일')+(r.place&&editable(r)?places.button('peer:dockPlace',r.place,r.branch,needLinks.of(r.key).length):part('GitBranch',r.branch,'git','Git'))+privacy+(editable(r)?contextStatus({context:r.composer.context},''):'')+'</div>'
 }
 function dockParts(r){
  const provider=providerNames[r.provider]||r.provider||'에이전트',worker=!!r.parent;
  const way=wayOf(r),waiting=queues(r)&&(r.run||queue.items(r.key).length);
  const target=worker?[r.worker,r.name].filter(Boolean).join(' · '):provider;
  const context={delivery:way?'':waiting?'대기열에 추가':delivery(r),worker:worker&&{mark:providerMark(r.provider),tag:r.worker||'워커',name:r.name,place:[r.repo,r.branch].filter(Boolean).join(' · ')},parent:worker&&'peer:dockParent'};
  const c=r.composer,enabled=editable(r);
  const tools=(enabled&&(r.fileRead||r.browserAccess)?addButton('peer:dockAdd'):'')+peerLocation(r)+
   (enabled?liveModeTools(c.mode,c.plan,levelName({level:c.cap}),'peer:dockModes',true):'');
  const control=r.offline&&!r.hosted||!r.rows?'':(r.run&&!r.offline?ib('peer:cancel','Square','응답 중단','cIc',15):'')+
   (readOnlyRoom(r)?r.run?'':'<small>실행 컴퓨터에서 관리</small>':r.run&&!way&&!queue.edit(r.key)?'':
    liveSend('peer:send',target,worker,way?way==='Queue':waiting,way||'','peer:dockWays',reviewing(r)?reviewView.sending():''));
  const bar=liveDockBar({tools,provider:r.provider,model:pickedModel(r.provider,c?.model,c?.effort),
   modelGo:enabled&&'peer:dockModel',actions:'<span id="peerControl" class="row">'+control+'</span>'});
  return {target,placeholder:worker?r.worker||r.name:provider,context,bar}
 }
 function peerDock(r){
  return liveDock({id:'peerDraft',...dockParts(r),queue:'<div id="peerTeam"></div><div id="pendingQueue"></div><div id="peerEdit"></div>',
   attachments:'<div id="peerNotes"></div><div id="peerCites"></div><div id="peerScreens" class="row wrap" aria-label="첨부 화면"></div>'})
 }
 function updatePeerDock(r){
  if(r===active&&r.scope?.startsWith('b:'))return liveBots.paint(r);
  const box=$('#peerDraft');
  if(!box||r!==active)return;
  const dock=box.closest('.liveComposer'),bar=dock.querySelector('.compFoot');
  const parts=dockParts(r),head=composerContext(parts.context);
  // Never replace the textarea or interrupt an IME composition on a catalog tick.
  if(bar.rendered!==parts.bar){
   patchLiveContent(bar,parts.bar,true);bar.rendered=parts.bar
  }
  if(dock.head!==head){
   patchLiveContent(dock.querySelector('.dockContext'),head);dock.head=head
  }
  const waiting=queues(r)?queue.items(r.key):[];
  const echoOnly=waiting.length===1&&r.firstEcho&&waiting[0].id===r.firstEcho.id&&waiting[0].sending&&
   !r.offline&&!waiting[0].drop&&!waiting[0].failed&&!waiting[0].unsure;
  for(const [id,html] of [['peerTeam',peerTeam.bar(r,$('#peerLog [data-live-team]')?.dataset.liveTeam)],['pendingQueue',waiting.length&&!echoOnly?pendingQueue(waiting,queueView(r)):''],
   ['peerEdit',queue.edit(r.key)?.ask?askBar(queue.edit(r.key).name,'peer:recover:leave:0'):queue.edit(r.key)?recoverEditBar(queue.edit(r.key).text,'peer:recover:leave:0',r.offline||r.loadingImages?0:recoverMissing(queue.edit(r.key),shots(r)),'peer:recover:without:0'):''],
   ['peerNotes',!readOnlyRoom(r)&&reviewable(r)?reviewView.chips():''],['peerCites',pickedRefs.chips(r.key,x=>x.type==='file'&&r.gitRead===false?'Git 조회 권한이 꺼졌어요. 켠 뒤 파일을 다시 선택하세요.':'')]]){
   const el=$('#'+id,dock);
   if(el.shown===html)continue;
   const go=el.contains(document.activeElement)&&document.activeElement.dataset.go;
   el.innerHTML=el.shown=html;
   if(go)$$('[data-go]',el).find(b=>b.dataset.go===go)?.focus({preventScroll:true})
  }
  box.setAttribute('aria-label',parts.target+' 메시지');
  // It is stored here and goes once the computer is back.
  box.readOnly=!!(r.offline&&!r.hosted||readOnlyRoom(r)||!r.rows);
  bar.inert=!!(r.offline&&!r.hosted||r.setting&&r.setting!=='model'||!r.rows);
  $('.dockModel',bar)?.setAttribute('aria-busy',String(r.setting==='model'))
 }
 const dockRequest=(r,op)=>({op,session:r.id,start:r.start,composerRevision:r.composer.rev});
 async function changeSetting(r,rev,field,value,effort=null){
  if(!r||r!==active||r.offline||r.setting||busy||!r.rows||readOnlyRoom(r))return;
  if(r.run&&field!=='model')return toast('응답이 끝난 뒤 설정을 바꾸세요.');
  if(rev!==r.composer?.rev)return toast('다른 기기에서 대화 설정이 바뀌었어요. 다시 선택해 주세요.');
  if(field==='model'&&effort&&!r.composer.effortSupport)throw Error('실행 컴퓨터를 업데이트한 후 다시 선택하세요.');
  if(r.composer[field]===value&&(field!=='model'||(r.composer.effort??null)===effort))return true;
  const feed=feeds.get(r.peer);if(!feed)return;
  let ack;
  r.setting=field;updatePeerDock(r);
  try{
   const next=await rpc(r.peer,{...dockRequest(r,'setComposer'),field,value,...(field==='model'&&r.composer.effortSupport?{effort}:{})});
   if(r.composer?.rev===rev){r.composer=next;r.plan=next.plan}
   if(field==='model'&&((next.effort??null)!==effort||next.model!==value))throw Error('다른 기기에서 선택을 변경했어요. 설정을 다시 확인하세요.');
   ack=next.rev
  }catch(e){
   if(isOffline(e))connectionFailure(r,e);
   if(r===active)toast(String(e))
  }finally{
   try{await refreshPeer(feed)}
   finally{r.setting=false;updatePeerDock(r)}
  }
  if(!ack)return false;
  if(ack!==r.composer?.rev){
   if(r===active)toast('다른 기기에서 대화 설정이 바뀌었어요. 다시 선택해 주세요.');
   return false
  }
  return true
 }
 function mention(r,path){
  const box=$('#peerDraft');
  if(r!==active||!box||box.readOnly||!available(r,'files'))return;
  const i=box.selectionStart,j=box.selectionEnd;
  const space=i&&!/\s$/.test(box.value.slice(0,i))?' ':'';
  box.setRangeText(space+'@'+JSON.stringify(path)+' ',i,j,'end');
  box.dispatchEvent(new Event('input',{bubbles:true}));
  box.focus({preventScroll:true})
 }
 function pickFile(r,anchor){
  return pickFrom(anchor,r.repo||r.name,()=>active===r&&available(r,'files'),
   dir=>rpc(r.peer,{op:'fileTree',session:r.id,start:r.start,dir}),path=>mention(r,path))
 }
 async function pickFrom(anchor,name,allowed,read,select,dir=''){
  if(!allowed()||!anchor?.isConnected)return;
  const title=dir||name;
  skiffMenus.list(anchor,[{label:'파일을 불러오는 중…',disabled:true}],{name:title});
  const valid=()=>allowed()&&skiffMenus.isOpen(anchor)&&anchor.isConnected;
  const open=path=>pickFrom(anchor,name,allowed,read,select,path);
  try{
   const data=await read(dir);
   if(!valid())return;
   const items=data.entries.map(e=>({label:e.name,description:e.blocked,disabled:!!e.blocked,
    icon:e.dir?'Folder':'FileText',run:()=>e.dir?open(e.path):allowed()&&select(e.path)}));
   if(dir)items.unshift({label:'상위 폴더',icon:'CornerUpLeft',run:()=>open(dir.split('/').slice(0,-1).join('/'))});
   if(!items.length)items.push({label:'빈 폴더',disabled:true});
   if(data.truncated)items.push({label:'처음 400개만 표시',disabled:true});
   skiffMenus.list(anchor,items,{name:title,width:330,search:items.length>9})
  }catch{if(valid()){skiffMenus.close();toast('파일 목록을 불러오지 못했어요.')}}
 }
 const modelWrites=new WeakMap(),sendingAfterModel=new WeakSet();
 // A model change is an asynchronous update to the conversation on the
 // execution computer. If Enter arrives first, wait for that exact update.
 // Never send a later draft, new attachments or a changed delivery method.
 async function afterModel(r,box){
  if(sendingAfterModel.has(r))return false;
  const write=modelWrites.get(r),entry=screens.get(r.key),draft=box.value;
  const context=()=>JSON.stringify([r.start,r.run,wayOf(r),queue.edit(r.key)?.id,queue.notes(r.key),
   pickedRefs.ids(r.key),needLinks.of(r.key),r.composer?.mode,r.composer?.plan]);
  const saved=context();
  sendingAfterModel.add(r);
  try{
   if(!await write||active!==r||!box.isConnected||draft!==box.value||entry!==screens.get(r.key))return false;
   if(busy||r.setting||r.offline||readOnlyRoom(r)||modelWrites.has(r)||saved!==context()){
    toast('대화 상태가 바뀌었어요. 작성한 내용을 확인하고 다시 보내세요.');return false
   }
   return true
  }finally{sendingAfterModel.delete(r)}
 }
 function peerModels(r,anchor,rev){
  const project=!r.parent&&explorerModel().forRoom(r);
  const root=project&&startMembers(project).find(m=>m.peer===r.peer)?.roots.find(t=>t.id===r.target);
  const valid=()=>active===r&&!r.offline&&!readOnlyRoom(r)&&r.composer?.rev===rev;
  return openModels(anchor,{
   provider:r.provider,providers:root?.choices||[r.provider],separate:true,valid,
   model:r.composer.model,effort:r.composer.effort,efforts:r.composer.efforts,supported:!!r.composer.effortSupport,
   saving(promise){
    modelWrites.set(r,promise);
    promise.finally(()=>{if(modelWrites.get(r)===promise)modelWrites.delete(r)})
   },
   load:provider=>rpc(r.peer,provider===r.provider?dockRequest(r,'models'):{op:'models',target:root.id,provider}),
   select:async(id,level,provider)=>{
    if(!valid())return false;
    if(provider!==r.provider)return newChat.other(project,r.peer,root.id,provider,id,level);
    if(!await changeSetting(r,rev,'model',id,level))return false;
    rev=r.composer.rev;
    return r.composer.model===id&&(r.composer.effort??null)===level
   }
  })
 }
 const applies=r=>({title:r.name||'',name:titleIn(r),choices:()=>linkChoices(r),call:call=>rpc(r.peer,{op:'queue',action:'apply',session:r.id,start:r.start,call},queue.pair(r.key))});
 function dockAction(op){
  const r=active,anchor=$('[data-go="peer:'+op+'"]')||$('[data-go="peer:dockAdd"]');
  if(!r||!anchor||r.offline||r.setting||!r.rows)return;
  if(op==='dockParent')return view(rooms.find(t=>t.peer===r.peer&&t.id===r.parent));
  if(op==='dockWays')return wayOf(r)&&wayMenu(anchor,wayOf(r),steerable(r),shots(r),way=>{
   if(active!==r||!r.run)return;
   pickWay(r.run,way);save();updatePeerDock(r);$('#peerDraft')?.focus()
  });
  if(!r.composer?.rev||readOnlyRoom(r))return;
  if(op==='dockAdd')return addMenu(anchor,{pick:r.fileRead&&'peer:dockPick',files:r.fileRead&&'peer:tool:files',mark:r.browserAccess&&'peer:dockMark'});
  if(op==='dockPick')return pickFile(r,anchor);
  if(op==='dockMark'&&r.browserAccess){
   toolTray.select(2);r.tool='browser';toolTray.sync();updateTools();
   const pen=$('#peerBrowser [data-web="mark"]');
   if(pen)pen.click();else $('#peerBrowser input')?.focus();
   return
  }
  if(r.run&&op!=='dockModel')return toast('응답이 끝난 뒤 설정을 바꾸세요.');
  const {rev,mode,cap,plan}=r.composer;
  if(op==='dockPlace')return r.place&&places.menu(anchor,r.place,{select:to=>changeSetting(r,rev,'location',to),
   apply:r.hosted&&!r.unmade&&!r.offline?applyDialog.entry(applies(r)):null,
   links:r.hosted&&!r.unmade&&!r.offline?needLinks.item(r.key,()=>linkChoices(r),titleIn(r),()=>{if(active===r)updatePeerDock(r)}):null});
  if(op==='dockModel')return peerModels(r,anchor,rev);
  if(op==='dockModes')return liveModeMenu(anchor,mode,cap,{select:n=>changeSetting(r,rev,'mode',n),plan,togglePlan:()=>changeSetting(r,rev,'plan',!plan),host:r.host})
 }
 function inline(){
  const r=active;if(!r||r.botThread)return '';
  if(r.bot)return liveBots.peerWorkspace(r,rooms,keyOf);
  return '<div class="desk '+(ui.botPage?'botDesk'+(ui.botFold?' noTree':''):lay().hidden?'noTree':'')+'">'+(ui.botPage?botSide():sideTree()+'<div class="split treeSplit" data-split="tree"></div>')+
   '<div class="stage col"><header class="appbar row" data-tauri-drag-region>'+ib(ui.botPage?'botList':'tree','PanelLeft','목록','flatIc treeOpen',15)+
    viewTabs(viewTab('showChat',breadcrumb(explorerModel().forRoom(r)?.name||r.group)+'<span id="peerTitle" class="cut" title="'+esc(heading(r))+'">'+esc(titleOf(r))+'</span>',!reviewing(r)&&!centre.active(),heading(r),{cls:'chatTab',close:ib('peer:back','X','대화 닫기','flatIc',13)})+
     (reviewable(r)?reviewTab(reviewing(r),!reviewing(r)&&!reviewView.changed()):'')+centre.tabs())+
    (ui.botPage?'':menuButton())+'<span class="dragSpacer grow" data-tauri-drag-region></span><small id="peerNetwork" class="connecting">연결 중</small><div class="row headerActions">'+toolTray.header()+'</div>'+desktop.controls()+'</header>'+
   '<div class="pair sharedPair">'+(ui.botPage?liveBots.chat(null,r):'<main class="chat col">'+(reviewing(r)?reviewView.slot():centre.view())+'<div class="scroll dialogue" id="history"'+(reviewing(r)||centre.active()?' hidden':'')+'><div class="historyInner" id="peerLog"></div></div>'+
   peerDock(r)+'</main>')+
   '<div class="split" data-split="tools"></div><aside id="peerTools" class="work col" aria-label="공유 작업">'+sharedTools(r)+'</aside></div></div></div>'
 }
 const paintTitle=r=>{
  const el=$('#peerTitle'),host=$('#peerHost'),bot=$('#peerBotTitle');
  if(bot)bot.textContent=r.home?r.name:r.botName+' · '+r.name;
  if(el){el.textContent=titleOf(r);el.title=heading(r)}
  if(host)host.textContent=r.peer?r.host:machine()
 };
 // The strip speaks up only while something is wrong or takes long.
 const network=text=>{const el=$('#peerNetwork');if(!el)return;el.textContent=text;el.className=text==='연결됨'?'connected':'gold'};
 function turnLabel(t){
  const open=[...t.open.values()];
  if(!open.length)return t.streaming?'작업 중':t.error?'중단':'완료';
  const questions=open.some(a=>a.questions),approvals=open.some(a=>!a.questions);
  return questions&&approvals?'답변·승인 대기':questions?'답변 대기':'승인 대기'
 }
 const workersOf=room=>rooms.filter(r=>r.peer===room.peer&&r.parent===room.id&&!r.verification);
 // Only children visible to this device contribute to the count. Opening
 // the row never subscribes to a private thread or switches the recipient.
 function peerCrews(room,rows){
  const lines=new Map(),sets=new Map(),children=workersOf(room),prompts=new Map();
  let preceding='';
  for(const t of rows){
   if(t.prompt&&!t.worker)prompts.set(t.run,t.prompt);
   if(t.crewId){
    const crew=children.filter(r=>r.crewId===t.crewId);
    // A session can contain several plans. Never relabel an older crew.
    const current=room.crewId===t.crewId,active=current&&room.blocked;
    const label=active&&!room.offline?crewPhaseLabel(room.crewPhase):'';
    const limited=current&&room.crewComplete!==true;
    const requested=current&&room.crewComplete?requestedCrew(t.prompt||preceding):0;
    if(crew.length)lines.set(t,workerLine(t.crewId,crew.map(r=>({
     id:r.id,go:'peer:room:'+keyOf(r),name:titleOf(r),status:statusOf(r),mark:providerMark(r.provider),provider:providerNames[r.provider],detail:r.repo,repo:r.repo,hint:r.activityHint
    })),label,'',{requested,limited,active,startedAt:t.startedAt,offline:room.offline}))
    else if(active)lines.set(t,'<span role="status">'+esc(room.offline?'연결 중단':label||'진행 상황 확인 중')+'</span>')
    if(active&&room.hosted&&!room.offline&&room.crewPhase==='review'){
     lines.set(t,'<div class="row wrap">'+lines.get(t)+button('teamReview','순서 선택','flatBtn end')+'</div>')
    }
   }
   preceding=t.userOnly?t.prompt:'';
   // Streamed delegated turns can also arrive without a separate room.
   if(!t.worker||t.open.size||t.unsure?.size||t.steers?.length)continue;
   const key=t.worker.parent||t.run;
   if(!sets.has(key))sets.set(key,new Map());
   sets.get(key).set(t.worker.session||t.run,t);
   lines.set(t,'')
  }
  const progress=peerTeam.progress(room);
  for(const [key,list] of sets){
   const tasks=[...list.values()],total=Number(tasks[0].worker.total);
   // The command to stop the team addresses a finale id. Its workers carry
   // the originating run, never the id of whichever team is newest.
   const p=progress?.run&&progress.run===key?progress:null;
   const line=workerLine(room.id+'-'+key,tasks.map(t=>({
    id:t.worker.session||t.run,name:t.worker.label||'워커',status:turnLabel(t),mark:providerMark(t.provider||room.provider),
    provider:providerNames[t.provider||room.provider],hint:t.activityHint,detail:teamReason(t.error||t.text||'').slice(0,240)
   })),p?.label||'','',{active:!!p||tasks.some(t=>t.streaming),startedAt:tasks[0].startedAt,requested:requestedCrew(prompts.get(key)),limited:!total||tasks.length!==total,offline:room.offline});
   lines.set(tasks[0],p?'<div class="row wrap" data-live-team="'+esc(p.id)+'">'+line+p.action+'</div>':line)
  }
  return lines
 }
 // Also the ones a request was split up between, which have no conversation
 // of their own. Another agent may have gone on with one of them.
 const crewOf=(room,runs=[])=>[...workersOf(room).map(r=>({tag:r.worker,name:titleOf(r),state:statusOf(r)})),
  ...new Map((room.rows||[]).filter(t=>runs.includes(t.worker?.parent)).map(t=>[t.worker.session,{tag:t.worker.label,name:t.prompt.slice(0,200),state:turnLabel(t)}])).values()];
 function pendingPrompt(room,rows){
  if(!queues(room)||room.offline)return;
  if(room.firstEcho){
   const first=room.firstEcho;
   if(!rows.length&&!queue.items(room.key).some(x=>x.id===first.id&&(!x.sending||x.drop||x.failed||x.unsure)))return first;
   delete room.firstEcho
  }
  const item=queue.claimed?.(room.key);
  if(item&&!rows.some(t=>t.run===item.id||t.requestId===item.id||(room.blocked&&room.crewId&&t.crewId===room.crewId)))return item
 }
 function sharedTasks(room,rows){
  const last=rows.findLast(t=>!t.worker&&!t.side);
  const latest=rows.slice(Math.max(0,rows.lastIndexOf(last)));
  const needs=each([...(room.pending||[])],([i,{a,label}])=>taskRequest('peer:locate:'+i,label,
   [room.host,room.repo||room.name].filter(Boolean).join(' · '),a.questions?'답변 대기':'승인 대기'));
  const waiting=room.browserWaiting&&room.browserAccess&&!room.offline;
  const workers=workersOf(room);
  const job=r=>btn('peer:room:'+keyOf(r),providerMark(r.provider)+'<span class="mono">'+esc(r.worker||'')+'</span>'+
   '<span class="grow">'+esc(titleOf(r))+'</span><small class="'+statusColor(r.status)+'">'+esc(statusOf(r)||'')+'</small>','remoteJob',titleOf(r)+' · 대화 열기');
  inspectorRequest(room,pendingPrompt(room,rows)?.text||last?.prompt||'');
  const asks=(room.offline?'':needs)+(waiting?taskRequest('peer:tool:browser','브라우저 열기',room.host,'입력 대기'):'');
  const jobs=each(workers,job);
  const results=[],records=[];
  for(const t of latest)if(t.commandCounts)(t.commandCounts.unresolved||t.commandCounts.retested?results:records).push(commandPanel(t.run,t.commandCounts));
  const held=!room.offline&&room.status===teamPhases.approval&&!needs?'<p class="gold">'+esc(room.status)+'</p>':'';
  return (asks||held?pane('확인 필요',asks+held):'')+sharedChanges(room,rows,latest)+results.join('')+
   inspectorHistory(room,'flow',latest,t=>inspectorStep(t.worker?.label||providerNames[t.provider||room.provider]||room.provider,turnLabel(t),t.replyTime||t.time||'',t.open.size?'warn':t.error?'err':t.streaming?'':'ok'),jobs+records.join(''))
 }
 function sharedChanges(room,rows,latest){
  if(!room.gitRead)return '';
  const item=t=>({runId:t.run,workspaceChanges:t.workspaceChanges}),done=list=>list.filter(t=>!t.streaming).map(item).filter(showsChanges);
  const now=done(latest);
  const older=inspectorHistory(room,'changes',done(rows.slice(0,-latest.length||undefined)),m=>changeSummary(m,'inspector'));
  return inspectorFiles(now,older,!room.offline)
 }
 function refreshTasks(){
  refreshRequests();
  if(active?.rows&&$('#peerTasks')){
   patchLiveContent($('#peerTasks'),active.bot?liveBots.peerInfo(active,rooms,keyOf):sharedTasks(active,active.rows),true)
  }
 }
 function sync(room,wait=false){
  let watch=wait;
  return syncSession(room,request=>{
   if(watch){request.wait=true;watch=false}
   if(!room.hosted)return rpc(room.peer,request);
   return rpc(room.peer,{...request,queue:queue.version(room.key)}).then(data=>{queue.take(room.key,data.queue);return data})
  },turn=>{
   if(!turn.streaming||room.turns?.get(turn.run)!==turn)return;
   turn.revision++;
   if(room===active&&!room.offline&&!turn.open.size&&$('#peerLog'))paint(room,room.rows)
  })
 }
 // Full layout rebuilds may replace the entire workspace. Keep unsent values
 // in the current room only, never in state, localStorage or shared events.
 function rememberInputs(){
  if(!active||$('#history')?.dataset.sid!==active.key)return;
  active.inputs=$$('#peerLog .peerRequest input').map(el=>({
   id:el.id,value:el.value,range:el===document.activeElement?[el.selectionStart,el.selectionEnd]:null
  }))
 }
 function paint(room,rows){
  if((!room.session||room.untitled)&&room.scope?.startsWith("p:")&&rows[0]?.prompt&&!titles.has(room.key)){
   titles.set(room.key,promptTitle(rows[0].prompt));
   paintTitle(room);
   repaintTree()
  }
  const target=$('#peerLog');if(!target)return;
  const scroll=$("#history");
  if(target.rendered)rememberHistory();
  const editing=target.contains(document.activeElement),held=room.answered||asks.held();
  delete room.answered;
  // A request keeps its identity even if an earlier request resolves.
  const prior=new Map([...(room.pending||[])].map(([i,item])=>[item.key,i]));
  room.pending=new Map();room.rows=rows;
  const claimed=pendingPrompt(room,rows);
  if(target.claimed&&(!claimed||target.claimed.id!==claimed.id)){
   target.claimed.node.remove();target.claimed=null
  }
  if(!rows.length&&!claimed){
   target.innerHTML=room.scope?.startsWith('b:')?liveBots.welcome(room):'<p class="small">아직 메시지가 없어요. 이 컴퓨터에서 실행할 작업을 입력하세요.</p>';
   target.rendered=null
  }else if(!target.rendered){
   target.replaceChildren();target.rendered=new WeakMap();target.restored=new Map()
  }
  if(room.historyBefore&&!target.querySelector('[data-go="peer:earlier"]'))
   target.insertAdjacentHTML('afterbegin',button('earlier','이전 메시지 보기','softBtn earlier'));
  const trail=requestTrail(rows),fix=queues(room)&&queue.recovers(room.key),open=fix?queue.recovery(room.key):[];
  const crews=peerCrews(room,rows);
  for(const t of rows){
   const existing=target.rendered.get(t);
   let ask=existing?.ask||null;
   // A result the host reports by itself has no message before it.
   if(!t.worker&&t.prompt!=null&&t.prompt!==''&&!trail.repeats(t)){
    const stamp=recoverStamp(trail.mark(t),fix&&!String(t.run).startsWith('message-')?'peer:recover:edit:'+t.run:'')+(t.time?'<time>'+esc(t.time)+'</time>':'');
    if(!existing){
     target.insertAdjacentHTML('beforeend',userBubble(t.prompt,'','','',t.run));
     ask={el:target.lastElementChild.querySelector('.stamp')}
    }
    if(ask&&ask.shown!==stamp)ask.el.innerHTML=ask.shown=stamp
   }
   const failed=open.find(r=>r.run===t.run);
   if(failed?.limit?.reset)recovery.renew(room.key,failed.limit.reset,()=>{if(active?.key===room.key&&active.rows)paint(active,active.rows)});
   const again=failed?recoverRow(failed,{go:'peer:recover:',host:room.host}):'';
   const head=!t.streaming&&changeTotal(t)?restores.head({peer:room},t.run,t.workspaceChanges.record):'';
   const progress=crews.get(t)||'';
   const extra=recoverCount(trail.count(t))+again+head+progress+(room.offline?'offline':''),folded=!t.streaming&&trail.folded.has(t.run);
   // Keep open forms in the request lookup even on an unrelated event.
   if(existing&&existing.revision===t.revision&&existing.extra===extra&&existing.folded===folded&&!t.open.size)continue;
   if(t.userOnly||folded){
    existing?.node?.remove();existing?.steers?.remove();
    target.rendered.set(t,{node:null,ask,extra,folded,revision:t.revision});continue
   }
   const provider=t.provider||room.provider;
   const label=turnLabel(t);
   const speaker=room.bot?room.botName||room.name:providerNames[provider]||provider||'에이전트';
   const sender=turnStatus(esc(speaker),t,t.streaming&&!room.offline,room.offline&&t.streaming?'연결 중단':label==='완료'?'작업 완료':label);
   const compact=!!(t.worker&&crews.has(t)||t.crewId&&!t.text&&!t.error&&!t.open.size&&!t.unsure?.size)&&!again;
   const html=compact?'<div class="teamStrip" '+(progress?'':'hidden')+'>'+progress+'</div>':
   '<article data-key="reply-'+esc(t.run)+'" class="reply'+(t.error?' isWarn':t.streaming?' live':'')+'"><i class="turnNode"></i><div class="col">'+
   replySender(room.scope?.startsWith('b:')?liveBots.icon(room,16):providerMark(provider),sender+recoverCount(trail.count(t)),t.worker?.label||room.worker,t.replyTime,t.text?'peer:copyReply:'+encodeURIComponent(t.run):'')+
   (t.worker?'<p class="small">'+esc(t.prompt.slice(0,240))+'</p>':'')+
   renderReply(t,room.offline?null:undefined)+(t.crewId?progress:'')+(room.gitRead&&!t.streaming?changeSummary({runId:t.run,workspaceChanges:t.workspaceChanges},'peer',head,true):'')+(t.error&&t.error!==t.text&&!(room.bot&&t.error==='stopped')?'<p class="gold">'+esc(t.error)+'</p>':'')+
   (t.found&&!t.streaming?'<div class="steps">'+foundSources.html(room.peer??null,room.id,room.start,t.run)+'</div>':'')+
   (again||(t.unsure?.size?'<p class="gold">실행 결과 확인 필요 · '+esc(room.host)+'에서 확인</p>':''))+asks.stack('peer-'+t.run,[...t.open.values()].map(a=>{
    const key=JSON.stringify([t.run,a.id,a.questions?.map(q=>[q.id,q.isSecret])]);
    const i=prior.get(key)??room.nextId++;
    room.pending.set(i,{key,a,run:t.run,label:t.worker?.label||'메인'});
    const form=a.questions?a.questions.map((q,j)=>input('peerQ'+i+'-'+j,esc(q.question||q.header),q.isSecret?'password':'text')).join('')+
     button('answer:'+i+':reply','답하기')+button('answer:'+i+':decline','건너뛰기'):approvalCard(a,'peer:answer:'+i,{host:room.host,git:!room.peer||!!room.gitRead});
    return {id:a.id,html:form,cls:'peerRequest',attrs:' id="peerRequest'+i+'"'+(room.offline?' inert':'')}
   }))+'</div></article>';
   let node=existing?.node;
   if(node&&existing.compact!==compact){
    node.insertAdjacentHTML('beforebegin',html);const next=node.previousElementSibling;node.remove();node=next
   }else if(node)patchLiveContent(node,html);
   else{target.insertAdjacentHTML('beforeend',html);node=target.lastElementChild}
   const added=steerRows(t,t.run).map(([,row])=>row).join('');
   let steers=existing?.steers;
   if(added){
    steers??=Object.assign(document.createElement('div'),{className:'peerSteers'});
    if(steers.shown!==added)steers.innerHTML=steers.shown=added;
    // Below the work while it goes on, above the finished answer.
    if(t.streaming?node.nextSibling!==steers:node.previousSibling!==steers)t.streaming?node.after(steers):node.before(steers)
   }else{steers?.remove();steers=null}
   target.rendered.set(t,{node,steers,ask,extra,folded,compact,revision:t.revision})
  }
  if(rows.length)paintRestores(room,rows,target);
  if(claimed){
   if(!target.claimed){
    target.insertAdjacentHTML('beforeend',claimedBubble(claimed));
    target.claimed={id:claimed.id,node:target.lastElementChild}
   }else if(target.claimed.node!==target.lastElementChild)target.append(target.claimed.node)
  }
  for(const {id,value,range} of room.inputs||[]){
   const el=document.getElementById(id);
   if(!el)continue;
   el.value=value;
   if(range&&!room.offline&&!dialog.open){el.focus({preventScroll:true});el.setSelectionRange(...range)}
  }
  room.inputs=null;
  // Only when the request took the focus with it, not when the user went on.
  if([null,document.body].includes(document.activeElement))asks.settle(held);
  const live=rows.findLast(t=>!t.worker&&t.streaming)||rows.findLast(t=>t.streaming);
  refreshTasks();
  // A turn this device just started is running before its first event arrives.
  const own=room.started,pending=own&&Date.now()-own.at<10000&&!room.turns?.has(own.run);
  const ended=room.run&&!live&&!pending;
  room.run=live?live.run:pending?own.run:null;
  if(room.botThread)liveBots.refresh(room.botThread,rows,room.seq);
  updatePeerDock(room);
  if(ended){reviewView.refreshPeer(room.key);centre.refresh(room.id)}
  refreshTail(scroll,!!rows.length||!!claimed,editing)
 }
 // What was restored, below the answer it came after. A folded attempt has
 // nothing on screen, so it goes below what stands before that.
 function paintRestores(room,rows,target){
  const end=i=>{const {node,steers,ask}=target.rendered.get(rows[i])||{};return node?steers&&node.nextSibling===steers?steers:node:ask?.el.closest('article')};
  const at=new Map(),old=target.restored,now=target.restored=new Map();
  for(const [from,list] of [...restores.rows({peer:room},rows.map(t=>t.run),rows.map(t=>t.startedAt),!!room.historyBefore)].sort((a,b)=>a[0]-b[0])){
   let i=from;while(i>=0&&!end(i))i--;
   if(i>=0)at.set(i,[...(at.get(i)||[]),...list])
  }
  for(const [i,list] of at){
   const after=end(i);
   const box=old.get(rows[i].run)||Object.assign(document.createElement('div'),{className:'restoreRows'}),html=list.map(([,row])=>row).join('');
   if(box.shown!==html){patchLiveContent(box,html,true);box.shown=html}
   if(after.nextSibling!==box)after.after(box);
   now.set(rows[i].run,box)
  }
  for(const [run,box] of old)if(now.get(run)!==box)box.remove()
 }
 const isOffline=e=>String(e?.message??e).startsWith('remote_offline:');
 function connectionFailure(room,error){
  if(room!==active||!$('#peerNetwork'))return;
  delete room.firstEcho;
  forgetPeerHistory(room.peer);
  room.offline=true;closeBotPage(room,isOffline(error));updateTools();
  updatePeerDock(room);
  if(isOffline(error)){
   network('연결 중단 · 재연결 중');
   for(const el of $$('.peerRequest'))el.inert=true;
   refreshTasks();
   return
  }
  // Never carry conversation contents or unsent answers across a scope change.
  room.turns=null;room.seq=0;room.historyAfter=0;room.historyBefore=null;room.inputs=room.rows=room.pending=null;room.run=null;
  room.version=(room.version||0)+1;
  if(room.peer){browserDrafts.clear(browserDrafts.remote(room));queue.clear(room.key)}
  titles.delete(room.key);drafts.delete(room.key);unsent.delete(room.key);screens.delete(room.key);paintScreens(room);inspectorPages.delete(room);
  if($('#peerDraft'))$('#peerDraft').value='';
  $('#peerLog').replaceChildren();chatFind.close(false);
  repaintTree();
  network(room.botThread?'연결 확인 필요':'공유 확인 필요');
  if(room.botThread)liveBots.problem(room.botThread,error);
  else if($('#peerTasks'))$('#peerTasks').textContent=String(error)
 }
 async function poll(room,scheduled=false){
  if(room!==active||!$('#peerLog'))return;
  if(room.polling)return room.polling;
  if(room.reread){
   rememberInputs();
   Object.assign(room,{reread:false,turns:null,rows:null,seq:0,historyAfter:0,historyBefore:null});
   $('#peerLog').rendered=null
  }
  const prev=room.seq,prevHistory=room.historyAfter,wasWaiting=room.browserWaiting;
  room.polling=(async()=>{
   try{
    if(room.unmade){
     // `polling` is set only once this gives way, so it must do that first.
     await queue.ready;
     if(room!==active||!$('#peerLog'))return;
     const away=!feeds.get(room.peer)||feeds.get(room.peer).offline;
     if(!room.rows)paint(room,room.rows=[]);
     if(away||room.offline!==away){room.offline=away;network(away?'연결 중단 · 재연결 중':'연결됨');updatePeerDock(room)}
     return void (away||queue.advance(room))
    }
    const rows=await sync(room,scheduled&&room.session&&room.peer&&!room.run&&!room.offline);
    if(room!==active||!$('#peerLog'))return;
    network('연결됨');
    const retry=room.offline;
    room.offline=false;room.synced=now();
    if(room.bot)showBotPage(room);
    else if(room.browserPanel&&!dialog.open&&browserComputer.follow(room.browserPanel,room)){
     toolTray.reveal();room.tool='browser';ui.mobileTool=true;toolTray.sync();updateTools()
    }else if(retry)updateTools();
    if(retry||prev!==room.seq||wasWaiting!==room.browserWaiting||prevHistory!==room.historyAfter||!room.pending||!$('#peerLog').childElementCount)paint(room,rows);
    if(paired(room)){queue.advance(room);peerTeam.tick(room);restores.sync(room)}
   }catch(e){connectionFailure(room,e)}
   finally{
    room.polling=null;
    if(active===room&&$('#peerLog')){
     clearTimeout(timer);
     const delay=room.offline?2000:room.session&&room.peer?(room.run?240:90):document.hidden?3000:room.run?300:850;
     timer=setTimeout(()=>poll(room,true),delay)
    }
   }
  })();
  return room.polling
 }
 // Navigation stores identity and presentation only. Re-check current grants
 // on return, including the room generation, rather than re-mounting old rows.
 function bookmark(){
  const r=active;
  if(!r||r.botThread)return null;
  rememberInputs();
  return {key:r.key,tool:r.tool,grant:r.directGeneration,drafts:r.toolDrafts}
 }
 function revisit(mark){
  if(!mark)return false;
  const item=rooms.find(r=>keyOf(r)===mark.key);
  if(!item){
   leave();ui.botPage=false;setClosedView(cur().uid);ui.showExample=false;
   update();toast('원래 대화에 다시 연결할 수 없어요. 컴퓨터와 공유 상태를 확인해 주세요.');
   return true
  }
  view(item,mark);
  $('#peerDraft')?.focus({preventScroll:true});
  return true
 }
 function view(item,mark,firstEcho){
  if(!item)return;
  if(item.scope?.startsWith('b:')&&!ui.botPage)rememberBotOrigin();
  closeProjectPage(false);
  newChat.close();
  if(dialog.open)closeModal();
  closeSettings();
  leave();active={...item,key:keyOf(item),nextId:0};ui.projectCollapsed=false;
  const recent=recentRooms.get(active.key);
  recentRooms.delete(active.key);
  if(recent?.matches(item))Object.assign(active,recent.data);
  if(firstEcho&&!active.offline){active.firstEcho=firstEcho;active.rows??=[]}
  const saved=peerTabs[toolTray.peer(active.key,mark?.open)];
  active.tool=available(active,saved)?saved:'tasks';
  if(mark&&mark.key===active.key){
   active.tool=available(active,mark.tool)?mark.tool:'tasks';
   if(!active.offline&&active.directTools&&mark.grant!=null&&active.directGeneration===mark.grant)active.toolDrafts=mark.drafts
  }
  explorerFolds.delete(explorerModel().forRoom(item)?.id);
  ui.botPage=!!item.scope?.startsWith('b:');ui.drawer=ui.botDrawer=false;
  render();return active.ready
 }
 async function earlier(){
  const r=active;
  if(!r?.historyBefore||r.loadingHistory||r.offline)return;
  r.loadingHistory=true;
  try{
   if(!await olderSession(r,args=>rpc(r.peer,args))||r!==active)return;
   const el=$('#peerLog');if(!el)return;
   rememberInputs();rememberHistory();
   el.rendered=null;paint(r,r.rows);restoreHistory()
  }catch(e){toast(String(e))}finally{r.loadingHistory=false}
 }
 // A local bot is another reader of the very same room. It keeps the
 // existing bot tabs, draft and settings, and uses the shared turn renderer.
 async function loadBot(t,renew=false){
  if(!liveBots.owns(t)||!profiles[t.bot])return;
  if(!t.home&&!t.live&&!t.roomId)return;
  const lookup=()=>rooms.find(r=>liveBots.matches(t,r));
  if(renew||!lookup())await reloadLocal();
  if(!liveBots.owns(t))return;
  const item=lookup();
  if(!item?.bot)throw Error('봇을 실행하려면 이 컴퓨터의 Skiff 데몬을 업데이트하세요.');
  if(active?.botThread!==t||active.key!==keyOf(item)){
   leave();active={...item,key:keyOf(item),botThread:t,nextId:0};
   const log=$('#peerLog');
   if(log){log.rendered=null;log.replaceChildren()}
  }
  const r=active;
  if(r.rows)paint(r,r.rows);
  await poll(r);
  if(r===active&&liveBots.owns(t))return r
 }
 const sendingBots=new WeakSet();
 async function sendBot(t){
  if(!liveBots.owns(t)||sendingBots.has(t)||!t.draft.trim()||!profiles[t.bot])return;
  const draft=t.draft;
  sendingBots.add(t);
  try{
   if(!t.live&&!t.home&&!t.roomId){t.live=true;t.wasLocal=true}
   await save();await hostStore.flush();
   const r=await loadBot(t,true);
   if(!r||t.draft!==draft||$('#botDraft')?.value!==draft||r.offline||r.blocked||r.run)return;
   await action('send')
  }catch(e){liveBots.problem(t,e)}
  finally{sendingBots.delete(t)}
 }
 function mount(){
  if(nativeProjects()&&$('#botDraft')&&$('#peerLog')){
   const t=currentThread();
   if(active?.botThread===t){
    if(active.rows)paint(active,active.rows);
    return poll(active)
   }
   return loadBot(t).catch(e=>liveBots.problem(t,e))
  }
  if(active?.botThread)leave();
  if(!active||!$('#peerDraft'))return;
  const r=active;
  $('#history').dataset.sid=r.key;updateTools();
  clearTimeout(timer);
  if(r.rows)paint(r,r.rows);
  else if(!r.unmade&&!r.offline&&$('#peerLog'))$('#peerLog').innerHTML='<p class="small" role="status">대화 불러오는 중…</p>';
  if(r.offline){network('연결 중단 · 재연결 중');$('#peerDraft').readOnly=!r.hosted}
  paintScreens(r);
  const box=$('#peerDraft');
  const kept=()=>{const e=queue.edit(r.key);if(e&&!drafts.has(r.key))drafts.set(r.key,e.draft)};
  kept();box.value=drafts.get(r.key)||'';
  // Read from the storage only after the conversation was opened.
  queue.ready.then(()=>{
   if(active!==r||$('#peerDraft')!==box||!queue.edit(r.key))return;
   kept();if(!box.value)box.value=drafts.get(r.key)||'';
   updatePeerDock(r)
  });
  box.oninput=()=>{
   drafts.set(r.key,box.value);
   const e=queue.edit(r.key);
   if(e){e.draft=box.value;clearTimeout(editTimer);editTimer=setTimeout(()=>{if(queue.edit(r.key)===e)queue.setEdit(r.key,e)},250)}
   if(screens.has(r.key))saveScreens(r)
  };
  return r.ready=poll(r)
 }
 function emptyDraft(r){
  drafts.delete(r.key);unsent.delete(r.key);
  if(screens.has(r.key)){screens.delete(r.key);saveScreens(r,[]);paintScreens(r)}
  const box=active===r&&$('#peerDraft');
  if(box)box.value=''
 }
 // A correction (recovery.js) has the draft field for itself, as in a local
 // conversation. What was there before is kept with it, also over a restart.
 let editTimer;
 const failedOf=(r,run)=>queue.recovery(r.key).find(x=>x.run===run||x.runs?.includes(run));
 function setDraft(r,text){
  if(text)drafts.set(r.key,text);else drafts.delete(r.key);
  const box=active===r&&$('#peerDraft');
  if(box){box.value=text;box.focus({preventScroll:true})}
 }
 const joined=(...parts)=>parts.filter(Boolean).join('\n\n');
 // A request with chosen material (restore.js), as in a local conversation.
 const takenBy=e=>e.ask?'작성 중인 요청을 먼저 보내거나 취소하세요.':'수정 중인 요청을 먼저 보내거나 취소하세요.';
 function free(r){
  const e=queue.edit(r.key),wrong=e&&!(e.ask&&(drafts.get(r.key)||'')===e.text)?takenBy(e):!e&&(shots(r)||r.loadingImages)?'첨부한 화면을 먼저 보내거나 지워 주세요.':'';
  if(!wrong)return true;
  toast(wrong);if(active===r)$('#peerDraft')?.focus();
  return false
 }
 function ask(r,name,text,refs){
  if(!free(r))return;
  const prior=queue.edit(r.key)?.prior||{draft:drafts.get(r.key)||'',cites:pickedRefs.ids(r.key)};
  queue.setEdit(r.key,{ask:true,name,text,draft:text,prior});
  unsent.delete(r.key);pickedRefs.set(r.key,refs);
  setDraft(r,text);
  if(active===r)updatePeerDock(r)
 }
 function closeAsk(r,e,more=''){
  // A correction of an earlier version left the references in the field.
  if(e.prior.cites){pickedRefs.clear(r.key);pickedRefs.restore(r.key,e.prior.cites)}
  closeEdit(r,joined(e.prior.draft,more))
 }
 function openEdit(r,run){
  if(!queues(r)||!queue.recovers(r.key))return;
  const now=queue.edit(r.key),t=r.rows?.find(t=>t.run===run&&!t.worker);
  if(now){
   if(now.of!==run)toast(takenBy(now));
   return $('#peerDraft')?.focus()
  }
  const failed=failedOf(r,run),text=failed?.text??t?.prompt;
  if(text==null)return;
  if(failed?.act==='check')return toast(recoverText(failed,r.host));
  if(shots(r)||r.loadingImages)return toast('첨부한 화면을 먼저 보내거나 지워 주세요.');
  const pictures=failed?.screens||[],allowed=r.browserAccess&&r.imageScope===browserDrafts.remote(r);
  // A finished request keeps no pictures, and those of another device or
  // without the browser permission are not handed out again.
  const pics=Math.max(pictures.length,failed?.shots||0,t?.shots||0);
  queue.setEdit(r.key,{of:run,replaces:!!failed,text,draft:text,...(pics?{pics}:{}),prior:{draft:drafts.get(r.key)||'',cites:pickedRefs.ids(r.key)}});
  unsent.delete(r.key);pickedRefs.clear(r.key);
  if(pictures.length&&allowed)screens.set(r.key,{scope:r.imageScope,start:r.start,items:pictures.map(x=>({...x}))});
  setDraft(r,text);
  if(failed?.cites?.length)pickedRefs.restore(r.key,failed.cites);
  if(pictures.length&&allowed){saveScreens(r,screens.get(r.key).items);paintScreens(r)}
  updatePeerDock(r)
 }
 function closeEdit(r,text,keepScreens=false){
  clearTimeout(editTimer);queue.setEdit(r.key,null);
  if(!keepScreens&&screens.has(r.key)){screens.delete(r.key);saveScreens(r,[]);paintScreens(r)}
  setDraft(r,text);updatePeerDock(r)
 }
 async function sendEdit(r,box){
  if(r.setting)return;
  if(r.offline)return toast('연결이 끊겨 보내지 못했어요. 작성한 내용은 이 기기에 저장돼 있어요.');
  // Never as an ordinary message: that would run next to the original.
  if(!queue.recovers(r.key))return toast('실행 컴퓨터의 Skiff를 업데이트한 뒤 수정본을 보내세요.');
  const e=queue.edit(r.key),draft=box.value;
  if(r.loadingImages)return toast('첨부한 화면을 불러오고 있어요. 잠시 후 다시 보내세요.');
  // Also when the permission went away while it was being written.
  const missing=recoverMissing(e,shots(r));
  if(missing){updatePeerDock(r);return toast(recoverNoPictures(missing))}
  const payload=pairedTurnPayload({...r,run:null},draft,screens.get(r.key));
  if(!payload)return;
  const {op,...rest}=payload,cites=pickedRefs.ids(r.key);
  if(cites.length&&!takesCites(r.peer))return toast('실행 컴퓨터의 Skiff를 업데이트해야 참조를 보낼 수 있어요.');
  if(cites.length)rest.cites=cites;
  const content=JSON.stringify([rest.prompt,(rest.screens||[]).map(x=>[x.connection,x.revision,x.jpeg.length,x.jpeg.slice(-64)]),...(cites.length?[cites]:[])]);
  let out;
  try{
   out=await recoverSend(e,content,failedOf(r,e.of)?.version,{id:rpcId,keep:()=>queue.setEdit(r.key,e),
    state:id=>queue.tell(r,{action:'status',requests:[id]}).then(x=>x.requests[0].state),
    cancel:id=>queue.tell(r,{action:'cancel',request:id}),
    revise:(id,of,version)=>queue.tell(r,{...rest,action:cites.length?'reviseCited':'revise',id,of,...(version==null?{}:{version})})})
  }catch(x){if(isOffline(x))connectionFailure(r,x);throw x}
  if(queue.edit(r.key)!==e)return;
  const now=drafts.get(r.key)||'';
  if(out.state==='sent')pickedRefs.drop(r.key,cites);
  if(out.state!=='next')pickedRefs.restore(r.key,e.prior.cites);
  // Typed while the host was answering: that is not in the request.
  if(out.state==='sent')closeEdit(r,joined(e.prior.draft,now===draft?'':now));
  else if(out.state!=='next')closeEdit(r,joined(now,e.prior.draft),true);
  if(out.text&&out.state!=='sent')toast(out.text);
  if(active===r){clearTimeout(timer);timer=setTimeout(()=>poll(r),150)}
 }
 // `asked`: as in recovery.js.
 const recovering=new Set(),asked=new Map();
 async function recoverAction(op,id){
  const r=active;
  if(!r||!queues(r))return;
  if(op==='edit')return openEdit(r,id);
  if(op==='leave'){const e=queue.edit(r.key);return e&&closeAsk(r,e)}
  if(op==='without'){
   const e=queue.edit(r.key);
   if(e){e.pics=shots(r);queue.setEdit(r.key,e);updatePeerDock(r)}
   return
  }
  const failed=queue.recovery(r.key).find(x=>x.id===id);
  // An older host has none of the others and shows nothing that leads to them.
  if(!failed||recovering.has(id)||!['again','moved','park','look'].includes(op)&&!queue.reserves(r.key))return;
  const go='peer:recover:';
  if(op==='more')return recoverMenu(failed,go);
  if(r.offline)return toast('연결되면 다시 시도하세요.');
  if(op==='look'&&failed.act==='check'){
   recovering.add(id);
   try{
    const result=await recoverLook(failed,r.host,()=>queue.refresh(r));
    if(active===r&&result.text)toast(result.text)
   }catch(e){
    if(active===r){if(isOffline(e))connectionFailure(r,e);else toast(String(e))}
   }finally{recovering.delete(id)}
   return
  }
  if(op==='mode')return recoverModes(failed,go,'',r.composer?.cap||0,r.host,tier=>recoverTell(r,failed,{action:'mode',tier}));
  if(op==='handoff')return asked.has(id)&&recoverTell(r,failed,{action:op,...asked.get(id),...recoverChosen()});
  if(op==='handover')return recoverTell(r,failed,{action:op});
  if(op==='moved')return recoverTell(r,failed,{action:'again',place:null,...asked.get(id)});
  if(['again','park','reserve','limit','resume'].includes(op))return recoverTell(r,failed,{action:op})
 }
 async function recoverTell(r,{id,version,runs},args){
  if(recovering.has(id))return;
  recovering.add(id);
  try{
   const reply=await queue.tell(r,args.action==='resume'?args:{request:id,version,...args});
   if(args.action==='handover'){
    if(reply.conflict)return toast('다른 곳에서 먼저 처리했어요.');
    if(active!==r||dialog.open)return;
    if(!reply.agents?.length)return toast('넘길 수 있는 에이전트가 없어요.');
    asked.set(id,{version});
    return recoverHandover(reply,'peer:recover:handoff:'+id,async provider=>rpc(r.peer,{...dockRequest(r,'models'),provider}),crewOf(r,runs))
   }
   if(dialog.open&&['recoverMoved','handover'].includes(ui.modal))closeModal();
   if(reply.conflict)return toast('다른 곳에서 먼저 처리했어요.');
   if(reply.moved){
    asked.set(id,{...args,place:reply.place});
    return active===r&&!dialog.open?recoverMoved(reply,'peer:recover:moved:'+id):undefined
   }
   asked.delete(id);
   if(reply.draft){
    const e=queue.edit(r.key);
    // The field belongs to the correction. This waits below it.
    if(e){e.prior.draft=joined(reply.draft,e.prior.draft);queue.setEdit(r.key,e)}
    else setDraft(r,joined(reply.draft,drafts.get(r.key)));
    toast('대화가 이미 이어져 남은 작업을 초안에 넣었어요.')
   }
  }catch(x){
   if(isOffline(x))connectionFailure(r,x);
   toast(String(x?.message??x))
  }finally{recovering.delete(id)}
 }
 // While a turn runs, or behind a queue, a message waits or joins the turn.
 async function sendLater(r,box,choice){
  if(r.setting)return;
  // It names a task to wait for: which one is settled before it is stored.
  if(r.hosted&&needLinks.steps(box.value).length){
   const asked=box.value;
   if(!await needLinks.settle(r.key,asked,()=>linkChoices(r),titleIn(r),()=>{if(active===r)updatePeerDock(r)})||active!==r||box.value!==asked)return
  }
  const asked=queue.edit(r.key),own=asked?[]:queue.notes(r.key),entry=screens.get(r.key);
  const payload=pairedTurnPayload({...r,run:null,...(r.hosted?{offline:false,blocked:false}:{})},own.length?reviewMessage(box.value,own):box.value,entry,unsent.get(r.key));
  if(!payload)return;
  const way=wayOf(r),text=payload.prompt,draft=box.value,run=r.run;
  const item={text,refs:(entry?.items||[]).map(i=>({...i,browserImage:true})),
   shots:entry?.items.length?{scope:entry.scope,start:entry.start}:null,id:payload.id};
  const cites=r.hosted?pickedRefs.ids(r.key):[];
  if(cites.length)item.cites=cites;
  if(r.hosted&&r.blocked&&!r.parent&&!r.run&&r.crewId&&!asked&&!own.length&&!item.refs.length&&!cites.length&&
    !needLinks.steps(draft).length&&new TextEncoder().encode(text).length<=16000){
   const intent=choice||followIntent(text);
   if(intent==='clarify')return clarifyFollow(box,mode=>{
    if(active===r&&box.value===draft&&r.blocked)sendLater(r,box,mode).catch(e=>toast(String(e)))
   });
   if(intent==='question')item.ask=true
  }
  const saved=()=>{
   if(asked){
    const now=drafts.get(r.key)||'';
    return queue.edit(r.key)===asked?closeAsk(r,asked,now===draft?'':now):undefined
   }
   if(cites.length)pickedRefs.drop(r.key,cites);
   if(box.value===draft&&(!drafts.has(r.key)||drafts.get(r.key)===draft)&&screens.get(r.key)===entry)emptyDraft(r);
   if(own.length)queue.setNotes(r.key,queue.notes(r.key).filter(n=>!own.includes(n)))
  };
  // Joining or stopping a turn needs a connection that knows it still runs.
  if(r.hosted){
   const needs=needLinks.take(r.key);
   if(needs)item.needs=needLinks.sent(needs);
   try{return void await queue.send(r,item,r.offline||!way?'queue':way.toLowerCase(),()=>{saved();if(way==='Interrupt')pickWay(run,'')})}
   catch(e){needLinks.back(r.key,needs);throw e}
  }
  if(way==='Steer')return queue.steer(r,text,saved);
  if(way==='Interrupt')return queue.interrupt(r,item,()=>{saved();pickWay(run,'')});
  await queue.add(r,item);
  saved();
  // The turn may have ended while the message was being saved.
  if(way)queue.advance(active?.key===r.key?active:r)
 }
 async function queueAction(op,at,k){
  const r=active,i=+at,list=r?queue.items(r.key):[],item=list[i];
  if(!r)return;
  if(op==='showQueue')return modal('queue','대기열',queueItems(list,queueView(r)));
  if(op==='next'){
   if(dialog.open)closeModal();
   const {reason,go}=queue.status(r);
   return go?queue.advance(r,true):reason&&toast(reason)
  }
  if(!item||item.sending&&!(op==='delete'&&r.hosted&&!item.host))return;
  if(op==='queueImage')return modal('preview',esc(item.refs[k]?.label),'<img data-peer-image class="imagePreview browserPreview" alt="첨부 화면" src="data:image/jpeg;base64,'+item.refs[k].jpeg+'">');
  if(op==='edit'){
   modal('edit','대기 메시지 수정','<form id="peerEditQueue"><textarea rows="5" aria-label="대기 메시지"></textarea><button class="act primary">저장</button></form>');
   const form=$('#peerEditQueue'),box=$('textarea',form);box.value=item.text;box.focus();
   form.onsubmit=async e=>{
    e.preventDefault();e.stopPropagation();
    const text=box.value.trim()||(item.refs.length?imageOnlyPrompt:'');
    if(!text)return;
    if(new TextEncoder().encode(text).length>64000)return toast('메시지는 64KB까지 보낼 수 있어요.');
    const at=queue.items(r.key).findIndex(x=>x.id===item.id);
    if(at>=0&&await queue.act(r,'edit',at,text,item.version))return closeModal();
    // Not stored: nothing has changed, and what was typed is still here.
    if(queue.items(r.key).some(x=>x.id===item.id&&!x.host&&!x.sending&&x.text===item.text))return;
    // The confirmed one runs. The other goes to the draft, or stays open.
    const draft=$('#peerDraft');
    if(active!==r||!draft||draft.value||queue.edit(r.key))return toast('다른 기기에서 대기열이 변경됐어요. 내용을 복사한 뒤 닫으세요.');
    draft.value=text;drafts.set(r.key,text);closeModal()
   };
   return
  }
  if(op==='restoreQueued'){
   const box=$('#peerDraft');
   if(!box||box.readOnly||box.value||shots(r)||queue.edit(r.key))return toast('작성 중인 초안을 먼저 비워 주세요.');
   if(!await queue.act(r,'restore',i))return;
   // The draft is its only copy now, also when another conversation is open
   // or something was typed meanwhile.
   const shown=active===r&&$('#peerDraft'),typed=(shown?shown.value:drafts.get(r.key))||'';
   const text=typed?item.text+'\n\n'+typed:item.text;
   drafts.set(r.key,text);
   if(item.cites?.length){pickedRefs.restore(r.key,item.cites);updatePeerDock(r)}
   if(item.refs.length){screens.set(r.key,{...(item.shots||{scope:browserDrafts.remote(r),start:r.start}),items:item.refs.map(({browserImage,...x})=>x)});saveScreens(r,screens.get(r.key).items)}
   if(!shown)return;
   if(dialog.open)closeModal();
   shown.value=text;paintScreens(r);
   return shown.focus()
  }
  if(op==='links')return needLinks.pick({load:()=>linkChoices(r),now:item.needs,title:titleIn(r),apply:needs=>{
   const at=queue.items(r.key).findIndex(x=>x.id===item.id);
   return at>=0&&queue.act(r,'link',at,needLinks.sent(needs),item.version)
  }});
  if(['up','down','delete'].includes(op))return queue.act(r,op,i)
 }
 // The review shares its place in the layout with local conversations.
 function mode(i){
  if(!active)return;
  if(i===3&&available(active,'git'))active.tool='git';
  if(i===0&&lay().mode!==0){
   const saved=peerTabs[toolTray.peer(active.key)];
   if(available(active,saved))active.tool=saved
  }
 }
 function resume(){
  if(active&&paired(active))queue.advance(active);
  queue.tick(waitingRooms(),active?.key)
 }
 function notes(key,list){
  if(!list)return queue.notes(key);
  queue.setNotes(key,list);
  if(active?.key===key)updatePeerDock(active)
 }
 async function action(go){
  if(go==='earlier')return earlier();
  if(go.startsWith('q:'))return queueAction(...go.split(':').slice(1)).catch(e=>toast(String(e)));
  if(go.startsWith('recover:'))return recoverAction(...go.split(':').slice(1));
  // Not held back by another request that is still on its way.
  if(go.startsWith('teamStop:'))return peerTeam.stop(active,go.slice(9));
  if(go==='teamReview'&&active?.blocked&&active.hosted&&!active.offline&&active.crewPhase==='review')return applyDialog.review(applies(active));
  if(busy)return;
  const [op,id,choice]=go.split(':');
  if(op.startsWith('dock'))return dockAction(op);
   if(op==='send'&&modelWrites.has(active)){
    const box=$('#peerDraft');
    if(!box||!await afterModel(active,box))return
   }
  busy=true;
  try{
   if(op==='copyReply'){
    const row=active?.turns?.get(decodeURIComponent(id));
    if(!row?.text)return;
    try{await navigator.clipboard.writeText(row.text);toast('답변을 복사했어요.')}
    catch{toast('복사 권한을 확인해 주세요.')}
    return
   }
   if(op==='screen'||op==='removeScreen'){
    const r=active,entry=screens.get(r?.key),item=entry?.items[+id];
    if(!item||r.offline||entry.scope!==r.imageScope||!r.browserAccess)return;
    if(op==='screen')return modal('preview',esc(item.label),'<img data-peer-image class="imagePreview browserPreview" alt="첨부 화면" src="data:image/jpeg;base64,'+item.jpeg+'">');
    entry.items=entry.items.filter(i=>i!==item);
    const e=queue.edit(r.key);
    if(e?.pics){e.pics--;queue.setEdit(r.key,e)}
    if(!entry.items.length)screens.delete(r.key);
    unsent.delete(r.key);saveScreens(r,entry.items);paintScreens(r);return
   }
   if(op==='manage')return manage();
   if(op==='options')return peerMenu(id);
   if(op==='info')return peerInfo(id);
   if(op==='confirm')return confirmPeer(id,choice);
   if(op==='alias'){
    const p=id&&status.peers[id];
    detail('컴퓨터 별칭',input('machineName',id?'이 기기에서만 쓸 이름':'연결한 기기에 표시할 이름')+
     (p?.namePinned&&p.sharedName?button('followAlias:'+id,'공유 이름 사용 · '+esc(p.sharedName)):'')+
     (p?.previousName&&p.previousName!==p.name?button('previousAlias:'+id,'이전 이름 입력 · '+esc(p.previousName)):'')+
     button('home','취소')+button('saveAlias'+(id?':'+id:''),'저장','primary act'));
    const el=$('#machineName');el.maxLength=48;el.value=id?p.name:machine();el.select();
    el.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();action('saveAlias'+(id?':'+id:''))}};
    return
   }
   if(op==='previousAlias'){
    const el=$('#machineName');el.value=status.peers[id].previousName;el.select();return
   }
   if(op==='saveAlias'||op==='followAlias'){
    const follow=op==='followAlias',name=follow?status.peers[id]?.sharedName:$('#machineName').value.trim();
    if(!name||Object.entries(status.peers).some(([key,p])=>key!==id&&p.name===name)||id&&machine()===name)return toast('서로 다른 컴퓨터 이름을 입력하세요.');
    await api('alias',{id,name,follow});
    await reloadLocal();if(!id)render();if($('#machineName'))return open();return
   }
   if(op==='home')return await open();
   if(op==='privacy')return await privacy(id);
   if(op==='back'){leave();return render()}
   if(op==='scope')return scope(id);
   if(op==='apply'){const origin=$('#computerPage');await api('scope',scopeChanges(origin,id||null));return origin?.isConnected?await open():await reloadLocal()}
   if(op==='reloadTools'&&active&&$('#peerToolForm')){
    const panel=$('#peerTools');
    active.directForms?.delete(panel.dataset.key);
    delete panel.dataset.key;updateTools();return
   }
   if(op==='wide'&&active){
    const wide=$('.sharedPair').classList.toggle('peerWide');
    $('[data-go="peer:wide"]').innerHTML=ic(wide?'Minimize2':'Maximize2',13);return
   }
   if(op==='fileMention'&&active&&available(active,'files')){
    if($('.sharedPair').classList.contains('peerWide')){
     $('.sharedPair').classList.remove('peerWide');
     $('[data-go="peer:wide"]').innerHTML=ic('Maximize2',13)
    }
    return mention(active,decodeURIComponent(id))
   }
   if(op.startsWith('file')&&active?.tool==='files'&&available(active,'files')){
    const t=active.tree;
    if(op==='filePreview')return openFile(active,decodeURIComponent(id));
    if(op==='fileRefresh'){active.tree={...t,dirs:new Map(),checking:false};centre.refresh(active.id)}
    if(op==='fileDir'){
     const path=decodeURIComponent(id);
     if(!t.open.delete(path))t.open.add(path)
    }
    return paintPeerFiles(active)
   }
   if(op==='tool'&&active){
    $('#peerToolForm button[type=button]:not([data-go])')?.click();
    active.tool=available(active,id)?id:'tasks';
    toolTray.select(peerTabs.indexOf(active.tool));
    toolTray.sync();updateTools();
    return $('.toolShelf .selected')?.focus({preventScroll:true})
   }
   if(op==='room')return await view(rooms.find(r=>keyOf(r)===id));
   if(op==='create')return await create(id,choice,go.split(':')[3]);
   if(op==='add'){
    detail('컴퓨터 추가','<form id="peerPair"><p>다른 컴퓨터의 설정 → 컴퓨터에서 만든 일회용 코드를 붙여 넣으세요.</p>'+
     '<label>연결 코드<input id="peerCode" type="password" autocomplete="off" required></label>'+
     '<div class="row">'+button('home','취소','softBtn end')+'<button id="peerConnect" class="primary act" type="submit" disabled>연결</button></div></form>');
    const code=$('#peerCode'),join=$('#peerConnect');
    code.oninput=()=>{join.disabled=!code.value.trim()};
    $('#peerPair').onsubmit=e=>{e.preventDefault();if(!join.disabled)action('join')};
    code.focus();return
   }
   if(op==='invite'||op==='enable'){
    detail('연결 코드','<p id="makingCode" role="status">코드 생성 중…</p>'+button('home','취소'));
    const loading=$('#makingCode');
    if(op==='enable')await publish(true);
    await refresh();if(!loading.isConnected)return;
    const {token,qr}=await api('invite');if(!loading.isConnected)return;
    detail('연결 코드','<p>다른 Skiff에서 컴퓨터 추가를 선택하세요. 코드는 10분간 한 번만 사용할 수 있어요.</p><svg width="230" height="230" viewBox="0 0 '+qr.size+' '+qr.size+'" style="background:white"><path fill="black" d="'+qr.path+'"/></svg><textarea readonly id="inviteCode" aria-label="일회용 코드" style="width:100%"></textarea>'+button('copy','코드 복사')+button('home','돌아가기'));
    $('#inviteCode').value=token;return
   }
   if(op==='copy'){const node=$('#inviteCode');node.select();await navigator.clipboard.writeText(node.value);return toast('복사했어요.')}
   if(op==='locate'){
    if(ui.modal==='realInbox')closeModal();
    const item=active?.pending?.get(+id);
    if(!item)return;
    asks.show('peer-'+item.run,item.a.id);
    const el=document.getElementById('peerRequest'+id);
    el?.scrollIntoView({block:'center'});
    // Straight to the answer of a question, never to a decision.
    el?.querySelector('input')?.focus({preventScroll:true});return
   }
   if(['send','answer','cancel'].includes(op)){
    const r=active,box=$(r?.botThread?'#botDraft':'#peerDraft');
    if(!r||!box||r.offline&&!(op==='send'&&r.hosted))return;
    // Whatever way it would go: not without what is attached to it.
    if(op==='send'&&pickedRefs.ids(r.key)?.length&&feeds.get(r.peer)?.loaded&&!takesCites(r.peer))return toast('실행 컴퓨터의 Skiff를 업데이트하거나 참조를 지운 뒤 보내세요.');
    const asked=op==='send'&&queue.edit(r.key);
    if(asked&&!asked.ask)return await sendEdit(r,box);
    if(asked&&!(queues(r)&&r.hosted))return toast('실행 컴퓨터의 Skiff를 업데이트하거나 요청을 취소한 뒤 보내세요.');
    if(op==='send'&&queues(r)&&(r.hosted||r.run||queue.items(r.key).length))return await sendLater(r,box);
    const own=op==='send'&&paired(r)?queue.notes(r.key):[];
    const request={session:r.id,start:r.start,id:rpcId(),op};
    const entry=screens.get(r.key),items=entry?.items,draft=box.value;
    if(op==='send'){
     const payload=pairedTurnPayload(r,own.length?reviewMessage(draft,own):draft,entry,r.botThread?.outgoing||unsent.get(r.key));
     if(!payload)return;
     Object.assign(request,payload);
     unsent.set(r.key,{id:request.id,prompt:request.prompt});
     if(r.botThread){
      r.botThread.outgoing=unsent.get(r.key);
      await save();await hostStore.flush();
      if(active!==r||r.botThread.draft!==draft||box.value!==draft)return
     }
     if(items?.length){drafts.set(r.key,draft);await saveScreens(r)}
    }else if(op==='cancel'){request.run=r.run}
    else{
     const item=r.pending?.get(+id);if(!item)return;
     const {a,run}=item;
     request.run=run;request.approval=a.id;request.decision=choice;
     if(choice==='reply')request.decision={answers:Object.fromEntries(a.questions.map((q,j)=>[q.id,[$('#peerQ'+id+'-'+j).value]]))}
    }
    let result;
    try{result=await rpc(r.peer,request)}catch(e){
     const late=op==='answer'&&lateAnswer(e);
     if(late){
      // Decided elsewhere or expired. The card goes with the next read.
      if(active===r){clearTimeout(timer);timer=setTimeout(()=>poll(r),150)}
      return toast(lateText[late])
     }
     if(isOffline(e)||/공유 권한|공유 범위|호스트 키/.test(String(e)))connectionFailure(r,e);
     else if(r.peer&&feeds.has(r.peer))refreshPeer(feeds.get(r.peer));
     if(op==='send'&&!isOffline(e)){
      // The host keeps refusing this id, so the next try needs a new one.
      unsent.delete(r.key);
      if(r.botThread&&queue.busy(e)){delete r.botThread.outgoing;save()}
      if(queues(r)&&queue.busy(e)&&box.value===draft&&screens.get(r.key)?.items===items){
       // Another turn got in first. The message waits behind it.
       await sendLater(r,box);
       return void queue.advance(active?.key===r.key?active:r,true)
      }
     }
     throw e
    }
    if(op==='answer'&&active===r){
     const el=document.getElementById('peerRequest'+id);
     // An inert card loses the focus before the next read removes it.
     if(el?.contains(document.activeElement))r.answered='peer-'+request.run;
     if(el){el.inert=true;for(const field of $$('input',el))field.value=''}
     clearTimeout(timer);timer=setTimeout(()=>poll(r),150)
    }
    if(op==='send'&&active===r&&result.run){r.run=result.run;r.started={run:r.run,at:Date.now()};clearTimeout(timer);timer=setTimeout(()=>poll(r),150);updatePeerDock(r)}
    if(op==='send'&&items?.length&&screens.get(r.key)?.items===items){screens.delete(r.key);unsent.delete(r.key);saveScreens(r,[]);paintScreens(r)}
    if(op==='send'){
     unsent.delete(r.key);
     if(own.length)notes(r.key,queue.notes(r.key).filter(n=>!own.includes(n)));
     if(r.botThread){
      const t=r.botThread;
      delete t.outgoing;
      nameOnFirstSend(t,draft);
      if(t.draft===draft){
       t.draft='';
       if(liveBots.owns(t)&&$('#botDraft')?.value===draft)$('#botDraft').value=''
      }
      if(liveBots.owns(t)){
       patchLiveContent($('#botList'),botList(),true);
       patchLiveContent($('.viewTabs'),viewTabs(botTabs()))
      }
      save()
     }else if(box.value===draft&&(!drafts.has(r.key)||drafts.get(r.key)===draft)){
      box.value='';if(active===r&&$('#peerDraft'))$('#peerDraft').value='';
      drafts.delete(r.key)
     }
    }
    return
   }
   if(op==='join'){
    const code=$('#peerCode'),join=$('#peerConnect');
    if(!code?.value.trim())return;
    code.readOnly=true;join.disabled=true;join.textContent='연결 중…';
    try{await api('join',{token:code.value.trim()})}
    finally{code.readOnly=false;join.disabled=false;join.textContent='연결'}
    if(!code.isConnected)return
   }
   else if(op==='unshare')await api(op,{session:id});
   else await api(op,{id});
   if(settingsAt(7))await open();else await reloadLocal()
  }catch(e){if($('#makingCode'))detail('연결 코드','<p class="red" role="alert">'+esc(String(e))+'</p>'+button('home','돌아가기'));else toast(String(e))}finally{busy=false}
 }
 function incoming(e){
  if(e.body.worker)return;
  const s=state.sessions.find(t=>t.uid===e.session);
  if(!s||!s.provider||s.messages.some(m=>m.runId===e.run))return;
  const chain=(imports.get(s.uid)||Promise.resolve()).catch(()=>{}).then(async()=>{
   // Keep replay ordered across the local turn's final render/save.
   while(running(s)&&state.sessions.includes(s))await new Promise(resolve=>setTimeout(resolve,150));
   if(!state.sessions.includes(s)||s.messages.some(m=>m.runId===e.run))return;
   if(e.body.side){
    const when=e.at?new Date(e.at*1000).toTimeString().slice(0,5):now();
    const pending={mainChat:true,text:'',startedAt:e.at?e.at*1000:Date.now(),time:when,runId:e.run,streaming:true};
    s.messages.push({mainChat:true,me:true,text:e.body.prompt,time:when,runId:e.run},pending);
    return streamMain(s,pending)
   }
   // A message of this window that the host started from its queue.
   const own=!e.body.remote&&e.body.request;
   // A request that waited keeps the agent it was written for. Only a handover
   // changes the one of the conversation.
   const to=e.body.provider||s.provider,prior=threadOf(s,to);
   if(e.body.attempt?.kind==='handoff')takeOver(s,to,e.body.attempt.agent?.model);
   beginRun(s,to,prior,!!prior);
   Object.assign(s.run,{id:e.run,hostTurn:true,model:providerIndex(to),requestModel:e.body.selection?e.body.selection.model:modelOf(to===s.provider?s:{provider:to}),requestEffort:e.body.selection?e.body.selection.effort:s.effort});
   if(!e.body.report)nameOnFirstSend(s,e.body.prompt,[]);
   const when=e.at?new Date(e.at*1000).toTimeString().slice(0,5):now();
   const {attempt,revises,shots}=e.body,part={...(attempt?{attempt}:{}),...(revises?{revises}:{}),...(shots?{shots}:{})};
   const pending={text:'',startedAt:e.at?e.at*1000:Date.now(),time:when,runId:e.run,model:providerIndex(to),streaming:true,...(attempt?{attempt}:{})};
   if(!e.body.report)s.messages.push({me:true,runId:e.run,time:when,text:e.body.prompt,...part,...(own?{refs:own.refs||[],sources:own.sources}:{sources:'원격 지시'})});
   s.messages.push(pending);
   liveRuns.set(s.uid,{id:e.run,root:places.folder(s),...turnActivityStart(e.body.prompt)});save();
   if(cur()===s&&!active){if(dialog.open)asks.missed();else render()}
   await trackHostTurn(s,pending,null,e.body.prompt,own?.context?s.workerInbox:null,!!s.localId)
  });
  imports.set(s.uid,chain);
  chain.catch(e=>console.warn('remote turn',String(e))).finally(()=>{
   if(imports.get(s.uid)===chain)imports.delete(s.uid)
  });
  return chain
 }
 // What the owner's own list shows, so a team that waits or failed says so here.
 function mainState(s){
  if(teamBusy(s))return s.team.phase==='decision'?'판단 대기':testDecisions.has(s.team)?teamPhases.approval:'실행 중';
  const state=workerState(s);
  return state==='대기'&&{done:'완료',failed:'실패'}[teamResult(s)]||state
 }
 let localSeq=0,catching=Promise.resolve();
 function catchUp(){
  return catching=catching.catch(()=>{}).then(async()=>{
   for(;;){
    const data=await api('incoming',{from:localSeq});
    if(data.pending?.length)await adopt({rooms:data.pending});
    for(const e of data.events)incoming(e);
    localSeq=data.next;
    if(!data.more)break
   }
  })
 }
 const isLocalBot=sid=>!!sid&&rooms.some(r=>r.bot&&!r.peer&&r.id===sid);
 function hostEvent(e){
  // A pre-restore notification cannot publish a blank project catalog.
  // Startup and reconnect use the same ordered cursor as live deliveries.
  if(!status)return;
   if(isLocalBot(e.session)&&(e.body.prompt||e.body.approval||e.body.question||e.body.done||e.body.resolved)){
   liveBots.background(e);
   if(!e.body.catalogChanged){
    reloadLocal().catch(e=>console.warn('bot state',String(e)));
    return
   }
  }
  if(e.body.catalogChanged)places.refresh();
  if(e.body.catalogChanged)adoptTeams().catch(()=>{});
  if(e.body.catalogChanged)reloadLocal().catch(e=>console.warn('session list',String(e)));
  else if(status.sessionSync===2)catchUp().catch(e=>console.warn('session replay',String(e)));
  else incoming(e)
 }
 function restoreView(feed){
  // Wait for this computer's fresh catalog, not every other paired host.
  const mark=toolTray.takePeer(feed.peer);
  if(!mark||active||dialog.open||ui.settingsPage||ui.botPage||newChat.active()||projectEdit)return;
  if(!feed.loaded||feeds.get(feed.peer)!==feed||feed.denied||feed.offline||status?.peers[feed.peer]?.pairing!==mark.pairing)return;
  const item=rooms.find(r=>r.peer===feed.peer&&keyOf(r)===mark.key);
  if(item?.session&&!item.unmade&&!item.bot&&!isArchived(item))
   view(item,{key:mark.key,tool:mark.tool,open:mark.open})
 }
 async function restore(){
  await tick(restoreView);
  toolTray.cancelPeer();
  if(status?.sessionSync===2)await catchUp()
 }
 // It can take a first message now and make the conversation later.
 const keeps=peer=>feeds.get(peer)?.hosted===1;
 // The original of a conversation on another computer (find.js). `read` names
 // the access it was opened with, so an answer never outlives that.
 const searches=peer=>feeds.get(peer)?.search===1;
 const read=(r,request)=>rpc(r.peer,{...request,session:r.id,start:r.start});
 const searchPeer=(peer,request)=>rpc(peer,{...request,op:'search'});
 // It keeps references of a request, and makes them for a first one.
 const takesCites=peer=>feeds.get(peer)?.cites===1;
 // It can take changes back. An older one refuses the name of the request.
 const takesRestores=peer=>feeds.get(peer)?.restore===1;
 async function restoreCall(r,call){
  const old='실행 컴퓨터의 Skiff를 업데이트하거나 공유 권한을 확인하세요.';
  if(!takesRestores(r.peer))throw Error(old);
  try{return await rpc(r.peer,{op:'restore',session:r.id,start:r.start,call},queue.pair(r.key))}
  catch(e){throw String(e?.message??e).includes('페어링과 공유 권한을 확인하세요')?Error(old):e}
 }
 // Its main takes a request with references from here.
 const takesAsk=r=>queues(r)&&!!r.hosted&&!r.unmade&&!r.offline&&!r.parent&&takesCites(r.peer);
 return {keeps,pickFrom,searches,read,texts,text,restores:takesRestores,restoreCall,applies,asks:takesAsk,asking:key=>!!queue.edit(key)?.ask,free,ask,
  restored:key=>{if(active?.key===key&&active.rows&&$('#peerLog'))paint(active,active.rows)},cites:takesCites,cite:(peer,request)=>rpc(peer,{...request,op:'cite'}),search:searchPeer,repaint:()=>active&&updatePeerDock(active),earlier,mode,resume,notes,reviewable,restoreDirect,forget:uid=>cursors.delete(uid),reloadPeer:peer=>refreshPeer(feeds.get(peer)),
  scheduleStatus:()=>status,localStatus:reloadLocal,
  dismissBotPage(){closeBotPage(active)},
  redrawBrowser(){const panel=$('#peerTools');if(panel&&active?.tool==='browser'){delete panel.dataset.key;updateTools()}},
  machine,registeredAt,start,sharesLocal,offline,pendingPeer,mountDirect,peers:()=>status?.peers||{},changed,flushPending,hostEvent,isLocalBot,repaintTree,makePrivate,isPrivate,privacyButton,targets,title:titleOf,statusOf,rooms:()=>rooms,current:()=>active?.botThread?null:active,botRoom:()=>active?.botThread?active:null,sendBot,loadBot,keyOf,inline,tree,leave,bookmark,revisit,mount,rememberInputs,refreshTasks,publish,refresh,open,action,api,rpc,sync,view,share,restore}
})();
