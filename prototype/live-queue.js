'use strict';
// Live turns share the existing per-session queue store, never the demo
// executor. A file selection token stays native/ephemeral. Only display names
// are saved, and a changed target can never silently receive a queued prompt.
const queuedPicks=new Map(),drainingQueues=new Set(),readyQueues=new Set();
// A browser composite lives in the local host store. Drafts, queue entries
// and message history contain the scoped reference only, never image bytes.
function turnRefs(s,queued=null){
 return (queued?queued.refs||[]:s.refs).map(r=>({...r}))
}
function validTurnRefs(s,refs){
 if(!Array.isArray(refs))return false;
 const shots=shotRefs(refs);
 return shots.length<=4&&refs.length-shots.length<=12&&refs.every(r=>r?.cite?r.session===s.uid:r?.browserImage&&
  r.session===s.uid&&!!s.localId&&r.repo===s.localId&&agentOn(s))
}
// A reference (refs.js) is an ID of the host, not a picture.
function shotRefs(refs){
 return (refs||[]).filter(r=>!r?.cite)
}
// Of a waiting message. Another device only learns how many.
const citedCount=x=>x.picked||x.cites?.length||(x.refs||[]).filter(r=>r?.cite).length;
function sameRefs(a,b){
 return JSON.stringify(a||[])===JSON.stringify(b||[])
}
function imagePayload(refs){
 const shots=shotRefs(refs),cites=refs.filter(r=>r.cite).map(r=>r.cite);
 return {...(shots.length?{browserImages:shots.map(r=>r.browserImage),browserRepo:shots[0].repo}:{}),...(cites.length?{cites}:{})}
}
const imageOnlyPrompt='첨부한 화면을 확인해 주세요.';
const turnText=s=>s.draft.trim()||(shotRefs(s.refs).length?imageOnlyPrompt:'');
function queueScope(s){
 const workerDefault=s.parent==null&&s.localId&&
  (state.projectModels?modelDefault(projectFor(s),true):state.workerDefaults);
 return {
  uid:s.uid,parent:s.parentUid||null,host:s.h,provider:s.provider,model:modelOf(s),...(s.effort?{effort:s.effort}:{}),
  workerDefault:workerDefault?{...workerDefault}:null,
  root:s.localId||null,worktree:!!s.worktree,mode:modeOf(s),plan:planSessions.has(s.uid),
  projects:routingRoots(s).map(r=>[r.id,r.level]),
  files:s.localId&&!agentOn(s)?pickedFiles.get(s.uid)?.files||[]:[]
 }
}
const liveBlocked=s=>running(s)||s.workerWaiting||s.batchRunning||teamBusy(s)||
 ['running','waiting','retrying'].includes(s.run?.phase)||
 !!(s.worktree&&teamBusy(state.sessions[s.parent]||{}));
