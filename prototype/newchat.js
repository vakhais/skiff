'use strict';
// The start screen for a conversation. Nothing is added to the workspace, the
// catalog or a paired computer until the first message is sent.
// A chosen computer or repository is never replaced by another one: if it goes
// away, the user picks again before anything runs.
function startMembers(group,filter,owner,ownerPending){
 const members=group.members.filter(m=>m.local?m.roots.length:m.targets?.length).map(m=>({id:m.key,peer:m.peer||'',host:m.host||'',roots:m.local?m.roots:m.targets,local:!!m.local}));
 if(!filter&&ownerPending&&!members.some(m=>m.peer===owner))members.unshift({id:'pending/'+owner,peer:owner,host:'',roots:[],pending:true});
 return members
}
function pickStart(members,chosen,filter){
 let member;
 if(!chosen.member)member=members.find(m=>filter&&(m.peer||'local')===filter)||members[0];
 else member=members.find(m=>m.id===chosen.member)||
  (chosen.member.startsWith('pending/')?members.find(m=>'pending/'+m.peer===chosen.member):null);
 if(!member)return {member:null,root:null};
 return {member,root:chosen.repo?member.roots.find(r=>r.id===chosen.repo)||null:member.roots[0]||null}
}

const newChat=(()=>{
 const textKey='skiff.view.newChat.'+storageKey,privacyKey=textKey+'.private';
 let privateDraft=false;
 try{privateDraft=localStorage.getItem(privacyKey)==='1'}catch{}
 function rememberPrivacy(hidden){
  privateDraft=hidden;
  try{if(hidden)localStorage.setItem(privacyKey,'1');else localStorage.removeItem(privacyKey)}catch{}
 }
 let st=null,text='',saveText,sending=false,git=null,ticket=0,picking=false;
 try{text=localStorage.getItem(textKey)||''}catch{}
 const active=()=>!!st;
 function setText(value){
  text=value;clearTimeout(saveText);
  const keep=()=>{
   // Before the draft goes the id it will be sent under, wherever that is.
   if(value)place();
   try{value?localStorage.setItem(textKey,value):localStorage.removeItem(textKey)}catch{}
  };
  // Sent: it must not come back as a draft after a restart.
  if(value)saveText=setTimeout(keep,250);else keep()
 }
 // The id a conversation will be made under, for each place it can start at.
 const ids=createStartIds(localStorage,'skiff.view.newChat.ids.'+storageKey,()=>crypto.randomUUID());
 const spot=(member,root)=>(member.peer||'local')+'/'+root.id;
 // A conversation has it already, or it was made private and this one is not.
 const started=id=>state.sessions.some(s=>s.uid===id);
 const taken=id=>started(id)||!st?.hidden&&remoteUI.isPrivate({uid:id});
 // The app ended after a conversation took the draft over and before the draft
 // was cleared here. It is there, so it is not offered a second time.
 function settle(){
  pickedRefs.settle(started);
  for(const {at,id} of ids.list()){
   const s=state.sessions.find(s=>s.uid===id);
   if(!s)continue;
   const body=text.trim();
   if(body&&[s.draft,s.first?.text,...[...(s.messages||[]),...queueOf(s)].map(x=>x.text)].includes(body))setText('');
   ids.drop(at)
  }
  if(!text.trim()||started(pending()?.id))handed()
 }
 // A first message on its way: where to, as what and under which rights. It is
 // written before anything is sent and goes with the draft. What is left of it
 // on a start means that nobody knows how the sending ended.
 const sentKey='skiff.view.newChat.sent.'+storageKey;
 function pending(){
  try{
   const x=JSON.parse(localStorage.getItem(sentKey));
   return typeof x?.id==='string'&&typeof x.text==='string'?x:null
  }catch{return null}
 }
 const handed=()=>{try{localStorage.removeItem(sentKey)}catch{}};
 function checkpoint(v,id,body,cites){
  const x={id,text:body,cites,project:st.project,peer:v.member.peer,member:v.member.id,repo:v.root.id,provider:v.provider,hidden:st.hidden,...v.first};
  clearTimeout(saveText);
  try{
   localStorage.setItem(sentKey,JSON.stringify(x));localStorage.setItem(textKey,text);
   if(ids.saved(spot(v.member,v.root),id)&&pending()?.id===id&&localStorage.getItem(textKey)===text)return
  }catch{}
  throw Error('초안을 저장하지 못해 보내지 않았어요. 저장 공간을 확인하세요.')
 }
 // The draft, its id and its references leave the disk after the conversation
 // that took them is there. If the app ends before that, they come back as the
 // same request.
 async function release(s,at){
  await save();
  try{if(!localStorage.getItem(storageKey)?.includes(s.uid))return}catch{return}
  if(!text)setText('');
  if(pending()?.id===s.uid)handed();
  pickedRefs.settle(started);
  if(ids.saved(at,s.uid))ids.drop(at)
 }
 // Restore the exact choice. A narrower cap or an unknown mode needs a new choice.
 function resume(s){
  const x=pending(),cap=localRoot(s)?.level||0;
  if(!x||x.id!==s.uid||x.text!==text.trim())return;
  if(x.plan)planSessions.add(s.uid);
  if(x.model)selectModel(s,x.model,x.effort);
  st.choose=![0,1,2,4,5].includes(x.mode)||x.mode>cap;
  setMode(s,st.choose?Math.min(2,cap):x.mode)
 }
 // Who gets what is picked here: the conversation this screen would start.
 function place(v=st&&view()){
  if(!v||v.note||!v.group||!v.member||!v.root||!v.provider||st.hidden&&v.member.peer)return null;
  const at=[v.root.name,hostName(v.member)].filter(Boolean).join(' · ');
  if(!v.member.peer)return v.chat&&{fresh:true,key:v.chat.uid,s:v.chat,at};
  const id=ids.of(spot(v.member,v.root),v.provider);
  return {fresh:true,key:'@new:'+id,peer:v.member.peer,create:{id,target:v.root.id,provider:v.provider,composer:true},scope:v.root.scope,at}
 }
 function insert(to,more){
  const el=$('#newChatText');
  if(!el||sending||place()?.key!==to.key)return false;
  setText([text.trimEnd(),more].filter(Boolean).join('\n\n')+'\n\n');
  el.value=text;focus();
  return true
 }
 function candidates(g,filter){
  const owner=knownOwners[g.id];
  return startMembers(g,filter,owner,!!owner&&remoteUI.pendingPeer(owner))
 }
 const startable=g=>startMembers(g).length>0;
 const groups=()=>explorerModel().groups.filter(startable);
 const any=()=>nativeProjects()&&groups().length>0;
 // Keep only opaque IDs here. A suggestion can choose a repository on the
 // selected owner. It can never switch the owner, revive a grant or redirect
 // a draft already bound to another target.
 const lastKey=textKey+'.target';
 function lastStart(){
  try{return JSON.parse(localStorage.getItem(lastKey))}catch{return null}
 }
 function rememberStart(v){
  try{localStorage.setItem(lastKey,JSON.stringify({project:v.group.id,member:v.member.id,repo:v.root.id}))}catch{}
 }
 function suggested(){
  const model=explorerModel(),room=remoteUI.current();
  const own=room?model.forRoom(room):model.forLocal(projectFor(cur())?.id);
  if(own&&startable(own)&&(room||!projectHome()))return own;
  const last=lastStart(),all=model.groups.filter(startable);
  return all.find(g=>g.id===last?.project&&startMembers(g).some(m=>m.id===last.member&&m.roots.some(r=>r.id===last.repo)))||
   (own&&startable(own)?own:all[0])
 }
 function suggestedRepo(project,filter,room){
  const {member}=pickStart(candidates(project,filter),{},filter);
  if(!member?.roots.length)return null;
  const last=lastStart(),id=room?room.target:cur().localId;
  if(!st&&!ui.botPage&&(room||!projectHome())&&member.peer===(room?.peer||'')&&member.roots.some(r=>r.id===id))return id;
  return last?.project===project.id&&last.member===member.id&&member.roots.some(r=>r.id===last.repo)?last.repo:null
 }
 function forget(s){
  if(!s||state.sessions.includes(s))return;
  sessionModes.delete(s.uid);planSessions.delete(s.uid);pickedFiles.delete(s.uid)
 }
 function open(project,filter=null){
  if(!project)return toast('연결 상태를 확인해 주세요.');
  if(sending)return focus();
  if(!filter&&!candidates(project).length)return toast('이 프로젝트에서 새 대화를 시작할 수 있는 컴퓨터가 없어요.');
  if(filter&&!startMembers(project).some(m=>(m.peer||'local')===filter))return toast('표시 중인 컴퓨터에 이 프로젝트가 없어요.');
  closeProjectPage(false);
  const room=remoteUI.current();
  const repo=suggestedRepo(project,filter,room);
  const origin=ui.botPage||!st?{room:room?remoteUI.bookmark():null,bot:ui.botPage,expanded:ui.expanded}:st.origin;
  remoteUI.leave();
  if(!st||st.project!==project.id||filter&&st.filter!==filter){
   forget(st?.chat);
   st={project:project.id,key:project.key,filter,member:null,repo,hidden:privateDraft,models:new Map(),efforts:new Map(),choices:new Map(),
    provider:st?.provider||room?.provider||cur().provider||agentProviders.find(p=>p.ready)?.id||'codex',chat:null};
   settle();
   // Not today's defaults: another computer or agent would run it again.
   const x=pending();
   if(x?.text===text.trim()&&x.project===project.id&&(!filter||(x.peer||'local')===filter)){
    Object.assign(st,{member:x.member,repo:x.repo,provider:x.provider,hidden:!!x.hidden||privateDraft,fixed:true});
    // Local recovery belongs to resume(), including selected-file modes.
    if(x.peer){
     st.plan=!!x.plan;
     if(!executionModes.includes(x.mode))st.choose=true;else st.mode=x.mode;
     if(x.model){st.models.set(x.provider,x.model);if(x.effort)st.efforts.set(x.provider,{[x.model]:x.effort})}
    }
   }
  }
  st.origin=origin;
  finishMark();
  ui.botPage=false;ui.expanded=false;ui.drawer=false;ui.mobileTool=false;ui.detail=null;git=null;
  update();focus()
 }
 // A provider thread cannot be reopened by another provider. Only an
 // explicit "새 대화" selection opens this empty start screen.
 function other(project,host,repo,provider,model,effort){
  if(!project||sending)return false;
  const member=startMembers(project).find(m=>(m.peer||'local')===host&&m.roots.some(r=>r.id===repo));
  if(!member)return toast('이 컴퓨터에서 저장소를 확인할 수 없어요.');
  open(project,host);
  if(!st)return false;
  selectSource(member,{id:repo});
  Object.assign(st,{member:member.id,repo,provider,fixed:true});
  rememberModel(provider,model,effort);refresh();focus();
  return false
 }
 // The two machines can report different model lists for the same CLI.
 // Restore an explicit choice only when returning to its original target.
 function selectSource(member,root){
  const id=spot(member,root);
  if(st.source&&st.source!==id){
   const {provider,models,efforts,fixed}=st;
   st.choices.set(st.source,{provider,models,efforts,fixed});
   Object.assign(st,st.choices.get(id)||{provider,models:new Map(),efforts:new Map(),fixed:false})
  }
  st.source=id
 }
 function rememberModel(provider,model,effort){
  const choices={...st.efforts.get(provider)};
  rememberLevel(choices,provider,model,effort);
  st.models.set(provider,model);st.efforts.set(provider,choices)
 }
 function close(){
  if(!st)return;
  if(!text)rememberPrivacy(false);
  forget(st.chat);st=null;git=null;ticket++
 }
 function leave(){
  if(sending||!st)return;
  const origin=st.origin;
  close();
  if(origin?.room&&remoteUI.revisit(origin.room))return;
  ui.botPage=!!origin?.bot;ui.expanded=!!origin?.expanded;
  update();
  if(ui.botPage)$('#botDraft')?.focus();
  else if(!ui.expanded)focusDraft()
 }
 function focus(){
  const el=$('#newChatText');
  if(!el)return;
  prepareModel(view());
  el.focus({preventScroll:true});el.setSelectionRange(el.value.length,el.value.length)
 }
 // A restored non-default model or effort needs a provider catalog before
 // queueFirst can accept it. Overlap that read with composing, never start
 // a turn, transmit draft text or block Send on a speculative request.
 function prepareModel(v){
  const peer=v.member?.peer,model=v.first?.model,provider=v.provider;
  if(!peer||!model||v.block||v.note||sending||v.root.offline||
    (!v.first.effort&&v.root.first?.models?.[provider]===model))return;
  const key=JSON.stringify([peer,v.root.id,provider]);
  if(st.prepared===key)return;
  st.prepared=key;
  remoteUI.rpc(peer,{op:'models',target:v.root.id,provider}).catch(()=>{})
 }
 function view(){
  const every=explorerModel().groups,group=every.find(g=>g.id===st.project)||every.find(g=>g.key===st.key)||null;
  const all=every.filter(g=>g===group||startable(g));
  if(!group)return {all,group:null,members:[],member:null,root:null,providers:[],provider:null};
  const members=candidates(group,st.filter);
  const {member,root}=pickStart(members,st,st.filter);
  // Fix the first choice, so another computer coming online cannot take over.
  if(member&&!st.member)st.member=member.id;
  if(member&&st.member!==member.id)st.member=member.id;
  if(root&&!st.repo)st.repo=root.id;
  if(member&&root)selectSource(member,root);
  const offline=!!member?.peer&&remoteUI.offline(member.peer);
  const providers=!root?[]:member.peer?root.choices.map(id=>({id,name:providerNames[id]||id,ready:true})):agentProviders;
  const preset=!st.fixed&&root?(member?.peer?root.first?.preferred:modelDefault(projectFor({localId:root.id}))):null;
  const ready=providers.filter(p=>p.ready),provider=(ready.find(p=>p.id===(preset?.provider||st.provider))||(!st.fixed&&!preset&&ready[0]))?.id||null;
  const note=member?.pending?'연결 확인 중…':offline&&!(root&&remoteUI.keeps(member.peer))?hostName(member)+' 연결이 끊겼어요.':!member?'실행 컴퓨터를 다시 선택하세요.':!root?'레포를 다시 선택하세요.':!provider?ready.length?'선택한 에이전트를 사용할 수 없어요. 다른 에이전트를 선택하세요.':'사용할 수 있는 에이전트가 없어요.':'';
  const v={all,group,members,member,root,providers,provider,offline,note};
  if(note)return v;
  const peer=member.peer,chat=peer?null:chatFor(root,provider);
  const cap=peer?root.first?.cap:root.level,mode=st.mode??(chat?modeOf(chat):defaultMode(cap??2));
  const plan=st.plan??(chat&&planSessions.has(chat.uid))??false;
  const model=st.models.get(provider)??(peer?root.first?.models?.[provider]:modelOf(chat))??null;
  const effort=provider==='antigravity'?undefined:st.efforts.has(provider)?st.efforts.get(provider)?.[model]:
   preset?.provider===provider&&preset.model===model?preset.effort:chat?.effort;
  const block=peer&&effort&&!root.first?.effortSupport?'추론 강도를 유지하려면 실행 컴퓨터의 Skiff를 업데이트하세요.':
   peer&&st.hidden?'비공개 대화는 이 기기에서만 시작할 수 있어요. 실행 컴퓨터를 되돌리거나 공유를 선택하세요.':
   peer&&(!root.first||!root.hosted)?'첫 메시지 설정을 사용하려면 실행 컴퓨터의 Skiff를 업데이트하세요.':
   st.choose||mode>cap||peer&&mode<2?'이 컴퓨터에서 사용할 실행 모드를 선택하세요.':'';
  if(chat&&!block){
   if(st.mode!=null)setMode(chat,mode);
   if(plan)planSessions.add(chat.uid);else planSessions.delete(chat.uid);
   if(st.models.has(provider)){chat.efforts={...st.efforts.get(provider)};selectModel(chat,model,effort)}
  }
  return {...v,cap,chat,first:{mode,plan,model,...(effort?{effort}:{})},block}
 }
 const hostName=m=>m.peer?m.host||remoteUI.peers()[m.peer]?.name||'기본 컴퓨터':remoteUI.machine();
 // A real session object that is not in the workspace yet. Mode, plan, model
 // and file selection use the same rules as an open conversation.
 function chatFor(root,provider){
  if(st.chat?.localId!==root.id){forget(st.chat);st.chat=agentSession(provider,root,ids.of('local/'+root.id,'',taken));resume(st.chat)}
  else if(st.chat.provider!==provider)st.chat={...agentSession(provider,root,st.chat.uid),...(st.chat.restrictedMode!=null?{restrictedMode:st.chat.restrictedMode}:{})};
  return st.chat
 }
 // Keep the destination visible outside the picker. Choices use the same
 // member and root identities as the first request, never their display names.
 function destination(v){
  const host=v.member?hostName(v.member):'컴퓨터 선택',project=v.group?.name||'프로젝트 선택';
  const repo=v.root?.name!==project?v.root?.name:'';
  const place=[host,project,repo,v.root?.branch,st.hidden?'비공개':''].filter(Boolean).join(' · ');
  return btn('newChat:where',ic(st.hidden?'Lock':'Monitor',14,st.hidden?'gold':'')+
   '<span class="cut startHost">'+esc(host)+'</span><span class="cut">'+esc(project)+'</span>'+
   (repo?'<span class="cut startRepo">'+esc(repo)+'</span>':'')+ic('ChevronDown',12),
   'cPill startPlace','실행 위치 · '+place,'aria-haspopup="dialog" aria-expanded="false"'+(sending?' disabled':''))
 }
 function targets(v){
  const section=(id,title,icon,items,selected)=>items.length?'<section role="group" aria-label="'+title+'"><h3>'+title+'</h3>'+
   each(items,item=>{
    const label=id==='startComputer'?hostName(item):item.name;
    return '<button type="button" class="treeItem" data-choice="'+id+'" data-value="'+esc(item.id)+'" aria-pressed="'+(item.id===selected)+'">'+
     ic(icon,14)+'<span class="cut grow">'+esc(label)+'</span>'+(item.branch?'<small class="cut">'+esc(item.branch)+'</small>':'')+
     (item.id===selected?ic('Check',14):'')+'</button>'
   })+'</section>':'';
  const local=v.member&&!v.member.peer,shared=v.root&&(!local||remoteUI.sharesLocal(v.root));
  return section('startProject','프로젝트','Folder',v.all,v.group?.id)+
   section('startComputer','실행 컴퓨터','Monitor',v.members,v.member?.id)+
   section('startRepo','시작 저장소','GitBranch',v.member?.roots||[],v.root?.id)+
   (v.root?'<section><button type="button" id="newChatPrivate" data-go="newChat:private" class="treeItem" aria-pressed="'+st.hidden+'"'+(!local&&!st.hidden?' disabled':'')+'>'+
    ic(st.hidden?'Lock':'Link2',14)+'<span class="grow">비공개</span>'+(st.hidden?ic('Check',14):'<small>'+(shared?'공유 중':'프로젝트 공유 안 함')+'</small>')+'</button></section>':'')
 }
 let picker;
 function paintPicker(v){
  if(!picker?.box.isConnected){picker=null;return}
  const {box,place}=picker,body=box.querySelector('#newChatBar');
  const prev=box.contains(document.activeElement)&&document.activeElement;
  const html=targets(v);
  if(picker.html!==html){
   body.innerHTML=picker.html=html;
   if(prev){
    const next=$$('button',body).find(b=>prev.id?b.id===prev.id:b.dataset.choice===prev.dataset.choice&&b.dataset.value===prev.dataset.value);
    (next||box).focus({preventScroll:true})
   }
  }
  const panel=box.querySelector('#newChatGit'),files=gitPanel(v);
  if(picker.files!==files){panel.innerHTML=picker.files=files;panel.hidden=!files}
  place()
 }
 function locations(anchor,v){
  const frame=picker=skiffMenus.surface(anchor,'startPicker','실행 위치');
  frame.toggle=true;
  const {box}=frame;
  box.setAttribute('role','dialog');
  box.innerHTML='<div id="newChatBar"></div><div id="newChatGit" class="newGit"></div>';
  const items=()=>$$('button:enabled',box);
  frame.key=e=>{
   if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
   e.preventDefault();
   const a=items(),i=a.indexOf(document.activeElement);
   if(!a.length)return;
   a[e.key==='Home'?0:e.key==='End'?a.length-1:(i+(e.key==='ArrowUp'?-1:1)+a.length)%a.length]?.focus()
  };
  box.addEventListener('click',e=>{
   const b=e.target.closest('button');
   if(!st||sending||!b||b.disabled||!box.isConnected)return;
   if(b.id==='newChatPrivate')return action('private');
   if(b.dataset.choice)choose(b.dataset.choice,b.dataset.value)
  });
  paintPicker(v);
  (box.querySelector('button[aria-pressed=true]')||items()[0]||box).focus({preventScroll:true})
 }
 function foot(v){
  const s=v.chat,agent=!!v.member?.peer||s&&agentOn(s),picked=s&&pickedFiles.get(s.uid);
  const tools=v.first?ib('newChat:pick','Plus',agent?'파일 선택 · 메시지에 경로 참조':picked?'파일 다시 선택 · '+picked.files.length+'개 선택됨':'보낼 파일 선택 · 최대 8개','cIc',15)+
   (picked&&!agent?'<small>'+picked.files.length+'개</small>':'')+
   destination(v)+liveModeTools(v.first.mode,v.first.plan,v.cap==null?'미확인':levelName({level:v.cap}),'newChat:modes',agent):destination(v);
  const label=v.provider?providerNames[v.provider]||v.provider:'에이전트 선택';
  const agentButton=!v.first&&v.providers.length?btn('newChat:agents',(v.provider?providerMark(v.provider):'')+'<span class="cut">'+esc(label)+'</span>'+ic('ChevronDown',12),'cPill dockAgent','에이전트 · '+label,'aria-haspopup="listbox" aria-expanded="false"'):'';
  return liveDockBar({tools,agent:agentButton,provider:v.provider,modelGo:v.first&&'newChat:models',model:pickedModel(v.provider,v.first?.model,v.first?.effort),
   actions:btn('newChat:send',sending?'<i class="spin"></i>':ic('ArrowUp',15),'sendIcon',sending?'대화를 만드는 중':'대화 시작 · Enter',v.note||v.block||sending?'disabled':'')})
 }
 function gitPanel(v){
  if(!v.root||!v.member)return '';
  const peer=v.member.peer;
  if(!v.first||v.offline||peer&&!v.root.first?.git||!peer&&!agentOn(v.chat)){
   git=null;ticket++;
   return v.note?'':'<p>'+esc(v.offline?'다시 연결되면 Git 내역을 표시해요.':'Git 조회 권한이 필요해요.')+'</p>'
  }
  const id=spot(v.member,v.root);
  if(git?.id!==id)loadGit(v,id);
  if(git.problem)return '<p>'+esc(git.problem)+'</p>';
  if(!git.base)return '<p>Git 내역을 불러오는 중…</p>';
  // A file with staged and unstaged edits comes back as two rows.
  const files=[...new Map([...git.base.files].reverse().map(f=>[f.path,f])).values()].reverse(),more=files.length-8;
  if(!files.length)return '';
  return '<h3>커밋 전 변경 '+files.length+'</h3>'+
   each(files.slice(0,8),f=>'<div class="row rvFile" title="'+esc(f.path)+'">'+reviewView.pathHtml(f.path)+'<span class="grow"></span><small class="newChange'+(f.change==='U'?' red':'')+'">'+(changeWord[f.change]||'수정')+'</small></div>')+
   (more>0?'<p>외 '+more+'개'+(git.base.clipped?' 이상':'')+'</p>':'')
 }
 const changeWord={A:'새 파일','?':'새 파일',D:'삭제',U:'충돌',T:'유형 변경'};
 // The same read-only query as the Git tab, for a registered local repository.
 const preview=(v,kind,dir)=>remoteUI.rpc(v.member.peer,{op:'startPreview',target:v.root.id,provider:v.provider,kind,dir,...(kind==='git'?{statusOnly:true}:{})});
 async function loadGit(v,id){
  const mine=++ticket,root=v.root;git={id,base:null};
  const ask=request=>sourceApi('git_history',{request:{project:root.id,worker:null,...request}});
  try{
   const base=v.member.peer?(await preview(v,'git')).base:await ask({action:'status'});
   if(mine===ticket)git={id,base}
  }catch(e){if(mine===ticket)git={id,problem:String(e)}}
  if(mine===ticket&&st)refresh()
 }
 function page(){
  const v=view();
  return landingShell(viewTabs(viewTab('showChat','<span class="cut">새 대화</span>',true,'새 대화',{cls:'chatTab',close:ib('newChat:leave','X','새 대화 닫기','flatIc',13)})),
   '',
   '<section class="newChat composer liveComposer" aria-label="새 대화">'+
   '<div id="newChatNote" role="status">'+esc(v.group?v.note||v.block:'프로젝트를 다시 선택하세요.')+'</div>'+
   '<div class="entry compDock"><div id="newChatRefs">'+pickedRefs.startChips()+'</div>'+
   '<textarea id="newChatText" rows="2" aria-label="새 대화 메시지" placeholder="무엇을 만들까요?"'+(sending?' readonly':'')+'>'+esc(text)+'</textarea>'+
   '<div id="newChatFoot" class="row inputBar compFoot">'+foot(v)+'</div></div></section>')
 }
 // Catalog updates arrive while the user types. Never replace the text field.
 function refresh(){
  if(!st||!$('#newChatText'))return;
  const v=view();
  prepareModel(v);
  for(const [id,html] of [['newChatFoot',foot(v)],['newChatNote',esc(v.group?v.note||v.block:'프로젝트를 다시 선택하세요.')],['newChatRefs',pickedRefs.startChips()]]){
   const el=$('#'+id),kept=document.createElement('div');kept.innerHTML=html;
   if(!el||el.innerHTML===kept.innerHTML)continue;
   if(id==='newChatFoot'){patchLiveContent(el,html,true);continue}
   const inside=el.contains(document.activeElement)?document.activeElement:null,key=inside&&(inside.id?'#'+inside.id:'[data-go="'+inside.dataset.go+'"]');
   el.replaceChildren(...kept.childNodes);
   if(key)$(key,el)?.focus({preventScroll:true})
  }
  $('#newChatText').readOnly=sending;
  paintPicker(v)
 }
 function choose(id,value){
  if(sending)return;
  const prev=view();
  if(id!=='agent'&&prev.first){
   if(prev.first.mode<=4)st.mode=prev.first.mode;
   st.plan=prev.first.plan
  }
  if(id==='startProject'){const g=groups().find(g=>g.id===value);if(g)Object.assign(st,{project:g.id,key:g.key,filter:null,member:null,repo:null})}
  if(id==='startComputer'){
   const roots=prev.members.find(m=>m.id===value)?.roots||[];
   const same=roots.filter(r=>prev.root?.repoKey&&r.repoKey===prev.root.repoKey);
   Object.assign(st,{member:value,repo:same.length===1?same[0].id:null})
  }
  if(id==='startRepo')st.repo=value;
  if(id==='agent'){st.provider=value;st.fixed=true}
  refresh()
 }
 // Another agent cannot take over an id that may be in use. What was chosen for
 // the conversation goes along to the new one.
 function renew(at){
  const old=st.chat,choose=st.choose;
  ids.drop(at);
  if(!old||view().chat!==old)return;
  const mode=modeOf(old),plan=planSessions.has(old.uid),files=pickedFiles.get(old.uid);
  forget(old);st.chat=null;
  const s=view().chat;
  if(!s)return;
  setMode(s,mode);st.choose=choose;
  if(plan)planSessions.add(s.uid);
  if(files)pickedFiles.set(s.uid,files)
 }
 // Opens the conversation. With submit, also sends the first message; the text
 // stays here until the new conversation owns it.
 async function create(submit=false){
  if(!st||sending)return;
  const v=view(),body=text.trim();
  if(v.note||v.block||!v.group)return toast(v.note||v.block||'프로젝트를 다시 선택하세요.');
  if(submit&&!body)return focus();
  if(new TextEncoder().encode(body).length>64000)return toast('메시지는 64KB까지 보낼 수 있어요.');
  if(submit&&v.chat&&!agentOn(v.chat)&&!pickedFiles.get(v.chat.uid))return toast('이 요청에 포함할 파일을 선택하세요.');
  let refs;
  try{refs=pickedRefs.starting()}catch(e){return toast(e.message)}
  const mine=st,here=()=>st===mine&&projectHome(),at=spot(v.member,v.root);
  const to=place(v),id=to.create?.id||to.key,cites=refs.map(r=>r.cite),left=submit&&pending();
  // The same words may be at work already. Somewhere else, with another agent
  // or without what was picked they are one more request, so the user says so.
  const other=left&&left.id===id&&left.provider!==v.provider;
  if(left?.text===body&&other&&refs.length)return toast('앞선 전송에 쓴 참조예요. 에이전트를 되돌리거나 참조를 지우세요.');
  if(left?.text===body&&(left.id!==id||other||String(left.cites)!==String(cites)))
   return confirmChoice('이미 보냈을 수 있는 메시지예요','앞선 전송의 결과를 확인하지 못했어요. 새로 보내면 같은 작업이 두 번 실행될 수 있어요.','새로 보내기',()=>{
    closeModal();
    if(st!==mine||text.trim()!==body)return;
    handed();if(other)renew(at);
    create(true)
   });
  if(submit&&st.choose)return toast('이전 실행 모드를 이어 쓸 수 없어요. 실행 모드를 선택한 뒤 보내세요.');
  let owned=false;
  sending=true;refresh();
  try{
   if(v.member.peer)ids.tried(at,v.provider);
   if(submit)checkpoint(v,id,body,cites);
   if(v.member.peer){
    const made=await remoteUI.start(v.member.peer,v.root.id,v.provider,{id,text:submit?body:'',cites,first:v.first,here,
     opened:(key,sent)=>{rememberStart(v);if(submit){setText('');handed()}sent?pickedRefs.clear('@new'):pickedRefs.move('@new',key);ids.drop(at);close()}});
    // It was made while another view was open. What was picked needs its id.
    if(!made&&!refs.length)ids.drop(at);
    return made
   }
   const s=v.chat;
   if(mine.hidden){
    await remoteUI.makePrivate(s.uid);
    const next=here()&&view();
    if(!next||next.chat!==s||next.root?.id!==v.root.id)return toast('대화를 시작하지 않았어요. 새 대화에서 내용을 확인하고 다시 보내세요.')
   }
   const first=submit&&{id:await firstRequestId(s.uid,[v.provider,body,cites]),text:body};
   if(!here()||view().chat!==s)return toast('대화를 시작하지 않았어요. 새 대화에서 내용을 확인하고 다시 보내세요.');
   if(submit){s.draft=body;s.first=first;clearTimeout(saveText);text=''}
   s.refs.push(...refs.map(({at,...r})=>r));
   state.sessions.push(s);sending=false;owned=true;
   rememberStart(v);
   const kept=release(s,at);
   openSession(state.sessions.length-1);focusDraft();
   if(submit)await send();
   await kept;
   return s
  }catch(e){toast(String(e?.message??e).replace('remote_offline: ',''))}
  // Back here nothing was sent, or the conversation has it.
  finally{if(submit&&!owned)handed();sending=false;refresh()}
 }
 async function action(go){
  if(!st)return;
  if(go==='leave')return leave();
  const v=view(),s=v.chat,anchor=document.querySelector('[data-go="newChat:'+go+'"]');
  if(go==='send')return create(true);
  if(sending||!anchor)return;
  if(go==='where')return locations(anchor,v);
  if(go==='private'){
   if(v.member?.peer&&!st.hidden)return;
   st.hidden=!st.hidden;rememberPrivacy(st.hidden);return refresh()
  }
  if(go==='agents')return skiffMenus.list(anchor,v.providers.map(p=>p.ready?
   {label:p.name,icon:'Bot',run:()=>choose('agent',p.id)}:
   {label:p.name,description:agentSetupHint(p),icon:'Settings',run:()=>settings(4)}
  ),{name:'에이전트',width:260,selected:v.providers.findIndex(p=>p.id===v.provider)});
  if(!v.first)return;
  const mine=st,valid=()=>st===mine&&!sending&&view().root?.id===v.root.id&&view().member?.id===v.member.id&&view().provider===v.provider;
  if(go==='modes')return liveModeMenu(anchor,v.first.mode,v.cap??0,{host:hostName(v.member),select:n=>{
   if(!valid())return;
   st.mode=n;st.choose=false;refresh()
  },plan:v.first.plan,togglePlan:(v.member.peer||agentOn(s))&&(()=>{if(valid()){st.plan=!v.first.plan;refresh()}})});
  if(go==='models'){
   if(v.offline)return toast('실행 컴퓨터에 연결되면 모델을 선택할 수 있어요.');
   return openModels(anchor,{
    provider:v.provider,providers:v.providers.map(p=>p.id),valid,
     setup:id=>{
      const p=v.providers.find(p=>p.id===id);
      if(!v.member.peer&&p&&!p.ready)return {label:agentSetupHint(p),open:()=>settings(4)}
     },
    model:v.first.model,effort:v.first.effort,efforts:st.efforts.get(v.provider),
    supported:!v.member.peer||!!v.root.first?.effortSupport,
    load:id=>{
     const p=v.providers.find(p=>p.id===id);
     if(!p?.ready)throw Error(p?agentSetupHint(p):'에이전트 설정을 확인하세요.');
     return v.member.peer?remoteUI.rpc(v.member.peer,{op:'models',target:v.root.id,provider:id}):workerModels(id)
    },
    select:(model,effort,id)=>{
     if(!valid())return false;
     rememberModel(id,model,effort);
     st.provider=id;st.fixed=true;
     if(!v.member.peer){(state.startModels||={})[id]=model;save()}
     refresh()
    }
   })
  }
  if(go==='pick'){
   if(v.member.peer){
    if(v.offline||!v.root.first?.files)return toast(v.offline?'연결되면 파일을 선택할 수 있어요.':'실행 컴퓨터의 파일 탐색 권한이 필요해요.');
    return remoteUI.pickFrom(anchor,v.root.name,()=>valid()&&view().root.first?.files,dir=>preview(v,'tree',dir),path=>{
     if(!valid())return;
     const el=$('#newChatText');
     el.value+=(el.value&&!/\s$/.test(el.value)?' ':'')+'@'+JSON.stringify(path)+' ';setText(el.value);focus()
    })
   }
   if(picking)return;
   let pick;picking=true;
   try{pick=await sourceApi('pick_sources',{project:s.localId,session:s.uid})}finally{picking=false}
   if(!pick||st?.chat!==s)return;
   pickedFiles.set(s.uid,pick);
   const el=$('#newChatText');
   if(agentOn(s)&&el){
    el.value+=(el.value&&!/\s$/.test(el.value)?' ':'')+pick.files.map(path=>'@'+JSON.stringify(path)).join(' ')+' ';setText(el.value)
   }
   refresh();focus()
  }
 }
 document.addEventListener('input',e=>{if(e.target.id==='newChatText')setText(e.target.value)});
 return {place,insert,active,any,suggested,open,other,close,leave,focus,page,refresh,create,action,choose,state:()=>st&&{...st,sending,text},view}
})();
