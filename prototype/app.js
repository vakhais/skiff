'use strict';
let toastTimer,saveTimer;
dialog.addEventListener('close',()=>{retryReadyQueues();remoteUI.resume();asks.closed()});
function toast(msg){
 const notice=$('#notice'),title=dialog.open&&$('.dialogTitle,.palHead',dialog);
 clearTimeout(toastTimer);
 notice.classList.remove('visible');$('.dialogNote',dialog)?.remove();
 if(title){
  const note=document.createElement('div');
  note.setAttribute('role','status');note.className='dialogNote';
  title.append(note);note.textContent=msg;
  toastTimer=setTimeout(()=>note.remove(),4200);
  return
 }
 notice.textContent=msg;notice.classList.add('visible');
 toastTimer=setTimeout(()=>notice.classList.remove('visible'),3200)
}
const clamp=(n,a,b)=>Math.min(Math.max(n,a),b);
function readableAccent(hex,surface,fallback){
 if(!hex)return fallback;
 function luminance(value){
  return value.match(/[0-9a-f]{2}/gi).reduce((n,p,i)=>{
   const v=parseInt(p,16)/255;
   return n+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
  },.05)
 }
 const mix=surface.match(/../g).map((c,i)=>Math.round(parseInt(c,16)*.83+parseInt(hex.slice(1+2*i,3+2*i),16)*.17).toString(16).padStart(2,'0')).join('');
 const ratio=luminance(hex)/luminance(mix);
 return Math.max(ratio,1/ratio)>=4.5?hex:fallback
}
let paintedTheme;
function paint(){
 const key=JSON.stringify([state.theme,state.appearance]);
 if(paintedTheme===key&&!$('#accentHelp'))return sizeLayout();
 paintedTheme=key;
 const t=state.theme,css=document.documentElement.style,theme=themes[t.id]||themes[neutralId],colors=theme[2].split(' ');
 const dark=theme[1]==='dark';
 css.colorScheme=theme[1];
 variables.forEach((v,i)=>css.setProperty('--'+v,'#'+colors[i]));
 const tone=readableAccent(t.accent,colors[1],'#'+colors[6]);
 css.setProperty('--tone',tone);
 const palette=accents[t.id-slateId];
 const surf=surfacePalettes[t.id];
 document.body.classList.toggle('graphite',!!palette);
 document.body.classList.toggle('light',!dark);
 document.body.classList.toggle('tiled',state.appearance==='Tiled');
 css.setProperty('--selection',palette&&!t.accent?'#'+palette[3]:'color-mix(in srgb,var(--tone) 15%,var(--surface))');
 css.setProperty('--accent-strong',palette&&!t.accent?'#'+palette[2]:tone);
 const derived={
  rail:dark?'color-mix(in srgb,var(--code) 82%,#000)':'color-mix(in srgb,var(--bar) 94%,var(--fg))',
  insp:'var(--surface)',
  user:dark?'color-mix(in srgb,var(--tone) 11%,var(--surface))':'color-mix(in srgb,var(--tone) 8%,var(--surface))',
  comp:dark?'color-mix(in srgb,var(--base) 80%,var(--fg) 4%)':'var(--base)',
  compHead:'color-mix(in srgb,var(--surface) 88%,var(--code))',
  hover:dark?'color-mix(in srgb,var(--fg) 5.5%,transparent)':'color-mix(in srgb,var(--fg) 5%,transparent)',
  elev:dark?'color-mix(in srgb,var(--fg) 4.5%,transparent)':'color-mix(in srgb,var(--fg) 3.8%,transparent)',
  border:'color-mix(in srgb,var(--fg) 11%,var(--surface))',
  borderSub:'color-mix(in srgb,var(--fg) 6.5%,var(--surface))',
  borderStrong:'color-mix(in srgb,var(--fg) 19%,var(--surface))',
  fg2:'color-mix(in srgb,var(--fg) 76%,var(--base))',
  fg3:'var(--dim)',
  fg4:'color-mix(in srgb,var(--dim) 56%,var(--base))',
  sendBg:dark?'color-mix(in srgb,var(--fg) 92%,var(--tone))':'var(--fg)',
  sendFg:'var(--base)',
  sendHover:dark?'#ffffff':'color-mix(in srgb,var(--fg) 84%,var(--tone))',
  topLight:dark?'rgba(255,255,255,0.055)':'rgba(255,255,255,0.9)',
  shadowComp:dark?'0 12px 32px rgba(0,0,0,0.42)':'0 8px 24px rgba(18,25,42,0.09), 0 1px 3px rgba(18,25,42,0.06)',
  synKw:'var(--accent-strong)',
  synVar:'var(--warn)',
  synStr:'var(--ok)',
  synOp:'var(--dim)',
  synFn:'var(--fg)',
  synDel:'var(--err)'
 };
 const tokens=surf?{...derived,...surf}:derived;
 css.setProperty('--rail-bg',tokens.rail);
 css.setProperty('--insp-bg',tokens.insp);
 css.setProperty('--user-bg',tokens.user);
 css.setProperty('--comp-bg',tokens.comp);
 css.setProperty('--comp-head',tokens.compHead);
 css.setProperty('--bg-hover',tokens.hover);
 css.setProperty('--bg-elev',tokens.elev);
 css.setProperty('--border',tokens.border);
 css.setProperty('--border-sub',tokens.borderSub);
 css.setProperty('--border-strong',tokens.borderStrong);
 css.setProperty('--fg2',tokens.fg2);
 css.setProperty('--fg3',tokens.fg3);
 css.setProperty('--fg4',tokens.fg4);
 css.setProperty('--send-bg',tokens.sendBg);
 css.setProperty('--send-fg',tokens.sendFg);
 css.setProperty('--send-hover',tokens.sendHover);
 css.setProperty('--top-light',tokens.topLight);
 css.setProperty('--shadow-comp',tokens.shadowComp);
 css.setProperty('--syn-kw',tokens.synKw);
 css.setProperty('--syn-var',tokens.synVar);
 css.setProperty('--syn-str',tokens.synStr);
 css.setProperty('--syn-op',tokens.synOp);
 css.setProperty('--syn-fn',tokens.synFn);
 css.setProperty('--syn-del',tokens.synDel);
 if($('#accentHelp'))$('#accentHelp').textContent=t.accent&&tone!==t.accent?'대비가 낮아 기본 강조색을 적용했어요.':'';
 css.setProperty('--radius',t.radius+'px');css.setProperty('--size',t.size+'px');
 css.setProperty('--density',({'좁게':-3,'보통':0,'여유롭게':4}[t.density])+'px');
 css.setProperty('--alpha',t.opacity+'%');css.setProperty('--blur',t.blur?'blur(14px)':'none');
 css.setProperty('--font',t.font==='기본'?'"Pretendard Variable",Pretendard':t.font);
 document.body.classList.toggle('bg',t.bg);
 document.body.classList.toggle('aurora',t.id===auroraId);
 document.body.classList.toggle('scenery',t.scenery);
 liveTerm.recolor();
 sizeLayout()
}
function sizeLayout(){
 const l=lay(),css=document.documentElement.style;
 const space=l.space??3;
 if(document.body.dataset.purpose!==String(l.mode))document.body.dataset.purpose=l.mode;
 if(document.body.dataset.space!==String(space))document.body.dataset.space=space;
 const width=['22.92vw','25vw','28.125vw'][space]||'22.64vw';
 const max=[480,540,620][space]||460;
 const desired={5:'clamp(246px,18vw,310px)'}[l.mode];
 const auto=l.vertical?'min(210px,45%)':desired?'min(48%,'+desired+')':space===3?'clamp(280px,50%,800px)':'min(44%,clamp(320px,'+width+','+max+'px))';
 // A tool stays the same size on either computer.
 css.setProperty('--peer-web','var(--tool)');
 css.setProperty('--tree',l.tree===238&&!l.treeManual?'clamp(224px,20vw,264px)':l.tree+'px');css.setProperty('--tool',l.ratio==null?auto:l.ratio*100+'%');
}
const peerPositions=new Map();
// Writing a scroll position inside ResizeObserver can trigger another layout
// in the same WebKit frame. Align both visible panes once, after measurement.
let peerResize;
const peerObserver=new ResizeObserver(()=>{
 peerResize??=requestAnimationFrame(()=>{
  peerResize=null;
  for(const h of $$('.peerHistory')){
   if(!h.clientHeight||!h.dataset.ready)continue;
   if(!chatFind.reading(h)){
    const pos=peerPositions.get(h.dataset.history);
    h.scrollTop=pos==null?h.scrollHeight:pos
   }
   h.lastSize=[h.clientWidth,h.clientHeight]
  }
 })
});
function syncExpansion(){
 $('.workerTabs .selected')?.scrollIntoView({block:'nearest',inline:'nearest'});
 peerObserver.disconnect();
 for(const history of $$('.peerHistory')){
  if(history.dataset.ready)continue;
  history.dataset.ready='true';
  const key=history.dataset.history;
  history.scrollTop=peerPositions.get(key)??history.scrollHeight;
  history.lastSize=[history.clientWidth,history.clientHeight];
  history.onscroll=()=>{
   if(chatFind.reading(history)||history.clientWidth!==history.lastSize[0]||history.clientHeight!==history.lastSize[1])return;
   peerPositions.set(key,history.scrollHeight-history.clientHeight-history.scrollTop<3?null:history.scrollTop)
  }
 }
 for(const h of document.querySelectorAll('.peerHistory'))peerObserver.observe(h);
 if(desktop.child)ui.expanded=true;
 const button=$('.expandTool');
 if(!button)ui.expanded=false;
 $('#app').classList.toggle('toolFull',ui.expanded);
 toolTray.sync();
 desktop.paint();
 if(!button)return;
 const shortcut=state.keys.expandTool;
 button.title=ui.expanded?'분할 화면으로 복귀 (Esc)':'도구 전체 화면'+(shortcut?' ('+displayKey(shortcut)+')':'');
 button.setAttribute('aria-label',button.title);
 button.innerHTML=ui.expanded?ic('Minimize2',14)+'<span>복원</span><kbd>Esc</kbd>':ic('Maximize2',13)
 for(const other of $$('.expandTool').slice(1)){
  other.innerHTML=ic('Maximize2',13);other.title='도구 전체 화면'
 }
}
// Resize in place so an editor selection or terminal input survives the toggle.
function toggleTool(){
 if(desktop.child)return desktop.route('dock');
 closeModal();closePop();
 if(closeSettings())render();
 if(!$('.work')?.clientWidth)return;
 const current=document.activeElement, panel=$('.workBody');
 if(!ui.expanded){
  rememberHistory();
  ui.beforeFull={tool:lay().tool,y:panel.scrollTop,fromDraft:current.id==='draft'};
 }
 ui.expanded=!ui.expanded;
 syncExpansion();centre.resized();gitView.mount();
 if(!ui.expanded){
  restoreHistory();
  if(ui.beforeFull?.tool===lay().tool)panel.scrollTop=ui.beforeFull.y
  if(ui.beforeFull?.fromDraft&&current.matches('.expandTool'))return $('#draft').focus({preventScroll:true})
 }
 if(!current.closest('.work')&&document.activeElement?.id!=='sqlText')$('.expandTool').focus({preventScroll:true})
}
function selectTreeSession(){
 const list=$('.tree [data-computers="projects"]');
 if(!list)return;
 const row=i=>$('[data-go="session:'+i+'"]',list),next=row(state.current)||row(topId());
 const old=$('[aria-current="true"]',list);
 if(old===next)return;
 if(old){old.classList.remove('selected');old.removeAttribute('aria-current')}
 if(next){next.classList.add('selected');next.setAttribute('aria-current','true')}
}
// Keep the scroll surfaces and the unchanged parts of the local workspace
// mounted. Each conversation always gets its own editor and its own rows.
function switchConversation(prev,panel,frame){
 const last=prev.frame;
 const editor=$('.chat>.composer');
 if(!editor||last.hidden!==frame.hidden||last.side!==frame.side||last.tools!==frame.tools)return;
 const chat=document.createElement('template');
 chat.innerHTML=frame.chat;
 const inner=$('.historyInner',chat.content),composer=$('.composer',chat.content);
 if(!inner||!composer)return;
 $('.workerSwitch')?.remove();
 $('#history').insertAdjacentHTML('beforebegin',frame.workers);
 if(last.tree!==frame.tree||$('.tree [data-computers="projects"]')?.renderedTree||$('.conversationArchive')?.renderedArchive){
  $('.tree').outerHTML=frame.tree
 }
 selectTreeSession();
 $('.appbar').outerHTML=frame.header;
 if(last.strip!==frame.strip)$('.layoutbar').outerHTML=frame.strip;
 if(last.foot!==frame.foot){const foot=$('#app>footer');if(foot)foot.outerHTML=frame.foot;else $('#app').insertAdjacentHTML('beforeend',frame.foot)}
 updateHistory(cur(),inner);
 editor.replaceWith(composer);
 prev.replaceWith(inner);
 // A pending event may still reference a detached row. Do not retain the
 // old workspace strings or row index via its parent between collections.
 delete prev.frame;delete prev.renderedRows;
 switchingHistory(inner);
 panel.replaceChildren();panel.renderedInspector=null;
 panel.historyOwner=inner;inner.frame=frame;
 // The accepted page will render the task alongside the transcript. Never
 // show the previous session's actions or lay out an empty inspector first.
 if(!inner.renderedRows.has('loading')||liveBlocked(cur())||queueOf(cur()).length)refreshInspector();
 else refreshRequests();
 return true
}
// A sibling with the same data-keep stays attached; its owner updates it.
function replaceSiblings(parent,old,next,end){
 for(const node of next){
  const i=node.dataset?.keep?old.findIndex(el=>el.dataset?.keep===node.dataset.keep):-1;
  if(i<0)parent.insertBefore(node,old[0]||end);
  else for(const el of old.splice(0,i+1).slice(0,-1))el.remove()
 }
 for(const el of old)el.remove()
}
// Replace everything around one element without detaching it or its ancestors,
// so scrolling, focus and a composition in progress survive a redraw.
function replaceAround(retained,fresh,root){
 while(retained!==root){
  for(const a of [...retained.attributes])if(!fresh.hasAttribute(a.name))retained.removeAttribute(a.name);
  for(const a of fresh.attributes)if(retained.getAttribute(a.name)!==a.value)retained.setAttribute(a.name,a.value);
  const parent=retained.parentNode,source=fresh.parentNode,old=[...parent.childNodes],next=[...source.childNodes];
  const at=old.indexOf(retained),to=next.indexOf(fresh);
  replaceSiblings(parent,old.slice(0,at),next.slice(0,to),retained);
  replaceSiblings(parent,old.slice(at+1),next.slice(to+1),null);
  retained=parent;fresh=source
 }
}
function mountWorkspace(){
 chatMarks.sync();
 const root=$('#app');
 const prev=$('#history>.historyInner[data-session]',root);
 const frame=cur().provider&&!desktop.child&&!desktop.out&&!ui.botPage&&!ui.drawer&&!remoteUI.current()&&
  !ui.expanded&&lay().mode===0&&lay().tool===0&&!centre.tabs()?{}:null;
 const html=workspace(frame);
 const inspector=()=>$('.work[data-active="0"] .liveInspector',root);
 const cacheable=frame?.tools&&html.length<128000;
 if(cacheable&&prev?.frame&&inspector()?.historyOwner===prev&&(!projectEdit||projectEdit.page?.isConnected)){
  if(prev.dataset.session!==cur().uid){
   if(switchConversation(prev,inspector(),frame))return 'switch'
  }else if(Object.keys(frame).every(k=>prev.frame[k]===frame[k])&&$('#draft')?.value===cur().draft){
   updateHistory(cur(),prev);refreshInspector();return 'same'
  }
 }
 const shell=document.createElement('template');
 shell.innerHTML=html;
 // Registration belongs to the centre column. Keep its inputs mounted on a
 // conversation redraw, just as we do for the history and first-message draft.
 const project=projectEdit?.page;
 if(project)$('.chat',shell.content)?.insertAdjacentHTML('beforeend','<section data-keep="project" id="projectPage" class="scroll"></section>');
 const slot=project&&$('#projectPage',shell.content);
 const next=$('#history>.historyInner[data-session]',shell.content);
 const start=$('#newChatText',shell.content),typing=$('#newChatText',root);
 if(prev)delete prev.frame;
 const route=el=>{
  const tags=[];
  for(let n=el.parentElement;n&&n!==root;n=n.parentElement)tags.push(n.tagName);
  return tags.join('/')
 };
 if(next&&prev&&next.dataset.session===prev.dataset.session&&route(next)===route(prev)){
  // Both shells use the same ancestor chain, even for vertical and multi-dock.
  replaceAround(prev.parentElement,next.parentElement,root);
  updateHistory(cur(),prev)
 }else if(slot&&project.isConnected&&!prev&&!next&&route(project)===route(slot)){
  replaceAround(project,slot,root)
 }else if(start&&typing&&route(start)===route(typing)){
  const value=start.value;
  replaceAround(typing,start,root);
  if(typing.value!==value)typing.value=value
 }else{
  root.replaceChildren(shell.content);
  if(next&&prev&&cur().provider&&next.dataset.session!==prev.dataset.session)switchingHistory(next);
  if(next)updateHistory(cur(),next)
 }
 if(slot&&!project.isConnected)$('#projectPage',root)?.replaceWith(project);
 if(frame?.tools)selectTreeSession();
 refreshInspector();
 if(cacheable&&next){
  const inner=prev?.isConnected?prev:next,panel=inspector();
  if(panel){inner.frame=frame;panel.historyOwner=inner}
 }
}
function render(end=false){
 drawWorkspace(end);placeSettings();editors.check()
}
function drawWorkspace(end){
 // Older layouts kept a worker panel here. Only two workers side by side still use it.
 if(!desktop.child&&lay().mode===4&&!comparing())leaveCompare();
 chatMemory.view();
 gitView.remember();
 pgPanel.remember();
 if(ui.botPage)keepBotForms();
 const active=document.activeElement,zone=active.closest('.work,.tree,.chat,.appbar,.botInfo');
 const restore=zone&&active.dataset.go;
 const summary=active.matches('details[data-fold]>summary')?active.parentElement.dataset.fold:null;
 remoteUI.rememberInputs();
 rememberHistory();
 const toolY=new Map($$('.work').map(el=>[el.dataset.active,$('.workBody',el).scrollTop]));
 const scrolled=$$('[data-scroll]').map(el=>[el.dataset.scroll,el.scrollTop]);
 const side=$('.sideBody'),sideY=side&&{bot:!!ui.botPage,y:side.scrollTop};
 const edit=active.matches('#sqlText,.terminalInput input,#draft,#peerDraft,#findText,#botDraft,#newChatText,[data-peer],.botForm textarea,.botForm input[id]')?{
  selector:active.dataset.peer?'[data-peer="'+active.dataset.peer+'"]':active.id?'#'+active.id:'[data-tid="'+active.closest('.termLeaf').dataset.tid+'"] input',
  sid:$('#history')?.dataset.sid,range:[active.selectionStart,active.selectionEnd]
 }:null;
 const restoreAddress=liveBrowser.rememberAddress();
 const restoreFiles=rememberFilePanel();
 const restoreAnswers=asks.remember();
 const retained=mountWorkspace();
 restoreFiles?.();restoreAddress?.();restoreAnswers();
 paint();
 if(retained==='same'){
  // The editor, focus, scroll containers and tabs are still connected.
  restoreHistory(end);save();return
 }
 syncExpansion();
 if(summary)$$('details[data-fold]>summary').find(el=>el.parentElement.dataset.fold===summary)?.focus({preventScroll:true});
 if(restore&&!active.isConnected){
  const scope=$('.'+zone.classList[0]);
  const target=scope&&$$('[data-go]',scope).find(b=>b.dataset.go===restore);
  if(target?.offsetWidth)target.focus({preventScroll:true});
  else $('.appbar .editTitle')?.focus({preventScroll:true})
 }
 $('#history').dataset.sid=remoteUI.current()?.key??(ui.botPage?'bot'+(ui.botView==='chat'?ui.thread:ui.botView):state.current);
 if(retained==='switch'&&$('.sideBody')===side){
  // No dock, editor or tree was remounted outside the conversation. On
  // a cold read, defer the first layout to the arrival of the real rows.
  restoreHistory(end);save();return
 }
 remoteUI.mount();restoreHistory(end);
 gitView.mount();
 if(!projectHome()&&lay().mode===3&&!remoteUI.current()&&!cur().provider)revealFile(reviewId());
 for(const el of $$('.work'))$('.workBody',el).scrollTop=toolY.get(el.dataset.active)||0;
 // A narrow tab strip scrolls; keep the active tab in it.
 for(const t of $$('.work .tools')){
  const b=$('.selected',t),d=b?.getBoundingClientRect(),c=t.getBoundingClientRect();
  if(d&&(d.left<c.left||d.right>c.right))t.scrollLeft+=d.left-c.left-4
 }
 for(const [key,y] of scrolled){const el=$('[data-scroll="'+key+'"]');if(el)el.scrollTop=y}
 if(sideY&&sideY.bot===!!ui.botPage&&$('.sideBody'))$('.sideBody').scrollTop=sideY.y;
 else if(ui.botPage)($('#botList .selected,[data-computers="bots"] .selected')||$('.botSection'))?.scrollIntoView({block:'nearest'});
 if(edit&&edit.sid===$('#history')?.dataset.sid&&!dialog.open){
  const field=$(edit.selector);
  if(field?.offsetWidth&&field!==document.activeElement){field.focus({preventScroll:true});field.setSelectionRange(...edit.range)}
 }
 for(const box of $$('.termOutput'))box.scrollTop=box.scrollHeight;
 pgPanel.restore();
 $('.tabPair.selected')?.scrollIntoView({block:'nearest',inline:'nearest'})
 save()
}
function update(end=false){closeSettings();closeModal();closePop();render(end)}
function focusDraft(){
 if(newChat.active()&&projectHome())return newChat.focus();
 if(projectHome())return $('#history .welcomeActions button')?.focus({preventScroll:true});
 if($("#peerDraft"))return $("#peerDraft").focus();
 if(ui.expanded)toggleTool();
 const wasHidden=!$('#history').clientHeight;
 ui.mobileTool=false;$('.pair').classList.remove('showTools');
 if(wasHidden)restoreHistory();
 $('#draft').focus()
}
const drawings=new Map();
// Keep the last conversation and repository per project, even across reloads.
const viewKeys=['repo','commit','file','table','server','db'];
function rememberProject(closing=false){
 if(closing&&!desktop.child){
  toolTray.capture();
  // The local project underneath a remote chat or a landing page was not selected.
  if(remoteUI.current()||ui.botPage||projectHome())return
 }
 const view={session:state.current};
 for(const key of viewKeys)view[key]=ui[key];
 state.projectViews[toolProject()]=view;
}
function restoreProject(){
 state.projectViews??={};
 const p=cur().p;
 const view={repo:0,commit:p?7:0,file:p?6:0,...state.projectViews[toolProject()]};
 const res=resources();
 if(!res.DB.includes(view.db))view.db=res.DB[0];
 if(!res['서버'].includes(view.server))view.server=res['서버'][0];
 if(!res.tables.includes(view.table))view.table=res.tables[0];
 for(const key of viewKeys)ui[key]=view[key];
}
function chooseProject(p){
 if(!projectHome()&&cur().p===p&&!cur().provider){
  ui.projectCollapsed=!ui.projectCollapsed;
  return render()
 }
 const last=state.projectViews[p]?.session;
 const id=state.sessions[last]?.p===p&&!state.sessions[last].provider?last:state.sessions.findIndex(t=>t.p===p&&!t.provider&&t.parent===null);
 openSession(id)
}
restoreProject();
const backStack=[],forwardStack=[];
function startChat(p,host){
 return exclusive(()=>{
 pullSessions(readShared());
 const pending=state.sessions.findIndex((t,i)=>t.p===p&&t.h===host&&t.parent===null&&!t.provider&&unusedChat(t)&&!children(i).length);
 const id=pending>=0?pending:state.sessions.length;
 if(pending<0)state.sessions.push({...newSession(blankTitle,0,null,p,host,newBranch()),uid:crypto.randomUUID(),awaitingTitle:true});
 openSession(id);focusDraft()
 })
}
function leaveCompare(){
 const l=lay();
 l.mode=0;l.ratio=l.widths?.[0]??null
}
function exitReview(){
 const l=lay();
 centre.off();
 if(l.mode!==3)return;
 (l.widths??={})[3]=l.ratio;
 l.mode=0;l.ratio=l.widths[0]??null;toolTray.mode(0);toolTray.restore(l)
}
function closeSession(){
 if(!canCloseSession())return;
 finishMark();rememberProject();
 setClosedView(cur().uid);
 ui.detail=null;ui.drawer=false;ui.mobileTool=false;ui.expanded=false;
 // Closing a tab behind the settings leaves the settings in front.
 if(ui.settingsPage)return render();
 update();focusDraft()
}
// Start a single local page read on press. Click still decides navigation.
// Merely hovering over a session never fetches any conversation.
document.addEventListener('pointerdown',e=>{
 if(e.button!==0||e.ctrlKey||desktop.child)return;
 const key=e.target.closest?.('.tree [data-go^="session:"]')?.dataset.go;
 if(key)chatMemory.prepare(state.sessions[Number(key.slice(8))])
},true);
function openSession(i,travel=false){
 if(!state.sessions[i]||state.sessions[i].deleted)return toast('삭제된 대화입니다.');
 closeProjectPage(false);
 // Keyboard navigation has no preceding pointerdown. Start the same
 // deduplicated read before closing tools and mounting the new shell.
 chatMemory.prepare(state.sessions[i]);
 const fromHome=projectHome();
 newChat.close();
 if(nativeProjects()){
  setClosedView(null);
  ui.showExample=!state.sessions[i].provider
 }
 remoteUI.leave();
 if(!travel&&i!==state.current){if(!fromHome)backStack.push(state.current);forwardStack.length=0}
 finishMark();
 ui.botPage=false;ui.expanded=false;
 drawings.set(state.current,{strokes:ui.strokes,redo:ui.redo,width:ui.width});
 Object.assign(ui,drawings.get(i)||{strokes:[],redo:[],width:0},{mark:false,dbClosed:false});
 const prev=toolProject();
 rememberProject();
 state.current=i;ui.projectCollapsed=false;
 if(cur().parent!==null)(ui.lastWorker??={})[state.sessions[topId()].uid]=cur().uid;
 if(lay().mode===4)leaveCompare();
 if(cur().localId){
  const project=projectFor(cur());
  if(project){
   (state.lastProjectSession||={})[project.id]=cur().parentUid||cur().uid;
   explorerFolds.delete(explorerModel().forLocal(project.id)?.id)
  }
  refreshFileTree(cur().localId)
 }
 if(prev!==toolProject())restoreProject();
 // Store the arrival together with state.current, even when both chats use
 // the same tools. A later close should not have to repair this cursor.
 (state.projectViews[toolProject()]??={}).session=i;
 exitReview();
 ui.drawer=false;ui.detail=null;ui.mobileTool=false;update()
}
function finishMark(){
 ui.webExample=null;
 if(ui.previousTool){
  Object.assign(lay(),ui.previousTool);ui.previousTool=null
 }
 ui.mark=false
}
function tool(i,automatic=false){
 if(remoteUI.current())return toast('이 공유 대화에서는 해당 컴퓨터의 도구를 열 수 없어요.');
 pgPanel.remember();
 if(desktop.enabled&&desktop.redirect(i))return;
 if(i!==2)finishMark();
 if(lay().mode===3&&i===0&&!desktop.child)return perform('mode:0');
 const partial=!closeSettings()&&!ui.botPage&&!ui.drawer&&$('.work')&&$('.pair')&&!$('.multiDock')&&!$('.chat.duo');
 if(lay().mode===4)leaveCompare();
 ui.botPage=false;
 if(automatic)toolTray.reveal();else toolTray.select(i);
 lay().tool=i;lay().closed=false;ui.mobileTool=true;ui.drawer=false;ui.detail=null;
 if(!partial){update();const panel=$('.workBody');if(panel)panel.scrollTop=0;return}
 closeModal();closePop();
 const focused=document.activeElement.closest('.work');
 const pair=$('.pair');
 pair.classList.add('showTools');
 if(!automatic&&pair.classList.contains('trayClosed')&&$('.work',pair)?.dataset.active===String(i)){
  // Closing the tray only hides its existing editor. Re-open it in place.
  syncExpansion();centre.resized();gitView.mount();
  $('.toolShelf .selected')?.focus({preventScroll:true});
  return
 }
 $('.work').outerHTML=desktop.enabled?dockPanel():toolsPanel();refreshInspector();syncExpansion();gitView.mount();
 pgPanel.restore();
 if(focused)($('.toolShelf .selected')||$('.tools .selected'))?.focus({preventScroll:true});
 for(const box of $$('.termOutput'))box.scrollTop=box.scrollHeight;
 clearTimeout(saveTimer);saveTimer=setTimeout(save,250)
}
function attach(ref){
 if(desktop.child&&ref)return desktop.attach(ref);
 ui.botPage=false;
 if(!ref)return;
 if(cur().provider)return toast(agentLabel(cur())+' 대화에서는 이 참조를 첨부할 수 없어요.');
 exitReview();cur().refs.push(ref);ui.mobileTool=false;ui.expanded=false;update();focusDraft()
}
const getRef=(type,id)=>references().find(r=>r.type===type&&String(r.id)===String(id));
function viewRef(r){
 if(r?.browserImage)return liveBrowser.preview(r);
 if(r?.cite)return cur().refs.includes(r)?pickedRefs.view(cur(),r):toast(cleanCite(r).label);
 const preview=r.strokes?previewPage(r.strokes):r.image?`<img class="imagePreview" src="${r.image}" alt="첨부">`:`<p>${esc(r.text||r.sub)}</p>`;
 modal('preview',esc(r.label),preview+(r.type==='세션'?btn('session:'+r.id,'세션 열기','softBtn'):''))
}
function approveOrRun(kind,target,op,extra={},sid=state.current){
 if(!isLinked(kind,target))return '차단 · 현재 프로젝트에 연결되지 않은 대상이에요.';
 const policy=state.perms[kind][target][op],title=actions[kind][op];
 const table=kind==='DB'&&!sampleTables(target).includes(ui.table)?sampleTables(target)[0]:ui.table;
 if(policy==='Deny')return '차단 · '+target+' '+title+' 권한이 없어요.';
 if(policy==='Ask'){
  state.approvals.unshift({uid:crypto.randomUUID(),...extra,toolScope:toolProject(state.sessions[sid]),revision:profileOf(kind,target).revision,title,kind,target,op,sid,status:'대기',table,desc:target+' · '+title+(kind==='DB'?' · '+tables[table]:'')});
  return '승인 대기 · '+target+' '+title+' 요청을 확인할 대화에 올렸어요.'
 }
 return outcome(kind,target,op,table)
}
function outcome(kind,target,op,table){
 if(op>0)return target+' · '+actions[kind][op]+' 모의 처리 완료';
 if(kind==='DB')return target+' · '+tables[table]+' '+(datasets[table].length-1)+'건 조회';
 if(target==='skiff-dev')return 'skiff-dev · 검색 인덱스 정상, 오류 0건';
 return profileOf('서버',target)?.env==='운영'?target+' · 상태 정상, 오류 0건':target+' · /health 응답 시간 초과 2건'
}
function execute(msg,mode,sid=state.current){
 const s=state.sessions[sid];
 const steering=mode==='Steer'&&s.status==='실행 중';
 if(!steering){
  if(s.status==='실행 중')demoTransition(s,'stopped');
  beginRun(s)
 }
 let summary=[],log=[];
 const requestId=msg.requestId||msg.id||crypto.randomUUID();
 const addAnswer=(text,other={})=>s.messages.push({text,time:now(),model:s.model,runId:s.run.id,requestId,...other});
 s.messages.push({...msg,requestId,me:true,time:now(),runId:s.run.id});
 for(const r of msg.refs){
  if(['DB','서버'].includes(r.type)||r.type==='터미널'&&r.id!=='local'){
   const kind=r.type==='DB'?'DB':'서버';
   const op=kind==='DB'?(/스키마|구조 변경|ddl/i.test(msg.text)?2:/수정|삭제|추가|변경|update|insert|delete/i.test(msg.text)?1:0):/재시작|restart/.test(msg.text)?2:/상태/.test(msg.text)?1:0;
   summary.push(approveOrRun(kind,r.id,op,{runId:s.run.id,sessionId:s.uid,requestId},sid));
  }else if(r.type==='세션'){
   const source=state.sessions[r.id], words=msg.text.split(/\s+/).filter(v=>v.length>=2);
   if(/조회|찾|참고|비교|확인|요약|읽|알려/.test(msg.text)){
    const m=source.messages.filter(x=>!x.me);
    const hit=m.find(x=>words.some(w=>x.text.includes(w)))||m.at(-1);
    if(hit){log.push(r.label+' · 메시지 1건');summary.push('이전 대화에서 확인한 내용 — '+hit.text.slice(0,170))}
    else summary.push('아직 조회할 응답이 없어요.')
   }else summary.push('이전 세션을 연결했어요. 원문은 아직 읽지 않았어요.')
  }else if(r.type==='워커')summary.push(r.label+' · '+state.sessions[r.id].status);
  else if(r.strokes)summary.push('배포 현황 화면과 표시 '+r.strokes.length+'개를 받았어요. 변경 요청을 기록했어요.');
  else summary.push(r.label+' 자료를 요청에 포함했어요.')
 }
 const prefix=mode==='Steer'?'현재 작업에 반영 · ':mode==='Interrupt'?'기존 작업 중단 후 시작 · ':'';
 const reply=prefix+(summary.join('\n')||'“'+msg.text.slice(0,75)+'” 요청을 받았어요. 로컬 데모에서 처리 흐름을 확인할 수 있어요.');
 addAnswer(reply,{log:log.join('\n')});
 if(s.parent!==null){
  state.sessions[s.parent].messages.push({text:tag(sid)+' 결과 공유 · '+reply,time:now(),link:sid,model:s.model,sourceRunId:s.run.id,sourceSessionId:s.uid,requestId});
  toast('‘'+sessionTitle(s.parent)+'’ 대화에 모의 결과를 공유했어요.')
 }
 if(!steering)demoTransition(s,'completed');
}
function send(sid=state.current){
 if(projectHome()&&sid===state.current)return focusDraft();
 const peer=sid!==state.current;
 if(peer&&(lay().mode!==4||!peerIds().includes(sid)))return;
 const s=state.sessions[sid];
 reviewView.attach(s);
 const text=s.draft.trim(),mode=s.sendMode;
 if(!text&&!s.refs.length)return peer?null:focusDraft();
 if(s.provider){
  if(isArchived(s)||chatMemory.offset(s)&&s.messages.length<chatMemory.PAGE)return resumeBeforeSend(s);
  return submitLive(s)
 }
 if(!demoAvailable(s))return;
 const m={text,refs:s.refs,requestId:crypto.randomUUID()};
 const enqueue=mode==='Queue'&&(s.status==='실행 중'||s.queue.length||readShared()?.sessions.find(t=>t.uid===s.uid)?.queue.length);
 if(enqueue&&!changeQueue(s,'append',m))return;
 nameOnFirstSend(s,text,s.refs);
 s.draft='';s.refs=[];s.sendMode='Queue';
 if(enqueue)toast('대기열에 추가했어요. 다음 요청 실행으로 이어갈 수 있어요.');
 else execute(m,mode,sid);
 if(!peer)exitReview();
 update(!peer);
 if(peer)document.querySelector('[data-peer="'+sid+'"]')?.focus({preventScroll:true});
 else focusDraft()
}
const resumingChat=new Set();
async function resumeBeforeSend(s){
 if(resumingChat.has(s.uid))return;
 const main=s.parent==null?s:state.sessions[s.parent];
 const draft=s.draft,refs=turnRefs(s),root=cur();
 const unchanged=()=>cur()===root&&state.sessions.includes(s)&&s.draft===draft&&sameRefs(s.refs,refs)&&
  !projectHome()&&!remoteUI.current()&&(cur()===s||lay().mode===4&&peerIds().includes(state.sessions.indexOf(s)));
 resumingChat.add(s.uid);
 try{
  await chatMemory.ensure(s);
  if(!unchanged())return;
  if(isArchived(main)&&!await archiveChat(main,true))return;
  if(!unchanged())return;
  return await submitLive(s)
 }catch(e){toast(String(e))}finally{resumingChat.delete(s.uid)}
}
const commands=[['search','통합 검색','Search'],['new','새 대화','SquarePen'],['bots','봇','Bot'],['routines','모든 루틴','CalendarClock'],['worker','워커 추가','Plus'],['parent',keyNames.parent,'Infinity'],['layouts','레이아웃 관리','PanelsTopLeft'],['theme','테마 변경','Palette'],['inbox','확인할 대화','Inbox'],['nextAttention',keyNames.nextAttention,'ChevronRight'],['settings:1','단축키 편집','Keyboard'],...toolNames.map((n,i)=>['tool:'+i,n,toolIcons[i]]),...modes.map((n,i)=>['mode:'+i,n,layoutIcons[i]])];
function filterCommands(q){
 const items=commands.filter(([id])=>{
  if(projectHome()&&(/^(worker|parent|tool:|mode:|layouts)/.test(id)||id==='new'&&!canStartChat(cur())&&!newChat.any()))return false;
  if(id==='worker')return !cur().provider&&!ui.botPage&&!remoteUI.current();
  if(id==='parent')return cur().parent!==null&&!ui.botPage&&!remoteUI.current();
  if(remoteUI.current())return !/^(?:tool:|mode:|layouts|new)/.test(id);
  return true
 });
 if(canCloseSession())items.push(['closeSession','대화 닫기','X']);
 if(nativeProjects())items.push(['host','컴퓨터 관리','Monitor'],['localCreate','프로젝트 추가','Folder'],['settings:4','에이전트 설정','Bot']);
 if(toolSurface.repo())items.push(['hostTools:list:all',remoteUI.machine()+' 연결 관리','Cable']);
 if(!projectHome()&&!remoteUI.current()&&$('.work')?.clientWidth)items.push(['expandTool',keyNames.expandTool,ui.expanded?'Minimize2':'Maximize2']);
 const matches=items.filter(a=>a[1].toLowerCase().includes(q.trim().toLowerCase()));
 $('#commands').innerHTML=each(matches,a=>palItem(a[0],ic(a[2],15),a[1],q.trim(),{tail:state.keys[a[0]]?displayKey(state.keys[a[0]]):''}))||'<div class="palNone">일치하는 명령이 없습니다.</div>';
 ui.commandIndex=0;$('#commands button')?.classList.add('selected')
}
function changeKey(k,combo){
 if(combo==='Ctrl+Enter'){
  ui.record='';settings(1);
  $('.settingsPage>h2').insertAdjacentHTML('afterend','<p role="alert" class="red">SQL 실행에 예약된 키예요. 다른 조합을 선택하세요.</p>');return
 }
 const dup=combo&&Object.keys(state.keys).find(key=>state.keys[key]===combo&&key!==k);
 if(dup){
  ui.record='';
  return confirmChoice('단축키 변경',displayKey(combo)+' 단축키를 ‘'+keyNames[dup]+'’에서 해제하고 ‘'+keyNames[k]+'’에 할당할까요?','변경',()=>{
   if(state.keys[dup]===combo)state.keys[dup]='';
   changeKey(k,combo)
  },()=>settings(1))
 }
 state.keys[k]=combo;ui.record='';render();settings(1)
}
window.addEventListener('storage',e=>{
 if(e.key?.startsWith(queuePrefix)){
  const s=state.sessions.find(t=>e.key.startsWith(queueKey(t)));
  if(s){
   s.queue=pendingItems(s);
   if(!ui.botPage&&!desktop.child){
    if(s===cur()&&!remoteUI.current()){
     const wrap=$('#pendingQueue');
     if(wrap)wrap.innerHTML=pendingQueue(queueOf(s));
     if(ui.modal==='queue')queueOf(s).length?modal('queue','대기열',queueItems(queueOf(s))):closeModal()
    }
    const waiting=$('.peerPane[data-worker="'+state.sessions.indexOf(s)+'"] .peerWaiting');
    if(waiting)patchLiveContent(waiting,peerWaiting(s));
    if(s===cur()&&!remoteUI.current()&&$('#delivery'))$('#delivery').textContent=deliveryText(s)
   }
  }
  return
 }
 if(e.key!==storageKey||!e.newValue)return;
 const remote=readShared(),before=JSON.stringify(state.approvals);
 desktop.sync(remote);
 syncRequests(remote);
 const latest=remote?.sessions.find(t=>t.uid===cur().uid);
 if(latest){
  cur().draftCopies=latest.draftCopies;
  refreshDraftCopies()
 }
 if(before!==JSON.stringify(state.approvals)){
  if(ui.modal==='inbox')inbox();
  if(!document.activeElement.matches('input,textarea,select'))render();
  else refreshRequests()
 }
});
function perform(go,locked=false){
 if(projectEdit&&!ui.settingsPage){
  if(go==='showChat'||go==='projects'){
   closeProjectPage(false);render();return focusDraft()
  }
  if(/^(?:mode|bots|routines|closeSession|parent|newChat:leave|peer:back|localMention|peer:fileMention)(:|$)/.test(go)){closeProjectPage(false);render()}
 }
 if(go==='closeSession')return closeSession();
 if(go==='noticeAsk')return notices.ask();
 if(go==='viewMenu')return viewMenu();
 if(go.startsWith('centre:'))return centre.action(go.slice(7));
 if(go==='showChat'||go.startsWith('mode:')){
  const was=centre.off();
  if(was&&go==='showChat'&&!ui.settingsPage&&![3,4].includes(lay().mode)){render();return focusDraft()}
 }
 if(ui.settingsPage){
  if(go==='closeSettings'||go==='showChat'&&(ui.botPage||![3,4].includes(lay().mode))||go==='mode:'+lay().mode)return leaveSettings();
  if(/^(bots|routines|projects)$/.test(go))leaveSettings()
 }
 // The open conversation keeps its tools when its own tab is pressed again.
 if(go==='showChat')return lay().mode===0?undefined:perform('mode:0');
 if(go==='leaveExample'){ui.showExample=false;ui.expanded=false;return render()}
 if((projectHome()||projectEdit)&&/^(slot\d+|worker|parent|tool|term|mark|mode|expandTool|stop|layouts|rename)(:|$)/.test(go))return focusDraft();
 if(go==='filterFiles')return filterFiles($('.localFiles'));
 if(go.startsWith('webComputer:'))return browserComputer.action(go.slice(12));
 if(go.startsWith('inspect:'))return inspectorAction(go.slice(8));
 if(go.startsWith('explorer:'))return explorerAction(go);
 if(go.startsWith('newChat:'))return newChat.action(go.slice(8)).catch(e=>toast(String(e)));
 if(go==='new'&&remoteUI.current()?.bot)return toast('새 봇 대화는 '+remoteUI.current().host+'에서 시작하세요.');
 if(go==='new'&&remoteUI.current()&&!ui.botPage){
  const g=explorerModel().forRoom(remoteUI.current());
  if(g)return newChat.open(g,explorerHost);
  return toast('연결 상태를 확인해 주세요.')
 }
 if(/^(projects|agentNew|botProject|session)(:|$)/.test(go))remoteUI.leave();
 if(go.startsWith("peer:"))return remoteUI.action(go.slice(5));
 if(go.startsWith('syncChoice:'))return hostStore.choose(go.split(':')[1]);
 if(go.startsWith('recoverTurn:')){
  const s=cur();
  if(!s.run?.interrupted||running(s)||go!=='recoverTurn:'+s.run.id)return;
  if(s.draft||s.refs?.length||s.edit)return toast('현재 초안과 참조를 먼저 확인해 주세요.');
  const prompt=s.messages.findLast(m=>m.me&&m.runId===s.run.id)?.text;
  if(!prompt)return;
  s.draft='중단되기 전 결과부터 확인하고 이미 끝난 작업은 반복하지 마세요. 실행 여부가 불확실한 작업은 확인을 요청하세요. 남은 작업만 이어서 진행해 주세요.'+
   (s.run.providerSessionId?'':'\n이전 요청: '+prompt);
  update(true);focusDraft();return
 }
 if(go.startsWith('recover:'))return recovery.action(...go.split(':').slice(1));
 if(go==='page:more')return markMore();
 if(go.startsWith('page:'))return liveBrowser.action(...go.split(':').slice(1));
 if(go==='vcs:more'||go==='review:git:more'){
  const anchor=$('.gitSections[data-go="'+go+'"]');
  if(!anchor)return;
  const items=$$('.gitTab',anchor.parentElement).slice(2);
  return skiffMenus.list(anchor,items.map(b=>({go:b.dataset.go,label:b.firstChild.textContent,note:b.querySelector('small')?.textContent})),
   {name:'Git 보기',choice:true,selected:items.findIndex(b=>b.getAttribute('aria-pressed')==='true')})
 }
 if(go.startsWith('review:'))return reviewView.act(go.slice(7));
 if(go.startsWith('restore:'))return restores.action(...go.split(':').slice(1));
 if(go.startsWith('vcs:'))return gitView.act(...go.split(':').slice(1));
 if(go.startsWith('pg:'))return pgPanel.action(...go.split(':').slice(1));
 if(go.startsWith('hostTools:'))return hostTools.action(...go.split(':').slice(1));
 if(go.startsWith('team:'))return teamAction(...go.split(':').slice(1));
 if(/^(?:ask|effect):/.test(go))return asks.action(...go.split(':'));
 if(desktop.child&&/^local(Dir|Refresh|File|Mention)(:|$)/.test(go))return desktop.fileAction(go);
 if(go.startsWith('cite:'))return pickedRefs.act(go);
 if(go.startsWith('local'))return localAction(...go.split(':'));
 if(go.startsWith('codexModel'))return codexModelAction(...go.split(':'));
 if(go==='agentRescan')return loadProviders('settings');
 if(/^agent(More|Auth|Setup|Login|Usage):/.test(go))return agentAuthAction(...go.split(':'));
 if(remoteUI.current()&&/^(?:term|db|tool:|links|editLink|useLink|addLink|linkToggle|detach|tear:)/.test(go))return toast('공유 대화의 도구는 해당 컴퓨터에서 열어 주세요.');
 if(desktop.route(go))return;
 const [a,v,b]=go.split(':'),i=Number(v),s=cur(),l=lay(),q=queueOf(s);
 if(!['type','choose'].includes(a))closePop();
 if(!locked&&['revise','allow','deny'].includes(a)){
  const id=state.approvals[i]?.uid;
  return exclusive(()=>{
   const remote=readShared();
   syncRequests(remote);
   const index=state.approvals.findIndex(x=>x.uid===id);
   if(index<0||state.approvals[index].status!=='대기'){render();return inbox()}
   perform(a+':'+index,true)
  })
 }
 if(a==='backChat'||a==='nextChat'){
  const back=a==='backChat',stack=back?backStack:forwardStack;
  if(!stack.length)return;
  (back?forwardStack:backStack).push(state.current);
  return openSession(stack.pop(),true)
 }
 if(a==='draftList'){
  const latest=readShared()?.sessions.find(t=>t.uid===s.uid);
  ui.versions=[...new Set([s.draft,latest?.draft,...Object.values(latest?.draftCopies||{})].filter(Boolean))];
  return modal('draftList','초안 비교','<p class="small">사용할 초안을 선택하면 나머지 사본이 삭제됩니다.</p>'+each(ui.versions,(text,j)=>'<textarea readonly aria-label="초안 '+(j+1)+'">'+esc(text)+'</textarea>'+btn('pickDraft:'+j,'초안 '+(j+1)+' 사용','softBtn')))
 }
 if(a==='pickDraft')return exclusive(()=>{
  const latest=readShared()?.sessions.find(t=>t.uid===s.uid);
  if(!latest||[latest.draft,...Object.values(latest.draftCopies||{})].some(v=>v&&!ui.versions.includes(v)))return perform('draftList');
  const base=JSON.parse(previous);
  const old=base.sessions.find(t=>t.uid===s.uid);
  Object.assign(old,{draft:latest.draft,draftCopies:latest.draftCopies});
  previous=JSON.stringify(base);
  s.draft=ui.versions[i];delete s.draftCopies;update();focusDraft()
 });
 if(['links','addLink','editLink','useLink','linkToggle'].includes(a))return linkAction(a,v,i);
 if(a==='termMore')return termMore();
 if(a.startsWith('term')&&a!=='term'&&a!=='termRef')return termAction(a,v,i);
 if(a.startsWith('db')&&a!=='dbRef')return dbAction(a,v,i);
 if(a==='new'&&ui.botPage&&ui.bot>=0&&v===undefined)return botAction('botChat');
 if(a==='settingsBot'&&ui.settingsPage&&profiles[i]){
  if(projectEdit?.busy)return toast('폴더 선택이나 저장이 끝난 뒤 계속하세요.');
  closeProjectPage(false);openThread(homeId(i));return botAction('botEdit')
 }
 if(botActions.includes(a))return botAction(a,i);
 if(a==='projects'&&ui.botPage)return returnFromBots()
 if(['mode','orient','swap','loadLayout','tree','quotes'].includes(a)){finishMark();ui.botPage=false;ui.expanded=false}
 switch(a){
 case 'hideTools':return toolTray.hide();
 case 'expandTool':return toggleTool();
 case 'refreshTools':return toolSurface.invalidate();
 case 'webAddress':return toolSurface.webAddress(v);
 case 'webExample':closeModal();ui.webExample=cur().uid;break;
 case 'webIndex':finishMark();break;
 case 'close':return closeModal();
 case 'botHit':{
  openThread(i);const el=$$('.historyInner article')[+b];if(!el)return;const saved=el.closest('details');if(saved)saved.open=true;el.scrollIntoView({block:'center'});el.classList.add('flash');return
 }
 case 'projects':
  ui.projectCollapsed=false;
  if(innerWidth<=1050)ui.drawer=!ui.drawer;
  else if(l.hidden)ui.drawer=!ui.drawer;
  else { $('.sideBody').scrollTop=0; }
  break;
 case 'space':l.space=i;sizeLayout();save();return layoutModal();
 case 'undoLayout':{
  if(v!=null&&i!==s.p)return;
  const prior=ui.layoutUndo?.[s.p];if(!prior)return;
  state.layouts[s.p]=prior;delete ui.layoutUndo[s.p];ui.detail=null;ui.mobileTool=false;ui.expanded=false;update();$('#notice').classList.remove('visible');$('.layoutChoice')?.focus();return
 }
 case 'resetLayout':{
  (ui.layoutUndo??={})[s.p]=structuredClone(l);state.layouts[s.p]=preset();
  ui.detail=null;ui.mobileTool=false;ui.expanded=false;update();
  toast('기본 배치로 돌아왔어요. ');
  const notice=$('#notice');clearTimeout(toastTimer);
  notice.insertAdjacentHTML('beforeend',btn('undoLayout:'+s.p,'실행 취소','link'));
  notice.querySelector('button').focus();
  toastTimer=setTimeout(()=>{if(!notice.matches(':focus-within'))notice.classList.remove('visible')},8000);
  notice.querySelector('button').onblur=()=>{setTimeout(()=>{if(notice.querySelector('button')&&!notice.matches(':focus-within'))notice.classList.remove('visible')},200)};
  return
 }
 case 'mode':{
  if(i===4)return remoteUI.current()?undefined:openWorkers();
  toolTray.mode(i);
  remoteUI.mode(i);
  const next=preset(i);
  if(i===0&&l.mode!==0)toolTray.restore(next);
  if(i===3)ui.showHistory=false;
  if(desktop.enabled&&desktop.redirect(next.tool,i)){
   l.mode=i;ui.detail=null;update();return
  }
  l.widths??={};
  l.widths[l.mode]=l.ratio;
  if(![1,2,5].includes(l.mode))l.treeHidden=l.hidden;
  Object.assign(l,{mode:i,tool:next.tool,closed:false,hidden:i===5?!!l.focusHidden:next.hidden||!!l.treeHidden,
   ratio:Object.hasOwn(l.widths,i)?l.widths[i]:next.ratio});
  ui.mobileTool=[1,2].includes(i);ui.drawer=false;ui.detail=null;
  update();
  for(const panel of $$('.workBody'))panel.scrollTop=0;
  return
 }
 case 'focusTree':l.focusHidden=l.hidden=!l.hidden;ui.drawer=false;return update();
 case 'diffStyle':l.diffStyle=i;update();return;
 case 'toggleNormal':l.showNormal=!l.showNormal;update();document.querySelector('[data-go="toggleNormal"]')?.focus();return;
 case 'peerEarlier':{
  const t=state.sessions[i];if(!peerIds().includes(i))return;
  const next=(ui.historyLimit?.[t.uid]||12)+12;
  if(chatMemory.offset(t)&&t.messages.length<next)return chatMemory.ensure(t,next).then(()=>{
   if(cur()===s&&lay().mode===4&&peerIds().includes(i))perform('peerEarlier:'+i)
  }).catch(e=>toast(String(e)));
  const selector='[data-history="'+i+'"]';
  (ui.historyLimit??={})[t.uid]=(ui.historyLimit[t.uid]||12)+12;
  update();
  const history=$(selector);peerPositions.set(String(i),0);history.scrollTop=0;
  history.focus({preventScroll:true});return
 }
 case 'compare':return compareWorkers();
 case 'workerMenu':return workerMenu();
 case 'peerSwap':return swapPeer(i);
 case 'peerClose':{
  const other=peerIds().find(id=>id!==i);
  openSession(other);return focusDraft()
 }
 case 'peerSend':return send(i);
 case 'reviewFile':ui.reviewFile=i;tool(1);revealFile(i);
  if(innerWidth<=760){ui.mobileTool=false;$('.pair').classList.remove('showTools');$('.reviewScroll')?.focus();return}
  document.querySelector('[data-go="reviewFile:'+i+'"]')?.focus({preventScroll:true});return;
 case 'gitHistory':ui.showHistory=true;return tool(1);
 case 'layouts':return layoutModal();
 case 'orient':l.vertical=!l.vertical;l.closed=false;break;
 case 'swap':l.reverse=!l.reverse;l.closed=false;break;
 case 'loadLayout':state.layouts[s.p]=structuredClone(state.saved[i].layout);ui.detail=null;break;
 case 'updateLayout':state.saved[i].layout=structuredClone(l);save();return layoutModal();
 case 'forgetLayout':state.saved.splice(i,1);save();return layoutModal();
 case 'collapse':return; // Ignore legacy single-panel close actions.
 case 'tree':if(ui.drawer)ui.drawer=false;else if(innerWidth<=1050)ui.drawer=true;else l.hidden=!l.hidden;break;
 case 'mobile':ui.mobileTool=!ui.mobileTool;l.closed=false;break;
 case 'tool':return tool(i);
 case 'environment':return projectEnvironments.act(v,b,go.split(':')[3]);
 case 'editor':return editors.act(v);
 case 'links':return hostQueue.act(s,'links',i);
 case 'place':return places.open(cur(),document.querySelector('[data-go="place"]'));
 case 'toolList':return toolMenu();
 case 'toolMore':return toolMore();
 case 'devLog':{
  const target=resources()['서버'][0]||'local';
  if(activeLeaf(currentTab()).server!==target)newTerminalTab(target);
  return tool(3)
 }
 case 'term':return tool(3);
 case 'file':ui.file=i;return tool(5);
 case 'project':return chooseProject(i);
 case 'newProjectSession':{
  const last=state.sessions[state.projectViews[i]?.session]||state.sessions.find(t=>t.p===i);
  return startChat(i,i===s.p?s.h:last.h)
 }
 case 'host':if(desktop.enabled&&!desktop.child)return remoteUI.open();
 case 'hostSamples':return modal('host','예시 호스트별 대화',each(hosts,(name,j)=>pane(name,each(state.sessions,(t,id)=>!t.provider&&t.h===j?menuItem('session:'+id,'MessageSquare',t.name,projects[t.p],id===state.current):''),ib('sampleSession:'+j,'Plus','이 예시 호스트에서 새 대화'))));
 case 'sampleSession':return startChat(s.p,i);
 case 'repo':return modal('repo','저장소 선택',each(repos[s.p],(p,j)=>menuItem('pickRepo:'+j,'GitBranch',p,'',j===ui.repo)));
 case 'pickRepo':ui.showHistory=true;ui.repo=i;ui.commit=repoCommits[i+(s.p?3:0)][0];return tool(1);
 case 'commit':{
  ui.commit=i;
  const focused=document.activeElement.closest('.graph');
  $('.gitPanel').outerHTML=gitPanel();
  if(focused)$('.commit.selected').focus({preventScroll:true});
  return
 }
 case 'review':return inbox(i);
 case 'revise':{
  const r=state.approvals[i];
  if(r.status!=='대기')return;
  if(reviewType(r)==='merge')r.evidence=true;
  else if(reviewType(r)==='scope'){
   if(!changeQueue(state.sessions[r.sid],'append',{requestId:r.uid,text:'운영 조회 요청을 반려했어. 개발 서버에서만 로그를 확인해줘.',refs:[]}))return;
   r.status='반려'
  }
  render();return inbox(i,true)
 }
 case 'requestQueue':{
  const r=state.approvals[i];
  openSession(r.sid);
  if(cur().queue.length)modal('queue','대기열 · '+esc(sessionTitle(r.sid)),queueItems(cur().queue));
  return
 }
 case 'commitRef':return attach(getRef('커밋',ui.commit));
 case 'fileRef':return attach(getRef('파일',ui.file));
 case 'termRef':return attach(getRef('터미널','local'));
 case 'dbRef':return attach(getRef('DB',ui.db));
 case 'allow':case 'deny':{
  const r=state.approvals[i];if(r.status!=='대기')return;
  if(a==='allow'&&(reviewType(r)==='scope'||reviewType(r)==='merge'&&!r.evidence))return inbox(i);
  const profile=r.kind&&profileOf(r.kind,r.target);
  const blocked=r.kind&&(!profile||!profile.projects.includes(toolProject(state.sessions[r.sid]))||(r.toolScope!=null&&r.toolScope!==toolProject(state.sessions[r.sid]))||state.perms[r.kind][r.target][r.op]==='Deny'||(r.revision&&r.revision!==profile.revision));
  r.status=a==='deny'?'거절':blocked?'차단':'승인';
  if(r.sql){
   const p=toolProject(state.sessions[r.sid]);
   if(r.status==='승인'){
    if(databases.get(r.target)?.worker){r.status='대기';return toast('이 연결의 쿼리 실행이 끝난 뒤 다시 승인해 주세요.')}
    if(toolProject()===p&&ui.db===r.target&&!ui.botPage){update()}else{render();inbox()}
    executeSQL(r)
   }else{
    if(profile&&isLinked('DB',r.target,p)){
     const view=dbViews.get(r.queryId)||dbView(r.target,p);
     view.result={sql:r.sql,error:r.status==='거절'?'실행 요청을 거절했어요.':'연결 또는 권한이 변경되어 실행하지 않았어요.'};
     publishQuery(view)
    }
    render();inbox()
   }
   return
  }
  if(r.termId)acceptTermResult(r,r.status==='승인'?outcome(r.kind,r.target,r.op,r.table):r.status);
  let msg=r.desc+' · '+r.status;
  if(r.status==='승인'&&r.kind){
   msg=outcome(r.kind,r.target,r.op,r.table??0);
  }
  state.sessions[r.sid].messages.push({time:now(),text:msg,model:state.sessions[r.sid].model});render();return inbox(i,true)
 }
 case 'inbox':return openRequests();
 case 'nextAttention':return openNextChat();
 case 'showRelated':ui.searchRelated=true;return updateHits();
 case 'searchGo':closeModal();return perform(go.slice(9));
 case 'moreHits':return updateHits(true);
 case 'copyHits':return peerSearch.copy();
 case 'quoteHits':return peerSearch.quote();
 case 'attachHits':return peerSearch.attach();
 case 'searchPeer':return peerSearch.run(go.slice(a.length+1));
 case 'peerHit':return peerSearch.open(i);
 case 'find':return chatFind.open();
 case 'new':{
  if(newChat.active()&&projectHome())return newChat.focus();
  if(nativeProjects()&&(s.provider||projectHome())){
   // A conversation without a project starts another one like it.
   if(s.provider&&!s.localId)return modal('model','새 대화',agentChoices());
   return newChat.any()?newChat.open(newChat.suggested(),explorerHost):localAction('localCreate')
  }
  return startChat(s.p,v===undefined?s.h:i)
 }
 case 'worker':if(!s.provider)return workerForm();return;
 case 'rename':return renameDialog();
 case 'session':case 'direct':openSession(i);if(a==='direct')focusDraft();return;
 case 'detail':if(l.mode===4)leaveCompare();ui.detail=i;toolTray.select(0);l.tool=0;l.closed=false;ui.mobileTool=true;update();$('.workBody').scrollTop=0;return;
 case 'backDetail':ui.detail=null;break;
 case 'refWorker':return attach(getRef('워커',i));
 case 'parent':return openSession(topId());
 case 'sendMode':return modal('sendMode','메시지 처리 방식',each(['Queue','Steer','Interrupt'],(m,j)=>menuItem('setMode:'+j,['ListPlus','CornerUpLeft','CircleStop'][j],deliveryLabel(m),['현재 작업 뒤에 실행','현재 작업에 바로 반영','현재 작업 중단 후 실행'][j],s.sendMode===m)));
 case 'setMode':s.sendMode=['Queue','Steer','Interrupt'][i];update();return focusDraft();
 case 'sendWays':return choosesWay(s)&&wayMenu($('[data-go="sendWays"]'),sendWay(s),steers(s),s.refs.length,way=>setSendWay(s,way));
 case 'composerAdd':return addMenu($('[data-go="composerAdd"]'),{pick:'localPick',files:'tool:5',mark:!desktop.child&&'mark'});
 case 'agentNew':return newAgentChat(v,localRoot(s));
 case 'agentHandoff':return handoff(s,v,b);
 case 'model':
  if(s.provider)return modal('model','새 대화',agentChoices(localRoot(s)));
  return modal('model','에이전트 선택',agentChoices(null)+each(models,(m,j)=>menuItem('setModel:'+j,'Bot',m,'데모',s.model===j)));
 case 'setModel':s.model=i;break;
 case 'stop':
  // A main also answers beside its own run, and before it has one.
  if(s.provider)return localHost().command('cancel',{run:liveRuns.get(s.uid)?.id??s.run?.id}).catch(e=>toast(String(e)));
  return modal('stop','작업 중단 범위',menuItem('halt:0','CircleStop','현재 세션만 중단','다른 세션은 계속 실행')+(s.parent===null?menuItem('halt:1','Layers','하위 워커도 중단',children().length+'개 워커 포함'):''));
 case 'stopRetry':{
  if(!children().includes(i)||flowState(i)!=='재시도 중')return;
  const worker=state.sessions[i];
  ui.retryTarget={uid:worker.uid,run:worker.run.id,seq:worker.run.seq};
  return modal('stop','작업 중단 범위',menuItem('haltRetry:'+i,'CircleStop',sessionTitle(i)+'만 중단','다른 세션은 계속 실행됩니다. 대기열은 유지됩니다.'))
 }
 case 'haltRetry':{
  const worker=state.sessions[i],target=ui.retryTarget;
  ui.retryTarget=null;
  if(!target||!children().includes(i)||worker.uid!==target.uid||worker.run.id!==target.run||
     worker.run.seq!==target.seq||flowState(i)!=='재시도 중'){
   closeModal();return toast('실행 상태가 바뀌었어요. 다시 확인해 주세요.')
  }
  if(!demoAvailable(worker))return;
  demoTransition(worker,'stopped');return update()
 }
 case 'halt':{
  const targets=[s,...(i?children().map(id=>state.sessions[id]):[])];
  if(!targets.every(demoAvailable))return;
  targets.forEach(t=>demoTransition(t,'stopped'));break
 }
 case 'resume':if(!demoAvailable(s))return;beginRun(s,'demo',s.run?.providerSessionId,true);break;
 case 'send':return send();
 case 'restoreQueued':return s.provider&&hostQueue.on()?hostQueue.act(s,'restore',i):restoreQueued(s,q[i]);
 case 'next':case 'delete':case 'up':case 'down':{
  if(s.provider&&hostQueue.on())return hostQueue.act(s,a,i);
  if(a==='next'&&s.provider)return drainLiveQueue(s);
  if(a==='next'&&!demoAvailable(s))return;
  const item=q[a==='next'?0:i];
  if(!item||!item.id)return;
  return exclusive(()=>{
   if(changeQueue(s,a,item)){
    if(a==='next')execute(item,'Queue',state.sessions.indexOf(s));
    if(a==='delete'){queuedPicks.delete(item.requestId);liveBrowser.discard(item.refs)}
   }
   update(a==='next')
  })
 }
 case 'edit':ui.editing=q[i];return modal('edit','대기 메시지 수정',`<form id="editQueue"><textarea rows="5" aria-label="대기 메시지">${esc(q[i].text)}</textarea><button class="act primary">저장</button></form>`);
 case 'copyMsg':return navigator.clipboard?.writeText(s.messages[i].text).then(()=>toast('답변을 복사했어요.')).catch(()=>toast('복사 권한을 확인해 주세요.'));
 case 'search':return search();
 case 'commands':return openCommands();
 case 'latest':return restoreHistory(true);
 case 'jumpQuestion':return jumpQuestion(+v);
 case 'retryHistory':return chatMemory.retry(s);
 case 'storedHit':{
  const t=state.sessions[i];
  if(!t||t.deleted)return;
  const absolute=+b,ticket=searchRevision,text=ui.filter.trim();
  const place=peerSearch.place(i+'-'+absolute,t);
  if(!place)return;
  // Only the normal live page is needed to mount the conversation. The
  // selected place is read independently by the find bar.
  return chatMemory.ensure(t).then(()=>{
   if(t.deleted||state.sessions[i]!==t||ui.modal!=='search'||ticket!==searchRevision||!peerSearch.place(i+'-'+absolute,t))return;
   openSession(i);
   return chatFind.reveal(text,place,t.uid)
  }).catch(e=>toast(String(e)))
 }
 case 'earlier':{
  if(s.provider&&nativeProjects())return chatMemory.older(s);
  const el=$('#history'),before=el.scrollHeight,offset=el.scrollTop;
  rememberHistory();
  historyLimits.set(s.uid,(historyLimits.get(s.uid)||80)+80);
  updateHistory(s,$('#history>.historyInner'));
  el.scrollTop=offset+el.scrollHeight-before;
  restoreHistory();return
 }
 case 'jump':{
  const t=state.sessions[i],start=historyStarts.get(t.uid)??Math.max(0,t.messages.length-(t.provider?chatMemory.PAGE:80));
  if(+b<start)historyLimits.set(t.uid,t.messages.length-Math.max(0,+b-10));
  openSession(i);
  const el=$('#history').firstElementChild.renderedRows?.get(+b)?.node;
  if(!el)return;
  const error=el.querySelector('details.failure');if(error)error.open=true;
  el.scrollIntoView({block:'center'});el.classList.add('flash')
 }return;
 // Samples only. A button left from before the recipient changed does nothing.
 case 'found':return ui.quoteTo?.demo&&peerSearch.waits(ui.quoteTo)?attach(getRef(v,b)):undefined;
 case 'quotes':{
  if(!ui.quoteTo?.demo||ui.quoteTo.s!==s||ui.checked.some(id=>id.startsWith('@')))return;
  const refs=ui.checked.map(id=>{const [p,j]=id.split('-'),t=state.sessions[p];return {label:t.name+' · '+t.messages[j].time,text:t.messages[j].text,icon:'MessageSquare'}});
  if(s.provider)return toast(agentLabel(s)+' 대화에서는 이 참조를 첨부할 수 없어요.');
  s.refs.push(...refs);ui.mobileTool=false;update();return focusDraft()
 }
 case 'mention':focusDraft();return showMention(mentionAnchor($('#draft'),s.uid,true));
 case 'type':showMention(ui.mention,i);return $('#draft')?.focus();
 case 'choose':{
  const field=$('#draft'),ref=ui.results?.[i],draft=mentionDraft(ui.mention,field,s.uid);
  if(!ref||s.provider||draft==null||s.draft!==field.value||composingFields.has(field))return closePop();
  const caret=ui.mention.from;
  s.draft=draft;attach(ref);
  if(cur()===s)$('#draft')?.setSelectionRange(caret,caret);
  return
 }
 case 'unref':{
  const gone=s.refs.splice(i,1);liveBrowser.discard(gone);
  if(s.edit?.pics&&!gone[0]?.cite)s.edit.pics--;
 }break;
 case 'refPreview':return viewRef(s.refs[i]);
 case 'queueImage':return liveBrowser.preview(q[i]?.refs?.[b]);
 case 'viewRef':return viewRef(s.messages[i].refs[b]);
 case 'webWidth':ui.width=!ui.width;break;
 case 'mark':if(toolSurface.live())return liveBrowser.action('mark');ui.previousTool??={tool:l.tool,closed:l.closed};ui.mark=true;ui.pen='pen';return tool(2);
 case 'cancelMark':finishMark();ui.mobileTool=false;return update();
 case 'showQueue':return modal('queue','대기열',queueItems(q));
 case 'draw':ui.mark=!(ui.pen===v&&ui.mark);ui.pen=v;break;
 case 'undo':if(ui.strokes.length)ui.redo.push(ui.strokes.pop());break;
 case 'redo':if(ui.redo.length)ui.strokes.push(ui.redo.pop());break;
 case 'erase':ui.strokes=[];ui.redo=[];break;
 case 'capture':finishMark();return attach({icon:'Image',label:(s.p?'검색 현황':'배포 현황')+' · 마킹 '+ui.strokes.length+'개',strokes:structuredClone(ui.strokes)});
 case 'theme':return settings(0);
 case 'perms':return settings(2);
 case 'upgrade':return appUpdate.action(v);
 case 'settings':ui.record='';return settings(i||0);
 case 'resetPerm':for(const r of state.profiles.filter(ownsTool))state.perms[r.kind][r.id]=environmentDefaults(r.kind,r.env);render();return settings(2);
 case 'record':ui.record=ui.record===v?'':v;return settings(1);
 case 'keyReset':return changeKey(v,defaultKeys[v]);
 case 'themeStep':themeStep(v,+b);break;
 case 'themeName':modal('themeName','현재 모양 저장','<form class="row" id="saveTheme"><input class="grow" aria-label="테마 이름" placeholder="테마 이름" required maxlength="30"><button class="act primary">저장</button></form>');return $('#saveTheme input').focus();
 case 'color':state.theme.id=i;state.theme.accent='';break;
 case 'autoColor':state.theme.accent='';break;
 case 'custom':state.theme={...state.custom[i].values};break;
 case 'delTheme':state.custom.splice(i,1);break;
 case 'resetTheme':return confirmChoice('모양 초기화','테마와 글자, 간격, 패널 효과를 처음 설치한 상태로 되돌립니다. 저장한 테마는 지우지 않습니다.','초기화',()=>{
  state.theme={...defaultTheme};paint();save();settings(0)
 });
 case 'reset':if(!desktop.enabled)return confirmChoice('데모 초기화','이 브라우저에 저장한 예시 대화와 설정, 초안을 초기화합니다.','초기화',()=>{
  resetDrafts();previous='';state=seed();commitState();location.reload()
 },()=>settings(3));return;
 case 'usage':{
  const ctx=typeof contextUsage==='function'?contextUsage(cur()):null;
  const ctxLabel=ctx?ctx.pct+'% ('+ctx.usedText+' / '+ctx.limitText+')':'미확인';
  if(desktop.enabled)return modal('usage','사용량 및 컨텍스트',field('현재 대화',ctxLabel)+
   pane('구독 사용량',each(agentProviders,p=>'<div class="setting">'+esc(p.name)+(usageRows(p.id)||'<small>미확인</small>')+'</div>')+
    btn('settings:4','에이전트 설정','softBtn')));
  return modal('usage','리소스 · 상태',field('호스트 CPU','예시 14%')+field('호스트 메모리','예시 5.6 / 16 GB')+field('Skiff','예시 124 MB')+field('에이전트 합계','예시 1.2 GB')+field('컨텍스트 사용량',ctxLabel)+field('구독 한도','미확인')+'<p class="small">호스트 리소스는 UI 검토용 예시 수치이며, 컨텍스트 사용량은 현재 대화의 토큰 수와 한도가 모두 확인될 때 표시됩니다.</p>');
 }
 case 'extract':case 'import':case 'attach':ui.fileOp=a;$('#upload').accept=a==='import'?'.json':a==='extract'?'image/png,image/jpeg,image/webp':'image/png,image/jpeg,text/plain,.md,.json';$('#upload').value='';return $('#upload').click();
 case 'export':{
  const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([JSON.stringify({version:1,theme:state.theme},null,2)],{type:'application/json'}));link.download='skiff-theme.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);return
 }
 default:if(a.startsWith('slot')){const idx=treeIds()[+a.slice(4)];if(idx!=null)openSession(idx)}return
 }
 if(['color','autoColor','custom','delTheme','themeStep'].includes(a)){paint();save();return settings(0)}
 update()
}

