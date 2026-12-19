// Explicit smoke build only. PowerShell kills this process after the first real
// fast-forward ('advance'), or after the first repository's final merge and
// cleanup returned but before the front end stored it ('finish').
(async()=>{
 const point='advance';
 const emit=window.__TAURI__.event.emit;
 const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
 try{
  const phase=Number(await sourceApi('local_projects',{action:'restartPhase'}));
  for(let i=0;i<150&&(!desktop.ready||agentProviders.length<3);i++)await new Promise(r=>setTimeout(r,100));
  await refreshRoots();
  const roots=['web-client','api-server'].map(name=>localRoots.find(r=>r.name===name));
  assert(roots.every(r=>r?.level===4),'fixture roots');
  const hold=async label=>{
   if(phase!==1)return;
   await emit('smoke-progress',label);
   await new Promise(()=>{})
  };
  window.afterAdvance=()=>point==='advance'&&hold('first-advanced');
  window.afterFinish=()=>point==='finish'&&hold('first-finished');
  if(phase===1){
   const ids=roots.map(r=>r.id);
   state.repoGroups=[{id:crypto.randomUUID(),ids,name:'Partial',testCommand:'node probe.js'}];
   newAgentChat('codex',roots[0]);
   const s=cur();setMode(s,4);
   localStorage.setItem('partial-owner',s.uid);
   const tasks=['Create page.txt containing only page','Create route.txt containing only route'].map(x=>x+'. Do not run probe.js, commit or modify other files.');
   const team=s.team={goal:s.draft=tasks.join(' / '),tasks,slots:['claude','antigravity'],models:['haiku','gemini-4-neon-high'],isolated:true,repoIds:ids};
   await runTeam(s,team,teamScope(s));
   throw Error(team.error||'missing interruption')
  }
  assert(phase===2,'phase');
  const index=state.sessions.findIndex(s=>s.uid===localStorage.getItem('partial-owner'));
  assert(index>=0,'lost owner');openSession(index);
  const s=cur(),team=s.team;
  assert(canResumeTeam(s)&&modeOf(s)===4,'interrupted or permission reset');
  const workerRuns=team.members.slice(0,2).map(id=>state.sessions.find(t=>t.uid===id).run.id);
  const tests=()=>s.messages.filter(m=>m.testResult?.code===0&&m.testResult.stdout.includes('contract passed')).length;
  assert(tests()===1,'initial test result');
  setMode(s,4);s.draft='이어서 진행해줘';await sendCodex(s);
  assert(s.team===team&&team.phase==='done',team.error||team.phase);
  // After 'finish' every repository already passed the test and advanced: no retest.
  assert(tests()===(point==='finish'?1:2)&&team.batches.every(b=>b.result&&b.cleanup.removed.length===2),'retest or cleanup '+tests());
  assert(s.messages.filter(m=>m.mergeResult).length===2,'merge reports');
  assert(team.members.slice(0,2).every((id,i)=>state.sessions.find(t=>t.uid===id).run.id===workerRuns[i]),'worker repeated');
  await emit('smoke-result','passed')
 }catch(e){await emit('smoke-result',String(e).slice(0,500))}
})();
