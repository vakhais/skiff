'use strict';
// What a message does while its conversation is still running: added to the
// running turn, queued behind it, or sent once the turn has been stopped.
const sendWays=['Steer','Queue','Interrupt'];
const steerProviders=['codex','claude'];
// Queue unless the user picks another way (REQ-017). Interrupt is chosen for
// one run only, the other two are remembered.
let interruptRun=null;
// Runs stopped to make room for a message. Only these let the queue go on.
const stoppedToSend=new Set();

const openTurn=s=>s.messages.findLast(m=>m.streaming&&m.runId===s.run?.id);
const choosesWay=s=>!!s.provider&&running(s)&&!teamBusy(s)&&!s.batchRunning&&!canAskMain(s)&&
 !(s.worktree&&teamBusy(state.sessions[s.parent]||{}))&&!!openTurn(s);
const steers=s=>steerProviders.includes(s.provider)&&agentOn(s)&&
 (!s.run?.requestModel||s.run.requestModel===modelOf(s))&&(s.run?.requestEffort??null)===(s.effort??null);
function sendWay(s){return pickedWay(s.run?.id,steers(s),s.refs.length)}
// Shared with paired conversations.
const wayIcons={Steer:'CornerUpLeft',Queue:'ListPlus',Interrupt:'CircleStop'};
function wayMenu(anchor,now,steerable,images,select){
 const ways=sendWays.filter(way=>way!=='Steer'||steerable);
 skiffMenus.list(anchor,ways.map(way=>{
  const disabled=way==='Steer'&&!!images;
  return {label:deliveryLabel(way),icon:wayIcons[way],disabled,description:disabled?'첨부한 화면은 바로 반영할 수 없습니다.':'',run:()=>select(way)}
 }),{name:'실행 중 전송 방식',width:184,selected:ways.indexOf(now),choice:true,end:true})
}
const pickedWay=(run,steerable,images)=>interruptRun===run?'Interrupt':state.sendWay==='Steer'&&steerable&&!images?'Steer':'Queue';
function pickWay(run,way){
 interruptRun=way==='Interrupt'?run:null;
 if(way!=='Interrupt')state.sendWay=way
}
function setSendWay(s,way){
 if(!choosesWay(s)||!way)return;
 pickWay(s.run.id,way);save();render();focusDraft()
}
// The queue also goes on after a run that was stopped to send a message.
const queueGoesOn=s=>s.run?.phase==='completed'||
 s.run?.phase==='stopped'&&!s.run.interrupted&&stoppedToSend.has(s.run.id);

function takeDraft(s){
 const text=turnText(s);
 if(!text)return;
 if(new TextEncoder().encode(text).length>64000)return toast('메시지는 64KB까지 보낼 수 있어요.');
 return text
}
async function steerLive(s){
 const pending=openTurn(s),text=takeDraft(s);
 if(!text)return;
 const run=s.run.id,id=crypto.randomUUID();
 (pending.steers||=[]).push({id,text,time:now(),status:'sent'});
 s.draft='';save();
 if(!dialog.open)render(true);
 if(cur()===s&&!ui.botPage&&!remoteUI.current()&&!dialog.open)focusDraft();
 // The turn ended first, or the provider cannot take it.
 try{await localHost().command('steer',{run,id,text})}catch{await steerEvent(s,pending,{id,status:'returned'})}
}
// Replaying a run repeats its events, so an outcome is only applied once.
function steerEvent(s,pending,{id,text,status,remote}){
 const list=pending.steers||=[];
 let item=list.find(x=>x.id===id);
 if(!item){
  if(!text)return;
  list.push(item={id,text,time:now(),status:'sent',...(remote?{remote:true}:{})})
 }
 if(item.status==='sent'&&status!=='sent')item.status=status;
 else status='sent';
 save();showActivity(s,pending);
 // The device that sent it keeps what the turn did not take.
 if(status==='returned'&&!item.remote)return requeueSteer(s,pending,item)
}
async function requeueSteer(s,pending,item){
 // The host puts back what the turn did not take. Only an instruction from
 // before it kept them is unknown to it.
 const kept=hostQueue.on();
 if(kept&&!await hostQueue.returned(s,item).catch(()=>false))return;
 return exclusive(()=>{
  if(!state.sessions.includes(s))return;
  const rows=pendingItems(s),own=new Set(pending.steers.map(x=>x.id));
  if(rows.some(q=>q.requestId===item.id)||s.messages.some(m=>m.runId===item.id))return;
  // Ahead of the queue, behind the ones that came back before it.
  const at=rows.findIndex(q=>!own.has(q.requestId));
  if(!changeQueue(s,'insert',{text:item.text,refs:[],requestId:item.id,live:queueScope(s)},at)){
   hostQueue.spare(s,item.id,item.text);return
  }
  save();
  if(kept)return hostQueue.adopt(s);
  if(!liveBlocked(s)&&queueGoesOn(s))afterLiveTurn(s);
  if(!ui.botPage&&!dialog.open)render()
 })
}
// The host always reports an outcome. Without one it was cut off mid-run.
function settleSteers(s,pending){
 for(const x of pending.steers||[])if(x.status==='sent')steerEvent(s,pending,{id:x.id,status:'returned'})
}
function interruptLive(s){
 const text=takeDraft(s),refs=turnRefs(s),run=s.run.id,draft=s.draft;
 if(!text)return;
 if(!validTurnRefs(s,refs))return toast('첨부한 화면과 실행 레포, 수신자를 확인하세요.');
 const requestId=crypto.randomUUID(),pick=pickedFiles.get(s.uid),live=queueScope(s);
 return exclusive(()=>{
  if(!state.sessions.includes(s)||s.draft!==draft||!changeQueue(s,'insert',{text,refs,requestId,live},0))return;
  if(live.files.length)queuedPicks.set(requestId,pick.token);
  s.draft='';s.refs=[];interruptRun=null;save();
  // It may have ended while the queue was locked. Then this is just next.
  if(s.run.id!==run||!running(s))return liveBlocked(s)||afterLiveTurn(s);
  stoppedToSend.add(run);
  localHost().command('cancel',{run}).catch(e=>{stoppedToSend.delete(run);toast(String(e))});
  if(!dialog.open)render();
  if(cur()===s&&!ui.botPage&&!remoteUI.current()&&!dialog.open)focusDraft()
 })
}
const steerRows=(m,row)=>(m.steers||[]).filter(x=>x.status!=='returned').map(x=>[x.id,
 '<div class="mine row steered" data-steer-row="'+esc(String(row))+'" data-steer="'+esc(x.id)+'"><div class="userBlock"><div class="utter">'+esc(x.text)+'</div><div class="stamp row">'+
 (x.status==='sent'?'전달 중':ic('CornerUpLeft',12)+'실행 중 반영됨')+(x.time?' · '+esc(x.time):'')+'</div></div></div>']);
