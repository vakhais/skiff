// Exercises the native, host-owned registry only on a fresh test profile.
(async()=>{
 const emit=window.__TAURI__.event.emit,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const check=(ok,reason)=>{if(!ok)throw Error(reason)};
 const wait=async(fn,stage,seconds=12)=>{
  const start=Date.now();
  while(Date.now()-start<seconds*1000){
   if(fn())return;
   await pause(60)
  }
  throw Error(stage+' '+($('#hostFeedback')?.textContent||'').slice(0,125))
 };
 const click=key=>{const item=$('[data-go="'+key+'"]');check(item,key);item.click()};
 const lookup=()=>localHost().command('tools',{op:'catalog'});
 const go=async(key)=>{click(key);await wait(()=>$('.hostToolTabs'),'open '+key)};
 const named=(f,name,value)=>{
  const el=f.elements.namedItem(name);
  if(typeof value==='boolean')el.checked=value;else el.value=value;
  el.dispatchEvent(new Event('change',{bubbles:true}))
 };
 const save=async f=>{f.requestSubmit();await wait(()=>$('.hostToolTabs'),'save')};
 const terminalText=()=>{
  const term=liveTerm.viewers.get(currentTab().focus)?.term,b=term?.buffer.active;
  return b?Array.from({length:b.length},(_,i)=>b.getLine(i).translateToString(true)).join(''):''
 };
 const windows=new BroadcastChannel('skiff-term-test'),arrived=new Set();
 windows.onmessage=e=>arrived.add(e.data);
 try{
  await wait(()=>desktop.ready,'desktop');
  if(desktop.child){
   const tag=desktop.inner?'inner':'outer';
   if($('.pgWorkspace')){
    const editor=$('#sqlText');
    check(editor?.dataset.pg&&$('.resultGrid tbody tr'),'detached editor state');
    check(!$('#dbSecret')&&!$('[data-go^="hostTools"]'),'detached credentials');
    const number=desktop.inner?8:9;
    const text='SELECT label FROM qa_records WHERE id = '+number;
    editor.value=text;editor.dispatchEvent(new Event('input',{bubbles:true}));
    click('pg:run');await wait(()=>ui.modal==='pgAsk','detached approval');click('pg:confirm');
    await wait(()=>$('.resultGrid tbody tr')?.cells[0]?.textContent==='검증 '+number,'detached '+tag);
    const uid=cur().uid,tab=editor.dataset.pg;
    windows.postMessage('sql-'+tag);
    if(!desktop.inner){
     await wait(()=>cur().uid!==uid&&!$('#sqlText')&&!!$('.dbPanel'),'isolated repo',18);
     windows.postMessage('sql-away');
     await wait(()=>cur().uid===uid&&$('#sqlText')?.dataset.pg===tab,'original SQL connection',18);
     check($('#sqlText').value===text&&$('.resultGrid tbody tr')?.cells[0]?.textContent==='검증 9','lost result');
     windows.postMessage('sql-returned');
     click('dock')
    }
    return
   }
   const snapshot=step=>{
    const output=terminalText(),term=liveTerm.viewers.get(currentTab().focus)?.term;
    return emit('smoke-progress',{step,tag,status:$('.ptyFoot small')?.textContent,hidden:document.hidden,
     cols:term?.cols,rows:term?.rows,length:output.length,original:output.includes('SK_42'),prompt:output.includes('SK_'),
     fragment:output.includes('42'),moved:output.includes('MOVE_'),digits:/8[12]/.test(output),service:!!$('[data-service]')})
   };
   try{await wait(()=>$('.ptyFoot small')?.textContent==='사용자 제어'&&terminalText().includes('SK_42'),tag+' terminal output',7)}
   catch(e){await snapshot('reattach');throw e}
   check(!$('[data-go^="termControl:"]')&&!$('[data-go="termPlus"]')&&!$('.terminalInput'),tag+' unsupported actions');
   const marker=desktop.inner?82:81;
   liveTerm.viewers.get(currentTab().focus).term.input(navigator.platform.includes('Win')?
    "echo ('MOVE_'+"+marker+")\r":"echo MOVE_$((0+"+marker+"))\r");
   try{await wait(()=>terminalText().includes('MOVE_'+marker),tag+' terminal input',7)}
   catch(e){await snapshot('input');throw e}
   windows.postMessage(tag);
   if(!desktop.inner){await pause(200);click('dock')}
   return
  }
  const phase=await sourceApi('local_projects',{action:'restartPhase'});
  if(phase==='agent-setup-live'){
   const ids=['codex','claude'];
   await loadProviders('settings');
   check(ids.every(id=>providerOf({provider:id}).need==='cli'),'expected blank fixture');
   settings(4);
   for(const id of ids)click('agentSetup:'+id);
   await wait(()=>ids.every(id=>!setupState.get(id)?.busy),'install',390);
   for(const id of ids){
    check(providerOf({provider:id}).ready,id+' not installed '+(setupState.get(id)?.error||''));
    await wait(()=>agentAuth[id]&&agentAuth[id]!=='loading',id+' CLI sign-in',35);
    check(agentAuth[id].signedIn,id+' requires login on this computer');
    await emit('smoke-progress',{provider:id,installed:true,signedIn:true})
   }
   leaveSettings();
   for(const id of ids){
    newAgentChat(id);
    const s=cur(),token='SKIFF_'+crypto.randomUUID().slice(0,8);
    check(s.provider===id&&!s.localId&&!s.messages.length,id+' expected blank chat');
    const draft=$('#draft');
    draft.value='Reply with exactly '+token+'. Do not use tools.';
    draft.dispatchEvent(new Event('input',{bubbles:true}));
    click('send');
    await wait(()=>s.messages.length>=2&&!running(s),id+' conversation',180);
    check(s.run.providerSessionId&&s.status==='완료'&&s.messages.at(-1)?.text?.includes(token)&&$('#history')?.textContent.includes(token),id+' missing response ('+s.status+')');
    await emit('smoke-progress',{provider:id,replyInConversation:true})
   }
   return emit('smoke-result','passed')
  }
  const shots=new Set(),bus=new BroadcastChannel('skiff-git-test');
  bus.onmessage=e=>shots.add(e.data);
  const shot=async stage=>{
   if(!['shots','ux','pg-shots','sql-shots'].includes(phase))return;
   await emit('smoke-progress',{stage});
   await wait(()=>shots.has(stage),stage,60)
  };
  await refreshRoots();
  const front=localRoots.find(r=>r.name==='lab.front');
  check(front,'front');
  const s=state.sessions.find(t=>t.provider&&t.localId===front.id);
  if(s)openSession(state.sessions.indexOf(s));else newAgentChat('codex',front);
  const initialDraft=cur().draft='오늘 변경된 업무 목록을 정리해 줘.';render();
  click('tool:4');
  if(phase==='ux'){
   await wait(()=>$('.dbPanel [data-go="hostTools:create:database"]'),'empty catalog');
   await shot('ux');
   return emit('smoke-result','passed')
  }
  if(phase==='sql-matrix'||phase==='sql-shots'){
   const data=await lookup(),profiles=data.profiles;
   check(profiles.length===3,'test profiles');
   const fill=(el,text)=>{
    el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}))
   };
   const key=(el,key,options)=>el.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options}));
   const sql='SELECT id, label, note\nFROM qa_records\nORDER BY id\nLIMIT 12';
   const active=[];
   await wait(()=>$('[data-go^="pg:open:"]'),'SQL picker');
   for(const [i,row] of profiles.entries()){
    if(i)click('pg:pick');
    click('pg:open:'+row.id);
    await wait(()=>$('#sqlText')?.dataset.pg,'DB editor '+i);
    check($('.pgHost').textContent.includes('TLS')&&$('.pgHost').textContent.includes(sqlView.engines[row.profile.driver]),'identity '+i);
    const id=$('#sqlText').dataset.pg;
    active.push(id);
    click('pg:schema');await wait(()=>$('.pgTable'),'schema '+i);
    click('pg:more');await wait(()=>!$('[data-go="pg:more"]')&&!$('[data-go="pg:stopSchema"]'),'next schema page');
    fill($('#pgFilter'),'field_210');check($('.pgColumn')?.textContent.includes('field_210'),'schema page');
    fill($('#pgFilter'),'marker');check($('.pgColumn')?.textContent.includes('marker'),'filter column');
    fill($('#pgFilter'),'missing');check(!$('.pgTable'),'empty filter');
    fill($('#pgFilter'),'');click('pg:table:0');
    click('pg:preview:0');
    const quote=row.profile.driver==='postgres'?'"':'`';
    check($('#sqlText').value.includes(quote+'qa_records'+quote)&&!$('.resultGrid'),'quote');
    click('pg:close:'+$('#sqlText').dataset.pg);
    let editor=$('#sqlText');check(editor.dataset.pg===id,'tab close');
    editor.focus();fill(editor,'SELECT * FROM qa_');editor.setSelectionRange(editor.value.length,editor.value.length);
    key(editor,' ',{code:'Space',ctrlKey:true});check(!!$('#pgSuggest [role=option]'),'autocomplete');
    const list=$('#pgSuggest').getBoundingClientRect(),box=editor.getBoundingClientRect();
    check(list.bottom<=box.top+2||list.top>=box.bottom-2,'completion covers editor');
    key(editor,'Tab');check(editor.value.includes(quote+'qa_records'+quote),'completion');
    fill(editor,phase==='sql-shots'?sql+';':sql+'; SELECT 0');editor.setSelectionRange(0,sql.length);
    key(editor,'Enter',{ctrlKey:true,isComposing:true});check(!dialog.open,'IME sent query');
    key(editor,'Enter',{ctrlKey:true});await wait(()=>ui.modal==='pgAsk','query approval');
    check(dialog.textContent.includes(sql)&&!dialog.textContent.includes('SELECT 0'),'selected SQL');
    click('pg:confirm');await wait(()=>$('.resultGrid tbody tr'),'grid '+i);
    check($$('.resultGrid tbody tr').length===12&&$('.resultGrid tbody tr').cells[2].textContent==='NULL','row count');
    click('pg:sort:0');click('pg:sort:0');
    check($('.resultGrid tbody tr').cells[0].textContent==='12','descending numeric');
    fill($('#pgFind'),'검증 11');
    check($$('.resultGrid tbody tr').length===1&&$('[data-go="pg:draft:10"]'),'filtered original row index');
    click('pg:draft:10');await wait(()=>cur().refs.some(r=>r.type==='rows'),'row reference');
    check(!dialog.open&&!JSON.stringify(cur().refs).includes('검증 11')&&!cur().draft.includes('검증 11'),'row text in draft');
    cur().refs=cur().refs.filter(r=>r.type!=='rows');
    fill($('#pgFind'),'');
    click('pg:history');click('pg:recall:0');
    check($('#sqlText').value===sql&&!$('.resultGrid')&&!dialog.open,'safe recall');
    const recalled=$('#sqlText').dataset.pg;
    click('pg:close:'+recalled);click('pg:undo');check($('#sqlText').dataset.pg===recalled,'undo');
    click('pg:tab:'+id);
    check($$('.resultGrid tbody tr').length===12,'results restored');
    await emit('smoke-progress',{sqlPanel:row.profile.driver,rows:12});
   }
   for(let i=0;i<profiles.length;i++){
    click('pg:pick');click('pg:open:'+profiles[i].id);
    for(const n of [4,4,3,4,5,4,0,4])click('tool:'+n);
    check($('#sqlText')?.dataset.pg===active[i]&&$('.resultGrid tbody tr').cells[0].textContent==='12','connection state '+i)
   }
   check(cur().draft===initialDraft,'draft changed');
   check(!JSON.stringify(state).includes('qa_records'),'SQL in workspace');
   await shot('sql-db');
   if(phase==='sql-matrix'){
    perform('tear:4:0');
    await wait(()=>arrived.has('sql-inner')&&$('[data-go^="rejoin:"]'),'inner SQL');
    $('[data-go^="rejoin:"]').click();
    await wait(()=>!innerPorts.size&&$('.resultGrid tbody tr')?.cells[0]?.textContent==='검증 8','inner SQL restored');
    check($('#sqlText')?.dataset.pg===active[2]&&$('#sqlText').value.endsWith('= 8'),'inner draft restored');
    perform('detach');
    await wait(()=>arrived.has('sql-outer'),'outer SQL');
    const origin=cur().uid,other=localRoots.find(r=>r.name==='lab.api');
    check(!!other,'second SQL repo');
    newAgentChat('codex',other);
    await wait(()=>arrived.has('sql-away'),'switch to empty repo');
    openSession(state.sessions.findIndex(t=>t.uid===origin));
    await wait(()=>arrived.has('sql-returned')&&!desktop.out,'detached SQL project round trip',22);
    click('tool:4');await wait(()=>$('.resultGrid tbody tr')?.cells[0]?.textContent==='검증 9','outer SQL restored');
    check($('#sqlText')?.dataset.pg===active[2]&&$('#sqlText').value.endsWith('= 9'),'outer draft restored');
    await emit('smoke-progress',{sqlWindows:'inner and outer query, repo switch, redock, selection and results'})
   }
   await go('hostTools:list:database');
   for(const row of profiles){
    click('hostTools:test:'+row.id);
    await wait(()=>$('[data-host-profile="'+row.id+'"] [data-health="authenticated"]'),'authenticated');
    click('hostTools:more:'+row.id);click('hostTools:edit:'+row.id);
    const form=$('#hostConnection');
    check(!$('#dbSecret').value&&$('#dbSecret').placeholder.includes('저장됨'),'password reflection');
    check(form.elements.tls.checked&&form.elements.tls.disabled,'external TLS');
    check(form.elements.queries.checked&&form.elements.main.checked&&form.elements.workers.checked,'access');
    fill(form.elements.login,'another');check($('#dbClear').hidden,'credentials move');
    click('hostTools:back')
   }
   click('hostTools:new');
   const form=$('#hostConnection');
   named(form,'driver','mariadb');
   named(form,'name','새 조회 연결');named(form,'database','example');named(form,'login','reader');
   fill(form.elements.address,'127.0.0.1');
   check(!form.elements.tls.disabled&&!form.elements.tls.checked,'loopback TLS optional');
   fill(form.elements.address,'db.example.org');check(form.elements.tls.checked&&form.elements.tls.disabled,'TLS forced');
   const secret=crypto.randomUUID();fill($('#dbSecret'),secret);
   check(form.elements.queries.disabled,'SQL requires a role');
   named(form,'main',true);named(form,'queries',true);named(form,'main',false);
   check(!form.elements.queries.checked&&form.elements.queries.disabled,'removed last actor');
   named(form,'main',true);named(form,'workers',true);named(form,'queries',true);
   check($('#actorNote').textContent.includes('메인·워커'),'role summary');
   await shot('sql-form');
   await save(form);
   const updated=await lookup(),created=updated.profiles.find(r=>r.profile.name==='새 조회 연결');
   check(created?.hasPassword&&!JSON.stringify(updated).includes(secret)&&!JSON.stringify(state).includes(secret),'credential');
   click('hostTools:more:'+created.id);click('hostTools:edit:'+created.id);click('hostTools:remove:'+created.id);click('hostTools:delete:'+created.id);
   await wait(()=>$('.hostToolTabs'),'remove credential');
   check((await lookup()).profiles.length===3,'credential deleted');
   return emit('smoke-result','passed')
  }
  if(phase==='postgres'||phase==='pg-shots'){
   await wait(()=>$('.pgExplorer'),'connection');
   check($('.pgDock #sqlText')?.dataset.pg&&$$('#sqlText').length===1,'single docked SQL editor');
   click('pg:new');
   check(!$('.pgDock')&&$$('#sqlText').length===1,'one editor after moving to centre');
   await wait(()=>$('.sqlView #sqlText')?.dataset.pg,'native editor');
   check(!$('[data-go="pg:sample"],[data-go="links:DB"]'),'demo leaked into project');
   const first=$('#sqlText').dataset.pg;
   click('pg:pick');await wait(()=>ui.modal==='pgPick','native picker');
   $('[data-go^="pg:open:"]').click();check($('#sqlText')?.dataset.pg===first,'lost active SQL tab');
   const fill=sql=>{const el=$('#sqlText');el.value=sql;el.dispatchEvent(new Event('input',{bubbles:true}))};
   const sql="SELECT m.id, count(t.id) AS pending\nFROM skiff_lab.members m\nLEFT JOIN skiff_lab.tasks t\n  ON t.owner_id = m.id\n  AND t.state <> 'done'\nGROUP BY m.id\nORDER BY pending DESC, m.id LIMIT 5";
   fill(sql+(phase==='pg-shots'?';':'; SELECT 42;'));$('#sqlText').focus();$('#sqlText').setSelectionRange(0,sql.length);
   $('#sqlText').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
   await wait(()=>ui.modal==='pgAsk','SQL approval');click('pg:confirm');
   await wait(()=>$('.resultGrid tbody tr'),'direct SQL');
   const pairs=$$('.resultGrid tbody tr').map(tr=>[tr.cells[0].textContent,tr.cells[1].textContent]);
   check(pairs.length===5,'top five');
   const editor=$('#sqlText'),priorGrid=$('.resultGrid');
   click('pg:run');await wait(()=>ui.modal==='pgAsk','repeat SQL approval');click('pg:confirm');
   check(editor.isConnected&&priorGrid.isConnected,'repeat query blanked editor or result');
   await wait(()=>!pgPanel.busy()&&$$('.resultGrid tbody tr').length===5,'repeat query');
   click('pg:schema');
   await wait(()=>$('.pgTable'),'schema');
   const gridBeforeReload=$('.resultGrid'),sqlBeforeReload=$('#sqlText');
   click('pg:reload');
   await wait(()=>!pgPanel.busy()&&$('.pgTable'),'schema refresh');
   check(gridBeforeReload.isConnected&&sqlBeforeReload.isConnected,'schema refresh replaced SQL workspace');
   const table=$$('.pgTable').find(row=>row.textContent.includes('tasks'));
   table.querySelector('[data-go^="pg:table:"]').click();
   check($('.pgTree').textContent.includes('owner_id')&&$$('.resultGrid tbody tr').length===5,'schema replaced result');
   if(phase==='pg-shots'){
    $('#sqlText').setSelectionRange(0,0);$('#sqlText').scrollTop=0;
    $('#sqlText').dispatchEvent(new Event('selectionchange',{bubbles:true}))
   }
   await shot('postgres');
   $('.pgTree [title^="tasks"][data-go^="pg:preview:"]').click();
   check($('#sqlText').value.includes('"skiff_lab"."tasks"')&&!$('.resultGrid')&&!dialog.open,'preview should only write SQL');
   const sample=$('#sqlText').dataset.pg;
   click('pg:new');fill('SELECT 22');const last=$('#sqlText').dataset.pg;
   click('pg:close:'+sample);check($('#sqlText').dataset.pg===last,'inactive close changed tab');
   click('pg:undo');check($('#sqlText').dataset.pg===sample,'closed tab recovery');
   click('pg:tab:'+first);
   check($$('.resultGrid tbody tr').length===5,'lost result');
   check($('[data-go="pg:draft:0"]'),'missing add row');
   click('pg:tab:'+last);
   $('#sqlText').setSelectionRange(0,6);
   for(const i of [0,4,4,3,4,2,4,5,4,0,4]){
    click('tool:'+i);
    if(i===4)check($('#sqlText')?.dataset.pg===last&&$('#sqlText').selectionEnd===6,'SQL tab or selection lost')
   }
   check($('#sqlText').value==='SELECT 22'&&cur().draft===initialDraft,'lost SQL or chat draft');
   click('pg:run');await wait(()=>ui.modal==='pgAsk','second approval');click('close');
   check(!$('.resultGrid')&&!dialog.open,'dismissed approval executed');
   click('pg:tab:'+first);click('pg:draft:0');await wait(()=>cur().refs.some(r=>r.type==='rows'),'row reference');
   check(cur().draft===initialDraft,'row text in draft');
   await emit('smoke-progress',{ux:'select, schema, tab recovery, draft, repeated tool switching passed'});
   await emit('smoke-progress',{pairs});return emit('smoke-result','passed')
  }
  // The only usable connection opens by itself once the list is read. Its name
  // leads to the others and to their settings.
  if(phase==='restored'){await wait(()=>$('[data-go="pg:pick"]'),'the only connection opens');click('pg:pick')}
  await go('hostTools:list:database');
  if(phase==='restored'){
   const data=await lookup();
   check(data.profiles.length===4&&data.profiles.every(p=>p.health.state==='unknown'),'connection restore, transient status cleared');
   const db=data.profiles.find(c=>c.profile.driver==='postgres');
   check(db.profile.main&&!db.profile.workers&&!db.profile.shared&&db.profile.overrides.write==='deny','restore permissions');
   check(data.profiles.find(c=>c.profile.driver==='http').profile.shared,'shared profile restored');
   click('hostTools:more:'+db.id);click('hostTools:edit:'+db.id);
   click('hostTools:remove:'+db.id);click('hostTools:delete:'+db.id);
   await wait(()=>$('.hostToolTabs'),'delete');
   check((await lookup()).profiles.length===3,'removed');
   return emit('smoke-result','passed')
  }
  check((await lookup()).profiles.length===0,'empty test registry');
  const create=async(driver,name,port)=>{
   click('hostTools:new');const f=$('#hostConnection');check(f,'form');
   named(f,'driver',driver);named(f,'name',name);
   if(port){
    named(f,'address','127.0.0.1');named(f,'port',String(port))
   }
   check(!f.elements.shared.checked&&f.elements.shared.disabled,'no implicit sharing');
   named(f,'main',true);named(f,'workers',driver!=='postgres');
   if(driver==='local')named(f,'commands',true);
   if(driver==='http')named(f,'shared',true);
   if(driver==='postgres'){
    named(f,'database','lab');named(f,'login','lab_user');check(!f.elements.queries.checked,'no implicit query');named(f,'queries',true);
    named(f,'policy_write','deny');await shot('tools-form')
   }
   await save(f);
   const data=await lookup(),row=data.profiles.find(r=>r.profile.name===name);
   check(row?.profile.repos.includes(front.id),'linked repo');
   return row
  };
  const port=Number(phase)||5432;
  const db=await create('postgres','업무 DB',port);
  check(!resources().DB.includes('업무 DB'),'demo and host profiles isolated');
  if(phase!=='shots'){
   // Loopback PostgreSQL offers a pgpass login probe on the row. The
   // disposable listener speaks TCP only. Use the explicit TCP action.
   const summary=$('.connLine .computerName summary');
   check(summary?.textContent.includes('업무 DB')&&!summary.textContent.includes('127.0.0.1'),'compact connection');
   summary.click();
   check(summary.parentElement.open&&summary.parentElement.textContent.includes('127.0.0.1'),'destination on demand');
   if($('[data-go="hostTools:test:'+db.id+'"]'))click('hostTools:more:'+db.id);
   click('hostTools:check:'+db.id);
   await wait(()=>$('[data-health="reachable"]'),'tcp check')
  }
  click('hostTools:more:'+db.id);click('hostTools:preview:'+db.id);
  await wait(()=>$('.hostPolicies'),'policy preview');
  check($$('.hostPolicies tbody tr')[1].textContent.includes('자동자동차단'),'effective read policy');
  await shot('tools-policies');click('hostTools:back');
  leaveSettings();click('tool:3');await go('hostTools:list:terminal');
  const terminal=await create('local','프로젝트 셸');
  click('hostTools:check:'+terminal.id);
  await wait(()=>$('[data-health="local"]'),'local path');
  click('hostTools:filter:ssh');await create('ssh','개발 서버',22);
  leaveSettings();click('tool:2');await go('hostTools:list:browser');
  await create('http','업무 보드',5179);
  click('hostTools:filter:all');
  check($$('[data-host-profile]').length===4,'all profiles');
  await shot('tools-list');leaveSettings();
  {
   click('tool:3');await wait(()=>$('[data-go="termLive"]'),'terminal list');click('termLive');
   await wait(()=>$('[data-go="termLaunch:0"]'),'terminal menu');
   click('termLaunch:0');
   const ready=n=>liveTerm.viewers.size===n&&$$('.ptyFoot small').length===n&&$$('.ptyFoot small').every(e=>e.textContent==='사용자 제어');
   await wait(()=>ready(1),'pty active');
   const screen=terminalText;
   const win=navigator.platform.includes('Win');
   await wait(()=>screen().trim()&&(!win||screen().includes('PS ')),'pty prompt',25);
   liveTerm.viewers.get(currentTab().focus).term.input(win?"echo ('SK_'+(20+22))\r":"echo SK_$((20+22))\r");
   await wait(()=>screen().includes('SK_42'),'pty output');
   await shot('terminal-live');
   const key=currentTab().focus;
   const firstTerm=liveTerm.viewers.get(key).term;
   const size=()=>{
    const fit=new window.FitAddon.FitAddon();fit.activate(firstTerm);
    return {pixels:firstTerm.element.parentElement.clientWidth,fit:fit.proposeDimensions().cols}
   };
   await wait(()=>firstTerm.cols===size().fit,'initial fit');
   const width=firstTerm.cols,initial=size();
   const sizes=[];
   const measure=step=>{
    const view=liveTerm.viewers.get(key)?.term,b=view?.buffer.active;
    const lines=b?Array.from({length:b.length},(_,i)=>b.getLine(i).translateToString(true)):[];
    const text=lines.join('');
    sizes.push({step,...size(),focus:currentTab().focus===key,same:firstTerm===view,cols:view?.cols,rows:view?.rows,
     lines:lines.length,marker:text.includes('SK_42'),partial:text.includes('SK_'),digits:text.includes('42'),length:text.length})
   };
   measure('before handoff');
   click('termControl:'+key);click('termGrant:'+key);
   await wait(()=>liveTerm.viewers.get(key)?.granted,'handoff');
   check(firstTerm.options.disableStdin&&!liveTerm.canPaste(key),'agent owns a read-only terminal');
   click('termControl:'+key);
   await wait(()=>!liveTerm.viewers.get(key)?.granted,'reclaim');
   check(!firstTerm.options.disableStdin&&liveTerm.canPaste(key),'input restored after reclaim');
   measure('reclaimed');
   click('termSplit:across');await wait(()=>ready(2),'two ptys');
   measure('split');
   const second=leaves(currentTab().root).find(p=>p.id!==key);
   click('termClose:'+second.id);
   await wait(()=>ready(1),'single PTY after split');
   measure('closed split');
   try{await wait(()=>currentTab().focus===key&&screen().includes('SK_42'),'retain first output')}
   catch(e){measure('waited');await emit('smoke-progress',{sizes});throw e}
   click('termSplit:across');await wait(()=>ready(2)&&firstTerm.cols<width,'resized split');
   const right=leaves(currentTab().root).find(p=>p.id!==key);
   await pause(350);
   measure('narrow');
   click('termClose:'+right.id);
   try{await wait(()=>ready(1)&&firstTerm.cols===size().fit&&size().pixels===initial.pixels,'restore terminal width',3)}
   catch(e){measure('width');await emit('smoke-progress',{sizes});throw e}
   await pause(450);
   measure('restored');
   if(firstTerm!==liveTerm.viewers.get(key)?.term||!screen().includes('SK_42')){
    await emit('smoke-progress',{sizes});throw Error('output lost after resize')
   }
   // Move a real PTY. The child receives its existing epoch only, never a
   // catalog, new connection or control-grant capability.
   perform('detach');
   await wait(()=>arrived.has('outer')&&!desktop.out&&ready(1)&&screen().includes('MOVE_81'),'live terminal redock',20);
   check(currentTab().focus===key,'outer reattachment changed handle');
   perform('tear:3:'+terminalState().index);
   await wait(()=>arrived.has('inner')&&$('[data-go^="rejoin:"]'),'inner terminal restore control',20);
   $('[data-go^="rejoin:"]').click();
   await wait(()=>!innerPorts.size&&ready(1)&&screen().includes('MOVE_82'),'live terminal tab redock',20);
   check(currentTab().focus===key,'inner reattachment changed handle');
   await emit('smoke-progress',{terminal:'live shell window and inner tab input and redocking passed'});
   click('termClose:'+currentTab().focus);await wait(()=>!$('.ptyMount'),'end pty');
   await emit('smoke-progress',{terminal:'xterm input, split, output and close passed'})
  }
  check(cur().draft===initialDraft&&$('#draft').value===initialDraft,'draft changed');
  check(!JSON.stringify(state).includes('lab_user'),'account in window state');
  check(!JSON.stringify(state).includes('127.0.0.1:'+port),'connection in document');
  await saveState();
  async function saveState(){await hostStore.flush()}
  await emit('smoke-result','passed')
 }catch(e){await emit('smoke-result',String(e).slice(0,220)+' '+e.stack?.slice(0,125))}
})();
