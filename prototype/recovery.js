'use strict';
// A request that did not complete (docs/39). The host decides whether it runs
// again as a whole or goes on with what is left, and whether it may at all.
// Here is what the user sees of that and the one thing offered first. Local
// and paired conversations share the rows; only the handlers differ.
const recoverLabel={retry:'다시 시도',continue:'이어서 진행'};
const recoverClass={unsent:'요청을 전달하지 못함',refused:'요청을 전달하지 못함',login:'로그인 필요',quota:'사용 한도 도달',stopped:'중단됨',partial:'중간에 끊김'};
// Why a wait for a used-up plan (docs/39 F9) does not go on by itself.
const limitOver={used:'자동 재개 2회를 모두 사용했어요',expired:'예약이 만료됐어요',same:'해제 시각이 지났지만 아직 사용할 수 없어요',
 account:'로그인한 계정이 바뀌었어요',login:'로그인 필요',moved:'그 사이 대화가 이어졌어요',revoked:'공유 범위나 실행 권한이 바뀌었어요'};
// The clock of whoever looks at it. Rounded up, so it never names a time that
// is still too early. `today` is left out where the day goes without saying.
function limitTime(ms,today='오늘 '){
 const at=new Date(Math.ceil(ms/60000)*60000),day=new Date();
 const on=n=>new Date(day.getFullYear(),day.getMonth(),day.getDate()+n).toDateString()===at.toDateString();
 return (on(0)?today:on(1)?'내일 ':(at.getMonth()+1)+'월 '+at.getDate()+'일 ')+
  (at.getHours()<12?'오전 ':'오후 ')+(at.getHours()%12||12)+'시'+(at.getMinutes()?' '+at.getMinutes()+'분':'')
}
// Absent from an older host. A time that has passed since says nothing any more.
function limitOf(r){
 const l=r.limit;
 return l?.state==='known'&&l.reset<=Date.now()?{...l,state:'unknown'}:l
}
function limitText(l){
 if(l.state==='checking')return '한도 확인 중';
 if(['reserved','paused'].includes(l.state))return limitTime(l.reset)+' 이후 재개 예정';
 const over=limitOver[l.over],from=l.state==='known'?limitTime(l.reset,'')+' 이후 가능':'';
 if(over)return over+(from&&' · '+from);
 return from?(providerNames[l.provider]||l.provider)+' · '+from:l.state==='unknown'?'한도 해제 시각을 확인할 수 없어요':''
}
function recoverText(r,host=''){
 if(r.state==='retry'){
  if(r.next?.kind==='auto')return '연결 재시도 '+(r.auto.used+1)+'/'+r.auto.limit+' 대기';
  return ({limit:'이어서 진행',handoff:'넘기기'}[r.next?.kind]||recoverLabel[r.next?.kind]||'재시도')+' 대기'
 }
 if(r.act==='check')return '실행 결과 확인 필요'+(host?' · '+host+'에서 확인':'');
 const l=limitOf(r);
 return r.hold&&r.hold+(recoverKept(r)?' · '+limitText(l):'')||l&&limitText(l)||
  (recoverClass[r.class]||'완료되지 않음')+(r.done?' · 완료 '+r.done+'건':'')+(r.open?' · 미완료 '+r.open+'건':'')
}
const limitSteps={known:['reserve','풀리면 이어가기'],reserved:['park','예약 취소'],paused:['resume','대기열 재개'],unknown:['limit','한도 확인']};
const recoverMenuButton=(go,html,title,cls)=>btn(go,html,cls,title,'aria-haspopup="menu" aria-expanded="false"');
// What else can be done with a request that waits for its plan.
const recoverOthers=(r,go,tail='')=>[limitOf(r).state!=='open'&&{go:go+'again:'+r.id+tail,icon:'Play',label:recoverLabel[r.redo]},
 r.limit.handoff&&{go:go+'handover:'+r.id+tail,icon:'Bot',label:'다른 에이전트로 넘기기'},
 r.limit.state==='paused'&&{go:go+'park:'+r.id+tail,icon:'X',label:'예약 취소'}].filter(Boolean);
