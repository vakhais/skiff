'use strict';

// The development environment of each repository of a project (docs/36): the
// command that prepares a work folder, what its commands share, and which
// folders the host keeps or gives back. Stored by the host at once. Saving the
// command allows it to run, so that is a button of its own and nothing else
// sends it. What is typed and not saved outlives every redraw of the dialog.
const projectEnvironments=(()=>{
 const call=args=>localHost().command('environment',args);
 const states={ready:'정리 가능',kept:'보류',waiting:'정리 대기',check:'확인 필요',removed:'정리됨'};
 const title=f=>needLinks.local(f.session)||'삭제된 대화';
 const list=text=>text.split(',').map(x=>x.trim()).filter(Boolean);
 // Of the open project dialog, by repository: what the host has and what was
 // changed here, and how many saves are on their way.
 let views={},edits={},saving={};
 const stored=(id,name)=>name==='resources'?views[id].resources.join(', '):views[id][name];
 const value=(id,name)=>edits[id]?.[name]??stored(id,name);
 const dirty=(id,...names)=>names.some(n=>edits[id]?.[n]!==undefined);
 function change(id,name,v){
  const mine=edits[id]||={};
  // While something is being saved, what is stored is about to change: a value
  // typed back to it is still a change.
  if(v===stored(id,name)&&!saving[id])delete mine[name];else mine[name]=v;
  if(!Object.keys(mine).length)delete edits[id]
 }
 // Drops what is stored by now.
 function recheck(id){
  for(const [name,v] of Object.entries(edits[id]||{}))change(id,name,v)
 }
 function folders(id,v){
  return v.folders.length?'<div>'+each(v.folders,f=>'<div class="row setting"><span class="grow cut">'+esc(title(f))+'<small class="cut">'+
   esc([states[f.state]||f.state,f.why].filter(Boolean).join(' · '))+'</small></span>'+
   (f.folder?btn('environment:release:'+id+':'+f.folder,'사용 해제','softBtn',title(f)+' · 편집기 사용 해제'):'')+'</div>')+'</div>':''
 }
 const allows=id=>dirty(id,'prepare','workers')||!views[id].approved;
 function body(id,name){
  const v=views[id];
  return '<div class="row"><b>'+esc(name)+'</b><small class="gold" data-env-pending'+(edits[id]?'':' hidden')+'>저장하지 않은 변경</small></div>'+
   '<div class="repoFields"><label class="grow">준비 명령<input data-env="prepare" maxlength="1000" placeholder="npm ci" value="'+esc(value(id,'prepare'))+'"></label>'+
   btn('environment:command:'+id,'명령 저장·실행 허용','softBtn',name+'의 작업 폴더에서 이 명령과 지금의 스크립트를 자동 실행하도록 허용',allows(id)?'':'disabled')+'</div>'+
   (typeof v.workers==='boolean'?'<div data-env-worker-scope'+(value(id,'prepare').trim()?'':' hidden')+'><label class="row"><input type="checkbox" data-env="workers"'+(value(id,'workers')?' checked':'')+'> 의존성이 필요한 워커 폴더도 준비</label></div>':'')+
   (v.approved?'':'<p class="small gold">스크립트나 실행 도구가 바뀌었습니다. 확인한 뒤 다시 허용하세요.</p>')+
   '<label>함께 쓰는 포트·DB<input data-env="resources" maxlength="600" placeholder="port:5432, db:test" value="'+esc(value(id,'resources'))+'"></label>'+
   '<label class="row"><input type="checkbox" data-env="keep"'+(value(id,'keep')?' checked':'')+'> 완료된 작업 폴더를 자동 정리하지 않음</label>'+
   (hostQueue.reserves()?'<label class="row"><input type="checkbox" data-env="resume"'+(hostQueue.resumes(id)?' checked':'')+'> 한도가 풀리면 자동으로 이어서 진행</label>':'')+
   '<div class="row">'+btn('environment:tidy:'+id,'지금 정리','softBtn')+
   btn('environment:save:'+id,'환경 저장','softBtn end','',dirty(id,'resources','keep')?'':'disabled')+'</div>'+folders(id,v)
 }
 const place=id=>document.querySelector('[data-environment="'+CSS.escape(id)+'"]');
 // One switch for the computer, however many repositories are listed.
 function computer(on){
  const el=document.querySelector('[data-env-computer]');
  if(el)el.innerHTML='<label class="row"><input type="checkbox" data-env="remove"'+(on?' checked':'')+'> 이 컴퓨터에서 자동 정리 사용</label>'
 }
 function draw(id){
  const el=place(id);
  if(el&&views[id])el.innerHTML=body(id,el.dataset.name)
 }
 async function show(id,args={}){
  const el=place(id),mine=views;
  if(!el)return;
  try{
   const v=await call({project:id,...args});
   // Another dialog was opened meanwhile.
   if(mine!==views)return true;
   views[id]=v;
   recheck(id);
   draw(id);
   computer(v.remove);
   return true
  }catch(e){
   if(args.action)toast(String(e));else if(mine===views&&place(id)===el)el.innerHTML='<p class="small gold">'+esc(String(e))+'</p>'
  }
 }
 // `edit`: the project being edited keeps what is typed until it is closed.
 // Loaded when it is opened: an old daemon does not know the command.
 function group(roots,edit){
  ({views,edits,saving}=edit.environment||={views:{},edits:{},saving:{}});
  return roots.length&&desktop.enabled?'<details class="group" data-environments'+(roots.some(r=>edits[r.id])?' open':'')+'><summary>'+ic('ChevronRight',13,'caret')+'개발 환경</summary>'+
   each(roots,r=>'<div data-environment="'+esc(r.id)+'" data-name="'+esc(r.name)+'">'+(views[r.id]?body(r.id,r.name):'')+'</div>')+'<div data-env-computer></div></details>':''
 }
 function typed(target){
  const name=target.dataset?.env;
  if(!name)return;
  if(name==='remove')return void remove(target.checked);
  const el=target.closest('[data-environment]'),id=el.dataset.environment;
  if(name==='resume')return void resume(id,target.checked);
  change(id,name,target.type==='checkbox'?target.checked:target.value);
  // Erasing a new, unsaved command also removes its hidden scope edit.
  if(name==='prepare'&&!target.value.trim()&&!views[id].prepare&&edits[id]?.workers!==undefined)change(id,'workers',views[id].workers);
  el.querySelector('[data-env-pending]').hidden=!edits[id];
  const workers=el.querySelector('[data-env-worker-scope]');
  if(name==='prepare'&&workers){
   workers.hidden=!value(id,'prepare').trim();
   const scope=el.querySelector('[data-env="workers"]');
   if(scope)scope.checked=value(id,'workers')
  }
  el.querySelector('[data-go^="environment:command:"]').disabled=!allows(id);
  el.querySelector('[data-go^="environment:save:"]').disabled=!dirty(id,'resources','keep')
 }
 function mount(root){
  const el=root.querySelector('[data-environments]');
  if(!el)return;
  const load=()=>{
   if(!el.open||el.dataset.loaded)return;
   el.dataset.loaded='1';
   for(const x of el.querySelectorAll('[data-environment]'))show(x.dataset.environment)
  };
  el.ontoggle=load;
  el.oninput=e=>typed(e.target);
  load()
 }
 // The only thing the switch sends is itself.
 async function remove(on){
  const id=Object.keys(views).find(place);
  if(!id)return;
  if(!await show(id,{action:'set',remove:on}))computer(!on)
 }
 // Kept with the queue, for the requests of this repository.
 async function resume(id,on){
  try{await hostQueue.setResume(id,on)}catch(e){toast(String(e?.message??e))}
  const el=place(id)?.querySelector('[data-env="resume"]');
  if(el)el.checked=hostQueue.resumes(id)
 }
 // `sent`: only the fields that go out, as they were typed.
 async function send(id,sent,args,done){
  const mine=edits,busy=saving;
  busy[id]=(busy[id]||0)+1;
  const ok=await show(id,{action:'set',...args});
  busy[id]--;
  // Typed on while it was saved: that stays.
  const left=mine[id];
  if(ok&&left){
   for(const [name,v] of Object.entries(sent))if(left[name]===v)delete left[name];
   if(!Object.keys(left).length)delete mine[id]
  }
  if(mine===edits){recheck(id);draw(id)}
  if(ok)toast(done)
 }
 async function act(op,id,folder){
  if(!place(id)||!views[id])return;
  if(op==='release')return void(await editors.release(id,folder)&&await show(id));
  if(op==='tidy')return void await show(id,{action:'tidy'});
  if(op==='command'){
   const prepare=value(id,'prepare');
   const scope=typeof views[id].workers==='boolean'?{workers:value(id,'workers')}:{};
   return send(id,{prepare,...scope},{prepare:prepare.trim(),...scope},prepare.trim()?'준비 명령의 실행을 허용했어요.':'준비 명령을 지웠어요.')
  }
  const {keep,resources}=edits[id]||{},sent={},args={};
  if(keep!==undefined)args.keep=sent.keep=keep;
  if(resources!==undefined){sent.resources=resources;args.resources=list(resources)}
  if(op==='save'&&Object.keys(args).length)return send(id,sent,args,'개발 환경을 저장했어요.')
 }
 // Whether closing the dialog by saving the project would lose something.
 const pending=edit=>edit.ids.some(id=>edit.environment?.edits[id]);
 const pin=(project,session,on)=>call({action:'pin',project,session,on});
 return {group,mount,act,pin,pending}
})();
