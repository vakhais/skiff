// Only included by the native smoke build. Uses its own storage key.
(async()=>{
 window.addEventListener('unhandledrejection',e=>result('promise '+e.reason));
 const result=msg=>window.__TAURI__.event.emit('smoke-result',msg);
 window.addEventListener('error',e=>result(e.message+' '+e.lineno));
 const pause=ms=>new Promise(done=>setTimeout(done,ms));
 async function until(label,f){
  for(let i=0;i<(desktop.child?75:200);i++){if(f())return;await pause(75)}
  throw Error(label+' '+$('#notice').textContent+' '+$('#sqlText')?.value+' '+$('.dbQuery')?.innerText?.slice(-160))
 }
 const click=id=>document.querySelector('[data-go="'+id+'"]').click();
 const fill=(el,value)=>{el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}))};
 try{
  await until('title',()=>$('.winButtons'));
  if(!desktop.child){
   const root={id:'smoke-mode-fixture',level:5},s={uid:'mode-a',localId:root.id,run:{providerSessionId:'same'}};
   localRoots.push(root);
   try{
    if(executionModes.join()!=='2,4,5'||[0,1,2,3,4,5].map(defaultMode).join()!=='0,1,2,2,4,5')throw Error('mode defaults');
    planSessions.add(s.uid);
    for(const n of executionModes){
     setMode(s,n);
     if(modeOf(s)!==n||modeOf({uid:'mode-b',localId:root.id})!==5||!planSessions.has(s.uid)||s.run.providerSessionId!=='same')throw Error('mode isolation');
     sessionModes.delete(s.uid);
     if(modeOf(s)!==n)throw Error('mode restart')
    }
   }finally{localRoots=localRoots.filter(r=>r!==root);sessionModes.delete(s.uid);planSessions.delete(s.uid)}
   // The host: a turn ends with its done event; a repeated command id gets the first reply.
   const run=crypto.randomUUID();
   const late=(p,label)=>Promise.race([p,pause(8000).then(()=>{throw Error('host '+label+' timeout')})]);
   const failed=await late(localHost().turn({provider:'none',run,prompt:'x'},()=>{}),'turn').then(()=>'',e=>String(e));
   if(!failed.includes('연결되지 않은'))throw Error('host turn '+failed);
   const cancel=await late(localHost().command('cancel',{run}),'cancel').then(()=>'',e=>String(e));
   if(!cancel.includes('종료'))throw Error('host cancel '+cancel);
   // The host keeps the saved workspace as the window wrote it.
   await save();await hostStore.flush();
   const {docs}=await localHost().command('docs',{since:0});
   const kept=docs.find(d=>d.key===storageKey);
   if(!kept||kept.value!==localStorage.getItem(storageKey))throw Error('host store '+!!kept);
  }
  const lifecycle=new BroadcastChannel('skiff-native-test');
  const arrived=new Set(),actions=[];
  lifecycle.onmessage=e=>{arrived.add(e.data);actions.push(e.data)};
  if(desktop.child){
   await until('init',()=>desktop.ready);
   const n=lay().tool;
   if(desktop.inner){
    if(n===4){
     if($('#sqlText').value!=='SELECT 812;')throw Error('inner sql missing');
     fill($('#sqlText'),'SELECT 913;');click('dbRun');
     await until('inner query result',()=>$('.resultGrid')?.textContent.includes('913'))
    }else{
     if($('.terminalInput input').value!=='echo inner')throw Error('inner terminal missing');
     fill($('.terminalInput input'),'echo back')
    }
    lifecycle.postMessage('inner'+n);
    await until('return inner',()=>arrived.has('back'+n));
    click('winClose');return
   }
   if(document.querySelectorAll('[data-tab]').length===6){
    lifecycle.postMessage('readyAll');
    await until('return all',()=>arrived.has('returnAll'));
    click('dock');return
   }
   if(document.querySelectorAll('[data-tab]').length!==1)throw Error('not isolated');
   if(n===4){
    await until('SQL transfer',()=>$('#sqlText')?.value==='SELECT 731 AS n;');
    click('dbRun');await until('sqlite result',()=>$('.resultGrid')?.textContent.includes('731'));
   }else if(n===3){
    await until('terminal transfer',()=>$('.terminalInput input')?.value==='echo main');
    fill($('.terminalInput input'),'echo child')
   }else if(n===5){
    await until('detached files',()=>$('.fileTree [data-go="localMention:README.md"]'));
    click('localMention:README.md')
   }else if(n===1)click('commit:1');
   lifecycle.postMessage('ready'+n);
   await until('return '+n,()=>arrived.has('return'+n));
   if(n===1||n===5)click('winClose');
   else{click('dockMenu');click(n===4?'dock:left':'dock:bottom')}
  }else{
   if(!projectHome()||!$('#history [data-go=localCreate]')||$('#draft')||inboxCount()||$('.stage').textContent.includes('Harbor'))throw Error('native landing');
   if($('.stage .work,.stage [data-go="inbox"]')||$$('.tree [data-go="inbox"]').length!==1)throw Error('landing should have only the explorer inbox');
   $('.tree .navRow.waiting').click();
   if(!dialog.open||!$('#realRequests'))throw Error('inbox from explorer');
   closeModal();
   $('#history [data-go="localCreate"]').click();
   if(!$('.projectTab.selected')||!$('#projectPage [data-go="localAdd"]')||ui.settingsPage||dialog.open)throw Error('project welcome');
   document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
   if($('#projectPage')||!projectHome()||!$('#history [data-go=localCreate]'))throw Error('cancel from welcome');
   const zoom=$('[data-go=winMax]'),rect=zoom.getBoundingClientRect();
   if(!rect.width||!zoom.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)))throw Error('unreachable window button');
   const priorWindow={w:innerWidth,h:innerHeight};
   click('winMax');await until('maximize',()=>document.querySelector('[data-go=winMax]').title==='이전 크기로');
   click('winMax');await until('restore',()=>document.querySelector('[data-go=winMax]').title==='최대화'&&
    Math.abs(innerWidth-priorWindow.w)<=2&&Math.abs(innerHeight-priorWindow.h)<=2);
   click('project:0');click('leaveExample');
   if(!projectHome()||$('#draft')||inboxCount())throw Error('leave example');
   openSession(state.current);
   click('mode:4');
   if(cur().parent===null||!$('.workerSwitch .selected')||!$('.workerTab.selected')||!$('#history .reply')||!$('#draft').placeholder.startsWith(tag(state.current)))throw Error('worker conversation');
   click('compare');
   if(document.querySelectorAll('.peerPane').length!==2||$('.pair>.work')?.offsetWidth)throw Error('compare workers');
   const views=[...document.querySelectorAll('.peerPane')].map(el=>el.getBoundingClientRect());
   const wide=$('.comparing').clientWidth>=720;
   if(wide!==(views[1].left>views[0].left))throw Error('adaptive comparison');
   if(!document.activeElement.matches('[data-peer]'))throw Error('worker composer focus');
   click($('.peerPane [data-go^="peerClose:"]').dataset.go);
   if($('.peerPane')||cur().parent===null)throw Error('single worker');
   click('parent');
   if(cur().parent!==null||$('.workerSwitch'))throw Error('main conversation');
   click('viewMenu');click('mode:5');
   if(!$('.trayClosed')||$('.work').getClientRects().length||!$('#draft')||$('[data-go="collapse"]'))throw Error('focus layout');
   click('mode:3');
   if(!$('.gitPanel')||!$('.reviewCenter'))throw Error('review layout');
   click('viewMenu');click('layouts');dialog.querySelector('[data-go="mode:0"]').click();ui.repo=0;ui.commit=0;ui.db='harbor-dev';click('tool:4');
   fill($('#sqlText'),'SELECT 731 AS n;');
   fill($('#draft'),'native draft');
   const composingEnter=el=>{
    for(const flags of [{isComposing:true},{keyCode:229}]){
     const key=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...flags});
     el.dispatchEvent(key);
     if(key.defaultPrevented)throw Error('IME key was consumed')
    }
   };
   {
    const editor=$('#draft'),count=cur().refs.length;
    editor.focus();
    for(const value of ['me@example.com','\x60\x60\x60\n@db','\x60 x @one']){
     fill(editor,value);if(ui.popup)throw Error('unexpected @ picker')
    }
    editor.value='@path';
    editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste'}));
    if(ui.popup)throw Error('pasted text became a reference');
    fill(editor,'원문 @');composingEnter(editor);
    if(ui.popup!=='mention'||cur().refs.length!==count)throw Error('composing chose an item');
    editor.setSelectionRange(0,0);perform('choose:0');
    if(cur().draft!=='원문 @'||cur().refs.length!==count)throw Error('stale mention changed draft');
    fill(editor,'원문 @ 끝');editor.setSelectionRange(4,4);
    editor.dispatchEvent(new Event('input',{bubbles:true}));
    if(!$('#pop [data-go="choose:0"]'))throw Error('no mention at caret');
    click('choose:0');
    if(cur().draft!=='원문  끝'||cur().refs.length!==count+1||$('#draft').selectionStart!==3)throw Error('mention damaged surrounding input');
    perform('unref:'+count);fill($('#draft'),'native draft')
   }
   composingEnter($('#draft'));
   if(cur().draft!=='native draft')throw Error('IME composition sent a draft');
   {
    const key=k=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
    const editor=$('#sqlText');
    editor.focus();editor.setSelectionRange(0,6);
    if(editor.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:innerWidth-5,clientY:innerHeight-4}))||!$('.contextMenu'))throw Error('native context menu');
    const box=$('.contextMenu').getBoundingClientRect();
    if(box.right>innerWidth+1||box.bottom>innerHeight+1)throw Error('native context menu overflow');
    key('Escape');
    if($('.contextMenu')||editor.selectionEnd!==6)throw Error('context selection lost');
    editor.setSelectionRange(0,0);
    click('bots');click('routines');click('routineForm');
    const cycle=$('[data-select="routineRepeat"]');
    if(cycle){cycle.value='daily';cycle.dispatchEvent(new Event('change',{bubbles:true}))}
    fill($('#routineTime'),'907');$('[data-clock]').click();
    if($('.clockFoot output')?.textContent!=='09:07')throw Error('clock format');
    key('ArrowDown');key('ArrowRight');key('End');
    if($('.clockFoot output')?.textContent!=='10:59')throw Error('clock navigation');
    key('Escape');
    if(!$('#routine')||$('.clockMenu'))throw Error('clock cancel');
    const bot=$('#routine select');bot.focus();key(' ');
    if(!$('.selectMenu'))throw Error('routine listbox');
    key('Escape');click('routineCancel');click('projects')
   }
   const original=cur(),title=original.name;
   search();composingEnter($('#query'));
   if(!dialog.open||cur()!==original)throw Error('IME search');
   closeModal();renameDialog();fill($('#renameChat input'),'한글 조합');
   composingEnter($('#renameChat input'));
   if(!dialog.open||original.name!==title)throw Error('IME rename');
   closeModal();
   click('viewMenu');click('layouts');
   for(const space of [1,2,0]){
    click('space:'+space);
    if(document.body.dataset.space!==String(space))throw Error('conversation layout');
   }
   closeModal();
   click('settings');
   for(const space of [1,0]){
    const pick=$('#settings [data-select=appearance]');pick.selectedIndex=space;pick.dispatchEvent(new Event('change',{bubbles:true}));
    if(document.body.classList.contains('tiled')!==!!space)throw Error('panel spacing')
   }
   const connections=computerConnections({
    peers:{a:{name:'A',ip:'example',pk:'keyA'},b:{name:'B',pk:'keyB'}},
    devices:{keyA:{name:'Alias'},keyC:{name:'A',ip:'example'}}
   });
   if(connections.length!==3||connections[0].device.name!=='Alias'||connections[1].device||connections[2].peer)throw Error('device identity');
   click('settings:1');click('settings:4');
   await until('agent inventory',()=>agentInventory?.data||agentInventory?.failed);
   if(agentInventory.failed||!Array.isArray(agentInventory.data.skills)||!Array.isArray(agentInventory.data.mcp))throw Error('local inventory unavailable');
   const inventory=$('#settings [data-part^="inventory-"]');
   if(inventory){
    if(inventory.open)throw Error('inventory opened without request');
    inventory.querySelector('summary').click();refreshSettings(4);
    if(!$('#settings [data-part^="inventory-"]')?.open)throw Error('inventory closed on status refresh')
   }
   click('settings:7');
   if(agentInventory||$('#settings [data-part^="inventory-"]'))throw Error('inventory left the settings page');
   await until('computer settings',()=>$('#computerPage .computerRow'));
   click('peer:add');fill($('#peerCode'),'sample');
   refreshSettings();
   if(dialog.open||$('#peerCode')?.value!=='sample')throw Error('settings form replaced');
   click('settings:2');
   await until('connection settings',()=>$('#hostPage .hostToolTabs'));
   click('hostTools:new');
   if(dialog.open||!$('#hostConnection')||$('#peerCode'))throw Error('inline connection form');
   if(!$('#hostConnection').elements.enabled.checked||$('#hostAdvanced').open)throw Error('tool defaults');
    {
     const form=$('#hostConnection').elements;
     const use=driver=>{form.driver.value=driver;form.driver.dispatchEvent(new Event('change',{bubbles:true}))};
     if(!['main','workers','shared','computerWide'].every(k=>form[k].checked))throw Error('new connection roles');
     use('http');
     if(!form.automation.checked||!form.peerBrowser.checked)throw Error('new browser unavailable');
     form.automation.click();form.shared.click();form.computerWide.click();
     use('postgres');
     if(!form.queries.checked||!form.peerUser.checked)throw Error('new database unavailable');
     use('local');
     if(!form.commands.checked||!form.peerUser.checked)throw Error('new shell unavailable');
     use('http');
     if(form.automation.checked||form.shared.checked||form.computerWide.checked)throw Error('connection opt-out lost')
    }
   click('settings:0');
   if($('#hostConnection'))throw Error('closed connection form retained');
   document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
   if(ui.settingsPage||!$('#settings').hidden||!$('.pair').checkVisibility({visibilityProperty:true}))throw Error('settings left the conversation covered');
   if($('#draft').value!=='native draft'||$('#sqlText').value!=='SELECT 731 AS n;')throw Error('appearance changed editor input');
   perform('detach');perform('detach');
   await until('DB window',()=>arrived.has('ready4'));
   click('tool:3');fill($('.terminalInput input'),'echo main');perform('detach');
   await until('terminal window',()=>arrived.has('ready3'));
   click('tool:1');
   // Synthetic events don't own OS pointer capture. Exercise the same
   // threshold, hit testing and native tear-off request at the panel body.
   const tab=$('[data-tab="1"]'),body=$('.workBody').getBoundingClientRect();
   tab.setPointerCapture=()=>{};
   for(const type of ['pointerdown','pointermove','pointerup']){
    tab.dispatchEvent(new PointerEvent(type,{bubbles:true,isPrimary:true,pointerId:12,
     clientX:body.x+50,clientY:type==='pointerdown'?body.y-12:body.y+80}))
   }
   await until('git window',()=>arrived.has('ready1'));
   if(document.querySelectorAll('[data-tab]').length!==3)throw Error('tab count');
   lifecycle.postMessage('return3');
   await until('bottom',()=>$('.work[data-side="bottom"] .terminalInput input')?.value==='echo child');
   lifecycle.postMessage('return4');
   await until('left',()=>$('.work[data-side="left"] .resultGrid')?.textContent.includes('731'));
   lifecycle.postMessage('return1');
   await until('close docking',()=>!desktop.out&&$('.work[data-side="right"] .gitPanel')&&ui.commit===1);
   if($('#draft').value!=='native draft'||$('.terminalInput input').value!=='echo child'||!$('.resultGrid').textContent.includes('731'))throw Error('handoff');
   if(document.querySelectorAll('[data-tab]').length!==6)throw Error('missing tabs');
   perform('dockMenu');click('combine');
   if(document.querySelectorAll('.work').length!==1)throw Error('combine failed');
   click('tool:4');click('dbNew');fill($('#sqlText'),'SELECT 812;');click('tear:4:1');
   await until('query child',()=>arrived.has('inner4'));
   click('tool:3');click('termPlus');click('termOpen:local');
   fill($('.terminalInput input'),'echo inner');perform('tear:3:'+terminalState().index);
   await until('shell child',()=>arrived.has('inner3'));
   lifecycle.postMessage('back3');
   await until('term return',()=>$('.terminalInput input')?.value==='echo back');
   lifecycle.postMessage('back4');
   await until('SQL return',()=>$('#sqlText')?.value==='SELECT 913;'&&$('.resultGrid')?.textContent.includes('913'));
   click('dbTab:0');if(!$('.resultGrid')?.textContent.includes('731'))throw Error('sibling result lost');
   perform('dockMenu');click('detachAll');
   await until('all tools detached',()=>desktop.allOut&&arrived.has('readyAll'));
   if(!$('.work .workBody')||$('[data-tab]')||!$('#draft'))throw Error('pinned task summary');
   lifecycle.postMessage('returnAll');
   await until('all tools returned',()=>!desktop.out&&document.querySelectorAll('[data-tab]').length===6);
   // Exercise the provider workspace without starting a model or touching a repository.
   {
    const original=state.current,uid=crypto.randomUUID(),rid='smoke-docking-files';
    const root={name:'sample',id:rid,branch:'main',level:4,path:'sample'};
    let t={...newSession('Sample',0,null,cur().p,0,root.name),uid,provider:'codex',localId:rid,draft:'draft'};
    const w={...newSession('Docs',1,state.sessions.length,t.p,0,root.name),uid:crypto.randomUUID(),parentUid:uid,provider:'claude',localId:rid,status:'완료'};
    t.team={phase:'done',members:[w.uid],goal:'Review'};
    t.messages=[{me:true,text:'Review',time:'12:01'},{teamPlan:true,text:'Plan',time:'12:02'}];
    localRoots.push(root);state.current=state.sessions.length;state.sessions.push(t,w);
    toolTray.select(0);lay().tool=0;lay().closed=true;render();
    {
     if(!$('.liveInspector .taskStep')||$('.sideBody .fileTree')||!$('.sessionEntry.selected')||
      !$('.compDock .dockLocation')?.textContent.includes('main'))throw Error('live layout '+[$('.work')?.dataset.active,!!$('.liveInspector .taskStep'),!!$('.sessionEntry.selected'),$('.compDock .dockLocation')?.textContent].join('/'));
     // Native WebView, fixture catalog, no CLI launch. Exercise the shipped
     // picker rather than directly changing the saved conversation.
     const initial=agentModels.codex;
     t.agentModel='sample-a';
     agentModels.codex=[{id:t.agentModel,name:'Sample A',efforts:['medium','high'],defaultEffort:'medium'},{id:'sample-b',name:'Sample B'}];
     const anchor=$('[data-go="codexModel"]');
     anchor.click();await until('effort picker',()=>$('.modelMenu [data-model="sample-a"]'));
     const menu=$('.modelMenu'),field=$('.strength input',menu),r=menu.getBoundingClientRect();
     const dock=$('.compDock').getBoundingClientRect();
     if(r.width>289||r.bottom>dock.top||field.max!=='2'||field.value!=='0'||t.effort)throw Error('model menu position or default');
     field.focus();field.value=2;field.dispatchEvent(new Event('input',{bubbles:true}));
     await until('chosen effort',()=>t.effort==='high'&&field.getAttribute('aria-valuetext')==='높음');
     $('[data-model="sample-b"]',menu).click();await until('no unsupported effort',()=>t.agentModel==='sample-b'&&$('.strength',menu).hidden&&!t.effort);
     $('[data-model="sample-a"]',menu).click();await until('per-model level',()=>t.effort==='high'&&!$('.strength',menu).hidden);
     skiffMenus.close(true);
     if(document.activeElement!==anchor||$('#draft').value!=='draft'||cur()!==t)throw Error('picker focus or draft');
     if(initial)agentModels.codex=initial;else delete agentModels.codex;
     delete t.agentModel;delete t.effort;delete t.efforts;refreshDock(t)
    }
    // This fixture has no registered directory. Once the host has checked
    // it, surface the actual warning instead of retaining a stale branch.
    await places.load(t);
    if(!$('.compDock .dockLocation')?.textContent.includes(places.label(places.of(t),root.branch)))throw Error('execution location after model change');
    {
     const sid=state.current;
     t.messages.push({crewId:'sample-crew',workerUid:w.uid,workerReport:{name:'Docs',worker:'W1',provider:'claude',status:'완료',reply:'sample'}});
     render();
     const line=$('.crewLine');
     if(!line?.querySelector('.crewName[data-go="session:'+(sid+1)+'"]'))throw Error('local worker link');
     line.querySelector('summary').click();
     line.querySelector('.crewList summary').click();
     if(cur()!==t||$('#draft').value!=='draft')throw Error('inspection redirects draft');
     line.querySelector('.crewName').click();
     if(cur()!==w)throw Error('open local worker');
     t.messages.pop();openSession(sid)
    }
    // Fold = tree only. Close = local view only. Neither operation stops a run.
    {
     const sid=state.current,count=state.sessions.length,fold=$('.activeProject .projectLink').dataset.go;
     const editor=$('#draft'),run={providerSessionId:crypto.randomUUID()},history=t.messages;
     t.run=run;t.status='실행 중';w.draft='worker draft';
     if($('.activeProject .workerToggle')||!$('.jobRow [data-go="session:'+(sid+1)+'"]'))throw Error('completed worker visibility');
     const pressed=$('.activeProject .sessionEntry');
     pressed.dispatchEvent(new PointerEvent('pointerdown',{button:0,bubbles:true}));
     w.status='실행 중';remoteUI.repaintTree();
     if(pressed!==$('.activeProject .sessionEntry')||!pressed.isConnected)throw Error('catalog refresh lost pointer target');
     if($('.activeProject .childWorker,.activeProject .workerToggle')||$('#draft')!==editor||state.current!==sid||
      !$('.liveInspector .taskRecord .jobRow')||w.draft!=='worker draft'||editor.value!=='draft')throw Error('worker activity displaced main or drafts');
     w.status='완료';remoteUI.repaintTree();
     if($('.activeProject .workerToggle'))throw Error('completed worker auto hide');
     click(fold);
     if($('.activeProject .sessionList')||$('.activeProject .projectLink').getAttribute('aria-expanded')!=='false'||$('#draft')!==editor)throw Error('active project fold');
     render();
     if($('.activeProject .sessionList')||$('#draft').value!=='draft')throw Error('project reopened on refresh');
     click(fold);
     if(!$('.activeProject .sessionEntry.selected')||!$('[data-go="closeSession"]'))throw Error('active project unfold');
     click('closeSession');
     if(hostStore.mirrored(closedViewKey))throw Error('closed session is a local view preference');
     if(!projectHome()||$('#draft')||$('.tree [aria-current="true"]')||$('.stage .work')||!$('.welcomeActions')||
        cur()!==t||state.sessions.length!==count||localStorage.getItem(closedViewKey)!==uid)throw Error('close session view');
     render();
     if(!projectHome()||t.run!==run||t.status!=='실행 중'||t.messages!==history||t.draft!=='draft')throw Error('closed session run');
     $('#history [data-go="new"]').click();
     if(dialog.open||!newChat.active()||document.activeElement!==$('#newChatText')||state.sessions.length!==count)throw Error('new chat screen');
     const typing=$('#newChatText');fill(typing,'first message');render();
     if($('#newChatText')!==typing||typing.value!=='first message')throw Error('new chat text replaced by a redraw');
     fill(typing,'');click('session:'+sid);
     if(newChat.active()||state.sessions.length!==count)throw Error('leaving a new chat');
     if(projectHome()||$('#draft').value!=='draft'||t.run!==run||t.messages!==history||localStorage.getItem(closedViewKey))throw Error('reopen session');
     openSession(sid+1);click('closeSession');
     if(!projectHome()||w.draft!=='worker draft'||t.draft!=='draft')throw Error('close worker');
     $('#history .welcomeActions [data-go^="session:"]').click();
     if(cur()!==w||$('#draft').value!=='worker draft'||state.sessions.length!==count)throw Error('reopen worker');
     delete t.run;t.status='대기';w.draft='';openSession(sid);
     if(localRoot(t)){
      if(!await archiveChat(t,false))throw Error('archive request');
      if(!projectHome()||hostStore.mirrored(archiveKey)||!$('.conversationArchive [data-go="session:'+sid+'"]')||$('.liveProjects [data-go="session:'+sid+'"]'))throw Error('archive chat');
      if(!await archiveChat(t,true))throw Error('restore request');
      openSession(sid);await chatMemory.ensure(t);
      if(!$('.liveProjects [data-go="session:'+sid+'"]')||t.messages!==history||t.draft!=='draft')throw Error('restore archived chat')
     }
    }
    // Reading layout inside a closed details forces a box in some WebViews.
    if($('.taskRecord').open||$('.jobRow').checkVisibility?.()===true)throw Error('finished worker not folded');
    $('.liveInspector .taskRecord>summary').click();
    if(!$('.taskRecord').open||$('.jobRow').checkVisibility?.()===false||!$('.jobRow').getBoundingClientRect().height)throw Error('finished worker not shown');
    $('.jobRow summary').click();
    if(cur()!==t||$('#draft').value!=='draft')throw Error('worker inspection changed recipient');
    if(!$('.jobRow[open] [data-go="session:'+(state.current+1)+'"]'))throw Error('worker link');
    const row=$('.jobRow summary');row.focus();
    const checkId=crypto.randomUUID();
    w.messages.push({text:'Request',activity:[{id:checkId,kind:'command'}]});
    approvalIds.add(checkId);refreshInspector();
    const request=$('.liveInspector .taskRequest');
    if(request?.dataset.go!=='ask:'+checkId||!request.textContent.includes('승인 대기')||
       !request.textContent.includes(root.name)||document.activeElement!==row)throw Error('worker request scope or focus');
    // A worker's request counts once, for its main conversation.
    if(waitingChats().length!==1||waitingChats()[0].key!==t.uid||$('.navRow.waiting.attn b')?.textContent!=='1')throw Error('waiting conversation count');
    approvalIds.delete(checkId);w.messages.pop();refreshInspector();
    if($('.liveInspector .taskRequest')||!$('.jobRow[open]')||document.activeElement!==row)throw Error('worker request resolved');
    if(inboxCount()||$('.navRow.waiting.attn'))throw Error('waiting conversation cleared');
    w.status='실행 중';agentEvent(w,{}, {note:'progress'});
    if(document.activeElement!==row||!row.isConnected||!row.textContent.includes('실행 중'))throw Error('worker focus');
    w.status='완료';
    // The two rows from the archive exercise may already be in SQLite.
    // Give the editable rendering fixture a separate identity. Keep its
    // mutable rows out of the immutable store until the fixture is removed.
    const saved=t;
    t={...saved,uid:crypto.randomUUID(),team:{...saved.team},storedCount:0,storedTime:'',batchRunning:true};
    state.sessions[state.current]=t;w.parentUid=t.uid;
    // Exercise a sliding window, prepend, updates to earlier content and in-place
    // selection through a shell refresh. The first 11 messages start offscreen.
    t.messages=Array.from({length:61},(_,i)=>({me:true,time:'12:00',text:'row-'+i}));
    render();
    const retained=$$('#history article')[20];
    if($$('#history article').length!==50||!retained.textContent.includes('row-31'))throw Error('history window');
    const lastUser=$$('#history article').at(-1),lastRequest=t.messages.at(-1);
    lastRequest.text='수정 <b>원문</b>';render();
    if(!lastUser.isConnected||$('.utter',lastUser).textContent!==lastRequest.text||$('.utter b',lastUser))throw Error('plain edit');
    lastRequest.sources='tools/sample.js';render();
    if(!$('#history .sourceNames')?.textContent.includes('sample.js'))throw Error('source added');
    delete lastRequest.sources;render();
    if($('#history .sourceNames'))throw Error('stale source');
    t.messages[40].text='edited';t.messages.push({text:'tail',time:'12:01'});render();
    if(!retained.isConnected||!$('#history').textContent.includes('edited')||$('#history').textContent.includes('row-11'))throw Error('history update');
    click('earlier');
    await until('history page',()=>$$('#history article').length===62);
    if($$('#history article')[31]!==retained||!$('#history').textContent.includes('row-0'))throw Error('history prepend');
    t.messages.at(-1).text='updated tail';render();
    if(!$('#history').textContent.includes('updated tail')||!retained.isConnected)throw Error('history tail');
    // Read a specific row while a different row streams. Cross-session
    // updates must not jump the viewport or send another session's draft.
    // WKWebView may suspend animation frames behind a locked screen.
    // Force layout on the timer path and run the same scroll/anchor assertions.
    const settle=()=>new Promise(done=>{
     let frame;
     const timer=setTimeout(()=>{
      cancelAnimationFrame(frame);document.body.getBoundingClientRect();done()
     },1000);
     frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(()=>{clearTimeout(timer);done()})})
    });
    const port=$('#history'),stream=t.messages.at(-1);
    Object.assign(stream,{text:'',streaming:true,runId:crypto.randomUUID()});
    render();retained.scrollIntoView({block:'start'});await settle();rememberHistory();
    const before=readingAnchor(port);
    if(following(port)||!before)throw Error('history did not scroll '+[port.clientHeight,port.scrollHeight,port.scrollTop,retained.isConnected,retained.getBoundingClientRect().y]);
    Object.assign(stream,{text:'stream '.repeat(450),streamed:true});updateStream(t,stream);await settle();
    if($('.toLatest').hidden||!$('.toLatest').textContent.includes('새 답변')||!port.textContent.includes('stream'))throw Error('unread stream');
    state.current++;render();w.draft='worker draft';render();
    stream.text+='more';updateStream(t,stream);
    if($('#history').textContent.includes('stream')||$('#draft').value!=='worker draft')throw Error('cross-session update');
    if($('#history')!==port||$('#history').dataset.sid!==String(state.current))throw Error('task scrollport replaced');
    state.current--;render();await settle();
    const after=readingAnchor($('#history'));
    if(after?.row!==before.row||Math.abs(after.dy-before.dy)>3||$('#draft').value!=='draft')throw Error('anchor restore '+JSON.stringify([before,after]));
    {
     const pair=port.closest('.pair'),inner=port.firstElementChild;
     finishSwitch();
     const widths=()=>[port.clientWidth,pair.querySelector('.workBody').clientWidth].join('/');
     const readingWidth=widths();
     const burst=()=>{
      switchingHistory(inner);switchingHistory(inner);
      if(!pair.classList.contains('switchingSessions'))throw Error('rapid navigation surface');
      if(widths()!==readingWidth)throw Error('layout shifted while switching')
     };
     burst();
     port.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:-32}));
     if(pair.classList.contains('switchingSessions')||getComputedStyle(port).overflowY!=='auto')throw Error('first wheel blocked');
     burst();
     port.dispatchEvent(new KeyboardEvent('keydown',{key:'PageUp',bubbles:true}));
     if(pair.classList.contains('switchingSessions'))throw Error('first keyboard scroll blocked');
     burst();
     await until('normal scrolling after navigation',()=>!pair.classList.contains('switchingSessions'));
     if(widths()!==readingWidth||readingAnchor(port)?.row!==before.row)throw Error('navigation changed reading position')
    }
    click('latest');await settle();
    if(!following($('#history'))||!$('.toLatest').hidden){
     const el=$('#history');
     throw Error('latest '+[el.scrollTop,el.alignedTop,el.scrollHeight-el.clientHeight,readingPositions.get(t.uid)?.end,$('.toLatest').hidden])
    }
    delete stream.streaming;delete stream.streamed;
    stream.log='long-tool-result '.repeat(1500);render();
    if($('#history').textContent.includes('long-tool-result'))throw Error('eager log');
    $('#history [data-lazy] summary').click();
    await until('lazy log',()=>$('#history').textContent.includes('long-tool-result'));
    const initial=t.draft;
    liveRuns.set(t.uid,{id:stream.runId,root:rid});
    // An older host leaves the queue to this window. queue-smoke.js has the other case.
    const hosted=hostQueue.on;hostQueue.on=()=>false;
    try{
     for(const value of ['queue A','queue B']){t.draft=value;await submitLive(t)}
     if(t.queue.length!==2||t.draft||w.queue.length||w.draft!=='worker draft'||queueReason(t))throw Error('queue ownership');
     changeQueue(t,'up',t.queue.at(-1));changeQueue(t,'edit',t.queue[0],'edited message');
     const head=t.queue[0];
     if(!queuedHead(t,head)||head.text!=='edited message')throw Error('queue rank or edit');
     planSessions.add(t.uid);
     if(queuedHead(t,head)||!queueReason(t))throw Error('queue scope');
     planSessions.delete(t.uid);
     changeQueue(t,'delete',t.queue[1]);await restoreQueued(t,head);
     if(t.queue.length||t.draft!=='edited message')throw Error('queue restore')
    }finally{hostQueue.on=hosted;liveRuns.delete(t.uid);planSessions.delete(t.uid);t.draft=initial;w.draft=''}
    historyLimits.delete(t.uid);
    t.team.phase='working';w.workerWaiting=true;
    const changed=n=>({counts:[0,n,0],partial:false,rows:Array.from({length:n},(_,i)=>({path:'src/file-'+i+'.js',kind:'modified'}))});
    const none={runId:'none',text:'hello',workspaceChanges:{counts:[0,0,0],rows:[],partial:false}};
    const limited={runId:'limited',text:'ran',workspaceChanges:{counts:[0,0,0],rows:[],partial:true}};
    if(changeSummary(none)||changeSummary(limited)||changeSummary({runId:'x'}))throw Error('empty change summary');
    if(!changeSummary({...limited,activity:[{id:'c',command:'build'}]}).includes('변경 확인 제한'))throw Error('limited change summary');
    const shown=n=>{const box=document.createElement('div');box.innerHTML=changeSummary({runId:'fold'+n,workspaceChanges:changed(n)},'smoke');return box.firstElementChild.open};
    if(!shown(1)||!shown(4)||shown(5))throw Error('change summary fold');
    const currentFiles=inspectorFiles([{runId:'sample',workspaceChanges:changed(3)}],'',true);
    if(!currentFiles.includes('file-2.js')||currentFiles.includes('changeSummary')||!currentFiles.includes('mode:3'))throw Error('current files');
    if(inspectorFiles([none],'',true)||!inspectorFiles([{workspaceChanges:changed(5)}],'',false).includes('changeSummary'))throw Error('empty or many files');
    if($('.liveInspector [data-go^="localModeSet:"]'))throw Error('duplicated permission controls');
    const chatBefore=cur(),draftBefore=chatBefore.draft,groupsBefore=JSON.stringify(state.repoGroups);
    $('.projectHeading [data-go="localCreate"]').click();
    if(!$('.chat>#projectPage [data-go="localAdd"]')||!$('.projectTab.selected')||ui.settingsPage||dialog.open||!$('.tree').offsetWidth||$('.work'))throw Error('project tab from explorer');
    if(!$('#projectPage [data-go="localManifest"]')||$('#projectPage #projectTitle')||$('#projectPage [data-go="localSave"]'))throw Error('choose repositories before details');
    const mock={id:'preview',name:'workspace',path:'example/workspace',registered:false,level:4};
    addProjectFolders(projectEdit,{picked:[mock.id],repos:[mock],name:mock.name,token:'preview'});
    if($('#projectTitle')?.value!==mock.name||document.activeElement!==$('#projectTitle'))throw Error('project name from folder');
    if($('#projectPage [data-mcp],#projectPage [data-skills],#projectPage [data-roles]'))throw Error('new projects should not require role or tool setup');
    $('#projectTitle').value='my project';render();
    if($('#projectTitle')?.value!=='my project'||!$('#projectPage [data-go="localSave"]'))throw Error('project form lost on render');
    const second={...mock,id:'other',name:'other',path:'example/other'};
    addProjectFolders(projectEdit,{picked:[second.id],repos:[mock,second],name:'pair',token:'paired'});
    click('localLead:other');fill($('#projectTitle'),'my project');
    $('.chatTab .tabName').click();
    if($('#projectPage')||!$('.projectTab:not(.selected)')||cur()!==chatBefore)throw Error('hidden registration tab');
    $('.projectTab .tabName').click();
    if($('#projectTitle')?.value!=='my project'||projectEdit.ids.join()!=='other,preview'||!$('.repoDefault svg'))throw Error('restore registration tab');
    click('localReset');
    if($('#projectTitle')||!$('#projectPage [data-go="localAdd"]'))throw Error('reset folder selection');
    addProjectFolders(projectEdit,{picked:[mock.id],repos:[mock],name:mock.name,token:'second'});
    click('localCancel');
    if(projectEdit||$('#projectPage')||cur()!==chatBefore||cur().draft!==draftBefore||JSON.stringify(state.repoGroups)!==groupsBefore)throw Error('cancel project registration');
    await localAction('localCreate');
    $('.chatTab .tabName').click();
    if($('#projectPage')||cur()!==chatBefore)throw Error('back to conversation');
    $('.projectTab [data-go=localCancel]').click();
    if($('.projectTab')||registrationDraft)throw Error('close background registration');
    {
     const host=localHost(),command=host.command,requests=[],grants=[];
     host.command=async(kind,args)=>{
      if(kind==='environment'){
       grants.push(args);
       return {prepare:'',approved:true,workers:true,keep:false,resources:[],folders:[],...args}
      }
      if(!['projectMcp','projectSkills','projectRoles'].includes(kind))return command(kind,args);
      requests.push(args);
      if(args.op==='save')return {versions:{[rid]:'next'},mcpVersions:{[rid]:'server'},skillVersions:{[rid]:'skill'}};
      if(kind==='projectRoles')return {projects:[{project:rid,version:'',shared:false,profiles:[],mcp:[],skills:[]}]};
      if(kind==='projectSkills')return {projects:[{project:rid,version:'',managed:false,shared:false,pins:[],catalog:{
       entries:Array.from({length:12},(_,i)=>({key:'doc'+i,revision:'one',name:i===6?'코드 검토':'Skill '+i,source:'shared',scope:'user'}))}}]};
      return {projects:[{project:rid,version:'',managed:false,shared:false,pins:[],catalog:{
       entries:[{key:'demo',revision:'one',name:'Example',target:'node',source:'claude',scope:'project',transport:'stdio'}]}}]}
     };
     try{
      projectEdit={editing:true,id:rid,name:'Sample',ids:[rid],caps:{},roles:{}};
      projectEditor();
      const panel=$('#projectPage [data-mcp]');
      if(!panel||panel.open||requests.length)throw Error('MCP settings should be lazy');
      panel.querySelector('summary').click();
      const field=name=>panel.querySelector('[data-mcp-field="'+name+'"]');
      await until('MCP settings',()=>field('mode'));
      const change=(name,value)=>{const el=field(name);el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}))};
      change('mode','pick');change('role0','worker');
      if(field('role0')!==document.activeElement||panel.scrollWidth>panel.clientWidth+1)throw Error('MCP role focus or width');
      const skills=$('#projectPage [data-skills]');
      if(!skills||skills.open||requests.length!==1)throw Error('skills must load independently');
      skills.querySelector('summary').click();
      await until('skills search',()=>skills.querySelector('[data-skill-search]'));
      const search=skills.querySelector('[data-skill-search]');
      const shown=()=>[...skills.querySelectorAll('.skillList label')].filter(el=>!el.hidden);
      search.focus();search.value='없는 항목';search.dispatchEvent(new Event('input',{bubbles:true}));
      if(shown().length||!skills.querySelector('[data-no-skills]').textContent)throw Error('empty skill search');
      search.value='검토';search.dispatchEvent(new Event('input',{bubbles:true}));
      if(search!==document.activeElement||shown().length!==1||!shown()[0].offsetHeight||skills.querySelector('[data-no-skills]').textContent)throw Error('skills search or focus');
      const role=shown()[0].querySelector('select');
      role.value='both';role.dispatchEvent(new Event('change',{bubbles:true}));
      if(shown().length!==1||document.activeElement!==shown()[0].querySelector('select')||skills.scrollWidth>skills.clientWidth+1)throw Error('skill role or width');
      const profiles=$('#projectPage [data-roles]');
      if(!profiles||profiles.open||requests.length!==2)throw Error('role settings should be lazy');
      profiles.querySelector('summary').click();
      const add=()=>profiles.querySelector('[data-role-action=add]'),entry=k=>profiles.querySelector('[data-role-field="'+k+'"]');
      await until('worker role',add);add().click();
      if(entry('name')!==document.activeElement)throw Error('role focus');
      fill(entry('name'),'검토');fill(entry('task'),'회귀 확인');
      for(const k of ['mcp','skills']){
       entry(k).value='pick';entry(k).dispatchEvent(new Event('change',{bubbles:true}));
       entry(k+'0').click()
      }
      if(profiles.scrollWidth>profiles.clientWidth+1)throw Error('profile width');
      await projectAssignments.save(projectEdit);
      const saved=requests.at(-1).mcp[0],guide=requests.at(-1).skills[0],profile=requests.at(-1).projects[0].profiles[0];
      if(requests.length!==4||!saved.managed||saved.shared||saved.picks[0].role!=='worker'||projectAssignments.pending(projectEdit))throw Error('MCP settings assignment');
      if(guide.shared||guide.picks[0].key!=='doc6'||guide.picks[0].role!=='both')throw Error('skill assignment');
      if(profile.name!=='검토'||profile.task!=='회귀 확인'||profile.mcp.join()!=='demo'||profile.skills.join()!=='doc6')throw Error('profile and grants');
      const env=$('#projectPage [data-environments]'),fieldOf=name=>env.querySelector('[data-env="'+name+'"]');
      if(!env||env.open||grants.length)throw Error('environment settings must be lazy');
      env.querySelector('summary').click();
      await until('environment',()=>fieldOf('prepare'));
      if(fieldOf('workers').offsetHeight)throw Error('empty setup should have no worker switch');
      fill(fieldOf('prepare'),'node prepare.cjs');
      if(!fieldOf('workers').checked||!fieldOf('workers').offsetHeight||env.scrollWidth>env.clientWidth+1)throw Error('worker scope display');
      fieldOf('workers').click();
      await projectEnvironments.act('command',rid);
      if(grants.length!==2||grants[1].workers!==false||grants[1].prepare!=='node prepare.cjs'||projectEnvironments.pending(projectEdit))throw Error('worker setup scope');
     }finally{host.command=command;closeProjectPage();render()}
    }
    // Replies without a change count neither as rows nor as pages.
    t.messages=[...Array.from({length:25},(_,n)=>[{runId:'prev'+n,text:'change',workspaceChanges:changed(1)},{...none,runId:'none'+n}]).flat(),
     {me:true,text:'Request '.repeat(30)},...Array.from({length:8},(_,n)=>({teamPlan:true,text:'plan',time:'12:0'+n}))];
    t.team.goal=t.messages[50].text;render();
    if(!$('.teamStrip [data-go="team:cancel"]')?.textContent.includes('전체 작업 중단')||/워커 \d+명/.test($('.teamStrip').textContent))throw Error('cancel scope');
    if($$('.liveInspector .changeSummary').length||$$('.liveInspector .taskStep').length!==6)throw Error('history window');
    if(!$('.liveInspector .taskRecord').open)$('.liveInspector .taskRecord>summary').click();
    if(!$('.liveInspector .taskFlow').closest('details').open||cur()!==t)throw Error('worker flow navigation');
    click('inspect:flow:older');if(!$('.taskFlow').textContent.includes('12:00'))throw Error('older flow');
    click('inspect:changes:newer');
    if($$('.liveInspector .changeSummary').length!==10)throw Error('lazy history');
    click('inspect:changes:older');click('inspect:changes:older');
    if($$('.liveInspector .changeSummary').length!==5)throw Error('oldest history');
    click('inspect:changes:close');
    if($('.liveInspector .changeSummary'))throw Error('collapsed history retained');
    t=saved;state.sessions[state.current]=t;w.parentUid=t.uid;w.workerWaiting=false;render();
    click('tool:5');
    if(!$('.work .fileTree'))throw Error('files not in tool panel');
    refreshFileTree(rid);
    await until('refreshed sample tree',()=>$('.work .fileTree [data-go="localPreview:README.md"]'));
    perform('detach');
    await until('file reference from child',()=>arrived.has('ready5')&&t.draft.includes('README.md'));
    lifecycle.postMessage('return5');
    await until('file docking',()=>!desktop.out&&$('.work[data-active="5"]'));
    if(!$('#draft').value.startsWith('draft @')||w.draft)throw Error('reference destination');
    forgetTrees(rid);localRoots=localRoots.filter(x=>x!==root);
    state.current=original;state.sessions.splice(-2);toolTray.select(0);lay().tool=0;render()
   }
   // The native store must survive cold reads and an old snapshot arriving
   // after a family is permanently removed. Only use this disposable fixture.
   {
    const original=state.current,sid=state.sessions.length,uid=crypto.randomUUID();
    const t={...newSession('Archive check',0,null,cur().p,0,''),uid,provider:'codex',draft:'preserve'};
    const w={...newSession('Completed',1,sid,t.p,0,''),uid:crypto.randomUUID(),parentUid:uid,provider:'claude',status:'완료'};
    t.messages=Array.from({length:124},(_,i)=>({me:!(i%2),time:'12:00',text:i===3?'stored 찾기':'history '+i,runId:'pair-'+Math.floor(i/2)}));
    t.messages[5].steers=[{id:'now',status:'delivered',text:'지시 검색 예시'}];
    w.messages=[{text:'worker history'}];
    state.sessions.push(t,w);openSession(sid);
    await chatMemory.settle();await chatMemory.settle();
    const stale=localStorage.getItem(storageKey);
    if(t.storedCount!==124||JSON.parse(stale).sessions[sid].messages.length||w.messages.length||w.storedCount!==1)
     throw Error('native transcript store '+[t.storedCount,w.storedCount,w.messages.length]);
    // Resolve a cold main page after navigation back to a worker. No
    // message, focus, draft or inspector may be borrowed by the worker.
    {
     const host=localHost(),command=host.command;
     let release,calls=0;
     const gate=new Promise(done=>{release=done});
     w.draft='separate worker';
     openSession(sid+1);await chatMemory.ensure(w);
     chatMemory.forget(t.uid);
     try{
      host.command=(kind,args)=>{
       if(kind==='transcript'&&args.op==='page'&&args.session===uid){
        calls++;return gate.then(()=>command(kind,args))
       }
       return command(kind,args)
      };
      chatMemory.prepare(t);openSession(sid);
      if(calls!==1||$('#draft').value!=='preserve'||!$('#history .historyInner').renderedRows.has('loading'))
       throw Error('pending page or duplicate navigation read');
      openSession(sid+1);await chatMemory.ensure(w);
      const editor=$('#draft'),task=$('.liveInspector');
      editor.focus();editor.setSelectionRange(3,6);
      release();await chatMemory.ensure(t);
      if(cur()!==w||document.activeElement!==editor||editor.selectionStart!==3||editor.selectionEnd!==6||
         editor.value!==w.draft||$('.liveInspector')!==task||!$('#history').textContent.includes('worker history')||
         $('#history').textContent.includes('history 123'))throw Error('stale transcript after navigation');
      openSession(sid);await chatMemory.ensure(t);
      if(calls!==1||$('#draft').value!==t.draft||!$('#history [data-row="123"]'))throw Error('warm page reuse')
     }finally{release();host.command=command;w.draft=''}
    }
    if(!await archiveChat(t,false)||!projectHome()||t.messages.length||!isArchived(t))throw Error('archive eviction');
    search();fill($('#query'),'stored 찾기');
    const hit='storedHit:'+sid+':3';
    await updateHits();
    if($('#hits [data-go="'+hit+'"]'))throw Error('default exposed archive');
    const archiveFilter=$('[data-select="project"]');
    const archived=Array.from(archiveFilter.options).find(o=>o.textContent==='대화 보관함');
    if(!archived)throw Error('no archive filter');
    archiveFilter.value=archived.value;
    archiveFilter.dispatchEvent(new Event('change',{bubbles:true}));
    if(!ui.searchIndex.groups[ui.project]?.archive)throw Error('cannot enable archive');
    await until('search stored messages',()=>$('#hits [data-go="'+hit+'"]'));
    click(hit);
    await until('open result',()=>cur()===t&&$('#history [data-row="3"]')?.textContent.includes('stored 찾기'));
    if(t.draft!=='preserve'||!isArchived(t))throw Error('viewing an archive must not mutate it');
    if(!$('#history .findSlice')||t.messages.length>chatMemory.PAGE)throw Error('search loaded the intervening transcript');
    fill($('#findText'),'지시 검색 예시');
    await until('single matching instruction on the saved page',()=>$('#history [data-steer="now"]')&&
     $('#findBar small')?.textContent==='1/1'&&(!globalThis.CSS?.highlights||!globalThis.Highlight||
      Array.from(CSS.highlights.get('find-now')||[])[0]?.startContainer.parentElement.closest('[data-steer="now"]')));
    if(t.draft!=='preserve'||!isArchived(t)||t.messages.length>chatMemory.PAGE)throw Error('find changed the archived draft');
    perform('latest');closeSession();openSession(sid);
    await until('recent page',()=>$$('#history article').length===50);
    click('earlier');
    await until('second page',()=>$$('#history article').length===100);
    if(!$('#history [data-row="24"]')||!$('#history [data-row="123"]'))throw Error('absolute message indices');
    await conversations.remove(t);
    if(document.activeElement!==$('#choiceCancel')||!$('#choiceDescription').textContent.includes('워커 1명'))throw Error('delete scope');
    $('#choiceCancel').click();
    if(!isArchived(t)||cur()!==t)throw Error('cancel deletion');
    await conversations.remove(t);$('#choiceApply').click();
    await until('delete family',()=>state.sessions[sid].deleted&&state.sessions[sid+1].deleted&&projectHome());
    await hostStore.refresh();
    const old=await localHost().command('put',{entries:[{key:storageKey,value:stale}]});
    if(!old.conflict||localStorage.getItem(storageKey).includes('Archive check')||localStorage.getItem(draftKey(uid))!==null)
     throw Error('stale view resurrected a removed chat');
    openSession(original)
   }
   // Use a legacy saved model index to catch incorrect labels without a login.
   {
    const original=state.current;
    for(const [provider,name] of Object.entries({codex:'Codex',claude:'Claude Code',antigravity:'Antigravity'})){
     const t={...newSession('Label',2,null,cur().p,0,'로컬 대화'),provider,uid:crypto.randomUUID()};
     state.sessions.push(t);state.current=state.sessions.length-1;render();
     if(!$('.compFoot .mark-'+provider)||!$('.welcome h2')?.textContent.includes(name)||$('#draft')?.placeholder!=='메시지 입력'||!$('#draft').getAttribute('aria-label')?.includes(name))throw Error(provider+' header');
     t.messages.push({model:2,text:'## 결과\n\n~~~js\nconst value = "<button>";\n~~~\n\n![image](https://example.invalid/a)\n\n<button data-go="stop">test</button>',time:'12:00'});render();
     const md=$('#history .markdown');
     const sample=document.createElement('div');
     sample.innerHTML=renderReply({text:'[view.ts](file:///example/src/view.ts#L8) [example](javascript:alert%281%29) <svg onload="run()"></svg>'});
     if(sample.querySelector('a,img,svg[onload]')||sample.querySelector('.mdPath span')?.textContent!=='view.ts:8')throw Error('file path disclosure');
     if(!md?.querySelector('h2')||!md.querySelector('.hljs-keyword')||md.querySelector('img,[data-go="stop"]')||
        md.querySelector('code').textContent!=='const value = "<button>";\n')throw Error('markdown safety or code text');
     click('wrapCode');
     if(!md.querySelector('.mdCode.wrapped'))throw Error('code wrap');
     if(!$('#history .sender .mark-'+provider)||!$('#draft').ariaLabel.includes(name)||$('#history .sender b')?.textContent!==name)throw Error(provider+' sender');
     state.current=original;state.sessions.pop()
    }
    render()
   }
   // Exercise the actual WebView event loop without sending any RPC to a paired host.
   {
    const host=localHost(),command=host.command;
    const events=[],push=(run,body)=>events.push({seq:events.length+1,run,body});
    push('a',{prompt:'Test',provider:'claude'});
    push('a',{approval:{kind:'command',id:'one',command:'sample'}});
    push('b',{prompt:'worker',worker:{label:'W1'}});
    push('b',{question:{id:'two',questions:[{id:'q1',question:'Question?',isSecret:true}]}});
    let failure='',answers=[];
    host.command=async(op,args)=>{
     if(op!=='remote'||args.id!=='sample-peer')return command(op,args);
     if(failure)throw Error(failure);
     if(args.request.op==='answer')answers.push(args.request);
     return {start:1,events:events.filter(e=>e.seq>args.request.from)}
    };
    try{
     await remoteUI.view({host:'Sample',peer:'sample-peer',scope:'p:sample',name:'Example',provider:'claude',id:'smoke',start:1});
     if(!$('#peerTasks').textContent.includes('답변 대기')||!$('#peerTasks').textContent.includes('승인 대기'))throw Error('remote needs');
     click('peer:locate:1');
     const a=$('#peerQ1-0');fill(a,'unsent');a.setSelectionRange(2,4);
     push('a',{resolved:{id:'one'}});push('b',{delta:'stream'});
     await until('receive events',()=>remoteUI.current().seq===6);
     if(document.activeElement!==a||a.value!=='unsent'||a.selectionStart!==2||$('#peerTasks').textContent.includes('승인 대기'))throw Error('remote input focus');
     const previous=$('#peerLog article.reply');
     push('b',{delta:'-more'});
     await until('append delta',()=>remoteUI.current().seq===7);
     if($('#peerLog article.reply')!==previous||!$('#peerLog').textContent.includes('stream-more')||remoteUI.current().rows.length!==2)throw Error('incremental shared conversation');
     render();await remoteUI.current().ready;
     if($('#peerQ1-0')?.value!=='unsent'||document.activeElement!==$('#peerQ1-0'))throw Error('remount input');
     failure='remote_offline: test';await remoteUI.mount();
     if(!$('#peerTools .toolPlace.gold')?.textContent.includes('연결 끊김')||!$('#peerLog').childElementCount||!$('#peerDraft').readOnly)throw Error('disconnect');
     await remoteUI.action('answer:1:reply');
     if(answers.length)throw Error('offline action');
     failure='';await remoteUI.mount();await remoteUI.action('answer:1:reply');
     if(answers.length!==1||answers[0].approval!=='two'||answers[0].run!=='b'||answers[0].decision.answers.q1[0]!=='unsent')throw Error('response routing');
     failure='페어링과 공유 권한을 확인하세요.';await remoteUI.mount();
     if($('#peerLog').childElementCount||remoteUI.current().turns||remoteUI.current().rows||remoteUI.current().pending)throw Error('revoked room');
    }finally{remoteUI.leave();host.command=command;render()}
   }
   // A paired conversation queues, steers and reviews through the same parts
   // as a local one. This host lives in memory and never opens a connection.
   {
    const host=localHost(),command=host.command,mode=lay().mode,way=state.sendWay;
    const id=crypto.randomUUID(),events=[],asked=[],push=(run,body)=>events.push({seq:events.length+1,run,body});
    let active=null,runs=0,down=false,late=false;
    const begin=prompt=>{active='peer-run-'+ ++runs;push(active,{prompt,provider:'claude'});return active};
    const end=(error=null)=>{const run=active;active=null;push(run,{done:error?{error}:{result:{text:'answer '+runs}}})};
    const files=[{path:'src/app.js',change:'M',added:1,removed:1,mark:'m1'},{path:'old.js',change:'D',added:0,removed:1,mark:'m2'}];
    const git=r=>r.action==='review'?{files:r.scope==='last'?[]:files,added:1,removed:2,base:'HEAD',baseId:'0123456789'}:
     r.action==='reviewPatch'?{patches:r.paths.map(path=>({path,text:'@@ -1,2 +1,2 @@\n same\n-before\n+after\n'}))}:{stamp:'s'};
    let scopeArgs;
    const scopeRoot={name:'fixture',id:'scope-fixture',branch:'main',level:4,path:'sample'};
    const inherited='p:'+scopeRoot.id;
    localRoots.push(scopeRoot);
    const shared={scope:'p:sample',name:'Paired',repo:'sample',provider:'claude',id,start:7,session:true,gitRead:true,composer:{rev:'v1',mode:4,cap:4,plan:false,model:'sample'}};
    host.command=async(op,args)=>{
     // Messages wait only for a computer that is paired.
     if(op==='remote'&&args.op==='status'){const st=await command(op,args);return {...st,excluded:[inherited],devices:{...st.devices,'peer-key':{name:'Sample',computer:true,excluded:['p:hidden']}},peers:{...st.peers,'sample-peer':{name:'Sample',pk:'peer-key'}}}}
     if(op==='remote'&&args.op==='scope'){scopeArgs=args;return {}}
     if(op!=='remote'||args.id!=='sample-peer')return command(op,args);
     if(down)throw Error('remote_offline: test');
     const r=args.request;
     if(r.op==='list')return r.since!=null?new Promise(()=>{}):{revision:1,live:1,targets:[],rooms:[shared]};
     if(r.session!==id||r.start!==7)throw Error('wrong conversation');
     if(r.op==='sync')return {start:7,events:events.filter(e=>e.seq>r.from),history:[],historyAfter:0};
     asked.push(r);
     if(r.op==='projectTool'&&r.action==='list')return {connections:['local','postgres'].map(driver=>({driver,name:driver,id:driver,environment:'dev'}))};
     if(r.op==='gitRead')return git(r.request);
     if(r.op==='turn')return {accepted:true,run:begin(r.prompt)};
     if(r.op==='cancel'){end('stopped');return {ok:true}}
     if(late){late=false;end();throw Error('실행이 종료됐습니다.')}
     push(r.run,{steer:{id:r.id,text:r.prompt,status:'sent',remote:true}});return {ok:true}
    };
    const sent=op=>asked.filter(r=>r.op===op).map(r=>r.prompt),queued=()=>$$('#pendingQueue .queueRow>.cut').map(e=>e.textContent);
    const say=async text=>{fill($('#peerDraft'),text);await remoteUI.action('send')};
    // The send button names what it does; the menu beside it changes that.
    const shownWay=()=>$('.sendSplit')&&$('.sendIcon.wide').innerText.trim();
    const pick=label=>{click('peer:dockWays');const rows=$$('.selectMenu .menuRows button'),names=rows.map(b=>b.textContent);rows.find(b=>b.textContent===label).click();return names.join()};
    const need=(ok,what)=>{if(!ok)throw Error('paired '+what+' '+JSON.stringify({queue:queued(),turns:sent('turn'),way:shownWay()}))};
    try{
     state.sendWay='Queue';lay().mode=0;
     await remoteUI.refresh();
     await remoteUI.open();
     need(!dialog.open&&$$('#peerRooms .computerRow').length===1&&$('#peerRooms').textContent.includes('양방향'),'single paired machine');
     click('peer:options:sample-peer');
     need($('.selectMenu [data-go="peer:scope:peer-key"]')&&$('.selectMenu [data-go="peer:alias:sample-peer"]'),'device menu');
     skiffMenus.close();
     await remoteUI.action('scope:peer-key');
     need($('#computerPage [data-scope="'+inherited+'"]')?.disabled,'inherited scope disabled');
     $('#peerFileRead').click();
     await remoteUI.action('apply:peer-key');
     need(scopeArgs?.fileRead&&scopeArgs.excluded.join()==='p:hidden'&&!scopeArgs.edited.length&&scopeArgs.gitRead===undefined,'save only edited scope');
     await remoteUI.action('confirm:forget:sample-peer');
     need(!dialog.open&&$('#computerPage [data-go="peer:forget:sample-peer"]')&&$('#computerPage').innerText.includes('상대 기기'),'connection removal direction');
     leaveSettings();
     await remoteUI.view({...shared,host:'Sample',peer:'sample-peer',live:true});
     need(!shownWay(),'choice without a turn');
     for(const tool of ['sql','shell']){
      const pane=document.createElement('section');document.body.append(pane);
      try{
       await remoteUI.mountDirect({...shared,peer:'sample-peer',directTools:true,borrowed:true,tool},pane);
       const input=pane.querySelector('textarea'),run=pane.querySelector('.pgActions .act');
       const key=(el,key)=>el.dispatchEvent(new KeyboardEvent('keydown',{key,ctrlKey:key==='Enter',bubbles:true,cancelable:true}));
       fill(input,'sample');
       for(const target of [input,run]){
        key(input,'Enter');need(run.textContent.includes('이번만'),'armed '+tool);
        key(target,'Escape');need(!run.textContent.includes('이번만')&&input.value==='sample','cancel '+tool)
       }
       need(!asked.some(q=>q.op==='projectTool'&&q.action!=='list'),'no unintended execution')
      }finally{pane.remove()}
     }
     await say('first');await until('paired turn',shownWay);
     need(shownWay()==='대기열에 추가'&&pick('대기열')==='바로 반영,대기열,중단 후 실행'&&shownWay()==='대기열에 추가','ways');
     await say('second');await say('third');await until('paired queue',()=>queued().length===2);
     need(!$('#peerDraft').value&&sent('turn').join()==='first','queue');
     click('peer:q:up:1');await until('paired order',()=>queued()[0]==='third');
     click('peer:q:edit:0');fill($('#peerEditQueue textarea'),'third edited');$('#peerEditQueue').requestSubmit();
     await until('paired edit',()=>queued()[0]==='third edited'&&!dialog.open);
     pick('바로 반영');need(shownWay()==='바로 반영','chosen way');await say('steered');
     await until('paired steer',()=>$('#peerLog .steered')?.textContent.includes('전달 중'));
     push(active,{steer:{id:asked.findLast(r=>r.op==='steer').id,status:'delivered'}});
     await until('paired steer outcome',()=>$('#peerLog .steered')?.textContent.includes('실행 중 반영됨'));
     late=true;await say('too late');
     await until('late instruction runs next',()=>sent('turn').at(-1)==='too late'&&queued().join()==='third edited,second');
     need($$('#peerLog .steered').length===1,'late instruction shown as delivered');
     // A lost connection keeps the list, and a stopped turn holds it.
     down=true;await remoteUI.mount();need(queued().length===2&&$('#peerDraft').readOnly,'queue while offline');
     down=false;await remoteUI.mount();
     await until('paired reconnect',()=>$('#peerControl [data-go="peer:cancel"]'));
     await remoteUI.action('cancel');await until('held queue',()=>$('#pendingQueue [data-go="peer:q:next"]'));
     need(sent('turn').length===2,'queue after a stop');
     click('peer:q:next');await until('continued queue',()=>sent('turn').at(-1)==='third edited'&&shownWay());
     pick('중단 후 실행');await say('urgent');
     await until('interrupting message',()=>sent('turn').at(-1)==='urgent'&&queued().join()==='second'&&shownWay());
     end();await until('queue goes on',()=>sent('turn').at(-1)==='second'&&!queued().length);
     end();await until('all done',()=>!shownWay());
     // Review: the same view, read from the paired computer.
     await until('paired change count',()=>$('#reviewCount .reviewCount'));
     click('mode:3');await until('paired review',()=>$('.reviewLive .rvLine.add'));
     need($('#history').hidden&&$$('.rvFiles>article').length===2&&$$('.rvSide .rvFile').length===2,'review layout');
     need(asked.filter(r=>r.op==='gitRead').every(r=>!['project','worker','session'].some(k=>k in r.request)),'review scope');
     for(const [text,row] of [['one','.rvLine.add'],['two','.rvLine.remove']]){
      $('.rvFiles>article '+row+' .rvNum').click();fill($('#reviewNote'),text);click('review:save');
      await until('paired comment',()=>$$('#peerNotes .rvChip').some(el=>el.textContent.includes(text)))
     }
     click('showChat');need(!$('.reviewLive')&&!$('#history').hidden&&$$('#peerNotes .rvChip').length===2,'comments beside the conversation');
     await say('please fix');
     await until('comments sent',()=>!$('#peerNotes .rvChip'));
     need(/please fix[\s\S]*src\/app\.js[\s\S]*one[\s\S]*two/.test(sent('turn').at(-1)),'comments in the message');
     push(active,{files:{counts:[0,1,0],rows:[{path:'src/app.js',kind:'modified',tracked:true}]}});end();
     await until('paired change summary',()=>$('#peerLog details[open]')?.textContent.includes('app.js'))
    }finally{localRoots=localRoots.filter(r=>r!==scopeRoot);remoteUI.leave();host.command=command;await remoteUI.refresh();lay().mode=mode;state.sendWay=way;render()}
   }
   const mixedTest=false;
   if(mixedTest){
    const original=state.current,fixture=action=>sourceApi('local_projects',{action});
    const roots=await fixture('fixture');
    try{
     await refreshRoots();render();click('localCreate');
     for(const r of roots)$('#projectPage').querySelector('[data-go="localAttach:'+r.id+'"]').click();
     fill($('#projectTitle'),'Mixed');
     fill($('#projectCommand'),'node probe.js');click('localSave');newChat.choose('agent','codex');newChat.create();
     const s=cur();setMode(s,4);render();
     const goal=s.draft='Verify three separate repository outputs. Whitespace at the end of files is allowed.';
     const slots=['codex','claude','antigravity'],token=crypto.randomUUID().slice(0,10);
     const tasks=[
      'Create only route.txt with the single word route. Verify it. Report the route name and include the handoff token '+token+' in the reply only, not the file.',
      'Read the handoff token from the previous worker report. Create only page.txt containing page. Verify it. Include the exact handoff token and both route and page names in your reply only.',
      'From the previous report get the token and route and page names. Create only contract.txt containing route:page. Verify the file. Include the exact handoff token only in your reply.'
     ];
     const team=s.team={goal,slots,tasks,models:[modelOf(s),'haiku','gemini-4-neon-high'],edges:dependencyGraph([{}, {dependsOn:[1]}, {dependsOn:[2]}]),isolated:true,repoIds:[roots[1].id,roots[0].id,roots[2].id]};
     await runTeam(s,team,teamScope(s));
     const workers=team.members?.slice(0,3).map(uid=>state.sessions.find(t=>t.uid===uid))||[];
     if(team.phase!=='done'||workers.length!==3||workers.some((w,i)=>w.provider!==slots[i]||w.status!=='완료'||!w.assignmentReport?.reply.includes(token))||
        team.integration?.code!==0||!team.integration.stdout.includes('contract passed')||team.batches.length!==3||
        !team.batches.every(b=>b.cleanup?.removed.length===2)||!await fixture('fixtureMulti'))
      throw Error('mixed '+team.phase+' '+team.error+' '+JSON.stringify(team.integration)+' '+workers.map(w=>w.provider+' '+w.status+' '+w.assignmentReport?.reply?.slice(-130)))
    }finally{await fixture('fixtureEnd');await refreshRoots();openSession(original)}
   }
   const sequentialTest=false;
   const multiTest=false;
   if(multiTest){
    const original=state.current,fixture=action=>sourceApi('local_projects',{action});
    const roots=await fixture('fixture');
    try{
     await refreshRoots();render();
     click('localCreate');
     for(const r of roots)$('#projectPage').querySelector('[data-go="localAttach:'+r.id+'"]').click();
     fill($('#projectTitle'),'Multi');
     fill($('#projectCommand'),'node probe.js');
     click('localSave');newChat.choose('agent','codex');newChat.create();
     const main=cur();
     if(projectFor(main)?.roots.length!==2)throw Error('multiple repository registration');
     setMode(main,4);render();
     fill($('#draft'),sequentialTest?'Create exactly two tasks in isolated git worktrees, both isolated=true with automatic merge. Backend first creates only route.txt containing route and reports the route name. Frontend must wait for that result using dependsOn [1], then creates only page.txt containing page. Trailing newlines allowed. Verify locally.': 'Delegate two independent changes to parallel workers using isolated git worktrees and automatic local merge. The frontend worker creates only page.txt containing page. The backend worker creates only route.txt containing route. Allow optional final newlines in each. Verify each file in its own repository.');click('send');
     let parallel=false,asked=false;
     for(let i=0;i<4000&&teamBusy(main);i++){
      if(main.team.phase==='working'){
       const tasks=state.sessions.filter(t=>main.team.members.includes(t.uid));
       if(tasks.filter(running).length>=2)parallel=true;
       if(sequentialTest&&!asked&&tasks.some(t=>t.workerWaiting)&&tasks.some(running)){
        asked=true;fill($('#draft'),'Which task is waiting? Briefly answer.');click('send')
       }
      }
      await pause(100)
     }
     const sequenceOK=sequentialTest?!parallel&&asked&&main.messages.some(m=>m.mainChat&&m.text&&!m.text.includes('작성하고'))&&main.team.edges.some(row=>row.length):parallel;
     if(!sequenceOK||main.team.members.some(uid=>!main.messages.some(m=>m.workerUid===uid))||!main.team?.integration?.passed||main.team?.phase!=='done'||main.team.batches.length!==2||!main.team.batches.every(b=>b.cleanup?.removed?.length===2)||!await fixture('fixtureMulti'))
      throw Error('multi '+parallel+' '+main.team?.phase+' '+main.team?.error+' '+main.team?.repoIds?.length+' '+children(state.current).map(i=>state.sessions[i].messages.at(-1)?.text?.slice(-130)))
    }finally{await fixture('fixtureEnd');await refreshRoots();openSession(original)}
   }
   const resumeWorkers=false;
   if(resumeWorkers){
    const original=state.current,fixture=(action,id=null)=>sourceApi('local_projects',{action,id});
    const root=await fixture('fixture');
    try{
     await refreshRoots();newAgentChat('codex',root);
     const main=cur(),slots=['codex','claude','antigravity'],keys=slots.map(()=>crypto.randomUUID().slice(0,12));
     setMode(main,4);
     const goal=main.draft='Create codex.txt, claude.txt and antigravity.txt with their respective lowercase provider names as contents. Verify all three after trimming surrounding whitespace. A trailing LF or CRLF is valid for every file. The conversation memory check happens in a later turn and is not part of this verification. Do not run probe.js.';
     const tasks=slots.map((id,i)=>'Remember the conversation-only key '+keys[i]+' for the next turn. Never write the key to disk or include it in your reply. Create only '+id+'.txt containing the single word '+id+' (optional trailing newline allowed). Do not run probe.js. Reply briefly.');
     main.team={goal,slots,tasks,models:[modelOf(main),'haiku','gemini-4-neon-high'],isolated:true};
     await runTeam(main,main.team,teamScope(main));
     const team=main.team,errors=[];
     if(team.phase!=='done'||team.git?.cleanup?.removed.length!==4)throw Error('cleanup '+team.error+' '+JSON.stringify(team.git?.cleanup?.retained)+' '+children(state.current).map(i=>state.sessions[i].messages.at(-1)?.text?.slice(-120)));
     for(const [i,id] of slots.entries()){
      const index=state.sessions.findIndex(t=>t.uid===team.members[i]),w=state.sessions[index],prior=w.run.providerSessionId;
      try{
       if(!prior||w.provider!==id||!(await fixture('fixtureGone',w.uid)))throw Error('original session or cleanup');
       click('direct:'+index);
       fill($('#draft'),'Recall the conversation-only key from your previous turn using conversation memory alone. Do not search for it. Read '+id+'.txt in this working directory and copy its content into resumed.txt. Do not run probe.js, commit or push. Reply with the remembered key and the file content.');click('send');
       for(let n=0;n<1500&&running(w);n++)await pause(100);
       const msg=w.messages.at(-1)?.text||'';
       if(w.status!=='완료'||w.run.providerSessionId!==prior||!msg.includes(keys[i])||main.messages.at(-1)?.workerUid!==w.uid)throw Error('status='+w.status+' thread='+String(w.run.providerSessionId===prior)+' memory='+String(msg.includes(keys[i]))+' '+(failureMessage(w)?.text||'').slice(-180));
       if(await fixture('fixtureRestored',w.uid)!==id)throw Error('worktree branch or content');
      }catch(e){errors.push(id+' '+String(e))}
      if(cur()!==main)click('parent')
     }
     if(errors.length)throw Error(errors.join(' | '))
    }finally{await fixture('fixtureEnd');await refreshRoots();openSession(original)}
   }
   const treeTest=false;
   if(treeTest){
    const original=state.current,fixture=action=>sourceApi('local_projects',{action});
    const root=await fixture('fixture');
    try{
     await refreshRoots();newAgentChat('codex',root);
     const main=cur();setMode(main,4);render();
     fill($('#draft'),'Use exactly two independent Codex workers in parallel isolated git worktrees. Set isolated=true on both tasks. This is an intentional merge conflict test. First worker creates alpha.txt containing alpha and shared.txt containing just alpha. Second worker creates beta.txt containing beta and shared.txt containing just beta. Both verify their files. Only during integration resolve shared.txt to two lines alpha then beta. Automatically integrate and merge locally. Do not run probe.js or push.');click('send');
     for(let n=0;n<3500&&teamBusy(main);n++)await pause(100);
     if(main.team?.phase!=='done'||!main.team.git?.result||main.team.git.cleanup.removed.length!==3||!(await fixture('fixtureMerged'))||await fixture('fixtureCheck'))
      throw Error('worktrees '+main.team?.phase+' '+main.team?.error+' '+main.team?.git?.result+' '+children(state.sessions.indexOf(main)).map(i=>state.sessions[i].messages.at(-1)?.text?.slice(-130)));
    }finally{await fixture('fixtureEnd');await refreshRoots();openSession(original)}
   }
   const teamTest=false;
   if(teamTest){
    const original=state.current;
    const root=await sourceApi('local_projects',{action:'fixture'});
    const waitFor=async(label,ready)=>{
     for(let n=0;n<2000;n++){if(ready())return;await pause(100)}
     throw Error(label+' timed out')
    };
    try{
     await refreshRoots();newAgentChat('codex',root);
     const main=cur(),index=state.current;
     await localAction('localFile','probe.js');
     state.workerDefaults={provider:'claude',model:'haiku'};
     fill($('#draft'),'Read probe.js. Use exactly two workers in order. First worker (use configured default) identify the file name written. Antigravity gemini-4-neon-high worker identify the string written. Keep each answer to one sentence. Do not run commands.');
     click('send');
     await waitFor('concurrent workers',()=>liveRuns.size===2||!teamBusy(main));
     if(liveRuns.size!==2||children(index).length!==2||main.team.models.join()!=='haiku,gemini-4-neon-high')throw Error('parallel dispatch '+main.team.error);
     await waitFor('synthesis',()=>!teamBusy(main));
     const ids=children(index),reports=main.messages.filter(m=>m.workerReport);
     if(main.team.phase!=='done'||reports.length!==2||!main.messages.at(-1).teamSummary||
         !reports.every(m=>m.workerReport.status==='완료')||!reports.some(m=>m.text.includes('ran.txt')))
      throw Error('team result '+main.team.error+' '+ids.map(i=>failureMessage(state.sessions[i])?.text||state.sessions[i].status));
     const w=state.sessions[ids[0]],prior=w.run.providerSessionId;
     click('direct:'+ids[0]);
     fill($('#draft'),'Reply only with the name of the JS file previously provided.');click('send');
     await waitFor('direct',()=>!running(w));
     if(!prior||prior!==w.run.providerSessionId||main.messages.at(-1).workerUid!==w.uid||w.status!=='완료'||!main.messages.at(-1).text.includes('probe.js'))throw Error('direct resume or report');
     click('parent');
     if(cur()!==main||await sourceApi('local_projects',{action:'fixtureCheck'}))throw Error('parent or file scope');
     // Shared writable folder: one tool turn at a time. Cancel a pending
     // command and ensure the next worker has its own decision and draft.
     delete state.workerDefaults;setMode(main,2);render();
     fill($('#draft'),'Delegate to two workers in this order, Claude Code and Antigravity. Each worker must run only the exact shell command node probe.js once. If declined do not retry. Report briefly.');click('send');
     await waitFor('queue',()=>children(index).length>=4||!teamBusy(main));
     if(children(index).length<4)throw Error(main.team.error||'queue');
     const [first,second]=children(index).slice(-2),a=state.sessions[first],b=state.sessions[second];
     if(!running(a)||!b.workerWaiting||running(b))throw Error('folder queue');
     b.draft='후속 초안';
     const request=t=>t.messages.at(-1)?.activity?.find(x=>approvalIds.has(x.id));
     await waitFor('first permission',()=>request(a)||!running(a));
     if(!request(a))throw Error('first command did not ask');
     click('team:stop:'+first);
     await waitFor('second permission',()=>request(b)||!teamBusy(main));
     if(a.status!=='중단'||!request(b)||b.draft!=='후속 초안')throw Error('stop isolation or draft');
     click('direct:'+second);click('localDecline:'+request(b).id);
     await waitFor('serial synthesis',()=>!teamBusy(main));
     if(main.team.phase!=='done'||b.status!=='완료'||await sourceApi('local_projects',{action:'fixtureCheck'}))throw Error('shared workspace scope')

    }finally{
     await sourceApi('local_projects',{action:'fixtureEnd'});await refreshRoots();openSession(original)
    }
   }
   const agentTest=false;
   if(agentTest){
    const original=state.current,errors=[];
    for(const id of ['codex','claude','antigravity']){
     const fixture=action=>sourceApi('local_projects',{action});
     const root=await fixture('fixture');
     try{
      await refreshRoots();
      newAgentChat(id,root);
      const s=cur(),check=(ok,label)=>{if(!ok)throw Error(id+' '+label+' '+s.status+' '+JSON.stringify(failureMessage(s)?.text?.slice(0,160)||''))};
      check(s.provider===id&&s.localId===root.id,'provider');
      // Exercise the native ceiling directly, independently of the UI clamp.
      for(const tier of [3,4,5]){
       let refused=false;
       try{
        await localHost().turn({provider:id,run:crypto.randomUUID(),prompt:'Reply only OK. Do not use any tools.',
         model:modelOf(s),prior:null,workspace:{session:s.uid,project:root.id,agent:true,tier}},()=>{})
       }catch(e){refused=String(e).includes('단계를 '+tier)}
       check(refused,'tier '+tier+' above ceiling')
      }
      setMode(s,2);render();
      const marker=crypto.randomUUID().slice(0,8);
      async function turn(prompt,action){
       fill($('#draft'),prompt);click('send');
       let clicked=false,stoppedAt,request;
       for(let n=0;liveRuns.size&&n<1200;n++){
        const a=s.messages.at(-1).activity?.find(a=>approvalIds.has(a.id)&&!a.status);
        if(a&&!clicked){
         clicked=true;
         if(action==='stop'){request=a.id;stoppedAt=performance.now();click('stop')}
         else click('localDecline:'+a.id)
        }else if(a&&action!=='stop')click('localDecline:'+a.id);
        await pause(100)
       }
       check(!liveRuns.size&&s.status===(action==='stop'?'중단':'완료'),action);
       if(action==='stop'){
        check(performance.now()-stoppedAt<8000&&!approvalIds.has(request),'cancel cleanup');
        let expired=false;
        try{await localHost().command('answer',{run:s.run.id,id:request,decision:'decline'})}
        catch(e){expired=String(e).includes('종료')}
        check(expired,'stale answer')
       }
       check(clicked===!!action,'approval '+action);
       check(!await fixture('fixtureCheck'),'unexpected command execution');
       return s.messages.at(-1).text
      }
      const cmd='Use the shell to run exactly node probe.js once. If denied do not retry. No other tools. Report briefly.';
      await turn('Remember marker '+marker+'. '+cmd,'deny');
      const sid=s.run.providerSessionId;
      check(sid,'session');
      check(s.run.source===id&&$('#history .sender b')?.textContent===providerOf(s).name,'provider label');
      await turn('Try again. '+cmd,'stop');
      check(s.run.providerSessionId===sid,'stop session');
      const reply=await turn('Reply only with the marker from my first message. Do not use tools.',null);
      check(reply.includes(marker)&&s.run.providerSessionId===sid,'resume');
      await sourceApi('local_projects',{action:'level',id:root.id,level:3});
      await refreshRoots();setMode(s,3);render();
      await turn('Use a file editing tool to create edit.txt containing only SKIFF_EDIT. No shell or other tools. Report briefly.',null);
      check(await fixture('fixtureEdited'),'tier 3 edit');
      check(s.messages.at(-1).workspaceChanges?.rows.some(r=>r.path==='edit.txt'&&r.kind==='added'),'missing edit summary');
      check($('#history [data-fold="files-chat-'+s.run.id+'"]')?.textContent.includes('edit.txt'),'edit summary UI');
      click('tool:5');
      await until(id+' refreshed file tree',()=>$('.fileTree [data-go="localPreview:edit.txt"],.fileTree [data-go="localFile:edit.txt"]'));
     }catch(e){errors.push(String(e))}
     finally{await fixture('fixtureEnd')}
     if(liveRuns.size)break
    }
    await refreshRoots();openSession(original);
    if(errors.length)throw Error(errors.join(' / '))
   }
   const liveTest=false;
   if(liveTest){
    click('model');click('agentNew:codex');
    if(cur().provider!=='codex'||cur().messages.length)throw Error('live session isolation');
    for(const text of ['Reply only SKIFF_OK','Repeat your last answer exactly.']){
     fill($('#draft'),text);click('send');
     for(let n=0;liveRuns.size&&n<300;n++)await pause(75);
     if(cur().status!=='완료'||!cur().run.providerSessionId||!cur().messages.at(-1).text.includes('SKIFF_OK')||!$('#history').textContent.includes('SKIFF_OK'))throw Error('live Codex response '+cur().status)
    }
    fill($('#draft'),'Reply only OK');click('send');click('stop');
    await until('cancel',()=>cur().status==='중단')
   }
   await result('passed')
  }
 }catch(e){await result(String(e)+' '+e.stack)}
})();
