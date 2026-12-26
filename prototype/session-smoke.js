'use strict';
// A real invitation form and two separate native WebViews. File barriers carry
// only the one-use invite and step names. After pairing we never force a list
// refresh on the observer. All assertions read the currently mounted explorer.
async function catalogSmoke({s,root,provider,name,other,log,check,until}){
 const receive=async()=>{
  let value;
  await until(async()=>!!(value=await sourceApi('local_projects',{action:'fixtureCatalog'})),'fixture input');
  return value
 };
 const barrier=async step=>{await log('barrier '+step);check(await receive()===step,'step '+step)};
 const stamp=event=>log(event+' '+Date.now());
 const project=title=>$$('.liveProjects .projectLink').find(el=>el.title===title);
 const entries=(area='.liveProjects')=>$$(area+' .sessionEntry[data-go^="peer:room:"]');
 const row=(title,area)=>entries(area).find(el=>el.querySelector('.sessionLine .cut')?.textContent===title);
 const found=async(fn,label)=>{
  const start=performance.now();
  while(!fn()&&performance.now()-start<10000)await new Promise(r=>setTimeout(r,35));
  check(fn(),label+' (no manual refresh)')
 };
 const writeTurn=(t,title)=>{
  const runId=crypto.randomUUID();
  setMode(t,2);t.name=title;t.awaitingTitle=false;t.draft='draft-'+name;
  t.messages.push({me:true,text:'Q '+title,time:'09:20',runId},
   {text:'**A** '+title,time:'09:21',runId,elapsedMs:23000,model:providerIndex(t.provider),outcome:'completed'})
  const activity=t.messages.at(-1).activity=Array.from({length:6},(_,i)=>({
   id:crypto.randomUUID(),command:'private-check-'+i,status:'completed',exitCode:i===0?1:0
  }));
  if(title.endsWith(' added'))activity.push({...activity[0],id:crypto.randomUUID(),exitCode:0})
 };
 const reveal=async(title,id)=>{
  check(row(title)?.querySelector('.mark-'+id),'explorer mark '+id);
  row(title).click();
  await found(()=>$('#peerLog .markdown')?.textContent.includes('A '+title),'history '+id);
  const line=$('#peerLog .sender');
  check($('#peerDraft').placeholder.includes(providerNames[id])&&$('#peerDraft').ariaLabel.includes(providerNames[id]),'input recipient '+id);
  check(line?.querySelector('.mark-'+id)&&line.textContent.includes(providerNames[id])&&
   line.querySelector('b')?.title==='23초 작업 완료'&&line.querySelector('time')?.textContent==='09:21'&&
   line.querySelector('.copy')&&$('#peerLog .mine .stamp')?.textContent==='09:20','reply mark, time, copy '+id);
  check($('#peerLog .mine .utter').textContent==='Q '+title&&!$('#peerDraft').value,'wrong message or leaked draft');
  check($('#peerLog .utter').getBoundingClientRect().left>line.getBoundingClientRect().left,'right user bubble');
  const expected=title.endsWith(' added')?'재검사 통과 1건':'미해결 명령 1건';
  await found(()=>$('#peerTasks')?.textContent.includes(expected),'paired '+expected);
  check(!$('#peerTasks').textContent.includes('private-check-'),'command text must stay at origin');
  for(const action of ['dockAdd','dockModes','dockModel','send'])
   check($('.compFoot [data-go="peer:'+action+'"]'),'paired composer '+action);
  $('.compFoot [data-go="peer:dockAdd"]').click();
  check(['peer:dockPick','peer:tool:files','peer:dockMark'].every(go=>$('.selectMenu [data-go="'+go+'"]')),'additions in paired composer');
  skiffMenus.close()
 };
 const old='Original '+other,existing=other+' existing',fresh=other+' added';
 state.repoGroups=[{id:crypto.randomUUID(),name:'Original '+name,ids:[root.id]}];
 writeTurn(s,name+' existing');
 initRun(s);s.run.context={model:modelOf(s),used:3200,limit:16000};
 await save();await hostStore.flush();
 const archived=crypto.randomUUID();
 newAgentChat(provider,root,archived);writeTurn(cur(),name+' archive');
 await save();await hostStore.flush();
 check(await conversations.archive(cur(),false),'archive before pairing');
 const secret=crypto.randomUUID();
 await remoteUI.makePrivate(secret);newAgentChat(provider,root,secret);writeTurn(cur(),name+' private');
 await save();await hostStore.flush();
 openSession(state.sessions.indexOf(s));
 await remoteUI.action('enable');check($('#inviteCode')?.value,'sharing form');leaveSettings();
 await log('listening');
 const invitation=await receive();
 await remoteUI.action('add');
 const input=$('#peerCode');input.value=invitation;input.dispatchEvent(new Event('input'));
 await stamp('join');$('#peerConnect').click();
 await found(()=>$('#peerRooms [data-peer-row]'),'join form');
 await stamp('joined');await log('paired form');leaveSettings();
 await found(()=>project(old)&&row(existing)&&row(other+' archive','.conversationArchive'),'existing project, conversation and archive');
 await stamp('existing');
 check(!row(other+' archive')&&!remoteUI.rooms().some(t=>t.peer&&t.name===other+' private'),'archive/private isolation');
 await reveal(existing,provider);
 const peer=remoteUI.current().peer;
 browserComputer.action('choose');
 check(!$('[data-go="webComputer:device:browser:'+peer+'"]').closest('details').open,'advanced choices should be folded');
 $('[data-go="webComputer:device:browser:"]').click();
 browserComputer.action('choose');
 $('[data-go="webComputer:keep:browser"]').click();
 check(browserComputer.selected()?.peer===''&&!browserComputer.selected('shell')&&!browserComputer.selected('sql'),'keep browser alone');
 check($('[data-go="webComputer:release:browser"]'),'saved browser choice');
 $('[data-go="webComputer:release:browser"]').click();
 $('[data-go="webComputer:default:browser"]').click();
 check(!browserComputer.selected(),'restore conversation computer');
 await log('command outcome, private details and independent browser selection verified');
 await barrier('history');
 const remote=remoteUI.current(),draftBox=$('#peerDraft'),originalModel=modelOf(s);
 const control=key=>$('.compFoot [data-go="peer:'+key+'"]');
 // Measure the real mounted component, including its container queries.
 const app=$('#app'),chat=draftBox.closest('.chat'),bar=chat.querySelector('.compFoot');
 const measure=label=>{
  const edge=bar.getBoundingClientRect();
  check(edge.width&&bar.scrollWidth<=bar.clientWidth+1,'dock overflow '+label);
  for(const button of bar.querySelectorAll('button')){
   const b=button.getBoundingClientRect();
   check(b.width>=24&&b.left>=edge.left-1&&b.right<=edge.right+1,'button bounds '+label+' '+button.dataset.go)
  }
  check(draftBox.clientWidth&&draftBox.getBoundingClientRect().bottom<=edge.top+1,'editor overlaps actions '+label)
 };
 const saved=[app.style.width,app.style.height,chat.style.flex];
 try{
  for(const [w,h] of [[1366,820],[1440,900],[1920,1080],[2560,1440]]){
   app.style.width=w+'px';app.style.height=h+'px';measure(w+'x'+h)
  }
  for(const w of [280,320,420,540]){
   chat.style.flex='0 0 '+w+'px';measure(w)
  }
 }finally{[app.style.width,app.style.height,chat.style.flex]=saved}
 const choice=label=>$$('.selectMenu .menuRows button').find(b=>b.textContent.startsWith(label));
 check(remote.composer.mode===2&&remote.composer.cap===4&&$('#contextUse').textContent.includes('20%'),'owner mode, cap and measured context');
 draftBox.value='한글 입력';draftBox.dispatchEvent(new Event('input'));
 draftBox.dispatchEvent(new Event('compositionstart'));
 const ime=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});
 draftBox.dispatchEvent(ime);draftBox.dispatchEvent(new Event('compositionend'));
 check(!ime.defaultPrevented&&draftBox.value==='한글 입력','IME enter sent text');
 control('dockAdd').click();choice('파일 선택').click();
 await found(()=>choice('docs'),'project picker');choice('docs').click();
 await found(()=>choice('참조 파일.txt'),'folder picker');choice('참조 파일.txt').click();
 const contents=draftBox.value;
 check(contents.includes('@"docs/참조 파일.txt"')&&contents.includes('한글 입력'),'peer file reference');
 draftBox.setSelectionRange(1,3);
 control('dockModes').click();
 check(choice('전체 액세스')?.disabled&&choice('전체 액세스').textContent.includes(remote.host),'explicit cap and execution host');
 choice('자동 승인').click();
 await found(()=>!remote.setting&&control('dockModes').textContent.includes('자동 승인'),'select automatic');
 control('dockModes').click();choice('계획 먼저').click();
 await found(()=>!remote.setting&&remote.composer.plan&&control('dockModes').textContent.includes('계획 먼저'),'select planning');
 const initial=remote.composer.model;
 control('dockModel').click();
 await until(()=>remote.models?.length||!$('.selectMenu'),'host models');
 const otherModel=remote.models?.find(m=>m.id!==initial);
 check(otherModel&&choice(otherModel.name),'model options on execution computer');
 const buttons=$$('.selectMenu .menuRows button');
 const option=buttons.find(b=>b.getAttribute('aria-selected')==='false'&&!b.disabled);
 option.click();
 await found(()=>!remote.setting&&remote.composer.model!==initial,'change host model');
 const firstList=remote.models;
 control('dockModel').click();
 await until(()=>remote.models!==firstList&&$('.selectMenu .menuRows [aria-selected="true"]'),'reopen host models');
 check(JSON.stringify(remote.models)===JSON.stringify(firstList),'inconsistent model options');
 skiffMenus.close();
 await found(()=>modeOf(s)===4&&planSessions.has(s.uid)&&modelOf(s)!==originalModel,'other viewer changed owner settings');
 check(!$('#contextUse')&&draftBox===$('#peerDraft')&&draftBox.value===contents&&draftBox.selectionStart===1&&draftBox.selectionEnd===3,'model, IME and selection preservation');
 check(!remote.run&&remote.rows.length===1&&s.draft==='draft-'+name,'no new turns or shared drafts');
 await barrier('settings');
 // The owner switches back while its own viewer still has a draft open.
 setMode(s,2);s.agentModel=originalModel;planSessions.delete(s.uid);await save();
 await found(()=>remote.composer.mode===2&&!remote.composer.plan&&remote.composer.model===initial&&
  control('dockModes').textContent.includes('승인 요청')&&!control('dockModes').textContent.includes('계획 먼저'),'owner updates paired controls');
 check(draftBox===$('#peerDraft')&&draftBox.value===contents,'owner update lost peer text');
 await log('composer: execution host, file, IME, model, mode, plan, context and independent draft');
 await barrier('owner');
 await found(()=>remote.offline&&remote.hosted&&!draftBox.readOnly&&control('send')&&draftBox.value===contents,'offline queue preserves the draft');
 setMode(s,4);planSessions.add(s.uid);await save();await remoteUI.publish();
 await barrier('offline');
 await found(()=>!remote.offline&&!draftBox.readOnly&&control('send')&&remote.composer.mode===4&&remote.composer.plan&&
  control('dockModes').textContent.includes('계획 먼저'),'mode and plan after reconnect');
 check($('#peerDraft')===draftBox&&draftBox.value===contents&&s.draft==='draft-'+name,'offline change lost or mixed drafts');
 await log('composer: 4 window sizes, 4 narrow splits, offline setting and draft recovery');
 await barrier('back');
 await localAction('localCreate');
 loadProjectManifest(projectEdit,await sourceApi('local_projects',{action:'fixtureManifest'}));
 await stamp('register');await localAction('localSave');closeModal();
 const added=projectCatalog().find(g=>g.name==='New '+name);
 check(added?.roots.length===2&&added.roots.every(r=>r.level>=2),'new registration');
 await found(()=>project('New '+other)&&remoteUI.targets().filter(t=>t.peer===peer&&t.group==='New '+other).length===2,'peer empty project');
 await stamp('visible');
 check(project('New '+other).querySelector('.projectCount').textContent==='0','new group has no placeholder');
 await barrier('empty');
 await localAction('localNew',added.id);
 await stamp('newchat');newChat.choose('agent',provider);await newChat.create();
 const created=cur();
 check(added.ids.includes(created.localId),'new chat on owner');
 writeTurn(created,name+' added');await save();
 await found(()=>row(fresh),'new conversation');await stamp('chatvisible');
 await reveal(fresh,provider);
 check(entries().length===2&&entries('.conversationArchive').length===1,'no duplicate conversations');
 // Real, disposable connection profiles. Stop at the first click on each
 // form. The command and query are never executed or sent to the host.
 const {owner}=await localHost().command('tools',{op:'catalog'});
 for(const config of [{driver:'local',commands:true},{driver:'postgres',queries:true,address:'127.0.0.1',port:1,database:'example',login:'example'}]){
  await localHost().command('tools',{op:'save',owner,id:crypto.randomUUID(),revision:0,profile:{
   ...config,name:'Example '+config.driver,environment:'development',repos:[created.localId],
   main:true,workers:false,shared:true,peerUser:true,enabled:true
  }})
 }
 await barrier('newchat');
 await localAction('localEdit',added.id);$('#projectTitle').value='Renamed '+name;
 await stamp('rename');await localAction('localSave');closeModal();
 await found(()=>project('Renamed '+other)&&!project('New '+other)&&row(fresh),'project rename');await stamp('renamed');
 if(!remoteUI.current())await reveal(fresh,provider);
 const draft='peer draft '+name,box=$('#peerDraft'),view=remoteUI.current();
 box.value=draft;box.dispatchEvent(new Event('input'));
 const editors=new Map();
 if(name==='Mac'){
  for(const [kind,text] of [['shell','echo example'],['sql','SELECT 1']]){
   await remoteUI.action('tool:'+kind);
   await found(()=>$('#peerToolForm textarea'),'open '+kind);
   const editor=$('#peerToolForm textarea');
   editor.value=text;editor.dispatchEvent(new Event('input'));
   $('#peerToolForm .pgActions .primary').click();
   check($('#peerToolForm [data-peer-name]')?.textContent===view.host,'first click confirms '+kind);
   editors.set(kind,{text,editor})
  }
  await remoteUI.action('tool:browser');
  // A hidden WebView deliberately does not request frames or render page chrome.
  await found(()=>$('#peerTools .browserComputer .toolMachine .cut')?.textContent===view.host,'browser host');
  if(!document.hidden)await found(()=>$('.peerPageHead .cut')?.title.startsWith(view.host),'visible page title');
  browserComputer.action('choose')
 }
 await barrier('renamed');
 const alias=async(label,id,keepOpen=false)=>{
  const suffix=id?':'+id:'';
  await remoteUI.action('alias'+suffix);
  $('#machineName').value=label;await stamp('labelchange');
  await remoteUI.action('saveAlias'+suffix);if(!keepOpen)leaveSettings()
 };
 const verify=async(label,keep=false)=>{
  await found(()=>row(fresh)?.querySelector('.sessionHost')?.textContent===label&&
   $('#peerTitle')?.title.endsWith(' / '+label)&&$('#peerTools .toolMachine .cut')?.textContent===label&&
   $('#peerHost')?.textContent===label&&
   row(other+' archive','.conversationArchive')?.querySelector('.sessionHost')?.textContent===label,'alias all surfaces');
  await stamp('labelvisible');
  check(view===remoteUI.current()&&$('#peerDraft').value===draft&&(!keep||box===$('#peerDraft')),'rename changed open session, focus or draft')
 };
 if(name==='Windows')await alias('Desk '+name);
 else{
  const label='Desk '+other;
  await found(()=>$('#peerTools .browserComputer .toolMachine .cut')?.textContent===label&&
   $('[data-go="webComputer:device:browser:'+peer+'"] [data-peer-name]')?.textContent===label,'browser name and open picker');
  if(!document.hidden)await found(()=>$('.peerPageHead .cut')?.title.startsWith(label),'updated page title');
  await log('execution picker and '+(document.hidden?'hidden':'visible')+' web view');
  closeModal();
  for(const [kind,{text,editor}] of editors){
   await remoteUI.action('tool:'+kind);
   check($('#peerToolForm textarea')===editor&&editor.value===text&&
    $('#peerToolForm .pgActions .softBtn')?.disabled,'input kept and previous confirmation discarded '+kind);
   $('#peerToolForm .pgActions .primary').click();
   check($('#peerToolForm [data-peer-name]')?.textContent===label,'confirmation target '+kind)
  }
  await remoteUI.action('tool:tasks');await verify(label,true)
 }
 await barrier('winlabel');
 if(name==='Mac')await alias('Desk '+name);else await verify('Desk '+other);
 await barrier('maclabel');
 await alias('My '+other,peer);await verify('My '+other);
 await barrier('pinned');
 await alias('Updated '+name,null,true);
 await found(()=>remoteUI.peers()[peer]?.sharedName==='Updated '+other,'new owner name under override');
 await found(()=>$('#peerRooms [data-peer-row] strong')?.textContent==='My '+other,'pinned name in merged row');
 await remoteUI.action('info:'+peer);
 await found(()=>$('[data-device-name]')?.textContent==='Updated '+other,'shared name in device details');
 leaveSettings();
 await verify('My '+other);await barrier('changed');
 await remoteUI.action('alias:'+peer);
 check(!!$('[data-go="peer:followAlias:'+peer+'"]'),'follow shared label');
 await remoteUI.action('followAlias:'+peer);leaveSettings();await verify('Updated '+other);
 await barrier('follow');
 await remoteUI.action('privacy:'+created.uid);
 await found(()=>!row(fresh)&&!!project('Renamed '+other)&&!remoteUI.current(),'private conversation withdrawn');
 await barrier('private');
 await remoteUI.action('privacy:'+created.uid);
 await found(()=>!!row(fresh)&&entries().length===2,'shared conversation returned once');
 await barrier('returned');
 const rootsBefore=localRoots.map(t=>[t.id,t.level]);
 for(const cancel of [true,false]){
  await localAction('localCreate');
  addProjectFolders(projectEdit,await sourceApi('local_projects',{action:'fixtureFolders'}));
  check($('#projectTitle')?.value==='four'&&$$('[data-repo-more]').length===4&&!$('[data-repo-more][open]'),'four folder preview');
  await refreshRoots();
  check(JSON.stringify(localRoots.map(t=>[t.id,t.level]))===JSON.stringify(rootsBefore),'preview or cancel registered a folder');
  if(cancel){leaveProjectPage();continue}
  const first=projectEdit.ids[1];
  await localAction('localLead',first);
  await localAction('localSave');
  const group=projectCatalog().find(g=>g.name==='four');
  check(group?.ids.length===4&&group.ids[0]===first&&newChat.active(),'save once and compose');
  check(rootsBefore.every(([id,level])=>localRoots.some(t=>t.id===id&&t.level===level)),'existing permissions retained')
 }
 await log('four folder preview, cancel, default repository and save verified')
 // Exercise the rendered recovery controls without starting an actual merge.
 const example={...s,uid:crypto.randomUUID(),team:{phase:'interrupted',isolated:true,batches:[{}],members:[],tasks:[],error:'워커 작업이 중단됐습니다. 이어서 진행해줘'}};
 setMode(example,4);planSessions.add(example.uid);
 const panel=document.createElement('div');
 panel.innerHTML=teamBar(example);
 check(panel.querySelector('[data-go="localPlan"]')&&!panel.querySelector('[data-go="team:resume"]'),'blocked before resume');
 planSessions.delete(example.uid);
 panel.innerHTML=teamBar(example);
 check(panel.querySelector('[data-go="team:resume"]')&&!panel.textContent.includes('이어서 진행해줘'),'resume without redundant prompt');
 sessionModes.delete(example.uid);
 const mixedExample={work:null,applies:[{id:'example',state:'held',policy:'auto',block:'instructions',reason:'확인하지 않은 지시 1개',
  instructions:[{id:'r1',goal:2,text:'다음 요청',class:'next',included:true,ask:true}],
  targets:[{target:'main',files:2,code:0,status:'passed',project:'p1',base:'b0',commit:'c0'}]}]};
 await applyDialog.show({title:'Example',call:async()=>mixedExample});
 check(dialog.querySelector('[data-apply="inside"]')&&dialog.querySelector('[data-apply="hold"]')&&dialog.textContent.includes('이번에 포함')&&!dialog.textContent.includes('확인하지 않은 지시'),'included in current result');
 closeModal();
 await log('resume gates and mixed instruction verified');
}

