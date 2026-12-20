// Two launches of the smoke binary in a fresh WebView profile. No provider calls.
(async()=>{
 if(desktop.child)return;
 const emit=window.__TAURI__.event.emit;
 const check=(v,msg)=>{if(!v)throw Error(msg)};
 const until=async f=>{
  for(let i=0;i<150;i++){if(f())return;await new Promise(r=>setTimeout(r,80))}
  throw Error('window handshake timeout')
 };
 try{
  await until(()=>desktop.ready&&$('.winButtons'));
  const ids=JSON.parse(localStorage.getItem('exitFixture')||'null');
  if(ids){
   for(const uid of ids){
    const main=state.sessions.find(s=>s.uid===uid);
    check(main?.team.phase==='interrupted'&&!teamBusy(main),'team recovery');
    const [active,queued]=main.team.members.map(id=>state.sessions.find(s=>s.uid===id));
    check(!queued.workerWaiting&&queued.status==='중단','queued worker');
    check(active.status==='중단'&&active.run.phase==='stopped'&&active.run.providerSessionId===uid,'active worker');
    const m=active.messages.at(-1);
    check(!m.streaming&&m.activity.length===2&&m.activity.every(a=>a.status==='응답 없음 · 실행 종료'&&!approvalIds.has(a.id)),'approval recovery');
    check(active.parentUid===main.uid&&active.draft==='초안','worker identity')
   }
   check(!liveRuns.size&&!desktop.out,'unexpected restart');
   check(projectHome()&&!$('#draft')&&cur().parentUid===ids[0],'closed session unexpectedly opened on restart');
   const count=state.sessions.length;
   $('#history [data-go="new"]').click();
   check(ui.modal==='model'&&state.sessions.length===count,'unlinked conversation from home');closeModal();
   $('#history .welcomeActions [data-go^="session:"]').click();
   check(!projectHome()&&$('#draft').value==='초안'&&cur().run.providerSessionId===ids[0]&&!liveRuns.size,'reopen after restart');
   $('.sideHead [data-go="new"]').click();
   check(ui.modal==='model'&&state.sessions.length===count,'unlinked conversation from explorer');closeModal();
   return await emit('smoke-result','passed')
  }
  const add=(name,parent=null)=>{
   const s={...newSession(name,0,parent,0,0,'test'),uid:crypto.randomUUID(),provider:'codex'};
   state.sessions.push(s);initRun(s);return s
  };
  const parents=[];
  for(const phase of ['working','integrating','crosscheck']){
   const index=state.sessions.length,main=add(phase),active=add('active',index),queued=add('queued',index);
   parents.push(main.uid);
   main.team={phase,members:[active.uid,queued.uid]};
   active.parentUid=queued.parentUid=main.uid;queued.workerWaiting=true;
   active.draft='초안';
   const runId=beginRun(active,'codex',main.uid);
   const m={runId,streaming:true,text:'pending'};
   active.messages.push(m);
   for(const kind of ['command','fileChange'])agentEvent(active,m,{approval:{id:crypto.randomUUID(),kind}});
   if(phase==='working')applyRunEvent(active,{sessionId:active.uid,runId,seq:1,phase:'waiting'})
  }
  await save();
  localStorage.setItem('exitFixture',JSON.stringify(parents));
  desktop.route('detach');
  await until(()=>desktop.out);
  openSession(state.sessions.findIndex(s=>s.parentUid===parents[0]));
  $('[data-go="closeSession"]').click();
  check(projectHome()&&desktop.out,'close session leaves the other window open');
  await save();
  await emit('smoke-progress','closing-main');
  await window.__TAURI__.window.getCurrentWindow().close()
 }catch(e){await emit('smoke-result',String(e)+' '+e.stack)}
})();
