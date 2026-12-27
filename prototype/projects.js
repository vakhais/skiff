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
 liveBrowser.checkRoots(localRoots);editors.check();
 remoteUI.changed()
}
const nativeProjects=()=>desktop.enabled&&!desktop.child;
// Whether requests of paired computers may use all of its repositories. Kept
// beside the project, which v0.4.2 saves without what it does not know, and
// only for the repositories it was chosen with: that version can add others.
const remoteTeamOn=g=>g.remoteTeam===true||!!state.remoteTeams?.[g.id]&&g.ids.every(id=>state.remoteTeams[g.id].includes(id));
function projectCatalog(){
 const assigned=new Set(),groups=[];
 for(const g of state.repoGroups||[]){
  const roots=g.ids.map(id=>localRoots.find(r=>r.id===id)).filter(r=>r&&!assigned.has(r.id)&&assigned.add(r.id));
  if(roots.length)groups.push({...g,roots,remoteTeam:remoteTeamOn(g)})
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
// Keep the unsaved registration in this window only, including the picker
// token and live controls. Hiding a tab never registers a folder.
let projectEdit=null,registrationDraft=null;
const projectOpen=edit=>!!edit&&projectEdit===edit&&!!$('.repoEditor');
function projectTab(){
 const label=projectEdit?.editing?'프로젝트 설정':'프로젝트 추가';
 return viewTab('localFocus',ic('Folder',14)+'<span>'+label+'</span>',!!projectEdit,label,{cls:'projectTab',close:ib('localCancel','X',label+' 닫기','flatIc',13)})
}
function closeProjectPage(discard=true){
 if(!projectEdit)return;
 if(!discard&&!projectEdit.editing){
  registrationDraft=projectEdit;
  registrationDraft.scroll=projectEdit.page?.scrollTop||0
 }
 projectEdit=null
}
function leaveProjectPage(){
 const edit=projectEdit;
 if(!edit)return;
 closeProjectPage(true);render();
 const button=$('.tree [data-go="'+(edit.editing?'localEdit:'+CSS.escape(edit.id):'localCreate')+'"]');
 if(button?.getClientRects().length)button.focus({preventScroll:true});
 else focusDraft()
}
function projectDetail(edit,body){
 const first=!edit.page;
 if(first){
  closeSettings();closePop();
  ui.drawer=ui.botDrawer=ui.expanded=ui.mobileTool=false;
  edit.page=document.createElement('section');
  edit.page.id='projectPage';edit.page.className='scroll';edit.page.dataset.keep='project';
  edit.page.setAttribute('aria-label',edit.editing?'프로젝트 설정':'프로젝트 추가');
  render()
 }
 const page=edit.page,top=page.scrollTop,hadName=!!$('#projectTitle',page);
 const prior=page.contains(document.activeElement)&&document.activeElement.dataset.go;
 page.innerHTML=body;
 page.scrollTop=top;
 if(first)$('.appbar .projectTab')?.scrollIntoView({block:'nearest',inline:'nearest'});
 const name=$('#projectTitle',page);
 if(first||hadName!==!!name)(name||$('[data-go="localAdd"]',page))?.focus();
 else if(prior)($('[data-go="'+CSS.escape(prior)+'"]',page)||$('[data-go="localAdd"]',page))?.focus({preventScroll:true});
 return page
}
const inOtherProject=(id,own)=>(state.repoGroups||[]).some(x=>x.id!==own&&x.ids.length>1&&x.ids.includes(id));
// A previewed repository is not registered yet, or is with the values it had.
const projectRepo=(edit,id)=>edit.preview?.repos.find(r=>r.id===id)||localRoots.find(r=>r.id===id);
// What applies once saved. Of a registered one only what the host already has.
const projectCap=(edit,r)=>r.registered===false?edit.caps[r.id]??r.level:r.level;
function projectCaps(edit){
 const count=new Map();
 for(const id of edit.ids){
  const r=projectRepo(edit,id),n=r&&projectCap(edit,r);
  if(r)count.set(n,(count.get(n)||0)+1)
 }
 return [...count].sort((a,b)=>b[0]-a[0]).map(([n,k])=>permissionLevels[n].name+(count.size>1?' '+k+'개':'')).join(' · ')
}
function readProjectEditor(edit){
 edit.name=$('#projectTitle')?.value.trim()??edit.name;
 edit.testCommand=$('#projectCommand')?.value.trim()??edit.testCommand;
 edit.testsOpen=$('[data-project-tests]')?.open??edit.testsOpen;
 edit.existingOpen=!!$('[data-project-existing]')?.open;
 edit.remoteTeam=!!$('#projectRemote')?.checked;
 for(const el of $('.repoEditor').querySelectorAll('[data-role]'))edit.roles[el.dataset.role]=el.value.trim();
 edit.unfolded=[...$('.repoEditor').querySelectorAll('[data-repo-more]')].filter(el=>el.open).map(el=>el.dataset.repoMore)
}
// The folders of a native picker. They are not registered until Save, and
// equal names stay separate repositories.
function addProjectFolders(edit,preview){
 if(!preview||!projectOpen(edit))return;
 edit.preview=preview;
 for(const id of preview.picked){
  if(edit.ids.includes(id))continue;
  if(inOtherProject(id,edit.id))toast(projectRepo(edit,id).name+' · 다른 프로젝트에 등록된 레포입니다.');
  else edit.ids.push(id)
 }
 if(!edit.ids.length)edit.preview=null;
 else if(!edit.name){
  const names=new Set(projectCatalog().map(g=>g.name)),base=preview.name.slice(0,76);
  edit.name=base;
  for(let n=2;names.has(edit.name);n++)edit.name=base+' '+n
 }
 projectEditor()
}
// Preview metadata from a native picker. No path is accepted from the
// renderer, and the existing registration is untouched until Save.
function loadProjectManifest(edit,preview){
 if(!preview||!projectOpen(edit))return;
 if(edit.ids.length||edit.editing)throw Error('빈 프로젝트에서 구성을 불러오세요.');
 const repos=preview.repos;
 if(repos.some(r=>inOtherProject(r.id)))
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
 const choices=localRoots.filter(r=>!g.ids.includes(r.id)&&!inOtherProject(r.id,g.id));
 // A new project changes nothing before it is saved: a new repository may start
 // lower, and a registered one keeps its ceiling.
 const repository=(r,i)=>{
  const id=esc(r.id),name=esc(r.name),cap=g.caps[r.id]??r.level,fresh=r.registered===false;
  const levels=fresh?capChoices(r.level).filter(n=>n<=r.level):capChoices(cap);
  return '<section class="repoEntry"><div class="row wrap">'+ic('Folder',14)+'<b class="cut">'+name+'</b>'+
   (i===0?'<span class="repoDefault row">'+ic('Check',13)+'기본 레포</span>':btn('localLead:'+id,'기본으로 설정','flatBtn'))+
   '<span class="end"></span>'+(g.editing?btn('localDetach:'+id,'분리','flatBtn','폴더와 대화를 유지하고 단일 프로젝트로 분리')+
   ib('localRemove:'+id,'Trash2',remoteUI.machine()+'에서 폴더 등록 해제','flatIc'):btn('localDetach:'+id,'제외','flatBtn'))+'</div>'+
   '<div class="mono fg3 repoPath">'+esc(r.path)+'</div>'+
   '<details class="group" data-repo-more="'+id+'"'+(g.unfolded?.includes(r.id)?' open':'')+'><summary>'+ic('ChevronRight',13,'caret')+'역할·권한<span class="end" data-cap-now>'+esc(permissionLevels[projectCap(g,r)].name)+'</span></summary>'+
   '<div class="repoFields"><label>역할<input data-role="'+id+'" placeholder="예: 결제 API와 인증" maxlength="120" value="'+esc(g.roles[r.id]||'')+'"></label>'+
   (g.editing||fresh?'<label>권한 상한<select data-cap="'+id+'">'+each(levels,n=>'<option value="'+n+'"'+(n===cap?' selected':'')+'>'+esc(permissionLevels[n].name)+'</option>')+'</select></label>':'')+
   (g.editing?btn('localCap:'+id,'즉시 적용','softBtn','이 레포의 권한만 바로 변경',cap===r.level?'disabled':''):'')+'</div>'+
   '<small class="fg3" data-cap-note>'+esc(permissionLevels[cap].note)+'</small></details></section>'
 };
 if(dialog.open)closeModal();
 const empty=!g.ids.length&&!g.editing;
 const page=projectDetail(g,'<div class="repoEditor">'+
  '<header class="row"><h2>'+(g.editing?'프로젝트 설정':'프로젝트 추가')+'</h2><span class="row fg3">'+ic('Monitor',13)+'<span class="cut">'+esc(remoteUI.machine())+'</span></span></header>'+
  (empty?'<div class="projectSources">'+
   btn('localAdd',ic('Folder',15)+'폴더 선택<small class="end">여러 폴더 선택 가능</small>'+ic('ChevronRight',13),'navRow','프로젝트에 추가할 레포 폴더 선택')+
   btn('localManifest',ic('FileText',15)+'구성 불러오기<small class="end">skiff.project.json</small>'+ic('ChevronRight',13),'navRow','skiff.project.json 선택')+'</div>':
   '<label>프로젝트 이름<input id="projectTitle" maxlength="80" placeholder="폴더 이름 사용" value="'+esc(g.name)+'"></label>'+
   '<div class="row wrap"><b>레포지토리 <span class="fg3">'+g.ids.length+'</span></b>'+
   (g.preview?btn('localReset','다시 선택','flatBtn'):'')+
   btn('localAdd',ic('Plus',13)+' 폴더 추가','flatBtn end','여러 폴더 선택 가능')+'</div>'+
   '<div>'+each(g.ids,(id,i)=>repository(projectRepo(g,id),i))+'</div>')+
  (choices.length?'<details class="group" data-project-existing'+(g.existingOpen?' open':'')+'><summary>'+ic('ChevronRight',13,'caret')+'기존 레포 연결</summary>'+each(choices,r=>'<div class="row setting">'+ic('Folder',13)+'<span class="grow cut" title="'+esc(r.path)+'">'+esc(r.name)+'<small class="cut">'+esc(r.path)+'</small></span>'+btn('localAttach:'+r.id,'추가','flatBtn')+'</div>')+'</details>':'')+
  (empty?'':'<details class="group" '+(g.testsOpen??!!g.integration?'open':'')+' data-project-tests><summary>'+ic('ChevronRight',13,'caret')+'통합 테스트 설정</summary><label>기본 레포에서 실행할 명령<input id="projectCommand" maxlength="1200" placeholder="node scripts/integration.js" value="'+esc(g.testCommand)+'"></label><small class="fg3">멀티 레포 자동 병합에 필요합니다. PATH의 실행 파일을 직접 실행합니다. 인수에 공백이 있으면 JSON 배열을 사용하세요. SKIFF_REPOS에 레포별 경로가 전달됩니다. 첫 실행 시 로컬 실행 권한을 확인합니다.</small>'+
  (g.ids.length>1?'<label class="row"><input type="checkbox" id="projectRemote" '+(g.remoteTeam?'checked':'')+'>연결된 컴퓨터의 요청도 여러 레포에서 실행</label>':'')+
  (g.integration?'<p class="small">이전 지침 (자동 실행 안 함)</p><div class="repoPath">'+esc(g.integration)+'</div>':'')+'</details>'+
  (g.editing?projectEnvironments.group(g.ids.map(id=>localRoots.find(r=>r.id===id)).filter(Boolean),g)+projectAssignments.group(g)+projectNotes.group(g):'')+
  (g.ids.length>1?'<div class="row wrap fg3">권한 상한 <span data-cap-all>'+esc(projectCaps(g))+'</span></div>':'')+
  (g.editing?'<small class="fg3">폴더 등록과 권한 변경은 즉시 적용됩니다.</small>':'<small class="fg3">자동 승인에서는 에이전트가 파일을 수정하고 명령을 실행할 수 있습니다.</small>')+
  '<div class="row repoFooter">'+btn('localCancel',g.editing?'닫기':'취소','flatBtn')+btn('localSave',g.editing?'변경 저장':'저장 후 새 대화','primary act end')+'</div>')+'</div>');
 projectEnvironments.mount(page);
 projectNotes.mount(page,g);
 projectAssignments.mount(page,g);
 for(const el of $('.repoEditor').querySelectorAll('[data-cap]'))el.onchange=()=>{
  const root=projectRepo(g,el.dataset.cap),entry=el.closest('.repoEntry'),apply=entry.querySelector('[data-go^="localCap:"]');
  g.caps[root.id]=Number(el.value);
  entry.querySelector('[data-cap-note]').textContent=permissionLevels[el.value].note;
  entry.querySelector('[data-cap-now]').textContent=permissionLevels[projectCap(g,root)].name;
  const summary=page.querySelector('[data-cap-all]');
  if(summary)summary.textContent=projectCaps(g);
  if(apply)apply.disabled=root.level===Number(el.value)
 }
}
// Local registration, remote target and logical project IDs are deliberately
// distinct. Resolve the machine *before* showing its repositories/providers.
function projectStart(g){
 const project=explorerModel().forLocal(g.id);
 if(project)newChat.open(project,'local')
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
 newChat.refresh()
}
function workerToggle(action,open,states){
 const count=(name,test,cls)=>{const n=states.filter(test).length;return n?[name+' '+n,cls]:null};
 const marks=[count('승인 대기',v=>v==='승인 대기','gold'),count('질문 대기',v=>v==='질문 대기','gold'),count('실패',v=>v==='실패','red'),count('재시도',v=>/재시도/.test(v),'gold')].filter(Boolean);
 const label='워커 '+states.length;
 return btn(action,ic(open?'ChevronDown':'ChevronRight',12)+'<span class="grow">'+label+'</span>'+(marks.length?'<small class="'+marks[0][1]+'">'+marks[0][0]+'</small>':''),
  'treeItem workerToggle',label+(open?' 접기':' 보기')+(marks.length?' · '+marks.map(m=>m[0]).join(' · '):''),'aria-expanded="'+open+'"')
}
// Workers stay behind one row until all of them are done; their tab shows them.
function sessionBranch(i,cursor=state.current){
 const main=state.sessions[i],kids=children(i).filter(id=>!verificationOf(main,state.sessions[id]));
 if(kids.every(id=>workerState(state.sessions[id])==='완료'))return liveTreeRow(i,cursor,true);
 const expanded=!!state.folds['workers-'+main.uid];
 return liveTreeRow(i,cursor,!expanded)+workerToggle('localWorkers:'+i,expanded,kids.map(id=>workerState(state.sessions[id])))+
  (expanded?each(kids,id=>liveTreeRow(id,cursor)):'')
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
  return skiffMenus.list($('[data-go="explorer:filter"]'),[...hosts].map(([id,name])=>({
   label:name,icon:id&&id!=='local'?'Server':'Monitor',go:'explorer:host:'+encodeURIComponent(id)
  })),{name:'실행 컴퓨터',choice:true,selected:[...hosts.keys()].indexOf(explorerHost||''),width:212})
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
 if(op==='start')return newChat.open(g,explorerHost);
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
function explorerRow(go,mark,title,host,detail,on,status='',remote=false,time='',privateChat=false,unread=false,extra=''){
 const activity=/^(?:완료|대기)$/.test(status)?'':status||'';
 const badge=activity==='실행 중'?'<i class="spin" role="img" aria-label="실행 중"></i>':activity?'<small class="sessionState '+statusColor(activity)+'">'+esc(activity)+'</small>':'';
 const lock=privateChat?ic('Lock',12,'gold'):'';
 const tail=!activity&&time?'<small class="sessionTime">'+esc(time)+'</small>':'';
 const label=remote?'<span class="row sessionHost"><span class="cut">'+esc(host)+'</span></span>':'';
 return btn(go,(unread?'<i class="unreadDot" role="img" aria-label="안 읽은 결과"></i>':'')+'<span class="row sessionLine"><span class="cut grow">'+esc(title)+'</span>'+lock+badge+extra+tail+'</span>'+
   '<span class="row sessionExtra">'+label+'<span class="cut grow">'+esc(detail)+'</span>'+mark+'</span>',
   'treeItem sessionEntry'+(unread||asksUser(activity)?' strong':'')+selected(on),[title,host,detail,activity,unread?'안 읽은 결과':'',time].filter(Boolean).join(' · '),on?'aria-current="true"':'')
}
function sessionTime(s){
 return s.messages.findLast(m=>m.time)?.time||s.storedTime||''
}
function liveTreeRow(i,cursor,folded=false){
 const t=state.sessions[i],on=(i===cursor||folded&&state.sessions[cursor]?.parent===i)&&!projectHome()&&!remoteUI.current();
 if(t.parent!==null)return btn('session:'+i,dot(statusColor(t.status))+agentMark(t)+'<span class="workerTag">'+tag(i)+'</span><span class="cut">'+esc(t.name)+'</span><small class="end">'+esc(workerState(t))+'</small>','treeItem childWorker'+selected(on),agentLabel(t)+' · '+t.name,on?'aria-current="true"':'');
 const root=localRoot(t),detail=[root?.name,root?root.branch:agentLabel(t)].filter(Boolean).join(' · ');
 const hidden=remoteUI.isPrivate(t);
 return explorerRow('session:'+i,agentMark(t),t.name,remoteUI.machine(),detail+(hidden?' · 비공개':''),on,
  teamBusy(t)?(t.team.phase==='decision'?'판단 대기':testDecisions.has(t.team)?'승인 대기':'실행 중'):workerState(t),false,sessionTime(t),hidden,chatMarks.unread(t.uid))
}
function localTree(cursor=state.current){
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
    [r.repo||r.name,r.branch].filter(Boolean).join(' · '),peer?.key===remoteUI.keyOf(r),
    r.status===teamPhases.approval?'승인 대기':r.status,!!r.peer,r.time,false,chatMarks.unread(remoteUI.keyOf(r)));
  const branch=r=>{
   const kids=rooms.filter(k=>k.peer===r.peer&&k.parent===r.id&&!k.verification&&k.status!=='완료');
   if(!kids.length)return row(r);
   const token='remote/'+remoteUI.keyOf(r),open=explorerFolds.get(token)??kids.some(k=>peer?.key===remoteUI.keyOf(k));
   return row(r)+workerToggle('explorer:children:'+encodeURIComponent(token),open,kids.map(k=>k.status))+
    (open?each(kids,(k,i)=>btn('peer:room:'+remoteUI.keyOf(k),providerMark(k.provider)+'<span class="workerTag">'+esc(k.worker||'W'+(i+1))+'</span><span class="cut">'+esc(k.name)+'</span><small class="end">'+esc(remoteUI.statusOf(k)||'')+'</small>','treeItem childWorker'+selected(peer?.key===remoteUI.keyOf(k)),k.host+' · '+k.name,peer?.key===remoteUI.keyOf(k)?'aria-current="true"':'')):'')
  };
  const mains=rooms.filter(r=>!r.parent&&!archived.has(remoteUI.keyOf(r)));
  return '<section class="projectNode'+(current?' activeProject':'')+'"><div class="row projectRow">'+
    btn('explorer:fold:'+key,ic(expanded?'ChevronDown':'ChevronRight',12,'projectCaret')+'<span class="cut">'+esc(g.name)+'</span><span class="projectCount">'+(chats.length+mains.length)+'</span>','projectLink grow',g.name,'aria-expanded="'+expanded+'"')+
    (localHere?ib('localEdit:'+g.local.id,'Settings','프로젝트 설정 · '+remoteUI.machine(),'flatIc',13):'')+
    (hasPeers?ib('explorer:links:'+key,'Link2',suggest?'공통 저장소가 있어요 · 연결 추천':'그룹화 설정','flatIc'+(suggest?' accent':''),14):'')+
    ib('explorer:start:'+key,'Plus','새 대화','flatIc',14)+'</div>'+
    (expanded&&suggest?btn('explorer:links:'+key,ic('Link2',12)+'공통 저장소 · 연결 추천','flatBtn accent'):'')+
    (expanded?'<div class="sessionList">'+each(chats,i=>sessionBranch(i,cursor))+each(mains,branch)+'</div>':'')+'</section>'
 });
 return '<div class="projectList liveProjects"><div class="row projectHeading">프로젝트'+btn('explorer:filter',(explorerHost?'<span class="cut">'+esc(filter||'오프라인')+'</span>':'')+ic('ListFilter',14),(explorerHost?'flatBtn accent':'flatIc')+' end','컴퓨터로 거르기 · '+(explorerHost?filter||'오프라인':'모든 컴퓨터'))+ib('localCreate','Plus','프로젝트 추가','flatIc',14)+'</div>'+
  (rows||'<p class="small">'+(explorerHost?'이 컴퓨터에 표시할 프로젝트가 없어요.':'프로젝트를 추가해 대화를 시작하세요.')+'</p>')+'</div>'
}
function conversationArchive(){
 if(!nativeProjects())return '';
 const archived=archivedChats();
 const peers=remoteUI.rooms().filter(r=>r.peer&&!r.parent&&(!explorerHost||explorerHost===r.peer)&&archived.has(remoteUI.keyOf(r)));
 const loose=explorerHost&&explorerHost!=='local'?[]:state.sessions.map((t,i)=>t.parent===null&&(t.localId?!localRoot(t)||archived.has(t.uid):t.provider)?i:-1).filter(i=>i>=0);
 const here=!projectHome()&&!remoteUI.current()&&loose.includes(topId())?'<span class="foldCurrent cut">'+esc(cur().name)+'</span>':'';
 const examples=explorerHost?'':group('examples','예시 프로젝트',each(projects,(_,p)=>projectNode(p)));
 return group('archive',ic('Archive',14)+'대화 보관함'+here+'<span class="end projectCount">'+(loose.length+peers.length||'')+'</span>',
  '<div class="sessionList">'+each(loose,i=>sessionBranch(i))+each(peers,r=>explorerRow('peer:room:'+remoteUI.keyOf(r),providerMark(r.provider),remoteUI.title(r),r.host,r.repo,remoteUI.current()?.key===remoteUI.keyOf(r),r.status,true,r.time,false,chatMarks.unread(remoteUI.keyOf(r))))+examples+'</div>',false,'conversationArchive')
}
// Folder listings carry names only. File contents leave the PC only when a
// message is sent with the session's selection.
const fileTrees=new Map(),openFolders=new Map();
let picking=false;
// The conversation whose files are asked for. Where they are, or what is kept
// of them, the host says. With chosen files it is the registered folder.
const seatOf=s=>agentOn(s)?{session:s.uid,owner:places.owner(s).uid,worker:s.parent!=null,team:!!s.worktree}:null;
// A tree is of one conversation. Which folders are open is of the project.
const treeKey=s=>s.localId+'|'+s.uid;
function treeOf(s){
 let t=fileTrees.get(treeKey(s));
 if(!t){
  if(!openFolders.has(s.localId))openFolders.set(s.localId,new Set());
  fileTrees.set(treeKey(s),t={open:openFolders.get(s.localId),dirs:new Map(),place:null})
 }
 return t
}
// Replace the cache, not the expansion state. A late IPC reply can then only
// update its own (discarded) generation. Avoid replacing the active composer.
function refreshFileTree(id){
 for(const [key,t] of fileTrees)if(key.startsWith(id+'|'))fileTrees.set(key,{...t,dirs:new Map()});
 const s=cur();
 if(s.localId===id&&fileTrees.has(treeKey(s))&&($('.fileTree')||desktop.filesOut))loadDir(s,'')
}
function forgetTrees(id){
 openFolders.delete(id);
 for(const key of [...fileTrees.keys()])if(key.startsWith(id+'|'))fileTrees.delete(key)
}
// There is no folder: a commit is shown, or nothing is left.
const noFolder=p=>['kept','none'].includes(p?.kind);
function placeLabel(p,branch=''){
 const text=p?.kind==='folder'?branch:p?.kind==='kept'?p.partial?'커밋본 · 미커밋 변경 제외':'보존된 결과'+(p.commit?' · '+p.commit.slice(0,7):''):['own','team'].includes(p?.kind)?'독립 작업':'';
 return '<span class="cut dimText"'+(p?.branch?' title="'+esc(p.branch)+'"':'')+'>'+esc(text)+'</span>'
}
// Whose changes a local file is among, '' for the registered folder. Null: the
// review of this conversation is of another folder.
function reviewOf({peer,place:p},s=cur()){
 const worker=places.tree(s);
 return !peer&&(p?.kind==='own'?places.of(s)?.work===p.id:p?.kind==='folder'?!worker:p?.kind==='team')?worker:null
}
// Folders to look at again. What is kept does not change: its top tells when
// there is a folder again.
const shownDirs=t=>[...t.dirs.keys()].filter(dir=>!dir||!noFolder(t.place)&&dir.split('/').every((_,i,p)=>t.open.has(p.slice(0,i+1).join('/'))));
// An answer counts while it is waited for, in the tree that asked. It says
// whose files it has: of another place than before, the rest is outdated. An
// error says nothing of the place, so it stands for its own folder only.
function takeDir(t,dir,old,next){
 if(t.dirs.get(dir)!==old||JSON.stringify(old)===JSON.stringify(next))return '';
 const moved=next.place&&t.place&&JSON.stringify(next.place)!==JSON.stringify(t.place);
 if(moved)t.dirs.clear();
 if(next.place)t.place=next.place;
 t.dirs.set(dir,next);
 return moved?'moved':'changed'
}
window.addEventListener('focus',()=>{
 if(!desktop.child&&cur()?.localId)refreshFileTree(cur().localId)
});
// Also pick up external edits while the user keeps Skiff focused. Check only
// expanded directories, rotating a small batch to bound work on large trees.
let checkingTree=false,treeCursor=0;
async function checkVisibleTree(){
 const s=cur(),t=fileTrees.get(treeKey(s)),shown=()=>fileTrees.get(treeKey(cur()))===t;
 if(desktop.child||checkingTree||!s.localId||!t||dialog.open||remoteUI.current()||(!desktop.filesOut&&(!document.hasFocus()||document.hidden||!$('.fileTree'))))return;
 const dirs=shownDirs(t);
 checkingTree=true;
 try{
  for(let i=0;i<Math.min(dirs.length,5);i++){
   const dir=dirs[treeCursor++%dirs.length],old=t.dirs.get(dir);
   if(!old||old.loading)continue;
   const next=await listDir(s,dir);
   if(!shown())return;
   showDir(s,t,dir,old,next)
  }
  // The file that is read may have changed without its row.
  if(!noFolder(t.place))centre.refresh(s.localId)
 }finally{checkingTree=false}
}
window.setInterval(checkVisibleTree,5000);
const listDir=(s,dir)=>sourceApi('list_tree',{project:s.localId,dir,seat:seatOf(s)}).catch(err=>({error:String(err)}));
async function loadDir(s,dir){
 const t=treeOf(s),mark={loading:true};
 if(t.dirs.has(dir))return;
 t.dirs.set(dir,mark);
 showDir(s,t,dir,mark,await listDir(s,dir))
}
function showDir(s,t,dir,old,next){
 if(fileTrees.get(treeKey(s))!==t)return;
 const did=takeDir(t,dir,old,next);
 if(did)paintTree(t);
 if(did==='moved'&&cur().uid===s.uid)rereadFile(s)
}
// The open file is of the same place as the tree.
function rereadFile(s){
 const key=$('.localFiles[data-owner] .fileRead')?.dataset.key;
 return key?openFilePreview(s,key):centre.refresh(s.localId)
}
function paintTree(t){
 if(fileTrees.get(treeKey(cur()))!==t||!localRoot(cur()))return;
 if(desktop.filesOut)desktop.syncFiles(true);
 const tree=$('.fileTree');
 if(!tree||remoteUI.current())return;
 const focused=tree.contains(document.activeElement)?document.activeElement.dataset.go:null;
 const view=document.createElement('template');
 view.innerHTML=fileTree(cur());
 tree.replaceChildren(...view.content.querySelector('.fileTree').childNodes);
 tree.closest('.section').querySelector('.toolLine .dimText').replaceWith(view.content.querySelector('.toolLine .dimText'));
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
  if(read&&next.dataset.preview==='true'&&centre.wide()){
   next.append(read);markPreview(next);
   if(code){code.scrollTop=top;code.scrollLeft=left}
  }
  list.scrollTop=y;list.scrollLeft=x
 }
}
function markPreview(box){
 const shown=centre.read(),key=$('.fileRead',box)?.dataset.key||(!centre.wide()&&shown?.kind==='file'?encodeURIComponent(shown.path):'');
 for(const row of $$('.fileLine',box)){
  const button=$('.fileNode',row),on=!!key&&['localPreview:'+key,'peer:filePreview:'+key].includes(button.dataset.go);
  row.classList.toggle('active',on);
  if(on)button.setAttribute('aria-current','true');else button.removeAttribute('aria-current')
 }
}
async function openFilePreview(s,key){
 const root=localRoot(s),box=$('.localFiles[data-preview="true"]');
 if(!root||!box||remoteUI.current()||!agentOn(s)||desktop.child)return;
 const file=decodeURIComponent(key),item={kind:'file',uid:s.uid,repo:root.id,path:file,place:treeOf(s).place,key:JSON.stringify([s.uid,root.id,file]),title:file.split('/').at(-1),icon:'FileText',hint:file};
 if(!centre.wide())return centre.open(item);
 const read=document.createElement('section');
 const title=(lines='')=>ic('FileCode2',14)+'<b class="cut grow" title="'+esc(file)+'">'+esc(file)+'</b>'+lines+(noFolder(item.place)?placeLabel(item.place):'')+
  editors.button(s,root.id,item.place)+ib('localMention:'+key,'AtSign','대화에 경로 추가','flatIc',14)+ib('cite:shown:'+key,'Plus','대화에 추가','flatIc',14)+ib('localPreviewBack','X','미리보기 닫기','flatIc',14);
 read.className='fileRead col';read.dataset.key=key;read.item=item;
 read.innerHTML='<div class="readTitle row">'+title()+'</div>'+
  '<pre tabindex="0" aria-label="파일 내용" class="filePreview scroll" aria-busy="true">불러오는 중…</pre>';
 const old=$('.fileRead',box),prev=$('.filePreview',box),same=old?.dataset.key===key;
 const y=same?prev.scrollTop:0,x=same?prev.scrollLeft:0;
 if(old)old.replaceWith(read);else box.append(read);
 markPreview(box);
 const code=$('.filePreview',read);
 const lines=await fillPreview(code,item,()=>read.isConnected&&cur().uid===s.uid&&localRoot(cur())?.id===root.id&&!remoteUI.current());
 if(lines!=null){
  $('.readTitle',read).innerHTML=title('<small>'+lines+'줄</small>');
  code.scrollTop=y;code.scrollLeft=x
 }
}
// Of the conversation it was opened in, whatever is on the screen by now.
async function localText(item){
 const s=state.sessions.find(s=>s.uid===item.uid);
 if(!s)throw '파일을 열 수 없어요.';
 return sourceApi('preview_text',{project:item.repo,file:item.path,seat:seatOf(s)})
}
// Read a file into this window only. Returns its line count, or null. Only the
// last answer asked for counts: the one before may be of another place.
async function fillPreview(code,item,valid,quiet=false,load=localText){
 const file=item.path,ask=code.ask=Symbol(),mine=()=>valid()&&code.ask===ask;
 if(!quiet){code.setAttribute('aria-busy','true');code.textContent='불러오는 중…'}
 try{
  const {text,place}=await load(item);
  if(!mine())return null;
  item.place=place;
  if(quiet&&code.source===text)return null;
  code.source=text;code.classList.remove('red');code.removeAttribute('role');
  const ext=file.split('.').pop().toLowerCase();
  const languages=new Map(Object.entries({ts:'TypeScript',tsx:'TSX',js:'JavaScript',jsx:'JSX',cjs:'JavaScript',mjs:'JavaScript',rs:'Rust',json:'JSON',py:'Python',sql:'SQL',md:'Markdown',html:'HTML',css:'CSS',sh:'Shell'}));
  const lines=text.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n');
  if(lines.length<=4000){
   const syntax=languages.has(ext)&&ext!=='md'&&text.length<60000;
   code.innerHTML=lines.map((line,i)=>'<span class="srcLine" data-no="'+(i+1)+'">'+(syntax&&line.length<2000?highlightCode(line):esc(line))+'</span>').join('\n')
  }else code.textContent=text;
  return text?lines.length:0
 }catch(e){
  if(!mine())return null;
  code.source=null;
  code.classList.add('red');code.textContent=String(e);code.setAttribute('role','alert');return null
 }finally{if(code.ask===ask)code.removeAttribute('aria-busy')}
}
function projectFiles(s){

 const r=localRoot(s);
 if(!r)return '<div class="pad small">프로젝트 등록 해제됨</div>';
 return '<div class="pad localFiles" data-owner="'+esc(JSON.stringify([s.uid,r.id,agentOn(s)]))+'" data-preview="'+(agentOn(s)&&!desktop.child)+'">'+fileTree(s)+'</div>'
}
function fileTree(s){
 const r=localRoot(s);
 if(!r)return '';
 const chosen=new Set(pickedFiles.get(s.uid)?.files||[]);
 return renderFileTree(r.name,treeOf(s),dir=>{if(!desktop.child)loadDir(s,dir)},agentOn(s),chosen,'local',r.branch)
}
function renderFileTree(name,t,load,mention,chosen,prefix,branch=''){
 const cites=mention&&!desktop.child&&(prefix==='local'||remoteUI.cites(remoteUI.current()?.peer));
 // Without the grant for its text, a name of another computer is only mentioned.
 const preview=mention&&!desktop.child&&(prefix==='local'||remoteUI.texts(remoteUI.current()))?prefix+'Preview':'';
 // What is in a file needs Git reading as well. A folder is only its name.
 const reads=prefix==='local'||!!remoteUI.current()?.gitRead;
 const cite=(kind,e)=>ib('cite:'+kind+':'+encodeURIComponent(e.path),'Plus',e.name+' 대화에 추가','flatIc',14);
 const note=(text,cls='')=>'<small class="treeNote '+cls+'">'+esc(text)+'</small>';
 const level=(dir,depth=0)=>{
  const at='style="--depth:'+depth+'"';
  const d=t.dirs.get(dir);
  if(!d){queueMicrotask(()=>load(dir));return note('불러오는 중…')}
  if(d.loading)return note('불러오는 중…');
  if(d.error)return note(d.error,'red');
  if(!d.entries.length)return note(t.place?.kind==='none'?'작업 결과 없음':'빈 폴더');
  return each(d.entries,e=>{
   if(e.blocked)return '<div class="treeItem fileNode isBlocked" '+at+(e.blocked==='192KB 초과'?' data-path="'+esc(e.path)+'"':'')+' title="'+esc(e.path+' · '+e.blocked+' · 선택 불가')+'">'+
    '<span class="fileCheck"></span><span class="cut">'+esc(e.name)+'</span><span class="end treeMeta">'+esc(e.blocked)+'</span></div>';
   if(e.dir){
    const open=t.open.has(e.path);
    const row=btn(prefix+'Dir:'+encodeURIComponent(e.path),'<span class="fileCheck">'+ic(open?'ChevronDown':'ChevronRight',13)+'</span><span class="cut">'+esc(e.name)+'</span>',
     'treeItem fileNode',e.path,'aria-expanded="'+open+'" '+at);
    return (cites?'<div class="row fileLine">'+row+cite('folder',e)+'</div>':row)+(open?'<div class="branch">'+level(e.path,depth+1)+'</div>':'')
   }
   if(mention){
    const key=encodeURIComponent(e.path);
    const link=btn((preview||prefix+'Mention')+':'+key,'<span class="fileCheck"></span><span class="cut">'+esc(e.name)+'</span>','treeItem fileNode',(preview?'':'메시지에 경로 참조 · ')+e.path,at);
    return cites&&reads||preview?'<div class="row fileLine">'+link+(cites&&reads?cite('file',e):preview?ib(prefix+'Mention:'+key,'AtSign',e.name+' 대화에 경로 추가','flatIc',14):'')+'</div>':link
   }
   const on=chosen.has(e.path);
   return btn('localFile:'+encodeURIComponent(e.path),'<span class="fileCheck">'+(on?ic('Check',12):'')+'</span><span class="cut">'+esc(e.name)+'</span>',
    'treeItem fileNode'+(on?' picked':''),(on?'선택 해제 · ':'이번 요청에 포함 · ')+e.path,'aria-pressed="'+on+'" '+at)
  })+(d.truncated?note('처음 400개만 표시'):'')
 };
 return '<section class="section"><div class="toolLine row"><b class="cut">'+esc(name)+'</b>'+placeLabel(t.place,branch)+'<span class="grow"></span>'+
  (mention?'':'<span class="projectCount" title="선택한 파일 / 최대">'+chosen.size+'/8</span>')+ib('filterFiles','Search','펼친 파일 검색','flatIc',14)+ib(prefix+'Refresh','RefreshCw','파일 목록 새로고침','flatIc',13)+'</div>'+
  (mention?'':'<p class="small">선택한 파일만 보냅니다.</p>')+'<div class="fileTree" role="group" aria-label="'+esc(name)+' 파일">'+level('')+'</div></section>'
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
function localTools(s){
 const root=localRoot(s);
 if(!root)return '';
 const agent=agentOn(s),picked=pickedFiles.get(s.uid);
 return (agent?addButton('composerAdd'):ib('localPick','Paperclip',picked?'파일 다시 선택 · 탐색기 트리에서도 선택 · 최대 8개':'파일 선택 · 탐색기 트리에서도 선택 · 최대 8개','cIc',15))+
  liveModeTools(modeOf(s),planSessions.has(s.uid),levelName(root),'localModes',agent)
}
function modeMenu(s,anchor){
 liveModeMenu(anchor,modeOf(s),localRoot(s).level,{fileModes:modeOf(s)<2,plan:planSessions.has(s.uid),togglePlan:agentOn(s)&&(()=>localAction('localPlan'))})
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
 const askOf=new Map(list.filter(a=>a.kind&&a.item).map(a=>[a.item,a]));
 const results=new Set(list.filter(a=>!a.kind).map(a=>a.id));
 const rows=[],count={브라우저:0,명령:0,파일:0,MCP:0,도구:0,권한:0,질문:0,검토:0};
 // Every answered approval that was not granted, merged into a result row or not.
 const granted=a=>a.status==='승인함'||a.status==='자동 승인';
 const refused=list.filter(a=>a.kind&&a.status&&!granted(a)&&!provisional.has(a.status)&&a.status!==unsureDelivery&&a.status!==decisionText.expired);
 const tones={warn:'gold',err:'red'};
 const row=(tone,key,verb,path,end,extra)=>{
  const line='<span class="traceVerb">'+verb+'</span><span class="tracePath cut">'+esc(path)+'</span>'+(end?'<span class="end '+(tones[tone]||'fg3')+'">'+esc(end)+'</span>':'');
  return extra?group('act-'+key,line,()=>'<div class="extra">'+(typeof extra==='function'?extra():extra)+'</div>'):'<div class="traceRow logRow">'+line+'</div>'
 };
 const decided=a=>a?'<div class="'+(granted(a)?'good':'gold')+'">'+esc(a.status||'')+(a.reason?' · '+esc(a.reason):'')+'</div>':'';
 for(const a of list){
  if(a.kind&&!a.status&&approvalIds.has(a.id))continue;
  if(a.kind&&a.item&&results.has(a.item))continue;
  if(a.note){rows.push('<div class="traceRow logRow">'+esc(a.note)+'</div>');continue}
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
  const ask=askOf.get(a.id);
  if(a.kind){
   count[{permissions:'권한',mcp:'MCP',command:'명령',tool:'도구'}[a.kind]||'파일']++;
   const path=a.kind==='permissions'?(a.lines||[]).join(', '):a.kind==='tool'?a.tool+' · '+(a.summary||''):a.kind==='mcp'?(a.serverLabel||a.server)+' · '+a.tool:a.kind==='command'?a.command:(a.changes||[]).map(c=>c.path).join(', ');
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
   rows.push(row(a.status==='completed'?'ok':'err',a.id,'MCP',(a.serverLabel||a.server)+' · '+a.tool,a.status==='completed'?'완료':'실패',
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
 const summary=Object.entries(count).filter(([,n])=>n).map(([k,n])=>workDone[k](n)).join(' · ')||'진행 기록';
 const failed=list.filter(a=>!a.kind&&(a.status==='failed'||Number(a.exitCode)>0)).length;
 const log=rows.length?'<div class="steps">'+
  group('act-'+m.runId,'<span>'+esc(summary)+'</span>'+(failed?'<span class="red">실패 '+failed+'</span>':'')+(refused.length?'<span class="gold">거절 '+refused.length+'</span>':''),
   ()=>'<div class="steps">'+rows.join('')+'</div>',!!failed)+
  // While the run goes on, its latest step shows under the folded log.
  (m.streaming&&!(state.folds['act-'+m.runId]??!!failed)?'<div class="steps">'+rows.at(-1)+'</div>':'')+'</div>':'';
 return log+asks.stack('run-'+m.runId,open.map(a=>({id:a.id,html:approvalCard(a)})))
}
const workDone={브라우저:n=>'브라우저 '+n+'회 조작',명령:n=>'명령 '+n+'개 실행',파일:n=>'파일 변경 '+n+'회',MCP:n=>'MCP '+n+'회 호출',
 도구:n=>'도구 '+n+'회 사용',권한:n=>'권한 요청 '+n+'건',질문:n=>'질문 '+n+'건',검토:n=>'자동 검토 '+n+'건'};
// Questions Codex asks in plan mode wait above the composer, one panel per run.
function pendingQuestion(s){
 if(!approvalIds.size)return;
 for(const m of s.messages)for(const a of m.activity||[])if(a.questions&&!a.status&&approvalIds.has(a.id))return a;
 return null
}
function questionPanel(s){
 const q=pendingQuestion(s);
 if(!q)return '';
 return '<div class="sourceBar" data-ask="'+esc(q.id)+'" tabindex="-1">'+questionForm(q,q.delegatedFor?workerRequestLabel(q):providerOf(s).name)+'</div>'
}
function questionForm(q,who){
 const draft=questionDrafts.get(q.id)||{};
 return '<b>'+esc(who)+'의 질문</b>'+each(q.questions,(x,i)=>'<div><small>'+esc(x.header)+'</small><p>'+esc(x.question)+'</p>'+
  (x.options.length?'<div class="levels" role="radiogroup" aria-label="'+esc(x.header)+'">'+each(x.options,(o,j)=>{
   const on=draft[x.id]===o.label;
   return btn('localAnswer:'+q.id+':'+i+'.'+j,'<span class="fileCheck">'+(on?ic('Check',12):'')+'</span><span class="grow"><b>'+esc(o.label)+'</b><small>'+esc(o.description)+'</small></span>',
    'treeItem levelRow'+(on?' selected':''),'','role="radio" aria-checked="'+on+'"')
  })+'</div>':'')+
  (x.isOther||!x.options.length?'<input data-question="'+esc(x.id)+'" type="'+(x.isSecret?'password':'text')+'" maxlength="4000" aria-label="'+esc(x.header)+' 직접 입력" placeholder="'+(x.options.length?'직접 입력 (선택 대신)':'답변 입력')+'">':'')+'</div>')+
  '<div class="row askFoot"><span class="grow"></span>'+btn('localSkip:'+q.id,'건너뛰기','softBtn')+btn('localReply:'+q.id,'답하기','primary act')+'</div>'
}
const commandStatus=a=>a.status==='completed'?'종료 코드 '+(a.exitCode??0):a.status==='declined'?'실행 안 함':'실패'+(a.exitCode!=null?' · 종료 코드 '+a.exitCode:'');
// What a request reaches beyond the sandbox or the project folder.
function approvalFlags(a){
 const flags=[];
 if(a.destructive)flags.push('되돌릴 수 없는 작업일 수 있음');
 if(a.openWorld)flags.push('외부 서비스에 접근');
 if(a.escalate&&a.kind!=='permissions')flags.push(a.grantRoot?'폴더 쓰기 권한 요청'+(a.grantRoot===true?'':' · '+a.grantRoot)+' · 이번 실행 동안 유지':'샌드박스 밖에서 실행 · 쓰기와 네트워크 제한 없음');
 if(a.network)flags.push('네트워크 접근 요청');
 if(a.outside)flags.push('프로젝트 폴더 밖');
 if(a.protected)flags.push(Number.isInteger(a.protected)?'보호 경로 '+a.protected+'개 포함':'보호 경로 포함');
 // It would run with the rights of the user. Elsewhere only how many.
 if(a.hooks)flags.push(Array.isArray(a.hooks)?'바뀐 훅 파일 · '+a.hooks.join(', '):'바뀐 훅 파일 '+a.hooks+'개');
 if(a.unknown)flags.push(a.kind==='permissions'?'요청한 권한을 읽지 못했습니다':'변경 내용을 받지 못했습니다');
 if(a.extra?.length)flags.push('앞서 허용한 추가 권한으로 실행 · '+a.extra.join(', '));
 return flags.length?'<p class="gold">'+each(flags,f=>esc(f)+'<br>')+'</p>':''
}
function workerRequestLabel(a){
 const w=a.delegatedFor;
 return w.label+' · '+(providerNames[w.provider]||w.provider)
}
// `who` names the worker when its request shows in the main conversation, `host`
// the computer the agent runs on when that is not this one. `git`: whether that
// computer lets this one read Git, and so what is in the files.
function approvalCard(a,remoteIndex=null,{who='',host='',git=true}={}){
 const remote=typeof remoteIndex==='string'&&remoteIndex.startsWith('peer:');
 const open=!a.status&&(remote||approvalIds.has(a.id));
 const lines=rows=>'<div class="askText">'+rows+'</div>';
 const unread=a.unread||!git&&(a.changes?.length||a.params?.length)?'<small class="askNote">내용은 Git 조회 권한 필요</small>':'';
 const body=a.kind==='tool'?lines(esc(a.tool))+(a.summary?'<small class="askNote">'+esc(a.summary)+'</small>':'')+unread+
  // The rest of the words that go along.
  (a.text?lines(esc(a.text)):'')+
  // Every commit a push or a pull request would bring, also those of others,
  // or every file of a commit.
  (a.commits?.length||a.files?.length?lines(each(a.commits||a.files,x=>'<div>'+(a.commits?'<span class="fg3">'+esc(String(x[0]).slice(0,7))+'</span> '+esc(x[1]):esc(x))+'</div>')+(a.more?'<div class="fg3">외 '+a.more+'개</div>':'')):''):
  a.kind==='permissions'?lines(each(a.lines||[],x=>'<div>'+esc(x)+'</div>')):
  a.kind==='mcp'?lines(esc((a.serverLabel||a.server)+' · '+a.tool))+(a.description?'<small class="askNote">'+esc(a.description)+'</small>':'')+
  (unread||(a.params?.length?lines(each(a.params,x=>'<div><span class="fg3">'+esc(x.name)+'</span> '+esc(x.value)+'</div>')):'')):
  a.kind==='command'?lines('<span class="fg3">$ </span>'+esc(a.command)):
  each(a.changes||[],c=>'<div class="patch"><div class="codeHeader row"><span class="cut mono">'+esc(c.path)+'</span><span class="end">'+esc(fileKinds[c.kind]||c.kind)+'</span></div>'+
   (unread?'':'<pre class="sourceDiff">'+each(c.diff.replace(/\n$/,'').split('\n'),x=>'<span class="'+(x[0]==='+'?'good':x[0]==='-'?'red':'')+'">'+esc(x)+'</span>\n')+'</pre>')+'</div>')+unread;
 const count=a.changes?.length||0;
 const question=a.kind==='tool'?'이 도구를 사용할까요?':a.kind==='permissions'?'추가 권한을 허용할까요?':a.kind==='mcp'?'이 MCP 도구를 호출할까요?':a.kind==='command'?'이 명령을 실행할까요?':count>1?'파일 '+count+'개를 변경할까요?':'이 파일을 변경할까요?';
 // Where a command runs, or how long a permission lasts, sits by the answer.
 // Why a tool asks, and until when. Its limit is short.
 const limit=!remote&&Number.isFinite(a.expires)?new Date(a.expires).toLocaleTimeString('ko-KR',{hour12:false})+'까지':'';
 const scope=a.kind==='command'?(a.cwd||'프로젝트 폴더')+'에서 실행':a.kind==='permissions'?'이번 실행이 끝날 때까지 유지 · 명령은 따로 승인':
  a.kind==='tool'?[causeText[a.cause],limit].filter(Boolean).join(' · '):'';
 const from=[who,a.delegatedFor?workerRequestLabel(a):'',a.computer?(host||remoteUI.machine())+' → '+a.computer:''].filter(Boolean).join(' · ');
 return '<section class="approval ask" aria-label="승인 요청">'+(from?'<small class="gold">'+esc(from)+'</small>':'')+
  '<h3>'+question+'</h3>'+(a.reason?'<p>'+esc(a.reason)+'</p>':'')+approvalFlags(a)+body+
  '<div class="row askFoot"><small class="grow">'+esc(open?scope:a.note||a.status||'응답 없음 · 만료')+'</small>'+
  (open&&!remote&&a.change?btn('localHooks:'+a.id,'변경 보기','flatBtn'):'')+
  (open&&!remote&&asks.repeated(a)?btn('hostTools:settings:'+a.connection,'연결 설정','flatBtn'):'')+
  (open?btn(remote?remoteIndex+':decline':'localDecline:'+a.id,'거절','softBtn')+
   btn(remote?remoteIndex+':accept':'localAccept:'+a.id,a.kind==='permissions'?'이번 실행 동안 허용':a.escalate?'승인':a.kind==='tool'&&Array.isArray(a.hooks)?'바뀐 훅 실행 허용':a.kind==='mcp'||a.kind==='tool'?'이번 호출 허용':a.kind==='command'?'이번 명령 실행':'이번 변경 반영','primary act'):'')+'</div></section>'
}
const fileKinds={add:'새 파일',delete:'삭제',update:'수정'};
const reviewText={approved:'승인',denied:'거절',timedOut:'시간 초과',aborted:'중단'},riskText={low:'낮음',medium:'보통',high:'높음',critical:'매우 높음'};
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
  if(ui.botPage||remoteUI.current())return;
  if(dialog.open)return (cur()===s||besideCurrent(s))&&asks.missed();
  if(cur()===s){
   const inner=$('#history>.historyInner[data-session]');
   if(inner?.dataset.session!==s.uid)return;
   rememberHistory();updateHistory(s,inner);restoreHistory();refreshInspector()
  }else if(besideCurrent(s)){
   refreshWorkerStrip();refreshInspector()
  }
 },80)
}
// `replay` marks what the host sends again after a reconnect. Requests among
// it count as waiting, but they were announced before.
function agentEvent(s,pending,e,replay=false){
 const list=pending.activity||=[],held=e.resolved&&asks.held();
 const delegate=e.delegatedFor?.owner===pending.runId?{delegatedFor:e.delegatedFor}:{};
 if(e.approval){
  const a={...e.approval,...delegate};
  if(!a.status)approvalIds.add(a.id);
  list.push(a);
  if(!a.status&&!replay&&!asks.visible(s))toast(s.branch+' · 승인 요청')
 }else if(e.question){
  list.push({...e.question,...delegate});approvalIds.add(e.question.id);
  if(!replay&&!asks.visible(s))toast(s.branch+' · '+providerOf(s).name+'의 질문')
 }else if(e.resolved){
  const a=list.find(x=>x.id===e.resolved.id);
  approvalIds.delete(e.resolved.id);
  if(a?.questions)questionDrafts.delete(a.id);
  if(a&&(!a.status||provisional.has(a.status)))a.status=decisionStatus(e.resolved,!!a.questions)
 }else if(e.command)list.push(e.command);
 else if(e.mcp)list.push(e.mcp);
 else if(e.fileChange)list.push(e.fileChange);
 else if(e.note)list.push({note:e.note});
 else if(e.review)list.push({review:e.review});
 if(pending.streaming&&!e.approval&&!e.question&&!e.resolved)return showActivity(s,pending);
 save();
 if(dialog.open)asks.missed();
 else if(!ui.botPage){
  if(cur()===s&&!remoteUI.current()){render();return asks.settle(held)}
  if(besideCurrent(s)){refreshWorkerStrip();asks.refresh();refreshInspector();asks.settle(held)}
 }
 // A request in another conversation still has to reach the explorer and count.
 remoteUI.repaintTree()
}
function endApprovals(pending){
 for(const a of pending.activity||[])if((a.kind||a.questions)&&(!a.status||a.status==='응답 전달 중')){
  approvalIds.delete(a.id);questionDrafts.delete(a.id);a.status=a.questions?'expired':'응답 없음 · 실행 종료'
 }
}
// Project ceiling for every session in the folder. 2–5 are the usual ADE
// agent tiers, run through Codex's sandbox and approval settings.
const fullAccessNote=host=>'샌드박스와 승인 없이 '+host+'에서 무엇이든 실행합니다.';
const permissionLevels=[
 {name:'읽기 전용',note:'선택한 파일을 읽고 답합니다.'},
 {name:'변경 제안',note:'수정·새 파일·삭제를 제안하고 파일별로 승인합니다.'},
 {name:'승인 요청',note:'에이전트가 요청하는 명령과 파일 변경을 직접 검토합니다.'},
 {name:'편집 허용',note:'폴더 안 파일 변경은 바로 반영하고, 명령은 승인합니다.'},
 {name:'자동 승인',note:'일반 작업을 자동으로 처리합니다. 공급자 정책에 따라 추가 확인이 필요할 수 있습니다.'},
 {name:'전체 액세스',get note(){return fullAccessNote(remoteUI.machine())}}
];
const levelName=root=>permissionLevels[root?.level||0].name;
const deltaLabels={added:'추가',modified:'수정',deleted:'삭제'};
const changeTotal=m=>m.workspaceChanges?.counts?.reduce((n,c)=>n+c,0)||0;
// Nothing changed: say nothing. A scan that could not see everything matters
// only when the turn did something that may have changed files.
const showsChanges=m=>changeTotal(m)>0||!!m.workspaceChanges?.partial&&
 !!m.activity?.some(a=>a.command!=null||a.tool||a.paths||a.changes||['command','file','mcp','tool'].includes(a.kind));
// `more` goes with the numbers: what can be done about these changes.
function changeSummary(m,scope='chat',more=''){
 if(!showsChanges(m))return '';
 const d=m.workspaceChanges,total=changeTotal(m);
 const stats=Object.values(deltaLabels).map((label,i)=>d.counts[i]&&label+' '+d.counts[i]).filter(Boolean).join(' · ');
 const rows=()=>each(d.rows,row=>{
  const at=row.path.lastIndexOf('/')+1;
  return '<div class="row fileDelta" title="'+esc(row.path)+'" data-path="'+esc(row.path)+'" data-run="'+esc(m.runId||'')+'">'+(scope==='current'?ic('FileText',14):'')+'<b class="cut">'+esc(row.path.slice(at))+'</b><span class="cut grow">'+esc(row.path.slice(0,at).replace(/\/$/,''))+'</span><small>'+deltaLabels[row.kind]+'</small></div>'
 });
 if(scope==='current'&&!d.partial&&total<=4&&total===d.rows.length)return rows();
 const note='실행 전후 크기·수정 시각 기준 · 외부 편집 포함 가능 · 보호 경로, 링크, 일부 빌드·의존성 폴더 제외';
 return group('files-'+scope+'-'+esc(m.runId),'<span title="'+note+'">'+(total?'파일 '+total+'개 변경':'변경 확인 제한')+'</span>'+(stats?'<span class="fg3">'+stats+'</span>':'')+
  (d.partial&&total?'<span class="gold">일부만 확인</span>':'')+(total&&!m.streaming?more:''),
  rows()+(total>d.rows.length?'<small>외 '+(total-d.rows.length)+'개</small>':''),total>0&&total<=4,'changeSummary')
}
// Counts describe one complete run. Different workers or runs may report
// the same path, so do not turn a sum of reports into a file count.
function inspectorFiles(messages,older,review,reports=''){
 const changes=messages.filter(showsChanges);
 if(!changes.length&&!older&&!reports)return '';
 const single=!reports&&changes.length===1&&changes[0],count=single&&changeTotal(single);
 const flat=count&&count<=4&&!single.workspaceChanges.partial&&count===single.workspaceChanges.rows.length;
 const title='변경 파일'+(flat?' <small>'+count+'</small>':'');
 return pane(title,each(changes,m=>changeSummary(m,flat?'current':'inspector'))+reports+older,
  review?btn('mode:3','검토'+ic('ChevronRight',12),'flatBtn','변경 검토 열기'):'')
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
  syncChildren(node,next)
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
 if(!inspectorPages.has(owner))inspectorPages.set(owner,{flow:0,changes:-1});
 return inspectorPages.get(owner)
}
function inspectorAction(action){
 const room=remoteUI.current(),page=inspectorPage(room||cur());
 const [key,op]=action.split(':');
 if(key==='workerGit')return gitView.reviewWorker(op);
 if(key==='finished'){
  page.finished=!page.finished;
  return room?remoteUI.refreshTasks():refreshInspector()
 }
 if(key==='showFlow'){
  const flow=$('.liveInspector .taskFlow')?.closest('details');
  if(flow){
   flow.open=true;
   flow.querySelector('summary').focus({preventScroll:true});
   flow.scrollIntoView({block:'nearest'})
  }
  return
 }
 if(['flow','changes'].includes(key)){
  page[key]=op==='latest'?0:op==='close'?-1:Math.max(0,page[key]+(op==='older'?1:-1))
 }else return;
 if(room)remoteUI.refreshTasks();
 else refreshInspector();
 const dest=$('.liveInspector [data-go="inspect:'+action+'"]')||$('.liveInspector [data-history-nav="'+key+'"] button');
 dest?.focus({preventScroll:true});dest?.scrollIntoView({block:'nearest'})
}
// A new request starts from its latest page.
function inspectorRequest(owner,text){
 const page=inspectorPage(owner);
 if(page.request!==text)Object.assign(page,{request:text,flow:0,changes:-1})
}
// Build only the requested page, even when older records contain large diffs.
function inspectorHistory(owner,key,items,draw,extra=''){
 const page=inspectorPage(owner),total=items.length;
 if(!total){page[key]=key==='changes'?-1:0;return extra?group('flow-'+(owner.uid||owner.key),'작업 기록',extra):''}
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
 return changes?nav+rows:group('flow-'+(owner.uid||owner.key),'작업 기록 · '+total,extra+'<ol class="taskFlow">'+rows+'</ol>'+(total>size?nav:''))
}
function refreshInspector(){
 refreshRequests();
 const panel=$('.work[data-active="0"] .liveInspector');
 if(!panel||!cur().provider)return;
 // Keep the controls, permission choices and expanded sections in place.
 const html=projectInspector();
 if(panel.renderedInspector!==html){
  patchLiveContent(panel,html);panel.renderedInspector=html
 }
}
function completedToggle(owner,n){
 const open=!!inspectorPage(owner).finished;
 return btn('inspect:finished',ic(open?'ChevronDown':'ChevronRight',13)+'완료 워커 '+n+'명','flatBtn','완료 워커 '+(open?'접기':'보기'),'aria-expanded="'+open+'"')
}
function commandPanel(id,counts,result){
 const {unresolved,retested,passed}=counts;
 const line=(a,recheck=false)=>'<div class="row commandLine">'+ic('Terminal',13)+'<code class="cut grow" title="'+esc(a.command)+'">'+esc(a.command.split('\n')[0])+'</code><small class="'+(recheck||a.status==='completed'&&!a.exitCode?'good':'gold')+'">'+esc(recheck?'재검사 통과':commandStatus(a))+'</small></div>';
 const issues=unresolved?'<div class="gold">미해결 명령 '+unresolved+'건</div>'+(result?each(result.issues,a=>line(a)):''):'';
 const retry=retested?'<div class="good">재검사 통과 '+retested+'건</div>':'';
 const summary='성공 '+passed+'건';
 const details=result?group('commands-'+id,'명령 기록 · '+result.commands.length+' · '+summary,
  ()=>each(result.commands,a=>line(a,result.rechecks.includes(a)))):'<small class="fg3">'+summary+'</small>';
 return pane('실행 결과',issues+retry+details)
}
function projectInspector(){

 const s=cur(),root=localRoot(s),main=state.sessions[topId()];
 const team=main.team, members=team?.members||[],allChildren=children(topId());
 const ids=allChildren.filter(i=>!verificationOf(main,state.sessions[i]));
 let done=0,total=0;
 const own=s.parent!==null;
 const beforeOf=t=>(members.includes(t.uid)?t.needs||[]:[]).map(index=>state.sessions.findIndex(x=>x.uid===members[index])).filter(id=>id>=0);
 // A worker's panel is about that worker: what it waits for, asked and changed.
 let finished=0;
 const activeJobs=each(own?beforeOf(s):ids,i=>{
  const t=state.sessions[i],repo=localRoot(t)?.name||'등록 해제됨';
  const currentMember=members.includes(t.uid);
  const before=beforeOf(t);
  const note=before.length?before.map(tag).join(', ')+' → ':'';
  const label=workerState(t),warn=['질문 대기','승인 대기','실패','중단'].includes(label);
  const last=t.messages.findLast(m=>!m.me);
  if(currentMember){total++;if(label==='완료')done++}
  const summary=agentMark(t)+'<span class="mono">'+tag(i)+'</span><span class="cut grow" title="'+esc(t.name)+'">'+esc(t.name)+'</span><small class="'+(warn?'gold':statusColor(label))+'">'+(label==='완료'?ic('Check',12):'')+esc(label)+'</small>';
  const detail='<div class="jobInfo"><small>'+esc(note+tag(i)+' · '+agentLabel(t)+' · '+repo)+'</small>'+
   '<p>'+esc((last?.text||t.replyPreview||t.assignment||t.name).slice(0,240))+'</p>'+
   btn('session:'+i,tag(i)+' 대화 열기 '+ic('ArrowUpRight',12),'flatBtn accent',t.name)+
   (t.worktree&&!desktop.child&&modeOf(s)>=2&&localRoot(t)?.level>=2?
    btn('inspect:workerGit:'+t.uid,ic('GitBranch',12)+' 변경 검토','flatBtn',tag(i)+' · 워크트리 또는 정리된 브랜치 보기'):'')+'</div>';
  const complete=!own&&label==='완료';
  if(complete)finished++;
  return group('inspect-'+t.uid,summary,detail,false,'jobRow'+(complete&&!inspectorPage(s).finished?' finishedWorker':''))
 });
 const jobs=activeJobs+(finished?completedToggle(s,finished):'');
 const currentTeam=s===main&&team&&(teamBusy(main)||team.error||s.messages.findLast(m=>m.me)?.text===team.goal);
 const planIndex=currentTeam?s.messages.findLastIndex(m=>m.teamPlan):-1;
 const start=planIndex>=0?s.messages.findLastIndex((m,i)=>i<=planIndex&&m.me):s.messages.findLastIndex(m=>m.me);
 const recent=s.messages.slice(Math.max(0,start));
 const request=currentTeam?team.goal:s.messages.findLast(m=>m.me)?.text;
 const status=(currentTeam&&teamPhases[testDecisions.has(team)?'approval':team.phase])||workerState(s);
 const scope=new Set(own?[state.current]:[state.current,...allChildren]);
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
 const reason=currentTeam&&teamReason(team.error);
 const alert=needs+unresolved+(reason?'<p class="gold">'+esc(reason.startsWith(cutShort)?cutShort:reason)+'</p>':'')+review;
 inspectorRequest(s,request||'');
 const progress=total&&currentTeam?done+'/'+total+' 완료':String(ids.length);
 const steps=[],results=[],records=[];
 for(const m of recent){
  if(m.activity?.length){
   const result=commandResults(m.activity);
   if(result.commands.length)(result.counts.unresolved||result.counts.retested?results:records).push(commandPanel(m.runId||s.uid,result.counts,result))
  }
  if(m.workerReport){
   const w=m.workerReport;
   steps.push([[m.verification?'통합 검증':w.worker,w.repo].filter(Boolean).join(' · '),w.status,m.time,w.status==='완료'?'ok':'warn'])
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
 const timeline=inspectorHistory(s,'flow',steps,args=>inspectorStep(...args),records.join(''));
 const reports=recent.flatMap(m=>m.workerReport?.files?.map(path=>({path,report:m.workerReport}))||[]);
 const files=each(reports,({path,report})=>'<div class="row commandLine">'+ic('FileText',13)+'<span class="cut grow" title="'+esc(path)+'">'+esc(path)+'</span><small>'+esc(report.worker+' · '+(report.repo||'워커 보고'))+'</small></div>');
 const older=s.messages.slice(0,Math.max(0,start)).filter(showsChanges);
 const previous=inspectorHistory(s,'changes',older,m=>changeSummary(m,'inspector'));
 const stage=currentTeam||running(s)?'<div class="row commandLine"><b class="cut grow">'+esc(status)+'</b>'+(currentTeam&&total?'<small>'+progress+'</small>':'')+'</div>':'';
 // The timeline keeps every attempt. The current result must not show an
 // old hold beside the successful retry of that same integration.
 const lastCheck=new Map();
 for(const m of recent)if(m.crewId&&m.testResult)lastCheck.set(m.crewId,m);
 const checks=recent.filter(m=>m.mergeResult||m.testResult&&(!m.crewId||lastCheck.get(m.crewId)===m));
 const verified=checks.length?pane('검증·병합',each(checks,m=>'<div class="sourcePath '+(m.testResult&&(m.testResult.code!==0||m.testResult.status!=='passed')?'gold':'')+'">'+esc(m.text)+'</div>')):'';
 return '<div class="pad liveInspector">'+(alert?pane('확인 필요',alert):'')+stage+results.join('')+verified+(jobs?own?pane('먼저 끝나야 할 워커',jobs):pane('워커',jobs,(currentTeam?'':'<small>'+progress+'</small>')+(timeline?btn('inspect:showFlow','흐름','flatBtn','작업 기록 펼치기'):'')):'')+
  inspectorFiles(recent,previous,root,files)+
  timeline+(desktop.child?ib('dock','PanelRight','도킹하여 설정 열기','flatIc',14):'')+'</div>'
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
   state.folds[fold]=!state.folds[fold];save();
   return main.localId&&localRoot(main)?remoteUI.repaintTree():render()
  }
  if(action==='localCancel'){
   if(projectEdit)return leaveProjectPage();
   registrationDraft=null;return render()
  }
  if(registrationDraft&&((action==='localFocus'&&!projectEdit)||action==='localCreate')){
   if(projectEdit?.busy)return toast('폴더 선택이나 저장이 끝난 뒤 계속하세요.');
   projectEdit=registrationDraft;registrationDraft=null;
   closeSettings();ui.drawer=ui.mobileTool=ui.expanded=false;render();
   projectEdit.page.scrollTop=projectEdit.scroll;
   return ($('#projectTitle')||$('#projectPage [data-go="localAdd"]'))?.focus({preventScroll:true})
  }
  if(action==='localFocus'||(action==='localCreate'&&projectEdit&&!projectEdit.editing)||(action==='localEdit'&&projectEdit?.id===key)){
   if(closeSettings())render();
   return ($('#projectTitle')||$('#projectPage [data-go="localAdd"]'))?.focus()
  }
  if(action==='localCreate'||action==='localEdit'||action==='localReset'){
   if(action==='localEdit'&&!g)return;
   if(projectEdit?.busy)return toast('폴더 선택이나 저장이 끝난 뒤 계속하세요.');
   if(action==='localEdit')closeProjectPage(false);
   projectEdit={testCommand:g?.testCommand||'',remoteTeam:g?.remoteTeam===true,integration:g?.integration||'',caps:{},roles:{...g?.roles},id:g?.id||crypto.randomUUID(),name:g?.name||'',ids:g?g.roots.map(x=>x.id):[],editing:!!g};
   return projectEditor()
  }
  if(action==='localBack'&&projectEdit)return projectEditor();
  if(action==='localOpen'||action==='localNew'){
   if(!g)return;
   if(action==='localOpen'){
    if(g.id===projectFor(s)?.id){ui.projectCollapsed=!ui.projectCollapsed;return render()}
    const available=t=>g.ids.includes(t.localId)&&t.parent===null&&!isArchived(t);
    const last=state.sessions.findIndex(t=>t.uid===state.lastProjectSession?.[g.id]&&available(t));
    const i=last>=0?last:state.sessions.findLastIndex(available);
    if(i>=0)return openSession(i)
   }
   return projectStart(g)
  }
  // The task and files panels beside the editor still belong to the conversation.
  if(!repoId&&['localRemove','localCap','localManifest','localAdd','localAttach','localDetach','localLead','localSave'].includes(action)&&projectOpen(projectEdit)){
   const edit=projectEdit;
   if(edit.busy)return toast('폴더 선택이나 저장이 끝난 뒤 계속하세요.');
   readProjectEditor(edit);
   // The window stays usable beside a native picker: keep what was typed meanwhile.
   const ask=async args=>{
    edit.busy=true;
    try{return await sourceApi('local_projects',args)}
    finally{edit.busy=false;if(projectOpen(edit))readProjectEditor(edit)}
   };
   if(action==='localRemove'&&r)return localAction('localRemove',key,key);
   if(action==='localCap'&&r){
    const level=Array.from($('.repoEditor').querySelectorAll('[data-cap]')).find(el=>el.dataset.cap===key).value;
    return localAction('localLevel',level,key)
   }
   if(action==='localManifest'&&!edit.editing&&!edit.ids.length){
    return loadProjectManifest(edit,await ask({action:'previewManifest'}))
   }
   if(action==='localAdd'&&!edit.editing)return addProjectFolders(edit,await ask({action:'previewFolders',id:edit.preview?.token??null}));
   if(action==='localAdd'){
    const list=await ask({action:'addMany',id:null});
    if(!list?.length)return;
    await refreshRoots();
    if(!projectOpen(edit))return;
    for(const info of list){
     if(inOtherProject(info.id,edit.id)){
      toast(info.name+' · 다른 프로젝트에 등록된 레포입니다.');continue
     }
     if(!edit.ids.includes(info.id))edit.ids.push(info.id);
     if(!edit.name&&list.length===1)edit.name=info.name
    }
   }else if(action==='localAttach'&&r&&!edit.ids.includes(key)){
    edit.ids.push(key);if(!edit.name)edit.name=r.name.slice(0,80)
   }
   else if(action==='localDetach'){
    edit.ids=edit.ids.filter(id=>id!==key);delete edit.caps[key];
    if(!edit.ids.length)edit.preview=null
   }else if(action==='localLead')edit.ids=[key,...edit.ids.filter(id=>id!==key)];
   else if(action==='localSave'){
    if(edit.editing&&edit.ids.some(id=>edit.caps[id]!=null&&edit.caps[id]!==localRoots.find(r=>r.id===id)?.level))return toast('변경한 권한을 적용하거나 기존 값으로 되돌리세요.');
    if(projectNotes.pending(edit))return toast('레포 메모리의 변경을 저장하거나 취소하세요.');
    if(projectEnvironments.pending(edit))return toast('개발 환경의 변경을 저장하거나 기존 값으로 되돌리세요.');
    if(!edit.name||!edit.ids.length)return toast('프로젝트 이름과 레포를 지정하세요.');
    if(edit.ids.some(id=>!projectRepo(edit,id)))return toast('레포 등록을 다시 확인하세요.');
    const prior=projectCatalog().find(x=>x.id===edit.id);
    if([...edit.ids,...(prior?.ids||[])].some(projectInUse))return toast('진행 중인 작업이 끝난 뒤 변경하세요.');
    const rest=()=>(state.repoGroups||[]).filter(x=>x.id!==edit.id&&!(x.ids.length===1&&edit.ids.includes(x.ids[0])));
    const overlaps=()=>rest().some(x=>x.ids.some(id=>edit.ids.includes(id)));
    if(overlaps())return toast('다른 프로젝트와 레포가 겹칩니다.');
    if(edit.preview){
     const kept=edit.preview.repos.filter(r=>edit.ids.includes(r.id)),{name,testCommand,remoteTeam}=edit,roles={...edit.roles};
     if(kept.length&&!edit.applied){
      await ask({action:'applyManifest',id:edit.preview.token,kept:Object.fromEntries(kept.map(r=>[r.id,r.registered===false?edit.caps[r.id]??null:null]))});
      edit.applied=true
     }
     edit.busy=true;
     try{await refreshRoots()}finally{edit.busy=false}
     // What was on the screen when Save was pressed, also if it was closed since.
     Object.assign(edit,{name,testCommand,remoteTeam,roles});
     if(edit.ids.some(id=>!localRoots.some(r=>r.id===id)))throw Error('등록한 레포를 확인할 수 없습니다.');
     if(overlaps())throw Error('다른 프로젝트와 레포가 겹칩니다.')
    }
    if(edit.editing&&projectAssignments.pending(edit)){
     edit.busy=true;
     try{await projectAssignments.save(edit)}finally{edit.busy=false}
    }
    const open=projectOpen(edit);
    const saved={id:prior&&prior.id===prior.roots[0].id&&!edit.ids.includes(prior.id)?crypto.randomUUID():edit.id,name:edit.name,ids:edit.ids,roles:edit.roles,testCommand:edit.testCommand,integration:edit.integration};
    const teams={...state.remoteTeams};delete teams[edit.id];
    if(edit.remoteTeam&&edit.ids.length>1)teams[saved.id]=edit.ids;
    state.remoteTeams=teams;
    saved.registeredAt=prior?.registeredAt||Date.now();
    state.repoGroups=[...rest(),saved];if(projectEdit===edit)closeProjectPage(true);
    if(registrationDraft===edit)registrationDraft=null;
    syncConnections();save();open?update():render();
    if(!edit.editing&&open)return localAction('localNew',saved.id);
    return
   }else return;
   return projectEditor()
  }
  if(action==='localRemove'&&r)return modal('removeProject','폴더 등록 해제','<p class="sourcePath">'+esc(r.path)+'</p><p>원본 파일과 대화 기록은 남고 미승인 제안은 만료됩니다.</p>'+btn('localBack','돌아가기','flatBtn')+btn('localForget:'+key,'등록 해제','primary act'));
  if(action==='localForget'&&r&&dialog.open&&ui.modal==='removeProject'){
   if(projectInUse(key))return toast('응답이 끝난 뒤 등록을 해제하세요.');
   await sourceApi('local_projects',{action:'remove',id:key});
   state.repoGroups=(state.repoGroups||[]).map(g=>({...g,ids:g.ids.filter(id=>id!==key)})).filter(g=>g.ids.length);save();
   forgetTrees(key);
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
   if(repoId){const edit=projectEdit;await refreshRoots();if(!projectOpen(edit))return;delete edit.caps[repoId];projectEditor();return toast(root.name+' · 권한 '+permissionLevels[level].name)}
   await refreshRoots();update();return toast(root.name+' · 권한 '+permissionLevels[level].name)
  }
  if(action==='localDir'||action==='localFile')key=decodeURIComponent(key);
  if(action==='localDir'){
   const t=treeOf(s);
   t.open.has(key)?t.open.delete(key):t.open.add(key);
   return render()
  }
  if(action==='localRefresh'){
   refreshFileTree(s.localId);
   return rereadFile(s)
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
   const q=asks.find(key)?.item,[i,j]=String(repoId).split('.').map(Number),x=q?.questions?.[i],o=x?.options[j];
   if(!o)return;
   const draft=questionDrafts.get(q.id)||{};
   draft[x.id]=draft[x.id]===o.label?undefined:o.label;
   questionDrafts.set(q.id,draft);return render()
  }
  if(action==='localReply'||action==='localSkip'){
   const q=asks.find(key)?.item;
   if(!q?.questions)return;
   const draft=questionDrafts.get(q.id)||{},answers={};
   if(action==='localReply')for(const x of q.questions){
    const typed=document.querySelector('[data-ask="'+CSS.escape(q.id)+'"] [data-question="'+CSS.escape(x.id)+'"]')?.value.trim();
    const value=typed||draft[x.id];
    if(value)answers[x.id]=[value]
   }
   if(action==='localReply'&&!Object.keys(answers).length)return toast('답을 고르거나 입력하세요.');
   const sent=await asks.answer(q.id,action==='localReply'?{answers}:'decline');
   if(!sent)return;
   // Secret answers are not kept in the conversation.
   if(!sent.late)q.answers=Object.fromEntries(Object.entries(answers).map(([k,v])=>[k,q.questions.find(x=>x.id===k)?.isSecret?['••••']:v]));
   return asks.repaint()
  }
  if(action==='localHooks'){
   const c=asks.find(key)?.item?.change;
   return c&&gitView.between(c.project,{from:c.from,to:c.to},'바뀐 훅')
  }
  if(action==='localAccept'||action==='localDecline'){
   if(await asks.answer(key,action==='localAccept'?'accept':'decline'))asks.repaint();
   return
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
  if(dialog.open)dialog.querySelector('.dialogContent').insertAdjacentHTML('afterbegin','<p class="red">'+esc(String(err))+'</p>');
  else toast(String(err))
 }
}