// Loaded only by the isolated remote smoke bundle. Both hosts execute the
// same sequence. Barrier counter is visible only in the disposable test tree.
async function sessionSmoke({s,root,provider,name,other,log,check,until}){
 const {api,rpc,sync}=remoteUI;
 const hostMarker=crypto.randomUUID().slice(0,12);
 const nextMarker=crypto.randomUUID().slice(0,12);
 const never='draft-'+crypto.randomUUID();
 const sendLocal=async(t,text)=>{
  check(cur()===t&&!remoteUI.current()&&!!$('#draft'),'local focus');
  const input=$('#draft');input.value=text;input.dispatchEvent(new Event('input',{bubbles:true}));
  const before=t.messages.length;
  $('#app [data-go="send"]').click();
  await until(()=>t.messages.length>before&&!running(t)&&!t.messages.at(-1).streaming,'local provider turn');
  check(t.run.phase==='completed','local turn failed '+t.run.phase+' '+String(t.messages.at(-1).text).slice(0,140))
 };
 if(provider==='claude')s.agentModel='haiku';
 if(provider==='antigravity')s.agentModel='gemini-4-neon-high';
 // Simulate the older desktop: it recorded the user prompt in its own
 // messages but not in host events. The provider and repository are real.
 const old=localHost().turn;
 localHost().turn=(args,onEvent)=>{delete args.display;return old(args,onEvent)};
 try{
  await sendLocal(s,'Remember the first marker '+hostMarker+' for this conversation only. No tools. Reply only SAVED.')
 }finally{localHost().turn=old}
 const prior=s.run.providerSessionId;
 check(prior&&s.messages.at(-1).text.includes('SAVED'),'pre-share provider thread');
 s.name=name+' history';s.draft=never;
 await save();await hostStore.flush();
 await remoteUI.publish(true);
 await log('listening');
 let peer;
 await until(async()=>{const st=await api('status');peer=Object.keys(st.peers)[0];return peer&&Object.keys(st.devices).length===1},'pair');
 await remoteUI.refresh();
 const remote=()=>remoteUI.rooms().filter(r=>r.peer===peer&&r.session);
 const fromHost=remote().find(r=>r.name===other+' history');
 check(remote().length===1&&fromHost&&fromHost.provider===provider,'one real peer session');
 check(explorerModel().groups.length===1&&$('.liveProjects').querySelectorAll('.sessionEntry').length===2,'no empty per-repo room');
 const secretData=await rpc(peer,{op:'sync',session:fromHost.id,start:fromHost.start,historyAfter:0,from:0});
 check(!/draft-|"thread"|"prior"|workspaceChanges/.test(JSON.stringify(secretData)),'draft, scope or thread leaked');
 await remoteUI.view(fromHost);
 let view=remoteUI.current();
 check(view.rows.length===1&&view.rows[0].text.includes('SAVED')&&$('#peerLog .utter'),'restored pre-share history');
 const first=view.rows[0].prompt.match(/marker ([a-f0-9-]+)/)?.[1];
 check(first&&first!==hostMarker,'wrong desktop history');
 check(view.composer?.mode===2&&view.composer?.cap===4,'existing session has its original mode');
 $('[data-go="peer:dockModes"]').click();
 const automatic=$$('.selectMenu .menuRows button').find(b=>b.textContent.startsWith('자동 승인'));
 check(automatic&&!automatic.disabled,'automatic mode available');
 automatic.click();
 await until(()=>view.composer.mode===4&&!view.setting&&modeOf(s)===4,'remote session mode applied on both owners');
 const ask='No tools. Store this second marker for my next question: '+nextMarker+'\nWhat was the FIRST marker from my previous message? Reply with that previous value alone.';
 $('#peerDraft').value=ask;
 await remoteUI.action('send');
 await until(()=>view.rows.length>=2&&!view.rows[1].streaming,'remote resume');
 check(view.rows[1].text.includes(first),'missing provider context on peer '+String(view.rows[1].error||view.rows[1].text.replaceAll(nextMarker,'<second>').slice(0,120)));
 await until(()=>chatMemory.count(s)===4&&!running(s),'host received remote question');
 check((await chatMemory.at(s,3)).text.includes(hostMarker)&&s.draft===never,'local transcript and draft');
 check(s.run.providerSessionId===prior,'changed provider thread');
 await log('existing session: real provider recalled first marker on peer');
 const otherMarker=(await chatMemory.at(s,2)).text.split(': ').at(-1).split('\n')[0];
 // Seeing a final streamed answer can precede the owner's durable turn commit.
 // Both real renderers must have saved the completed run before archiving.
 await chatMemory.settle();
 s.name=name+' ready';await save();await hostStore.flush();await remoteUI.publish();
 await until(()=>remote().some(r=>r.id===fromHost.id&&r.name===other+' ready'),'owner saved');
 check(await archiveChat(remote().find(r=>r.id===fromHost.id),false),'archive from peer '+$('#notice').textContent.slice(-90));
 await until(()=>isArchived(s)&&!remoteUI.current(),'owner archive');
 check(state.sessions.includes(s)&&projectHome()&&s.storedCount===4&&!s.messages.length,'owner archive and eviction '+[state.sessions.includes(s),projectHome(),s.storedCount,s.messages.length,chatMemory.retained(s)]);
 check(s.draft===never&&s.run.providerSessionId===prior,'archive lost draft or thread');
 openSession(state.sessions.indexOf(s));
 await chatMemory.ensure(s);
 check(isArchived(s)&&s.messages.length===4,'read archive without restoring');
 await log('peer archived owner, one cold read');
 const second='No tools. Reply with the second marker from this conversation alone.';
 await sendLocal(s,second);
 await until(()=>!isArchived(s)&&remote().some(r=>r.id===fromHost.id&&r.chatRevision<0),'restore by continuing');
 check(s.messages.at(-1).text.includes(otherMarker),'context lost on return to host '+s.messages.at(-1).text.slice(0,100));
 await remoteUI.view(remote().find(r=>r.id===fromHost.id));view=remoteUI.current();
 await until(()=>view.rows.length>=3&&!view.rows[2].streaming,'third message');
 check(view.rows[2].text.includes(nextMarker)&&view.rows.length===3,'peer after local continuation');
 check($$('#peerLog .mine').length===3&&$$('#peerLog .reply').length===3,'reopened UI duplicate');
 await log('local continuation, second marker, 3 replies once');
 const localNew=()=>{
  newAgentChat(provider,localRoots.find(r=>r.id===root.id));
  const t=cur();setMode(t,2);t.agentModel=s.agentModel;return t
 };
 const flag=localNew(),fresh=localNew();
 const barrier=async n=>{
  flag.name='checkpoint '+n;flag.awaitingTitle=false;await save();render();
  await until(()=>remote().some(r=>r.name?.startsWith('checkpoint ')&&+r.name.split(' ')[1]>=n),'catalog signal '+n)
 };
 fresh.name=name+' live';fresh.awaitingTitle=false;await save();render();
 await barrier(1);
 const current=remote().find(r=>r.name===other+' live');
 check(current&&remote().length===3&&explorerModel().groups.length===1,'multiple sessions, one project');
 await remoteUI.view(current);view=remoteUI.current();
 $('#peerDraft').value=never;$('#peerDraft').dispatchEvent(new Event('input',{bubbles:true}));
 await barrier(2);
 await remoteUI.action('privacy:'+fresh.uid);
 await until(()=>!remoteUI.current()&&!remote().some(r=>r.id===current.id),'live private eviction');
 check(!$('#peerLog')&&!$('#peerDraft')&&remoteUI.isPrivate(fresh),'stale content after privacy switch');
 const denied=async request=>{
  try{await rpc(peer,{session:current.id,start:current.start,...request});throw Error('allowed '+request.op)}
  catch(e){check(/페어링|범위|권한/.test(String(e)),'not denied '+request.op)}
 };
 await denied({op:'sync'});await denied({op:'turn',id:crypto.randomUUID(),prompt:'must not run'});
 await denied({op:'gitRead',request:{action:'status'}});
 await barrier(3);
 await remoteUI.action('privacy:'+fresh.uid);
 await until(()=>remote().some(r=>r.id===current.id&&r.start!==current.start),'re-share generation');
 await denied({op:'sync'});
 const again=remote().find(r=>r.id===current.id);
 await remoteUI.view(again);
 check(!$('#peerDraft').value&&!remoteUI.current().rows.length,'old draft or unauthorized turn after grant');
 await log('new session, same repo, live privacy removal, direct denial, re-share');
 const count=state.sessions.length;
 await barrier(4);
 const target=remoteUI.targets().find(t=>t.peer===peer);
 check(target?.choices.includes(provider),'requested host provider');
 const merged=explorerModel().groups[0];
 explorerAction('explorer:start:'+encodeURIComponent(merged.key));
 newChat.choose('startComputer',merged.members.find(m=>m.peer===peer).key);
 newChat.choose('startRepo',target.id);
 newChat.choose('agent',provider);
 check(newChat.view().root?.id===target.id&&newChat.view().provider===provider,'create control');
 await newChat.create();
 const created=remoteUI.current();
 check(created?.session&&created.id!==again.id&&created.provider===provider,'create on remote');
 await until(()=>state.sessions.length>count,'local import of peer-created session');
 const local=state.sessions.at(-1);
 check(local.uid!==created.id&&local.provider===provider&&local.localId===root.id,'wrong imported host');
 await barrier(5);
 check(created.composer?.mode===4&&modeOf(local)===4,'new peer session follows the project default');
 $('#peerDraft').value='Run exactly node check.cjs once in this directory. No other commands, no workers. Reply with NEW_OK and its output.';
 await remoteUI.action('send');
 await until(()=>{
  check(!created.pending?.size,'unexpected approval for ordinary command');
  return created.rows?.[0]&&!created.rows[0].streaming&&chatMemory.count(local)===2&&!running(local)
 },'remote origin live reply');
 check(created.rows[0].text.includes('NEW_OK')&&created.rows[0].text.includes(other+'_OK'),'command executed on correct computer');
 await log('new peer session: automatic mode, command output on expected computer');
 await chatMemory.ensure(local);
 check(local.messages[1].text.includes('NEW_OK')&&!local.awaitingTitle,'automatic local import and title');
 await until(()=>remote().some(r=>r.id===created.id&&!r.untitled),'live session rename');
 openSession(state.sessions.indexOf(local));
 check(cur()===local&&!remoteUI.current()&&$('#history .historyInner')?.dataset.session===local.uid,'local session id after open');
 await until(()=>$('#history .reply'),'imported reply node');
 const response=$('#history .reply');
 check(response?.textContent.includes('NEW_OK')&&response.getBoundingClientRect().height>0,'visible reply in local conversation');
 // content-visibility:auto can defer innerText for a frame, especially while occluded.
 await until(()=>$('#history .reply')?.textContent.includes('NEW_OK')&&$('#draft')&&$('#history').clientHeight>0,'created conversation in normal workspace');
 const list=await rpc(peer,{op:'list'});
 check(list.rooms.filter(r=>r.session).length===4,'duplicate new session');
 await barrier(6);
 check(await archiveChat(fresh,false),'owner archive');
 await until(()=>isArchived(remote().find(r=>r.id===current.id)),'archived on peer');
 check(await archiveChat(remote().find(r=>r.id===current.id),true),'restore from peer');
 await until(()=>!isArchived(fresh),'restored on owner');
 await conversations.remove(remote().find(r=>r.id===current.id));
 check(ui.modal==='confirmChoice'&&document.activeElement===$('#choiceCancel'),'peer delete confirmation');
 $('#choiceCancel').click();
 check(remote().some(r=>r.id===current.id),'delete cancelled');
 // Deletion notifications must not close an unrelated confirmation on the other host.
 await conversations.remove(remote().find(r=>r.id===current.id));
 $('#choiceApply').click();
 await until(()=>state.sessions.some(t=>t.uid===fresh.uid&&t.deleted)&&!remote().some(r=>r.id===current.id),'family removal on both hosts');
 check(s.run.providerSessionId===prior&&chatMemory.count(s)===6,'unrelated history after delete');
 await log('archive in both directions, preview, resume on send, restore, cancel and confirm peer deletion');
 await save();await hostStore.flush();
 await log('created in peer UI, imported and titled in original desktop');
}

