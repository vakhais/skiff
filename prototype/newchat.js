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
 const textKey='skiff.view.newChat.'+storageKey;
 let st=null,text='',saveText,sending=false,git=null,ticket=0,picking=false;
 try{text=localStorage.getItem(textKey)||''}catch{}
 const active=()=>!!st;
 function setText(value){
  text=value;clearTimeout(saveText);
  saveText=setTimeout(()=>{try{value?localStorage.setItem(textKey,value):localStorage.removeItem(textKey)}catch{}},250)
 }
 function candidates(g,filter){
  const owner=knownOwners[g.id];
  return startMembers(g,filter,owner,!!owner&&remoteUI.pendingPeer(owner))
 }
 const startable=g=>startMembers(g).length>0;
 const groups=()=>explorerModel().groups.filter(startable);
 const any=()=>nativeProjects()&&groups().length>0;
 // Last used project first, so a start from an empty view does not guess.
 function suggested(){
  const model=explorerModel(),own=model.forLocal(projectFor(cur())?.id);
  return own&&startable(own)?own:groups()[0]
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
  remoteUI.leave();
  if(!st||st.project!==project.id||filter&&st.filter!==filter){
   forget(st?.chat);
   st={project:project.id,key:project.key,filter,member:null,repo:null,hidden:false,
    provider:st?.provider||cur().provider||agentProviders.find(p=>p.ready)?.id||'codex',chat:null,request:null}
  }
  finishMark();
  ui.botPage=false;ui.expanded=false;ui.drawer=false;ui.mobileTool=false;ui.detail=null;git=null;
  update();focus()
 }
 function close(){
  if(!st)return;
  forget(st.chat);st=null;git=null;ticket++
 }
 function leave(){if(sending)return;close();update();focusDraft()}
 function focus(){
  const el=$('#newChatText');
  if(!el)return;
  el.focus({preventScroll:true});el.setSelectionRange(el.value.length,el.value.length)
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
  const offline=!!member?.peer&&remoteUI.offline(member.peer);
  const providers=!root?[]:member.peer?root.choices.map(id=>({id,name:providerNames[id]||id,ready:true})):agentProviders;
  const ready=providers.filter(p=>p.ready),provider=(ready.find(p=>p.id===st.provider)||ready[0])?.id||null;
  const note=member?.pending?'연결 확인 중…':offline&&!(root&&remoteUI.keeps(member.peer))?hostName(member)+' 연결이 끊겼어요.':!member?'실행 컴퓨터를 다시 선택하세요.':!root?'레포를 다시 선택하세요.':!provider?'사용할 수 있는 에이전트가 없어요.':'';
  return {all,group,members,member,root,providers,provider,offline,note,chat:!note&&!member.peer?chatFor(root,provider):null}
 }
 const hostName=m=>m.peer?m.host||remoteUI.peers()[m.peer]?.name||'기본 컴퓨터':remoteUI.machine();
 // A real session object that is not in the workspace yet. Mode, plan, model
 // and file selection use the same rules as an open conversation.
 function chatFor(root,provider){
  if(st.chat?.localId!==root.id){forget(st.chat);st.chat=agentSession(provider,root)}
  else if(st.chat.provider!==provider)st.chat={...agentSession(provider,root,st.chat.uid),...(st.chat.restrictedMode!=null?{restrictedMode:st.chat.restrictedMode}:{})};
  return st.chat
 }
 const option=(value,label,on)=>'<option value="'+esc(value)+'"'+(on?' selected':'')+'>'+esc(label)+'</option>';
 function picker(id,label,rows,value){
  const row=rows.find(r=>r[0]===value);
  if(rows.length===1&&row)return fact(label,row[1]);
  return '<label class="newPick" title="'+label+'"><select id="'+id+'" aria-label="'+label+'"'+(sending?' disabled':'')+'>'+
   (row?'':'<option value="" selected disabled hidden>'+label+' 선택</option>')+each(rows,([v,name])=>option(v,name,v===value))+'</select>'+ic('ChevronDown',12)+'</label>'
 }
 const fact=(label,value)=>'<span class="newPick plain" title="'+esc(label+' · '+value)+'"><span class="cut">'+esc(value)+'</span></span>';
 function bar(v){
  const {all,group,members,member,root}=v;
  const repos=member?.roots||[];
  return picker('startProject','프로젝트',all.map(g=>[g.id,g.name]),group?.id)+
   (repos.length>1||repos.length&&repos[0].name!==group.name?'<span class="newSlash" aria-hidden="true">/</span>'+picker('startRepo','시작 레포',repos.map(r=>[r.id,r.name]),root?.id):'')+
   (root?.branch?fact('브랜치',root.branch):'')+
   (members.length?picker('startComputer','실행 컴퓨터',members.map(m=>[m.id,hostName(m)]),member?.id):'')+
   (member?.local&&root?privacy(root):'')
 }
 function privacy(root){
  const shared=remoteUI.sharesLocal(root),[icon,label,tip]=st.hidden?['Lock','비공개','이 대화와 워커는 이 컴퓨터에서만 볼 수 있음']:
   shared?['','내 기기와 공유','프로젝트 공유 설정을 따름']:['','공유 안 함','현재 이 프로젝트는 다른 기기에 공유하지 않음'];
  return btn('newChat:private',(icon?ic(icon,14):'')+'<span>'+label+'</span>','newPick end'+(st.hidden?' gold':''),label+' · '+tip,'id="newChatPrivate" aria-pressed="'+st.hidden+'"'+(sending?' disabled':''))
 }
 function foot(v){
  const s=v.chat,agent=s&&agentOn(s),picked=s&&pickedFiles.get(s.uid);
  const tools=s?ib('newChat:pick','Paperclip',agent?'파일 선택 · 메시지에 경로 참조':picked?'파일 다시 선택 · '+picked.files.length+'개 선택됨':'보낼 파일 선택 · 최대 8개','cIc',15)+
   (picked&&!agent?'<small>'+picked.files.length+'개</small>':'')+
   liveModeTools(modeOf(s),planSessions.has(s.uid),levelName(v.root),'newChat:modes',agent):'';
  return tools+'<span class="grow"></span>'+
   (v.provider?btn('newChat:agents',providerMark(v.provider)+'<span class="cut">'+esc(providerNames[v.provider]||v.provider)+'</span>'+ic('ChevronDown',12),'cPill dockAgent','에이전트 · '+(providerNames[v.provider]||v.provider),'aria-haspopup="listbox" aria-expanded="false"'):'')+
   (s?btn('newChat:models','<span class="cut">'+esc(modelName(s))+'</span>'+ic('ChevronDown',12),'cPill dockModel','모델 · '+modelName(s),'aria-haspopup="listbox" aria-expanded="false"'):'')+
   btn('newChat:send',sending?'<i class="spin"></i>':ic('ArrowUp',15),'sendIcon',sending?'대화를 만드는 중':'대화 시작 · Enter',v.note||sending?'disabled':'')
 }
 function gitPanel(v){
  if(!v.chat||!agentOn(v.chat))return '';
  if(git?.id!==v.root.id)loadGit(v.root);
  const title='<header class="cut">'+esc(v.root.name)+'</header>';
  if(git.problem)return title+'<p>'+esc(git.problem)+'</p>';
  if(!git.base)return title+'<p>Git 내역을 불러오는 중…</p>';
  // A file with staged and unstaged edits comes back as two rows.
  const files=[...new Map([...git.base.files].reverse().map(f=>[f.path,f])).values()].reverse(),more=files.length-8;
  return title+'<h3>커밋 전 변경'+(files.length?'':' 없음')+'</h3>'+
   each(files.slice(0,8),f=>'<div class="row rvFile" title="'+esc(f.path)+'">'+reviewView.pathHtml(f.path)+'<span class="grow"></span><small class="newChange'+(f.change==='U'?' red':'')+'">'+(changeWord[f.change]||'수정')+'</small></div>')+
   (more>0?'<p>외 '+more+'개'+(git.base.clipped?' 이상':'')+'</p>':'')+
   (git.commits.length?'<h3>최근 커밋</h3>'+each(git.commits,c=>'<div class="row rvFile" title="'+esc(c.subject+' · '+c.author)+'"><b class="cut">'+esc(c.subject||'제목 없음')+'</b><span class="grow"></span><small class="newChange">'+esc(c.date.slice(5,10).replace('-','.'))+'</small></div>'):'')
 }
 const changeWord={A:'새 파일','?':'새 파일',D:'삭제',U:'충돌',T:'유형 변경'};
 // The same read-only query as the Git tab, for a registered local repository.
 async function loadGit(root){
  const mine=++ticket;git={id:root.id,base:null,commits:[]};
  const ask=request=>sourceApi('git_history',{request:{project:root.id,worker:null,...request}});
  try{
   const base=await ask({action:'status'});
   const commits=base.empty?[]:(await ask({action:'log',ref:'',query:'',offset:0})).commits.slice(0,6);
   if(mine===ticket)git={id:root.id,base,commits}
  }catch(e){if(mine===ticket)git={id:root.id,problem:String(e),commits:[]}}
  if(mine===ticket&&st)refresh()
 }
 function page(){
  const v=view(),panel=gitPanel(v);
  return landingShell(viewTabs(viewTab('showChat','<span class="cut">새 대화</span>',true,'새 대화',{cls:'chatTab',close:ib('newChat:leave','X','새 대화 닫기','flatIc',13)})),
   '','<div id="newChatGit" class="rvSide newGit">'+panel+'</div>',!panel,
   '<section class="newChat composer liveComposer" aria-label="새 대화">'+
   '<div id="newChatNote" role="status">'+esc(v.group?v.note:'프로젝트를 다시 선택하세요.')+'</div>'+
   '<div id="newChatBar" class="row">'+bar(v)+'</div><div class="entry compDock">'+
   '<textarea id="newChatText" rows="3" aria-label="새 대화 메시지" placeholder="메시지를 입력하세요…"'+(sending?' readonly':'')+'>'+esc(text)+'</textarea>'+
   '<div id="newChatFoot" class="row inputBar compFoot">'+foot(v)+'</div></div></section>')
 }
 // Catalog updates arrive while the user types. Never replace the text field.
 function refresh(){
  if(!st||!$('#newChatText'))return;
  const v=view(),panel=gitPanel(v);
  for(const [id,html] of [['newChatBar',bar(v)],['newChatFoot',foot(v)],['newChatNote',esc(v.group?v.note:'프로젝트를 다시 선택하세요.')],['newChatGit',panel]]){
   const el=$('#'+id),kept=document.createElement('div');kept.innerHTML=html;
   if(!el||el.innerHTML===kept.innerHTML)continue;
   const inside=el.contains(document.activeElement)?document.activeElement:null,key=inside&&(inside.id?'#'+inside.id:'[data-go="'+inside.dataset.go+'"]');
   el.replaceChildren(...kept.childNodes);
   if(key)$(key,el)?.focus({preventScroll:true})
  }
  $('#newChatText').readOnly=sending;
  $('.work[data-active="home"]')?.classList.toggle('bare',!panel)
 }
 function choose(id,value){
  if(sending)return;
  st.request=null;
  if(id==='startProject'){const g=groups().find(g=>g.id===value);if(g)Object.assign(st,{project:g.id,key:g.key,filter:null,member:null,repo:null,hidden:false})}
  if(id==='startComputer')Object.assign(st,{member:value,repo:null,hidden:false});
  if(id==='startRepo')st.repo=value;
  if(id==='agent')st.provider=value;
  refresh()
 }
 // Opens the conversation. With submit, also sends the first message; the text
 // stays here until the new conversation owns it.
 async function create(submit=false){
  if(!st||sending)return;
  const v=view(),body=text.trim();
  if(v.note||!v.group)return toast(v.note||'프로젝트를 다시 선택하세요.');
  if(submit&&!body)return focus();
  if(new TextEncoder().encode(body).length>64000)return toast('메시지는 64KB까지 보낼 수 있어요.');
  if(submit&&v.chat&&!agentOn(v.chat)&&!pickedFiles.get(v.chat.uid))return toast('이 요청에 포함할 파일을 선택하세요.');
  const mine=st,here=()=>st===mine&&projectHome();
  sending=true;refresh();
  try{
   if(v.member.peer){
    mine.request??=rpcKey();
    return await remoteUI.start(v.member.peer,v.root.id,v.provider,{id:mine.request,text:submit?body:'',here,opened:()=>{if(submit)setText('');close()}})
   }
   const s=v.chat;
   if(mine.hidden){
    await remoteUI.makePrivate(s.uid);
    const next=here()&&view();
    if(!next||next.chat!==s||next.root?.id!==v.root.id)return toast('대화를 시작하지 않았어요. 새 대화에서 내용을 확인하고 다시 보내세요.')
   }
   if(submit){s.draft=body;setText('')}
   state.sessions.push(s);sending=false;
   openSession(state.sessions.length-1);focusDraft();
   if(submit)await send();
   return s
  }catch(e){toast(String(e?.message??e).replace('remote_offline: ',''))}
  finally{sending=false;refresh()}
 }
 const rpcKey=()=>crypto.randomUUID();
 async function action(go){
  if(!st)return;
  if(go==='leave')return leave();
  const v=view(),s=v.chat,anchor=document.querySelector('[data-go="newChat:'+go+'"]');
  if(go==='send')return create(true);
  if(sending||!anchor)return;
  if(go==='private'){st.hidden=!st.hidden;return refresh()}
  if(go==='agents')return skiffMenus.list(anchor,v.providers.map(p=>({label:p.name,description:p.ready?'':p.note||'',disabled:!p.ready,icon:'Bot',run:()=>choose('agent',p.id)})),{name:'에이전트',width:260,selected:v.providers.findIndex(p=>p.id===v.provider)});
  if(!s)return;
  if(go==='modes')return liveModeMenu(anchor,modeOf(s),v.root.level,{select:n=>{setMode(s,n);refresh()},plan:planSessions.has(s.uid),
   togglePlan:agentOn(s)&&(()=>{planSessions.has(s.uid)?planSessions.delete(s.uid):planSessions.add(s.uid);refresh()})});
  if(go==='models')return modelMenu(s,anchor,id=>{s.agentModel=id;(state.agentModels||={})[s.provider]=id;save();refresh()});
  if(go==='pick'){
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
 document.addEventListener('change',e=>{if(st&&e.target.closest?.('#newChatBar'))choose(e.target.id,e.target.value)});
 return {active,any,suggested,open,close,leave,focus,page,refresh,create,action,choose,state:()=>st&&{...st,sending,text},view}
})();
