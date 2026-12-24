'use strict';
// A request that did not complete (docs/39). The host decides whether it runs
// again as a whole or goes on with what is left, and whether it may at all.
// Here is what the user sees of that and the one thing offered first. Local
// and paired conversations share the rows; only the handlers differ.
const recoverLabel={retry:'다시 시도',continue:'이어서 진행'};
const recoverClass={unsent:'요청을 전달하지 못함',refused:'요청을 전달하지 못함',login:'로그인 필요',quota:'사용 한도 도달',stopped:'중단됨',partial:'중간에 끊김'};
function recoverText(r,host=''){
 if(r.state==='retry')return r.next?.kind==='auto'?'연결 재시도 '+(r.auto.used+1)+'/'+r.auto.limit+' 대기':(recoverLabel[r.next?.kind]||'재시도')+' 대기';
 if(r.act==='check')return '실행 결과 확인 필요'+(host?' · '+host+'에서 확인':'');
 if(r.hold)return r.hold;
 return (recoverClass[r.class]||'완료되지 않음')+(r.done?' · 완료 '+r.done+'건':'')+(r.open?' · 미완료 '+r.open+'건':'')
}
// `go` leads to the handler, `host` names the computer when it is another
// one: what ran there, the login and the account are its own. `tail` names
// the conversation, which need not be the one that is open.
function recoverRow(r,{go='recover:',host='',provider='',tail=''}={}){
 const at=(op,label,cls='softBtn')=>btn(go+op+':'+r.id+tail,label,cls);
 const again=cls=>at('again',recoverLabel[r.redo],cls);
 const first=r.state==='retry'?at('park','재시도 취소'):
  r.act==='check'?host?'':at('check','결과 확인'):
  r.act==='login'&&!host?btn('agentLogin:'+provider,'로그인','softBtn')+again('flatBtn'):
  r.act==='limit'&&!host?btn('settings:4','한도 확인','softBtn')+again('flatBtn'):again();
 const edit=r.act==='check'||r.text==null?'':btn(go+'edit:'+r.run+tail,'고쳐서 보내기','flatBtn');
 return '<div class="traceRow recoverRow" role="group" aria-label="완료되지 않은 요청"><span class="gold grow">'+esc(recoverText(r,host))+'</span>'+first+edit+'</div>'
}
// How the attempts of a request and its corrections belong together. The
// question is shown once. An attempt that never got out has nothing to show
// as soon as there is another one.
function requestTrail(list){
 const folded=new Set(),revised=new Set(),last=new Map(),asked=new Set(),at=m=>m.runId??m.run;
 for(const m of list){
  if(m.revises)revised.add(m.revises);
  if(m.me||m.prompt!=null)asked.add(at(m));
  if(!m.attempt||m.me)continue;
  last.set(m.attempt.first,at(m));
  for(const run of m.attempt.unsent||[])folded.add(run)
 }
 return {folded,revised,
  // Its first attempt may be on an earlier page. Then this one shows it.
  repeats:m=>!!m.attempt&&m.attempt.first!==at(m)&&asked.has(m.attempt.first),
  count:m=>m.attempt&&last.get(m.attempt.first)===at(m)?m.attempt.n:0,
  mark:m=>[m.revises&&'수정본',revised.has(at(m))&&'수정됨'].filter(Boolean).join(' · ')}
}
const recoverCount=n=>n>1?'<span class="turnState">시도 '+n+'</span>':'';
// Next to the time of a question. `go` is empty where it cannot be corrected.
const recoverStamp=(mark,go)=>(mark?'<span>'+mark+'</span>':'')+(go?ib(go,'Pencil','고쳐서 보내기','flatIc copy',12):'');
const recoverEditBar=(text,go,missing=0,without='')=>'<div class="row recoverEdit"><span class="cut grow" title="'+esc(text)+'">고쳐서 보내기 · '+esc(text)+'</span>'+
 (missing?'<span class="gold">원래 화면 '+missing+'개 없음</span>'+btn(without,'제외','flatBtn'):'')+btn(go,'취소','flatBtn')+'</div>';
// Pictures of the original that the draft does not have. `e.pics` is how many
// it should have: it only gets less when the user takes one out.
const recoverMissing=(e,n)=>Math.max(0,(e?.pics||0)-n);
// References (refs.js) are no pictures.
const recoverShots=refs=>(refs||[]).filter(r=>!r?.cite).length;
const recoverNoPictures=n=>'원래 화면 '+n+'개를 다시 첨부하거나 제외한 뒤 보내세요.';
// What the host answered to a correction that came too late. `next`: sent
// again, it is a request of its own. Otherwise the text is an ordinary draft.
const recoverLost=reply=>['starting','running','done'].includes(reply.request?.state)?
 {next:true,text:'원래 요청이 먼저 실행됐어요. 다시 보내면 다음 요청으로 추가돼요.'}:
 {next:false,text:'원래 요청이 다른 곳에서 바뀌었어요. 작성한 내용은 초안에 있어요.'};
