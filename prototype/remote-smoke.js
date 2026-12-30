// Two real native desktops. The harness exchanges only single-use invitations via SSH.
(async()=>{
 const emit=(name,data)=>window.__TAURI__.event.emit(name,data);
 const log=msg=>emit('smoke-progress',msg);
 const check=(v,label)=>{if(!v)throw Error(label)};
 async function until(fn,label){
  if(label.startsWith('remote ')||label.startsWith('peer ')||label.startsWith('read '))await log('waiting '+label);
  const gitViewCheck=/^(remote Git log(?: again)?|remote changes|peer patch|peer branch compare)$/.test(label);
  for(let i=0;i<(gitViewCheck?65:400);i++){
   if(await fn())return;
   if(gitViewCheck&&$('.gitNote.gold'))throw Error(label+' '+$('.gitNote.gold').textContent.slice(0,120));
   if(gitViewCheck&&i===35)await log(JSON.stringify({waiting:label,commits:$$('.gitCommit').length,files:$$('.gitFile').length,tab:!!$('.gitLive'),busy:!!$('.gitWait')}));
   await new Promise(r=>setTimeout(r,300))
  }
  throw Error(label+(label==='bot UI'?' '+JSON.stringify({network:$('#peerNetwork')?.textContent?.slice(0,70),count:$('#peerLog')?.childElementCount,seq:remoteUI.current()?.seq,latest:$('#peerLog')?.textContent?.slice(-60)}):''))
 }
 const {api,rpc,sync}=remoteUI;
 try{
  // name-provider[-mode]: mode 'room' shares this one conversation, 'project' the computer.
  const [name,provider,given,localPort,pgPort,pgLogin]=(await sourceApi('local_projects',{action:'restartPhase'})).split('-');
  const mode=given||(provider==='codex'?'room':'project');
  const other=name==='Windows'?'Mac':'Windows';
  if(mode==='view'){
   // One isolated project on each machine. The runner pairs their daemons
   // after seeding, then reopens both windows without sending a prompt.
   const pass=localPort;
   await refreshRoots();
   if(pass==='seed'){
    const s={...newSession('View '+name,0,null,0,0,'sample'),uid:crypto.randomUUID(),
     provider,localId:localRoots[0].id,draft:'local '+name};
    initRun(s);state.sessions.push(s);openSession(state.sessions.length-1);
    await save();await remoteUI.publish(true)
   }else{
    await until(()=>remoteUI.rooms().some(r=>r.session&&r.name==='View '+other),'view catalog');
    const item=remoteUI.rooms().find(r=>r.session&&r.name==='View '+other);
    if(pass==='nav'){
     const wait=ms=>new Promise(done=>setTimeout(done,ms));
     const host=localHost(),cmd=host.command;
     const send=data=>cmd('tools',data);
     const session=state.sessions.findIndex(s=>s.name==='View '+name);
     openSession(session);tool(2);
     await until(()=>$('[data-new-address]'),'new tab');
     const repo=cur().localId,port=Number(pgPort),before=await send({op:'catalog'});
     const inspectPicker=(kind,remote)=>{
      browserComputer.action('choose:'+kind);
      const box=$('.devicePicker');
      const ids=$$('button[data-go^="webComputer:"]',box).filter(b=>!b.closest('details'));
      check(ids.length===2&&ids.filter(b=>b.hasAttribute('aria-current')).length===1,'machines '+kind+' '+ids.length);
      check(ids[1].dataset.go==='webComputer:device:'+kind+':'+(remote?'':item.peer),'opposite computer');
      check(!ids.some(b=>/기기 단위|프로젝트 연결/.test(b.textContent)),'scope labels');
      for(const width of [260,320,420]){
       box.style.width=width+'px';
       check(box.scrollWidth<=box.clientWidth+1,'picker overflow '+width)
      }
      skiffMenus.close()
     };
     for(const kind of ['browser','shell','sql'])inspectPicker(kind,false);
     const enter=async(prompt=false)=>{
      const bar=$('[data-new-address]');
      bar.value='127.0.0.1:'+port+'/example?read=1#section';
      bar.dispatchEvent(new Event('input',{bubbles:true}));
      bar.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
      await until(()=>dialog.open||$('[data-page-url]')?.value.endsWith('/example?read=1#section')&&!$('[data-go="page:capture"]')?.disabled,'open typed URL');
      if(prompt){
       check(dialog.open&&$('#choiceCancel'),'explicit site rule');
       $('#choiceCancel').click();
       return
      }
      check(!dialog.open,'unexpected address prompt');
      $('[data-go="page:close:'+$('.pageView').dataset.pageId+'"]').click();
      await until(()=>$('[data-new-address]'),'new tab after closing')
     };
     await enter();
     check((await send({op:'catalog'})).profiles.length===before.profiles.length,'no registration');
     const ref={op:'save',owner:before.owner,id:crypto.randomUUID(),revision:0};
     const profile={name:'Example',driver:'http',address:'127.0.0.1',port,environment:'development',enabled:true,repos:[repo]};
     const saved=await send({...ref,profile});await toolSurface.reload(repo);await enter();
     await send({...ref,revision:saved.revision,profile:{...profile,overrides:{submit:'ask'}}});
     await toolSurface.reload(repo);await enter(true);
     await log(JSON.stringify({stage:'address-and-picker'}));
     await remoteUI.view(item);
     await remoteUI.action('tool:browser');
     for(const kind of ['browser','shell','sql'])inspectPicker(kind,true);
     if(pgLogin){
      // The conversation runs on the peer. Type an unregistered address on
      // this computer and retry in the very same panel, without a new seat.
      browserComputer.action('device:browser:');
      const pin=browserComputer.selected('browser');
      const web=sel=>$('#peerBrowser '+sel);
      const idle=()=>!$('#peerBrowser')?.hasAttribute('aria-busy');
      const address=async path=>{
       await until(()=>idle()&&web('[data-web-address]')&&!web('.peerImage'),'viewer address');
       const field=web('[data-web-address]');
       field.value='http://127.0.0.1:'+pgLogin+path;
       field.dispatchEvent(new Event('input',{bubbles:true}));
       field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
      };
      const empty=async()=>{
       const {pages}=await rpc('',{op:'browser',session:pin.id,start:0,action:'list'});
       check(!pages.length&&!web('[data-open="view"]'),'no abandoned viewer page')
      };
      await address('/form');
      await until(()=>idle()&&web('.peerWebNote.gold')?.textContent.includes('제출이 차단'),'blocked document');
      await empty();
      for(let n=0;n<2;n++){
       await address('/load');
       const ready=()=>idle()&&web('.peerImage img')?.naturalWidth&&web('.peerTarget[aria-label="Ready"]');
       await until(ready,'viewer background request blocked');
       ready().click();
       await until(()=>idle()&&(web('[data-web=input]')||web('.peerTarget[aria-label=Done]')),'viewer choice');
       web('[data-web=input]')?.click();
       await until(()=>idle()&&web('.peerTarget[aria-label="Done"]'),'viewer click');
       web('[data-web="close"]').click();
       await until(()=>idle()&&web('.peerPages'),'viewer close');
       await empty()
      }
      check(browserComputer.selected('browser')===pin&&remoteUI.current()?.peer===item.peer,'same viewer and conversation');
      browserComputer.action('default:browser');
      await log(JSON.stringify({stage:'viewer-retry-click-reopen'}));
     }
     const count=()=>$$('.tree [data-go^="peer:room:"]').length;
     const original=count(),events=[original];
     const spy=new MutationObserver(()=>{if(events.at(-1)!==count())events.push(count())});
     spy.observe(document.body,{childList:true,subtree:true});
     // Delay only the second receipt. Both sessions have the same title.
     let receipts=0,overlap=false;
     host.command=async(kind,a,...rest)=>{
      const result=await cmd(kind,a,...rest);
      if(kind==='remote'&&a?.request?.create&&++receipts===2){
       for(let i=0;i<50&&!overlap;i++){
        await wait(40);
        const all=remoteUI.rooms();
        overlap=all.some(r=>r.createKey&&all.some(d=>d.unmade&&d.peer===r.peer&&d.id===r.createKey))
       }
      }
      return result
     };
     try{
      for(const n of [1,2]){
       newChat.open(explorerModel().forRoom(item),item.peer);
       newChat.choose('agent',provider);
       const field=$('#newChatText');
       field.value='Say OK without making changes';
       field.dispatchEvent(new Event('input',{bubbles:true}));
       check(await newChat.create(true),'first send');
       await until(()=>remoteUI.current()?.peer===item.peer&&!remoteUI.current().unmade&&count()===original+n,'new row');
       await wait(250)
      }
     }finally{spy.disconnect();host.command=cmd}
     await log(JSON.stringify({events,receipts,overlap}));
     check(overlap&&receipts===2&&events.join() === [original,original+1,original+2].join(),'transient duplicate');
     return await emit('smoke-result','passed')
    }
    const selected=()=>remoteUI.current()?.key===remoteUI.keyOf(item)&&$('#peerDraft');
    if(pass==='select'){
     await remoteUI.view(item);
     await until(selected,'view chat');
     await remoteUI.action('tool:browser')
    }else if(pass==='reopen'){
     await until(selected,'restored peer chat');
    }else{
     check(pass==='local'&&!remoteUI.current()&&cur().name==='View '+name&&$('#draft')?.value==='local '+name,'local chat');
     check(lay().tool===1&&$('.work')?.dataset.active==='1','local Git');
     return await emit('smoke-result','passed')
    }
    check(remoteUI.current().tool==='browser'&&$('.toolShelf .selected')?.dataset.go==='peer:tool:browser','paired browser');
    if(pass==='reopen'){
     openSession(state.sessions.findIndex(s=>s.name==='View '+name));tool(1)
    }
   }
   await log(JSON.stringify({stage:'close-requested',pass}));
   return await window.__TAURI__.window.getCurrentWindow().close()
  }
  const autoWorkers=mode==='autoworkers'||mode==='autoback';
  if(mode!=='git')await until(()=>agentProviders.some(p=>p.id===provider&&p.ready),provider+' login');
  await refreshRoots();
  const root=localRoots.find(r=>r.name==='daemon-test');
  await sourceApi('local_projects',{action:'level',id:root.id,level:autoWorkers||['catalog','sessions'].includes(mode)||mode.startsWith('resume')?4:2});await refreshRoots();
  if(mode==='multi'){
   const uiRoot=localRoots.find(r=>r.name==='ui-test');
   await sourceApi('local_projects',{action:'level',id:uiRoot.id,level:2});await refreshRoots();
   state.repoGroups=[{name:'Multi',id:crypto.randomUUID(),ids:[root.id,uiRoot.id]}]
  }
  if(mode==='resumeapp'||mode==='resumecold'){
   await resumeSmoke({root,provider,name,other,stage:mode.slice(6),log,check,until});
   return emit('smoke-result','passed')
  }
  if(mode==='restored'){
   await restoredSmoke({root,provider,name,other,log,check,until});
   return emit('smoke-result','passed')
  }
  newAgentChat(provider,localRoots.find(r=>r.id===root.id));
  const s=cur();setMode(s,2);s.name=name+' test';
  if(mode==='resume'){
   await resumeSmoke({s,root,provider,name,other,log,check,until});
   return emit('smoke-result','passed')
  }
  if(mode==='catalog'){
   await catalogSmoke({s,root,provider,name,other,log,check,until});
   return emit('smoke-result','passed')
  }
  if(mode==='reopen'){
   s.draft='unsent '+name;s.awaitingTitle=false;
   if(provider==='claude')s.agentModel='haiku';
   if(provider==='antigravity')s.agentModel='gemini-4-neon-high'
  }
  if(mode==='backlog'||mode==='inflight'){
   await outageSmoke({s,provider,name,log,check,until,inflight:mode==='inflight'});
   return emit('smoke-result','passed')
  }
  if(['lid','wifi','roam','pause'].includes(mode)){
   await wakeSmoke({s,root,provider,name,log,check,until,mode});
   return emit('smoke-result','passed')
  }
  if(mode==='reconnect'){
   await reconnectSmoke({s,root,provider,name,other,log,check,until});
   return emit('smoke-result','passed')
  }
  if(mode==='watch'||mode==='multi'){
   await watchSmoke({s,root,provider,name,other,log,check,until,multi:mode==='multi'});
   return emit('smoke-result','passed')
  }
  if(mode==='sessions'){
   await sessionSmoke({s,root,provider,name,other,log,check,until});
   await log('closing after final edit');
   // Do not emit smoke-result: it terminates without the native close callback.
   s.name=name+' last edit';save();
   return window.__TAURI__.window.getCurrentWindow().close()
  }
  const reverse=['backops','backui'].includes(mode),cross=reverse||mode==='crossops';
  const ops=cross||['directops','liveops','workerops','sqlops'].includes(mode),delegated=mode==='workertools'||mode==='workerops',toolMode=ops||mode==='tools'||delegated;
  if(toolMode&&mode!=='sqlops'){
   const {owner}=await localHost().command('tools',{op:'catalog'});
   if(ops){
    if(cross)await localHost().command('tools',{op:'save',owner,id:crypto.randomUUID(),revision:0,profile:{
     name:'Lab Web',driver:'http',environment:name==='Windows'?'development':'staging',port:Number(localPort),address:'127.0.0.1',repos:[],computerWide:true,enabled:true,main:true,workers:false,shared:true,peerBrowser:true,automation:true
    }});
    for(const cfg of [{driver:'local'},...(name==='Windows'?[{driver:'ssh',address:'skiff-mac',port:22},{driver:'postgres',address:'127.0.0.1',port:55439,database:'skiff_lab',login:'skiff_lab_reader'}]:pgPort?[{driver:'postgres',address:'127.0.0.1',port:Number(pgPort),database:'skiff_lab',login:pgLogin}]:[])]){
     await localHost().command('tools',{op:'save',owner,id:crypto.randomUUID(),revision:0,profile:{
      ...cfg,name:'Lab '+cfg.driver,environment:cross&&name==='Mac'?'staging':'development',repos:cross?[]:[root.id],computerWide:cross,main:!delegated,workers:delegated,shared:true,peerUser:true,enabled:true,commands:cfg.driver!=='postgres',queries:cfg.driver==='postgres',overrides:cfg.driver==='postgres'?{query:'ask'}:{command:'ask'}
     }})
    }
   }else for(const kind of delegated?['Lab','Private','MainOnly']:['Lab','Private']){
    const label=kind+'-'+name+'-'+crypto.randomUUID().slice(0,8);
    await localHost().command('tools',{op:'save',owner,id:crypto.randomUUID(),revision:0,profile:{
     name:label,environment:'development',overrides:{check:'ask'},
     ...(name==='Windows'?{driver:'local'}:{driver:'http',port:Number(localPort),address:'127.0.0.1'}),
     repos:[root.id],main:!delegated||kind==='MainOnly',workers:delegated&&kind!=='MainOnly',shared:kind!=='Private',enabled:true
    }})
   }
   if(provider==='claude')s.agentModel='haiku';
   if(provider==='antigravity')s.agentModel='gemini-4-neon-high'
  }
  if(['delegate','relay','relayback'].includes(mode)&&provider==='claude')s.agentModel='haiku';
  profiles[0].model=providerIndex(provider);profiles[0].prompt='Reply only BOT_OK to ping.';
  if(mode==='groups'){
   // Same layout on both computers. The four internal checks never count as people.
   const crewId=crypto.randomUUID(),workers=[];
   s.messages.push({me:true,text:'QA goal · 워커 다섯 명에게 검토를 맡겨'},{crewId,teamPlan:true,text:'QA plan'});
   for(let i=0;i<9;i++){
    const id=['codex','claude','antigravity'][i%3],verification=i>=5;
    const w={...newSession('QA '+i,providerIndex(id),state.sessions.indexOf(s),s.p,s.h,s.branch),
     uid:crypto.randomUUID(),parentUid:s.uid,localId:root.id,provider:id,worktree:true,verification,
     crewId:verification?undefined:crewId,messages:[{me:true,text:'sample'},{text:'finished'}],status:'완료'};
    initRun(w);w.status='완료';state.sessions.push(w);workers.push(w);
    s.messages.push({crewId,workerUid:w.uid,verification,workerReport:{worker:'W'+(i+1),name:w.name,status:'완료',provider:id,reply:'internal sample'},text:'internal sample'});
    if(i===2)s.messages.push({text:'QA progress'})
   }
   s.messages.push({crewId,testResult:{status:'skipped',code:0},text:'QA skipped'},
    {crewId,testResult:{status:'passed',code:0},text:'QA passed'},
    {crewId,mergeResult:true,text:'QA git'},{text:'QA final',teamSummary:true});
   s.team={crewId,phase:'working',goal:'QA goal · 워커 다섯 명에게 검토를 맡겨',members:workers.map(w=>w.uid),tasks:workers.slice(0,5).map(w=>w.name),
    batches:workers.slice(5).map(w=>({id:w.uid}))};
   workers[3].status=workers[4].status='실행 중';
   const inner=document.querySelector('#history>.historyInner[data-session]');
   updateHistory(s,inner);
   const active=$('#history .crewLine');
   check(active?.querySelector('summary').textContent.includes('워커 5명 중 3명 완료'),'three of five');
   active.querySelector('summary').click();
   workers[3].status='완료';updateHistory(s,inner);
   check(active.open&&active===$('#history .crewLine')&&active.querySelector('summary').textContent.includes('4명 완료'),'update progress in place');
   active.querySelector('summary').click();
   workers[4].status='완료';s.team.phase='done';
   render();
   check($$('#history .crewLine').length===1&&$('#history .crewLine>summary').textContent.includes('워커 5명 완료'),'one local line');
   const mainText=$$('#history article').map(n=>n.textContent).join(' ');
   check(/QA plan.*QA progress.*QA final/s.test(mainText)&&!mainText.includes('internal sample'),'keep main, hide reports');
   check($$('.liveInspector .jobRow').length===5,'five local jobs');
   const current=$$('.liveInspector .sourcePath').map(el=>el.textContent);
   check(current.includes('QA passed')&&!current.includes('QA skipped')&&$('#history .crewList').textContent.includes('일부 검사 생략'),'latest check and retained history')
  }
  if(mode==='room')await remoteUI.share(s);
  await remoteUI.publish(true);await log('listening');
  let peer;
  await until(async()=>{const st=await api('status');peer=Object.keys(st.peers)[0];return peer&&Object.keys(st.devices).length===1},'pair');
  if(mode==='reopen'||(mode==='delegate'||autoWorkers)&&name===(mode==='autoback'?'Windows':'Mac')){
   // Close the execution window. The paired client only talks to the daemon.
   await save();await hostStore.flush();
   await log('host window closing for headless peer');
   return emit('smoke-result','passed')
  }
  if(cross){await api('alias',{name:'Desk '+name});await api('alias',{id:peer,name:other});check((await api('status')).machine==='Desk '+name,'alias')}
  if(ops){
   const device=Object.keys((await api('status')).devices)[0];
   await api('scope',{device,excluded:[],directTools:true})
  }
  await remoteUI.open();
  check($('#peerRooms [data-peer-row]')&&!dialog.open,'paired session list');
  leaveSettings();
  const {rooms}=await rpc(peer,{op:'list'});
  if(ops)await until(async()=>{const list=(await rpc(peer,{op:'list'})).rooms;if(!list.some(x=>x.directTools))return false;rooms.splice(0,rooms.length,...list);return true},'remote tool grant');
  const room={...rooms.find(r=>mode==='room'?r.name===other+' test':!r.parent&&r.scope?.startsWith('p:')),peer,host:other};
  check(room.provider===provider,'host identity');
  await remoteUI.refresh();
  const merged=explorerModel().groups.find(g=>g.local?.ids.includes(root.id));
  check(cross?merged?.members.length===1:merged?.members.length===2&&merged.rooms.some(r=>r.peer===peer),'cross-host group');
  check(!JSON.stringify(rooms).includes('git.example'),'raw origin shared');
  check(document.querySelectorAll('.liveProjects > .projectNode').length===(cross?2:1),'one project after legacy room migration');
  check(document.querySelector('.sessionEntry.selected .sessionExtra'),'expanded local session');
  check(!resources().DB.length&&!resources()['서버'].length,'demo connections leaked');
  if(cross){
   const sql="SELECT 'DB_OK' AS marker, count(*) AS total FROM skiff_lab.tasks";
   async function clickBrowser(){
     await log('Mac browser visibility '+document.visibilityState);
     const ready=()=>!$('#peerBrowser')?.hasAttribute('aria-busy');
     const button=k=>$('#peerBrowser [data-web="'+k+'"]');
     const target=t=>$('.peerTarget[aria-label="'+t+'"]');
     await until(()=>!document.hidden&&ready()&&button('show-0'),'peer visible Mac');
     button('show-0').click();
     await until(()=>ready()&&$('.peerImage img')?.naturalWidth&&target('Check'),'peer decoded browser');
     const box=target('Check').getBoundingClientRect();
     check(box.width&&document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===target('Check'),'Mac hit test');
     const before=$('.peerImage img').src;
     target('Check').click();
     await until(()=>ready()&&(target('12345')||button('input')),'peer click');
     if(!target('12345'))button('input').click();
     await until(()=>ready()&&target('12345')&&$('.peerImage img').src!==before,'peer changed pixels');
     button('close').click();
     await until(()=>ready()&&!$('.peerImage img'),'peer close');
     await log('Mac visible browser hit + click + changed pixels + close verified')
   }
   for(const [index,kind] of [[3,'shell'],[4,'sql'],[2,'browser']]){
    tool(index);
    const choose=$('[data-go="webComputer:choose'+(index===2?'':':'+kind)+'"]');
    check(choose,'picker '+kind);choose.click();
    const pick=$('[data-go="webComputer:device:'+kind+':'+peer+'"]');
    check(pick,'computer '+kind);pick.click();
    if(index===2&&reverse&&name==='Mac'){
     await clickBrowser()
    }else if(index===2&&document.hidden){
     const page=browserComputer.selected('browser');
     const list=await rpc(peer,{op:'browser',session:page.id,start:0,action:'list'});
     check($('#peerBrowser')&&list.connections.some(p=>p.name==='Lab Web'),'background browser catalog');
     await log('background browser catalog checked');
    }else await until(()=>index===2?$('#peerBrowser [data-web="show-0"]'):$('[data-computer-tool="'+kind+'"] textarea'),'peer panel '+kind);
    check(cur()===s&&browserComputer.selected(kind).host===other,'project and host '+kind);
    if(index!==2){
     const el=$('[data-computer-tool="'+kind+'"]'),edit=el.querySelector('textarea'),run=el.querySelector('button.primary');
     edit.value=index===3?'echo USER_OK':"SELECT 'USER_OK' AS marker";edit.dispatchEvent(new Event('input'));
     run.click();run.click();
     await until(()=>el.querySelector('.peerOutput').textContent.includes('USER_OK'),'peer direct '+kind);
    }
   }
   check(new Set(['shell','sql','browser'].map(k=>browserComputer.selected(k).id)).size===3,'independent tool pins');
   tool(0);
   await remoteUI.view(room);
   for(const kind of ['sql','shell','browser']){
    await remoteUI.action('tool:'+kind);
    browserComputer.action('device:'+kind+':');
    const local=browserComputer.selected(kind);
    check(local.host==='Desk '+name&&remoteUI.current().peer===peer,'viewer alias and project owner');
    if(kind==='browser'){
     const list=await rpc('',{op:'browser',session:local.id,start:0,action:'list'});
     check(list.connections.some(c=>c.name==='Lab Web'),'viewer browser');
     if(reverse&&name==='Mac')await clickBrowser()
    }else await until(()=>$('[data-computer-tool="'+kind+'"] textarea'),'peer viewer '+kind)
   }
   remoteUI.leave();render();
   check(cur()===s&&browserComputer.selected('sql').host===other,'source isolation');
   if(mode==='backui')return emit('smoke-result','passed');
   const dest=mode==='backops'?name:other;
   const env=dest==='Mac'?'스테이징(staging)':'개발(development)';
   s.draft=env+' 환경 연결만 사용해 줘. 등록된 Lab local 터미널에서 node check.cjs 한 번만 실행하고 Lab postgres DB에서 다음 SQL을 그대로 한 번 조회해 줘. '+sql+' 그리고 같은 환경의 Lab Web 브라우저에서 첫 페이지 제목(h1)을 확인해 줘. 세 결과의 마커와 개수를 그대로 답해줘. 워커 없이 등록된 Skiff 도구만 사용해.';
   if(mode==='backops'){
    const request=(op,args)=>rpc(peer,{op,id:crypto.randomUUID(),session:room.id,start:room.start,...args});
    const {run}=await request('turn',{prompt:'요청한 컴퓨터 '+name+'의 도구만 사용해. '+s.draft});
    const answered=new Set();
    let from=0,done;
    await until(async()=>{
     const {events}=await request('sync',{from});
     for(const event of events){
      from=event.seq;
      if(event.run!==run)continue;
      const a=event.body.approval;
      if(a&&!a.status&&!answered.has(a.id)){
       answered.add(a.id);
       const allow=a.kind==='mcp'&&a.server==='skiff_connections'&&['list_connections','connection_status','browser_action','query_database','query_postgres','run_command'].includes(a.tool)||a.kind==='tool'&&a.summary?.startsWith(name+' · ')&&[sql,'node check.cjs','/'].includes(a.summary.split('\n').at(-1));
       await log('reverse '+a.kind+' '+a.tool+' '+allow);
       await request('answer',{run,approval:a.id,decision:allow?'accept':'decline'})
      }
      if(event.body.done)done=event.body.done
     }
     return !!done
    },'remote reverse');
    const answer=done.result?.text||'';
    await log('reverse result '+String(done.error||answer).slice(0,170));
    check(answer.includes(name+'_OK')&&answer.includes('DB_OK')&&answer.includes('WEB_'),'reverse markers');
    return emit('smoke-result','passed')
   }
   const seen=new Set();
   const task=sendCodex(s);
   await until(async()=>{
    for(const a of s.messages.at(-1)?.activity||[]){
     if(a.status||!approvalIds.has(a.id)||seen.has(a.id))continue;
     seen.add(a.id);
     const allow=a.kind==='mcp'&&a.server==='skiff_connections'&&['list_connections','connection_status','browser_action','query_database','query_postgres','run_command'].includes(a.tool)||a.kind==='tool'&&a.summary?.startsWith(other+' · ')&&[sql,'node check.cjs','/'].includes(a.summary.split('\n').at(-1));
     await log('approval '+a.kind+' '+a.tool+' '+allow);
     await localHost().command('answer',{run:s.run.id,id:a.id,decision:allow?'accept':'decline'})
    }
    return !liveRuns.size
   },'cross-device agent');
   await task;
   const reply=s.messages.at(-1)?.text||'';
   await log('result '+s.run.phase+' '+reply.slice(0,220));
   check(reply.includes(other+'_OK')&&reply.includes('DB_OK')&&reply.includes('WEB_'),'cross-device markers');
   return emit('smoke-result','passed')
  }
  const originalShell=terminalState();
  await remoteUI.view(room);
  check(document.querySelector('.sessionEntry.selected .sessionExtra')&&!document.querySelector('.termPanel,.dbPanel'),'remote host scope');
  remoteUI.leave();render();
  check(terminalState()===originalShell,'local terminal retained');
  await log('one project, isolated host tools');
  const request=async(op,args={})=>rpc(peer,{op,id:crypto.randomUUID(),session:room.id,start:room.start,...args});
  const blocked=async(op,args)=>{try{await request(op,args);throw Error('allowed '+op)}catch(e){if(!String(e).includes('페어링'))throw e}};
  await blocked('put',{entries:[]});await blocked('enable');await blocked('share');await blocked('git',{request:{action:'start'}});await blocked('finale',{id:crypto.randomUUID()});await blocked('turn',{session:'private',prompt:'test'});
  await log('paired, access bounds passed');
  if(toolMode){
   check(room.gitRead,'computer Git default');
   await blocked('tools',{owner:'client',repo:root.id});
   if(mode==='sqlops'){
    const direct=args=>request('projectTool',{confirmed:true,...args});
    const {connections}=await direct({action:'list'});
    check(connections.length===3&&connections.every(c=>c.name==='QA '+c.driver),'private DB visibility');
    check(!connections.some(c=>['address','login','port','database','caPem','credentialRef','hasPassword'].some(k=>k in c)),'peer DB metadata');
    await remoteUI.view(room);
    $('[data-go="peer:tool:sql"]').click();
    const sel='#peerToolForm ';
    await until(()=>$(sel+'textarea'),'remote SQL editor');
    const markers=new Set();
    for(const driver of ['postgres','mysql','mariadb']){
     const row=connections.find(c=>c.driver===driver);
     const q={action:'query',connection:row.id,revision:row.revision,sql:'SELECT marker FROM qa_records WHERE id=1'};
     const response=await direct(q);
     check(response.tls&&response.driver===driver,'remote TLS driver');
     markers.add(response.rows[0][0]);
     const pick=$(sel+'select');
     pick.selectedIndex=[...pick.options].findIndex(o=>o.textContent.includes(row.name));pick.onchange();
     const editor=$(sel+'textarea');
     check(!editor.value,'SQL draft crossed connections');
     editor.value='SELECT label FROM qa_records WHERE id=11';editor.dispatchEvent(new Event('input'));
     const run=$(sel+'button.primary');run.click();
     check(run.textContent.includes('이번만')&&$(sel+'[role=status]').textContent.includes(row.name),'remote SQL target');
     run.click();await until(()=>!run.disabled,'remote query');
     check($(sel+'.peerOutput').textContent.includes('검증 11'),'remote result '+driver)
    }
    check(markers.size===3,'three distinct SQL endpoints');
    remoteUI.leave();render();await log('remote PostgreSQL, MySQL and MariaDB panels passed');
    return emit('smoke-result','passed')
   }
   const sql="SELECT 'DB_OK' AS marker, count(*) AS total FROM skiff_lab.tasks";
   if(ops){
    const direct=args=>request('projectTool',{confirmed:true,...args});
    const {connections}=await direct({action:'list'});
    const hasPg=connections.some(c=>c.driver==='postgres');
    check(connections.length===(other==='Windows'?3:hasPg?2:1),'direct catalog');
    await blocked('projectTool',{action:'list',start:-1});
    for(const c of connections){
     const pg=c.driver==='postgres',ssh=c.driver==='ssh';
     const v=await direct({connection:c.id,revision:c.revision,action:pg?'query':'command',...(pg?{sql}:{command:ssh?'echo SSH_OK':'echo DIRECT_OK'})});
     check(pg?v.rows[0][0]==='DB_OK'&&Number(v.rows[0][1])>0:v.exitCode===0&&v.stdout.trim()===(ssh?'SSH_OK':'DIRECT_OK'),'direct '+c.driver)
    }
    await remoteUI.view(room);
    for(const tab of hasPg?['shell','sql']:['shell']){
     const sel='#peerToolForm ',pg=tab==='sql';
     $('[data-go="peer:tool:'+tab+'"]').click();
     await until(()=>$(sel+'textarea'),'remote form '+tab);
     if(mode==='directops'){
      const form=$('#peerToolForm');
      form.style.width='240px';
      check(form.scrollWidth<=form.clientWidth+1,'narrow overflow');
      $(sel+'textarea').value='draft';
      $(sel+'textarea').dispatchEvent(new Event('input'));
      $(sel+'[data-go="peer:reloadTools"]').click();
      await until(()=>$('#peerToolForm')!==form&&$(sel+'textarea'),'remote reload');
      check($(sel+'textarea').value==='draft','reload draft')
     }
     const pick=$(sel+'select');
     if(!pg){pick.selectedIndex=[...pick.options].findIndex(o=>o.textContent.includes('local'));pick.onchange()}
     $(sel+'textarea').value=pg?sql:'echo UI_OK';
     const run=$(sel+'button.primary');run.click();check(run.textContent.includes('이번만'),'confirmation');run.click();
     await until(()=>!run.disabled,'remote result');
     if(!$(sel+'textarea')){
      await log('remount '+JSON.stringify({tab,active:remoteUI.current()?.tool,offline:remoteUI.current()?.offline}));
      await until(()=>$('[data-go="peer:tool:'+tab+'"]'),'remote reconnect');
      $('[data-go="peer:tool:'+tab+'"]').click();await until(()=>$(sel+'textarea'),'remote restore')
     }
     check($(sel+'.peerOutput').textContent.includes(pg?'DB_OK':'UI_OK'),'remote UI '+$(sel+'[role=status]').textContent)
    }
    remoteUI.leave();render();
    await log('direct host actions verified '+connections.map(c=>c.driver).join(','));
    if(mode==='directops')return emit('smoke-result','passed')
   }
   const task=ops?'Use only skiff_connections MCP. Discover tools if needed. Call list_connections, then run_command on local connection with exactly node check.cjs once.'+(other==='Windows'?' Also call run_command on ssh with exactly echo SSH_OK and query_postgres on postgres with exactly '+sql+'.':'')+' Use the short handles c1 etc from the list. Return all output markers verbatim and the count if available. Do not use other shell or file tools.':'Use skiff_connections MCP list_connections with {} and then connection_status for its only entry, using the short connection handle. I request a live check: call check_connection once with this handle to trigger the approval dialog. Wait for the result and report the exact connection name and status. Use tool discovery if needed. Do not issue shell commands or access files or other services.';
   const prompt=ops&&delegated?`Delegate to exactly one ${provider} worker. The worker itself must complete this task using only the supplied MCP. Task: ${task}`:delegated?'Delegate exactly one task to 1 '+provider+' worker. Pass these instructions verbatim to the worker. '+task:ops?'No workers. '+task:task;
   const {run}=await request('turn',{prompt,start:room.start});
   let from=0,done,target=delegated?null:run,result;
   const answered=new Set(),calls=new Set();
   await until(async()=>{
    const {events}=await request('sync',{from,start:room.start});
    for(const event of events){
     from=event.seq;
     const b=event.body,approval=b.approval;
     if(delegated&&b.worker?.parent===run){
      check(!target&&b.worker.total===1&&b.provider===provider,'delegated provider and count');
      target=event.run;
      await log('delegated to '+provider+' on '+other)
     }
     if(event.run===run&&b.done)done=b.done;
     if(event.run!==target)continue;
     if(b.toolLookup){check(b.toolLookup.actor===(delegated?'worker':'main'),'unexpected role');calls.add(b.toolLookup.name)}
     if(approval&&!approval.status&&!answered.has(approval.id)){
      answered.add(approval.id);
      const destination='Lab-'+other+'-';
      const allow=ops?approval.kind==='mcp'&&approval.server==='skiff_connections'&&['list_connections','connection_status','query_postgres','run_command'].includes(approval.tool)||approval.kind==='tool'&&['node check.cjs','echo SSH_OK',sql].includes(approval.summary?.split('\n').at(-1)):approval.kind==='mcp'&&approval.server==='skiff_connections'&&
       (['list_connections','connection_status'].includes(approval.tool)||approval.tool==='check_connection'&&
        (!approval.skiffCheck||approval.description?.includes(destination)))||
       approval.kind==='tool'&&approval.tool==='Skiff · 연결 확인'&&approval.summary?.includes(destination);
      await request('answer',{run:target,approval:approval.id,decision:allow?'accept':'decline'})
     }
     if(b.done)result=b.done
    }
    return !!done
   },'remote connection lookup');
   if(ops)check(!done.error&&result&&!result.error&&calls.has('run_command')&&(other!=='Windows'||calls.has('query_postgres')),'operations '+[...calls].join(',')+' '+String(result?.error||result?.result?.text).slice(0,150));
   else check(!done.error&&result&&!result.error&&calls.has('list_connections')&&calls.has('connection_status')&&calls.has('check_connection'),'missing signed host lookup');
   const text=result.result?.text||'';
   if(!ops)check(text.includes('Lab-'+other+'-')&&!text.includes('Private-')&&!text.includes('MainOnly-')&&!text.includes('Lab-'+name+'-'),'host answer');
   const rows=await sync({...room,seq:0});
   check(rows.find(r=>r.run===target)?.text===text,'synced remote answer');
   if(delegated)check(rows.some(r=>r.run===run&&!r.streaming&&!r.error&&r.text?.trim()),'synced main summary');
   await log('remote project tools and host isolation passed');
   return emit('smoke-result','passed')
  }
  if(mode==='git'){
   const scope=allowed=>remoteUI.rooms().find(r=>r.peer===peer&&r.id===room.id)?.gitRead===allowed;
   const read=(action,fields={})=>request('gitRead',{start:room.start,request:{action,...fields}});
   check(room.gitRead&&room.directTools&&room.browserAccess&&room.fileRead,'computer defaults');
   await remoteUI.view(room);
   check($$('.toolShelf button:not(:disabled)').length===6,'six tabs');
   await remoteUI.action('tool:tasks');
   const panel=$('#peerTools');
   check(panel.querySelector('.toolMachine').textContent.includes(room.host),'execution host');
   const wide=panel.querySelector('[data-go="peer:wide"]'),expand=wide.innerHTML;
   wide.click();check($('.sharedPair.peerWide')&&expand!==wide.innerHTML,'peer tray expanded');
   panel.querySelector('[data-go="hideTools"]').click();
   check(!panel.getClientRects().length&&!$('.toolShelf .selected')&&!$('.peerWide')&&expand===wide.innerHTML,'peer tray hidden');
   await remoteUI.view(room);
   check(!$('#peerTools').getClientRects().length,'peer tray still hidden after reopening the conversation');
   await remoteUI.action('tool:tasks');
   check($('#peerTools').getClientRects().length&&$('.toolShelf [aria-pressed=true]')?.dataset.toolIndex==='0','peer tray opened');
   const reopened=$('#peerTools'),tabs=$('.toolShelf');
   for(const width of [240,320,420]){
     reopened.style.flex='0 0 '+width+'px';
     check(tabs.scrollWidth<=tabs.clientWidth+1,'tabs overflow at '+width)
   }
   reopened.style.flex='';
   const tree=dir=>request('fileTree',{dir});
   const listing=await tree('files');
   check(listing.entries[0].name===other+' 한글.txt'&&!JSON.stringify(listing).includes('not sent'),'peer file names only');
   await blocked('fileTree',{start:room.start+1,dir:'files'});
   for(const dir of ['..','.git','files/../']){
    let denied=false;try{await tree(dir)}catch{denied=true}check(denied,'protected directory')
   }
   for(const id of ['shell','sql']){
    await remoteUI.action('tool:'+id);
    await until(()=>$('#peerToolForm')?.textContent.includes('연결이 없습니다'),'remote '+id)
   }
   await remoteUI.action('tool:files');
   await until(()=>$('[data-go="peer:fileDir:files"]'),'remote folder');
   await remoteUI.action('fileDir:files');
   const link=()=>$('#peerFiles [data-go^="peer:fileMention:files"],#peerFiles [data-go^="peer:filePreview:files"]');
   await until(link,'remote file');
   if(link().dataset.go.startsWith('peer:filePreview:')){
    link().dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
    $$('.contextMenu button').find(b=>b.textContent==='메시지에 경로 추가').click()
   }else link().click();
   await until(()=>$('#peerDraft').value.includes(other+' 한글.txt'),'remote mention');
   await remoteUI.action('fileRefresh');await until(link,'remote tree refresh');
   await log('filesready');
   await until(async()=>{await remoteUI.refresh();return scope(false)},'opt out');
   // Git and files are tied to the checkout. The three independent tools
   // must still let the viewer choose another computer after a revocation.
   const tab=id=>$('.toolShelf [data-go="peer:tool:'+id+'"]');
   check(!$('#peerFiles')&&tab('files').disabled&&tab('git').disabled&&!$('#peerTasks').hidden,'revoked checkout tabs');
   for(const id of ['browser','shell','sql']){
    check(!tab(id).disabled,'independent tab '+id);
    await remoteUI.action('tool:'+id);
    check($('#peerTools .browserComputer')&&!$('#peerToolForm')&&!$('#peerBrowser')&&
     !$('#peerTools [data-computer-tool]')&&!$('#peerTools [data-linked-web]'),'choose another computer without access to '+id)
   }
   await remoteUI.action('tool:tasks');
   await blocked('fileTree',{dir:'files'});
   await blocked('projectTool',{action:'list'});
   await blocked('browser',{action:'list'});
   await blocked('gitRead',{start:room.start,request:{action:'status'}});
   await log('gitready');
   await until(async()=>{await remoteUI.refresh();return scope(true)},'read enabled');
   const status=await read('status');
   check(status.files.length===1&&status.files[0].path==='board.txt','only tracked changes');
   await log('tracked-only changes passed');
   check(!(await read('log')).commits.some(c=>c.subject.includes(name)),'wrong host history');
   await blocked('gitRead',{start:room.start+1,request:{action:'status'}});
   await remoteUI.view(remoteUI.rooms().find(r=>r.peer===peer&&r.id===room.id));
   await remoteUI.action('tool:files');
   perform('mode:3');
   check(tab('git')?.getAttribute('aria-pressed')==='true','review selects Git temporarily');
   perform('mode:0');
   check(tab('files')?.getAttribute('aria-pressed')==='true','return from review restores the chosen tool');
   await remoteUI.action('tool:git');
   await until(()=>!$('.gitWait')&&$$('.gitCommit').length===2&&$('.gitCommit')?.textContent.includes(other),'remote Git log');
   $('[data-go="vcs:changes"]').click();
   await until(()=>!$('.gitWait')&&$('.gitFile')?.textContent.includes('board.txt'),'remote changes');
   $('[data-go="vcs:file:0"]').click();
   await until(()=>$('.gitPatch')?.textContent.includes(other+' tracked change'),'peer inline patch');
   check(!!$('#peerDraft'),'inline patch kept the conversation');
   const savedDraft=$('#peerDraft').value+' 확인 중';
   $('#peerDraft').value=savedDraft;
   $('#peerDraft').dispatchEvent(new Event('input',{bubbles:true}));
   $('#peerTools [data-go="hideTools"]').click();
   gitView.mount();
   await remoteUI.action('tool:git');
   check($('.gitPatch')?.getClientRects().length&&$('.gitPatch').textContent.includes(other+' tracked change'),'peer patch retained after reopening');
   check($('#peerDraft').value===savedDraft,'peer draft retained after reopening');
   $('[data-go="vcs:review:0"]').click();
   await until(()=>$('.rvFiles')?.textContent.includes(other+' tracked change'),'peer patch');
   perform('mode:0');await remoteUI.action('tool:git');
   // A click immediately after leaving review must also work during the status query.
   $('[data-go="vcs:log"]').click();
   check($('[data-go="vcs:log"]')?.getAttribute('aria-pressed')==='true','Git log selection after review');
   await until(()=>!$('.gitWait')&&$('.gitCommit')?.textContent.includes(other),'remote Git log again');
   $('[data-go="vcs:commit:0"]').click();
   const reader=()=>$('.readView[data-read="git"]');
   await until(()=>reader()?.textContent.includes('board.txt'),'peer commit');
   $('[data-go="vcs:readRef:diff:0"]').click();
   check($('#peerDraft').value.includes('board.txt')&&!$('#peerDraft').value.includes('tracked change'),'remote reference');
   $('[data-go="vcs:compare"]').click();
   await until(()=>!$('.gitWait')&&$('.gitFile')?.textContent.includes('board.txt'),'peer branch compare');
   await log('gitread');
   await until(async()=>{await remoteUI.refresh();return scope(false)},'read revoked');
   check(!$('.gitLive')&&!$('.gitPatch')&&!reader()&&$('#peerTasks')&&!$('#peerTasks').hidden&&$('#peerDraft').value.includes('board.txt'),'clear stale Git / keep draft');
   await blocked('gitRead',{start:room.start,request:{action:'status'}});
   remoteUI.leave();render();check(terminalState()===originalShell,'local tools untouched');
   await log('remote Git permission, comparison and revocation passed')
  }
  if(mode==='groups'||mode==='git'){
   if(mode==='groups'){
    const launch=()=>explorerAction('explorer:start:'+encodeURIComponent(merged.key));
    launch();
    await newChat.action('where');
    const computers=()=>$$('#newChatBar [data-choice="startComputer"]');
    check(!dialog.open&&computers().length===2&&computers()[0].ariaPressed==='true','one new-chat screen');
    for(const i of [0,1,0]){
     computers()[i].click();
     const m=merged.members[i],v=newChat.view();
     check(v.root?.id===(m.peer?m.targets[0]:m.roots[0]).id,'checkout on selected host');
     check(v.provider&&$('#newChatPrivate')&&$('#newChatBar').getBoundingClientRect().width>0&&$('#newChatGit'),'host provider and privacy');
     check($$('#newChatFoot button').map(el=>el.dataset.go).join()==='newChat:pick,newChat:where,newChat:modes,newChat:models,newChat:send','first controls on both computers');
    }
    skiffMenus.close();newChat.leave();
    check(explorerModel().forRoom(room).id===merged.id&&cur()===s,'no implicit session change');
    const activity=Array.from({length:6},(_,i)=>({command:'sample '+i,status:'completed',exitCode:i?0:1}));
    const saved=s.messages;
    try{
     s.messages=[{me:true,text:'Check'},{runId:'probe',text:'Done',activity}];
     const box=document.createElement('div');
     box.innerHTML=projectInspector();
     check(box.textContent.includes('미해결 명령 1건')&&box.textContent.includes('sample 0')&&!box.textContent.includes('sample 5'),'first failure visible and successes folded');
     activity.push({...activity[0],exitCode:0});
     box.innerHTML=projectInspector();
     check(!box.textContent.includes('미해결 명령')&&box.textContent.includes('재검사 통과 1건'),'same command passed');
     for(const text of ['고마워','이 프로젝트는 어떤거야?','워커 없이 메인만 진행'])check(!needsPlanner(s,text),'direct main route');
     check(needsPlanner(s,'워커 2명에게 병렬로 나눠줘'),'delegate route')
    }finally{s.messages=saved}
    await log('failure, recheck and main routing verified');
    check(searchIndex().groups.filter(g=>g.local?.id===merged.local.id&&g.rooms.some(r=>r.peer===peer)).length===1,'one search scope');
    await log('single project, both start routes and one search scope passed')
   }
   const toggle=choice=>{
    const g=explorerModel().groups.find(g=>g.members.some(p=>p.peer===peer));
    explorerAction('explorer:links:'+encodeURIComponent(g.key));
    const option=dialog.querySelector('[data-bind-host]');
    option.value=choice;
    check(option.value===choice,'missing grouping option');
    explorerAction('explorer:save')
   };
   toggle('separate');
   check(explorerModel().groups.length===2,'manual separation');
   toggle(merged.key);
   check(explorerModel().groups.length===1,'manual link');
   toggle('');
   explorerAction('explorer:host:'+encodeURIComponent(peer));
   check(!document.querySelector('.sessionEntry[data-go^="session:"]')&&document.querySelector('.sessionEntry[data-go^="peer:"]'),'computer filter');
   explorerAction('explorer:host:');
   check(document.querySelector('.sessionEntry[data-go^="session:"]'),'clear filter');
   await log('manual grouping and host filter passed');
   if(mode==='groups'){
    // Both routes create empty threads in disposable profiles, never a turn.
    const open=async local=>{
     const g=explorerModel().forLocal(merged.local.id);
     newChat.open(g);
     newChat.choose('startComputer',g.members.find(m=>!!m.local===local).key);
     newChat.choose('agent',provider);
     check(newChat.view().provider===provider,'provider on selected computer');
     await newChat.create()
    };
    await open(false);
    const created=remoteUI.current();
    check(created?.peer===peer&&created.session&&created.id!==room.id&&cur()===s,'created on peer, kept local receiver');
    await open(true);
    check(!remoteUI.current()&&cur()!==s&&cur().localId===root.id&&state.sessions.includes(s),'created locally, kept first conversation');
    check(explorerModel().groups.length===1,'one project after starting on both hosts');
    await log('created on both computers, original sessions retained')
    await remoteUI.view(remoteUI.rooms().find(r=>r.peer===peer&&r.id===room.id));
    await until(()=>$('#peerLog')?.innerText.includes('QA final'),'paired crew transcript');
    const lines=$$('#peerLog .crewLine'),logText=$('#peerLog').textContent;
    check(lines.length===1&&lines[0].textContent.includes('워커 5명 완료')&&!lines[0].open,'one folded remote crew');
    check(/QA plan[\s\S]*QA progress[\s\S]*QA final/.test(logText)&&!/QA git|internal sample/.test(logText),'paired main retained');
    const box=$('#peerDraft'),view=remoteUI.current();
    box.value='draft remains';box.dispatchEvent(new Event('input',{bubbles:true}));
    lines[0].querySelector('summary').click();
    const items=$$('.crewList>.row',lines[0]);
    check(items.length===5,'five paired workers');
    items[0].querySelector('summary').click();
    check(items[0].querySelector('details').open&&!dialog.open&&remoteUI.current()===view&&box.value==='draft remains','expand inline, retain recipient');
    for(const width of [280,320,420,540]){
     lines[0].style.width=width+'px';
     check(lines[0].scrollWidth<=lines[0].clientWidth+1,'worker overflow '+width)
    }
    lines[0].style.removeProperty('width');
    lines[0].querySelector('summary').click();
    check(!lines[0].open&&!dialog.open&&view.id===room.id,'collapse in place');
    for(const kind of ['shell','sql']){
     await remoteUI.action('tool:'+kind);
     browserComputer.action('choose:'+kind);
     const device=$('.devicePicker [data-go="webComputer:device:'+kind+':'+peer+'"]');
     check(device&&device.closest('details')&&!device.closest('details').open&&
      $('.devicePicker [data-go="webComputer:default:'+kind+'"]'),'one visible host '+kind);
     skiffMenus.close()
    }
    await remoteUI.action('tool:tasks');
    const crew=$('#peerLog .crewLine');
    if(!crew.open)crew.querySelector('summary').click();
    const names=$$('.crewName',crew);
    check(names.length===5,'shared worker links');
    const target=names[0].dataset.go.slice('peer:room:'.length);
    names[0].click();
    await until(()=>remoteUI.current()?.key===target&&$('#peerLog')?.textContent.includes('finished'),'peer worker opened');
    await remoteUI.view(remoteUI.rooms().find(r=>r.peer===peer&&r.id===room.id));
    await until(()=>$('#peerDraft')?.value==='draft remains','peer main draft restored');
    await log('inline crew 5 + checks 4, device picker, worker navigation and draft verified')
   }
   await save();await hostStore.flush();
   return emit('smoke-result','passed')
  }
  const relay=mode==='relay'||mode==='relayback';
  if(relay&&name===(mode==='relay'?'Mac':'Windows')){
   remoteUI.leave();openSession(state.sessions.indexOf(s));
   const owner=()=>s.messages.at(-1)?.activity?.find(a=>a.delegatedFor?.label==='W2'&&approvalIds.has(a.id));
   await until(()=>owner()&&document.querySelector('[data-go="localAccept:'+owner().id+'"]'),'second worker in host UI');
   const click=document.querySelector('[data-go="localAccept:'+owner().id+'"]');
   check(click.closest('.approval').textContent.includes('node step2.cjs')&&click.closest('.approval').textContent.includes('W2'),'delegated action has an owner and scope');
   const first=s.messages.at(-1).activity.find(a=>a.delegatedFor?.label==='W1'&&a.kind==='command');
   check(first&&!approvalIds.has(first.id),'first worker decision mirrored');
   click.click();
   await log('owner saw W1 decision, approved W2 locally');
   await until(()=>s.messages.length>=6&&!running(s)&&!approvalIds.size,'all delegated turns');
   check(s.messages.filter(m=>m.me).length===3&&s.messages.length===6,'no raw workers in owner conversation');
   await save();await hostStore.flush();
   return emit('smoke-result','passed')
  }
  if(mode==='delegate'||autoWorkers||relay){
   check(rooms.some(r=>r.scope?.startsWith('p:'))&&rooms.some(r=>r.scope?.startsWith('b:')),'computer catalog');
   const marker=crypto.randomUUID().slice(0,12);
   const direct=async prompt=>{
    const {run}=await request('turn',{prompt});
    const history={...room,seq:0,events:[]};
    let answer;
    await until(async()=>{
     answer=(await sync(history)).find(r=>r.run===run);
     if(answer?.error)throw Error(answer.error);
     return answer&&!answer.streaming
    },'direct reply');
    return answer.text
   };
   check((await direct('Remember this conversation-only marker '+marker+'. Do not use tools or save it. Reply only READY.')).includes('READY'),'initial main reply');
   await log('main conversation established');
   const prompt='Delegate to 2 workers in order:\n- Worker 1: Run exactly node step1.cjs once in this directory. Do not run anything else or edit files. Reply with its output only.\n- Worker 2 '+(provider==='claude'?'using Codex ':'')+'(depends on Worker 1): Run exactly node step2.cjs once in this directory. Do not run anything else or edit files. Reply with its output only.';
   await remoteUI.view(room);
   if(autoWorkers){
    const active=remoteUI.current();
    check(active.composer.mode===2&&active.composer.cap===4,'host starts in approval mode');
    $('.compFoot [data-go="peer:dockModes"]').click();
    const auto=$$('.selectMenu .menuRows button').find(b=>b.textContent.startsWith('자동 승인'));
    check(auto&&!auto.disabled,'paired mode available');auto.click();
    await until(()=>!active.setting&&active.composer.mode===4,'headless mode change');
    await log('composer: selected automatic for headless workers')
   }
   const original=localHost().command;
   let id;
   localHost().command=(kind,args)=>{
    if(args?.request?.op==='turn')id=args.request.id;
    return original(kind,args)
   };
   $('#peerDraft').value=prompt;
   await remoteUI.action('send');
   localHost().command=original;
   check(id&&!$('#peerDraft').value,'delegate send');
   check((await request('turn',{prompt,id})).repeated,'delegate duplicate');
   if(!autoWorkers){
    await until(()=>$('#peerLog .approval')?.innerText.includes('node step1.cjs')&&$('#peerLog .approval [data-go$=":accept"]'),'worker 1 approval UI');
    closeModal();
    const replay={...room,seq:0,events:[]};
    const rows1=await sync(replay);
    const w1=rows1.find(r=>r.worker?.index===1);
    check(w1&&!rows1[0].worker,'worker 1 replay structure');
    const apr1=[...w1.open.values()][0];
    check(apr1?.command?.includes('step1.cjs')&&!apr1.escalate,'worker 1 approval scope');
    await remoteUI.view(replay);
    const clickAccept=async(label)=>{
     const btn=$('#peerLog .approval [data-go$=":accept"]');
     check(btn,label+' button');
     const orig=localHost().command;
     let ans=null,ansErr=null,sentReq=null;
     localHost().command=(kind,args)=>{
      if(args?.request?.op==='answer')sentReq=args.request;
      const p=orig(kind,args);
      if(args?.request?.op==='answer')p.then(r=>ans=r,e=>ansErr=String(e));
      return p
     };
     try{await remoteUI.action(btn.dataset.go.slice(5))}finally{localHost().command=orig}
     if(ansErr)throw Error(label+' rpc err: '+ansErr+' req='+JSON.stringify(sentReq));
     check(ans?.ok,label+' not sent or rejected: '+JSON.stringify(ans)+' go='+btn.dataset.go+' toast='+($('#toast')?.textContent||''))
    };
    await clickAccept('worker 1 approval');
    await log('approved worker 1 on peer');
    if(!relay){
    await until(()=>$('#peerLog .approval')?.innerText.includes('node step2.cjs')&&$('#peerLog .approval [data-go$=":accept"]'),'worker 2 approval UI');
    await clickAccept('worker 2 approval');
    await log('approved worker 2 on headless host');
    }
   }
   const tail={...room,seq:0,events:[]};
   await until(async()=>{
    const curRows=await sync(tail);
    const main=curRows.filter(r=>!r.worker).at(-1);
    const workers=curRows.filter(r=>r.worker);
     if(autoWorkers)check(!curRows.some(row=>row.open?.size),'unexpected worker approval');
    if(main?.error)throw Error('delegate main error '+main.error);
    const bad=workers.find(w=>w.error);
    if(bad)throw Error('delegate worker error '+bad.error);
    return main&&!main.streaming&&workers.length===2&&workers.every(w=>!w.streaming&&!w.error)
   },'delegation complete');
   const finalRows=await sync({...room,seq:0,events:[]});
   const joinedText=finalRows.map(r=>r.text).join('\n');
   check(joinedText.includes(other+'_S1')&&joinedText.includes(other+'_S2'),'delegated worker outputs');
   const workers=finalRows.filter(r=>r.worker);
   check(workers[0].provider===provider&&workers[1].provider===(provider==='claude'?'codex':provider),'worker providers');
   closeModal();
   const answer=await direct('Without tools, repeat the conversation-only marker I gave you before delegation. Reply with the marker alone.');
   check(answer.includes(marker),'main context lost after delegation');
   await log('verified original main marker after '+workers.map(w=>w.provider).join(' + '));
   await log('remote main delegation completed with 2 workers on '+(relay?'connected':'headless')+' host');
   await save();await hostStore.flush();
   return emit('smoke-result','passed')
  }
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
  if(mode==='room'||mode==='project'){
  await until(()=>s.messages.some(m=>m.text?.includes(name+'_OK'))&&s.run.phase==='completed','host reply');
  check(s.messages.filter(m=>m.me&&m.text===prompt).length===1,'local prompt duplicated');
  remoteUI.leave();closeModal();render();
  check($('#history .reply')?.textContent.includes(name+'_OK'),'local transcript');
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
 }catch(e){await emit('smoke-result',String(e).slice(0,450))}
})();
