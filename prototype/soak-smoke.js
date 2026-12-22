// Synthetic soak. Exercise the actual native renderer, storage and host without model calls.
(async()=>{
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const emit=(name,data)=>window.__TAURI__.event.emit('smoke-'+name,data);
 const check=(ok,msg)=>{if(!ok)throw Error(msg)};
 const log=(stage,more={})=>emit('progress',{stage,ms:Math.round(performance.now()),nodes:document.querySelectorAll('*').length,...more});
 try{
  const phase=await sourceApi('local_projects',{action:'restartPhase'});
  if(phase==='restored'){
   const session=state.sessions.find(s=>s.name==='Soak');
   check(session&&chatMemory.count(session)===1000,'saved count '+(session&&chatMemory.count(session)));
   check(session.draft==='작성 중인 메시지','saved draft');
   await chatMemory.ensure(session,1000);
   check(session.messages.length===1000&&session.messages.every((m,i)=>i%2?m.text.startsWith('result-'+(i>>1)+'\n'):m.text==='테스트 '+(i>>1)),'saved transcript');
   openSession(state.sessions.indexOf(session));
   check($('#draft').value===session.draft&&$('#history').textContent.includes('result-499'),'restored tail');
   await log('restored');
   return emit('result','passed')
  }
  const quick=phase==='quick',load=phase==='load';
  check(phase==='soak'||quick||load,'isolated profile required');
  const s={...newSession('Soak',2,null,cur().p,0,'main'),uid:crypto.randomUUID(),provider:'codex'};
  state.current=state.sessions.length;state.sessions.push(s);lay().tool=0;
  render(true);
  await wait(quick?500:15000);
  await log('idle-start');
  await wait(quick?200:load?3000:1801000);
  await log('idle-end');
  const answer=n=>({time:'11:00',text:'result-'+n+'\n\n**확인** '+n+'\n\n~~~js\nconst row = '+n+';\n~~~\n',outcome:'completed',runId:'step-'+n,
   activity:[{command:'node check.cjs',id:'cmd-'+n,output:'ok\n'.repeat(80),exitCode:0,status:'completed'}]});
  // Keep the synthetic batch mutable until its last cycle. SQLite prefixes
  // are immutable and replacing an already stored array appends another batch.
  const prompt=n=>({time:'11:00',me:true,text:'테스트 '+n,streaming:n===0});
  for(let cycle=1;cycle<=(quick?1:load?12:6);cycle++){
   const times=[];
   s.messages=[];
   historyLimits.set(s.uid,80);
   for(let i=0;i<50;i++){
    s.messages.push(prompt(i),answer(i));
    const t=performance.now();render(true);void document.body.offsetHeight;times.push(performance.now()-t);
    await wait(65)
   }
   for(let i=50;i<500;i++)s.messages.push(prompt(i),answer(i));
   for(const limit of [80,500,1000]){
    const history=$('#history');
    history.scrollTop=history.scrollHeight;
    historyLimits.set(s.uid,limit);render(true);await wait(400);
    check($$('#history article').length===limit&&$('#history').textContent.includes('result-499'),'history failed at '+limit)
   }
   times.sort((a,b)=>a-b);
   await log('expanded',{cycle,p50:times[24],p95:times[47]});
   $('#history').scrollTop=$('#history').scrollHeight;
   historyLimits.set(s.uid,80);render(true);
   await wait(5000);
   await log('cycle',{cycle})
  }
  // Observe natural recovery after the last expansion without requesting GC.
  if(!quick){
   await wait(30000);
   await log('settled')
  }
  delete s.messages[0].streaming;
  $('#draft').value=s.draft='작성 중인 메시지';
  await chatMemory.settle();
  await save();await hostStore.flush();
  await emit('result','passed')
 }catch(e){await emit('result',String(e))}
})();
