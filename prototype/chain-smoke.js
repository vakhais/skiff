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
  if(phase==='profile'){
   const root=localRoots.find(r=>r.name==='chain');
   assert(root?.level===4,'fixture root');
   await until(()=>['codex','claude','antigravity'].every(id=>agentProviders.some(p=>p.id===id&&p.ready)),'provider login',30000);
   newAgentChat('codex',root);
   const s=cur();setMode(s,4);
   s.draft='Delegate exactly five independent workers in parallel in separate isolated git worktrees. Each worker must run node slow.cjs once (local 20 second timer), then create only its assigned file with its assigned single word. No other edits or commits. W1 Claude Code: w1.txt containing w1. W2 Antigravity: w2.txt containing w2. W3 Codex: w3.txt containing w3. W4 Claude Code: w4.txt containing w4. W5 Antigravity: w5.txt containing w5. Verify all five results then merge locally.';
   const start=performance.now(),clock=()=>Math.round(performance.now()-start);
   const prompts=[],bytes=value=>new TextEncoder().encode(value).length;
   window.measurePrompt=(kind,args)=>{
    if(kind!=='turn')return;
    prompts.push({stage:args.session===s.uid?(s.team?.phase||'main'):'worker',provider:args.provider,bytes:bytes(args.prompt)})
   };
   let peak=0,overlap=0,last=start,workersAt,answerAt,queryAt,answer,finished=false;
   const stages=[],longTasks=[];
   const observer=new PerformanceObserver(list=>longTasks.push(...list.getEntries().map(e=>Math.round(e.duration))));
   observer.observe({type:'longtask'});
   const sample=()=>{
    const n=liveRuns.size,phase=s.team?.phase;
    if(phase!==stages.at(-1)?.phase)stages.push({phase,ms:clock()});
    peak=Math.max(peak,n);
    if(n===6)overlap+=performance.now()-last;
    last=performance.now();
    if(n===5&&phase==='working'&&!workersAt)workersAt=clock();
   };
   const work=sendCodex(s).finally(()=>{finished=true});
   while(!finished){
    sample();
    if(workersAt&&!answer&&liveRuns.size===5&&clock()-workersAt>=3000&&canAskMain(s)){
     queryAt=clock();s.draft='현재 워커 수와 각 작업의 진행 상태만 한 문장으로 알려줘.';
     answer=sendCodex(s).then(()=>{answerAt=clock()})
    }
    await pause(100)
   }
   await work;await answer;sample();observer.disconnect();
   const team=s.team;
   const workers=(team?.members||[]).slice(0,5).map(id=>state.sessions.find(t=>t.uid===id));
   const reply=s.messages.findLast(m=>m.mainChat);
   const check=state.sessions.find(t=>t.uid===team?.batches?.[0]?.id);
   const metrics={ms:clock(),peak,overlap:Math.round(overlap),workersAt,queryAt,answerAt,stages,prompts,
    answer:reply?.outcome,mainContext:reply?.context?.used,checkBytes:check?bytes(check.assignment||check.messages.find(m=>m.me)?.text||''):null,
    nextContextBytes:bytes(workerContext(s)),
    longTasks:longTasks.length,maxTask:Math.max(0,...longTasks),summary:!!s.messages.find(m=>m.teamSummary&&m.text),
    workers:workers.map(w=>({provider:w.provider,model:modelOf(w),status:w.status,ms:w.messages.at(-1)?.elapsedMs,context:w.run?.context?.used,thread:!!w.run?.providerSessionId}))};
   await note(JSON.stringify(metrics));
   assert(team?.phase==='done'&&team.isolated&&metrics.summary,team?.error||'team not complete');
   assert(workers.length===5&&workers.every(w=>w.status==='완료')&&peak===6&&answerAt,'six live sessions');
   assert(reply?.outcome==='completed'&&reply.text?.trim()&&!reply.streaming,'no answer during delegation');
   assert(prompts.length>=8,'client measurements');
   assert(workers.map(w=>w.provider).sort().join()==='antigravity,antigravity,claude,claude,codex','provider mix');
   assert(s.messages.filter(m=>m.mergeResult).length===1&&team.batches[0].cleanup?.removed.length===6,'merge and cleanup');
   await save();await hostStore.flush();
   return emit('smoke-result','passed')
  }
  if(phase==='follow'){
   const s=state.sessions.find(t=>t.team?.phase==='done'&&t.team?.tasks?.length===5);
   assert(s?.team?.batches?.[0]?.cleanup?.removed?.length===6,'missing prior batch');
   const providers=['codex','claude','antigravity'];
   await until(()=>providers.every(id=>agentProviders.some(p=>p.id===id&&p.ready)),'provider login',30000);
   const ws=providers.map(id=>state.sessions.find(w=>w.parentUid===s.uid&&w.provider===id&&s.team.members.slice(0,5).includes(w.uid)));
   const threads=ws.map(w=>w.run.providerSessionId),lengths=ws.map(w=>w.messages.length);
   assert(threads.every(Boolean),'provider thread missing');
   const prompt='Use the existing conversation. Read the one wN.txt you were originally assigned from this restored working directory and reply with just the file contents. No edits or other changes.';
   const tasks=ws.map(w=>{
    setMode(w,4);w.draft=prompt;return sendCodex(w)
   });
   const selected=ws[0];openSession(state.sessions.indexOf(selected));
   assert(running(selected),'no live turn');
   selected.draft='Reply with only QUEUE_OK. Do not use tools or change files.';
   await submitLive(selected);
   const item=selected.queue[0];assert(item?.live.uid===selected.uid,'queue destination');
   selected.draft='워커 초안';s.draft='메인 초안';
   openSession(state.sessions.indexOf(s));
   await Promise.all(tasks);
   await until(()=>!selected.queue.length&&!running(selected)&&selected.run.id===item.requestId,'queue timeout',120000);
   const observed=ws.map((w,i)=>{
    const message=w.messages[lengths[i]+1];
    const word=w.assignment.match(/\bw[1-5](?=\.txt\b)/i)?.[0]?.toLowerCase();
    return {provider:w.provider,thread:w.run.providerSessionId===threads[i],status:w.status,
     read:!!word&&message?.text?.toLowerCase().includes(word),appended:w.messages.length-lengths[i]}
   });
   await note({stage:'follow',observed,queued:selected.run.id===item.requestId&&selected.messages.at(-1).text.includes('QUEUE_OK')});
   assert(observed.every((x,i)=>x.status==='완료'&&x.thread&&x.read&&x.appended===(i?2:4)),'worker continuity');
   assert(selected.messages.at(-1).text.includes('QUEUE_OK')&&cur()===s&&s.draft==='메인 초안'&&$('#draft').value===s.draft,'queued reply changed main');
   openSession(state.sessions.indexOf(selected));
   assert(selected.draft==='워커 초안'&&$('#draft').value===selected.draft,'queued reply changed draft');
   await save();await hostStore.flush();
   return emit('smoke-result','passed')
  }
  if(phase==='five1'){
   const root=localRoots.find(r=>r.name==='chain');
   assert(root?.level===4,'fixture root');
   const other=provider==='claude'?'antigravity':'claude';
   await until(()=>agentProviders.some(p=>p.id===other&&p.ready),other+' login',30000);
   newAgentChat(provider,root);
   const s=cur();setMode(s,4);
   const mOf=p=>p==='claude'?'haiku':p==='antigravity'?'gemini-4-neon-high':null;
   const timer=w=>'In the project folder, run the following command with your shell tool and wait for the result:\nnode slow.cjs '+w+'\nThe timer takes '+(w==='w1'?23:5)+' seconds and creates '+w+'.txt containing '+w+'. If the file is missing after interruption the timer is safe to rerun. Check SLOW_OK. No manual edits or commits.';
   const tasks=[
    timer('w1'),
    'Create w2.txt containing only w2 (a trailing line break is fine). Do not run commands, commit or modify other files.',
    'Create w3.txt containing only w3 (a trailing line break is fine). Do not run commands, commit or modify other files.',
    'Create w4.txt containing only w4 (a trailing line break is fine). Do not run commands, commit or modify other files.',
    timer('w5')
   ];
   const slots=[provider,other,provider,provider,other];
   const models=[mOf(slots[0]),mOf(slots[1]),mOf(slots[2]),'skiff-missing-model',mOf(slots[4])];
   const team=s.team={goal:s.draft=tasks.join(' / '),tasks,isolated:true,slots,models};
   runTeam(s,team,teamScope(s)).catch(()=>{});
   const worker=i=>state.sessions.find(t=>t.uid===team.members?.[i]);
   await until(()=>liveRuns.has(worker(0)?.uid)&&liveRuns.has(worker(4)?.uid)&&worker(3)?.status==='실패','five1 startup/w4 fail',120000);
   await pause(1200);
   await stopMember(worker(4));
   await until(()=>worker(4)?.status==='중단'&&!liveRuns.has(worker(4)?.uid),'w5 stop',30000);
   assert(liveRuns.has(worker(0).uid),'w1 finished before window closed');
   await save();await hostStore.flush();
   await note(JSON.stringify({members:team.members.slice(0,5),runs:[0,1,2,3,4].map(i=>worker(i).run?.id)}));
   return emit('smoke-result','passed')
  }
  if(phase==='five2'){
   const s=state.sessions.find(x=>x.team?.tasks?.length===5);
   const team=s?.team;
   assert(team,'five team missing');
   const worker=i=>state.sessions.find(t=>t.uid===team.members[i]);
   await until(()=>[0,1,2].every(i=>worker(i).status==='완료')&&worker(3).status==='실패'&&worker(4).status==='중단'&&!liveRuns.size,'five2 restore · '+[0,1,2,3,4].map(i=>worker(i).status).join('/'));
   // The host says first that it holds the end of the team.
   await until(()=>canResumeTeam(s),'five2 not resumable · '+team.phase,30000);
   const mOf=p=>p==='claude'?'haiku':p==='antigravity'?'gemini-4-neon-high':null;
   worker(3).agentModel=mOf(worker(3).provider);
   setMode(s,4);s.draft='이어서 진행해줘';
   sendCodex(s).catch(()=>{});
   await until(()=>liveRuns.has(worker(4)?.uid)&&team.batches[0]?.finale,'five2 resume/finale',120000);
   for(let n=0;n<50&&(await localHost().command('finale',{id:team.batches[0].finale}).catch(()=>({}))).state!=='waiting';n++)await pause(100);
   assert((await localHost().command('finale',{id:team.batches[0].finale})).state==='waiting','five2 finale not waiting');
   assert(liveRuns.has(worker(4).uid),'w5 finished before window closed');
   await save();await hostStore.flush();
   await note(JSON.stringify({finale:team.batches[0].finale,runs:[0,1,2,3,4].map(i=>worker(i).run?.id)}));
   return emit('smoke-result','passed')
  }
  if(phase==='five3'){
   const s=state.sessions.find(x=>x.team?.tasks?.length===5);
   const team=s?.team;
   assert(team,'five3 team missing');
   const ws=team.members.slice(0,5).map(id=>state.sessions.find(t=>t.uid===id));
   await until(()=>ws.every(w=>w.status==='완료'),'five3 restore · '+ws.map(w=>w.status).join('/'));
   // Nobody presses anything: the window follows the end in the host.
   await until(()=>!teamBusy(s)&&!liveRuns.size,'five3 not followed · '+team.phase);
   assert(team.phase==='done',team.error||team.phase);
   assert(s.messages.filter(m=>m.mergeResult).length===1,'five3 merge report');
   assert(team.batches[0].cleanup?.removed?.length===6,'five3 cleanup '+JSON.stringify(team.batches[0].cleanup));
   await save();await hostStore.flush();
   await note(JSON.stringify({runs:ws.map(w=>w.run.id)}));
   return emit('smoke-result','passed')
  }
  if(phase==='shared1'){
   const root=localRoots.find(r=>r.name==='chain');
   assert(root?.level===4,'fixture root');
   newAgentChat(provider,root);
   const s=cur();setMode(s,4);
   const tasks=[
    'Run node slow.cjs once in this directory (it only waits about 20 seconds and prints SLOW_OK; nothing else needs checking), then create step1.txt containing only s1 (a trailing line break is fine). Do not commit or modify other files.',
    'Read step1.txt in this directory and create step2.txt containing its trimmed text followed by +s2 (so s1+s2). Do not run commands, commit, or modify other files.',
    'Read step2.txt in this directory and create step3.txt containing its trimmed text followed by +s3 (so s1+s2+s3). Do not run commands, commit, or modify other files.',
    'Create indep.txt containing only w4 (a trailing line break is fine). Do not run commands, commit, or modify other files.'
   ];
   const model=provider==='claude'?'haiku':provider==='antigravity'?'gemini-4-neon-high':null;
   const team=s.team={goal:s.draft=tasks.join(' / '),tasks,isolated:false,slots:[provider,provider,provider,provider],models:[model,model,model,model],edges:[[],[0],[1],[]]};
   runTeam(s,team,teamScope(s)).catch(()=>{});
   const worker=i=>state.sessions.find(t=>t.uid===team.members?.[i]);
   await until(()=>liveRuns.has(worker(0)?.uid)&&[1,2,3].every(i=>worker(i)?.followRun),'follows not handed to host');
   for(const i of [1,2,3]){
    for(let n=0;n<50&&!(await localHost().command('resume',{session:worker(i).uid,run:worker(i).followRun}).catch(()=>({}))).waiting;n++)await pause(100);
    assert((await localHost().command('resume',{session:worker(i).uid,run:worker(i).followRun})).waiting,'follow '+i+' not waiting on host');
    assert(worker(i).workerWaiting&&!liveRuns.has(worker(i).uid),'worker '+i+' started in window')
   }
   await save();await hostStore.flush();
   await note(JSON.stringify({w1:worker(0).uid,w1run:worker(0).run.id,w2:worker(1).uid,w2run:worker(1).followRun,w3:worker(2).uid,w3run:worker(2).followRun,w4:worker(3).uid,w4run:worker(3).followRun}));
   return emit('smoke-result','passed')
  }
  if(phase==='shared2'){
   const s=state.sessions.find(x=>x.team?.edges?.length===4&&x.team.isolated===false);
   const team=s?.team;
   assert(team,'shared team missing');
   const ws=team.members.map(id=>state.sessions.find(t=>t.uid===id));
   await until(()=>ws.every(w=>w.status==='완료'&&!w.followRun)&&!liveRuns.size,'shared restore · '+ws.map(w=>w.status).join('/'));
   for(const w of ws){
    assert(w.messages.filter(m=>m.me).length===1,'worker prompt count '+w.messages.filter(m=>m.me).length);
    assert(w.assignmentReport?.status==='완료','worker report missing');
   }
   await save();await hostStore.flush();
   await note(JSON.stringify({runs:ws.map(w=>w.run.id)}));
   return emit('smoke-result','passed')
  }
  if(phase==='1'||phase==='prepare'){
   const root=localRoots.find(r=>r.name==='chain');
   assert(root?.level===4,'fixture root');
   newAgentChat(provider,root);
   const s=cur();setMode(s,4);
   const tasks=['Run node slow.cjs once in this directory (it only waits about 20 seconds and prints SLOW_OK; nothing else needs checking), then create w1.txt containing only w1 (a trailing line break is fine). Do not commit or modify other files.',
    'Create w2.txt containing only w2 (a trailing line break is fine). Do not run commands, commit or modify other files.'];
   const team=s.team={goal:s.draft=tasks.join(' / '),tasks,isolated:true,slots:[provider,provider],models:provider==='claude'?['haiku','haiku']:[null,null],edges:[[],[0]]};
   if(phase==='prepare')s.draft=team.goal+=' During integration verification only, run node slow.cjs and wait for SLOW_OK before reporting the verdict.';
   // Fail before delivery, then lose the acknowledgement after commit.
   const host=localHost(),send=host.command;
   let attempts=0,firstId,early=false,finalAttempts=0;
   if(phase==='prepare')host.command=async(kind,args)=>{
    if(kind==='follow'){
     firstId??=args.turn.run;
     if(++attempts===1)throw Error('injected rejection');
     const r=await send(kind,args);
     if(attempts===2)throw Error('injected lost acknowledgement');
     return r
    }
    if(kind==='finale'&&args.after){
     if(attempts<3)early=true;
     if(++finalAttempts===1){await send(kind,args);throw Error('lost finale acknowledgement')}
    }
    return send(kind,args)
   };
   runTeam(s,team,teamScope(s)).catch(()=>{});
   const worker=i=>state.sessions.find(t=>t.uid===team.members?.[i]);
   await until(()=>liveRuns.has(worker(0)?.uid)&&worker(1)?.followRun&&team.batches[0]?.finale,'w2 or the merge not handed to the host');
   for(let i=0;i<50&&(await localHost().command('finale',{id:team.batches[0].finale}).catch(()=>({}))).state!=='waiting';i++)await pause(100);
   if(phase==='prepare')await until(()=>finalAttempts===2,'finale retry',5000);
   if(phase==='prepare')assert(!early&&attempts===3&&firstId===worker(1).followRun,'registration ordering or duplicate ID');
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
  await until(()=>w1.status==='완료'&&w2.status==='완료'&&!w2.followRun,'restored · '+w1.status+'/'+w2.status);
  assert(w2.messages.filter(m=>m.me).length===1,'w2 prompts '+w2.messages.filter(m=>m.me).length);
  assert(w1.assignmentReport?.status==='완료'&&w2.assignmentReport?.status==='완료','worker reports');
  const runs=[w1.run.id,w2.run.id];
  // Nobody presses anything: the window follows the end in the host.
  const batch=team.batches[0];let run;
  const session=()=>state.sessions.find(t=>t.uid===batch.id);
  if(phase==='rejoin'){
   await until(()=>liveRuns.get(batch.id)?.id===batch.checkRun&&!!batch.checkRun,'no live check attached',30000);
   run=batch.checkRun;
   assert((await localHost().command('finale',{id:batch.finale})).state==='checking','check already ended');
  }
  await until(()=>!teamBusy(s)&&!liveRuns.size,'not followed · '+team.phase);
  if(phase==='rejoin'){
   const messages=session().messages.filter(m=>m.runId===run);
   assert(messages.filter(m=>m.me).length===1&&messages.filter(m=>!m.me&&!m.streaming&&m.text?.trim().endsWith('SKIFF_PASS')).length===1,'duplicate or missing check messages');
  }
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
