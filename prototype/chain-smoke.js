// Explicit smoke build only (chain-test.cjs). Two workers in isolated
// worktrees, w2 after w1. Phase 1 closes the app while w1 runs; the daemon
// must start w2 alone. Phase 2 shows that run, resumes and merges once.
(async()=>{
 const emit=window.__TAURI__.event.emit;
 const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const note=v=>emit('smoke-progress',v);
 const until=async(fn,label,ms=240000)=>{for(const end=Date.now()+ms;Date.now()<end;await pause(200))if(fn())return;throw Error(label)};
 try{
  const [phase,provider]=(await sourceApi('local_projects',{action:'restartPhase'})).split('-');
  await until(()=>desktop.ready&&agentProviders.some(p=>p.id===provider&&p.ready),provider+' login',30000);
  await refreshRoots();
  if(phase==='1'){
   const root=localRoots.find(r=>r.name==='chain');
   assert(root?.level===4,'fixture root');
   newAgentChat(provider,root);
   const s=cur();setMode(s,4);
   const tasks=['Run node slow.cjs once in this directory (it only waits about 20 seconds and prints SLOW_OK; nothing else needs checking), then create w1.txt containing only w1 (a trailing line break is fine). Do not commit or modify other files.',
    'Create w2.txt containing only w2 (a trailing line break is fine). Do not run commands, commit or modify other files.'];
   const team=s.team={goal:s.draft=tasks.join(' / '),tasks,isolated:true,slots:[provider,provider],models:provider==='claude'?['haiku','haiku']:[null,null],edges:[[],[0]]};
   runTeam(s,team,teamScope(s)).catch(()=>{});
   const worker=i=>state.sessions.find(t=>t.uid===team.members?.[i]);
   await until(()=>liveRuns.has(worker(0)?.uid)&&worker(1)?.followRun&&team.batches[0]?.finale,'w2 or the merge not handed to the host');
   for(let i=0;i<50&&(await localHost().command('finale',{id:team.batches[0].finale}).catch(()=>({}))).state!=='waiting';i++)await pause(100);
   assert(worker(1).workerWaiting&&!liveRuns.has(worker(1).uid),'w2 started in the window');
   await save();await hostStore.flush();
   await note(JSON.stringify({w1:worker(0).uid,w1run:worker(0).run.id,w2:worker(1).uid,w2run:worker(1).followRun}));
   return emit('smoke-result','passed')
  }
  const s=state.sessions.find(x=>x.team?.edges?.length===2);
  const team=s?.team;
  assert(team,'team missing');
  const [w1,w2]=team.members.map(id=>state.sessions.find(t=>t.uid===id));
  // The window shows the run the daemon started, without starting another.
  await until(()=>w1.status==='완료'&&w2.status==='완료'&&!w2.followRun&&!liveRuns.size,'restored · '+w1.status+'/'+w2.status);
  assert(w2.messages.filter(m=>m.me).length===1,'w2 prompts '+w2.messages.filter(m=>m.me).length);
  assert(w1.assignmentReport?.status==='완료'&&w2.assignmentReport?.status==='완료','worker reports');
  const runs=[w1.run.id,w2.run.id];
  assert(canResumeTeam(s),'not resumable · '+team.phase);
  setMode(s,4);s.draft='이어서 진행해줘';await sendCodex(s);
  const verdict=()=>(state.sessions.find(t=>t.uid===team.batches[0]?.id)?.messages.findLast(m=>!m.me)?.text||'').slice(-300);
  assert(team.phase==='done',(team.error||team.phase)+' · '+verdict());
  assert(w1.run.id===runs[0]&&w2.run.id===runs[1],'worker repeated');
  assert(s.messages.filter(m=>m.mergeResult).length===1,'merge report');
  assert(team.batches[0].cleanup?.removed?.length===3,'cleanup '+JSON.stringify(team.batches[0].cleanup));
  await save();await hostStore.flush();
  await note(JSON.stringify({w2run:w2.run.id}));
  await emit('smoke-result','passed')
 }catch(e){await emit('smoke-result',String(e).slice(0,600))}
})();
