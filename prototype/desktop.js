'use strict';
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
 const post=(to,type,data={})=>bus.postMessage({from:slot,to,type,...data});
 const busy=id=>(id===4||id===6)&&[...databases.values()].some(db=>db.worker);
 const keys=[['detail'],['repo','commit','reviewFile','showHistory'],['width','ink','pen','mark','strokes','redo'],['server'],['db','table','dbClosed'],['file']];
 function snapshot(id){
  const active=id===6?lay().tool:id;
  const panel=$('[data-active="'+active+'"]');
  const editor=panel&&$('#sqlText, .terminalInput input:focus',panel);
  const view=Object.fromEntries((id===6?keys.flat():keys[id]).map(k=>[k,ui[k]]));
  const packet={sid:state.current,active,view,y:panel?$('.workBody',panel).scrollTop:0,
   selection:editor&&[editor.selectionStart,editor.selectionEnd]};
  if(id===3||id===6)Object.assign(packet,{buffers:termBuffers,terminal:state.terminals});
  if(id===4||id===6)Object.assign(packet,{views:dbViews,dbs:new Map([...databases].map(([id,{bytes,schema}])=>[id,{bytes,schema}]))});
  return packet
 }
 function take(p){
  const copy=(dest,src)=>{dest.clear();for(const [k,v] of src)dest.set(k,v)};
  if(p.buffers){copy(termBuffers,p.buffers);state.terminals=p.terminal}
  if(p.views){copy(dbViews,p.views);copy(databases,p.dbs)}
  if(state.current===p.sid)Object.assign(ui,p.view);
  lay().tool=p.active;lay().closed=false
 }
 function restore(p){
  const panel=$('[data-active="'+p.active+'"]');if(!panel)return;
  $('.workBody',panel).scrollTop=p.y;
  if(p.selection){
   const el=$('#sqlText, .terminalInput input',panel);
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
  const changed=state.sessions.some((s,i)=>s.status!==remote.sessions[i]?.status||
   s.messages.length!==remote.sessions[i]?.messages.length||s.name!==remote.sessions[i]?.name);
  state.sessions=remote.sessions;
  if(changed&&lay().tool===0&&!ui.modal)render()
 }
 function controls(){
  return '<div class="winButtons row">'+ib('winMin','Minus','최소화')+
    ib('winMax',maximized?'Copy':'Square',maximized?'이전 크기로':'최대화')+
    ib('winClose','X',child?'원래 창에 도킹':'닫기')+'</div>'
 }
 function recall(){
  return btn('windowList',ic('ExternalLink',14)+open.size,'softBtn','분리된 창 관리')
 }
 function paintDesktop(){
  dockSizes();
  const bar=$('#nativeStrip');
  bar.hidden=!child&&!ui.expanded;
  if(!bar.hidden)bar.innerHTML='<b>Skiff</b><span class="cut">'+esc(projects[cur().p])+'　/　'+esc(toolNames[lay().tool])+'</span>'+
    (child?btn('dock',ic('PanelRight',15)+'도킹','softBtn end')+ib('dockMenu','ChevronDown','도킹 위치 선택'):'<span class="end"></span>')+controls();
  document.title='Skiff · '+(child?toolNames[lay().tool]:projects[cur().p]);
  if(!child&&session!==state.current){
   session=state.current;
   for(const id of open)post(id,'follow',{context:state,view:Object.fromEntries(viewKeys.map(k=>[k,ui[k]]))})
  }
 }
 function fail(err){console.error(err);toast('창을 제어할 수 없어요. 다시 시도하세요.')}
 function raise(id,atCursor=false){return invoke('open_tools',{id,atCursor})}
 async function detach(id=lay().tool,atCursor=false){
  if(child||opening.has(id)||open.has(id)||opening.has(6)||open.has(6))return;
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
  if(!ready)return win.destroy();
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
   take(m.packet);ui.expanded=false
  }
  render();if(m)restore(m.packet)
 }
 function receive({data:m}){
  if(m.to!==slot)return;
  if(m.type==='inner')return innerTabs.receive(m);
  if(inner)return;
  if(child){
   if(m.type==='init'&&!ready){
    Object.assign(state,m.context);take(m.packet);ready=true;
    previous=JSON.stringify(state);render();restore(m.packet);post(-1,'ready')
   }else if(m.type==='follow'){
    save();rememberProject();
    const terminals=state.terminals,views=state.projectViews,active=lay().tool,p=cur().p;
    Object.assign(state,m.context,{terminals,projectViews:views});
    lay().tool=active;
    if(cur().p!==p)Object.assign(ui,m.view,{dbClosed:false});
    Object.assign(ui,{detail:null,mark:false,strokes:[],redo:[],previousTool:null});
    closeModal();render()
   }else if(m.type==='requestDock')dock(m.side,m.before);
   else if(m.type==='ack')win.destroy().catch(fail);
   else if(m.type==='select'){
    if(m.file!=null)ui.file=m.file;
    if(m.purpose!=null){lay().mode=m.purpose;ui.showHistory=false;ui.detail=null}
    if(m.mark){ui.mark=true;ui.pen='pen'}
    tool(m.tool)
   }else if(m.type==='childAction')perform(m.action);
   else if(m.type==='decision'){
    const idx=state.approvals.findIndex(r=>r.uid===m.id);
    if(idx>=0)perform(m.action+':'+idx)
   }
   return
  }
  const id=m.from;
  if(m.type==='hello'){
   if(!opening.has(id)||busy(id)){post(id,'requestDock');opening.delete(id);return}
   save();post(id,'init',{context:state,packet:snapshot(id)})
  }else if(m.type==='ready'){
   opening.delete(id);open.add(id);ui.expanded=false;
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
  modal('dockMenu',toolNames[active]+' 배치',
   (child?menuItem('dock','PanelRight','원래 위치'):menuItem('detach','ExternalLink','이 탭만 새 창으로'))+
   each(sides,s=>menuItem('dock:'+s,'PanelsTopLeft',sideNames[s]+' 도킹'))+
   (child?'':menuItem('combine','LayoutGrid','도킹된 탭 한곳에 모으기')+
    (open.size?menuItem('windowList','ExternalLink','분리된 창 관리'):menuItem('detachAll','ExternalLink','전체 도구를 한 창으로 분리'))))
 }
 function route(go){
  const [action,arg]=go.split(':');
  if(inner&&['termDrop','termPlus','dbOpen','dbNew','dbClose','links','addLink','perms'].includes(action))return true;
  if(inner&&action==='termClose'&&leaves(currentTab().root).length===1){dock();return true}
  switch(action){
   case 'tear':innerTabs.tear(+arg,+go.split(':')[2]);break;
   case 'rejoin':innerPorts.get(+arg)?.send('dock');break;
   case 'winMin':win.minimize().catch(fail);break;
   case 'winMax':win.toggleMaximize().catch(fail);break;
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
    if(child&&['direct','jump','session','parent','worker','new','bots','projects','search','commands','settings','mode','refWorker'].includes(action)){
     post(-1,'mainAction',{action:go});invoke('focus_workspace').catch(fail);break
    }
    if(child&&['expandTool','collapse'].includes(action)){dock();break}
    if(action==='collapse'&&$('.multiDock')&&arg){
     const next=tabs().find(n=>sideOf(n)!==arg);
     if(next!=null){
      const move=tabs().filter(n=>sideOf(n)===arg);
      for(const n of move)placeTab(n,sideOf(next));
      lay().tool=next;update();break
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
  document.body.classList.add('native');
  if(mac)document.body.classList.add('mac');
  document.body.insertAdjacentHTML('afterbegin','<header id="nativeStrip" class="row" data-tauri-drag-region hidden></header>');
  if(child)document.body.classList.add('childWindow');
  bus=new BroadcastChannel('skiff-native-v3-'+await invoke('instance_id'));
  bus.onmessage=receive;
  setupDockDrag({child,detach,preview:point=>post(-1,'preview',{point}),drop:point=>post(-1,'drop',{point})});
  document.addEventListener('click',e=>{
   const panel=e.target.closest('.work');
   if(panel&&e.target.closest('.toolHead button')&&!e.target.closest('[data-tab]')){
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
     else if($('.work'))detach(Number(document.activeElement.closest('.work')?.dataset.active??lay().tool))
    }
   }
  },true);
  const refresh=async()=>{
   maximized=await win.isMaximized();
   for(const b of $$('[data-go="winMax"]')){
    b.innerHTML=ic(maximized?'Copy':'Square',15);b.title=maximized?'이전 크기로':'최대화';b.setAttribute('aria-label',b.title)
   }
  };
  try{
   await win.onCloseRequested(e=>{
    if(child){e.preventDefault();dock()}else{rememberProject();save()}
   });
   await api.event.listen('tools-destroyed',e=>{
    const id=+e.payload.slice(6);
    if(id>=100000)innerTabs.restore(id);else if(!child)returned(id)
   });
   await win.onResized(()=>refresh().catch(fail));
   if(inner)innerTabs.start();else if(child)post(-1,'hello');else render(true);
   await refresh()
  }catch(err){if(!child)render(true);fail(err)}
 }
 return {enabled:true,child,inner,get ready(){return ready},get out(){return open.size>0},get allOut(){return !tabs().length},start,controls,recall,route,redirect,tabs,sync,paint:paintDesktop,
  attach(ref){post(-1,'attach',{ref});invoke('focus_workspace').catch(fail)}}
})();
