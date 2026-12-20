'use strict';
// A local catalog is never a workspace document. It supplies names and
// destinations, not authentication or a grant to run a tool.
const toolSurface=(()=>{
 let cache,stamp=0;
 const live=()=>desktop.enabled&&!!cur().provider&&!remoteUI.current();
 const repo=()=>live()&&!desktop.child&&localRoot(cur())?.level>=2?localRoot(cur()).id:null;
 // The host accepts new connections only in the workspace. Existing PTYs
 // may move via a reattachment handle. SQL needs a selected live profile
 // before detaching. An empty picker has no credentials UI in a child.
 const mainOnly=index=>live()&&(index===2&&ui.webExample!==cur().uid||
   index===4&&!pgPanel.hasSelection()||
   index===3&&!state.terminals[toolProject()]?.tabs.some(t=>leaves(t.root).some(n=>n.live)));
 const title={database:'데이터베이스',terminal:'터미널',browser:'브라우저'};
 const drivers={database:['postgres','mariadb','mysql','mssql','oracle'],terminal:['local','ssh'],browser:['http','https']};
 const environment=p=>({production:'운영',staging:'스테이징',development:'개발'})[p.environment];
 const settings=kind=>ib('hostTools:list:'+kind,'Settings2',title[kind]+' 연결 관리','flatIc end',15);
 const heading=kind=>'<div class="row serviceHead"><h2>'+title[kind]+'</h2><span class="small cut">'+esc(localRoot(cur())?.name)+'</span>'+(repo()?settings(kind):'')+'</div>';
 function scope(data,id){
  const items=data.profiles.filter(r=>r.profile.repos.includes(id)).map(({id:profileId,revision,profile:p,hasPassword,tlsRequired})=>({
   ref:{owner:data.owner,repo:id,id:profileId,revision},name:p.name,driver:p.driver,enabled:p.enabled,
   address:p.address,port:p.port,database:p.database,environment:p.environment,
   hasAccount:!!p.login,hasPassword,tls:!!(p.tls||p.caPem||tlsRequired),
   env:environment(p),prod:p.environment==='production',rules:p.overrides||{}
  }));
  return {id,items}
 }
 function redraw(){
  if(!live())return;
  for(const node of $$('[data-service]')){
   const kind=node.dataset.service;
   if(kind==='database')displayDatabase();
   if(kind==='terminal')node.outerHTML=termPanel();
   if(kind==='browser')node.outerHTML=webPanel()
  }
 }
 function invalidate(){
  stamp++;cache=null;redraw();
  if((desktop.out||innerBusy(4))&&repo()&&!cache)read(repo())
 }
 async function read(id){
  const ticket=++stamp;
  cache={id,pending:true};
  try{
   const data=await localHost().command('tools',{op:'catalog'});
   if(ticket!==stamp)return;
   cache=scope(data,id)
  }catch(e){
   if(ticket!==stamp)return;
   cache={id,error:String(e)}
  }
  if(repo()===id){redraw();desktop.syncSql?.()}
 }
 function entries(kind){
  const id=repo();
  if(!id)return [];
  if(cache?.id!==id)read(id);
  return cache?.items?.filter(p=>drivers[kind].includes(p.driver))||[]
 }
 // An empty catalog and a catalog that is still loading have different
 // meanings in a detached window. Only a successful read can revoke a tab.
 function catalogState(id){
  if(cache?.id!==id||cache.pending)return 'pending';
  return cache.error?'error':'ready'
 }
 function panel(kind,body){
  return '<div class="servicePanel '+(kind==='database'?'dbPanel':kind==='terminal'?'termPanel':'')+'" data-service="'+kind+'">'+heading(kind)+body+'</div>'
 }
 function unavailable(kind){
  if(desktop.child)return panel(kind,'<p>이 연결은 메인 창에서만 사용할 수 있습니다.</p>'+btn('dock',ic('PanelRight',14)+'메인 창으로 복귀','softBtn'));
  if(!repo())return panel(kind,'<p>'+(!localRoot(cur())?'실행 레포가 있는 프로젝트 대화에서 열어 주세요.':'프로젝트 설정에서 이 레포의 실행 권한을 확인하세요.')+'</p>');
  if(cache?.pending)return panel(kind,'<p class="small" role="status">연결 목록을 불러오는 중…</p>');
  if(cache?.error)return panel(kind,'<p class="red" role="alert">'+esc(cache.error)+'</p>'+btn('refreshTools',ic('RefreshCw',14)+'다시 시도','softBtn'));
  return ''
 }
 function browser(){
  const rows=entries('browser');
  return unavailable('browser')||panel('browser',
   (each(rows,p=>{
    const address=p.driver+'://'+(p.address.includes(':')?'['+p.address+']':p.address)+':'+p.port;
    return '<div class="serviceRow row"><div class="grow"><b>'+esc(p.name)+'</b> · '+esc(p.enabled?p.env:'사용 중지')+
     '<small class="sourcePath">'+esc(address)+'</small></div>'+ib('webAddress:'+p.ref.id,'Copy','주소 복사')+'</div>'
   })||'<p>이 레포에 등록된 웹 주소가 없습니다.</p>')+
   '<p class="small">등록한 주소를 복사해 외부 브라우저에서 열 수 있습니다. 실제 페이지 미리보기는 아직 지원하지 않습니다.</p>'+
   btn('hostTools:list:browser',ic('Globe',14)+'웹 연결 관리','softBtn')+
   '<div class="serviceFoot">'+btn('webExample',ic('PenLine',14)+'예시 페이지에서 마킹 연습','flatBtn')+'</div>')
 }
 function webAddress(id){
  const p=entries('browser').find(r=>r.ref.id===id);
  if(p)skiffMenus.copy(p.driver+'://'+(p.address.includes(':')?'['+p.address+']':p.address)+':'+p.port,'웹 주소를 복사했어요.')
 }
 function terminal(){
  const rows=entries('terminal').filter(p=>p.enabled&&p.rules.command!=='deny');
  const choices=each(rows,p=>menuItem('termQuick:'+p.ref.id,p.driver==='ssh'?'Server':'SquareTerminal',p.name,
    (p.driver==='ssh'?'SSH':navigator.platform.includes('Win')?'PowerShell':'zsh')+' · '+p.env+' · 새 탭 열기'));
  return unavailable('terminal')||panel('terminal',
    innerReturns(3)+
    (choices||'<p>실행할 셸을 선택하거나 SSH 연결을 등록하세요.</p>')+
    '<div class="serviceFoot row wrap">'+btn('termLive',ic(rows.length?'Plus':'SquareTerminal',14)+(rows.length?'다른 연결':'터미널 열기'),rows.length?'softBtn':'primary act')+
    btn('hostTools:list:ssh','SSH 관리','flatBtn')+'</div>')
 }
 function draft(label,text,source){
  const s=cur();
  if(!text?.trim())return toast('먼저 추가할 내용을 선택하세요.');
  if(!repo()||repo()!==source||!agentOn(s)||!s.uid||!$('#draft'))return toast('실행 레포가 같은 에이전트 대화에서만 추가할 수 있어요.');
  const before=s.draft||'',next=before+(before?'\n\n':'')+label+'\n'+text;
  if(new TextEncoder().encode(next).length>64000)return toast('초안이 64KB를 넘습니다. 더 짧게 선택하세요.');
  // No automatic send. Explicit inclusion changes the data's lifecycle.
  modal('toolDraft','대화 초안에 추가', '<p>'+esc(agentLabel(s)+' · '+s.name)+'</p>'+
   '<pre class="logs">'+esc(label+'\n'+text)+'</pre>'+
   '<p class="small">추가한 내용은 이 대화의 초안에 저장됩니다. 민감한 정보가 없는지 확인하세요.</p>'+
   '<div class="row">'+btn('close','취소','softBtn end')+'<button type="button" id="insertToolDraft" class="primary act">초안에 추가</button></div>');
  $('#insertToolDraft').onclick=()=>{
   if(!dialog.open||ui.modal!=='toolDraft')return;
   closeModal();
   if(s!==cur()||repo()!==source||!agentOn(s)||before!==(s.draft||'')||!$('#draft'))return toast('대화가 바뀌어 초안에 추가하지 않았어요.');
   s.draft=next;ui.mobileTool=false;ui.expanded=false;render();focusDraft()
  }
 }
 return {live,repo,mainOnly,entries,catalogState,settings,heading,panel,unavailable,invalidate,terminal,browser,webAddress,draft}
})();
