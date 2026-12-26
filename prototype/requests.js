'use strict';
// What waits for the user's word (docs/42): requests of a running agent, and
// runs whose outcome nobody saw. A main conversation answers for its workers
// without opening theirs. The answer still goes to the run that asked.
//
// Statuses this window puts up until the host says what was decided.
const provisional=new Set(['응답 전달 중','다른 곳에서 처리됨','settled']);
const decisionText={accept:'승인함',decline:'거절함',cancel:'중단으로 취소됨',closed:'에이전트가 요청을 거뒀습니다',expired:'응답 없음 · 만료'};
const unsureDelivery='승인함 · 전달 여부 미확인';
const questionText={answered:'답함',skipped:'건너뜀',cancel:'취소됨',expired:'응답 없음',settled:'다른 곳에서 처리됨',unsure:'답함 · 전달 여부 미확인'};
// The status of a request once the host settled it. An answer that was saved
// right before the host went away may never have reached the agent.
function decisionStatus({decision,delivery},question){
 if(question)return delivery==='unknown'?'unsure':typeof decision==='string'?decision:'answered';
 return delivery==='unknown'&&decision==='accept'?unsureDelivery:decisionText[decision]||decision
}
// The host turned an answer down because the request is over. Nothing is
// wrong with the connection or the permissions then.
function lateAnswer(e){
 const text=String(e?.message??e);
 return text.includes('이미 처리된 요청입니다')?'settled':text.includes('만료된 승인 요청입니다')?'expired':''
}
const lateText={settled:'다른 곳에서 처리됨',expired:decisionText.expired};
const causeText={connection:'연결 설정에 따라 확인',environment:'환경 기본값에 따라 확인',mode:'실행 모드에 따라 확인'};
const effectKinds={command:'명령',pane:'셸 입력',submit:'제출',browser:'브라우저 조작',query:'조회',check:'연결 확인',push:'푸시',pr:'PR 만들기'};
// Skiff ran these itself and can look at the remote again.
const effectGit=e=>['push','pr'].includes(e.kind);
const effectWhy={interrupted:'실행하는 동안 Skiff가 종료됐습니다.',timeout:'제한 시간 안에 끝나지 않았습니다.',
 stopped:'중단한 뒤 끝났는지 확인하지 못했습니다.',unconfirmed:'실행한 컴퓨터에서 결과를 받지 못했습니다.',unanswered:'원격에서 결과를 받지 못했습니다.'};

