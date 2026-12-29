// The host's queue in the real app window, with the real daemon and store.
// The provider is a script (agent.rs, `<registry>.fake/`): no account, no
// network. tests/native/queue.cjs opens its gates and reads what it was asked.
(async()=>{
 if(desktop.child)return;
 const emit=window.__TAURI__.event.emit,pause=ms=>new Promise(r=>setTimeout(r,ms));
 const errors=[];let phaseShots=false;
 window.addEventListener('error',e=>errors.push(e.message+' '+e.lineno));
 window.addEventListener('unhandledrejection',e=>errors.push('promise '+e.reason));
 requestUsage=()=>{};
 const show=()=>remoteUI.current()?JSON.stringify({head:head(),rows:rows(),box:$('#peerDraft')?.value,ro:$('#peerDraft')?.readOnly,notice:$('#notice')?.textContent,net:$('#peerNetwork')?.textContent,off:remoteUI.current().offline,run:remoteUI.current().run,log:$('#peerLog')?.innerText.slice(-120)}).slice(0,480):JSON.stringify({attempt:hostQueue.recovery(cur()).map(x=>[x.state,x.act,x.auto?.used,x.next?.kind]).slice(-2),last:cur().messages.at(-1)?.attempt?.n,error:cur().messages.at(-1)?.error,queue:$('#pendingQueue')?.innerText,notice:$('#notice')?.textContent,mine:cur().messages.filter(m=>m.me).map(m=>m.text).slice(-3),run:cur().run?.phase,out:cur().queue.map(x=>x.text),list:queueOf(cur()).map(x=>[x.text,x.state,x.reason])}).slice(0,480);
 const until=async(f,label,tries=200)=>{for(let i=0;i<tries;i++){if(f())return;await pause(50)}throw Error(label+' '+show())};
 const ensure=(ok,label)=>{if(!ok)throw Error(label+' '+show())};
 const step=stage=>emit('smoke-progress',{stage});
 // tests/native/shots.cjs answers when pictures were asked for.
 const picture=async name=>{await emit('smoke-progress',{capture:name});for(let i=0;i<(phaseShots?300:4)&&window.captured!==name;i++)await pause(50)};
 // Both themes. The driver takes each at a normal and at a narrow width.
 const views=async(name,place)=>{
  const {id}=state.theme;
  for(const [theme,kind] of [[id,'dark'],[5,'light']]){state.theme.id=theme;paint();place?.();await pause(150);await picture(name+'-'+kind)}
  state.theme.id=id;paint()
 };
 const open=gate=>emit('smoke-progress',{gate});
 const click=key=>{const b=$('[data-go="'+key+'"]');ensure(b,'missing '+key);b.click()};
 const box=()=>$('.liveComposer textarea');
 const type=text=>{const el=box();el.focus();el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}))};
 // The box is empty once the message is stored.
 const say=async text=>{type(text);click('send');await until(()=>box().value==='','stored '+text)};
 const rows=()=>$$('#pendingQueue .queueRow>.cut').map(x=>x.textContent.trim());
 const head=()=>$('#pendingQueue .queueHead')?.innerText.trim()||'';
 const mine=s=>s.messages.filter(m=>m.me).map(m=>m.text);
 const replied=(s,text)=>s.messages.some(m=>!m.me&&!m.streaming&&m.text==='답변: '+text);
 const pick=async way=>{click('sendWays');await until(()=>$$('[role^="menuitem"]').length,'way menu');$$('[role^="menuitem"]').find(x=>x.innerText.includes(way)).click();await pause(60)};
 const chat=async name=>{newAgentChat('codex',localRoots.find(r=>r.name===name));await until(()=>box(),'composer');setMode(cur(),4);render();return cur()};
 // These conversations share the folder on purpose: on Auto each would work in
 // a folder of its own and neither would wait.
 const stay=async s=>{
  await until(()=>places.of(s),'place known');await places.choose(s,'current');
  await until(()=>places.of(s)?.location==='current'&&places.of(s).kind==='folder'&&places.folder(s)===s.localId,'works in the current folder')
 };
 try{
  const [phase,shots]=(await sourceApi('local_projects',{action:'restartPhase'})).split('+').reverse();phaseShots=!!shots;
  // Killed at the first request that moves over, then once more after it.
  if(phase.startsWith('cut')){
   const host=localHost(),command=host.command;let sent=0;
   host.command=(kind,args,...rest)=>{
    const reply=command(kind,args,...rest);
    if(kind!=='queue'||args.action!=='submit'||++sent<+phase.at(-1))return reply;
    // The host has it. This window never hears so.
    reply.then(()=>emit('smoke-progress',{cut:sent}));return new Promise(()=>{})
   };
   return
  }
  await until(()=>desktop.ready,'init');await workspaceReady;await refreshRoots();
  await until(()=>hostQueue.on()===(phase!=='older')&&!hostQueue.pending(),'the host keeps the queue');
  // A paired computer on this machine: its own daemon, no window.
  if(/^(peer|flow)-/.test(phase)){
   const field=()=>$('#peerDraft'),log=()=>$('#peerLog')?.innerText||'',room=()=>remoteUI.current();
   const send=async text=>{const el=field();el.focus();el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}));click('peer:send');await until(()=>field()?.value==='','stored '+text)};
   const answers=text=>log().split('답변: '+text).length-1;
   const connected=()=>room()&&!room().offline&&room().rows;
   // What a run across two computers needs to be explained afterwards: names
   // of operations, counts and times. Never what a message says, an address,
   // a path or a token.
   const born=performance.now(),diag=data=>emit('smoke-progress',{diag:{at:Math.round(performance.now()-born),...data}});
   {
    const host=localHost(),command=host.command;let last=performance.now(),slow=0,before='';
    host.command=(kind,args,...rest)=>{
     const reply=command(kind,args,...rest);
     if(kind!=='remote'||args.op!=='rpc')return reply;
     const q=args.request,from=performance.now(),what=q.op+(q.action?' '+q.action:''),id=q.op==='queue'||q.op==='create'?String(q.id).slice(0,8):undefined;
     const tell=(result,more)=>{const ms=Math.round(performance.now()-from);if(id||result!=='ok'||ms>1500&&!q.wait&&q.since==null)diag({call:what,...(id?{id}:{}),...(q.create?{create:String(q.create.id).slice(0,8)}:{}),result,ms,...more})};
     reply.then(r=>tell(r?.error?'refused':'ok',{...(r?.state?{state:r.state}:{}),...(r?.room?{made:String(r.room.id).slice(0,8)}:{})}),e=>tell(String(e).startsWith('remote_offline:')?'offline':'refused'));
     return reply
    };
    setInterval(()=>{
     const now=performance.now(),gap=now-last-200,list=remoteUI.rooms(),r=room();last=now;slow=Math.max(slow,gap);
     const state=JSON.stringify({view:document.visibilityState,focus:document.hasFocus(),away:remoteUI.targets().length?[...new Set(remoteUI.targets().map(t=>remoteUI.offline(t.peer)))].join():'none',
      targets:remoteUI.targets().length,sessions:list.filter(x=>x.peer&&x.session&&!x.unmade).length,unmade:list.filter(x=>x.unmade).length,
      open:r?(r.unmade?'temporary':'real')+(r.offline?' away':''):'none',waiting:rows().length});
     if(state!==before||gap>1000){before=state;diag({...JSON.parse(state),lateTimer:Math.round(slow)});slow=0}
    },200);
    browserDrafts.queues().then(list=>diag({stored:list?list.map(([k,v])=>[k.startsWith('new:')?'temporary':'real',v.items.length]):'unreadable'}))
   }
   const written=['하나','둘','셋'];
   if(phase==='peer-models-catalog'){
    let token;
    for(let i=0;i<200&&!token;i++){token=await sourceApi('local_projects',{action:'fixtureCatalog'});await pause(50)}
    await localHost().command('remote',{op:'join',token,name:'집 PC',device:'노트북'});await remoteUI.refresh();
    const [target]=remoteUI.targets(),preferred=target?.first?.preferred;
    ensure(preferred?.provider==='codex'&&preferred.model==='gpt-test'&&preferred.effort==='low','first message settings');
    ensure(!target.workerDefault&&!target.first.workerDefault,'only the host needs the worker default');
    for(const [provider,model,effort,max,next,after] of [
     ['codex','gpt-test','low',4,'gpt-test','xhigh'],
     ['claude','test-claude','high',3,'test-claude','max'],
     ['antigravity','gemini-4-neon-low',null,2,'gemini-4-neon-xhigh',null]
    ]){
     const hold=provider==='codex',text=provider+' 첫 메시지'+(hold?' [until:graph]':''),draft=provider+' 이어서';
     await remoteUI.start(target.peer,target.id,provider,{id:crypto.randomUUID(),text,here:()=>true,opened(){},
      first:{mode:2,plan:false,model,...(effort?{effort}:{})}});
     await until(()=>room()?.provider===provider&&room().composer?.rev&&
      (hold?room().run:answers(text)===1&&!room().run),provider+' first message',400);
     const same=(id,value)=>room().composer?.model===id&&(room().composer.effort??null)===value;
     ensure(same(model,effort),'frozen first setting '+provider);
     await step('first setting '+provider)
     const el=field();el.focus();el.value=draft;el.dispatchEvent(new Event('input',{bubbles:true}));
     click('peer:dockModel');
     await until(()=>$('.modelMenu .modelRows [aria-pressed="true"]')?.dataset.model===model,'model on execution host '+provider);
     const input=$('.modelMenu .strength input');
     ensure(!input.closest('.strength').hidden&&Number(input.max)===max,'actual steps '+provider);
     const host=localHost(),command=host.command;
     let release;
     const slow=new Promise(r=>release=r);
     host.command=(kind,args,...rest)=>{
      const result=command(kind,args,...rest);
      return kind==='remote'&&args.request?.op==='setComposer'?result.then(async v=>{await slow;return v}):result
     };
     try{
      input.value=max;input.dispatchEvent(new Event('input',{bubbles:true}));
      skiffMenus.close(true);
      ensure(field().value===draft,'draft after graph '+provider);
      // A send during a pending change must not be lost, run twice, or
      // apply to text subsequently edited by its author.
      click('peer:send');click('peer:send');
      if(!hold){el.value=draft+'!';el.dispatchEvent(new Event('input',{bubbles:true}))}
     }finally{host.command=command;release()}
     await until(()=>same(next,after)&&!room().setting,'model acknowledged '+provider);
     if(!hold){ensure(field().value===draft+'!','edited draft retained');await send(draft)}
     await until(()=>!field().value,'acknowledged send '+provider);
     await step('model on execution host '+provider);
     if(hold){
      await until(()=>rows().includes(draft)&&!head(),'queued for next turn');
      await step('frozen in queue')
      click('peer:dockModel');
      await until(()=>$('.modelMenu .strength input')?.value==='4','maximum on reopening');
      const graph=$('.modelMenu .strength input');
      graph.value=2;graph.dispatchEvent(new Event('input',{bubbles:true}));
      await until(()=>same(model,'medium')&&!room().setting,'later choice');
      skiffMenus.close(true);await open('graph')
     }
     await until(()=>answers(draft)===1&&!room().run,'next message '+provider,400);
     ensure(same(next,hold?'medium':after),'same settings on reply '+provider);
     await step('paired graph '+provider)
    }
    await save();await hostStore.flush()
   }
   if(phase==='peer-models-back'){
    const target=()=>remoteUI.rooms().find(r=>r.peer&&r.session&&r.provider==='codex'&&!r.offline);
    await until(target,'sessions on restart',400);
    await remoteUI.action('room:'+remoteUI.keyOf(target()));
    await until(()=>connected()&&answers('codex 이어서')===1,'conversation on restart');
    ensure(room().composer?.model==='gpt-test'&&room().composer?.effort==='medium','selection on restart');
    await send('다시 열기');await until(()=>answers('다시 열기')===1&&!room().run,'restart turn',400);
    await step('paired graph restart')
   }
   if(phase==='peer-join-catalog'){
    let token;
    for(let i=0;i<200&&!token;i++){token=await sourceApi('local_projects',{action:'fixtureCatalog'});await pause(50)}
    await localHost().command('remote',{op:'join',token,name:'집 PC',device:'노트북'});await remoteUI.refresh();
    const [target]=remoteUI.targets();ensure(target,'target');localStorage.setItem('queue-peer',JSON.stringify([target.peer,target.id]));
    await emit('smoke-progress',{offline:true});await until(()=>remoteUI.offline(target.peer),'offline',400);
    // What was read stays for the next start.
    await save();await hostStore.flush()
   }
   const [part,point]=phase.split(':');
   if(part==='peer-away'){
    const [peer,target]=JSON.parse(localStorage.getItem('queue-peer'));
    await emit('smoke-progress',{offline:false});await until(()=>remoteUI.targets().length&&!remoteUI.offline(peer),'connected',400);
    await emit('smoke-progress',{offline:true});await until(()=>remoteUI.offline(peer),'offline',400);
    await remoteUI.start(peer,target,'codex',{id:crypto.randomUUID(),text:written[0]+' '+point,here:()=>true,opened(){}});
    await until(()=>room()?.unmade&&field(),'opened');for(const x of written.slice(1))await send(x+' '+point);
    await until(()=>rows().length===3,'three wait here')
   }
   if(part==='peer-cut'){
    await until(()=>remoteUI.rooms().some(r=>r.unmade),'kept over a restart',400);
    let cut=false,asked=0;
    const never=new Promise(()=>{}),now=()=>{if(!cut){cut=true;emit('smoke-progress',{cut:point})}};
    // A transaction stays open for as long as something is asked of it.
    const hold=store=>{const again=()=>{store.count().onsuccess=again};again();now()};
    const host=localHost(),command=host.command,{put,delete:remove}=IDBObjectStore.prototype,{transaction}=IDBDatabase.prototype;
    host.command=(kind,args,...rest)=>{
     if(cut&&point!=='named'&&point!=='deleted')return never;
     const reply=command(kind,args,...rest);
     if(kind!=='remote'||args.request?.op!=='queue'||args.request.action!=='submit')return reply;
     const n=++asked;
     if(n===1&&point==='accepted'||n===2&&point==='followed')return reply.then(()=>{now();return never});
     if(n===1&&point==='named')reply.then(now);
     return reply
    };
    // The step that puts the rest into the conversation the host has made.
    const moves=(row,key)=>key[0].startsWith('queue/')&&!key[0].startsWith('queue/new:')&&row?.items?.length===2;
    IDBObjectStore.prototype.put=function(row,key){
     if(!moves(row,key))return put.call(this,row,key);
     this.transaction.moving=true;
     if(point==='before')return hold(this);
     put.call(this,row,key);
     if(point==='during')hold(this)
    };
    IDBObjectStore.prototype.delete=function(key){
     if(this.transaction.moving&&point==='undeleted'&&String(key[0]).startsWith('queue/new:'))return hold(this);
     return remove.call(this,key)
    };
    IDBDatabase.prototype.transaction=function(...args){
     const t=transaction.apply(this,args);
     if(args[1]==='readwrite')t.addEventListener('complete',e=>{
      if(!t.moving)return;
      if(point==='saved'){e.stopImmediatePropagation();now()}
      if(point==='deleted')now()
     });
     return t
    };
    await remoteUI.action('room:'+remoteUI.keyOf(remoteUI.rooms().find(r=>r.unmade)));
    await until(()=>rows().length===3,'its messages');
    await emit('smoke-progress',{offline:false});
    await pause(40000);throw Error('never reached '+point)
   }
   if(part==='peer-late'){
    // A list that was asked for before the conversation was made arrives
    // after it. It says nothing about the conversation that is open now.
    await until(()=>remoteUI.rooms().some(r=>r.unmade),'kept over a restart',400);
    const host=localHost(),command=host.command;let release,held=0;
    const made=new Promise(r=>release=r);
    host.command=(kind,args,...rest)=>{
     const q=kind==='remote'&&args.op==='rpc'&&args.request,reply=()=>command(kind,args,...rest);
     if(q?.op==='queue'&&q.create)return until(()=>held,'a list is on its way',400).then(reply).then(r=>{setTimeout(release,400);return r});
     if(q?.op!=='list'||q.since!=null||held)return reply();
     return reply().then(async r=>{held++;await made;diag({late:'list from before'});return r})
    };
    await remoteUI.action('room:'+remoteUI.keyOf(remoteUI.rooms().find(r=>r.unmade)));
    await until(()=>rows().length===3,'its messages');
    await emit('smoke-progress',{offline:false});
    await until(()=>!remoteUI.offline(JSON.parse(localStorage.getItem('queue-peer'))[0]),'connected',400);
    // As the regular round of the window does.
    if(!held)remoteUI.refresh();
    await until(()=>room()&&!room().unmade,'the conversation stays open',400);await made;await pause(900);
    ensure(room()&&!room().unmade,'still open');
    await until(()=>written.every(x=>answers(x+' '+point)===1),'all ran',400);
    await step('a late list closes nothing')
   }
   if(part==='peer-after'){
    // Nothing is opened for it. The queue goes on by itself.
    await until(()=>remoteUI.targets().length&&!remoteUI.offline(remoteUI.targets()[0].peer),'connected',400);
    const left=async()=>(await browserDrafts.queues())?.length;
    for(let i=0;i<400&&(await left()||remoteUI.rooms().some(r=>r.unmade));i++)await pause(50);
    ensure(!await left()&&!remoteUI.rooms().some(r=>r.unmade),'nothing is left here');
    const last=remoteUI.rooms().filter(r=>r.peer&&r.session);
    for(const r of last){
     await remoteUI.action('room:'+remoteUI.keyOf(r));await until(connected,'opened');
     if(log().includes(written[0]+' '+point))break
    }
    await until(()=>written.every(x=>answers(x+' '+point)===1),'each answered once',400)
   }
   // Its plan is used up. That computer decides, this one asks (docs/39 F9).
   if(part==='peer-limit'){
    const [peer,target]=JSON.parse(localStorage.getItem('queue-peer'));
    const row=()=>$('#peerLog .recoverRow'),at=op=>$('#peerLog .recoverRow [data-go^="peer:recover:'+op+':"]'),text=()=>row()?.querySelector('span').textContent||'';
    const menu=()=>$$('[role="menuitem"]'),plan=limit=>emit('smoke-progress',{limit}).then(()=>pause(600));
    const failed=()=>remoteUI.rooms().find(r=>r.peer===peer&&r.session)?.limits?.at(-1);
    await emit('smoke-progress',{offline:false});await until(()=>remoteUI.targets().length&&!remoteUI.offline(peer),'connected',400);
    await remoteUI.start(peer,target,'codex',{id:crypto.randomUUID(),text:'빌드 [work][limit:plan]',here:()=>true,opened(){}});
    await until(()=>at('reserve'),'limit and its reset',600);
    ensure(/^Codex · .*시.* 이후 가능$/.test(text()),'reset known '+text());
    await until(()=>failed()?.last&&!failed().open,'named in the list');
    at('reserve').click();await until(()=>at('park')&&/ 이후 재개 예정$/.test(text()),'reserved');
    await until(()=>failed()?.open,'waits in the list');
    at('park').click();await until(()=>at('reserve'),'called off');
    at('reserve').click();await until(()=>at('park'),'reserved again');
    await plan('open');await until(()=>!row()&&!room().run&&/시도 2/.test(log()),'went on by itself',900);
    ensure($$('#peerLog .mine').length===1,'one question');await until(()=>!failed(),'gone from the list');
    await step('resumed after the reset');
    await plan('full');await send('배포 [work][limit:hand]');await until(()=>at('reserve'),'limit again',600);
    at('more').click();await until(()=>menu().length===2,'other ways');menu()[1].click();await until(()=>dialog.open&&ui.modal==='handover','what goes along');
    const press=$('#dialog [data-go^="peer:recover:handoff:"]');
    ensure(document.activeElement!==press&&!dialog.innerText.includes('npm run build')&&!dialog.innerText.includes('src/a.txt'),'counts only '+dialog.innerText.slice(0,200));
    $('#handoverAgent').value='claude';$('#handoverAgent').onchange();await pause(300);
    press.click();await until(()=>!row()&&!room().run&&$$('#peerLog .reply .sender b').at(-1)?.textContent==='Claude Code','handed over',600);
    await step('handed over');
    // The next main splits its request up and is stopped. Going on, its plan
    // is used up as well.
    const over=async(to,look)=>{
     await until(()=>at('more')&&!room().run,'no plan left',600);
     at('more').click();await until(()=>menu().length,'ways');menu().at(-1).click();await until(()=>dialog.open&&ui.modal==='handover','the dialog');await look();
     $('#handoverAgent').value=to;$('#handoverAgent').onchange();await pause(300);$('#dialog [data-go^="peer:recover:handoff:"]').click()
    };
    await send('정리 [limit:next] 워커 둘에게 나눠서 맡겨 줘');
    await over('codex',()=>emit('smoke-progress',{split:['화면 정리','API 연결 [until:crew]']}));
    await until(()=>/API 연결/.test(log())&&room().run&&$('#peerControl [data-go="peer:cancel"]'),'the second worker',600);
    click('peer:cancel');await until(()=>at('again')&&!room().run,'stopped',600);
    await open('crew');at('again').click();await pause(300);
    await over('claude',async()=>{
     const crew=$$('#dialog .crewRow').map(r=>[...r.children].map(x=>x.textContent).join('|'));
     ensure(crew.length===2&&crew[0]==='W1|화면 정리|완료'&&/^W2\|API 연결.*\|중단$/.test(crew[1]),'workers '+crew);
     await views('limit-peer-workers')
    });
    await open('next.claude');await until(()=>!row()&&!room().run&&$$('#peerLog .reply .sender b').at(-1)?.textContent==='Claude Code','the main after it',600);
    await step('handed over with its workers')
   }
   // Unpaired while messages wait here, and their list could not be removed.
   if(part==='peer-unpair'){
    const [peer,target]=JSON.parse(localStorage.getItem('queue-peer'));
    await emit('smoke-progress',{offline:false});await until(()=>remoteUI.targets().length&&!remoteUI.offline(peer),'connected',400);
    await remoteUI.start(peer,target,'codex',{id:crypto.randomUUID(),text:'먼저 '+point,here:()=>true,opened(){}});
    await until(()=>answers('먼저 '+point)===1,'answered',400);
    await emit('smoke-progress',{offline:true});await until(()=>room().offline&&remoteUI.offline(peer),'offline',400);
    await send('해제 전 '+point);await until(()=>rows().length===1,'waits here');
    await remoteUI.start(peer,target,'codex',{id:crypto.randomUUID(),text:'해제 전 새 대화 '+point,here:()=>true,opened(){}});
    await until(()=>room()?.unmade&&rows().length===1,'the new one waits here');
    ensure((await browserDrafts.queues()).length===2,'two lists are stored');
    let refused=0;const remove=IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete=function(key){
     if(!String(key[0]).startsWith('queue/'))return remove.call(this,key);
     refused++;throw new DOMException('disk','UnknownError')
    };
    await localHost().command('remote',{op:'forget',id:peer});
    if(point==='kept'){await remoteUI.refresh();await until(()=>refused,'asked to remove');await until(()=>!remoteUI.rooms().some(r=>r.peer===peer),'gone from the window')}
    await emit('smoke-progress',{cut:point});await new Promise(()=>{})
   }
   if(part==='peer-again'){
    const point=phase.split(':')[1].replace('-catalog','');
    await until(async()=>(await browserDrafts.queues())!==null,'storage');
    let token;
    for(let i=0;i<200&&!token;i++){token=await sourceApi('local_projects',{action:'fixtureCatalog'});await pause(50)}
    await emit('smoke-progress',{offline:false});
    await localHost().command('remote',{op:'join',token,name:'집 PC',device:'노트북'});await remoteUI.refresh();
    await until(()=>remoteUI.targets().length&&!remoteUI.offline(remoteUI.targets()[0].peer),'connected',400);
    const [target]=remoteUI.targets();localStorage.setItem('queue-peer',JSON.stringify([target.peer,target.id]));
    for(let i=0;i<60&&(await browserDrafts.queues()).length;i++)await pause(50);
    ensure(!(await browserDrafts.queues()).length&&!remoteUI.rooms().some(r=>r.unmade),'the old lists are gone');
    // The conversation at the other computer is still there and works.
    let found;for(const r of remoteUI.rooms().filter(r=>r.peer&&r.session)){
     await remoteUI.action('room:'+remoteUI.keyOf(r));await until(connected,'opened');await pause(300);
     if(log().includes('먼저 '+point)){found=1;break}
    }
    ensure(found,'its conversation');await pause(1500);ensure(!rows().length&&!log().includes('해제 전'),'nothing old runs');
    await send('해제 후 '+point);await until(()=>answers('해제 후 '+point)===1,'the new one ran',400);await pause(500)
   }
   if(phase==='peer-catalog'){
    let token;
    for(let i=0;i<200&&!token;i++){token=await sourceApi('local_projects',{action:'fixtureCatalog'});await pause(50)}
    await localHost().command('remote',{op:'join',token,name:'집 PC',device:'노트북'});await remoteUI.refresh();
    const [target]=remoteUI.targets();ensure(target,'target');localStorage.setItem('queue-peer',JSON.stringify([target.peer,target.id]));
    const opened=[];await remoteUI.start(target.peer,target.id,'codex',{id:crypto.randomUUID(),text:'원격 첫 요청',here:()=>true,opened:()=>opened.push(1)});
    await until(()=>answers('원격 첫 요청')===1,'first answer');ensure(room().hosted&&!rows().length&&opened.length===1,'handed over');
    await step('remote first message');
    // The other computer changes its plan after the message is stored, just
    // before it arrives. Only a matching scope may refresh the revision.
    await until(()=>!room().run&&room().composer?.rev,'remote settings known');
    const plan=room().composer.plan,host=localHost(),command=host.command,sent=[];
    const changePlan=value=>remoteUI.rpc(room().peer,{op:'setComposer',session:room().id,start:room().start,
     composerRevision:room().composer.rev,field:'plan',value});
    host.command=async(kind,args,...rest)=>{
     const request=kind==='remote'&&args.op==='rpc'&&args.request;
     if(request?.op==='queue'&&request.action==='submit'){
      sent.push(request);
      if(sent.length===1)await changePlan(!plan)
     }
     return command(kind,args,...rest)
    };
    try{
     await send('원격 긴 작업 [until:p]');
     await until(()=>room().composer?.plan===!plan&&head().includes('대화 설정이 바뀌었어요'),'stale revision refused');
     await remoteUI.action('q:next');
     ensure(sent.length===1&&!room().run&&rows().length===1,'changed plan held');
     await changePlan(plan);await remoteUI.refresh();
     await until(()=>room().composer?.plan===plan,'plan restored');
     click('peer:q:next');await until(()=>room().run,'remote run');
     ensure(sent.length===2&&sent[1].id===sent[0].id&&sent[1].composerRevision===room().composer.rev,'same paired request');
     await step('paired retry: changed plan held, original run accepted once')
    }finally{host.command=command}
    for(const x of ['가','나','다'])await send(x);
    await until(()=>rows().join()==='가,나,다'&&!head(),'three acknowledged at the host');
    ensure(!head(),'no reason needed '+head());
    click('peer:q:up:2');await until(()=>rows().join()==='가,다,나','moved');
    click('peer:q:delete:0');await until(()=>rows().join()==='다,나','deleted');
    click('peer:q:edit:0');await until(()=>$('#peerEditQueue textarea'),'editor');$('#peerEditQueue textarea').value='다 고침';$('#peerEditQueue button').click();
    await until(()=>rows().join()==='다 고침,나','edited');
    await step('remote edit, move and delete');
    await emit('smoke-progress',{offline:true});await until(()=>room().offline,'offline',400);
    await send('끊긴 동안');await until(()=>head()==='1건 연결되면 전송','kept here '+head());
    ensure(rows().join()==='다 고침,나,끊긴 동안','after the others '+rows());
    await picture('offline');
    await emit('smoke-progress',{offline:false});await until(()=>connected()&&!head(),'back and handed over',400);
    ensure(rows().join()==='다 고침,나,끊긴 동안','same order '+rows());
    await open('p');await until(()=>answers('끊긴 동안')===1,'all ran');
    for(const x of ['다 고침','나'])ensure(answers(x)===1,'once '+x);
    await step('written offline, sent once');
    await send('원격 닫기 전 [until:q]');await until(()=>room().run,'before closing');await send('뷰어 없이');await until(()=>rows().join()==='뷰어 없이','at the host')
   }
   if(phase==='peer-two'){
    const [peer,target]=JSON.parse(localStorage.getItem('queue-peer'));
    await until(()=>remoteUI.targets().length,'connected');
    await emit('smoke-progress',{offline:true});await until(()=>remoteUI.offline(peer),'offline',400);
    await remoteUI.start(peer,target,'codex',{id:crypto.randomUUID(),text:'오프라인 새 대화',here:()=>true,opened(){}});
    await until(()=>room()?.unmade&&field(),'opened');await send('취소할 지시');await send('둘째 지시');await send('셋째 지시');
    const all='오프라인 새 대화,취소할 지시,둘째 지시,셋째 지시';await until(()=>rows().join()===all,'four wait here '+rows());
    // The disk is full, or the write is broken off. Nothing changes then.
    const {put}=IDBObjectStore.prototype;
    for(const fails of [()=>{throw new DOMException('full','QuotaExceededError')},function(...args){put.apply(this,args);this.transaction.abort()}]){
     IDBObjectStore.prototype.put=fails;
     for(const go of ['delete:1','down:1','up:2']){
      click('peer:q:'+go);await until(()=>head().startsWith('저장하지 못했어요')||head().includes('저장하지 못했어요'),'told '+go);await pause(80);
      ensure(rows().join()===all,'unchanged after '+go+' '+rows())
     }
     IDBObjectStore.prototype.put=put;
     click('peer:q:up:3');await until(()=>rows().at(-1)==='둘째 지시','works again');click('peer:q:down:2');await until(()=>rows().join()===all&&head()==='연결되면 전송','as before '+rows()+head())
    }
    click('peer:q:delete:1');
    await until(()=>rows().join()==='오프라인 새 대화,둘째 지시,셋째 지시'&&head()==='연결되면 전송','three wait here '+rows()+head());
    await picture('unmade');await save();await hostStore.flush()
   }
   if(phase==='peer-three'){
    // Opened again, still away. Then the computer is back.
    const [peer]=JSON.parse(localStorage.getItem('queue-peer'));
    await until(()=>remoteUI.rooms().some(r=>r.unmade),'kept over a restart',400);
    await remoteUI.action('room:'+remoteUI.keyOf(remoteUI.rooms().find(r=>r.unmade)));
    await until(()=>rows().length===3,'its messages');
    await emit('smoke-progress',{offline:false});
    await until(()=>room()&&!room().unmade&&answers('셋째 지시')===1,'made and ran',500);
    ensure(!log().includes('취소할 지시'),'a deleted message ran');
    for(const x of ['오프라인 새 대화','둘째 지시'])ensure(answers(x)===1,'once '+x);
    ensure(!remoteUI.rooms().some(r=>r.unmade)&&remoteUI.rooms().filter(r=>r.peer===peer&&r.session).length===2,'one conversation was made');
    await step('conversation written offline')
   }
   // A request over two repositories of that computer, from its first message
   // to its report (tests/native/flow.cjs). What that computer holds is
   // compared there: the window says where it is and goes on when it is told.
   if(part.startsWith('flow-')){
    // `seen` is for the check alone, it names folders.
    const told=async(flow,seen)=>{
     await emit('smoke-progress',{flow,...(seen?{seen,diag:{}}:{})});
     for(let i=0;i<1200;i++){
      const said=await sourceApi('local_projects',{action:'fixtureCatalog'});
      if(said){ensure(said==='go',flow+' was refused');return}
      await pause(50)
     }
     throw Error('no answer to '+flow)
    };
    const main=()=>remoteUI.rooms().find(r=>r.peer&&r.session&&!r.parent&&r.repo==='app'),strip=()=>$('.teamStrip [role=status], [data-live-team] .crewLine>summary')?.textContent||'';
    const enter=async()=>{
     await until(()=>main()&&!remoteUI.offline(main().peer),'connected',600);
     await remoteUI.action('room:'+remoteUI.keyOf(main()));await until(connected,'opened',400)
    };
    // As a window sends it that still shows what was there before.
    const decide=call=>remoteUI.rpc(room().peer,{op:'queue',action:'apply',session:room().id,start:room().start,call});
    const gate=async()=>(await decide({action:'status'})).applies[0];
    const refused=async(work,why)=>{let said='';try{said=(await work)?.error||'done'}catch(e){said=String(e?.message||e)}ensure(said.includes(why),'refused with '+said)};
    const button=(name,rest='')=>$('#dialog [data-apply="'+name+'"]'+rest);
    const applies=async()=>{
     if(dialog.open)closeModal();
     const entry=()=>$$('[role^="menuitem"]').find(x=>x.innerText.trim().startsWith('반영'));
     click('peer:dockPlace');await until(entry,'the entry');entry().click();await until(()=>dialog.open&&ui.modal==='applies','the dialog')
    };
    // As the user does it: search there, pick the message, attach it, look at it.
    const chip=()=>$('.refList [data-cite-chip^="open:"]'),seen=()=>ui.modal==='cite'&&dialog.open;
    const attach=async(word,line)=>{
     search();$('#query').value=word;$('#query').dispatchEvent(new Event('input',{bubbles:true}));
     const there=()=>$('#hits [data-go^="searchPeer:"]');
     await until(there,'the other computer');there().click();
     await until(()=>there()?.innerText.includes('1건')&&$('#hits input[data-hit]'),'searched there',400);
     $('#hits input[data-hit]').click();await until(()=>$('[data-go="attachHits"]'),'can be attached');click('attachHits');
     await until(()=>!dialog.open&&chip(),'attached',400);
     chip().click();await until(()=>seen()&&dialog.innerText.includes(line),'its text',400)
    };
    if(phase==='flow-first-catalog'){
     await step('joining two repositories');
     let token;
     for(let i=0;i<200&&!token;i++){token=await sourceApi('local_projects',{action:'fixtureCatalog'});await pause(50)}
     await localHost().command('remote',{op:'join',token,name:'집 PC',device:'노트북'});await remoteUI.refresh();
     await until(()=>remoteUI.targets().length===2,'both repositories');
     await step('paired first request');
     const target=remoteUI.targets().find(t=>t.name==='app');
     await remoteUI.start(target.peer,target.id,'codex',{id:crypto.randomUUID(),text:'워커 5명에게 나눠서 맡겨 줘',here:()=>true,opened(){}});
     await step('first message sent');
     await until(()=>room()&&!room().unmade&&strip()===teamPhases.approval,'waits for the owner '+strip(),600);
     ensure(!rows().length&&$$('#peerLog .mine').length===1&&remoteUI.rooms().filter(r=>r.peer&&r.session).length===1,'one message in one conversation')
    }
    if(phase==='flow-held-catalog'){
     const text='병합은 아직 하지 마. 결과만 보여 줘';
     await enter();await until(strip,'the team works');
     await send('아직 병합하지 마');await until(()=>rows().join()==='아직 병합하지 마','waits at the host '+rows());
     click('peer:q:edit:0');await until(()=>$('#peerEditQueue textarea'),'editor');$('#peerEditQueue textarea').value=text;$('#peerEditQueue button').click();
     await until(()=>rows().join()===text,'edited');
     await told('edited');
     await until(()=>log().includes('확인하지 않은 지시 1개가 있어')&&answers(text)===1&&!room().run,'held, and the instruction was answered',600);
     await applies();await until(()=>button('classify','[data-as="goal"]')&&!button('approve'),'asks about it');
     const first=await gate(),[said]=first.instructions,as=(goal,as)=>decide({action:'classify',id:first.id,request:said.id,goal,as});
     ensure(first.block==='instructions'&&said.goal===2&&said.text===text,'the edited one '+JSON.stringify(first.instructions));
     await refused(decide({action:'approve',id:first.id,key:first.key}),'확인하지 않은 지시 1개');
     await refused(as(1,'next'),'지시가 바뀌었습니다');
     button('classify','[data-as="goal"]').click();await until(()=>button('classify','[data-as="goal"]')?.getAttribute('aria-pressed')==='true','part of this work');
     const old=await gate();ensure(old.key!==first.key&&old.block==='goal'&&!button('approve'),'another result '+old.block);
     button('classify','[data-as="next"]').click();await until(()=>button('classify','[data-as="next"]')?.getAttribute('aria-pressed')==='true','the next work');
     for(let i=0;i<200&&(await gate()).block!=='approval';i++)await pause(50);
     await applies();await until(()=>button('approve'),'asks for approval');
     await refused(decide({action:'approve',id:first.id,key:old.key}),'검증한 내용이 바뀌었습니다');
     await told('asks');
     const approve=button('approve'),{id,key}=approve.dataset;ensure(key!==old.key,'a key of its own');
     // Pressed once, and it arrives twice.
     approve.click();decide({action:'approve',id,key}).catch(()=>{});
     await until(()=>!button('approve'),'approved');await pause(300)
    }
    if(phase==='flow-result-catalog'){
     const report='확인 문구 7f3a는 원본에서만 찾습니다.';
     await enter();await until(()=>log().includes(report)&&!strip(),'the report',600);
     await told('read');
     const peer=room().peer,{hits}=await remoteUI.search(peer,{text:'7f3a',limit:80}),[hit]=hits;
     ensure(hits.length===1&&hit.session===room().id,'one place '+hits.length);
     const passage=version=>remoteUI.read(room(),{op:'passage',run:hit.run,part:hit.part,version});
     ensure((await passage(hit.version)).text.includes(report),'the passage');
     const wrong='0'.repeat(hit.version.length);
     await refused(passage(wrong),'원문이 변경됐거나');
     await refused(remoteUI.cite(peer,{action:'pick',session:room().id,start:room().start,kind:'message',source:{session:hit.session,run:hit.run,part:hit.part,version:wrong}}),'권한이나 버전이');
     await attach('7f3a',report);
     closeModal();await told('attached');
     await send('이 보고를 설명해 줘');await until(()=>answers('이 보고를 설명해 줘')===1&&!room().run,'answered',600);
     ensure(!chip(),'sent along')
    }
    // One block of an answer that was written there, taken back and put back.
    if(phase==='flow-restore-catalog'){
     const reviews=()=>$$('#peerLog [data-go^="review:run:"]'),picks=()=>$$('[data-review-pick]'),ended=word=>$$('.restoreRow').filter(r=>r.innerText.trim().startsWith(word+' 완료 · 1곳')).length;
     // Whatever has the focus then: a key that is still down must not decide.
     const decide=async(word,shown)=>{
      await until(()=>dialog.open&&$('[data-go="restore:go:files"]'),'the preview '+word);
      ensure(document.activeElement?.dataset.go==='close'&&$('.restoreFile').innerText.includes(shown)&&!$('.restoreFile').innerText.includes('줄 27'),'only the chosen block '+$('.restoreFile').innerText);
      const had=ended(word);click('restore:go:files');await until(()=>ended(word)===had+1,word,400)
     };
     await enter();await until(()=>answers('줄 30')===1,'the answer',400);
     ensure(!reviews().length,'no review without reading Git');
     await refused(remoteUI.restoreCall(room(),{action:'status'}),'공유 권한을 확인하세요');
     await told('hidden');await until(()=>reviews().length===1,'can be reviewed',600);
     reviews()[0].click();await until(()=>picks().length===2,'two blocks',400);
     ensure(!$$('.rvFiles input:checked').length&&!$('[data-go="review:back"]'),'nothing is chosen at first');
     picks()[0].click();await until(()=>$('[data-go="review:back"]')&&$('.rvBar').innerText.includes('1곳 선택'),'one is chosen');
     click('review:back');await decide('복구','고친 줄 3');
     await told('taken');
     click('showChat');
     for(const text of ['정리해 줘','한 번 더 정리해 줘']){await send(text);await until(()=>answers(text)===1&&!room().run,'answered '+text,600)}
     await told('asked');
     const again=()=>$$('[data-go^="restore:again:"]').find(b=>b.innerText.trim()==='다시 적용');
     await until(again,'can be applied again');again().click();await decide('다시 적용','고친 줄 3');
     await told('again')
    }
    // Its repository leaves the share while the preview is open.
    if(phase==='flow-gone-catalog'){
     const other=()=>remoteUI.rooms().some(r=>r.peer&&r.session&&r.repo==='api');
     await enter();await until(other,'the other conversation');
     await attach('5c1d','확인 문구 5c1d');
     await told('open');
     await until(()=>!seen()&&$('#notice').textContent.startsWith('원본이나 권한이 바뀌었어요'),'the preview is closed',400);await until(()=>!other(),'the conversation is gone',400);
     await send('이 자료로 정리해 줘');await until(()=>rows().join()==='이 자료로 정리해 줘','waits');
     await told('sent');await until(()=>head().includes('권한이나 버전이 바뀌었어요'),'says why it waits',400);
     click('peer:q:delete:0');await until(()=>!rows().length,'taken back')
    }
    // Two workers in one worktree of the other repository, what is asked about
    // the hook that one of them changed, and what is in files (chain.cjs).
    if(phase.startsWith('flow-chain-')){
     // In two parts, or the search would find this script.
     const secret='zq7x'+'sealed',wire=[];
     {const host=localHost(),command=host.command;host.command=(...a)=>{const reply=command(...a);reply.then(r=>wire.push(JSON.stringify(r??null)),e=>wire.push(String(e?.message||e)));return reply}}
     const row=go=>$$('#peerFiles [data-go]').find(b=>b.dataset.go===go),shut=()=>$('#peerFiles .treeItem[aria-expanded="false"]');
     const still=()=>until(()=>$('#peerFiles .fileTree')&&!$('#peerFiles').innerText.includes('불러오는 중'),'the tree',400);
     // Read anew, with every folder open.
     const tree=async()=>{
      await until(()=>$('[data-go="peer:tool:files"]')&&!room().offline,'tools',400);
      if(!$('#peerFiles'))click('peer:tool:files');
      await still();click('peer:fileRefresh');await still();
      for(let i=0;shut();i++){ensure(i<9,'folders open '+$('#peerFiles').innerText.slice(0,300));shut().click();await still()}
      const all=$$('#peerFiles .fileNode:not([aria-expanded])'),names=all.filter(b=>b.dataset.go);
      // Git's own file in a worktree is the only other row.
      ensure(all.every(b=>b.dataset.go||b.title.startsWith('.git · 보호 경로')),'files only');
      return {place:$('#peerFiles .toolLine .dimText').textContent,files:names.map(b=>decodeURIComponent(b.dataset.go.split(':').at(-1)))}
     };
     const shown=async(file,stay)=>{
      const go='peer:filePreview:'+encodeURIComponent(file);ensure(row(go),'can be opened '+file+' of '+$$('#peerFiles .fileNode').map(b=>b.title||b.textContent));row(go).click();
      const pre=()=>$('[data-read="file"] .filePreview');await until(()=>centre.read()?.path===file&&pre()&&!pre().hasAttribute('aria-busy'),'its text',400);
      const out=pre().source??pre().textContent;if(!stay)click('centre:close');return out
     };
     const crew=async files=>{
      const out={};
      for(const name of ['W0','W1','W2']){
       const worker=()=>remoteUI.rooms().find(r=>r.peer&&r.parent&&r.worker===name);
       await until(worker,'the worker '+name,400);await remoteUI.action('room:'+remoteUI.keyOf(worker()));await until(()=>connected()&&room().worker===name,'opened',400);
       out[name]=await tree();
       if(name!=='W0'&&files.length){
        const branch=$('#peerFiles .toolLine .dimText').title;
        out[name].text={};for(const file of files)out[name].text[file]=await shown(file);
        if(phase==='flow-chain-team-catalog'){
         click('peer:tool:git');
         const label=()=>$('.gitLive .toolLine .dimText'),ready=()=>label()&&!$('.gitWait')&&!$('.gitNote.gold');
         await until(ready,'paired worker Git',400);
         if(out[name].place.startsWith('독립 작업')){
          ensure(branch&&label().title===branch,'Git and Files show the same branch');
          click('vcs:changes');
          await until(()=>ready()&&$('.gitFiles')?.textContent.includes('pre-commit'),'tracked worker change',400);
          ensure(!/note\.txt|next\.txt/.test($('.gitFiles').textContent),'new text belongs to Files, not a shared Git patch')
         }else ensure(label().textContent.startsWith('보존된 결과'),'Git shows the kept commit');
         click('peer:tool:files');await still()
        }
       }
      }
      return out
     };
     const asks=()=>$('#peerLog .approval.ask'),answer=way=>$('#peerLog [data-go^="peer:answer:"][data-go$=":'+way+'"]');
     if(phase==='flow-chain-team-catalog'){
      await told('live',await crew(['.githooks/pre-commit','note.txt','next.txt']));
      await enter();await until(()=>log().includes('작업이 바꾼 훅의 실행을 확인하세요.'),'held for the hook',600);
      await applies();const a=await gate(),said=JSON.stringify(a);
      ensure(a.block==='hooks'&&a.targets[0].hooks===1&&!a.go&&!said.includes('pre-commit')&&!a.targets[0].scope&&!a.targets[0].to,'a count only '+said);
      ensure(dialog.innerText.includes('바뀐 훅 파일 1개')&&!dialog.innerText.includes('pre-commit')&&!button('accept')&&!button('compare')&&!button('approve'),'no way to answer '+dialog.innerText.slice(0,200));
      await refused(decide({action:'accept',id:a.id,scope:'0'}),'실행 컴퓨터에서만');
      ensure(!log().includes('pre-commit'),'nor is it named in the conversation');
      // It may ask to look again. That runs nothing either.
      await decide({action:'resume',id:a.id});await pause(300);for(let i=0;i<200&&(await gate()).block!=='hooks';i++)await pause(50);
      ensure((await gate()).block==='hooks','held as before');
      await told('held');closeModal();
      await until(()=>log().includes('첫 팀이 끝났습니다.')&&!strip(),'the report',600);
      await told('kept',await crew(['.githooks/pre-commit','note.txt','next.txt']))
     }
     if(phase==='flow-chain-rights-catalog'){
      // One file is picked while that is allowed. The other one never was.
      await enter();await tree();row('cite:file:README.md').click();await until(chip,'picked',400);
      const cite=chip().dataset.citeChip.slice(5);localStorage.setItem('chain-cite',cite);localStorage.setItem('chain-kept','qx5'+'known');
      const names=(await tree()).files;ensure(names.includes('secret.txt'),'both are there '+names);
      await shown('README.md',true);
      await told('picked');await until(()=>!room().gitRead,'the grant is gone',600);wire.length=0;
      await until(()=>!$('[data-read="file"]')&&!centre.read(),'what was open is closed');
      const now=await tree();ensure(JSON.stringify(now.files)===JSON.stringify(names),'the names stay '+now.files);
      ensure(!$('#peerFiles [data-go^="cite:file:"]')&&!$('#peerFiles [data-go^="peer:filePreview:"]')&&row('cite:folder:'+encodeURIComponent('.githooks')),'files are names only');
      await refused(remoteUI.rpc(room().peer,{op:'fileText',session:room().id,start:room().start,path:'secret.txt'}),'페어링과 공유 권한');
      const pick=path=>remoteUI.cite(room().peer,{action:'pick',session:room().id,start:room().start,kind:'file',source:{path}});
      const {items}=await remoteUI.cite(room().peer,{action:'find',session:room().id,start:room().start,query:'secret'});
      ensure(items.length===1&&items[0].label==='secret.txt'&&items[0].locked,'found by its name only '+JSON.stringify(items));
      await refused(pick('secret.txt'),'파일 내용은 Git 조회 권한이 필요해요.');
      await refused(remoteUI.cite(room().peer,{action:'open',session:room().id,start:room().start,cites:[cite]}),'Git 조회 권한이 꺼졌어요.');
      ensure($('.refList .ref.gold'),'the chip says so');
      await send('참조로 정리');await until(()=>head().includes('Git 조회 권한이 꺼졌어요.')&&rows().join()==='참조로 정리','held with the reason '+head(),400);
      click('peer:q:delete:0');await until(()=>!rows().length,'taken back');while($('[data-cite-chip^="drop:"]')){$('[data-cite-chip^="drop:"]').click();await pause(50)}
      await send('비워 줘 [edit:secret.txt]');await until(asks,'asks',400);
      ensure(asks().innerText.includes('secret.txt')&&asks().innerText.includes('내용은 Git 조회 권한 필요')&&!$('#peerLog .sourceDiff')&&answer('accept'),'a name only '+asks().innerText);
      const workers=await crew([]);await enter();await until(asks,'still asks',400);
      ensure(wire.length>20,'answers were seen '+wire.length);ensure(!wire.some(x=>x.includes(secret)),'nothing of the file arrived');ensure(!document.documentElement.outerHTML.includes(secret),'nor is it on the page');
      await told('blind',workers)
     }
     if(phase==='flow-chain-again-catalog'){
      await enter();await until(()=>asks()&&$('#peerLog .sourceDiff')?.textContent.includes('-'+secret),'the change is shown',400);
      ensure(wire.some(x=>x.includes(secret)),'what would have been noticed');
      answer('decline').click();await until(()=>!room().run&&!asks(),'answered',400);
      const old=localStorage.getItem('chain-cite'),call=(action,cites)=>remoteUI.cite(room().peer,{action,session:room().id,start:room().start,cites});
      ensure((await call('check',[old])).lost.join()===old,'the old one stays out');
      await tree();ensure((await shown('secret.txt')).includes(secret),'its text');
      row('cite:file:secret.txt').click();await until(chip,'picked again',400);
      chip().click();await until(()=>seen()&&dialog.innerText.includes(secret),'and can be looked at',400);closeModal();
      await send('자료를 봐 줘');await until(()=>answers('자료를 봐 줘')===1&&!room().run,'answered',400)
     }
    }
    await step(phase.replace('-catalog',''))
   }
   ensure(!errors.length,'errors '+errors.join(' | '));
   return emit('smoke-result','passed')
  }
  // Use the actual daemon's pre-acceptance refusal, then the same action a
  // user takes. The fixture holds the first turn until explicitly interrupted.
  if(phase==='retry'){
   const a=await chat('app'),refuse=text=>refuseSubmission(cur(),()=>say(text),until,ensure);
   const retry=(hold=false)=>retrySubmission(cur(),until,ensure,hold);
   await say('선행 작업 [until:retry-source]');
   await until(()=>running(a)&&$('[data-go="sendWays"]'),'first turn running');
   const target=a.run.id,follower=await chat('app');
   const source=(await hostQueue.choices(follower)).choices.find(x=>x.session===a.uid);
   ensure(source,'source available');
   needLinks.back(follower.uid,[{...source,stage:'applied'}]);
   await refuse('반영 전 실행 금지');await retry();
   const linked=()=>hostQueue.items(follower)[0];
   await until(()=>linked()?.reason==='needs','waiting for the source');
   const link=linked().needs[0];
   ensure(link.request===source.request&&link.stage==='applied'&&link.goal===source.goal&&!mine(follower).length,'dependency and revision');
   await step('retry: original dependency held by daemon');
   openSession(state.sessions.indexOf(a));
   await until(()=>cur()===a&&$('[data-go="sendWays"]'),'back to first turn');
   for(const [label,way,text] of [['바로 반영','steer','재전송 지시'],['중단','interrupt','중단 뒤 재전송']]){
    await pick(label);
    const {out:{request}}=await refuse(text);
    ensure(request.way===way&&request.target===target,'selected action and run');
    await retry();
    if(way==='steer')await until(()=>$('.steered')?.innerText.includes('실행 중 반영됨'),'delivered to original');
    else await until(()=>replied(a,text)&&a.run.id!==target,'starts after interruption');
    await step('retry: '+way+' delivered once')
   }
   // Stopping the source did not satisfy an applied dependency.
   ensure(linked()?.needs[0].request===source.request&&!mine(follower).length,'no premature run');
   await hostQueue.act(follower,'delete',0);
   ensure(!linked(),'dependent cancelled');
   pickWay(null,'Queue');
   for(const setting of ['model','plan','cold']){
    const text='재전송 설정 '+setting,original=a.agentModel;
    if(setting!=='model')planSessions.add(a.uid);
    await refuse(text);
    if(setting==='cold')break;
    if(setting==='model')a.agentModel='different-model';else planSessions.delete(a.uid);
    await retry(true);
    if(setting==='model')a.agentModel=original;else planSessions.add(a.uid);
    await retry();await until(()=>replied(a,text),'restored '+setting);
    planSessions.delete(a.uid);await step('retry: '+setting+' restored')
   }
   localStorage.setItem('retry-smoke',a.uid);await save();await hostStore.flush()
  }
  if(phase==='retry-cold'){
   const a=state.sessions.find(s=>s.uid===localStorage.getItem('retry-smoke'));
   openSession(state.sessions.indexOf(a));
   await until(()=>cur()===a&&$('#pendingQueue [data-go="next"]'),'refusal after restart');
   ensure(a.queue[0].out.request.turn.workspace.plan,'plan stored');
   planSessions.delete(a.uid);
   await retrySubmission(a,until,ensure,true);
   planSessions.add(a.uid);
   await retrySubmission(a,until,ensure);
   await until(()=>replied(a,'재전송 설정 cold'),'plan restored after restart');
   await step('retry: restarted window kept the plan')
  }
  if(phase==='one'){
   const a=await chat('app');await stay(a);
   // Explicit edits on this disposable registration only. The setting is
   // independent of the chat, its draft and the synchronized catalog.
   {
    const project=a.localId,read=()=>localHost().command('projectMemory',{action:'get',project});
    ensure(!(await read()).note,'fresh memory slot');
    await localAction('localEdit',projectFor(a).id);
    const notes=$('[data-notes]');notes.open=true;
    const edit=(name,value)=>{
     const el=$('[data-note="0"] [data-memo="'+name+'"]');el.value=value;
     el.dispatchEvent(new Event('input',{bubbles:true}))
    };
    const save=()=>$('[data-note="0"] [data-note-save]').click();
    const status=()=>$('[data-note="0"] [role="status"]').textContent;
    await until(()=>$('[data-note="0"] [data-memo="title"]'),'owner notes');
    edit('title','기준');edit('body','날짜는 표준시로 저장');save();
    await until(()=>status()==='저장됨','owner draft saved');
    ensure(!(await read()).usable,'disabled memory');
    edit('active','1');save();await until(()=>status()==='저장됨','owner activated');
    ensure((await read()).usable,'active memory');
    edit('title','');edit('body','');save();await until(()=>status()==='삭제됨','owner cleared');
    ensure(!(await read()).note.body&&!JSON.stringify(state).includes('날짜는 표준시로 저장'),'note leak');
    leaveProjectPage();await stay(a)
   }
   // An immediate start never shows a queue, and IME Enter sends nothing.
   let shown=0;const seen=new MutationObserver(()=>{if(rows().length)shown++});seen.observe(document.body,{childList:true,subtree:true});
   type('첫 요청');
   for(const flags of [{isComposing:true},{keyCode:229}])box().dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true,...flags}));
   await pause(150);ensure(box().value==='첫 요청'&&!a.messages.length,'IME Enter sent');
   const b=$('[data-go="send"]');b.click();b.click();
   await until(()=>replied(a,'첫 요청'),'first answer');await pause(300);
   ensure(mine(a).length===1&&!shown&&!rows().length,'one message, no queue flash '+shown);seen.disconnect();
   ensure(box().value===''&&a.name==='첫 요청','draft and title');
   await step('first message runs once');

   await say('긴 작업 [until:a]');await until(()=>running(a),'long run');
   for(const x of ['둘','셋','넷'])await say(x);
   await until(()=>rows().length===3,'three waiting');
   ensure(rows().join()==='둘,셋,넷','order '+rows());
   click('up:2');await until(()=>rows().join()==='둘,넷,셋','moved');
   click('edit:0');await until(()=>$('#editQueue textarea'),'editor');
   $('#editQueue textarea').value='둘 고침';$('#editQueue button').click();
   await until(()=>rows()[0]==='둘 고침','edited');
   click('delete:2');await until(()=>rows().join()==='둘 고침,넷','deleted');
   await step('edit, move and delete');
   // Another conversation in the same folder: its first message waits too.
   const other=await chat('app');await stay(other);await say('같은 폴더 첫 요청');
   await until(()=>head()==='작업 폴더 사용 중','folder reason');
   ensure(rows().join()==='같은 폴더 첫 요청'&&box().value===''&&!other.messages.length,'accepted first message');
   ensure($('[data-go="send"]').title.includes('대기열에 추가'),'the next one is queued too '+$('[data-go="send"]').title);
   await picture('folder');
   const free=await chat('docs');await say('다른 폴더');await until(()=>replied(free,'다른 폴더'),'another folder runs meanwhile');
   // Left on Auto, it worked in a folder of its own, and the button says so.
   const at=await localHost().command('workspace',{session:free.uid,project:free.localId});
   ensure(at.location==='auto'&&at.kind==='own'&&!at.problem&&at.branch&&at.path&&at.path!==localRoot(free).path,'independent folder '+JSON.stringify(at));
   const where=()=>$('[data-go="place"]');
   await until(()=>cur()===free&&where()?.innerText.trim()==='독립 작업'+(at.target?' · '+at.target:'')&&where().title.includes(at.branch)&&where().title.includes(at.path),'independent folder on the button');
   await step('first message waits for its folder');
   await open('a');
   await until(()=>replied(other,'같은 폴더 첫 요청')&&replied(a,'넷'),'all ran');
   ensure(mine(a).join()==='첫 요청,긴 작업 [until:a],둘 고침,넷','each once '+mine(a));
   openSession(state.sessions.indexOf(a));await until(()=>box()&&cur()===a,'back');
   await step('everything ran in order');

   await say('지시 받는 작업 [until:b]');await until(()=>running(a)&&$('[data-go="sendWays"]'),'second run');
   await pick('바로 반영');await say('이것도 해줘');
   await until(()=>$('.steered')?.innerText.includes('실행 중 반영됨'),'delivered');
   ensure(!rows().length,'a delivered one does not wait');
   await pick('대기열');await say('나중');await until(()=>rows().join()==='나중','later');
   await pick('중단');await say('먼저 [until:c]');
   await until(()=>running(a)&&mine(a).at(-1)==='먼저 [until:c]','interrupted');
   await until(()=>rows().join()==='나중','the rest still waits');
   await step('join and interrupt');
   click('stop');await until(()=>!running(a)&&head().startsWith('응답 중단으로 멈춤'),'stopped');
   await pause(400);ensure(rows().join()==='나중'&&!running(a),'stays');
   click('next');await until(()=>replied(a,'나중'),'resumed by the user');
   await say('실패 [until:d] [fail]');await until(()=>running(a),'failing run');await say('실패 뒤');await until(()=>rows().length===1,'after');
   await open('d');await until(()=>head().startsWith('앞선 실행 실패로 멈춤'),'held after a failure');
   click('restoreQueued:0');await until(()=>box().value==='실패 뒤'&&!rows().length,'taken back');
   type('');
   await step('stop, failure and taking back');
   // As while this window works through a team that it resumed.
   const lead=hostQueue.lead(a),left=await lead.busy();ensure(!left||left===a.run.id,'free '+left);
   await say('팀 뒤');await until(()=>rows().join()==='팀 뒤','waits for the team');
   await pause(400);ensure(!running(a)&&rows().length===1,'held by the window');
   lead.over(true);await until(()=>replied(a,'팀 뒤'),'after the team');
   await step('waits for a team of the window');

   await say('창 닫기 전 [until:e]');await until(()=>running(a),'last run');await say('창 없이 하나');await say('창 없이 둘');
   await until(()=>rows().length===2,'left for the host');
   await save();await hostStore.flush();localStorage.setItem('queue-smoke',a.uid)
  }
  if(phase==='two'){
   const a=state.sessions.find(s=>s.uid===localStorage.getItem('queue-smoke'));
   openSession(state.sessions.indexOf(a));
   await until(()=>replied(a,'창 없이 둘'),'what ran without a window');
   ensure(mine(a).slice(-3).join()==='창 닫기 전 [until:e],창 없이 하나,창 없이 둘','once each '+mine(a));
   ensure(!rows().length,'nothing waits');
   await step('followed without a window');
   await say('데몬 종료 [until:never]');await until(()=>running(a),'run before the crash');await say('재시작 뒤');await until(()=>rows().length===1,'waits');
   await save();await hostStore.flush()
  }
  if(phase==='three'){
   const a=state.sessions.find(s=>s.uid===localStorage.getItem('queue-smoke'));
   openSession(state.sessions.indexOf(a));
   await until(()=>rows().join()==='재시작 뒤'&&head(),'kept over a crash');
   ensure(head().startsWith('실행이 끊겨 멈춤'),'reason '+head());await pause(500);
   ensure(!running(a)&&!mine(a).includes('재시작 뒤'),'does not start by itself');
   await picture('interrupted');
   click('next');await until(()=>replied(a,'재시작 뒤'),'runs once told');
   ensure(mine(a).filter(x=>x==='재시작 뒤').length===1,'once');
   await step('daemon restart');
   // What a window of the version before left in its own store.
   for(const text of ['예전 하나','예전 둘','예전 셋'])ensure(changeQueue(a,'append',{text,refs:[],requestId:crypto.randomUUID(),live:queueScope(a)}),'old queue');
   await save();await hostStore.flush()
  }
  if(phase==='four'){
   const a=state.sessions.find(s=>s.uid===localStorage.getItem('queue-smoke'));
   openSession(state.sessions.indexOf(a));
   await until(()=>rows().join()==='예전 하나,예전 둘,예전 셋'&&!a.queue.length,'moved to the host');
   ensure(head().startsWith('확인 필요'),'held '+head());await pause(400);ensure(!running(a),'does not start');
   click('next');await until(()=>replied(a,'예전 셋'),'all ran');
   ensure(mine(a).slice(-3).join()==='예전 하나,예전 둘,예전 셋','order');
   await step('older queue moved');
   await say('되돌리기 전 [until:never]');await until(()=>running(a),'before going back');await say('되돌린 뒤');await until(()=>rows().length===1,'waits');
   type('쓰던 글');localStorage.setItem('queue-smoke-seen',String(mine(a).length));await save();await hostStore.flush()
  }
  // Trying again and correcting (docs/39), in a folder nothing else uses.
  if(phase==='recover'){
   const c=await chat('docs'),row=()=>$('#history .recoverRow'),at=op=>$('#history .recoverRow [data-go^="recover:'+op+':"]');
   // The bubble also names its source above the message; only the message counts.
   const said=x=>{const copy=x.cloneNode(true);copy.querySelectorAll(':scope>.sourceNames').forEach(n=>n.remove());return copy.textContent};
   const asked=text=>$$('#history .mine .utter').filter(x=>said(x)===text).length;
   await say('정리 [drop]');await until(()=>at('again'),'broken off');
   ensure(at('again').textContent==='이어서 진행'&&/완료 1건/.test(row().textContent),'what is left '+row().textContent);
   await picture('recover-row');
   type('쓰던 글');at('edit').click();await until(()=>$('.recoverEdit'),'correction');
   ensure(box().value==='정리 [drop]','original text');await picture('recover-edit');
   click('recover:leave:0:'+c.uid);await until(()=>!$('.recoverEdit'),'left');
   ensure(box().value==='쓰던 글'&&at('again'),'draft back, nothing changed');
   at('edit').click();await until(()=>$('.recoverEdit'),'correction again');
   type('정리만');click('send');await until(()=>replied(c,'정리만'),'corrected');
   await until(()=>!$('.recoverEdit')&&box().value==='쓰던 글','draft after sending');
   ensure(!row()&&/수정됨/.test($$('#history .mine')[0].textContent)&&/수정본/.test($$('#history .mine').at(-1).textContent),'both are marked');
   await step('correction replaces what failed');

   await say('확인 [drop]');await until(()=>at('again'),'broken off again');
   at('again').click();await until(()=>!running(c)&&!row()&&/시도 2/.test($('#history').textContent),'went on');
   ensure(asked('확인 [drop]')===1,'one question for both attempts');
   await step('the rest is done');

   await say('연결 [down:net]');await until(()=>at('park'),'waits for the next attempt');
   ensure(/연결 재시도 \d\/3 대기/.test(row().textContent),'attempt '+row().textContent);
   at('park').click();await until(()=>at('again')?.textContent==='다시 시도','called off');
   await open('net');await pause(300);at('again').click();
   await until(()=>replied(c,'연결 [down:net]'),'sent once it could');
   ensure(!row()&&asked('연결 [down:net]')===1&&!/시작 실패/.test($('#history').textContent),'nothing left of the attempts that never got out');
   await step('start repeated and called off')
  }
  // A plan that is used up (docs/39 F9). The driver keeps the clock and says
  // what the plan allows. No list of models is read from a real provider.
  if(phase==='limit'){
   for(const id of providerOrder)agentModels[id]=[];
   const c=await chat('docs'),row=()=>$('#history .recoverRow'),at=op=>$('#history .recoverRow [data-go^="recover:'+op+':"]');
   const text=()=>row()?.querySelector('span').textContent||'',first=()=>row()?.querySelector('button')?.textContent;
   const version=()=>hostQueue.recovery(c)[0]?.version,menu=()=>$$('[role="menuitem"]');
   const plan=limit=>emit('smoke-progress',{limit}).then(()=>pause(600));
   await say('빌드 [work][limit:plan]');await until(()=>at('reserve'),'limit and its reset',600);
   ensure(/^Codex · .*시.* 이후 가능$/.test(text())&&first()==='풀리면 이어가기','reset known '+text());
   ensure(!$('#history [data-go^="agentHandoff:"]'),'no second conversation is offered');
   await views('limit-row');
   at('reserve').click();await until(()=>at('park'),'reserved');
   ensure(/ 이후 재개 예정$/.test(text())&&first()==='예약 취소','reservation '+text());
   await views('limit-reserved');
   at('park').click();await until(()=>at('reserve'),'called off');
   await step('reserved and called off');

   at('more').click();await until(()=>menu().length===2,'other ways');
   ensure(menu().map(b=>b.innerText.trim()).join()==='이어서 진행,다른 에이전트로 넘기기','menu '+menu().map(b=>b.innerText));
   await views('limit-menu');
   if(!menu().length){at('more').click();await until(()=>menu().length===2,'menu again')}
   const seen=version();menu()[1].click();await until(()=>dialog.open&&ui.modal==='handover','what goes along');
   const press=()=>$('#dialog [data-go^="recover:handoff:"]');
   ensure(document.activeElement!==press()&&!press().autofocus&&!press().closest('form'),'nothing is confirmed beforehand');
   ensure(dialog.innerText.includes('npm run build')&&dialog.innerText.includes('src/a.txt')&&$('#handoverAgent').value!=='codex','content '+dialog.innerText.slice(0,200));
   await views('limit-handover');
   closeModal();await pause(200);
   ensure(version()===seen&&at('reserve')&&c.provider==='codex','closing it changes nothing');
   await step('handover looked at');
   // Its buttons come with what is known about the limit, but no new height.
   const now=hostQueue.recovery(c)[0],early=document.createElement('div'),tall=row().offsetHeight;
   early.innerHTML=recoverRow({...now,limit:{...now.limit,state:'checking',by:null,over:null}},{provider:c.provider});row().after(early);
   ensure(early.firstElementChild.offsetHeight===tall,'the row moves '+early.firstElementChild.offsetHeight+' and '+tall);early.remove();
   // What the script does not run into, drawn from the same request.
   if(phaseShots){
    const r=hostQueue.recovery(c)[0],reset=Date.now()+26*3600000,like=(limit,more)=>recoverRow({...r,...more,limit:{...r.limit,by:null,over:null,...limit}},{provider:c.provider});
    const team={...c,team:{phase:'interrupted',isolated:true,batches:[{id:'b',repo:'docs'}],members:[],tasks:[],limit:{provider:'codex',reset},error:'사용 한도로 멈춘 워커가 있어 병합을 보류했습니다.'}};
    const real=row().outerHTML;row().outerHTML='<div id="drawnRows"></div>';$('.liveComposer').insertAdjacentHTML('afterbegin','<div id="drawnTeam"></div>');
    const draw=list=>()=>{$('#drawnRows').innerHTML=list.join('');$('#drawnTeam').innerHTML=teamBar(team);$('#drawnRows').scrollIntoView()};
    await views('limit-states',draw([like({state:'checking'}),like({state:'unknown',reset:null}),like({state:'open'}),like({state:'paused',reset,by:'user'}),like({state:'known',reset},{act:'mode',hold:'전체 액세스 확인 필요'})]));
    await views('limit-over',draw([like({state:'known',reset,over:'used'}),like({state:'known',reset,over:'expired'}),like({state:'known',reset,over:'same'}),like({state:'unknown',over:'login'})]));
    $('#drawnRows').outerHTML=real;$('#drawnTeam').innerHTML=''
   }

   at('reserve').click();await until(()=>at('park'),'reserved again');
   await plan('open');await until(()=>!row()&&!running(c)&&/시도 2/.test($('#history').textContent),'went on by itself',900);
   ensure($$('#history .mine').length===1,'one question');
   await step('resumed after the reset');

   // Its main leads two workers now. One of them is stopped.
   const crew=()=>children(state.sessions.indexOf(c)).map(i=>state.sessions[i]);
   await say('워커 둘에게 나눠서 맡겨 줘');
   await until(()=>crew().length===2&&crew()[0].status==='완료'&&crew()[1].run?.phase==='running'&&running(crew()[1]),'two workers',600);
   await stopMember(crew()[1]);await until(()=>!running(crew()[1]),'one stopped');await open('crew');
   await until(()=>!teamBusy(c)&&!running(c),'both reported',600);
   // What the user asks one that is done takes nothing away from its result.
   openSession(state.sessions.indexOf(crew()[0]));await until(()=>box(),'its conversation');
   await say('하나만 확인');await until(()=>replied(crew()[0],'하나만 확인')&&!running(crew()[0]),'answered',600);
   openSession(state.sessions.indexOf(c));await until(()=>box(),'the main again');
   const told=()=>JSON.stringify(crew().map(t=>[t.uid,t.name,workerState(t),t.run?.id,chatMemory.count(t)])),left=told();
   await plan('full');await say('배포 [work][limit:hand]');await until(()=>at('reserve'),'limit again',600);
   at('more').click();await until(()=>menu().length,'menu');menu().at(-1).click();await until(()=>ui.modal==='handover','dialog');
   const crewRows=$$('#dialog .crewRow').map(r=>[...r.children].map(x=>x.textContent).join('|'));
   ensure(crewRows.join()===crew().map(t=>[tag(state.sessions.indexOf(t)),t.name,workerState(t)].join('|')).join()&&/완료/.test(crewRows[0])&&/중단/.test(crewRows[1]),'workers '+crewRows);
   await views('limit-handover-workers');
   if(phaseShots){
    const some=['완료','실행 중','선행 작업 대기',limitText({state:'reserved',reset:Date.now()+26*3600000})];
    recoverHandover({goal:'배포',agents:[{provider:'claude',name:'Claude Code'}]},'none',async()=>[],Array.from({length:14},(_,n)=>({tag:'W'+(n+1),name:'주문 화면의 입력 검증과 오류 표시 정리 '+(n+1),state:some[n%4]})));
    await views('limit-handover-many');closeModal();await pause(100);
    at('more').click();await until(()=>menu().length,'menu again');menu().at(-1).click();await until(()=>ui.modal==='handover'&&dialog.open,'dialog again')
   }
   $('#handoverAgent').value='claude';$('#handoverAgent').onchange();await pause(100);
   press().click();await until(()=>c.provider==='claude'&&!running(c)&&!row(),'handed over',600);
   const names=[...new Set($$('#history .reply .sender b').map(b=>b.textContent))];
   ensure(names.join()==='Codex,Claude Code','who said what '+names);
   ensure(!dialog.open&&c.messages.at(-1).outcome==='completed','done by the other agent');
   ensure(told()===left,'the workers stay as they were '+told());
   await picture('limit-handed-over');
   await step('handed over')
  }
  if(phase==='team'){
   for(const id of providerOrder)agentModels[id]=[];
   const c=await chat('docs'),crew=()=>children(state.sessions.indexOf(c)).map(i=>state.sessions[i]);
   const seen=()=>JSON.stringify([c.team?.phase,c.team?.error,c.team?.isolated,crew().map(t=>[t.status,t.workerWaiting,t.messages.at(-1)?.error])]);
   await say('워커 둘에게 순서대로 나눠서 맡겨 줘');
   await until(()=>c.team&&!teamBusy(c)&&!running(c),'both steps are over',600);
   ensure(c.team.phase==='done'&&!c.team.error&&!c.team.isolated&&crew().every(t=>t.status==='완료'),'one after the other '+seen());
   await step('dependent steps in the folder of the main');
   await emit('smoke-progress',{steps:'held'});await pause(600);
   await say('워커 둘에게 다시 나눠서 맡겨 줘');
   await until(()=>crew().length===4&&running(crew()[2])&&crew()[2].run.providerSessionId&&crew()[3].workerWaiting,'one works and one waits',600);
   click('team:cancel');await until(()=>!teamBusy(c)&&![c,...crew()].some(running),'the team is stopped',600);
   ensure(c.team.phase==='interrupted'&&crew().slice(2).every(t=>t.status==='중단'&&!t.workerWaiting),'both are stopped '+seen());
   await open('held');
   // The folder is free again.
   await say('이제 혼자 해 줘');await until(()=>c.messages.at(-1).outcome==='completed'&&!running(c)&&mine(c).at(-1)==='이제 혼자 해 줘','the main goes on',600);
   await step('stopped in the folder of the main')
  }
  if(phase==='older'||phase==='newer'){
   const a=state.sessions.find(s=>s.uid===localStorage.getItem('queue-smoke'));
   openSession(state.sessions.indexOf(a));await until(()=>box(),'composer');
   ensure(mine(a).length===+localStorage.getItem('queue-smoke-seen')&&a.draft==='쓰던 글'&&a.localId&&modeOf(a)===4,'conversation, draft and permission '+mine(a).length);
   if(phase==='older'){await pause(1500);ensure(!running(a)&&!rows().length,'the older host starts nothing');await save();await hostStore.flush()}
   else{
    await until(()=>rows().join()==='되돌린 뒤','still kept');ensure(!running(a),'waits for the user');
    click('next');await until(()=>replied(a,'되돌린 뒤'),'ran')
   }
   await step(phase+' host')
  }
  ensure(!errors.length,'errors '+errors.join(' | '));
  emit('smoke-result','passed')
 }catch(e){emit('smoke-result',String(e?.message||e)+' '+errors.join(' | '))}
})();
