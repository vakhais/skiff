'use strict';
// Native selection tokens and unapproved diffs live only for this app instance.
let localRoots=[];
const pickedFiles=new Map(),reviewIds=new Set();
const sourceApi=(name,args)=>window.__TAURI__.core.invoke(name,args);
const localRoot=s=>localRoots.find(r=>r.id===s.localId);
async function refreshRoots(){
 if(!desktop.enabled||desktop.child)return;
 localRoots=await sourceApi('local_projects',{action:'list',id:null})
}
function localTree(){
 if(!desktop.enabled||desktop.child)return '';
 const rows=each(localRoots,r=>{
  const chats=state.sessions.map((s,i)=>s.localId===r.id?i:-1).filter(i=>i>=0);
  return '<section class="projectNode"><div class="row projectRow">'+
    btn('localOpen:'+r.id,ic('Folder',13)+'<span class="cut">'+esc(r.name)+'</span>','projectLink grow',r.path)+
    ib('localNew:'+r.id,'Plus','새 Codex 대화','flatIc',13)+
    ib('localRemove:'+r.id,'X','폴더 등록 해제','flatIc',13)+'</div>'+
    (cur().localId===r.id?'<div class="sessionList">'+each(chats,i=>btn('session:'+i,dot(statusColor(state.sessions[i].status))+'<span class="cut">'+esc(state.sessions[i].name)+'</span>','treeItem'+selected(i===state.current)))+'</div>':'')+'</section>'
 });
 return '<div class="projectList">'+btn('localAdd',ic('Folder',14)+'로컬 폴더 등록','treeItem','이 PC의 프로젝트 폴더 등록')+rows+each(state.sessions,(t,i)=>t.localId&&!localRoot(t)?btn('session:'+i,'등록 해제 · '+esc(t.name),'treeItem cut'):'')+'</div>'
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
async function loadDir(id,dir){
 const t=treeOf(id);
 if(t.dirs.has(dir))return;
 t.dirs.set(dir,{loading:true});
 try{t.dirs.set(dir,await sourceApi('list_tree',{project:id,dir}))}
 catch(err){t.dirs.set(dir,{error:String(err)})}
 if(fileTrees.get(id)===t&&cur().localId===id&&!dialog.open)render()
}
function fileTree(s){
 const r=localRoot(s);
 if(!r)return '';
 const t=treeOf(r.id),chosen=new Set(pickedFiles.get(s.uid)?.files||[]);
 const note=(text,cls='')=>'<small class="treeNote '+cls+'">'+esc(text)+'</small>';
 const level=dir=>{
  const d=t.dirs.get(dir);
  if(!d){queueMicrotask(()=>loadDir(r.id,dir));return note('불러오는 중…')}
  if(d.loading)return note('불러오는 중…');
  if(d.error)return note(d.error,'red');
  if(!d.entries.length)return note('빈 폴더');
  return each(d.entries,e=>{
   if(e.blocked)return '<div class="treeItem fileNode isBlocked" title="'+esc(e.path+' · '+e.blocked+' · 선택 불가')+'">'+
    '<span class="fileCheck"></span>'+ic(e.dir?'Folder':'File',13)+'<span class="cut">'+esc(e.name)+'</span><span class="end treeMeta">'+ic('Lock',11)+esc(e.blocked)+'</span></div>';
   if(e.dir){
    const open=t.open.has(e.path);
    return btn('localDir:'+e.path,'<span class="fileCheck">'+ic(open?'ChevronDown':'ChevronRight',12)+'</span>'+ic(open?'FolderOpen':'Folder',13)+'<span class="cut">'+esc(e.name)+'</span>',
     'treeItem fileNode',e.path,'aria-expanded="'+open+'"')+(open?'<div class="branch">'+level(e.path)+'</div>':'')
   }
   const on=chosen.has(e.path);
   return btn('localFile:'+e.path,'<span class="fileCheck">'+(on?ic('Check',12):'')+'</span>'+ic('FileText',13)+'<span class="cut">'+esc(e.name)+'</span>',
    'treeItem fileNode'+(on?' picked':''),(on?'선택 해제 · ':'이번 요청에 포함 · ')+e.path,'aria-pressed="'+on+'"')
  })+(d.truncated?note('처음 400개만 표시'):'')
 };
 return pane('파일','<div class="fileTree" role="group" aria-label="'+esc(r.name)+' 파일">'+level('')+'</div>',
  '<span class="projectCount" title="선택한 파일 / 최대">'+chosen.size+'/8</span>'+ib('localRefresh','RefreshCw','파일 목록 새로고침','flatIc',12))
}
function sourceBar(s){
 const root=localRoot(s),selection=pickedFiles.get(s.uid);
 if(!root)return '<div class="small">등록되지 않은 폴더 · 전송 불가</div>';
 return '<div class="sourceBar"><div class="row">'+
 btn('localPick',ic('Paperclip',14)+(selection?'파일 다시 선택':'파일 선택'),'flatBtn')+
 (selection?(root.level>=1?btn('localMode',selection.edit?'변경 제안 · 승인 필요':'읽기 전용 ⇄',selection.edit?'bevelBtn gold':'bevelBtn','이번 요청을 읽기 전용 또는 변경 제안으로 전환'):
  '<small title="프로젝트 검사기의 권한 단계에서 변경 제안을 허용할 수 있습니다.">읽기 전용 · 프로젝트 권한 0</small>')+
 ib('localClear','X','선택 해제','flatIc end',13):'<small>탐색기 파일 트리에서 선택 · 최대 8개</small>')+'</div>'+
 (selection?'<div class="sourceNames">'+each(selection.files,n=>'<code>'+esc(n)+'</code>')+'</div><small>보낼 때마다 선택한 파일의 현재 내용이 OpenAI에 전달됩니다.</small>':'')+'</div>'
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
// Project ceiling for every session in the folder. Steps 2–3 need agent mode.
const permissionLevels=[
 {name:'읽기 전용',note:'선택한 파일을 읽고 답합니다.'},
 {name:'변경 제안',note:'수정·새 파일·삭제를 제안하고 파일별로 승인합니다. 삭제는 휴지통으로 옮깁니다.'},
 {name:'실행 승인',note:'Codex가 프로젝트 폴더에서 명령과 변경을 요청할 때마다 승인합니다.',later:true},
 {name:'작업 폴더 자동',note:'프로젝트 폴더 안의 변경과 명령을 자동으로 실행합니다.',later:true}
];
const levelName=root=>permissionLevels[root?.level||0].name;
function levelPicker(root){
 return '<div class="levels" role="radiogroup" aria-label="프로젝트 권한 단계">'+each(permissionLevels,(l,n)=>{
  const on=root.level===n;
  return btn('localLevel:'+n,'<span class="fileCheck">'+(on?ic('Check',12):'')+'</span><span class="grow"><b>'+n+' · '+esc(l.name)+'</b><small>'+
   esc((l.later?'준비 중 · ':'')+l.note)+'</small></span>','treeItem levelRow'+(on?' selected':''),'','role="radio" aria-checked="'+on+'"'+(l.later?' disabled':''))
 })+'</div><p class="small">선택한 파일만 요청에 포함됩니다. 같은 대화에서는 이전에 보낸 내용도 참조될 수 있습니다. 단계는 이 PC에만 저장됩니다.</p>'
}
function projectInspector(){
 const s=cur(),root=localRoot(s);
 return '<div class="pad">'+pane('로컬 프로젝트','<p class="sourcePath">'+esc(root?.path||'등록 해제됨')+'</p><p>이 PC · Codex 구독</p>')+
 (root?pane('권한 단계',levelPicker(root)):'')+
 pane('변경 내역',s.messages.map(sourceButtons).join('')||'<small>아직 변경 제안이 없습니다.</small>')+
 '<p class="small">Git · 브라우저 · 터미널 · DB · 파일 탭은 예시 환경입니다.</p></div>'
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
async function localAction(action,key){
 const s=cur(),r=localRoots.find(x=>x.id===key);
 try{
  if(action==='localAdd'){
   const info=await sourceApi('local_projects',{action:'add',id:null});
   if(!info)return;
   await refreshRoots();return localAction('localOpen',info.id)
  }
  if(action==='localOpen'||action==='localNew'){
   if(!r)return;
   const i=state.sessions.findLastIndex(t=>t.localId===key);
   if(i>=0&&action==='localOpen')return openSession(i);
   return newCodexChat(r)
  }
  if(action==='localRemove'&&r)return modal('removeProject','폴더 등록 해제','<p class="sourcePath">'+esc(r.path)+'</p><p>원본 파일과 대화 기록은 남고 미승인 제안은 만료됩니다.</p>'+btn('localForget:'+key,'등록 해제','primary act'));
  if(action==='localForget'&&r){
   if(liveRun)return toast('응답이 끝난 뒤 등록을 해제하세요.');
   await sourceApi('local_projects',{action:'remove',id:key});
   fileTrees.delete(key);
   for(const t of state.sessions.filter(t=>t.localId===key)){
    pickedFiles.delete(t.uid);
    for(const m of t.messages)for(const c of m.changes||[])reviewIds.delete(c.id)
   }
   await refreshRoots();return update()
  }
  if(!s.localId)return;
  const scope={project:s.localId,session:s.uid};
  if(action==='localPick'){
   const pick=await sourceApi('pick_sources',scope);
   if(pick){pickedFiles.set(s.uid,{...pick,edit:false});update()}
   return
  }
  if(action==='localClear'){pickedFiles.delete(s.uid);return update()}
  if(action==='localLevel'||action==='localRaise'){
   const level=Number(key),root=localRoot(s);
   if(!root||!(level in permissionLevels)||permissionLevels[level].later||level===root.level)return;
   if(liveRun)return toast('응답이 끝난 뒤 권한 단계를 바꾸세요.');
   if(action==='localLevel'&&level>root.level)
    return modal('raiseLevel',root.name+' · 권한 단계 올리기','<p class="sourcePath">'+esc(root.path)+'</p><p><b>'+level+' · '+esc(permissionLevels[level].name)+'</b></p><p>'+esc(permissionLevels[level].note)+'</p>'+
     '<p>이 폴더의 모든 대화에서 요청마다 변경 제안을 켤 수 있습니다. 변경은 승인하기 전까지 디스크에 반영되지 않습니다.</p>'+
     '<div class="row">'+btn('close','취소','softBtn')+btn('localRaise:'+level,'단계 올리기','primary act end')+'</div>');
   if(action==='localRaise'&&ui.modal!=='raiseLevel')return;
   await sourceApi('local_projects',{action:'level',id:root.id,level});
   if(level<1)for(const t of state.sessions.filter(t=>t.localId===root.id)){
    const pick=pickedFiles.get(t.uid);if(pick)pick.edit=false;
    for(const m of t.messages)for(const c of m.changes||[])reviewIds.delete(c.id)
   }
   await refreshRoots();update();return toast(root.name+' · 권한 '+level+' · '+permissionLevels[level].name)
  }
  if(action==='localDir'){
   const t=treeOf(s.localId);
   t.open.has(key)?t.open.delete(key):t.open.add(key);
   return render()
  }
  if(action==='localRefresh'){treeOf(s.localId).dirs.clear();return render()}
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
    pickedFiles.set(s.uid,{...pick,edit:prev?.edit||false})
   }finally{picking=false}
   return render()
  }
  if(action==='localMode'){
   const choice=pickedFiles.get(s.uid);
   if(choice)choice.edit=!choice.edit&&localRoot(s)?.level>=1;
   return update()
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
  reviewIds.delete(key);change.status=apply?changeKind(change).done:'거절됨';update();toast(change.name+' · '+change.status)
 }catch(err){
  if(dialog.open)dialog.querySelector('.dialogContent').insertAdjacentHTML('afterbegin','<p class="red">'+esc(String(err))+'</p>');
  else toast(String(err))
 }
}
