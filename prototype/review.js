'use strict';
// Comments point at one line of a diff. The file may change before they are
// sent, so the line's text decides where a comment belongs, not its number.
function reviewPlace(note,rows){
 const same=[];
 rows.forEach((r,i)=>{if(r[note.side]&&r.line.slice(1)===note.code&&(note.side==='a')===(r.cls==='remove'))same.push(i)});
 same.sort((x,y)=>Math.abs(rows[x][note.side]-note.line)-Math.abs(rows[y][note.side]-note.line));
 return same[0]??-1
}
const reviewLine=note=>(note.side==='a'?'이전 ':'')+note.line+'행';
function reviewMessage(draft,notes){
 const list=notes.map(n=>{
  // '@' at the start of a word names a repository in team routing.
  const code=n.code.trim().slice(0,160),quote=code&&!/(^|[\s,])@/.test(code)?'\n  > '+code:'';
  return '- '+[n.repoName,n.worker,n.path].filter(Boolean).join(' · ')+' '+reviewLine(n)+quote+'\n  '+n.text.trim().replace(/\n/g,'\n  ')
 });
 return [draft.trim(),'변경 검토 의견\n\n'+list.join('\n\n')].filter(Boolean).join('\n\n')
}
// Pair removed and added lines of the same block for the two-column view.
function reviewPairs(rows){
 const out=[];
 for(let i=0;i<rows.length;){
  if(!['add','remove'].includes(rows[i].cls)){out.push([i,i]);i++;continue}
  const old=[],next=[];
  while(i<rows.length&&['add','remove'].includes(rows[i].cls))(rows[i].cls==='add'?next:old).push(i++);
  for(let k=0;k<Math.max(old.length,next.length);k++)out.push([old[k]??-1,next[k]??-1])
 }
 return out
}

// Lines of one file as shown: Git's own headers are left out.
const REVIEW_ROWS=1500;
function reviewRows(p,fresh=false){
 const all=p.binary||!p.text?[]:patchRows(p.text,fresh).rows.filter((r,i,list)=>r.cls==='meta'?/^(old mode|new mode|rename |\\)/.test(r.line):r.cls!=='hunk'||list.some(x=>x.cls==='hunk'&&x!==r)||!/^@@ -\d+(,\d+)? \+1(,\d+)? @@$/.test(r.line.trim()));
 return {rows:all.slice(0,REVIEW_ROWS),more:all.length>REVIEW_ROWS||p.clipped,binary:p.binary}
}
function reviewCode(list,split,after=new Map()){
 const code=row=>'<i class="rvSign">'+(row.cls==='add'?'+':row.cls==='remove'?'−':'')+'</i><code>'+highlightCode(row.line.slice(1),false)+'</code>';
 const line=(row,i)=>row.cls==='hunk'?'<div class="rvHunk">'+esc(row.line.replace(/^@@[^@]*@@ ?/,'')||'⋯')+'</div>':row.cls==='meta'?'<div class="rvHunk">'+esc(row.line)+'</div>':
  '<div class="rvLine '+(row.cls||'')+'" data-row="'+i+'"><span class="rvNum">'+(row.a||'')+'</span><span class="rvNum">'+(row.b||'')+'</span>'+code(row)+'</div>';
 const half=(i,side)=>{
  const row=list[i];
  return row?'<div class="rvLine '+(row.cls||'')+'" data-row="'+i+'"><span class="rvNum">'+(row[side]||'')+'</span>'+code(row)+'</div>':'<div class="rvLine none"></div>'
 };
 return split?each(reviewPairs(list),([a,b])=>a===b&&['hunk','meta'].includes(list[a].cls)?line(list[a],a):
  '<div class="rvPair">'+half(a,'a')+half(b,'b')+'</div>'+(after.get(a)||'')+(a!==b&&after.get(b)||'')):
  each(list,(row,i)=>line(row,i)+(after.get(i)||''))
}

