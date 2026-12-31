'use strict';
const assert=require('node:assert/strict');
// Real pointer and keyboard events in an isolated native WebView2. The Lab
// database uses a separate least-privileged fixture (database.cjs).
async function exercise({page,resize,capture,widths}){
 page.setDefaultTimeout(3500);
 const errors=[];
 page.on('pageerror',err=>errors.push(err.message));
 const get=selector=>page.locator(selector).first();
 const key=k=>page.keyboard.press(k);
 const click=(id,opts={})=>get('[data-go="'+id+'"]:visible').click(opts);
 const has=selector=>get(selector).waitFor({state:'visible'});
 const gone=selector=>get(selector).waitFor({state:'hidden'});
 const menu='.skiffMenu';
 async function inside(){
  const dims=await get(menu).boundingBox();
  assert.ok(dims&&dims.x>=0&&dims.y>=0&&await page.evaluate(r=>r.x+r.width<=innerWidth+1&&r.y+r.height<=innerHeight+1,dims),JSON.stringify(dims))
 }
 await resize(1366,820);
 // Synthetic completed turn in the test profile. No provider or live conversation is used.
 const thread=await page.evaluate(()=>{
  const s=cur(),prior=crypto.randomUUID(),runId=beginRun(s,s.provider,prior);
  s.name='업무 목록 화면 확인';s.awaitingTitle=false;
  s.messages.push({me:true,time:'10:20',runId,text:'업무 목록을 확인하려면 어디로 가야 해?'},
    {time:'10:20',runId,text:'왼쪽 메뉴에서 **업무**를 열면 상태별로 목록을 볼 수 있어요.',startedAt:Date.now()-4000,elapsedMs:4000,outcome:'completed'});
  applyRunEvent(s,{sessionId:s.uid,runId,seq:1,phase:'completed'});render();
  return prior
 });
 const start=await page.evaluate(()=>[cur().uid,cur().draft,cur().messages.length]);
 assert.ok(start[1]);
 // Exercise the real picker without launching a subscription CLI. Browsing another
 // provider and cancelling a drag must not change the thread or its stored level.
 await page.evaluate(()=>{
  const s=cur();
  selectModel(s,'gpt-5.5','high');
  agentModels.codex=['gpt-5.5','gpt-5.4','gpt-5.3'].map(id=>({id,name:id.replace('gpt','GPT'),efforts:['low','medium','high','xhigh'],defaultEffort:'medium'}));
  agentModels.claude=[{id:'opus',name:'Opus',efforts:['low','medium','high','xhigh','max']}];
  remoteUI.machine=()=> 'Windows';
  for(const id of ['claude','antigravity'])if(!agentProviders.some(p=>p.id===id&&p.ready)){
   agentProviders=[...agentProviders.filter(p=>p.id!==id),{id,name:providerNames[id],ready:true,model:id==='claude'?'opus':'gemini-4-neon-high'}]
  }
  render()
 });
 const dock=get('.compDock');
 await has('.compDock .dockLocation');
 assert.ok((await dock.locator('.dockLocation').innerText()).includes(await page.evaluate(()=>remoteUI.machine())));
 const selected=()=>page.evaluate(()=>[cur().provider,modelOf(cur()),cur().effort]);
 const original=['codex','gpt-5.5','high'];
 await click('codexModel');await has('.strength input');await inside();
 const box=await get('.modelMenu').boundingBox();
 assert.equal(box.width,288);assert.equal(box.height,132);
 assert.ok(box.y+box.height<=(await dock.boundingBox()).y);
 await capture('model-charcoal');
 await get('.modelMenu [data-family=claude]').click();await has('[data-model=opus]');
 assert.deepEqual(await selected(),original);
 await get('.modelMenu [data-family=codex]').click();await has('.strength input');
 const range=get('.strength input'),rect=await range.boundingBox();
 await page.mouse.move(rect.x+3,rect.y+5);await page.mouse.down();
 await page.mouse.move(rect.x+rect.width-4,rect.y+7,{steps:5});await key('Escape');await page.mouse.up();
 await has('.modelMenu');assert.deepEqual(await selected(),original);
 await range.press('Home');await page.waitForFunction(()=>!cur().effort);
 await range.press('End');await page.waitForFunction(()=>cur().effort==='xhigh');
 await range.press('ArrowLeft');await key('Escape');await gone('.modelMenu');
 assert.deepEqual(await selected(),original);
 assert.equal(await page.evaluate(()=>document.activeElement?.dataset.go),'codexModel');
 assert.equal(await get('#draft').inputValue(),start[1]);
 await get('#draft').click({button:'right'});await has('.contextMenu');await inside();
 await capture('context');
 await key('Escape');await gone(menu);
 await key('Shift+F10');await has(menu);
 await key('End');await key('Enter');await gone(menu);
 assert.equal(await get('#draft').evaluate(el=>el.value.substring(el.selectionStart,el.selectionEnd)),start[1]);
 // Exercise cut/paste on an isolated clipboard. Never read or replace the
 // interactive user's system clipboard from a regression test.
 await page.evaluate(()=>{
  let copied='';
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
   async writeText(t){copied=t},async readText(){return copied}
  }})
 });
 await key('Shift+F10');await key('Home');await key('Enter');
 assert.equal(await get('#draft').inputValue(),'');
 await key('Shift+F10');await page.locator('.contextMenu button').filter({hasText:'붙여넣기'}).click();
 assert.equal(await get('#draft').inputValue(),start[1]);
 assert.equal(await page.evaluate(()=>document.body.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))),false);
 await gone(menu);
 // Closing a view, collapsing its project and starting a new thread have different effects.
 const current=get('.tree .sessionEntry[aria-current=true]');
 const old=await current.getAttribute('data-go'),count=await page.evaluate(()=>state.sessions.length);
 const fold=get('.activeProject .projectLink');
 const same=async()=>assert.deepEqual(await page.evaluate(()=>[cur().uid,cur().draft,cur().messages.length]),start);
 await fold.click();assert.equal(await fold.getAttribute('aria-expanded'),'false');
 await gone('.activeProject .sessionList');await same();await has('#draft');
 await fold.press('Enter');await has('.activeProject .sessionList');
 // Completion time stays in the accessible label, not a second line or badge.
 assert.equal(await page.evaluate(()=>cur().run.phase),'completed');
 assert.match(await current.getAttribute('aria-label'),/10:20/);
 assert.equal(await current.locator('.sessionTime:visible,.sessionExtra:visible:not(.srOnly)').count(),0);
 assert.ok((await current.boundingBox()).height<=36);
 assert.equal(await current.locator('.spin,.sessionState').count(),0);
 assert.ok(!await get('.appbar').innerText().then(t=>t.includes('구독')));
 for(const [w,h] of [...widths,[1024,720]]){
  await resize(w,h);await has('.appbar [data-go=closeSession]');
  await capture('session-open-'+w)
 }
 await resize(1366,820);
 await current.click({button:'right'});await has(menu);await capture('session-menu');
 assert.ok(!(await get(menu).innerText()).includes('대화 열기'));
 await page.locator('.contextMenu button').filter({hasText:'대화 닫기'}).click();
 await gone('#draft');await gone('.tree [aria-current=true]');await gone('.work[data-active=home]');await has('.welcomeActions');
 await same();await capture('session-closed');
 await key('F2');await gone('dialog');
 await get('.tree [data-go="'+old+'"]').click({button:'right'});await has(menu);
 assert.ok(!(await get(menu).innerText()).includes('대화 닫기'));
 await page.locator('.contextMenu button').filter({hasText:'대화 열기'}).click();
 await has('#draft');await same();
 assert.equal(await get('#draft').inputValue(),start[1]);await has('.dbPanel[data-service]');
 assert.equal(await page.evaluate(()=>cur().run.providerSessionId),thread);
 await capture('session-reopened');
 const tray=page.locator('.pair>.work');
 const editor=await tray.elementHandle();
 await click('hideTools');await gone('.pair>.work');
 await has('.toolShelf [data-tab="4"][aria-pressed=false]');
 await same();await capture('chat-only');
 await click('tool:4');await has('.work[data-active="4"]');
 assert.ok(await editor.evaluate(el=>el===document.querySelector('.pair>.work')),'reopen the same editor');
 await click('hideTools');await gone('.pair>.work');
 // Open the recorded answer, not a patch against a different current checkout.
 await page.evaluate(()=>{
  const s=cur(),old={of:restores.of,restores:hostQueue.restores};
  const runId=crypto.randomUUID();
  window.previewRequests=[];
  const files=[
   {path:'src/price.js',kind:'modified',text:'@@ -1,1 +1,1 @@\n-return price - discount\n+return Math.round(price - discount)\n'},
   ...['a','b'].map(project=>({project,path:'src/cart.js',kind:'modified',text:'@@ -1 +1 @@\n-old\n+ambiguous\n'})),
   {path:'src/auth.js',kind:'modified',why:'protected',text:'@@ -1 +1 @@\n-old\n+never-show\n'}];
  hostQueue.restores=()=>true;
  restores.of=()=>({call:async request=>{previewRequests.push(request);return {files}}});
  s.messages.push({me:true,time:'10:21',runId,text:'장바구니 할인 금액이 1원씩 달라. 확인해 줘.'},
   {time:'10:21',runId,text:'할인을 모두 적용한 뒤 한 번만 반올림하도록 바꿨어요.',startedAt:Date.now()-6000,elapsedMs:6000,outcome:'completed',
    workspaceChanges:{counts:[0,3,0],record:true,rows:[files[0],files[1],files[3]].map(({path,kind})=>({path,kind}))}});
  window.endPreviewTest=()=>{
   restores.of=old.of;hostQueue.restores=old.restores;render()
  };
  render()
 });
 const fileAt=i=>page.locator('#history .turnFile>summary').nth(i);
 await has('#history .turnFile>summary');
 assert.equal(await page.evaluate(()=>previewRequests.length),0);
 await fileAt(0).click();await has('.turnPatch .rvLine.add');
 assert.equal(await page.evaluate(()=>previewRequests[0].of.run===cur().messages.at(-1).runId&&previewRequests[0].action==='blocks'),true);
 await capture('answer-diff');
 await fileAt(1).click();await fileAt(2).click();
 await page.waitForFunction(()=>document.querySelectorAll('.turnPatch small').length===2);
 assert.doesNotMatch(await get('#history').textContent(),/ambiguous|never-show/);
 await fileAt(0).click();await page.waitForFunction(()=>!document.querySelector('.turnPatch .rvCode'));
 // A late response must not reveal source after the viewing permission changed.
 await page.evaluate(()=>{
  restores.of=()=>({call:()=>new Promise(resolve=>window.completePatch=()=>{
   hostQueue.restores=()=>false;
   resolve({files:[{path:'src/price.js',text:'@@ -1 +1 @@\n-before\n+revoked\n'}]})
  })})
 });
 await fileAt(0).click();await page.waitForFunction(()=>!!window.completePatch);
 await page.evaluate(()=>completePatch());
 await page.waitForFunction(()=>document.querySelector('.turnPatch').textContent.includes('볼 수 없어요'));
 assert.doesNotMatch(await get('#history').textContent(),/revoked/);
 start[2]+=2;
 await page.evaluate(()=>endPreviewTest());await same();
 await click('closeSession');await has('.welcomeActions');
 await get('.tree [data-go="'+old+'"]').click();await has('#draft');await gone('.pair>.work');
 await same();await click('tool:4');await has('.dbPanel[data-service]');
 await get('#history').getByText('업무 목록을 확인하려면 어디로 가야 해?').waitFor({state:'visible'});
 await key('Control+Shift+p');await get('#cmd').fill('대화 닫기');await key('Enter');
 await gone('dialog');await has('.welcomeActions');
 await get('.welcomeActions [data-go^="session:"]').click();await has('#draft');await same();
 await click('closeSession');await has('.welcomeActions');
 await get('.welcomeActions [data-go=new]').click();await has('#newChatText');
 await capture('first-message');
 await get('#newChatText').fill('대상과 모델을 바꿀 때 유지할 초안');
 await page.evaluate(()=>{
  agentProviders=agentProviders.map(p=>p.id==='claude'?{...p,ready:false,note:'설치 안 됨'}:p);
  newChat.choose('agent','codex')
 });
 await click('newChat:models');await get('.modelFamilies [data-family="claude"]').click();
 await get('.modelRows [data-setup="claude"]').click();await has('.settingsPage .agentLine');
 await page.evaluate(async()=>{
  await providerScan;
  agentProviders=agentProviders.map(p=>p.id==='claude'?{...p,ready:true,note:''}:p);
  agentModels.claude=[{id:'opus',name:'Opus',efforts:['low','medium','high']}];
  leaveSettings()
 });
 await has('#newChatText');
 await click('newChat:models');await get('.modelFamilies [data-family="claude"]').click();
 await get('.modelRows [data-model="opus"]').click();
 assert.equal(await page.evaluate(()=>newChat.view().provider),'claude');
 assert.equal(await get('#newChatText').inputValue(),'대상과 모델을 바꿀 때 유지할 초안');
 await get('#newChatText').fill('');
 await click('newChat:where');await has('.startPicker');await inside();
 await has('.startPicker [data-choice=startProject]');await has('.startPicker [data-choice=startRepo]');
 await key('Home');await key('ArrowDown');
 assert.equal(await page.evaluate(()=>document.activeElement.dataset.choice),'startProject');
 await key('Enter');
 await has('[data-go="newChat:where"][aria-expanded=true]');
 await page.waitForFunction(()=>!document.querySelector('#newChatGit')?.textContent.includes('불러오는 중'));
 await capture('first-location');
 assert.ok(await get('.startPicker').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
 const privacy=get('#newChatPrivate');
 const was=await privacy.getAttribute('aria-pressed');
 await privacy.click();assert.notEqual(await privacy.getAttribute('aria-pressed'),was);
 await privacy.click();assert.equal(await privacy.getAttribute('aria-pressed'),was);
 await key('Escape');await gone('.startPicker');await has('#newChatText');
 await key('Escape');await gone('#newChatText');await has('.welcomeActions');
 assert.equal(await page.evaluate(()=>state.sessions.length),count);
 await get('.welcomeActions [data-go=new]').click();await has('#newChatText');
 // Create without sending, so no provider is called.
 await page.evaluate(async()=>{newChat.choose('agent','codex');await newChat.create()});await has('#draft');
 const fresh=await page.evaluate(()=>[cur().uid,cur().draft,cur().messages.length,cur().run?.providerSessionId||null,state.sessions.length]);
 assert.notEqual(fresh[0],start[0]);assert.deepEqual(fresh.slice(1),['',0,null,count+1]);
 await click('closeSession');await has('.welcomeActions');
 await get('.tree [data-go="'+old+'"]').click();await has('#draft');await same();
 await click('bots');await click('routines');await has('[data-go="routineForm"]');
 await click('routineForm');
 await get('#routine [name=routineName]').fill('아침 업무 확인');
 await get('[data-select=routineRepeat]').selectOption('daily');
 await get('#routineInstruction').fill('할 일을 요약해 줘.');
 await get('#routine [name=armed]').uncheck();
 await get('#routineTime').fill('24:61');
 await get('#routine [type=submit],#routine button.primary').click();
 await has('#routineError');
 await get('#routineTime').fill('907');
 await get('[data-clock]').click();await has('.clockMenu');await inside();
 assert.equal(await get('.clockFoot output').innerText(),'09:07');
 assert.ok(await page.locator('.clockPart [aria-selected=true]').evaluateAll(nodes=>nodes.length===2&&nodes.every(node=>{
  const r=node.getBoundingClientRect(),box=node.parentElement.getBoundingClientRect();
  return Math.abs(r.y+r.height/2-box.y-box.height/2)<2
 })));
 await capture('time');
 await key('ArrowDown');await key('ArrowRight');await key('ArrowUp');
 assert.equal(await get('.clockFoot output').innerText(),'10:06');
 await key('Escape');await gone(menu);
 assert.equal(await get('#routineTime').inputValue(),'09:07');
 await get('[data-clock]').click();await has('.clockMenu');
 await get('.clockPart [aria-label="23시"]').click();
 await get('.clockPart [aria-label="59분"]').click();
 assert.ok(await page.locator('.clockPart [aria-selected=true]').evaluateAll(nodes=>nodes.every(node=>{
  const box=node.parentElement.getBoundingClientRect(),r=node.getBoundingClientRect();
  return Math.abs(r.y+r.height/2-box.y-box.height/2)<2
 })));
 await get('.clockFoot .softBtn').click();
 assert.equal(await get('#routineTime').inputValue(),'23:59');
 const bots=get('#routine [data-select=routineBot]');
 await bots.click();await has('.selectMenu');await inside();await capture('choices');
 await key('ArrowDown');await key('Enter');await gone(menu);
 assert.equal(await bots.inputValue(),'1');
 await bots.press('Space');await has(menu);await key('ArrowDown');await key('Escape');
 assert.equal(await bots.inputValue(),'1');
 await get('#routine .primary').click();
 await gone('#routine');await has('[data-go^="routineEdit:"]');
 assert.deepEqual(await page.evaluate(()=>{const r=state.routines.at(-1);return [r.time,r.bot]}),['23:59',0]);
 await page.locator('[data-go^="routineEdit:"]').last().click();
 await get('[data-clock]').click();await key('ArrowDown');await key('ArrowRight');await key('ArrowDown');
 await get('#routine .primary').click();await gone('#routine');await has('[data-go^="routineEdit:"]');
 assert.equal(await page.evaluate(()=>state.routines.at(-1).time),'00:00');
 await page.locator('[data-go^="routineEdit:"]').last().click();
 await get('#routineTime').fill('0001');await key('Enter');await gone('#routine');await has('[data-go^="routineEdit:"]');
 assert.equal(await page.evaluate(()=>state.routines.at(-1).time),'00:01');
 await key('Escape');
 await gone('dialog');
 await get('#botList [data-go^="bot:"]').click({button:'right'});
 await page.locator('.contextMenu button').filter({hasText:'탐색기에 고정'}).click();
 await get('#botList [data-go^="bot:"]').click();await has('#botDraft');
 await has('.botComposer .dockLocation [data-go="botEdit"]');
 await get('#botDraft').fill('봇에서만 보이는 초안');
 await gone('.botInfo');await click('botDetails');await has('.botInfo');
 await click('botPanel:1');await capture('bot');
 await click('botPanel:2');await has('#botProfile');
 await get('#botProfile [data-select="botModel"]').click();await has(menu);
 await key('Escape');await gone(menu);
 await click('projects');await has('#draft');
 assert.equal(await get('#draft').inputValue(),start[1]);
 await get('.tree .botPin').click();assert.equal(await get('#botDraft').inputValue(),'봇에서만 보이는 초안');
 await click('projects');
 await get('.tree .botPin').click({button:'right'});
 await page.locator('.contextMenu button').filter({hasText:'고정 해제'}).click();await gone('.tree .botPin');
 // The same paired key is present in both directions. Verify that even the
 // alias and menu come from a single row, using only synthetic peer names.
 await page.evaluate(async()=>{
  const h=localHost(),command=h.command;
  window.endComputerTest=async()=>{h.command=command;await remoteUI.refresh()};
  h.command=async(op,a)=>{
   if(op==='remote'&&a.op==='status')return {
    ...await command(op,a),machine:'데스크톱',ip:'192.0.2.1',computer:true,
    devices:{'peer-key':{name:'Laptop',computer:true,excluded:[]}},
    peers:{'sample-peer':{name:'Mac',pk:'peer-key'},'sample-offline':{name:'작업실',pk:'desktop-key'}}
   };
   if(op==='remote'&&a.id==='sample-offline')throw Error('remote_offline: sample');
   if(op==='remote'&&a.id==='sample-peer'){
    if(a.request.op!=='list')throw Error('unexpected peer command');
    return a.request.since!=null?new Promise(()=>{}):{revision:1,live:1,targets:[],rooms:[]}
   }
   return command(op,a)
  };
  await remoteUI.refresh()
 });
 await click('settings');await click('settings:7');await has('#peerRooms');await has('#computerPage .computerRow');
 await has('#peerRooms .online');
 assert.equal(await page.locator('#peerRooms .computerRow').count(),2);
 assert.match(await get('#peerRooms .computerRow').innerText(),/양방향/);
 assert.doesNotMatch(await get('#computerPage').innerText(),/Laptop|192\.0\.2|공유 예외|접근 해제/);
 await capture('computers');
 await click('peer:options:sample-peer');await has(menu);await inside();
 assert.match(await get(menu).innerText(),/공유 예외/);
 await key('Escape');
 await click('peer:alias');await has('#machineName');await click('peer:home');await has('#peerRooms');
 await click('peer:add');await has('#peerPair');
 assert.ok(await get('#peerConnect').isDisabled());
 await get('#peerCode').fill('sample');
 assert.ok(await get('#peerConnect').isEnabled());
 await get('#peerCode').click({button:'right'});await has(menu);
 assert.ok(!(await get(menu).innerText()).includes('복사'));
 await key('Escape');await click('peer:home');await has('#peerRooms');
 assert.equal(await page.locator('#peerCode').count(),0);await click('closeSettings');
 await page.evaluate(()=>endComputerTest());
 const selectedChat=()=>page.locator('.tree .sessionEntry[aria-current="true"]').evaluateAll(list=>list.map(b=>b.dataset.go));
 const beforeProject=await selectedChat();assert.equal(beforeProject.length,1);
 await click('localCreate');await has('#projectPage');await has('#projectPage [data-go=localAdd]');await gone('.work');
 await capture('registration-empty');
 assert.deepEqual(await selectedChat(),[]);
 assert.equal(await page.locator('.appbar [data-go="viewMenu"]').count(),0);
 await click('localCancel');await has('#draft');
 assert.deepEqual(await selectedChat(),beforeProject);
 assert.equal(await get('#draft').inputValue(),start[1]);
 await get('.tree .projectRow:has([data-go^="localEdit:"])').hover();
 await get('.tree [data-go^="localEdit:"]').click();await has('#projectTitle');
 await get('.repoEntry [data-repo-more]>summary').click();
 await get('.repoEntry select[data-cap]').click();await has(menu);await inside();
 await key('Escape');await click('localCancel');await gone('#projectTitle');
 await click('tool:5');await has('.fileNode');
 await get('.fileNode[data-go]').click({button:'right'});await has(menu);
 assert.ok((await get(menu).innerText()).includes('경로 복사'));
 await key('Escape');await click('tool:4');
 await get('[data-go="tool:4"]').click({button:'right'});await has(menu);await inside();
 assert.ok(!(await get(menu).innerText()).includes('창으로 분리'));
 await key('Escape');
 // The tabs now stay in the title bar, even when the panel is narrow.
 const panel=get('.work[data-active="4"]');
 const previous=await panel.evaluate(el=>{const w=el.style.flexBasis;el.style.flexBasis='280px';return w});
 await gone('[data-go=toolList]');
 assert.equal(await page.locator('.toolShelf [data-tab]:visible').count(),6);
 await has('.toolShelf [data-tab="4"][aria-pressed=true]');
 await panel.evaluate((el,w)=>{el.style.flexBasis=w},previous);
 await key('Control+Shift+d');
 await has('#notice.visible');assert.ok(await get('#notice').innerText().then(t=>t.includes('메인 창')));
 await click('toolMore');await page.locator('.selectMenu button').filter({hasText:'탭 배치'}).click();await get('.selectMenu [data-go="expandTool"]').click();
 await has('#app.toolFull');await key('Escape');await gone('#app.toolFull');
 await click('localModes');await has('.selectMenu');await inside();await capture('mode');
 await key('ArrowDown');await key('Escape');
 await key('Control+k');await has('#query');
 assert.ok(await get('[data-select=project]').innerText().then(t=>t.includes('lab.front')));
 assert.ok(!await get('#hits').innerText().then(t=>t.includes('Harbor')));
 await get('[data-select=project]').click();await has(menu);
 await key('ArrowDown');await key('Enter');
 assert.equal(await get('[data-select=project]').inputValue(),'1');
 await get('[data-select=project]').click();
 await page.locator('.selectMenu button').filter({hasText:'lab.front'}).first().click();
 assert.ok((await get('#hits').innerText()).includes('lab.front'));
 await capture('search');await key('Escape');await gone('dialog');
 await gone('.navRow.waiting');
 await page.evaluate(()=>{
  cur().messages.push({activity:[{id:'example-request',kind:'command'}]});
  approvalIds.add('example-request');refreshRequests()
 });
 await has('.navRow.waiting.attn');await has('.waitingRows .waitingLink');
 await capture('needs-attention');await click('inbox');await has('#realRequests [data-go="ask:example-request"]');await capture('inbox');
 assert.equal(await get('.navRow.waiting b').innerText(),'1');
 await page.evaluate(()=>{cur().messages.pop();approvalIds.delete('example-request');refreshRequests()});
 await has('#realRequests .empty');await gone('.bell');await gone('.navRow.waiting');await key('Escape');
 await key('Control+Shift+p');await has('#cmd');
 await get('#cmd').fill('DB');await key('Enter');await gone('dialog');
 await has('.dbPanel[data-service]');await capture('empty-db');
 await click('hostTools:list:database');await click('hostTools:new');
 const driver=get('#hostConnection select[name=driver]');
 await driver.click();await has('.selectMenu');await inside();
 await key('End');await key('Escape');assert.equal(await driver.inputValue(),'postgres');
 await driver.click();await page.keyboard.type('my');await capture('drivers');await key('Enter');
 assert.equal(await driver.inputValue(),'mysql');await key('Escape');await gone('dialog');
 await click('tool:2');await has('[data-service="browser"]');
 await has('.pageBar input');
 await click('tool:3');await has('[data-service="terminal"]');
 await click('tool:4');await has('[data-service="database"]');
 await key('Control+Shift+p');await get('#cmd').fill('테마 변경');await key('Enter');
 await has('#settings [data-select=appearance]');await get('#settings [data-select=appearance]').selectOption('1');
 const paper=await page.evaluate(()=>themes.findIndex(t=>t[0]==='페이퍼'));
 await has('#settings [data-go="color:'+paper+'"]');
 await capture('appearance');
 await click('color:'+paper);
 await click('settings:1');await click('record:commands');await key('Control+k');
 await has('#choiceCancel');
 assert.equal(await page.evaluate(()=>document.activeElement.id),'choiceCancel');
 await key('Enter');await has('[data-go="record:commands"]');
 assert.equal(await page.evaluate(()=>state.keys.search),'Ctrl+K');
 await click('settings:2');await capture('permissions-light');
 assert.equal(await page.locator('#settings [data-go="reset"]').count(),0);
 await key('Escape');await has('#draft');
 await get('#draft').click({button:'right'});await has(menu);await inside();
 await capture('context-paper');await key('Escape');
 await click('tool:4');await has('.dbPanel[data-service]');
 await capture('db-returned');await catalog({page,click,get,key,has,gone,capture});
 await page.evaluate(()=>{delete navigator.clipboard});
 assert.deepEqual(await page.evaluate(()=>[cur().uid,cur().draft,cur().messages.length]),start);
 assert.deepEqual(errors,[]);
 console.log('Native menus, time, search, approvals, tools, keyboard, theme and draft retention passed')
}