// The host cannot tell what this would correct (queue/attempts.rs UNPROVEN).
const recoverUnproven=e=>String(e?.message??e).includes('원래 요청을 확인하지 못했어요');
function recoverMoved(reply,go){
 modal('recoverMoved','작업 폴더가 바뀌었어요','<p>'+esc(reply.moved.from||'확인 불가')+' → '+esc(reply.moved.to||'확인 불가')+'</p><div class="row">'+
  btn(go,'현재 상태에서 진행','primary act end')+'</div>')
}
// Hands a correction over once. `e` is what is kept of it: `of`, whether it
// `replaces` the original, and after a try its `id` and `sent` content. `io`
// reaches the host. Throws when the host refused or did not answer: then the
// draft stays, and the next try first asks what became of this one.
//  sent     the host has exactly this
//  changed  the host has what was sent before, not what is written now
//  next     the original ran first: once more makes it the next request
//  draft    the original is no longer what it was: an ordinary draft now
async function recoverSend(e,content,version,io){
 if(e.id){
  const state=await io.state(e.id);
  // Unknown so far. A copy that is still on its way is turned away by the
  // cancellation, unless it has started by then.
  if(state!=='cancelled'&&(state!=='unseen'||(await io.cancel(e.id)).conflict))return {state:e.sent===content?'sent':'changed',text:'수정본은 이미 접수됐어요. 바꾼 내용은 초안에 있어요.'};
  delete e.id;delete e.sent
 }
 if(e.replaces&&version==null){
  e.replaces=false;await io.keep();
  return {state:'next',text:recoverLost({request:{state:'running'}}).text}
 }
 e.id=io.id();e.sent=content;
 await io.keep();
 let reply;
 try{reply=await io.revise(e.id,e.of,version)}
 catch(x){
  if(!recoverUnproven(x))throw x;
  delete e.id;delete e.sent;await io.keep();
  return {state:'draft',text:'이 대화에서 원래 요청을 확인하지 못했어요. 작성한 내용은 초안에 있어요.'}
 }
 if(!reply.conflict)return {state:'sent'};
 delete e.id;delete e.sent;
 const lost=recoverLost(reply);
 if(lost.next)e.replaces=false;
 await io.keep();
 return {state:lost.next?'next':'draft',text:lost.text}
}

