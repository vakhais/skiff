// Opt-in native integration check. One real provider in a disposable project.
// The driver relaunches exactly the same window profile with and without its daemon.
(async()=>{
 const emit=window.__TAURI__.event.emit;
 const log=(stage,fields={})=>emit('smoke-progress',{stage,...fields});
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const check=(ok,label)=>{if(!ok)throw Error('check: '+label)};
 const until=async(f,label,ms=20000)=>{
  const end=Date.now()+ms;
  while(!f()){check(Date.now()<end,label);await sleep(100)}
 };
 const click=(go,root=document)=>{
  const b=$('[data-go="'+go+'"]',root);
  check(b&&!b.disabled,'missing or disabled '+go.split(':')[0]);b.click()
 };
 const fill=text=>{
  const box=$('#draft');check(box,'composer');
  box.value=text;box.dispatchEvent(new Event('input',{bubbles:true}));
  check(cur().draft===text,'draft input')
 };
 const token=()=>crypto.randomUUID().replaceAll('-','').slice(0,12);
 const history=s=>JSON.stringify(s.messages.map(m=>[m.runId,m.me,m.text,m.outcome]));
 const plain=text=>text.replace(/[\s`*_.,:;'"-]/g,'').toLowerCase();
 const reason=s=>{
  const text=String(failureMessage(s)?.text||'');
  return /quota|rate.limit|usage.limit|한도|429/i.test(text)?'limit':
   /sign.in|login|unauthorized|authenticat|로그인|인증/i.test(text)?'auth':
   /timeout|timed out|시간 초과/i.test(text)?'timeout':
   /model|모델/i.test(text)?'model':/resume|session|세션|이전 대화/i.test(text)?'resume':'unknown'
 };
 let step='startup';
 try{
  const phase=await sourceApi('local_projects',{action:'restartPhase'});
  const [provider,stage]=phase.split('/');
  check(providerOrder.includes(provider)&&['start','app','cold'].includes(stage),'phase');
  await until(()=>desktop.ready&&agentProviders.length===3,'provider list');
  await refreshRoots();render();
  const root=localRoots[0];
  check(localRoots.length===1&&root.name==='continuity'&&root.level===4,'isolated project');
  check(agentProviders.some(p=>p.id===provider&&p.ready),'provider unavailable');
  const key=storageKey+'.continuity.'+root.id;
  const record=JSON.parse(localStorage.getItem(key)||'null');
  check(stage==='start'?!record:!!record,'test profile');
  const data=record||{markers:[token(),token(),token()],runs:[]};
  const [alpha,beta,gamma]=data.markers;
  const create=()=>{
   const before=state.sessions.length;
   click('explorer:start:'+encodeURIComponent('local/'+root.id));
   newChat.choose('agent',provider);
   check(newChat.view().root?.id===root.id&&newChat.view().provider===provider,'project picker');
   newChat.create();
   check(state.sessions.length===before+1&&cur().provider===provider&&cur().localId===root.id,'new chat');
   check(!cur().run?.providerSessionId&&!cur().messages.length&&!$('#draft').value,'clean chat');
   return cur()
  };
  const closeView=()=>{
   const count=state.sessions.length;
   click('closeSession');
   check(projectHome()&&!$('#draft')&&!$('.tree [aria-current=true]')&&state.sessions.length===count,'closed view')
  };
  const reopen=async(previous=false)=>{
   const i=state.sessions.findIndex(s=>s.uid===data.uid);
   check(i>=0&&projectHome(),'hidden conversation');
   click('session:'+i,$(previous?'.welcomeActions':'.tree'));
   await sleep(200);
   check(cur().uid===data.uid&&!projectHome()&&$('#draft'),'reopened conversation')
  };
  const restored=()=>{
   const s=cur();
   check(s.uid===data.uid&&s.localId===root.id&&s.provider===provider,'recipient');
   check(s.run?.providerSessionId===data.thread&&s.run?.id===data.runs.at(-1)&&s.status==='완료','thread and run');
   check(!liveRuns.size&&s.draft===data.draft&&$('#draft')?.value===data.draft,'draft or unexpected run');
   check(history(s)===data.history&&s.name===data.title&&modelOf(s)===data.model,'saved transcript');
   check($('#history').textContent.includes(alpha)&&$('#history').textContent.includes(s.messages.at(-1).text.trim().replaceAll('`','')),'visible transcript')
  };
  const turn=async(label,instruction,expected,fresh=false)=>{
   step=label;const s=cur(),start=Date.now(),before=s.messages.length;
   const prompt='Use only this conversation. No tools, files, or external memory. '+instruction;
   check(!data.markers.some(value=>(fresh||expected.includes(value))&&prompt.includes(value)),'recall value repeated in prompt');
   fill(prompt);
   const send=()=>click('send',$('#app'));
   const retry=label==='reopened'&&typeof hostQueue!=='undefined'&&hostQueue.on();
   if(retry){
    const item=await refuseSubmission(s,send,until,check);
    check(item.out.request.turn.prior===data.thread&&s.messages.length===before,'refused turn kept the thread');
    await retrySubmission(s,until,check)
   }else send();
   await until(()=>s.messages.length>before,'not dispatched');
   await until(()=>!running(s)&&!s.messages.at(-1).streaming,'turn timeout',150000);
   const reply=s.messages.at(-1),sid=s.run?.providerSessionId;
   check(s.run?.phase==='completed'&&reply.outcome==='completed','turn failed '+reason(s));
   check(s.uid===cur().uid&&s.messages.length===before+2&&s.messages.at(-2).text===prompt&&
    reply.runId===s.run.id&&!data.runs.includes(s.run.id),'single new turn');
   check(sid&&(fresh?sid!==data.thread:!data.thread||sid===data.thread),'provider session continuity');
   check(!reply.activity?.some(a=>a.command||a.changes||a.tool||a.kind||a.questions),'unexpected tool or approval');
   check(plain(reply.text)===plain(expected.join(' ')),'incorrect answer');
   check(!data.markers.some(v=>!expected.includes(v)&&reply.text.includes(v)),'unexpected marker');
   if(!fresh){
    data.thread=sid;data.uid=s.uid;data.runs.push(s.run.id);
    data.history=history(s);data.title=s.name;data.model=modelOf(s)
   }
   await log(label,{provider,model:modelOf(s),elapsedMs:Date.now()-start,reply:true,retry,thread:fresh?'new':before?'same':'created',messages:s.messages.length})
  };
  const draft=()=>{data.draft='확인 전 초안 '+token();fill(data.draft)};
  if(stage==='start'){
   step='create';create();
   await turn('seed','Remember the value of ALPHA = '+alpha+' for later. Reply only ACK.',['ACK']);
   step='close-reopen';draft();closeView();await reopen();restored();
   await turn('reopened','Remember BETA = '+beta+' for later. Reply only with the earlier value of ALPHA.',[alpha]);
  }else{
   step='restore-'+stage;
   if(stage==='cold')await reopen(true);
   restored();
   if(stage==='app'){
    await turn('app-restarted','Remember GAMMA = '+gamma+' for later. Reply only with the earlier value of BETA.',[beta])
   }else{
    await turn('daemon-restarted','Reply only with the three earlier values of ALPHA, BETA and GAMMA in that order, separated by spaces.',data.markers);
    step='new-control';draft();closeView();
    const fresh=create();check(fresh.uid!==data.uid,'distinct chat');
    await turn('new-chat','Have I assigned a value to ALPHA in this conversation? Reply only with its value, or NONE if it was never assigned.',['NONE'],true);
    click('session:'+state.sessions.findIndex(s=>s.uid===data.uid),$('.tree'));
    restored()
   }
  }
  step='exit';
  if(stage!=='cold'){
   draft();localStorage.setItem(key,JSON.stringify(data));
   if(stage==='app')closeView()
  }else localStorage.removeItem(key);
  check(!liveRuns.size&&!approvalIds.size,'pending work');
  await log('close-requested',{provider,viewClosed:projectHome()});
  click('winClose',$('.appbar'))
 }catch(e){
  // Report no prompts, session identifiers, paths or raw provider output.
  const message=String(e.message||'');
  await emit('smoke-result',step+' '+(message.startsWith('check: ')?message:'unexpected '+e.name))
 }
})();
