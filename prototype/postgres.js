'use strict';
// Native connections, SQL and results are private to this window. A blank
// editor may open automatically, but only an explicit request can reach a database.
const pgPanel=(()=>{
 const byRepo=new Map(),views=new Map(),needsChoice=new Set();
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
 function add(p,sql='SELECT 1 AS ready;'){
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
  if(result?.error)return '<p role="alert" class="sqlError">'+esc(result.error)+'</p>';
  let schema;
  const list=each(tables(p),(t,i)=>{
   const match=x=>sqlView.matches(x,p.filter);
   const partial=p.filter&&!match(t.name)&&!match(t.schema);
   if(partial&&!t.columns.some(c=>match(c.column)))return '';
   const on=p.openTables.has(t.id)||!!partial;
   const title=schema===t.schema?'':'<div class="row small pgNamespace">'+ic('Folder',13)+'<span class="cut">'+esc(t.schema)+'</span></div>';
   schema=t.schema;
   return title+'<div class="row pgTable">'+button('table:'+i,ic(on?'ChevronDown':'ChevronRight',12)+ic('Table2',13)+
    '<span class="cut">'+esc(t.name)+'</span><small class="end">'+t.columns.length+'</small>','treeItem grow',t.name,'aria-expanded="'+on+'"')+
    (result.clipped||desktop.inner?'':ib('pg:preview:'+i,'FileCode2',t.name+' · 새 탭에 SELECT 작성','flatIc',14))+'</div>'+
    (on?each(t.columns,(c,j)=>partial&&!match(c.column)?'':button('column:'+i+'-'+j,'<span class="cut">'+esc(c.column)+'</span><small class="end cut">'+esc(c.type)+'</small>','pgColumn row',c.column+' · 편집기에 삽입')):'')
  });
  return (list||(!request?'<p class="small">'+(p.filter?'일치하는 항목이 없습니다.':'조회할 수 있는 테이블이 없습니다.')+'</p>':''))+
   (request?(!list?'<div class="row serviceRow" role="status">스키마 조회 중…</div>':''):
   result?.more?button('more','열 더 불러오기','softBtn wide'):'')+
   (p.schema.warning?'<p class="sqlError" role="alert">'+esc(p.schema.warning)+'</p>':'')
 }
 function tree(p){
  if(!p.showSchema)return '';
  return '<label class="pgSearch row">'+ic('Search',13)+'<input type="search" id="pgFilter" aria-label="테이블·열 검색" placeholder="테이블·열 검색" value="'+esc(p.filter)+'"></label>'+
   '<div class="pgTree" aria-label="접근 가능한 테이블">'+tableList(p)+'</div>'
 }
 function visible(v){return sqlView.indices(v.result.rows,v.filter,v.sort)}
 function grid(v,ids){
  const r=v.result;
  if(!ids.length)return '<p class="small">조건에 맞는 행이 없습니다.</p>';
  const cells=each(ids,j=>'<tr>'+each(r.rows[j],c=>'<td>'+(c===null?'<span class="dim">NULL</span>':esc(c))+'</td>')+
   '<td>'+ib('pg:copy:'+j,'Copy',(j+1)+'행 복사','flatIc',13)+
   (!desktop.child&&agentOn(cur())?ib('pg:draft:'+j,'MessageSquare',(j+1)+'행을 대화 초안에 추가','flatIc',13):'')+'</td></tr>');
  const header=each(r.columns,(c,i)=>{
   const dir=v.sort?.col===i?v.sort.direction:0;
   return '<th scope="col" aria-sort="'+(dir>0?'ascending':dir<0?'descending':'none')+'">'+button('sort:'+i,
    '<span>'+esc(c)+'</span>'+ic(!dir?'ArrowUpDown':dir===1?'ArrowUp':'ArrowDown',11),'pgSort',c+' 열 정렬')+'</th>'
  });
  return '<div class="resultGrid" tabindex="0" aria-label="조회 결과"><table><thead><tr>'+header+
   '<th scope="col">행 작업</th></tr></thead><tbody>'+cells+'</tbody></table></div>'
 }
 const resultTitle=v=>v.request?'조회 중 · 이전 결과':v.text===v.result.source?'실행 결과':'이전 SQL 결과';
 function result(v){
  const r=v.result;
  if(v.request&&!r)return '<section class="pgResult"><div role="status" class="row small">조회 중…</div></section>';
  if(!r)return '<div class="pgResult small"><span>쿼리를 실행하면 결과가 여기에 표시됩니다.</span></div>';
  const ids=r.rows?visible(v):[];
  return '<section class="pgResult" aria-busy="'+!!v.request+'"><div class="row wrap"><b class="pgResultTitle">'+resultTitle(v)+'</b>'+
   (r.error?'':'<small role="status">'+esc(r.summary)+'</small>')+'</div>'+
   (r.error?'<p role="alert" class="sqlError">'+esc(r.error)+'</p>':
    (r.rows.length?'<div class="row pgResultBar"><label class="pgSearch row grow">'+ic('Search',13)+
      '<input id="pgFind" type="search" placeholder="결과 필터" aria-label="결과 필터" value="'+esc(v.filter||'')+'"><small id="pgCount">'+ids.length+'</small></label>'+
      button('copyGrid',ic('Copy',13)+'표 복사','miniBtn','표시된 열 이름과 행을 탭으로 구분해 복사',ids.length?'':'disabled')+'</div>':'')+
    '<div class="pgGrid">'+grid(v,ids)+'</div>')+
   '<details><summary>'+ic('ChevronRight',12)+'실행한 SQL</summary><pre class="logs">'+esc(r.sql)+'</pre></details></section>'
 }
 function history(p){
  const rows=each(p.history,(r,i)=>button('recall:'+i,
   '<code class="cut">'+esc(r.sql)+'</code><small class="'+(r.error?'red':'')+'">'+esc(r.time+' · '+(r.error?'실패':r.summary))+'</small>',
   'pgRecall',r.sql+' · 새 탭에 열기'));
  modal('pgHistory',esc(p.name)+' · 실행 기록','<div class="row wrap"><span class="small">이 창에서 실행한 최근 20개 · 선택하면 새 탭에 열립니다.</span>'+
   (rows?button('forget','기록 지우기','flatBtn end'):'')+'</div>'+(rows||'<p>실행한 쿼리가 없습니다.</p>'))
 }
 function render(){
  if(!toolSurface.live())return '';
  const list=choices();
  if(!desktop.child||!scope?.repo||scope.uid!==cur().uid){
   const off=toolSurface.unavailable('database');if(off)return off
  }else if(scope.catalog==='pending'){
   return toolSurface.panel('database','<p class="small" role="status">연결 목록을 불러오는 중…</p>')
  }else if(scope.catalog==='error'){
   return toolSurface.panel('database','<p role="alert">연결을 확인할 수 없습니다. 원래 창에서 연결 설정을 확인하세요.</p>'+btn('dock','메인 창으로 복귀','softBtn'))
  }
  const ready=list.filter(allowed);
  // A removed or rotated profile must not retain a reachable result set.
  for(const [k,view] of views)if(view.ref.repo===root()&&!ready.some(c=>key(c)===k))views.delete(k);
  let p=current();
  if(p&&!ready.some(c=>key(p)===key(c))){
   needsChoice.add(root());byRepo.delete(root());p=null
  }
  // Do not silently retarget an open editor when a profile is edited or removed.
  if(!p&&ready.length===1&&!needsChoice.has(root()))p=select(ready[0]);
  if(!p)return toolSurface.panel('database',(needsChoice.has(root())?
   '<p role="status">사용하던 DB 설정이 변경됐습니다. 연결을 다시 선택하세요.</p>':'')+chooseBody(list));
  const v=active(p);
  const tabs=each(p.tabs,(t,i)=>{
   const name='SQL '+t.n;
   return '<div class="row pgTab'+selected(v===t)+'">'+button('tab:'+t.id,(t.request?ic('Clock3',13):'')+name,'',name,'aria-pressed="'+(v===t)+'"')+
    (desktop.inner?ib('dock','PanelRight','원래 탭으로 복귀','flatIc',13):
     (!desktop.child&&v===t?ib('tear:4:'+i,'ExternalLink',name+' 새 창으로 분리','flatIc',13):'')+
     ib('pg:close:'+t.id,'X',name+' 닫기','flatIc',12))+'</div>'
  });
  const info=label(p)+' · '+engine(p)+' · '+p.env+' · '+address(p);
  const head=button('pick',ic('Database',14,'accent')+'<b class="cut">'+esc(p.name)+'</b>'+(desktop.inner?'':ic('ChevronDown',12)),'pgTarget grow',info+(desktop.inner?'':' · 연결 선택'),desktop.inner?'disabled':'')+
   '<span class="small '+(p.prod?'gold':'')+'">'+esc(p.env)+'</span>'+(desktop.child?'':toolSurface.settings('database'));
  const denied=rule(p,'query')==='deny';
  const schema=rule(p,'schema')==='deny'?'<span class="small">스키마 차단</span>':
   button('schema',ic('Table2',14),'flatBtn'+selected(p.showSchema),'스키마 탐색','aria-expanded="'+!!p.showSchema+'"');
  return '<div class="dbPanel pgWorkspace" data-service="database">'+
   '<div class="pgExplorer"><div class="row pgHeading">'+head+'</div>'+
   '<div class="row small pgHost"><span class="cut" title="'+esc(info)+'">'+esc(engine(p)+' · '+p.database+' · '+address(p))+'</span>'+
    '<span class="row pgReadOnly end">'+(p.tls?ic('Lock',11)+' TLS · ':'')+'읽기 전용</span>'+schema+(p.showSchema?schemaButton(p):'')+'</div>'+
   tree(p)+'</div>'+
   '<div class="pgQuery"><div class="row pgTabBar"><div class="row pgTabs grow">'+tabs+innerReturns(4)+'</div>'+(desktop.inner?'':ib('pg:new','Plus','새 SQL 탭','flatIc')+
    (p.closed.length?ib('pg:undo','Undo2','닫은 SQL 탭 복원','flatIc'):'')+ib('pg:history','History','이 연결의 SQL 실행 기록','flatIc'))+'</div>'+
   '<section class="pgEditor"><textarea id="sqlText" data-pg="'+v.id+'" data-repo="'+esc(p.ref.repo)+'" aria-label="'+engine(p)+' 편집기" aria-autocomplete="list" aria-controls="pgSuggest" rows="7" spellcheck="false" maxlength="16000" placeholder="SELECT …">'+esc(v.text)+'</textarea><div id="pgSuggest" role="listbox" aria-label="SQL 자동완성" hidden></div>'+
   '<div class="row pgActions">'+ib('pg:complete','ListFilter','자동완성 · Ctrl + Space','flatIc',14)+'<small class="cut" id="pgScope">'+(v.range&&v.text.slice(...v.range).trim()?'선택 영역':'한 문장')+'</small>'+
   (denied?'<small class="end">스키마만</small>':'<kbd class="end">'+(mac?'⌘':'Ctrl')+' + Enter</kbd>')+
   runButton(p,v)+'</div></section>'+
   result(v)+'</div></div>'
 }
 function schemaButton(p){
  return p.schema.request?ib('pg:stopSchema','CircleStop','스키마 조회 중지','flatIc',13):ib('pg:reload','RefreshCw','스키마 다시 조회','flatIc',13)
 }
 function runButton(p,v){
  if(v.request)return button('cancel',ic('CircleStop',13)+'중지','softBtn act');
  const policy=rule(p,'query'),denied=policy==='deny';
  const caption=denied?'조회 차단':policy==='ask'?'승인 후 조회':'조회';
  return button('run',ic('Play',13)+caption,denied?'softBtn':'primary act','',denied?'disabled':'')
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
   if(!p.showSchema)return;
   const list=$('.pgTree');
   if(!list)return displayDatabase();
   updateButton($('.pgHost .flatIc'),schemaButton(p));
   list.setAttribute('aria-busy',String(!!p.schema.request));
   if(!p.schema.request){
    const y=list.scrollTop,markup=tableList(p);
    const next=document.createElement('div');next.innerHTML=markup;
    if(next.innerHTML!==list.innerHTML)list.replaceChildren(...next.childNodes);
    list.scrollTop=y
   }
   return
  }
  const tab=$('[data-go="pg:tab:'+v.id+'"]');
  if(tab)tab.innerHTML=(v.request?ic('Clock3',13):'')+'SQL '+v.n;
  if(active(p)!==v||$('#sqlText')?.dataset.pg!==v.id)return;
  updateButton($('.pgActions button:last-child'),runButton(p,v));
  const area=$('.pgResult'),caption=$('.pgResultTitle');
  if(!area)return;
  if(unchanged&&caption&&area.querySelector('[role=status]')){
   area.setAttribute('aria-busy','false');
   caption.textContent=resultTitle(v);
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
  if(schema)p.showSchema=true;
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
    remember();select(choice);closeModal();displayDatabase();return
   }
   const p=current(),v=active(p);if(!v)return;
   if(op==='history')return history(p);
   if(op==='forget'&&ui.modal==='pgHistory'){p.history.length=0;return closeModal()}
   if(op==='recall'&&ui.modal==='pgHistory'){
    const record=p.history[arg];if(!record)return;
    remember();closeModal();add(p,record.sql);displayDatabase();return restore(true)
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
   if(['run','schema','reload','more'].includes(op)){
    const sql=op==='run'?editorSQL():'접근 가능한 스키마·테이블·열 목록';
    if(!sql){$('#sqlText').focus();return toast('조회할 SQL을 입력하세요.')}
    return await execute({p,v,sql,session:cur().uid,source:op==='run'?v.text:null,action:op==='run'?'query':'schema',
     offset:op==='more'?p.schema.result.rows.length:0})
   }
   if(op==='column'){
    const [t,j]=arg.split('-');
    const col=tables(p)[t]?.columns[j]?.column;
    if(col)return insert($('#sqlText'),sqlView.ident(p.driver,col));
    return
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
  if(matching&&matching.el===field&&matching.pos!==field.selectionEnd)closeSuggestions();
  const label=field.selectionEnd>field.selectionStart&&field.value.slice(field.selectionStart,field.selectionEnd).trim()?'선택 영역':'한 문장';
  if($('#pgScope').textContent!==label)$('#pgScope').textContent=label
 });
 dialog.addEventListener('close',()=>{if(!dialog.open||ui.modal!=='pgAsk')pending=null});
 function refreshGrid(v){
  const gridEl=$('.pgGrid');if(!gridEl||!v.result?.rows)return;
  const ids=visible(v),left=$('.pgGrid .resultGrid')?.scrollLeft||0;
  gridEl.innerHTML=grid(v,ids);
  const next=$('.pgGrid .resultGrid');if(next)next.scrollLeft=left;
  if($('#pgCount'))$('#pgCount').textContent=ids.length;
  const copy=$('[data-go="pg:copyGrid"]');if(copy)copy.disabled=!ids.length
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
  v.text=el.value;
  if(composing===false)suggest(el);
  else closeSuggestions();
  const caption=$('.pgResultTitle');
  if(caption&&v.result){
   const text=resultTitle(v);
   if(caption.textContent!==text)caption.textContent=text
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
  if(!p.tabs.length){add(p);ticket.placeholder=active(p)}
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
  p.active=tab.id;
  if(root()===p.ref.repo&&views.has(key(p)))byRepo.set(p.ref.repo,p)
 }
 const hasSelection=()=>!!active(current());
 return {render,action,remember,restore,edit,frame,receive,proxy,busy,prepare,move,rejoin,hasSelection}
})();
