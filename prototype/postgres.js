'use strict';
// Native connections, SQL and results are private to this window. A blank
// editor may open automatically, but only an explicit request can reach a database.
const pgPanel=(()=>{
 const byRepo=new Map(),views=new Map(),needsChoice=new Set();
 // SQL typed before picking a connection stays in this window and repository.
 // A draft cannot run, follow an automatic selection or replace an open tab.
 const unbound=new Map();
 function scratch(){
  if(desktop.child||!root())return '';
  return '<label class="pgScratch"><span class="small">SQL 초안 · 연결 선택 후 조회 가능</span>'+
   '<textarea data-sql-for="'+esc(root())+'" spellcheck="false" rows="5" maxlength="16000" placeholder="SELECT …">'+esc(unbound.get(root())||'')+'</textarea></label>'
 }
 document.addEventListener('input',e=>{
  const id=e.target.dataset?.sqlFor;
  if(!id||id!==root()||current())return;
  if(e.target.value)unbound.set(id,e.target.value);else unbound.delete(id)
 });
 let scope;
 const root=()=>desktop.child?scope?.repo:toolSurface.repo();
 const choices=()=>desktop.child?(scope?.choices||[]):toolSurface.entries('database');
 const current=()=>byRepo.get(root());
 const active=p=>p?.tabs.find(t=>t.id===p.active);
 const button=(action,label,cls='softBtn',tip='',attrs='')=>btn('pg:'+action,label,cls,tip,attrs);
 const key=p=>JSON.stringify(p.ref);
 const address=p=>(p.address.includes(':')?'['+p.address+']':p.address)+':'+p.port;
 const engine=p=>sqlView.engines[p.driver]||p.driver;
 const label=p=>p.name+' · '+p.database;
 const command=async args=>{
  if(desktop.child)return desktop.dbCall(args);
  const r=await window.__TAURI__.core.invoke('host_command',{kind:'tools',id:crypto.randomUUID(),args:{op:'database',...args}});
  if(r.error)throw Error(r.error);
  return r
 };
 let pending;
 const rule=(p,op)=>p.rules[op]||(p.prod?'ask':'auto');
 function unavailable(p){
  if(!p.enabled)return '사용 중지';
  if(!sqlView.engines[p.driver])return '연결 설정만 지원';
  if(!p.hasAccount||!p.database)return '사용자 이름과 데이터베이스 설정 필요';
  if(!p.hasPassword&&!(p.driver==='postgres'&&p.address==='127.0.0.1'))return '비밀번호 설정 필요';
  if(rule(p,'query')==='deny'&&rule(p,'schema')==='deny')return '조회 차단';
  return ''
 }
 const allowed=p=>!unavailable(p);
 const blank='SELECT 1 AS ready;';
 function add(p,sql=blank){
  const id=crypto.randomUUID();
  p.tabs.push({id,text:sql,n:++p.last});p.active=id
 }
 function select(choice){
  const id=key(choice);
  if(!views.has(id)){
   const p={...choice,tabs:[],closed:[],history:[],last:0,schema:{},filter:'',openTables:new Set()};
   add(p);views.set(id,p)
  }
  const p=views.get(id);
  needsChoice.delete(p.ref.repo);byRepo.set(p.ref.repo,p);return p
 }
 function remember(){
  const field=$('#sqlText[data-pg]'),tree=$('.pgTree'),shown=current();
  if(tree&&shown)shown.treeY=tree.scrollTop;
  if(!field)return;
  const p=byRepo.get(field.dataset.repo),v=active(p);
  if(!v||field.dataset.pg!==v.id)return;
  v.range=[field.selectionStart,field.selectionEnd];v.y=field.scrollTop;
  v.height=field.style.height;
  const grid=$('.pgWorkspace .resultGrid');
  if(grid)v.scroll=[grid.scrollTop,grid.scrollLeft]
 }
 function restore(focus=false){
  const field=$('#sqlText[data-pg]'),tree=$('.pgTree'),p=current(),v=active(p);
  if(tree&&p)tree.scrollTop=p.treeY||0;
  if(!field||!v||field.dataset.pg!==v.id)return;
  if(v.height)field.style.height=v.height;
  if(v.range)field.setSelectionRange(...v.range);
  field.scrollTop=v.y||0;number(field);
  const grid=$('.pgWorkspace .resultGrid');
  if(grid&&v.scroll)grid.scrollTo(v.scroll[1],v.scroll[0]);
  const tab=$('.pgTab.selected');
  if(tab){
   const strip=tab.parentElement;
   strip.scrollLeft=Math.max(0,tab.offsetLeft+tab.offsetWidth-strip.clientWidth)
  }
  if(focus&&!dialog.open)field.focus({preventScroll:true})
 }
 function startList(){
  return each(choices(),p=>{
   const off=unavailable(p);
   return toolRow('pg:open:'+p.ref.id,'Database',p.name,off||[engine(p),p.environment==='development'?'':p.env].filter(Boolean).join(' · '),
    {warn:!off&&p.prod,off,tip:[label(p),p.env,address(p),p.tls?'TLS':''].filter(Boolean).join(' · ')})
  })+(desktop.child?'':toolRow('hostTools:create:database','Plus','연결 추가…'))
 }
 function chooseBody(choices,checked){
  const rows=each(choices,p=>{
   if(allowed(p))return menuItem('pg:open:'+p.ref.id,'Database',label(p),engine(p)+' · '+p.env+' · '+address(p)+(p.tls?' · TLS':''),checked===key(p));
   return '<div class="serviceRow"><b>'+esc(p.name)+'</b><small>'+esc(engine(p))+' · '+unavailable(p)+'</small></div>'
  });
  return (rows||'<p>이 레포에 등록한 DB가 없습니다.</p>')+
   (desktop.child?btn('dock','메인 창으로 복귀','softBtn'):'<div class="serviceFoot row wrap">'+btn('hostTools:create:database',ic('Plus',14)+'연결 등록','primary act')+
   btn('hostTools:list:database',ic('Settings2',14)+'DB 연결 관리','softBtn')+'</div>')
 }
 function picker(){
  modal('pgPick','DB 선택 · '+esc(desktop.child?scope?.name:localRoot(cur())?.name),chooseBody(choices(),current()&&key(current())))
 }
 function tables(p){return p.schema.groups||[]}
 function tableList(p){
  const {result,request}=p.schema;
  if(!result&&!request)return rule(p,'schema')==='deny'?'<p class="small">스키마 조회가 차단된 연결입니다.</p>':toolRow('pg:schema','Table2','테이블 불러오기','',{tip:'이 연결의 스키마 조회'});
  if(result?.error)return '<p role="alert" class="sqlError">'+esc(result.error)+'</p>';
  let schema;
  const list=each(tables(p),(t,i)=>{
   const match=x=>sqlView.matches(x,p.filter);
   const partial=p.filter&&!match(t.name)&&!match(t.schema);
   if(partial&&!t.columns.some(c=>match(c.column)))return '';
   const on=p.openTables.has(t.id)||!!partial;
   const title=schema===t.schema?'':'<h3 class="pgNamespace"><span class="cut">'+esc(t.schema)+'</span></h3>';
   schema=t.schema;
   return title+'<div class="row pgTable">'+button('table:'+i,ic(on?'ChevronDown':'ChevronRight',13)+
    '<span class="cut">'+esc(t.name)+'</span><small class="end">'+t.columns.length+'</small>','treeItem grow',t.name,'aria-expanded="'+on+'"')+
    (desktop.child||!agentOn(cur())||!result?.result?'':ib('pg:cite:'+i,'MessageSquare',t.name+' · 대화에 추가','flatIc',14))+
    (result.clipped||desktop.inner?'':ib('pg:preview:'+i,'FileCode2',t.name+' · 새 SQL에 SELECT 작성','flatIc',14))+'</div>'+
    (on?each(t.columns,(c,j)=>partial&&!match(c.column)?'':button('column:'+i+'-'+j,'<span class="cut">'+esc(c.column)+'</span><small class="end cut">'+esc(c.type)+'</small>','pgColumn row',c.column+' · 편집기에 삽입')):'')
  });
  return (list||(!request?'<p class="small">'+(p.filter?'일치하는 항목이 없습니다.':'조회할 수 있는 테이블이 없습니다.')+'</p>':''))+
   (request?(!list?'<div class="row serviceRow" role="status">스키마 조회 중…</div>':''):
   result?.more?button('more','열 더 불러오기','softBtn wide'):'')+
   (p.schema.warning?'<p class="sqlError" role="alert">'+esc(p.schema.warning)+'</p>':'')
 }
 function tree(p){
  return '<label class="toolSearch row">'+ic('Search',13)+'<input type="search" id="pgFilter" aria-label="테이블·열 검색" placeholder="테이블·열 검색" value="'+esc(p.filter)+'"></label>'+
   '<div class="pgTree toolRows scroll" aria-label="접근 가능한 테이블">'+tableList(p)+'</div>'
 }
 function visible(v){return sqlView.indices(v.result.rows,v.filter,v.sort)}
 function grid(v,ids){
  const r=v.result;
  if(!ids.length)return '<p class="small">조건에 맞는 행이 없습니다.</p>';
  const cells=each(ids,j=>'<tr data-row="'+j+'">'+each(r.rows[j],c=>'<td>'+(c===null?'<span class="dim">NULL</span>':esc(c))+'</td>')+
   '<td>'+ib('pg:copy:'+j,'Copy',(j+1)+'행 복사','flatIc',13)+
   (!desktop.child&&agentOn(cur())?ib('pg:draft:'+j,'MessageSquare',(j+1)+'행을 대화에 추가','flatIc',13):'')+'</td></tr>');
  const header=each(r.columns,(c,i)=>{
   const dir=v.sort?.col===i?v.sort.direction:0;
   return '<th scope="col" aria-sort="'+(dir>0?'ascending':dir<0?'descending':'none')+'">'+button('sort:'+i,
    '<span>'+esc(c)+'</span>'+ic(!dir?'ArrowUpDown':dir===1?'ArrowUp':'ArrowDown',11),'pgSort',c+' 열 정렬')+'</th>'
  });
  return '<div class="resultGrid" data-result="'+esc(r.result||'')+'" tabindex="0" aria-label="조회 결과"><table><thead><tr>'+header+
   '<th scope="col"><span class="srOnly">행 작업</span></th></tr></thead><tbody>'+cells+'</tbody></table></div>'
 }
 const resultTitle=v=>v.request?'조회 중 · 이전 결과':v.text===v.result.source?'실행 결과':'이전 SQL 결과';
 function result(v){
  const r=v.result;
  if(v.request&&!r)return '<section class="pgResult"><div role="status" class="row small pgNote">조회 중…</div></section>';
  if(!r)return '<section class="pgResult"></section>';
  const ids=r.rows?visible(v):[];
  return '<section class="pgResult"'+(v.text===r.source?'':' data-old')+' aria-busy="'+!!v.request+'"><div class="row pgResultBar"><b class="pgResultTitle">'+resultTitle(v)+'</b>'+
   (r.error?'':'<span role="status" class="cut">'+esc(r.summary)+'</span>')+'<span class="grow"></span>'+
   (r.rows?.length?'<label class="toolSearch row">'+ic('Search',13)+'<input id="pgFind" type="search" placeholder="결과 필터" aria-label="결과 필터" value="'+esc(v.filter||'')+'"><small id="pgCount">'+ids.length+'</small></label>'+
     button('copyGrid',ic('Copy',14),'flatIc','표 복사 · 열 이름과 표시된 행',ids.length?'':'disabled')+
     (!desktop.child&&agentOn(cur())?button('draftGrid',ic('AtSign',14),'flatIc','선택한 칸, 없으면 표시된 행을 대화에 추가',ids.length?'':'disabled'):''):'')+'</div>'+
   (r.error?'<p role="alert" class="sqlError">'+esc(r.error)+'</p>':'<div class="pgGrid">'+grid(v,ids)+'</div>')+
   '<details><summary>'+ic('ChevronRight',12)+'실행한 SQL</summary><pre class="logs">'+esc(r.sql)+'</pre></details></section>'
 }
 function history(p){
  const rows=each(p.history,(r,i)=>button('recall:'+i,
   '<code class="cut">'+esc(r.sql)+'</code><small class="'+(r.error?'red':'')+'">'+esc(r.time+' · '+(r.error?'실패':r.summary))+'</small>',
   'pgRecall',r.sql+' · 새 탭에 열기'));
  modal('pgHistory',esc(p.name)+' · 실행 기록','<div class="row wrap"><span class="small">이 창에서 실행한 최근 20개 · 선택하면 새 탭에 열립니다.</span>'+
   (rows?button('forget','기록 지우기','flatBtn end'):'')+'</div>'+(rows||'<p>실행한 쿼리가 없습니다.</p>'))
 }
 // The connection both halves work on, or what to show instead.
 function resolve(){
  if(!toolSurface.live())return null;
  const list=choices();
  if(!desktop.child||!scope?.repo||scope.uid!==cur().uid){
   const html=toolSurface.unavailable('database');
   if(html)return {html,waiting:!desktop.child&&toolSurface.catalogState(root())==='pending'}
  }else if(scope.catalog==='pending'){
   return {html:toolSurface.panel('database','<p class="small" role="status">연결 목록을 불러오는 중…</p>')}
  }else if(scope.catalog==='error'){
   return {html:toolSurface.panel('database','<p role="alert">연결을 확인할 수 없습니다. 원래 창에서 연결 설정을 확인하세요.</p>'+btn('dock','메인 창으로 복귀','softBtn'))}
  }
  const ready=list.filter(allowed);
  // A removed or rotated profile must not retain a reachable result set.
  for(const [k,view] of views)if(view.ref.repo===root()&&!ready.some(c=>key(c)===k))views.delete(k);
  let p=current();
  if(p&&!ready.some(c=>key(p)===key(c))){
   needsChoice.add(root());byRepo.delete(root());p=null
  }
  // Do not silently retarget an open editor when a profile is edited or removed.
  if(!p&&ready.length===1&&!needsChoice.has(root())&&!unbound.has(root()))p=select(ready[0]);
  return p?{p}:{html:toolSurface.panel('database',(needsChoice.has(root())?
   '<p role="status">사용하던 DB 설정이 변경됐습니다. 연결을 다시 선택하세요.</p>':'')+startList()+scratch())}
 }
 // SQL opened from the panel stays in the centre until its last tab is closed.
 function opened(){
  if(desktop.child||desktop.sqlOut||!toolSurface.live()||!current()?.shown)return false;
  const r=resolve();
  return !!(r?.p?.shown||r?.waiting)
 }
 const tabLabel=t=>ic(t.request?'Clock3':'Database',14)+'<span class="cut">SQL '+t.n+'</span>';
 function centreTabs(front){
  const p=!ui.expanded&&opened()&&current();
  return p?each(p.tabs,t=>viewTab('pg:tab:'+t.id,tabLabel(t),front&&t.id===p.active,p.name+' · SQL '+t.n,{cls:'pgTab',close:ib('pg:close:'+t.id,'X','SQL '+t.n+' 닫기','flatIc',13)})):''
 }
 function view(){
  const r=resolve();
  return r?.p?query(r.p):r?.html||''
 }
 function render(){
  const r=resolve();
  if(!r)return '';
  if(!r.p)return r.html;
  const {p}=r;
  if(!centre.wide()){
   const dock=centre.active()!=='sql';
   return '<div class="dbPanel pgWorkspace pgList'+(dock?' pgDock':'')+'" data-service="database">'+explorer(p,dock)+
    (dock?query(p,true):'')+'</div>'
  }
  const tabs=each(p.tabs,t=>'<div class="row pgTab'+selected(t.id===p.active)+'">'+button('tab:'+t.id,tabLabel(t),'','SQL '+t.n,'aria-pressed="'+(t.id===p.active)+'"')+
    (desktop.inner?ib('dock','PanelRight','원래 탭으로 복귀','flatIc',13):ib('pg:close:'+t.id,'X','SQL '+t.n+' 닫기','flatIc',12))+'</div>');
  return '<div class="dbPanel pgWorkspace pgWide" data-service="database">'+(desktop.inner?'':explorer(p))+
   '<div class="pgSide col"><div class="row pgTabBar"><div class="row pgTabs grow">'+tabs+'</div></div>'+query(p)+'</div></div>'
 }
 const about=p=>[label(p),engine(p),p.env,address(p)].join(' · ');
 function explorer(p,dock=false){
  const back=innerReturns(4);
  return '<div class="pgExplorer col"><div class="row toolLine">'+
   button('pick','<b class="cut">'+esc(p.name)+'</b><span class="cut dimText'+(p.prod?' gold':'')+'">'+esc(dock?p.env:engine(p)+' · '+p.env)+'</span>'+ic('ChevronDown',12),'pgTarget',about(p)+' · 연결 바꾸기')+'<span class="grow"></span>'+
   ib('pg:new','Plus','새 SQL','flatIc',15)+(p.schema.result||p.schema.request?schemaButton(p):'')+'</div>'+
   (back?'<div class="row wrap pgReturns">'+back+'</div>':'')+tree(p)+'</div>'
 }
 function query(p,dock=false){
  const v=active(p);
  return '<div class="pgWorkspace pgQuery"><div class="row rvBar readBar">'+(dock?'':'<b class="cut">'+esc(p.name)+'</b>')+
    '<small class="cut pgHost'+(p.prod?' gold':'')+'" title="'+esc(about(p))+'">'+esc([engine(p),dock?'':p.env,p.tls?'TLS':'','읽기 전용'].filter(Boolean).join(' · '))+'</small><span class="grow"></span>'+
    '<small id="pgScope">'+(v.range&&v.text.slice(...v.range).trim()?'선택 영역':'')+'</small>'+
    (dock?ib('pg:focus:'+v.id,'Maximize2','가운데에서 SQL 열기','flatIc',14):'')+
    (desktop.inner?'':(p.closed.length?ib('pg:undo','Undo2','닫은 SQL 복원','flatIc',14):'')+ib('pg:history','History','실행 기록','flatIc',14))+runButton(p,v)+'</div>'+
   '<section class="pgEditor"><div class="pgCode row"><pre class="pgLines" aria-hidden="true">1</pre><textarea id="sqlText" data-pg="'+v.id+'" data-repo="'+esc(p.ref.repo)+'" aria-label="'+engine(p)+' 편집기" aria-autocomplete="list" aria-controls="pgSuggest" rows="5" wrap="off" spellcheck="false" maxlength="16000" placeholder="SELECT …">'+esc(v.text)+'</textarea></div><div id="pgSuggest" role="listbox" aria-label="SQL 자동완성" hidden></div></section>'+
   result(v)+'</div>'
 }
 function number(field){
  const box=field.previousElementSibling;
  if(!box?.classList.contains('pgLines'))return;
  const count=field.value.split('\n').length;
  if(box.count!==count){box.count=count;box.textContent=Array.from({length:count},(_,i)=>i+1).join('\n')}
  box.scrollTop=field.scrollTop
 }
 document.addEventListener('scroll',e=>{if(e.target.id==='sqlText'&&e.target.dataset.pg)number(e.target)},true);
 // Pressing the button may drop the selection it is about.
 // It belongs to the result it was made in, not to one that came meanwhile.
 let aimed=null;
 const aim=()=>{const grid=$('.pgResult .resultGrid');return {result:grid?.dataset.result,part:citedCells(grid?.querySelector('table'))}};
 document.addEventListener('pointerdown',e=>{aimed=e.target.closest?.('[data-go="pg:draftGrid"]')?aim():null},true);
 document.addEventListener('keydown',()=>{aimed=null},true);
 // Show the SQL of this connection, where there is room for it.
 function reveal(p){
  p.shown=true;
  if(centre.wide())displayDatabase();else centre.sql()
 }
 function schemaButton(p){
  return p.schema.request?ib('pg:stopSchema','CircleStop','스키마 조회 중지','flatIc pgReload',13):ib('pg:reload','RefreshCw','스키마 다시 조회','flatIc pgReload',13)
 }
 function runButton(p,v){
  if(v.request)return button('cancel','중지','softBtn act pgRun');
  const policy=rule(p,'query'),denied=policy==='deny';
  const caption=denied?'조회 차단':policy==='ask'?'승인 후 조회':'조회';
  return button('run',caption,(denied?'softBtn':'primary act')+' pgRun',caption+(denied?'':' · '+displayKey('Ctrl+Enter')),denied?'disabled':'')
 }
 // Preserve keyboard focus and the size of the toolbar during a request.
 function updateButton(node,html){
  if(!node)return;
  const template=document.createElement('template');template.innerHTML=html;
  const next=template.content.firstElementChild;
  for(const attr of ['class','data-go','title','aria-label','disabled']){
   if(next.hasAttribute(attr))node.setAttribute(attr,next.getAttribute(attr));
   else node.removeAttribute(attr)
  }
  node.replaceChildren(...next.childNodes)
 }
 function paintRequest(p,v,schema,keep=false,unchanged=false){
  if(p!==current()||!$('.pgWorkspace'))return;
  if(schema){
   const list=$('.pgTree');
   if(!list)return;
   if(!$('.pgReload'))$('.pgExplorer>.toolLine').insertAdjacentHTML('beforeend',schemaButton(p));
   updateButton($('.pgReload'),schemaButton(p));
   list.setAttribute('aria-busy',String(!!p.schema.request));
   if(!p.schema.request||!p.schema.groups){
    const y=list.scrollTop,markup=tableList(p);
    const next=document.createElement('div');next.innerHTML=markup;
    if(next.innerHTML!==list.innerHTML)list.replaceChildren(...next.childNodes);
    list.scrollTop=y
   }
   return
  }
  const tab=$('[data-go="pg:tab:'+v.id+'"]');
  if(tab)tab.innerHTML=tabLabel(v);
  if(active(p)!==v||$('#sqlText')?.dataset.pg!==v.id)return;
  updateButton($('.pgRun'),runButton(p,v));
  const area=$('.pgResult'),caption=$('.pgResultTitle');
  if(!area)return;
  if(unchanged&&caption&&area.querySelector('[role=status]')){
   area.setAttribute('aria-busy','false');
   caption.textContent=resultTitle(v);area.toggleAttribute('data-old',v.text!==v.result.source);
   area.querySelector('[role=status]').textContent=v.result.summary;
   return
  }
  if(v.request&&caption){
   area.setAttribute('aria-busy','true');caption.textContent=resultTitle(v);
   return
  }
  const grid=area.querySelector('.resultGrid'),open=area.querySelector('details')?.open;
  if(keep&&grid)v.scroll=[grid.scrollTop,grid.scrollLeft];
  area.outerHTML=result(v);
  const next=$('.pgResult .resultGrid');
  if(keep&&open&&$('.pgResult details'))$('.pgResult details').open=true;
  if(keep&&next&&v.scroll)next.scrollTo(v.scroll[1],v.scroll[0])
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
    esc(engine(p)+' · '+p.env+' · '+address(p)+' · 읽기 전용')+'</p><pre class="logs">'+esc(sql)+'</pre>')+
    '<div class="row">'+btn('close','취소','softBtn end')+button('confirm','이번만 조회','primary act')+'</div>')
  }
  const request=target.request=crypto.randomUUID(),start=performance.now();
  let keep=false,unchanged=false;
  // Fast refreshes should never flash a busy label. The request guard above
  // still rejects duplicate submissions while the prior view is visible.
  const refresh=!!target.result&&!job.offset;
  const timer=refresh?setTimeout(()=>paintRequest(p,v,schema),120):null;
  if(!refresh)paintRequest(p,v,schema);
  try{
   const r=await command({...p.ref,request,action,sql,confirmed,offset:job.offset||0});
   if(job.offset)r.rows=[...target.result.rows,...r.rows];
   if(schema){target.groups=sqlView.tables(r.rows);target.warning=''}
   else{
    keep=v.result?.sql===sql&&JSON.stringify(v.result.columns)===JSON.stringify(r.columns);
    if(!keep){v.filter='';v.sort=null;delete v.scroll}
    else unchanged=v.result.rows?.length===r.rows.length&&r.rows.every((row,i)=>
     row.length===v.result.rows[i].length&&row.every((value,j)=>value===v.result.rows[i][j]))
   }
   const ms=Math.round(performance.now()-start);
   target.result={...r,sql,source,summary:r.rows.length+'행 · '+ms+' ms'+(r.more?' · 일부 행만 표시':'')+(r.clipped?' · 긴 값 생략':'')}
  }catch(e){
   if(job.offset)target.warning=String(e);
   else {target.result={sql,source,error:String(e)};if(schema)target.groups=[]}
  }finally{
   clearTimeout(timer);delete target.request;
   if(!schema){
    const time=new Date().toLocaleTimeString('ko-KR',{hour12:false});
    p.history.unshift({at:Date.now(),time,sql,error:!!target.result.error,summary:target.result.summary});
    p.history.length=Math.min(20,p.history.length)
   }
   paintRequest(p,v,schema,keep,unchanged)
  }
 }
 function createPreview(p,t){
  if(!t||p.schema.result.clipped)return;
  const sql=sqlView.preview(p.driver,t);
  if(sql.length>16000)return toast('테이블 정보가 너무 길어 쿼리를 만들 수 없어요.');
  add(p,sql)
 }
 const {tsv}=sqlView;
 async function action(op,arg){
  const repo=root();if(!repo)return;
  try{
   if(desktop.inner&&['pick','open','new','preview','undo','close','recall','history'].includes(op))return;
   if(op==='pick')return picker();
   if(op==='open'){
    const choice=choices().find(c=>c.ref.id===arg&&allowed(c));
    if(!choice||choice.ref.repo!==repo)return;
    remember();
    const inCentre=centre.active()==='sql',text=unbound.get(repo);
    const next=select(choice);
    if(text){
     const tab=active(next);
     if(next.shown||tab.request||tab.result||tab.text!==blank)add(next,text);else tab.text=text;
     unbound.delete(repo)
    }
    closeModal();
    if(inCentre||centre.wide()||next.tabs.length>1)return reveal(next);
    displayDatabase();return restore(true)
   }
   const p=current(),v=active(p);if(!v)return;
   if(op==='focus'&&v.id===arg){remember();reveal(p);return restore(true)}
   if(op==='history')return history(p);
   if(op==='forget'&&ui.modal==='pgHistory'){p.history.length=0;return closeModal()}
   if(op==='recall'&&ui.modal==='pgHistory'){
    const record=p.history[arg];if(!record)return;
    remember();closeModal();add(p,record.sql);reveal(p);return restore(true)
   }
   if(op==='complete'){const field=$('#sqlText[data-pg]');if(field){field.focus();suggest(field,true)}return}
   if(op==='insert')return accept(+arg);
   if(op==='sort'&&v.result?.columns?.[arg]!==undefined){
    v.sort=v.sort?.col!==+arg?{col:+arg,direction:1}:v.sort.direction===1?{col:+arg,direction:-1}:null;
    refreshGrid(v);$('[data-go="pg:sort:'+arg+'"]')?.focus({preventScroll:true});return
   }
   if(op==='confirm'&&ui.modal==='pgAsk'&&pending){const job=pending;pending=null;closeModal();return await execute(job,true)}
   if(op==='cancel'||op==='stopSchema'){
    const request=(op==='cancel'?v:p.schema).request;
    if(request)return await command({...p.ref,action:'cancel',request});
    return
   }
   if(op==='copyGrid'&&v.result?.rows)return skiffMenus.copy([v.result.columns,...visible(v).map(i=>v.result.rows[i])].map(tsv).join('\n'),'표를 복사했어요.');
   // The host kept what it showed. Only which rows and columns goes back to it.
   if((op==='draftGrid'||op==='draft')&&v.result?.result&&v.result.rows){
    const {id,revision,repo}=p.ref,{result,part}=op==='draftGrid'?aimed||aim():{result:v.result.result,part:null};
    aimed=null;
    if(result!==v.result.result)return toast('조회 결과가 바뀌었어요. 다시 선택하세요.');
    if(part?.bad)return toast(noCells);
    const range=part||{rows:op==='draft'?[+arg]:visible(v),columns:[...v.result.columns.keys()]};
    const rows=range.rows||range.cells.map(([row])=>row);
    if(!rows.length||rows.some(i=>!v.result.rows[i]))return;
    if(rows.length>200)return toast('한 번에 200행까지 추가할 수 있어요.');
    return pickedRefs.add({kind:'rows',source:{project:repo,id,revision,result,...range}})
   }
   if(op==='cite'){
    const t=tables(p)[arg],{id,revision,repo}=p.ref;
    return t&&pickedRefs.add({kind:'db',source:{project:repo,id,revision,schema:t.schema,table:t.name}})
   }
   if(op==='draftGrid'&&v.result?.rows)return toolSurface.draft(p.name+' · 결과 '+visible(v).length+'행',[v.result.columns,...visible(v).map(i=>v.result.rows[i])].map(tsv).join('\n'),p.ref.repo);
   if(op==='copy'||op==='draft'){
    const r=v.result,row=r?.rows?.[arg];if(!row)return;
    if(op==='copy')return skiffMenus.copy(tsv(row));
    return toolSurface.draft(p.name+' · 결과 '+(+arg+1)+'행',r.columns.map((c,i)=>c+' = '+(row[i]??'NULL')).join('\n'),p.ref.repo)
   }
   if(op==='run'&&$('#sqlText')?.dataset.pg!==v.id)return;
   remember();
   if(['run','schema','reload','more'].includes(op)){
    const sql=op==='run'?editorSQL():'접근 가능한 스키마·테이블·열 목록';
    if(!sql){$('#sqlText').focus();return toast('조회할 SQL을 입력하세요.')}
    return await execute({p,v,sql,session:cur().uid,source:op==='run'?v.text:null,action:op==='run'?'query':'schema',
     offset:op==='more'?p.schema.result.rows.length:0})
   }
   if(op==='column'){
    const [t,j]=arg.split('-');
    const col=tables(p)[t]?.columns[j]?.column;
    if(!col)return;
    if($('#sqlText')?.dataset.pg!==v.id){reveal(p);restore()}
    return insert($('#sqlText'),sqlView.ident(p.driver,col))
   }
   if(op==='table'){
    const t=tables(p)[arg];if(!t)return;
    if(p.openTables.has(t.id))p.openTables.delete(t.id);else p.openTables.add(t.id)
   }
   if(op==='preview')createPreview(p,tables(p)[arg]);
   // A connection starts with one untouched SQL. Show that one first.
   if(op==='new'&&(p.shown||v.result||v.text!==blank))add(p);
   if(op==='tab'&&p.tabs.some(t=>t.id===arg))p.active=arg;
   if(op==='close'){
    const index=p.tabs.findIndex(t=>t.id===(arg||v.id)),tab=p.tabs[index];
    if(!tab)return;
    if(tab.request)return toast('먼저 조회를 중지하세요.');
    p.closed.unshift(tab);p.closed.length=Math.min(p.closed.length,5);
    p.tabs.splice(index,1);
    if(!p.tabs.length){add(p);p.shown=false}
    else if(v===tab)p.active=p.tabs[Math.min(index,p.tabs.length-1)].id
   }
   if(op==='undo'&&p.closed.length){
    const tab=p.closed.shift();p.tabs.push(tab);p.active=tab.id
   }
   if(!['new','tab','preview','undo'].includes(op))return displayDatabase();
   reveal(p);restore(true)
  }catch(e){toast(String(e))}
 }
 document.addEventListener('selectionchange',()=>{
  const field=document.activeElement;
  if(!field?.dataset.pg||!$('#pgScope'))return;
  if(matching&&matching.el===field&&matching.pos!==field.selectionEnd)closeSuggestions();
  const label=field.selectionEnd>field.selectionStart&&field.value.slice(field.selectionStart,field.selectionEnd).trim()?'선택 영역':'';
  if($('#pgScope').textContent!==label)$('#pgScope').textContent=label
 });
 dialog.addEventListener('close',()=>{if(!dialog.open||ui.modal!=='pgAsk')pending=null});
 function refreshGrid(v){
  const gridEl=$('.pgGrid');if(!gridEl||!v.result?.rows)return;
  const ids=visible(v),left=$('.pgGrid .resultGrid')?.scrollLeft||0;
  gridEl.innerHTML=grid(v,ids);
  const next=$('.pgGrid .resultGrid');if(next)next.scrollLeft=left;
  if($('#pgCount'))$('#pgCount').textContent=ids.length;
  for(const b of $$('[data-go="pg:copyGrid"],[data-go="pg:draftGrid"]'))b.disabled=!ids.length
 }
 document.addEventListener('input',e=>{
  if(!['pgFind','pgFilter'].includes(e.target.id))return;
  const p=current(),v=active(p);
  if(!v)return;
  if(e.target.id==='pgFilter'){
   p.filter=e.target.value;
   const el=$('.pgTree');if(el){el.innerHTML=tableList(p);el.scrollTop=0}
  }
  if(e.target.id==='pgFind'){v.filter=e.target.value;refreshGrid(v)}
 });
 let options=[],index=0,matching;
 function closeSuggestions(){
  const menu=$('#pgSuggest');
  if(menu){menu.hidden=true;menu.replaceChildren()}
  $('#sqlText[data-pg]')?.removeAttribute('aria-activedescendant');
  options=[];matching=null
 }
 function insert(el,text,start=el.selectionStart){
  if(el.value.length-(el.selectionEnd-start)+text.length>16000)return toast('SQL 길이 제한을 초과했어요.');
  closeSuggestions();
  el.focus({preventScroll:true});
  el.setRangeText(text,start,el.selectionEnd,'end');
  edit(el);remember()
 }
 function accept(i){
  const match=options[i],el=$('#sqlText[data-pg]');
  if(match&&matching?.el===el&&matching.pos===el.selectionEnd&&matching.text===el.value)insert(el,match.text,match.start)
 }
 function highlight(el){
  const menu=$('#pgSuggest');
  for(const [i,row] of [...menu.children].entries()){
   row.setAttribute('aria-selected',i===index?'true':'false');
   if(i===index){
    el.setAttribute('aria-activedescendant',row.id);
    if(row.offsetTop<menu.scrollTop||row.offsetTop+row.offsetHeight>menu.scrollTop+menu.clientHeight)menu.scrollTop=row.offsetTop
   }
  }
 }
 function suggest(el,manual=false){
  const p=current(),menu=$('#pgSuggest');
  closeSuggestions();
  if(!el||!menu||!p||el.selectionStart!==el.selectionEnd||el!==document.activeElement)return;
  options=sqlView.complete(p.driver,tables(p),el.value.slice(0,el.selectionStart),manual);
  if(!options.length)return;
  matching={el,pos:el.selectionEnd,text:el.value};index=0;
  menu.innerHTML=each(options,(o,i)=>button('insert:'+i,'<code class="cut">'+esc(o.text)+'</code><small class="cut end">'+esc(o.detail)+'</small>',
   'treeItem',o.text,'role="option" id="pgOpt'+i+'" tabindex="-1"'));
  // Keep the typed line visible even in a narrow, scrolled side panel.
  const area=el.getBoundingClientRect();
  const up=area.top-48,down=innerHeight-area.bottom-36;
  const above=down<164&&up>down;
  menu.classList.toggle('above',above);
  menu.style.maxHeight=Math.max(76,Math.min(162,above?up:down))+'px';
  menu.hidden=false;menu.scrollTop=0;
  highlight(el)
 }
 document.addEventListener('mousedown',e=>{if(e.target.closest('#pgSuggest'))e.preventDefault()});
 document.addEventListener('focusout',e=>{if(e.target.dataset?.pg)closeSuggestions()});
 document.addEventListener('keydown',e=>{
  if(!e.target.dataset?.pg||e.isComposing||e.keyCode===229||e.defaultPrevented)return;
  if((e.ctrlKey||e.metaKey)&&e.code==='Space'){e.preventDefault();return suggest(e.target,true)}
  if(!options.length||matching?.el!==e.target)return;
  if(e.key==='Escape'){e.preventDefault();return closeSuggestions()}
  if(e.key==='Tab'&&!e.shiftKey){e.preventDefault();return accept(index)}
  if(!e.ctrlKey&&!e.metaKey&&['ArrowDown','ArrowUp'].includes(e.key)){
   e.preventDefault();index=(index+(e.key==='ArrowDown'?1:-1)+options.length)%options.length;return highlight(e.target)
  }
  closeSuggestions()
 });
 function edit(el,composing){
  const v=active(current());
  if(!v||el.dataset.pg!==v.id)return;
  v.text=el.value;number(el);
  if(composing===false)suggest(el);
  else closeSuggestions();
  const caption=$('.pgResultTitle');
  if(caption&&v.result){
   const text=resultTitle(v);
   if(caption.textContent!==text)caption.textContent=text;
   caption.closest('.pgResult').toggleAttribute('data-old',v.text!==v.result.source)
  }
 }
 // Only display data is transferred to the addressed window. Login, CA,
 // keychain reference, host catalog and access to host_command stay in main.
 function frame({metadata=false,single}={}){
  remember();
  const repo=root();
  if(!repo&&!desktop.child)return null;
  const items=single?[{...single.p,active:single.tab.id,tabs:[single.tab],closed:[],history:[]}]:
    metadata?[]:[...views.values()].filter(p=>desktop.child||p.ref.repo===repo);
  const selected=single?[single.p]:[...byRepo.values()].filter(p=>desktop.child||p.ref.repo===repo);
  return {repo,uid:cur().uid,name:localRoot(cur())?.name,items,
    choices:desktop.child?[]:single?choices().filter(c=>key(c)===key(single.p)):choices(),
    catalog:desktop.child?scope?.catalog:toolSurface.catalogState(repo),
    selected:metadata?[]:selected.map(p=>[p.ref.repo,key(p)])}
 }
 function receive(frame){
  if(desktop.child)scope=frame&&{repo:frame.repo,name:frame.name,uid:frame.uid,choices:frame.choices,catalog:frame.catalog};
  if(!frame)return;
  for(const p of frame.items){
   if(!desktop.child||!views.has(key(p)))views.set(key(p),p)
  }
  for(const [repo,k] of frame.selected){
   if(views.has(k)&&(!desktop.child||!byRepo.has(repo)))byRepo.set(repo,views.get(k))
  }
 }
 // Accept only a query/schema/cancellation for the current session, owner,
 // exact profile revision and repo. The daemon checks policy again for each.
 async function proxy(m,single){
  const {args:a,uid}=m;
  const target=choices().find(p=>p.ref.id===a.id&&p.ref.revision===a.revision&&
   p.ref.owner===a.owner&&p.ref.repo===a.repo&&allowed(p));
  if(!target||root()!==a.repo||uid!==cur().uid||!['schema','query','cancel'].includes(a.action)
    ||(single&&(key(target)!==key(single.p)||single.uid!==uid)))throw Error('원래 대화와 연결 설정을 확인하세요.');
  return command({...target.ref,action:a.action,sql:a.sql,request:a.request,confirmed:a.confirmed===true,offset:a.offset})
 }
 const busy=()=>[...views.values()].some(p=>p.schema.request||p.tabs.some(t=>t.request));
 function prepare(index){
  const p=current(),tab=p?.tabs[index];
  if(!p||!tab||desktop.child||busy())return;
  return {p,tab,uid:cur().uid}
 }
 function move(ticket){
  const {p,tab}=ticket;
  const i=p.tabs.indexOf(tab);if(i<0)return;
  p.tabs.splice(i,1);
  if(!p.tabs.length){add(p);ticket.placeholder=active(p);p.shown=false}
  else if(p.active===tab.id)p.active=p.tabs[Math.min(i,p.tabs.length-1)].id
 }
 function rejoin(ticket,packet,index){
  const {p,tab,placeholder}=ticket;
  if(placeholder&&!placeholder.result&&!placeholder.request&&placeholder.text==='SELECT 1 AS ready;'){
   p.tabs=p.tabs.filter(v=>v!==placeholder)
  }
  const returned=packet?.items?.find(v=>key(v)===key(p));
  const result=returned?.tabs.find(t=>t.id===tab.id);
  p.tabs.splice(Math.min(index,p.tabs.length),0,result||tab);
  if(returned)p.history=[...returned.history,...p.history].sort((a,b)=>b.at-a.at).slice(0,20);
  p.active=tab.id;p.shown=true;
  if(root()===p.ref.repo&&views.has(key(p)))byRepo.set(p.ref.repo,p)
 }
 const hasSelection=()=>!!active(current());
 return {render,opened,centreTabs,view,action,remember,restore,edit,frame,receive,proxy,busy,prepare,move,rejoin,hasSelection}
})();
