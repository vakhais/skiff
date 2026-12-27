'use strict';
// Machine-local settings stay out of the syncable project document.
const projectAssignments=(()=>{
 const saving=new WeakSet();
 function editor(skill){
  const id=skill?'skills':'mcp',title=skill?'스킬':'MCP 서버',command=skill?'projectSkills':'projectMcp';
  const drafts=new WeakMap();
  const providers={codex:'Codex',claude:'Claude Code','claude-local':'Claude Code',shared:'Agent Skills','codex-system':'Codex 기본',antigravity:'AGY'};
  const origin=e=>{
   if(e.package)return e.package;
   if(e.scope==='user')return '사용자';
   if(skill)return '';
   return {codex:'.codex/config.toml',claude:'.mcp.json','claude-local':'로컬 설정',antigravity:'.agents/mcp_config.json'}[e.source]||''
  };
  const roles=[['',skill?'지정 안 함':'제외'],['main','메인'],['worker','워커'],['both','메인과 워커']];
  const repoName=id=>localRoots.find(r=>r.id===id)?.name||'레포';
  const registered=edit=>edit.ids.filter(id=>localRoots.some(r=>r.id===id));
  const scope=edit=>{
   if(!drafts.has(edit))drafts.set(edit,{open:false,filter:'',query:'',rows:new Map()});
   return drafts.get(edit)
  };
  const pick=({key,revision,role})=>({key,revision,role});
  const policy=row=>({
   project:row.project,version:row.version,managed:row.managed,
   shared:row.managed&&row.shared,picks:row.managed?[...row.pins.values()].map(pick).sort((a,b)=>a.key.localeCompare(b.key)):[]
  });
  function loadRow(row){
   const entry={...row,pins:new Map(row.pins.map(p=>[p.key,p]))};
   entry.assigned=new Set(entry.pins.keys());
   // An assignment follows the source. The host pins immutable content per conversation.
   // A changed MCP executable, in contrast, still requires an explicit choice.
   if(skill)for(const e of row.catalog.entries){
    const pin=entry.pins.get(e.key);
    if(pin&&!e.unavailable)entry.pins.set(e.key,{...pin,revision:e.revision})
   }
   entry.before=JSON.stringify(policy(entry));
   return entry
  }
  const changes=edit=>registered(edit).map(id=>scope(edit).rows.get(id)).filter(r=>r&&r.before!==JSON.stringify(policy(r)));
  const pending=edit=>changes(edit).length>0;
  // Merge user entries once for a multi-repo project. Two repositories'
  // own definitions never share an approval, even with the same label.
  function choices(rows){
   const grouped=new Map();
   for(const row of rows){
    const found=new Set();
    const add=entry=>{
     const key=entry.scope==='user'?entry.key+':'+entry.revision:row.project+':'+entry.key;
     if(!grouped.has(key))grouped.set(key,{entry,owners:[]});
     grouped.get(key).owners.push(row);found.add(entry.key)
    };
    row.catalog.entries.forEach(add);
    for(const pin of row.pins.values())if(!found.has(pin.key))add({...pin,unavailable:'원본을 찾을 수 없음'})
   }
   // Surface previous choices above a long list without moving the user's
   // current row as they change the role or type a query.
   const result=[...grouped.values()];
   const assigned=({entry,owners})=>owners.some(r=>r.assigned.has(entry.key));
   return skill?result.sort((a,b)=>Number(assigned(b))-Number(assigned(a))):result
  }
  const mixed=values=>values.every(v=>v===values[0])?values[0]:'mixed';
  const roleOf=({entry,owners})=>mixed(owners.map(row=>{
   const pin=row.pins.get(entry.key);
   return pin?(entry.unavailable||pin.revision!==entry.revision?'stale':pin.role):''
  }));
  function agyNote(rows){
   if(rows.some(r=>r.catalog.entries.some(e=>e.source==='antigravity'&&e.unavailable)))
    return '<small class="gold" data-mcp-agy>AGY가 자동으로 읽는 설정에 지원되지 않는 항목이 있어요. 이 구성에서는 다른 에이전트를 사용하세요.</small>';
   const limited=['main','worker'].filter(role=>rows.some(r=>r.catalog.entries.some(e=>{
    if(e.source!=='antigravity')return false;
    const pin=r.pins.get(e.key);
    return e.unavailable||pin?.revision!==e.revision||!['both',role].includes(pin?.role)
   })));
   if(!limited.length)return '';
   const role=limited.length===2?'메인과 워커':limited[0]==='main'?'메인':'워커';
   return '<small class="gold" data-mcp-agy>AGY가 직접 읽는 서버가 선택에서 빠져 있어요. '+role+'에서 AGY를 실행하려면 해당 서버를 포함하세요.</small>'
  }
  function select(field,label,options,value,detail=''){
   const placeholder=value==='mixed'?'레포별 설정':value==='stale'?'다시 선택':'';
   return '<label class="mcpChoice"><span>'+esc(label)+(detail?'<small>'+esc(detail)+'</small>':'')+'</span>'+
    '<select data-'+id+'-field="'+field+'" aria-label="'+esc(label+(detail?' · '+detail:''))+'">'+
    (placeholder?'<option disabled selected>'+placeholder+'</option>':'')+
    options.map(([k,text])=>'<option value="'+esc(k)+'"'+(value===k?' selected':'')+'>'+esc(text)+'</option>').join('')+'</select></label>'
  }
  const group=edit=>!edit.editing||!desktop.enabled||!registered(edit).length?'':'<details class="group mcpSettings" data-'+id+
   (scope(edit).open?' open':'')+'><summary>'+ic('ChevronRight',13,'caret')+title+'</summary>'+
   '<div data-'+id+'-body></div><small role="status" class="fg3"></small></details>';
  function mount(page,edit){
   const panel=page.querySelector('[data-'+id+']');
   if(!panel)return;
   const state=scope(edit),ids=registered(edit),body=panel.querySelector('[data-'+id+'-body]'),status=panel.querySelector('[role=status]');
   const current=()=>panel===state.panel&&page.contains(panel);
   state.panel=panel;
   if(!ids.includes(state.filter))state.filter='';
   function draw(focus){
    if(!current())return;
    const rows=(state.filter?[state.filter]:ids).map(id=>state.rows.get(id));
    const mode=skill?'pick':mixed(rows.map(r=>r.managed?'pick':'default'));
    let html=ids.length>1?select('filter','적용 레포',[['','전체 레포'],...ids.map(id=>[id,repoName(id)])],state.filter):'';
    if(!skill)html+=select('mode','사용 방식',[['default','CLI 기본값'],['pick','선택한 서버만']],mode,
     mode==='default'?'각 에이전트의 기존 MCP 설정을 사용해요.':mode==='mixed'?'레포를 고르거나 전체에 적용하세요.':'서버가 실행할 명령과 접속 대상을 원본에서 먼저 확인하세요.');
    const available=[],excluded=[];
    if(mode==='pick'){
     let items='';
     for(const c of choices(rows)){
      const {entry:e,owners}=c;
      const repo=e.scope==='user'&&owners.length===rows.length?'':owners.map(r=>repoName(r.project)).join(', ');
      const source=[providers[e.source],repo,origin(e),e.target||e.transport].filter(Boolean).join(' · ');
      const role=roleOf(c);
      if(e.unavailable&&!role){
       excluded.push('<div class="setting">'+esc(e.name)+'<small>'+esc([source,e.unavailable].filter(Boolean).join(' · '))+'</small></div>');
       continue
      }
      const detail=e.unavailable|| (role==='stale'?'원본 변경':'');
      items+=select('role'+available.length,e.name,e.unavailable?[roles[0]]:roles,role,[source,detail].filter(Boolean).join(' · '));
      available.push(c)
     }
     if(skill){
      html+='<small class="fg3">기존 대화에서는 처음 적용한 판본을 유지해요. CLI 자체 설정은 바뀌지 않아요.</small>';
      if(available.length>6)html+='<input type="search" data-skill-search aria-label="스킬 검색" placeholder="이름 또는 출처로 검색" value="'+esc(state.query)+'">';
      if(available.length)html+='<div class="skillList">'+items+'</div><small class="fg3" aria-live="polite" data-no-skills></small>';
      else html+='<p class="fg3">적용할 수 있는 스킬이 없어요.</p>'
     }else html+=items;
     if(!skill&&!available.length)html+='<p class="fg3">선택 가능한 서버가 없어요. Skiff 내장 도구는 기존 권한을 따라요.</p>';
     if(excluded.length)html+='<details class="group"><summary>'+ic('ChevronRight',13,'caret')+'사용할 수 없음 · '+excluded.length+'</summary>'+excluded.join('')+'</details>';
     if(!skill)html+=agyNote(rows);
     if(!skill||rows.some(r=>r.managed))html+='<label class="row"><input type="checkbox" data-'+id+'-field="share">연결된 컴퓨터에서 요청한 작업에도 적용</label>';
     if(rows.some(r=>r.catalog.partial))html+='<small class="gold">일부 설정을 읽지 못했어요.</small>'
    }
    const scroll=focus==='filter'?0:body.querySelector('.skillList')?.scrollTop||0;
    body.innerHTML=html;
    const search=body.querySelector('[data-skill-search]');
    if(search){
     const list=body.querySelector('.skillList'),empty=body.querySelector('[data-no-skills]');
     search.oninput=()=>{
      state.query=search.value;
      const query=state.query.toLowerCase().trim();
      let hits=0;
      for(const choice of list.children){
       choice.hidden=!choice.firstElementChild.textContent.toLowerCase().includes(query);
       if(!choice.hidden)hits++
      }
      empty.textContent=hits?'':'일치하는 스킬이 없어요.'
     };
     search.oninput();list.scrollTop=scroll
    }
    const share=body.querySelector('[data-'+id+'-field="share"]'),active=rows.filter(r=>r.managed);
    if(share){share.indeterminate=mixed(active.map(r=>r.shared))==='mixed';share.checked=active.every(r=>r.shared)}
    const review=available.some(({entry:e,owners})=>owners.some(r=>r.pins.has(e.key)&&(e.unavailable||e.revision!==r.pins.get(e.key).revision)));
    status.classList.toggle('gold',review);
    status.textContent=review?(skill?'사용할 수 없는 스킬의 지정을 해제하세요.':'변경된 서버를 다시 선택하거나 제외하세요.'):pending(edit)?'변경 저장 후 다음 실행부터 적용돼요.':'';
    if(focus)body.querySelector('[data-'+id+'-field="'+focus+'"]')?.focus({preventScroll:true});
    body.onchange=ev=>{
     const el=ev.target,key=el.dataset[id+'Field'],v=el.value;
     if(!key||!current())return;
     if(saving.has(edit)||edit.busy)return draw(key);
     if(key==='filter'){state.filter=ids.includes(v)?v:'';state.query=''}
     else if(key==='mode')rows.forEach(r=>r.managed=v==='pick');
     else if(key==='share')active.forEach(r=>r.shared=el.checked);
     else if(key.startsWith('role')){
      const {entry:e,owners}=available[Number(key.slice(4))];
      for(const r of owners){
       if(!v)r.pins.delete(e.key);
       else if(!e.unavailable&&roles.some(([k])=>k===v))r.pins.set(e.key,{...pick(e),name:e.name,role:v})
       if(skill){r.managed=r.pins.size>0;if(!r.managed)r.shared=false}
      }
     }
     draw(key)
     if(key!=='filter')profiles.refresh(edit)
    }
   }
   const open=async()=>{
    if(!current())return;
    state.open=panel.open;
    if(!panel.open||panel.dataset.loading)return;
    const missing=ids.filter(id=>!state.rows.has(id));
    if(!missing.length)return draw();
    panel.dataset.loading='1';status.textContent=title+' 설정을 읽는 중…';
    try{
     const {projects}=await localHost().command(command,{op:'list',projects:missing});
     if(!current())return;
     if(!Array.isArray(projects)||!missing.every(id=>projects.some(r=>r.project===id)))throw Error('레포의 '+title+' 설정을 읽지 못했어요.');
     for(const row of projects)state.rows.set(row.project,loadRow(row));
     draw()
    }catch(e){if(current())status.textContent=String(e.message||e)}
    finally{delete panel.dataset.loading}
   };
   panel.ontoggle=open;
   if(panel.open)open()
  }
  function saved(edit){
   const status=scope(edit).panel?.querySelector('[role=status]');
   if(status)status.textContent=''
  }
  function granted(edit,id){
   const row=scope(edit).rows.get(id);
   if(!row)return null;
   return row.managed?[...row.pins.values()].filter(p=>p.role==='worker'||p.role==='both'):[]
  }
  return {group,mount,pending,changes,policy,saved,granted}
 }
 const mcp=editor(false),skills=editor(true);
 const profiles=roleProfileEditor((edit,row,k)=>(k==='mcp'?mcp:skills).granted(edit,row.project)??row[k],saving);
 async function save(edit){
  const servers=mcp.changes(edit),guides=skills.changes(edit),roles=profiles.changes(edit);
  if(!servers.length&&!guides.length&&!roles.length)return;
  if(saving.has(edit))throw Error('프로젝트 설정을 저장하고 있어요.');
  saving.add(edit);
  try{
   // The first changed editor owns the command. All the drafts are checked
   // against the same transaction, including grants the roles just selected.
   const dirty=[[profiles,roles,'projectRoles'],[skills,guides,'projectSkills','skills','skillVersions'],[mcp,servers,'projectMcp','mcp','mcpVersions']].filter(([,rows])=>rows.length);
   const payload={op:'save'};
   dirty.forEach(([view,rows,,key],i)=>{payload[i?key:'projects']=rows.map(view.policy)});
   const result=await localHost().command(dirty[0][2],payload);
   const updates=dirty.map(([view,rows,,,versions],i)=>[view,rows,result[i?versions:'versions']]);
   for(const [,rows,versions] of updates)if(rows.some(r=>!versions?.[r.project]))throw Error('프로젝트 설정의 저장 결과를 확인할 수 없어요.');
   for(const [view,rows,versions] of updates){
    for(const r of rows){
     r.version=versions[r.project];r.before=JSON.stringify(view.policy(r))
    }
    if(rows.length)view.saved(edit)
   }
  }finally{saving.delete(edit)}
 }
 return {
  group:edit=>mcp.group(edit)+skills.group(edit)+profiles.group(edit),
  mount(page,edit){mcp.mount(page,edit);skills.mount(page,edit);profiles.mount(page,edit)},
  pending:edit=>mcp.pending(edit)||skills.pending(edit)||profiles.changes(edit).length>0,save
 }
})();
