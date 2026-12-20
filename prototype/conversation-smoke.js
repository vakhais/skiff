// Real, opt-in daemon interruption in the generated test project. The
// waiting process and the private registry are owned by conversation.cjs.
(async()=>{
 const emit=(kind,v)=>window.__TAURI__.event.emit('smoke-'+kind,v);
 const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const until=async(f,label)=>{
  for(let n=0;n<600;n++){if(f())return;await pause(100)}
  throw Error(label)
 };
 try{
  const phase=await sourceApi('local_projects',{action:'restartPhase'});
  await until(()=>desktop.ready,'init');await refreshRoots();
  const root=localRoots.find(r=>r.name==='guard');
  assert(root?.level===4,'isolated project');
  if(phase==='interrupt'){
   newAgentChat('codex',root);
   const s=cur();setMode(s,4);
   s.draft='In this temporary project run node wait.cjs in the attached terminal and wait for it to exit, up to 150 seconds. It only prints a marker after 120 seconds. Do not edit files, run anything else or run the command in the background.';
   void sendCodex(s);
   await until(()=>s.run?.providerSessionId||!running(s),'thread');
   assert(running(s)&&s.run?.providerSessionId,'provider turn');
   s.draft='추가 요청은 중단 후에도 보류합니다.';
   await submitLive(s);
   assert(s.queue.length===1&&!s.draft,'queued follow-up');
   s.draft='작성 중인 초안';
   await save();await hostStore.flush();
   await emit('progress',{stage:'window-exit',run:s.run.id})
  }else{
   assert(phase==='recover','unexpected test');
   const s=state.sessions.find(t=>t.localId===root.id);
   assert(s,'missing conversation');
   await until(()=>!running(s)&&s.run?.phase==='stopped','stopped');
   assert(s.run.interrupted&&s.messages.at(-1)?.outcome==='stopped','interruption marker');
   assert(s.queue.length===1&&s.draft==='작성 중인 초안'&&s.messages.length===2,'queue or draft lost');
   openSession(state.sessions.indexOf(s));
   assert($('[data-go="recoverTurn:'+s.run.id+'"]')&&$('#draft').value===s.draft,'recovery action');
   await emit('progress',{stage:'recovered',run:s.run.id})
  }
  await emit('result','passed')
 }catch(e){await emit('result',String(e))}
})();