const asks=(()=>{
 // Which request of a group is on screen. It stays there until it is settled
 // or the user moves on; one that arrives meanwhile does not take its place.
 const shown=new Map(),answering=new Set();
 let unsure=[],timer=0,loading=false,again=false,behind=false;

 function head(owner,ids,at){
  if(ids.length<2)return '';
  const n=ids.indexOf(at),go=(step,icon,label)=>ib('ask:show:'+owner+':'+ids[(n+step+ids.length)%ids.length],icon,label,'flatIc',14);
  return '<div class="row askHead"><b>결정 필요 '+ids.length+'건</b><span class="end">'+(n+1)+'/'+ids.length+'</span>'+
   go(-1,'ChevronLeft','이전 요청')+go(1,'ChevronRight','다음 요청')+'</div>'
 }
 // items: {id, html, attrs, cls}. All of them stay mounted, one is visible.
 function stack(owner,items){
  if(!items.length){shown.delete(owner);return ''}
  const ids=items.map(x=>x.id),at=ids.includes(shown.get(owner))?shown.get(owner):ids[0];
  shown.set(owner,at);
  // Without a key of its own, a reply that starts above it would be patched
  // over it and take the fields along (patchLiveContent).
  return '<div class="askStack" data-key="asks-'+esc(owner)+'" data-owner="'+esc(owner)+'">'+head(owner,ids,at)+each(items,x=>
   '<div class="askItem'+(x.cls?' '+x.cls:'')+'" data-key="ask-'+esc(x.id)+'" data-ask="'+esc(x.id)+'" tabindex="-1"'+(x.attrs||'')+(x.id===at?'':' hidden')+'>'+x.html+'</div>')+'</div>'
 }
 const itemsOf=box=>[...box.children].filter(el=>el.dataset.ask);
 const stackOf=owner=>$$('.askStack').find(box=>box.dataset.owner===owner);
 // Focus goes to the request and never to one of its answers, so that a key
 // that is still held down cannot decide it.
 function focus(el){
  if(!el)return;
  if(!el.hasAttribute('tabindex'))el.tabIndex=-1;
  el.focus({preventScroll:true});
  if(el.dataset.ask)el.scrollIntoView({block:'nearest'})
 }
 function show(owner,id){
  shown.set(owner,id);
  const box=stackOf(owner);
  if(!box)return focus($$('[data-ask]').find(el=>el.dataset.ask===id));
  const items=itemsOf(box),ids=items.map(el=>el.dataset.ask);
  if(!ids.includes(id))return;
  for(const el of items)el.hidden=el.dataset.ask!==id;
  const bar=box.querySelector('.askHead');
  if(bar)bar.outerHTML=head(owner,ids,id);
  focus(items[ids.indexOf(id)])
 }
 // A settled request takes its focused button along. The next request gets
 // the focus then, or the conversation when there is none.
 const held=()=>document.activeElement?.closest?.('.askStack')?.dataset.owner;
 function settle(owner){
  if(!owner||dialog.open||held())return;
  const box=stackOf(owner);
  focus(box&&itemsOf(box).find(el=>!el.hidden)||$('#history'))
 }

 // A redraw replaces the fields. Half an answer, which may be a secret, goes
 // from the old field to the new one and nowhere else.
 function remember(){
  const fields=()=>$$('[data-ask] [data-question]'),key=el=>el.closest('[data-ask]').dataset.ask+'/'+el.dataset.question;
  const old=fields().filter(el=>el.value||el===document.activeElement).map(el=>({el,key:key(el),value:el.value,
   range:el===document.activeElement?[el.selectionStart,el.selectionEnd]:null}));
  return ()=>{
   for(const {el,key:k,value,range} of old){
    const next=!el.isConnected&&fields().find(x=>key(x)===k);
    if(!next)continue;
    next.value=value;
    if(range&&!dialog.open){next.focus({preventScroll:true});next.setSelectionRange(...range)}
   }
  }
 }

 const workersOf=at=>state.sessions[at]?.parent===null?state.sessions.flatMap((t,i)=>t.parent===at&&!t.deleted?[i]:[]):[];
 // The conversation on screen and, for a main one, its workers.
 function family(){
  const at=state.sessions.indexOf(cur());
  return [at,...workersOf(at)]
 }
 const visible=s=>!projectHome()&&!ui.botPage&&!remoteUI.current()&&family().includes(state.sessions.indexOf(s));
 function find(id){
  const hit=localSessionRequests(family()).find(r=>r.item.id===id);
  return hit&&{...hit,s:state.sessions[hit.i]}
 }
 // The same connection asked for the same reason before in this work.
 function repeated(a){
  return !!a.connection&&!!a.cause&&a.cause!=='mode'&&family().some(i=>state.sessions[i].messages.some(m=>
   (m.activity||[]).some(x=>x.id!==a.id&&x.connection===a.connection&&x.cause===a.cause)))
 }
 function place(e){
  const i=e.target?-1:state.sessions.findIndex(s=>s.uid===e.session&&!s.deleted);
  if(i<0)return null;
  const s=state.sessions[i],main=s.parent!==null&&state.sessions[s.parent]&&!state.sessions[s.parent].deleted?s.parent:i;
  return {i,main}
 }
 function effectCard(e,who){
  const same=effectGit(e)||['timeout','stopped'].includes(e.why);
  return '<section class="ask" aria-label="실행 결과 확인">'+(who?'<small class="gold">'+esc(who)+'</small>':'')+
   '<h3>'+esc(effectKinds[e.kind]||'작업')+' 실행 여부를 확인하세요</h3><p>'+esc([e.label,e.at&&new Date(e.at*1000).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})].filter(Boolean).join(' · '))+'</p>'+
   (effectWhy[e.why]?'<p>'+effectWhy[e.why]+'</p>':'')+
   '<div class="row askFoot"><small class="grow">'+(same?'확인할 때까지 같은 작업 보류':'확인할 때까지 이 연결의 작업 보류')+'</small>'+
   (e.remote||effectGit(e)?btn('effect:check:'+e.id,'다시 조회','softBtn'):'')+
   btn('effect:absent:'+e.id,'실행 안 됨','softBtn','실행 안 됨 · 같은 작업을 다시 요청할 수 있음')+btn('effect:ran:'+e.id,'실행됨','softBtn')+'</div></section>'
 }
 const nameOf=i=>state.sessions[i].parent===null?'':tag(i)+' · '+state.sessions[i].name;
 function dock(s){
  const at=state.sessions.indexOf(s),workers=workersOf(at),items=[];
  for(const {i,item} of localSessionRequests(workers))items.push({id:item.id,html:item.questions?
   '<section class="ask" aria-label="'+esc(tag(i))+'의 질문">'+questionForm(item,nameOf(i))+'</section>':approvalCard(item,null,{who:nameOf(i)})});
  for(const e of unsure){
   const p=place(e);
   if(p&&(p.i===at||workers.includes(p.i)))items.push({id:e.id,html:effectCard(e,p.i===at?'':nameOf(p.i))})
  }
  return '<div id="askDock">'+stack('main-'+s.uid,items)+'</div>'
 }
 function refresh(){
  const box=$('#askDock');
  if(!box||remoteUI.current()||!cur().provider)return;
  patchLiveContent(box,dock(cur()))
 }

 // One answer to one request. The host keeps the first valid one.
 async function answer(id,decision){
  const hit=find(id);
  if(!hit||answering.has(id))return null;
  const {s,item}=hit;
  if(liveRuns.get(s.uid)?.id!==s.run?.id)return null;
  let late='';
  answering.add(id);
  try{
   await localHost().command('answer',{run:item.delegatedFor?.owner===s.run.id?item.delegatedFor.child:s.run.id,id,decision})
  }catch(e){
   late=lateAnswer(e);
   if(!late)throw e
  }finally{answering.delete(id)}
  // The host confirms with a resolved event; the answers are gone meanwhile.
  approvalIds.delete(id);
  if(!item.status)item.status=late?item.questions?late:lateText[late]:'응답 전달 중';
  if(late)toast(lateText[late]);
  return {...hit,late}
 }
 function repaint(){
  const owner=held();
  render();settle(owner)
 }
 // Events do not redraw the page below a dialog. Do it once it is closed, so
 // that an expired request is not offered any more.
 function missed(){behind=true}
 function closed(){
  if(!behind||dialog.open)return;
  behind=false;
  if(!ui.botPage&&!remoteUI.current())render()
 }

 // Opens the place where a request is answered: the main conversation for a
 // worker's, unless the worker's own is open.
 function open(id){
  const hit=localSessionRequests(state.sessions.keys()).find(r=>r.item.id===id);
  if(!hit)return refreshRequests();
  const {i,j}=hit,s=state.sessions[i],main=s.parent!==null&&state.current!==i?state.sessions[s.parent]:null;
  if(main&&!main.deleted){openSession(s.parent);return show('main-'+main.uid,id)}
  perform('jump:'+i+':'+j);show('run-'+s.messages[j]?.runId,id)
 }

 async function load(){
  if(!desktop.enabled||desktop.child)return;
  if(loading){again=true;return}
  loading=true;
  try{
   do{
    again=false;
    // An older daemon has no such list. A failed read changes nothing.
    const d=await localHost().command('effects',{op:'list'}).catch(()=>null);
    if(Array.isArray(d?.effects)&&JSON.stringify(d.effects)!==JSON.stringify(unsure)){unsure=d.effects;changed()}
   }while(again)
  }finally{loading=false}
 }
 function changed(){
  const owner=held();
  refresh();settle(owner);
  if(dialog.open&&ui.modal==='effects')list();
  remoteUI.repaintTree()
 }
 // Only an unresolved run and one that stops being unresolved matter here.
 function effect(e){
  if(e.state!=='unknown'&&!unsure.some(x=>x.id===e.id))return;
  clearTimeout(timer);timer=setTimeout(load,100)
 }
 // What a paired computer started here, or a conversation that is gone.
 const orphans=()=>unsure.filter(e=>!place(e));
 function list(){
  modal('effects','실행 결과 확인',each(orphans(),e=>'<div data-ask="'+esc(e.id)+'" tabindex="-1">'+effectCard(e,e.target?'다른 컴퓨터의 요청':'삭제된 대화의 요청')+'</div>')||'<p class="small">확인할 실행이 없습니다.</p>')
 }
 async function settleEffect(op,id){
  if(answering.has(id))return;
  answering.add(id);
  // Looking it up runs nothing. Who cannot tell from here can look there.
  const there=op==='check'&&unsure.find(e=>e.id===id)?.remote?' 실행한 컴퓨터에서 확인하세요.':'';
  try{
   const {state:now}=await localHost().command('effects',op==='check'?{op,id}:{op:'settle',id,outcome:op});
   if(op==='check'&&now==='unknown')toast('아직 결과를 확인할 수 없습니다.'+there)
  }catch(e){
   const text=String(e?.message??e);
   if(!there||text.includes('이미 확인했거나'))throw e;
   toast((text.startsWith('remote_offline:')?'연결이 끊겨 결과를 조회하지 못했습니다.':text)+there)
  }finally{answering.delete(id);await load()}
 }
 // Conversations with an unresolved run, for '확인할 대화'.
 function waiting(){
  const rows=unsure.flatMap(e=>{const p=place(e);return p?[{...p,e}]:[]});
  return {rows,rest:orphans().length}
 }
 async function action(kind,op,owner,id){
  try{
   if(kind==='ask')return op==='show'?show(owner,id):open(op);
   return op==='list'?list():await settleEffect(op,owner)
  }catch(e){toast(String(e?.message??e))}
 }
 // The second half of a double click would land on the request that moved up.
 function guard(e){
  if(e.detail>1&&e.target.closest?.('.askFoot')){e.preventDefault();e.stopPropagation()}
 }
 return {stack,show,held,settle,remember,visible,repeated,dock,refresh,find,answer,repaint,missed,closed,load,effect,waiting,action,guard}
})();
document.addEventListener('click',asks.guard,true);
