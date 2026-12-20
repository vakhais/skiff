'use strict';
// Native connections, SQL and results are private to this window. A blank
// editor may open automatically, but only an explicit request can reach PG.
const pgPanel=(()=>{
 const byRepo=new Map(),views=new Map(),needsChoice=new Set();
 const root=toolSurface.repo;
 const current=()=>byRepo.get(root());
 const active=p=>p?.tabs.find(t=>t.id===p.active);
 const button=(action,label,cls='softBtn',tip='',attrs='')=>btn('pg:'+action,label,cls,tip,attrs);
 const key=p=>JSON.stringify(p.ref);
 const address=p=>p.address+':'+p.port;
 const label=p=>p.name+' · '+p.database;
 const command=async args=>{
  const r=await window.__TAURI__.core.invoke('host_command',{kind:'tools',id:crypto.randomUUID(),args:{op:'postgres',...args}});
  if(r.error)throw Error(r.error);
  return r
 };
 let pending;
 const rule=(p,op)=>p.rules[op]||(p.prod?'ask':'auto');
 function unavailable(p){
  if(!p.enabled)return '사용 중지';
  if(p.driver!=='postgres')return '연결 설정만 지원';
  if(p.address!=='127.0.0.1')return '현재 조회는 127.0.0.1만 지원';
  if(!p.hasAccount||!p.database)return '사용자 이름과 데이터베이스 설정 필요';
  if(rule(p,'query')==='deny'&&rule(p,'schema')==='deny')return '조회 차단';
  return ''
 }
 const allowed=p=>!unavailable(p);
 function add(p,sql='SELECT 1 AS ready;'){
  const id=crypto.randomUUID();
  p.tabs.push({id,text:sql,n:++p.last});p.active=id
 }
 function select(choice){
  const id=key(choice);
  if(!views.has(id)){
   const p={...choice,tabs:[],closed:[],last:0,schema:{},openTables:new Set()};
   add(p);views.set(id,p)
  }
  const p=views.get(id);
  needsChoice.delete(p.ref.repo);byRepo.set(p.ref.repo,p);return p
 }
 function remember(){
  const field=$('#sqlText[data-pg]');if(!field)return;
  const p=byRepo.get(field.dataset.repo),v=active(p);
  if(!v||field.dataset.pg!==v.id)return;
  v.range=[field.selectionStart,field.selectionEnd];v.y=field.scrollTop;
  v.height=field.style.height;
  const grid=$('.pgWorkspace .resultGrid');
  if(grid)v.scroll=[grid.scrollTop,grid.scrollLeft];
  const tree=$('.pgTree');if(tree)p.treeY=tree.scrollTop
 }
 function restore(focus=false){
  const field=$('#sqlText[data-pg]'),p=current(),v=active(p);
  if(!field||!v||field.dataset.pg!==v.id)return;
  if(v.height)field.style.height=v.height;
  if(v.range)field.setSelectionRange(...v.range);
  field.scrollTop=v.y||0;
  const grid=$('.pgWorkspace .resultGrid');
  if(grid&&v.scroll)grid.scrollTo(v.scroll[1],v.scroll[0]);
  const tree=$('.pgTree');if(tree)tree.scrollTop=p.treeY||0;
  const tab=$('.pgTab.selected');
  if(tab){
   const strip=tab.parentElement;
   strip.scrollLeft=Math.max(0,tab.offsetLeft+tab.offsetWidth-strip.clientWidth)
  }
  if(focus&&!dialog.open)field.focus({preventScroll:true})
 }
 function chooseBody(choices,checked){
  const rows=each(choices,p=>{
   if(allowed(p))return menuItem('pg:open:'+p.ref.id,'Database',label(p),p.env+' · '+address(p),checked===key(p));
   return '<div class="serviceRow"><b>'+esc(p.name)+'</b><small>'+esc(p.driver)+' · '+unavailable(p)+'</small></div>'
  });
  return (rows||'<p>이 레포에 등록한 DB가 없습니다.</p>')+
   '<div class="serviceFoot">'+btn('hostTools:list:database',ic('Settings2',14)+'DB 연결 관리','softBtn')+
   '<p class="small">127.0.0.1의 PostgreSQL · 조회 전용 계정과 이 PC의 pgpass 설정이 필요합니다.</p></div>'
 }
 function picker(){
  const choices=toolSurface.entries('database');
  modal('pgPick','DB 선택 · '+esc(localRoot(cur()).name),chooseBody(choices,current()&&key(current())))
 }
 function tables(p){
  const groups=new Map();
  for(const [schema,name,column,type] of p.schema.result?.rows||[]){
   const id=JSON.stringify([schema,name]);
   if(!groups.has(id))groups.set(id,{id,schema,name,columns:[]});
   groups.get(id).columns.push({column,type})
  }
  return [...groups.values()]
 }
 function tree(p){
  const {result,request}=p.schema;
  if(!p.showSchema)return '';
  let schema;
  const list=result?.error?'<p role="alert" class="sqlError">'+esc(result.error)+'</p>':
   each(tables(p),(t,i)=>{
    const on=p.openTables.has(t.id);
    const title=schema===t.schema?'':'<div class="row small pgNamespace">'+ic('Folder',13)+esc(t.schema)+'</div>';
    schema=t.schema;
    return title+'<div class="row pgTable">'+button('table:'+i,ic(on?'ChevronDown':'ChevronRight',12)+ic('Table2',13)+
     '<span class="cut">'+esc(t.name)+'</span><small class="end">'+t.columns.length+'</small>','treeItem grow',t.name,'aria-expanded="'+on+'"')+
     (result.clipped?'':ib('pg:preview:'+i,'FileCode2',t.name+' · 새 탭에 SELECT 작성','flatIc',14))+'</div>'+
     (on?each(t.columns,c=>'<div class="pgColumn row"><span>'+esc(c.column)+'</span><small class="end">'+esc(c.type)+'</small></div>'):'')
   });
  return '<div class="pgTree" aria-label="접근 가능한 테이블">'+
   (request?'<div class="row serviceRow" role="status">스키마 조회 중…'+button('stopSchema','중지','miniBtn end')+'</div>':
    list||'<p class="small">조회할 수 있는 테이블이 없습니다.</p>')+
   (result?.more||result?.clipped?'<p class="small">스키마 일부만 표시합니다.</p>':'')+'</div>'
 }
 function result(v){
  const r=v.result;
  if(v.request)return '<section class="pgResult"><div role="status" class="row small">조회 중…</div></section>';
  if(!r)return '<div class="pgResult small"><span>쿼리를 실행하면 결과가 여기에 표시됩니다.</span></div>';
  const cells=each(r.rows||[],(row,j)=>'<tr>'+each(row,c=>'<td>'+(c===null?'<span class="dim">NULL</span>':esc(c))+'</td>')+
   '<td>'+ib('pg:copy:'+j,'Copy',(j+1)+'행 복사','flatIc',13)+
   (agentOn(cur())?ib('pg:draft:'+j,'MessageSquare',(j+1)+'행을 대화 초안에 추가','flatIc',13):'')+'</td></tr>');
  return '<section class="pgResult"><div class="row wrap"><b class="pgResultTitle">'+(v.text===r.source?'실행 결과':'이전 SQL 결과')+'</b>'+
   (r.error?'':'<small role="status">'+esc(r.summary)+'</small>')+
   (r.rows?.length?button('copyGrid',ic('Copy',13)+'표 복사','miniBtn end','열 이름과 결과를 탭으로 구분해 복사'):'')+'</div>'+
   (r.error?'<p role="alert" class="sqlError">'+esc(r.error)+'</p>':
    '<div class="resultGrid" tabindex="0" aria-label="조회 결과"><table><thead><tr>'+each(r.columns,c=>'<th scope="col">'+esc(c)+'</th>')+
    '<th scope="col">행 작업</th></tr></thead><tbody>'+cells+'</tbody></table></div>'+
    (r.rows.length?'':'<p class="small">조건에 맞는 행이 없습니다.</p>'))+
   '<details><summary>'+ic('ChevronRight',12)+'실행한 SQL</summary><pre class="logs">'+esc(r.sql)+'</pre></details></section>'
 }
 function render(){
  if(!toolSurface.live())return '';
  const choices=toolSurface.entries('database');
  const off=toolSurface.unavailable('database');if(off)return off;
  const ready=choices.filter(allowed);
  let p=current();
  if(p&&!ready.some(c=>key(p)===key(c))){
   needsChoice.add(root());byRepo.delete(root());p=null
  }
  // Do not silently retarget an open editor when a profile is edited or removed.
  if(!p&&ready.length===1&&!needsChoice.has(root()))p=select(ready[0]);
  if(!p)return toolSurface.panel('database',(needsChoice.has(root())?
   '<p role="status">사용하던 DB 설정이 변경됐습니다. 연결을 다시 선택하세요.</p>':'')+chooseBody(choices));
  const v=active(p),busy=p.schema.request;
  const tabs=each(p.tabs,t=>{
   const name='SQL '+t.n;
   return '<div class="row pgTab'+selected(v===t)+'">'+button('tab:'+t.id,(t.request?ic('Clock3',13):'')+name,'',name,'aria-pressed="'+(v===t)+'"')+
    ib('pg:close:'+t.id,'X',name+' 닫기','flatIc',12)+'</div>'
  });
  const info=label(p)+' · '+p.env+' · '+address(p);
  const head=button('pick',ic('Database',14,'accent')+'<b class="cut">'+esc(p.name)+'</b>'+ic('ChevronDown',12),'pgTarget grow',info+' · 연결 선택')+
   '<span class="small '+(p.prod?'gold':'')+'">'+esc(p.env)+'</span>'+toolSurface.settings('database');
  const denied=rule(p,'query')==='deny';
  const caption=denied?'조회 차단':rule(p,'query')==='ask'?'승인 후 조회':'조회';
  const schema=rule(p,'schema')==='deny'?'<span class="small">스키마 차단</span>':
   button('schema',ic('Table2',13)+'스키마'+ic(p.showSchema?'ChevronUp':'ChevronDown',12),'flatBtn'+selected(p.showSchema),'스키마 탐색','aria-expanded="'+!!p.showSchema+'"');
  return '<div class="dbPanel pgWorkspace" data-service="database">'+
   '<div class="pgExplorer"><div class="row pgHeading">'+head+'</div>'+
   '<div class="row small"><span class="cut" title="'+esc(info)+'">'+esc(p.database+' · '+address(p))+'</span><span class="pgReadOnly end">읽기 전용</span></div>'+
   '<div class="row pgSchemaBar">'+schema+(p.showSchema&&!busy?ib('pg:reload','RefreshCw','스키마 다시 조회','flatIc end',13):'')+'</div>'+tree(p)+'</div>'+
   '<div class="pgQuery"><div class="row pgTabBar"><div class="row pgTabs grow">'+tabs+'</div>'+ib('pg:new','Plus','새 SQL 탭','flatIc')+
    (p.closed.length?ib('pg:undo','Undo2','닫은 SQL 탭 복원','flatIc'):'')+'</div>'+
   '<section class="pgEditor"><textarea id="sqlText" data-pg="'+v.id+'" data-repo="'+esc(p.ref.repo)+'" aria-label="PostgreSQL 편집기" rows="7" spellcheck="false" maxlength="16000" placeholder="SELECT …">'+esc(v.text)+'</textarea>'+
   '<div class="row"><small class="cut" id="pgScope">'+(v.range&&v.text.slice(...v.range).trim()?'선택 영역':'한 문장')+'</small>'+
   (denied?'<small class="end">스키마만</small>':'<kbd class="end">'+(mac?'⌘':'Ctrl')+' + Enter</kbd>')+
   (v.request?button('cancel',ic('CircleStop',13)+'중지'):button('run',ic('Play',13)+caption,denied?'softBtn':'primary act','',denied?'disabled':''))+'</div></section>'+
   result(v)+'</div></div>'
 }
 async function execute(job,confirmed=false){
  const {p,v,sql,action,session,source}=job;
  if(p!==current()||v!==active(p)||session!==cur().uid)return toast('대화 또는 연결이 바뀌어 실행하지 않았어요.');
  const schema=action==='schema',target=schema?p.schema:v;
  if(target.request)return;
  const policy=rule(p,action);
  if(policy==='deny')return toast('이 연결에서 차단된 작업입니다.');
  if(policy==='ask'&&!confirmed){
   pending=job;
   return modal('pgAsk',schema?'스키마 조회 승인':'SQL 조회 승인',pane(esc(label(p)),'<p class="'+(p.prod?'gold':'')+'">'+
    esc(p.env+' · '+address(p)+' · 읽기 전용')+'</p><pre class="logs">'+esc(sql)+'</pre>')+
    '<div class="row">'+btn('close','취소','softBtn end')+button('confirm','이번만 조회','primary act')+'</div>')
  }
  if(schema)p.showSchema=true;
  const request=target.request=crypto.randomUUID(),start=performance.now();
  displayDatabase();
  try{
   const r=await command({...p.ref,request,action,sql,confirmed});
   const ms=Math.round(performance.now()-start);
   target.result={...r,sql,source,summary:r.rows.length+'행 · '+ms+' ms'+(r.more?' · 일부 행만 표시':'')+(r.clipped?' · 긴 값 생략':'')}
  }catch(e){target.result={sql,source,error:String(e)}}
  finally{
   delete target.request;delete target.scroll;
   if(p===current())displayDatabase()
  }
 }
 const quote=name=>'"'+name.replaceAll('"','""')+'"';
 function createPreview(p,t){
  if(!t||p.schema.result.clipped)return;
  const names=t.columns.slice(0,64).map(c=>quote(c.column));
  const sql='SELECT '+names.join(', ')+'\nFROM '+quote(t.schema)+'.'+quote(t.name)+'\nLIMIT 100;';
  if(sql.length>16000)return toast('테이블 정보가 너무 길어 쿼리를 만들 수 없어요.');
  add(p,sql)
 }
 const tsv=cells=>cells.map(x=>x===null?'NULL':/[\t\n\r"]/.test(x)?quote(x):x).join('\t');
 async function action(op,arg){
  const repo=root();if(!repo)return;
  try{
   if(op==='pick')return picker();
   if(op==='open'){
    const choice=toolSurface.entries('database').find(c=>c.ref.id===arg&&allowed(c));
    if(!choice||choice.ref.repo!==repo)return;
    remember();select(choice);closeModal();displayDatabase();return
   }
   const p=current(),v=active(p);if(!v)return;
   if(op==='confirm'&&ui.modal==='pgAsk'&&pending){const job=pending;pending=null;closeModal();return await execute(job,true)}
   if(op==='cancel'||op==='stopSchema'){
    const request=(op==='cancel'?v:p.schema).request;
    if(request)return await command({...p.ref,action:'cancel',request});
    return
   }
   if(op==='copyGrid'&&v.result?.rows)return skiffMenus.copy([v.result.columns,...v.result.rows].map(tsv).join('\n'),'표를 복사했어요.');
   if(op==='copy'||op==='draft'){
    const r=v.result,row=r?.rows?.[arg];if(!row)return;
    if(op==='copy')return skiffMenus.copy(tsv(row));
    return toolSurface.draft(p.name+' · 결과 '+(+arg+1)+'행',r.columns.map((c,i)=>c+' = '+(row[i]??'NULL')).join('\n'),p.ref.repo)
   }
   if($('#sqlText')?.dataset.pg!==v.id)return;
   remember();
   if(op==='schema'&&(p.showSchema||p.schema.result||p.schema.request)){
    p.showSchema=!p.showSchema;return displayDatabase()
   }
   if(op==='run'||op==='schema'||op==='reload'){
    const sql=op==='run'?editorSQL():'접근 가능한 스키마·테이블·열 목록';
    if(!sql){$('#sqlText').focus();return toast('조회할 SQL을 입력하세요.')}
    return await execute({p,v,sql,session:cur().uid,source:op==='run'?v.text:null,action:op==='run'?'query':'schema'})
   }
   if(op==='table'){
    const t=tables(p)[arg];if(!t)return;
    if(p.openTables.has(t.id))p.openTables.delete(t.id);else p.openTables.add(t.id)
   }
   if(op==='preview')createPreview(p,tables(p)[arg]);
   if(op==='new')add(p);
   if(op==='tab'&&p.tabs.some(t=>t.id===arg))p.active=arg;
   if(op==='close'){
    const index=p.tabs.findIndex(t=>t.id===(arg||v.id)),tab=p.tabs[index];
    if(!tab)return;
    if(tab.request)return toast('먼저 조회를 중지하세요.');
    p.closed.unshift(tab);p.closed.length=Math.min(p.closed.length,5);
    p.tabs.splice(index,1);
    if(!p.tabs.length)add(p);
    else if(v===tab)p.active=p.tabs[Math.min(index,p.tabs.length-1)].id
   }
   if(op==='undo'&&p.closed.length){
    const tab=p.closed.shift();p.tabs.push(tab);p.active=tab.id
   }
   displayDatabase();
   if(['new','tab','preview','undo'].includes(op))restore(true)
  }catch(e){toast(String(e))}
 }
 document.addEventListener('selectionchange',()=>{
  const field=document.activeElement;
  if(!field?.dataset.pg||!$('#pgScope'))return;
  const label=field.selectionEnd>field.selectionStart&&field.value.slice(field.selectionStart,field.selectionEnd).trim()?'선택 영역':'한 문장';
  if($('#pgScope').textContent!==label)$('#pgScope').textContent=label
 });
 dialog.addEventListener('close',()=>{if(!dialog.open||ui.modal!=='pgAsk')pending=null});
 function edit(el){
  const v=active(current());
  if(!v||el.dataset.pg!==v.id)return;
  v.text=el.value;
  const caption=$('.pgResultTitle');
  if(caption&&v.result){
   const text=v.text===v.result.source?'실행 결과':'이전 SQL 결과';
   if(caption.textContent!==text)caption.textContent=text
  }
 }
 return {render,action,remember,restore,edit}
})();
