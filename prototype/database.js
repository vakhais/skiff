'use strict';
// A worker gets an isolated copy of one sample DB. Only successful writes replace it.
async function sqliteRunner(e){
 const {wasm,sql,op,seed,bytes}=e.data;
 try{
  const SQL=await initSqlJs({wasmBinary:wasm});
  const db=new SQL.Database(bytes);
  if(!bytes)for(const {name,rows} of seed){
   const fields=rows[0].map((c,i)=>c+(i===0?' INTEGER PRIMARY KEY':typeof rows[1][i]==='number'?' INTEGER':' TEXT'));
   db.run('CREATE TABLE '+name+' ('+fields.join(',')+')');
   for(const row of rows.slice(1))db.run('INSERT INTO '+name+' VALUES ('+row.map(()=>'?').join(',')+')',row)
  }
  db.run('PRAGMA max_page_count=512; PRAGMA trusted_schema=OFF;');
  if(op===0)db.run('PRAGMA query_only=ON');
  const iterator=db.iterateStatements(sql),stmt=iterator.next().value;
  if(!stmt)throw Error('실행할 SQL을 입력하세요.');
  if(iterator.getRemainingSQL().replace(/--[^\n]*|\/\*[\s\S]*?\*\//g,'').trim())throw Error('한 번에 한 문장만 실행할 수 있어요.');
  const result={columns:stmt.getColumnNames(),rows:[],more:false};
  const display=x=>x instanceof Uint8Array?'[BLOB · '+x.length+' B]':typeof x==='string'&&x.length>2000?x.slice(0,2000)+'…':x;
  while(stmt.step()){
   if(result.rows.length>=200){result.more=true;break}
   result.rows.push(stmt.get().map(display))
  }
  stmt.free();
  result.changes=op===1?db.getRowsModified():0;
  if(op){
   result.schema=db.exec("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY rowid")[0]?.values.flat()||[];
   result.bytes=db.export();
   if(result.bytes.byteLength>2097152)throw Error('예제 DB 크기 제한은 2 MB예요.')
  }
  db.close();postMessage(result)
 }catch(err){postMessage({error:err.message||String(err)})}
}
const databases=new Map();
const dbViews=new Map();
const sampleTables=id=>connections[profileOf('DB',id).source].tables;
const schemaFor=id=>databases.get(id)?.schema??sampleTables(id).map(i=>tables[i]);
const tableSQL=name=>name?'SELECT * FROM "'+name.replaceAll('"','""')+'"\nLIMIT 50;':'SELECT 1;';
function queryTabs(id=ui.db,p=toolProject()){
 return [...dbViews.values()].filter(v=>v.p===p&&v.target===id&&!v.away)
}
function newQuery(id=ui.db,p=toolProject()){
 const name=schemaFor(id)[0],uid=crypto.randomUUID();
 const number=1+Math.max(0,...[...dbViews.values()].filter(v=>v.p===p&&v.target===id).map(v=>v.number));
 const v={uid,p,target:id,number,name,text:tableSQL(name),history:[],result:null};
 dbViews.set(uid,v);return chooseQuery(v)
}
function chooseQuery(v){
 for(const other of queryTabs(v.target,v.p))other.active=other===v;
 return v
}
function dbView(id=ui.db,p=toolProject()){
 const list=queryTabs(id,p);
 return list.find(v=>v.active)||list[0]||newQuery(id,p)
}
function clearDBView(p,id){for(const v of queryTabs(id,p))dbViews.delete(v.uid)}
function selectDB(id){
 if(!isLinked('DB',id))return;
 ui.db=id;ui.table=sampleTables(id)[0];ui.dbClosed=false;
 state.projectViews[toolProject()]??={};state.projectViews[toolProject()].db=id
}
function displayDatabase(){
 // A live connection keeps its tables in the panel and its SQL in the centre.
 if(toolSurface.live()&&!centre.wide()&&($('.pgTab')||pgPanel.opened()))return render();
 if(!$('.dbPanel'))return;
 const region=$('.dbPanel').closest('.workBody'),scroll=region.scrollTop;
 const field=$('#sqlText'),focused=field&&field===document.activeElement,start=field?.selectionStart,end=field?.selectionEnd;
 pgPanel.remember();
 region.innerHTML=dbPanel();region.scrollTop=scroll;
 if($('#sqlText[data-pg]'))return pgPanel.restore(focused);
 if(focused&&$('#sqlText')){$('#sqlText').focus({preventScroll:true});$('#sqlText').setSelectionRange(start,end)}
}
function dbPanel(){
 const live=pgPanel.render();
 if(live)return live;
 const ids=resources().DB,r=ids.includes(ui.db)&&profileOf('DB',ui.db),view=r&&dbView();
 const actions=ib('addLink:DB','Plus','예시 DB 등록')+ib('links:DB','Settings2','예시 DB 연결 관리');
 const explorer=each(ids,id=>{
  const entry=profileOf('DB',id),open=ui.db===id&&!ui.dbClosed;
  return btn('dbOpen:'+id,ic(open?'ChevronDown':'ChevronRight',14)+dot(open?'good':'muted')+'<b class="cut">'+esc(id)+'</b>'+envBadge(entry)+'<small class="end cut">'+esc(entry.driver)+'</small>','treeItem'+selected(open),id+' · '+(open?'접기':'연결 열기'))+
   (open?'<div class="schemaList row wrap">'+(each(schemaFor(id),(name,j)=>btn('dbTable:'+j,ic('Table2',14)+'<span class="cut">'+esc(name)+'</span>','miniBtn'+selected(name===view.name),name))||'<small>테이블 없음</small>')+'</div>':'')
 });
 return `<div class="pad dbPanel">
 ${hostTools.shortcut('database')}
 <div class="dbExplorer">
 <div class="row connHead"><h2>DB 탐색기</h2><small class="fg3">${esc(toolHost())} · 예제</small><span class="grow"></span>${actions}</div>
 ${explorer||btn('links:DB',ic('Cable')+'예시 DB 연결 관리','softBtn wide')}
 </div>
 ${!r?'':sqlEditor(r,view)}
 </div>`
}
function sqlEditor(r,v){
 const db=databases.get(r.id),running=db?.worker,op=sqlKind(v.text);
 const policy=op===null?'—':state.perms.DB[r.id][op];
 return `<div class="dbQuery">${queryBar(v)}<section class="sqlEditor">
 <div class="row wrap">${ic('Database',15,'accent')}<b class="cut">${esc(r.id)}</b>${badge('SQLite 예제')}<span class="grow"></span>
 ${ib('perms','ShieldCheck','연결 권한 설정')+ib('dbHistory','History','쿼리 기록')+ib('dbRef','AtSign','DB 연결 참조')}</div>
 <textarea id="sqlText" aria-label="SQL 편집기" rows="4" placeholder="SELECT …" spellcheck="false" maxlength="16000">${esc(v.text)}</textarea>
 <div class="row wrap"><span id="sqlPolicy" class="small">${op===null?'SQL 입력':windowSQLLabel(op,policy)}</span>
 <span class="grow"></span><small>${mac?'⌘':'Ctrl'} + Enter</small>
 ${running?btn('dbCancel',ic('CircleStop',14)+'중지','softBtn'):btn('dbRun',ic('Play',14)+'실행','primary act')}</div>
 <p class="small">선택한 SQL 또는 편집기 전체를 실행해요. 로컬 예제 데이터는 새로고침하면 초기화돼요.</p></section>
 ${dbResult(v.result)}</div>
 ${pane('실행 정책',each(state.perms.DB[r.id],(mode,i)=>`<div class="row setting">${windowSQLLabel(i,mode)}</div>`),ib('perms','Settings2','DB 권한 수정'))}`
}
const windowSQLLabel=(op,mode)=>actions.DB[op]+' · '+mode;
function dbResult(result,cell='dbCell:'){
 if(!result)return '';
 const {columns,rows,error,summary,sql}=result;
 let html=error?`<div role="alert" class="sqlError">${esc(error)}</div>`:`<div role="status" class="row good">${ic('CircleCheck',14)}${esc(summary)}</div>`;
 if(columns?.length){
  html+=`<div class="resultGrid"><table><thead><tr>${each(columns,c=>'<th>'+esc(c)+'</th>')}<th>첨부</th></tr></thead>
   <tbody>${each(rows,(row,j)=>`<tr>${each(row,c=>'<td>'+(c===null?'<span class="dim">NULL</span>':esc(c))+'</td>')}<td>${ib(cell+j,'Paperclip','행 첨부')}</td></tr>`)}</tbody></table></div>`
 }
 return pane('실행 결과',html+group('lastSQL','실행한 SQL','<div class="logs">'+esc(sql)+'</div>'))
}
function sqlKind(sql){
 const verb=sql.replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/,'').match(/^[A-Za-z]+/)?.[0]?.toUpperCase();
 if(['SELECT','WITH','VALUES','EXPLAIN'].includes(verb))return 0;
 if(['INSERT','UPDATE','DELETE','REPLACE'].includes(verb))return 1;
 if(['CREATE','DROP','ALTER'].includes(verb))return 2;
 return null
}
function editorSQL(){
 const el=$('#sqlText');
 return el.value.slice(el.selectionStart,el.selectionEnd).trim()||el.value.trim()
}
function requestSQL(view=dbView(),sql=editorSQL(),sid=state.current){
 const target=view.target,op=sqlKind(sql);
 if(desktop.inner)return innerSQL(sql);
 if(toolProject(state.sessions[sid])!==view.p||!isLinked('DB',target,view.p))return toast('연결을 확인하세요.');
 if(!sql){$('#sqlText').focus();return}
 const req={toolScope:view.p,kind:'DB',target,op,sql,sid,queryId:view.uid,revision:profileOf('DB',target).revision};
 const reject=error=>{view.result={sql,error};displayDatabase()};
 if(op===null)return reject('SELECT, WITH, VALUES, EXPLAIN, INSERT, UPDATE, DELETE, REPLACE, CREATE, ALTER, DROP 문을 한 번에 하나씩 입력하세요.');
 const mode=state.perms.DB[target][op];
 if(mode==='Deny')return reject('차단 · '+target+'의 '+actions.DB[op]+' 권한이 없어요.');
 if(mode==='Ask'){
  const title=actions.DB[op];
  if(!state.approvals.some(a=>a.sql===sql&&a.target===target&&a.queryId===view.uid&&a.sid===req.sid&&a.status==='대기'&&a.revision===req.revision)){
   state.approvals.unshift({uid:crypto.randomUUID(),...req,title,status:'대기',desc:target+' · '+profileOf('DB',target).env+' · SQLite 예제'})
  }
  view.result={sql,summary:'승인 대기'};render();return inbox()
 }
 executeSQL(req)
}
function executeSQL(req){
 const {target,op,sql}=req,p=toolProject(state.sessions[req.sid]),view=dbViews.get(req.queryId)||dbView(target,p);
 const db=databases.get(target)||{};databases.set(target,db);
 if(db.worker)return toast('이 연결에서 쿼리가 실행 중이에요.');
 const start=performance.now();
 const source=new Blob([sqlLoader,'\nself.onmessage = ',sqliteRunner.toString(),';'],{type:'text/javascript'});
 const url=URL.createObjectURL(source);
 let timer;
 function finish(result){
  clearTimeout(timer);db.worker?.terminate();db.worker=null;delete db.cancel;URL.revokeObjectURL(url);
  if(!isLinked('DB',target,p)||req.revision!==profileOf('DB',target).revision||state.perms.DB[target][op]==='Deny')result={error:'연결 또는 권한이 변경되어 취소했어요.'};
  const {error,bytes,schema,columns,rows,more,changes}=result;
  const elapsed=Math.round(performance.now()-start);
  if(bytes){
   db.bytes=bytes;db.schema=schema;
   for(const [key,v] of dbViews)if(v.target===target&&v!==view)v.result=null
  }
  const summary=error?'실행 오류':(columns.length?(more?'처음 200행':rows.length+'행'):op===1?changes+'행 변경':'구조 변경 완료')+' · '+elapsed+' ms';
  view.result={error,summary,sql,columns,rows};view.history.unshift({sql,summary});view.history.length=Math.min(20,view.history.length);
  if(req.status){req.report=error||summary;save();if(ui.modal==='inbox')inbox()}
  publishQuery(view);displayDatabase();
  if(!$('.dbPanel')||ui.db!==target||toolProject()!==p)toast(target+' · '+summary)
 }
 try{
  db.worker=new Worker(url);
  db.worker.onmessage=e=>finish(e.data);
  db.worker.onerror=e=>{e.preventDefault();finish({error:e.message||'SQLite 실행기를 시작할 수 없어요.'})};
  db.cancel=()=>finish({error:'실행을 취소했어요.'});
  timer=setTimeout(()=>finish({error:'5초가 지나 실행을 중단했어요.'}),5000);
  view.result={sql,summary:'실행 중…'};displayDatabase();
  db.worker.postMessage({sql,op,bytes:db.bytes,seed:sampleTables(target).map(i=>({name:tables[i],rows:datasets[i]})),wasm:Uint8Array.from(atob(sqlBinary),x=>x.charCodeAt(0))})
 }catch(err){finish({error:err.message})}
}
function dbAction(a,v,i){
 if(a==='dbOpen'){
  const same=ui.db===v,was=ui.dbClosed;
  selectDB(v);ui.dbClosed=same&&!was;return update()
 }
 if(a==='dbNew'){newQuery();update();return $('#sqlText').focus()}
 if(a==='dbTab'){chooseQuery(queryTabs()[i]);return update()}
 if(a==='dbClose'){
  const tab=queryTabs()[i];
  if(databases.get(ui.db)?.worker)return toast('쿼리 실행 후 닫아 주세요.');
  if(tab.text!==tableSQL(tab.name))return confirmChoice('SQL 탭 닫기',ui.db+' · SQL '+tab.number+'의 쿼리와 결과를 삭제합니다.','탭 닫기',()=>{
   closeModal();
   if(!queryTabs().includes(tab)||databases.get(ui.db)?.worker)return toast('탭이 바뀌어 닫지 않았어요.');
   dbViews.delete(tab.uid);update()
  });
  dbViews.delete(tab.uid);return update()
 }
 const editor=dbView();
 switch(a){
 case 'dbRun':return requestSQL();
 case 'dbCancel':return databases.get(ui.db).cancel();
 case 'dbHistory':return modal('dbHistory','쿼리 기록 · '+esc(ui.db),each(editor.history,(h,j)=>menuItem('dbRecall:'+j,'History',h.sql,h.summary))||'<p>아직 실행한 쿼리가 없어요.</p>');
 case 'dbRecall':editor.text=editor.history[i].sql;break;
 case 'dbTable':{
  const name=schemaFor(ui.db)[i];
  editor.name=name;editor.text=tableSQL(name);editor.result=null;
  ui.table=tables.indexOf(name)>=0?tables.indexOf(name):sampleTables(ui.db)[0];break
 }
 case 'dbCell':{
  const r=editor.result;
  return attach({icon:'Table2',label:ui.db+' · 결과 '+(i+1)+'행',text:r.columns.map((c,j)=>c+' = '+(r.rows[i][j]??'NULL')).join(' / ')})
 }
 }
 update();$('#sqlText')?.focus()
}
function showSQLPolicy(){
 if(!$('#sqlText')||$('#sqlText').dataset.pg)return;
 const op=sqlKind(editorSQL());$('#sqlPolicy').textContent=op===null?'SQL 입력':windowSQLLabel(op,state.perms.DB[ui.db][op])
}
document.addEventListener('selectionchange',()=>{if(document.activeElement?.id==='sqlText')showSQLPolicy()});
document.addEventListener('input',e=>{
 if(e.target.id!=='sqlText')return;
 if(e.target.dataset.pg)return pgPanel.edit(e.target,!!e.isComposing);
 dbView().text=e.target.value;
 showSQLPolicy()
});
