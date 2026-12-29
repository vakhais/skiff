'use strict';
// The main window owns the short-lived query result. The tool window can
// request the same view but never invokes the registry or sends filesystem
// paths. No Git output, branch name or diff is saved in workspace storage.
const gitView=(()=>{
 let current=null,generation=0,serial=0,refreshTimer,watchTimer,composing=false,finding=false;
 const choices=new Map(),positions=new Map();
 const roots=s=>projectFor(s)?.roots||[];
 const shared=()=>remoteUI.current();
 const sharedRepos=r=>gitSharedRepos(r,remoteUI.rooms());
 const grant=(room,x)=>x&&JSON.stringify([room.key,room.start,x.id,x.target,x.start,room.crewId]);
 const readGrant=(room,x)=>x&&JSON.stringify([grant(room,x),x.via]);
 const scope=s=>shared()?JSON.stringify([shared().key,shared().host,shared().crewId,sharedRepos(shared())]):
  JSON.stringify([s.uid,s.localId,modeOf(s),roots(s).map(r=>[r.id,r.name,r.level]),ui.botPage]);
 const enabled=()=>!ui.botPage&&(shared()?shared().gitRead&&!shared().offline:!!cur()?.provider);
 const open=()=>{
  const slot=document.querySelector('[data-git-slot]');
  return !!slot&&!slot.closest?.('.trayClosed')||(!shared()&&desktop.gitOut)
 };
 const empty=label=>'<div class="gitNote">'+esc(label)+'</div>';
 const slot=()=>'<section class="gitLive col" data-git-slot="panel" aria-label="Git 내역"></section>';
 function init(s){
  const room=shared(),uid=room?.key||s.uid;
  const repos=room?sharedRepos(room):roots(s).map(r=>({name:r.name,id:r.id,locked:r.level<2}));
  const prior=choices.get(uid)||{},selected=repos.find(r=>r.id===prior.id);
  const held=!!selected&&(!room||grant(room,selected)===prior.grant);
  // The selected repository stays put across a merge. Its old checkout's
  // search, branch, comparison and detail must not follow it into history.
  const pref=held&&(!room||readGrant(room,selected)===prior.readGrant)?prior:{choice:prior.choice};
  const id=held?selected.id:room?.id||s.localId;
  // `own`: the conversation whose folder is shown. The host finds it, and says
  // where that is. '' for a folder that was picked, which `worker` names.
  const own=room?'':held&&pref.own!=null?pref.own:id===s.localId?s.uid:'';
  const error=!desktop.enabled?'데스크톱 앱에서 사용할 수 있습니다.':room?'':!s.localId||!localRoot(s)?'등록된 프로젝트 대화를 선택하세요.':
   modeOf(s)<2?'선택 파일 모드에서는 전체 Git 내역을 열 수 없어요.':'';
  return {key:scope(s),uid,repos,id,error,remote:!!room,host:room?.host||remoteUI.machine(),own,worker:held&&pref.worker||'',tied:pref.tied||'',choice:pref.choice||'log',
   sought:pref.sought||'',from:pref.from,to:pref.to,starts:[],previous:[],
   query:pref.query||'',ref:pref.ref||'',refName:pref.refName||'',commits:[],offset:0,base:null,detail:null,selected:-1,file:-1,
   patch:null,loading:'',problem:'',page:'list',revision:++serial}
 }
 const files=v=>(v.choice==='changes'?v.base:v.detail)?.files||[];
 function saveChoice(v){
  const {id,own,worker,tied,choice,query,ref,refName,from,to}=v;
  const selected=v.remote&&v.repos.find(x=>x.id===v.id),room=shared();
  choices.set(v.uid,{id,own,worker,tied,choice,query,ref,refName,from,to,sought:v.commits[v.selected]?.id,
   grant:grant(room,selected),readGrant:readGrant(room,selected)})
 }
 function currentView(v){return current===v&&enabled()&&v.key===scope(cur())}
 // Inspect a chosen working-tree change in the dock. Open its full review
 // separately so that selecting a row never replaces the conversation.
 const detailed=v=>desktop.child||ui.expanded||!v.remote&&desktop.gitOut;
 function remember(){
  for(const el of document.querySelectorAll('[data-git-scroll]'))positions.set(el.dataset.gitScroll,[el.scrollTop,el.scrollLeft])
 }
 function publish(v){
  if(!currentView(v))return;
  const s=cur();
  v.home=!v.remote&&v.own!==s.uid&&v.id===s.localId&&!!(s.parentUid||places.tree(s));
  v.revision=++serial;
  saveChoice(v);draw();
  if(!v.remote&&desktop.gitOut)desktop.syncGit(v)
 }
 function api(v,action,fields={}){
  if(!currentView(v))throw Error('대화가 변경됐습니다.');
  return ask(v,action,fields)
 }
 const chat=uid=>state.sessions.find(t=>t.uid===uid);
 // What the host said of the folder. `apart`: the review of this conversation
 // is of another one.
 function locate(v,place){
  const who=chat(v.own);
  if(who){
   const worker=place?reviewOf({place},who):places.tree(who);
   v.apart=worker==null;
   v.worker=place?.kind==='folder'?'':worker??v.own
  }else v.apart=false;
  // Of a folder that is gone the branch is left: begin with that one.
  const branch=place?.kind==='kept'&&place.branch||'';
  if(branch===v.tied)return;
  if(v.refName===v.tied)v.ref=v.refName='';
  if(branch&&!v.ref)v.refName=branch;
  v.tied=branch
 }
 function ask({id,own,worker,grant:expected},action,fields){
  const request={action,...fields},room=shared();
  if(room){
   const root=sharedRepos(room).find(r=>r.id===id);
   if(!root||expected&&readGrant(room,root)!==expected)throw Error('공유 범위가 변경됐습니다.');
   return remoteUI.rpc(room.peer,{op:'gitRead',session:id,start:root.start,via:root.via,request})
  }
  // Whose files a reference from here would be taken from.
  const seat=action==='patch'&&id===cur().localId?seatOf(cur()):null;
  if(!own)return sourceApi('git_history',{request:{project:id,worker:worker||null,seat,...request}});
  const who=chat(own),at=who&&seatOf(who);
  if(!at)throw Error('이 대화의 작업 폴더를 확인할 수 없습니다.');
  return sourceApi('git_history',{request:{project:id,at,seat,...request}})
 }
 async function load(v,what='status',snapshot=null){
  if(!currentView(v)||v.error)return;
  const selected=v.repos.find(r=>r.id===v.id);
  if(!selected||selected.locked){
   ++generation;v.base=v.detail=v.patch=null;v.file=v.selected=-1;v.commits=[];v.offset=0;v.page='list';
   v.problem='이 레포는 선택 파일만 조회할 수 있습니다.';v.loading='';return publish(v)}
  const token=++generation;
  const valid=()=>token===generation&&currentView(v);
  const reset=what==='status',keep=reset&&(v.base||v.sought)?{id:v.commits[v.selected]?.id||v.sought,file:files(v)[v.file],page:v.page}:null;
  v.problem='';v.loading=what;v.stale=false;
  if(reset){if(!keep?.file)v.inline=false;v.base=null;v.commits=[];v.offset=0}
  if(reset||what==='filter'){v.selected=-1;v.commits=[];v.offset=0;v.page='list';v.previous=[];v.starts=[]}
  if(!['more','patch'].includes(what)){v.detail=null;v.file=-1}
  if(what!=='more')v.patch=null;
  if(!snapshot)publish(v);
  try{
   if(reset){
    const base=snapshot||await api(v,'status');
    if(!valid())return;
    v.base=base;v.updated=new Date().toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',hour12:false});
    locate(v,base.place);
    if(v.refName){
     const branch=base.branches.find(b=>b.name===v.refName);
     v.ref=branch?.id||'';if(!branch)v.refName=''
    }
    for(const t of v.remote?[]:base.trees){
     const worker=state.sessions.find(w=>w.worktree&&w.localId===v.id&&w.uid===t.label&&t.branch==='skiff/'+w.uid)||
      state.sessions.find(w=>w.localId===v.id&&places.tree(w)===w.uid&&places.of(w)?.branch===t.branch);
     if(worker){t.uid=worker.uid;t.worker=tag(state.sessions.indexOf(worker))+' · '+worker.name}
    }
   }
   if(v.choice==='log'&&!v.base?.empty&&['status','filter','more','previous'].includes(what)){
    const offset=what==='previous'?v.previous.at(-1):v.offset;
    const result=await api(v,'log',{ref:v.ref,query:v.query,offset});
    if(!valid())return;
    if(what==='previous')v.previous.pop();
    gitPage(v,result,offset,what==='more');
    if(keep?.id)v.selected=v.commits.findIndex(c=>c.id===keep.id);
    if(keep?.id&&v.selected>=0)v.page=keep.page;
    if(v.selected<0&&['more','previous'].includes(what))positions.clear();
    if(v.selected<0&&v.commits.length&&detailed(v)){
     v.selected=0
    }
    if(!v.detail&&v.selected>=0&&detailed(v)){
     const detail=await api(v,'commit',{id:v.commits[v.selected].id});
     if(valid())v.detail=detail
    }
   }else if(v.choice==='compare'&&what!=='patch'){
    const [a,b]=gitEndpoints(v.base.branches,v.from,v.to);
    if(!a||!b)return;
    v.from=a.name;v.to=b.name;
    const detail=await api(v,'compare',{from:a.id,to:b.id});
    if(valid())v.detail=detail
   }else if(what==='commit'){
    const detail=await api(v,'commit',{id:v.commits[v.selected].id});
    if(valid())v.detail=detail
   }
   if(!valid())return;
   if(v.choice==='trees'||!detailed(v)&&!(v.choice==='changes'&&v.inline))return;
   if(what!=='patch'&&(what!=='more'||v.file<0)){
    const index=files(v).findIndex(f=>!f.locked&&f.path===keep?.file?.path&&f.kind===keep.file.kind);
    if(!detailed(v)&&index<0){v.inline=false;return}
    v.file=index<0?files(v).findIndex(f=>!f.locked):index;
    if(index>=0&&v.choice!=='log')v.page=keep.page
   }
   const file=files(v)[v.file];
   if(!v.patch&&file&&!file.locked){
    const patch=await api(v,'patch',{kind:file.kind,id:v.commits[v.selected]?.id,path:file.path,from:v.detail?.from,to:v.detail?.to});
    if(valid())v.patch=patch
   }
  }catch(e){
   if(valid())failure(v,e)
  }finally{
   if(valid()){v.loading='';publish(v);watch()}
  }
 }
 function failure(v,e){
  v.problem=String(e);
  v.base=v.detail=v.patch=null;v.commits=[];v.selected=v.file=-1;v.page='list';
  v.offset=0;v.stale=false
  if(v.remote&&centre.read()?.kind==='git')centre.action('close')
 }
 function reviewWorker(uid){
  const s=cur(),worker=state.sessions.find(t=>t.uid===uid);
  if(desktop.child||shared()||!enabled()||modeOf(s)<2||!worker?.worktree||
    worker.parentUid!==state.sessions[topId()].uid||!roots(s).some(r=>r.id===worker.localId&&r.level>=2))return;
  reviewView.openWorker(worker)
 }
 // Auto-cleanup retires a worker's folder but keeps its branch.
 function workerHistory(uid){
  const worker=chat(uid);
  if(!worker)return;
  choices.set(cur().uid,{id:worker.localId,own:uid,choice:'log'});
  ++generation;current=null;positions.clear();
  perform('mode:0');perform('tool:1')
 }
 // The review's side panel shares these tabs.
 function show(choice){
  const s=cur(),id=shared()?.key||s.uid;
  choices.set(id,{...choices.get(id),choice});
  if(current?.uid===id)++generation;
  current=null;positions.clear();
  perform('mode:0');perform(shared()?'peer:tool:git':'tool:1')
 }
 const pauseWatch=()=>document.hidden&&!desktop.gitOut;
 function watch(){
  clearTimeout(watchTimer);watchTimer=null;
  if(!current||!open()||desktop.child||pauseWatch())return;
  watchTimer=setTimeout(checkOutside,current.remote?15000:6000)
 }
 async function checkOutside(){
  const v=current,token=generation;
  const quiet=()=>!composing&&!v.loading&&!v.error&&currentView(v)&&open()&&
   !pauseWatch()&&!document.activeElement?.matches('[data-git-query],[data-git-select]')&&
   !(document.getSelection()?.toString()&&document.activeElement?.closest('.gitLive'));
  if(!v||!quiet()||!v.base||v.stale)return watch();
  try{
   const {stamp}=await api(v,'stamp');
   if(token!==generation||!quiet()||stamp===v.base.stamp)return;
   // Moving refs would shift the cursor of a deep history search. Keep the
   // current page visible until the user explicitly restarts from the head.
   if(v.choice==='log'&&(v.previous.length||v.starts.length>1)){v.stale=true;publish(v)}
   else{
    const base=await api(v,'status');
    if(token===generation&&quiet()){remember();await load(v,'status',base)}
   }
  }catch(e){
   if(token===generation&&currentView(v)){failure(v,e);publish(v)}
  }finally{watch()}
 }
 document.addEventListener('visibilitychange',()=>{
  clearTimeout(watchTimer);
  if(!desktop.child&&current&&open()&&!pauseWatch())checkOutside()
 });
 function mount(force=false){
  if(desktop.child){draw();return}
  reviewView.mount();centre.mount();
  if(shared()&&desktop.gitOut)desktop.syncGit(null);
  if(!enabled()||!open()){
   clearTimeout(watchTimer);watchTimer=null;composing=false;
   if(current&&currentView(current)&&document.querySelector('.trayClosed [data-git-slot]'))return;
   if(current){++generation;current=null;positions.clear()}
   if(desktop.gitOut)desktop.syncGit(null);
   return
  }
  const s=cur();
  if(!current||current.key!==scope(s)){
   ++generation;positions.clear();
   const v=current=init(s);
   if(!v.error)load(v);else publish(v);
   return
  }
  const v=current;
  // A hidden tray stops its timer. Showing the same slot needs no re-query
  // of its history, but must resume checking for external changes.
  if(!watchTimer&&!v.loading)watch();
  if(force)load(v);
  else if(detailed(v)&&v.base&&!v.loading&&!v.detail&&!v.patch&&v.choice!=='trees'&&(v.commits.length||v.base.files.length)){
   // The list was opened on its own; now its detail has room too.
   if(v.choice==='log'&&v.commits.length){v.selected=Math.max(0,v.selected);load(v,'commit')}
   else if(v.choice==='changes'){v.file=files(v).findIndex(f=>!f.locked);if(v.file>=0)load(v,'patch');else draw()}
   else draw()
  }
  else if(detailed(v)&&v.choice==='compare'&&v.detail?.files.length&&v.file<0&&!v.patch&&!v.loading){
   const read=centre.read();
   v.file=v.detail.files.findIndex(f=>!f.locked&&f.path===read?.file);
   if(v.file<0)v.file=v.detail.files.findIndex(f=>!f.locked);
   if(v.file>=0)load(v,'patch');else draw()
  }
  else{
   draw();if(desktop.gitOut&&!v.remote)desktop.syncGit(v)
  }
 }
 function receive(v){
  if(!desktop.child||v&&v.uid!==cur().uid)return;
  if(!v||v.uid!==current?.uid||v.id!==current.id||v.own!==current.own||v.worker!==current.worker)positions.clear();
  else if(v.query===current.query&&current.input!=null)v.input=current.input;
  current=v;draw()
 }
 function refresh(id){
  if(!desktop.child){reviewView.refresh(id);centre.refresh(id)}
  if(desktop.child||!current||current.remote||current.id!==id||!open())return;
  clearTimeout(refreshTimer);
  const target=current;
  refreshTimer=setTimeout(()=>{if(currentView(target)&&open()&&!target.loading)load(target)},500)
 }
 const icon=(a,n,t)=>ib('vcs:'+a,n,t,'flatIc',13);
 const option=(i,name,selected)=>'<option value="'+i+'"'+(selected?' selected':'')+'>'+esc(name)+'</option>';
 const nav=(a,label,selected)=>btn('vcs:'+a,label,'gitTab'+(selected?' selected':''),'','aria-pressed="'+selected+'"');
 const chip={index:'스테이징',work:'작업 중',new:'새 파일',commit:'커밋',compare:'비교'};
 const flag={A:'추가',D:'삭제',M:'수정',U:'충돌',T:'유형 변경','?':'추적 전'};
 // Tabs shared by this panel and the review's side panel.
 function tabs(on,counts={},end=''){
  return '<div class="subTabs row">'+each([['changes','변경'],['log','기록'],['compare','비교'],...(shared()?[]:[['trees','워크트리']])],([id,name])=>
   nav(id,name+(counts[id]?'<small>'+counts[id]+'</small>':''),on===id))+
   ib('vcs:more','MoreHorizontal','비교·워크트리','flatIc gitSections',15)+end+'</div>'
 }
 function header(v){
  const b=v.base,log=v.choice==='log';
  const names=each(v.repos,(r,i)=>option(i,r.name+(r.locked?' · 제한':''),r.id===v.id));
  const branch=b?b.trees.find(t=>t.current)?.worker||b.branch:'';
  return '<div class="toolLine row"><select data-git-select="repo" aria-label="Git 저장소"'+(v.repos.length<2?' disabled':'')+'>'+names+'</select>'+
   (noFolder(b?.place)?placeLabel(b.place):'<span class="cut dimText" title="'+esc(branch)+'">'+esc(branch)+'</span>')+'<span class="grow"></span>'+
   (v.worker||v.own&&v.problem?btn('vcs:root','기본 폴더','flatBtn accent','기본 작업 폴더로 돌아가기'):
    v.home?btn('vcs:home','작업 폴더','flatBtn accent','이 대화의 작업 폴더로 돌아가기'):'')+
   (log?btn('vcs:find',ic('Search',14),'flatIc'+selected(finding||!!v.query),'커밋 검색','aria-expanded="'+(finding||!!v.query)+'"'):'')+
   icon('refresh','RefreshCw','새로고침'+(v.updated?' · 마지막 조회 '+v.updated:''))+'</div>'+
   tabs(v.choice,b?{changes:b.files.length?b.files.length+(b.clipped?'+':''):0,trees:v.remote?0:b.trees.length}:{},
    log&&b?'<select class="end" data-git-select="ref" aria-label="브랜치 필터">'+option(-1,'모든 브랜치',!v.ref)+(v.remote?'':option(-2,'현재 HEAD',v.ref==='HEAD'))+
     each(b.branches,(b,i)=>option(i,b.name,v.refName===b.name))+'</select>':'')+
   (log&&b?'<div class="toolSearch row"'+(finding||v.query?'':' hidden')+'>'+icon('search','Search','커밋 검색')+'<input type="search" data-git-query aria-label="커밋 검색" maxlength="128" placeholder="작성자, 메시지, 날짜, 해시" value="'+esc(v.input??v.query)+'"></div>':'')+
   (v.stale?btn('vcs:refresh','변경 감지 · 최신 내역부터 다시 보기','gitMore flatBtn accent'):'')
 }
 const ROW=28,laneX=n=>5+Math.min(n,6)*11;
 const laneSvg=(width,body)=>'<svg class="gitLane" width="'+(laneX(width-1)+5)+'" height="'+ROW+'" aria-hidden="true">'+body+'</svg>';
 function graph(lane,width,head){
  const segment=([a,b,t,u])=>'<path class="lane'+(t===0?a:b)%4+'" d="M'+laneX(a)+' '+t*ROW+' C'+laneX(a)+' '+(t+u)*ROW/2+' '+laneX(b)+' '+(t+u)*ROW/2+' '+laneX(b)+' '+u*ROW+'"/>';
  return laneSvg(width,lane.edges.map(segment).join('')+'<circle class="lane'+lane.index%4+(head?' head':'')+'" cx="'+laneX(lane.index)+'" cy="'+ROW/2+'" r="3.25"/>')
 }
 // Lines that reach the next commit run on beside the date above it.
 const through=(lane,width)=>laneSvg(width,[...new Set(lane.edges.filter(e=>e[2]===0).map(e=>e[0]))].map(a=>'<path class="lane'+a%4+'" d="M'+laneX(a)+' 0V'+ROW+'"/>').join(''));
 const dayText=date=>{
  const [y,m,d]=date.slice(0,10).split('-').map(Number);
  return (y===new Date().getFullYear()?'':y+'년 ')+m+'월 '+d+'일'
 };
 function history(v){
  const lanes=v.query?[]:gitLanes(v.commits),width=Math.max(1,...lanes.map(row=>row.width)),open=readId();
  let day='';
  const list=each(v.commits,(c,i)=>{
   const on=detailed(v)?i===v.selected:c.id===open,date=c.date.slice(0,10);
   const heading=date===day?'':'<h3 class="row">'+(lanes[i]?through(lanes[i],width):'')+dayText(day=date)+'</h3>';
   return heading+btn('vcs:commit:'+i,(lanes[i]?graph(lanes[i],width,/\bHEAD\b/.test(c.refs)):'')+'<span class="cut grow">'+esc(c.subject||'제목 없음')+'</span>'+
    (c.refs?'<span class="gitRef cut">'+esc(c.refs.replace(/^HEAD -> /,''))+'</span>':'')+'<small class="cut">'+esc(c.author)+'</small>',
    'toolRow gitCommit'+(on?' selected':''),[c.subject,c.author+' · '+c.date.slice(0,16).replace('T',' ')+' · '+c.id.slice(0,8),c.refs].filter(Boolean).join('\n'),'aria-pressed="'+on+'"')
  });
  const more=v.offset?btn('vcs:more',v.query?'이전 내역 계속 검색':'이전 커밋 더 보기','flatBtn accent gitMore','',v.loading||v.stale?'disabled':''):'';
  const newer=v.previous.length?btn('vcs:previous','더 최근 커밋 보기','flatBtn accent gitMore','',v.loading||v.stale?'disabled':''):'';
  const dense=width>7?'<small class="gitNote">8번째부터는 한 열에 모아 표시합니다.</small>':'';
  return dense+'<div class="toolRows scroll grow" data-git-scroll="commits">'+newer+list+(!list&&!v.loading?empty(v.base?.empty?'아직 커밋이 없습니다.':v.query?'일치하는 커밋이 없습니다.':'표시할 내역이 없습니다.'):'')+more+
   (v.logClipped?empty('일부 내역만 표시했습니다.'):'')+'</div>'
 }
 function compare(v){
  const branches=v.base.branches;
  if(branches.length<2)return empty('비교하려면 브랜치가 두 개 이상 필요합니다.');
  const select=(key,label)=>'<select data-git-select="'+key+'" aria-label="'+label+' 브랜치" title="'+label+' · '+esc(v[key]||'')+'">'+
   each(branches,(b,i)=>option(i,b.name,b.name===v[key]))+'</select>';
  const list=files(v),sum=amounts(list);
  return '<div class="gitCompare row">'+select('from','기준')+ic('ArrowRight',13)+select('to','대상')+'<span class="grow"></span>'+icon('swap','ArrowUpDown','기준과 대상 바꾸기')+'</div>'+
   (list.length?'<h3 class="toolHeading row">파일 '+list.length+(v.detail.clipped?'+':'')+'개<span class="end">'+sum+'</span></h3>':'')+changed(v)
 }
 function trees(v){
  return '<div class="toolRows scroll grow" data-git-scroll="trees">'+each(v.base?.trees||[],(t,i)=>{
   const flags=[t.locked?'잠금':'',t.stale?'정리 필요':'',t.current?'현재':''].filter(Boolean).join(' · ');
   const text=ic('GitBranch',14)+'<span class="cut grow">'+esc(t.worker||t.branch||t.label)+'</span><small>'+esc(flags)+'</small>',tip=[t.worker,t.branch,t.id?.slice(0,8)].filter(Boolean).join(' · ');
   return t.uid&&!t.stale?btn('vcs:tree:'+i,text,'toolRow gitCommit'+(t.current?' selected':''),'워커의 변경 보기 · '+tip):'<div class="toolRow row gitCommit'+(t.current?' selected':'')+'" title="'+esc(tip)+'">'+text+'</div>'
  })+'</div>'
 }
 function amounts(list){
  const known=list.filter(f=>f.added!=null);
  return known.length?'<span class="rvSum"><span class="good">+'+known.reduce((n,f)=>n+f.added,0)+'</span><span class="red">−'+known.reduce((n,f)=>n+f.removed,0)+'</span></span>':''
 }
 function changed(v){
  const list=files(v),counts=v.choice==='changes'?reviewView.counts(v.worker||v.id):null,open=centre.read();
  const seen=new Set(),ambiguous=new Set();
  if(!detailed(v))for(const f of list){
   const name=f.path.split('/').pop();if(seen.has(name))ambiguous.add(name);seen.add(name)
  }
  return '<div class="gitFiles toolRows scroll" data-git-scroll="files">'+each(list,(f,i)=>{
   const word=flag[f.change]||f.change,label=word+' · '+f.path,on=detailed(v)||v.inline?v.file===i:open?.type===v.choice&&open.file===f.path&&f.kind===open.fileKind;
   const n=f.added==null?counts?.get(f.path):f;
   const name=detailed(v)||ambiguous.has(f.path.split('/').pop())?reviewView.pathHtml(f.path):'<b class="cut">'+esc(f.path.split('/').pop())+'</b>';
   return btn('vcs:file:'+i,(f.locked?ic('Lock',12):'')+name+'<span class="grow"></span>'+
    (f.locked?'<small>보호</small>':(f.kind==='index'?'<small>'+chip.index+'</small>':'')+(f.change!=='M'&&f.change!=='A'&&f.change!=='?'?'<small'+(f.change==='U'?' class="gold"':'')+'>'+word+'</small>':'')+
     (n?.added!=null?amounts([n]):f.change==='A'||f.change==='?'?'<small>'+word+'</small>':'')),
    'toolRow gitFile'+(on?' selected':''),f.locked?'보호 경로 · 미리보기 제한':label,f.locked?'disabled':'aria-pressed="'+on+'"')
  })+((v.choice==='changes'?v.base:v.detail)?.clipped?empty('처음 600개 파일까지 표시합니다.'):'')+
    (!list.length&&!v.loading&&!v.problem?empty(v.choice==='log'?'이 커밋의 변경 파일이 없습니다.':v.choice==='compare'?'두 지점의 파일이 같습니다.':noFolder(v.base?.place)?'작업 폴더가 정리돼 커밋한 내역만 볼 수 있습니다.':v.remote?'추적 중인 파일의 변경이 없습니다.':'작업 트리가 깨끗합니다.'):'')+'</div>'
 }
 function summary(v){
  const c=v.commits[v.selected];if(!c)return '';
  return '<div class="gitMeta"><div class="row"><b class="cut">'+esc(c.author)+'</b><span class="mono end">'+esc(c.id.slice(0,9))+'</span>'+icon('copy','Copy','커밋 해시 복사')+icon('mention:commit','AtSign','커밋을 대화에 참조')+citeBtn('cite:commit','commit',v,c)+'</div>'+
   '<div class="muted">'+esc(c.date.slice(0,16).replace('T',' '))+(c.parents.length>1?' · 첫 부모와 비교':'')+'</div>'+
   '<div class="gitSubject">'+esc(v.detail?.body||c.subject)+(v.detail?.bodyClipped?'…':'')+'</div>'+
   (c.refs?'<div class="cut accent" title="'+esc(c.refs)+'">'+esc(c.refs)+'</div>':'')+'</div>'
 }
 function delta(v){
  const f=files(v)[v.file],p=v.patch;
  if(!f)return empty('변경 파일을 선택하세요.');
  if(!p)return empty(v.loading?'변경 내용을 읽는 중…':'표시할 변경 내용이 없습니다.');
  const raw=p.text,large=raw.length>100000||raw.split('\n',1802).length>1800;
  const result=large?null:patchRows(raw,f.kind==='new');
  const totals=result?'<span class="good">+'+result.added+'</span><span class="red">−'+result.removed+'</span>':'';
  const docked=!detailed(v)&&v.choice==='changes';
  const head='<div class="gitPath row">'+(docked?'<div class="grow cut" title="'+esc(f.path)+'">'+reviewView.pathHtml(f.path)+'</div>'+icon('review:'+v.file,'Maximize2','전체 변경 검토 열기'):'<span class="cut grow" title="'+esc(f.path)+'">'+esc(f.path)+'</span>'+totals)+
   icon('mention:file','AtSign','파일을 대화에 참조')+icon('mention:diff','FileDiff','변경 내용을 대화에 참조')+citeBtn('cite:file','file',v,v.commits[v.selected],f,v.detail,p)+'</div>';
  if(p.binary||!raw)return head+empty(p.binary?'바이너리 파일입니다.':'내용 차이가 없습니다.');
  // Keep rename, mode and no-newline markers alongside the actual hunks.
  const rows=result?.rows.filter(row=>row.cls!=='meta'||!/^(diff --git |index [0-9a-f]+\.\.|--- |\+\+\+ )/.test(row.line));
  const body=large?'<pre>'+esc(raw)+'</pre>':each(rows,row=>'<div class="gitLine '+(row.cls||'')+'"><i>'+ (row.a||'')+'</i><i>'+(row.b||'')+'</i><code>'+esc(row.line)+'</code></div>');
  return head+(p.clipped?empty('앞부분 192 KiB만 표시합니다.'):'')+'<div class="gitPatch scroll" tabindex="0" aria-label="파일 변경 내용" data-git-scroll="diff"><div>'+body+'</div></div>'
 }
 function adjacent(v,step){
  const log=v.choice==='log',items=log?v.commits:files(v);
  let i=(log?v.selected:v.file)+step;
  while(items[i]?.locked)i+=step;
  return items[i]?i:-1
 }
 function stack(v,log,list){
  const items=log?v.commits:files(v),ix=log?v.selected:v.file,name=log?'커밋':'파일';
  const move=(step,arrow,label)=>btn('vcs:step:'+step,ic(arrow,15),'flatIc',label+' '+name,
   v.loading||adjacent(v,step)<0?'disabled':'');
  const bar='<div class="row gitDetailBar"><strong>'+name+' 상세</strong><small class="end">'+
   (ix+1)+' / '+items.length+'</small>'+move(-1,'ChevronUp','이전')+move(1,'ChevronDown','다음')+'</div>';
  const info=log?'<div class="gitInfo col">'+summary(v)+changed(v)+'</div>':'';
  return '<div class="gitStack '+(log?'log':'changes')+'"><div class="gitList col">'+list+'</div>'+
   (items[ix]?'<div class="gitDetails col">'+bar+'<div class="gitDetailBody">'+info+
    '<div class="gitPreview col">'+delta(v)+'</div></div></div>':'')+'</div>'
 }
 function panel(v){
  const log=v.choice==='log',treesTab=v.choice==='trees';
  const narrowDetail=v.page==='detail';
  const list=!v.base?'':log?history(v):treesTab?trees(v):v.choice==='compare'?compare(v):changed(v);

  const wide=detailed(v),head=header(v)+(v.problem?'<div role="alert" class="gitNote gold">'+esc(v.problem)+'</div>':'')+
    (v.loading?'<div role="status" class="gitWait">Git 조회 중…</div>':'');
  if(!wide&&v.choice==='changes'&&v.inline&&files(v)[v.file]&&!files(v)[v.file].locked)
   return head+'<div class="gitStack changes gitInline"><div class="gitList col">'+list+'</div><div class="gitPreview col">'+delta(v)+'</div></div>';
  if(!wide)return head+'<div class="gitList col'+(treesTab?' treesOnly':'')+'">'+list+'</div>';
  if(v.base&&(log||v.choice==='changes'))return head+stack(v,log,list);
  const selection=log&&v.selected>=0?summary(v)+changed(v):'';
  return head+
    '<div class="gitColumns'+(narrowDetail?' detailOpen':'')+(treesTab?' treesOnly':'')+'">'+
    '<div class="gitList col">'+list+'</div>'+
    (treesTab?'':(
      '<div class="gitDetails col">'+btn('vcs:back',ic('ChevronLeft',12)+(log?'커밋 목록':'변경 목록'),'gitBack flatBtn')+selection+delta(v)+'</div>'))+'</div>'
 }
 function draw(){
  const v=current;
  for(const box of document.querySelectorAll('[data-git-slot]')){
   const token=[v?.uid,v?.revision,ui.expanded,desktop.child,finding,centre.read()?.key,v?.choice==='changes'&&reviewView.counts(v.worker||v.id)?.size].join(':');
   if(box.dataset.gitPaint===token)continue;
   const old=document.activeElement,focused=box.contains(old),go=focused&&old.dataset.go;
   const edit=focused&&old.hasAttribute('data-git-query')?[old.selectionStart,old.selectionEnd]:null;
   const previousRow=box.querySelector('.gitStack>.gitList .selected')?.dataset.go;
   box.dataset.gitPaint=token;
   box.innerHTML=(!v||v.uid!==(shared()?.key||cur().uid)?empty('Git 저장소를 불러오는 중…'):v.error?empty(v.error):panel(v));
   for(const node of box.querySelectorAll('[data-git-scroll]')){
    const [y,x]=positions.get(node.dataset.gitScroll)||[0,0];node.scrollTop=y;node.scrollLeft=x
   }
   const row=box.querySelector('.gitStack>.gitList .selected');
   if(row&&previousRow&&previousRow!==row.dataset.go){
    const list=row.closest('[data-git-scroll]');
    const rect=row.getBoundingClientRect(),bounds=list.getBoundingClientRect();
    list.scrollTop+=Math.min(0,rect.top-bounds.top)||Math.max(0,rect.bottom-bounds.bottom);
    positions.set(list.dataset.gitScroll,[list.scrollTop,list.scrollLeft])
   }
   if(edit){
    const input=$('[data-git-query]',box);
    if(input){input.focus({preventScroll:true});input.setSelectionRange(...edit)}
   }else if(focused&&old.dataset.gitSelect){
    box.querySelector('[data-git-select="'+CSS.escape(old.dataset.gitSelect)+'"]')?.focus({preventScroll:true})
   }else if(go){
    const b=$('[data-go="'+CSS.escape(go)+'"]',box);
    if(b?.clientWidth)b.focus({preventScroll:true})
   }
  }
 }
 // Beside the text reference: the same choice, held by the host. With a patch
 // of the folder it names the version, or null where this conversation has its
 // files elsewhere. An older one names none, its references are of that folder.
 const citeOf=(kind,v,commit,file,range,patch)=>{
  const room=shared();
  if(desktop.child||room&&(room.id!==v.id||!remoteUI.cites(room.peer)))return null;
  return gitCite(kind,{id:v.id,worker:!patch||patch.version===null,remote:!!room,seen:patch?.version},commit,file,range)
 };
 const citeBtn=(go,...at)=>citeOf(...at)?icon(go,'Plus','대화에 추가'):'';
 const cite=(...at)=>{const item=citeOf(...at);if(item)return pickedRefs.add(item)};
 const mention=(v,kind)=>refer(kind,v,v.commits[v.selected],files(v)[v.file],v.detail);
 function refer(kind,{id,worker},commit,file,range){
  const room=shared(),repo=(room?sharedRepos(room):roots(cur())).find(r=>r.id===id);
  const ref=gitReference(kind,repo?.name,commit,file,range,worker);
  if(!ref)return;
  const append=text=>text+(text&&!/\s$/.test(text)?' ':'')+ref+' ';
  if(room){
   const box=$('#peerDraft');
   if(!box||box.readOnly||room.id!==id)return toast('이 레포의 공유 대화에서 참조해 주세요.');
   box.value=append(box.value);box.dispatchEvent(new Event('input',{bubbles:true}));return focusDraft()
  }
  const s=cur();
  if(!agentOn(s)||!roots(s).some(r=>r.id===id&&r.level>=2))return;
  if(s.parent!=null&&s.localId!==id)return toast('워커가 맡은 레포에서 참조해 주세요.');
  s.draft=append(s.draft||'');ui.mobileTool=false;
  if(ui.expanded)toggleTool();
  if(lay().mode===3)perform('mode:0');else render();
  focusDraft()
 }
 // --- one commit or comparison, read in the centre ---
 const readId=()=>{const r=centre.read();return r?.type==='log'?r.commit.id:''};
 function canRead(r){
  const room=shared();
  if(!enabled()||!!room!==r.remote)return false;
  return room?sharedRepos(room).some(x=>x.id===r.id&&readGrant(room,x)===r.grant):modeOf(cur())>=2&&roots(cur()).some(x=>x.id===r.id&&x.level>=2)
 }
 function openRead(v,item){
  const room=shared(),r={kind:'git',id:v.id,own:v.own||'',worker:v.worker,remote:!!room,grant:room?readGrant(room,sharedRepos(room).find(x=>x.id===v.id)):null,
   patches:new Map(),open:new Map(),...item};
  r.key=[r.id,r.own,r.worker,r.grant,r.type,r.commit?.id||r.range?.from+'-'+r.range?.to,r.fileKind||''].join('|');
  const old=centre.read();
  centre.open(old?.key===r.key&&!old.problem?Object.assign(old,{file:r.file}):r);
  if(r.file)aim(centre.read())
 }
 // Two states of a repository from outside the panel.
 const between=(id,range,title)=>openRead({id,worker:''},{type:'compare',range,title,hint:title+' · '+range.to.slice(0,8),icon:'GitCompareArrows'});
 const readCommit=(v,c,list)=>openRead(v,{type:'log',commit:c,list,title:c.subject||'제목 없음',icon:'GitCommitHorizontal',hint:c.subject+' · '+c.id.slice(0,8)});
 function showRead(box,r){
  if(box.owner!==r){box.owner=r;box.innerHTML='<div class="rvBar row readBar"></div><div class="rvFiles scroll" data-read-list><div class="readMessage"></div></div>'}
  drawRead(box,r);
  if(!r.files&&!r.loading&&!r.problem)loadRead(r)
 }
 const onRead=r=>centre.read()===r&&$('[data-read="git"]');
 async function loadRead(r){
  r.loading=true;
  try{
   if(r.type==='log'){r.detail=await ask(r,'commit',{id:r.commit.id});r.files=r.detail.files}
   else if(r.type==='compare'){r.detail=await ask(r,'compare',r.range);r.files=r.detail.files}
   else r.files=r.given;
   let rows=0;
   r.files.forEach((f,i)=>{rows+=(f.added||0)+(f.removed||0);if(!f.locked)r.open.set(i,i<12&&rows<3000)})
  }catch(e){r.problem=String(e?.message??e)}
  r.loading=false;
  repaint(r);
  if(r.file)aim(r);
  fillRead(r)
 }
 const repaint=r=>{const box=onRead(r);if(box)drawRead(box,r)};
 // Open the asked file and bring it to the top once its lines are there.
 async function aim(r){
  const i=r.files?.findIndex(f=>f.path===r.file&&(!r.fileKind||f.kind===r.fileKind))??-1;
  if(i<0)return;
  r.open.set(i,true);repaint(r);
  const place=()=>{const box=onRead(r),el=box&&$$('article',box)[i];if(el)$('.rvFiles',box).scrollTop=el.offsetTop};
  place();await fillRead(r);if(r.files[i].path===r.file)place()
 }
 async function fillRead(r){
  if(r.filling)return r.filling;
  return r.filling=(async()=>{
   for(let i;onRead(r)&&(i=(r.files||[]).findIndex((f,i)=>r.open.get(i)&&!f.locked&&!r.patches.has(i)))>=0;){
    const f=r.files[i];
    try{
     const p=await ask(r,'patch',{kind:f.kind,id:r.commit?.id,path:f.path,from:r.detail?.from,to:r.detail?.to});
     r.patches.set(i,{...reviewRows(p,f.kind==='new'),version:p.version})
    }catch(e){r.patches.set(i,{rows:[],problem:String(e?.message??e),version:null})}
    repaint(r)
   }
  })().finally(()=>{r.filling=null})
 }
 function drawRead(box,r){
  const [bar,list]=box.children,c=r.commit,split=lay().diffStyle===2,at=r.list?.findIndex(x=>x.id===c.id)??-1;
  const step=(n,arrow,label)=>btn('vcs:readStep:'+n,ic(arrow,15),'flatIc',label,at<0||!r.list[at+n]?'disabled':'');
  const barHtml=(c?'<span class="cut" title="'+esc(c.author)+'">'+esc(c.author)+'</span><small>'+dayText(c.date)+' '+esc(c.date.slice(11,16))+'</small>':'<span class="cut">'+esc(r.title)+'</span>')+
   (r.files?.length?'<small>파일 '+r.files.length+(r.detail?.clipped?'+':'')+'개</small>'+amounts(r.files):'')+'<span class="grow"></span>'+
   (r.loading?'<i class="spin" role="status" aria-label="변경 내용을 읽는 중"></i>':'')+
   btn('vcs:readSplit',ic('Columns2',15),'flatIc'+selected(split),'이전과 변경 후를 나란히 표시','aria-pressed="'+split+'"')+
   (c?step(-1,'ChevronUp','더 최근 커밋')+step(1,'ChevronDown','이전 커밋')+icon('readCopy','Copy','해시 복사 · '+c.id.slice(0,7))+icon('readRef:commit','AtSign','커밋을 대화에 참조')+citeBtn('readCite:commit','commit',r,c):'');
  paint(bar,barHtml);
  const [subject,...rest]=(r.detail?.body||c?.subject||'').split('\n'),body=rest.join('\n').trim();
  paint(list.firstChild,r.problem?'<div class="gitNote gold" role="alert">'+esc(r.problem)+'</div>':
   (c?'<p>'+esc(subject||'제목 없음')+'</p>'+(body?'<p class="readBody">'+esc(body)+(r.detail.bodyClipped?'…':'')+'</p>':'')+
    (c.refs||c.parents.length>1?'<small>'+[c.refs&&'<span class="accent">'+esc(c.refs)+'</span>',c.parents.length>1&&'첫 부모와 비교'].filter(Boolean).join(' · ')+'</small>':''):'')+
   (r.files&&!r.files.length?'<div class="gitNote">'+(c?'이 커밋의 변경 파일이 없습니다.':'두 지점의 파일이 같습니다.')+'</div>':''));
  const items=r.files||[];
  while(list.children.length>items.length+1)list.lastChild.remove();
  items.forEach((f,i)=>{
   let el=list.children[i+1];
   if(!el){el=document.createElement('article');el.innerHTML='<header class="row"></header><div class="rvBody"></div>';list.append(el)}
   const open=r.open.get(i),p=r.patches.get(i);
   paint(el.firstChild,f.locked?'<span class="rvName row">'+ic('Lock',14)+reviewView.pathHtml(f.path)+'</span><small>표시 제한</small>':
    btn('vcs:readToggle:'+i,ic(open?'ChevronDown':'ChevronRight',14)+reviewView.pathHtml(f.path),'rvName',f.path,'aria-expanded="'+!!open+'"')+
    (flag[f.change]&&f.change!=='M'?'<small>'+flag[f.change]+'</small>':'')+amounts([f])+
    '<span class="row rvActs end">'+icon('readRef:file:'+i,'AtSign','파일을 대화에 참조')+icon('readRef:diff:'+i,'FileDiff','변경 내용을 대화에 참조')+citeBtn('readCite:file:'+i,'file',r,r.commit,f,r.detail,p)+'</span>');
   paint(el.lastChild,!open||f.locked?'':!p?'<div class="gitNote">변경 내용을 읽는 중…</div>':p.problem?'<div class="gitNote gold">'+esc(p.problem)+'</div>':
    p.binary?'<div class="gitNote">바이너리 파일입니다.</div>':!p.rows.length?'<div class="gitNote">내용 차이가 없습니다.</div>':
    '<div class="rvCode" tabindex="0" role="group" aria-label="'+esc(f.path)+' 변경 내용">'+reviewCode(p.rows,split)+'</div>'+(p.more?'<div class="gitNote">일부만 표시했습니다. 나머지는 파일에서 확인하세요.</div>':''))
  })
 }
 // Leave what did not change, and the keyboard focus, where they are.
 function paint(el,html){
  if(el.shown===html)return;
  const go=el.contains(document.activeElement)&&document.activeElement.dataset.go;
  el.innerHTML=el.shown=html;
  if(go)$('[data-go="'+CSS.escape(go)+'"]',el)?.focus({preventScroll:true})
 }
 function readAct(op,a,b){
  const r=centre.read(),i=+a;
  if(r?.kind!=='git')return;
  if(op==='readSplit'){lay().diffStyle=lay().diffStyle===2?1:2;save();return repaint(r)}
  if(op==='readCopy')return skiffMenus.copy(r.commit.id,'커밋 해시를 복사했어요.');
  if(op==='readRef')return refer(a,r,r.commit,r.files?.[+b],r.detail);
  if(op==='readCite')return cite(a,r,r.commit,r.files?.[+b],r.detail,r.patches.get(+b));
  if(op==='readToggle'){r.open.set(i,!r.open.get(i));repaint(r);return fillRead(r)}
  if(op==='readStep'){
   const at=r.list.findIndex(c=>c.id===r.commit.id),next=r.list[at+i];
   if(at>=0&&next)return readCommit(r,next,r.list)
  }
 }
 function act(action,index,query){
  if(action.startsWith('read'))return readAct(action,index,query);
  const v=current;
  if(!v||v.uid!==(shared()?.key||cur().uid)||v.error)return;
  if(action==='find'){
   finding=!(finding||v.query);
   if(finding){draw();return $('[data-git-query]')?.focus()}
   v.input='';if(!v.query)return draw();
   action='search';query=''
  }
  if(action==='copy'){
   const id=v.commits[v.selected]?.id;
   if(id)return navigator.clipboard?.writeText(id).then(()=>toast('커밋 해시를 복사했어요.')).catch(()=>toast('복사 권한을 확인해 주세요.'))
  }
  if(action==='search'&&query===undefined)query=$('[data-git-query]')?.value||'';
  if(desktop.child)return desktop.gitAction({uid:v.uid,revision:v.revision,action,index,query});
  if(!currentView(v)||!open())return;
  remember();
  // A user may switch tabs while status is loading after closing a review.
  // Keep that request and apply the last choice when its snapshot arrives.
  // Once the base is present, load() invalidates the earlier tab's response.
  if(['log','changes','trees','compare'].includes(action)){
   if(action==='trees'&&v.remote||!v.base&&v.loading!=='status')return;
   v.choice=action;v.inline=false;v.page='list';positions.clear();
   return v.base?load(v,'filter'):publish(v)
  }
  if(v.loading&&action!=='repo'&&!['refresh','root','home'].includes(action))return;
  let n=Number(index);
  if(action==='step'){
   if(!v.base||!['log','changes'].includes(v.choice)||Math.abs(n)!==1)return;
   n=adjacent(v,n);
   action=v.choice==='log'?'commit':'file'
  }
  if(action==='repo'&&v.repos[n]){
   const old=centre.read();
   v.id=v.repos[n].id;v.own=!v.remote&&v.id===cur().localId?cur().uid:'';
   v.worker=v.input=v.query=v.ref=v.refName=v.tied=v.from=v.to=v.sought='';v.base=null;positions.clear();
   if(old?.kind==='git'&&old.id!==v.id)centre.action('close');
   return load(v)
  }
  if(['tree','root','home'].includes(action)){
   const tree=v.base?.trees[n];if(action==='tree'&&!tree?.uid||action==='home'&&!v.home)return;
   v.own=action==='home'?cur().uid:'';v.worker=action==='tree'?tree.uid:'';
   v.choice='changes';v.ref=v.refName=v.tied='';v.base=null;positions.clear();return load(v)
  }
  if(action==='refresh')return load(v);
  if(!v.base)return;
  if(action==='mention')return mention(v,index);
  if(action==='cite')return cite(index,v,v.commits[v.selected],files(v)[v.file],v.detail,v.patch);
  if(action==='ref'||action==='search'){
   if(action==='search')v.input=v.query=String(query||'').trim().slice(0,128);
   else{v.ref=n===-2?'HEAD':v.base.branches[n]?.id||'';v.refName=v.base.branches[n]?.name||''}
   positions.clear();return load(v,'filter')
  }
  if(v.choice==='compare'&&['from','to','swap'].includes(action)){
   if(action==='swap')[v.from,v.to]=[v.to,v.from];
   else if(v.base.branches[n])v[action]=v.base.branches[n].name;
   positions.clear();return load(v,'filter')
  }
  if(action==='more'&&v.offset&&!v.stale)return load(v,'more');
  if(action==='previous'&&v.previous.length&&!v.stale)return load(v,'previous');
  if(action==='back'){v.page='list';return publish(v)}
  positions.delete('diff');
  if(action==='commit'&&v.commits[n]){
   v.selected=n;v.page='detail';
   if(!detailed(v)){saveChoice(v);return readCommit(v,v.commits[n],v.commits.slice())}
   positions.delete('files');return load(v,'commit')
  }
  if((action==='file'||action==='review')&&files(v)[n]&&!files(v)[n].locked){
   const f=files(v)[n];
   if(action==='review'&&(!v.inline||v.choice!=='changes'||v.file!==n))return;
   if(!detailed(v)&&v.choice==='changes'&&action==='file'){
    if(v.inline&&v.file===n){v.inline=false;v.file=-1;v.patch=null;return publish(v)}
    v.inline=true;v.file=n;positions.delete('diff');return load(v,'patch')
   }
   if(!detailed(v)){
    if(v.choice==='compare')return openRead(v,{type:'compare',range:{from:v.detail.from,to:v.detail.to},title:v.from+' → '+v.to,icon:'GitCompareArrows',file:f.path,fileKind:f.kind});
    if(!v.apart&&reviewView.openFile({id:v.id,worker:v.worker,path:f.path}))return;
    return openRead(v,{type:'changes',given:[f],head:v.base.trees.find(t=>t.current)?.id,title:f.path.split('/').at(-1),hint:f.path,icon:'FileDiff',file:f.path,fileKind:f.kind})
   }
   v.file=n;v.page='detail';return load(v,'patch')
  }
 }
 function fromTool(msg){
  if(msg.uid!==current?.uid||msg.revision!==current?.revision||typeof msg.action!=='string')return;
  act(msg.action,msg.index,msg.query)
 }
 document.addEventListener('change',e=>{
  const field=e.target.dataset?.gitSelect;
  if(field)act(field,e.target.value)
 });
 document.addEventListener('input',e=>{
  if(current&&e.target.hasAttribute('data-git-query'))current.input=e.target.value
 });
 document.addEventListener('compositionstart',e=>{if(e.target.matches('[data-git-query]'))composing=true});
 document.addEventListener('compositionend',()=>{composing=false});
 document.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!composing&&!e.isComposing&&e.keyCode!==229&&e.target.hasAttribute('data-git-query')){
   e.preventDefault();e.stopPropagation();act('search')
  }
 },true);
 document.addEventListener('scroll',e=>{
  const key=e.target.dataset?.gitScroll;
  if(key)positions.set(key,[e.target.scrollTop,e.target.scrollLeft])
 },true);
 return {slot,enabled,remember,mount,receive,refresh,act,fromTool,reviewWorker,workerHistory,show,tabs,canRead,showRead,between,redraw:()=>current&&draw()}
})();
