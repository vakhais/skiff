// The same script runs in the window of today and, as its `git-smoke.js`, in
// the window of an older release (tests/native/old-window.cjs). It therefore
// uses only what both have, or asks first. The provider is a script: no
// account, no network. The driver compares what is stored, by value.
(async()=>{
 if(desktop.child)return;
 const emit=window.__TAURI__.event.emit,pause=ms=>new Promise(r=>setTimeout(r,ms));
 // The window of today, or the older one.
 const today=typeof hostQueue!=='undefined',errors=[];
 window.addEventListener('error',e=>errors.push(e.message+' '+e.lineno));
 window.addEventListener('unhandledrejection',e=>errors.push('promise '+e.reason));
 // Never asks an account.
 requestUsage=()=>{};
 for(const id of ['codex','claude','antigravity'])agentModels[id]=[];
 const lines=()=>cur()?.messages.map(m=>[m.me?'me':m.streaming?'live':m.outcome||'',(m.text||m.error||'').slice(0,40)]);
 const show=()=>remoteUI.current()?JSON.stringify({offline:remoteUI.current().offline,run:remoteUI.current().run,queue:$('#pendingQueue')?.innerText,box:$('#peerDraft')?.value,notice:$('#notice')?.textContent,log:$('#peerLog')?.innerText.slice(-200),errors}).slice(0,500):JSON.stringify({name:cur()?.name,run:cur()?.run?.phase,queue:cur()?.queue?.map(x=>x.text),box:box()?.value,notice:$('#notice')?.textContent,crew:cur()?crew(cur()).map(w=>[w.name,w.status,w.run?.phase,w.messages.map(m=>(m.text||m.error||'').slice(0,20))]):[],team:cur()?.team?.phase,pending:$('#pendingQueue')?.innerText,lines:lines()?.slice(-6),errors}).slice(0);
 const until=async(f,label,tries=900)=>{for(let i=0;i<tries;i++){if(f())return;await pause(50)}throw Error(label+' '+show())};
 const ensure=(ok,label)=>{if(!ok)throw Error(label+' '+show())};
 const step=stage=>emit('smoke-progress',{stage});
 const tell=data=>emit('smoke-progress',{diag:data});
 const click=key=>{const b=$('[data-go="'+key+'"]');ensure(b&&!b.disabled,'missing '+key);b.click()};
 const box=()=>$('#draft');
 const type=text=>{const el=box();el.focus();el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}))};
 const say=async text=>{type(text);click('send');await until(()=>box()?.value==='','stored '+text)};
 const rows=()=>$$('#pendingQueue .queueRow>.cut:not(.link)').map(x=>x.textContent.trim());
 const mine=s=>s.messages.filter(m=>m.me).map(m=>m.text);
 const count=(s,text)=>mine(s).filter(x=>x===text).length;
 // On the screen a question is there once, however many attempts it took.
 const asked=text=>$$('#history .mine').filter(x=>x.innerText.includes(text)).length;
 const replied=(s,text)=>s.messages.some(m=>!m.me&&!m.streaming&&m.text==='답변: '+text);
 const root=name=>localRoots.find(r=>r.name===name);
 // The conversations go by the repository each works in, oldest first.
 const mains=name=>state.sessions.filter(s=>!s.deleted&&s.parent===null&&s.localId===root(name)?.id);
 const of=(name,n=0)=>mains(name)[n];
 // All of it is read and on the screen.
 const drawn=s=>!chatMemory.offset(s)&&$('#history')&&mine(s).every(x=>$('#history').innerText.includes(x.split('\n')[0].slice(0,30)));
 const open=async(name,n)=>{const s=of(name,n);ensure(s,'conversation '+name);openSession(state.sessions.indexOf(s));await until(()=>cur()===s&&box()&&drawn(s),'opened '+name);return s};
 const chat=async(name,mode=4)=>{newAgentChat('codex',root(name));await until(()=>box(),'composer');setMode(cur(),mode);render();return cur()};
 const crew=s=>children(state.sessions.indexOf(s)).map(i=>state.sessions[i]);
 const ask=(kind,args)=>localHost().command(kind,args);
 const gate=name=>emit('smoke-progress',{gate:name});
 // What the driver has written for this window.
 const told=async label=>{
  for(let i=0;i<600;i++){const got=await sourceApi('local_projects',{action:'fixtureCatalog'});if(got)return got;await pause(50)}
  throw Error('no answer '+label)
 };
 // Asks the driver for something and waits for its answer.
 const driver=async(want,answer)=>{await emit('smoke-progress',want);const got=await told(answer);ensure(got===answer,'answer '+got)};
 const plan=async limit=>{await emit('smoke-progress',{limit});await pause(600)};
 // Everything this window has stored, for the driver.
 const stored=async()=>{
  await save();await hostStore.flush();await pause(300);
  const keys={};
  for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k!=='skiff-smoke-v2')keys[k]=localStorage.getItem(k)}
  await tell({state:JSON.parse(localStorage.getItem('skiff-smoke-v2')),shown:JSON.parse(JSON.stringify(state)),keys})
 };
 // No empty screen: each conversation opens and shows what was said in it.
 const look=async()=>{
  const seen={};
  for(const r of localRoots)for(const [n,s] of mains(r.name).entries()){
   for(const t of [s,...crew(s)]){
    openSession(state.sessions.indexOf(t));await until(()=>cur()===t&&drawn(t),'opens '+r.name);
    ensure(t.messages.length&&$('#history').innerText.trim(),'empty screen '+r.name)
   }
   seen[r.name+' '+n]=[s,...crew(s)].map(t=>[t.uid,t.messages.length])
  }
  return seen
 };
 // Where the host says that each conversation works.
 const where=async()=>{
  const all={};
  for(const r of localRoots)for(const s of mains(r.name)){await places.fresh(s);all[s.uid]=places.of(s)}
  return all
 };
 const project=async(name,change)=>{
  await localAction('localEdit',projectCatalog().find(g=>g.name===name).id);
  await until(()=>$('#projectTitle')&&(today?projectOpen(projectEdit):dialog.open),'project '+name);
  change();await localAction('localSave','');ensure(!projectEdit,'saved '+name)
 };
 const rule=async(name,policy)=>{
  const id=root(name).id,old=(await ask('apply',{action:'policy',project:id})).rules.find(r=>!r.branch);
  await ask('apply',{action:'setPolicy',project:id,branch:'',policy,command:'node check.js',version:old?.version||0})
 };
 const apply=(s,args)=>ask('apply',{session:s.uid,project:s.localId,...args});
 const result=async(s,done,label)=>{
  let a;
  for(let i=0;i<900;i++){[a]=(await apply(s,{action:'status'})).applies;if(a&&done(a))return a;await pause(100)}
  throw Error(label+' '+JSON.stringify(a)?.slice(0,300)+show())
 };
 const approve=async s=>{
  const a=await result(s,a=>a.block==='approval','asks for the approval');
  await apply(s,{action:'approve',id:a.id,key:a.key});await result(s,a=>a.state==='applied','applied')
 };
 // The next message of this one needs the last request of the other.
 const link=async(s,other,stage)=>{
  needLinks.item(s.uid,async()=>({choices:(await hostQueue.choices(s)).choices.filter(c=>c.session===other.uid).slice(0,1)})).run();
  await until(()=>dialog.open&&$('#needLinks [data-need="0"]'),'can be linked');
  $('#needLinks [data-need="0"]').value=stage;$('#needLinks button').click();await until(()=>!dialog.open,'linked')
 };
 const confirm=async(go,label)=>{await until(()=>dialog.open&&$('[data-go="'+go+'"]'),label);click(go)};
 // Paired computers.
 const room=()=>remoteUI.current(),log=()=>$('#peerLog')?.innerText||'';
 const answers=text=>log().split('답변: '+text).length-1;
 const lists=async()=>Object.fromEntries((await browserDrafts.queues()).map(([key,q])=>[key,q.items.map(x=>[x.text,!!x.sending])]));
 const visit=async(key,away)=>{await remoteUI.action('room:'+key);await until(()=>room()&&remoteUI.keyOf(room())===key&&$('#peerDraft')&&(away||!room().offline&&room().rows&&log()),'opened '+key)};
 const send=async text=>{const el=$('#peerDraft');el.focus();el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}));click('peer:send');await until(()=>$('#peerDraft')?.value==='','stored '+text)};
 const paired=()=>JSON.parse(localStorage.getItem('old-pair'));
 const settled=async(f,label)=>{for(let i=0;i<600;i++){if(f(await lists()))return;await pause(100)}throw Error(label+' '+JSON.stringify(await lists())+show())};
 try{
  const phase=(await sourceApi('local_projects',{action:'restartPhase'})).replace(/-catalog$/,'');
  await until(()=>desktop.ready,'init');
  await workspaceReady;await refreshRoots();
  ensure(today===!phase.startsWith('old'),'which window '+phase);
  if(today)await until(()=>hostQueue.on()&&!hostQueue.pending(),'the host keeps the queue');

  if(phase==='fill'){
   // Project settings the older window has no name for.
   const kept=root('keep').id;
   await ask('environment',{action:'set',project:kept,resources:['port:5432'],keep:true});
   await rule('keep','manual');await rule('made','approval');await rule('auto','auto');
   await ask('projectMemory',{action:'save',project:kept,version:null,title:'기준',body:'날짜는 표준시로 저장',active:true});
   await hostQueue.setResume(kept,true);
   (state.repoGroups||=[]).push({id:crypto.randomUUID(),name:'바꾼 이름',ids:[kept]});
   (state.agentModels||={}).claude='claude-sample';

   const keep=await chat('keep',2);
   await say('첫 질문');await until(()=>replied(keep,'첫 질문'),'answer');
   await say('둘째 질문');await until(()=>replied(keep,'둘째 질문'),'second answer');
   await until(()=>places.of(keep),'place known');await places.choose(keep,'current');
   hostQueue.spare(Object.assign(keep,{draft:'임시'}),crypto.randomUUID(),'따로 둔 초안');type('쓰던 글');
   await pickedRefs.act('cite:file:README.md');await until(()=>keep.refs.length===1&&keep.refs[0].cite,'reference');
   keep.agentModel='sample-model';
   await step('answers, draft, reference and settings');

   const talk=await chat('talk',2);
   await say('이전 창에서 이어갈 대화');await until(()=>replied(talk,'이전 창에서 이어갈 대화'),'talk');

   const wait=await chat('wait');
   await say('멈출 일 [until:never]');await until(()=>running(wait)&&wait.run.providerSessionId,'runs');
   await say('기다림 하나');await say('기다림 둘');await until(()=>rows().length===2,'two wait');
   click('stop');await until(()=>!running(wait)&&rows().length===2&&$('#pendingQueue .queueHead').innerText.includes('멈춤'),'held');
   await step('two requests wait');

   const team=await chat('team');
   await say('워커 둘에게 나눠서 맡겨 줘');
   await until(()=>crew(team).length===2&&crew(team).every(w=>w.status==='완료')&&!teamBusy(team)&&!running(team),'team is through');
   // What a closed conversation said is read again when it is opened.
   for(const w of crew(team)){openSession(state.sessions.indexOf(w));await until(()=>cur()===w&&drawn(w)&&replied(w,w.name),'worker '+w.name)}
   await step('team of two');

   await plan('full');
   const at=op=>$('#history .recoverRow [data-go^="recover:'+op+':"]');
   for(const name of ['plan','rest']){
    await chat(name);
    await say('빌드 [work][limit:plan]');await until(()=>at('reserve'),'limit '+name);
    at('reserve').click();await until(()=>at('park'),'reserved '+name)
   }
   await step('two reservations');

   const hand=await chat('hand');
   await say('배포 [work][limit:hand]');await until(()=>at('more'),'limit again');
   at('more').click();await until(()=>$$('[role="menuitem"]').length,'menu');$$('[role="menuitem"]').at(-1).click();
   await until(()=>dialog.open&&ui.modal==='handover','dialog');
   $('#handoverAgent').value='claude';$('#handoverAgent').onchange();await pause(100);$('#dialog [data-go^="recover:handoff:"]').click();
   await until(()=>hand.provider==='claude'&&!running(hand)&&!$('#history .recoverRow'),'handed over');
   await step('handed over');

   for(const name of ['asks','later']){
    const s=await chat(name);
    await say('승인 [ask]');await until(()=>running(s)&&$('#history [data-go^="localAccept:"]'),'approval '+name)
   }
   await step('two approvals');

   // Work of its own folder: applied, and ready for the user to say so.
   for(const [n,text] of ['[write:one.txt] 반영할 변경','[write:two.txt] 확인할 변경'].entries()){
    const s=await chat('made');
    await say(text);await until(()=>replied(s,text)&&!running(s),'changed '+n);
    await apply(s,{action:'prepare'});
    if(!n)await approve(s);
    else{
     const a=await result(s,a=>a.block==='approval','asks'),[i]=a.instructions;
     await apply(s,{action:'classify',id:a.id,request:i.id,goal:i.goal,as:'goal'});await result(s,a=>a.block==='approval','still asks')
    }
    await step(n?'work that asks for its approval':'work that was applied')
   }
   // One request waits for that approval, another looked at the files.
   const next=await chat('made');
   await until(()=>places.of(next),'place known');await places.choose(next,'current');
   await say('먼저 물음');await until(()=>replied(next,'먼저 물음')&&!running(next),'asked');
   await link(next,of('made',1),'applied');
   await say('반영 뒤에 할 일');await until(()=>rows().length===1,'waits for the other one');
   await step('a request waits for that work');
   const looks=await chat('made');
   await link(looks,of('made',1),'candidate');await say('변경 확인');await until(()=>replied(looks,'변경 확인'),'in the check folder');
   await step('another looked at its files');

   const undo=await chat('undo'),turned='[write:README.md] 되돌릴 글';
   await say(turned);await until(()=>replied(undo,turned)&&$('[data-go^="review:run:"]'),'has changes');
   click($('[data-go^="review:run:"]').dataset.go);await until(()=>$('[data-review-pick]'),'its block');
   $('[data-review-pick]').click();await until(()=>$('[data-go="review:back"]'),'chosen');
   click('review:back');await confirm('restore:go:files','preview');
   await until(()=>$$('.restoreRow').some(r=>r.innerText.includes('복구 완료')),'taken back');click('showChat');
   await step('a change taken back');

   // Paired computers may use both of its repositories.
   state.repoGroups.push({id:crypto.randomUUID(),name:'두 레포',ids:[root('both1').id,root('both2').id],roles:{},testCommand:'node check.js',integration:''});
   await project('두 레포',()=>{$('#projectRemote').checked=true});
   ensure(projectCatalog().find(g=>g.name==='두 레포').remoteTeam,'runs for paired computers');
   await open('keep');await tell({looked:await look(),places:await where()});await open('keep')
  }

  // The older window over the profile above and the daemon that keeps it.
  if(phase==='old'){
   // Which conversation of a project was the last one is noted on leaving it.
   await tell({looked:await look()});
   const keep=await open('keep');
   await stored();
   ensure(box().value==='쓰던 글'&&modeOf(keep)===2,'draft and permission');
   ensure($('.refList'),'the reference is there');
   // It cannot send one, and says so. Nothing is dropped on the way.
   click('send');await pause(400);
   ensure(!running(keep)&&box().value==='쓰던 글'&&keep.refs.length===1&&$('#notice').textContent.includes('첨부한 화면'),'a reference is not sent without a word');
   await step('old window shows the profile');

   const talk=await open('talk');
   ensure(modeOf(talk)===2,'permission');
   await say('이전 창에서 보냄');await until(()=>replied(talk,'이전 창에서 보냄'),'old window hears the answer');
   ensure(count(talk,'이전 창에서 보냄')===1,'shown once');
   // What it changes goes where the host says that the conversation works.
   await say('[write:old.txt] 이전 창의 변경');await until(()=>replied(talk,'[write:old.txt] 이전 창의 변경')&&!running(talk),'old window changes a file');
   await step('old window sends');

   // What waits at the daemon is unknown here. It must not be passed.
   const wait=await open('wait');
   await say('이전 창의 다음');await until(()=>wait.queue.length===1,'kept in its own queue');
   await pause(600);ensure(!running(wait)&&wait.queue[0].text==='이전 창의 다음'&&!mine(wait).includes('이전 창의 다음'),'waits here');
   await step('old window passes nobody');
   // A reservation is no request that waits: the conversation goes on.
   const quota=await open('plan');
   await say('한도 뒤에 물음');await until(()=>replied(quota,'한도 뒤에 물음'),'goes on in spite of the reservation');
   await step('old window goes on where one is reserved');

   const asks=await open('asks'),button=()=>$('#history [data-go^="localAccept:"]');
   await until(()=>button(),'approval shown in the old window');button().click();
   await until(()=>replied(asks,'승인 [ask]')&&!running(asks),'goes on after the approval');
   await step('old window approves');

   // A change of its own settings, by the program of the older version.
   await sourceApi('local_projects',{action:'level',id:root('talk').id,level:4});await refreshRoots();
   await project('두 레포',()=>{$('#projectTitle').value='이전 창의 두 레포'});
   talk.name='이전 창이 바꾼 이름';await open('talk');type('이전 창의 초안');
   await step('old window writes');await open('keep')
  }

  if(phase==='back'){
   await until(()=>state.sessions.every(s=>!s.queue?.length),'the older queue moved');
   await tell({looked:await look(),places:await where()});
   await open('keep');await stored();
   ensure(box(),'composer');
   const both=projectCatalog().find(g=>g.name==='이전 창의 두 레포');let shown;
   await localAction('localEdit',both.id);await until(()=>$('#projectRemote'),'its settings');shown=$('#projectRemote').checked;today?leaveProjectPage():closeModal();
   ensure(both.remoteTeam&&shown,'paired computers may still use both');
   const keep=await open('keep');
   ensure(box().value==='쓰던 글'&&modeOf(keep)===2&&keep.refs[0]?.cite&&$('.refList'),'draft, reference and permission');
   ensure(Object.values(keep.draftCopies||{}).join()==='따로 둔 초안','second draft');
   await until(()=>places.of(keep),'place');ensure(places.of(keep).location==='current','place kept '+JSON.stringify(places.of(keep)));
   click('send');await until(()=>replied(keep,'쓰던 글'),'sent with its reference');
   await step('draft and settings are back');

   const wait=await open('wait');
   await until(()=>rows().length===3,'all three wait '+rows());
   ensure(rows().join()==='기다림 하나,기다림 둘,이전 창의 다음','order '+rows());
   await pause(500);ensure(!running(wait),'nothing starts by itself');
   click('next');await until(()=>replied(wait,'기다림 둘'),'the two of before');
   await until(()=>{
    // Held once more, or on its way by itself.
    if(!running(wait))$('#pendingQueue [data-go="next"]')?.click();
    return replied(wait,'이전 창의 다음')&&!rows().length
   },'the one of the old window');
   for(const x of ['기다림 하나','기다림 둘','이전 창의 다음'])ensure(count(wait,x)===1,'once '+x);
   await step('waiting requests ran once');

   const later=await open('later'),accept=()=>$('#history [data-go^="localAccept:"]');
   await until(()=>accept(),'approval is still open');accept().click();
   await until(()=>replied(later,'승인 [ask]')&&!running(later),'approved');
   await step('approval of before');

   const at=op=>$('#history .recoverRow [data-go^="recover:'+op+':"]');
   for(const name of ['plan','rest']){await open(name);await until(()=>at('park'),'still reserved '+name)}
   await plan('open');
   const rest=of('rest');
   await until(()=>/시도 2/.test($('#history').innerText)&&!running(rest)&&!at('park'),'went on after the reset');
   ensure(asked('빌드 [work][limit:plan]')===1,'one question');
   const moved=await open('plan');
   await until(()=>$('#history .recoverRow')?.innerText.includes('그 사이 대화가 이어졌어요'),'ended, for the user to decide');
   ensure(!running(moved)&&asked('한도 뒤에 물음')===1&&asked('빌드 [work][limit:plan]')===1,'nothing is repeated');
   await step('one reservation went on, the other is the user’s');

   const hand=await open('hand');
   ensure(hand.provider==='claude','still with the other agent');
   await say('넘긴 뒤');await until(()=>replied(hand,'넘긴 뒤'),'goes on there');
   const talk=await open('talk');
   ensure(talk.name==='이전 창이 바꾼 이름'&&box().value==='이전 창의 초안'&&count(talk,'이전 창에서 보냄')===1,'what the old window wrote');
   const wrote=talk.messages.find(m=>m.text==='답변: [write:old.txt] 이전 창의 변경');
   await until(()=>places.of(talk),'place');ensure(places.of(talk).kind==='own','works in its own folder '+JSON.stringify(places.of(talk)));
   click('review:run:'+wrote.runId+':'+talk.uid);await until(()=>$('.rvFiles')?.innerText.includes('old.txt'),'the file the old window changed');click('showChat');
   const team=await open('team');
   ensure(crew(team).length===2&&crew(team).every(w=>w.status==='완료'),'workers');
   await step('handed over, team and the old window’s own');

   const next=await open('made',2);
   await until(()=>rows().join()==='반영 뒤에 할 일','still waits '+rows());ensure(!running(next),'for the approval');
   await approve(of('made',1));
   await until(()=>replied(next,'반영 뒤에 할 일')&&!rows().length,'goes on once it is applied');
   const undo=await open('undo'),again=()=>$('[data-go^="restore:again:"]');
   await until(again,'what was taken back');click(again().dataset.go);await confirm('restore:go:files','preview');
   await until(()=>$$('.restoreRow').some(r=>r.innerText.includes('다시 적용 완료')),'applied again');
   ensure(!running(undo),'without a run');
   await step('approval, linked request and taken back change')
  }

  // Work the daemon goes on with by itself.
  if(phase==='late'){
   const wait=await open('wait');
   await say('먼저 [until:late]');await until(()=>running(wait)&&wait.run.providerSessionId,'runs');
   await say('뒤에 하나 [until:late2]');await until(()=>rows().length===1,'waits');
   await plan('full');
   const rest=await open('rest'),at=op=>$('#history .recoverRow [data-go^="recover:'+op+':"]');
   await say('빌드 둘 [work][limit:plan2]');await until(()=>at('reserve'),'limit');
   at('reserve').click();await until(()=>at('park'),'reserved');
   await open('wait')
  }
  // The older window is open meanwhile. Nothing is started by both.
  if(phase==='old-late'){
   const list=s=>ask('queue',{action:'list',session:s.uid});
   const wait=await open('wait');
   await until(()=>running(wait),'follows what runs');
   await gate('late');await until(()=>replied(wait,'먼저 [until:late]')&&!running(wait),'the first');
   const until2=async(f,label)=>{for(let i=0;i<300;i++){if(await f())return;await pause(100)}throw Error(label+' '+show())};
   await until(()=>running(wait)&&mine(wait).at(-1)==='뒤에 하나 [until:late2]','hears what the daemon goes on with');
   await say('이전 창에서 또');await until(()=>wait.queue.length===1||count(wait,'이전 창에서 또'),'taken or kept');
   await gate('late2');await until2(async()=>!(await list(wait)).items.length,'the second');
   await until(()=>{
    if(!running(wait)&&wait.queue.length)$('#pendingQueue [data-go="next"]')?.click();
    return replied(wait,'이전 창에서 또')&&!wait.queue.length
   },'and then its own');
   await step('old window and daemon take turns');
   const rest=await open('rest');
   await plan('open');await gate('plan2');
   await until2(async()=>!(await list(rest)).recovery.length&&!(await list(rest)).items.length,'reservation went on');
   await step('the daemon resumes beside the old window')
  }
  // Started once more, it reads what it was not told about.
  if(phase==='old-again'){
   await look();
   const rest=await open('rest');
   await until(()=>rest.messages.filter(m=>!m.me&&m.outcome==='completed').length===2&&!running(rest),'hears of the resumed one');
   // A conversation of its own, in a project that applies what passed its check.
   const auto=await chat('auto');
   await say('[write:auto.txt] 이전 창의 새 대화');await until(()=>replied(auto,'[write:auto.txt] 이전 창의 새 대화')&&!running(auto),'its own conversation');
   await step('old window started again')
  }
  if(phase==='after'){
   await until(()=>state.sessions.every(s=>!s.queue?.length),'the older queue moved');
   await look();
   const wait=await open('wait');
   for(const x of ['먼저 [until:late]','뒤에 하나 [until:late2]','이전 창에서 또'])ensure(asked(x)===1&&replied(wait,x),'once '+x);
   ensure(!rows().length&&!running(wait),'nothing left');
   const rest=await open('rest');
   ensure(rest.messages.filter(m=>!m.me&&m.outcome==='completed').length===2&&!$('#history .recoverRow'),'the reservation is through');
   await tell({asked:asked('빌드 둘')});
   await result(of('auto'),a=>a.state==='applied','applied by the daemon');
   await step('what ran beside the old window is there')
  }

  // The daemon has these messages, this window never hears so. One more is
  // stored here and does not get out at all.
  if(phase==='cut'){
   for(const [name,text] of [['later','앞에 도는 일 [until:cut2]'],['hand','멈출 앞일 [until:cut3]'],['rest','앞의 긴 일 [until:cut4]'],['undo','앞의 다른 일 [until:cut5]']]){
    const s=await open(name);
    await say(text);await until(()=>running(s)&&s.run.providerSessionId,'runs '+name)
   }
   const host=localHost(),command=host.command;let n=0;
   host.command=(kind,args,...rest)=>{
    if(kind!=='queue'||args.action!=='submit'&&args.action!=='status')return command(kind,args,...rest);
    if(args.action==='submit'&&args.request.text!=='고치기 전')command(kind,args,...rest).then(()=>{if(++n===5)emit('smoke-progress',{cut:true})});
    return new Promise(()=>{})
   };
   await open('asks');await say('고치기 전');
   for(const [name,text] of [['later','접수 뒤 대기'],['hand','고칠 대기'],['rest','지울 대기'],['undo','먼저 시작될 말']]){await open(name);await say(text)}
   await open('talk');type('');await say('접수 뒤 실행 [until:cut]');
   return
  }
  if(phase==='old-cut'){
   const talk=of('talk'),later=of('later'),asks=of('asks');
   ensure(talk.queue[0]?.text==='접수 뒤 실행 [until:cut]'&&later.queue[0]?.text==='접수 뒤 대기'&&asks.queue[0]?.text==='고치기 전','three are still its own');
   await open('asks');ensure(changeQueue(asks,'edit',pendingItems(asks)[0],'고친 뒤'),'edited here');
   const hand=of('hand'),rest=of('rest'),undo=of('undo');
   for(const [name,text,action,to] of [['hand','고칠 대기','edit','고친 대기'],['rest','지울 대기','delete'],['undo','먼저 시작될 말','edit','고친 다음 말']]){
    const s=await open(name);
    ensure(s.queue[0]?.text===text&&changeQueue(s,action,pendingItems(s)[0],to),action+' '+text)
   }
   await open('talk');await until(()=>running(talk),'follows what runs');
   await gate('cut');await until(()=>!running(talk)&&!talk.queue.length,'its copy is settled');
   ensure(replied(talk,'접수 뒤 실행 [until:cut]')&&talk.run.phase==='completed','with the answer');
   await open('later');
   await gate('cut2');await until(()=>replied(later,'접수 뒤 대기')&&!running(later)&&!later.queue.length,'the one that waited too');
   ensure(asks.queue[0].text==='고친 뒤'&&!running(asks),'nothing else is started');
   await step('old window follows what the daemon had');
   // Edited here while it waits there: the user goes on with the new text.
   const own=async(s,text)=>until(()=>{
    if(!running(s)&&s.queue.length)$('#pendingQueue [data-go="next"]')?.click();
    return replied(s,text)&&!running(s)&&!s.queue.length
   },'its own text '+text);
   await open('hand');await until(()=>running(hand),'follows the one before');
   click('stop');await until(()=>!running(hand),'stopped');await own(hand,'고친 대기');
   ensure(!replied(hand,'고칠 대기'),'not the one of before');
   // The daemon started it before this window could ask: both run.
   await open('undo');await until(()=>running(undo),'follows it');
   await gate('cut5');await own(undo,'고친 다음 말');
   // Deleting it says nothing to the daemon.
   await open('rest');await gate('cut4');await until(()=>replied(rest,'지울 대기')&&!running(rest),'what was accepted runs');
   await step('edited and deleted in the old window')
  }
  if(phase==='after-cut'){
   const asks=await open('asks');
   await until(()=>replied(asks,'고친 뒤')&&!asks.queue.length,'the edited text is sent');
   ensure(!mine(asks).includes('고치기 전'),'not the one of before');
   for(const [name,text] of [['talk','접수 뒤 실행 [until:cut]'],['later','접수 뒤 대기'],['hand','고친 대기'],['rest','지울 대기'],['undo','먼저 시작될 말'],['undo','고친 다음 말']]){
    const s=await open(name);
    ensure(replied(s,text)&&!rows().length&&!running(s),'through '+name);
    await tell({[name]:asked(text)})
   }
   ensure(!mine(of('hand')).includes('고칠 대기'),'the one that was edited in time never ran');
   await step('accepted messages ran once');
   // For the exchange of the daemon under an open window.
   const wait=await open('wait');
   await say('멈출 일 둘 [until:never]');await driver({asked:'멈출 일 둘 [until:never]'},'asked');
   await say('데몬에 남는 말');await until(()=>rows().length===1,'waits');
   click('stop');await until(()=>!running(wait)&&$('#pendingQueue .queueHead').innerText.includes('멈춤'),'held')
  }

  // The older window is open with its own daemon, which has no script for the
  // provider: nothing is sent until the daemon of today has taken its place.
  if(phase==='old-swap'){
   await look();
   const talk=await open('talk');ensure(!state.sessions.some(running),'nothing runs');
   ensure(changeQueue(talk,'append',{text:'창에 남은 말',refs:[],requestId:crypto.randomUUID(),live:queueScope(talk)}),'its own queue');
   type('바뀐 데몬에게');
   await driver({swap:true},'swapped');
   ensure(box().value==='바뀐 데몬에게'&&talk.queue.length===1,'nothing is lost meanwhile');
   render();click('next');await until(()=>replied(talk,'창에 남은 말')&&!talk.queue.length&&!running(talk),'its queue goes on');
   ensure(box().value==='바뀐 데몬에게','draft');click('send');await until(()=>replied(talk,'바뀐 데몬에게'),'answered by the new daemon');
   ensure(count(talk,'창에 남은 말')===1&&count(talk,'바뀐 데몬에게')===1,'once each');
   await step('daemon replaced under the open window')
  }
  if(phase==='end'){
   await until(()=>state.sessions.every(s=>!s.queue?.length),'no queue of its own');
   await look();
   const talk=await open('talk');ensure(asked('창에 남은 말')===1&&asked('바뀐 데몬에게')===1,'both are there');
   const wait=await open('wait');await until(()=>rows().join()==='데몬에 남는 말','still waits '+rows());
   await pause(400);ensure(!running(wait),'for the user');
   click('next');await until(()=>replied(wait,'데몬에 남는 말')&&!rows().length,'and runs');
   ensure(asked('데몬에 남는 말')===1,'once');
   await step('today’s window after the exchange')
  }

  // Another computer keeps what is written here. Its answers get lost, and
  // what is taken back here cannot be told there.
  if(phase==='pair'){
   await localHost().command('remote',{op:'join',token:await told('invitation'),name:'집 PC',device:'노트북'});await remoteUI.refresh();
   await until(()=>remoteUI.targets().length&&!remoteUI.offline(remoteUI.targets()[0].peer),'connected');
   const [target]=remoteUI.targets(),keys={};
   for(const [name,text,runs] of [['lost','원격 하나'],['waits','원격 둘 [until:pair]',true],['never','원격 셋'],['taken','원격 넷 [until:pair2]',true]]){
    await remoteUI.start(target.peer,target.id,'codex',{id:crypto.randomUUID(),text,here:()=>true,opened(){}});
    await until(()=>room()&&!room().unmade&&log().includes(text)&&(runs?room().run:answers(text)===1&&!room().run),'started '+name);
    keys[name]=remoteUI.keyOf(room())
   }
   localStorage.setItem('old-pair',JSON.stringify(keys));
   await settled(q=>!Object.keys(q).length,'nothing is left here');
   // From its message on, nothing of that conversation comes back.
   const host=localHost(),command=host.command,away=new Set(),there=new Set(),lost='remote_offline: test';
   host.command=(kind,args,...rest)=>{
    const q=args?.request;
    if(kind!=='remote'||args.op!=='rpc'||!q.session)return command(kind,args,...rest);
    const first=q.op==='queue'&&q.action==='submit'&&!away.has(q.session);
    if(first)away.add(q.session);
    if(first&&q.prompt!=='원격 못 간 말')command(kind,args,...rest).then(r=>{if(!r?.error)there.add(q.prompt)});
    return away.has(q.session)?Promise.reject(lost):command(kind,args,...rest)
   };
   for(const [name,text] of [['lost','원격 잃은 답'],['waits','원격 뒤에'],['never','원격 못 간 말'],['taken','원격 취소한 말']]){
    await visit(keys[name]);await send(text);
    await until(()=>name==='never'?away.has(room().id):there.has(text),'on its way '+name)
   }
   for(const name of ['never','taken']){
    await visit(keys[name],true);await until(()=>$('[data-go="peer:q:delete:0"]'),'can be taken back '+name);
    click('peer:q:delete:0');await until(()=>!$('[data-go="peer:q:delete:0"]'),'taken back '+name)
   }
   await tell({lists:await lists(),rooms:keys});
   await step('lost answers of a paired computer')
  }
  if(phase==='old-pair'){
   const keys=paired(),has=(q,name)=>q[keys[name]]?.length;
   await until(()=>remoteUI.targets().length&&!remoteUI.offline(remoteUI.targets()[0].peer),'connected');
   await visit(keys.lost);await until(()=>answers('원격 잃은 답')===1,'its answer');
   await settled(q=>!has(q,'lost'),'its copy is settled');
   await send('원격 이전 창의 말');await until(()=>answers('원격 이전 창의 말')===1&&!room().run,'still works');
   await visit(keys.waits);await settled(q=>!has(q,'waits'),'the one that waits there too');
   await emit('smoke-progress',{home:'pair'});await until(()=>answers('원격 뒤에')===1&&!room().run,'ran after the first');
   for(const [name,text] of [['never','원격 못 간 말'],['taken','원격 취소한 말']]){
    await visit(keys[name]);await pause(1500);ensure(!document.body.innerText.includes(text),'not shown '+name)
   }
   await tell({lists:await lists()});
   await step('old window and a paired computer')
  }
  if(phase==='pair-after'){
   const keys=paired();
   await until(()=>remoteUI.targets().length&&!remoteUI.offline(remoteUI.targets()[0].peer),'connected');
   for(const name of ['never','taken']){await visit(keys[name]);await settled(q=>!q[keys[name]]&&!q['later:'+keys[name]],'told there '+name)}
   ensure(!Object.keys(await lists()).length,'nothing is left here');
   await emit('smoke-progress',{home:'pair2'});await until(()=>answers('원격 넷 [until:pair2]')===1&&!room().run,'only the one before');
   await pause(1000);ensure(!log().includes('원격 취소한 말'),'never ran');
   await step('taken back before it could start')
  }
  ensure(!errors.length,'errors '+errors.join(' | '));
  await stored();
  emit('smoke-result','passed')
 }catch(e){emit('smoke-result',String(e?.message||e)+' '+errors.join(' | '))}
})();