async function restoredSmoke({root,provider,name,other,log,check,until}){
 const mine=()=>state.sessions.filter(s=>s.localId===root.id&&s.provider===provider);
 await until(()=>mine().length===2,'both host sessions adopted');
 const origin=mine().find(t=>t.name===name+' test'),fresh=mine().find(t=>t!==origin);
 check(origin&&origin.draft==='unsent '+name,'original conversation and draft');
 await until(()=>chatMemory.count(fresh)===4&&!running(fresh)&&chatMemory.count(origin)===2&&approvalIds.size===1,'headless prompt replay and pending request');
 await chatMemory.ensure(fresh);
 const marker=fresh.messages[0].text.split(': ').at(-1).split('.')[0];
 check(marker.length===9&&fresh.messages[3].text.includes(marker),'uninterrupted server context');
 check(fresh.messages[0].me&&fresh.messages[2].me&&fresh.messages[1].runId!==fresh.messages[3].runId,'headless order');
 await log('host application restored two offline turns and pending approval');
 openSession(state.sessions.indexOf(origin));
 const button=()=>$('#history [data-go^="localAccept:"]')||$('.work [data-go^="localAccept:"]');
 await until(()=>button()&&$('#draft')?.value===origin.draft,'command approval and draft UI');
 check(button().closest('.approval')?.textContent.includes('node check.cjs'),'approval details');
 button().click();
 await until(()=>!running(origin)&&origin.messages.at(-1).text.includes(name+'_OK'),'owner approved one action');
 const peer=()=>remoteUI.rooms().filter(r=>r.peer&&r.session);
 await until(()=>peer().length===2,'two peer sessions');
 await remoteUI.view(peer().find(r=>r.name===other+' test'));
 const view=remoteUI.current();
 await until(()=>view.rows?.[0]?.text.includes(other+'_OK')&&!view.rows[0].streaming,'owner answer mirrored');
 check(view.rows.length===1&&!view.rows[0].open.size,'single resolved request');
 await log('approval resolved once on both desktops after cold reopen');
 await save();await hostStore.flush()
}

