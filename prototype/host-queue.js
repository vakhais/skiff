'use strict';
// Why the first request of a host's list waits, and whether it waits for the
// user. Nothing when the list has none. `host` names another computer.
function queueWait(list,host=''){
 const head=list.items.find(x=>x.state==='waiting');
 if(!head)return null;
 if(head.hold)return {reason:head.hold,go:true};
 // It goes on once the request before it is through, or was called off.
 if(list.pause==='retry')return {reason:'앞선 요청 재시도 대기',go:false};
 if(list.pause)return {reason:{stopped:'응답 중단으로 멈춤',failed:'앞선 실행 실패로 멈춤',interrupted:'실행이 끊겨 멈춤',archived:'보관으로 멈춤'}[list.pause]||'확인 필요',go:true};
 return {reason:{slots:'실행 순서 대기',folder:'작업 폴더 사용 중',restore:'복구 결과 확인 필요'+(host?' · '+host+'에서 확인':''),window:'시작 중',needs:'앞선 작업 결과 대기 중',space:'디스크 여유 공간 대기'}[head.reason]||'',go:false}
}
// Requests the host has accepted (docs/38). A message is stored here first,
// then handed over under its own id. From then on only the host decides when
// it runs, with or without this window. An older host does not know the
// command, and the queue in live-queue.js keeps working as before.
const hostQueue=(()=>{
 const lists=new Map(),pumping=new Map(),reading=new Map(),claims=new Set(),asking=new Set(),fresh=new Set();
 const me=crypto.randomUUID(),led=new Map(),failed=new Set(),done=new Set(),given=new Map();
 let leads=false,telling=Promise.resolve(),beat;
 let on=false,waiting=null,recovers=false,reserves=false,restorable=false,resumes=new Set(),limits=null;
 const outcomes=new Map(),versions=new Map(),tries=new Map(),refused=new Map();
 const call=args=>localHost().command('queue',args);
 const sessionOf=uid=>state.sessions.find(s=>s.uid===uid&&!s.deleted);
 const queue=s=>lists.get(s.uid);
 // Waits for its workers, not for a turn. The host cannot see that.
 const held=s=>!!(s.workerWaiting||s.batchRunning||teamBusy(s)||s.worktree&&teamBusy(state.sessions[s.parent]||{}));

 function put(list){
  if(!list)return;
  const seen=versions.get(list.session);
  if(seen>list.version)return;
  versions.set(list.session,list.version);
  const s=sessionOf(list.session),before=JSON.stringify(s&&recovery(s));
  if(list.items.length||list.held||list.recovery?.length)lists.set(list.session,list);else lists.delete(list.session);
  if(!s||seen===list.version)return;
  paint(s);
  if(JSON.stringify(recovery(s))!==before){
   rows(s);
   // What waits for its plan counts for the marks and notifications.
   if(!waiting)remoteUI.repaintTree()
  }
  step(s);
  // Accepted while its workers were on, and they have ended since.
  if(!waiting&&list.held&&!held(s))settle()
 }
 // What is offered for a request that did not complete is in the transcript.
 function rows(s){
  const el=$('#history'),inner=el?.firstElementChild;
  if(ui.botPage||desktop.child||remoteUI.current())return;
  if($('.peerPane[data-worker="'+state.sessions.indexOf(s)+'"]'))refreshWorkers();
  if(s!==cur()||inner?.dataset.session!==s.uid)return;
  rememberHistory();updateHistory(s,inner);refreshTail(el,false)
 }
 function paint(s){
  if(ui.botPage||desktop.child)return;
  const wrap=$('#pendingQueue');
  if(wrap&&s===cur()&&!remoteUI.current()){
   const html=pendingQueue(queueOf(s));
   patchLiveContent(wrap,html,true);refreshDock(s);
   if(dialog.open&&ui.modal==='queue')queueOf(s).length?modal('queue','대기열',queueItems(queueOf(s))):closeModal()
  }
  const waiting=$('.peerPane[data-worker="'+state.sessions.indexOf(s)+'"] .peerWaiting');
  if(waiting)patchLiveContent(waiting,peerWaiting(s))
 }
 function event({session,version}){
  if(!on||versions.get(session)>=version)return;
  refresh(session)
 }
 function refresh(session){
  const old=reading.get(session);
  if(old){old.again=true;return old.done}
  const job={again:false};reading.set(session,job);
  return job.done=(async()=>{
   for(;;){
    job.again=false;
    try{put(await call({action:'list',session}))}catch(e){console.warn('queue',String(e))}
    if(!job.again)return void reading.delete(session)
   }
  })()
 }

 // This message is already being planned. Keep the durable claim intact
 // until the team takes it (or returns it to the queue on cancellation).
 function claimed(s){
  const team=s.team;
  if(!team?.requestId||team.members||!['planning','starting'].includes(team.phase))return null;
  return queue(s)?.items.find(x=>x.state==='window'&&x.id===team.requestId)
 }
 // What the host has, then what it has not confirmed yet.
 function items(s){
  const list=queue(s);
  return list?list.items.map((x,i)=>({...x,host:true,requestId:x.id,refs:(x.refs||[]).map(r=>r?.cite?cleanCite(r):r),
   sending:x.state!=='waiting',quiet:!i&&x.state==='waiting'&&!x.reason&&!x.hold&&!list.pause&&!list.held})).filter(x=>!x.quiet&&x.state!=='returned'&&(x.state!=='window'||x.id!==s.team?.requestId)):[]
 }
 const outbox=s=>s.queue.filter(x=>!fresh.has(x.requestId));
 function status(s){
  const told=queue(s)&&queueWait(queue(s));
  // As in peer-queue.js: one the host has not taken is not hidden by those it has.
  const own=outbox(s),item=own[0];
  if(told&&(told.reason||told.go||!item))return told;
  if(!item)return {reason:'',go:false};
  if(told)return {reason:item.failed||(item.unsure?'실행 여부를 확인하지 못했어요. 대화를 확인하고 다시 보내세요.':own.length+'건 접수 확인 중'),go:false};
  if(item.unsure)return {reason:'실행 여부를 확인하지 못했어요. 대화를 확인하고 다시 보내세요.',go:true};
  if(item.failed)return {reason:item.failed,go:true};
  if(!item.out)return {reason:queueReason(s,item),go:true};
  return {reason:'이 기기에 저장됨 · 접수 확인 중',go:false}
 }

 // A daemon that is still an older one would run a message without what it
 // refers to. It refuses a name it does not know, and the message stays here.
 const named=(action,refs)=>(refs||[]).some(r=>r?.cite)?action+'Cited':action;
 // One message as the host needs it to run later. Kept as it was sent, so
 // that sending it again is the same request.
 function request(s,item,way='Queue',target=null,ask=false){
  const {token,...workspace}=turnWorkspace(s)||{};
  return {text:item.text,refs:item.refs||[],live:item.live,sources:turnSources(s),
   turn:{provider:s.provider,model:modelOf(s),...(s.effort?{effort:s.effort}:{}),prior:threadOf(s),workspace:s.localId?workspace:null,...imagePayload(item.refs||[])},
   // One that waits for others is a message of its own, for one main.
   ...(item.needs?{needs:needLinks.sent(item.needs)}:ask?{ask:true}:!(item.refs||[]).some(r=>r.cite)&&s.parent===null&&!planSessions.has(s.uid)&&needsPlanner(s,item.text)?{window:true}:{}),
   ...(way==='Queue'||item.needs?{}:{way:way.toLowerCase(),target})}
 }
 const bytes=text=>new TextEncoder().encode(text).length;
 // Why this cannot be handed over as things are here.
 function problem(s,text,refs){
  if(!desktop.enabled||desktop.child)return '데스크톱 메인 창에서 실행해 주세요.';
  if(!validTurnRefs(s,refs))return '첨부한 화면과 실행 레포, 수신자를 확인하세요.';
  if(bytes(text)>64000)return '메시지는 64KB까지 보낼 수 있어요.';
  if(s.localId&&(!localRoot(s)||!agentOn(s)&&!pickedFiles.get(s.uid)))return '실행할 레포와 파일을 먼저 선택하세요.';
  if(s.worktree&&modeOf(s)<4)return '워크트리 대화는 기존 프로젝트의 자동 승인 또는 전체 액세스 모드를 선택하세요.';
  return ''
 }
 function submit(s,linked,choice){
  if(!desktop.enabled||desktop.child)return toast('데스크톱 메인 창에서 실행해 주세요.');
  // A request with a draft field of its own (recovery.ask) is always the next one.
  const asked=s.edit,ways=!asked&&choosesWay(s),way=ways?sendWay(s):'Queue',target=s.run?.id;
  const text=turnText(s),refs=way==='Steer'?[]:turnRefs(s),draft=s.draft;
  if(!text)return focusDraft();
  const wrong=problem(s,text,refs);
  if(wrong)return toast(wrong);
  const size=bytes(text),pick=pickedFiles.get(s.uid);
  // Continuing an interrupted team is the user's decision of this moment.
  if(!asked&&!held(s)&&!running(s)&&!queueOf(s).length&&canResumeTeam(s)&&resumeIntent(text))return sendCodex(s);
  // It names a task to wait for: which one is settled before it is stored.
  if(linked!==true&&s.localId&&needLinks.steps(draft).length)return needLinks.settle(s.uid,draft,()=>choices(s),undefined,()=>paint(s))
   .then(ok=>ok&&state.sessions.includes(s)&&s.draft===draft?submit(s,true,choice):undefined);
  const intent=canAskMain(s)&&!asked&&!refs.length&&!pick?.files?.length&&!planSessions.has(s.uid)&&!needLinks.steps(draft).length&&size<=16000
   ?choice||followIntent(text):'work';
  if(intent==='clarify')return clarifyFollow($('#draft'),mode=>{
   if(cur()===s&&s.draft===draft&&canAskMain(s))submit(s,true,mode)
  });
  const live=queueScope(s),ask=intent==='question',
   // Of the start screen (newchat.js), while the words are still the same.
   requestId=s.first?.text===text?s.first.id:crypto.randomUUID();
  const needs=needLinks.take(s.uid),item={text,refs,requestId,live};
  item.out={request:request(s,needs?{...item,needs}:item,way,target,ask)};
  // The draft goes only once the message is stored. A second click finds
  // nothing left to send, and later typing is not touched.
  return Promise.resolve(exclusive(()=>{
   if(!state.sessions.includes(s)||s.draft!==draft||way!=='Steer'&&!sameRefs(refs,s.refs))return void needLinks.back(s.uid,needs);
   fresh.add(requestId);
   if(!changeQueue(s,'append',item)){fresh.delete(requestId);needLinks.back(s.uid,needs);return}
   if(live.files.length)queuedPicks.set(requestId,pick.token);
   s.draft='';delete s.first;if(way!=='Steer')s.refs=[];
   if(asked){delete s.edit;s.draft=asked.prior.draft;s.refs=asked.prior.refs}
   if(way==='Interrupt')interruptRun=null;
   nameOnFirstSend(s,text,refs);s.sent=true;save();
   setTimeout(()=>{if(fresh.delete(requestId)&&s.queue.some(x=>x.requestId===requestId))paint(s)},700);
   if(!dialog.open)render();
   if(cur()===s&&!ui.botPage&&!remoteUI.current()&&!dialog.open)focusDraft();
   return true
  })).then(stored=>stored&&pump(s))
 }

 // In order, each after the one before it was accepted. It does not wait for
 // a turn. A lost answer is asked for again under the same id.
 function pump(s){
  const job=pumping.get(s.uid);
  if(job){job.again=true;return job.done}
  const next={again:false};pumping.set(s.uid,next);
  const run=async()=>{do{next.again=false;await drain(s)}while(next.again)};
  return next.done=(navigator.locks?navigator.locks.request('skiff-host-queue-'+s.uid,run):run())
   .catch(e=>toast(String(e))).finally(()=>pumping.delete(s.uid))
 }
 async function drain(s){
  for(;;){
   const item=state.sessions.includes(s)&&pendingItems(s)[0];
   if(!item?.out||item.failed||item.unsure)return;
   // An older window could have rebuilt the turn with new settings while
   // keeping the old scope. Check for an existing receipt before holding it.
   if(!matchesStoredScope(item)){
    if(item.out.at&&await arrived(s,item)!==false)return;
    return fail(s,item,'저장된 실행 설정이 달라요. 초안으로 옮겨 확인하세요.')
   }
   // Edited in an older window, which does not know what is to be sent.
   if(item.out.request.text!==item.text){
    await local(s,'edit',item,item.text);
    const now=row(s,item);
    if(now&&now.out?.request.text!==now.text)return;
    continue
   }
   const {request}=item.out,turn={...request.turn};
   if(item.live?.files?.length){
    if(!queuedPicks.has(item.requestId)){
     if(item.out.at&&await arrived(s,item)!==false)return;
     return fail(s,item,'파일 선택이 만료됐습니다. 초안으로 옮겨 다시 선택하세요.')
    }
    turn.workspace={...turn.workspace,token:queuedPicks.get(item.requestId)}
   }
   if(!item.out.at&&!keep(s,item,x=>{x.out.at=Date.now()}))return;
   let reply;
   try{
    // The host takes no reference to a tab that has moved on.
    if((request.refs||[]).some(r=>r.type==='page'))await liveBrowser.settle();
    reply=await call({action:named('submit',request.refs),id:item.requestId,session:s.uid,request:{...request,turn},context:workerContext(s),
     held:held(s),age:Math.max(0,Math.floor((Date.now()-(item.out.at||Date.now()))/1000)),...(item.out.pause?{pause:item.out.pause}:{})})
   }catch(e){
    // Refused, or only the answer is missing. The host knows which.
    const there=await arrived(s,item);
    if(there===false)return fail(s,item,String(e));
    if(there){
     // Sent again with other settings: the one that is there stays as it was.
     if(/같은 요청 ID로 다른 내용/.test(String(e)))toast('이미 접수한 요청이에요. 바꾼 설정은 적용하지 않았어요.');
     continue
    }
    return
   }
   tries.delete(s.uid);
   if(reply.state==='unknown'){keep(s,item,x=>{x.unsure=true});return paint(s)}
   drop(s,item);
   put(reply.queue);paint(s)
  }
 }
 // Without an answer it stays as it is and is asked about again.
 async function arrived(s,item){
  let known;
  try{known=await call({action:'status',session:s.uid,requests:[item.requestId]})}
  catch{
   const n=tries.get(s.uid)||0;
   tries.set(s.uid,n+1);setTimeout(()=>pump(s),Math.min(30000,1000*2**n));
   return null
  }
  if(known.requests[0].state==='unseen')return false;
  drop(s,item);refresh(s.uid);
  return true
 }
 function fail(s,item,failed){
  keep(s,item,x=>{x.failed=failed});fresh.delete(item.requestId);
  toast(failed);paint(s)
 }
 // The row can have become another request while the host was answering.
 const row=(s,{id,requestId})=>pendingItems(s).find(x=>x.id===id&&x.requestId===requestId);
 function keep(s,which,change){
  const item=row(s,which);
  if(!item)return false;
  change(item);
  try{writeItem(s,item)}catch{toast('대기열을 저장하지 못했어요. 저장 공간을 확인하세요.');return false}
  s.queue=pendingItems(s);
  return true
 }
 function drop(s,which){
  const item=row(s,which);
  if(item){fresh.delete(item.requestId);queuedPicks.delete(item.requestId);changeQueue(s,'delete',item)}
 }

 // A change needs the state the user saw. Without it, nothing happens.
 async function change(s,args){
  const reply=await call({session:s.uid,...args});
  put(reply.queue);
  if(reply.conflict)toast('다른 창에서 대기열이 변경됐어요. 다시 확인하세요.');
  return !reply.conflict
 }
 const choices=s=>call({action:'choices',session:s.uid,project:s.localId});
 async function act(s,action,i,text,seen){
  const all=queueOf(s),item=all[i];
  try{
   if(action==='next'){
    const list=queue(s),head=list?.items.find(x=>x.state==='waiting');
    if(!head)return retry(s);
    closeModal();
    await given.get(s.uid);
    if(list.held&&!held(s))await call({action:'hold',session:s.uid,on:false,ok:true});
    if(head.hold&&!await change(s,{action:'release',request:head.id,version:head.version}))return;
    if(queue(s)?.pause)await change(s,{action:'resume'});
    return
   }
   if(!item?.host)return local(s,action,item,text);
   if(action==='links')return needLinks.pick({load:()=>choices(s),now:item.needs,
    apply:needs=>change(s,{action:'link',request:item.id,version:item.version,needs:needLinks.sent(needs)})});
   if(action==='edit'){
    if(await change(s,{action:'edit',request:item.id,version:seen??item.version,text,...(item.ask&&followIntent(text)==='work'?{asWork:true}:{})}))return;
    // The version that runs is the confirmed one. The other is not lost.
    spare(s,item.id,text);update();return
   }
   if(action==='delete'){
    if(await change(s,{action:'cancel',request:item.id,version:item.version}))liveBrowser.discard(item.refs);
    return
   }
   if(action==='restore'){
    if(taken(s))return toast('작성 중인 초안을 먼저 비워 주세요.');
    if(!await change(s,{action:'cancel',request:item.id,version:item.version}))return;
    giveBack(s,item);update();
    if(cur()===s)focusDraft();
    return
   }
   const rows=queue(s).items.filter(x=>x.state==='waiting'),at=rows.findIndex(x=>x.id===item.id);
   const before=action==='up'?rows[at-1]:rows[at+2];
   if(action==='up'?!before:!rows[at+1])return;
   await change(s,{action:'move',request:item.id,before:before?.id||null,queue:queue(s).version})
  }catch(e){toast(String(e))}
 }
 // Text that no request carries any more stays with the draft. The field of a
 // correction or a request for Git (recovery.js) is taken, also while it is empty.
 const taken=s=>!!(s.draft||s.refs.length||s.edit);
 function spare(s,id,text){
  if(!s.draft&&!s.edit)s.draft=text;else s.draftCopies={...s.draftCopies,[id]:text};
  save()
 }
 function giveBack(s,item){
  if(taken(s))return spare(s,item.id,item.text);
  s.draft=item.text;s.refs=(item.refs||[]).map(r=>({...r}));save()
 }
 // Not confirmed yet. One that may be with the host is taken back there
 // first, so that what it says now cannot run next to what it said before.
 async function local(s,action,item,text){
  if(!item)return;
  if(action==='restore'&&taken(s))return toast('작성 중인 초안을 먼저 비워 주세요.');
  const sent=item.out?.at&&!item.failed&&!item.unsure;
  if(sent){
   if(action==='up'||action==='down')return;
   const r=await call({action:'cancel',session:s.uid,request:item.requestId});
   put(r.queue);
   if(r.conflict){
    drop(s,item);refresh(s.uid);
    if(action==='edit')spare(s,item.id,text);
    return toast('이미 시작한 요청이에요.')
   }
   // From here on this window holds the only copy.
   const token=queuedPicks.get(item.requestId),next={...item,text,requestId:crypto.randomUUID()};
   if(action==='edit'){
    // The new one is stored before the old one goes. The host never runs
    // the old one again.
    next.out={request:{...item.out.request,text}};
    if(next.out.request.ask&&followIntent(text)==='work')delete next.out.request.ask;
    if(token)queuedPicks.set(next.requestId,token);
    if(!changeQueue(s,'insert',next,0))spare(s,item.id,text);
    setTimeout(()=>pump(s))
   }
   drop(s,item);
   if(action==='delete')liveBrowser.discard(item.refs);
   else if(action==='restore')giveBack(s,item);
   return update()
  }
  if(action==='restore')return restoreQueued(s,item);
  return exclusive(()=>{
   if(action==='edit'){
    // In one piece: what is shown is what will be sent.
    const same=row(s,item)?.text===item.text;
    if(!same)toast('다른 창에서 대기열이 변경됐어요. 다시 확인하세요.');
    if(!same||!keep(s,item,x=>{x.text=text;if(x.out){x.out.request.text=text;if(x.out.request.ask&&followIntent(text)==='work')delete x.out.request.ask}}))spare(s,item.id,text)
   }else if(changeQueue(s,action,item)&&action==='delete'){
    queuedPicks.delete(item.requestId);liveBrowser.discard(item.refs)
   }
   update()
  })
 }
 // Compare only the stored fields. A lost reply still needs the original
 // request, even if the composer has since changed.
 function matchesStoredScope({live,out}){
  const turn=out.request?.turn,w=turn?.workspace;
  if(!live||!turn||scope(live)!==scope(out.request.live)||turn.provider!==live.provider||turn.model!==live.model||(turn.effort??null)!==(live.effort??null))return false;
  if(!live.root)return !w;
  if(!w||w.session!==live.uid||w.project!==live.root)return false;
  return live.mode<2?!w.agent&&w.edit===(live.mode===1):
   w.agent&&w.tier===live.mode&&w.plan===live.plan&&!!w.worktree===live.worktree
 }
 // Sent on after the user looked at it. A refused one never got to the host
 // and keeps its id. One that is unsure may have run, so sending it again
 // is a request of its own.
 function retry(s){
  const seen=outbox(s)[0];
  if(!seen)return;
  return Promise.resolve(exclusive(()=>{
   // Another window may have edited, moved or already released this row.
   const item=pendingItems(s)[0];
   if(!state.sessions.includes(s)||!item||item.id!==seen.id||item.requestId!==seen.requestId||item.text!==seen.text)return;
   if(item.unsure!==seen.unsure||item.failed!==seen.failed||item.out&&!item.failed&&!item.unsure)return;
   const reason=queueReason(s,item);
   if(reason)return void toast(reason);
   const id=item.unsure?crypto.randomUUID():item.requestId;
   if(!keep(s,item,x=>{
    // Only legacy rows lack an envelope. All others already carry the
    // dependencies, delivery target and turn settings of the first send.
    if(!x.out)x.out={request:request(s,x)};
    delete x.out.pause;
    if(x.unsure){x.requestId=id;delete x.out.at}
    delete x.failed;delete x.unsure
   }))return;
   if(item.unsure&&item.live.files.length){
    queuedPicks.set(id,queuedPicks.get(item.requestId));queuedPicks.delete(item.requestId)
   }
   closeModal();paint(s);
   return true
  })).then(stored=>stored&&pump(s))
 }

 // What only a window can do with a waiting request: split it into workers,
 // or ask the main about the work that is going on.
 function step(s){
  if(!on||desktop.child)return;
  const list=queue(s),question=list?.held&&canAskMain(s)&&list.items.find(x=>x.ask&&x.state==='waiting');
  const head=question||list?.items[0];
  if(!head||head.state!=='waiting'||head.hold||list.pause||refused.get(s.uid)===list.version)return;
  if(head.ask&&canAskMain(s)){
   if(!running(s)&&!mainReplies.has(s.team)&&!asking.has(s.uid))ask(s,head);
   return
  }
  if(head.reason==='window'&&!claims.has(s.uid)&&!liveBlocked(s))split(s,head)
 }
 // Another window or device may have changed it since it was read here. The
 // host compares, and what runs is what it confirms, not what was read.
 async function claim(s,seen,more){
  const {version}=queue(s),r=await call({action:'claim',session:s.uid,request:seen.id,version:seen.version,...more});
  // Refused: looked at again once the list is another one.
  if(r.ok)refused.delete(s.uid);else refused.set(s.uid,version);
  put(r.queue);
  return r.ok?r.item:null
 }
 async function ask(s,seen){
  asking.add(s.uid);
  try{
   const item=await claim(s,seen,{ask:true});
   if(!item)return;
   const reply=askMain(s,item.text,item);
   await call({action:'claimed',session:s.uid,request:item.id,...(reply?{ok:true}:{ok:false,retry:true,held:held(s)})});
   await reply
  }catch(e){toast(String(e))}finally{asking.delete(s.uid);settle();step(s)}
 }
 async function split(s,seen){
  claims.add(s.uid);
  let work;
  try{
   const item=await claim(s,seen);
   if(!item)return;
   work={...item,requestId:item.id,refs:item.refs||[],host:true};
   // The conversation has other settings now. The host runs it as it was
   // sent, and it is not split.
   if(!scopeKept(s,work))work.direct=true;
   else await sendCodex(s,null,false,work)
  }catch(e){toast(String(e))}
  finally{
   try{
    if(work&&!work.used)await call({action:'claimed',session:s.uid,request:work.id,ok:false,
     ...(work.direct?{direct:true}:{pause:s.team?.phase==='interrupted'?'stopped':'failed'})})
   }catch(e){toast(String(e))}
   // Without a trace it was put back in front, and nothing has failed.
   if(work?.used)outcomes.set(s.uid,s.team?.requestId===work.id?s.team.phase==='done':
    !s.messages.some(m=>m.runId===work.id)||s.run?.id===work.id&&s.run.phase==='completed');
   claims.delete(s.uid);settle()
  }
 }
 // The message is in the conversation now, whatever happens to its team.
 function used(s,work){
  work.used=true;
  call({action:'claimed',session:s.uid,request:work.id,ok:true}).catch(e=>toast(String(e)))
 }
 // The host answers with the names in another order.
 // Worker preferences travel with the queued request. A new preference
 // doesn't change its recipient, workspace, or authorization.
 const scope=v=>JSON.stringify(v,Object.keys(v||{}).filter(k=>k!=='workerDefault').sort());
 const scopeKept=(s,work)=>scope(work.live)===scope(queueScope(s));

 // Lets the next request go once the workers are through. Only a completed
 // team lets it start by itself.
 let settling=0;
 function settle(){
  if(!on||settling)return;
  settling=setTimeout(()=>{
   settling=0;
   for(const [uid,list] of lists){
    const s=sessionOf(uid);
    if(!s||!list.held||claims.has(uid)||asking.has(uid)||held(s)||running(s))continue;
    const ok=outcomes.get(uid)??(s.team?s.team.phase==='done':s.run?.phase==='completed');
    outcomes.delete(uid);
    const release=()=>call({action:'hold',session:uid,on:false,ok});
    (given.get(uid)?.then(release)||release()).then(r=>put(r.queue),e=>console.warn('queue',String(e)))
   }
   for(const uid of lists.keys()){const s=sessionOf(uid);if(s)step(s)}
  },0)
 }
 // Teams that this window works through itself. The host starts nothing of
 // their mains for as long as it hears of them (host/queue/leads.rs).
 function lead(s){
  const {uid}=s;let open=leads;
  if(open){led.set(uid,(led.get(uid)||0)+1);beat??=setInterval(()=>tell().catch(()=>{}),15000)}
  return {
   // The run of the main that is not over in the host, if any.
   busy:async()=>open?(await tell())[uid]:undefined,
   // As after `settle`: only a completed team lets the next request start.
   over(ok){
    if(!open)return;
    open=false;
    const rest=led.get(uid)-1;
    if(rest)return void led.set(uid,rest);
    led.delete(uid);failed.delete(uid);done.delete(uid);
    if(ok!==undefined)(ok?done:failed).add(uid);
    tell().catch(e=>console.warn('queue',String(e)))
   }
  }
 }
 // One after the other: each says what is so by then, and none overtakes.
 function tell(){
  const next=telling.then(async()=>{
   await Promise.all(given.values());
   const lost=[...failed],won=[...done];failed.clear();done.clear();
   try{
    const {busy}=await call({action:'lead',window:me,sessions:[...led.keys()],failed:lost,done:won});
    if(!led.size&&!failed.size&&!done.size){clearInterval(beat);beat=null}
    return busy
   }catch(e){
    // What ended since then counts.
    for(const [from,to] of [[lost,failed],[won,done]])for(const uid of from)if(!failed.has(uid)&&!done.has(uid))to.add(uid);
    throw e
   }
  });
  telling=next.catch(()=>{});
  return next
 }
 // Results of workers go along with the main's next turn, once. The last one
 // counts, and the host has it before that turn may start.
 function context(s){
  if(!on||!queue(s)?.items.length)return;
  const {uid}=s,send=()=>call({action:'context',session:uid,text:workerContext(s)});
  const next=(given.get(uid)?.then(send)||send()).catch(e=>console.warn('queue',String(e))).then(()=>{if(given.get(uid)===next)given.delete(uid)});
  given.set(uid,next)
 }

 // Requests that did not complete (recovery.js). An older host has no such
 // list and rejects these actions, so nothing of it is offered then.
 const recovery=s=>recovers&&queue(s)?.recovery||[];
 async function recover(s,action,r,more){
  // The queue goes on as a whole.
  const which=action==='resume'?{}:{request:r.id,version:r.version};
  const reply=await call({action,session:s.uid,...which,...more});
  put(reply.queue);
  return reply
 }
 // Requests that wait for a used-up plan (docs/39 F9). `open`: the host goes
 // on by itself. Once such a reservation ended, `over` says why.
 const plans=s=>recovery(s).filter(r=>r.limit).map(r=>({id:r.id,last:r.run===s.run?.id,open:!!r.limit.by,
  over:r.limit.ended?r.limit.over:'',text:r.limit.ended?recoverText(r):recoverClass.quota}));
 // By project, on this computer only.
 async function setResume(project,on){
  resumes=new Set((await call({action:'resumeLimits',project,on})).resume)
 }
 async function known(s,id){
  return (await call({action:'status',session:s.uid,requests:[id]})).requests[0].state
 }
 async function withdraw(s,id){
  const reply=await call({action:'cancel',session:s.uid,request:id});
  put(reply.queue);
  return reply
 }
 // Not through the outbox: the host has to compare it with the original as
 // it is now. Until it has it, the text stays in the draft field.
 async function revise(s,id,of,version,{text,refs}){
  const live=queueScope(s),args=request(s,{text,refs,live});
  if(live.files.length)args.turn.workspace={...args.turn.workspace,token:pickedFiles.get(s.uid)?.token};
  const reply=await call({action:named('revise',refs),id,session:s.uid,of,...(version==null?{}:{version}),request:args,context:workerContext(s),held:held(s)});
  put(reply.queue);
  return reply
 }
 async function setLimits(next){
  if(recovers)limits=(await call({action:'limits',...next})).limits
 }

 // An instruction from before the host kept them. It is only asked about.
 async function returned(s,item){
  const r=await call({action:'status',session:s.uid,requests:[item.id]});
  return r.requests[0].state==='unseen'
 }
 // `ready`: the folders and turns of this computer are known.
 function start(ready){
  return waiting=Promise.resolve(ready).then(begin).catch(e=>console.warn('queue',String(e))).finally(()=>{waiting=null})
 }
 async function begin(){
  if(!desktop.enabled||desktop.child)return;
  let first;
  try{first=await call({action:'list'})}
  catch(e){return console.info('queue',String(e))}
  on=true;recovers=first.recover===1;reserves=first.reserve===1;restorable=first.restore===1;leads=first.lead===1;resumes=new Set(first.resume);limits=first.limits||null;
  for(const list of first.queues)put(list);
  for(const s of state.sessions){
   if(!s.provider||s.deleted)continue;
   // Taken by a window that is gone. Either it is in the conversation, or
   // the user decides whether to try again.
   const lost=queue(s)?.items.find(x=>x.state==='window');
   if(lost){
    const ok=s.team?.requestId===lost.id&&!!s.team.members||s.messages.some(m=>m.runId===lost.id);
    put((await call({action:'claimed',session:s.uid,request:lost.id,ok,pause:'interrupted'})).queue)
   }
   adopt(s)
  }
  // Chosen here before the daemon repeated a start itself.
  if(recovers&&limits&&Number.isInteger(state.workerRetries)&&workerRetries()!==limits.worker)await setLimits({worker:workerRetries()});
  settle();render()
 }
 // Messages an older version left waiting certainly never ran. They keep
 // their order and stay on hold, as they were. One that no longer fits its
 // conversation stays here with everything behind it.
 function move(s){
  for(const item of pendingItems(s)){
   if(item.out)continue;
   if(!item.requestId||queueReason(s,item))return;
   if(!keep(s,item,x=>{x.out={request:request(s,x),pause:'check'}}))return
  }
 }
 function adopt(s){
  if(!on||!s.queue.length)return;
  move(s);pump(s);paint(s)
 }
 // The workspace was read again. The rows it brought are still to be sent.
 function reload(){
  for(const s of state.sessions)if(s.provider&&!s.deleted)adopt(s);
  settle()
 }
 return {start,spare,submit,request,lead,choices,adopt,reload,pending:()=>waiting,items,claimed,outbox,status,act,event,settle,context,used,scopeKept,returned,step,pump,on:()=>on,
  read:s=>on?refresh(s.uid):undefined,redraw:rows,reserves:()=>reserves,plans,resumes:id=>resumes.has(id),setResume,
  recovers:()=>recovers,restores:()=>restorable,recovery,recover,known,withdraw,revise,problem,limits:()=>limits,setLimits,
  paused:s=>!!queue(s)?.items.length&&!!queue(s).pause,open:s=>!!queue(s)?.items.length}
})();
// Everything that waits for this conversation, wherever it is kept.
const queueOf=s=>s.provider&&hostQueue.on()?[...hostQueue.items(s),...hostQueue.outbox(s)]:s.queue;
