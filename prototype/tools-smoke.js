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
  const shots=new Set(),bus=new BroadcastChannel('skiff-git-test');
  bus.onmessage=e=>shots.add(e.data);
  const shot=async stage=>{
   if(!['shots','ux','pg-shots'].includes(phase))return;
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
   await wait(()=>$('.dbPanel .serviceFoot'),'empty catalog');
   await shot('ux');
   return emit('smoke-result','passed')
  }
  if(phase==='postgres'||phase==='pg-shots'){
   await wait(()=>$('#sqlText')?.dataset.pg,'native editor');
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
   click('pg:schema');
   await wait(()=>$('.pgTable'),'schema');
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
   click('pg:draft:0');check(ui.modal==='toolDraft','missing draft confirmation');click('close');
   click('pg:tab:'+last);
   $('#sqlText').setSelectionRange(0,6);
   for(const i of [0,4,4,3,4,2,4,5,4,0,4]){
    click('tool:'+i);
    if(i===4)check($('#sqlText')?.dataset.pg===last&&$('#sqlText').selectionEnd===6,'SQL tab or selection lost')
   }
   check($('#sqlText').value==='SELECT 22'&&cur().draft===initialDraft,'lost SQL or chat draft');
   click('pg:run');await wait(()=>ui.modal==='pgAsk','second approval');click('close');
   check(!$('.resultGrid')&&!dialog.open,'dismissed approval executed');
   click('pg:tab:'+first);click('pg:draft:0');$('#insertToolDraft').click();
   check(cur().draft.startsWith(initialDraft)&&cur().draft.includes('pending = '+pairs[0][1]),'append row to draft');
   await emit('smoke-progress',{ux:'select, schema, tab recovery, draft, repeated tool switching passed'});
   await emit('smoke-progress',{pairs});return emit('smoke-result','passed')
  }
  await go('hostTools:list:database');
  if(phase==='restored'){
   const data=await lookup();
   check(data.profiles.length===4&&data.profiles.every(p=>p.health.state==='unknown'),'connection restore, transient status cleared');
   const db=data.profiles.find(c=>c.profile.driver==='postgres');
   check(db.profile.main&&!db.profile.workers&&!db.profile.shared&&db.profile.overrides.write==='deny','restore permissions');
   check(data.profiles.find(c=>c.profile.driver==='http').profile.shared,'shared profile restored');
   click('hostTools:edit:'+db.id);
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
   click('hostTools:check:'+db.id);
   await wait(()=>$('[data-health="reachable"]'),'tcp check')
  }
  click('hostTools:preview:'+db.id);
  await wait(()=>$('.hostPolicies'),'policy preview');
  check($$('.hostPolicies tbody tr')[1].textContent.includes('자동자동차단'),'effective read policy');
  await shot('tools-policies');click('hostTools:back');
  closeModal();click('tool:3');await go('hostTools:list:terminal');
  const terminal=await create('local','프로젝트 셸');
  click('hostTools:check:'+terminal.id);
  await wait(()=>$('[data-health="local"]'),'local path');
  click('hostTools:filter:ssh');await create('ssh','개발 서버',22);
  closeModal();click('tool:2');await go('hostTools:list:browser');
  await create('http','업무 보드',5179);
  click('hostTools:filter:all');
  check($$('[data-host-profile]').length===4,'all profiles');
  await shot('tools-list');closeModal();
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
   click('termControl:'+key);
   await wait(()=>!liveTerm.viewers.get(key)?.granted,'reclaim');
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
   click('detach');
   await wait(()=>arrived.has('outer')&&!desktop.out&&ready(1)&&screen().includes('MOVE_81'),'live terminal redock',20);
   check(currentTab().focus===key,'outer reattachment changed handle');
   click('tear:3:'+terminalState().index);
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