function queueReason(s,item=s.queue[0]){
 if(!item)return '';
 if(!validTurnRefs(s,item.refs||[])||!item.live||!hostQueue.scopeKept(s,item))
  return '수신자, 모델, 권한 또는 선택 파일이 달라 대기 중입니다.';
 if(item.live.files.length&&(!queuedPicks.has(item.requestId)||queuedPicks.get(item.requestId)!==pickedFiles.get(s.uid)?.token))
  return '파일 선택이 만료됐습니다. 초안으로 옮겨 다시 선택하세요.';
 return ''
}
function submitLive(s,choice){
 if(hostQueue.pending())return hostQueue.pending().then(()=>submitLive(s));
 // Never as an ordinary message: that would run next to the original.
 if(s.edit?.ask&&!hostQueue.on())return toast('실행 데몬에 연결한 뒤 보내세요.');
 if(s.edit&&!s.edit.ask)return hostQueue.recovers()?recovery.submit(s):toast('수정본을 보내려면 실행 데몬에 연결하세요.');
 if(hostQueue.on())return hostQueue.submit(s);
 if(canAskMain(s)&&!turnRefs(s).length&&!pickedFiles.get(s.uid)?.files?.length&&!planSessions.has(s.uid)){
  const intent=choice||followIntent(turnText(s));
  if(intent==='clarify')return clarifyFollow($('#draft'),mode=>{if(cur()===s&&canAskMain(s))submitLive(s,mode)});
  if(intent==='question'){
   if(running(s)||mainReplies.has(s.team))return toast('앞선 답변을 기다려 주세요.');
   return askMain(s)
  }
 }
 if(choosesWay(s)){
  const way=sendWay(s);
  if(way==='Steer')return steerLive(s);
  if(way==='Interrupt')return interruptLive(s)
 }
 if(!liveBlocked(s)&&!s.queue.length)return sendCodex(s);
 if(s.team?.phase==='planning')return toast('작업을 나누는 중입니다. 분배가 끝나면 보낼 수 있어요.');
 const refs=turnRefs(s);
 if(!desktop.enabled||desktop.child||!validTurnRefs(s,refs))return toast('첨부한 화면과 실행 레포, 수신자를 확인하세요.');
 const text=turnText(s);
 if(!text)return;
 if(new TextEncoder().encode(text).length>64000)return toast('메시지는 64KB까지 보낼 수 있어요.');
 const live=queueScope(s),pick=pickedFiles.get(s.uid);
 const waiting=teamBusy(s)?s.team:liveBlocked(s)?s.run:null;
 if(s.localId&&(!localRoot(s)||(!agentOn(s)&&!pick)))return toast('실행할 레포와 파일을 먼저 선택하세요.');
 const requestId=crypto.randomUUID(),draft=s.draft;
 return exclusive(()=>{
  if(!state.sessions.includes(s)||s.draft!==draft||!sameRefs(refs,s.refs)||JSON.stringify(live)!==JSON.stringify(queueScope(s)))return;
  if(!changeQueue(s,'append',{text,refs,requestId,live}))return;
  if(live.files.length)queuedPicks.set(requestId,pick.token);
  s.draft='';s.refs=[];save();
  // Completion can arrive while the cross-window storage lock is busy.
  if(waiting&&!liveBlocked(s)&&((s.run===waiting&&s.run.phase==='completed')||(s.team===waiting&&s.team.phase==='done')))afterLiveTurn(s);
  if(!dialog.open)render();
  if(cur()===s&&!ui.botPage&&!remoteUI.current()&&!dialog.open)focusDraft()
 })
}
// The host runs one turn per conversation. A turn it never accepted leaves no
// trace here: its message goes to the front of the queue.
const sessionBusy='같은 세션의 실행이 진행 중입니다.';
function requeueRefused(s,pending,before){
 return exclusive(()=>{
  const at=s.messages.indexOf(pending),mine=s.messages[at-1];
  if(!state.sessions.includes(s)||at<1||!mine.me||mine.runId!==pending.runId)return false;
  const requestId=crypto.randomUUID(),live=queueScope(s),pick=pickedFiles.get(s.uid);
  const item={text:mine.text,refs:mine.refs||[],requestId,live};
  // The host puts it ahead of the others again.
  if(hostQueue.on())item.out={request:hostQueue.request(s,item,'Interrupt')};
  if(!changeQueue(s,'insert',item,0))return false;
  if(live.files.length&&pick)queuedPicks.set(requestId,pick.token);
  s.messages.splice(at-1,2);
  liveRuns.delete(s.uid);s.run=before;s.status=runLabels[before.phase];
  save();
  if(!ui.botPage&&!dialog.open)render();
  if(item.out)hostQueue.pump(s);
  return true
 })
}
function queuedHead(s,item){
 if(!item)return false;
 if(item.host)return hostQueue.scopeKept(s,item);
 const first=pendingItems(s)[0];
 return first?.id===item.id&&first.text===item.text&&first.requestId===item.requestId&&sameRefs(first.refs,item.refs)&&!queueReason(s,first)
}
function claimQueued(s,item){
 if(item.host){
  if(!hostQueue.scopeKept(s,item))return false;
  hostQueue.used(s,item);return true
 }
 if(!queuedHead(s,item)||!changeQueue(s,'next',item))return false;
 queuedPicks.delete(item.requestId);
 return true
}
function restoreQueued(s,item){
 if(!item||!item.live||!item.text||item.live.uid!==s.uid)return;
 if(s.draft||s.refs.length||s.edit)return toast('작성 중인 초안을 먼저 비워 주세요.');
 return exclusive(()=>{
  if(s.draft||s.refs.length||s.edit||!changeQueue(s,'delete',item))return;
  queuedPicks.delete(item.requestId);s.draft=item.text;s.refs=turnRefs(s,item);update();
  if(cur()===s)focusDraft()
 })
}
async function drainLiveQueue(s,automatic=false){
 if(hostQueue.on())return;
 if(!desktop.enabled||desktop.child||!s.provider||!state.sessions.includes(s)||drainingQueues.has(s.uid))return;
 if(!s.queue.length||liveBlocked(s))return;
 if(automatic&&editingQueue()){readyQueues.add(s);return}
 if(!automatic)closeModal();
 const drain=async()=>{
  if(drainingQueues.has(s.uid))return;
  readyQueues.delete(s);
  drainingQueues.add(s.uid);
  try{
   // At most one drain per session across all main windows. Re-read the
   // shared head before each turn so an edit or reorder can take effect.
   while(!liveBlocked(s)&&state.sessions.includes(s)){
    const item=pendingItems(s)[0];if(!item)break;
    const reason=queueReason(s,item);
    if(reason){if(!automatic)toast(reason);break}
    if(usedSlots()>=6||projectBusy(places.folder(s))){
     readyQueues.add(s);break
    }
    const previous=s.run?.id,team=s.team;
    await sendCodex(s,null,false,item);
    if(pendingItems(s)[0]?.id===item.id)break;
    if(previous!==s.run?.id?!queueGoesOn(s):s.team===team||s.team?.phase!=='done')break;
    if(editingQueue()){if(s.queue.length)readyQueues.add(s);break}
   }
  }finally{
   drainingQueues.delete(s.uid)
  }
 };
 if(navigator.locks)return navigator.locks.request('skiff-live-queue-'+s.uid,{ifAvailable:true},lock=>lock&&drain());
 return drain()
}
// Only a successful completion, or a stop made to send a message, can arm
// automatic dispatch. Any other stopped or failed turn keeps the queue on
// hold, including after opening the app.
const editingQueue=()=>dialog.open&&['edit','queue'].includes(ui.modal);
let queueTick;
function retryReadyQueues(){
 if(!readyQueues.size||queueTick||editingQueue())return;
 queueTick=setTimeout(()=>{
  queueTick=null;
  for(const s of [...readyQueues]){
   readyQueues.delete(s);
   drainLiveQueue(s,true).catch(e=>toast(String(e)))
  }
 },0)
}
function afterLiveTurn(s){
 if(hostQueue.on())return hostQueue.settle();
 if(s.queue?.length&&!drainingQueues.has(s.uid))readyQueues.add(s);
 retryReadyQueues()
}