// Both peers open the other's session before the owner sends a message.
// Check live DOM updates without selecting the row, reopening it or refreshing.
async function watchSmoke({s,root,provider,name,other,log,check,until,multi=false}){
 const {api,rpc}=remoteUI;
 const project=projectFor(s);
 s.name=name+' watch';s.awaitingTitle=false;
 if(provider==='claude')s.agentModel='haiku';
 if(provider==='antigravity')s.agentModel='gemini-4-neon-high';
 const makeChild=(t,role)=>{
  const child={...newSession(role,providerIndex(provider),state.sessions.indexOf(t),t.p,t.h,t.branch),
    provider,uid:crypto.randomUUID(),localId:root.id,parentUid:t.uid,worktree:true};
  initRun(child);state.sessions.push(child);return child
 };
 const first=makeChild(s,'first worker'),second=makeChild(s,'second worker');
 if(multi)second.localId=project.roots[1].id;
 projectStart(project);
 newChat.choose('agent',provider);
 await newChat.action('private');
 await newChat.create();
 const hidden=cur();
 check(hidden!==s&&remoteUI.isPrivate(hidden),'private from creation');
 hidden.name=name+' private';hidden.awaitingTitle=false;
 makeChild(hidden,'private worker');
 newAgentChat(provider,localRoots.find(r=>r.id===root.id));
 const signal=cur();
 signal.name='barrier 0';signal.awaitingTitle=false;
 await save();await hostStore.flush();
 await remoteUI.publish(true);await log('listening');
 let peer;
 await until(async()=>{const st=await api('status');peer=Object.keys(st.peers)[0];return peer&&Object.keys(st.devices).length===1},'pair');
 await remoteUI.refresh();
 const rows=()=>remoteUI.rooms().filter(r=>r.peer===peer&&r.session);
 const barrier=async n=>{
  signal.name='barrier '+n;
  await save();
  await until(()=>rows().some(r=>r.name.startsWith('barrier ')&&+r.name.slice(8)>=n),'watch barrier '+n)
 };
 const otherSession=()=>rows().find(r=>r.name===other+' watch');
 await until(()=>otherSession()&&rows().length>=4,'sibling visible');
 const room=otherSession();
 check(rows().length===4&&!rows().some(t=>t.name.includes('private')),'no private root or worker');
 const workers=rows().filter(t=>t.parent===room.id);
 if(multi){
  check(room.repo==='daemon-test'&&room.repoCount===2&&workers[1].repo==='ui-test','worker on sibling repo');
  check(remoteUI.targets().filter(t=>t.peer===peer).length===2,'two separate targets')
 }
 check(workers.length===2&&workers[0].worker==='W1'&&workers[1].worker==='W2'&&workers[0].name==='first worker','worker order');
 await remoteUI.view(workers[0]);
 check($('#peerDraft').readOnly&&!$('#peerControl [data-go="peer:send"]'),'isolated worker is read-only');
 await log('private before creation, nested worker identity, independent worktree');
 let n=0;
 for(const owner of ['Windows','Mac']){
  const writer=owner===name;
  if(writer)openSession(state.sessions.indexOf(s));
  else await remoteUI.view(room);
  const view=remoteUI.current(),draft=$('#peerDraft');
  const type=(el,value)=>{el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}))};
  const key=options=>draft.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...options}));
  if(!writer){
   type(draft,'한글 조합 중');
   key({isComposing:true});key({keyCode:229});key({shiftKey:true});key({repeat:true});
   check(!view.run&&draft.value==='한글 조합 중','IME or Shift+Enter sent a message')
  }
  await barrier(++n);
  const marker=owner+'_MIRRORED';
  if(writer){
   type($('#draft'),'No tools. Return exactly '+marker+'.');
   await log('owner sends '+owner);
   $('#app [data-go="send"]').click();
   await until(()=>s.messages.length>=2&&!running(s),'writer received response');
   check(s.messages[1].text.includes(marker),'local response marker')
  }else{
   await until(()=>$('#peerLog .utter')?.textContent.includes(marker),'live owner bubble');
   await log('viewer received prompt '+owner);
   await until(()=>$('#peerLog .reply')?.textContent.includes(marker)&&!view.rows[0].streaming,'live owner answer');
   check(view===remoteUI.current()&&view.rows.length===1&&$('#peerDraft').value==='한글 조합 중','live delivery preserved selection and draft');
   type($('#peerDraft'),'Do not use tools. Reply with PEER_OK alone.');
   $('#peerDraft').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
   await until(()=>view.rows?.length===2&&!view.rows[1].streaming,'peer enter');
   check(view.rows[1].text.includes('PEER_OK'),'peer response')
  }
  if(writer)await until(()=>s.messages.length>=4&&$('#history').textContent.includes('PEER_OK')&&!running(s),'host live reply');
  await barrier(++n);
  if(multi){
   const question='How is the task going? Answer briefly.';
   if(writer){
    setMode(s,1);save()
   }else await until(()=>view.limited&&$('#peerDraft').readOnly,'selected files restricted');
   await barrier(++n);
   if(writer){
    setMode(s,2);planSessions.add(s.uid);save()
   }else await until(()=>view.plan&&!$('#peerDraft').readOnly&&$('#delivery').textContent.includes('계획'),'plan mode');
   await barrier(++n);
   if(writer){
    planSessions.delete(s.uid);
    const thread=s.run.providerSessionId;
    s.team={goal:'Work in progress',phase:'working',members:[first.uid,second.uid],tasks:['one','two'],slots:[provider,provider]};
    s.draft=question;
    await askMain(s);
    check(s.run.providerSessionId===thread&&s.messages.at(-1).outcome==='completed','side question replaced main thread');
    delete s.team;teamPaint()
   }else{
    await until(()=>view.rows?.length===3&&!view.rows[2].streaming,'side question and reply');
    check(view.rows[2].prompt===question&&view.rows[2].text.length>0,'internal coordinator prompt leaked');
    await until(()=>!view.blocked&&!$('#peerDraft').readOnly,'read-only after team')
   }
   await log('multi-repo, selected files, plan, public question only '+owner);
   await barrier(++n)
  }
 }
 await remoteUI.view(room);
 const expected=multi?3:2;
 check(remoteUI.current().rows.length===expected,'turns before privacy');
 search();
 await barrier(++n);
 await remoteUI.action('privacy:'+s.uid);
 await until(()=>rows().length===1&&!remoteUI.current(),'parent and children evicted');
 check(!dialog.open&&!ui.searchIndex&&!$('#peerLog')&&!$('.liveProjects').textContent.includes(other+' watch'),'no stale dialog or tree');
 const result=await rpc(peer,{op:'list'});
 check(result.rooms.filter(r=>r.session).length===1,'private deletion affected siblings');
 await barrier(++n);
 await remoteUI.action('privacy:'+s.uid);
 await until(()=>rows().length===4&&otherSession()?.start!==room.start,'restored hierarchy');
 await remoteUI.view(otherSession());
 check(remoteUI.current().rows.length===expected&&$$('#peerLog .reply').length===expected,'restored non-empty conversation');
 await log('live host text, remote Enter, IME, private tree, scope and history restored');
 await save();await hostStore.flush()
}

