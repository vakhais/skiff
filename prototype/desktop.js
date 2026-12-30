'use strict';
// A dock acknowledgement can arrive while WebKit is committing the last
// frame of a detached NSWindow. Order it out before tearing down its view.
async function disposeToolWindow(win){
 if(mac){
  await win.hide().catch(()=>{});
  await new Promise(resolve=>setTimeout(resolve,180))
 }
 return win.destroy()
}
// Each native label owns one tool. Slot 6 preserves the whole-panel workflow.
const desktop=(()=>{
 const api=window.__TAURI__,win=api?.window.getCurrentWindow();
 if(!win)return {enabled:false,controls:()=>'',route:()=>false,paint(){},sync(){},start(){render(true)}};
 const slot=win.label==='main'?-1:Number(win.label.slice(6)),child=slot>=0;
 let bus;
 const invoke=api.core.invoke;
 const open=new Set(),opening=new Set(),returning=new Map();
 const inner=slot>=100000,innerKind=slot%10;
 const innerTabs=setupInner({slot,post:(...a)=>post(...a),raise,win,ready:()=>ready=true,fail});
 const owner=i=>open.has(6)?6:open.has(i)?i:null;
 const tabs=()=>lay().order.filter(i=>child?slot===6||(inner?innerKind:slot)===i:owner(i)==null);
 let ready=!child,closing=false,maximized=false,session;
 // Unlike workspace notifications, native query buffers only travel to
 // the addressed application window. No new Tauri capability in a child.
 const sqlPorts=new Map(),requests=new Map();
 let instance;
 function sqlPort(id){
  if(!sqlPorts.has(id))sqlPorts.set(id,new BroadcastChannel('skiff-sql-'+instance+'-'+id));
  return sqlPorts.get(id)
 }
 const post=(to,type,data={})=>{
  const channel=type==='sql'||data.sqlFrame||data.packet?.sqlFrame?sqlPort(to):bus;
  channel.postMessage({from:slot,to,type,...data})
 };
 function dbCall(args){
  const token=crypto.randomUUID();
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{requests.delete(token);reject(Error('메인 창에서 DB 응답을 받지 못했습니다.'))},25000);
   requests.set(token,{timer,resolve,reject});
   post(-1,'sql',{uid:cur().uid,token,args})
  })
 }
 async function receiveSQL(m){
  if(child){
   if(m.from!==-1)return;
   if(m.sync){
    if(m.sqlFrame?.uid===cur().uid){pgPanel.receive(m.sqlFrame);displayDatabase()}
    return
   }
   const job=requests.get(m.token);if(!job)return;
   clearTimeout(job.timer);requests.delete(m.token);
   if(m.error)job.reject(Error(m.error));else job.resolve(m.result);
   return
  }
  const ticket=innerPorts.get(m.from)?.native;
  if(!ticket&&m.from!==owner(4))return;
  try{
   const result=await pgPanel.proxy(m,ticket);
   post(m.from,'sql',{token:m.token,result})
  }catch(e){post(m.from,'sql',{token:m.token,error:String(e)})}
 }
 function syncSql(){
  if(child||!ready)return;
  const id=owner(4);
  if(id!=null)post(id,'sql',{sync:true,sqlFrame:pgPanel.frame({metadata:true})});
  for(const r of innerPorts.values())if(r.native?.uid===cur().uid){
   const frame=pgPanel.frame({metadata:true});
   if(frame){
    frame.choices=frame.choices.filter(c=>c.ref.id===r.native.p.ref.id&&c.ref.revision===r.native.p.ref.revision);
    post(r.id,'sql',{sync:true,sqlFrame:frame})
   }
  }
 }
 const busy=id=>(id===4||id===6)&&(pgPanel.busy()||[...databases.values()].some(db=>db.worker));
 const keys=[['detail'],['repo','commit','reviewFile','showHistory'],['width','ink','pen','mark','strokes','redo','webExample'],['server'],['db','table','dbClosed'],['file']];
 // The SQL being edited sits in the centre of the main window.
 const editorIn=(panel,i,rest)=>i===4&&$('#sqlText')||panel&&$('#sqlText, '+rest,panel);
 function snapshot(id){
  const active=id===6?lay().tool:id;
  const panel=$('[data-active="'+active+'"]');
  const editor=editorIn(panel,active,'.terminalInput input:focus');
  const view=Object.fromEntries((id===6?keys.flat():keys[id]).map(k=>[k,ui[k]]));
  const packet={sid:state.current,active,view,y:panel?$('.workBody',panel).scrollTop:0,
   selection:editor&&[editor.selectionStart,editor.selectionEnd]};
  if(id===3||id===6)Object.assign(packet,{buffers:termBuffers,terminal:state.terminals});
  if(id===4||id===6)Object.assign(packet,{sqlFrame:pgPanel.frame(),views:dbViews,dbs:new Map([...databases].map(([id,{bytes,schema}])=>[id,{bytes,schema}]))});
  return packet
 }
 function take(p){
  const copy=(dest,src)=>{dest.clear();for(const [k,v] of src)dest.set(k,v)};
  if(p.buffers){copy(termBuffers,p.buffers);state.terminals=p.terminal}
  if(p.views){copy(dbViews,p.views);copy(databases,p.dbs);pgPanel.receive(p.sqlFrame)}
  if(state.current===p.sid)Object.assign(ui,p.view);
  lay().tool=p.active;lay().closed=false
 }
 function restore(p){
  const panel=$('[data-active="'+p.active+'"]');if(!panel)return;
  $('.workBody',panel).scrollTop=p.y;
  if(p.selection){
   const el=editorIn(panel,p.active,'.terminalInput input');
   el?.focus({preventScroll:true});el?.setSelectionRange(...p.selection)
  }
 }
 // Window-local buffers stay with the tools. The project tree and policy
 // live in the workspace, including changes made while a query is running.
 function sync(remote){
  if(!remote||(!child&&!open.size)||!ready)return;
  for(const k of ['profiles','perms'])state[k]=remote[k];
  if(!child)return;
  const repaint=state.appearance!==remote.appearance||JSON.stringify(state.theme)!==JSON.stringify(remote.theme);
  state.theme=remote.theme;state.appearance=remote.appearance;
  if(repaint)paint();
  const before=cur(),changed=state.sessions.some((s,i)=>s.status!==remote.sessions[i]?.status||
   s.storedCount!==remote.sessions[i]?.storedCount||s.deleted!==remote.sessions[i]?.deleted||
   s.messages.length!==remote.sessions[i]?.messages.length||s.name!==remote.sessions[i]?.name);
  state.sessions=remote.sessions;
  if(before&&cur())chatMemory.acceptPage(cur(),chatMemory.taskPage(before));
  if(changed&&lay().tool===0&&!ui.modal)render()
 }
 function syncTaskPage(){
  const id=owner(0);
  if(!child&&id!=null)post(id,'taskPage',{page:chatMemory.taskPage(cur())})
 }
 function toolContext(id){
  return {context:chatMemory.context(),page:id===0||id===6?chatMemory.taskPage(cur()):null}
 }
 function controls(){
  return '<div class="winButtons row">'+ib('winMin','Minus','최소화')+
    ib('winMax',maximized||fullscreen?'Copy':'Square',zoomTitle())+
    ib('winClose','X',child?'원래 창에 도킹':'닫기')+'</div>'
 }
 function recall(){
  return btn('windowList',ic('ExternalLink',14)+open.size,'softBtn','분리된 창 관리')
 }
 // Only the workspace calls the project registry. Child windows receive names,
 // never the native selection token, and follow the current session.
 let sentFiles,sentGit;
 function syncGit(view){
  const id=owner(1);
  if(view?.remote||remoteUI.current())view=null;
  if(child||id==null||!ready)return;
  const key=id+'|'+cur().uid+'|'+(view?.revision??'none');
  if(key===sentGit)return;
  sentGit=key;
  post(id,'gitState',{uid:cur().uid,view})
 }
 function syncFiles(force=false){
  const id=owner(5),s=cur();
  if(child||id==null||!s.localId||remoteUI.current()){sentFiles=null;return}
  const root=localRoot(s),tree=treeOf(s);
  const version=[id,s.uid,root,tree,modeOf(s),pickedFiles.get(s.uid),...tree.open];
  if(!force&&sentFiles?.length===version.length&&version.every((v,i)=>sentFiles[i]===v))return;
  sentFiles=version;
  if(root){
   const visit=dir=>{
    const page=tree.dirs.get(dir);
    if(!page){queueMicrotask(()=>loadDir(s,dir));return}
    for(const entry of page.entries||[])if(entry.dir&&!entry.blocked&&tree.open.has(entry.path))visit(entry.path)
   };
   visit('')
  }
  post(id,'fileState',{uid:s.uid,root,tree,mode:modeOf(s),files:pickedFiles.get(s.uid)?.files||[]})
 }
 function paintDesktop(){
  dockSizes();
  const bar=$('#nativeStrip');
  bar.hidden=!child&&!ui.expanded;
  const title=projectHome()?'프로젝트':workspaceLabel(cur());
  if(!bar.hidden)bar.innerHTML='<b class="skiffMark">Skiff</b><span class="cut">'+esc(title)+'　/　'+esc(toolNames[lay().tool])+'</span>'+
    (child?btn('dock',ic('PanelRight',15)+'도킹','softBtn end')+ib('dockMenu','ChevronDown','도킹 위치 선택'):'<span class="end"></span>')+controls();
  document.title='Skiff · '+(child?toolNames[lay().tool]:title);
  if(!child&&session!==state.current){
   session=state.current;
   for(const id of open)post(id,'follow',{...toolContext(id),sqlFrame:id===4||id===6?pgPanel.frame():null,view:Object.fromEntries(viewKeys.map(k=>[k,ui[k]]))})
  }
  if(!child)syncFiles()
 }
 function fail(err){console.error(err);toast('창을 제어할 수 없어요. 다시 시도하세요.')}
 function raise(id,atCursor=false){return invoke('open_tools',{id,atCursor})}
 async function detach(id=lay().tool,atCursor=false){
  if(child||opening.has(id)||open.has(id)||opening.has(6)||open.has(6))return;
  if(toolSurface.mainOnly(id))return toast('이 연결은 메인 창에서만 열 수 있어요. 도구 전체 화면을 이용하세요.');
  if(id===6&&(open.size||opening.size))return toast('먼저 분리된 탭을 도킹하세요.');
  if(innerBusy(id))return toast('분리된 내부 탭을 먼저 도킹하세요.');
  if(busy(id))return toast('쿼리 실행이 끝나면 DB를 분리할 수 있어요.');
  closeModal();opening.add(id);save();
  try{
   await raise(id,atCursor);
   setTimeout(()=>{if(opening.delete(id))toast('도구 창 응답이 지연되고 있어요.')},12000)
  }catch(e){opening.delete(id);fail(e)}
 }
 function dock(side='original',before=null){
  if(inner)return innerTabs.dock(side);
  if(innerPorts.size)return toast('분리된 내부 탭을 먼저 도킹하세요.');
  if(!child||closing)return;
  closeModal();
  if(busy(slot))return toast('쿼리 실행이 끝나면 다시 도킹하세요.');
  if(!ready)return disposeToolWindow(win);
  save();closing=true;
  post(-1,'dock',{side,before,packet:snapshot(slot)});
  setTimeout(()=>{closing=false},3000)
 }
 function returned(id){
  const m=returning.get(id);
  returning.delete(id);opening.delete(id);open.delete(id);
  clearDockPreview();
  if(m){
   if(id===6&&sides.includes(m.side)){
    lay().vertical=['top','bottom'].includes(m.side);lay().reverse=['top','left'].includes(m.side);lay().docks={}
   }else if(id!==6)placeTab(id,m.side,m.before);
   take(m.packet);ui.expanded=false;
   if(m.packet.sid===state.current&&!ui.botPage&&!remoteUI.current()&&!projectHome())toolTray.select(lay().tool)
  }
  // A docked SQL comes back in front, as it was in its own window.
  if(m?.packet.active===4&&m.packet.sid===state.current&&!ui.botPage&&pgPanel.opened())centre.sql();else render();
  if(m)restore(m.packet)
 }
 function receive({data:m}){
  if(m.to!==slot)return;
  if(m.type==='sql')return receiveSQL(m);
  if(m.type==='inner')return innerTabs.receive(m);
  if(inner)return;
  if(child){
   if(m.type==='init'&&!ready){
    Object.assign(state,identify(m.context));chatMemory.acceptPage(cur(),m.page);take(m.packet);ready=true;
    previous=JSON.stringify(state);render();restore(m.packet);post(-1,'ready')
   }else if(m.type==='follow'){
    save();rememberProject();pgPanel.remember();
    const terminals=state.terminals,views=state.projectViews,active=lay().tool,p=toolProject();
    Object.assign(state,identify(m.context),{terminals,projectViews:views});
    chatMemory.acceptPage(cur(),m.page);
    lay().tool=active;
    if(slot===4||slot===6)pgPanel.receive(m.sqlFrame);
    if(toolProject()!==p)Object.assign(ui,m.view,{dbClosed:false});
    Object.assign(ui,{detail:null,mark:false,strokes:[],redo:[],previousTool:null});
    closeModal();render()
   }else if(m.type==='taskPage'&&(slot===0||slot===6)){
    chatMemory.acceptPage(cur(),m.page);
    if(lay().tool===0)render()
   }else if(m.type==='gitState'&&m.uid===cur().uid&&(slot===1||slot===6)){
    gitView.receive(m.view)
   }else if(m.type==='fileState'&&m.uid===cur().uid&&(slot===5||slot===6)){
    const s=cur();
    localRoots=m.root?[m.root]:[];
    fileTrees.set(treeKey(s),m.tree);sessionModes.set(s.uid,m.mode);
    pickedFiles.clear();if(m.files.length)pickedFiles.set(s.uid,{files:m.files});
    const pane=$('.work[data-active="5"] .workBody');
    if(pane){
     const y=pane.scrollTop,focus=pane.contains(document.activeElement)&&document.activeElement.dataset.go;
     pane.innerHTML=projectFiles(s);pane.scrollTop=y;
     if(focus)$$('[data-go]',pane).find(b=>b.dataset.go===focus)?.focus({preventScroll:true})
    }
   }else if(m.type==='requestDock')dock(m.side,m.before);
   else if(m.type==='ack')disposeToolWindow(win).catch(fail);
   else if(m.type==='select'){
    if(m.file!=null)ui.file=m.file;
    if(m.purpose!=null){lay().mode=m.purpose;ui.showHistory=false;ui.detail=null}
    if(m.mark){if(toolSurface.live())ui.webExample=cur().uid;ui.mark=true;ui.pen='pen'}
    tool(m.tool)
   }else if(m.type==='childAction')perform(m.action);
   else if(m.type==='decision'){
    const idx=state.approvals.findIndex(r=>r.uid===m.id);
    if(idx>=0)perform(m.action+':'+idx)
   }
   return
  }
  const id=m.from;
  if(m.type==='gitAction'){
   if(id===owner(1)&&m.uid===cur().uid&&!remoteUI.current())gitView.fromTool(m);
   return
  }
  if(m.type==='fileAction'){
   const s=cur();
   if(id!==owner(5)||m.uid!==s.uid||remoteUI.current()||!localRoot(s))return;
   // Reject stale items and mode changes, including a delayed click after a session switch.
   const tree=document.createElement('template');
   tree.innerHTML=fileTree(s);
   // In the main tree, the path-only action now lives in the file menu.
   // A child still sends it directly. Require that exact visible file.
   const preview=m.action?.startsWith('localMention:')?m.action.replace('localMention:','localPreview:'):null;
   if([...tree.content.querySelectorAll('button')].some(b=>b.dataset.go===m.action||preview&&b.dataset.go===preview))perform(m.action);
   return
  }
  if(m.type==='hello'){
   if(!opening.has(id)||busy(id)){post(id,'requestDock');opening.delete(id);return}
   save();post(id,'init',{...toolContext(id),packet:snapshot(id)})
  }else if(m.type==='ready'){
   opening.delete(id);open.add(id);ui.expanded=false;sentFiles=null;sentGit=null;
   if(id===0||id===6)ui.detail=null;
   if(id===2||id===6){ui.previousTool=null;ui.mark=false}
   render()
  }else if(m.type==='dock'){
   returning.set(id,m);post(id,'ack')
  }else if(m.type==='preview'||m.type==='drop'){
   const t=m.point&&dropTarget(...m.point,true);
   if(m.type==='preview')showDrop(t,id);
   else if(t)post(id,'requestDock',{side:t.side,before:t.before})
  }else if(m.type==='mainAction')perform(m.action);
  else if(m.type==='attach')attach(m.ref)
 }
 function redirect(i,purpose){
  if(child){
   if(slot===6||slot===i)return false;
   post(-1,'mainAction',{action:'tool:'+i});invoke('focus_workspace').catch(fail);return true
  }
  const id=owner(i);if(id==null)return false;
  post(id,'select',{tool:i,purpose,file:i===5?ui.file:null,mark:i===2&&ui.mark});
  raise(id).catch(fail);return true
 }
 function menu(){
  const active=lay().tool;
  const anchor=$('[data-go="dockMenu"]')||$('.work[data-active="'+active+'"] [data-go="toolMore"]')||$('.work [data-go="toolMore"]');
  if(!anchor)return;
  const items=child?[{go:'dock',icon:'PanelRight',label:'원래 위치'}]:[
   ...(!toolSurface.mainOnly(active)?[{go:'detach',icon:'ExternalLink',label:'이 탭만 새 창으로'}]:[]),
   {go:'expandTool',icon:ui.expanded?'Minimize2':'Maximize2',label:ui.expanded?'작업 공간으로 돌아가기':'전체 화면으로 보기'}];
  items.push(...sides.map((s,i)=>({go:'dock:'+s,label:sideNames[s]+' 도킹',icon:'PanelsTopLeft',divider:!i})));
  if(!child)items.push({go:'combine',icon:'LayoutGrid',label:'도킹된 탭 한곳에 모으기',divider:true},
   open.size?{go:'windowList',icon:'ExternalLink',label:'분리된 창 관리'}:
    {go:'detachAll',icon:'ExternalLink',label:'전체 도구를 한 창으로 분리',description:toolSurface.live()?'연결 설정은 메인 창에서 관리합니다.':''});
  skiffMenus.list(anchor,items,{choice:true,name:toolNames[active]+' 배치',width:262,end:true})
 }
 let firstZoomAt=0,zooming=false,fullscreen=false;
 const zoomTitle=()=>fullscreen?'전체 화면 종료':maximized?'이전 크기로':'최대화';
 async function refreshZoom(){
  const value=await win.isMaximized();
  const full=mac&&await win.isFullscreen();
  if(zooming||value===maximized&&full===fullscreen)return;
  fullscreen=full;
  maximized=value;
  for(const b of $$('[data-go="winMax"]')){
   b.innerHTML=ic(maximized||fullscreen?'Copy':'Square',15);b.title=zoomTitle();b.setAttribute('aria-label',b.title)
  }
 }
 async function toggleZoom(){
  if(!mac)return win.toggleMaximize();
  if(zooming)return;
  zooming=true;
  try{
   // On first activation AppKit can change the visible frame by one point
   // while the Dock settles. Zooming to that transient frame breaks restore.
   const left=firstZoomAt-performance.now();
   if(left>0)await new Promise(done=>setTimeout(done,left));
   if(await win.isFullscreen())await win.setFullscreen(false);
   else await win.toggleMaximize()
  }finally{
   // Tauri emits partial sizes during the macOS zoom animation.
   setTimeout(()=>{zooming=false;refreshZoom().catch(fail)},420)
  }
 }
 function route(go){
  const [action,arg]=go.split(':');
  if(inner&&['termDrop','termPlus','dbOpen','dbNew','dbClose','links','addLink','perms'].includes(action))return true;
  if(inner&&action==='termClose'&&leaves(currentTab().root).length===1){dock();return true}
  switch(action){
   case 'tear':innerTabs.tear(+arg,+go.split(':')[2]);break;
   case 'rejoin':innerPorts.get(+arg)?.send('dock');break;
   case 'winMin':win.minimize().catch(fail);break;
   case 'winMax':toggleZoom().catch(fail);break;
   case 'winClose':win.close().catch(fail);break;
   case 'detach':detach();break;
   case 'detachAll':detach(6);break;
   case 'windowList':modal('windowList','분리된 창',each([...open],id=>'<div class="row">'+btn('raise:'+id,ic('ExternalLink',14)+(toolNames[id]||'도구 전체'),'grow softBtn')+btn('returnTab:'+id,'다시 도킹','softBtn')+'</div>'));break;
   case 'raise':closeModal();raise(+arg).catch(fail);break;
   case 'returnTab':closeModal();post(+arg,'requestDock');break;
   case 'dock':if(child)dock(arg);else{placeTab(lay().tool,arg);update()}break;
   case 'combine':lay().docks={};ui.expanded=false;update();break;
   case 'dockMenu':menu();break;
   default:{
    if(!child&&['allow','deny'].includes(action)){
     const r=state.approvals[+arg],id=owner(r?.sql?4:r?.termId?3:-1);
     if(id!=null&&(r?.sql||r?.termId)){post(id,'decision',{action,id:r.uid});raise(id).catch(fail);break}
    }
    if(child&&['direct','jump','session','parent','worker','new','bots','projects','search','commands','settings','inbox','nextAttention','mode','refWorker'].includes(action)){
     post(-1,'mainAction',{action:go});invoke('focus_workspace').catch(fail);break
    }
    if(child&&['expandTool','collapse'].includes(action)){dock();break}
    if(action==='collapse'&&$('.multiDock')&&arg){
     const next=tabs().find(n=>sideOf(n)!==arg);
     if(next!=null){
      const move=tabs().filter(n=>sideOf(n)===arg);
      for(const n of move)placeTab(n,sideOf(next));
      lay().tool=next;toolTray.select(next);update();break
     }
    }
    const dest={devLog:3,detail:0,mark:2}[action];
    if(!child&&dest!=null&&owner(dest)!=null){
     const id=owner(dest);post(id,'childAction',{action:go});raise(id).catch(fail);break
    }
    return false
   }
  }
  return true
 }
 async function start(){
  if(mac)firstZoomAt=performance.now()+450;
  document.body.classList.add('native');
  if(mac)document.body.classList.add('mac');
  document.body.insertAdjacentHTML('afterbegin','<header id="nativeStrip" class="row" data-tauri-drag-region hidden></header>');
  if(child)document.body.classList.add('childWindow');
  instance=await invoke('instance_id');
  sqlPort(slot).onmessage=receive;
  bus=new BroadcastChannel('skiff-native-v3-'+instance);
  bus.onmessage=receive;
  setupDockDrag({child,detach,preview:point=>post(-1,'preview',{point}),drop:point=>post(-1,'drop',{point})});
  document.addEventListener('click',e=>{
   const panel=e.target.closest('.work');
   if(panel?.hasAttribute('data-active')&&e.target.closest('.toolHead button')&&!e.target.closest('[data-tab]')){
    lay().tool=+panel.dataset.active;
    if($('.multiDock')&&e.target.closest('.expandTool'))render()
   }
  },true);
  document.addEventListener('keydown',e=>{
   const cmd=mac?e.metaKey:e.ctrlKey;
   if((open.size||child||opening.size||innerPorts.size)&&(e.key==='F5'||(cmd&&e.code==='KeyR')))e.preventDefault();
   if(cmd&&e.shiftKey&&e.code==='KeyD'&&!dialog.open){
    e.preventDefault();
    if(!e.repeat){
     if(child)dock();
     else if(!projectHome()&&!remoteUI.current()&&$('.work'))detach(Number(document.activeElement.closest('.work')?.dataset.active??lay().tool))
    }
   }
  },true);
  try{
   await win.onCloseRequested(async e=>{
    if(child){e.preventDefault();dock();return}
    try{rememberProject(true)}catch(err){console.warn('remember project on close',String(err))}
    // Tauri awaits this callback before destroying the main WebView.
    // Only flush local IPC. An unavailable daemon must not trap the window.
    const flush=async()=>{
     await save();
     await Promise.all([hostStore.flush(),remoteUI.flushPending()])
    };
    try{await Promise.race([flush(),new Promise(resolve=>setTimeout(resolve,1500))])}
    catch(err){console.warn('workspace close',String(err))}
   });
   await api.event.listen('tools-destroyed',e=>{
    const id=+e.payload.slice(6);
    sqlPorts.get(id)?.close();sqlPorts.delete(id);
    if(id>=100000)innerTabs.restore(id);else if(!child)returned(id)
   });
   await win.onResized(()=>{if(!zooming)refreshZoom().catch(fail)});
   if(inner)innerTabs.start();else if(child)post(-1,'hello');else render(true);
   await refreshZoom()
  }catch(err){if(!child)render(true);fail(err)}
 }
 return {enabled:true,child,inner,dbCall,syncSql,get ready(){return ready},get out(){return open.size>0},get allOut(){return !tabs().length},get filesOut(){return !child&&owner(5)!=null},syncFiles,
  get gitOut(){return !child&&owner(1)!=null},get sqlOut(){return !child&&owner(4)!=null},syncGit,gitAction(data){post(-1,'gitAction',data)},
  fileAction(action){post(-1,'fileAction',{action,uid:cur().uid})},start,controls,recall,route,redirect,tabs,sync,syncTaskPage,paint:paintDesktop,
  attach(ref){post(-1,'attach',{ref});invoke('focus_workspace').catch(fail)}}
})();
