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
    if(executionModes.join()!=='2,4,5'||[0,1,2,3,4,5].map(defaultMode).join()!=='0,1,2,2,4,4')throw Error('mode defaults');
    planSessions.add(s.uid);
    for(const n of executionModes){
     setMode(s,n);
     if(modeOf(s)!==n||modeOf({uid:'mode-b',localId:root.id})!==4||!planSessions.has(s.uid)||s.run.providerSessionId!=='same')throw Error('mode isolation');
     sessionModes.delete(s.uid);
     if(modeOf(s)!==(n===2?2:4))throw Error('mode restart')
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
   if(document.querySelectorAll('[data-tab]').length!==1)throw Error('not isolated');
   if(n===4){
    await until('SQL transfer',()=>$('#sqlText')?.value==='SELECT 731 AS n;');
    click('dbRun');await until('sqlite result',()=>$('.resultGrid')?.textContent.includes('731'));
   }else if(n===3){
    await until('terminal transfer',()=>$('.terminalInput input')?.value==='echo main');
    fill($('.terminalInput input'),'echo child')
   }else if(n===1)click('commit:1');
   lifecycle.postMessage('ready'+n);
   await until('return '+n,()=>arrived.has('return'+n));
   if(n===1)click('winClose');
   else{click('dockMenu');click(n===4?'dock:left':'dock:bottom')}
  }else{
   click('winMax');await until('maximize',()=>document.querySelector('[data-go=winMax]').title==='이전 크기로');
   click('winMax');await until('restore',()=>document.querySelector('[data-go=winMax]').title==='최대화');
   click('mode:4');
   if(document.querySelectorAll('.peerPane').length!==1||!$('#draft'))throw Error('default worker conversation');
   click('peerCount');
   if(document.querySelectorAll('.peerPane').length!==2)throw Error('compare workers');
   const views=[...document.querySelectorAll('.peerPane')].map(el=>el.getBoundingClientRect());
   const wide=$('.comparing').clientWidth>=720;
   if(wide!==(views[1].left>views[0].left))throw Error('adaptive comparison');
   if(!wide){
    $('.peerPane:not(.writing) .foldedPeer').click();
    if(!document.activeElement.matches('[data-peer]'))throw Error('worker composer focus')
   }
   click('peerCount');
   if(document.querySelectorAll('.peerPane').length!==1)throw Error('single worker');
   click('mode:5');
   if($('.work')||!$('#draft'))throw Error('focus layout');
   click('mode:3');
   if(!$('.gitPanel')||!$('.reviewCenter'))throw Error('review layout');
   click('layouts');dialog.querySelector('[data-go="mode:0"]').click();ui.repo=0;ui.commit=0;ui.db='harbor-dev';click('tool:4');
   fill($('#sqlText'),'SELECT 731 AS n;');
   fill($('#draft'),'native draft');
   const composingEnter=el=>{
    for(const flags of [{isComposing:true},{keyCode:229}]){
     const key=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...flags});
     el.dispatchEvent(key);
     if(key.defaultPrevented)throw Error('IME key was consumed')
    }
   };
   composingEnter($('#draft'));
   if(cur().draft!=='native draft')throw Error('IME composition sent a draft');
   const original=cur(),title=original.name;
   search();composingEnter($('#query'));
   if(!dialog.open||cur()!==original)throw Error('IME search');
   closeModal();renameDialog();fill($('#renameChat input'),'한글 조합');
   composingEnter($('#renameChat input'));
   if(!dialog.open||original.name!==title)throw Error('IME rename');
   closeModal();
   click('layouts');
   for(const space of [1,2,0]){
    click('space:'+space);
    if(document.body.dataset.space!==String(space))throw Error('conversation layout');
   }
   closeModal();
   click('theme');click('appearance:1');click('appearance:0');
   closeModal();
   if($('#draft').value!=='native draft'||$('#sqlText').value!=='SELECT 731 AS n;')throw Error('appearance changed editor input');
   click('detach');click('detach');
   await until('DB window',()=>arrived.has('ready4'));
   click('tool:3');fill($('.terminalInput input'),'echo main');click('detach');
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
   click('dockMenu');click('combine');
   if(document.querySelectorAll('.work').length!==1)throw Error('combine failed');
   click('tool:4');click('dbNew');fill($('#sqlText'),'SELECT 812;');click('tear:4:1');
   await until('query child',()=>arrived.has('inner4'));
   click('tool:3');click('termPlus');click('termOpen:local');
   fill($('.terminalInput input'),'echo inner');click('tear:3:'+terminalState().index);
   await until('shell child',()=>arrived.has('inner3'));
   lifecycle.postMessage('back3');
   await until('term return',()=>$('.terminalInput input')?.value==='echo back');
   lifecycle.postMessage('back4');
   await until('SQL return',()=>$('#sqlText')?.value==='SELECT 913;'&&$('.resultGrid')?.textContent.includes('913'));
   click('dbTab:0');if(!$('.resultGrid')?.textContent.includes('731'))throw Error('sibling result lost');
   // Use a legacy saved model index to catch incorrect labels without a login.
   {
    const original=state.current;
    for(const [provider,name] of Object.entries({codex:'Codex',claude:'Claude Code',antigravity:'Antigravity'})){
     const t={...newSession('Label',2,null,cur().p,0,'로컬 대화'),provider,uid:crypto.randomUUID()};
     state.sessions.push(t);state.current=state.sessions.length-1;render();
     if(!$('.runPill .mono')?.textContent.includes(name)||!$('.welcome h2')?.textContent.includes(name)||!$('#draft')?.placeholder.includes(name))throw Error(provider+' header');
     t.messages.push({model:2,text:'## 결과\n\n~~~js\nconst value = "<button>";\n~~~\n\n![image](https://example.invalid/a)\n\n<button data-go="stop">test</button>',time:'12:00'});render();
     const md=$('#history .markdown');
     if(!md?.querySelector('h2')||!md.querySelector('.hljs-keyword')||md.querySelector('img,[data-go="stop"]')||
        md.querySelector('code').textContent!=='const value = "<button>";\n')throw Error('markdown safety or code text');
     click('wrapCode');
     if(!md.querySelector('.mdCode.wrapped'))throw Error('code wrap');
     if(!$('.runPill .mark-'+provider)||!$('#history .sender .mark-'+provider)||!$('.compHead .mark-'+provider)||$('#history .sender b')?.textContent!==name)throw Error(provider+' sender');
     state.current=original;state.sessions.pop()
    }
    render()
   }
   const mixedTest=false;
   if(mixedTest){
    const original=state.current,fixture=action=>sourceApi('local_projects',{action});
    const roots=await fixture('fixture');
    try{
     await refreshRoots();render();click('localCreate');fill($('#projectTitle'),'Mixed');
     for(const r of roots)dialog.querySelector('[data-go="localAttach:'+r.id+'"]').click();
     fill($('#projectCommand'),'node probe.js');click('localSave');click('localStart:codex');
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
     click('localCreate');fill($('#projectTitle'),'Multi');
     for(const r of roots)dialog.querySelector('[data-go="localAttach:'+r.id+'"]').click();
     fill($('#projectCommand'),'node probe.js');
     click('localSave');click('localStart:codex');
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
      await until(id+' refreshed file tree',()=>$('.fileTree [data-go="localFile:edit.txt"]'));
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
