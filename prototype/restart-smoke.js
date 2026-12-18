// Opt-in Windows integration test. Only the test binary supplies restartPhase.
(async()=>{
 const emit=window.__TAURI__.event.emit;
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const check=(ok,label)=>{if(!ok)throw Error(label)};
 const click=id=>document.querySelector('[data-go="'+id+'"]').click();
 try{
  const phase=Number(await sourceApi('local_projects',{action:'restartPhase'}));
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
     check(modeOf(cur())===0,'permission unexpectedly restored')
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
    const prompt=phase===6?'No tools. Reply only with the last memory key that I asked you to remember.':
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
    localStorage.setItem(key,JSON.stringify({uid:s.uid,sid,count:s.messages.length,marker}));save()
   }catch(e){errors.push(provider+' '+e.message)}
   if(liveRuns.size)break
  }
  await pause(700);
  await emit('smoke-result',errors.length?errors.join(' / '):'passed')
 }catch(e){await emit('smoke-result',String(e))}
})();
