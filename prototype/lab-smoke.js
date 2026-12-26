// Isolated, explicit native test. No synthetic projects in production state.
(async()=>{
 const emit=window.__TAURI__.event.emit,delay=ms=>new Promise(r=>setTimeout(r,ms));
 const report=x=>emit('smoke-progress',x);
 const assert=(ok,label)=>{if(!ok)throw Error(label)};
 const until=async(f,label,attempts=300)=>{
  for(let i=0;i<attempts;i++){if(f())return;await delay(100)}
  throw Error(label)
 };
 try{
  const phase=await sourceApi('local_projects',{action:'restartPhase'});
  await until(()=>desktop.ready,'desktop');
  await refreshRoots();
  const lab=()=>projectCatalog().find(x=>x.name==='Skiff Lab');
  if(phase==='import'){
   assert(localRoots.length===0,'test registry must be empty');
   await localAction('localCreate');
   loadProjectManifest(projectEdit,await sourceApi('local_projects',{action:'fixtureManifest'}));
   assert(!localRoots.length&&projectEdit.ids.length===4&&projectOpen(projectEdit),'preview');
   await localAction('localSave');closeModal();await refreshRoots();
   assert(lab()?.roots.length===4&&lab().ids.every(id=>lab().roles[id]),'save project');
   assert(lab().roots.every(r=>r.level===4),'ceiling');
   await save();await hostStore.flush();
   await report({stage:'imported',repos:lab().roots.map(r=>r.name),ids:lab().ids})
  }else if(phase==='verify'){
   const g=lab();
   assert(g?.roots.length===4,'project restore');
   newAgentChat('codex',g.roots[0]);
   assert(projectFor(cur())?.id===g.id&&routingRoots(cur()).length===4,'new project conversation');
   const chosen=repositoryPlan(cur(),'@lab.front @lab.db 수정');
   assert(chosen.explicit&&chosen.allowed.map(r=>r.name).join()==='lab.front,lab.db','repository filter');
   await report({stage:'restored',repos:g.roots.length})
  }else if(phase==='start'){
   const g=lab();
   assert(g?.roots.length===4,'project not restored');
   await until(()=>['codex','claude','antigravity'].every(p=>agentProviders.find(a=>a.id===p)?.ready),'providers');
   newAgentChat('codex',g.roots[0]);
   const s=cur();setMode(s,4);
   const goal=s.draft='업무 우선순위의 DB 스키마, API 함수와 테스트, UI 타입, 설정 계약을 분담해 작성하고 통합 검증 후 병합해 줘.';
   const tasks=[
    "Write 002-priority.sql with one SQL statement: ALTER TABLE tasks ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','urgent')); do not run it. Report both allowed values and default.",
    "Write priority.mjs; export a named isPriority(value) predicate returning true only for the two exact lowercase priority strings from the DB worker. No dependencies.",
    "Write src/priority.ts; export type Priority as a string literal union of the two allowed values from the DB worker, and export const defaultPriority: Priority set to its stated default. Scope: type declaration and constant only. Validate by direct source inspection. No UI changes or package installs.",
    "Write priority.test.mjs using node:test and node:assert/strict testing named isPriority from ./priority.mjs for both allowed strings from the DB worker and one invalid value. The implementation is written separately and is only present after integration. Do not run it.",
    "Write priority.json only, with keys allowed (an array of both strings from the DB worker in the reported order) and default (the reported default string). No extra keys."
   ].map(t=>t+' Change only the requested file in the current directory tree. No installs. Reply briefly.');
   const repoIds=['lab.db','lab.api','lab.front','lab.api','lab.infra'].map(n=>g.roots.find(r=>r.name===n).id);
   const team=s.team={goal,tasks,repoIds,isolated:true,edges:[[],[0],[0],[0],[0]],slots:['antigravity','claude','codex','antigravity','claude'],models:['gemini-4-neon-high','haiku',null,'gemini-4-neon-high','haiku']};
   runTeam(s,team,teamScope(s)).catch(e=>{team.error=String(e)});
   await until(()=>team.multi||team.error,'handoff',600);
   assert(!team.error,team.error);
   for(let i=0;i<250;i++){
    const snap=await localHost().command('multi',{id:team.multi.id}).catch(()=>null);
    if(snap?.result?.started?.length>=1)break;
    if(i===249)throw Error(team.error||'first dispatch');
    await delay(100)
   }
   await save();await hostStore.flush();
   await report({stage:'dispatched',id:team.multi.id})
  }else if(phase==='recover'){
   const s=state.sessions.find(x=>x.team?.multi);
   assert(s,'team not restored');
   await until(()=>s.team.multi.finished,'team recovery',3000);
   const team=s.team,workers=team.members.map(uid=>state.sessions.find(t=>t.uid===uid));
   assert(team.phase==='done',team.error||team.phase);
   assert(workers.length===9&&workers.every(w=>w.messages.filter(m=>m.me).length===1&&w.status==='완료'),'duplicate or missing worker');
   const count=f=>s.messages.filter(f).length;
   assert(count(m=>m.teamSummary&&m.text)===1&&count(m=>m.testResult?.code===0)===1&&count(m=>m.mergeResult)===4,'terminal history');
   const removed=team.batches.reduce((n,b)=>n+b.cleanup.removed.length,0);
   assert(removed===9,'cleanup');
   assert(workers[0].run.startupRetry?.attempt===1&&!workers[0].run.startupRetry.waiting,'startup retry replay');
   await report({stage:'recovered',removed,retries:workers[0].run.startupRetry.attempt,workers:workers.slice(0,5).map(w=>({provider:w.provider,context:contextUsage(w)?.used??null}))});
   await save();await hostStore.flush()
  }else throw Error('Unknown phase');
  await emit('smoke-result','passed')
 }catch(e){await emit('smoke-result',String(e).slice(0,400)+' '+e.stack?.split('\n')[1])}
})();
