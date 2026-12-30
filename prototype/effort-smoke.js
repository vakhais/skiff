// Used only by tests/native/effort-live.cjs, in a fresh native test window.
// Exercise the picker, the ordinary composer and the durable queue. Do not
// bypass the delegation planner or assign the progress question to a worker.
(async()=>{
 if(desktop.child)return;
 const emit=window.__TAURI__.event.emit,mark=data=>emit('smoke-progress',data);
 const pause=ms=>new Promise(done=>setTimeout(done,ms));
 let viewer=false;
 const box=()=>$(viewer?'#peerDraft':'.liveComposer textarea');
 const errors=[];
 const excerpt=(text,n)=>String(text||'').replace(/file:\/\/[^)\s]+/gi,'[local]').slice(0,n);
 let main;
 let resizeWarnings=0;
 window.addEventListener('error',e=>{
  if(e.message?.startsWith('ResizeObserver loop'))resizeWarnings++;
  else errors.push(e.message+' '+e.lineno)
 });
 window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));
 const crew=()=>(main?.team?.members||[]).map(id=>state.sessions.find(t=>t.uid===id)).filter(Boolean);
 const stateOf=()=>JSON.stringify({...(viewer&&{peer:remoteUI.current()?.crewPhase,orderButtons:document.querySelectorAll('[data-apply="classify"]').length,dialog:ui.modal,restricted:dialog?.textContent?.includes('실행 컴퓨터에서 선택'),blocked:remoteUI.current()?.blocked,active:!!remoteUI.current()?.run,offline:remoteUI.current()?.offline}),status:main?.status,run:main?.run?.phase,team:main?.team?.phase,
  error:main?.team?.error?.slice?.(0,120),workers:crew().map(t=>t.status),queue:main&&queueOf(main).map(i=>i.state),
  notice:$('#notice')?.textContent?.slice(0,110),errors:errors.slice(0,2)}).slice(0,420);
 const ensure=(ok,msg)=>{if(!ok)throw Error(msg+' '+stateOf())};
 async function until(ok,msg,limit=30000){
  for(const end=Date.now()+limit;Date.now()<end;await pause(80))if(await ok())return;
  ensure(false,msg)
 }
 function click(action){
  const button=$('[data-go="'+action+'"]');
  ensure(button&&!button.disabled,'missing '+action);button.click()
 }
 async function say(text){
  const el=box();ensure(el&&!el.disabled&&!el.value,'composer ready');
  el.focus();el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}));click(viewer?'peer:send':'send');
  await until(()=>box()?.value==='','save draft in queue')
 }
 const user=text=>main.messages.find(m=>m.me&&m.text===text);
 const reply=text=>main.messages.find(m=>!m.me&&m.runId&&m.runId===user(text)?.runId);
 const finished=text=>reply(text)&&!reply(text).streaming&&reply(text).text;
 async function inspect(stage,text,choice){
  const m=reply(text);
  ensure(main.messages.filter(v=>v.me&&v.text===text).length===1&&m&&!m.streaming,'one delivery of '+stage);
  await mark({stage,answer:excerpt(m.text,380),outcome:m.outcome||main.run?.phase});
  ensure((m.outcome||main.run?.phase)==='completed','successful '+stage);
  ensure(/[\uac00-\ud7a3]/.test(m.text),'Korean '+stage);
  await mark({diag:true,stage,run:m.runId,...choice})
 }
 try{
  const phase=await sourceApi('local_projects',{action:'restartPhase'});
  const match=/^effort-(codex|claude|antigravity)-(chat|team|full|alternate|owner|viewer)(?:-(team|steer|choice|multi|group|overview(?:-sonnet)?))?$/.exec(phase);
  ensure(match,'unexpected phase');
  const [,provider,kind,during]=match;
  const overview=during?.startsWith('overview'),grouped=during==='group',multi=during==='multi'||grouped;
  viewer=kind==='viewer';
  const paired=viewer||kind==='owner',room=()=>remoteUI.current();
  const barrier=name=>until(async()=>{await pause(250);return (await remoteUI.api('status')).machine===name},name,80000);
  await until(()=>desktop.ready,'native init');await workspaceReady;await refreshRoots();
  await until(()=>hostQueue.on()&&!hostQueue.pending(),'host queue');
  let rows;
  if(viewer){
   const [peer]=Object.keys((await remoteUI.api('status')).peers);
   await remoteUI.refresh();
   const r=remoteUI.rooms().find(r=>r.peer===peer&&r.session&&!r.parent&&r.provider===provider);
   ensure(r&&!localRoots.length,'only the shared sample');
   await remoteUI.view(r);
   await until(()=>room()?.composer?.rev&&!room().offline&&box(),'open on viewer');
   const {id:session,start,composer:c}=room();
   const catalog=await remoteUI.api('rpc',{id:peer,request:{op:'models',session,start,composerRevision:c.rev}});
   rows=modelOptions(catalog,provider,c.model,c.efforts||{},c.effort,c.effortSupport);
  }else{
   const root=localRoots.find(r=>r.name===(overview?'lab.front':'board'));
   ensure(root&&localRoots.length===(overview?4:multi?2:1),'only the temporary sample');
   if(overview){
    const ids=['infra','db','api','front'].map(n=>localRoots.find(r=>r.name==='lab.'+n).id);
    state.repoGroups=[{id:crypto.randomUUID(),ids,name:'Skiff Lab',remoteTeam:true,testCommand:'node verify.mjs'}]
   }
   if(multi){
    const rules=localRoots.find(r=>r.name==='rules');
    ensure(rules,'second sample repository');
    state.repoGroups=[{id:crypto.randomUUID(),ids:[root.id,rules.id],name:'Sample',remoteTeam:true,testCommand:'node verify.cjs'}]
   }
   loadProviders();
   await until(()=>agentProviders.some(p=>p.id===provider&&p.ready),'connected '+provider,60000);
   newAgentChat(provider,root);await until(()=>box(),'composer');
   main=cur();setMode(main,4);render();await save();await hostStore.flush();
   const catalog=await workerModels(provider);
   rows=modelOptions(catalog,provider,modelOf(main),main.efforts||{},main.effort);
  }
  const eligible=rows.filter(r=>r.levels.includes('high')&&r.levels.includes('low'));
  await mark({stage:'catalog',provider,models:eligible.map(r=>r.id)});
  const preferred=(paired&&!during)||kind==='alternate'?{codex:/^gpt-6\.2-sol$/,claude:/^sonnet$/i,antigravity:/^gemini-4-carbon-/}:
   {codex:/^gpt-6\.3-astra$/,claude:/opus-5-6|^opus$/i,antigravity:/^gemini-4-neon-/};
  const row=during==='overview-sonnet'?eligible.find(m=>/^sonnet$/i.test(m.id)):
   (overview&&provider==='claude'&&eligible.find(m=>/fable-5-2|^fable$/i.test(m.id)))||eligible.find(m=>preferred[provider].test(m.id));
  ensure(row,'expected adjustable model unavailable');
  const choiceFor=level=>({model:row.variants?.get(level)||row.id,effort:row.variants?null:level});
  const matches=({model,effort})=>viewer?room().composer.model===model&&(room().composer.effort??null)===effort&&!room().setting:
   modelOf(main)===model&&(main.effort??null)===effort;
  async function graph(level){
   const index=row.levels.indexOf(level);
   ensure(index>=0,'unsupported graph stop');
   const {model,effort}=choiceFor(level);
   click(viewer?'peer:dockModel':'codexModel');
   const buttons=()=>[...document.querySelectorAll('.modelMenu .modelRows [data-model]')];
   const target=()=>buttons().find(b=>b.dataset.model===row.id||[...(row.variants?.values()||[])].includes(b.dataset.model));
   await until(target,'model menu');
   if(target().getAttribute('aria-pressed')!=='true')target().click();
   const graphInput=()=>$('.modelMenu .strength:not([hidden]) input');
   await until(()=>target()?.getAttribute('aria-pressed')==='true'&&graphInput(),'graph');
   const slider=graphInput();
   ensure(Number(slider.max)===row.levels.length-1,'graph stops');
   slider.value=String(index);slider.dispatchEvent(new Event('input',{bubbles:true}));
   await until(()=>matches({model,effort}),'model and effort selection');
   skiffMenus.close(true);await save();await hostStore.flush();
   await mark({stage:'picker',model,effort,level});
   return {model,effort}
  }
  const log=viewer?'#peerLog':'#history';
  const messages=sel=>[...document.querySelectorAll(log+' '+sel)].map(el=>el.textContent.trim());
  const answers=()=>messages('article.reply .markdown');
  async function compare(prompts,steered=[]){
   const questions=messages('article.mine .utter'),instructions=messages('.steered .utter'),results=answers();
   ensure(JSON.stringify(questions)===JSON.stringify(prompts),'prompts in order, without duplicates: '+questions.length);
   ensure(JSON.stringify(instructions)===JSON.stringify(steered),'instructions delivered once');
   ensure(results.length&&results.every(Boolean),'rendered answers');
   ensure(!results.some(s=>/ORDER_(NEXT|ASK)|SKIFF_PASS|EDIT_REPOS/.test(s)),'internal ordering and review stay out of conversation');
   const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([questions,results,instructions])));
   await mark({stage:'rendered',view:viewer?'peer':'owner',turns:results.length});
   await mark({diag:true,final:{session:viewer?room().id:main.uid,digest:[...new Uint8Array(hash)]}});
   if(!viewer)await barrier('Compared')
  }
  const level=row.levels.includes('medium')?'medium':'high';
  if(during){
   ensure(paired,'paired interaction only');
   if(viewer){
    ensure(matches(choiceFor(level)),'matching model and effort on viewer');
    await mark({diag:true,opened:room().id})
   }else{
    await graph(level);await remoteUI.publish(true);await remoteUI.refresh();
    await mark({diag:true,ready:main.uid});await barrier('Ready')
   }
  }
  if(overview){
   const goal='프로젝트 파악해봐';
   const metrics={actions:[],stream:false,worker:false,clock:false,firstText:null,done:null};
   let sent,shown;
   const sample=()=>{
    const timeline=$(log);
    if(!timeline||!messages('article.mine .utter').includes(goal))return;
    const now=Date.now();
    shown??=now;
    const elapsed=now-shown;
    const activity=timeline.querySelector('article.reply .turnActivity');
    const action=activity?.getBoundingClientRect().height?activity.innerText.trim():'';
    if(action!==(metrics.actions.at(-1)?.[1]||''))metrics.actions.push([elapsed,action]);
    metrics.worker||=!!timeline.querySelector('.crewLine')||(!viewer&&!!main.team?.members?.length);
    metrics.clock||=!!timeline.querySelector('[data-turn-start]');
    const answer=timeline.querySelector('article.reply .markdown');
    if(answer?.getBoundingClientRect().height&&answer.innerText.trim()){
     metrics.firstText??=elapsed;
     if(answer.closest('.live'))metrics.stream=true;
     else metrics.done??=elapsed
    }
   };
   const observer=new MutationObserver(sample);
   observer.observe(document.body,{childList:true,subtree:true,characterData:true});
   try{
    if(!viewer){
     ensure(projectFor(main).roots.length===4&&!needsPlanner(main,goal),'main route across four repositories');
     sent=Date.now();await say(goal)
    }
    await until(()=>{
     sample();
     const end=viewer?room()?.rows?.find(t=>t.prompt===goal&&!t.streaming):reply(goal);
     if(end&&!end.streaming&&(end.error||end.outcome==='failed'||end.outcome==='stopped'))throw Error('overview turn did not complete');
     return metrics.done!=null&&end&&!end.streaming
    },'rendered main reply',240000);
    await pause(650);sample();
    metrics.clickToPrompt=sent==null?null:shown-sent;
    metrics.chars=answers().join('').length;
    metrics.clear=!$(log+' .turnActivity');
    metrics.mark=!!$(log+' article.reply .sender .providerMark');
    await mark({diag:true,metrics});
    ensure(!metrics.worker&&metrics.clear&&metrics.chars>0,'main only, activity settled');
    if(!viewer){
     const m=reply(goal);
     ensure((m.outcome||main.run?.phase)==='completed'&&!crew().length,'completed directly');
     await mark({diag:true,stage:'overview',run:m.runId,...choiceFor(level)})
    }
    await compare([goal])
   }finally{observer.disconnect()}
  }else if(during==='steer'){
   const goal='먼저 node check.cjs를 포그라운드로 한 번만 실행하고 끝날 때까지 기다려 줘. 그 뒤 route.txt에 Cedar 한 줄만 저장해 줘. 커밋하지 말고 마지막에 저장한 값만 한국어로 짧게 알려 줘.';
   const edit='정정할게. route.txt에는 Cedar 대신 Bay 한 줄만 저장하고 최종 값도 Bay라고 알려 줘.';
   const live=provider!=='antigravity';
   if(viewer){
    // The owner observed the child's start marker in the actual worktree.
    await barrier('Checking');
    await until(()=>room()?.run&&messages('article.mine .utter').includes(goal)&&$('[data-go="peer:dockWays"]'),'active peer command',9000);
    const target=room().run;
    click('peer:dockWays');
    const options=[...document.querySelectorAll('.selectMenu .menuRows button')];
    const option=name=>options.find(b=>b.textContent===name&&!b.disabled);
    ensure(!!option('바로 반영')===live&&option('대기열'),'provider delivery options: '+options.map(b=>b.textContent).join());
    option(live?'바로 반영':'대기열').click();
    ensure(room().run===target,'original turn still active');
    await say(edit);
    await mark({stage:live?'steer-submitted':'queue-submitted',view:'peer'});
    await until(()=>!room()?.run&&!room().blocked&&answers().length===(live?1:2)&&/Bay/i.test(answers().at(-1)),'peer final result',180000)
   }else{
    await say(goal);
    await until(()=>finished(goal),'initial run',180000);
    if(!live)await until(()=>finished(edit),'follow-up',160000);
    await until(()=>!running(main)&&!queueOf(main).length,'empty queue');
    const check=async(text,stage,resume)=>{
     const m=reply(text);
     ensure(m?.outcome==='completed'||(!m?.outcome&&main.run?.phase==='completed'),'successful '+stage);
     await mark({diag:true,stage,run:m.runId,...choiceFor(level),resume})
    };
    await check(goal,'initial',false);
    if(!live)await check(edit,'queued',true);
    ensure(/Bay/i.test(reply(live?goal:edit).text),'correct value in final answer')
   }
   if(live)await until(()=>messages('.steered .stamp').some(s=>s.includes('실행 중 반영됨')),'delivery visible');
   await compare(live?[goal]:[goal,edit],live?[edit]:[])
  }
  if(kind!=='team'&&!during){
   const q1='오늘은 6월 12일이야. 업무는 Cedar(진행 중, 6월 11일 마감), Bay(진행 중, 6월 12일 마감), Mint(완료, 6월 9일 마감)야. 이미 마감일이 지난 미완료 업무가 뭐야?';
   const q2='그럼 오늘 마감인 미완료 업무까지 포함하면?';
   const q3='처음 말한 업무 중에 이미 완료한 건 뭐였어?';
   const levels=['low','high',row.variants?'medium':null],questions=[q1,q2,q3];
   let thread;
   if(paired){
    if(viewer){
     ensure(matches(choiceFor('low')),'initial low on viewer');
     await mark({diag:true,opened:room().id});
    }else{
     await graph('low');await remoteUI.publish(true);await remoteUI.refresh();
     await mark({diag:true,ready:main.uid});await barrier('Ready');
    }
   }
   for(let i=0;i<(paired?3:2);i++){
    const expected=choiceFor(levels[i]),stage=['first','resume','reset'][i];
    if(!paired||viewer===(i===1)){
     if(!paired||i)await graph(levels[i]);
     await say(questions[i])
    }
    await until(()=>viewer?!room()?.run&&answers().length>i&&answers()[i]&&!room()?.blocked:
     finished(questions[i])&&!running(main),stage+' response',160000);
    await until(()=>matches(expected),stage+' synchronized selection');
    if(!viewer){
     await inspect(stage,questions[i],{...expected,resume:i>0});
     if(!i)thread=threadOf(main);
     ensure(thread&&threadOf(main)===thread,'history across effort change');
    }
    await until(()=>answers()[i]&&(/Cedar/i.test(answers()[i])||i===2),stage+' rendered');
    const answer=answers()[i];
    ensure(i===2?/Mint/i.test(answer):/Cedar/i.test(answer)&&(!i||/Bay/i.test(answer)),stage+' facts');
    if(paired){
     await mark({stage,view:viewer?'peer':'owner',synced:true});
     // The next sender waits for the other screen to render this answer
     // before moving the graph. No coordination messages go into the chat.
     if(!i&&viewer)await barrier('First');
     if(i===1&&!viewer)await barrier('Follow');
    }
   }
   if(paired){
    ensure(answers().length===3,'each turn visible once');
    await compare(questions)
   }
  }
  if(kind==='team'||kind==='full'||during==='team'||during==='choice'||multi){
   // This disposable registry predates project defaults. Select the current
   // automatic policy using the real host API. No test command is configured.
   if(!viewer)for(const project of localRoots.map(r=>r.id)){
    const {rules}=await localHost().command('apply',{action:'policy',project});
    if(!rules.length)await localHost().command('apply',{action:'setPolicy',project,policy:'auto',version:0});
    else ensure(rules.length===1&&rules[0].policy==='auto'&&!rules[0].command,'automatic sample project')
   }
   const goal=multi?'워커 2명으로 다음 두 레포를 하나씩 맡겨 별도 Git 워크트리에서 병렬로 진행해 줘. 첫 번째는 @board 레포의 inbox.txt를 Cedar 한 줄로, badge.txt를 1 한 줄로 바꿔 줘. 두 번째는 @rules 레포의 allowed.txt를 첫 줄 Cedar, 둘째 줄 Bay로 바꿔 줘. 다른 파일은 그대로 두고 레포 간 통합 검사와 커밋, 병합은 Skiff에 맡겨.':
    '워커 2명으로 아래 독립 작업을 나눠서 별도 Git 워크트리에서 병렬로 진행해 줘. 첫 번째는 inbox.txt를 Cedar 한 줄로, 두 번째는 badge.txt를 1 한 줄로 바꿔 줘. 다른 파일은 건드리지 말고 커밋과 병합은 Skiff에 맡겨.';
   const question='지금 어디까지 됐어?';
   const choose=during==='choice';
   // Windows owner: explicit mentions. Mac owner: the main infers both
   // targets from plain text without repository selectors.
   const mention=viewer===mac?'@':'';
   const correction=grouped?'그 작업이 끝나면 두 레포를 함께 수정해 줘. '+mention+'board 레포의 inbox.txt는 Cedar, Bay를 한 줄에 하나씩 적고 badge.txt는 숫자 2 한 줄로 변경해 줘. '+mention+'rules 레포의 allowed.txt는 Cedar, Bay 다음 줄에 Pine을 추가해 줘. 다른 파일은 그대로 둬.':
    (choose?'반영 순서는 내가 선택할게. ':'')+'수정할게. 오늘 마감인 업무 Bay도 목록에 포함해 줘. inbox.txt는 첫 줄에 Cedar, 둘째 줄에 Bay를 적고 badge.txt는 숫자 2 한 줄로 바꿔 줘.';
   if(viewer){
    await until(()=>room()?.blocked&&room().hosted&&room().crewId&&!room().run&&room().crewPhase==='working'&&messages('article.mine .utter').includes(goal),'peer active workers',180000);
    await say(question);
    await until(()=>messages('article.mine .utter').includes(question),'progress question echoed on peer');
    ensure(room().blocked,'edit sent during work');
    await say(correction);
    await mark({stage:'edit-submitted',view:'peer'});
    if(choose){
     await until(()=>$('[data-go="peer:teamReview"]'),'peer order choice',260000);
     click('peer:teamReview');
     const actions=()=>[...document.querySelectorAll('[data-apply="classify"]')];
     await until(()=>actions().some(b=>b.dataset.as==='hold'&&b.getAttribute('aria-pressed')==='true'),'peer sees owner hold',45000);
     const next=actions().find(b=>b.dataset.as==='next');
     ensure(actions().length===2&&next?.closest('.setting')?.textContent.includes(correction),'only queued edit, two meaningful choices');
     next.click();
     await until(()=>ui.modal!=='applies','remote choice accepted',45000);
     await mark({stage:'peer-confirmed'})
    }
    await until(()=>!room()?.blocked&&!room().run&&messages('article.mine .utter').includes(correction)&&answers().length>=3&&answers().at(-1),'peer correction completed',450000)
   }else{
    const original=threadOf(main);
    const choice=during?choiceFor(level):await graph(level);
    await say(goal);
    await until(()=>main.team,'planner');
    if(multi){
     await until(()=>testDecisions.has(main.team)&&$('[data-go="team:allowTest"]'),'approval for two sample repos',120000);
     const a=testDecisions.get(main.team).approval;
     ensure(a.command==='node verify.cjs'&&a.targets.join()===state.repoGroups[0].ids.join(),'only the isolated suite');
     click('team:allowTest')
    }
    await until(()=>{
     ensure(teamBusy(main)&&main.team.phase!=='decision','planner and dispatch');
     return canAskMain(main)&&!running(main)&&crew().some(running)
    },'active workers',180000);
    const team=main.team;
    await mark({stage:'working',phase:team.phase,providers:crew().map(t=>t.provider)});
    ensure(crew().length===2,'two assignments');
    if(!during)await say(question);
    await until(()=>user(question),'question routed',45000);
    ensure(user(question).mainChat&&canAskMain(main),'read-only question during work');
    if(!during)await say(correction);
    await until(()=>queueOf(main).some(x=>x.text===correction),'correction queued');
    await mark({stage:'queued',phase:team.phase,answering:!!reply(question)?.streaming});
    await until(()=>finished(question),'progress reply',180000);
    await inspect('question',question,choice);
    const roster=/\bW\d+\b/i.test(reply(question).text);
    if(choose){
     await until(()=>$('[data-go="team:review"]'),'order choice on execution computer',245000);
     click('team:review');
     const hold=()=>$('[data-apply="classify"][data-as="hold"]');
     await until(()=>hold(),'order hold action');
     ensure(hold().closest('.setting')?.textContent.includes(correction),'only queued correction can be postponed');
     hold().click();
     await until(()=>hold()?.getAttribute('aria-pressed')==='true'||team.phase!=='review','local hold saved');
     await mark({stage:'owner-held'});
     await until(()=>ui.modal!=='applies','peer choice reflected on execution computer',60000)
    }
    await until(()=>{
     if(!choose)ensure(team.phase!=='review'&&!$('[data-go="team:review"]'),'main orders the edit without user input');
     ensure(team.phase!=='failed','successful merge');
     if(grouped){
      ensure(!testDecisions.has(main.team),'no extra command approval');
      ensure(!['failed','interrupted','review'].includes(main.team.phase),'second team progressing');
      return user(correction)&&main.team!==team&&main.team.phase==='done'&&!running(main)
     }
     return finished(correction)&&!running(main)&&!teamBusy(main)
    },'queued edit after merge',400000);
    if(grouped){
     ensure(main.team.multi?.id===user(correction).runId&&main.team.multi.jobs.length===2,'one joint follow-up');
     await mark({diag:true,stage:'correction',run:user(correction).runId,...choice})
    }else{
     await inspect('correction',correction,{...choice,resume:!!original});
     ensure(threadOf(main)&&(!original||threadOf(main)===original),'correction uses the main project conversation');
    }
    ensure(team.phase==='done'&&!team.error&&!user(correction).mainChat,'edit executed as work');
    await until(()=>!queueOf(main).length&&!crew().some(running),'empty queue');
    const summary=main.messages.findLast(m=>m.teamSummary)?.text;
    ensure(summary?.trim()&&/[\uac00-\ud7a3]/.test(summary),'final answer');
    await mark({stage:'done',summary:excerpt(summary,280)});
    ensure(!roster,'no worker IDs in a progress answer')
   }
   // Both windows stay in the same conversation through the independent
   // check. Read only: no prepare, approve, retry, commit or merge from QA.
   let previous='';
   await until(async()=>{
    await pause(400);
    const r=viewer&&room(),call={action:'status'};
    const {applies}=viewer?await remoteUI.api('rpc',{id:r.peer,request:{op:'queue',action:'apply',session:r.id,start:r.start,call}}):
     await localHost().command('apply',{...call,session:main.uid,project:main.localId});
    if(grouped){
     const now=applies.map(a=>[a.kind,a.state,a.policy,a.targets?.length].join('/')).join(',');
     if(now!==previous){previous=now;await mark({stage:'joint',view:viewer?'peer':'owner',now})}
     ensure(applies.every(a=>a.kind==='team'&&!['ready','held'].includes(a.state)),'no partial checkout or held team');
     if(applies.length!==2||!applies.every(a=>a.state==='applied'))return false;
     ensure(applies.every(a=>a.policy==='auto'&&a.targets.length===2),'two automatic joint landings');
     return true
    }
    const team=applies.find(a=>a.kind==='team'),work=applies.find(a=>a.kind==='work');
    const phase=work?.state||'waiting';
    if(phase!==previous){previous=phase;await mark({stage:'follow-up',view:viewer?'peer':'owner',phase,block:work?.block})}
    ensure(!['ready','held'].includes(phase),'follow-up automatic landing '+work?.block);
    if(phase!=='applied')return false;
    ensure(team?.state==='applied'&&work.policy==='auto'&&work.targets[0]?.status==='reviewed'&&!work.left,'separate main review and two landings');
    return true
   },'follow-up landing',150000);
   if(grouped)await until(async()=>{
    await pause(300);
    if(viewer){
     const r=room(),{team}=await remoteUI.api('rpc',{id:r.peer,request:{op:'queue',action:'team',session:r.id,start:r.start}});
     return team?.state==='complete'&&!r.blocked&&!r.run&&r.rows.some(t=>t.prompt===correction&&t.crewId===team.run)&&
      $('#peerLog [data-key="reply-'+team.report+'"] .markdown')?.textContent
    }
    const {state,result}=await localHost().command('multi',{id:main.team.multi.id});
    return state==='complete'&&result.summary&&!running(main)&&main.messages.some(m=>m.teamPlan&&m.crewId===main.team.crewId)&&
     main.messages.some(m=>m.text===result.summary&&!m.streaming)
   },'second summary in original conversation',50000);
   else await until(()=>$(viewer?'#peerLog':'#history')?.textContent.includes('자동 반영 완료'),'follow-up result on the edited answer',15000);
   await mark({stage:'landing',view:viewer?'peer':'owner',shown:true});
   if(during)await compare([goal,question,correction])
  }
  if(resizeWarnings){
   const measure=()=>[$(viewer?'#peerLog':'#history'),box()].map(el=>{const b=el.getBoundingClientRect();return [b.width,b.height,b.top]});
   const first=measure(),before=resizeWarnings;await pause(600);
   await mark({stage:'layout',resizeWarnings,stable:JSON.stringify(first)===JSON.stringify(measure())});
   ensure(first.every(([w,h])=>w>0&&h>0)&&before===resizeWarnings&&JSON.stringify(first)===JSON.stringify(measure()),'layout must settle')
  }
  ensure(!errors.length,'window errors');
  await save();await hostStore.flush();
  await emit('smoke-result','passed')
 }catch(e){await emit('smoke-result',String(e.message||e))}
})();