const recovery=(()=>{
 const busy=new Set(),places=new Map();
 let trail=requestTrail([]);
 const list=s=>hostQueue.recovery(s);
 const of=(s,run)=>list(s).find(r=>r.run===run||r.runs?.includes(run));
 // Below the last message of the attempt it is about.
 function row(s,m,j){
  const r=m.me?null:list(s).find(r=>r.run===m.runId);
  return r&&!s.messages.slice(j+1).some(x=>x.runId===m.runId)?recoverRow(r,{provider:s.provider,tail:':'+s.uid}):''
 }
 const editable=(s,m)=>!!s.provider&&!!m.me&&!!m.runId&&!m.mainChat&&hostQueue.recovers();
 // Read once for each pass over the transcript.
 function look(s){trail=requestTrail(s.provider?s.messages:[])}
 const hidden=m=>m.me?trail.repeats(m):!m.streaming&&trail.folded.has(m.runId);
 const stamp=(s,m)=>recoverStamp(trail.mark(m),editable(s,m)?'recover:edit:'+m.runId+':'+s.uid:'');
 const count=m=>recoverCount(m.me?0:trail.count(m));
 // The input of a conversation: its own pane next to the main, or the draft.
 const pane=s=>s===cur()?null:document.querySelector('[data-peer="'+state.sessions.indexOf(s)+'"]');
 const focus=s=>{const box=pane(s);if(box)box.focus({preventScroll:true});else if(s===cur())focusDraft()};
 // `uid` is the conversation the control was drawn for. Another one may be
 // open by now, or this one is a worker in a pane of its own.
 async function action(op,id,uid){
  const s=uid?state.sessions.find(t=>t.uid===uid):cur();
  if(!s)return;
  if(op==='leave')return leave(s);
  if(op==='without'){
   if(s.edit){s.edit.pics=recoverShots(s.refs);show(s)}
   return
  }
  if(op==='edit')return edit(s,id);
  const r=list(s).find(r=>r.id===id);
  if(!r||busy.has(id))return;
  if(op==='check')return check(s,r);
  const word=['ran','absent'].includes(op);
  busy.add(id);
  try{
   const reply=await hostQueue.recover(s,word?'checked':op==='moved'?'again':op,r,word?{outcome:op}:op==='moved'?{place:places.get(id)??null}:{});
   if(dialog.open&&['recoverMoved','recoverCheck'].includes(ui.modal))closeModal();
   if(reply.conflict)return toast('다른 곳에서 먼저 처리했어요.');
   if(reply.moved){places.set(id,reply.place);return recoverMoved(reply,'recover:moved:'+id+':'+s.uid)}
   if(reply.draft){
    hostQueue.spare(s,id,reply.draft);
    show(s);
    toast('대화가 이미 이어져 남은 작업을 초안에 넣었어요.')
   }
  }catch(e){toast(String(e?.message??e))}finally{busy.delete(id)}
 }
 // The user looked at what the last step did. A tool of Skiff is settled on
 // its own card, which knows more about it.
 function check(s,r){
  const steps=(r.doubts||[]).filter(d=>d.kind==='step');
  if(!steps.length)return void document.querySelector('#askDock .askItem:not([hidden])')?.focus();
  modal('recoverCheck','실행 결과 확인','<p>'+esc([...new Set(steps.map(d=>d.label))].join(' · '))+'의 결과를 받지 못했어요.</p>'+
   (r.last?'<p class="small">마지막 완료 · '+esc(r.last)+'</p>':'')+
   '<div class="row">'+btn('recover:absent:'+r.id+':'+s.uid,'실행 안 됨','softBtn end')+btn('recover:ran:'+r.id+':'+s.uid,'실행됨','softBtn')+'</div>')
 }

 // A correction has the draft field for itself. What was there before waits
 // in `prior` and comes back with it. Opening one changes nothing yet.
 function edit(s,run){
  const m=s.messages.find(m=>m.me&&m.runId===run);
  if(!m||!editable(s,m))return;
  if(s.edit){
   if(s.edit.of!==run)toast('수정 중인 요청을 먼저 보내거나 취소하세요.');
   return focus(s)
  }
  const r=of(s,run);
  if(r?.act==='check')return check(s,r);
  const text=r?.text??m.text,refs=(r?.refs||m.refs||[]).map(x=>({...x}));
  // Those another computer sent with it are not on this one.
  const pics=Math.max(recoverShots(refs),r?.shots||0,m.shots||0);
  s.edit={of:run,replaces:!!r,text,...(pics?{pics}:{}),prior:{draft:s.draft,refs:s.refs}};
  s.draft=text;s.refs=refs;
  show(s)
 }
 const show=s=>{save();if((cur()===s||pane(s))&&!remoteUI.current()&&!ui.botPage){update(true);focus(s)}};
 function leave(s){
  if(!s.edit)return;
  const {prior}=s.edit;
  delete s.edit;s.draft=prior.draft;s.refs=prior.refs;
  show(s)
 }
 // The text goes on as an ordinary draft. What it had covered is kept too:
 // attachments cannot be told apart in one field, so theirs comes first.
 function release(s){
  const {of,prior}=s.edit,text=s.draft;
  delete s.edit;
  if(prior.refs.length){s.draft=prior.draft;s.refs=prior.refs;hostQueue.spare(s,of,text)}
  else if(prior.draft)s.draftCopies={...s.draftCopies,[of]:prior.draft};
  show(s)
 }
 async function submit(s){
  const e=s.edit,draft=s.draft,text=turnText(s),refs=turnRefs(s);
  if(!text)return focus(s);
  const missing=recoverMissing(e,recoverShots(refs));
  if(missing)return toast(recoverNoPictures(missing));
  const wrong=hostQueue.problem(s,text,refs);
  if(wrong)return toast(wrong);
  if(busy.has(s.uid))return;
  busy.add(s.uid);
  try{
   const out=await recoverSend(e,JSON.stringify([text,refs]),of(s,e.of)?.version,{id:()=>crypto.randomUUID(),keep:save,
    state:id=>hostQueue.known(s,id),cancel:id=>hostQueue.withdraw(s,id),
    revise:(id,of,version)=>hostQueue.revise(s,id,of,version,{text,refs})});
   if(s.edit!==e)return;
   if(out.state==='sent'){
    // Typed while the host was answering: that is not in the request.
    if(s.draft!==draft)s.draftCopies={...s.draftCopies,[e.of]:s.draft};
    s.sent=true;leave(s)
   }else if(out.state!=='next')release(s);
   if(out.text&&out.state!=='sent')toast(out.text)
  }catch(x){toast(String(x?.message??x))}finally{busy.delete(s.uid)}
 }
 const bar=s=>s.edit?recoverEditBar(s.edit.text,'recover:leave:0:'+s.uid,recoverMissing(s.edit,recoverShots(s.refs)),'recover:without:0:'+s.uid):'';
 return {action,row,look,hidden,stamp,count,edit,leave,submit,bar}
})();
if(typeof module!=='undefined'&&module.exports)module.exports={recoverText,recoverRow,recoverEditBar,recoverMissing,requestTrail,recoverLost,recoverUnproven,recoverSend,recovery};
