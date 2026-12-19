// Real local daemon test, bundled only by daemon-test.cjs.
(async()=>{
 const emit=(v)=>window.__TAURI__.event.emit('smoke-result',v);
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 async function until(fn,label){
  for(let i=0;i<1200;i++){if(fn())return;await pause(100)}
  throw Error(label+' '+cur().status+' '+cur().messages.at(-1)?.text?.slice(0,100))
 }
 try{
  const stage=Number(await sourceApi('local_projects',{action:'restartPhase'}));
  const phase=stage%10,provider=['codex','claude','antigravity'][Math.floor(stage/10)];
  await until(()=>agentProviders.some(p=>p.id===provider&&p.ready&&agentProviders.length>=3),'provider');
  await refreshRoots();
  const root=localRoots.find(r=>r.name==='daemon-test');
  const key='daemon-test-run';
  const active=s=>s.messages.at(-1)?.activity?.find(a=>approvalIds.has(a.id));
  const replies=()=>[...document.querySelectorAll('#history .reply')];
  const latest=()=>replies().at(-1);
  const status=()=>latest()?.querySelector('.sender')?.innerText||'';
  const body=el=>el?.querySelector('.markdown')?.innerText||'';
  const check=(ok,label)=>{if(!ok)throw Error(label+' '+status())};
  if(phase===1){
   await sourceApi('local_projects',{action:'level',id:root.id,level:4});await refreshRoots();
   newAgentChat(provider,localRoots.find(r=>r.id===root.id));
   const s=cur();setMode(s,4);
   s.draft='No tools, no workers. Start with STREAM_START then write 24 distinct numbered short sentences about the ocean, one per line, then end with STREAM_END.';
   const frames=new Set(),times=new Set();
   let placeholder=false;
   const observe=()=>{
    if(!running(s))return;
    const el=latest(),t=el?.querySelector('[data-turn-start]')?.innerText;
    if(t&&status().includes('작업 중'))times.add(t);
    const text=body(el);
    if(text&&el.querySelector('.markdown[data-stream]')&&el.getClientRects().length)frames.add(text);
    if(el?.innerText.includes('작업 중이에요'))placeholder=true
   };
   sendCodex(s);
   await until(()=>running(s),'stream start');
   const timer=setInterval(observe,25);
   await until(()=>!running(s),'stream completion');
   clearInterval(timer);
   const answer=body(latest());
   check(answer.includes('STREAM_START')&&answer.includes('STREAM_END'),'stream output '+answer.length);
   check(status().includes('작업 완료')&&status().includes(providerOf(s).name)&&!placeholder,'finished status');
   const partial=[...frames].filter(text=>text.length<answer.length);
   check(partial.length>=2&&times.size>=2,'stream frames '+partial.length+' timer '+times.size);
   await window.__TAURI__.event.emit('smoke-progress','frames='+partial.length+' timer='+times.size+' hidden='+document.hidden);
   localStorage.setItem(key+'-answer',answer);
   s.draft='No workers. Run exactly node wait.cjs once here. Wait for completion. Reply with its output only. No other tools.';
   sendCodex(s);if(!running(s))throw Error('send failed '+modeOf(s));
   await until(()=>s.run?.providerSessionId||!running(s),'start');if(!running(s))throw Error('early stop '+s.messages.at(-1)?.text?.slice(0,100));
   localStorage.setItem(key,JSON.stringify([s.uid,s.run.id]));
  }else{
   const [uid,run,approval]=JSON.parse(localStorage.getItem(key));
   const i=state.sessions.findIndex(s=>s.uid===uid);
   if(i<0)throw Error('missing conversation');
   openSession(i);
   const s=cur();
   if(s.provider!==provider||s.run.id!==run||!s.messages.some(m=>m.me&&m.runId===run))throw Error('history');
   const restored=replies().filter(el=>body(el)===localStorage.getItem(key+'-answer'));
   check(restored.length===1&&restored[0].innerText.includes('작업 완료'),'restored stream');
   if(phase===5){
    await until(()=>!running(s),'interruption');
    check(s.run.interrupted&&s.run.phase==='stopped'&&latest().querySelector('[data-go^="recoverTurn:"]'),'recovery UI');
    const thread=s.run.providerSessionId;
    check(thread,'missing provider thread');
    perform('recoverTurn:'+s.run.id);
    check(s.draft.includes('반복하지')&&!running(s),'recovery draft');
    s.draft='No workers. Do not run tools. The interrupted command is cancelled. Reply only RECOVERED_OK.';
    await sendCodex(s);
    check(s.run.phase==='completed'&&body(latest()).includes('RECOVERED_OK')&&s.run.providerSessionId===thread,'continuation');
    localStorage.setItem(key,JSON.stringify([uid,s.run.id]));
    const doc=storageKey+'.draft.conflict-test';
    const put=(value,expected)=>localHost().command('put',{entries:[{key:doc,value,expected}]});
    localStorage.setItem(doc,'original');await hostStore.flush();
    check((await put('host','original')).rev,'host update');
    localStorage.setItem(doc,'local');
    check((await put(null,'original')).conflict,'stale delete');
    await hostStore.refresh();
    check(localStorage.getItem(doc)==='local'&&ui.modal==='syncConflict','conflict prompt');
    await hostStore.choose('local');
    const {docs}=await localHost().command('docs',{since:0});
    check(docs.some(d=>d.key===doc&&d.value==='local'),'local resolution');
    document.activeElement.blur();
    await put('host-only','local');await hostStore.refresh();
    check(localStorage.getItem(doc)==='host-only','host pull');
   }else if(phase===6){
    setMode(s,2);
    s.draft='No workers. Run exactly node pending.cjs once here. Stop if denied.';
    sendCodex(s);await until(()=>active(s),'pending approval');
    const old=active(s).id;
    await until(()=>!running(s),'live restart');
    check(s.run.interrupted&&!approvalIds.has(old)&&!active(s),'expired approval');
   }else if(phase===2){
    if(!running(s))throw Error('not running on reopen');
    await until(()=>status().includes('작업 중')&&latest().querySelector('[data-turn-start]'),'restored timer');
    await until(()=>!running(s),'completion');
    check(body(latest()).includes('BACKGROUND_OK')&&status().includes('작업 완료'),'background UI');
    if(!s.messages.at(-1).text.includes('BACKGROUND_OK'))throw Error('output '+s.messages.at(-1).text.slice(0,100));
    setMode(s,2);
    s.draft='No workers. Run exactly node approve.cjs once here. Reply with its output. Stop if denied.';
    sendCodex(s);if(!running(s))throw Error('send failed '+modeOf(s));
    await until(()=>active(s),'approval');
    localStorage.setItem(key,JSON.stringify([uid,s.run.id,active(s).id]));
   }else if(phase===3){
    await until(()=>active(s)?.id===approval,'restore approval');
    check(latest().innerText.includes('approve.cjs'),'approval UI');
    if(active(s).command!=='node approve.cjs')throw Error('unexpected command');
    await localAction('localAccept',approval);
    await until(()=>!running(s),'approval completion');
    if(!s.messages.at(-1).text.includes('APPROVED_OK'))throw Error('approval output');
   }else{
    await until(()=>!running(s),'offline result');
    check(body(latest()).includes('CLOSED_OK')&&status().includes('작업 완료'),'offline UI');
    if(!s.messages.at(-1).text.includes('CLOSED_OK'))throw Error('offline response');
   }
   if(phase===3||phase===4){
    setMode(s,4);
    s.draft='No workers. Run exactly node '+(phase===3?'closed':'hold')+'.cjs once and wait for it. Reply with output only.';
    sendCodex(s);await until(()=>running(s)&&s.run.id!==run,'next turn');
    localStorage.setItem(key,JSON.stringify([uid,s.run.id]));
    await pause(800)
   }
  }
  save();await hostStore.flush();await pause(300);await emit('passed')
 }catch(e){await emit(String(e))}
})();