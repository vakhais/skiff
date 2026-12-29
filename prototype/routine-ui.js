'use strict';
// Keep all actionable scheduling on the bot's owning computer. A chat
// suggestion is just a draft in the same editor used by the routine list.
const routineUI=(()=>{
 const repeats={manual:'수동',once:'한 번',daily:'매일',weekdays:'평일',weekly:'매주',interval:'간격 반복'};
 const missed={once:'한 번만 실행',skip:'건너뛰기',each:'회차별 실행'};
 const overlap={queue:'한 건으로 대기',skip:'건너뛰기',parallel:'별도 실행',replace:'이전 예약 실행 중단 후 시작'};
 const grace={5:'5분',30:'30분',60:'1시간',180:'3시간',720:'12시간',1440:'24시간'};
 const plan=r=>remoteUI.scheduleStatus()?.schedules?.find(p=>p.id===r.uid);
 const label=r=>botClock.label(r,plan(r));
 const when=ms=>new Date(ms).toLocaleString('ko-KR',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
 function detail(r){
  const found=plan(r);
  if(!found||found.revision!==r.revision)return label(r);
  return [found.notice,found.waiting?'실행 대기 '+found.waiting+'건':'',found.next?'다음 실행 '+when(found.next):''].filter(Boolean).join(' · ')||label(r)
 }
 function repaint(){
  if(!ui.botPage||ui.botRoutine!=null||remoteUI.current())return;
  const page=$('.botPage>div');
  if(ui.botView==='routines'&&page)patchLiveContent(page,routinesPage(),true);
  else if(ui.botView==='chat'&&ui.botPanel!==2&&$('.botInfo'))patchLiveContent($('.botInfo'),botInspector())
 }
 function suggest(t){
  if(!liveBots.owns(t)||!t.draft?.trim()||remoteUI.botRoom()?.run)return false;
  const rows=state.routines.filter(r=>r.botId===t.botId&&botClock.sameTarget(t.projectLink,r.projectLink));
  const match=botClock.intent(t.draft,rows);
  if(!match)return false;
  const index=match.row==null?'new':state.routines.findIndex(r=>r.uid===match.row);
  ui.routineOrigin={thread:t.uid,draft:t.draft};
  ui.routineDraft={bot:t.bot,projectLink:t.projectLink,...match.edit,row:String(index)};
  Object.assign(ui,{botRoutine:index,botPanel:0,botHide:false,botDrawer:false,botDetails:true});
  update();
  $('#routineName')?.focus();
  return true
 }
 function asMessage(){
  const t=currentThread();
  if(t?.uid!==ui.routineOrigin?.thread)return;
  ui.botRoutine=ui.routineDraft=ui.routineOrigin=null;
  ui.botDetails=false;update();
  return remoteUI.sendBot(t)
 }
 function select(name,items,value,title){
  return '<select name="'+name+'" data-select="'+name+'" aria-label="'+title+'">'+each(Object.entries(items),([key,label])=>
   '<option value="'+key+'"'+(String(value)===key?' selected':'')+'>'+label+'</option>')+'</select>'
 }
 function fields(r,clock){
  const rule={...botClock.defaults(),...r.rule};
  const pick=(title,key,items,value)=>botField(title,select(key,items,value,title));
  const show=which=>which?'':' hidden';
  const enabled=rule.repeat!=='manual',interval=rule.repeat==='interval';
  const date=rule.date||botClock.day(new Date());
  return pick('반복','routineRepeat',repeats,rule.repeat)+
   '<div class="routineTiming"'+show(enabled)+'>'+
    '<div class="row routineMoment">'+
    '<div data-when="once"'+show(rule.repeat==='once')+'>'+botField('날짜','<input name="routineDate" type="date" value="'+esc(date)+'">')+'</div>'+
    '<div data-when="weekly"'+show(rule.repeat==='weekly')+'>'+pick('요일','weekday',botClock.week.map(s=>s+'요일'),rule.weekday??new Date().getDay())+'</div>'+
    '<div data-when="interval"'+show(interval)+'>'+botField('반복 간격 (분)','<input name="minutes" type="number" inputmode="numeric" min="1" max="1440" value="'+esc(rule.minutes??30)+'">')+'</div>'+
    '<div data-when="clock"'+show(!interval)+'>'+clock+'</div></div>'+
    setLine('예약 실행 <small class="cut">'+esc(remoteUI.machine())+' 시간 기준</small>',setSwitch('name="armed"',r.scheduleState!=='paused','예약 실행'),'','label')+
    '<details class="botMemory routinePolicy"><summary>놓치거나 겹친 예약</summary>'+
     pick('놓친 경우','missed',missed,rule.missed)+
     '<div data-grace'+show(rule.missed!=='skip')+'>'+pick('유효 시간','grace',grace,rule.grace)+'</div>'+
     pick('이미 실행 중인 경우','overlap',overlap,rule.overlap)+'</details>'+
    (r.uid&&plan(r)?.notice?'<p class="small gold">'+esc(detail(r))+'</p>':'')+
   '</div>'
 }
 function change(form){
  const kind=form.elements.routineRepeat.value;
  form.querySelector('.routineTiming').hidden=kind==='manual';
  for(const el of form.querySelectorAll('[data-when]'))el.hidden=el.dataset.when==='clock'?kind==='interval':el.dataset.when!==kind;
  form.querySelector('[data-grace]').hidden=form.elements.missed.value==='skip';
  const button=form.querySelector('[type=submit]');
  if(button)button.textContent=kind==='manual'?'저장':form.elements.armed.checked?'예약 저장':'일시정지'
 }
 function read(form){
  const f=form.elements,repeat=f.routineRepeat.value;
  if(repeat==='manual')return {rule:null,scheduleState:'draft'};
  return {rule:{repeat,missed:f.missed.value,grace:Number(f.grace.value),overlap:f.overlap.value,
   ...(repeat==='once'?{date:f.routineDate.value}:repeat==='weekly'?{weekday:Number(f.weekday.value)}:
     repeat==='interval'?{minutes:Number(f.minutes.value)}:{})},scheduleState:f.armed.checked?'active':'paused'}
 }
 function check(form,r,host){
  const f=form.elements,p=profiles[r.bot],c=r.rule;
  if(!r.name)return [f.routineName,'루틴 이름을 입력하세요.'];
  if(!c)return;
  if(c.repeat!=='interval'&&!r.time)return [f.time,'00:00부터 23:59 사이의 시각을 입력하세요.'];
  if(c.repeat==='interval'&&(!Number.isInteger(c.minutes)||c.minutes<1||c.minutes>1440))return [f.minutes,'1분부터 1440분 사이의 간격을 입력하세요.'];
  if(r.scheduleState==='paused')return;
  if(!host?.id||host.routineSync!==1)return [f.routineRepeat,'실행 컴퓨터의 Skiff 데몬 연결을 확인하세요.'];
  if(!p||p.host)return [form.querySelector('[data-select=routineBot]'),'이 컴퓨터에서 실행할 봇을 선택하세요.'];
  if(r.projectLink&&!p.projectLinks.some(link=>sameBotLink(link,r.projectLink)))return [form.querySelector('[data-select=routineProject]'),'연결된 프로젝트를 선택하세요.'];
  if(!r.instruction||new TextEncoder().encode(r.instruction).length>64000)return [f.instruction,'실행할 지시문을 64KB 이내로 입력하세요.'];
  if(c.repeat==='once'){
   const date=new Date(c.date+'T'+r.time+':00');
   if(!(date>Date.now())||botClock.day(date)!==c.date||date.toTimeString().slice(0,5)!==r.time)return [f.routineDate,'앞으로 실행할 날짜와 시각을 선택하세요.']
  }
 }
 function footer(r){
  const direct=!!ui.routineOrigin&&ui.routineOrigin.thread===currentThread()?.uid&&ui.botView==='chat';
  const text=r.rule?r.scheduleState==='paused'?'일시정지':'예약 저장':'저장';
  return '<div class="row botFormEnd">'+(direct?btn('routineMessage','일반 메시지로 보내기','flatBtn'):'')+
   btn('routineCancel','취소','flatBtn')+'<button type="submit" class="setPick primary">'+text+'</button></div>'
 }
 async function submit(form){
  if(form.hasAttribute('aria-busy'))return;
  const host=remoteUI.scheduleStatus(),draft=readRoutine(form);
  draft.time=skiffMenus.timeText(draft.time);
  const problem=check(form,draft,host);
  if(problem)return routineError(form,...problem);
  const prev=state.routines[Number(form.dataset.row)];
  const r={...prev,...draft,time:draft.time||prev?.time||'09:00',uid:prev?.uid||(form.dataset.pendingId??=crypto.randomUUID()),
   enabled:draft.scheduleState==='active',revision:crypto.randomUUID(),scheduleHost:host?.id};
  const index=prev?state.routines.indexOf(prev):state.routines.length;
  const origin=ui.routineOrigin;
  form.setAttribute('aria-busy','true');
  try{
   await botClock.commit(state.routines,index,r,{
    persist:async()=>{await save();await hostStore.flush()},
    publish:force=>remoteUI.flushPending(force),
    status:()=>remoteUI.localStatus().catch(()=>remoteUI.api('status'))
   });
   if(origin){
    const t=threads.find(t=>t.uid===origin.thread);
    if(t&&t.draft===origin.draft){t.draft='';await save()}
   }
   if(ui.botRoutine===(prev?index:'new')&&ui.routineOrigin===origin){
    ui.botRoutine=ui.routineDraft=ui.routineOrigin=null;update()
   }
   toast(r.name+' · '+(r.enabled?detail(r):label(r)))
  }catch(error){
   if(form.isConnected)routineError(form,form.elements.routineName,String(error?.message||error));
   else toast(String(error?.message||error))
  }finally{form.removeAttribute('aria-busy')}
 }
 return {fields,read,change,submit,footer,label,detail,suggest,asMessage,repaint}
})();
