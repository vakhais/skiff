'use strict';
// Native selection tokens and unapproved diffs live only for this app instance.
let localRoots=[];
const pickedFiles=new Map(),reviewIds=new Set(),planSessions=new Set(),approvalIds=new Set(),questionDrafts=new Map();
// Numeric IDs remain the native wire format. Only agent modes belong in the composer.
const executionModes=[2,4,5],sessionModes=new Map();
const capChoices=cap=>cap===3?[0,1,2,3,4,5]:[0,1,...executionModes];
const defaultMode=cap=>cap>=4?4:cap>=2?2:cap;
function modeOf(s){
 const cap=localRoot(s)?.level||0,n=sessionModes.get(s.uid)??([0,1,2].includes(s.restrictedMode)?s.restrictedMode:null);
 return n==null||n>cap?defaultMode(cap):n
}
function setMode(s,n){
 sessionModes.set(s.uid,n);
 // Persist only restrictive choices. Full access always requires a fresh selection.
 if(n<=2)s.restrictedMode=n;else delete s.restrictedMode
}
const agentOn=s=>!!s.localId&&modeOf(s)>=2;
const sourceApi=(name,args)=>window.__TAURI__.core.invoke(name,args);
const localRoot=s=>localRoots.find(r=>r.id===s.localId);
async function refreshRoots(){
 if(!desktop.enabled||desktop.child)return;
 localRoots=await sourceApi('local_projects',{action:'list',id:null});
 liveBrowser.checkRoots(localRoots);
 remoteUI.changed()
}
const nativeProjects=()=>desktop.enabled&&!desktop.child;
function projectCatalog(){
 const assigned=new Set(),groups=[];
 for(const g of state.repoGroups||[]){
  const roots=g.ids.map(id=>localRoots.find(r=>r.id===id)).filter(r=>r&&!assigned.has(r.id)&&assigned.add(r.id));
  if(roots.length)groups.push({...g,roots})
 }
 for(const r of localRoots)if(!assigned.has(r.id))groups.push({id:r.id,name:r.name,ids:[r.id],roots:[r]});
 for(const g of groups)g.registeredAt??=remoteUI.registeredAt(g.id);
 return groups
}
// A provider thread keeps its original working directory. Child sessions
// follow the project of the parent even when they execute in a different repo.
function projectFor(s){
 if(!s?.localId)return;
 const main=s.parentUid?state.sessions.find(x=>x.uid===s.parentUid)||s:s;
 return projectCatalog().find(g=>g.roots.some(r=>r.id===main.localId))
}
const workspaceLabel=s=>s.provider?(s.localId?projectLabel(s):agentLabel(s)):projects[s.p];
const projectLabel=s=>{
 const local=projectFor(s);
 return (local&&explorerModel().forLocal(local.id)?.name)||local?.name||state.repoGroups?.find(g=>g.ids.includes(s.localId))?.name||localRoot(s)?.name||(s.localId?s.branch:projects[s.p])
};
let projectEdit=null;
// Preview metadata from a native picker. No path or permission is accepted
// from the renderer, and the existing registration is untouched until Save.
function loadProjectManifest(edit,preview){
 if(projectEdit!==edit||!preview||ui.modal!=='projectEditor')return;
 if(edit.ids.length||edit.editing)throw Error('빈 프로젝트에서 구성을 불러오세요.');
 const repos=preview.repos;
 if(repos.some(r=>state.repoGroups?.some(g=>g.ids.includes(r.id)&&g.ids.length>1)))
  throw Error('다른 프로젝트에 연결된 레포가 포함돼 있어요.');
 edit.preview=preview;
 edit.name||=preview.name;
 edit.testCommand||=preview.testCommand;
 edit.ids=repos.map(r=>r.id);
 edit.roles=Object.fromEntries(repos.map(r=>[r.id,r.role]));
 projectEditor()
}
function projectEditor(){
 const g=projectEdit;
 const choices=g.preview?[]:localRoots.filter(r=>!g.ids.includes(r.id)&&!(state.repoGroups||[]).some(x=>x.id!==g.id&&x.ids.length>1&&x.ids.includes(r.id)));
 const repository=(r,i)=>{
  const id=esc(r.id),name=esc(r.name),cap=g.caps[r.id]??r.level;
  if(g.preview)return '<section class="repoEntry"><div class="row wrap">'+ic('Folder',14)+'<b>'+name+'</b>'+
   (i?'':'<span class="accent">기본 레포</span>')+'<span class="end">'+esc(permissionLevels[cap].name)+'</span></div>'+
   '<div class="mono fg3 repoPath">'+esc(r.path)+'</div><label>역할<input data-role="'+id+'" maxlength="120" value="'+esc(g.roles[r.id]||'')+'"></label></section>';
  return '<section class="repoEntry"><div class="row wrap">'+ic('Folder',14)+'<b class="cut">'+name+'</b>'+
   (i===0?'<span class="accent">기본 레포</span>':btn('localLead:'+id,'기본으로','flatBtn'))+
   '<span class="end"></span>'+btn('localDetach:'+id,'분리','flatBtn','폴더와 대화를 유지하고 단일 프로젝트로 분리')+
   ib('localRemove:'+id,'Trash2',remoteUI.machine()+'에서 폴더 등록 해제','flatIc')+'</div>'+
   '<div class="mono fg3 repoPath">'+esc(r.path)+'</div>'+
   '<div class="repoFields"><label>역할<input data-role="'+id+'" placeholder="예: 결제 API와 인증" maxlength="120" value="'+esc(g.roles[r.id]||'')+'"></label>'+
   '<label>권한 상한<select data-cap="'+id+'">'+each(capChoices(cap),n=>'<option value="'+n+'"'+(n===cap?' selected':'')+'>'+esc(permissionLevels[n].name)+'</option>')+'</select></label>'+
   btn('localCap:'+id,'권한 적용','softBtn','이 레포에만 즉시 적용',cap===r.level?'disabled':'')+'</div>'+
   '<small class="fg3" data-cap-note>'+esc(permissionLevels[cap].note)+'</small></section>'
 };
 modal('projectEditor',g.editing?'프로젝트 설정':'프로젝트 추가','<div class="repoEditor">'+
  '<label>프로젝트 이름<input id="projectTitle" maxlength="80" placeholder="프로젝트 이름 입력" value="'+esc(g.name)+'"></label>'+
  '<div class="row wrap"><b>레포지토리 <span class="fg3">'+g.ids.length+'</span></b>'+
  (g.preview?btn('localCreate','다시 선택','flatBtn end'):
   (!g.ids.length&&!g.editing?btn('localManifest','구성 불러오기','flatBtn','skiff.project.json 선택'):'')+
   btn('localAdd',ic('Plus',13)+' 레포 폴더 선택','softBtn end','여러 폴더 선택 가능'))+'</div>'+
  (g.ids.length?'<div>'+each(g.ids,(id,i)=>repository((g.preview?.repos||localRoots).find(r=>r.id===id),i))+'</div>':'<div class="fg3">폴더를 여러 개 선택하거나 기존 레포를 추가하세요.</div>')+
  (choices.length?'<div><b>기존 레포 연결</b>'+each(choices,r=>'<div class="row setting">'+ic('Folder',13)+'<span class="grow cut" title="'+esc(r.path)+'">'+esc(r.name)+'<small class="cut">'+esc(r.path)+'</small></span>'+btn('localAttach:'+r.id,'추가','softBtn')+'</div>')+'</div>':'')+
  '<details class="group" '+(g.integration||g.testCommand?'open':'')+'><summary>'+ic('ChevronRight',13,'caret')+'통합 테스트 설정</summary><label>기본 레포에서 실행할 명령<input id="projectCommand" maxlength="1200" placeholder="node scripts/integration.js" value="'+esc(g.testCommand)+'"></label><small class="fg3">멀티 레포 자동 병합에 필요합니다. PATH의 실행 파일을 직접 실행합니다. 인수에 공백이 있으면 JSON 배열을 사용하세요. SKIFF_REPOS에 레포별 경로가 전달됩니다. 첫 실행 시 로컬 실행 권한을 확인합니다.</small>'+
  (g.integration?'<p class="small">이전 지침 (자동 실행 안 함)</p><div class="repoPath">'+esc(g.integration)+'</div>':'')+'</details>'+
  (g.preview?'<small class="fg3">저장할 때 위 폴더를 등록합니다. 새 레포는 자동 승인으로 시작합니다. 기존 권한은 유지하며 통합 명령은 첫 실행 전에 별도로 확인합니다.</small>':
  '<small class="fg3">새 레포는 자동 승인으로 시작하며 파일 변경과 명령이 별도 확인 없이 실행될 수 있습니다. 폴더 등록과 권한 적용은 즉시 저장됩니다. 프로젝트 저장 시 연결한 레포의 기존 대화도 함께 표시됩니다.</small>')+
  '<div class="row repoFooter">'+btn('close','닫기','flatBtn')+btn('localSave',g.editing?'변경 저장':'저장 후 새 대화','primary act end')+'</div></div>',true);
 for(const el of dialog.querySelectorAll('[data-cap]'))el.onchange=()=>{
  const root=localRoots.find(r=>r.id===el.dataset.cap),entry=el.closest('.repoEntry');
  g.caps[root.id]=Number(el.value);
  entry.querySelector('[data-cap-note]').textContent=permissionLevels[el.value].note;
  entry.querySelector('[data-go^="localCap:"]').disabled=root.level===Number(el.value)
 }
}
// Local registration, remote target and logical project IDs are deliberately
// distinct. Resolve the machine *before* showing its repositories/providers.
function projectStart(g){
 const project=explorerModel().forLocal(g.id);
 if(project)startProjectSession(project,'local')
}
const ownerStorage='skiff.explorer.owners.'+storageKey;
let knownOwners={};
try{
 const saved=JSON.parse(localStorage.getItem(ownerStorage));
 if(saved&&typeof saved==='object'&&!Array.isArray(saved))knownOwners=saved
}catch{}
function syncProjectOwners(){
 const model=explorerModel(),next=projectOwners(model.groups,knownOwners,remoteUI.pendingPeer);
 const encoded=JSON.stringify(next);
 if(encoded!==JSON.stringify(knownOwners)){
  knownOwners=next;
  try{localStorage.setItem(ownerStorage,encoded)}catch{}
 }
 if(dialog.open&&ui.modal==='projectStart')$('#startCheckout')?.syncCheckout?.(model)
}
function startProjectSession(project,filter){
 const members=project.members.filter(m=>!filter||filter===(m.peer||'local'));
 if(!members.length)return toast('표시 중인 컴퓨터에 이 프로젝트가 없어요.');
 const previous=knownOwners[project.id];
 if(!filter&&previous&&remoteUI.pendingPeer(previous)){
  members.unshift({peer:previous,host:remoteUI.peers()[previous]?.name||'기본 컴퓨터',pending:true})
 }
 const machine=m=>m.host||remoteUI.machine();
 const picker=members.length>1?'<label class="startField">실행 컴퓨터<select id="startComputer">'+
  each(members,(m,i)=>'<option value="'+i+'">'+esc(machine(m))+(i===0?' · 기본':'')+'</option>')+'</select></label>':
  '<span class="row small">'+ic(members[0].peer?'Server':'Monitor',14)+esc(machine(members[0]))+'</span>';
 modal('projectStart',esc(project.name)+' · 새 대화','<div class="teamForm">'+picker+'<div id="startCheckout" class="teamForm"></div></div>');
 const host=$('#startComputer'),box=$('#startCheckout');
 function renderCheckout(){
  const m=members[host?.selectedIndex??0],roots=m.local?m.roots:m.targets||[];
  const offline=remoteUI.offline(m.peer);
  box.dataset.registration=m.key||'';
  const waiting=m.pending||offline;
  box.syncCheckout=model=>{
   if(!m.peer)return;
   const updated=model.groups.find(g=>g.id===project.id);
   const match=updated?.members.find(t=>t.peer===m.peer&&(m.pending||t.key===m.key));
   if(waiting&&match&&!remoteUI.offline(m.peer)){
    if(m.pending)return startProjectSession(updated,filter);
    members[host?.selectedIndex??0]=match;return renderCheckout()
   }
   if(remoteUI.offline(m.peer)!==offline)return renderCheckout();
   if(!match&&!remoteUI.pendingPeer(m.peer))box.textContent='이 컴퓨터의 프로젝트 공유가 변경됐어요. 새 대화를 다시 열어 주세요.'
  };
  if(waiting){
   box.textContent=offline?machine(m)+' 연결이 끊겼어요.':machine(m)+' 연결 확인 중…';return
  }
  const legacy=m.rooms.filter(r=>r.peer&&!r.session);
  box.innerHTML=(roots.length?'<label class="startField">시작 레포<select id="startRepo">'+each(roots,r=>
   '<option value="'+esc(r.id)+'">'+esc(r.name)+(m.local?' · '+esc(levelName(r)):'')+'</option>')+'</select></label>':'')+
   (m.local?'<label class="row setting"><input type="checkbox" id="privateSession"> 비공개 · 이 대화와 워커는 이 컴퓨터에서만</label>':'')+
   '<div id="startProviders"></div>'+each(legacy,r=>btn('peer:room:'+remoteUI.keyOf(r),esc(r.name)+' · 공유 대화 열기','treeItem'));
  if(!roots.length)return;
  const repo=$('#startRepo'),providers=$('#startProviders');
  function choices(){
   const t=roots[repo.selectedIndex];
   providers.innerHTML=m.local?agentChoices().replaceAll('agentNew:','localStart:'):
    each(t.choices,p=>btn('peer:create:'+m.peer+':'+t.id+':'+p,providerMark(p)+'새 '+esc(providerNames[p]||p)+' 대화','menuItem'))||'<small>사용 가능한 에이전트가 없어요.</small>'
  }
  repo.onchange=choices;choices()
 }
 if(host)host.onchange=renderCheckout;
 renderCheckout()
}
function workerToggle(action,open,states){
 const pending=states.filter(v=>['승인 대기','질문 대기','실패'].includes(v)).length;
 const retries=states.filter(v=>/재시도/.test(v)).length;
 const summary=[pending?'확인 '+pending:'',retries?'재시도 '+retries:''].filter(Boolean).join(' · ');
 const label='워커 '+states.length+'명';
 return btn(action,ic(open?'ChevronDown':'ChevronRight',12)+label+(summary?'<span class="gold">'+summary+'</span>':''),
  'flatBtn workerToggle',label+(open?' 접기':' 보기')+(summary?' · '+summary:''),'aria-expanded="'+open+'"')
}
function sessionBranch(i){
 const kids=children(i).filter(id=>workerState(state.sessions[id])!=='완료'),main=state.sessions[i];
 if(!kids.length)return liveTreeRow(i);
 const key='workers-'+main.uid;
 const expanded=state.folds[key]??kids.includes(state.current);
 return liveTreeRow(i)+workerToggle('localWorkers:'+i,expanded,kids.map(id=>workerState(state.sessions[id])))+
  (expanded?each(kids,liveTreeRow):'')
}
const explorerFolds=new Map();
let explorerHost=null;
const ruleStorage='skiff.explorer.links.v1';
function explorerRules(){
 try{return JSON.parse(localStorage.getItem(ruleStorage))||{}}catch{return {}}
}
function explorerModel(){
 return projectGroups(projectCatalog(),remoteUI.rooms(),explorerRules(),remoteUI.targets())
}
function explorerAction(go){
 const [,op,token]=go.split(':');
 const key=decodeURIComponent(token||'');
 if(op==='children'){
  const button=$$('.workerToggle').find(b=>b.dataset.go===go);
  if(button)explorerFolds.set(key,button.getAttribute('aria-expanded')!=='true');
  return remoteUI.repaintTree()
 }
 if(op==='fold'){
  const id=explorerModel().groups.find(g=>g.key===key)?.id;
  if(id)explorerFolds.set(id,!explorerFolds.get(id));
  return remoteUI.repaintTree()
 }
 if(op==='host'){
  explorerHost=key||null;closeModal();return render()
 }
 const model=explorerModel();
 if(op==='filter'){
  const hosts=new Map([['','모든 컴퓨터'],['local',remoteUI.machine()]]);
  for(const r of [...remoteUI.rooms(),...remoteUI.targets()])if(r.peer&&!r.scope?.startsWith('b:'))hosts.set(r.peer,r.host);
  return modal('hostFilter','실행 컴퓨터',each([...hosts],([id,name])=>btn('explorer:host:'+encodeURIComponent(id),ic(id&&id!=='local'?'Server':'Monitor')+esc(name)+((explorerHost||'')===id?ic('Check',14,'end'):''),'treeItem')))
 }
 if(op==='save'){
  const rules=explorerRules();
  for(const el of $$('[data-bind-host]',dialog)){
   if(el.value)rules[el.dataset.bindHost]=el.value;
   else delete rules[el.dataset.bindHost]
  }
  localStorage.setItem(ruleStorage,JSON.stringify(rules));closeModal();syncProjectOwners();return render()
 }
 const g=model.groups.find(g=>g.key===key);if(!g)return;
 if(op==='start')return startProjectSession(g,explorerHost);
 const rules=explorerRules();
 const form=each(g.members.filter(m=>m.peer),p=>{
  const option=(v,t)=>'<option value="'+esc(v)+'"'+(rules[p.key]===v?' selected':'')+'>'+esc(t)+'</option>';
  const targets=model.candidates(p);
  const missing=rules[p.key]&&rules[p.key]!=='separate'&&!targets.some(t=>t.key===rules[p.key]);
  return '<label class="setting">'+esc(p.host+' · '+p.name)+'<select data-bind-host="'+esc(p.key)+'">'+
   option('','자동 그룹화')+option('separate','항상 분리')+
   (missing?option(rules[p.key],'기존 연결 유지'):'')+
   each(targets,t=>option(t.key,t.name+' · '+(model.all.get(t.key).host||remoteUI.machine())+(model.overlap(p,t)?' · 저장소 일치':'')))+'</select></label>'
 });
 modal('projectLinks','프로젝트 표시 설정','<p class="small">탐색기에 함께 표시할 프로젝트를 선택하세요. 실행 컴퓨터와 접근 권한은 그대로 유지됩니다.</p>'+form+btn('explorer:save','저장','primary act'))
}
function explorerRow(go,mark,title,host,detail,on,status='',remote=false,time='',privateChat=false,extra=''){
 const activity=status&&status!=='완료'?status:'';
 const badge=activity?'<small class="sessionState '+statusColor(activity)+'">'+esc(activity)+'</small>':'';
 const lock=privateChat?ic('Lock',12,'gold'):'';
 const label='<span class="row sessionHost">'+ic(remote?'Server':'Monitor',12)+'<span class="cut">'+esc(host)+'</span></span>';
 return btn(go,'<span class="row sessionLine">'+mark+'<span class="cut grow">'+esc(title)+'</span>'+lock+badge+extra+
   (!activity&&time?'<small class="sessionTime">'+esc(time)+'</small>':'')+'</span>'+
   '<span class="row sessionExtra">'+label+'<span class="cut">'+esc(detail)+'</span></span>',
   'treeItem sessionEntry'+selected(on),[title,host,detail,activity,time].filter(Boolean).join(' · '),on?'aria-current="true"':'')
}
function sessionTime(s){
 return s.messages.findLast(m=>m.time)?.time||''
}
function liveTreeRow(i){
 const t=state.sessions[i],on=!projectHome()&&!remoteUI.current()&&i===state.current;
 if(t.parent!==null)return btn('session:'+i,dot(statusColor(t.status))+agentMark(t)+'<span class="workerTag">'+tag(i)+'</span><span class="cut">'+esc(t.name)+'</span><small class="end">'+esc(workerState(t))+'</small>','treeItem childWorker'+selected(on),agentLabel(t)+' · '+t.name,on?'aria-current="true"':'');
 const root=localRoot(t),detail=[root?.name,root?.branch||agentLabel(t)].filter(Boolean).join(' · ');
 const hidden=remoteUI.isPrivate(t);
 return explorerRow('session:'+i,agentMark(t),t.name,remoteUI.machine(),detail+(hidden?' · 비공개':''),on,
  teamBusy(t)?(t.team.phase==='decision'?'판단 대기':'실행 중'):workerState(t),false,sessionTime(t),hidden)
}
// Per-device visibility only. Keep the owner, worker links, drafts and sharing intact.
const archiveKey='skiff.view.archive.'+storageKey;
const archiveId=r=>r.peer?remoteUI.keyOf(r):r.uid;
function archivedChats(){
 try{return new Set(JSON.parse(localStorage.getItem(archiveKey)||'[]'))}catch{return new Set()}
}
function archiveChat(r,restore){
 const key=archiveId(r),ids=archivedChats();
 if(!key)return;
 if(!restore){
  const busy=r.peer?r.blocked||r.status==='실행 중':teamBusy(r)||running(r)||r.queue?.length||
   children(state.sessions.indexOf(r)).some(i=>running(state.sessions[i])||state.sessions[i].workerWaiting);
  if(busy)return toast('작업이 끝나면 대화를 보관할 수 있어요.');
  ids.add(key)
 }else ids.delete(key);
 try{localStorage.setItem(archiveKey,JSON.stringify([...ids]))}catch{return toast('보관 상태를 저장하지 못했어요.')}
 if(!restore){
  const active=remoteUI.current();
  if(r.peer&&active?.peer===r.peer&&(active.id===r.id||active.parent===r.id))remoteUI.leave();
  if(!r.peer&&state.sessions[topId()]===r)setClosedView(cur().uid)
 }
 update()
}
function archiveMenu(add,r){
 if(!r||r.parent!=null||(!r.peer&&(!r.provider||!localRoot(r))))return;
 const restore=archivedChats().has(archiveId(r));
 add(restore?'프로젝트 목록으로 복원':'목록에서 닫고 보관',()=>archiveChat(r,restore))
}
function localTree(){
 if(!nativeProjects())return '';
 const archived=archivedChats(),model=explorerModel(),peer=remoteUI.current(),local=!projectHome()&&projectFor(cur());
 const filter=explorerHost==='local'?remoteUI.machine():[...remoteUI.rooms(),...remoteUI.targets()].find(r=>r.peer===explorerHost)?.host;
 const rows=each(model.groups,g=>{
  const localHere=g.local&&(!explorerHost||explorerHost==='local');
  const chats=localHere?state.sessions.map((s,i)=>g.local.ids.includes(s.localId)&&s.parent===null&&!archived.has(s.uid)?i:-1).filter(i=>i>=0):[];
  const rooms=g.rooms.filter(r=>!explorerHost||explorerHost===(r.peer||'local'));
  if(!localHere&&!rooms.length&&!g.targets.some(t=>!explorerHost||explorerHost===t.peer))return '';
  const current=peer?rooms.some(r=>remoteUI.keyOf(r)===peer.key):localHere&&local?.id===g.local.id;
  const key=encodeURIComponent(g.key),expanded=!explorerFolds.get(g.id);
  const suggest=g.members.some(model.suggested);
  const hasPeers=g.members.some(p=>p.peer);
  const row=r=>explorerRow('peer:room:'+remoteUI.keyOf(r),providerMark(r.provider),remoteUI.title(r),r.peer?r.host:remoteUI.machine(),
    [r.repo||r.name,providerNames[r.provider]||r.provider].join(' · '),peer?.key===remoteUI.keyOf(r),
    r.status,!!r.peer,r.time);
  const branch=r=>{
   const kids=rooms.filter(k=>k.peer===r.peer&&k.parent===r.id&&k.status!=='완료');
   if(!kids.length)return row(r);
   const token='remote/'+remoteUI.keyOf(r),open=explorerFolds.get(token)??kids.some(k=>peer?.key===remoteUI.keyOf(k));
   return row(r)+workerToggle('explorer:children:'+encodeURIComponent(token),open,kids.map(k=>k.status))+
    (open?each(kids,(k,i)=>btn('peer:room:'+remoteUI.keyOf(k),providerMark(k.provider)+'<span class="workerTag">'+esc(k.worker||'W'+(i+1))+'</span><span class="cut">'+esc(k.name)+'</span><small class="end">'+esc(k.status||'')+'</small>','treeItem childWorker'+selected(peer?.key===remoteUI.keyOf(k)),k.host+' · '+k.name,peer?.key===remoteUI.keyOf(k)?'aria-current="true"':'')):'')
  };
  const mains=rooms.filter(r=>!r.parent&&!archived.has(remoteUI.keyOf(r)));
  return '<section class="projectNode'+(current?' activeProject':'')+'"><div class="row projectRow">'+
    btn('explorer:fold:'+key,ic(expanded?'ChevronDown':'ChevronRight',12,'projectCaret')+ic(g.members.some(p=>p.count>1)?'Layers':'Folder',15,'projectGlyph')+'<span class="cut">'+esc(g.name)+'</span><span class="projectCount">'+(chats.length+mains.length)+'</span>','projectLink grow',g.name,'aria-expanded="'+expanded+'"')+
    (localHere?ib('localEdit:'+g.local.id,'Settings','프로젝트 설정 · '+remoteUI.machine(),'flatIc',13):'')+
    (hasPeers?ib('explorer:links:'+key,'Link2',suggest?'공통 저장소가 있어요 · 연결 추천':'그룹화 설정','flatIc'+(suggest?' accent':''),14):'')+
    ib('explorer:start:'+key,'Plus','새 대화','flatIc',14)+'</div>'+
    (expanded&&suggest?btn('explorer:links:'+key,ic('Link2',12)+'공통 저장소 · 연결 추천','flatBtn accent'):'')+
    (expanded?'<div class="sessionList">'+each(chats,sessionBranch)+each(mains,branch)+'</div>':'')+'</section>'
 });
 return '<div class="projectList liveProjects"><div class="row projectHeading">프로젝트'+btn('explorer:filter',ic('ListFilter',13)+esc(explorerHost?filter||'오프라인':'모든 컴퓨터'),'flatBtn end cut','컴퓨터 필터')+ib('localCreate','Plus','프로젝트 추가','flatIc',14)+'</div>'+
  (rows||'<p class="small">'+(explorerHost?'이 컴퓨터에 표시할 프로젝트가 없어요.':'프로젝트를 추가해 대화를 시작하세요.')+'</p>')+'</div>'
}
function conversationArchive(){
 if(!nativeProjects())return '';
 const archived=archivedChats();
 const peers=remoteUI.rooms().filter(r=>r.peer&&!r.parent&&(!explorerHost||explorerHost===r.peer)&&archived.has(remoteUI.keyOf(r)));
 const loose=explorerHost&&explorerHost!=='local'?[]:state.sessions.map((t,i)=>t.parent===null&&(t.localId?!localRoot(t)||archived.has(t.uid):t.provider)?i:-1).filter(i=>i>=0);
 const here=!projectHome()&&!remoteUI.current()&&loose.includes(topId())?'<span class="foldCurrent cut">'+esc(cur().name)+'</span>':'';
 const examples=explorerHost?'':group('examples','예시 프로젝트',each(projects,(_,p)=>projectNode(p)));
 return group('archive',ic('Inbox',14)+'대화 보관함'+here+'<span class="end projectCount">'+(loose.length+peers.length)+'</span>',
  '<div class="sessionList">'+each(loose,sessionBranch)+each(peers,r=>explorerRow('peer:room:'+remoteUI.keyOf(r),providerMark(r.provider),remoteUI.title(r),r.host,r.repo,remoteUI.current()?.key===remoteUI.keyOf(r),r.status,true,r.time))+examples+'</div>',false,'conversationArchive')
}
// Folder listings carry names only. File contents leave the PC only when a
// message is sent with the session's selection.
const fileTrees=new Map();
let picking=false;
function treeOf(id){
 let t=fileTrees.get(id);
 if(!t)fileTrees.set(id,t={open:new Set(),dirs:new Map()});
 return t
}
// Replace the cache, not the expansion state. A late IPC reply can then only
// update its own (discarded) generation. Avoid replacing the active composer.
function refreshFileTree(id){
 const t=fileTrees.get(id);
 if(!t)return;
 fileTrees.set(id,{open:t.open,dirs:new Map()});
 if(cur().localId===id&&($('.fileTree')||desktop.filesOut))loadDir(id,'')
}
window.addEventListener('focus',()=>{
 if(!desktop.child&&cur()?.localId)refreshFileTree(cur().localId)
});
// Also pick up external edits while the user keeps Skiff focused. Check only
// expanded directories, rotating a small batch to bound work on large trees.
let checkingTree=false,treeCursor=0;
async function checkVisibleTree(){
 const id=cur().localId,t=fileTrees.get(id);
 if(desktop.child||checkingTree||!id||!t||dialog.open||remoteUI.current()||(!desktop.filesOut&&(!document.hasFocus()||document.hidden||!$('.fileTree'))))return;
 const dirs=[...t.dirs.keys()].filter(dir=>!dir||dir.split('/').every((_,i,p)=>t.open.has(p.slice(0,i+1).join('/'))));
 checkingTree=true;
 try{
  for(let i=0;i<Math.min(dirs.length,5);i++){
   const dir=dirs[treeCursor++%dirs.length],old=t.dirs.get(dir);
   if(!old||old.loading)continue;
   let next;
   try{next=await sourceApi('list_tree',{project:id,dir})}
   catch(err){next={error:String(err)}}
   if(fileTrees.get(id)!==t||cur().localId!==id)return;
   if(JSON.stringify(old)!==JSON.stringify(next)){
    t.dirs.set(dir,next);paintTree(id,t)
   }
  }
 }finally{checkingTree=false}
}
window.setInterval(checkVisibleTree,5000);
async function loadDir(id,dir){
 const t=treeOf(id);
 if(t.dirs.has(dir))return;
 t.dirs.set(dir,{loading:true});
 try{t.dirs.set(dir,await sourceApi('list_tree',{project:id,dir}))}
 catch(err){t.dirs.set(dir,{error:String(err)})}
 paintTree(id,t)
}
function paintTree(id,t){
 if(fileTrees.get(id)!==t||cur().localId!==id||!localRoot(cur()))return;
 if(desktop.filesOut)desktop.syncFiles(true);
 const tree=$('.fileTree');
 if(!tree||remoteUI.current())return;
 const focused=tree.contains(document.activeElement)?document.activeElement.dataset.go:null;
 const view=document.createElement('template');
 view.innerHTML=fileTree(cur());
 tree.replaceChildren(...view.content.querySelector('.fileTree').childNodes);
 markPreview(tree.closest('.localFiles'));
 $('.localFiles .fileSearch')?.oninput?.();
 if(focused)Array.from(tree.querySelectorAll('[data-go]')).find(el=>el.dataset.go===focused)?.focus({preventScroll:true})
}
function filterFiles(panel,previous=null,focus=true){
 const tree=panel?.querySelector('.fileTree');
 if(!tree)return;
 const old=panel.querySelector('.fileSearch');
 if(old){old.value='';old.oninput();old.remove();return}
 const input=document.createElement('input');
 input.type='search';input.placeholder='펼친 파일 검색';input.className='fileSearch';input.setAttribute('aria-label',input.placeholder);
 tree.before(input);
 input.oninput=()=>{
  const query=input.value.trim().toLowerCase();
  for(const row of tree.querySelectorAll('.fileNode:not([aria-expanded])')){
   (row.closest('.fileLine')||row).hidden=!row.textContent.toLowerCase().includes(query)
  }
 };
 input.onkeydown=e=>{if(e.key==='Escape'&&!e.isComposing){e.stopPropagation();filterFiles(panel)}};
 if(previous){input.value=previous.value;input.oninput()}
 if(focus)input.focus({preventScroll:true})
}
// Keep the preview in this window only. Never serialize file contents into session state.
function rememberFilePanel(){
 const box=$('.localFiles[data-owner]');
 if(!box)return;
 const tree=$('.fileTree',box),read=$('.fileRead',box),code=$('.filePreview',box),filter=$('.fileSearch',box);
 const y=tree.scrollTop,x=tree.scrollLeft,top=code?.scrollTop,left=code?.scrollLeft,typing=filter===document.activeElement;
 return ()=>{
  const next=$('.localFiles[data-owner]');
  if(!next||box===next||box.dataset.owner!==next.dataset.owner)return;
  const list=$('.fileTree',next);
  if(filter)filterFiles(next,filter,typing);
  if(read&&next.dataset.preview==='true'){
   next.append(read);markPreview(next);
   if(code){code.scrollTop=top;code.scrollLeft=left}
  }
  list.scrollTop=y;list.scrollLeft=x
 }
}
function markPreview(box){
 const key=$('.fileRead',box)?.dataset.key;
 for(const row of $$('.fileLine',box)){
  const button=$('.fileNode',row),on=!!key&&button.dataset.go==='localPreview:'+key;
  row.classList.toggle('active',on);
  if(on)button.setAttribute('aria-current','true');else button.removeAttribute('aria-current')
 }
}
async function openFilePreview(s,key){
 const root=localRoot(s),box=$('.localFiles[data-preview="true"]');
 if(!root||!box||remoteUI.current()||!agentOn(s)||desktop.child)return;
 const file=decodeURIComponent(key),read=document.createElement('section');
 read.className='fileRead col';read.dataset.key=key;
 read.innerHTML='<div class="readTitle row">'+ic('FileCode2',14)+'<b class="cut grow" title="'+esc(file)+'">'+esc(file)+'</b>'+
  ib('localMention:'+key,'AtSign','대화에 경로 추가','flatIc',14)+ib('localPreviewBack','X','미리보기 닫기','flatIc',14)+'</div>'+
  '<pre tabindex="0" aria-label="파일 내용" class="filePreview scroll" aria-busy="true">불러오는 중…</pre>';
 const old=$('.fileRead',box),prev=$('.filePreview',box),same=old?.dataset.key===key;
 const y=same?prev.scrollTop:0,x=same?prev.scrollLeft:0;
 if(old)old.replaceWith(read);else box.append(read);
 markPreview(box);
 const code=$('.filePreview',read);
 try{
  const text=await sourceApi('preview_text',{project:root.id,file});
  if(!read.isConnected||cur().uid!==s.uid||localRoot(cur())?.id!==root.id||remoteUI.current())return;
  const ext=file.split('.').pop().toLowerCase();
  const languages=new Map(Object.entries({ts:'TypeScript',tsx:'TSX',js:'JavaScript',jsx:'JSX',cjs:'JavaScript',mjs:'JavaScript',rs:'Rust',json:'JSON',py:'Python',sql:'SQL',md:'Markdown',html:'HTML',css:'CSS',sh:'Shell'}));
  const lines=text.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n');
  if(lines.length<=4000){
   const syntax=languages.has(ext)&&ext!=='md'&&text.length<60000;
   code.innerHTML=lines.map((line,i)=>'<span class="srcLine" data-no="'+(i+1)+'">'+(syntax&&line.length<2000?highlightCode(line):esc(line))+'</span>').join('\n')
  }else code.textContent=text;
  read.insertAdjacentHTML('beforeend','<div class="readFoot row"><span>'+(languages.get(ext)||'텍스트')+'</span><span class="end">'+(text?lines.length:0)+'줄</span></div>');
  code.scrollTop=y;code.scrollLeft=x
 }catch(e){
  code.classList.add('red');code.textContent=String(e);code.setAttribute('role','alert')
 }finally{code.removeAttribute('aria-busy')}
}
function projectFiles(s){

 const r=localRoot(s);
 if(!r)return '<div class="pad small">프로젝트 등록 해제됨</div>';
 return '<div class="pad localFiles" data-owner="'+esc(JSON.stringify([s.uid,r.id,agentOn(s)]))+'" data-preview="'+(agentOn(s)&&!desktop.child)+'">'+fileTree(s)+'</div>'
}
function fileTree(s){
 const r=localRoot(s);
 if(!r)return '';
 const t=treeOf(r.id),chosen=new Set(pickedFiles.get(s.uid)?.files||[]);
 return renderFileTree(r.name,t,dir=>{if(!desktop.child)loadDir(r.id,dir)},agentOn(s),chosen,'local')
}
function renderFileTree(name,t,load,mention,chosen,prefix){
 const note=(text,cls='')=>'<small class="treeNote '+cls+'">'+esc(text)+'</small>';
 const level=dir=>{
  const d=t.dirs.get(dir);
  if(!d){queueMicrotask(()=>load(dir));return note('불러오는 중…')}
  if(d.loading)return note('불러오는 중…');
  if(d.error)return note(d.error,'red');
  if(!d.entries.length)return note('빈 폴더');
  return each(d.entries,e=>{
   if(e.blocked)return '<div class="treeItem fileNode isBlocked" title="'+esc(e.path+' · '+e.blocked+' · 선택 불가')+'">'+
    '<span class="fileCheck"></span>'+ic(e.dir?'Folder':'File',13)+'<span class="cut">'+esc(e.name)+'</span><span class="end treeMeta">'+ic('Lock',11)+esc(e.blocked)+'</span></div>';
   if(e.dir){
    const open=t.open.has(e.path);
    return btn(prefix+'Dir:'+encodeURIComponent(e.path),'<span class="fileCheck">'+ic(open?'ChevronDown':'ChevronRight',12)+'</span>'+ic(open?'FolderOpen':'Folder',13)+'<span class="cut">'+esc(e.name)+'</span>',
     'treeItem fileNode',e.path,'aria-expanded="'+open+'"')+(open?'<div class="branch">'+level(e.path)+'</div>':'')
   }
   if(mention){
    const key=encodeURIComponent(e.path),preview=prefix==='local'&&!desktop.child;
    const link=btn((preview?'localPreview':prefix+'Mention')+':'+key,'<span class="fileCheck"></span>'+ic('FileText',13)+'<span class="cut">'+esc(e.name)+'</span>','treeItem fileNode',(preview?'미리보기 · ':'메시지에 경로 참조 · ')+e.path);
    return preview?'<div class="row fileLine">'+link+ib('localMention:'+key,'AtSign',e.name+' 대화에 경로 추가','flatIc',14)+'</div>':link
   }
   const on=chosen.has(e.path);
   return btn('localFile:'+encodeURIComponent(e.path),'<span class="fileCheck">'+(on?ic('Check',12):'')+'</span>'+ic('FileText',13)+'<span class="cut">'+esc(e.name)+'</span>',
    'treeItem fileNode'+(on?' picked':''),(on?'선택 해제 · ':'이번 요청에 포함 · ')+e.path,'aria-pressed="'+on+'"')
  })+(d.truncated?note('처음 400개만 표시'):'')
 };
 return pane(ic('Folder',13)+' <span class="cut">'+esc(name)+'</span>',(mention?'':'<p class="small">선택한 파일만 보냅니다.</p>')+'<div class="fileTree" role="group" aria-label="'+esc(name)+' 파일">'+level('')+'</div>',
  (mention?'':'<span class="projectCount" title="선택한 파일 / 최대">'+chosen.size+'/8</span>')+ib('filterFiles','Search','펼친 파일 검색','flatIc',13)+ib(prefix+'Refresh','RefreshCw','파일 목록 새로고침','flatIc',12))
}
// Only what this request carries: the chosen files, or Codex's question.
function sourceBar(s){
 const root=localRoot(s),selection=pickedFiles.get(s.uid);
 if(!root)return '<div class="sourceBar"><small>등록되지 않은 폴더 · 전송 불가</small></div>';
 if(agentOn(s))return questionPanel(s);
 if(!selection)return '';
 return '<div class="sourceBar"><div class="row"><div class="sourceNames grow">'+each(selection.files,n=>'<code>'+esc(n)+'</code>')+'</div>'+
  ib('localClear','X','선택 해제','flatIc',13)+'</div><small>보낼 때마다 선택한 파일의 현재 내용이 '+esc(agentLabel(s))+' 서비스에 전달됩니다.'+
  (modeOf(s)===1?' 변경은 파일별로 승인하기 전까지 디스크에 반영되지 않습니다.':'')+'</small></div>'
}
const modeIcons=['Eye','PenLine','ShieldCheck','SquarePen','Bot','ShieldAlert'];
// Composer controls left of the input's end: files, run mode, plan.
function localTools(s){
 const root=localRoot(s);
 if(!root)return '';
 const n=modeOf(s),name=permissionLevels[n].name,picked=pickedFiles.get(s.uid);
 return (agentOn(s)?ib('localPick','Paperclip','파일 선택 · 메시지에 경로 참조','cIc',15)+ib('tool:5','AtSign','파일 탭에서 메시지에 경로 참조','cIc',15):ib('localPick','Paperclip',picked?'파일 다시 선택 · 탐색기 트리에서도 선택 · 최대 8개':'파일 선택 · 탐색기 트리에서도 선택 · 최대 8개','flatIc',15))+
  (agentOn(s)&&!desktop.child?ib('mark','PenLine','브라우저 화면 마킹 · 이 대화에 첨부','cIc',15):'')+
  // The higher-risk modes keep the warning color.
  btn('localModes',ic(modeIcons[n],12)+'<span>'+esc(name)+'</span>'+ic('ChevronDown',12),'cPill'+(n===5?' gold':''),'이 대화의 실행 모드 · '+name+' · 폴더 상한 '+levelName(root),'aria-haspopup="listbox" aria-expanded="false"')+
  (agentOn(s)?btn('localPlan',ic('ListChecks',12)+'<span>계획 먼저</span>','cPill'+(planSessions.has(s.uid)?' gold':''),'계획 먼저 · 에이전트가 질문하고 계획만 세웁니다. 파일을 바꾸지 않습니다.','aria-pressed="'+planSessions.has(s.uid)+'"'):'')
}
// A dropdown anchored to the mode pill, like the mention list.
function modeMenu(s,anchor){
 const root=localRoot(s),n=modeOf(s);
 skiffMenus.list(anchor,executionModes.map(m=>({
  go:'localModeSet:'+m,icon:modeIcons[m],label:permissionLevels[m].name,
  description:(m>root.level?'권한 변경 필요 · ':'')+permissionLevels[m].note
 })),{name:'이 대화의 실행 모드',width:330,selected:executionModes.indexOf(n)})
}
// Each change says what approval will do to the disk.
const changeKinds={
 update:{label:'수정',apply:'승인하고 파일에 저장',done:'저장 완료'},
 create:{label:'새 파일',apply:'승인하고 파일 생성',done:'생성 완료'},
 delete:{label:'삭제',apply:'승인하고 휴지통으로 이동',done:'휴지통으로 이동'}
};
const changeKind=c=>changeKinds[c.op]||changeKinds.update;
function sourceButtons(m){
 return each(m.changes||[],c=>c.status||!reviewIds.has(c.id)?
  '<div class="small">'+esc(c.name)+' · '+esc(c.status||'검토 만료')+'</div>':
  btn('localView:'+c.id,ic('GitBranch',14)+esc(c.name)+' · '+changeKind(c).label+' 검토','bevelBtn'))
}
// What Codex did and asked for during one agent run, in order.
// One run's work as a folded step list, like a work log: one line per
// command, file change, MCP call or question. Only requests still waiting
// on the user are full cards.
function agentActivity(m){
 const list=m.activity||[];
 if(!list.length)return '';
 const asks=new Map(list.filter(a=>a.kind&&a.item).map(a=>[a.item,a]));
 const results=new Set(list.filter(a=>!a.kind).map(a=>a.id));
 const rows=[],count={브라우저:0,명령:0,파일:0,MCP:0,도구:0,권한:0,질문:0,검토:0};
 // Every answered approval that was not granted, merged into a result row or not.
 const granted=a=>a.status==='승인함'||a.status==='자동 승인';
 const refused=list.filter(a=>a.kind&&a.status&&!granted(a)&&a.status!=='응답 전달 중');
 const row=(dot,key,verb,path,end,extra)=>'<div class="stepItem"><span class="stepDot '+dot+'"></span>'+
  (extra?group('act-'+key,'<span class="traceVerb">'+verb+'</span><span class="tracePath cut">'+esc(path)+'</span><span class="end mono fg3">'+esc(end)+'</span>',()=>'<div class="extra">'+(typeof extra==='function'?extra():extra)+'</div>'):
  '<div class="traceRow logRow"><span class="traceVerb">'+verb+'</span><span class="tracePath cut">'+esc(path)+'</span><span class="end mono fg3">'+esc(end)+'</span></div>')+'</div>';
 const decided=a=>a?'<div class="'+(granted(a)?'good':'gold')+'">'+esc(a.status||'')+(a.reason?' · '+esc(a.reason):'')+'</div>':'';
 for(const a of list){
  if(a.kind&&!a.status&&approvalIds.has(a.id))continue;
  if(a.kind&&a.item&&results.has(a.item))continue;
  if(a.note){rows.push('<div class="stepItem"><span class="stepDot"></span><div class="traceRow small">'+esc(a.note)+'</div></div>');continue}
  if(a.review){
   const r=a.review;
   count.검토++;
   rows.push(row(r.status==='approved'?'ok':'warn',r.id,'자동 검토',r.action,reviewText[r.status]||r.status,
    (r.risk?'<div>위험도 · '+esc(riskText[r.risk]||r.risk)+'</div>':'')+(r.rationale?'<div>'+esc(r.rationale)+'</div>':'')));continue
  }
  if(a.questions){
   count.질문++;
   const text=a.questions.map(q=>q.header+' → '+(a.answers?.[q.id]?.join(', ')||'—')).join(' · ');
   rows.push(row(a.status==='answered'?'ok':'warn',a.id,'질문',text,questionText[a.status]||'답변 대기'));continue
  }
  const ask=asks.get(a.id);
  if(a.kind){
   count[{permissions:'권한',mcp:'MCP',command:'명령',tool:'도구'}[a.kind]||'파일']++;
   const path=a.kind==='permissions'?(a.lines||[]).join(', '):a.kind==='tool'?a.tool+' · '+(a.summary||''):a.kind==='mcp'?a.server+' · '+a.tool:a.kind==='command'?a.command:(a.changes||[]).map(c=>c.path).join(', ');
   rows.push(row(granted(a)?'ok':'warn',a.id,a.kind==='permissions'?'권한':a.kind==='tool'?'도구':a.kind==='mcp'?'MCP':a.kind==='command'?'명령':'파일 변경',path,a.status||'',approvalFlags(a)+decided(a)));continue
  }
  if(a.browserStep){
   const b=a.browserStep;
   const end=b.matched===false?'표시 시간 초과':b.matched===true?'표시 확인':b.width&&b.height?b.width+'×'+b.height:'';
   count.브라우저++;
   rows.push(row(b.matched===false?'warn':'ok',null,'브라우저',b.label+' · '+b.operation+(b.consoleErrors?' · 콘솔 오류 '+b.consoleErrors+'건':''),end));continue
  }
  if(a.tool){
   // A successful host observation is more useful than a second generic
   // MCP row. Keep errors and separate provider authorization details.
   if(a.server==='skiff_connections'&&a.tool==='browser_action'&&a.status==='completed'&&!ask&&count.브라우저)continue;
   count.MCP++;
   rows.push(row(a.status==='completed'?'ok':'err',a.id,'MCP',a.server+' · '+a.tool,a.status==='completed'?'완료':'실패',
    decided(ask)+(ask?.params?.length?each(ask.params,x=>'<div>'+esc(x.name)+' '+esc(x.value)+'</div>'):'')+(a.error?'<div class="red">'+esc(a.error)+'</div>':'')));continue
  }
  if(a.command!=null){
   count.명령++;
   const ok=a.status==='completed'&&!a.exitCode;
   rows.push(row(ok?'ok':a.status==='declined'?'warn':'err',a.id,'명령',a.command.split('\n')[0],commandStatus(a),
    (ask||a.output)?()=>decided(ask)+(a.output?esc(a.output):''):''));continue
  }
  count.파일++;
  rows.push(row(a.status==='completed'?'ok':'warn',a.id,'파일 변경',(a.paths||[]).join(', '),a.status==='completed'?'반영됨':'반영 안 됨',
   ask&&(()=>decided(ask)+each(ask?.changes||[],c=>'<div class="blue">'+esc(c.path)+'</div>'+each(c.diff.replace(/\n$/,'').split('\n'),x=>'<div class="'+(x[0]==='+'?'good':x[0]==='-'?'red':'')+'">'+esc(x)+'</div>')))));
 }
 const open=list.filter(a=>a.kind&&!a.status&&approvalIds.has(a.id));
 const summary=Object.entries(count).filter(([,n])=>n).map(([k,n])=>k+' '+n).join(' · ')||'진행 기록';
 const failed=list.some(a=>!a.kind&&(a.status==='failed'||Number(a.exitCode)>0));
 const log=rows.length?'<div class="steps"><div class="stepItem"><span class="stepDot'+(failed?' err':m.streaming?'':' ok')+'"></span>'+
  group('act-'+m.runId,'<span class="traceVerb">작업</span><span>'+esc(summary)+'</span>'+(refused.length?'<span class="end gold">거절 '+refused.length+'</span>':''),
   ()=>'<div class="steps">'+rows.join('')+'</div>',failed)+
  // While the run goes on, its latest step shows under the folded log.
  (m.streaming&&!(state.folds['act-'+m.runId]??failed)?'<div class="steps">'+rows.at(-1)+'</div>':'')+'</div></div>':'';
 return log+each(open,approvalCard)
}
const questionText={answered:'답함',skipped:'건너뜀',cancel:'취소됨',expired:'응답 없음'};
// Questions Codex asks in plan mode wait above the composer, one panel per run.
function pendingQuestion(s){
 if(!approvalIds.size)return;
 for(const m of s.messages)for(const a of m.activity||[])if(a.questions&&!a.status&&approvalIds.has(a.id))return a;
 return null
}
function questionPanel(s){
 const q=pendingQuestion(s);
 if(!q)return '';
 const draft=questionDrafts.get(q.id)||{};
 return '<div class="sourceBar"><b>'+esc(q.delegatedFor?workerRequestLabel(q):providerOf(s).name)+'의 질문</b>'+each(q.questions,(x,i)=>'<div><small>'+esc(x.header)+'</small><p>'+esc(x.question)+'</p>'+
  (x.options.length?'<div class="levels" role="radiogroup" aria-label="'+esc(x.header)+'">'+each(x.options,(o,j)=>{
   const on=draft[x.id]===o.label;
   return btn('localAnswer:'+i+'.'+j,'<span class="fileCheck">'+(on?ic('Check',12):'')+'</span><span class="grow"><b>'+esc(o.label)+'</b><small>'+esc(o.description)+'</small></span>',
    'treeItem levelRow'+(on?' selected':''),'','role="radio" aria-checked="'+on+'"')
  })+'</div>':'')+
  (x.isOther||!x.options.length?'<input data-question="'+esc(x.id)+'" type="'+(x.isSecret?'password':'text')+'" maxlength="4000" aria-label="'+esc(x.header)+' 직접 입력" placeholder="'+(x.options.length?'직접 입력 (선택 대신)':'답변 입력')+'">':'')+'</div>')+
  '<div class="row reviewActions">'+btn('localSkip:'+q.id,'건너뛰기','softBtn')+btn('localReply:'+q.id,'답하기','primary act end')+'</div></div>'
}
const commandStatus=a=>a.status==='completed'?'종료 코드 '+(a.exitCode??0):a.status==='declined'?'실행 안 함':'실패'+(a.exitCode!=null?' · 종료 코드 '+a.exitCode:'');
// What a request reaches beyond the sandbox or the project folder.
function approvalFlags(a){
 const flags=[];
 if(a.destructive)flags.push('되돌릴 수 없는 작업일 수 있음');
 if(a.openWorld)flags.push('외부 서비스에 접근');
 if(a.escalate&&a.kind!=='permissions')flags.push(a.grantRoot?'폴더 쓰기 권한 요청 · '+a.grantRoot+' · 이번 실행 동안 유지':'샌드박스 밖에서 실행 · 쓰기와 네트워크 제한 없음');
 if(a.network)flags.push('네트워크 접근 요청');
 if(a.outside)flags.push('프로젝트 폴더 밖');
 if(a.protected)flags.push('보호 경로 포함');
 if(a.unknown)flags.push(a.kind==='permissions'?'요청한 권한을 읽지 못했습니다':'변경 내용을 받지 못했습니다');
 if(a.extra?.length)flags.push('앞서 허용한 추가 권한으로 실행 · '+a.extra.join(', '));
 return flags.length?'<p class="gold">'+each(flags,f=>esc(f)+'<br>')+'</p>':''
}
function workerRequestLabel(a){
 const w=a.delegatedFor;
 return w.label+' · '+(providerNames[w.provider]||w.provider)
}
function approvalCard(a,remoteIndex=null){
 const remote=typeof remoteIndex==='string'&&remoteIndex.startsWith('peer:');
 const open=!a.status&&(remote||approvalIds.has(a.id));
 const body=a.kind==='tool'?'<p class="mono">'+esc(a.tool)+'</p>'+(a.summary?'<small style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(a.summary)+'</small>':''):a.kind==='permissions'?'<div class="logs">'+each(a.lines||[],x=>'<div>'+esc(x)+'</div>')+'</div><small>허용하면 이번 실행이 끝날 때까지 유지됩니다. 명령은 따로 승인합니다.</small>':
  a.kind==='mcp'?'<p class="mono">'+esc(a.server+' · '+a.tool)+'</p>'+(a.description?'<small>'+esc(a.description)+'</small>':'')+
  (a.params?.length?'<div class="logs">'+each(a.params,x=>'<div><span class="blue">'+esc(x.name)+'</span> '+esc(x.value)+'</div>')+'</div>':''):
  a.kind==='command'?'<div class="logs"><div class="blue">$ '+esc(a.command)+'</div></div><small>실행 위치 · '+esc(a.cwd||'프로젝트 폴더')+'</small>':
  each(a.changes||[],c=>'<div class="patch"><div class="codeHeader row">'+ic('FileCode2',13,'accent')+'<span class="cut mono">'+esc(c.path)+'</span><span class="end mono">'+esc(fileKinds[c.kind]||c.kind)+'</span></div>'+
   '<pre class="sourceDiff">'+each(c.diff.replace(/\n$/,'').split('\n'),x=>'<span class="'+(x[0]==='+'?'good':x[0]==='-'?'red':'')+'">'+esc(x)+'</span>\n')+'</pre></div>');
 return '<div class="approval instruction"><b>'+(a.delegatedFor?esc(workerRequestLabel(a))+' · ':'')+(a.kind==='tool'?'도구 사용 승인':a.kind==='permissions'?'추가 권한 승인':a.kind==='mcp'?'MCP 도구 승인':a.kind==='command'?'명령 실행 승인':'파일 변경 승인')+'</b>'+approvalFlags(a)+(a.reason?'<p>'+esc(a.reason)+'</p>':'')+body+
  (open?'<div class="row reviewActions">'+btn(remote?remoteIndex+':decline':'localDecline:'+a.id,'거절','softBtn')+btn(remote?remoteIndex+':accept':'localAccept:'+a.id,a.kind==='permissions'?'이번 실행 동안 허용':a.escalate?'승인':a.kind==='mcp'||a.kind==='tool'?'이번 호출 허용':a.kind==='command'?'이번 명령 실행':'이번 변경 반영','primary act end')+'</div>':
  '<p class="small">'+esc(a.note||a.status||'응답 없음 · 만료')+'</p>')+'</div>'
}
const fileKinds={add:'새 파일',delete:'삭제',update:'수정'};
const reviewText={approved:'승인',denied:'거절',timedOut:'시간 초과',aborted:'중단'},riskText={low:'낮음',medium:'보통',high:'높음',critical:'매우 높음'};
const decisionText={accept:'승인함',decline:'거절함',cancel:'중단으로 취소됨',closed:'에이전트가 요청을 거뒀습니다'};
// Channel events from a running agent turn.
// Coalesce bursts of tool output. Approvals and questions must remain
// immediate. A background turn never needs to rebuild the active editor.
const toolFrames=new WeakSet();
function showActivity(s,pending){
 if(toolFrames.has(pending))return;
 toolFrames.add(pending);
 setTimeout(()=>{
  toolFrames.delete(pending);
  if(!pending.streaming)return;
  save();
  if(ui.botPage||dialog.open||remoteUI.current())return;
  if(cur()===s){
   const inner=$('#history>.historyInner[data-session]');
   if(inner?.dataset.session!==s.uid)return;
   rememberHistory();updateHistory(s,inner);restoreHistory();refreshInspector()
  }else if(s.parentUid===cur().uid){
   refreshWorkerStrip();refreshInspector()
  }
 },80)
}
function agentEvent(s,pending,e){
 const list=pending.activity||=[];
 const delegate=e.delegatedFor?.owner===pending.runId?{delegatedFor:e.delegatedFor}:{};
 if(e.approval){
  const a={...e.approval,...delegate};
  if(!a.status)approvalIds.add(a.id);
  list.push(a);
  if(!a.status&&(cur()!==s||projectHome()))toast(s.branch+' · 승인 요청')
 }else if(e.question){
  list.push({...e.question,...delegate});approvalIds.add(e.question.id);
  if(cur()!==s||projectHome())toast(s.branch+' · '+providerOf(s).name+'의 질문')
 }else if(e.resolved){
  const a=list.find(x=>x.id===e.resolved.id);
  approvalIds.delete(e.resolved.id);
  if(a?.questions){questionDrafts.delete(a.id);if(!a.status||a.status==='응답 전달 중')a.status=e.resolved.decision}
  else if(a&&(!a.status||a.status==='응답 전달 중'))a.status=decisionText[e.resolved.decision]||e.resolved.decision
 }else if(e.command)list.push(e.command);
 else if(e.mcp)list.push(e.mcp);
 else if(e.fileChange)list.push(e.fileChange);
 else if(e.note)list.push({note:e.note});
 else if(e.review)list.push({review:e.review});
 if(pending.streaming&&!e.approval&&!e.question&&!e.resolved)return showActivity(s,pending);
 save();
 if(!ui.botPage&&!dialog.open){
  if(cur()===s)render();
  else if(s.parentUid===cur().uid){refreshWorkerStrip();refreshInspector()}
 }
}
function endApprovals(pending){
 for(const a of pending.activity||[])if((a.kind||a.questions)&&(!a.status||a.status==='응답 전달 중')){
  approvalIds.delete(a.id);questionDrafts.delete(a.id);a.status=a.questions?'expired':'응답 없음 · 실행 종료'
 }
}
// Project ceiling for every session in the folder. 2–5 are the usual ADE
// agent tiers, run through Codex's sandbox and approval settings.
const permissionLevels=[
 {name:'읽기 전용',note:'선택한 파일을 읽고 답합니다.'},
 {name:'변경 제안',note:'수정·새 파일·삭제를 제안하고 파일별로 승인합니다.'},
 {name:'승인 요청',note:'에이전트가 요청하는 명령과 파일 변경을 직접 검토합니다.'},
 {name:'편집 허용',note:'폴더 안 파일 변경은 바로 반영하고, 명령은 승인합니다.'},
 {name:'자동 승인',note:'일반 작업을 자동으로 처리합니다. 공급자 정책에 따라 추가 확인이 필요할 수 있습니다.'},
 {name:'전체 액세스',get note(){return '샌드박스와 승인 없이 '+remoteUI.machine()+'에서 무엇이든 실행합니다.'}}
];
const levelName=root=>permissionLevels[root?.level||0].name;
// The ceiling is raised from the composer, where the mode is chosen; here it
// can only be lowered.
function levelPicker(root,s){
 const mode=s?modeOf(s):-1,rows=each(capChoices(root.level),n=>{
  const l=permissionLevels[n];
  const on=root.level===n,above=n>root.level;
  return btn('localLevel:'+n,'<span class="fileCheck">'+(on?ic('Check',12):'')+'</span><span class="grow"><b>'+esc(l.name)+(n===mode?' <span class="fg3">· 이 대화</span>':'')+'</b><small>'+
   esc(l.note)+'</small></span>','treeItem levelRow'+(on?' selected':''),above?'입력창의 실행 모드에서 올립니다':'','role="radio" aria-checked="'+on+'" tabindex="'+(on?0:-1)+'"'+(above?' disabled':''))
 });
 // The ceiling and this conversation's mode stay visible; the permissions unfold to change it.
 const head='<span class="grow cut">'+esc(levelName(root))+'</span>'+
  (mode>=0?'<small class="end fg3">이 대화 '+esc(permissionLevels[mode].name)+'</small>':'');
 return group('levels-'+root.id,head,'<div class="levels" role="radiogroup" aria-label="프로젝트 권한 상한">'+rows+'</div>',false,'levelGroup')
}
const deltaLabels={added:['추가','good'],modified:['수정','gold'],deleted:['삭제','red']};
function changeSummary(m,scope='chat'){
 const d=m.workspaceChanges;
 if(!d)return '';
 const total=d.counts.reduce((n,c)=>n+c,0);
 const stats=Object.values(deltaLabels).map(([label,cls],i)=>d.counts[i]?'<span class="'+cls+'">'+label+' '+d.counts[i]+'</span>':'').join('');
 const title=total?'파일 변경 '+total:d.partial?'변경 확인 제한':'감지된 변경 없음';
 const rows=()=>each(d.rows,row=>{
  const [label,cls]=deltaLabels[row.kind];
  return '<div class="row fileDelta"><span class="'+cls+'">'+label+'</span><code>'+esc(row.path)+'</code></div>'
 });
 const note='실행 전후 크기·수정 시각 기준 · 외부 편집 포함 가능 · 보호 경로, 링크, 일부 빌드·의존성 폴더 제외';
 return group('files-'+scope+'-'+esc(m.runId),'<span class="traceVerb">'+title+'</span>'+stats+
  (d.partial?'<span class="gold">일부만 확인</span>':''),
  scope==='chat'&&cur().provider?body:body(),total>0&&total<=4,'changeSummary');
 function body(){
  return rows()+(total>d.rows.length?'<small>외 '+(total-d.rows.length)+'개</small>':'')+'<small>'+note+'</small>'
 }
}
function taskHeader(title,status,host,branch,goal,settings='',repo=''){
 const context=(icon,value)=>value?'<span class="row" title="'+esc(value)+'">'+ic(icon,13)+'<span class="cut">'+esc(value)+'</span></span>':'';
 return '<header class="taskHead"><div class="row"><strong>'+esc(title)+'</strong><small class="end">'+esc(status)+'</small></div>'+
  '<div class="row taskMeta">'+context('Monitor',host)+context('Folder',repo)+context('GitBranch',branch)+settings+'</div>'+goal+'</header>'
}
function taskRequest(go,title,context,status){
 return btn(go,ic('ShieldCheck',16)+'<span class="grow">'+esc(title)+'<small>'+esc(context)+'</small></span><span>'+esc(status)+'</span>'+ic('ChevronRight',13),'taskRequest',[title,context,status,'대화에서 확인'].join(' · '))
}
function inspectorStep(title,detail,time='',tone=''){
 return '<li class="taskStep"><i class="stepDot '+tone+'"></i><div class="row"><span class="cut" title="'+esc(title)+'">'+esc(title)+'</span><small class="end">'+esc(time)+'</small></div>'+
  (detail?'<small>'+esc(detail)+'</small>':'')+'</li>'
}
// Live events update the existing controls in place. In particular, a new
// alert before a worker must not replace a focused summary or question input.
function patchLiveContent(root,html,childrenOnly=false){
 const template=document.createElement('template');
 template.innerHTML=html;
 const key=n=>n.nodeType===1&&(n.dataset.key||n.dataset.fold||n.dataset.go||n.id||
  (n.matches('section.section')?n.firstElementChild?.firstChild?.textContent:''));
 function patch(node,next){
  if(node.isEqualNode(next))return;
  if(node.nodeType===3){node.data=next.data;return}
  if(node.nodeType===1){
   for(const a of [...node.attributes])if(!next.hasAttribute(a.name)&&!(node.tagName==='DETAILS'&&a.name==='open'))node.removeAttribute(a.name);
   for(const a of next.attributes)if(node.getAttribute(a.name)!==a.value&&!(node.tagName==='DETAILS'&&a.name==='open'))node.setAttribute(a.name,a.value)
  }
  // The inspector fills this text after reconciling the surrounding
  // section. Leave the previous selection in place when other fields change.
  if(!next.hasAttribute?.('data-goal-text'))syncChildren(node,next)
 }
 function syncChildren(node,next){
  let old=node.firstChild;
  for(const fresh of [...next.childNodes]){
   const same=n=>n&&n.nodeName===fresh.nodeName&&key(n)===key(fresh);
   if(!same(old)){
    // Remove obsolete siblings before the retained node, never move a focused input.
    let match=old;
    if(key(fresh))while(match&&!same(match))match=match.nextSibling;
    if(key(fresh)&&match){
     while(old&&!same(old)){const stale=old;old=old.nextSibling;stale.remove()}
    }else{node.insertBefore(fresh,old);continue}
   }
   if(old){patch(old,fresh);old=old.nextSibling}
  }
  while(old){const stale=old;old=old.nextSibling;stale.remove()}
 }
 if(childrenOnly)syncChildren(root,template.content);
 else patch(root,template.content.firstElementChild)
}
const inspectorPages=new WeakMap();
function inspectorPage(owner){
 if(!inspectorPages.has(owner))inspectorPages.set(owner,{flow:0,changes:-1,goal:false});
 return inspectorPages.get(owner)
}
function inspectorAction(action){
 const room=remoteUI.current(),page=inspectorPage(room||cur());
 const [key,op]=action.split(':');
 if(key==='workerGit')return gitView.reviewWorker(op);
 if(key==='showFlow'){
  const flow=$('.liveInspector .taskFlow')?.closest('details');
  if(flow){
   flow.open=true;
   flow.querySelector('summary').focus({preventScroll:true});
   flow.scrollIntoView({block:'nearest'})
  }
  return
 }
 if(key==='goal')page.goal=!page.goal;
 else if(['flow','changes'].includes(key)){
  page[key]=op==='latest'?0:op==='close'?-1:Math.max(0,page[key]+(op==='older'?1:-1))
 }else return;
 if(room)remoteUI.refreshTasks();
 else refreshInspector();
 const dest=$('.liveInspector [data-go="inspect:'+action+'"]')||$('.liveInspector [data-history-nav="'+key+'"] button');
 dest?.focus({preventScroll:true});dest?.scrollIntoView({block:'nearest'})
}
function inspectorGoal(owner,text,slot){
 const page=inspectorPage(owner);
 if(page.request!==text){page.request=text;page.goal=false;page.flow=0;page.changes=-1}
 if(slot)slot.text=text;
 return '<p class="taskGoal'+(!page.goal?' clamp':'')+'"'+(slot?' data-goal-text':'')+'>'+(slot?'':esc(text))+'</p>'+
  btn('inspect:goal',page.goal?'접기':'요청 원문 보기','link','','aria-expanded="'+page.goal+'"'+(page.goal?'':' hidden'))
}
// A long line in a narrow split may fit when the same panel is widened.
const goalObserver=new ResizeObserver(entries=>{
 for(const {target} of entries){
  if(target.isConnected&&target.matches('.taskGoal.clamp'))target.nextElementSibling.hidden=target.scrollHeight<=target.clientHeight+1
 }
});
function observeGoal(){
 goalObserver.disconnect();
 const goal=$('.liveInspector .taskGoal.clamp');
 if(goal)goalObserver.observe(goal)
}
// Build only the requested page, even when older records contain large diffs.
function inspectorHistory(owner,key,items,draw){
 const page=inspectorPage(owner),total=items.length;
 if(!total){page[key]=key==='changes'?-1:0;return ''}
 const changes=key==='changes',size=changes?10:6;
 const n=page[key]=Math.min(page[key],Math.ceil(total/size)-1);
 const control=(op,text)=>btn('inspect:'+key+':'+op,text,'link');
 const end=total-n*size,start=Math.max(0,end-size);
 const nav='<div class="row historyNav" data-history-nav="'+key+'">'+
  (changes?control(n<0?'newer':'close',n<0?'이전 변경 내역 · '+total:'이전 변경 접기'):'')+
  (n>=0&&total>size?'<small>'+(start+1)+'–'+end+' / '+total+'</small>'+
   (start?control('older','이전 '+Math.min(size,start)+'건'):'')+
   (n>0?control('newer','다음 '+size+'건'):'')+(n>1?control('latest','최신'):''):'')+'</div>';
 if(n<0)return nav;
 const rows=items.slice(start,end).map(draw).join('');
 return changes?nav+rows:group('flow-'+(owner.uid||owner.key),'작업 기록 · '+total,'<ol class="taskFlow">'+rows+'</ol>'+(total>size?nav:''))
}
function refreshInspector(){
 refreshRequests();
 const panel=$('.work[data-active="0"] .liveInspector');
 if(!panel||!cur().provider)return;
 // A prompt edit changes only one text node. Keep the controls, permission
 // choices and previously expanded sections in place while it changes.
 const slot={},html=projectInspector(slot),changed=panel.renderedInspector!==html;
 if(changed){
  patchLiveContent(panel,html);panel.renderedInspector=html
 }
 const goal=$('.taskGoal',panel);
 if(goal.textContent!==slot.text)goal.textContent=slot.text;
 else if(!changed)return;
 observeGoal()
}
function projectInspector(goalSlot){

 const s=cur(),root=localRoot(s),g=projectFor(s),main=state.sessions[topId()];
 const team=main.team, members=team?.members||[],ids=children(topId());
 let done=0,total=0;
 const jobs=each(ids,i=>{
  const t=state.sessions[i],repo=localRoot(t)?.name||'등록 해제됨';
  const currentMember=members.includes(t.uid);
  const before=(currentMember?t.needs||[]:[]).map(index=>state.sessions.findIndex(x=>x.uid===members[index])).filter(id=>id>=0);
  const note=before.length?before.map(tag).join(', ')+' → ':'';
  const label=workerState(t),warn=['질문 대기','승인 대기','실패','중단'].includes(label);
  const last=t.messages.findLast(m=>!m.me);
  if(currentMember){total++;if(label==='완료')done++}
  const summary=agentMark(t)+'<span class="mono">'+tag(i)+'</span><span class="cut grow" title="'+esc(t.name)+'">'+esc(t.name)+'</span><small class="'+(warn?'gold':statusColor(label))+'">'+(label==='완료'?ic('Check',12):'')+esc(label)+'</small>';
  const detail='<div class="jobInfo"><small>'+esc(note+tag(i)+' · '+agentLabel(t)+' · '+repo)+'</small>'+
   '<p>'+esc((last?.text||t.assignment||t.name).slice(0,240))+'</p>'+
   btn('session:'+i,tag(i)+' 대화 열기 '+ic('ArrowUpRight',12),'flatBtn accent',t.name)+
   (t.worktree&&!desktop.child&&modeOf(s)>=2&&localRoot(t)?.level>=2?
    btn('inspect:workerGit:'+t.uid,ic('GitBranch',12)+' 변경 검토','flatBtn',tag(i)+' · 워크트리 또는 정리된 브랜치 보기'):'')+'</div>';
  return group('inspect-'+t.uid,summary,detail,false,'jobRow')
 });
 const currentTeam=s===main&&team&&(teamBusy(main)||team.error||s.messages.findLast(m=>m.me)?.text===team.goal);
 const planIndex=currentTeam?s.messages.findLastIndex(m=>m.teamPlan):-1;
 const start=planIndex>=0?s.messages.findLastIndex((m,i)=>i<=planIndex&&m.me):s.messages.findLastIndex(m=>m.me);
 const recent=s.messages.slice(Math.max(0,start));
 const request=currentTeam?team.goal:s.messages.findLast(m=>m.me)?.text;
 const status=(currentTeam&&teamPhases[team.phase])||workerState(s);
 const scope=new Set([state.current,topId(),...ids]);
 const requests=localSessionRequests(scope);
 const needs=each(requests,({go,i,item,kind})=>{
  const target=state.sessions[i],repo=localRoot(target)?.name;
  const name=(tag(i)||'메인')+' · '+target.name;
  const context=[remoteUI.machine(),repo,!item.questions&&kind!=='승인 대기'?kind:''].filter(Boolean).join(' · ');
  return taskRequest(go,name,context,item.questions?'답변 대기':'승인 대기')
 });
 const review=desktop.child?'':s.messages.filter(m=>m.changes?.some(c=>!c.status&&reviewIds.has(c.id))).map(m=>sourceButtons(m)).join('');
 const unresolved=each([...scope],i=>{
  const t=state.sessions[i],st=workerState(t);
  if(requests.some(req=>req.i===i)||!['질문 대기','승인 대기'].includes(st))return '';
  return taskRequest('session:'+i,sessionTitle(i),[remoteUI.machine(),localRoot(t)?.name].filter(Boolean).join(' · '),st)
 });
 const alert=(currentTeam&&team.error?'<p class="gold">'+esc(team.error)+'</p>':'')+needs+unresolved+review;
 const settings=desktop.child?ib('dock','PanelRight','도킹하여 설정 열기','flatIc end',14):g?ib('localEdit:'+g.id,'Settings','프로젝트 설정','flatIc end',14):'';
 const progress=total&&currentTeam?done+' / '+total+' 완료':status;
 const current=taskHeader(sessionTitle(state.current),progress,remoteUI.machine(),s.worktree?s.branch:root?.branch,
  inspectorGoal(s,request||'새 대화',goalSlot)+(progress!==status&&status!=='완료'?'<div class="row small">'+dot(statusColor(status))+esc(status)+'</div>':''),settings);
 const steps=[],commands=[];
 for(const m of recent){
  for(const a of m.activity||[]){
   if(a.command!=null&&!a.kind)commands.push(a);
  }
  if(m.workerReport){
   const w=m.workerReport;
   steps.push([[w.worker,w.repo].filter(Boolean).join(' · '),w.status,m.time,w.status==='완료'?'ok':'warn'])
  }else if(m.teamPlan||m.testResult||m.mergeResult||m.teamSummary){
   steps.push([m.teamPlan?'워커 분배':m.testResult?'통합 테스트':m.mergeResult?'병합 결과':'결과 종합',
    m.testResult||m.mergeResult?m.text:'',m.time,m.testResult&&(m.testResult.code!==0||m.testResult.status!=='passed')?'warn':'ok'])
  }else if(m.runId&&!m.me&&!m.streaming){
   steps.push([agentLabel(s),m.error?'오류':runLabels[m.outcome]||'응답 기록',m.time,m.error?'err':'ok'])
  }
 }
 if(currentTeam&&teamBusy(main)&&team.phase==='working'){
  const active=ids.filter(i=>running(state.sessions[i])||workerState(state.sessions[i])==='실행 중');
  if(active.length)steps.push(['진행 중',active.map(i=>tag(i)).join(' · ')])
 }else if(running(s)||currentTeam&&teamBusy(main))steps.push([status,agentLabel(s)]);
 const timeline=inspectorHistory(s,'flow',steps,args=>inspectorStep(...args));
 const reports=recent.flatMap(m=>m.workerReport?.files?.map(path=>({path,report:m.workerReport}))||[]);
 const files=recent.map(m=>changeSummary(m,'inspector')).join('')+
  each(reports,({path,report})=>'<div class="row commandLine">'+ic('FileText',13)+'<span class="cut grow" title="'+esc(path)+'">'+esc(path)+'</span><small>'+esc(report.worker+' · '+(report.repo||'워커 보고'))+'</small></div>');
 const older=s.messages.slice(0,Math.max(0,start)).filter(m=>m.workspaceChanges);
 const previous=inspectorHistory(s,'changes',older,m=>changeSummary(m,'inspector'));
 const logs=each(commands.slice(-5),a=>'<div class="row commandLine">'+ic('Terminal',13)+'<code class="cut grow" title="'+esc(a.command)+'">'+esc(a.command.split('\n')[0])+'</code><small class="'+(a.status==='completed'&&!a.exitCode?'good':'gold')+'">'+esc(commandStatus(a))+'</small></div>');
 const env=g?each(g.roots,r=>'<div class="row setting"><span class="grow cut" title="'+esc(r.path)+'">'+esc(r.name)+'<small class="cut">'+esc(g.roles?.[r.id]||r.path)+'</small></span><small class="fg3">'+(root===r?'실행 '+esc(permissionLevels[modeOf(s)].name)+' · ':'')+'상한 '+esc(levelName(r))+'</small></div>'):'';
 const permissions=root&&!desktop.child?group('env-'+s.uid,'실행 환경과 권한',env+pane('실행 레포','<p class="sourcePath">'+esc(root.path)+'</p>')+
  pane('선택 파일만 사용','<div class="row">'+each([0,1],n=>btn('localModeSet:'+n,permissionLevels[n].name,'softBtn'+(modeOf(s)===n?' selected':''),permissionLevels[n].note))+'</div>')+
  pane('권한 상한 · 폴더의 모든 대화',levelPicker(root,s))):'';
 return '<div class="pad liveInspector">'+(s.parent!==null?btn('parent','메인 대화로 돌아가기','link'):'')+
  current+alert+(jobs?pane('워커',jobs,timeline?btn('inspect:showFlow','워커 흐름 '+ic('ArrowUpRight',12),'flatBtn','작업 기록 펼치기'):String(ids.length)):'')+
  (files||previous?pane('변경 파일',files+previous,root?btn('mode:3','Git 검토','link accent'):''):'')+timeline+(logs?group('commands-'+s.uid,'실행 명령 · '+commands.length,logs):'')+permissions+'</div>'
}
function changePreview(data){
 const rows=text=>text.replace(/\r?\n$/,'').split(/\r?\n/);
 const whole=(text,sign,cls,note)=>'<p class="sourcePath">'+esc(data.name)+' · '+note+'</p><pre class="sourceDiff"><span class="'+cls+'">'+
  rows(text).map(x=>sign+' '+esc(x)).join('\n')+'</span></pre>';
 if(data.op==='create')return whole(data.after,'+','good','새 파일 · '+rows(data.after).length+'행');
 if(data.op==='delete')return whole(data.before,'−','red','삭제 · 승인하면 휴지통으로 이동합니다');
 const a=data.before.split('\n'),b=data.after.split('\n');
 let i=0,j=0;
 while(i<a.length&&i<b.length&&a[i]===b[i])i++;
 while(j<a.length-i&&j<b.length-i&&a[a.length-1-j]===b[b.length-1-j])j++;
 const lines=(arr,sign)=>arr.map(x=>sign+' '+esc(x)).join('\n');
 return '<p class="sourcePath">'+esc(data.name)+' · '+(i+1)+'행부터</p><pre class="sourceDiff">'+
 '<span class="red">'+lines(a.slice(i,a.length-j),'−')+'</span>\n<span class="good">'+lines(b.slice(i,b.length-j),'+')+'</span></pre>'+
 '<details><summary>적용 후 전체 파일</summary><pre class="sourceDiff">'+esc(data.after)+'</pre></details>'
}
async function localAction(action,key,repoId){
 const s=cur(),r=localRoots.find(x=>x.id===key);
 try{
  const g=projectCatalog().find(x=>x.id===key);
  if(action==='localWorkers'){
   const i=Number(key),main=state.sessions[i],fold='workers-'+main.uid;
   state.folds[fold]=!(state.folds[fold]??children(i).includes(state.current));save();
   return main.localId&&localRoot(main)?remoteUI.repaintTree():render()
  }
  if(action==='localCreate'||action==='localEdit'){
   projectEdit={testCommand:g?.testCommand||'',integration:g?.integration||'',caps:{},roles:{...g?.roles},id:g?.id||crypto.randomUUID(),name:g?.name||'',ids:g?g.roots.map(x=>x.id):[],editing:!!g};
   return projectEditor()
  }
  if(action==='localBack'&&projectEdit)return projectEditor();
  if(action==='localStart'&&ui.modal==='projectStart'){
   const root=localRoots.find(x=>x.id===$('#startRepo')?.value);
   const registration=()=>projectCatalog().some(p=>'local/'+p.id===$('#startCheckout')?.dataset.registration&&p.ids.includes(root?.id));
   if(!registration())return toast('프로젝트와 저장소 등록을 다시 확인하세요.');
   if(root){
    const id=crypto.randomUUID(),form=$('#privateSession');
    if(form?.checked){
     if(form.disabled)return;
     form.disabled=true;
     try{await remoteUI.makePrivate(id)}finally{form.disabled=false}
     if(!form.isConnected||!dialog.open||!registration()||$('#startRepo')?.value!==root.id)return
    }
    closeModal();newAgentChat(key,root,id)
   }
   return
  }
  if(action==='localOpen'||action==='localNew'){
   if(!g)return;
   if(action==='localOpen'){
    if(g.id===projectFor(s)?.id){ui.projectCollapsed=!ui.projectCollapsed;return render()}
    const last=state.sessions.findIndex(t=>t.uid===state.lastProjectSession?.[g.id]&&g.ids.includes(t.localId));
    const i=last>=0?last:state.sessions.findLastIndex(t=>g.ids.includes(t.localId)&&t.parent===null);
    if(i>=0)return openSession(i)
   }
   return projectStart(g)
  }
  if(ui.modal==='projectEditor'&&projectEdit&&!repoId){
   const edit=projectEdit;
   edit.name=$('#projectTitle').value.trim();
   edit.testCommand=$('#projectCommand').value.trim();
   for(const el of dialog.querySelectorAll('[data-role]'))edit.roles[el.dataset.role]=el.value.trim();
   if(action==='localRemove'&&r)return localAction('localRemove',key,key);
   if(action==='localCap'&&r){
    const level=Array.from(dialog.querySelectorAll('[data-cap]')).find(el=>el.dataset.cap===key).value;
    return localAction('localLevel',level,key)
   }
   if(action==='localManifest'&&!edit.editing&&!edit.ids.length){
    return loadProjectManifest(edit,await sourceApi('local_projects',{action:'previewManifest'}))
   }
   if(action==='localAdd'){
    const list=await sourceApi('local_projects',{action:'addMany',id:null});
    if(!list?.length)return;
    await refreshRoots();
    if(edit!==projectEdit||ui.modal!=='projectEditor')return;
    for(const info of list){
     if((state.repoGroups||[]).some(x=>x.id!==edit.id&&x.ids.length>1&&x.ids.includes(info.id))){
      toast(info.name+' · 다른 프로젝트에 등록된 레포입니다.');continue
     }
     if(!edit.ids.includes(info.id))edit.ids.push(info.id);
     if(!edit.name&&list.length===1)edit.name=info.name
    }
   }else if(action==='localAttach'&&r&&!edit.ids.includes(key))edit.ids.push(key);
   else if(action==='localDetach')edit.ids=edit.ids.filter(id=>id!==key);
   else if(action==='localLead')edit.ids=[key,...edit.ids.filter(id=>id!==key)];
   else if(action==='localSave'){
    if(edit.ids.some(id=>edit.caps[id]!=null&&edit.caps[id]!==localRoots.find(r=>r.id===id)?.level))return toast('변경한 권한을 적용하거나 기존 값으로 되돌리세요.');
    if(!edit.name||!edit.ids.length)return toast('프로젝트 이름과 레포를 지정하세요.');
    if(!edit.preview&&edit.ids.some(id=>!localRoots.some(r=>r.id===id)))return toast('레포 등록을 다시 확인하세요.');
    const prior=projectCatalog().find(x=>x.id===edit.id);
    if([...edit.ids,...(prior?.ids||[])].some(projectInUse))return toast('진행 중인 작업이 끝난 뒤 변경하세요.');
    const others=(state.repoGroups||[]).filter(x=>x.id!==edit.id&&!(x.ids.length===1&&edit.ids.includes(x.ids[0])));
    if(others.some(x=>x.ids.some(id=>edit.ids.includes(id))))return toast('다른 프로젝트와 레포가 겹칩니다.');
    if(edit.preview){
     await sourceApi('local_projects',{action:'applyManifest',id:edit.preview.token});
     await refreshRoots();
     if(edit!==projectEdit||ui.modal!=='projectEditor')return;
     if(edit.ids.some(id=>!localRoots.some(r=>r.id===id)))throw Error('등록한 레포를 확인할 수 없습니다.')
    }
    const saved={id:prior&&prior.id===prior.roots[0].id&&!edit.ids.includes(prior.id)?crypto.randomUUID():edit.id,name:edit.name,ids:edit.ids,roles:edit.roles,testCommand:edit.testCommand,integration:edit.integration};
    saved.registeredAt=prior?.registeredAt||Date.now();
    state.repoGroups=[...others,saved];projectEdit=null;syncConnections();save();update();
    if(!edit.editing)return localAction('localNew',saved.id);
    return
   }else return;
   return projectEditor()
  }
  if(action==='localRemove'&&r)return modal('removeProject','폴더 등록 해제','<p class="sourcePath">'+esc(r.path)+'</p><p>원본 파일과 대화 기록은 남고 미승인 제안은 만료됩니다.</p>'+btn('localBack','돌아가기','flatBtn')+btn('localForget:'+key,'등록 해제','primary act'));
  if(action==='localForget'&&r){
   if(projectInUse(key))return toast('응답이 끝난 뒤 등록을 해제하세요.');
   await sourceApi('local_projects',{action:'remove',id:key});
   state.repoGroups=(state.repoGroups||[]).map(g=>({...g,ids:g.ids.filter(id=>id!==key)})).filter(g=>g.ids.length);save();
   fileTrees.delete(key);
   for(const t of state.sessions.filter(t=>t.localId===key)){
    pickedFiles.delete(t.uid);sessionModes.delete(t.uid);delete t.restrictedMode;planSessions.delete(t.uid);
    for(const m of t.messages)for(const c of m.changes||[])reviewIds.delete(c.id)
   }
   await refreshRoots();if(projectEdit&&ui.modal==='removeProject'){projectEdit.ids=projectEdit.ids.filter(id=>id!==key);render();return projectEditor()}return update()
  }
  if(!s.localId&&!repoId)return;
  const scope={project:s.localId,session:s.uid};
  if(action==='localPick'){
   if(picking)return;
   let pick;picking=true;
   try{pick=await sourceApi('pick_sources',scope)}finally{picking=false}
   if(pick){
    pickedFiles.set(s.uid,pick);
    if(cur()!==s||remoteUI.current())return;
    if(agentOn(s)){
     s.draft+=(s.draft&&!/\s$/.test(s.draft)?' ':'')+pick.files.map(path=>'@'+JSON.stringify(path)).join(' ')+' ';
    }
    update()
   }
   return
  }
  if(action==='localClear'){pickedFiles.delete(s.uid);return update()}
  if(action==='localLevel'||action==='localRaise'){
   const level=Number(key),root=repoId?localRoots.find(t=>t.id===repoId):localRoot(s);
   if(!root||!Number.isInteger(level)||!(level in permissionLevels)||level===root.level)return;
   if(projectInUse(root.id))return toast('응답이 끝난 뒤 권한을 바꾸세요.');
   if(action==='localLevel'&&level>root.level){
    // The ceiling is shared: say what happens to this and the other conversations.
    const others=state.sessions.filter(t=>t.localId===root.id&&(repoId||t!==s)).length;
    const scope=(repoId?'':'이 대화는 이 모드로 실행합니다. ')+(others?(repoId?'이 레포의 대화 ':'이 폴더의 다른 대화 ')+others+'개는 지금 모드를 유지하고, 이 모드까지 고를 수 있게 됩니다.':'');
    return modal('raiseLevel',root.name+' · 권한 올리기','<p class="sourcePath">'+esc(root.path)+'</p><p><b>상한 '+esc(permissionLevels[level].name)+'</b></p><p>'+esc(permissionLevels[level].note)+'</p>'+
     (scope?'<p>'+esc(scope)+'</p>':'')+
     (level===5?'<p class="gold">폴더 밖 파일 수정, 네트워크 접근, 삭제가 승인 없이 일어날 수 있습니다.</p>':'')+
     (level>=2?'<p>에이전트가 이 폴더의 파일을 직접 읽을 수 있고, 읽은 내용은 에이전트 공급자에게 전달됩니다. 읽기는 프로젝트 폴더로 제한되지 않습니다. 비밀 파일이 있는 폴더라면 올리지 마세요.</p><p>'+esc(remoteUI.machine())+'의 에이전트 설정(규칙·훅·플러그인·MCP 서버)이 그대로 적용됩니다. 설정의 허용 규칙에 맞는 명령은 승인 요청 없이 실행될 수 있습니다.</p><p class="gold">승인한 명령은 '+esc(remoteUI.machine())+'에서 실제로 실행되고, 승인한 파일 변경은 바로 디스크에 반영됩니다. 명령 실행으로 바뀐 파일은 휴지통으로 되돌릴 수 없습니다.</p>':
      '<p>이 폴더의 모든 대화에서 입력창의 실행 모드로 변경 제안을 고를 수 있습니다. 변경은 승인하기 전까지 디스크에 반영되지 않습니다.</p>')+
     '<div class="row">'+btn(repoId?'localBack':'close','취소','softBtn')+btn('localRaise:'+level+(repoId?':'+repoId:''),'권한 올리기','primary act end')+'</div>')
   }
   if(action==='localRaise'&&ui.modal!=='raiseLevel')return;
   await sourceApi('local_projects',{action:'level',id:root.id,level});
   for(const t of state.sessions.filter(t=>t.localId===root.id)){
    if(level<2)planSessions.delete(t.uid);
    const current=modeOf(t);
    setMode(t,current>level?defaultMode(level):current);
    if(level>=1)continue;
    for(const m of t.messages)for(const c of m.changes||[])reviewIds.delete(c.id)
   }
   // Raising happens from the composer, so it also picks that mode here.
   if(action==='localRaise'&&!repoId)setMode(s,level);
   save();
   if(repoId){await refreshRoots();delete projectEdit.caps[repoId];projectEditor();return toast(root.name+' · 권한 '+permissionLevels[level].name)}
   await refreshRoots();update();return toast(root.name+' · 권한 '+permissionLevels[level].name)
  }
  if(action==='localDir'||action==='localFile')key=decodeURIComponent(key);
  if(action==='localDir'){
   const t=treeOf(s.localId);
   t.open.has(key)?t.open.delete(key):t.open.add(key);
   return render()
  }
  if(action==='localRefresh'){
   const path=$('.localFiles .fileRead')?.dataset.key;
   refreshFileTree(s.localId);
   if(path)await openFilePreview(s,path);
   return
  }
  if(action==='localFile'){
   // One request at a time keeps the native token in step with the view.
   if(picking)return;
   const prev=pickedFiles.get(s.uid),files=(prev?.files||[]).filter(f=>f!==key);
   if(files.length===(prev?.files.length||0)){
    if(files.length>=8)return toast('한 번에 최대 8개 파일까지 선택할 수 있어요.');
    files.push(key)
   }
   if(!files.length){pickedFiles.delete(s.uid);return render()}
   picking=true;
   try{
    const pick=await sourceApi('select_sources',{...scope,files});
    pickedFiles.set(s.uid,pick)
   }finally{picking=false}
   return render()
  }
  if(action==='localPreview')return openFilePreview(s,key);
  if(action==='localPreviewBack'){
   const box=$('.localFiles[data-preview="true"]');
   if(!box)return;
   const target=$('.fileLine.active .fileNode',box);
   $('.fileRead',box)?.remove();markPreview(box);
   (target?.offsetWidth?target:$('.fileSearch,[data-go="filterFiles"]',box))?.focus({preventScroll:true});return
  }
  if(action==='localMention'){
   if(!localRoot(s)||!agentOn(s))return;
   s.draft+=(s.draft&&!/\s$/.test(s.draft)?' ':'')+'@'+JSON.stringify(decodeURIComponent(key))+' ';
   ui.expanded=false;ui.mobileTool=false;
   render();return focusDraft()
  }
  if(action==='localModes'){
   const anchor=document.querySelector('[data-go="localModes"]');
   return localRoot(s)&&anchor&&modeMenu(s,anchor)
  }
  if(action==='localModeSet'){
   const n=Number(key),root=localRoot(s);
   if(!root||!Number.isInteger(n)||!(n in permissionLevels))return;
   if(running(s)||s.workerWaiting||teamBusy(s))return toast('응답이 끝난 뒤 전환하세요.');
   if(n>root.level)return localAction('localLevel',String(n));
   setMode(s,n);save();update();return focusDraft()
  }
  if(action==='localPlan'){
   if(running(s)||s.workerWaiting||teamBusy(s))return toast('응답이 끝난 뒤 전환하세요.');
   planSessions.has(s.uid)?planSessions.delete(s.uid):planSessions.add(s.uid);
   remoteUI.changed();return update()
  }
  if(action==='localAnswer'){
   const q=pendingQuestion(s),[i,j]=key.split('.').map(Number),x=q?.questions[i],o=x?.options[j];
   if(!o)return;
   const draft=questionDrafts.get(q.id)||{};
   draft[x.id]=draft[x.id]===o.label?undefined:o.label;
   questionDrafts.set(q.id,draft);return render()
  }
  if(action==='localReply'||action==='localSkip'){
   const q=pendingQuestion(s);
   if(!q||q.id!==key||liveRuns.get(s.uid)?.id!==s.run?.id)return;
   const draft=questionDrafts.get(q.id)||{},answers={};
   if(action==='localReply')for(const x of q.questions){
    const typed=document.querySelector('[data-question="'+CSS.escape(x.id)+'"]')?.value.trim();
    const value=typed||draft[x.id];
    if(value)answers[x.id]=[value]
   }
   if(action==='localReply'&&!Object.keys(answers).length)return toast('답을 고르거나 입력하세요.');
   await localHost().command('answer',{run:q.delegatedFor?.owner===s.run.id?q.delegatedFor.child:s.run.id,id:q.id,decision:action==='localReply'?{answers}:'decline'});
   // Secret answers are not kept in the conversation.
   q.answers=Object.fromEntries(Object.entries(answers).map(([k,v])=>[k,q.questions.find(x=>x.id===k)?.isSecret?['••••']:v]));
   approvalIds.delete(q.id);q.status='응답 전달 중';
   return update()
  }
  if(action==='localAccept'||action==='localDecline'){
   if(!approvalIds.has(key)||liveRuns.get(s.uid)?.id!==s.run?.id)return;
   const ask=s.messages.flatMap(m=>m.activity||[]).find(x=>x.id===key);
   await localHost().command('answer',{run:ask?.delegatedFor?.owner===s.run.id?ask.delegatedFor.child:s.run.id,id:key,decision:action==='localAccept'?'accept':'decline'});
   // The native side confirms with a resolved event; hide the buttons meanwhile.
   approvalIds.delete(key);if(ask&&!ask.status)ask.status='응답 전달 중';
   return render()
  }
  const change=s.messages.flatMap(m=>m.changes||[]).find(c=>c.id===key);
  if(!change||!reviewIds.has(key))return;
  const request={...scope,id:key};
  if(action==='localView'){
   const view=await sourceApi('review_source',{...request,action:'view'});
   if(cur()!==s)return;
   return modal('sourceReview','변경 검토','<p class="sourcePath">'+esc(localRoot(s)?.path||'')+'</p>'+changePreview(view)+
    '<div class="row">'+btn('localReject:'+key,'거절','softBtn')+btn('localApply:'+key,changeKind(view).apply,'primary act end')+'</div>',true)
  }
  if(!['localApply','localReject'].includes(action)||ui.modal!=='sourceReview')return;
  const apply=action==='localApply';
  await sourceApi('review_source',{...request,action:apply?'apply':'reject'});
  reviewIds.delete(key);change.status=apply?changeKind(change).done:'거절됨';
  if(apply){
   // The disk changed: reload the tree, and stop sending a deleted file.
   refreshFileTree(s.localId);
   const pick=pickedFiles.get(s.uid);
   if(change.op==='delete'&&pick?.files.includes(change.name)){
    const files=pick.files.filter(f=>f!==change.name);
    if(!files.length)pickedFiles.delete(s.uid);
    else try{pickedFiles.set(s.uid,await sourceApi('select_sources',{...scope,files}))}
    catch{pickedFiles.delete(s.uid)}
   }
  }
  update();toast(change.name+' · '+change.status)
 }catch(err){
  if(dialog.open)(dialog.querySelector('.settingsBody')||dialog.querySelector('.dialogContent')).insertAdjacentHTML('afterbegin','<p class="red">'+esc(String(err))+'</p>');
  else toast(String(err))
 }
}