// Register inert local endpoints via the actual form. Opening an editor
// must never query a database or retarget a draft when a profile changes.
async function catalog({page,click,get,key,has,gone,capture}){
 const field=name=>get('#hostConnection [name="'+name+'"]');
 const edit=async name=>{
  if(await get('[data-go="pg:pick"]').isVisible())await click('pg:pick');
  await click('hostTools:list:database');
  if(name){
   await page.locator('#hostPage .connLine').filter({hasText:name}).locator('[data-go^="hostTools:more:"]').click();
   await get('.selectMenu [data-go^="hostTools:edit:"]').click()
  }else await click('hostTools:new');
  await has('#hostConnection')
 };
 const save=async()=>{
  await get('#hostConnection button[type=submit]').click();await has('.hostToolTabs');
  await key('Escape');await gone('dialog');await has('.dbPanel[data-service]')
 };
 const create=async(name,schemaOnly=false)=>{
  await edit();
  for(const [k,v] of Object.entries({name,login:'lab_reader',database:'demo',address:'127.0.0.1'}))await field(k).fill(v);
  if(schemaOnly){
   await get('#hostAdvanced>summary').click();
   await get('#toolPolicies').evaluate(el=>el.closest('details').open=true);
   await field('policy_query').click();await key('End');await key('Enter');
   assert.equal(await field('policy_query').inputValue(),'deny')
  }
  await save()
 };
 const pick=async name=>page.locator('[data-go^="pg:open:"]').filter({hasText:name}).first().click();
 const sql=get('#sqlText');
 await create('첫 번째 DB');
 await click('pg:new');await sql.fill('SELECT 111;');
 await create('두 번째 DB',true);
 assert.equal(await sql.inputValue(),'SELECT 111;');
 await click('pg:pick');await capture('connections');await pick('두 번째 DB');
 assert.ok(await get('[data-go="pg:run"]').isDisabled());
 await sql.fill('SELECT 222;');
 await click('pg:pick');await pick('첫 번째 DB');
 assert.equal(await sql.inputValue(),'SELECT 111;');
 await edit('첫 번째 DB');
 await field('enabled').uncheck();await save();
 await gone('#sqlText');await has('.dbPanel [role="status"]');
 await pick('두 번째 DB');
 assert.equal(await sql.inputValue(),'SELECT 222;')
}

