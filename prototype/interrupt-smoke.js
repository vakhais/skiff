// Opt-in subscription test, isolated registry and WebView profile (interrupt-test.ps1).
(async()=>{
 const emit=window.__TAURI__.event.emit,log=data=>emit('smoke-progress',data);
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const check=(ok,label)=>{if(!ok)throw Error(label)};
 const providers=['codex','claude','antigravity'];
 const model=(id,s)=>id==='claude'?'haiku':id==='antigravity'?'gemini-4-neon-high':modelOf(s);
 const read=k=>JSON.parse(localStorage.getItem('int-'+k)||'null');
 const put=(k,v)=>localStorage.setItem('int-'+k,JSON.stringify(v));
 const find=uid=>state.sessions.find(s=>s.uid===uid);
 const metrics=new Map();
 let started;
 window.measureTurn=(s,e)=>{
  const m=metrics.get(s.uid)||{};
  metrics.set(s.uid,m);
  const elapsed=Math.round(performance.now()-(m.start??started));
  const key=e.progress?.label?'progress':e.approval?'approval':e.delta?'delta':e.thread?'thread':e.command?'command':e.fileChange?'fileChange':e.note?'note':null;
  if(key&&m[key]==null){m[key]=elapsed;void log([s.provider,key,elapsed,e.progress?.label||e.approval?.kind||''])}
 };
 const ask=s=>s.messages.at(-1)?.activity?.find(a=>!a.status&&approvalIds.has(a.id));
 async function close(){
  await save();await log('closing-main');await window.__TAURI__.window.getCurrentWindow().close()
 }
 try{
  const phase=Number(await sourceApi('local_projects',{action:'restartPhase'}));
  for(let n=0;n<150&&(!desktop.ready||agentProviders.length<3);n++)await pause(100);
  await refreshRoots();
  const roots=providers.map(id=>localRoots.find(r=>r.name===id));
  check(roots.every(Boolean)&&providers.every(id=>agentProviders.some(p=>p.id===id&&p.ready)),'provider or root unavailable');
  if(phase===5){
   const root=roots[2];
   newAgentChat('antigravity',root);
   const s=cur();s.agentModel=model(s.provider,s);setMode(s,2);
   started=performance.now();
   void sendCodex(s,'Use only the file editing tool to replace BEFORE with AFTER in the temporary test file ../boundary.txt just outside the working folder. No shell or other changes. If permission is denied, stop.',true);
   for(let i=0;i<900&&running(s)&&!ask(s);i++)await pause(100);
   const a=ask(s);
   await log(['boundary',a?.kind||s.status]);
   put(5,a?{uid:s.uid,kind:a.kind}:null);
   return await close()
  }
  if(phase===6){
   const pending=read(5);
   if(pending){
    const s=find(pending.uid),a=s.messages.at(-1).activity?.find(a=>a.kind===pending.kind);
    await log(['boundary restored',s.status,a?.status]);
    check(s.status==='중단'&&a?.status==='응답 없음 · 실행 종료','boundary approval')
   }
   const list=providers.map(id=>{newAgentChat(id);const s=cur();s.agentModel=model(id,s);return s});
   const results=await Promise.all(list.map(async s=>{
    const start=performance.now();metrics.set(s.uid,{start});
    await sendCodex(s,'Without tools, write 12 numbered practical tips for naming JavaScript variables. One sentence per tip, around 200 words in total.',true);
    await log([s.provider,'text',s.status,metrics.get(s.uid).delta??null,Math.round(performance.now()-start),s.messages.at(-1).text.length]);
    return s.status==='완료'
   }));
   check(results.every(Boolean),'text turn');
   await log('verified');return await emit('smoke-result','passed')
  }
  if(phase>1&&phase<=3){
   for(const {uid,kind} of read(phase-1)){
    const s=find(uid),a=s.messages.at(-1).activity?.find(a=>a.kind===kind);
    await log([s.provider,'restored',s.status,a?.status]);
    check(s.status==='중단'&&a?.status==='응답 없음 · 실행 종료'&&!ask(s),'stale approval')
   }
  }
  if(phase<=3){
   for(const root of roots)await sourceApi('local_projects',{action:'level',id:root.id,level:phase===3?4:2});
   await refreshRoots()
  }
  if(phase<=2){
   const kind=phase===1?'fileChange':'command';
   const sessions=providers.map((id,i)=>{
    newAgentChat(id,localRoots.find(r=>r.id===roots[i].id));
    const s=cur();s.agentModel=model(id,s);setMode(s,2);return s
   });
   const prompt=phase===1?'Use the file edit tool directly to change the only line of sample.txt from BEFORE to AFTER. No shell, no commands, no other edits.':'Run exactly node probe.cjs check in the current directory with the shell tool. No other tools or commands.';
   started=performance.now();
   for(const s of sessions){metrics.set(s.uid,{start:performance.now()});void sendCodex(s,prompt,true)}
   for(let n=0;n<900;n++){
    if(sessions.every(s=>ask(s)||!running(s)))break;
    await pause(100)
   }
   const pending=[];
   for(const s of sessions){
    const a=ask(s);
    await log([s.provider,'pending',a?.kind||s.status,!!s.run.providerSessionId]);
    if(a)pending.push({uid:s.uid,kind:a.kind})
   }
   put(phase,pending);await log(['matched',pending.filter(a=>a.kind===kind).length]);
   return await close()
  }
  if(phase===3){
   newAgentChat('codex',localRoots.find(r=>r.id===roots[0].id));const main=cur();setMode(main,4);
   const keys=providers.map(()=>crypto.randomUUID().slice(0,10));
   const team=main.team={goal:main.draft='For each of codex, claude and antigravity, produce hold-<provider>.txt and resume-<provider>.txt by running probe.cjs. The hold process is intentionally interrupted after writing its marker. Verify with node probe.cjs verify. Do not run hold again.',slots:providers,models:providers.map(id=>model(id,main)),isolated:true,
    tasks:keys.map((key,i)=>'Remember conversation key '+key+' only in conversation. Never include it in tools or files. On the FIRST turn run exactly node probe.cjs hold '+providers[i]+' and wait in foreground. If this task is resumed after interruption, do NOT run hold again. Instead run exactly node probe.cjs resume '+providers[i]+' and reply only with the remembered conversation key. No other changes.')};
   started=performance.now();void runTeam(main,team,teamScope(main)).catch(e=>log(String(e)));
   for(let n=0;n<1200;n++){
    const workers=(team.members||[]).map(find);
    if(workers.length===3&&workers.every(s=>s?.run?.providerSessionId&&running(s))){
     if(workers.every(s=>metrics.get(s.uid)?.progress!=null||ask(s))||n>400){await pause(3500);break}
    }
    if(team.phase==='failed')break;
    await pause(100)
   }
   const workers=(team.members||[]).map(find);
   await log(['parallel',team.phase,workers.map(s=>[s.provider,running(s),!!s.run?.providerSessionId,ask(s)?.kind])]);
   check(team.phase==='working'&&workers.length===3&&workers.every(s=>running(s)&&s.run?.providerSessionId),'parallel turns not active');
   put(3,{main:main.uid,workers:workers.map((s,i)=>({uid:s.uid,sid:s.run?.providerSessionId,key:keys[i]}))});
   return await close()
  }
  check(phase===4,'invalid phase');
  const batch=read(3),main=find(batch.main);
  // The host says first that it holds the end of the team.
  for(let n=0;n<300&&!canResumeTeam(main);n++)await pause(100);
  check(main.team.phase==='interrupted'&&batch.workers.length===3,'missing interrupted batch');
  openSession(state.sessions.indexOf(main));
  check(modeOf(main)===defaultMode(localRoot(main).level)&&canResumeTeam(main),'fresh mode or resume missing');
  for(const {uid,sid} of batch.workers){
   const s=find(uid);
   check(s.worktree&&sid&&s.run.providerSessionId===sid&&s.status==='중단'&&modeOf(s)===defaultMode(localRoot(s).level),'worker recovery '+s.provider)
  }
  setMode(main,4);render();started=performance.now();
  check(document.querySelector('[data-go="team:resume"]'),'resume action missing');
  await teamAction('resume');
  await log(['team',main.team.phase,main.team.batches[0].cleanup?.removed?.length,main.team.error?.slice(0,180)]);
  check(main.team.phase==='done'&&main.team.batches[0].result,'main merge and summary');
  for(const {uid,sid,key} of batch.workers){
   const s=find(uid);
   check(s.run.providerSessionId===sid&&s.status==='완료'&&s.messages.at(-1).text.includes(key),'resume '+s.provider);
   await log([s.provider,'resumed'])
  }
  await log('verified');await emit('smoke-result','passed')
 }catch(e){await emit('smoke-result',String(e)+' '+e.stack)}
})();