const reviewView=(()=>{
 const scopes=[['last','마지막 답변'],['work','커밋 전'],['branch','브랜치 전체']];
 const seenKey='skiff.view.reviewed.'+storageKey,AUTO=3000;
 const choices=new Map(),drafts=new Map(),totals=new Map(),due=new Set();
 let view=null,ticket=0,timer,watchTimer,edit=null,seen={},aimed='';
 try{seen=JSON.parse(localStorage.getItem(seenKey)||'{}')||{}}catch{}
 // A paired conversation uses the same view. Its changes are read on its own
 // computer and its comments stay on this one.
 function subject(){
  const r=remoteUI.current();
  return !remoteUI.reviewable(r)?cur():{uid:r.key,peer:r,worktree:r.worktree,localId:r.id,provider:r.provider,
   get notes(){return remoteUI.notes(r.key)},set notes(list){remoteUI.notes(r.key,list)}}
 }
 const roots=s=>s.peer?[{id:s.localId,name:s.peer.repo||s.peer.name,level:2}]:projectFor(s)?.roots||[];
 const notes=s=>s.notes||[];
 const onScreen=s=>!ui.botPage&&(s.peer||!remoteUI.current()&&!projectHome());
 const showing=()=>{const s=subject();return !!view&&view.uid===s.uid&&lay().mode===3&&onScreen(s)};
 const repoName=id=>(roots(subject()).find(r=>r.id===id)||localRoots.find(r=>r.id===id))?.name||'';
 const split=()=>lay().diffStyle===2;
 function problem(s){
  if(s.peer)return s.peer.offline?'연결이 끊겨 변경을 불러올 수 없습니다.':'';
  return !desktop.enabled?'데스크톱 앱에서 사용할 수 있습니다.':!localRoot(s)?'등록된 프로젝트 대화를 선택하세요.':
   modeOf(s)<2?'선택 파일 모드에서는 전체 Git 내역을 열 수 없어요.':''
 }
 // The host picks the folder of a paired conversation, never this device.
 const paired=(r,request)=>remoteUI.rpc(r.peer,{op:'gitRead',session:r.id,start:r.start,request});
 const ask=(v,request)=>v.peer?paired(v.peer,{scope:v.scope,...request}):sourceApi('git_history',{request:{project:v.id,worker:v.worker||null,session:v.uid,scope:v.scope,...request}});
 const stampOf=v=>v.peer?paired(v.peer,{action:'reviewStamp'}):sourceApi('git_history',{request:{project:v.id,worker:v.worker||null,action:'stamp'}});
 const treeOf=s=>s.peer?'':places.tree(s);
 const totalId=s=>s.peer?s.uid:treeOf(s)||s.localId;
 const key=s=>s.peer?JSON.stringify([s.uid,!!s.peer.offline]):JSON.stringify([s.uid,s.localId,treeOf(s),modeOf(s),roots(s).map(r=>[r.id,r.level])]);
 // Unless a folder was picked, a repository follows its default one. Only the
 // conversation's own repository has its worktree.
 const home=(s,id)=>s.peer?(s.worktree?s.uid:''):id===s.localId?treeOf(s):'';
 const place=(s,id,worker=home(s,id))=>({id,worker,picked:worker!==home(s,id)});
 function start(s){
  const old=choices.get(s.uid)||{},list=roots(s).filter(r=>r.level>=2);
  const id=list.some(r=>r.id===old.id)?old.id:s.localId;
  // The worktree of a main conversation only counts while it is the default.
  const kept=old.id===id&&old.picked&&(s.worktree||![s.uid,id===s.localId&&s.parentUid].includes(old.worker));
  return {uid:s.uid,peer:s.peer,key:key(s),...place(s,id,kept?old.worker:undefined),scope:old.scope||(s.worktree?'branch':'last'),
   chosen:!!old.scope,data:null,patches:new Map(),open:new Map(),loading:false,error:problem(s),problem:'',late:false}
 }
 const remember=v=>choices.set(v.uid,{id:v.id,worker:v.worker,picked:v.picked,scope:v.chosen?v.scope:null});
 const writing=()=>{
  if(!edit?.text.trim())return false;
  view.open.set(edit.path,true);draw();$('#reviewNote')?.focus();toast('쓰던 의견을 먼저 추가하거나 취소하세요.');return true
 };
 const mine=(n,v=view)=>n.repo===v.id&&(n.workerId||'')===v.worker;
 const mark=(v,f)=>[v.id,v.worker,v.scope,f.path].join('|');
 const checked=(v,f)=>seen[mark(v,f)]===f.mark;
 const files=v=>v.data?.files||[];
 async function load(v,reset=false){
  if(v.error)return draw();
  const token=++ticket,valid=()=>token===ticket&&view===v&&showing();
  clearTimeout(timer);v.loading=true;v.late=false;
  if(reset){v.data=null;v.patches.clear();v.open.clear();v.problem=''}
  draw();
  try{
   let data=await ask(v,{action:'review'});
   if(!valid())return;
   // The first look falls back to what is there. A chosen range stays put.
   if(!v.chosen&&v.scope==='last'&&!data.files.length){v.scope='work';data=await ask(v,{action:'review'});if(!valid())return}
   const old=new Map(files(v).map(f=>[f.path,f.mark]));
   for(const f of data.files)if(old.get(f.path)!==f.mark)v.patches.delete(f.path);
   v.data=data;v.problem='';
   if(v.scope==='work'&&(!v.worker||v.worker===v.uid))setTotal(v.peer?v.uid:v.worker||v.id,data);
   let rows=0;
   for(const f of data.files){
    rows+=(f.added||0)+(f.removed||0);
    if(!v.open.has(f.path)&&!f.locked)v.open.set(f.path,!checked(v,f)&&!f.binary&&rows<AUTO)
   }
   const base=await stampOf(v);
   if(!valid())return;
   v.stamp=base.stamp;v.loading=false;
   // The file being commented on is gone: keep the text as a comment.
   if(edit&&!data.files.some(f=>f.path===edit.path))finish(!!edit.text.trim());
   else if(edit)v.open.set(edit.path,true);
   if(aimed&&files(v).some(f=>f.path===aimed))v.open.set(aimed,true);
   draw();
   if(aimed)scrollTo(aimed);
   await fill(v,token);
   if(aimed&&valid())scrollTo(aimed);
   aimed=''
  }catch(e){
   if(!valid())return;
   if(v.worker&&v.worker!==v.uid&&!v.data){
    // The worker's folder was cleaned up. Its branch is still in the history.
    const uid=v.worker;choices.delete(v.uid);view=null;
    return gitView.workerHistory(uid)
   }
   v.data=null;v.patches.clear();v.problem=failure(v,e)
  }finally{if(valid()){v.loading=false;draw();watch()}}
 }
 const failure=(v,e)=>v.peer&&String(e?.message??e).startsWith('remote_offline:')?'연결이 끊겨 변경을 불러올 수 없습니다.':String(e?.message??e);
 // Read a few files at a time, in the order they are shown.
 async function fill(v,token=ticket){
  if(v.filling)return;
  v.filling=true;
  try{
   while(token===ticket&&view===v&&showing()){
    const next=files(v).filter(f=>v.open.get(f.path)&&!f.locked&&!v.patches.has(f.path)).slice(0,v.peer?4:6);
    if(!next.length)return;
    const {patches}=await ask(v,{action:'reviewPatch',paths:next.map(f=>f.path)});
    if(token!==ticket||view!==v)return;
    for(const p of patches){
     v.patches.set(p.path,reviewRows(p))
    }
    draw()
   }
  }catch(e){if(token===ticket&&view===v){v.problem=failure(v,e);draw()}}
  finally{v.filling=false;if(token!==ticket&&view===v&&showing())fill(v)}
 }
 const quiet=()=>!edit&&!document.hidden&&!(document.getSelection()?.toString()&&document.activeElement?.closest('.reviewLive'));
 function watch(){
  clearTimeout(watchTimer);
  if(showing()&&!view.error)watchTimer=setTimeout(async()=>{
   const v=view;
   if(!showing())return;
   if(v.loading||!quiet())return watch();
   try{
    const {stamp}=await stampOf(v);
    if(view===v&&showing()&&stamp!==v.stamp&&!v.loading&&quiet())return load(v)
   }catch(e){if(view===v&&showing()&&!v.loading)return load(v)}
   watch()
  },6000)
 }
 function refresh(id){
  due.add(id);for(const s of state.sessions)if(s.localId===id&&places.tree(s))due.add(places.tree(s));
  count();
  if(!showing()||view.id!==id)return;
  view.late=true;settle()
 }
 function refreshPeer(uid){
  due.add(uid);count();
  if(showing()&&view.uid===uid){view.late=true;settle()}
 }
 // A reload waits until the comment being written is finished.
 function settle(){
  clearTimeout(timer);
  if(view?.late&&!edit)timer=setTimeout(()=>{if(showing()&&view.late&&!edit)load(view)},400)
 }

 // Uncommitted lines of the conversation's own folder, shown beside the title.
 function setTotal(id,data){
  due.delete(id);totals.set(id,{added:data.added,removed:data.removed,files:data.files.length,paths:new Map(data.files.map(f=>[f.path,f]))});paintCount();
  // Lists that show these counts: the Git panel and a file being read.
  gitView.redraw();centre.mount()
 }
 function countHtml(){
  const s=subject(),t=totals.get(totalId(s));
  return t?.files?'<span class="row reviewCount" title="커밋 전 변경 파일 '+t.files+'개"><span class="good">+'+t.added+'</span><span class="red">−'+t.removed+'</span></span>':''
 }
 const changed=()=>!!totals.get(totalId(subject()))?.files;
 function paintCount(){
  const box=$('#reviewCount');
  if(!box)return;
  if(box.innerHTML!==countHtml())box.innerHTML=countHtml();
  // A tab the user stands on does not disappear under the keyboard.
  const tab=box.closest('.viewTab');
  if(subject().provider&&!tab.contains(document.activeElement))tab.hidden=lay().mode!==3&&!changed()
 }
 async function count(){
  const s=subject(),id=totalId(s);
  if(!nativeProjects()||!s.provider||!onScreen(s)||problem(s)||totals.has(id)&&!due.has(id))return;
  due.delete(id);if(!totals.has(id))totals.set(id,null);
  try{
   const data=await ask({id:s.localId,uid:s.uid,worker:treeOf(s),scope:'work',peer:s.peer},{action:'review'});
   setTotal(id,data)
  }catch{totals.set(id,null);paintCount()}
 }

 const amount=f=>f.added==null?'':'<span class="rvSum"><span class="good">+'+f.added+'</span><span class="red">−'+f.removed+'</span></span>';
 const pathHtml=path=>{
  const cut=path.lastIndexOf('/');
  return '<b class="cut">'+esc(path.slice(cut+1))+'</b>'+(cut>0?'<small class="cut">'+esc(path.slice(0,cut))+'</small>':'')
 };
 const word={A:'새 파일',D:'삭제됨',U:'충돌',T:'유형 변경'};
 function noteHtml(n,lost){
  return '<div class="rvNote" data-note="'+n.id+'"><div class="grow"><p>'+esc(n.text)+'</p>'+(lost?'<small class="gold">'+reviewLine(n)+' · 이 줄이 바뀌었어요</small>':'')+'</div>'+
   '<span class="row rvActs">'+ib('review:edit:'+n.id,'Pencil','의견 수정 · '+reviewLine(n),'flatIc',14)+ib('review:drop:'+n.id,'Trash2','의견 삭제 · '+reviewLine(n),'flatIc',14)+'</span></div>'
 }
 // The text stays out of the markup, so typing never makes a redraw replace the field.
 function formHtml(){
  return '<div class="rvNote writing"><textarea id="reviewNote" rows="2" maxlength="4000" aria-label="'+esc(edit.path+' '+reviewLine(edit))+' 의견" placeholder="의견을 입력하세요…"></textarea><div class="row"><small>'+reviewLine(edit)+'</small><span class="grow"></span>'+
   btn('review:cancel','취소','flatBtn')+btn('review:save',edit.id?'저장':'의견 추가','softBtn','','title="Ctrl + Enter"')+'</div></div>'
 }
 function bodyHtml(v,f){
  const p=v.patches.get(f.path);
  if(f.locked)return '';
  if(f.binary||p?.binary)return '<div class="gitNote">바이너리 파일입니다.</div>';
  if(!p)return '<div class="gitNote">변경 내용을 읽는 중…</div>';
  if(!p.rows.length)return '<div class="gitNote">내용 차이가 없습니다.</div>';
  const at=new Map(),put=(i,html)=>at.set(i,(at.get(i)||'')+html);
  for(const n of notes(subject()))if(mine(n,v)&&n.path===f.path){
   const i=reviewPlace(n,p.rows);
   put(i,edit?.id===n.id?formHtml():noteHtml(n,i<0))
  }
  if(edit&&!edit.id&&edit.path===f.path)put(reviewPlace(edit,p.rows),formHtml());
  const rows=reviewCode(p.rows,split(),at);
  return (at.get(-1)||'')+'<div class="rvCode" tabindex="0" role="group" aria-label="'+esc(f.path)+' 변경 내용 · 방향키로 줄 이동, Enter로 의견 추가">'+rows+'</div>'+
   (p.more?'<div class="gitNote">일부만 표시했습니다. 나머지는 파일에서 확인하세요.</div>':'')
 }
 function headHtml(v,f){
  const open=v.open.get(f.path);
  return (f.locked?'<span class="rvName row">'+ic('Lock',14)+pathHtml(f.path)+'</span><small>표시 제한</small>':
   btn('review:toggle:'+f.path,ic(open?'ChevronDown':'ChevronRight',14)+pathHtml(f.path),'rvName',f.path,'aria-expanded="'+!!open+'"')+
   (word[f.change]?'<small>'+word[f.change]+'</small>':'')+amount(f)+
   '<label class="rvSeen row"><input type="checkbox" data-review-seen="'+esc(f.path)+'"'+(checked(v,f)?' checked':'')+'>확인함</label>')
 }
 function barHtml(v){
  const d=v.data;
  const now=scopes.find(([id])=>id===v.scope)[1];
  return btn('review:scopes','<span>'+now+'</span>'+ic('ChevronDown',12),'flatBtn rvScope','비교 범위 · '+now,'aria-haspopup="menu" aria-expanded="false"')+
   (d&&!d.note?'<span class="rvTotal row" title="'+esc('비교 기준 · '+d.base+' '+d.baseId.slice(0,7))+'"><span class="rvFilesCount">파일 '+d.files.length+(d.clipped?'+':'')+'개</span><span class="good">+'+d.added+'</span><span class="red">−'+d.removed+'</span></span>':'')+
   '<span class="grow"></span>'+(v.loading?'<i class="spin" role="status" aria-label="변경 내용을 읽는 중"></i>':'')+
   btn('review:split',ic('Columns2',15),'flatIc'+selected(split()),'이전과 변경 후를 나란히 표시','aria-pressed="'+split()+'"')+
   ib('review:step:-1','ChevronUp','이전 파일','flatIc',15)+ib('review:step:1','ChevronDown','다음 파일','flatIc',15)
 }
 function emptyText(v){
  return v.error||v.problem||v.data?.note||(!v.data?'변경 내용을 읽는 중…':v.data.files.length?'':
   v.peer?{last:'마지막 답변 뒤에 바뀐 추적 파일이 없습니다.',work:'추적 중인 파일의 변경이 없습니다.',branch:'이 브랜치에서 바뀐 추적 파일이 없습니다.'}[v.scope]:
   {last:'마지막 답변 뒤에 바뀐 파일이 없습니다.',work:'커밋하지 않은 변경이 없습니다.',branch:'이 브랜치에서 바뀐 파일이 없습니다.'}[v.scope])
 }
 function draw(){
  const box=$('[data-review]'),v=view;
  if(!v)return;
  if(box){
   if(box.owner!==v){box.owner=v;box.innerHTML='<div class="rvBar row"></div><div class="rvFiles scroll"></div>'}
   const [bar,list]=box.children,html=v.error?'':barHtml(v),fresh=!list.onscroll;
   if(fresh)list.onscroll=()=>{v.top=list.scrollTop};
   if(bar.shown!==html){
    const go=bar.contains(document.activeElement)&&document.activeElement.dataset.go;
    bar.innerHTML=bar.shown=html;
    if(go)$$('[data-go]',bar).find(b=>b.dataset.go===go)?.focus({preventScroll:true})
   }
   // Keep a file that did not change: its scroll, selection and comment field.
   const text=emptyText(v),rows=text?[]:files(v),old=new Map([...list.children].map(el=>[el.dataset.path,el]));
   const wanted=rows.map(f=>{
    const el=old.get(f.path)||document.createElement('article');
    el.dataset.path=f.path;
    const head=headHtml(v,f),body=v.open.get(f.path)?bodyHtml(v,f):'';
    if(el.head!==head||!el.firstChild){
     const go=el.firstChild?.contains(document.activeElement);
     if(!el.firstChild)el.innerHTML='<header class="row"></header><div class="rvBody"></div>';
     const focus=go&&(document.activeElement.dataset.go?'[data-go]':'input');
     el.firstChild.innerHTML=el.head=head;
     if(focus)$(focus,el)?.focus({preventScroll:true})
    }
    if(el.body!==body){
     const field=$('#reviewNote',el),range=field&&document.activeElement===field?[field.selectionStart,field.selectionEnd]:null;
     el.lastChild.innerHTML=el.body=body;
     const next=$('#reviewNote',el);
     if(next)next.value=edit.text;
     if(next&&range){next.focus({preventScroll:true});next.setSelectionRange(...range)}
    }
    return el
   });
   if(text){list.innerHTML='<div class="gitNote"'+(v.problem?' role="alert"':'')+'>'+esc(text)+'</div>'}
   else if(wanted.length!==list.children.length||wanted.some((el,i)=>list.children[i]!==el))list.replaceChildren(...wanted);
   if(fresh&&v.top)list.scrollTop=v.top
  }
  const side=$('[data-review-side]');
  if(side){const html=sideHtml(v);if(side.shown!==html){const top=$('.rvSide',side)?.scrollTop||0;side.innerHTML=side.shown=html;const list=$('.rvSide',side);if(list)list.scrollTop=top}}
 }
 function sideHtml(v){
  if(v.error)return '<div class="gitNote">'+esc(v.error)+'</div>';
  const s=subject(),list=files(v),done=list.filter(f=>checked(v,f)).length,own=notes(s),worker=state.sessions.find(t=>t.uid===v.worker);
  const repos=roots(s);
  const where=worker&&worker!==s?tag(state.sessions.indexOf(worker))+' · '+worker.name:s.peer?.branch||(s.worktree?s.branch:localRoots.find(r=>r.id===v.id)?.branch)||'';
  return '<div class="toolLine row">'+(repos.length>1?'<select data-review-repo aria-label="검토할 레포">'+each(repos,r=>'<option value="'+esc(r.id)+'"'+(r.id===v.id?' selected':'')+(r.level<2?' disabled':'')+'>'+esc(r.name)+'</option>')+'</select>':
    '<b class="cut">'+esc(repoName(v.id))+'</b>')+'<span class="cut dimText" title="'+esc(where)+'">'+esc(where)+'</span><span class="grow"></span>'+
   (worker&&worker!==s?btn('review:root','기본 폴더','flatBtn accent','워커 대신 기본 작업 폴더 보기'):'')+
   ib('review:reload','RefreshCw','변경 새로고침','flatIc',13)+'</div>'+
   gitView.tabs('changes',{changes:list.length?list.length+(v.data.clipped?'+':''):0}).replaceAll('data-go="vcs:','data-go="review:git:')+
   '<div class="rvSide scroll">'+(done?'<h3 class="row"><small class="end">'+done+'/'+list.length+' 확인</small></h3>':'')+
   each(list,f=>{
    const seen=!f.locked&&checked(v,f);
    return btn('review:go:'+f.path,(f.locked?ic('Lock',12):'')+pathHtml(f.path)+'<span class="grow"></span>'+amount(f)+(seen?ic('Check',13)+'<span class="srOnly">확인함</span>':''),'rvFile row'+(seen?' seen':''),'','title="'+esc(f.path)+'"'+(f.locked?' disabled':''))
   })+(v.data?.clipped?'<div class="gitNote">처음 600개 파일까지 표시합니다.</div>':'')+
   (own.length?'<h3>의견</h3>'+each(own,n=>btn('review:note:'+n.id,'<span class="cut">'+esc(n.text)+'</span><small class="cut">'+esc((n.repo===v.id?'':n.repoName+' · ')+n.path.split('/').at(-1)+' '+reviewLine(n))+'</small>','rvRemark','','title="'+esc(n.repoName+' · '+n.path+' '+reviewLine(n))+'"')):'')+'</div>'
 }
 function chips(s=subject()){
  return notes(s).length&&(s.peer||agentOn(s))?'<div class="refList rvChips">'+each(notes(s),n=>'<span class="rvChip row">'+btn('review:note:'+n.id,ic('MessageSquareText',13)+'<span class="cut">'+esc(n.path.split('/').at(-1)+' '+reviewLine(n)+' · '+n.text)+'</span>','row','의견 위치 열기 · '+n.path+' '+reviewLine(n))+ib('review:drop:'+n.id,'X','의견 삭제','flatIc',12)+'</span>')+'</div>':''
 }
 // What sending does while the comments are on screen.
 const sending=(s=subject())=>showing()&&notes(s).length?'의견 '+notes(s).length+'개 보내기':'';
 // Beside a review the message field is one row until the user writes in it.
 function typing(e){
  const root=document.documentElement,el=e.target.closest?e.target:null;
  if(el?.matches('.compDock textarea'))root.classList.add('reviewTyping');
  else if(!el?.closest('.compDock,.skiffMenu,dialog'))root.classList.remove('reviewTyping')
 }
 document.addEventListener('focusin',typing);
 document.addEventListener('pointerdown',typing,true);
 function attach(s){
  if(!notes(s).length||!agentOn(s))return;
  s.draft=reviewMessage(s.draft,s.notes);s.notes=[]
 }
 // The keep key lets a redraw leave this element, and a comment being typed, in place.
 const slot=()=>'<section class="reviewLive col" data-review data-keep="review:'+esc(subject().uid)+'" aria-label="변경 검토"></section>';
 const side=()=>'<section class="reviewSide col" data-review-side aria-label="변경 파일과 의견"></section>';
 function leave(){
  if(view){remember(view);edit?.text.trim()?drafts.set(view.uid,edit):drafts.delete(view.uid)}
  edit=null
 }
 function mount(){
  paintCount();count();
  const s=subject();
  if(desktop.child||lay().mode!==3||!s.provider||!onScreen(s)){
   if(view){leave();view=null;ticket++;clearTimeout(timer);clearTimeout(watchTimer)}
   return
  }
  if(!view||view.key!==key(s)){leave();view=start(s);edit=drafts.get(view.uid)||null;return void load(view)}
  draw()
 }
 function scrollTo(path,select){
  const el=[...$$('.rvFiles>article')].find(a=>a.dataset.path===path),list=$('.rvFiles');
  if(!el)return;
  const target=select&&$(select,el)||el;
  list.scrollTop+=target.getBoundingClientRect().top-list.getBoundingClientRect().top-(target===el?0:list.clientHeight/3);
  if(target===el)list.scrollTop=el.offsetTop
 }
 async function reveal(n){
  if(lay().mode!==3)perform('mode:3');
  const v=view;
  if(!v||v.error)return;
  if(!v.data||!mine(n)){
   if(writing())return;
   if(!v.data)Object.assign(v,{scope:n.scope,chosen:true});
   Object.assign(v,place(subject(),n.repo,n.workerId||''));remember(v);await load(v,true)
  }
  if(view!==v)return;
  if(!files(v).some(f=>f.path===n.path)&&n.scope!==v.scope&&!writing()){v.scope=n.scope;v.chosen=true;await load(v,true)}
  if(view!==v||!files(v).some(f=>f.path===n.path))return toast('이 파일의 변경이 지금 범위에 없어요.');
  v.open.set(n.path,true);draw();await fill(v);
  if(view===v)scrollTo(n.path,'[data-note="'+n.id+'"]')
 }
 function write(path,i){
  const v=view,p=v?.patches.get(path),row=p?.rows[i];
  if(!row||!['add','remove',undefined].includes(row.cls))return;
  if(writing())return;
  const s=subject(),worker=state.sessions.find(t=>t.uid===v.worker),lineSide=row.cls==='remove'?'a':'b';
  if(notes(s).length>=50)return toast('의견은 한 번에 50개까지 추가할 수 있어요.');
  edit={path,row:i,side:lineSide,line:row[lineSide],code:row.line.slice(1),text:'',repo:v.id,repoName:repoName(v.id),
   worker:s.peer?.worktree?s.peer.branch||'':worker&&worker!==s?worker.branch||worker.name:'',workerId:v.worker,scope:v.scope};
  draw();$('#reviewNote')?.focus({preventScroll:true})
 }
 function finish(keep){
  const s=subject(),e=edit;
  if(!e)return;
  if(keep){
   const text=e.text.trim();
   if(!text)return $('#reviewNote')?.focus();
   if(e.id){const n=notes(s).find(n=>n.id===e.id);if(n)n.text=text;if(s.peer)s.notes=notes(s)}
   else{const {row,...n}=e;s.notes=[...notes(s),{...n,text,id:crypto.randomUUID()}]}
  }
  edit=null;drafts.delete(s.uid);redock(s);draw();
  $$('.rvFiles>article').find(a=>a.dataset.path===e.path)?.querySelector('.rvCode')?.focus({preventScroll:true});
  settle()
 }
 // Comments show above the message field too. A paired one repaints its own.
 function redock(s){if(!s.peer){save();render()}}
 function step(n){
  const list=$('.rvFiles'),items=[...$$('.rvFiles>article')];
  if(!items.length)return;
  const tops=items.map(el=>el.offsetTop),now=list.scrollTop;
  const i=n>0?tops.findIndex(t=>t>now+4):tops.findLastIndex(t=>t<now-4);
  if(i>=0)list.scrollTop=tops[i]
 }
 function open(scope='work'){
  const s=subject();
  choices.set(s.uid,{...place(s,s.localId),scope});view=null;perform('mode:3')
 }
 // From a list of changed files: this folder's uncommitted changes, at that file.
 function openFile({id,worker='',path}){
  const s=subject();
  if(s.peer?s.localId!==id:remoteUI.current()||problem(s)||!roots(s).some(r=>r.id===id&&r.level>=2))return false;
  if(showing()&&view.id===id&&view.worker===worker&&view.scope==='work'){act('go:'+path);return true}
  if(showing()&&writing())return true;
  choices.set(s.uid,{...place(s,id,worker),scope:'work'});leave();view=null;aimed=path;perform('mode:3');return true
 }
 function openWorker(worker){
  choices.set(cur().uid,{...place(cur(),worker.localId,worker.uid),scope:'branch'});view=null;perform('mode:3')
 }
 function act(go){
  const [name]=go.split(':',1),arg=go.slice(name.length+1),v=view,s=subject();
  if(name==='open')return open();
  if(name==='note'){const n=notes(s).find(n=>n.id===arg);return n&&reveal(n)}
  if(name==='drop'){
   s.notes=notes(s).filter(n=>n.id!==arg);if(edit?.id===arg)edit=null;
   redock(s);draw();return settle()
  }
  if(!v)return;
  if(name==='scopes'){
   const anchor=$('[data-go="review:scopes"]');
   return anchor&&skiffMenus.list(anchor,scopes.map(([id,label])=>({label,go:'review:scope:'+id})),{name:'비교 범위',width:168,selected:scopes.findIndex(([id])=>id===v.scope),choice:true})
  }
  if(name==='scope'){if(v.scope===arg||writing())return;edit=null;v.scope=arg;v.chosen=true;remember(v);return load(v,true)}
  if(name==='root'){if(writing())return;edit=null;Object.assign(v,place(s,v.id),{scope:'last',chosen:false});remember(v);return load(v,true)}
  if(name==='reload')return writing()||load(v);
  if(name==='git')return arg!=='changes'&&!writing()&&gitView.show(arg)
  if(name==='split'){lay().diffStyle=split()?1:2;save();return draw()}
  if(name==='step')return step(+arg);
  if(name==='toggle'){v.open.set(arg,!v.open.get(arg));draw();return fill(v)}
  if(name==='go'){v.open.set(arg,true);draw();scrollTo(arg);return fill(v)}
  if(name==='edit'){
   const n=notes(s).find(n=>n.id===arg);
   if(edit?.id!==arg&&writing())return;
   if(n){edit={...n};draw();const el=$('#reviewNote');el?.focus({preventScroll:true});el?.setSelectionRange(el.value.length,el.value.length)}
   return
  }
  if(name==='cancel')return finish(false);
  if(name==='save')return finish(true)
 }
 function check(path,on){
  const v=view,f=v&&files(v).find(f=>f.path===path);
  if(!f)return;
  delete seen[mark(v,f)];
  if(on)seen[mark(v,f)]=f.mark;
  const all=Object.entries(seen);
  if(all.length>400)seen=Object.fromEntries(all.slice(-400));
  try{localStorage.setItem(seenKey,JSON.stringify(seen))}catch{}
  v.open.set(path,!on);draw();fill(v)
 }
 // Before a team starts, remember every repository its workers may merge into.
 function beforeTeam(s){
  for(const r of routingRoots(s))if(r.level>=2)
   sourceApi('git_history',{request:{project:r.id,action:'remember',session:s.uid}}).catch(()=>{})
 }
 document.addEventListener('change',e=>{
  if(e.target.dataset?.reviewSeen!=null)check(e.target.dataset.reviewSeen,e.target.checked);
  if(e.target.hasAttribute?.('data-review-repo')&&view){if(writing()){e.target.value=view.id;return}edit=null;Object.assign(view,place(subject(),e.target.value),{scope:'last',chosen:false});remember(view);load(view,true)}
 });
 document.addEventListener('input',e=>{if(e.target.id==='reviewNote'&&edit)edit.text=e.target.value});
 document.addEventListener('click',e=>{
  const row=e.target.closest?.('.rvNum')?.closest('[data-row]');
  if(row)write(row.closest('article').dataset.path,+row.dataset.row)
 });
 document.addEventListener('keydown',e=>{
  if(e.isComposing||e.keyCode===229||dialog.open)return;
  if(e.target.id==='reviewNote'){
   if(e.key==='Escape'||e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();e.stopPropagation();if(!e.repeat)finish(e.key==='Enter')}
   return
  }
  if(!e.target.classList?.contains('rvCode')||e.ctrlKey||e.metaKey||e.altKey)return;
  const rows=$$('[data-row]',e.target),at=rows.findIndex(r=>r.classList.contains('active'));
  if(['ArrowDown','ArrowUp'].includes(e.key)){
   e.preventDefault();e.stopPropagation();
   rows[at]?.classList.remove('active');
   const row=rows[clamp(at+(e.key==='ArrowDown'?1:-1),0,rows.length-1)];
   row?.classList.add('active');row?.scrollIntoView({block:'nearest'})
  }else if(e.key==='Enter'&&rows[at]){e.preventDefault();e.stopPropagation();write(e.target.closest('article').dataset.path,+rows[at].dataset.row)}
 },true);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)watch()});
 window.addEventListener('focus',()=>{const s=subject();if(desktop.enabled&&!desktop.child&&s.provider){due.add(totalId(s));count()}});
 return {pathHtml,slot,side,mount,refresh,refreshPeer,act,chips,sending,attach,openWorker,beforeTeam,countHtml,changed,openFile,counts:id=>{const s=cur();return totals.get(!remoteUI.current()&&s.worktree&&s.localId===id?s.uid:remoteUI.current()?.id===id?remoteUI.current().key:id)?.paths},state:()=>view&&{...view,edit}}
})();
