'use strict';
// Which conversations finished while nobody was looking, and which ones wait
// for the user. Read marks belong to the viewing computer, like the closed
// view: never put them in the synced workspace or send them to a peer.
// A mark is the result that was last on screen, '' while a run is still open.
// Behind it stand the reservations that ended (`endedPlans`). One that was
// seen stays seen, whatever run comes next.
function readMarks(saved={}){
 const marks=new Map(Object.entries(saved)),unread=new Set();
 const parts=/ [^ /]+\/[a-z]+/g,ends=x=>x.match(parts)||[],run=x=>x.replace(parts,'');
 // rows: {key, result, visible, quiet}. result is null while the run is open.
 // A conversation seen for the first time starts as read.
 function observe(rows){
  let changed=false;
  const put=(key,value)=>{if(marks.get(key)!==value){marks.set(key,value);changed=true}};
  for(const {key,result,visible,quiet} of rows){
   const old=marks.get(key)??result??'',seen=ends(old);
   if(result===null)put(key,seen.join(''));
   else if(visible||!marks.has(key)||(quiet||run(result)===run(old))&&ends(result).every(x=>seen.includes(x)))put(key,result);
   if(result!==null&&marks.get(key)!==result)unread.add(key);
   else unread.delete(key)
  }
  return changed
 }
 function prune(keep){
  let changed=false;
  for(const key of marks.keys())if(!keep(key)){marks.delete(key);unread.delete(key);changed=true}
  return changed
 }
 return {observe,prune,unread:key=>unread.has(key),saved:()=>Object.fromEntries(marks)}
}
// How a team ended: 'done', 'failed' or '' when there is none or the user
// cancelled it. A merge held back by an error is interrupted, but not by them.
function teamResult(s){
 const {phase,error,cancelled}=s.team||{};
 return phase==='interrupted'&&error&&!cancelled?'failed':['done','failed'].includes(phase)?phase:''
}
const endedPlans=plans=>plans.filter(p=>!p.open&&p.over).map(p=>' '+p.id+'/'+p.over).join('');
// `plans`: requests that wait for a used-up plan (host-queue.js). A run that is
// resumed later has not failed yet, one that no longer is needs the user.
function localResult(s,busy=false,plans=[]){
 const {id,phase='idle',interrupted}=s.run||{};
 if(busy||['running','retrying','waiting'].includes(phase))return {result:null};
 // Stopping a run is the user's own action. An interrupted host is not.
 // A team leaves the main run as it was, idle in a new conversation.
 return {result:(id||'')+'/'+phase+endedPlans(plans),
  quiet:phase==='idle'&&!teamResult(s)||phase==='stopped'&&!interrupted||plans.some(p=>p.last&&p.open)}
}
function remoteResult(r){
 const status=r.status||'대기',plans=r.limits||[];
 if(!['완료','실패','중단','대기'].includes(status))return {result:null};
 return {result:status+'/'+(r.time||'')+endedPlans(plans),quiet:status==='대기'||status==='중단'||plans.some(p=>p.last&&p.open)}
}
// Remote conversations with a worker still running. The catalog has no team.
const remoteTeams=rooms=>new Set(rooms.filter(r=>r.parent&&remoteResult(r).result===null).map(r=>r.peer+'/'+r.parent));
// Waiting conversations first, then unread results, starting after the open one.
function nextChat(rows,current){
 const at=rows.findIndex(r=>r.key===current);
 const next=rows[(at+1)%rows.length];
 return next&&next.key!==current?next:null
}
const asksUser=status=>/^(?:통합 검사 승인|승인|질문|판단|병합) 대기$/.test(status||'');

