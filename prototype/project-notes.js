'use strict';
// Only the project editor on the owning host can save this note. A draft
// lives no longer than that editor and does not go in the workspace document.
const projectNotes=(()=>{
 const data=new WeakMap();
 const scope=edit=>{
  if(!data.has(edit))data.set(edit,new Map());
  return data.get(edit)
 };
 const text=row=>({title:row?.title||'',body:row?.body||'',active:row?.active===true});
 const dirty=entry=>entry.draft&&Object.entries(text(entry.note)).some(([key,v])=>entry.draft[key]!==v);
 const pending=edit=>edit.ids.some(id=>{
  const e=scope(edit).get(id);return e&&(e.saving||dirty(e))
 });
 const group=edit=>!edit.editing||!desktop.enabled||!edit.ids.length?'':'<details class="group" data-notes'+
  (pending(edit)?' open':'')+'><summary>'+ic('ChevronRight',13,'caret')+'레포 메모리</summary>'+
  '<p class="fg3">사용 중인 메모는 이 레포의 대화와 워커가 참조할 수 있어요. 공유 대화도 포함돼요. 키와 비밀번호는 제외하세요.</p>'+
  each(edit.ids,(id,i)=>'<section class="repoEntry" data-note="'+i+'"><b class="cut">'+
   esc(localRoots.find(r=>r.id===id)?.name||'')+'</b><div data-note-body></div></section>')+'</details>';
 const status=v=>v.note?.active&&!v.usable?'레포 읽기 권한 필요':'';
 const fields=entry=>{
  const v=entry.draft;
  return '<label>제목<input data-memo="title" maxlength="80" value="'+esc(v.title)+'"></label>'+
   '<label>내용<textarea data-memo="body" rows="3" maxlength="4096">'+esc(v.body)+'</textarea></label>'+
   '<label>사용 범위<select data-memo="active"><option value="0">보관만</option>'+
   '<option value="1"'+(v.active?' selected':'')+'>이 레포의 대화에서 사용</option></select></label>'+
   '<div class="row wrap"><small class="fg3" role="status"></small>'+
   '<button type="button" data-note-reset class="flatBtn end">변경 취소</button>'+
   '<button type="button" data-note-save class="softBtn">메모리 저장</button></div>'
 };
 function sync(el,e){
  const remove=e.note?.body&&!e.draft.title&&!e.draft.body;
  const count=new TextEncoder().encode(e.draft.body).length;
  const save=el.querySelector('[data-note-save]');
  save.disabled=e.saving||!dirty(e)||count>4096||(!remove&&(!e.draft.title.trim()||!e.draft.body.trim()));
  save.textContent=remove?'메모리 삭제':'메모리 저장';
  el.querySelector('[data-note-reset]').disabled=e.saving||!dirty(e);
  const out=el.querySelector('[role="status"]');
  out.textContent=e.error||(count>4096?'내용은 4 KiB 이내로 줄여 주세요.':e.saving?'저장 중':dirty(e)?'저장하지 않은 변경':e.status||'');
  out.classList.toggle('gold',!!e.error||count>4096)
 }
 function mount(dialog,edit){
  const panel=dialog.querySelector('[data-notes]');
  if(!panel)return;
  const ids=edit.ids.slice(),map=scope(edit);
  function draw(el,id,e){
   if(el!==e.el||!el.isConnected)return;
   const load=async()=>{
    if(e.loading||e.draft)return;
    e.loading=true;el.textContent='불러오는 중';
    try{
     const v=await localHost().command('projectMemory',{action:'get',project:id});
     if(!Object.hasOwn(v,'note'))throw Error('실행 컴퓨터에서 메모리를 열 수 없어요.');
     e.note=v.note;e.status=status(v);e.draft=text(e.note);draw(e.el,id,e)
    }catch(err){if(e.el.isConnected)e.el.textContent=String(err)}
    finally{e.loading=false}
   };
   if(!e.draft)return void load();
   el.innerHTML=fields(e);sync(el,e);
   el.oninput=ev=>{
    const k=ev.target.dataset.memo;
    if(!['title','body','active'].includes(k))return;
    e.draft[k]=k==='active'?ev.target.value==='1':ev.target.value;
    e.error=e.status='';sync(el,e)
   };
   el.querySelector('[data-note-reset]').onclick=()=>{
    e.draft=text(e.note);e.error=e.status='';draw(el,id,e)
   };
   el.querySelector('[data-note-save]').onclick=async()=>{
    if(e.saving||e.el!==el||!el.isConnected||!dirty(e))return;
    const sent={...e.draft},remove=!sent.title&&!sent.body;
    e.error='';e.saving=true;sync(el,e);
    try{
     const v=await localHost().command('projectMemory',{action:remove?'clear':'save',project:id,version:e.note?.version??null,...sent});
     if(!v?.note?.version)throw Error('저장 결과를 확인할 수 없어요.');
     e.note=v.note;
     if(remove&&Object.keys(sent).every(k=>sent[k]===e.draft[k])){
      e.draft=text(e.note);e.el.querySelector('[data-memo="active"]').value='0'
     }
     e.status=status(v)||(remove?'삭제됨':'저장됨')
    }catch(err){e.error=String(err)}
    finally{e.saving=false;if(e.el.isConnected)sync(e.el,e)}
   }
  }
  function open(){
   if(!panel.open||panel.dataset.loaded)return;
   panel.dataset.loaded='1';
   for(const node of panel.querySelectorAll('[data-note]')){
    const id=ids[+node.dataset.note];
    if(!map.has(id))map.set(id,{});
    const e=map.get(id);
    e.el=node.querySelector('[data-note-body]');draw(e.el,id,e)
   }
  }
  panel.ontoggle=open;open()
 }
 return {group,mount,pending}
})();
