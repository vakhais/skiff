(async()=>{
 const emit=window.__TAURI__.event.emit;
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const check=(v,label)=>{if(!v)throw Error(label)};
 try{
  const [phase,provider]=(await sourceApi('local_projects',{action:'restartPhase'})).split('-');
  await workspaceReady;
  for(let n=0;n<150&&(!desktop.ready||!agentProviders.some(p=>p.id===provider&&p.ready));n++)await pause(200);
  check(agentProviders.some(p=>p.id===provider&&p.ready),'login '+provider);
  await refreshRoots();
  if(['start','negative','crash'].includes(phase)){
   const roots=['web-client','api-server'].map(name=>localRoots.find(r=>r.name===name)),ids=roots.map(r=>r.id);
   state.repoGroups=[{id:crypto.randomUUID(),ids,name:'Fixture',testCommand:'node probe.js'}];
   newAgentChat(provider,roots[0]);
   const s=cur();setMode(s,4);
   const tasks=['Run node slow.cjs once, wait for SLOW_OK, then create page.txt containing only page.','Create route.txt containing only route.'].map(t=>t+' Only do your assigned task. No probe.js, commits, other changes or workers.');
   // A timing helper is not a deliverable. The harness verifies the
   // first dispatch before waiting for the Git crash checkpoints.
   if(phase==='crash'){
    tasks[0]='Create page.txt with exactly the four bytes page. No other file changes.';
    tasks[1]='Create route.txt with exactly the five bytes route. No other file changes.'
   }
   if(phase==='negative')tasks[1]=tasks[1].replace('only route.', 'only mismatch.');
   const team=s.team={goal:s.draft=tasks.join(' / '),tasks,slots:[provider,provider],models:provider==='claude'?['haiku','haiku']:[null,null],isolated:true,repoIds:ids,edges:[[],[0]]};
   if(phase==='crash'){
    team.slots=['claude','antigravity'];team.models=['haiku','gemini-4-neon-high'];
    check(team.slots.every(id=>agentProviders.some(p=>p.id===id&&p.ready)),'mixed login')
   }
   runTeam(s,team,teamScope(s)).catch(e=>team.error=String(e));
   for(let i=0;i<350;i++){
    if(team.error)throw Error(team.error);
    if(team.multi){
     const snap=await localHost().command('multi',{id:team.multi.id}).catch(()=>null);
     if(snap?.result?.started?.length===1)break
    }
    await pause(100)
   }
   check(team.multi,'no handoff');
   await save();await hostStore.flush();
   await emit('smoke-progress',JSON.stringify({id:team.multi.id}))
  }else{
   const s=state.sessions.find(t=>t.team?.multi);
   check(s,'missing team');
   for(let i=0;i<1200&&!s.team.multi.finished;i++)await pause(100);
   if(phase==='held'){
    check(s.team.phase==='interrupted'&&s.messages.some(m=>m.testResult?.status==='failed')&&!s.messages.some(m=>m.mergeResult),'missing failure after reconnect');
    await emit('smoke-progress',JSON.stringify({ok:true}));
    return emit('smoke-result','passed')
   }
   check(s.team.phase==='done',s.team.error||s.team.phase);
   check(s.messages.filter(m=>m.teamSummary&&m.text).length===1,'summary');
   check(s.messages.filter(m=>m.testResult?.code===0).length===1,'test count');
   check(s.messages.filter(m=>m.mergeResult).length===2,'merge count');
   check(s.team.batches.every(b=>b.cleanup.removed.length===2),'cleanup');
   check(s.team.members.length===4&&s.team.members.every(uid=>state.sessions.find(t=>t.uid===uid).messages.filter(m=>m.me).length===1),'duplicate or missing worker');
   await emit('smoke-progress',JSON.stringify({ok:true}))
  }
  await emit('smoke-result','passed')
 }catch(e){await emit('smoke-result',String(e).slice(0,350))}
})();
