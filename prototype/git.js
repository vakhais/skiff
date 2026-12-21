'use strict';
// The main window owns the short-lived query result. The tool window can
// request the same view but never invokes the registry or sends filesystem
// paths. No Git output, branch name or diff is saved in workspace storage.
const gitView=(()=>{
 let current=null,generation=0,serial=0,refreshTimer,watchTimer,composing=false;
 const choices=new Map(),positions=new Map();
 const roots=s=>projectFor(s)?.roots||[];
 const shared=()=>remoteUI.current();
 const sharedRepos=r=>{
  const byRepo=new Map();
  for(const x of remoteUI.rooms()){
   if(x.peer!==r.peer||x.scope!==r.scope||!x.gitRead)continue;
   const key=x.target||x.id;
   if(!byRepo.has(key)||x.id===r.id)byRepo.set(key,{id:x.id,name:x.repo||x.name,start:x.start})
  }
  return [...byRepo.values()]
 };
 const scope=s=>shared()?JSON.stringify([shared().key,shared().host,sharedRepos(shared())]):
  JSON.stringify([s.uid,s.localId,modeOf(s),roots(s).map(r=>[r.id,r.name,r.level]),ui.botPage]);
 const enabled=()=>!ui.botPage&&(shared()?shared().gitRead&&!shared().offline:!!cur()?.provider);
 const open=()=>!!document.querySelector('[data-git-slot]')||(!shared()&&desktop.gitOut);
 const reviewing=()=>!shared()&&lay().mode===3;
 const empty=label=>'<div class="gitNote">'+esc(label)+'</div>';
 const slot=(center=false)=>'<section class="gitLive col'+(center?' gitReview':'')+'" data-git-slot="'+(center?'center':'panel')+'" aria-label="'+(center?'Git 변경 검토':'Git 내역')+'"></section>';
 function init(s){
  const room=shared(),uid=room?.key||s.uid;
  const repos=room?sharedRepos(room):roots(s).map(r=>({name:r.name,id:r.id,locked:r.level<2}));
  const pref=choices.get(uid)||{},id=repos.some(r=>r.id===pref.id)?pref.id:room?.id||s.localId;
  const error=!desktop.enabled?'데스크톱 앱에서 사용할 수 있습니다.':room?'':!s.localId||!localRoot(s)?'등록된 프로젝트 대화를 선택하세요.':
   modeOf(s)<2?'선택 파일 모드에서는 전체 Git 내역을 열 수 없어요.':'';
  const review=reviewing();
  return {key:scope(s),uid,repos,id,review,error,remote:!!room,host:room?.host||remoteUI.machine(),autoWorker:!room&&(pref.focus||(!pref.id&&s.worktree?s.uid:null)),worker:pref.worker||'',choice:review?'changes':pref.choice||'log',
   from:pref.from,to:pref.to,starts:[],previous:[],
   query:pref.query||'',ref:pref.ref||'',refName:pref.refName||'',commits:[],offset:0,base:null,detail:null,selected:-1,file:-1,
   patch:null,loading:'',problem:'',page:'list',revision:++serial}
 }
 const files=v=>(v.choice==='changes'?v.base:v.detail)?.files||[];
 function saveChoice(v){
  const {id,worker,choice,query,ref,refName,from,to}=v;
  choices.set(v.uid,{id,worker,choice,query,ref,refName,from,to})
 }
 function currentView(v){return current===v&&enabled()&&v.key===scope(cur())}
 function remember(){
  for(const el of document.querySelectorAll('[data-git-scroll]'))positions.set(el.dataset.gitScroll,[el.scrollTop,el.scrollLeft])
 }
 function publish(v){
  if(!currentView(v))return;
  v.revision=++serial;
  saveChoice(v);draw();
  if(!v.remote&&desktop.gitOut)desktop.syncGit(v)
 }
 function api(v,action,fields={}){
  if(!currentView(v))throw Error('대화가 변경됐습니다.');
  const request={action,...fields};
  if(v.remote){
   const root=v.repos.find(r=>r.id===v.id);
   return remoteUI.rpc(shared().peer,{op:'gitRead',session:v.id,start:root.start,request})
  }
  return sourceApi('git_history',{request:{project:v.id,worker:v.worker||null,...request}})
 }
 async function load(v,what='status',snapshot=null){
  if(!currentView(v)||v.error)return;
  const selected=v.repos.find(r=>r.id===v.id);
  if(!selected||selected.locked){
   ++generation;v.base=v.detail=v.patch=null;v.file=v.selected=-1;v.commits=[];v.offset=0;v.page='list';
   v.problem='이 레포는 선택 파일만 조회할 수 있습니다.';v.loading='';return publish(v)}
  const token=++generation;
  const valid=()=>token===generation&&currentView(v);
  const reset=what==='status',keep=reset&&v.base?{id:v.commits[v.selected]?.id,file:files(v)[v.file],page:v.page}:null;
  v.problem='';v.loading=what;v.stale=false;
  if(reset){v.base=null;v.commits=[];v.offset=0}
  if(reset||what==='filter'){v.selected=-1;v.commits=[];v.offset=0;v.page='list';v.previous=[];v.starts=[]}
  if(!['more','patch'].includes(what)){v.detail=null;v.file=-1}
  if(what!=='more')v.patch=null;
  if(!snapshot)publish(v);
  try{
   if(reset){
    const base=snapshot||await api(v,'status');
    if(!valid())return;
    v.base=base;v.updated=new Date().toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',hour12:false});
    if(v.refName){
     const branch=base.branches.find(b=>b.name===v.refName);
     v.ref=branch?.id||'';if(!branch)v.refName=''
    }
    for(const t of v.remote?[]:base.trees){
     const worker=state.sessions.find(w=>w.worktree&&w.localId===v.id&&w.uid===t.label&&t.branch==='skiff/'+w.uid);
     if(worker){t.uid=worker.uid;t.worker=tag(state.sessions.indexOf(worker))+' · '+worker.name}
    }
   }
   if(v.autoWorker){
    const uid=v.autoWorker,active=v.base?.trees.find(t=>t.uid===uid&&!t.stale);
    v.autoWorker=null;
    if(active&&!active.current){v.worker=active.uid;v.base=null;return load(v)}
    if(!active){
     // Auto-cleanup retires the directory, but keeps the worker branch for
     // resuming. Read that branch without recreating a checkout just to view it.
     const branch=v.base.branches.find(b=>b.name==='skiff/'+uid);
     if(!branch)throw Error('이 워커의 워크트리와 브랜치를 찾을 수 없습니다.');
     v.choice='log';v.ref=branch.id;v.refName=branch.name;v.input=v.query=''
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
    if(v.selected<0&&v.commits.length){
     v.selected=0
    }
    if(!v.detail&&v.selected>=0){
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
   if(v.choice==='trees')return;
   if(what!=='patch'&&(what!=='more'||v.file<0)){
    const index=files(v).findIndex(f=>!f.locked&&f.path===keep?.file?.path&&f.kind===keep.file.kind);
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
 }
 function reviewWorker(uid){
  const s=cur(),worker=state.sessions.find(t=>t.uid===uid);
  if(desktop.child||shared()||!enabled()||modeOf(s)<2||!worker?.worktree||
    worker.parentUid!==state.sessions[topId()].uid||!roots(s).some(r=>r.id===worker.localId&&r.level>=2))return;
  choices.set(s.uid,{id:worker.localId,focus:uid,choice:'changes'});
  ++generation;current=null;positions.clear();
  perform('mode:3')
 }
 const pauseWatch=()=>document.hidden&&!desktop.gitOut;
 function watch(){
  clearTimeout(watchTimer);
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
  if(shared()&&desktop.gitOut)desktop.syncGit(null);
  if(!enabled()||!open()){
   clearTimeout(watchTimer);composing=false;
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
  if(v.review!==reviewing()){
   v.review=!v.review;
   if(v.review&&v.choice!=='changes'){v.choice='changes';return load(v)}
   publish(v)
  }else if(force)load(v);
  else{
   draw();if(desktop.gitOut&&!v.remote)desktop.syncGit(v)
  }
 }
 function receive(v){
  if(!desktop.child||v&&v.uid!==cur().uid)return;
  if(!v||v.uid!==current?.uid||v.id!==current.id||v.worker!==current.worker)positions.clear();
  else if(v.query===current.query&&current.input!=null)v.input=current.input;
  current=v;draw()
 }
 function refresh(id){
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
 function header(v){
  const b=v.base;
  const repo='<select data-git-select="repo" aria-label="Git 저장소">'+each(v.repos,(r,i)=>option(i,r.name+(r.locked?' · 제한':''),r.id===v.id))+'</select>';
  return '<div class="gitTop row">'+ic('Folder',13)+repo+
   (v.worker?btn('vcs:root','기본 트리','flatBtn accent','기본 작업 트리로 돌아가기'):'')+
   icon('refresh','RefreshCw','Git 새로고침'+(v.updated?' · 마지막 조회 '+v.updated:''))+'</div>'+
   (b?'<div class="gitHead row" title="'+esc(b.branch)+'">'+ic('GitBranch',13)+'<span class="cut mono">'+esc(b.trees.find(t=>t.current)?.worker||b.branch)+'</span><time class="end">'+esc(v.updated)+'</time></div>':'')+
   '<div class="gitTabs row">'+nav('log','히스토리',v.choice==='log')+
   nav('changes','변경'+(b?' '+b.files.length+(b.clipped?'+':''):''),v.choice==='changes')+
   nav('compare','비교',v.choice==='compare')+
   (v.remote?'':nav('trees','워크트리'+(b?' '+b.trees.length:''),v.choice==='trees'))+'</div>'+
   (v.stale?btn('vcs:refresh','변경 감지 · 최신 내역부터 다시 보기','gitMore flatBtn accent'):'')
 }
 function graph(lane,width){
  const x=n=>6+Math.min(n,6)*11;
  const segment=([a,b,t,u])=>{
   const color=t===0?a:b;
   return '<path class="lane'+color%4+'" d="M'+x(a)+' '+t*48+' C'+x(a)+' '+(t+u)*24+' '+x(b)+' '+(t+u)*24+' '+x(b)+' '+u*48+'"/>'
  };
  return '<svg class="gitLane" width="'+(x(width-1)+6)+'" height="48" aria-hidden="true">'+
   lane.edges.map(segment).join('')+'<circle class="lane'+lane.index%4+'" cx="'+x(lane.index)+'" cy="24" r="3.5"/></svg>'
 }
 function history(v){
  const search='<div class="gitSearch col"><select data-git-select="ref" aria-label="브랜치 필터">'+option(-1,'모든 브랜치',!v.ref)+(v.remote?'':option(-2,'현재 HEAD',v.ref==='HEAD'))+
    each(v.base?.branches||[],(b,i)=>option(i,b.name,v.refName===b.name))+'</select><div class="row"><input type="search" data-git-query aria-label="커밋 검색" maxlength="128" placeholder="작성자, 메시지, 날짜, 해시" value="'+esc(v.input??v.query)+'">'+icon('search','Search','커밋 검색')+'</div></div>';
  const lanes=v.query?[]:gitLanes(v.commits);
  const width=Math.max(1,...lanes.map(row=>row.width));
  const list=each(v.commits,(c,i)=>{
   const marker=lanes[i]?graph(lanes[i],width):ic('GitCommitHorizontal',14);
   const info=c.author+' · '+c.date.slice(0,10)+' · '+c.id.slice(0,8);
   return btn('vcs:commit:'+i,marker+'<span class="gitCommitText col"><span class="cut">'+esc(c.subject||'제목 없음')+'</span>'+
    '<small class="cut">'+esc(c.author)+' · '+esc(c.date.slice(0,10))+(c.refs?' <span class="accent">'+esc(c.refs)+'</span>':'')+'</small></span><code class="gitShort">'+esc(c.id.slice(0,7))+'</code>',
    'gitCommit row'+(i===v.selected?' selected':''),[c.subject,info,c.refs].filter(Boolean).join('\n'),'aria-pressed="'+(i===v.selected)+'"')
  });
  const more=v.offset?btn('vcs:more',v.query?'이전 내역 계속 검색':'이전 커밋 더 보기','flatBtn accent gitMore','',v.loading||v.stale?'disabled':''):'';
  const newer=v.previous.length?btn('vcs:previous','더 최근 커밋 보기','flatBtn accent gitMore','',v.loading||v.stale?'disabled':''):'';
  const dense=width>7?'<small class="gitNote">8번째부터는 한 열에 모아 표시합니다.</small>':'';
  return search+dense+'<div class="scroll grow" data-git-scroll="commits">'+newer+list+(!list&&!v.loading?empty(v.base?.empty?'아직 커밋이 없습니다.':v.query?'일치하는 커밋이 없습니다.':'표시할 내역이 없습니다.'):'')+more+
   (v.logClipped?empty('일부 내역만 표시했습니다.'):'')+'</div>'
 }
 function compare(v){
  const branches=v.base.branches;
  if(branches.length<2)return empty('비교하려면 브랜치가 두 개 이상 필요합니다.');
  const select=(key,label)=>'<label class="row">'+label+'<select data-git-select="'+key+'" aria-label="'+label+' 브랜치">'+
   each(branches,(b,i)=>option(i,b.name,b.name===v[key]))+'</select></label>';
  return '<div class="gitRange row">'+(v.detail?'<span class="mono cut">'+esc(v.detail.from.slice(0,7))+' → '+esc(v.detail.to.slice(0,7))+'</span>':'')+
   '<span class="end"></span>'+icon('swap','ArrowUpDown','기준과 대상 바꾸기')+'</div>'+
   '<div class="gitSearch gitCompare col">'+select('from','기준')+select('to','대상')+'</div>'+changed(v)
 }
 function trees(v){
  return '<div class="scroll grow" data-git-scroll="trees">'+each(v.base?.trees||[],(t,i)=>{
   const flags=[t.current?'현재':'',t.locked?'잠금':'',t.stale?'정리 필요':'',t.id?.slice(0,8)].filter(Boolean).join(' · ');
   const text=ic(t.current?'Check':'GitBranch',14)+'<span class="gitCommitText col"><span class="cut">'+esc(t.worker||t.branch||t.label)+'</span><small class="cut">'+esc(flags)+'</small></span>';
   return t.uid&&!t.stale?btn('vcs:tree:'+i,text,'row gitCommit'+(t.current?' selected':''),'워커의 Git 변경 보기'):'<div class="row gitCommit">'+text+'</div>'
  })+'</div>'
 }
 function changed(v){
  const list=files(v);
  return '<div class="gitFiles scroll" data-git-scroll="files">'+each(list,(f,i)=>{
   const flagClass=f.change==='D'||f.change==='U'?'red':f.change==='A'||f.change==='?'?'good':'gold';
   const label=(flag[f.change]||f.change)+' · '+f.path;
   return btn('vcs:file:'+i,'<span class="mono '+flagClass+'">'+esc(f.change)+'</span><span class="cut grow">'+esc(f.path)+'</span>'+
    (f.locked?ic('Lock',12):f.kind!=='commit'?'<small>'+chip[f.kind]+'</small>':''),
    'row gitFile'+(v.file===i?' selected':''),f.locked?'보호 경로 · 미리보기 제한':label,f.locked?'disabled':'aria-pressed="'+(v.file===i)+'"')
  })+((v.choice==='changes'?v.base:v.detail)?.clipped?empty('처음 600개 파일까지 표시합니다.'):'')+
    (!list.length&&!v.loading&&!v.problem?empty(v.choice==='log'?'이 커밋의 변경 파일이 없습니다.':v.choice==='compare'?'두 지점의 파일이 같습니다.':v.remote?'추적 중인 파일의 변경이 없습니다.':'작업 트리가 깨끗합니다.'):'')+'</div>'
 }
 function summary(v){
  const c=v.commits[v.selected];if(!c)return '';
  return '<div class="gitMeta"><div class="row"><b class="cut">'+esc(c.author)+'</b><span class="mono end">'+esc(c.id.slice(0,9))+'</span>'+icon('copy','Copy','커밋 해시 복사')+icon('mention:commit','AtSign','커밋을 대화에 참조')+'</div>'+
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
  const head='<div class="gitPath row"><span class="cut grow" title="'+esc(f.path)+'">'+esc(f.path)+'</span>'+totals+
   icon('mention:file','AtSign','파일을 대화에 참조')+icon('mention:diff','FileDiff','변경 내용을 대화에 참조')+'</div>';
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
  const review=v.review&&!desktop.child&&!ui.expanded;
  const log=v.choice==='log',treesTab=v.choice==='trees';
  const narrowDetail=v.page==='detail'&&!review;
  const list=!v.base?'':log?history(v):treesTab?trees(v):v.choice==='compare'?compare(v):changed(v);

  const head=header(v)+(v.problem?'<div role="alert" class="gitNote gold">'+esc(v.problem)+'</div>':'')+
    (v.loading?'<div role="status" class="gitWait">Git 조회 중…</div>':'');
  if(v.base&&!review&&(log||v.choice==='changes'))return head+stack(v,log,list);
  const selection=log&&v.selected>=0?summary(v)+changed(v):'';
  return head+
    '<div class="gitColumns'+(narrowDetail?' detailOpen':'')+(review?' forReview':'')+(treesTab?' treesOnly':'')+'">'+
    '<div class="gitList col">'+list+'</div>'+
    (treesTab?'':(review&&log?'<div class="gitSelected col">'+selection+'</div>':review?'':
      '<div class="gitDetails col">'+btn('vcs:back',ic('ChevronLeft',12)+(log?'커밋 목록':'변경 목록'),'gitBack flatBtn')+selection+delta(v)+'</div>'))+'</div>'
 }
 function draw(){
  const v=current;
  for(const box of document.querySelectorAll('[data-git-slot]')){
   const center=box.dataset.gitSlot==='center';
   const token=[v?.uid,v?.revision,ui.expanded,desktop.child].join(':');
   if(box.dataset.gitPaint===token)continue;
   const old=document.activeElement,focused=box.contains(old),go=focused&&old.dataset.go;
   const edit=focused&&old.hasAttribute('data-git-query')?[old.selectionStart,old.selectionEnd]:null;
   const previousRow=box.querySelector('.gitStack>.gitList .selected')?.dataset.go;
   box.dataset.gitPaint=token;
   const back=center?'<div class="reviewBar row">'+btn('mode:0',ic('ChevronLeft',13)+'대화','flatBtn accent','대화로 돌아가기')+'<strong>변경 검토</strong><small class="cut end">'+esc(v?.repos.find(r=>r.id===v.id)?.name||'')+'</small></div>':'';
   box.innerHTML=back+(!v||v.uid!==(shared()?.key||cur().uid)?empty('Git 저장소를 불러오는 중…'):v.error?empty(v.error):center?
    (v.choice==='trees'?empty('워크트리를 선택하면 변경 내용이 여기에 표시됩니다.'):delta(v)):panel(v));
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
 function mention(v,kind){
  const repo=v.repos.find(r=>r.id===v.id);
  const ref=gitReference(kind,repo?.name,v.commits[v.selected],files(v)[v.file],v.detail,v.worker);
  if(!ref||repo.locked)return;
  const append=text=>text+(text&&!/\s$/.test(text)?' ':'')+ref+' ';
  if(v.remote){
   const box=$('#peerDraft');
   if(!box||box.readOnly||shared().id!==v.id)return toast('이 레포의 공유 대화에서 참조해 주세요.');
   box.value=append(box.value);box.dispatchEvent(new Event('input',{bubbles:true}));return focusDraft()
  }
  const s=cur();
  if(!agentOn(s)||!roots(s).some(r=>r.id===v.id&&r.level>=2))return;
  if(s.parent!=null&&s.localId!==v.id)return toast('워커가 맡은 레포에서 참조해 주세요.');
  s.draft=append(s.draft||'');ui.mobileTool=false;
  if(ui.expanded)toggleTool();
  if(lay().mode===3)perform('mode:0');else render();
  focusDraft()
 }
 function act(action,index,query){
  const v=current;
  if(!v||v.uid!==(shared()?.key||cur().uid)||v.error)return;
  if(action==='copy'){
   const id=v.commits[v.selected]?.id;
   if(id)return navigator.clipboard?.writeText(id).then(()=>toast('커밋 해시를 복사했어요.')).catch(()=>toast('복사 권한을 확인해 주세요.'))
  }
  if(action==='search'&&query===undefined)query=$('[data-git-query]')?.value||'';
  if(desktop.child)return desktop.gitAction({uid:v.uid,revision:v.revision,action,index,query});
  if(!currentView(v)||!open())return;
  remember();
  if(v.loading&&action!=='repo'&&action!=='refresh'&&action!=='root')return;
  let n=Number(index);
  if(action==='step'){
   if(!v.base||!['log','changes'].includes(v.choice)||Math.abs(n)!==1)return;
   n=adjacent(v,n);
   action=v.choice==='log'?'commit':'file'
  }
  if(action==='repo'&&v.repos[n]){
   v.id=v.repos[n].id;v.worker='';v.input=v.query=v.ref=v.refName=v.from=v.to='';v.autoWorker=null;v.base=null;positions.clear();return load(v)
  }
  if(action==='tree'||action==='root'){
   const tree=v.base?.trees[n];if(action==='tree'&&!tree?.uid)return;
   v.worker=action==='root'?'':tree.uid;v.choice='changes';v.ref=v.refName='';v.autoWorker=null;v.base=null;positions.clear();return load(v)
  }
  if(action==='refresh')return load(v);
  if(!v.base)return;
  if(action==='mention')return mention(v,index);
  if(['log','changes','trees','compare'].includes(action)){
   if(action==='trees'&&v.remote)return;
   v.choice=action;v.page='list';positions.clear();
   return load(v,'filter')
  }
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
   positions.delete('files');v.selected=n;v.page='detail';return load(v,'commit')
  }
  if(action==='file'&&files(v)[n]&&!files(v)[n].locked){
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
 return {slot,enabled,remember,mount,receive,refresh,act,fromTool,reviewWorker}
})();