async function reconnectSmoke({s,root,provider,name,other,log,check,until}){
 const {api,rpc}=remoteUI;
 s.awaitingTitle=false;s.name='Restart '+name;
 if(provider==='claude')s.agentModel='haiku';
 if(provider==='antigravity')s.agentModel='gemini-4-neon-high';
 const value=crypto.randomUUID().slice(0,10);
 $('#draft').value='No tools. Remember this value for this conversation: '+value+'. Reply only SAVED.';
 $('#draft').dispatchEvent(new Event('input',{bubbles:true}));
 $('#app [data-go="send"]').click();
 await until(()=>s.messages.length>=2&&!running(s),'first turn before restart');
 check(s.messages[1].text.includes('SAVED'),'first turn saved');
 await save();await hostStore.flush();await remoteUI.publish(true);
 await log('listening');
 let peer;
 await until(async()=>{const st=await api('status');peer=Object.keys(st.peers)[0];return peer&&Object.keys(st.devices).length===1},'pair');
 await remoteUI.refresh();
 const row=remoteUI.rooms().find(r=>r.peer===peer&&r.session);
 await remoteUI.view(row);
 const v=remoteUI.current(),key=v.key,peerValue=v.rows[0].prompt.split(': ').at(-1).split('.')[0];
 check(peerValue!==value&&peerValue.length===10,'independent host conversation');
 const draft='No tools. Return the value from my previous message alone.';
 $('#peerDraft').value=draft;$('#peerDraft').dispatchEvent(new Event('input',{bubbles:true}));
 const ver=(await api('status')).revision,peerVer=(await rpc(peer,{op:'list'})).revision;
 let offline=false,wrong=false;
 const observer=new MutationObserver(()=>{
  if($('#peerDraft')?.readOnly&&$('#peerNetwork')?.textContent.includes('연결 중단')){
   offline=true;
   if($('#peerControl [data-go="peer:send"]')||!$('#peerLog .reply')||$('#peerDraft').value!==draft)wrong=true
  }
 });
 observer.observe($('#app'),{childList:true,subtree:true,attributes:true});
 await log('watching');
 await until(async()=>{
  try{
   const st=await api('status');
   return st.ip&&Math.abs(st.revision-ver)>1000&&Math.abs((await rpc(peer,{op:'list'})).revision-peerVer)>1000
  }catch{return false}
 },'two replacement daemons');
 await until(()=>remoteUI.current()?.key===key&&$('#peerNetwork')?.textContent==='연결됨'&&!$('#peerDraft').readOnly,'same active session after restart');
 observer.disconnect();
 check(!wrong&&$('#peerDraft').value===draft&&$('#peerLog .utter').textContent.includes(peerValue),'read-only or restored input wrong');
 await log('same transcript and draft after daemon loss, observed read-only='+offline);
 await remoteUI.action('send');
 await until(()=>v.rows?.length>=2&&!v.rows[1].streaming&&s.messages.length>=4&&!running(s),'continued after daemon replacement');
 check(v.rows.length===2&&v.rows[1].text.includes(peerValue)&&s.messages.length===4&&s.messages[3].text.includes(value),'provider context after daemon loss');
 check(explorerModel().groups.find(g=>g.local?.ids.includes(root.id))?.rooms.length===1,'duplicate after reconnect');
 await log('provider continued after replacement, no duplicate or new pairing');
 await save();await hostStore.flush()
}

