// Installed only into the update smoke entry point of the two isolated builds.
// The old and new windows use the same profile. Only the old one seeds it.
(async()=>{
 if(desktop.child)return;
 /*versions*/
 const check=(ok,label)=>{if(!ok)throw Error(label)};
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const wait=async(test,label,ms=30000)=>{
  const end=Date.now()+ms;
  while(!await test()){check(Date.now()<end,label);await sleep(100)}
 };
 const ipc=action=>sourceApi('desktop_update',{action});
 const phase=await sourceApi('local_projects',{action:'restartPhase'});
 const name=phase.split('-')[0],other=name==='Windows'?'Mac':'Windows';
 const marker='upgrade-profile-marker',version=await ipc('version');
 let step='startup';
 const report=async(stage,data={})=>{
  const value=JSON.stringify({version,stage,...data});
  await localHost().command('put',{writer:writerId,entries:[{key:marker,value}]})
 };
 const flush=async()=>{
  await save();await hostStore.flush();await remoteUI.flushPending();
  check(!volatile&&hostStore.synced(),'store not synchronized')
 };
 const roots=()=>localRoots.map(r=>[r.id,r.name,r.level]).sort();
 const local=()=>state.sessions.filter(s=>s.localId&&s.provider&&!s.deleted);
 const select=async s=>{
  check(s,'missing session');
  openSession(state.sessions.indexOf(s));
  await wait(()=>cur()===s&&$('#draft')&&$('#history'),'open local');
  await chatMemory.ensure(s,400)
 };
 const configure=async()=>{
  check(version===oldVersion&&!local().length&&!localStorage.getItem(marker),'old profile was not empty');
  check(localRoots.length===3,'project registration');
  const find=n=>localRoots.find(r=>r.name===n);
  const api=find('api'),web=find('web'),solo=find('solo');
  check(api&&web&&solo,'repository names');
  state.repoGroups=[{id:crypto.randomUUID(),name:'묶음 '+name,ids:[api.id,web.id]}];
  state.appearance='Tiled';state.theme.id=name==='Windows'?2:3;
  state.theme.size=15;state.theme.radius=7;state.keys.search='Ctrl+Shift+F';
  state.layouts[0].tree=279;state.layouts[1].tree=302;
  localStorage.setItem(marker,crypto.randomUUID());
  settings(5);
  await wait(()=>$('#autoUpdate')?.checked,'update preference');
  $('#autoUpdate').click();
  check(localStorage.getItem('skiff-update-auto')==='off','automatic checks off');
  closeModal();
  for(const [label,provider,root,count] of [['active','codex',api,2],['long','claude',web,65],['archive','antigravity',solo,2],['private','codex',solo,1]]){
   const uid=crypto.randomUUID();
   if(label==='private')await remoteUI.makePrivate(uid);
   const s=agentSession(provider,root,uid);
   state.sessions.push(s);openSession(state.sessions.length-1);
   setMode(s,2);s.name=name+' '+label;s.awaitingTitle=false;s.draft='저장한 초안 '+s.name+' 🎯';
   s.status='완료';s.sent=true;s.agentModel=modelOf(s);
   for(let i=1;i<=count;i++){
    const runId=crypto.randomUUID(),tag=s.name+' #'+i;
    s.messages.push({me:true,text:'질문 '+tag,runId,time:'09:11'},
     {text:'답변 **'+tag+'**\n\n한글과 코드 '+String.fromCharCode(96)+'x + 1'+String.fromCharCode(96),runId,time:'09:12',outcome:'completed',elapsedMs:3000,model:providerIndex(provider)})
   }
   initRun(s);Object.assign(s.run,{id:s.messages.at(-1).runId,phase:'completed',providerSessionId:crypto.randomUUID()});
   await save();await hostStore.flush();
   if(label==='archive')check(await conversations.archive(s,false),'archive')
  }
  await select(local()[0]);await flush();
  await remoteUI.api('alias',{name:'QA '+name});
  await remoteUI.publish(true);await remoteUI.refresh();await flush()
 };
 const snapshot=async()=>{
  await remoteUI.refresh();
  const sessions=[];
  for(const s of local()){
   await select(s);
   const expected=s.name.endsWith('long')?130:s.name.endsWith('private')?2:4;
   check(s.messages.length===expected,'history size '+s.name);
   await wait(()=>$('#history')?.textContent.includes(s.name+' #'+expected/2),'last turn rendered '+s.name);
   if(expected===130){
    for(let i=0;i<3&&!$('#history').textContent.includes(s.name+' #1\n')&&!$('#history').textContent.includes(s.name+' #1한글');i++)
     await chatMemory.older(s);
    check([...document.querySelectorAll('#history .utter')].some(e=>e.textContent==='질문 '+s.name+' #1'),'oldest question')
   }
   check(s.draft==='저장한 초안 '+s.name+' 🎯','local draft '+s.name);
   sessions.push({id:s.uid,root:s.localId,name:s.name,agent:s.provider,model:modelOf(s),mode:modeOf(s),
    run:s.run.id,thread:s.run.providerSessionId,archived:isArchived(s),private:remoteUI.isPrivate(s),draft:s.draft,
    messages:s.messages.map(m=>[m.me===true,m.runId,m.text,m.time,m.outcome||''])})
  }
  check(sessions.length===4&&sessions.filter(s=>s.archived).length===1&&sessions.filter(s=>s.private).length===1,'archive and privacy');
  await select(local()[0]);
  check($('#draft').value===cur().draft,'visible draft');
  await flush();
  return {marker:localStorage.getItem(marker),sessions,roots:roots(),
   groups:projectCatalog().map(g=>[g.id,g.name,g.ids]).sort(),
   settings:{appearance:state.appearance,theme:state.theme,keys:state.keys,
    auto:localStorage.getItem('skiff-update-auto'),trees:state.layouts.map(l=>l.tree)}}
 };
 const paired=async()=>{
  const rooms=()=>remoteUI.rooms().filter(r=>r.peer&&r.session);
  const lookup=label=>rooms().find(r=>r.name===other+' '+label);
  await wait(async()=>{
   await remoteUI.refresh();
   return lookup('active')&&lookup('archive')&&lookup('long')&&!remoteUI.offline(lookup('active').peer)
  },'peer catalog');
  check(!lookup('private')&&isArchived(lookup('archive')),'peer privacy and archive');
  await remoteUI.view(lookup('active'));
  await wait(()=>$('#peerLog')?.textContent.includes(other+' active #2')&&$('#peerDraft'),'peer rendering');
  const r=remoteUI.current();
  check(r.rows.length===2&&r.rows[0].prompt==='질문 '+other+' active #1'&&r.rows[1].text.includes('답변 **'+other+' active #2**'),'peer read');
  check(!$('#peerDraft').value,'draft crossed computers');
  const result={peer:r.peer,rooms:rooms().map(t=>[t.id,t.name,t.provider,isArchived(t)]).sort(),turns:r.rows.map(t=>[t.prompt,t.text])};
  remoteUI.leave();await select(local()[0]);await flush();
  return result
 };
 try{
  requestUsage=()=>{};
  await wait(()=>desktop.ready&&agentProviders.length===3,'desktop startup');
  await refreshRoots();
  check(phase.endsWith('-catalog')&&['Windows','Mac'].includes(name),'unexpected test role');
  check(localRoots.length===3,'isolated roots');
  await ipc('verified');
  await report('ready',{stored:!!localStorage.getItem(marker)});
  for(;;){
   const command=await sourceApi('local_projects',{action:'fixtureCatalog'});
   if(!command){await sleep(150);continue}
   const {op,seq}=JSON.parse(command);
   step=op;
   let result;
   if(op==='seed')await configure();
   else if(op==='snapshot')result=await snapshot();
   else if(op==='paired')result=await paired();
   else if(op==='update'){
    check(version===oldVersion,'unexpected version');
    settings(5);await wait(()=>$('#updateVersion')?.textContent.includes(version),'old version display');
    $('#updateAction').click();
    await wait(()=>$('#updateAction')?.dataset.go==='upgrade:apply'&&$('#updateVersion').textContent.includes(nextVersion),'update detected');
    await report('installing',{seq});
    $('#updateAction').click();
    await sleep(45000);
    throw Error('did not restart '+$('#updateStatus')?.textContent)
   }else if(op==='current'){
    settings(5);
    await wait(()=>$('#updateVersion')?.textContent.includes(version),'new version display');
    $('#updateAction').click();
    await wait(()=>$('#updateStatus')?.textContent.includes('최신 버전'),'repeated update');
    check(!$('#autoUpdate').checked,'restored update preference');
    if(typeof leaveSettings==='function')leaveSettings();else closeModal()
   }else if(op==='close'){
    await flush();await report('closing',{seq});
    await window.__TAURI__.window.getCurrentWindow().close();return
   }else throw Error('unknown command');
   await report('done',{seq,result})
  }
 }catch(e){
  const reason=step+' '+String(e?.message||e).slice(0,150);
  try{await report('failed',{reason})}finally{await window.__TAURI__.event.emit('smoke-result','failed '+step)}
 }
})();