document.addEventListener('mousedown',e=>{
 if(e.target.closest('.expandTool')&&document.activeElement.matches('#sqlText,.terminalInput input'))e.preventDefault()
});
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-go]');
 // A press anywhere else ends the wait for a key.
 if(ui.record&&ui.settingsPage&&!b?.dataset.go.startsWith('record:')){ui.record='';refreshSettings(1)}
 const path=e.target.closest('.markdown .mdPath');
 if(path){path.setAttribute('aria-expanded',String(path.getAttribute('aria-expanded')!=='true'));return}
 if(b?.closest('.mdCode'))return codeAction(b);
 if(b){if(b.closest('summary'))e.preventDefault();perform(b.dataset.go);return}
 if(!e.target.closest('#pop'))closePop();
 if(e.target===dialog&&e.target.closest('dialog')===dialog){
 const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientY<r.top||e.clientX>r.right||e.clientY>r.bottom)closeModal()
 }
});
dialog.addEventListener('cancel',e=>{e.preventDefault();closeModal()});
document.addEventListener('input',e=>{
 const el=e.target;
 if(el.hasAttribute('data-peer')){
  if(lay().mode!==4||!peerIds().includes(+el.dataset.peer))return;
  state.sessions[+el.dataset.peer].draft=el.value;clearTimeout(saveTimer);saveTimer=setTimeout(save,250);return
 }
 if(el.id==='draft'){cur().draft=el.value;clearTimeout(saveTimer);saveTimer=setTimeout(save,250);if(!cur().provider)findMentions(e)}
 if(el.id==='botDraft'){currentThread().draft=el.value;clearTimeout(saveTimer);saveTimer=setTimeout(save,250)}
 if(el.id==='query'){ui.filter=el.value;updateHits()}
 if(el.id==='cmd')filterCommands(el.value);
 if(el.id==='penColor')ui.ink=el.value;
 if(el.dataset.theme){
 const v=el.type==='checkbox'?el.checked:el.value;
 state.theme[el.dataset.theme]=v;paint();save();
 if(el.type==='color')el.previousElementSibling.textContent=v.toUpperCase()
 }
});
document.addEventListener('change',e=>{
 const el=e.target,k=el.dataset.select;
 if(el.dataset.notice)return notices.set(el.dataset.notice,el.checked);
 if(el.dataset.hit){ui.checked=el.checked?[...ui.checked,el.dataset.hit]:ui.checked.filter(v=>v!==el.dataset.hit);searchActions()}
 if(el.type==='color'&&el.dataset.theme)refreshSettings(0);
 if(!k)return;
 if(k==='appearance'){state.appearance=el.selectedIndex?'Tiled':'Seamless';paint();placeSettings();save()}
 if(k==='project'||k==='session'){
 if(k==='project'){ui.project=+el.value-1;ui.session=-1}else ui.session=+el.value;
 ui.checked=[];peerSearch.clear();return search(false)
 }
 if(k==='editor')return editors.choose(el.selectedIndex);
 if(k==='font'||k==='density'){state.theme[k]=el.selectedOptions[0].textContent;paint();save()}
 if(k.startsWith('perm:')){
 const [,kind,id,j]=k.split(':');state.perms[kind][id][j]=permissionValues[el.selectedIndex];render()
 }
});
document.addEventListener('submit',e=>{
 e.preventDefault();const form=e.target,t=form.querySelector('input')?.value.trim(),v=k=>+form.querySelector('[data-select="'+k+'"]').value;
 switch(form.getAttribute('id')){
 case 'renameChat':{
 if(!t)return;
 const chat=ui.botPage?currentThread():cur();
 if(chat.name!==t){chat.name=t;chat.awaitingTitle=false}
 update();return
 }
 case 'sessionForm':{
 if(!t)return;
 const parent=topId(),project=cur().p,host=+form.dataset.host,model=v('newModel');
 const branch=v('worktree')?state.sessions[parent].branch:newBranch();
 const first=$('#firstTask').value.trim();
 return exclusive(()=>{
  pullSessions(readShared());
  const id=state.sessions.length;
  const s={...newSession(t,model,parent,project,host,branch),uid:crypto.randomUUID()};
  state.sessions.push(s);openSession(id);
  if(first){s.draft=first;send()}else focusDraft();
  $('.currentTile')?.scrollIntoView({block:'nearest'})
 })
 }
 case 'editQueue':{
  const s=cur(),m=ui.editing,text=$('#editQueue textarea').value.trim();
  if(!text&&!m.refs?.length)return;
  if(m.live&&new TextEncoder().encode(text).length>64000)return toast('메시지는 64KB까지 보낼 수 있어요.');
  if(s.provider&&hostQueue.on()){
   const at=queueOf(s).findIndex(x=>x.id===m.id),next=text||imageOnlyPrompt;
   closeModal();
   if(at<0){hostQueue.spare(s,m.id,next);update();return toast('다른 창에서 대기열이 변경됐어요. 다시 확인하세요.')}
   return hostQueue.act(s,'edit',at,next,m.version)
  }
  return exclusive(()=>{if(changeQueue(s,'edit',m,text||(m.live&&m.refs?.length?imageOnlyPrompt:'')))update()})
 }
 case 'saveLayout':if(t){state.saved.push({name:t,layout:structuredClone(lay())});save();layoutModal()}break;
 case 'saveTheme':if(t){state.custom.push({name:t,values:{...state.theme}});save();settingsFolds.set('themes',true);settings(0)}break;
 case 'botProfile':return storeBot(form);
 case 'routine':return submitRoutine(form);
 case 'linkForm':return saveLink(form,v);
 case 'hostConnection':return hostTools.submit(form);
 }
});
$('#upload').addEventListener('change',async e=>{
 const f=e.target.files[0];if(!f)return;
 try{
 if(ui.fileOp==='import'){
 const j=JSON.parse(await f.text()),t=j.theme;
 if(j.version!==1||!t||!Number.isInteger(t.id)||!themes[t.id]||!['기본','맑은 고딕','돋움','Consolas'].includes(t.font)||!['좁게','보통','여유롭게'].includes(t.density)||typeof t.accent!=='string'||!/^($|#[\da-f]{6}$)/i.test(t.accent)||!['bg','blur'].every(k=>typeof t[k]==='boolean')||![['size',12,19],['radius',0,18],['opacity',70,100]].every(([k,a,b])=>Number.isInteger(t[k])&&t[k]>=a&&t[k]<=b))throw Error('지원하지 않는 테마입니다.');
 if(t.scenery===undefined)t.scenery=true;
 if(typeof t.scenery!=='boolean')throw Error('지원하지 않는 테마입니다.');
 state.theme=Object.fromEntries(Object.keys(defaultTheme).map(k=>[k,t[k]]));paint();save();settings(0)
 }else if(ui.fileOp==='extract'){
 const bmp=await createImageBitmap(f),c=document.createElement('canvas');c.width=c.height=48;
 const ctx=c.getContext('2d');ctx.drawImage(bmp,0,0,48,48);bmp.close();
 const data=ctx.getImageData(0,0,48,48).data,colors=new Map();
 for(let j=0;j<data.length;j+=4){
 const rgb=Array.from(data.slice(j,j+3)),key=rgb.map(n=>Math.floor(n/32)).join('');
 const entry=colors.get(key)||{count:0,rgb};
 entry.count+=Math.max(...rgb)-Math.min(...rgb)+10;colors.set(key,entry)
 }
 const rgb=[...colors.values()].sort((a,b)=>b.count-a.count)[0].rgb;
 const dark=themes[state.theme.id][1]==='dark';
 state.theme.accent='#'+rgb.map(n=>Math.round(dark?n*.52+122:n*.53).toString(16).padStart(2,'0')).join('');
 paint();save();settings(0)
 }else{
 if(f.size>600000)throw Error('데모에서는 600KB 이하 파일을 첨부해 주세요.');
 const r={icon:'Paperclip',label:f.name};
 if(['image/png','image/jpeg'].includes(f.type))r.image=await new Promise((res,rej)=>{const reader=new FileReader();reader.onload=()=>res(reader.result);reader.onerror=rej;reader.readAsDataURL(f)});
 else r.text=(await f.text()).slice(0,8000);
 attach(r)
 }
 }catch(err){toast('파일을 확인해 주세요. '+err.message)}
});
function focusPeer(id){
 $('[data-peer="'+id+'"]')?.focus({preventScroll:true})
}
function selectPeer(slot,id){
 const ids=peerIds(),other=ids.indexOf(id);
 if(other>=0)ids[other]=ids[slot];
 ids[slot]=id;
 (lay().peers??={})[state.sessions[topId()].uid]=ids.map(j=>state.sessions[j].uid);
 update()
}
// WebKit can omit isComposing on the key that confirms a candidate.
const composingFields=new WeakSet();
document.addEventListener('compositionstart',e=>composingFields.add(e.target),true);
document.addEventListener('compositionend',e=>{
 composingFields.delete(e.target);
 if(e.target.id==='draft'&&!cur().provider)findMentions(e)
},true);
document.addEventListener('selectionchange',()=>{
 if(ui.popup==='mention'&&!mentionCurrent(ui.mention,$('#draft'),cur().uid))closePop()
});
document.addEventListener('keydown',e=>{
 if(e.defaultPrevented)return;
 if(e.isComposing||e.keyCode===229||composingFields.has(e.target))return;
 const key=e.code==='Backquote'?'Backquote':/^Key[A-Z]$/.test(e.code)?e.code.slice(3):e.key.length===1?e.key.toUpperCase():e.key;
 const combo=[(e.metaKey||e.ctrlKey)&&'Ctrl',e.altKey&&'Alt',e.shiftKey&&'Shift',key].filter(Boolean).join('+');
 // Move focus without applying a permission change. Enter/Space still use the existing confirmation flow.
 const levels=e.target.closest?.('.levels[role=radiogroup]');
 if(levels&&['ArrowUp','ArrowLeft','ArrowDown','ArrowRight','Home','End'].includes(combo)){
  const items=$$('button[role=radio]:enabled',levels),i=items.indexOf(e.target);
  if(i>=0){
   e.preventDefault();
   const next=combo==='Home'?0:combo==='End'?items.length-1:(i+(['ArrowUp','ArrowLeft'].includes(combo)?-1:1)+items.length)%items.length;
   items[next].focus();return
  }
 }
 if(ui.record&&ui.settingsPage&&!dialog.open){
 e.preventDefault();if(['Control','Meta','Alt','Shift'].includes(e.key))return;
 if(e.key==='Escape'){ui.record='';return settings(1)}
 if(key==='Delete'||e.ctrlKey||e.metaKey||e.altKey||/^F\d+$/.test(key))changeKey(ui.record,key==='Delete'?'':combo);
 return
 }
 if(dialog.open){
 if(e.target.id==='cmd'&&['ArrowUp','ArrowDown','Enter'].includes(key)){
  e.preventDefault();const items=$$('#commands button');
  if(key==='Enter'){if(!e.repeat)items[ui.commandIndex]?.click();return}
  ui.commandIndex=clamp(ui.commandIndex+(key==='ArrowUp'?-1:1),0,Math.max(0,items.length-1));
  items.forEach((b,i)=>b.classList.toggle('selected',ui.commandIndex===i));
  items[ui.commandIndex]?.scrollIntoView({block:'nearest'});return
 }
 if(e.target.id==='query'&&['ArrowUp','ArrowDown','Enter'].includes(key)){
 e.preventDefault();const ar=$$('#hits button');
 if(key==='Enter')return ar[ui.hit]?.click();
 ui.hit=clamp(ui.hit+(key==='ArrowUp'?-1:1),0,ar.length-1);highlightHits()
 }
 return
 }
 if(ui.popup){
 const ar=$$('#pop .choices button');
 if(['ArrowUp','ArrowDown','Enter','Escape'].includes(key)){
 e.preventDefault();if(key==='Escape')return closePop();
 if(key==='Enter'){if(!e.repeat)ar[ui.hover]?.click();return}
 ui.hover=clamp(ui.hover+(key==='ArrowUp'?-1:1),0,ar.length-1);
 ar.forEach((b,i)=>b.classList.toggle('selected',i===ui.hover));ar[ui.hover]?.scrollIntoView({block:'nearest'});return
 }
 }
 // Up/Down/Home/End walk the explorer's visible controls in order; Tab still leaves it.
 if(['ArrowUp','ArrowDown','Home','End'].includes(combo)&&e.target.closest?.('.tree,.settingsNav')&&!e.target.matches('input,textarea,select,[contenteditable]')){
  const rows=[...e.target.closest('.tree,.settingsNav').querySelectorAll('button:not([disabled]),summary')].filter(b=>b.checkVisibility?b.checkVisibility({visibilityProperty:true}):b.getClientRects().length);
  const at=rows.indexOf(e.target.closest('button,summary'));
  const next=rows[key==='Home'?0:key==='End'?rows.length-1:clamp(at+(key==='ArrowUp'?-1:1),0,rows.length-1)];
  if(next){e.preventDefault();next.focus();next.scrollIntoView({block:'nearest'})}
  return
 }
 if(e.target.id==='sqlText'&&combo==='Ctrl+Enter'){e.preventDefault();if(!e.repeat)return e.target.dataset.pg?pgPanel.action('run'):requestSQL();return}
 if(ui.settingsPage&&(key==='Escape'||combo==='F2')){e.preventDefault();if(key==='Escape')leaveSettings();return}
 if(projectEdit&&!ui.settingsPage){
  if(key==='Escape'){e.preventDefault();return leaveProjectPage()}
  if(e.target.id==='projectTitle'&&key==='Enter'&&!e.shiftKey){
   e.preventDefault();if(!e.repeat)perform('localSave');return
  }
  if(e.target.closest?.('#projectPage')&&combo==='F2')return
 }
 if(!projectHome()&&((key==='Escape'&&ui.expanded)||(combo===state.keys.expandTool&&$('.work')?.clientWidth))){
  e.preventDefault();if(!e.repeat)toggleTool();return
 }
 if(e.target.form?.dataset.shell)return;
 if(e.target.id==='newChatText'&&key==='Enter'&&!e.shiftKey&&!e.altKey){
  e.preventDefault();if(!e.repeat)perform('newChat:send');return
 }
 if(key==='Escape'&&newChat.active()&&projectHome()){e.preventDefault();return newChat.leave()}
 if(e.target.id==='peerDraft'&&key==='Enter'&&!e.shiftKey&&!e.altKey){
  e.preventDefault();
  if(!e.repeat&&$('#peerControl [data-go="peer:send"]'))remoteUI.action('send');
  return
 }
 const act=Object.keys(state.keys).find(k=>state.keys[k]===combo);
 if(act){e.preventDefault();perform(act);return}
 // A tool with the focus has its own search, and a shortcut of the user wins.
 if(combo==='Ctrl+F'&&(mac?e.metaKey:e.ctrlKey)&&!e.target.closest?.('.work')&&chatFind.open()){e.preventDefault();return}
 if(!ui.botPage&&!e.ctrlKey&&!e.shiftKey&&e.altKey&&['ArrowLeft','ArrowRight'].includes(key)){
  e.preventDefault();return perform(key==='ArrowLeft'?'backChat':'nextChat')
 }
 if(combo==='F2'&&!projectHome()&&!remoteUI.current()&&(!ui.botPage||botRenamable())){e.preventDefault();return renameDialog()}
 if(e.target.id==='botDraft'&&key==='Enter'&&!e.shiftKey&&!e.altKey){e.preventDefault();if(!e.repeat)return sendBot();return}
 if(ui.botPage&&key==='Escape')return remoteUI.current()?(ui.botDrawer=false,render()):botEscape();
 if(e.target.matches('[data-peer]')&&key==='Enter'&&!e.shiftKey){e.preventDefault();if(!e.repeat)send(+e.target.dataset.peer);return}
 if(e.target.id==='draft'&&key==='Enter'&&!e.shiftKey){e.preventDefault();if(!e.repeat)send()}
 if(e.key==='Escape'){finishMark();ui.detail=null;ui.drawer=false;ui.mobileTool=false;ui.mark=false;render()}
});
let moving=null,drag=null;
document.addEventListener('pointerdown',e=>{
 if(e.button!==0)return;
 const el=e.target;
 if(el.matches('.split'))moving=el.dataset.split;
 else if(el.matches('.drawing')){moving='ink';ui.strokes.push({type:ui.pen,color:ui.ink,xy:[]});ui.redo=[]}
 else return;
 el.setPointerCapture(e.pointerId);move(e);e.preventDefault()
});
function move(e){
 if(!moving)return;
 const el=e.target;
 if(moving==='ink'){
 if(!el.matches('.drawing'))return;
 const r=el.getBoundingClientRect(),p=ui.strokes.at(-1);
 const xy=[Math.round(1000*(e.clientX-r.x)/r.width),Math.round(1000*(e.clientY-r.y)/r.height)];
 if(p.type==='pen'||p.xy.length<2)p.xy.push(xy);else p.xy[1]=xy;
 el.innerHTML=shapes(ui.strokes);return
 }
 const l=lay(),r=$('.pair').getBoundingClientRect();
 if(moving==='tree'){l.treeManual=true;l.tree=clamp(e.clientX-$('.tree').getBoundingClientRect().x,195,420)}
 else{
 const pair=$('.pair');
 const ratio=pair.classList.contains('vertical')?(e.clientY-r.y)/r.height:(e.clientX-r.x)/r.width;
 l.ratio=clamp(pair.classList.contains('reverse')?ratio:1-ratio,.27,.68)
 }
 sizeLayout()
}
document.addEventListener('pointermove',move);
for(const name of ['pointerup','pointercancel'])document.addEventListener(name,()=>{if(moving){moving=null;save()}});
document.addEventListener('dragstart',e=>{
 const el=e.target.closest('[draggable]');if(!el)return;
 drag={tab:el.dataset.tab,zone:el.dataset.grip||'tools'};e.dataTransfer.setData('text/plain',drag.zone)
});
function cleanDrag(){for(const el of $$('[data-drop]'))delete el.dataset.drop}
document.addEventListener('dragover',e=>{
 if(!drag)return;const zone=e.target.closest('[data-zone]'),tab=e.target.closest('[data-tab]');
 if(!zone)return;e.preventDefault();cleanDrag();
 if(drag.tab!==undefined&&tab){tab.dataset.drop='tab';return}
 if(zone.dataset.zone===drag.zone)return;
 const r=zone.getBoundingClientRect(),x=(e.clientX-r.x)/r.width,y=(e.clientY-r.y)/r.height;
 zone.dataset.drop=Math.abs(x-.5)>Math.abs(y-.5)?(x<.5?'left':'right'):(y<.5?'top':'bottom')
});
document.addEventListener('drop',e=>{
 e.preventDefault();if(!drag)return;
 const zone=e.target.closest('[data-drop]'),dir=zone?.dataset.drop,l=lay();
 if(dir==='tab'){
 const i=l.order.indexOf(+drag.tab),j=l.order.indexOf(+zone.dataset.tab);l.order.splice(i,1);l.order.splice(j,0,+drag.tab)
 }else if(dir){l.vertical=['top','bottom'].includes(dir);l.reverse=(drag.zone==='tools')===['left','top'].includes(dir)}
 drag=null;cleanDrag();render()
});
document.addEventListener('dragend',()=>{drag=null;cleanDrag()});
document.addEventListener('toggle',({target:el})=>{
 const found=el.dataset.found;
 // One that a new rendering has replaced was not closed by the user.
 if(found)return void(el.isConnected&&foundSources.toggle(found,el.open));
 const key=el.dataset.fold;
 // WebView fires "toggle" for *every* initially open details on insertion.
 // Only user changes should become preferences and trigger host writes.
 if(!key||!el.isConnected||(state.folds[key]??el.hasAttribute('data-auto-open'))===el.open)return;
 state.folds[key]=el.open;save();
 if(el.open&&el.hasAttribute('data-lazy')&&el.closest('.liveInspector'))return refreshInspector();
 if(el.open&&el.hasAttribute('data-lazy')&&el.closest('.historyInner[data-session]')){
  const inner=el.closest('.historyInner');
  if(cur().uid!==inner.dataset.session)return;
  const focus=el.contains(document.activeElement);
  rememberHistory();updateHistory(cur(),inner);restoreHistory();
  if(focus)inner.querySelector('[data-fold="'+CSS.escape(key)+'"]>summary')?.focus({preventScroll:true})
 }
},true);
window.addEventListener('pagehide',()=>{rememberProject(true);commitState()});
const workspaceReady=(async()=>{
 const main=desktop.enabled&&!desktop.child;
 if(main){
  await hostStore.start();
  // The host can supply a different workspace than the early WebView copy.
  restoreProject();
  toolTray.start(!projectHome()&&state.projectViews[toolProject()]?.session===state.current);
  await chatMemory.start()
 }
 recoverCodex();loadProviders();
 desktop.start();
 if(main){
  const roots=refreshRoots().then(()=>{recoverMulti();if(localRoots.length)render()});
  asks.load();editors.load();
  hostQueue.start(roots.catch(()=>{}));
  roots.then(()=>remoteUI.restore()).catch(e=>toast(String(e)));
  appUpdate.start().catch(e=>console.warn(String(e)));
  notices.start().catch(e=>console.warn(String(e)));
  hostStore.show()
 }
})();
