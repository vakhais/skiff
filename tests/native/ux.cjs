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
 assert.equal(await get('.appbar .runPill .treeMeta').innerText(),'완료');
 assert.ok(!await get('.appbar .runPill').innerText().then(t=>t.includes('구독')));
 for(const [w,h] of [...widths,[1024,720]]){
  await resize(w,h);await has('.appbar [data-go=closeSession]');
  await capture('session-open-'+w)
 }
 await resize(1366,820);
 await current.click({button:'right'});await has(menu);await capture('session-menu');
 assert.ok(!(await get(menu).innerText()).includes('대화 열기'));
 await page.locator('.contextMenu button').filter({hasText:'대화 닫기'}).click();
 await gone('#draft');await gone('.tree [aria-current=true]');await has('.work[data-active=home]');
 await same();await capture('session-closed');
 await key('F2');await gone('dialog');
 await get('.tree [data-go="'+old+'"]').click({button:'right'});await has(menu);
 assert.ok(!(await get(menu).innerText()).includes('대화 닫기'));
 await page.locator('.contextMenu button').filter({hasText:'대화 열기'}).click();
 await has('#draft');await same();
 assert.equal(await get('#draft').inputValue(),start[1]);await has('.dbPanel[data-service]');
 assert.equal(await page.evaluate(()=>cur().run.providerSessionId),thread);
 assert.ok((await get('#history').innerText()).includes('업무 목록을 확인하려면'));
 await key('Control+Shift+p');await get('#cmd').fill('대화 닫기');await key('Enter');
 await gone('dialog');await has('.welcomeActions');
 await get('.welcomeActions [data-go^="session:"]').click();await has('#draft');await same();
 await click('closeSession');await has('.welcomeActions');
 await get('.welcomeActions [data-go=new]').click();await has('#newChatText');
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
 const bots=get('#routine select');
 await bots.click();await has('.selectMenu');await inside();await capture('choices');
 await key('ArrowDown');await key('Enter');await gone(menu);
 assert.equal(await bots.inputValue(),'1');
 await bots.press('Space');await has(menu);await key('ArrowDown');await key('Escape');
 assert.equal(await bots.inputValue(),'1');
 await get('#routine .primary').click();
 await has('[data-go^="routineEdit:"]');
 assert.deepEqual(await page.evaluate(()=>{const r=state.routines.at(-1);return [r.time,r.bot]}),['23:59',0]);
 await page.locator('[data-go^="routineEdit:"]').last().click();
 await get('[data-clock]').click();await key('ArrowDown');await key('ArrowRight');await key('ArrowDown');
 await get('#routine .primary').click();await has('[data-go^="routineEdit:"]');
 assert.equal(await page.evaluate(()=>state.routines.at(-1).time),'00:00');
 await page.locator('[data-go^="routineEdit:"]').last().click();
 await get('#routineTime').fill('0001');await key('Enter');await has('[data-go^="routineEdit:"]');
 assert.equal(await page.evaluate(()=>state.routines.at(-1).time),'00:01');
 await key('Escape');
 await gone('dialog');
 await click('bots');await has('#botDraft');
 await has('.botDesk+footer [data-go="botEdit"]');
 await get('#botDraft').fill('봇에서만 보이는 초안');
 await click('botPanel:1');await capture('bot');
 await click('botPanel:2');await has('#botProfile');
 await get('#botProfile [data-select="botModel"]').click();await has(menu);
 await key('Escape');await gone(menu);
 await click('projects');await has('#draft');
 assert.equal(await get('#draft').inputValue(),start[1]);
 await click('bots');assert.equal(await get('#botDraft').inputValue(),'봇에서만 보이는 초안');
 await click('projects');
 await click('host');await has('#peerRooms');await click('peer:add');await has('#peerPair');
 assert.ok(await get('#peerConnect').isDisabled());
 await get('#peerCode').fill('sample');
 assert.ok(await get('#peerConnect').isEnabled());
 await get('#peerCode').click({button:'right'});await has(menu);
 assert.ok(!(await get(menu).innerText()).includes('복사'));
 await key('Escape');await key('Escape');await gone('dialog');
 assert.equal(await page.locator('#peerCode').count(),0);
 await get('.tree [data-go^="localEdit:"]').click();await has('#projectTitle');
 await get('.repoEntry [data-repo-more]>summary').click();
 await get('.repoEntry select[data-cap]').click();await has(menu);await inside();
 await key('Escape');await key('Escape');await gone('dialog');
 await click('tool:5');await has('.fileNode');
 await get('.fileNode[data-go]').click({button:'right'});await has(menu);
 assert.ok((await get(menu).innerText()).includes('경로 복사'));
 await key('Escape');await click('tool:4');
 await get('[data-go="tool:4"]').click({button:'right'});await has(menu);await inside();
 assert.ok(!(await get(menu).innerText()).includes('창으로 분리'));
 await key('Escape');await click('toolList');await has(menu);await key('Escape');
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
 await click('inbox');await has('#realRequests .empty');
 await page.evaluate(()=>{
  cur().messages.push({activity:[{id:'example-request',kind:'command'}]});
  approvalIds.add('example-request');refreshRequests()
 });
 await has('#realRequests [data-go^="jump:"]');await capture('inbox');
 assert.equal(await get('.bell').innerText(),'1');
 await page.evaluate(()=>{cur().messages.pop();approvalIds.delete('example-request');refreshRequests()});
 await has('#realRequests .empty');await gone('.bell');await key('Escape');
 await key('Control+Shift+p');await has('#cmd');
 await get('#cmd').fill('DB');await key('Enter');await gone('dialog');
 await has('.dbPanel[data-service]');await capture('empty-db');
 await click('hostTools:list:database');await click('hostTools:new');
 const driver=get('#hostConnection select[name=driver]');
 await driver.click();await has('.selectMenu');await inside();
 await key('End');await key('Escape');assert.equal(await driver.inputValue(),'postgres');
 await driver.click();await page.keyboard.type('my');await capture('drivers');await key('Enter');
 assert.equal(await driver.inputValue(),'mysql');await key('Escape');await gone('dialog');
 await click('tool:2');await click('webExample');await has('[data-go="webIndex"]');
 await click('webIndex');await has('[data-service="browser"]');
 await click('tool:3');await has('[data-service="terminal"]');
 await click('tool:4');await has('[data-service="database"]');
 await key('Control+Shift+p');await get('#cmd').fill('테마 변경');await key('Enter');
 await has('#settings [data-select=appearance]');await get('#settings [data-select=appearance]').selectOption('1');
 const paper=await page.evaluate(()=>themes.findIndex(t=>t[0]==='페이퍼'));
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
 await catalog({page,click,get,key,has,gone,capture});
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
 await page.locator('.contextMenu button').filter({hasText:'초안에 추가'}).click();
 await page.locator('#insertToolDraft').waitFor();
 assert.ok((await page.locator('dialog[open] .logs').innerText()).includes('pending = 4'));
 await key('Escape');await stable();
 assert.deepEqual(errors,[]);
 console.log('PostgreSQL layout, 8 tabs, keyboard, context menu, explicit approval and result retention passed')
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
  await menu();await item('초안에 추가').click({timeout:2000});
  await page.locator('#insertToolDraft').waitFor({timeout:2000});
  assert.match(await page.locator('dialog[open] .logs').innerText(),/SK_42/);
  await page.keyboard.press('Escape');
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
module.exports={exercise,database,terminal};
