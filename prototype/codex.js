'use strict';
// Only explicit, new conversations use the local subscription. Never forward
// project history, unrelated attachments, or demo queue entries to a provider.
const liveRuns=new Map();
const running=s=>liveRuns.has(s.uid);
// What waits in the host for its folder or a slot has none yet.
const usedSlots=()=>[...liveRuns.values()].filter(r=>!r.waits).length;
const projectBusy=id=>id&&[...liveRuns.values()].some(r=>r.root===id);
// Providers the native side knows; only ready ones start conversations.
let agentProviders=[{id:'codex',name:'Codex',model:'default',ready:true,note:null}];
// Stored sessions from the first multi-provider build all used model index 2.
const providerNames={codex:'Codex',claude:'Claude Code',antigravity:'Antigravity'};
const providerOrder=['antigravity','claude','codex'];
const providerIndex=id=>Math.max(0,providerOrder.indexOf(id));
// Lobe Icons 1.107.0, MIT. The adjacent text carries the accessible name.
function providerMark(id){
 return providerOrder.includes(id)?'<span class="providerMark mark-'+id+'" aria-hidden="true" title="'+providerNames[id]+'"></span>':''
}
// Who answered, where the conversation has changed hands.
const spoke=(s,m)=>s.handed&&providerOrder[m?.model]||s.provider;
const agentMark=(s,m)=>providerMark(spoke(s,m)||providerOrder[m?.model??s.model]);
const agentLabel=(s,m)=>s.provider?providerOf({provider:spoke(s,m)}).name:models[m?.model??s.model];
const providerOf=s=>agentProviders.find(p=>p.id===s?.provider)||{id:s?.provider,name:providerNames[s?.provider]||s?.provider||'',model:'',ready:false};
// Do not mix a paired project's choices with this computer's installation.
// Serialize scans so a slow settings refresh cannot undo a completed install.
let providerScan=Promise.resolve(),providerScanFailed=false;
const setupState=new Map(),authRequests=new Map();
const cliMissing=p=>p.need==='cli'||(!p.need&&p.note==='설치 안 됨');
function loadProviders(refresh){
 if(!desktop.enabled||desktop.child)return;
 providerScan=providerScan.then(async()=>{
  const list=await window.__TAURI__.core.invoke('agent_providers');
  if(!Array.isArray(list)||!list.length)throw Error('providers');
  const prev=agentProviders;
  agentProviders=list;providerScanFailed=false;
  for(const p of list){
   const old=prev.find(q=>q.id===p.id);
   const changed=old?.ready!==p.ready||old?.setup!==p.setup||old?.need!==p.need;
   // Login can finish in the browser after the user leaves this tab and polling stops.
   const auth=agentAuth[p.id];
   if(changed||refresh===p.id||refresh==='settings'&&(auth?.error||auth?.signedIn===false)){
    authRequests.delete(p.id);delete agentAuth[p.id];delete agentModels[p.id];
    if(!setupState.get(p.id)?.busy)setupState.delete(p.id)
   }
   if(!p.ready){quotaRequests.delete(p.id);delete agentUsage[p.id]}
   else if(!refresh||changed)requestUsage(p.id)
  }
  if(!refresh||list.some(p=>prev.find(q=>q.id===p.id)?.ready!==p.ready)){
   remoteUI.changed();
   if(!ui.settingsPage&&newChat.active())newChat.refresh()
  }
  refreshSettings(4);
  return true
 }).catch(()=>{providerScanFailed=true;refreshSettings(4);return false});
 return providerScan
}
// Sign-in state per provider, read from each CLI's own status command.
// Signing in runs the CLI's own login in its own window; Skiff never sees
// credentials.
const agentAuth={};
const authPoll=new Map();
async function checkAuth(id){
 const p=agentProviders.find(q=>q.id===id);
 if(!p||cliMissing(p)||authRequests.has(id))return;
 const request={};authRequests.set(id,request);agentAuth[id]='loading';
 let result;
 try{result=await window.__TAURI__.core.invoke('agent_auth',{provider:id})}catch(e){result={error:String(e)}}
 if(authRequests.get(id)!==request)return;
 authRequests.delete(id);agentAuth[id]=result;
 refreshSettings(4)
}
// Plan usage per provider, read only when the user asks (it refreshes the
// provider's quota on its side but starts no model turn).
const agentUsage={},usageLoading=new Set();
// Quota checks may start a full CLI. Batch automatic checks by provider,
// defer them during turns and keep explicit refresh immediate.
const quotaRequests=new Set();
let quotaTimer;
function requestUsage(id){
 quotaRequests.add(id);
 quotaTimer??=setTimeout(flushUsage,750)
}
async function flushUsage(){
 if(!liveRuns.size&&!usageLoading.size&&!state.sessions.some(teamBusy)){
  const [id]=quotaRequests;
  if(id)await checkUsage(id)
 }
 quotaTimer=quotaRequests.size?setTimeout(flushUsage,1500):null
}
async function checkUsage(id){
 quotaRequests.delete(id);
 if(usageLoading.has(id))return;
 usageLoading.add(id);refreshSettings(4);
 try{agentUsage[id]={...await window.__TAURI__.core.invoke('agent_usage',{provider:id}),at:Date.now()}}catch(e){agentUsage[id]={error:String(e),at:Date.now()}}
 usageLoading.delete(id);
 refreshSettings(4);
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
const compactUsage=globalThis.matchMedia?.('(max-width: 760px)');
compactUsage?.addEventListener('change',()=>{
 const bar=document.getElementById('usageBar');
 if(bar)bar.outerHTML=usageBar()
});
function usageBar(){
 if(!desktop.enabled||desktop.child)return '<span id="usageBar" hidden></span>';
 const current=remoteUI.current()?.provider||cur()?.provider;
 const chips=agentProviders.filter(p=>p.ready&&agentUsage[p.id]?.windows?.length&&
  (p.id===current||agentUsage[p.id].windows.some(w=>w.used>=90))).map(p=>{
  const u=agentUsage[p.id],parts=['5시간','주간'].map(k=>windowOf(u,k)).filter(Boolean);
  const shown=parts.length?parts:u.windows.slice(0,2);
  const text=shown.map(w=>Math.round(w.used)+'%'+(timeLeft(w.resetsAt)?' '+timeLeft(w.resetsAt):'')).join(' · ');
  const tip=p.name+' 사용량\n'+u.windows.map(w=>w.label+' '+Math.round(w.used)+'%'+(resetTime(w.resetsAt)?' · '+resetTime(w.resetsAt):'')).join('\n');
  return btn('settings:4','<span class="mono'+(shown.some(w=>w.used>=90)?' gold':'')+'">'+esc(p.name)+' '+esc(text)+'</span>','',tip)
 });
 if(compactUsage?.matches&&chips.length)return btn('settings:4',ic('Activity',13)+'사용량','compactUsage','에이전트 사용량','id="usageBar"');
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
// This page belongs to the local host. A paired conversation must never
// supply the project id of the local conversation underneath it.
let agentInventory;
async function discoverAgentInventory(){
 if(!desktop.enabled||desktop.child)return;
 const root=!ui.botPage&&!remoteUI.current()&&!projectHome()&&cur()?.localId?localRoot(cur()):null;
 const view=agentInventory={repo:root?.name,project:root?projectFor(cur())?.id:null};
 try{
  const data=await localHost().command('agentInventory',root?{project:root.id}:{});
  if(!Array.isArray(data.mcp)||!Array.isArray(data.skills))throw Error();
  view.data=data
 }catch{view.failed=true}
 if(agentInventory===view)refreshSettings(4)
}
function inventoryRows(view){
 if(!view)return '';
 const title=esc(remoteUI.machine())+(view.repo?' · '+esc(view.repo):'');
 if(!view.data)return setGroup(title,setLine(view.failed?'MCP와 스킬 목록을 읽지 못했어요.':'MCP와 스킬 확인 중…',''));
 const {mcp,skills,warnings=[]}=view.data;
 const label=source=>providerNames[source]||({'codex-system':'Codex 기본','claude-local':'Claude Code 로컬',shared:'Agent Skills'})[source]||source;
 const group=(id,name,items)=>items.length?setMore('inventory-'+id,name+' · '+items.length,
  each(items,item=>{
   const origin=[label(item.source),item.scope==='project'?view.repo:'',item.package,item.transport].filter(Boolean).join(' · ');
   return setLine(esc(item.name)+'<small>'+esc(origin)+'</small>',item.disabled?'<small>사용 안 함</small>':'')
  })):'';
 const issues={link:'연결된 경로 제외',size:'크기 제한 초과',parse:'설정 형식 확인',entry:'지원하지 않는 연결',name:'이름 확인',plugin:'플러그인 위치 확인',version:'플러그인 판본 확인',depth:'하위 폴더 제한',limit:'목록 제한'};
 const warning=warnings.length?setMore('inventory-warnings','확인하지 못한 항목 · '+warnings.length,
  each(warnings,([scope,source,reason])=>setLine(esc(label(source))+(scope==='project'?' · '+esc(view.repo):''),'<small>'+esc(issues[reason]||'읽기 실패')+'</small>'))):'';
 return setGroup('발견한 항목 · '+title,group('mcp','MCP 서버',mcp)+group('skills','스킬',skills)+warning||setLine('발견된 MCP 서버와 스킬이 없어요.',''))
}
const setupLabels={installCodex:'CLI 설치',installClaude:'CLI 설치',installSdk:'SDK 설치',installRuntime:'연결 준비',getNode:'Node.js 받기',getCodex:'설치 안내',getClaude:'설치 안내',getAgy:'설치 안내'};
function providerRow(p){
 const {id,name,setup,ready}=p,a=agentAuth[id],absent=cliMissing(p),job=setupState.get(id);
 if(a===undefined&&!absent)queueMicrotask(()=>checkAuth(id));
 const auth=!a||a==='loading'?'확인 중…':a.error||(!a.signedIn?'로그인 필요':'로그인됨'+(a.method?' · '+a.method:''));
 const need=absent?'CLI를 찾지 못했어요':setup==='getNode'?'Node.js와 npm 필요':p.note;
 const status=[!absent&&auth,need,job?.error||job?.hint].filter(Boolean).join(' · ');
 const ask=ready&&a?.signedIn===false&&!a.error,usage=ready&&a?.signedIn;
 const gauge=usageLoading.has(id),label=setupLabels[setup];
 const primary=job?.busy?btn('agentSetup:'+id,'설치 중…','flatBtn',name+' 설치 중','disabled aria-busy="true"'):
  !ready&&label?btn('agentSetup:'+id,label,'flatBtn',name+' '+label):
  ask?btn('agentLogin:'+id,'로그인','flatBtn',name+' 로그인'):'';
 const nameRow=providerMark(id)+'<span class="grow">'+esc(name)+'</span>';
 const info='<small aria-live="polite" class="agentStatus'+(usage?' online':ask||job?.error||a?.error?' gold':'')+'" title="'+esc(status)+'">'+esc(usage?'연결됨':status)+'</small>';
 const more=ib('agentMore:'+id,'MoreHorizontal',name+' 관리','setIcon',16);
 if(!usage)return '<div class="setLine agentLine row" data-provider="'+esc(id)+'">'+nameRow+info+primary+more+'</div>';
 const key='usage-'+id;
 return '<details class="agentDetails" data-provider="'+id+'" data-part="'+key+'"'+(settingsFolds.get(key)?' open':'')+'>'+
  '<summary class="setLine agentLine row" data-provider="'+id+'">'+nameRow+info+ic('ChevronDown',14,'caret')+'</summary>'+
  '<div class="setLine row agentLimits"><span class="grow"><small>'+esc(status)+'</small>'+usageRows(id)+'</span>'+
   ib('agentUsage:'+id,'RefreshCw',name+' 사용량 '+(gauge?'확인 중':'확인'),'setIcon'+(gauge?' busy':''),15)+more+'</div></details>'
}
// Defaults belong to the local project whose settings are being edited.
// Never apply them to an existing conversation or a paired machine's CLI.
function modelScope(){
 return agentInventory?.project&&projectCatalog().find(g=>g.id===agentInventory.project)
}
function modelDefault(project,worker=false){
 const key=worker?'worker':'main',prefs=project&&state.projectModels?.[project.id];
 if(prefs&&Object.hasOwn(prefs,key))return prefs[key];
 return worker?state.workerDefaults:state.mainDefault
}
const defaultName=(value,worker)=>value?pickedModel(value.provider,value.model,value.effort):worker?'작업에 맞게 선택':'최근 사용한 모델';
function agentSettings(){
 if(!desktop.enabled||desktop.child)return '<p class="small">데스크톱 앱에서 사용할 수 있습니다.</p>';
 const scope=modelScope();
 const choose=worker=>{
  const name=worker?'워커 모델':'메인 모델',label=defaultName(modelDefault(scope,worker),worker);
  return setLine(name,btn(worker?'team:settings':'team:main','<span class="cut">'+esc(label)+'</span>'+ic('ChevronDown',13),'setPick',name+' · '+label))
 };
 const limit=(kind,n)=>setLine((kind==='main'?'메인':'워커')+' 연결 재시도',btn('team:retry:'+kind,(n?n+'회':'사용 안 함')+ic('ChevronDown',13),'setPick'));
 const limits=hostQueue.limits();
 const retry=providerScanFailed?setLine('에이전트 목록을 불러오지 못했어요.',btn('agentRescan','다시 찾기','flatBtn')):'';
 return setGroup(esc(remoteUI.machine()),retry+each(agentProviders,providerRow))+
  setGroup(scope?esc(scope.name)+' 기본값':'이 컴퓨터의 기본값',choose(false)+choose(true))+
  setMore('retries','연결 시작 재시도',(limits?limit('main',limits.main):'')+limit('worker',workerRetries()))+inventoryRows(agentInventory)
}
// After a plan limit stops a turn: start the same work with another agent
// in the same folder. The draft is filled, not sent, so the user decides.
// Only where the host cannot hand over the request itself (recovery.js).
function handoffButtons(s,j){
 if(hostQueue.reserves())return '';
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
// Another agent goes on with the conversation. What was said so far stays with
// the one that said it.
function takeOver(s,provider,model){
 Object.assign(s,{handed:true,provider,model:providerIndex(provider)});
 if(model)s.agentModel=model;else delete s.agentModel;
 delete s.codexModel;delete s.context;delete s.effort;delete s.efforts
}
async function setupProvider(p){
 const {id,setup}=p;
 if(p.ready||!setupLabels[setup]||setupState.get(id)?.busy)return;
 const install=setup.startsWith('install');
 setupState.set(id,{busy:true});
 if(install)refreshSettings(4);
 let error;
 try{
  await window.__TAURI__.core.invoke('agent_setup',{provider:id,action:setup})
 }catch(e){error=String(e)}
 await loadProviders(id);
 const current=agentProviders.find(q=>q.id===id);
 if(!current||current.ready||!error&&current.setup!==setup)setupState.delete(id);
 else if(error||install)setupState.set(id,{error:error||'설치 상태를 다시 확인하세요.'});
 else setupState.set(id,{hint:'설치 후 ⋯에서 다시 찾기'});
 refreshSettings(4)
}
async function agentAuthAction(action,id){
 const p=agentProviders.find(q=>q.id===id);
 if(!desktop.enabled||desktop.child||!p)return;
 if(action==='agentMore')return skiffMenus.list($('[data-go="agentMore:'+id+'"]'),[
  {go:'agentAuth:'+id,label:p.ready?'상태 새로 고침':'다시 찾기',icon:'RefreshCw'},
  ...(p.ready&&(agentAuth[id]?.signedIn||agentAuth[id]?.error)?[{go:'agentLogin:'+id,label:agentAuth[id].signedIn?'다시 로그인':'로그인',icon:'LogIn'}]:[])
 ],{name:'에이전트 관리',choice:true,end:true});
 if(action==='agentAuth')return loadProviders(id);
 if(action==='agentSetup')return setupProvider(p);
 if(!p.ready)return;
 if(action==='agentUsage')return checkUsage(id);
 if(action!=='agentLogin')return;
 try{await window.__TAURI__.core.invoke('agent_login',{provider:id})}catch(e){return toast(String(e))}
 toast('로그인 창에서 계속하세요.');
 // Watch for the sign-in to finish while the tab is open, for up to 5 minutes.
 clearInterval(authPoll.get(id));let n=0;
 const stop=()=>{clearInterval(timer);if(authPoll.get(id)===timer)authPoll.delete(id)};
 const timer=setInterval(async()=>{
  if(++n>100||!settingsAt(4)||!providerOf({provider:id}).ready)return stop();
  await checkAuth(id);
  if(agentAuth[id]?.signedIn){stop();requestUsage(id)}
 },3000);
 authPoll.set(id,timer)
}
// One entry per provider for the new-conversation menu.
function agentChoices(root){
 if(!desktop.enabled||desktop.child)return '';
 return each(agentProviders,p=>{
  const sub=p.ready?root?.name:agentSetupHint(p);
  return btn(p.ready?'agentNew:'+p.id:'settings:4',providerMark(p.id)+'<div class="grow">'+esc(p.ready?'새 '+p.name+' 대화':p.name)+
   (sub?'<small>'+esc(sub)+'</small>':'')+'</div>','menuItem')
 })
}
function agentSetupHint(p){return [p.note,'설정 열기'].filter(Boolean).join(' · ')}
function agentSession(id,root=null,uid=crypto.randomUUID()){
 const p=agentProviders.find(x=>x.id===id);
 const s={...newSession(p.name+' · 새 대화',providerIndex(p.id),null,cur().p,0,'로컬 대화'),
  uid,provider:p.id,agentModel:state.startModels?.[p.id]||modelOf({provider:p.id}),awaitingTitle:true};
 if(root){s.localId=root.id;s.branch=root.name;s.name=root.name+' · 새 대화'}
 const initial=modelDefault(root?projectFor(s):null);
 if(initial?.provider===p.id)selectModel(s,initial.model,initial.effort);
 return s
}
function newAgentChat(id='codex',root=null,uid=crypto.randomUUID()){
 if(!desktop.enabled||desktop.child||!agentProviders.find(x=>x.id===id)?.ready)return;
 state.sessions.push(agentSession(id,root,uid));
 openSession(state.sessions.length-1);focusDraft()
}
// The controls under the draft, without touching what is being typed.
function refreshDock(s){
 const bar=$('#draft')?.closest('.compDock')?.querySelector('.compFoot');
 if(!bar)return;
 const template=document.createElement('template');
 template.innerHTML=liveComposer(s);
 patchLiveContent(bar,template.content.querySelector('.compFoot').innerHTML,true);
 const head=bar.closest('.compDock').querySelector('.dockContext');
 if(head)patchLiveContent(head,template.content.querySelector('.dockContext').outerHTML)
}
// Keep the target visible outside the writing area, including on worker turns.
function liveComposer(s){
 const busy=running(s)&&!teamBusy(s),asking=canAskMain(s),worker=s.parent!==null;
 const provider=providerOf(s).name;
 const target=worker?tag(state.current)+' · '+s.name:provider;
 // A correction takes the place of the original or is the next request.
 const way=!s.edit&&choosesWay(s)&&sendWay(s);
 const waiting=!asking&&(liveBlocked(s)||queueOf(s).length);
 const delivery=isArchived(s)?'보관됨 · 전송 시 복원':asking?'':way?'':waiting?'대기열에 추가':s.workerInbox?.length?'워커 결과 포함':s.run?.providerSessionId?'이전 대화 이어서':'새 대화';
 const actions=(busy?ib('stop','Square','응답 중단','cIc',15):'')+
  (!hostQueue.on()&&(asking&&running(s)||s.team?.phase==='planning')?'':liveSend('send',target,worker,way?way==='Queue':waiting,way||'','sendWays',reviewView.sending(s)));
 return liveDock({id:'draft',target,placeholder:worker?tag(state.current):provider,draft:s.draft,
  before:(s.team?.crewId&&!testDecisions.has(s.team)?'':teamBar(s))+asks.dock(s),queue:'<div id="pendingQueue">'+pendingQueue(queueOf(s))+'</div><div id="draftCopies">'+draftCopiesButton()+'</div>'+recovery.bar(s),
  attachments:reviewView.chips(s)+(s.localId?sourceBar(s):'')+(s.refs.length?'<div class="refList">'+each(s.refs,refHtml)+'</div>':''),
  bar:liveDockBar({tools:s.localId?localTools(s):sessionLocation(s),provider:s.provider,model:modelName(s),modelGo:'codexModel',actions}),
  context:{delivery,worker:worker&&workerTo(s),parent:worker&&'parent'}})
}
// Existing saves can still use codexModel.
const agentModels={};
const modelOf=s=>s.agentModel||(s.provider==='codex'&&s.codexModel)||state.agentModels?.[s.provider]||(s.provider==='codex'&&state.codexModel)||providerOf(s).model;
const modelName=s=>pickedModel(s.provider,modelOf(s),s.effort);
function codexModelAction(action,id){
 const s=cur(),anchor=$('[data-go="codexModel"]');
 if(!s?.provider||!desktop.enabled||!anchor)return;
 const project=s.parent===null&&explorerModel().forLocal(projectFor(s)?.id);
 const valid=()=>cur()===s&&!remoteUI.current()&&!ui.botPage;
 const select=(model,effort,provider)=>{
  if(!valid())return false;
  if(provider!==s.provider)return newChat.other(project,'local',s.localId,provider,model,effort);
  if(s.workerWaiting||teamBusy(s)||running(s)&&!hostQueue.on()){
   toast('진행 중인 작업이 끝나면 모델을 바꿀 수 있어요.');return false
  }
  if(modelOf(s)!==model)delete s.context;
  selectModel(s,model,effort);
  // This choice belongs to this conversation, including on restart.
  save();refreshDock(s);refreshContext(s)
 };
 if(action==='codexModelSet'&&id)return select(id,null,s.provider);
 if(action==='codexModel')return openModels(anchor,{
  provider:s.provider,model:modelOf(s),effort:s.effort,efforts:s.efforts,
  providers:project?agentProviders.filter(p=>p.ready).map(p=>p.id):[s.provider],separate:true,select,valid
 })
}
// What a turn of this conversation may touch, as it is set right now.
function turnWorkspace(s){
 if(!s.localId)return null;
 const files=pickedFiles.get(s.uid);
 if(!agentOn(s))return {session:s.uid,project:s.localId,token:files?.token,edit:modeOf(s)===1};
 const workspace={session:s.uid,project:s.localId,agent:true,toolRole:s.parent===null?'main':'worker',worktree:!!s.worktree,tier:modeOf(s),plan:planSessions.has(s.uid),startupRetries:s.parent===null?0:workerRetries()};
 if(workspace.toolRole==='worker'&&s.roleProfile?.choice)workspace.roleChoice=s.roleProfile.choice;
 if(workspace.toolRole==='worker'&&workspace.worktree&&s.needsEnvironment===true)workspace.needsEnvironment=true;
 const main=places.main(s);
 if(main)Object.assign(workspace,{shareWith:main.uid},main.uid===s.lead&&{lead:true});
 if(workspace.toolRole==='main'&&!workspace.plan){
  const group=explorerModel().forLocal(projectFor(s)?.id);
  const seen=new Set();
  workspace.peerTools=(group?.rooms||[]).filter(r=>{
   const id=JSON.stringify([r.peer,r.scope,r.target||r.repo]);
   if(!r.peer||r.parent||remoteUI.offline(r.peer)||r.blocked||r.limited||r.worktree||r.plan||!(r.browserAccess||r.directTools)||seen.has(id))return false;
   seen.add(id);return true
  }).slice(0,12).map(r=>({peer:r.peer,session:r.id,repo:r.repo,start:r.start,browserGeneration:r.browserGeneration}))
 }
 return workspace
}
function turnSources(s){
 if(s.worktree)return s.branch;
 if(!s.localId)return;
 if(agentOn(s))return '에이전트 · '+(planSessions.has(s.uid)?'계획 먼저':permissionLevels[modeOf(s)].name);
 return (modeOf(s)===1?'변경 제안':'읽기 전용')+' · '+(pickedFiles.get(s.uid)?.files||[]).join(', ')
}
async function sendCodex(s,assignment=null,planned=false,queued=null){
 if(!desktop.enabled||desktop.child)return toast('데스크톱 메인 창에서 실행해 주세요.');
 if(queued&&!queuedHead(s,queued))return;
 if(assignment===null&&canAskMain(s))return queued?undefined:submitLive(s);
 if(running(s)||s.workerWaiting||teamBusy(s))return toast('이 대화의 실행이 끝난 뒤 보내세요.');
 // The host has this one already. It waits there for its folder and a slot.
 const handed=assignment!==null&&!!s.followRun;
 if(!handed&&usedSlots()>=6)return toast('동시 실행 6개를 모두 사용 중이에요. 한 작업이 끝나면 다시 보내세요.');
 if(s.worktree&&assignment===null&&teamBusy(state.sessions[s.parent]))return toast('통합 작업이 끝나면 워커에 직접 지시할 수 있습니다.');
 if(s.worktree&&modeOf(s)<4)return toast('워크트리 대화는 기존 프로젝트의 자동 승인 또는 전체 액세스 모드를 선택하세요.');
 const refs=assignment===null?turnRefs(s,queued):[];
 if(!validTurnRefs(s,refs))return toast('첨부한 화면과 실행 레포, 수신자를 확인하세요.');
 const prompt=assignment??queued?.text??turnText(s);
 if(!prompt)return focusDraft();
 if(assignment===null&&canResumeTeam(s)&&resumeIntent(prompt)){
  if(refs.length)return toast('작업을 재개한 뒤 화면을 별도로 보내 주세요.');
  if(queued)return toast('중단된 작업 재개는 초안으로 옮겨 확인하세요.');
  try{await resumeTeam(s,prompt)}catch(e){toast(String(e))}
  return
 }
 if(new TextEncoder().encode(prompt).length>64000)return toast('메시지는 64KB까지 보낼 수 있어요.');
 const files=pickedFiles.get(s.uid),agent=agentOn(s);
 if(s.localId&&(!localRoot(s)||(!files&&!agent)))return toast("이 요청에 포함할 파일을 선택하세요.");
 if(!planned&&assignment===null&&s.parent===null&&!planSessions.has(s.uid)&&needsPlanner(s,prompt))return dispatchMain(s,prompt,queued);
 if(!handed&&agentOn(s)&&projectBusy(places.folder(s)))return toast('같은 폴더에서 다른 에이전트가 실행 중입니다.');
 const workspace=turnWorkspace(s);
 const inbox=workerContext(s);
 const request=inbox+prompt;
 if(new TextEncoder().encode(request).length>64000)return toast('워커 결과와 요청이 64KB를 넘습니다. 요청을 줄여 주세요.');
 const delivered=s.workerInbox;
 const prior=threadOf(s);
 // A worker the host may already have started after its predecessors.
 const follow=handed?s.followAfter:null;
 if(queued&&!claimQueued(s,queued))return;
 initRun(s);const before=s.run;
 const run=beginRun(s,s.provider,prior,!!prior,queued?.requestId||(follow&&s.followRun));
 liveRuns.set(s.uid,{id:run,root:agent?places.folder(s):null,...turnActivityStart(prompt)});
 nameOnFirstSend(s,prompt,[]);
 s.messages.push({text:prompt,refs,sources:turnSources(s),me:true,runId:run,time:now()});
 // The file selection and the mode stay for the next message.
 if(assignment===null&&!queued){s.draft='';s.refs=[]}
 const pending={text:'',startedAt:Date.now(),model:providerIndex(s.provider),time:now(),runId:run,streaming:true};
 s.run.hostTurn=true;s.run.requestModel=modelOf(s);s.run.requestEffort=s.effort;
 s.messages.push(pending);
 if(cur()===s&&assignment===null&&!queued){update(true);focusDraft()}else{save();if(dialog.open)asks.missed();else render()}
 save();
 return trackHostTurn(s,pending,{provider:s.provider,session:s.uid,run,prompt:request,display:prompt,prior,workspace,model:modelOf(s),effort:s.effort,follow,...imagePayload(refs)},prompt,delivered,agent,before)
}
function measuredContext(usage,model){
 const {used,limit}=usage;
 if(Number.isSafeInteger(used)&&Number.isSafeInteger(limit)&&used>=0&&limit>0)return {used,limit,model}
}
async function trackHostTurn(s,pending,args,prompt,delivered,agent,before){
 const run=s.run.id;
 let partial='',paintTimer,keepTimer,queuedAgain=false;
 try{
  const repaint=()=>{
   save();
   const here=cur()===s&&!ui.botPage&&!remoteUI.current();
   if(here&&!dialog.open)return render();
   if(here)asks.missed();
   if(besideCurrent(s)){refreshWorkerStrip();refreshInspector()}
  };
  const paintActivity=live=>{
   if(liveRuns.get(s.uid)!==live||!pending.streaming||ui.botPage||remoteUI.current())return;
   if(cur()===s)updateStream(s,pending,live.activityHint);
   else if(besideCurrent(s)&&!dialog.open)refreshWorkerStrip()
  };
  const onEvent=(e,replay)=>{
   if(liveRuns.get(s.uid)?.id!==run||s.run.id!==run)return;
   if(!args&&Number.isSafeInteger(e.elapsedMs)){pending.elapsedMs=e.elapsedMs;return}
   if(e.waits!==undefined){
    liveRuns.get(s.uid).waits=e.waits;
    // The wait is not counted as work.
    pending.startedAt=Date.now();
    return repaint()
   }
   if(e.startupRetry){
    pending.startupRetry=s.run.startupRetry=e.startupRetry;
    return repaint()
   }
   // It looked something up. The group appears with the finished answer.
   if(e.found){pending.found=true;return save()}
   if(e.progress){
    const live=liveRuns.get(s.uid);
    if(observeTool(live,e.progress,paintActivity))paintActivity(live);
    return
   }
   if(e.workspaceChanges){pending.workspaceChanges=e.workspaceChanges;return}
   if(e.fileChange)refreshFileTree(s.localId);
   if(e.thread){s.run.providerSessionId=e.thread;save()}
   if(e.limit){pending.limit=true;save();return}
   if(e.usage){
    const ctx=measuredContext(e.usage,args?.model||s.run.requestModel||modelOf(s));
    if(!ctx)return;
    s.context=s.run.context=ctx;save();
    refreshContext(s);
    return
   }
   if(e.steer)return steerEvent(s,pending,e.steer);
   if(e.browserPanel&&cur()===s&&!remoteUI.current())browserComputer.showLocal(s).catch(()=>{});
   if(e.browserStep||e.browserSnapshot){
    const ref=e.browserSnapshot;
    if(ref?.session===s.uid&&ref.repo===s.localId&&ref.browserImage&&
       !pending.refs?.some(r=>r.browserImage===ref.browserImage))(pending.refs??=[]).push(ref);
    if(e.browserStep)(pending.activity??=[]).push({browserStep:e.browserStep});
    return showActivity(s,pending)
   }
   if(e.approval||e.question)clearReadingSteps(liveRuns.get(s.uid));
   if(e.approval||e.question||e.resolved||e.command||e.fileChange||e.mcp||e.note||e.review)return agentEvent(s,pending,e,replay);
   if(!e.delta)return;
   pending.text=partial+=e.delta;pending.streamed=true;
   const live=liveRuns.get(s.uid);
   if(answerStarted(live)){
    if(cur()!==s&&!ui.botPage&&!remoteUI.current()&&!dialog.open&&besideCurrent(s))refreshWorkerStrip()
   }
   // Keep the partial answer about once a second so a quit mid-turn still has it.
   keepTimer??=setTimeout(()=>{keepTimer=null;if(pending.streaming)save()},1000);
   if(paintTimer)return;
   paintTimer=setTimeout(()=>{
    paintTimer=null;
    if(cur()!==s||liveRuns.get(s.uid)?.id!==run)return;
    updateStream(s,pending,live.activityHint)
   },80)
  };
  const {follow,...turn}=args||{};
  const result=await (!args?localHost().resume(s.uid,run,onEvent):follow?localHost().follow(follow,turn,onEvent):localHost().turn(turn,onEvent));
  if(delivered&&(!args||args.prompt!==prompt)&&s.workerInbox===delivered)delete s.workerInbox;
  if(result.workspaceChanges)pending.workspaceChanges=result.workspaceChanges;
  pending.text=result.text;pending.changes=result.changes;
  if(result.teamPlan===true){pending.teamPlan=true;pending.crewId=run}
  for(const c of pending.changes)reviewIds.add(c.id);
  applyRunEvent(s,{sessionId:s.uid,runId:run,seq:1,phase:'completed'})
 }catch(err){
  // Another device got its turn in first. The message waits behind it.
  queuedAgain=!!args&&!args.follow&&!s.batchRunning&&!partial&&String(err)===sessionBusy&&
   await requeueRefused(s,pending,before);
  if(queuedAgain)return;
  // Whether the host goes on by itself is known before this counts as failed.
  if(pending.limit)await hostQueue.read(s);
  const interrupted=String(err)==='host_interrupted';
  if(interrupted)s.run.interrupted=true;
  const stopped=interrupted||String(err)==='stopped';
  pending.text=interrupted?(partial||''):partial|| (stopped?'응답을 중단했어요.':'응답을 받지 못했어요.');
  applyRunEvent(s,{sessionId:s.uid,runId:run,seq:1,phase:stopped?'stopped':'failed',text:stopped?undefined:String(err)})
 }finally{
  clearTimeout(paintTimer);clearTimeout(keepTimer);
  clearReadingSteps(liveRuns.get(s.uid));
  if(queuedAgain)return retryReadyQueues();
  if(agent){refreshFileTree(s.localId);gitView.refresh(s.localId)}
  if(s.run.startupRetry)pending.startupRetry=s.run.startupRetry={...s.run.startupRetry,waiting:false};
  pending.outcome=s.run.phase;
  // A replay may finish long after the real turn. Don't count offline time as work.
  if(args&&!liveRuns.get(s.uid)?.waits)pending.elapsedMs=Math.max(0,Date.now()-pending.startedAt);
  delete pending.streaming;delete pending.streamed;liveRuns.delete(s.uid);places.refresh();endApprovals(pending);
  settleSteers(s,pending);
  if(s.followRun===run){delete s.followRun;delete s.followAfter;delete s.followTask}
  if(s.parent!==null)reportWorker(s,pending,prompt);
  save();
  requestUsage(s.run.source||s.provider);
  if(dialog.open)asks.missed();
  if(!remoteUI.current()&&!ui.botPage&&!dialog.open)render();
  else remoteUI.repaintTree();
  if(queueGoesOn(s)&&!s.batchRunning)afterLiveTurn(s);
  else{readyQueues.delete(s);retryReadyQueues();hostQueue.settle()}
 }
}
// The host started this worker after its predecessors (or queued it on a
// shared-checkout lock) while no window was open. Show that run instead of
// starting another; if the host never received it, mark it stopped.
async function attachFollow(t){
 const run=t.followRun;
 const ok=await attachRun(t,run,t.followTask||t.assignment,()=>t.followRun);
 if(!ok&&t.followRun===run&&t.workerWaiting){
  delete t.workerWaiting;delete t.followRun;delete t.followAfter;delete t.followTask;
  t.status='중단';save();if(dialog.open)asks.missed();else if(!ui.botPage)render()
 }
}
// Shows a run the host started (or queued) for this conversation in the window.
async function attachRun(t,run,prompt,still=()=>run){
 const {events=[],running:live=false,waiting=false}=await localHost().command('resume',{session:t.uid,run}).catch(()=>({}));
 if((!events.length&&!live&&!waiting)||still()!==run||running(t)||t.run?.id===run)return false;
 delete t.workerWaiting;
 const prior=threadOf(t);
 beginRun(t,t.provider,prior,!!prior,run);
 t.messages.push({text:prompt,sources:t.branch,me:true,runId:run,time:now()});
 const pending={text:'',startedAt:Date.now(),model:providerIndex(t.provider),time:now(),runId:run,streaming:true};
 t.run.hostTurn=true;t.run.requestModel=modelOf(t);t.run.requestEffort=t.effort;t.messages.push(pending);
 liveRuns.set(t.uid,{id:run,root:places.folder(t),...turnActivityStart(prompt)});
 t.batchRunning=true;save();render();
 try{await trackHostTurn(t,pending,null,prompt,null,true)}finally{delete t.batchRunning;save();teamPaint()}
 return true
}
function recoverCodex(){
 if(!desktop.enabled||desktop.child)return;
 for(const s of state.sessions){
  // A worker's batch run that outlived the window still owes its report.
  const batch=s.batchRunning;
  delete s.batchRunning;
  const owner=s.parentUid?state.sessions.find(p=>p.uid===s.parentUid):s;
  const observing=owner?.team?.multi&&!owner.team.multi.finished;
  const question=s.team&&s.messages.findLast(m=>m.mainChat&&m.streaming&&m.runId);
  if(question&&!running(s))streamMain(s,question);
  if(observing&&s.workerWaiting)continue;
  if(s.workerWaiting&&s.followRun){attachFollow(s);continue}
  if(s.workerWaiting){delete s.workerWaiting;s.status='중단'}
  // Stored by a version whose modes had numbers.
  if(s.team?.phase==='interrupted'&&s.team.error?.includes('4단계 이상'))cutOff(s);
  if(!observing&&s.team&&!recoverFinale(s)&&teamBusy(s))cutOff(s);
  if(!s.provider||!s.run||!['running','retrying','waiting'].includes(s.run.phase))continue;
  const m=s.messages.findLast(m=>m.streaming&&m.runId===s.run?.id);
  if(m&&s.run.hostTurn){
   const prompt=s.messages.findLast(x=>x.me&&x.runId===s.run.id)?.text||'';
   liveRuns.set(s.uid,{id:s.run.id,root:places.folder(s),...turnActivityStart(prompt)});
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