async function database({page,resize,capture,widths,matrix=false}){
 page.setDefaultTimeout(4000);
 const errors=[];
 page.on('pageerror',err=>errors.push(err.message));
 const click=key=>page.locator('[data-go="'+key+'"]:visible').first().click();
 const key=k=>page.keyboard.press(k);
 const original=await page.locator('#sqlText').inputValue();
 const stable=async()=>{
  const layout=await page.evaluate(()=>{
   const panel=document.querySelector('.work'),scope=(document.querySelector('.sqlView')||panel).getBoundingClientRect();
   return {
    width:panel.clientWidth,
    overflow:[...document.querySelectorAll('.tools,.toolHead,.toolLine,.toolPlace,.pgWorkspace,.pgExplorer,.pgTabBar,.pgEditor,.pgQuery,.pgResult,.servicePanel')].filter(el=>el.scrollWidth-el.clientWidth>2).map(el=>el.className+' '+el.scrollWidth+' > '+el.clientWidth),
    clipped:[...document.querySelectorAll('.pgQuery .readBar button,.pgTabBar>button,.pgResultBar button')].filter(el=>{
     const r=el.getBoundingClientRect();return r.left<scope.left||r.right>scope.right||!r.width||!r.height
    }).map(el=>el.dataset.go)
   }
  });
  assert.deepEqual(layout.overflow,[],JSON.stringify(layout));assert.deepEqual(layout.clipped,[],JSON.stringify(layout));
  assert.equal(await page.locator('#sqlText').inputValue(),original);
  assert.equal(await page.locator('.resultGrid tbody tr').count(),matrix?12:5);
 };
 for(const [w,h] of widths){
  await resize(w,h);await stable();await capture((matrix?'sql-db-':'postgres-')+w)
 }
 await resize(1366,820);
 for(const width of [440,400,391,390,380,360,341,340,320,300,289,288,280,260,240]){
  await page.evaluate(width=>{lay().ratio=width/document.querySelector('.pair').getBoundingClientRect().width;sizeLayout()},width);
  await page.waitForTimeout(70);await stable()
 }
 await capture(matrix?'sql-db-narrow':'postgres-narrow');
 await page.evaluate(()=>{lay().ratio=null;sizeLayout()});
 await click('expandTool');await page.waitForTimeout(180);await stable();await capture(matrix?'sql-db-expanded':'postgres-expanded');
 await key('Escape');
 if(matrix){
  for(const scale of [1.25,1.5]){
   await resize(1440,900,scale);await stable();await capture('sql-db-scale-'+scale*100,scale)
  }
  await resize(1440,900);
  await click('pg:history');await capture('sql-history');await key('Escape');
  assert.deepEqual(errors,[]);return
 }
 for(let n=0;n<7;n++)await click('pg:new');
 await page.locator('#sqlText').fill('SELECT 732;');
 await page.locator('#sqlText').click({button:'right'});await capture('postgres-context');await key('Escape');
 await key('Control+Enter');await page.locator('dialog[open] .logs').waitFor();
 assert.equal(await page.locator('dialog[open] .logs').innerText(),'SELECT 732;');
 await capture('postgres-ask');await key('Escape');
 for(let n=0;n<7;n++)await page.locator('.pgTab.selected [data-go^="pg:close:"]').click();
 await stable();
 await click('pg:pick');await key('Escape');await stable();
 const edit=page.locator('#sqlText');
 await edit.fill('SELECT 123;');
 assert.equal(await page.locator('.pgResultTitle').innerText(),'이전 SQL 결과');
 await edit.fill(original);
 assert.equal(await page.locator('.pgResultTitle').innerText(),'실행 결과');
 await page.locator('.resultGrid td').first().click({button:'right'});
 await page.locator('.contextMenu').waitFor();
 await page.locator('.contextMenu button').filter({hasText:'행을 대화에 추가'}).click();
 await previewSelection(page,/pending\s*=\s*4/);await stable();
 assert.deepEqual(errors,[]);
 console.log('PostgreSQL layout, 8 tabs, keyboard, context menu, explicit approval and result retention passed')
}
async function previewSelection(page,pattern){
 // The current host stores a scoped reference, never transcribes its contents into
 // the draft. An older SQL result with no host result ID still has a preview.
 const preview=page.locator('.compDock [data-go^="refPreview:"]').last();
 const legacy=page.locator('#insertToolDraft');
 try{await preview.or(legacy).first().waitFor({timeout:4000})}catch(e){
  const why=await page.evaluate(()=>({notice:document.querySelector('#notice')?.textContent,dialog:ui.modal,
   references:cur().refs.length,same:toolSurface.repo()===cur().localId,visible:!!document.querySelector('#draft')}));
  throw Error('Selection was not added to the draft: '+JSON.stringify(why),{cause:e})
 }
 if(await legacy.isVisible()){
  assert.match(await page.locator('dialog[open] .logs').innerText(),pattern);
  await page.keyboard.press('Escape');return
 }
 assert.ok(await page.evaluate(()=>!!cur().refs.at(-1)?.cite));
 await preview.click();
 assert.match(await page.locator('dialog[open] .filePreview').innerText({timeout:3500}),pattern);
 await page.keyboard.press('Escape');
 await page.locator('.compDock [data-go^="unref:"]').last().click()
}
async function terminal({page,capture}){
 const xterm=page.locator('.liveLeaf .xterm-screen').first();
 const item=name=>page.locator('.contextMenu button').filter({hasText:name}).first();
 const menu=async()=>{await xterm.click({button:'right',position:{x:12,y:18},timeout:3000});await page.locator('.contextMenu').waitFor({timeout:2400})};
 const before=await page.evaluate(()=>[cur().uid,cur().draft,cur().messages.length]);
 await page.evaluate(()=>{
  const mock={text:'line1\nline2',async readText(){return this.text}};
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:mock})
 });
 try{
  await menu();await capture('terminal-context');
  await item('붙여넣기').click({timeout:2000});
  await page.locator('#notice.visible').filter({hasText:'한 줄'}).waitFor({timeout:2000});
  await menu();await item('전체 선택').click({timeout:2000});
  await menu();await item('선택한 출력을 대화에 추가').click({timeout:2000});
  // Selecting all also includes a line the user typed. Only the output is
  // eligible to become a host-verified reference.
  await page.locator('#notice.visible').filter({hasText:'입력한 줄'}).waitFor({timeout:3000});
  assert.equal(await page.evaluate(()=>cur().refs.length),0);
  // Wait for shell integration and the last resize/terminal answer to settle.
  // Use a fresh output token that never appeared in the command itself.
  await page.waitForTimeout(1350);
  await page.evaluate(()=>liveTerm.viewers.get(currentTab().focus).term.input("echo ('SK_'+(30+13))\r"));
  await page.waitForFunction(()=>{
   const b=liveTerm.viewers.get(currentTab().focus).term.buffer.active;
   return Array.from({length:b.length},(_,i)=>b.getLine(i).translateToString(true)).includes('SK_43')
  },null,{timeout:4000});
  const selected=await page.evaluate(()=>{
   const term=liveTerm.viewers.get(currentTab().focus).term,buffer=term.buffer.active;
   for(let y=0;y<buffer.length;y++){
    const x=buffer.getLine(y).translateToString(true).indexOf('SK_43');
    if(x>=0){term.select(x,y,5);return term.getSelection()}
   }
  });
  assert.equal(selected,'SK_43');
  await menu();await item('선택한 출력을 대화에 추가').click({timeout:2000});
  await previewSelection(page,/SK_43/);
  await page.evaluate(()=>{navigator.clipboard.text='QX7\n'});
  await menu();await item('붙여넣기').click({timeout:2000});
  await page.waitForFunction(()=>{
   const term=liveTerm.viewers.get(currentTab().focus).term;
   const b=term.buffer.active;return b.getLine(b.baseY+b.cursorY).translateToString(true).endsWith('QX7')
  },null,{timeout:3200});
  for(let i=0;i<3;i++)await page.keyboard.press('Backspace');
  await page.waitForFunction(()=>{
   const b=liveTerm.viewers.get(currentTab().focus).term.buffer.active;
   return !b.getLine(b.baseY+b.cursorY).translateToString(true).includes('QX7')
  },null,{timeout:3200});
  assert.deepEqual(await page.evaluate(()=>[cur().uid,cur().draft,cur().messages.length]),before);
  console.log('Terminal context, draft preview and single-line clipboard input passed')
 }finally{await page.evaluate(()=>{delete navigator.clipboard})}
}
// Run against the TOOLS smoke binary and a scripted provider only.
async function bots({page,resize,capture,widths}){
 page.setDefaultTimeout(5500);
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const get=selector=>page.locator(selector).first(),click=id=>get('[data-go="'+id+'"]:visible').click();
 const has=selector=>get(selector).waitFor({state:'visible'}),gone=selector=>get(selector).waitFor({state:'hidden'});
 await page.evaluate(()=>{remoteUI.machine=()=> 'Windows'});
 await resize(1366,820);await click('bots');await has('#botDraft');
 await gone('.botInfo');await click('botDetails');await click('botPanel:2');await has('#botProfile');
 assert.equal(await page.locator('#botProfile input[name=botLink]').count(),2);
 await get('#botProfile input[name=botLink]').check();
 await has('[data-go="botRole"]');
 for(const [w,h] of widths){
  await resize(w,h);await capture('bot-settings-'+w);
  assert.ok(await page.evaluate(()=>['.botInfo','#botProfile','.botComposer','.botComposer .dockLocation'].every(sel=>{
   const el=document.querySelector(sel);
   return el&&el.scrollWidth<=el.clientWidth+1
  })),'bot column overflow '+w)
 }
 await resize(1366,820);
 await get('#botProfile input[name=botLink]').uncheck();
 await gone('[data-go="botRole"]');
 await click('botAdd');await has('#bot_name');
 await get('#bot_name').fill('업무 정리');
 await get('#bot_prompt').fill('업무 목록과 진행 상황을 정리해 주세요.');
 for(const [name,initial,count] of [['botDeviceTools',1,0],['botDeviceTools',0,1],['botWorkers',0,2]]){
  const control=get('#botProfile [data-select="'+name+'"]');
  assert.equal(await control.inputValue(),String(initial));
  await control.click();await has('.selectMenu');
  for(let i=0;i<Math.abs(count-initial);i++)await page.keyboard.press(count>initial?'ArrowDown':'ArrowUp');
  await page.keyboard.press('Enter');await gone('.selectMenu');
  assert.equal(await control.inputValue(),String(count))
 }
 await get('#botProfile input[name=botLink]').check();
 await get('button[form=botProfile]').click();
 await has('#botDraft');await has('[data-go="botLink:0"]');
 assert.deepEqual(await page.evaluate(()=>{
  const p=state.botProfiles.find(p=>p.name==='업무 정리');
  return [p?.deviceTools,p?.workerLimit]
 }),[true,2]);
 await get('#botDraft').fill('아직 보내지 않은 메모');
 await page.evaluate(()=>{
  agentModels.codex=[{id:'gpt-5.5',name:'GPT-5.5',efforts:['low','medium','high','xhigh']}]
 });
 await click('botThreadModel');await get('[data-model="gpt-5.5"]').click();
 await has('.modelMenu input[type=range]');await get('.modelMenu input[type=range]').press('End');
 await page.waitForFunction(()=>currentThread().picks?.codex?.effort==='xhigh');
 await page.keyboard.press('Escape');await gone('.modelMenu');
 assert.equal(await get('#botDraft').inputValue(),'아직 보내지 않은 메모');
 assert.ok(await page.evaluate(()=>!profiles[ui.bot].effort));
 await click('botLink:0');await has('[data-go="botSend"]:enabled');
 assert.equal(await get('#botDraft').inputValue(),'');
 assert.ok(await page.evaluate(()=>!currentThread().picks));
 assert.equal(await get('.botComposer [data-go=botEdit]').innerText(),'Windows');
 await get('#botDraft').fill('업무 댓글이 추가된 항목을 알려줘.');
 await get('#botDraft').press('Enter');
 await has('#peerLog .reply:not(.live)');
 assert.equal(await page.locator('#peerLog .mine').count(),1);
 for(const [w,h] of [...widths,[1024,720],[820,720],[390,844]]){
  await resize(w,h);await capture('bot-conversation-'+w);
  assert.ok(await page.evaluate(()=>['#history','#botDraft','.botComposer','.botComposer .dockLocation'].every(sel=>{
   const el=document.querySelector(sel);
   return el&&el.scrollWidth<=el.clientWidth+1
  })),'conversation overflow '+w)
 }
 await resize(1366,820);await click('routineForm');await has('#routineInstruction');
 await get('#routineName').fill('업무 확인');await get('#routineInstruction').fill('현재 작업 상태를 정리해 줘.');
 assert.ok(await get('select[data-select=routineProject]').inputValue());
 await capture('bot-routine');await get('#routine .primary').click();await gone('#routine');
 await get('[data-go^="routineEdit:"]:visible').click();await has('[data-go^="runRoutine:"]');
 await get('[data-go^="runRoutine:"]').click();await has('#peerLog .reply:not(.live)');
 assert.equal(await page.locator('#peerLog .mine').count(),1);
 assert.ok(await page.evaluate(()=>!!currentThread().runId&&!!currentThread().projectLink));
 await click('routines');await has('.botRoutine.manual');await capture('bot-routines');
 assert.equal(await page.locator('[data-routine]').count(),0);
 const entry=get('.botRoutine.manual .routineLast');
 assert.ok((await entry.innerText()).includes('완료'));
 await entry.click();await has('#botDraft');
 assert.ok(await page.evaluate(()=>!!currentThread().runId),'the last result opens in its original conversation');
 await get('#botDraft').fill('매주 금요일 오후 6시에 이번 주 업무를 요약해 줘.');
 await get('#botDraft').press('Enter');await has('#routine');
 assert.equal(await get('[name=routineRepeat]').inputValue(),'weekly');
 assert.equal(await get('[name=weekday]').inputValue(),'5');
 await get('.routinePolicy summary').click();
 for(const [w,h] of [[1366,820],[1024,720],[820,720],[390,844]]){
  await resize(w,h);await has('#routine');await capture('bot-clock-'+w);
  assert.ok(await page.evaluate(()=>['.botInfo','#routine','.routineTiming','.routineMoment','.botFormEnd'].every(sel=>{
   const el=document.querySelector(sel);return el&&el.scrollWidth<=el.clientWidth+1
  })),'routine overflow '+w)
 }
 await resize(1366,820);await click('routineCancel');await gone('#routine');
 assert.match(await get('#botDraft').inputValue(),/매주 금요일/);
 await click('routines');await click('routineForm');
 await get('#routineName').fill('주간 요약');
 await get('[name=routineRepeat]').selectOption('once');
 await get('#routine [name=armed]').uncheck();
 await get('#routineInstruction').fill('이번 주 업무를 요약해 줘.');
 await get('#routine [data-select=routineBot]').selectOption('1');
 for(const [w,h] of [[1366,820],[390,844]]){
  await resize(w,h);await capture('bot-clock-list-'+w);
  assert.ok(await page.evaluate(()=>document.getElementById('routine').scrollWidth<=document.getElementById('routine').clientWidth+1),'list form overflow '+w)
 }
 await resize(1366,820);await get('#routine .primary').click();await gone('#routine');
 assert.ok(await page.evaluate(()=>state.routines.at(-1).scheduleState==='paused'));
 await click('projects');await has('#draft');assert.deepEqual(errors,[])
}
module.exports={exercise,bots,database,terminal};
