'use strict';

// Opens files and work folders in an editor of this computer (docs/43). This
// names what is on the screen by project, conversation, place and version. The
// host finds the path and says whether it is still the same. Only then does an
// editor start, and only because the user chose it.
const editors=(()=>{
 const key='skiff.view.editor.'+storageKey;
 // `list` is null on a host that cannot open anything.
 let host='',list=null,kept=null;
 const asked=new Set();
 const call=(action,args={})=>sourceApi('editor',{action,args});
 const usable=()=>nativeProjects()&&!!list;
 async function load(){
  if(!nativeProjects())return false;
  const old=JSON.stringify(list);
  try{
   const got=await call('list');
   host=got?.host||'';list=host&&Array.isArray(got.editors)?got.editors:null
  }catch{list=null}
  return JSON.stringify(list)!==old
 }

 // --- what is meant ---
 const granted=id=>localRoots.some(r=>r.id===id&&r.level>=2);
 // `place`: null for the registered folder, undefined while nobody has said
 // where the conversation works.
 function placeOf(s,repo){
  if(repo!==s.localId)return null;
  if(s.worktree)return {worker:s.uid};
  const p=places.of(s);
  return p?.kind==='own'?{id:p.work,generation:p.generation}:p?.kind==='folder'?null:undefined
 }
 // Something in the folder a conversation works in now.
 function at(s,repo,path){
  if(!s?.provider||remoteUI.current()||!agentOn(s)||!localRoot(s)||!granted(repo)||
   repo!==s.localId&&!projectFor(s)?.roots.some(r=>r.id===repo))return null;
  return {s,project:repo,path,place:placeOf(s,repo),now:true}
 }
 // Something in the file panel, `p` where the host found it. What is kept of a
 // folder has no file to open. A worker may show what the main has left.
 function panel(path,p=treeOf(cur()).place){
  const s=cur(),t=noFolder(p)?null:at(s,s?.localId,path);
  return !t||!p||s.parent==null?t:{...t,place:p.kind==='own'?{id:p.id,generation:p.generation}:p.kind==='team'?{worker:p.worker}:null,now:false}
 }
 // Something a Git view shows: `worker` is the conversation whose folder it
 // reads, '' for the registered one.
 function within(repo,worker,path){
  const t=at(worker?state.sessions.find(s=>s.uid===worker):cur(),repo,path);
  return !t||worker&&!t.place?null:worker?{...t,own:t.place}:{...t,place:null,now:false}
 }
 function answer(run,path){
  const s=run&&state.sessions.find(s=>s.messages?.some(m=>m.runId===run));
  return s?at(s,s.localId,path):null
 }
 const wire=t=>({host,project:t.project,session:(places.main(t.s)||t.s).uid,place:t.place,path:t.path});
 // The host moves a conversation while another one is open, or a moment ago. So
 // it is asked at the last moment, not what this window knew. A view of a work
 // folder (`own`) never turns into the registered one.
 async function settle(t){
  if(!t.now||t.project!==t.s.localId||t.s.worktree)return t;
  await places.fresh(t.s);
  const now=placeOf(t.s,t.project),place=t.own?now||t.own:now;
  if(place===undefined)throw places.of(t.s)?.problem||'작업 위치를 확인하지 못했어요. 잠시 뒤 다시 시도하세요.';
  return {...t,place}
 }
 // The file of today, where the host looked for it: in the folder of a team
 // while that is there, else where the conversation works.
 const today=(t,state)=>t.place?.worker&&state!=='tidied'?{...t,now:false}:{...t,place:null,own:null,now:true};
 // A menu or an answer is for the screen it was made on.
 function guard(t){
  const spot=()=>JSON.stringify([remoteUI.current()?.key,cur()?.uid,cur()?.localId,!!ui.botPage,!!projectHome()]),was=spot();
  return ()=>spot()===was&&granted(t.project)&&agentOn(t.s)
 }

 // --- which editor ---
 const stored=()=>list?.find(e=>e.id===localStorage.getItem(key));
 function pick({anchor,point},run){
  const one=list?.length===1?list[0]:stored();
  if(one)return run(one.id);
  skiffMenus.list(anchor,(list||[]).map(e=>({label:e.name,run(){localStorage.setItem(key,e.id);run(e.id)}})),{name:'편집기',point,choice:true,selected:-1})
 }
 const setting=()=>usable()&&list.length>1?
  setChoice('기본 편집기','editor',['열 때 선택',...list.map(e=>e.name)],list.indexOf(stored())+1):'';
 function choose(index){
  const e=list?.[index-1];
  if(e)localStorage.setItem(key,e.id);else localStorage.removeItem(key)
 }

 // --- opening ---
 async function send(action,t,seen,line,still,editor){
  const from=dialog.open?ui.modal:'',id=JSON.stringify([action,editor,wire(t),line]);
  if(!still()||asked.has(id))return;
  asked.add(id);
  try{
   if(typeof seen==='function')seen=await seen();
   // The place of an answer is in the record of its run.
   if(!(action==='open'&&seen?.run))t=await settle(t);
   if(!still())return;
   const args={target:{...wire(t),place:t.place??null}};
   if(action==='open')Object.assign(args,{editor,seen:seen||null},seen&&line?{line}:{});
   const got=await call(action,args);
   if(got.folder)places.refresh();
   if(still()&&got.state!=='open')show(t,got,still,editor,from)
  }catch(e){if(still())toast(String(e?.message||e))}
  finally{asked.delete(id)}
 }
 const open=(t,seen,line,still,editor)=>send('open',t,seen,line,still,editor);
 const reveal=(t,still=guard(t))=>send('reveal',t,null,0,still);
 const name=t=>t.path.split('/').pop()||localRoots.find(r=>r.id===t.project)?.name||'';
 // The version of then, for reading. The file of today is a choice of its own.
 function show(t,got,still,editor,from){
  if(dialog.open&&ui.modal!==from)return;
  const now=got.current&&t.path&&list.length?btn('editor:now','현재 파일 열기','softBtn end'):'';
  if(!got.kept&&!now)return toast('원본을 열 수 없어요.');
  modal('kept',esc(name(t)),'<div class="row">'+(got.kept?'<small>'+(got.kept.from==='run'?'당시 버전':'커밋본 · 미커밋 변경 제외')+'</small>':'<span>당시 버전이 남아 있지 않아요.</span>')+now+'</div>'+
   (got.kept?'<pre class="filePreview scroll" tabindex="0" aria-label="파일 내용"></pre>':''));
  if(got.kept)$('.filePreview',dialog).textContent=got.kept.text;
  kept={t,state:got.state,still,editor}
 }
 // Something of it may not be read any more, or another conversation is open.
 function check(){if(ui.modal==='kept'&&!kept?.still())closeModal()}
 // `gone`: the file is not in the folder any more.
 function items(t,seen=null,{line,gone}={}){
  if(!t||!usable())return [];
  const still=guard(t);
  return [...(list.length?[{label:'편집기로 열기',run:from=>still()&&pick(from,editor=>open(t,seen,line,still,editor))}]:[]),
   ...(gone?[]:[{label:'폴더에서 보기',run:()=>reveal(t,still)}])]
 }
 // A conversation is its work folder. With several repositories the user names one.
 function conversation(s){
  const first=items(at(s,s?.localId,'')),roots=(first.length&&projectFor(s)?.roots||[]).filter(r=>r.level>=2);
  if(roots.length<2)return first;
  const still=guard({s,project:s.localId});
  return first.map((x,i)=>({...x,run:from=>still()&&skiffMenus.list(from.anchor,roots.map(r=>({label:r.name,
   run:from=>still()&&items(at(s,r.id,''))[i]?.run(from)})),{name:'저장소',point:from.point,choice:true})}))
 }

 // --- what is on the screen ---
 // Line ends as the host counts them.
 const version=text=>pickedRefs.digest(text.replace(/\r\n/g,'\n'));
 // An open file and its text, `el` anywhere in its view.
 function shown(el){
  const pre=el?.closest('.filePreview')||el?.querySelector('.filePreview');
  if(pre?.cited)return pre.cited;
  const side=pre?.closest('.fileRead'),r=side?side.item:pre?.closest('[data-read="file"]')&&centre.read();
  if(!r||r.peer)return null;
  const text=pre.source,no=+el.closest('.srcLine')?.dataset.no;
  return {target:panel(r.path,r.place||undefined),path:r.path,seen:typeof text==='string'?async()=>({version:await version(text)}):null,line:no||undefined}
 }
 // The answer to opening a reference names the whole file. The dialog may
 // show only some lines of it.
 function cited(s,got){
  if(got.type!=='file'||!got.path||!got.version)return null;
  const t=at(s,got.project,got.path);
  return t&&{target:{...t,place:got.place??null,now:false},path:got.path,line:got.from||undefined,
   seen:{version:got.version,...(got.commit?{commit:got.commit}:{})}}
 }
 // The lines of one side of a diff, and the one of `row` among them.
 function lines(p,row,on='b'){
  // A patch that was cut may end inside a line.
  const all=(p?.more?p.rows.slice(0,-1):p?.rows||[]).map((r,i)=>r[on]?[i,r[on],r.line.slice(1).replace(/\r$/,'')]:null).filter(Boolean);
  // The host compares so many. Where hunks can be chosen, more are shown.
  const at=all.findIndex(([i])=>i===row),from=Math.max(0,Math.min(at-REVIEW_ROWS/2,all.length-REVIEW_ROWS)),part=all.slice(from,from+REVIEW_ROWS);
  return {seen:part.length?{rows:part.map(([,n,text])=>[n,text])}:null,line:all[at]?.[1]}
 }
 // For a diff between two versions of then, or one that looks ahead. `now`: the
 // side that is the file of now, `gone`: there is none. The lines of the other
 // side go along like all others, so one of them opens only where it is back.
 function either(p,row,now,gone){
  const r=p?.rows[row],other=now==='a'?'b':'a';
  return {...lines(p,row,gone||r&&!r[now]?other:now),gone}
 }
 // What a change removed is only in the version before.
 const removed=(f,p,row)=>f.change==='D'||p?.rows[row]?.cls==='remove';
 // A change that is measured up to the files of now, `old` the other end.
 const side=(f,p,row,old)=>removed(f,p,row)?{seen:old,line:p?.rows[row]?.a,gone:f.change==='D'}:lines(p,row);
 // Records count their paths from the top of a repository. Only a project that
 // is one itself has a branch here, and the same paths.
 const recorded=(project,worker,path)=>'branch' in (localRoots.find(r=>r.id===project)||{})?within(project,worker,path):null;
 // A file of one answer. It may be the change of a worker or of another run of
 // the request, which the list does not tell. Its record is asked for only
 // when it can be no other, and what an answer removed is not in there.
 function answered(v,f,p,row){
  const to=either(p,row,'b',f.change==='D'),main=s=>places.main(s)||s,s=state.sessions.find(s=>s.messages?.some(m=>m.runId===v.run));
  const own=s&&main(s)===main(cur())&&(f.worker||main(cur()).uid)===s.uid&&f.repo===s.localId&&v.data.files.filter(x=>x.repo===f.repo&&x.path===f.path).length===1&&
   s.messages.some(m=>m.runId===v.run&&m.workspaceChanges?.rows?.some(r=>r.path===f.path));
  return own&&(f.change==='D'||p?.rows[row]?.cls!=='remove')?{...to,seen:{run:v.run}}:to
 }
 // A file or line in the review, in a restore or in what is read of Git.
 function change(el){
  const article=el.closest('article'),git=el.closest('[data-read="git"]'),row=+(el.closest('[data-row]')?.dataset.row??-1);
  if(!article)return null;
  if(article.matches('.restoreFile')){
   const x=restores.file(el),rows=x?.patch?.rows||[],gone=rows.some(r=>r.a||r.b)&&!rows.some(r=>r[x.now]);
   return x&&{target:x.peer?null:recorded(x.project,x.worker,x.path),path:x.path,...either(x.patch,row,x.now,gone)}
  }
  if(!git){
   const v=el.closest('[data-review]')&&reviewView.state(),id=article.dataset.path,f=v&&v.data?.files.find(f=>(f.id||f.path)===id);
   if(!f||f.locked)return null;
   // One that is closed came with its text as well.
   const {baseId}=v.data,{path}=f,p=v.patches.get(id)||(f.blocks&&f.text?reviewRows(f,false,true):null);
   // An answer names the repository of each file. It worked where the
   // conversation does, and what was seen is compared there in any case.
   if(v.scope==='run')return {target:v.peer?null:recorded(f.repo,f.repo===cur().localId?places.tree(cur()):'',path),path,...answered(v,f,p,row)};
   return {target:v.peer?null:within(v.id,v.worker,path),path,...side(f,p,row,v.scope==='last'?{before:baseId,session:v.uid}:{commit:baseId})}
  }
  const r=centre.read(),i=[...article.parentElement.querySelectorAll('article')].indexOf(article),f=r?.kind==='git'&&r.files?.[i],p=f&&r.patches.get(i);
  if(!f||f.locked)return null;
  const file={target:r.remote?null:within(r.id,r.worker,f.path),path:f.path};
  if(r.type==='changes')return {...file,...side(f,p,row,r.head?{commit:r.head}:null)};
  const gone=removed(f,p,row),commit=r.type==='log'?gone?r.commit.parents[0]:r.commit.id:gone?r.detail.from:r.detail.to;
  return {...file,seen:commit?{commit}:null,line:commit?p?.rows[row]?.[gone?'a':'b']:undefined}
 }
 const button=(s,repo,p)=>usable()&&list.length&&!noFolder(p)&&at(s,repo,'')?ib('editor:file','ExternalLink','편집기로 열기','flatIc',14):'';

 async function release(project,folder){
  try{await localHost().command('editor',{action:'release',project,folder})}catch(e){return toast(String(e?.message||e))}
  places.refresh();return true
 }
 function act(op){
  if(op==='now'){
   if(ui.modal!=='kept'||!kept)return;
   const {t,state,still,editor}=kept,go=id=>{
    closeModal();
    if(still())open(today(t,state),null,0,still,id)
   };
   return still()?editor?go(editor):pick({anchor:$('[data-go="editor:now"]',dialog)},go):closeModal()
  }
  const box=dialog.open?dialog:$('.fileRead')||$('[data-read="file"]'),file=shown(box),anchor=box&&$('[data-go="editor:file"]',box);
  if(op!=='file'||!file?.target||!anchor||!usable())return;
  const still=guard(file.target);
  pick({anchor},editor=>open(file.target,file.seen,file.line,still,editor))
 }
 return {load,usable,items,conversation,panel,answer,shown,cited,change,button,reveal,release,setting,choose,check,act}
})();
