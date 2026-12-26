// A team that this window plans over two repositories, with the real daemon and
// worktrees. The provider is a script (agent.rs, `<registry>.fake/`): no
// account, no network. tests/native/team.cjs opens its gates and compares what
// is drawn here with the folders and branches on the disk.
(async()=>{
 if(desktop.child)return;
 const emit=window.__TAURI__.event.emit,pause=ms=>new Promise(r=>setTimeout(r,ms));
 const errors=[];let main=null;
 window.addEventListener('error',e=>errors.push(e.message+' '+e.lineno));
 window.addEventListener('unhandledrejection',e=>errors.push('promise '+e.reason));
 requestUsage=()=>{};
 const crew=()=>(main?.team?.members||[]).slice(0,3).map(id=>state.sessions.find(t=>t.uid===id));
 const show=()=>JSON.stringify({team:[main?.team?.phase,main?.team?.error,main?.team?.isolated],crew:crew().map(t=>[t?.status,t?.run?.phase,!!t?.workerWaiting,!!t?.followRun,t?.messages.at(-1)?.error]),
  tree:$('.localFiles')?.innerText.slice(0,160),read:centre.read()?.path,notice:$('#notice')?.textContent,mode:lay().mode}).slice(0,560);
 const until=async(f,label,ms=20000)=>{for(const end=Date.now()+ms;Date.now()<end;await pause(50))if(await f())return;throw Error(label+' '+show())};
 const ensure=(ok,label)=>{if(!ok)throw Error(label+' '+show())};
 const step=stage=>emit('smoke-progress',{stage}),open=gate=>emit('smoke-progress',{gate});
 const click=(key,all='')=>{const b=$(all+'[data-go="'+key+'"]');ensure(b,'missing '+key);b.click()};
 const box=()=>$('.liveComposer textarea'),host=(kind,args)=>localHost().command(kind,args);
 // Persistence now precedes registration. While the first save is pending,
 // the daemon cannot yet answer for this id.
 const registered=async batch=>{
  if(!batch?.finale)return;
  try{return (await host('finale',{id:batch.finale})).state}
  catch(e){if(String(e)!==noEnd)throw e}
 };
 const say=async text=>{const el=box();el.focus();el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}));click('send');await until(()=>box().value==='','stored '+text)};
 const works=t=>running(t)&&!!t.run?.providerSessionId;
 const go=async s=>{openSession(state.sessions.indexOf(s));await until(()=>cur()===s&&box(),'opened')};
 // Open the same window controls as the user. A real local shell and its
 // split must both see the worker file, and neither belongs to another tab.
 const tools=async(a,b,d)=>{
  await go(b);click('tool:1');
  const git=()=>$('.gitLive .toolLine .dimText')&&!$('.gitWait')&&!$('.gitNote.gold');
  await until(git,'worker git');click('vcs:changes');
  await until(()=>git()&&$('.gitFile')?.textContent.includes('b1.txt'),'the Git view of a waiting worker');
  ensure(!$('.gitFiles').textContent.includes('b3.txt'),'no independent changes');
  click('tool:3');await until(()=>liveTerm.available()&&$('[data-go="termLive"]'),'local terminal');
  click('termLive');await until(()=>$('[data-go="termLocal"]'),'add shell');click('termLocal');
  await until(()=>$('.termTabs')&&activeLeaf(currentTab())?.live?.epoch,'open shell');
  const first=activeLeaf(currentTab());
  ensure(first?.live?.epoch,'a new worker shell');
  click('termSplit:across');
  const panes=()=>leaves(currentTab().root);
  await until(()=>panes().length===2&&panes().every(n=>n.live?.epoch),'split');
  const here=async n=>{
   const {owner,id,revision,repo,epoch}=n.live;
   const send=(action,more={})=>host('tools',{op:'terminal',action,owner,id,revision,repo,epoch,pane:n.id,...more});
   const win=navigator.platform.includes('Win');
   const output=async()=>atob((await send('read')).data);
   await until(async()=>win?(await output()).includes('PS '):!!(await output()),'shell ready');
   const text=win?"if (Test-Path -LiteralPath b1.txt) {echo ('WORK'+'HERE')}\r":"test -f b1.txt && echo WORK''HERE\r";
   await send('write',{seq:(await send('read')).seq+1,text});
   await until(async()=>(await output()).includes('WORKHERE'),'worker cwd')
  };
  for(const n of panes())await here(n);
  const ids=panes().map(n=>n.id);
  for(const s of [d,a,main]){await go(s);ensure(!panes().some(n=>ids.includes(n.id)),'terminal isolation')}
  await go(b);ensure(panes().every(n=>ids.includes(n.id))&&panes().length===2,'both panes are still there');
  for(const id of ids)termAction('termClose',id);
  await step('Git, local shell and split use the waiting worker’s actual folder')
 };
 // What the file panel shows for a conversation, one opened file, and where its
 // two buttons lead: the reference that '+' makes and what '변경 보기' opens.
 const panel=async(who,s,path,over)=>{
  await go(s);click('tool:5');await until(()=>$('.fileTree'),'files '+who);
  click('localRefresh');await until(()=>treeOf(s).dirs.get('')?.entries&&$('.fileTree .fileNode'),'tree '+who);
  const names=$$('.fileTree .fileNode').map(x=>x.querySelector('.cut').textContent),{place}=treeOf(s),label=$('.localFiles .toolLine .dimText');
  const key=encodeURIComponent(path),read=()=>$('[data-read="file"] .filePreview'),there=()=>centre.read()?.path===path&&typeof read()?.source==='string'&&JSON.stringify(centre.read().place)===JSON.stringify(place);
  ensure(names.includes(path),'no '+path+' for '+who);click('localPreview:'+key);await until(there,'file '+who);
  const seen={panel:who,uid:s.uid,names,label:label.textContent,branch:label.title,kind:place.kind,path,text:read().source,editor:!!$('.readBar [data-go^="editor:"]')};
  click('cite:shown:'+key,'.readBar ');await until(()=>s.refs.length===1,'reference '+who);
  const {token,...workspace}=turnWorkspace(s);
  seen.cite=await host('cite',{action:'open',cites:[s.refs[0].cite],session:s.uid,workspace});
  s.refs=[];save();update();
  // Only a folder at work has changes. What the main has not touched has none either.
  const changes=()=>$('.readBar [data-go="centre:changes"]');
  if(who!=='main'&&!over&&place.kind!=='kept'){
   await until(changes,'changes '+who);changes().click();
   const at=()=>{const v=reviewView.state();return v?.uid===s.uid&&v.data&&!v.loading?v:null};
   await until(()=>at()&&$('.rvFiles')?.textContent.includes(path),'review '+who);
   seen.changes=at().data.files.map(f=>f.path);
   perform('mode:0')
  }else{await pause(300);ensure(!changes(),'changes of another folder '+who)}
  centre.action('close');
  await emit('smoke-progress',{diag:seen})
 };
 const start=async(mode,text)=>{
  const root=localRoots.find(r=>r.name==='app');newAgentChat('codex',root);await until(()=>box(),'composer');
  main=cur();setMode(main,mode);render();await say(text);
  await until(()=>{const [a,b,d]=crew();return d&&works(a)&&b.workerWaiting&&b.followRun},'the first works and the second waits');
  await emit('smoke-progress',{crew:crew().map(t=>t.uid),batch:main.team.batches[0]?.id});localStorage.setItem('team-smoke',main.uid)
 };
 try{
  const phase=await sourceApi('local_projects',{action:'restartPhase'});
  await until(()=>desktop.ready,'init');await workspaceReady;await refreshRoots();
  await until(()=>hostQueue.on()&&!hostQueue.pending(),'the host keeps the queue');
  for(const id of providerOrder)agentModels[id]=[];
  main=state.sessions.find(s=>s.uid===localStorage.getItem('team-smoke'))||null;
  if(phase==='first'){
   state.repoGroups=[{id:crypto.randomUUID(),ids:['app','api'].map(name=>localRoots.find(r=>r.name===name).id),name:'Sample'}];
   await start(4,'api 작업을 워커 셋에게 나눠 맡겨 줘');
   const [a,b,d]=crew(),{batches:[batch],isolated}=main.team;
   await until(()=>works(d),'the independent one works at the same time');
   ensure(isolated&&main.team.batches.length===1&&crew().every(t=>t.worktree)&&a.branch===b.branch&&a.branch!==d.branch,'worktrees of the team');
   await until(async()=>await registered(batch)==='waiting','the host has the end of the team');
   await until(async()=>(await host('resume',{session:b.uid,run:b.followRun})).waiting,'the host has the second worker');
   for(const [who,s,path] of [['main',main,'app.txt'],['one',a,'b1.txt'],['two',b,'b1.txt'],['three',d,'b3.txt']])await panel(who,s,path);
   await tools(a,b,d);
   ensure(works(a)&&works(d)&&b.workerWaiting,'nobody was disturbed');
   await step('two worktrees, their files and their changes')
  }
  if(phase==='second'||phase==='before-recovery'){
   const [a,b,d]=crew(),{id,finale}=main.team.batches[0];
   await until(()=>a.status==='완료'&&d.status==='완료'&&works(b),'the second one goes on without a window');
   for(const [who,s,path] of [['two',b,'b2.txt'],['one',a,'b2.txt'],['three',d,'b3.txt'],['main',main,'app.txt']])await panel(who,s,path);
   ensure(works(b),'still works');await step('the second one in the folder of the first');
   if(phase==='second')await open('b2');
  }
  if(phase==='second'||phase==='after-recovery'){
   const [a,b,d]=crew(),{id,finale}=main.team.batches[0];
   // Nobody presses anything here: the host integrates, checks and merges.
   await until(async()=>(await host('finale',{id:finale})).state==='merged','merged by the host');
   await until(()=>b.status==='완료','the second one is done');
   for(const [who,s,path] of [['one',a,'b1.txt'],['two',b,'b2.txt'],['three',d,'b3.txt'],['main',main,'app.txt']])await panel(who,s,path);
   await go(b);click('tool:1');await until(()=>$('.gitLive .toolLine')?.textContent.includes('보존된 결과')&&!$('.gitWait'),'kept Git result');
   click('vcs:log');await until(()=>$('.gitCommit')&&!$('.gitWait'),'kept Git history');
   await step('what is kept of each');
   await go(main);await until(()=>main.team.phase==='done'&&!running(main),'followed to the end by itself');
   ensure(!$('[data-go="team:resume"]'),'nothing to resume');
   const said=main.messages.filter(m=>m.mergeResult);
   ensure(main.team.phase==='done'&&!main.team.error&&said.length===1&&main.team.batches[0].id===id&&main.team.batches[0].cleanup.removed.length===3,'one merge '+JSON.stringify(said.map(m=>m.text)));
   // Of a conversation that is not on the screen only the number may be left.
   ensure(crew().every(t=>t.status==='완료'&&chatMemory.count(t)===2),'one task and one answer for each');
   await step('reported once')
  }
  // Without worktrees of the team: asking for approval is the level below.
  if(phase==='third'){
   const api=localRoots.find(r=>r.name==='api').id,effort=async s=>(await host('apply',{action:'status',session:s.uid,project:api})).applies.map(x=>x.state);
   await host('apply',{action:'setPolicy',project:api,policy:'auto',command:'node -e 1',version:0});
   await start(2,'api 작업을 워커 셋에게 다시 나눠 맡겨 줘');
   const [a,b,d]=crew();
   ensure(!main.team.isolated&&!main.team.batches.length&&crew().every(t=>!t.worktree)&&b.lead===a.uid&&!d.lead,'no worktrees of the team');
   await until(()=>works(d),'the independent one has a folder of its own');
   for(const [who,s,path] of [['one',a,'c1.txt'],['two',b,'c1.txt'],['three',d,'c3.txt'],['main',main,'app.txt']])await panel(who,s,path);
   await open('c1');await until(()=>a.status==='완료'&&works(b),'the second one goes on');await pause(1500);
   await emit('smoke-progress',{held:await effort(a)});
   for(const [who,s,path] of [['one',a,'c2.txt'],['two',b,'c2.txt']])await panel(who,s,path);
   await step('goes on in the folder of the first, nothing is applied');
   await open('c2');await until(async()=>(await effort(a)).join()==='applied','applied after the last one',40000);
   await open('c3');await until(async()=>(await effort(d)).join()==='applied','the independent one is applied',40000);
   await until(()=>!teamBusy(main)&&!running(main),'the team is over');
   ensure(main.team.phase==='done'&&!main.team.error&&crew().every(t=>t.status==='완료'&&chatMemory.count(t)===2),'done');
   for(const [who,s,path] of [['one',a,'c1.txt'],['two',b,'c2.txt'],['three',d,'c3.txt'],['main',main,'app.txt']])await panel(who,s,path,true);
   await step('applied once for both')
  }
  ensure(!errors.length,'errors '+errors.join(' | '));
  await save();await hostStore.flush();
  emit('smoke-result','passed')
 }catch(e){emit('smoke-result',String(e?.message||e)+' '+errors.join(' | '))}
})();
