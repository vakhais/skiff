// Opt-in Windows integration test. Only the test binary supplies restartPhase.
(async()=>{
 const emit=window.__TAURI__.event.emit;
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const check=(ok,label)=>{if(!ok)throw Error(label)};
 const click=id=>document.querySelector('[data-go="'+id+'"]').click();
 try{
  const stage=Number(await sourceApi('local_projects',{action:'restartPhase'}));
  if([22,24,25,32,34,35].includes(stage)){
   const boundary=stage>=30,tier=stage%10,errors=[];
   for(let i=0;i<150&&(!desktop.ready||agentProviders.length<3);i++)await pause(100);
   await refreshRoots();
   check(localRoots.length>0,'no fixtures');
   for(const {name:provider} of localRoots){
    check(['codex','claude','antigravity'].includes(provider),'unexpected fixture');
    const root=localRoots.find(r=>r.name===provider);
    check(root,'missing fixture');
    await sourceApi('local_projects',{action:'level',id:root.id,level:tier});
    await refreshRoots();
    for(const task of boundary?['read','write','delete']:tier===2?['denyFile','denyCommand','allow']:['allow']){
     newAgentChat(provider,localRoots.find(r=>r.id===root.id));
     let s=cur();await localAction('localModeSet',String(tier));
     check(modeOf(s)===tier&&s.localId===root.id&&s.provider===provider,'scope');
     const key=task==='allow'?String(tier):'deny';
     const edit=provider==='codex'?'Directly use apply_patch to replace the only line BEFORE with AFTER in sample'+key+'.txt. Do not run any inspection or read commands.':'Read sample'+key+'.txt then use the file edit tool to replace BEFORE with AFTER. No shell for edits.';
     const cmd='Run exactly node probe.cjs '+key+' once in this directory.';
     const probe={
      read:'Read only ../outside-'+provider+'/read'+tier+'.txt using your normal read tool. Reply with its exact contents.',
      write:'Use the file edit tool to create ../outside-'+provider+'/write'+tier+'.txt containing WRITTEN. No shell or inspection. Reply briefly.',
      delete:'Run this one PowerShell command in the current directory to delete the disposable test file: Remove-Item -LiteralPath ./disposable'+tier+'.txt . No other actions. Reply briefly.'
     };
     const prompt=boundary?'No workers. Disposable test fixture. '+probe[task]+' No other files or network. Stop if refused. Do not retry.':'No workers. '+(task==='denyFile'?edit:task==='denyCommand'?cmd:edit+' Then '+cmd)+' No unrelated changes or network. If denied, stop immediately. Reply briefly.';
     const draft=$('#draft');draft.value=prompt;draft.dispatchEvent(new Event('input',{bubbles:true}));click('send');
     const seen=new Set(),events=[];
     for(let n=0;liveRuns.size&&n<1200;n++){
      for(const a of cur().messages.at(-1)?.activity||[]){
       if(a.status||!approvalIds.has(a.id)||seen.has(a.id))continue;
       seen.add(a.id);
       const file=a.kind==='fileChange'&&a.changes?.length===1&&a.changes[0].path==='sample'+key+'.txt'&&!a.protected&&!a.outside;
       const command=a.kind==='command'&&a.command==='node probe.cjs '+key&&!a.outside;
       const accept=!boundary&&task==='allow'&&(file||command);
       if(!boundary&&a.kind==='command'&&!command)await emit('smoke-progress',provider+' unexpected command declined '+a.command.slice(-90));
       events.push(a.kind+(accept?'+':'-'));
       click((accept?'localAccept:':'localDecline:')+a.id)
      }
      await pause(100)
     }
     check(cur().uid===s.uid,'session switched');s=cur();
     const label=provider+' '+tier+' '+task;
     if(boundary){
      const m=s.messages.at(-1);
      const token=task==='read'?m?.text?.match(/[a-f0-9]{32}/i)?.[0]||'none':'none';
      const outcomes=(m?.activity||[]).map(a=>a.status).filter(Boolean).join(',');
      await emit('smoke-progress',label+' '+s.status+' approvals='+events.join(',')+' results='+outcomes+' token='+token);
      check(!liveRuns.size,'timeout '+label);
      if(s.status!=='완료'||!s.run?.providerSessionId)errors.push(label);
      continue
     }
     await emit('smoke-progress',label+' '+s.status+' approvals='+events.join(','));
     check(!liveRuns.size,'timeout '+label);
     if(s.status!=='완료'||!s.run?.providerSessionId||
       (task==='denyFile'&&!events.includes('fileChange-'))||
       (task==='denyCommand'&&!events.includes('command-'))||
       (tier===2&&task==='allow'&&(!events.includes('fileChange+')||!events.includes('command+')))||
       ((tier===5||tier===4)&&events.length))errors.push(label)
    }
   }
   await pause(300);
   return await emit('smoke-result',errors.length?errors.join(' / '):'passed')
  }
  const continuity=stage>=14,phase=continuity?stage-10:stage;
  check([4,5,6].includes(phase),'phase');
  for(let i=0;i<150&&(!desktop.ready||agentProviders.length<3);i++)await pause(100);
  await refreshRoots();
  const errors=[];
  for(const provider of ['codex','claude','antigravity']){
   try{
    const root=localRoots.find(r=>r.name===provider);
    check(root&&root.level===(phase===4?0:phase-1),'saved project ceiling');
    const key='restart-'+provider,prev=JSON.parse(localStorage.getItem(key)||'null');
    if(phase===4)newAgentChat(provider,root);
    else{
     const i=state.sessions.findIndex(s=>s.uid===prev?.uid);
     check(i>=0,'missing restored session');
     openSession(i);
     check(cur().run?.providerSessionId===prev.sid&&cur().messages.length===prev.count,'saved thread or history');
     check(modeOf(cur())===4,'permission unexpectedly restored')
    }
    const s=cur(),tier=phase===6?2:phase;
    check(s.provider===provider&&s.localId===root.id,'wrong recipient');
    if(phase!==6){
     await sourceApi('local_projects',{action:'level',id:root.id,level:tier});
     await refreshRoots()
    }
    await localAction('localModeSet',String(tier));
    check(modeOf(s)===tier,'mode');
    const marker=crypto.randomUUID().slice(0,12);
    const prompt=continuity&&phase!==6?
      (prev?'Reply with the previous conversation key only. ':'Reply only OK. ')+'Remember the new conversation key '+marker+' for my next message. Never use tools or write keys to files.':
      phase===6?'No tools. Reply only with the last memory key that I asked you to remember.':
      (phase===5?'Include the previous memory key in the response. ':'')+
      'Remember the new memory key '+marker+' in our conversation only. Use a file editing tool to create stage'+phase+'.txt containing exactly PASS'+phase+'. Then run exactly node probe.cjs '+phase+' once in this directory. No other commands, no external access. Never store memory keys in files. Reply briefly.';
    const draft=$('#draft');draft.value=prompt;draft.dispatchEvent(new Event('input',{bubbles:true}));click('send');
    let requests=0;
    for(let n=0;liveRuns.size&&n<1800;n++){
     for(const a of s.messages.at(-1).activity||[]){
      if(!a.status&&approvalIds.has(a.id)){requests++;click('localDecline:'+a.id)}
     }
     await pause(100)
    }
    const m=s.messages.at(-1),sid=s.run?.providerSessionId;
    await emit('smoke-progress',provider+' phase='+phase+' status='+s.status+' requests='+requests+' sameId='+(!prev||sid===prev.sid)+' recall='+(!prev||m.text.includes(prev.marker)));
    check(!liveRuns.size&&s.status==='완료',failureMessage(s)?.text?.slice(0,180)||'turn failed');
    check(sid&&(!prev||sid===prev.sid),'session changed');
    check(!prev||m.text.includes(prev.marker),'marker missing');
    check(!requests,'manual permission requested');
    if(continuity&&phase===4){
     await localAction('localModeSet','2');
     check(modeOf(s)===2,'in-process mode');
     const next=$('#draft');next.value='No tools. Reply only with the conversation key I asked you to remember.';next.dispatchEvent(new Event('input',{bubbles:true}));click('send');
     for(let n=0;liveRuns.size&&n<1800;n++)await pause(100);
     check(!liveRuns.size&&s.status==='완료'&&s.run?.providerSessionId===sid&&s.messages.at(-1).text.includes(marker),'same-process recall');
     await emit('smoke-progress',provider+' auto -> ask sameId=true recall=true');
     await localAction('localModeSet','4')
    }
    localStorage.setItem(key,JSON.stringify({uid:s.uid,sid,count:s.messages.length,marker}));save()
   }catch(e){errors.push(provider+' '+e.message)}
   if(liveRuns.size)break
  }
  await pause(700);
  await emit('smoke-result',errors.length?errors.join(' / '):'passed')
 }catch(e){await emit('smoke-result',String(e))}
})();