// Compare only disposable run IDs and the exact sent/received bodies, in
// order. Do not put message text or provider handles in the SSH output.
async function transcriptStamp(rows,second){
 const view=[rows,second].map(group=>group.map(({run,prompt,text})=>[run,prompt,text]));
 const data=new TextEncoder().encode(JSON.stringify(view));
 const bytes=await crypto.subtle.digest('SHA-256',data);
 return 'transcript '+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}

// Windows owns the real thread. The Mac keeps it selected and must catch
// up through the application's normal subscriptions. No sync/refresh calls
// are allowed on the viewer once the draft has been entered.
async function wakeSmoke({s,root,provider,name,log,check,until,mode}){
 const owner=name==='Windows',{api}=remoteUI;
 const before='Before sleep',after='After wake',fresh='Created during gap';
 const prompt='No tools. Remember this marker for this conversation only: ';
 const follow='No tools. Repeat the marker from my first message, and nothing else.';
 const command='Run exactly node check.cjs once in this directory. No other commands or delegation. Reply with only the output.';
 const type=(el,value)=>{el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}))};
 const saveNow=async()=>{await save();await hostStore.flush();await remoteUI.publish()};
 const named=(t,title)=>{t.name=title;t.awaitingTitle=false};
 const send=async(t,message,pending=false)=>{
  check(cur()===t&&$('#draft')&&!running(t),'selected idle host session');
  const n=t.messages.length;
  type($('#draft'),message);$('#app [data-go="send"]').click();
  await until(()=>t.messages.length===n+2&&(approvalIds.size||!running(t)),'PC response or command request');
  check(pending?approvalIds.size===1&&running(t):!approvalIds.size&&t.run.phase==='completed','Windows '+(pending?'pending approval':'completed')+' '+t.run.phase)
 };
 const deadline=async(fn,label)=>{
  for(let n=0;n<(mode==='lid'||mode==='wifi'?2100:600);n++){if(await fn())return;await new Promise(resolve=>setTimeout(resolve,400))}
  throw Error(label)
 };
 const marker=crypto.randomUUID().slice(0,12);
 named(s,owner?before:'Viewer');
 if(provider==='claude')s.agentModel='haiku';
 if(provider==='antigravity')s.agentModel='gemini-4-neon-high';
 if(owner){
  await send(s,prompt+marker+'. Reply with just SAVED.');
  check(s.messages[1].text.includes('SAVED'),'baseline response')
 }
 await save();await hostStore.flush();await remoteUI.publish(true);await log('listening');
 let peer;
 await until(async()=>{const st=await api('status');peer=Object.keys(st.peers)[0];return peer&&Object.keys(st.devices).length===1},'pair');
 await remoteUI.refresh();
 const rooms=()=>remoteUI.rooms().filter(r=>r.peer===peer&&r.session);
 const find=title=>rooms().find(r=>r.name===title);
 if(owner){
  await until(()=>find('Viewer ready'),'Mac selected original session');
  const prior=s.run.providerSessionId;
  const last=async()=>Object.values((await api('status')).devices)[0].last;
  const silence=async()=>Date.now()-1000*(await last());
  await log('ready for '+mode);
  await deadline(async()=>await silence()>=8000,'no peer silence detected');
  const seen=await last();
  await log('peer stopped contacting PC for '+await silence()+' ms');
  await send(s,follow);
  check(s.messages[3].text.includes(marker),'PC first recall');
  named(s,after);
  newAgentChat(provider,localRoots.find(r=>r.id===root.id));
  const t=cur();setMode(t,2);t.agentModel=s.agentModel;named(t,fresh);
  const second='NEW_'+marker.slice(0,6);
  await send(t,'No tools. Reply with just '+second+'.');
  check(t.messages[1].text.includes(second),'new PC response');
  await saveNow();
  await log('original reply and second session committed');
  openSession(state.sessions.indexOf(s));
  await send(s,command,true);
  const request=s.messages.at(-1).activity.find(a=>a.command==='node check.cjs'&&!a.status);
  check(request&&!request.escalate,'intended approval on PC');
  await saveNow();
  check(seen===await last(),'Mac reconnected before the host reached its pending approval');
  await log('pending on PC, gap '+await silence()+' ms');
  await deadline(()=>!running(s),'Mac approval not resolved');
  check(!approvalIds.size&&s.messages[5].text.includes('Windows_OK'),'PC completion');
  await until(()=>s.messages.length>=8&&!running(s),'Mac continued Windows session');
  check(s.messages.length===8&&s.messages[7].text.includes(marker)&&s.run.providerSessionId===prior,'thread changed, missed or duplicate message on host');
  await log(await transcriptStamp(sessionHistory(s.messages),sessionHistory(t.messages)));
  await log('PC 4 turns in original thread, approval resolved, new session once');
  await saveNow();return
 }
 await until(()=>find(before),'baseline room');
 await remoteUI.view(find(before));
 const view=remoteUI.current(),key=view.key,run=view.rows[0].run;
 const expected=view.rows[0].prompt.slice(prompt.length).split('.')[0];
 check(expected.length===12&&view.rows.length===1&&view.rows[0].text.includes('SAVED'),'baseline missing');
 type($('#peerDraft'),follow);
 let offline=false,unsafe=false,last=Date.now(),gap=0,wake=0;
 const timer=setInterval(()=>{
  const now=Date.now();
  if(now-last>gap){gap=now-last;if(gap>3000)wake=now}
  last=now;
  if($('#peerNetwork')?.textContent.includes('연결 중단')){
   offline=true;
   if(!$('#peerDraft')?.readOnly||$('#peerControl [data-go]')||$('#peerLog .peerRequest:not([inert])'))unsafe=true
  }
 },250);
 try{
  named(s,'Viewer ready');await saveNow();await log('watching');
  const accept=()=>$('#peerLog [data-go$=":accept"]');
  await deadline(()=>find(after)&&find(fresh)&&accept()&&$('#peerNetwork')?.textContent==='연결됨'&&$('#peerTasks')?.textContent.includes('승인 대기')&&!$('#peerDraft')?.readOnly,'missing automatic catch-up after wake');
  await log('caught up offline='+offline+' timerGap='+gap+' ms sinceWake='+(wake?Date.now()-wake:'n/a'));
  if(mode==='wifi'||mode==='roam')check(offline,'no visible offline state');
  if(mode==='lid')check(gap>=8000,'no Mac timer suspension during the outage');
  check(!unsafe&&remoteUI.current()===view&&view.key===key&&$('#peerDraft').value===follow,'wrong room, draft or offline controls');
  check(view.rows.length===3&&view.rows[0].run===run&&view.rows[1].prompt===follow&&view.rows[1].text.includes(expected)&&view.rows[2].prompt===command,'missing or reordered PC turns');
  check(rooms().length===2&&$('.liveProjects').textContent.includes(fresh)&&$('#peerTitle').textContent.includes(after),'catalog did not converge');
  const q=[...view.rows[2].open.values()][0];
  check(q?.command==='node check.cjs'&&!q.escalate&&view.pending.size===1&&accept().closest('.peerRequest')?.inert===false,'pending approval target or duplicate');
  await remoteUI.action(accept().dataset.go.slice(5));
  await until(()=>!view.run&&view.rows[2].text.includes('Windows_OK')&&!view.pending.size&&!accept()&&!$('#peerTasks')?.textContent.includes('승인 대기'),'completion replaces approval');
  check($('#peerDraft').value===follow,'draft changed by approval');
  await remoteUI.action('send');
  await until(()=>view.rows.length>=4&&!view.rows[3].streaming,'continue after catch-up');
  check(view.rows.length===4&&view.rows[3].text.includes(expected)&&new Set(view.rows.map(t=>t.run)).size===4&&$$('#peerLog .utter').length===4&&$$('#peerLog .reply').length===4,'expected four unique question/answer pairs');
  await remoteUI.view(find(fresh));
  const rows=remoteUI.current().rows;
  check(rows.length===1&&rows[0].text.includes('NEW_'+expected.slice(0,6))&&!rows[0].streaming,'new session PC reply missing');
  await log(await transcriptStamp(view.rows,rows));
  await log('Mac verified 4 ordered turns, approval, preserved draft, new chat and provider context')
 }finally{clearInterval(timer)}
}

