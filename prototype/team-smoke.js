// A team that this window plans over two repositories, with the real daemon and
// worktrees. tests/native/team.cjs uses a script (agent.rs, `<registry>.fake/`).
// Only the explicit first-live phase sends a real request in the paired check.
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
  if(['first-live','first-open','first-watch','first-connect'].includes(phase)){
   // Pair and open one empty conversation *before* sending. The Windows
   // runner acknowledges the viewer over SSH, never through a chat message.
   const owner=phase==='first-live'||phase==='first-open',send=phase==='first-live'||phase==='first-watch';
   const prompt='이전에 병합 보류한 작업을 이번에는 메인 1명과 워커 5명으로 진행해. 아래 5개는 서로 독립적이니 각자 별도 Git 워크트리에서 병렬로 작업해. 새 하위 워커는 만들지 마. 댓글 기능에 쓸 텍스트 파일을 각 저장소 루트에 하나씩 추가해. 각 파일에는 지정한 값 한 줄만 써. 1) Claude Code는 app의 title.txt에 Comments 2) AGY는 api의 limit.txt에 500 3) Codex는 app의 empty.txt에 Empty 4) Claude Code는 api의 kind.txt에 comment 5) AGY는 app의 send.txt에 Post. 담당 파일만 추가하고 워커는 Git 명령을 실행하지 마. 등록된 통합 검사를 통과하면 이번에는 두 저장소 모두 main에 자동 병합해. 결과는 한 문장으로 알려줘.';
   const mark=data=>emit('smoke-progress',data);
   const barrier=name=>until(async()=>{await pause(200);return (await remoteUI.api('status')).machine===name},name,60000);
   const log=owner?'#history':'#peerLog';
   const first=()=>{
    const nodes=$$(log+' article.mine .utter');
    return nodes.length===1&&nodes[0].textContent===prompt&&nodes[0].getBoundingClientRect().width>0&&!nodes[0].querySelector('.sourceNames')
   };
   if(owner){
    loadProviders();
    await until(()=>providerOrder.every(id=>agentProviders.some(p=>p.id===id&&p.ready)),'installed providers');
    const roots=['app','api'].map(name=>localRoots.find(r=>r.name===name));
    ensure(roots.every(Boolean)&&localRoots.length===2,'only the two sample repositories');
    state.repoGroups=[{id:crypto.randomUUID(),ids:roots.map(r=>r.id),name:'Sample',testCommand:'node verify.cjs'}];
    newAgentChat('codex',roots[0]);await until(()=>box(),'composer');
    main=cur();setMode(main,4);render();await save();await hostStore.flush();
    await remoteUI.publish(true);await remoteUI.refresh();
    await mark({diag:true,ready:main.uid});
    await barrier('Ready');
    if(send){
     await say(prompt);
     await until(()=>testDecisions.has(main.team)||['failed','interrupted','done'].includes(main.team?.phase),'plan',125000);
     const team=main.team,approval=testDecisions.get(team)?.approval;
     await mark({stage:'plan',providers:team.slots,isolated:team.isolated,lanes:team.batches?.length});
     ensure(first()&&team.isolated&&team.slots?.length===5&&approval?.command==='node verify.cjs'&&approval.repos.length===2,'test scope and local first message');
     await remoteUI.publish(true);
     await barrier('Seen');
     ensure(first(),'local prompt before approval');
     click('team:allowTest')
    }
   }else{
    const [peer]=Object.keys((await remoteUI.api('status')).peers);
    await remoteUI.refresh();
    const room=remoteUI.rooms().find(r=>r.peer===peer&&r.session&&!r.parent&&r.provider==='codex');
    ensure(room,'shared session');await remoteUI.view(room);
    await until(()=>$('#peerLog')&&!remoteUI.current()?.offline,'open on viewer');
    await mark({diag:true,opened:room.id});
    if(send){
     await until(first,'shared first message',160000);
     await mark({stage:'seen'})
    }
   }
   if(send){
    let last,observed=false;
    await until(async()=>{
     const room=owner?main.team:remoteUI.current(),step=owner?room.phase:room.crewPhase;
     const lines=$$(log+' .crewLine'),labels=$$(log+' .crewList > .row > details > summary > .end');
     const done=labels.filter(t=>t.textContent==='완료').length;
     if(step==='failed'||step==='interrupted')throw Error('team stopped '+show());
     if(lines.length!==1||labels.length!==5)return false;
     ensure(first(),'original message while working');
     if(step==='working'&&done<5)observed=true;
     if(last!==step+'/'+done){
      last=step+'/'+done;
      await mark({stage:owner?'local':'viewer',phase:step||'idle',done})
     }
     const finished=owner?step==='done':!room.blocked&&!room.offline;
     return finished&&done===5&&$$(log+' article.reply .markdown').length>=2
    },'visible completion',720000);
    const replies=$$(log+' article.reply .markdown').map(el=>el.textContent.trim());
    const members=$$(log+' .crewList > .row > details > summary .providerMark').map(el=>el.title).sort();
    ensure(observed&&first()&&members.length===5&&!errors.length,'working and final conversation');
    if(owner){
     ensure(main.team.integration?.passed&&!main.team.error&&main.messages.filter(m=>m.me&&m.text===prompt).length===1,'saved question and merge');
     await save();await hostStore.flush()
    }
    // Only digests leave the WebView. No model response in the SSH output.
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([prompt,...replies])));
    await mark({diag:true,final:{session:owner?main.uid:remoteUI.current().id,crew:owner?main.team.crewId:remoteUI.current().crewId,
     digest:Array.from(new Uint8Array(bytes)).join('-'),members,replies:replies.length}});
    if(owner)await barrier('Compared')
   }
   return await emit('smoke-result','passed')
  }
  for(const id of providerOrder)agentModels[id]=[];
  main=state.sessions.find(s=>s.uid===localStorage.getItem('team-smoke'))||null;
  const firstTeam='이전에 병합 보류한 작업을 워커 2명에게 나눠 줘. 새 하위 워커는 만들지 마. 검사 후 자동 병합해.';
  if(phase==='repair-peer'||phase==='repair-observer'||phase==='repair-rejoined'){
   // The other computer has handed the plan to skiffd and disconnects
   // after the first observation. Rely on the ordinary catalog subscription.
   const two=phase==='repair-observer',size=two?2:5;
   const [peer]=Object.keys((await remoteUI.api('status')).peers);
   ensure(peer,'isolated viewer is paired');
   await remoteUI.refresh();
   const item=remoteUI.rooms().find(r=>r.peer===peer&&!r.parent&&r.session&&(two?r.status===teamPhases.approval:r.crewId));
   ensure(item,'paired team visible');
   await remoteUI.view(item);
   if(two){
    const waiting=()=>$('#peerLog article.mine')&&$('#peerTasks')?.textContent.includes(teamPhases.approval);
    try{await until(waiting,'pending question on peer')}catch(e){
     const {hosted,offline,blocked,status}=remoteUI.current()||{};
     throw Error('pending question on peer '+JSON.stringify({hosted,offline,blocked,status,
      prompt:!!$('#peerLog article.mine'),task:$('#peerTasks')?.textContent.includes(teamPhases.approval)}))
    }
    ensure($$('#peerLog article.mine').length===1&&!$('#pendingQueue .queueRow'),'prompt outside waiting queue');
    await emit('smoke-progress',{phase:'approval',done:0})
   }
   const line=()=>$('#peerLog .crewLine');
   await until(()=>line(),'original team plan',90000);
   let last;
   await until(async()=>{
    const room=remoteUI.current(),stage=room?.crewPhase,row=line();
    if(!row||room.offline||!stage)return false;
    const status=[...row.querySelectorAll('.crewList > .row > details > summary > .end')];
    ensure(status.length===size&&$$('#peerLog .crewLine').length===1,'one inline row for the team');
    const done=status.filter(el=>el.textContent==='완료').length;
    const title=row.querySelector('summary').textContent;
    ensure(row.querySelector('summary').getAttribute('aria-label').includes(title),'accessible work progress');
    const expected=crewPhaseLabel(stage)||'';
    ensure(title.includes(expected)&&(!two||title.includes('워커 '+size+'명')),'visible status '+stage+' '+done+' '+title);
    ensure($$('#peerLog article.mine').length===1,'one original prompt');
    if(two)ensure($('#peerLog article.mine .utter')?.textContent===firstTeam,'only the original request on the peer');
    if(last!==stage+'/'+done){
     if(phase==='repair-rejoined'&&stage==='interrupted'){
      // Keep the secondary Git panel open while the owner resumes. The
      // observer doesn't send the hold signal until this checkout loaded.
      const pick=gitSharedRepos(room,remoteUI.rooms()).findIndex(x=>x.name==='api'&&!x.via);
      ensure(pick>0,'live secondary checkout');
      await remoteUI.action('tool:git');
      await until(()=>$('.gitLive .gitCommit'),'initial primary history');
      await gitView.act('repo',pick);
      await until(()=>$('.gitLive .gitCommit'),'live secondary history');
      await step('paired Git panel on current checkout before resume')
     }
     await emit('smoke-progress',{phase:stage,done});
     last=stage+'/'+done
    }
    return stage==='done'||stage==='interrupted'&&phase!=='repair-rejoined'
   },'paired progress',660000);
   ensure(last==='done/'+size,'all workers finished on the peer')
   if(phase==='repair-rejoined'){
    const room=remoteUI.current(),peers=remoteUI.rooms();
    const repos=gitSharedRepos(room,peers),second=repos.findIndex(x=>x.name==='api');
    ensure(repos.length===2&&second>0&&repos[second].via?.session===room.id,'only the merged lane of this team');
    const worker=peers.find(x=>x.id===repos[second].id);
    ensure(worker.parent===room.id&&worker.crewId===room.crewId&&worker.gitMerged,'current grant');
    const ready=()=>$('.gitLive .gitCommit')&&!$('.gitLive [role="alert"]');
    await until(ready,'same repository after merge');
    ensure($('.gitLive [data-git-select="repo"]')?.value===String(second),'keep selected repository through cleanup');
    await gitView.act('repo',0);
    await until(ready,'main repository');
    await gitView.act('commit',0);await until(()=>centre.read()?.files,'main history detail');
    const prior=centre.read().commit.id;
    const load=gitView.act('repo',second);
    ensure(!centre.read(),'clear the previous repository before awaiting Git');
    await load;await until(ready,'published secondary repository');
    await gitView.act('commit',0);
    await until(()=>centre.read()?.files,'merged history detail');
    ensure(centre.read().id===worker.id&&prior!==centre.read().commit.id,'the other public history');
    await gitView.act('repo',0);await until(ready,'return to primary');
    await gitView.act('commit',0);await until(()=>centre.read()?.files,'primary reopened');
    ensure(centre.read().commit.id===prior,'same primary commit');
    await step('peer resumed, merged Git detail and return')
   }
  }
  if(phase==='repair-ui'||phase==='repair-owner'||phase==='repair-resume'){
   // Only the throwaway two-repository fixture in team-repair.cjs.
   const roots=['app','api'].map(name=>localRoots.find(r=>r.name===name));
   state.repoGroups=[{id:crypto.randomUUID(),ids:roots.map(r=>r.id),name:'Sample',testCommand:'node verify.cjs'}];
   const first=firstTeam,later='다음 요청';
   newAgentChat('codex',roots[0]);await until(()=>box(),'composer');
   main=cur();setMode(main,4);render();await say(first);
   await until(()=>testDecisions.has(main.team)&&$('[data-go="team:allowTest"]'),'test permission',90000);
   const questions=()=>[...document.querySelectorAll('#history article.mine .utter')].filter(q=>q.textContent.includes(first));
   const pending=()=>[...document.querySelectorAll('#pendingQueue .queueRow')];
   const waiting=()=>{
    ensure(questions().length===1&&questions()[0].textContent===first&&!$('#history .emptyConversation'),'one unchanged question while planning');
    ensure(!$('#pendingQueue .spin')&&!$('#pendingQueue')?.textContent.includes(first),'no pending duplicate');
    ensure($('.liveInspector')?.textContent.includes('통합 검사 승인 대기'),'specific waiting state');
    ensure(document.querySelectorAll('[data-go="team:allowTest"]').length===1,'one approval action')
   };
   waiting();render();waiting();ensure(!pending().length,'no other messages');
   await say(later);await until(()=>pending().length===1&&pending()[0].textContent.includes(later),'genuine queued action');
   waiting();click('delete:0','#pendingQueue ');await until(()=>!pending().length,'remove follow-up');waiting();
   await step('one visible question, one approval and an independent queue');
   if(phase==='repair-owner'){
    await remoteUI.publish(true);
    await remoteUI.refresh();
    await step('listening');
    await until(async()=>{await pause(250);return (await remoteUI.api('status')).machine==='Ready'},'viewer ready',60000)
   }
   click('team:allowTest');
   if(phase==='repair-owner'){
    await until(()=>main.team?.phase==='working'&&main.team.multi?.id&&!sentPlans.has(main.team.multi),'handoff',90000);
    await step('close-requested');
    return await window.__TAURI__.window.getCurrentWindow().close()
   }
   await until(()=>['done','interrupted','failed'].includes(main.team?.phase),'repair and merge',180000);
   if(phase==='repair-resume'){
    const team=main.team,id=team.multi?.id,prior=team.error,completed=resumeWorkers(main).map(t=>t.run?.id);
    ensure(id&&team.phase==='interrupted'&&team.integration?.skipped,'initial hold');
    await until(()=>$('[data-go="team:resume"]')&&!teamBusy(main)&&!running(main),'resume available');
    click('team:resume');
    await until(()=>team.multi?.resumeId||team.error&&team.error!==prior,'resume acknowledged',40000);
    ensure(team.multi?.id===id&&team.multi.resumeId,'same host journal');
    await until(()=>['done','interrupted','failed'].includes(team.phase),'recheck and merge',180000);
    ensure(resumeWorkers(main).every((t,i)=>t.run?.id===completed[i]),'no worker ran twice');
    await step('resumed the held team on the original daemon journal')
   }
   const checks=main.messages.filter(m=>m.testResult);
   ensure(main.team.phase==='done'&&!main.team.error&&main.team.integration?.passed,'merged after recheck');
   ensure(checks.length===(phase==='repair-resume'?2:1)&&checks.at(-1).testResult.code===0,'one result per attempt');
   ensure(questions().length===1&&questions()[0].textContent===first&&main.messages.filter(m=>m.me&&m.text===first).length===1,'one saved request');
   const peerRows=projectSessionRows({provider:main.provider},sessionHistory(main.messages),[]);
   const prompts=peerRows.filter(t=>t.prompt===first);
   ensure(prompts.length===1&&peerRows.some(t=>t.crewId===main.team.crewId),'shared request with a separate plan');
   const view=document.createElement('div');
   view.innerHTML=userBubble(prompts[0].prompt,'','','',prompts[0].run);
   ensure(view.querySelector('.utter').innerHTML===questions()[0].innerHTML,'local and shared request render alike');
   ensure(main.messages.filter(m=>m.teamSummary).length===1&&!pending().length,'one summary');
   await step('repair, successful recheck, merge and summary')
  }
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
