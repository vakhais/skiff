'use strict';
// Only explicit, new conversations use the local subscription. Never forward
// project history, attachments, or demo queue entries to a provider.
const liveRuns=new Map();
// Only the active run owns this transient status. Never replace saved reply text.
function updateProgress(live,update){
 const {id,label}=update;
 const tools=live.tools??=new Map();
 if(label)tools.set(id,label);else tools.delete(id);
 const next=[...new Set(tools.values())].join(' · ');
 if(next===live.progress)return false;
 live.progress=next;
 return true
}
const running=s=>liveRuns.has(s.uid);
const projectBusy=id=>id&&[...liveRuns.values()].some(r=>r.root===id);
// Providers the native side knows; only ready ones start conversations.
let agentProviders=[{id:'codex',name:'Codex',model:'gpt-5.6-sol',ready:true,note:null}];
// Stored sessions from the first multi-provider build all used model index 2.
const providerNames={codex:'Codex',claude:'Claude Code',antigravity:'Antigravity'};
const providerOrder=['antigravity','claude','codex'];
const providerIndex=id=>Math.max(0,providerOrder.indexOf(id));
// Lobe Icons 1.107.0, MIT. The adjacent text carries the accessible name.
function providerMark(id){
 return providerOrder.includes(id)?'<span class="providerMark mark-'+id+'" aria-hidden="true" title="'+providerNames[id]+'"></span>':''
}
const agentMark=(s,m)=>providerMark(s.provider||providerOrder[m?.model??s.model]);
const agentLabel=(s,m)=>s.provider?providerOf(s).name:models[m?.model??s.model];
const providerOf=s=>agentProviders.find(p=>p.id===s?.provider)||{id:s?.provider,name:providerNames[s?.provider]||s?.provider||'',model:'',ready:false};
function loadProviders(){
 if(!desktop.enabled||desktop.child)return;
 window.__TAURI__.core.invoke('agent_providers').then(list=>{if(Array.isArray(list)&&list.length)agentProviders=list;
  // Usage in the status bar, one provider at a time so CLIs do not start together.
  (async()=>{for(const p of agentProviders)if(p.ready)await checkUsage(p.id)})()}).catch(()=>{})
}
// Sign-in state per provider, read from each CLI's own status command.
// Signing in runs the CLI's own login in its own window; Skiff never sees
// credentials.
const agentAuth={};
let authPoll=null;
async function checkAuth(id){
 agentAuth[id]='loading';
 try{agentAuth[id]=await window.__TAURI__.core.invoke('agent_auth',{provider:id})}catch(e){agentAuth[id]={error:String(e)}}
 if(ui.modal==='settings'&&ui.settings===4)settings(4)
}
// Plan usage per provider, read only when the user asks (it refreshes the
// provider's quota on its side but starts no model turn).
const agentUsage={},usageLoading=new Set();
async function checkUsage(id){
 if(usageLoading.has(id))return;
 usageLoading.add(id);if(ui.modal==='settings'&&ui.settings===4)settings(4);
 try{agentUsage[id]={...await window.__TAURI__.core.invoke('agent_usage',{provider:id}),at:Date.now()}}catch(e){agentUsage[id]={error:String(e),at:Date.now()}}
 usageLoading.delete(id);
 if(ui.modal==='settings'&&ui.settings===4)settings(4);
 const bar=document.getElementById('usageBar');
 if(bar)bar.outerHTML=usageBar()
}
const timeLeft=r=>{
 if(r==null||r==='')return '';
 const ms=new Date(typeof r==='number'?r*1000:r)-Date.now();
 if(!(ms>0))return '';
 const m=Math.ceil(ms/60000);
 return m<60?m+'분':m<1440?Math.floor(m/60)+'시간':Math.floor(m/1440)+'일'
};
// The busiest window of one kind (agy reports one per model group).
const windowOf=(u,kind)=>u.windows.filter(w=>w.label===kind||w.label.endsWith(' · '+kind)).sort((a,b)=>b.used-a.used)[0];
// Status-bar usage, as Orca shows it: 5-hour and weekly use with time left.
function usageBar(){
 if(!desktop.enabled||desktop.child)return '<span id="usageBar" hidden></span>';
 const chips=agentProviders.filter(p=>p.ready&&agentUsage[p.id]?.windows?.length).map(p=>{
  const u=agentUsage[p.id],parts=['5시간','주간'].map(k=>windowOf(u,k)).filter(Boolean);
  const shown=parts.length?parts:u.windows.slice(0,2);
  const text=shown.map(w=>Math.round(w.used)+'%'+(timeLeft(w.resetsAt)?' '+timeLeft(w.resetsAt):'')).join(' · ');
  const tip=p.name+' 사용량\n'+u.windows.map(w=>w.label+' '+Math.round(w.used)+'%'+(resetTime(w.resetsAt)?' · '+resetTime(w.resetsAt):'')).join('\n');
  return btn('settings:4','<span class="mono'+(shown.some(w=>w.used>=90)?' gold':'')+'">'+esc(p.name)+' '+esc(text)+'</span>','',tip)
 });
 return '<span class="row" id="usageBar" style="gap:10px">'+chips.join('')+'</span>'
}
const resetTime=r=>{
 if(r==null||r==='')return '';
 const d=new Date(typeof r==='number'?r*1000:r);
 if(isNaN(d))return '';
 const same=d.toDateString()===new Date().toDateString();
 return (same?'':(d.getMonth()+1)+'/'+d.getDate()+' ')+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')+' 초기화'
};
function usageRows(id){
 const u=agentUsage[id];
 if(!u)return '';
 if(u==='loading')return '<small>사용량 확인 중…</small>';
 const at='확인 '+new Date(u.at).toTimeString().slice(0,5);
 if(u.error)return '<small class="gold">사용량 확인 불가 · '+esc(u.error)+' · '+at+'</small>';
 if(!u.windows.length)return '<small>'+esc(u.note||'표시할 한도 없음')+' · '+at+'</small>';
 return each(u.windows,w=>'<small>'+esc(w.label)+' · '+Math.round(w.used)+'% 사용'+(resetTime(w.resetsAt)?' · '+resetTime(w.resetsAt):'')+'</small>')+'<small>'+at+'</small>'
}
function agentSettings(){
 if(!desktop.enabled||desktop.child)return '<p class="small">데스크톱 앱에서 사용할 수 있습니다.</p>';
 return '<div class="row setting"><span class="grow">기본 워커 모델<small>메인에서 자동 분배 · 요청한 모델 우선</small></span>'+btn('team:settings',esc(state.workerDefaults?state.workerDefaults.provider+' · '+state.workerDefaults.model:'메인과 동일'),'softBtn')+'</div>'+each(agentProviders,p=>{
  const a=agentAuth[p.id],absent=p.note==='설치 안 됨';
  if(a===undefined&&!absent)queueMicrotask(()=>checkAuth(p.id));
  const status=absent?p.note:!a||a==='loading'?'확인 중…':a.error?a.error:a.signedIn?'로그인됨'+(a.method?' · '+a.method:''):'로그인 필요';
  return '<div class="row setting">'+providerMark(p.id)+'<span class="grow">'+esc(p.name)+'<small>'+esc(status)+(p.note&&!absent?' · '+esc(p.note):'')+'</small>'+usageRows(p.id)+'</span>'+
   (absent?'':(p.ready&&a?.signedIn?ib('agentUsage:'+p.id,'Gauge','사용량 확인'):'')+ib('agentAuth:'+p.id,'RefreshCw','상태 새로 고침')+btn('agentLogin:'+p.id,a?.signedIn?'다시 로그인':'로그인','softBtn'))+'</div>'
 })
}
// After a plan limit stops a turn: start the same work with another agent
// in the same folder. The draft is filled, not sent, so the user decides.
function handoffButtons(s,j){
 const others=agentProviders.filter(p=>p.ready&&p.id!==s.provider);
 if(!others.length||!desktop.enabled||desktop.child)return '';
 return '<div class="row wrap">'+each(others,p=>btn('agentHandoff:'+p.id+':'+j,providerMark(p.id)+esc(p.name)+'로 이어서','bevelBtn'))+'</div>'
}
function handoff(s,id,j){
 const m=s.messages[+j],ask=s.messages.slice(0,+j).findLast(x=>x.me);
 if(!m?.limit||!ask||!agentProviders.some(p=>p.ready&&p.id===id))return;
 const from=providerOf(s).name,done=m.text&&m.text!=='응답을 받지 못했어요.'?m.text.slice(0,4000):'';
 const steps=(m.approvals||[]).filter(a=>a.kind==='command'||a.kind==='fileChange').length;
 newAgentChat(id,localRoot(s));
 const t=cur();
 t.draft=from+'가 사용 한도로 멈춘 작업을 이어서 해 주세요.\n\n요청: '+ask.text+(done?'\n\n지금까지의 응답: '+done:'')+(s.localId?'\n\n프로젝트 폴더의 현재 파일 상태를 먼저 확인하세요.':'');
 save();render();focusDraft()
}
async function agentAuthAction(action,id){
 if(!desktop.enabled||desktop.child||!agentProviders.some(p=>p.id===id))return;
 if(action==='agentAuth')return checkAuth(id);
 if(action==='agentUsage')return checkUsage(id);
 try{await window.__TAURI__.core.invoke('agent_login',{provider:id})}catch(e){return toast(String(e))}
 toast('로그인 창에서 계속하세요.');
 // Watch for the sign-in to finish while the tab is open, for up to 5 minutes.
 clearInterval(authPoll);let n=0;
 authPoll=setInterval(async()=>{
  if(++n>100||ui.modal!=='settings'||ui.settings!==4){clearInterval(authPoll);return}
  await checkAuth(id);
  if(agentAuth[id]?.signedIn)clearInterval(authPoll)
 },3000)
}
// One entry per provider for the new-conversation menu.
function agentChoices(root){
 if(!desktop.enabled||desktop.child)return '';
 return each(agentProviders,p=>{
  const sub=p.ready?root?.name:p.note;
  return btn('agentNew:'+p.id,providerMark(p.id)+'<div class="grow">'+esc(p.ready?'새 '+p.name+' 대화':p.name)+
   (sub?'<small>'+esc(sub)+'</small>':'')+'</div>','menuItem','',p.ready?'':'disabled')
 })
}
function newAgentChat(id='codex',root=null){
 const p=agentProviders.find(x=>x.id===id);
 if(!desktop.enabled||desktop.child||!p?.ready)return;
 const s={...newSession(p.name+' · 새 대화',providerIndex(p.id),null,cur().p,0,'로컬 대화'),
  uid:crypto.randomUUID(),provider:p.id,awaitingTitle:true};
 if(root){s.localId=root.id;s.branch=root.name;s.name=root.name+' · 새 대화'}
 state.sessions.push(s);
 openSession(state.sessions.length-1);focusDraft()
}
// One input box: what is sent on top, controls below, as other ADEs do.
function liveComposer(s){
 const busy=running(s)&&!teamBusy(s),asking=canAskMain(s);
 return `<div class="composer">${teamBar(s)}<div class="entry compDock">
 <div class="compHead">${agentMark(s)}<b>${esc(providerOf(s).name)} · ${s.localId?esc(s.branch):'구독'}</b>
 <span id="delivery">${asking?(running(s)?'메인 답변 중':'메인에게 질문 · 작업 변경 없음'):busy?'응답 중':s.workerInbox?.length?'워커 결과 포함':s.run?.providerSessionId?'이전 대화 이어서':'새 대화'}</span></div>
 ${s.localId?sourceBar(s):''}
 <textarea id="draft" rows="2" aria-label="${esc(providerOf(s).name)} 메시지" placeholder="${esc(providerOf(s).name)}에 보낼 메시지…">${esc(s.draft)}</textarea>
 <div class="row inputBar compFoot">${s.localId?localTools(s):''}<span class="grow"></span>
 ${s.parent===null?'':btn('parent','메인 대화 ↗','cPill')}
 ${contextGauge(s,null,'컨텍스트 사용량 미확인 · 첫 응답 뒤 표시됩니다')}
 ${btn('codexModel','<span>'+esc(modelName(s))+'</span>'+ic('ChevronDown',12),'cPill','모델 · '+modelName(s),'aria-haspopup="listbox" aria-expanded="'+(ui.popup==='model')+'"')}
 ${busy?ib('stop','Square','응답 중단','sendIcon'):(teamBusy(s)&&(!asking||running(s)))||s.workerWaiting?'':btn('send',ic('ArrowUp',15),'sendIcon','보내기 · Enter')}</div></div></div>`
}
// Models come from each provider once per app run. Older saves kept the
// Codex choice in codexModel.
const agentModels={};
const modelOf=s=>s.agentModel||(s.provider==='codex'&&s.codexModel)||state.agentModels?.[s.provider]||(s.provider==='codex'&&state.codexModel)||providerOf(s).model;
const modelName=s=>(Array.isArray(agentModels[s.provider])&&agentModels[s.provider].find(m=>m.id===modelOf(s))?.name)||modelOf(s);
function modelMenu(s,anchor){
 const pop=$('#pop'),now=modelOf(s),codexModels=agentModels[s.provider];
 ui.popup='model';
 let body;
 if(!Array.isArray(codexModels))body='<p class="small">'+(codexModels?.error?esc(codexModels.error):'모델 목록을 불러오는 중…')+'</p>';
 else{
  const list=codexModels.some(m=>m.id===now)?codexModels:[{id:now,name:now,description:'현재 대화의 모델'},...codexModels];
  ui.hover=Math.max(0,list.findIndex(m=>m.id===now));
  body='<div class="choices" role="listbox" aria-label="모델">'+each(list,m=>menuItem('codexModelSet:'+m.id,'Bot',m.name,m.description+(m.default?' · '+providerOf(s).name+' 기본':''),m.id===now))+'</div>'
 }
 pop.innerHTML=body;
 const r=anchor.getBoundingClientRect(),w=Math.min(340,innerWidth-16);
 pop.style.cssText='display:block;left:'+Math.max(8,Math.min(r.right-w,innerWidth-w-8))+'px;bottom:'+(innerHeight-r.top+6)+'px;width:'+w+'px;max-height:'+(r.top-14)+'px';
 if(codexModels===undefined){
  const id=s.provider;
  agentModels[id]='loading';
  window.__TAURI__.core.invoke('agent_models',{provider:id}).then(list=>{agentModels[id]=list},err=>{agentModels[id]={error:String(err)}}).finally(()=>{
   const a=document.querySelector('[data-go="codexModel"]');
   if(ui.popup==='model'&&a&&cur()?.provider===id)modelMenu(cur(),a);else if(cur()?.provider===id)render()
  })
 }
}
function codexModelAction(action,id){
 const s=cur();
 if(!s?.provider||!desktop.enabled)return;
 if(action==='codexModel'){
  if(ui.popup==='model')return closePop();
  const a=document.querySelector('[data-go="codexModel"]');
  return a&&modelMenu(s,a)
 }
 if(action==='codexModelSet'&&id){
  if(running(s)||s.workerWaiting||teamBusy(s))return toast('응답이 끝난 뒤 모델을 바꾸세요.');
  s.agentModel=id;delete s.codexModel;(state.agentModels||={})[s.provider]=id;save();update();return focusDraft()
 }
}
async function sendCodex(s,assignment=null,planned=false){
 if(!desktop.enabled||desktop.child)return toast('데스크톱 메인 창에서 실행해 주세요.');
 if(assignment===null&&canAskMain(s))return askMain(s);
 if(running(s)||s.workerWaiting||teamBusy(s))return toast('이 대화의 실행이 끝난 뒤 보내세요.');
 if(liveRuns.size>=6)return toast('동시 실행은 최대 6개입니다.');
 if(s.worktree&&assignment===null&&teamBusy(state.sessions[s.parent]))return toast('통합 작업이 끝나면 워커에 직접 지시할 수 있습니다.');
 if(s.worktree&&modeOf(s)<4)return toast('워크트리 대화는 기존 프로젝트의 자동 승인 또는 전체 액세스 모드를 선택하세요.');
 if(s.refs.length)return toast('텍스트만 전송할 수 있어요. 첨부를 제거하세요.');
 const prompt=assignment??s.draft.trim();
 if(!prompt)return focusDraft();
 if(assignment===null&&canResumeTeam(s)&&resumeIntent(prompt)){
  try{await resumeTeam(s,prompt)}catch(e){toast(String(e))}
  return
 }
 if(new TextEncoder().encode(prompt).length>64000)return toast('메시지는 64KB까지 보낼 수 있어요.');
 const files=pickedFiles.get(s.uid),agent=agentOn(s);
 if(s.localId&&(!localRoot(s)||(!files&&!agent)))return toast("이 요청에 포함할 파일을 선택하세요.");
 if(!planned&&assignment===null&&s.parent===null&&!planSessions.has(s.uid)&&(delegationIntent(prompt)||routingRoots(s).length>1))return dispatchMain(s,prompt);
 if(agentOn(s)&&projectBusy(s.worktree?s.uid:s.localId))return toast('같은 폴더에서 다른 에이전트가 실행 중입니다.');
 const workspace=!s.localId?null:agent?{session:s.uid,project:s.localId,agent:true,worktree:!!s.worktree,tier:modeOf(s),plan:planSessions.has(s.uid)}:
  {session:s.uid,project:s.localId,token:files.token,edit:modeOf(s)===1};
 const inbox=workerContext(s);
 const request=inbox+prompt;
 if(new TextEncoder().encode(request).length>64000)return toast('워커 결과와 요청이 64KB를 넘습니다. 요청을 줄여 주세요.');
 const delivered=s.workerInbox;
 const prior=s.run?.providerSessionId||null;
 // A worker the host may already have started after its predecessors.
 const follow=assignment!==null&&s.followRun?s.followAfter:null;
 const run=beginRun(s,s.provider,prior,!!prior,follow&&s.followRun);
 liveRuns.set(s.uid,{id:run,root:agent?(s.worktree?s.uid:s.localId):null});
 nameOnFirstSend(s,prompt,[]);
 s.messages.push({text:prompt,sources:s.worktree?s.branch:!workspace?undefined:agent?(workspace.plan?"에이전트 · 계획 먼저":"에이전트 · "+permissionLevels[workspace.tier].name):(workspace.edit?"변경 제안":"읽기 전용")+" · "+files.files.join(", "),me:true,runId:run,time:now()});
 // The file selection and the mode stay for the next message.
 if(assignment===null)s.draft='';
 const pending={text:'',startedAt:Date.now(),model:providerIndex(s.provider),time:now(),runId:run,streaming:true};
 s.run.hostTurn=true;
 s.messages.push(pending);
 if(cur()===s&&assignment===null){update(true);focusDraft()}else{save();if(!dialog.open)render()}
 save();
 return trackHostTurn(s,pending,{provider:s.provider,session:s.uid,run,prompt:request,prior,workspace,model:modelOf(s),follow},prompt,delivered,agent)
}
async function trackHostTurn(s,pending,args,prompt,delivered,agent){
 const run=s.run.id;
 let partial='',paintTimer,keepTimer;
 try{
  const onEvent=e=>{
   if(liveRuns.get(s.uid)?.id!==run||s.run.id!==run)return;
   if(e.progress){
    const live=liveRuns.get(s.uid);
    if(!pending.streamed&&updateProgress(live,e.progress)&&cur()===s&&!ui.botPage){
     const line=$('#history [data-stream]');
     if(line)line.outerHTML=renderReply(pending,live.progress)
    }
    return
   }
   if(e.workspaceChanges){pending.workspaceChanges=e.workspaceChanges;return}
   if(e.fileChange)refreshFileTree(s.localId);
   if(e.thread){s.run.providerSessionId=e.thread;save()}
   if(e.limit){pending.limit=true;save();return}
   if(e.usage){
    s.context={used:e.usage.used,limit:e.usage.limit};save();
    const g=cur()===s&&document.querySelector('.compFoot .ctxPill');
    if(g)g.outerHTML=contextGauge(s,null);
    return
   }
   if(e.approval||e.question||e.resolved||e.command||e.fileChange||e.mcp||e.note||e.review)return agentEvent(s,pending,e);
   if(!e.delta)return;
   pending.text=partial+=e.delta;pending.streamed=true;
   // Keep the partial answer about once a second so a quit mid-turn still has it.
   keepTimer??=setTimeout(()=>{keepTimer=null;if(pending.streaming)save()},1000);
   if(paintTimer)return;
   paintTimer=setTimeout(()=>{
    paintTimer=null;
    if(cur()!==s||liveRuns.get(s.uid)?.id!==run)return;
    const line=document.querySelector('#history [data-stream]');
    if(!line)return;
    const h=$('#history'),end=h.scrollHeight-h.scrollTop-h.clientHeight<8;
    line.outerHTML=renderReply(pending);
    if(end)h.scrollTop=h.scrollHeight
   },80)
  };
  const {follow,...turn}=args||{};
  const result=await (!args?localHost().resume(s.uid,run,onEvent):follow?localHost().follow(follow,turn,onEvent):localHost().turn(turn,onEvent));
  if(args&&args.prompt!==prompt&&s.workerInbox===delivered)delete s.workerInbox;
  if(result.workspaceChanges)pending.workspaceChanges=result.workspaceChanges;
  pending.text=result.text;pending.changes=result.changes;
  for(const c of pending.changes)reviewIds.add(c.id);
  applyRunEvent(s,{sessionId:s.uid,runId:run,seq:1,phase:'completed'})
 }catch(err){
  const interrupted=String(err)==='host_interrupted';
  if(interrupted)s.run.interrupted=true;
  const stopped=interrupted||String(err)==='stopped';
  pending.text=interrupted?(partial||''):partial|| (stopped?'응답을 중단했어요.':'응답을 받지 못했어요.');
  applyRunEvent(s,{sessionId:s.uid,runId:run,seq:1,phase:stopped?'stopped':'failed',text:stopped?undefined:String(err)})
 }finally{
  clearTimeout(paintTimer);
  if(agent)refreshFileTree(s.localId);
  pending.outcome=s.run.phase;
  // A replay may finish long after the real turn. Don't count offline time as work.
  if(args)pending.elapsedMs=Math.max(0,Date.now()-pending.startedAt);
  delete pending.streaming;delete pending.streamed;liveRuns.delete(s.uid);endApprovals(pending);
  if(s.followRun===run){delete s.followRun;delete s.followAfter;delete s.followTask}
  if(s.parent!==null)reportWorker(s,pending,prompt);
  save();
  checkUsage(s.provider);
  if(!ui.botPage&&!dialog.open)render()
 }
}
// The host started this worker after its predecessors while no window was
// open (or is about to). Show that run instead of starting another.
function attachFollow(t){
 return attachRun(t,t.followRun,t.followTask||t.assignment,()=>t.followRun)
}
// Shows a run the host started for this conversation in the window.
async function attachRun(t,run,prompt,still=()=>run){
 const {events=[]}=await localHost().command('resume',{session:t.uid,run}).catch(()=>({}));
 if(!events.length||still()!==run||running(t)||t.run?.id===run)return;
 const prior=t.run?.providerSessionId||null;
 beginRun(t,t.provider,prior,!!prior,run);
 t.messages.push({text:prompt,sources:t.branch,me:true,runId:run,time:now()});
 const pending={text:'',startedAt:Date.now(),model:providerIndex(t.provider),time:now(),runId:run,streaming:true};
 t.run.hostTurn=true;t.messages.push(pending);
 liveRuns.set(t.uid,{id:run,root:t.worktree?t.uid:t.localId});
 t.batchRunning=true;save();render();
 try{await trackHostTurn(t,pending,null,prompt,null,true)}finally{delete t.batchRunning;save();teamPaint()}
}
function recoverCodex(){
 if(!desktop.enabled||desktop.child)return;
 for(const s of state.sessions){
  // A worker's batch run that outlived the window still owes its report.
  const batch=s.batchRunning;
  delete s.batchRunning;
  if(s.workerWaiting&&s.followRun)attachFollow(s);
  if(s.workerWaiting){delete s.workerWaiting;s.status='중단'}
  if(teamBusy(s)){s.team.phase='interrupted';s.team.error=canResumeTeam(s)?'워커 작업이 중단됐습니다. 메인에서 4단계 이상을 선택하고 “이어서 진행해줘”라고 보내세요.':'앱 종료로 분배가 중단됐습니다. 자동으로 다시 실행하지 않습니다.'}
  if(!s.provider||!s.run||!['running','retrying','waiting'].includes(s.run.phase))continue;
  const m=s.messages.findLast(m=>m.streaming&&m.runId===s.run?.id);
  if(m&&s.run.hostTurn){
   const prompt=s.messages.findLast(x=>x.me&&x.runId===s.run.id)?.text||'';
   liveRuns.set(s.uid,{id:s.run.id,root:s.worktree?s.uid:s.localId});
   m.activity=[];m.text='';delete m.streamed;
   if(batch)s.batchRunning=true;
   trackHostTurn(s,m,null,prompt,null,!!s.localId).finally(()=>{if(batch){delete s.batchRunning;save()}});
   continue
  }
  // Approvals left open when the app quit were never answered and nothing ran.
  if(m?.streaming){
   delete m.streaming;
   m.text=m.streamed&&m.text?m.text+'\n\n*앱이 종료돼 응답이 여기서 끊겼어요.*':'이전 연결이 종료됐어요. 메시지를 보내 대화를 이어가세요.';
   delete m.streamed;endApprovals(m)
  }
  applyRunEvent(s,{sessionId:s.uid,runId:s.run.id,seq:s.run.seq+1,phase:'stopped'})
 }
}
