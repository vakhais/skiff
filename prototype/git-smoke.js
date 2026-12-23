// Uses only a generated project in the isolated test registry.
(async()=>{
 const emit=window.__TAURI__.event.emit,pause=ms=>new Promise(r=>setTimeout(r,ms));
 const ensure=(x,label)=>{if(!x)throw Error(label)};
 const until=async(f,label,tries=250)=>{
  const start=Date.now();
  const counts=()=>({commits:$$('.gitCommit').length,files:$$('.gitFile').length,
   busy:!!$('.gitWait'),error:!!$('.gitNote.gold'),hidden:document.hidden});
  await emit('smoke-progress',{waiting:label,...counts()});
  while(Date.now()-start<tries*70){
   if(f()){await emit('smoke-progress',{ready:label,ms:Date.now()-start});return}
   await pause(70)
  }
  throw Error(label+' '+JSON.stringify(counts())+' '+($('.gitNote.gold')?.textContent||$('#notice')?.textContent||'').slice(-120))
 };
 const click=key=>{const b=$('[data-go="'+key+'"]');ensure(b,key);b.click()};
 const complete=()=>$('[data-git-slot="panel"]')&&!$('.gitWait')&&!$('.gitNote.gold');
 const bus=new BroadcastChannel('skiff-git-test');
 const shots=new Set();
 let detached=false;
 bus.onmessage=e=>{if(e.data==='detached')detached=true;else shots.add(e.data)};
 const select=(key,n)=>{
  const field=$('[data-git-select="'+key+'"]');
  field.value=String(n);field.dispatchEvent(new Event('change',{bubbles:true}))
 };
 const search=text=>{
  const field=$('[data-git-query]');field.value=text;field.dispatchEvent(new Event('input',{bubbles:true}));click('vcs:search')
 };
 try{
  await until(()=>desktop.ready,'init');
  if(desktop.child){
   await until(()=>complete()&&$('.gitCommit')&&$('.gitPatch'),'detached git');
   search('다연');await until(()=>complete()&&$$('.gitCommit').length===2,'detached filtered list');
   bus.postMessage('detached');await pause(250);click('dock');return
  }
  const phase=await sourceApi('local_projects',{action:'restartPhase'});
  const shot=async name=>{
   await pause(350);
   await emit('smoke-progress',{stage:name,width:innerWidth,height:innerHeight});
   if(phase==='shots')await until(()=>shots.has(name),'capture '+name,900)
  };
  await refreshRoots();ensure(!localRoots.length,'empty test profile');
  await localAction('localCreate');
  loadProjectManifest(projectEdit,await sourceApi('local_projects',{action:'fixtureManifest'}));
  await localAction('localSave');closeModal();await refreshRoots();
  const g=projectCatalog().find(p=>p.name==='Skiff Lab');
  const r=g.roots.find(root=>root.name==='lab.front');
  newAgentChat('codex',r);
  const s=cur();
  s.awaitingTitle=false;s.name='업무 보드 필터 개선';s.draft='완료한 업무도 검색할 수 있게 해 줘.';
  const run=crypto.randomUUID();
  s.messages=[
   {me:true,text:'업무 보드에서 내 업무만 볼 수 있도록 필터를 추가해 줘.\n기존 검색도 함께 쓸 수 있게 해 줘.',time:'11:24'},
   {text:'보드의 검색 조건과 담당자 필터를 확인했습니다. 두 조건을 함께 적용하면 다른 담당자의 업무는 검색 결과에서도 제외됩니다.',time:'11:24',log:'src/tasks.ts\nsrc/filters.ts',runId:crypto.randomUUID(),outcome:'completed',elapsedMs:8500,startedAt:Date.now()-60000},
   {me:true,text:'지금 바뀐 부분을 정리해 줘.',time:'11:27'},
   {text:'**내 업무만 보기**를 켜면 로그인한 회원의 업무만 남습니다. 선택을 해제하면 검색어는 유지한 채 전체 업무를 표시합니다.\n\n~~~ts\nconst visible = tasks.filter(task =>\n  !mineOnly || task.ownerId === memberId\n)\n~~~\n\n| 조건 | 표시되는 업무 |\n| --- | --- |\n| 전체 | 모든 담당자 |\n| 내 업무만 | 로그인한 회원 |\n| 담당자 + 검색어 | 두 조건을 모두 충족한 업무 |\n\n현재 변경은 `lab.front`에서 확인할 수 있습니다.',time:'11:28',runId:run,elapsedMs:31000,outcome:'completed',startedAt:Date.now()-38000,log:'npm run test\n6 tests passed'}
  ];
  s.run={id:run,source:'codex',providerSessionId:crypto.randomUUID(),phase:'completed',seq:1};s.status='완료';render(true);
  click('tool:5');
  await until(()=>$('[data-go="localPreview:package.json"]'),'preview action');
  click('filterFiles');const filter=$('.fileSearch');filter.value='package';filter.dispatchEvent(new Event('input'));
  ensure($('.fileLine[hidden]'),'file search');
  click('localPreview:package.json');
  await until(()=>$('.filePreview')?.textContent.includes('name'),'file preview');
  ensure($('.fileTree')&&$('.fileLine.active .fileNode')?.getAttribute('aria-current')==='true','preview beside tree');
  render();
  ensure($('.fileSearch')?.value==='package'&&$('.filePreview')?.textContent.includes('name'),'preview survives render');
  const panel=$('.fileTree').closest('.work'),flex=panel.style.flex;
  ensure($('.readView[data-read="file"] .filePreview')&&!$('.work .filePreview')&&$('.readTab.selected')?.textContent.includes('package.json'),'preview opens in the centre');
  for(const width of [240,353,620]){
   panel.style.flex='0 0 '+width+'px';
   const tree=$('.fileTree').getBoundingClientRect(),code=$('.filePreview').getBoundingClientRect();
   ensure(code.height>60&&tree.height>60&&code.right<=tree.left+1,'preview layout '+width);
   ensure($('.localFiles').scrollWidth<=$('.localFiles').clientWidth,'files overflow '+width)
  }
  panel.style.flex=flex;
  click('centre:close');
  ensure(!$('.filePreview')&&$('.fileSearch')?.value==='package','close preview only');
  ensure(s.draft==='완료한 업무도 검색할 수 있게 해 줘.','preview preserves draft');
  click('tool:1');
  await until(()=>complete()&&$$('.gitCommit').length===6&&!$('.gitPatch'),'git panel');
  ensure($('.gitLane')&&$('.gitCommit').textContent.includes('필터'),'real history');
  ensure(!$('.gitLive').textContent.includes('API 배포 파이프라인'),'no sample git');
  await shot('git-panel');
  click('vcs:commit:0');
  const reader=()=>$('.readView[data-read="git"]');
  await until(()=>complete()&&reader()?.textContent.includes('mineOnly'),'selected change');
  const draft=s.draft;
  for(const kind of ['commit','file','diff']){
   click('vcs:readRef:'+kind+(kind==='commit'?'':':0'));
   ensure(cur()===s&&$('#draft').value===s.draft&&s.draft.startsWith(draft)&&s.draft.includes('"git":"'+kind+'"')&&!s.draft.includes('mineOnly'),'git reference '+kind)
  }
  $('#draft').value=s.draft=draft;
  ensure($('.gitCommit').clientHeight&&reader().clientHeight&&$('#draft').offsetHeight&&!$('#history').checkVisibility(),'history and change visible together');
  click('vcs:readStep:1');
  await until(()=>complete()&&$('.gitCommit.selected')?.dataset.go==='vcs:commit:1','next commit');
  click('vcs:readStep:-1');
  await until(()=>complete()&&reader()?.textContent.includes('mineOnly'),'previous commit');
  click('expandTool');
  await until(()=>$('.gitPatch')?.clientWidth>300,'expanded');
  ensure($('.toolContext').textContent==='Skiff Lab'&&$('.toolMachine').textContent===remoteUI.machine()&&$('.toolMachine').offsetWidth>0,'active host and project');
  ensure(new Set($$('.gitLane').map(n=>n.getAttribute('width'))).size===1,'lane alignment');
  await shot('git-wide');
  const refs=()=>Array.from($('[data-git-select="ref"]').options);
  const feature=refs().find(o=>o.textContent==='feature/my-tasks');
  ensure(feature,'feature option');
  select('ref',feature.value);
  await until(()=>complete()&&$$('.gitCommit').length===4,'branch history');
  click('vcs:refresh');
  await until(()=>complete()&&refs().some(o=>o.selected&&o.textContent==='feature/my-tasks')&&$$('.gitCommit').length===4,'refresh keeps branch');
  select('ref',-1);
  await until(()=>complete()&&$$('.gitCommit').length===6,'all branches');
  search('다연');await until(()=>complete()&&$$('.gitCommit').length===2,'author');
  search('검색 결과');await until(()=>complete()&&$$('.gitCommit').length===1,'subject');
  search('');await until(()=>complete()&&$$('.gitCommit').length===6,'clear');
  const field=$('[data-git-query]');
  field.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
  field.value='한';field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  ensure(!$('.gitWait')&&$$('.gitCommit').length===6,'IME Enter must not search');
  field.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));field.value='';
  click('vcs:compare');
  await until(()=>complete()&&$('.gitFile')?.textContent.includes('labels.ts')&&$('.gitPatch .remove')?.offsetHeight,'branch compare');
  await shot('git-compare');
  click('vcs:swap');await until(()=>complete()&&$('.gitPatch .add'),'reverse branch compare');
  select('from',Number($('[data-git-select="to"]').value));
  await until(()=>complete()&&!$('.gitFile')&&!$('.gitPatch'),'identical branch comparison');
  click('vcs:log');await until(()=>complete()&&$$('.gitCommit').length===6,'return to log');
  select('repo',g.roots.findIndex(p=>p.name==='lab.db'));
  await until(()=>complete()&&$$('.gitCommit').length===1&&$('.gitCommit').textContent.includes('db'),'switch repository');
  select('repo',g.roots.indexOf(r));
  await until(()=>complete()&&$$('.gitCommit').length===6,'restore repo');
  click('vcs:trees');await until(()=>complete()&&$('.treesOnly .gitCommit'),'worktrees');
  click('vcs:changes');
  await until(()=>complete()&&$$('.gitFile').length===4,'dirty files');
  ensure($('.gitFile:disabled')?.textContent.includes('credentials.json'),'protected');
  ensure(!$('.gitLive').textContent.includes('NEVER_RENDER'),'protected file in panel');
  click('expandTool');
  await until(()=>!$('.gitPatch')&&$$('.gitFile').length===4,'list only again');
  click('mode:3');
  const reviewed=()=>$$('.rvFiles>article').map(a=>a.dataset.path);
  await until(()=>$('.rvFiles .rvLine.add')&&!$('.rvBar .spin'),'real review');
  ensure(reviewed().includes('src/filters.ts')&&reviewed().includes('src/filter.test.ts'),'reviewed files '+reviewed());
  ensure(!$('.reviewLive').textContent.includes('NEVER_RENDER')&&!$('.reviewSide').textContent.includes('NEVER_RENDER'),'protected file in review');
  await shot('git-review');
  if(phase==='git'){
   await until(()=>reviewed().includes('src/outside.ts')&&$('.reviewSide').textContent.includes('outside.ts'),'external file refresh',450);
   ensure(s.draft===draft,'background refresh lost draft')
  }
  click('showChat');click('tool:1');await until(()=>complete()&&$('.gitLive'),'history tab');
  click('vcs:log');await until(()=>complete()&&$$('.gitCommit').length===6,'history again');
  perform('detach');await until(()=>detached&&desktop.out,'detachment');
  await until(()=>!desktop.out&&complete()&&$$('.gitCommit').length===2,'redock');
  ensure($('#draft').value===s.draft&&cur()===s,'composer changed');
  if(phase==='git'){
   const uid='b6734c60-202b-4e30-b64b-aed070d24a00',repo=g.roots.find(x=>x.name==='lab.db');
   const t={...newSession('데이터 조회',0,state.current,s.p,s.h,'skiff/'+uid),provider:'codex',uid,parentUid:s.uid,localId:repo.id,worktree:true,draft:'워커 전용 초안',status:'완료'};
   state.sessions.push(t);s.team={phase:'done',members:[uid],goal:'데이터 조회'};
   for(const stage of ['active worker review','retired worker review']){
    click('showChat');click('tool:0');await until(()=>$('[data-go="inspect:workerGit:'+uid+'"]'),'worker action');
    click('inspect:workerGit:'+uid);
    const active=stage.startsWith('active');
    if(active){
     await until(()=>$('.rvFiles')?.textContent.includes('lab_marker'),'worker patch');
     ensure(!!$('[data-go="review:root"]'),'worker source '+stage)
    }else{
     await until(()=>complete()&&$('.gitCommit')?.textContent.includes('lab worker review'),'retired worker history');
     click('vcs:commit:0');
     await until(()=>complete()&&reader()?.textContent.includes('lab_marker'),'retired worker patch');
     ensure(lay().mode===0,'worker source '+stage)
    }
    ensure(cur()===s&&s.draft===draft&&t.draft==='워커 전용 초안','worker review stole draft');
    await until(()=>true,stage);
    if(active)await pause(650)
   }
   click('showChat');ensure(cur()===s&&$('#draft').value===draft,'return to main session');
   click('tool:1');await until(complete,'worker review return')
  }
  setMode(s,0);render();
  await until(()=>$('.gitLive')?.textContent.includes('선택 파일 모드'),'restricted');
  ensure(!$('.gitPatch')&&!$('.gitCommit')&&!reader()&&!$('.readTab'),'old results after permission change');
  await emit('smoke-result','passed')
 }catch(e){await emit('smoke-result',String(e).slice(0,360)+' '+e.stack?.slice(0,100))}
})();