// A reservation stays while the mode has to be chosen, and starts after that.
const recoverKept=r=>r.act==='mode'&&['reserved','paused'].includes(r.limit?.state);
// `go` leads to the handler, `host` names the computer when it is another
// one: what ran there, the login and the account are its own. `tail` names
// the conversation, which need not be the one that is open.
function recoverRow(r,{go='recover:',host='',provider='',tail=''}={}){
 const at=(op,label,cls='softBtn')=>btn(go+op+':'+r.id+tail,label,cls);
 const again=cls=>at('again',recoverLabel[r.redo],cls);
 const l=r.state==='retry'||['check','mode'].includes(r.act)?null:limitOf(r);
 const first=r.state==='retry'?at('park',{limit:'예약 취소',handoff:'취소'}[r.next?.kind]||'재시도 취소'):
  r.act==='check'?host?at('look','다시 조회'):at('check','결과 확인'):
  r.act==='mode'?recoverMenuButton(go+'mode:'+r.id+tail,'실행 모드 선택','','softBtn')+(recoverKept(r)?at('park','예약 취소','flatBtn'):''):
  l?.over==='login'&&l.state==='unknown'&&!host?btn('agentLogin:'+l.provider,'로그인','softBtn')+at('limit','한도 확인','flatBtn'):
  l?l.state==='open'?again():limitSteps[l.state]?at(...limitSteps[l.state]):'':
  r.act==='login'&&!host?btn('agentLogin:'+provider,'로그인','softBtn')+again('flatBtn'):
  r.act==='limit'&&!host?btn('settings:4','한도 확인','softBtn')+again('flatBtn'):again();
 const edit=r.act==='check'||r.text==null?'':btn(go+'edit:'+r.run+tail,'고쳐서 보내기','flatBtn');
 const more=l&&recoverOthers(r,go).length?recoverMenuButton(go+'more:'+r.id+tail,ic('Ellipsis',15),'다른 방법','flatIc'):'';
 return '<div class="traceRow recoverRow" role="group" aria-label="완료되지 않은 요청"><span class="gold grow">'+esc(recoverText(r,host))+'</span><div class="row end">'+first+edit+more+'</div></div>'
}
// Reads again what the computer that ran a request knows of it. Nothing is
// sent, repeated or settled by it. `read` resolves with the current list of
// that conversation (queue action `list`) and rejects without a connection.
//  unsure   still open there, or not told: only that computer can settle it
//  known    settled meanwhile; `request` is the row as it is now
//  gone     no longer among those that did not complete
async function recoverLook(r,host,read){
 const list=await read();
 const now=Array.isArray(list?.recovery)?list.recovery.find(x=>x.id===r.id):r;
 if(now?.act==='check')return {state:'unsure',text:'아직 결과를 확인할 수 없어요. '+host+'에서 확인하세요.'};
 return now?{state:'known',request:now,text:''}:{state:'gone',text:''}
}
// An answer that comes late opens nothing over another conversation, or over a
// dialog that was opened meanwhile.
function recoverHere(){
 const spot=()=>[remoteUI.current()?.key,cur()?.uid,!!ui.botPage].join('|'),was=spot();
 return ()=>!dialog.open&&spot()===was
}
const recoverAnchor=go=>document.querySelector('[data-go="'+go+'"]');
function recoverMenu(r,go,tail=''){
 const anchor=recoverAnchor(go+'more:'+r.id+tail);
 if(anchor)skiffMenus.list(anchor,recoverOthers(r,go,tail),{name:'다른 방법',width:212,choice:true,end:true})
}
// Full access ended with the daemon. None is chosen beforehand.
function recoverModes(r,go,tail,cap,host,select){
 const anchor=recoverAnchor(go+'mode:'+r.id+tail);
 if(anchor)liveModeMenu(anchor,null,cap,{select,host,name:'이 요청의 실행 모드'})
}
// What another agent would take over. A paired device gets counts. `models`
// reads the list of an agent on this computer. `crew` are the workers of the
// main as this device lists them. Nothing changes until the button is pressed.
function recoverHandover(v,go,models,crew=[]){
 const part=(title,x)=>{
  const list=Array.isArray(x)?x:[],n=Array.isArray(x)?x.length:x||0;
  return n?'<div class="setting">'+title+' '+n+'건'+each(list.slice(0,12),t=>'<small>'+esc(t)+'</small>')+(list.length>12?'<small>외 '+(list.length-12)+'건</small>':'')+'</div>':''
 };
 const workers=[...crew,...v.workers||[]],rows=workers.slice(-12);
 modal('handover','다른 에이전트로 넘기기',(v.goal?'<div class="setting">요청<small>'+esc(v.goal.length>400?v.goal.slice(0,400)+'…':v.goal)+'</small></div>':'')+
  (rows.length?'<div class="setting">워커 '+workers.length+'명'+each(rows,w=>'<div class="row crewRow"><span class="mono">'+esc(w.tag||'')+'</span><span class="cut grow" title="'+esc(w.name)+'">'+esc(w.name)+'</span><span class="'+statusColor(w.state)+'">'+esc(w.state||'')+'</span></div>')+
   (workers.length>rows.length?'<small>외 '+(workers.length-rows.length)+'명</small>':'')+'</div>':'')+
  part('완료',v.done)+part('미완료',v.open)+part('변경 파일',v.files)+part('확인되지 않음',v.unsure)+
  '<div class="teamForm handover"><label>에이전트 <select id="handoverAgent">'+each(v.agents,a=>'<option value="'+esc(a.provider)+'">'+esc(a.name)+'</option>')+
  '</select></label><label>모델 <select id="handoverModel"></select></label>'+btn(go,'넘기기','primary act end')+'</div>');
 const agent=$('#handoverAgent'),model=$('#handoverModel');
 agent.onchange=async()=>{
  const to=v.agents.find(a=>a.provider===agent.value),option=(id,name)=>'<option value="'+esc(id)+'">'+esc(name)+'</option>';
  model.innerHTML=option(to.model||'',to.model||'기본 모델');
  const list=await models?.(to.provider).catch(()=>[]);
  // Its own model stays chosen, and what was picked meanwhile too.
  if(list?.length&&model.isConnected&&agent.value===to.provider)
   model.innerHTML=(list.some(m=>m.id===(to.model||''))?'':option(to.model||'',to.model||'기본 모델'))+each(list,m=>'<option value="'+esc(m.id)+'"'+(m.id===to.model?' selected':'')+'>'+esc(m.name||m.id)+'</option>')
 };
 agent.onchange()
}
const recoverChosen=()=>({provider:$('#handoverAgent').value,...($('#handoverModel').value?{model:$('#handoverModel').value}:{})});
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
// The same place for a request that was started elsewhere and is a new one.
const askBar=(name,go)=>'<div class="row recoverEdit"><span class="cut grow">'+esc(name)+'</span>'+btn(go,'취소','flatBtn')+'</div>';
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
 // `asked`: what to ask for once more after the user confirmed the place, or
 // with what the dialog showed.
 const busy=new Set(),asked=new Map();
 // Conversations whose rows name a time, and when the first of them is over.
 const timed=new Map();
 let wake,due=Infinity;
 let trail=requestTrail([]);
 const list=s=>hostQueue.recovery(s);
 const of=(s,run)=>list(s).find(r=>r.run===run||r.runs?.includes(run));
 // Below the last message of the attempt it is about.
 function row(s,m,j){
  const r=m.me?null:list(s).find(r=>r.run===m.runId);
  if(!r||s.messages.slice(j+1).some(x=>x.runId===m.runId))return '';
  if(r.limit?.reset)renew(s.uid,r.limit.reset,()=>hostQueue.redraw(s));
  return recoverRow(r,{provider:s.provider,tail:':'+s.uid})
 }
 // The text names a day and offers a time that is still ahead. Nothing else
 // draws the row again when either is over.
 function renew(key,reset,draw){
  const now=Date.now(),night=new Date().setHours(24,0,0,0),at=reset>now?Math.min(reset,night):night;
  timed.set(key,draw);
  if(at>=due)return;
  clearTimeout(wake);due=at;
  wake=setTimeout(()=>{
   const rows=[...timed.values()];
   timed.clear();due=Infinity;
   for(const f of rows)f()
  },Math.max(1000,at-now))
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
  const go='recover:',tail=':'+s.uid;
  if(op==='check')return check(s,r);
  if(op==='more')return recoverMenu(r,go,tail);
  if(op==='mode')return recoverModes(r,go,tail,localRoot(s)?.level||0,undefined,tier=>tell(s,r,'mode',{tier}));
  if(op==='handover')return preview(s,r);
  if(op==='handoff')return asked.has(id)&&tell(s,r,op,{...asked.get(id),...recoverChosen()});
  if(op==='moved'){const {action='again',place=null,...more}=asked.get(id)||{};return tell(s,r,action,{...more,place})}
  return tell(s,r,...(['ran','absent'].includes(op)?['checked',{outcome:op}]:[op]))
 }
 async function preview(s,r){
  const here=recoverHere();
  busy.add(r.id);
  try{
   const v=await hostQueue.recover(s,'handover',r);
   if(v.conflict)return toast('다른 곳에서 먼저 처리했어요.');
   if(!here())return;
   if(!v.agents?.length)return toast('넘길 수 있는 에이전트가 없어요.');
   asked.set(r.id,{version:r.version});
   recoverHandover(v,'recover:handoff:'+r.id+':'+s.uid,workerModels,children(state.sessions.indexOf(s)).map(i=>({tag:tag(i),name:state.sessions[i].name,state:workerState(state.sessions[i])})))
  }catch(e){toast(String(e?.message??e))}finally{busy.delete(r.id)}
 }
 async function tell(s,r,action,more={}){
  const {id}=r,here=recoverHere();
  if(busy.has(id))return;
  busy.add(id);
  try{
   const reply=await hostQueue.recover(s,action,r,more);
   if(dialog.open&&['recoverMoved','recoverCheck','handover'].includes(ui.modal))closeModal();
   if(reply.conflict)return toast('다른 곳에서 먼저 처리했어요.');
   if(reply.moved){asked.set(id,{...more,action,place:reply.place});return here()&&recoverMoved(reply,'recover:moved:'+id+':'+s.uid)}
   asked.delete(id);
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
   if(s.edit.of!==run)toast(taken(s.edit));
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
 // A request with chosen material (restore.js) takes the field the same way.
 // It is a new one, so sending it revises nothing. Another one may take its
 // place while nothing was written into it.
 const taken=e=>e.ask?'작성 중인 요청을 먼저 보내거나 취소하세요.':'수정 중인 요청을 먼저 보내거나 취소하세요.';
 function free(s){
  if(!s.edit||s.edit.ask&&s.draft===s.edit.text)return true;
  toast(taken(s.edit));focus(s);return false
 }
 function ask(s,name,text,refs){
  if(!free(s))return;
  s.edit={ask:true,name,text,prior:s.edit?.prior||{draft:s.draft,refs:s.refs}};
  s.draft=text;s.refs=refs;
  show(s)
 }
 // What the user adds goes on after text that was put there.
 const show=s=>{
  save();
  if(cur()!==s&&!pane(s)||remoteUI.current()||ui.botPage)return;
  update(true);focus(s);
  const box=document.activeElement;if(box?.tagName==='TEXTAREA')box.setSelectionRange(box.value.length,box.value.length)
 };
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
 const bar=s=>s.edit?.ask?askBar(s.edit.name,'recover:leave:0:'+s.uid):s.edit?recoverEditBar(s.edit.text,'recover:leave:0:'+s.uid,recoverMissing(s.edit,recoverShots(s.refs)),'recover:without:0:'+s.uid):'';
 return {action,row,look,hidden,stamp,count,edit,leave,submit,bar,renew,free,ask}
})();
if(typeof module!=='undefined'&&module.exports)module.exports={limitTime,recoverText,recoverRow,recoverMenu,recoverModes,recoverHandover,recoverChosen,recoverEditBar,askBar,recoverMissing,requestTrail,recoverLost,recoverUnproven,recoverSend,recoverLook,recoverHere,recovery};