// Exercise both directions of approval resolution. One real command is
// approved at the host while the viewer is offline, followed by a synthetic
// transcript large enough to require more than one transport page.
async function outageSmoke({s,provider,name,log,check,until,inflight}){
 const owner=name==='Windows',{api}=remoteUI;
 const size=273,question=i=>'Question '+i,answer=i=>'Reply '+i+' '+(i%2?'한글 ':'text ').repeat(620);
 const publish=async title=>{s.name=title;await save();await hostStore.flush();await remoteUI.publish()};
 s.awaitingTitle=false;s.name=owner?'Pending':'Viewer';
 if(provider==='claude')s.agentModel='haiku';
 if(provider==='antigravity')s.agentModel='gemini-4-neon-high';
 if(owner){
  s.draft='Run exactly node check.cjs once here. No other commands. Reply only with the output.';
  sendCodex(s);
  await until(()=>approvalIds.size===1,'host approval before gap')
 }
 await save();await hostStore.flush();await remoteUI.publish(true);await log('listening');
 let peer;
 await until(async()=>{const st=await api('status');peer=Object.keys(st.peers)[0];return peer&&Object.keys(st.devices).length===1},'pair');
 await remoteUI.refresh();
 const find=title=>remoteUI.rooms().find(r=>r.peer===peer&&r.session&&r.name===title);
 if(owner){
  const cut=async step=>{
   await until(()=>find('Ready '+step),'prepared '+step);
   await log('ready for '+step);
   await until(async()=>Date.now()-Object.values((await api('status')).devices)[0].last*1000>8000,'outage '+step)
  };
  await cut(inflight?'running':'history');
  const request=s.messages.at(-1).activity.find(a=>a.command==='node check.cjs'&&approvalIds.has(a.id));
  check(request&&!request.escalate,'only the disposable command');
  await localAction('localAccept',request.id);
  if(inflight){
   await log('committed running');
   await until(()=>find('Confirmed running'),'Mac saw the running command');
   await log('allow completion');
   await until(()=>!running(s)&&s.messages[1].text.includes('Windows_OK')&&find('Confirmed complete'),'Mac saw the finished command');
   s.draft='Run exactly node step1.cjs once. No other commands. Reply only with the output.';
   sendCodex(s);
   await until(()=>approvalIds.size===1,'second approval');
   await cut('stopped');
   await localHost().command('cancel',{run:s.run.id});
   await until(()=>s.run.phase==='stopped'&&!approvalIds.size,'cancel pending command at host');
   await publish('Stopped');await log('committed stopped');
   await until(()=>find('Confirmed stopped'),'Mac saw the stopped command');
   return
  }
  await until(()=>!running(s)&&s.messages[1].text.includes('Windows_OK'),'host accepted');
  for(let i=0;i<size;i++){
   const runId=crypto.randomUUID();
   s.messages.push({runId,me:true,text:question(i),time:'12:00'},
    {runId,text:answer(i),outcome:i===size-1?'stopped':'completed',time:'12:01'})
  }
  s.status='중단';
  await publish('Catch up');await log('committed history');
  await cut('privacy');
  await remoteUI.action('privacy:'+s.uid);
  check(remoteUI.isPrivate(s),'private on host');
  await log('committed privacy');
  await until(()=>find('Viewer removed'),'old access removed');
  await remoteUI.action('privacy:'+s.uid);
  check(!remoteUI.isPrivate(s),'reissued on host');
  await until(()=>find('Viewer done'),'viewer opened new grant');
  return
 }
 await until(()=>find('Pending'),'pending conversation');
 const old=find('Pending');
 await remoteUI.view(old);
 const view=remoteUI.current(),draft='이 초안은 전송하지 않습니다';
 const accept=()=>$('#peerLog [data-go$=":accept"]');
 check(accept()&&view.pending.size===1,'pending on viewer');
 $('#peerDraft').value=draft;$('#peerDraft').dispatchEvent(new Event('input',{bubbles:true}));
 await publish(inflight?'Ready running':'Ready history');
 await until(()=>view.offline,'offline reading');
 check($('#peerDraft').readOnly&&!$('#peerControl [data-go]')&&accept()?.closest('[inert]')&&!$('#peerTasks [data-go^="peer:locate"]'),'offline approval action still available');
 let stale=false;
 const watch=new MutationObserver(()=>{
  if(accept()&&!accept().closest('[inert]'))stale=true
 });
 watch.observe($('#app'),{subtree:true,attributes:true,childList:true});
 try{
  if(inflight){
   const task=()=>$('#peerTasks')?.textContent||'';
   await until(()=>!view.offline&&view.run&&view.pending.size===0&&task().includes('작업 중')&&$('#peerControl [data-go="peer:cancel"]'),'live execution after disconnect');
   check(!stale&&!accept()&&$('#peerDraft').value===draft&&inboxCount()===0,'stale approval on a running command');
   watch.disconnect();
   await publish('Confirmed running');
   await until(()=>!view.run&&view.rows[0].text.includes('Windows_OK')&&task().includes('완료'),'stream completed after reconnection');
   await publish('Confirmed complete');
   await until(()=>accept()&&view.rows.length===2&&view.rows[1].prompt.includes('step1.cjs'),'pending before cancellation');
   await publish('Ready stopped');
   await until(()=>view.offline,'interruption during approval');
   await until(()=>!view.offline&&find('Stopped')&&!view.run&&!accept()&&task().includes('중단'),'cancel propagated after outage');
   check(!inboxCount()&&!view.pending.size&&view.rows.length===2&&view.rows[1].error&&$('#peerDraft').value===draft,'stopped approval revived');
   await publish('Confirmed stopped');
   await log('running, completion and host cancellation after two interruptions');
   return
  }
  await until(()=>!view.offline&&find('Catch up')&&view.rows?.length>=size+1,'multiple pages after offline approval');
  check(!stale&&!accept()&&!view.pending.size&&!view.run&&!$('#peerTasks').textContent.includes('승인 대기'),'old approval resurrected')
 }finally{watch.disconnect()}
 check(view.rows.length===size+1&&view.rows[0].text.includes('Windows_OK')&&$('#peerDraft')?.value===draft,'lost command or draft');
 const pairs=$$('#peerLog .reply');
 check(pairs.length===size+1&&$$('#peerLog .utter').length===size+1&&new Set(view.rows.map(t=>t.run)).size===size+1,'duplicate or missing turns');
 for(let i=0;i<size;i++){
  const row=view.rows[i+1];
  check(row.prompt===question(i)&&row.text===answer(i)&&!row.streaming&&pairs[i+1].dataset.key==='reply-'+row.run,'wrong PC message at '+i)
 }
 check(view.rows.at(-1).error==='작업 중단'&&$('#peerTasks').textContent.includes('중단'),'last task outcome');
 await log('273 additional turns in order, no stale approval, stop status and draft preserved');
 await publish('Ready privacy');
 await until(()=>view.offline,'second disconnect');
 await until(()=>!remoteUI.current()&&!find('Catch up'),'private during gap');
 check(!$('#peerDraft')&&!$('#peerLog')&&!$('.liveProjects').textContent.includes('Catch up'),'stale transcript');
 await publish('Viewer removed');
 await until(()=>find('Catch up')?.start&&find('Catch up').start!==old.start,'new grant');
 await remoteUI.view(find('Catch up'));
 check($('#peerDraft').value===''&&remoteUI.current().rows?.length===size+1,'stale draft or incomplete regrant');
 await publish('Viewer done');
 await log('removed private session after second outage, fresh access did not inherit old draft')
}
