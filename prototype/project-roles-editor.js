'use strict';
// A role is a per-repository draft. Its checkboxes can only reference existing
// worker grants, including unsaved edits to MCP and skills in this same form.
function roleProfileEditor(grants,saving){
 const drafts=new WeakMap();
 const registered=edit=>edit.ids.filter(id=>localRoots.some(r=>r.id===id));
 const scope=edit=>{
  if(!drafts.has(edit))drafts.set(edit,{open:false,repo:'',rows:new Map()});
  return drafts.get(edit)
 };
 // If the project withdrew a worker grant, editing a different role must
 // never revive the old key or leave an invisible validation error.
 const allowed=(r,k,keys)=>keys?.filter(key=>r.available(k).some(e=>e.key===key))??null;
 const policy=r=>({
  project:r.project,version:r.version,shared:r.shared&&!!r.profiles.length,
  profiles:r.profiles.map(p=>({name:p.name.trim(),task:p.task.trim(),instruction:p.instruction.trim(),
   provider:p.provider||null,model:p.model||null,mcp:allowed(r,'mcp',p.mcp),skills:allowed(r,'skills',p.skills)}))
 });
 const changes=edit=>registered(edit).map(id=>scope(edit).rows.get(id)).filter(r=>r&&r.before!==JSON.stringify(policy(r)));
 const group=edit=>!edit.editing||!desktop.enabled||!registered(edit).length?'':'<details class="group mcpSettings" data-roles'+
  (scope(edit).open?' open':'')+'><summary>'+ic('ChevronRight',13,'caret')+'워커 역할</summary>'+
  '<div data-roles-body></div><small role="status" class="fg3"></small></details>';
 const option=(val,label,current)=>'<option value="'+esc(val)+'"'+(current===val?' selected':'')+'>'+esc(label)+'</option>';
 const select=(key,label,items,value)=>'<label class="mcpChoice"><span>'+label+'</span><select data-role-field="'+key+'" aria-label="'+label+'">'+
  items.map(([id,text])=>option(id,text,value)).join('')+'</select></label>';
 const button=(field,title)=>'<button type="button" class="flatBtn" data-role-action="'+field+'">'+title+'</button>';
 const blank=()=>({name:'',task:'',instruction:'',provider:null,model:null,mcp:null,skills:null});
 function mount(page,edit){
  const panel=page.querySelector('[data-roles]');
  if(!panel)return;
  const state=scope(edit),ids=registered(edit),body=panel.querySelector('[data-roles-body]'),status=panel.querySelector('[role=status]');
  const current=()=>state.panel===panel&&page.contains(panel);
  state.panel=panel;
  if(!ids.includes(state.repo))state.repo=ids[0];
  const blocked=()=>!current()||saving.has(edit)||edit.busy;
  const field=k=>body.querySelector('[data-role-field="'+k+'"]');
  const targets=r=>({mcp:r.available('mcp'),skills:r.available('skills')});
  function draw(focus){
   if(!current())return;
   const r=state.rows.get(state.repo);
   if(!r)return;
   const items=targets(r),p=r.profiles[r.index];
   const labels=r.profiles.map((v,i)=>[String(i),v.name.trim()||'새 역할 '+(i+1)]);
   let html=ids.length>1?select('repo','적용 레포',ids.map(id=>[id,localRoots.find(v=>v.id===id)?.name||'레포']),state.repo):'';
   if(p){
    html+=select('active','워커 역할',labels,String(r.index));
    html+='<div class="row wrap">'+(labels.length<12?button('add','+ 역할 추가'):'')+button('remove','역할 삭제')+'</div>';
    html+='<label>역할 이름<input data-role-field="name" maxlength="48" placeholder="예) 코드 검토" value="'+esc(p.name)+'"></label>'+
     '<label>이 역할에 맡길 작업<input data-role-field="task" maxlength="240" placeholder="예) 변경된 코드의 결함과 회귀 확인" value="'+esc(p.task)+'"></label>';
    html+=select('provider','에이전트',[['','워커 기본값'],['codex','Codex'],['claude','Claude Code'],['antigravity','AGY']],p.provider||'')+
     select('model','모델',[['','기본 모델'],...(p.model?[[p.model,p.model]]:[])],p.model||'');
    for(const k of ['mcp','skills']){
     const title=k==='mcp'?'MCP 서버':'스킬';
     html+=select(k,title,[['inherit','프로젝트 기본값'],['pick','직접 선택']],p[k]===null?'inherit':'pick');
     if(p[k]===null)continue;
     if(items[k].length){
      html+='<div class="skillList">'+items[k].map((e,i)=>'<label class="row"><input type="checkbox" data-role-field="'+k+i+'"'+(p[k].includes(e.key)?' checked':'')+'>'+esc(e.name)+'</label>').join('')+'</div>'
     }
     if(!p[k].some(key=>items[k].some(e=>e.key===key)))html+='<small class="fg3">'+(k==='mcp'?'외부 MCP 없이 실행해요.':'이 역할에 스킬을 추가하지 않아요.')+(items[k].length?'':' 위 설정에서 워커에 허용한 항목을 고를 수 있어요.')+'</small>';
     if(p[k].some(key=>!items[k].some(e=>e.key===key)))html+='<small class="gold">워커 권한에서 빠진 항목은 제외하고 저장해요.</small>'
    }
    html+='<label>역할 지침 (선택)<textarea data-role-field="instruction" rows="2" maxlength="2000" placeholder="예) 영향이 큰 문제부터 보고하세요.">'+esc(p.instruction)+'</textarea></label>';
    html+='<label class="row"><input type="checkbox" data-role-field="shared"'+(r.shared?' checked':'')+'>연결된 컴퓨터에서 요청한 작업에도 이 레포의 역할 적용</label>'
   }else{
    html+='<div class="setting"><span>메인이 작업에 맞는 역할을 골라요.</span>'+button('add','+ 역할 추가')+'</div>'
   }
   body.innerHTML=html;
   if(focus)(field(focus)||body.querySelector('[data-role-action="add"]'))?.focus({preventScroll:true});
   const alive=()=>current()&&state.rows.get(state.repo)===r&&p===r.profiles[r.index];
   body.onclick=ev=>{
    const action=ev.target.closest('[data-role-action]')?.dataset.roleAction;
    if(!action||blocked()||!alive())return;
    if(action==='add'&&r.profiles.length<12){
     r.index=r.profiles.push(blank())-1;
     draw('name')
    }else if(action==='remove'&&p){
     r.profiles.splice(r.index,1);
     r.index=Math.max(0,Math.min(r.index,r.profiles.length-1));
     if(!r.profiles.length)r.shared=false;
     draw('active')
    }
   };
   body.oninput=ev=>{
    const key=ev.target.dataset.roleField;
    if(!p||!['name','task','instruction'].includes(key)||!alive())return;
    if(blocked()){ev.target.value=p[key];return}
    p[key]=ev.target.value;
    if(key==='name')field('active').options[r.index].textContent=p.name.trim()||'새 역할 '+(r.index+1)
   };
   body.onchange=ev=>{
    const el=ev.target,key=el.dataset.roleField,v=el.value;
    if(!key||!alive()||['name','task','instruction'].includes(key))return;
    if(blocked())return draw(key);
    if(key==='repo'&&ids.includes(v))state.repo=v;
    else if(!p)return;
    else if(key==='active')r.index=Number(v);
    else if(key==='provider'){p.provider=v||null;p.model=null}
    else if(key==='model'){p.model=v||null;return}
    else if(key==='shared'){r.shared=el.checked;return}
    else if(key==='mcp'||key==='skills')p[key]=v==='pick'?[]:null;
    else {
     const match=/^(mcp|skills)(\d+)$/.exec(key);
     if(!match)return;
     const [,k,i]=match,item=items[k][Number(i)];
     if(!item||!p[k])return;
     p[k]=p[k].filter(keep=>keep!==item.key);
     if(el.checked)p[k].push(item.key)
    }
    draw(key)
   };
   if(p){
    const model=field('model'),provider=p.provider||stateProvider(edit);
    // An offline or changed provider must not silently reset a stored model.
    if(provider&&typeof workerModels==='function')workerModels(provider).then(list=>{
     if(!alive()||field('model')!==model||!Array.isArray(list))return;
     model.innerHTML=option('','기본 모델',p.model||'')+
      (p.model&&!list.some(m=>m.id===p.model)?option(p.model,p.model+' · 사용 불가',p.model):'')+
      list.map(m=>option(m.id,m.name||m.id,p.model)).join('')
    }).catch(()=>{
     if(alive()&&field('model')===model)model.options[0].textContent='기본 모델 · 목록 확인 실패'
    })
   }
  }
  state.draw=draw;
  panel.ontoggle=async()=>{
   if(!current())return;
   state.open=panel.open;
   if(!panel.open||panel.dataset.loading)return;
   const missing=ids.filter(id=>!state.rows.has(id));
   if(!missing.length)return draw();
   panel.dataset.loading='1';status.textContent='워커 역할을 읽는 중…';
   try{
    const {projects}=await localHost().command('projectRoles',{op:'list',projects:missing});
    if(!current())return;
    if(!Array.isArray(projects)||!missing.every(id=>projects.some(r=>r.project===id)))throw Error('워커 역할을 읽지 못했어요.');
    for(const entry of projects){
     const r={...entry,index:0,profiles:entry.profiles.map(p=>({...blank(),...p}))};
     r.available=k=>grants(edit,r,k);
     r.before=JSON.stringify(policy(r));
     state.rows.set(r.project,r)
    }
    status.textContent='';draw()
   }catch(e){if(current())status.textContent=String(e.message||e)}
   finally{delete panel.dataset.loading}
  };
  if(panel.open)panel.ontoggle()
 }
 function stateProvider(edit){
  if(typeof state==='undefined')return null;
  const current=typeof cur==='function'&&cur();
  if(typeof modelDefault==='function'){
   const active=current&&typeof projectFor==='function'&&projectFor(current)?.id===edit.id;
   return modelDefault(edit,true)?.provider||(active&&current.provider)||modelDefault(edit)?.provider||'codex'
  }
  return state.workerDefaults?.provider||current?.provider||'codex'
 }
 return {group,mount,changes,policy,
  refresh(edit){const s=drafts.get(edit);if(s?.open)s.draw?.()},
  saved(edit){const status=scope(edit).panel?.querySelector('[role=status]');if(status)status.textContent=''}
 }
}