const readKey='skiff.view.read.'+storageKey;
const chatMarks=(()=>{
 let saved={};
 try{saved=JSON.parse(localStorage.getItem(readKey))||{}}catch{}
 const marks=readMarks(saved);
 function sync(){
  if(desktop.child)return;
  const open=openChat(),peers=new Map();
  const rows=state.sessions.filter(s=>!s.deleted&&s.parent===null).map(s=>
   ({key:s.uid,visible:s.uid===open,...localResult(s,teamBusy(s),hostQueue.plans(s))}));
  for(const r of remoteUI.rooms()){
   if(!r.peer||r.parent||remoteUI.offline(r.peer))continue;
   const key=remoteUI.keyOf(r);
   if(!peers.has(r.peer))peers.set(r.peer,new Set());
   peers.get(r.peer).add(key);
   rows.push({key,visible:key===open,...remoteResult(r)})
  }
  const local=new Set(state.sessions.filter(s=>!s.deleted).map(s=>s.uid));
  const changed=marks.observe(rows);
  // Keep the marks of a computer that is offline or has not answered yet.
  const pruned=marks.prune(key=>{
   if(!key.includes('/'))return local.has(key);
   const known=peers.get(key.split('/')[0]);
   return !known||known.has(key)
  });
  if(changed||pruned)try{localStorage.setItem(readKey,JSON.stringify(marks.saved()))}catch{}
  notices.sync()
 }
 return {sync,unread:marks.unread}
})();
function openChat(){
 if(ui.botPage||ui.settingsPage||projectHome())return null;
 return remoteUI.current()?.key??cur().uid
}
// The open conversation as the rows below name it: a worker counts as its main.
function openMain(){
 const room=remoteUI.current(),s=cur();
 const parent=room?.parent&&remoteUI.rooms().find(r=>r.peer===room.peer&&r.id===room.parent);
 return openChat()&&(room?parent?remoteUI.keyOf(parent):room.key:s.parent===null?s.uid:state.sessions[s.parent]?.uid)
}
// One row per conversation. A worker's request belongs to its main conversation.
function waitingChats(){
 const rows=new Map();
 const add=(key,row)=>{const old=rows.get(key);if(old)old.count++;else rows.set(key,{key,count:1,...row})};
 const mainOf=s=>s.parent===null?s:state.sessions[s.parent]||s;
 if(!realWorkspace()){
  for(const r of state.approvals)if(r.status==='대기'){
   const main=mainOf(state.sessions[r.sid]);
   add(main.uid,{go:'session:'+r.sid,title:main.name,kind:'승인 대기',where:[projects[main.p]]})
  }
  return [...rows.values()]
 }
 const place=(s,i)=>[projectFor(s)?.name,remoteUI.machine(),s.parent===null?'':tag(i)];
 for(const {i,item,go} of localSessionRequests(state.sessions.keys())){
  const s=state.sessions[i],main=mainOf(s);
  add(main.uid,{go,title:main.name,kind:item.questions?'질문 대기':'승인 대기',where:place(s,i)})
 }
 for(const [i,s] of state.sessions.entries()){
  if(s.deleted||!s.provider||!s.team)continue;
  const kind=testDecisions.has(s.team)?'승인 대기':s.team.phase==='decision'?'판단 대기':'';
  if(kind)add(s.uid,{go:'session:'+i,title:s.name,kind,where:place(s,i)})
 }
 const open=asks.waiting();
 for(const {i,main} of open.rows){
  const s=state.sessions[main];
  add(s.uid,{go:'session:'+main,title:s.name,kind:'결과 확인',where:place(state.sessions[i],i)})
 }
 if(open.rest)add('effects',{go:'effect:list',title:'실행 결과 확인',kind:'결과 확인',where:[remoteUI.machine()],count:open.rest});
 const active=remoteUI.current()||remoteUI.botRoom?.(),rooms=remoteUI.rooms();
 // The open conversation knows its own requests before the next catalog does.
 const live=active&&!active.offline&&active.pending;
 for(const [i,{a}] of live||[]){
  const main=active.parent&&rooms.find(r=>r.peer===active.peer&&r.id===active.parent)||active;
  add(main===active?active.key:remoteUI.keyOf(main),{go:'peer:locate:'+i,title:remoteUI.title(main),
   kind:a.questions?'질문 대기':'승인 대기',where:[active.repo,active.host]})
 }
 for(const r of rooms){
  const key=remoteUI.keyOf(r);
  if(!asksUser(r.status)||live&&key===active.key)continue;
  if(!r.peer){
   if(r.bot){
    const i=threads.findIndex(t=>liveBots.matches(t,r));
    if(i>=0)add(key,{go:'thread:'+i,title:threadTitle(threads[i]),kind:r.status,where:[r.repo,r.host]})
   }
   continue
  }
  if(remoteUI.offline(r.peer))continue;
  const main=r.parent&&rooms.find(t=>t.peer===r.peer&&t.id===r.parent)||r;
  add(remoteUI.keyOf(main),{go:'peer:room:'+key,title:remoteUI.title(main),kind:r.status,where:[r.repo,r.host,r.worker]})
 }
 return [...rows.values()]
}
function unreadChats(){
 const real=realWorkspace(),archived=nativeProjects()?archivedChats():new Set();
 const rows=state.sessions.flatMap((s,i)=>s.deleted||s.parent!==null||real!==!!s.provider||archived.has(s.uid)||!chatMarks.unread(s.uid)?[]:
  [{key:s.uid,go:'session:'+i,title:s.name,kind:s.status==='대기'&&{done:'완료',failed:'실패'}[teamResult(s)]||s.status,where:real?[projectFor(s)?.name,remoteUI.machine()]:[projects[s.p]]}]);
 if(real)for(const r of remoteUI.rooms()){
  const key=remoteUI.keyOf(r);
  if(r.peer&&!r.parent&&!archived.has(key)&&chatMarks.unread(key))
   rows.push({key,go:'peer:room:'+key,title:remoteUI.title(r),kind:r.status,where:[r.repo,r.host]})
 }
 return rows
}
function attentionList(){
 const row=(r,icon)=>menuItem(r.go,icon,r.title,[r.kind+(r.count>1?' '+r.count+'건':''),...r.where].filter(Boolean).join(' · '));
 const part=(title,rows,icon)=>rows.length?'<section class="attention" aria-label="'+title+'"><h3>'+title+'</h3>'+each(rows,r=>row(r,icon(r)))+'</section>':'';
 return part('답을 기다리는 대화',waitingChats(),r=>r.kind==='질문 대기'?'MessageSquare':'ShieldCheck')+
  part('안 읽은 결과',unreadChats(),r=>r.kind==='완료'?'CircleCheck':'CircleDot')||
  '<div class="empty">지금 확인할 대화가 없습니다.</div>'
}
function openNextChat(){
 const next=nextChat([...waitingChats(),...unreadChats()],openMain());
 if(!next)return toast('다음으로 확인할 대화가 없습니다.');
 perform(next.go)
}
