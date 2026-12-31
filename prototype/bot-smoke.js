// Only bundled by tests/native/build.cjs BOT. All records belong to a new fixture.
(async()=>{
 const emit=window.__TAURI__.event.emit;
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const check=(ok,label)=>{if(!ok)throw Error(label)};
 const progress=(stage,data={})=>emit('smoke-progress',{stage,...data});
 const fill=(el,value)=>{el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}))};
 const room=()=>remoteUI.botRoom()||remoteUI.current();
 const profilesToUse=[['codex','gpt-6.2-sol'],['claude','haiku'],['antigravity','gemini-4-neon-high']];
 let stage='startup',live=false;
 async function wait(name,test){
  stage=name;
  const until=Date.now()+(live?112000:16500);
  while(Date.now()<until){
   if(test())return;
   await pause(80)
  }
  const r=room();
  throw Error(name+' timeout '+JSON.stringify({rows:r?.rows?.length,busy:!!r?.run,off:!!r?.offline,issue:$('#botProblem')?.textContent?.slice(0,70),toast:$('.toast')?.textContent?.slice(0,70)}))
 }
 async function ready(t){
  await wait('mount',()=>liveBots.matches(t,room())&&room().rows&&!room().offline);
  check(!!$('#botDraft')&&!$('#peerDraft'),'local editor')
 }
 const turn=async(count,allowError=false)=>{
  await wait('turn '+count,()=>room()?.rows?.length>=count&&!room().run&&!room().rows.at(-1).streaming);
  const r=room(),last=r.rows.at(-1);
  check(r.rows.length===count,'duplicate turn');
  if(!allowError&&last.error)throw Error('turn error '+String(last.error).slice(0,95));
  if(!allowError){
   // A receipt may be formatted as inline code. Compare the displayed word.
   const word=last.text?.match(/\bsk[a-f0-9]{8}\b/i)?.[0]||last.text?.trim().replace(/^[`*]+/,'').slice(0,6);
   check(word&&$('#peerLog').textContent.includes(word),'reply missing in UI')
  }
  return last
 };
 async function send(prompt){
  const t=currentThread();
  fill($('#botDraft'),prompt);
  await Promise.all([sendBot(),sendBot()]);
  check(t.draft===''&&!t.outgoing,'send rejected '+($('#botProblem')?.textContent||$('.toast')?.textContent||'').slice(0,70))
 }
 async function flush(){await save();await hostStore.flush();await remoteUI.flushPending()}
 async function checkGrants(first){
  // Only the offline restart fixture. Exercise the existing settings form,
  // including automatic save, instead of writing serialized profiles.
  botAction('botEdit');
  const p=profiles[ui.bot];
  const others=profiles.filter(other=>other!==p).map(other=>[other.deviceTools,other.workerLimit]);
  for(const [name,initial,on] of [['botDeviceTools',1,0],['botWorkers',0,2]]){
   const field=$('#botProfile [data-select="'+name+'"]');
   check(field&&field.selectedIndex===(first?initial:on),'saved bot setting '+name);
   field.selectedIndex=first?on:initial;
   field.dispatchEvent(new Event('change',{bubbles:true}));
  }
  check(p.deviceTools===!first&&p.workerLimit===(first?2:0),'applied bot settings');
  check(JSON.stringify(profiles.filter(other=>other!==p).map(other=>[other.deviceTools,other.workerLimit]))===JSON.stringify(others),'other bot changed');
  await flush();
  await progress(first?'owner bot settings saved':'bot settings restored to defaults');
  botAction('botPanel',0)
 }
 function make(provider,model,project=false,alert=''){
  botAction('botAdd');
  const form=$('#botProfile');
  form.elements.name.value='Test '+provider;
  form.querySelector('[data-select="botModel"]').selectedIndex=providerOrder.indexOf(provider);
  form.elements.agentModel.value=model;
  const receipt='ack'+crypto.randomUUID().slice(0,8),rule='The receipt word is '+receipt+'.';
  form.elements.prompt.value=project?'Only read the file requested in the current project. Do not modify files, delegate work or use the network.':
   'BOT_RULE_'+provider+': No tools or file access. '+(provider==='claude'?'':rule);
  form.elements.memory.value='BOT_MEMO_'+provider+': '+(provider==='claude'?rule:'Disabled.');
  form.elements.useMemory.checked=provider==='claude';
  if(alert)form.elements.prompt.value='BOT_RULE_'+provider+': Do only the requested step, never delegate, modify files or use the network.';
  const options=[...form.querySelectorAll('[name="botLink"]')];
  if(alert)for(const item of options)item.checked=false;
  const link=alert?options.find(el=>el.dataset.name==='sample-'+provider):options[0];
  check(link&&!link.disabled,'registered project');
  link.checked=true;
  storeBot(form);
  check(currentThread().home&&profiles[ui.bot].name==='Test '+provider,'creation');
  return {t:currentThread(),receipt}
 }
 async function extraChecks(paired){
  const bot=profiles.findIndex(p=>p.name==='Test codex'),p=profiles[bot];
  liveBots.chooseLink(p.projectLinks[0]);
  const t=currentThread();
  check(t.bot===bot&&t.projectHome&&t.projectLink.root===p.projectLinks[0].root,'project target');
  await ready(t);
  await send('워커 5명으로 나눠줘 [split]');await turn(1);
  await send('[ask]');await wait('approval',()=>room()?.pending?.size===1);
  check(!!$('.peerRequest'),'approval not shown');
  check(waitingChats().some(r=>r.key===room().key&&r.kind==='승인 대기'),'bot missing in inbox');
  const other=()=>remoteUI.rooms().find(r=>r.peer&&r.projectHome&&r.botName===p.name);
  const back=async()=>{openThread(threads.indexOf(t));await ready(t)};
  if(!paired){
   const key=room().key;
   openThread(homeId(bot));await ready(currentThread());
   await wait('inbox from home',()=>waitingChats().some(r=>r.key===key&&r.go==='thread:'+threads.indexOf(t)));
   perform(waitingChats().find(r=>r.key===key).go);
   await ready(t);await wait('request after opening from inbox',()=>room()?.pending?.size===1)
  }
  if(paired){
   await remoteUI.refresh();
   const r=other();check(r?.repo,'missing project conversation');
   await wait('peer inbox',()=>waitingChats().some(row=>row.key===remoteUI.keyOf(r)&&row.kind==='승인 대기'));
   perform(waitingChats().find(row=>row.key===remoteUI.keyOf(r)).go);
   await wait('remote approval',()=>room()?.pending?.size===1&&$('.peerRequest'));
   check($('#peerHost')?.textContent===r.host&&$('.botInfo')&&$('#peerTasks [data-go^="peer:room:"]'),'owner and sibling topics')
  }
  await remoteUI.action('answer:'+room().pending.keys().next().value+':decline');
  await turn(2,true);
  if(paired){await back();await turn(2,true)}
  await wait('no resolved request',()=>!waitingChats().length);
  await progress('waiting bot in inbox and cleared once',{paired});
  await send('[until:never]');await wait('stop action',()=>room()?.run&&room().rows.length===3&&$('[data-go="peer:cancel"]'));
  if(paired){
   await remoteUI.view(other());
   await wait('remote stop',()=>room()?.run&&room().rows.length===3&&$('[data-go="peer:cancel"]'))
  }
  await remoteUI.action('cancel');check((await turn(3,true)).error,'did not stop');
  if(paired){await back();check((await turn(3,true)).error,'owner stopped')}
  await progress('project, approval and stop',{paired});
  const links=p.projectLinks;
  p.projectLinks=[];await flush();await remoteUI.refresh();await back();
  check(room().blocked&&room().rows.length===3&&$('[data-go="botSend"]').disabled,'unlinked transcript');
  p.projectLinks=links;await flush();await remoteUI.refresh();await back();
  check(!room().blocked&&room().rows.length===3,'relinked transcript');
  await progress('unlinked and linked again');
  const id=state.routines.length;
  state.routines.push({uid:crypto.randomUUID(),bot,botId:p.shareId,name:'Sample',time:'00:00',instruction:'ROUTINE_RUN',scheduleState:'draft',enabled:false});
  await botAction('runRoutine',id);
  await turn(1);
  check(currentThread().runId&&currentThread().routineId===state.routines[id].uid&&currentThread().uid!==t.uid,'manual run identity');
  await progress('manual run in separate conversation')
 }
 try{
  const phase=await sourceApi('local_projects',{action:'restartPhase'});
  live=phase.includes('-live-');
  const alert=/^bot-(clock|answer)-(question|approval)-/.exec(phase)?.[2];
  const paired=phase.endsWith('-paired'),first=phase.startsWith('bot-local-')||phase.startsWith('bot-clock-');
  await wait('desktop',()=>desktop.ready);
  await refreshRoots();
  const st=await remoteUI.refresh();
  check(st.botSync&&!!st.computer===(paired&&!first),'unrequested sharing');
  check(profiles===state.botProfiles&&threads===state.botThreads,'profile references');
  if(phase.startsWith('bot-clock-')){
   check(st.routineSync===1&&!st.schedules.length,'unarmed profile');
   const due=new Date((Math.floor((Date.now()+(paired?40000:22000))/60000)+1)*60000);
   const stamp=dayStamp(due)+' '+due.toTimeString().slice(0,5);
   for(const [provider,model] of profilesToUse){
    const {t,receipt}=make(provider,model,false,alert);await ready(t);
    const relay=phase.includes('-relay-');
    const project=alert?relay||alert==='approval':provider==='codex';
    if(project){
     liveBots.chooseLink(profiles[t.bot].projectLinks[0]);await ready(currentThread())
    }
    const tool={codex:'skiff_ask_user',claude:'AskUserQuestion',antigravity:'ask_question'}[provider];
    const task=alert==='question'?'Use the built-in '+tool+' tool now to ask me exactly one required question: which label do I choose, Alpha or Beta? Use those two labels as options. Do not choose for me or ask as ordinary chat text. Wait for my answer and then return only my chosen label. Do not call any other tool.':
     alert==='approval'?'Use the command execution tool once to run exactly: node check.cjs (no arguments or wrappers). Wait for user approval. Report only the code printed by this command. No other commands, tools or file reads. Do not retry.':
      'Reply with ONLY the receipt word from your bot instructions. Do not use tools.';
    const draft=stamp+'에 '+(live||!alert?task:relay?'[bot-question] [bot-relay] [ask]':alert==='question'?'[bot-question]':'[ask]');
    fill($('#botDraft'),draft);
    $('#botDraft').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    await wait('schedule preview '+provider,()=>!!$('#routine'));
    const form=$('#routine');
    check(form.elements.routineRepeat.value==='once'&&form.elements.routineDate.value===dayStamp(due),'parsed day');
    check(form.elements.time.value===stamp.slice(-5)&&form.elements.armed.checked,'parsed clock');
    check(!room().run&&!room().rows.length&&currentThread().draft===draft,'preview sent to model');
    form.elements.routineName.value=(alert||'Clock')+' '+provider;
    const save=async()=>{
     $('#routine button[type=submit]').click();
     await wait('save clock '+provider,()=>!$('#routine')||!$('#routineError')?.hidden);
     check(!$('#routine'),'save clock '+$('#routineError')?.textContent);
     await flush()
    };
    await save();
    const row=state.routines.at(-1);
    check(!currentThread().draft&&row.scheduleState==='active'&&!!row.projectLink===project,'saved target');
    if(project&&alert){
     const test=state.routines.filter(r=>r.name?.startsWith(alert+' '));
     check(row.projectLink?.name==='sample-'+provider&&new Set(test.map(r=>r.projectLink?.root)).size===test.length,'project isolation '+provider+' got '+row.projectLink?.name+' in '+test.map(r=>r.projectLink?.name))
    }
    check(remoteUI.scheduleStatus().schedules.find(s=>s.id===row.uid)?.next===due.getTime(),'daemon clock');
    if(!alert&&provider==='codex'){
     for(const pause of [true,false]){
      fill($('#botDraft'),row.name+' 루틴 '+(pause?'일시정지해줘':'재개해줘'));
      await sendBot();check($('#routine')?.elements.armed.checked===!pause,'pause control');
      await save();
      check(remoteUI.scheduleStatus().schedules.some(s=>s.id===row.uid)===!pause,'pause state')
     }
    }
    await progress('armed',{provider,model,due:due.getTime(),receipt})
   }
   await flush();
   if(paired)await remoteUI.publish(true);
   check(!threads.some(t=>t.scheduledAt),'early run');
   await progress('close-requested');
   $('.appbar [data-go="winClose"]').click();
   return
  }
  if(phase.startsWith('bot-answer-')){
   const relay=phase.includes('-relay-');
   for(const [provider] of profilesToUse)for(const peer of relay?[false,true]:[paired&&((provider==='claude')===(alert==='approval'))]){
    const entry=()=>remoteUI.rooms().find(r=>r.bot&&!!r.peer===peer&&r.name===(relay?'question':alert)+' '+provider);
    await wait('notification catalog '+provider,()=>entry()?.daemonWait);
    const key=remoteUI.keyOf(entry());
    await wait('notification inbox '+provider,()=>waitingChats().some(r=>r.key===key));
    await notices.open(key);
    await wait('pending card '+provider,()=>room()?.key===key&&room()?.pending?.size===1&&$('.peerRequest'));
    const [id,{a}]=room().pending.entries().next().value;
    check(alert==='question'?a.questions?.length===1:a.kind==='command','wrong action '+provider+' '+a.kind);
    if(alert==='question'){
     fill($('#peerQ'+id+'-0'),'Beta');
    }else{
     // Never approve model-generated variations or additional shell syntax.
     const cmd=String(a.command||'').trim();
     check(live?/^(?:(?:"[^"]*\\(?:powershell|pwsh)\.exe"|(?:pwsh|powershell)(?:\.exe)?|\/bin\/(?:ba|z)?sh) (?:-Command|-lc) )?(?:node check\.cjs|'node check\.cjs'|"node check\.cjs")$/i.test(cmd):cmd==='node a.js','unexpected command '+provider+' '+cmd.slice(0,90))
    }
    await remoteUI.action('answer:'+id+':'+(alert==='question'?'reply':'accept'));
    if(relay&&alert==='question')await wait('delivered '+provider,()=>!room()?.pending?.has(id));
    else{
     const last=await turn(1);
     if(alert==='question')check(/beta/i.test(last.text),'reply lost '+provider)
    }
    await progress('continued',{provider,peer,key});
   }
   await flush();
   return emit('smoke-result','passed')
  }
  if(phase.startsWith('bot-wake-')){
   check(st.schedules.length===3&&st.schedules.every(s=>s.next===null&&!s.waiting),'one-shot still pending');
   for(const [provider,model] of profilesToUse){
    const bot=profiles.findIndex(p=>p.name==='Test '+provider);
    const runs=threads.filter(t=>t.bot===bot&&t.scheduledAt);
    check(runs.length===1&&runs[0].latest?.status==='완료','restored receipt '+provider);
    const t=runs[0];
    botAction('routines');
    const open=$('[data-go="thread:'+threads.indexOf(t)+'"].routineLast');
    check(open&&open.textContent.includes('완료'),'missing last run');
    open.click();
    await ready(t);
    const reply=await turn(1);
    check(room().provider===provider&&room().model===model&&!!t.projectLink===(provider==='codex'),'restored scope');
    check(!reply.prompt.includes('BOT_RULE_')&&!reply.prompt.includes('BOT_MEMO_'),'private prompt');
    openThread(homeId(bot));await ready(currentThread());
    check(!room().rows.length,'home received schedule command');
    await progress('recovered',{provider})
   }
   await flush();
   return emit('smoke-result','passed')
  }
  if(phase.startsWith('bot-project-')){
   for(const [provider,model] of profilesToUse){
    const {t}=make(provider,model,true);await ready(t);
    const p=profiles[t.bot],index=state.routines.length;
    const read=/Windows/.test(navigator.userAgent)?'Get-Content -LiteralPath readme.txt -Raw':'cat readme.txt';
    state.routines.push({uid:crypto.randomUUID(),bot:t.bot,botId:p.shareId,name:'Project read',time:'09:00',
     instruction:'Read readme.txt at the project root. If using a shell use exactly this command on its own line.\n'+read+'\nReply only with the full contents of that single line.',
     projectLink:p.projectLinks[0],scheduleState:'draft',enabled:false});
    await botAction('runRoutine',index);
    await wait('project read',()=>room()?.pending?.size||room()?.rows?.[0]&&!room().run&&!room().rows[0].streaming);
    if(room().pending?.size){
     // Only this opt-in, freshly created fixture. Anything else must fail.
     const [key,{a}]=room().pending.entries().next().value;
     const reads=[read,read.replace('readme.txt',read.startsWith('cat ')?'./readme.txt':'.\\readme.txt')];
     check(room().botThread?.runId&&!room().peer&&a.kind==='command'&&reads.includes(a.command)&&
      a.outside===false&&a.escalate===false&&!a.cwd&&!a.network&&a.extra?.length===0,'unexpected fixture read '+[a.kind,reads.includes(a.command),!!a.cwd,a.outside,a.escalate,!!a.network,a.extra?.length].join('/'));
     await remoteUI.action('answer:'+key+':accept');
     await progress('approved one fixture read',{provider})
    }
    const reply=await turn(1),run=currentThread();
    check(run.runId&&run.projectLink?.root===p.projectLinks[0].root&&room().repo&&room().provider===provider,'manual scope');
    const marker=reply.text.match(/sample-[a-f0-9]{16}/i)?.[0];
    check(marker,'missing project marker '+provider);
    await progress('manual read',{provider,marker});
    openThread(threads.indexOf(t));await ready(t);
    check(!room().rows.length,'manual run leaked into home')
   }
   await flush();
   return emit('smoke-result','passed')
  }
  if(first){
   check(!threads.some(t=>t.messages.length||t.live||t.runId),'created a fake run');
   threads[homeId(0)].draft='PRIVATE_DRAFT';
   threads[homeId(0)].messages=[{time:'08:00',text:'OLD_LOCAL_ONLY'}];
   await flush()
  }else{
   const old=threads[homeId(0)];
   check(old.draft==='PRIVATE_DRAFT'&&old.messages[0].text==='OLD_LOCAL_ONLY','old record');
   openThread(homeId(0));await ready(old);
   check($('#botDraft').value===old.draft&&$('.botPrior')?.open&&$('.botPrior').textContent.includes('OLD_LOCAL_ONLY')&&!room().rows.length,'local archive');
   if(!paired&&!live){
    const saved=threads.filter(t=>t.name==='Legacy result');
    const r=state.routines[0],t=saved[0];
    check(saved.length===1&&r.scheduleState==='draft'&&r.enabled&&!r.instruction&&t.runId&&t.routineId===r.uid,'legacy routine');
    check(t.draft==='PRIVATE_DRAFT'&&t.messages[0].text==='OLD_LOCAL_ONLY'&&!t.live&&!t.roomId,'legacy run');
    await progress('upgraded indexed routine, record and draft')
   }
   if(paired)await wait('peer catalog',()=>remoteUI.rooms().some(r=>r.peer&&r.bot))
  }
  await progress(first?'fresh profile':'daemon restarted');
  for(const [provider,model] of profilesToUse){
   const name='Test '+provider;
   await progress(provider+' start');
   if(first){
    const {t,receipt}=make(provider,model);await ready(t);
    check(room().model===model&&room().provider===provider,'provider selection');
    const nonce=crypto.randomUUID().slice(0,8);
    // Keep the first-turn output instruction scoped to this turn. The
    // second turn must recall the sample itself, without seeing it again.
    const prompt='The sample color label for this conversation is code '+nonce+'. Remember that label for my next question. Do not use files or tools. For this first reply only, return just the receipt word from your bot instructions.';
    const input=$('#botDraft');fill(input,prompt);
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}));
    await pause(180);
    check(t.draft===prompt&&!room().run&&!t.outgoing,'IME');
    await send(prompt);
    const last=await turn(1);
    check(last.prompt===prompt&&!$('#peerLog').textContent.includes('BOT_RULE_'),'prompt isolation');
    if(live)check(last.text.toLowerCase().includes(receipt),'instruction mismatch '+provider);
    fill($('#botDraft'),'draft '+provider);
    await progress(provider+' first reply',{model,botMemo:provider==='claude'})
   }else{
    const i=profiles.findIndex(p=>p.name===name);
    check(i>=0&&profiles[i].agentModel===model,'profile missing');
    openThread(homeId(i));const t=currentThread();await ready(t);
    check($('#botDraft').value==='draft '+provider&&room().rows.length>=1,'draft or reply missing');
    if(paired){
     const peer=remoteUI.rooms().find(r=>r.peer&&r.bot&&r.name===name);
     check(peer,'missing peer '+provider);
     await remoteUI.view(peer);
     await wait('remote mount',()=>room()?.rows&&$('#peerDraft')&&!$('#peerDraft').readOnly);
     check(!$('#botDraft')&&!$('#peerDraft').value,'remote draft exposure');
     check($('#peerTasks')?.textContent.includes('기본 대화')&&$('.botComposer .dockLocation #peerHost'),'remote bot layout')
    }
    const current=room(),code=current.rows[0].prompt.match(/code ([0-9a-f]{8})/)[1];
    check(current.rows.length===1&&current.provider===provider&&!$('#peerLog').textContent.includes('BOT_RULE_'),'remote history');
    const query='What was the sample color label I gave you in my first message? Reply with its eight characters only. No tools.';
    if(paired){fill($('#peerDraft'),query);await remoteUI.action('send')}
    else await send(query);
    const last=await turn(2);
    check(last.prompt===query,'follow-up prompt mismatch '+provider);
    if(live)check(last.text.toLowerCase().includes(code),'missing recalled label '+provider);
    await progress(provider+' resume',{source:paired?'peer':'local',recall:live,rows:current.rows.length})
   }
  }
  if(first&&paired)await remoteUI.publish(true);
  if(!paired&&!live)await checkGrants(first);
  if(!first&&paired)for(const [provider] of profilesToUse){
   openThread(homeId(profiles.findIndex(p=>p.name==='Test '+provider)));
   await ready(currentThread());await turn(2);
   check($('#botDraft').value==='draft '+provider,'peer erased draft');
   await progress(provider+' mirrored on owner')
  }
  if(!first&&!live){openThread(homeId(profiles.findIndex(p=>p.name==='Test codex')));await extraChecks(paired)}
  await flush();
  await emit('smoke-result','passed')
 }catch(e){await emit('smoke-result',stage+' '+String(e).slice(0,170)+' '+String(e.stack).split('\n').slice(0,3).join(' '))}
})();
