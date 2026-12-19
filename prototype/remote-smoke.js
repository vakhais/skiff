// Two real native desktops. The harness exchanges only single-use invitations via SSH.
(async()=>{
 const emit=(name,data)=>window.__TAURI__.event.emit(name,data);
 const log=msg=>emit('smoke-progress',msg);
 const check=(v,label)=>{if(!v)throw Error(label)};
 async function until(fn,label){
  for(let i=0;i<400;i++){
   if(await fn())return;
   await new Promise(r=>setTimeout(r,300))
  }
  throw Error(label)
 }
 const {api,rpc,sync}=remoteUI;
 try{
  // name-provider[-mode]: mode 'room' shares this one conversation, 'project' the computer.
  const [name,provider,given]=(await sourceApi('local_projects',{action:'restartPhase'})).split('-');
  const mode=given||(provider==='codex'?'room':'project');
  const other=name==='Windows'?'Mac':'Windows';
  await until(()=>agentProviders.some(p=>p.id===provider&&p.ready),provider+' login');
  await refreshRoots();
  const root=localRoots.find(r=>r.name==='daemon-test');
  await sourceApi('local_projects',{action:'level',id:root.id,level:2});await refreshRoots();
  newAgentChat(provider,localRoots.find(r=>r.id===root.id));
  const s=cur();setMode(s,2);s.name=name+' test';
  profiles[0].model=providerIndex(provider);profiles[0].prompt='Reply only BOT_OK to ping.';
  if(mode==='room')await remoteUI.share(s);
  await remoteUI.publish(true);await log('listening');
  let peer;
  await until(async()=>{const st=await api('status');peer=Object.keys(st.peers)[0];return peer&&Object.keys(st.devices).length===1},'pair');
  await remoteUI.open();
  check($('#peerRooms')?.innerText.includes('daemon-test'),'paired session list');
  closeModal();
  const {rooms}=await rpc(peer,{op:'list'});
  const room={...rooms.find(r=>mode==='room'?r.name===other+' test':r.scope?.startsWith('p:')),peer,host:other};
  check(room.provider===provider,'host identity');
  const request=async(op,args={})=>rpc(peer,{op,id:crypto.randomUUID(),session:room.id,...args});
  const blocked=async(op,args)=>{try{await request(op,args);throw Error('allowed '+op)}catch(e){if(!String(e).includes('페어링'))throw e}};
  await blocked('put',{entries:[]});await blocked('enable');await blocked('share');await blocked('turn',{session:'private',prompt:'test'});
  await log('paired, access bounds passed');
  const prompt='No workers. Run exactly node check.cjs once in this directory. Do not run anything else. Reply with its output only.';
  check(rooms.some(r=>r.scope?.startsWith('p:'))&&rooms.some(r=>r.scope?.startsWith('b:')),'computer catalog');
  check(document.querySelector('[data-computers]')?.innerText.includes('daemon-test'),'sidebar');
  await remoteUI.view(room);
  const original=localHost().command;
  let id;
  localHost().command=(kind,args)=>{
   if(args?.request?.op==='turn')id=args.request.id;
   return original(kind,args)
  };
  $('#peerDraft').value=prompt;
  await remoteUI.action('send');
  localHost().command=original;
  check(id&&!$('#peerDraft').value,'send');
  check((await request('turn',{prompt,id})).repeated,'duplicate');
  await until(()=>$('#peerLog')?.innerText.includes('node check.cjs')&&$('#peerLog [data-go$=":accept"]'),'remote approval UI');
  closeModal();
  const replay={...room,seq:0,events:[]};
  const rows=await sync(replay);
  check(rows.length===1&&rows[0].prompt===prompt,'history on reopen');
  const approval=[...rows[0].open.values()][0];
  check(approval?.command==='node check.cjs'&&!approval.escalate,'command scope');
  await remoteUI.view(replay);
  const yes=$('#peerLog [data-go$=":accept"]');
  check(yes,'replayed approval');
  await remoteUI.action(yes.dataset.go.slice(5));
  await log('approved once after reconnect');
  await until(()=>$('#peerLog')?.innerText.includes(other+'_OK')&&$('#peerLog')?.innerText.includes('완료'),'remote reply');
  if(mode==='room'){
  await until(()=>s.messages.some(m=>m.text?.includes(name+'_OK'))&&s.run.phase==='completed','host reply');
  check(s.messages.filter(m=>m.me&&m.text===prompt).length===1,'local prompt duplicated');
  remoteUI.leave();closeModal();render();
  check($('#history').innerText.includes(name+'_OK'),'local transcript');
  }else{
   const local=(await api('status')).rooms.find(r=>r.scope?.startsWith('p:'));
   await until(async()=> (await sync({...local,peer:''})).some(t=>t.text.includes(name+'_OK')),'host shared reply')
  }
  const fresh=await sync({...room,events:[],seq:0});
  check(fresh.length===1&&fresh[0].text.includes(other+'_OK')&&!fresh[0].open.size,'fresh transcript');
  await log('two transcripts match');
  const bot=rooms.find(r=>r.scope?.startsWith('b:')&&r.name===profiles[0].name);
  await remoteUI.view({...bot,peer,host:other});
  check(ui.botPage&&$('#peerDraft'),'bot workspace');
  $('#peerDraft').value='ping';
  await remoteUI.action('send');
  await log('bot request sent');
  const copy={...bot,peer};
  await until(async()=>{
   const current=(await sync(copy)).at(-1);
   if(current?.error)throw Error('bot error '+current.error);
   if(current&&!current.streaming){
    check(current.text.includes('BOT_OK'),'unexpected provider text');
    return true
   }
  },'bot answer');
  await log('bot transcript synced');
  await until(()=>$('#peerLog')?.textContent.includes('BOT_OK')&&$('#peerLog')?.textContent.includes('완료'),'bot UI');
  check(!$('#peerLog').innerText.includes('Reply only'),'instruction hidden');
  await log('shared bot answered');
  await save();await hostStore.flush();
  await emit('smoke-result','passed')
 }catch(e){await emit('smoke-result',String(e).slice(0,180))}
})();
