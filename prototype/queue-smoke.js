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
  if(phase.startsWith('peer')){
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
    await send('원격 긴 작업 [until:p]');await until(()=>room().run,'remote run');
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
   ensure(!errors.length,'errors '+errors.join(' | '));
   return emit('smoke-result','passed')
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
    closeModal();await stay(a)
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
   ensure(rows().join()==='나중','the rest still waits '+rows());
   await step('join and interrupt');
   click('stop');await until(()=>!running(a)&&head().startsWith('응답 중단으로 멈춤'),'stopped');
   await pause(400);ensure(rows().join()==='나중'&&!running(a),'stays');
   click('next');await until(()=>replied(a,'나중'),'resumed by the user');
   await say('실패 [until:d] [fail]');await until(()=>running(a),'failing run');await say('실패 뒤');await until(()=>rows().length===1,'after');
   await open('d');await until(()=>head().startsWith('앞선 실행 실패로 멈춤'),'held after a failure');
   click('restoreQueued:0');await until(()=>box().value==='실패 뒤'&&!rows().length,'taken back');
   type('');
   await step('stop, failure and taking back');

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
