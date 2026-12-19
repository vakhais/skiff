// Explicit smoke build only (five-test.ps1). Main 1 + workers 5 on one
// temporary repository: one worker fails, one is stopped, then the team resumes.
(async()=>{
 const emit=window.__TAURI__.event.emit;
 const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const note=v=>emit('smoke-progress',v);
 try{
  for(let i=0;i<150&&(!desktop.ready||agentProviders.length<3);i++)await pause(100);
  await refreshRoots();
  const root=localRoots.find(r=>r.name==='five');
  assert(root?.level===4,'fixture root');
  assert(['codex','claude','antigravity'].every(id=>agentProviders.some(p=>p.id===id&&p.ready)),'providers not ready');
  newAgentChat('codex',root);
  const s=cur();setMode(s,4);
  const names=['w1','w2','w3','w4','w5'];
  const tasks=names.map(n=>'Create '+n+'.txt containing only '+n+' (a trailing line break of either style is fine). Do not run commands, commit or modify other files.');
  const team=s.team={goal:s.draft=tasks.join(' / '),tasks,isolated:true,
   slots:['claude','antigravity','codex','claude','antigravity'],
   // w4 asks for a model that does not exist, so its first run fails.
   models:['haiku','gemini-4-neon-high',null,'skiff-missing-model','gemini-4-neon-high']};
  let peak=0;
  const sample=setInterval(()=>{peak=Math.max(peak,liveRuns.size)},100);
  const run=runTeam(s,team,teamScope(s));
  const worker=i=>state.sessions.find(t=>t.uid===team.members?.[i]);
  // Stop w5 once it is actually running.
  for(let i=0;i<600&&!liveRuns.has(worker(4)?.uid);i++)await pause(100);
  assert(liveRuns.has(worker(4)?.uid),'w5 never started');
  await pause(1500);
  await stopMember(worker(4));
  await run;
  clearInterval(sample);
  const first=team.members.map((id,i)=>({i,status:worker(i).status,run:worker(i).run?.id}));
  await note(JSON.stringify({phase:team.phase,peak,status:first.map(x=>x.status)}));
  assert(team.phase==='interrupted'&&/병합을 보류/.test(team.error||''),'merge not held · '+team.phase+' '+team.error);
  assert(first.slice(0,3).every(x=>x.status==='완료'),'first three not done');
  assert(first[3].status==='실패'&&first[4].status==='중단','w4/w5 status '+first[3].status+'/'+first[4].status);
  assert(peak>=5&&peak<=6,'peak '+peak);
  assert(canResumeTeam(s),'not resumable');
  // Fix the failing worker's model, then resume from the main conversation.
  worker(3).agentModel='haiku';
  setMode(s,4);s.draft='이어서 진행해줘';await sendCodex(s);
  const verdict=()=>(state.sessions.find(t=>t.uid===team.batches[0]?.id)?.messages.findLast(m=>!m.me)?.text||'').slice(-300);
  assert(s.team===team&&team.phase==='done',(team.error||team.phase)+' · '+verdict());
  const after=team.members.map((id,i)=>worker(i));
  assert(after.every(t=>t.status==='완료'),'not all done · '+after.map(t=>t.status).join(','));
  assert(first.slice(0,3).every(x=>after[x.i].run.id===x.run),'completed worker repeated');
  assert(first.slice(3).every(x=>after[x.i].run.id!==x.run),'failed or stopped worker not re-run');
  const merged=s.messages.filter(m=>m.mergeResult);
  assert(merged.length===1&&team.batches[0].cleanup.removed.length===6,'merge report or cleanup');
  await note('resumed');
  await emit('smoke-result','passed')
 }catch(e){await emit('smoke-result',String(e).slice(0,600))}
})();
