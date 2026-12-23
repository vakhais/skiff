// Twelve ways to come back to a conversation from the other computer. Both
// desktops own one and use the other's at the same time, so each run covers
// both directions. A value is given once and never repeated in a question.
const resumeKey=storageKey+'.resume-check';
async function resumeSmoke({s,root,provider,name,other,stage,log,check,until}){
 const {api,rpc}=remoteUI;
 const token=()=>crypto.randomUUID().replaceAll('-','').slice(0,12);
 const type=(el,value)=>{el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}))};
 const saved=async()=>{await save();await hostStore.flush();await remoteUI.publish()};
 const cheap=t=>{if(provider==='claude')t.agentModel='haiku';if(provider==='antigravity')t.agentModel='gemini-4-neon-high'};
 const passed=(n,text)=>log('case '+n+' '+text);
 let peer,flag,data;
 const rows=()=>remoteUI.rooms().filter(r=>r.peer===peer&&r.session);
 const theirs=()=>rows().find(r=>r.id===data.main);
 const barrier=async n=>{
  flag.name='step '+n;flag.awaitingTitle=false;await saved();
  await until(()=>rows().some(r=>r.name?.startsWith('step ')&&+r.name.slice(5)>=n),'step '+n)
 };
 const open=async room=>{
  check(room,'conversation to open');await remoteUI.view(room);
  const v=remoteUI.current();
  await until(()=>v.rows&&!v.offline&&!$('#peerDraft').readOnly,'opened conversation');
  return v
 };
 const say=async text=>{
  check(!data.values.some(v=>text.includes(v)),'value repeated in a question');
  type($('#peerDraft'),text);await remoteUI.action('send')
 };
 const settled=(v,n,label)=>until(()=>{
  check(!v.pending?.size,'unexpected approval');
  return v.rows.length===n&&!v.rows.at(-1).streaming
 },label);
 const ask=async(v,text,expected,label)=>{
  const n=v.rows.length;await say(text);await settled(v,n+1,label);
  const row=v.rows.at(-1);
  check(!row.error&&row.text.includes(expected),label+' '+String(row.error||'wrong answer').slice(0,120))
 };
 const give='No tools. Remember this value for this conversation only: ',recall='No tools. Reply only with the value I asked you to remember first.';
 const slow='Run exactly node slow.cjs once in this directory, wait for it, and reply with its output only. No other commands, no workers.';
 const pairUp=async()=>{
  await until(async()=>{const st=await api('status');peer=Object.keys(st.peers)[0];return peer&&Object.keys(st.devices).length===1},'pair');
  await remoteUI.refresh()
 };
 // The provider keeps its conversation, and nothing ran twice or went missing.
 const whole=async(t,thread)=>{
  await until(()=>!running(t),'owner idle');await chatMemory.settle();await chatMemory.ensure(t);
  // A worker's report to its main conversation is not a turn of its own.
  const asked=t.messages.filter(m=>m.me),runs=t.messages.filter(m=>!m.me&&!m.workerReport).map(m=>m.runId);
  check(t.run.providerSessionId===thread,'provider conversation changed');
  check(runs.every(Boolean)&&new Set(runs).size===runs.length&&asked.length===runs.length,
   'repeated or missing turn '+JSON.stringify([asked.length,runs.length,new Set(runs).size]));
  return asked.length
 };
 if(stage){
  data=JSON.parse(localStorage.getItem(resumeKey));
  check(data,'saved check');
  s=state.sessions.find(t=>t.uid===data.own);flag=state.sessions.find(t=>t.uid===data.flag);
  check(s&&flag&&s.run.providerSessionId===data.thread,'own conversation after restart');
  await pairUp();await until(()=>theirs(),'peer after restart');
  if(stage==='app'){
   await barrier(20);
   const v=await open(theirs());
   check($$('#pendingQueue .queueRow').length===1&&$('#pendingQueue').textContent.includes('check.cjs'),'queue after restart');
   check(v.rows.length===data.rows,'history after restart');
   $('[data-go="peer:q:next"]').click();
   await settled(v,data.rows+1,'queued question');
   check(v.rows.at(-1).text.includes(data.first)&&v.rows.at(-1).prompt.includes('@"check.cjs"')&&!$('#pendingQueue .queueRow'),'restored queue answer');
   await passed(11,'queue with a file reference restored and sent once');
   await passed(4,'both apps restarted');
   await barrier(21)
  }else{
   await barrier(30);
   const v=await open(theirs());
   await ask(v,recall,data.first,'after daemon restart');
   await passed(5,'both daemons restarted');
   const w=await open(rows().find(r=>r.id===data.worker));
   await ask(w,recall,data.workerValue,'worker after daemon restart');
   check(!w.rows.at(-1).text.includes(data.first),'main and worker mixed');
   await passed(9,'main and worker kept apart after restart');
   await barrier(31)
  }
  data.turns=await whole(s,data.thread);
  const child=state.sessions.find(t=>t.uid===data.child);
  await whole(child,data.childThread);
  data.rows=(await rpc(peer,{op:'sync',session:theirs().id,start:theirs().start,historyAfter:0,from:0})).history?.length??0;
  localStorage.setItem(resumeKey,JSON.stringify(data));
  await saved();return log(stage+' '+data.turns+' turns in one provider conversation')
 }
 // First turn, before the computers are connected.
 cheap(s);setMode(s,2);s.name=name+' main';s.awaitingTitle=false;
 const own=token();data={own:s.uid,values:[own]};
 type($('#draft'),give+own+'. Reply only SAVED.');$('#app [data-go="send"]').click();
 await until(()=>s.messages.length>=2&&!running(s),'first turn');
 check(s.run.phase==='completed'&&s.messages[1].text.includes('SAVED'),'first turn result');
 const thread=s.run.providerSessionId;check(thread,'provider conversation');
 const child={...newSession(name+' worker',providerIndex(provider),state.sessions.indexOf(s),s.p,s.h,s.branch),provider,uid:crypto.randomUUID(),localId:root.id,parentUid:s.uid};
 initRun(child);cheap(child);setMode(child,4);state.sessions.push(child);
 newAgentChat(provider,localRoots.find(r=>r.id===root.id));flag=cur();
 flag.name='step 0';flag.awaitingTitle=false;
 Object.assign(data,{thread,flag:flag.uid,child:child.uid});
 await saved();await remoteUI.publish(true);await log('listening');
 await pairUp();
 await until(()=>rows().some(r=>r.name===other+' main')&&rows().some(r=>r.name===other+' worker'),'peer conversations');
 data.main=rows().find(r=>r.name===other+' main').id;data.worker=rows().find(r=>r.name===other+' worker').id;
 await barrier(1);
 let v=await open(theirs());
 const first=v.rows[0].prompt.split(': ').at(-1).split('.')[0];
 check(first.length===12&&first!==own,'other conversation');
 data.first=first;data.values.push(first);
 await ask(v,recall,first,'open from the other computer');await passed(1,'opened on the other computer');
 // Closed on both sides, then opened again.
 projectStart(projectFor(s));check(!remoteUI.current()&&!$('#peerDraft'),'closed');
 v=await open(theirs());check(v.rows.length===2,'history after closing');
 await ask(v,recall,first,'after closing');await passed(2,'closed and opened again');
 // The worker gets its own value, and the main conversation never sees it.
 data.workerValue=token();
 let w=await open(rows().find(r=>r.id===data.worker));
 type($('#peerDraft'),give+data.workerValue+'. Reply only SAVED.');await remoteUI.action('send');
 await settled(w,1,'worker first turn');check(!w.rows[0].error,'worker first turn '+w.rows[0].error);
 data.values.push(data.workerValue);
 await barrier(2);
 // Archived by its owner, restored from here.
 projectStart(projectFor(s));await chatMemory.settle();
 check(await archiveChat(s,false),'owner archive');
 await until(()=>isArchived(theirs()),'archived on the other computer');
 await barrier(3);
 check(await archiveChat(theirs(),true),'restore from the other computer');
 await until(()=>!isArchived(theirs())&&!isArchived(s),'restored');
 await barrier(4);
 v=await open(theirs());await ask(v,recall,first,'after restore');await passed(3,'archived by the owner, restored here');
 const wayOpen=()=>$('.sendSplit'),wayRows=()=>$$('.selectMenu .menuRows button');
 const pickWay=label=>{$('[data-go="peer:dockWays"]').click();const names=wayRows().map(b=>b.querySelector('span').firstChild.data);wayRows()[names.indexOf(label)].click();return names};
 // Another mode and model on the same provider conversation.
 const pick=async(go,choose,label)=>{
  $('[data-go="peer:'+go+'"]').click();
  await until(()=>$$('.selectMenu .menuRows button').some(b=>!b.disabled),label+' menu');
  const b=choose($$('.selectMenu .menuRows button').filter(b=>!b.disabled));check(b,label+' choice');b.click();
  await until(()=>!v.setting,label+' applied')
 };
 await pick('dockModes',list=>list.find(b=>b.textContent.startsWith('자동 승인')),'mode');
 check(v.composer.mode===4,'mode change');
 const model=v.composer.model;
 await pick('dockModel',list=>list.find(b=>b.getAttribute('aria-selected')==='false'),'model');
 check(v.composer.model!==model,'model change');
 await ask(v,recall,first,'after mode and model change');await passed(10,'mode and model changed');
 const back=v.models.findIndex(m=>m.id===model);
 if(back>=0)await pick('dockModel',()=>$$('.selectMenu .menuRows button')[back],'first model');
 await barrier(5);
 // A turn started by the owner, with an instruction from here.
 openSession(state.sessions.indexOf(s));await chatMemory.ensure(s);
 const mine=s.messages.length;
 type($('#draft'),slow);$('#app [data-go="send"]').click();
 await until(()=>running(s),'owner turn');
 v=await open(theirs());await until(()=>v.run&&wayOpen(),'turn of the other computer');
 const n=v.rows.length,steerable=provider!=='antigravity',ways=pickWay(steerable?'바로 반영':'대기열');
 check(ways.includes('바로 반영')===steerable&&ways.includes('대기열'),'choices '+ways);
 await say(steerable?'After the command output, also write the word STEERED.':recall);
 if(steerable){
  await settled(v,n,'turn with the added instruction');
  const x=v.rows.at(-1).steers?.[0];
  if(x?.status==='returned'||!x)await settled(v,n+1,'instruction after the turn');
  await log('added instruction '+(x?.status||'queued'));
  check(x?.status==='delivered'&&v.rows.at(-1).text.includes('STEERED'),'added instruction result')
 }else{
  await settled(v,n+1,'queued question');check(v.rows.at(-1).text.includes(first),'queued answer')
 }
 check(v.rows.filter(t=>t.prompt===slow).length===1,'owner turn once');
 await until(()=>!running(s)&&s.messages.length>=mine+(steerable?2:4),'own turn finished');
 await passed(8,steerable?'joined a running turn':'queued behind a running turn');
 await barrier(6);
 // The connection drops while a turn runs and a message waits.
 v=await open(theirs());let count=v.rows.length;
 await say(slow);await until(()=>v.run,'turn before the outage');
 if(wayOpen())pickWay('대기열');
 await say(recall);check($$('#pendingQueue .queueRow').length===1,'queued before the outage');
 await barrier(7);await log('cut');
 await until(()=>v.offline&&$('#peerDraft').readOnly,'offline state');
 check($$('#pendingQueue .queueRow').length===1,'queue while offline');
 await until(()=>!v.offline,'connection back');
 await settled(v,count+2,'queue after the outage');
 check(v.rows.at(-1).text.includes(first)&&v.rows.filter(t=>t.prompt===recall).length===count-1,'one answer after the outage '+v.rows.length);
 await passed(6,'connection lost and back, queue sent once');
 await barrier(8);
 // Both computers write to the same conversation at once.
 count=v.rows.length;
 openSession(state.sessions.indexOf(s));await chatMemory.ensure(s);
 const local=s.messages.length,here='No tools. Reply only LOCAL.',there='No tools. Reply only PEER.';
 v=await open(theirs());
 await barrier(9);
 await say(there);openSession(state.sessions.indexOf(s));
 type($('#draft'),here);$('#app [data-go="send"]').click();
 await until(()=>s.messages.length===local+4&&!running(s),'both messages ran');
 for(const text of [here,there])check(s.messages.slice(local).filter(m=>m.me&&m.text===text).length===1,'message ran once');
 await passed(12,'both computers at once, each message once');
 await barrier(10);
 // Stop a turn so its queue stays, then leave it for the next start.
 v=await open(theirs());count=v.rows.length;
 await say(slow);await until(()=>v.run&&wayOpen(),'turn to stop');
 pickWay('대기열');
 await say('Do not open @"check.cjs". '+recall);
 await until(()=>$$('#pendingQueue .queueRow').length===1,'queue to keep');
 await remoteUI.action('cancel');
 await settled(v,count+1,'stopped turn');
 await until(()=>$('[data-go="peer:q:next"]'),'held queue');
 data.rows=v.rows.length;
 await barrier(11);
 data.turns=await whole(s,thread);
 data.childThread=child.run.providerSessionId;check(data.childThread&&data.childThread!==thread,'worker conversation');
 localStorage.setItem(resumeKey,JSON.stringify(data));
 await saved();await barrier(12);
 await log('first '+data.turns+' turns in one provider conversation')
}
