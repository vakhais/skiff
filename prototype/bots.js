'use strict';
// Project sessions and global bot conversations have separate identities and drafts.
const initialBots=()=>bots.map(([name],i)=>({
 name,icon:pixelBots.list[i].icon,model:[0,1,2,2][i],host:0,projects:i?[0,1]:[0],
 prompt:['배포 현황과 팀 요청을 모으고 확인이 필요한 작업을 알려줘.','열린 PR의 변경 사항과 테스트 결과를 검토해줘.','화면별 변경 내역을 비교해줘.','프로젝트 의존성을 점검해줘.'][i],
 memory:'',mcp:'',skills:''
}));
let profiles,threads;
const botName=b=>profiles[b]?.name??'봇 없음';
// Saved bots keep the line icon they were given. New ones start with a character.
const botIcon=(b,size=32,working=false)=>botArt(b<0?'CalendarClock':profiles[b]?.icon||'Bot',size,working);
const botArt=(icon,size,working=false)=>pixelBots.has(icon)?pixelBots.draw(icon,size,working):
 '<span class="botI" style="width:'+size+'px;height:'+size+'px" aria-hidden="true">'+ic(icon,Math.max(14,Math.round(size*.56)))+'</span>';
const dayStamp=(d=new Date())=>d.toLocaleDateString('sv-SE');
const dayLabel=day=>{const [,m,d]=day.split('-').map(Number);return m+'월 '+d+'일'};
const nearDay=day=>day===dayStamp()?'오늘':day===dayStamp(new Date(Date.now()-864e5))?'어제':dayLabel(day);
const makeThread=(bot,name,extra={})=>({bot,botId:profiles[bot]?.shareId,uid:crypto.randomUUID(),name,messages:[],draft:'',...extra});
const sampleResults={
 '오늘의 배포 현황':'harbor.api와 harbor.front의 개발 배포가 끝났어요. 운영 반영 전에는 결제 수정 건의 최종 병합을 확인해 주세요.',
 '메신저 업무 수집':'내게 온 요청 2건을 찾았어요.\n\n개발팀 · PR #412의 롤백 처리 확인\n디자인팀 · 모바일 결제 오류 화면 검토',
 '열린 PR 점검':'PR #412의 변경 파일 5개를 확인했어요. 롤백 테스트 결과가 아직 없어요.',
 '화면 회귀 테스트':'데스크톱과 모바일 화면 8개를 비교했어요. 결제 화면에서 버튼 간격이 변경됐어요.',
 '의존성 점검':'두 프로젝트의 의존성 목록을 확인했어요. 업데이트 후보가 3개 있어요.'
};
function runRecord(index,time=now()){
 const r=state.routines[index];
 return makeThread(r.bot,r.name,{routine:index,date:dayStamp(),time,messages:[{time,text:sampleResults[r.name]||r.name+' 모의 실행을 완료했어요. 외부 서비스에는 연결하지 않았어요.'}]});
}
function seedThreads(){
 const list=profiles.map((p,i)=>makeThread(i,'기본 대화',{home:true,messages:[{time:bots[i][2],text:sampleResults[bots[i][1]]}]}));
 list[0].messages.push({me:true,time:'09:12',text:'오늘 내가 확인할 일도 같이 정리해줘.'},{time:'09:12',text:sampleResults['메신저 업무 수집']+'\n\nPR 검토부터 진행하면 운영 반영 전에 롤백 경로를 확인할 수 있어요.'});
 list.push(makeThread(0,'결제 오류 후속 조치',{messages:[{time:'08:25',text:'결제 재시도 시 같은 주문 키를 쓰는지 확인하고 있어요.'}]}));
 state.routines.map((r,i)=>({r,i})).filter(({r})=>r.enabled&&sampleResults[r.name])
  .sort((a,b)=>a.r.time.localeCompare(b.r.time)).forEach(({r,i})=>list.push(runRecord(i,r.time)));
 return list
}
function bindBots(){
 profiles=state.botProfiles??=initialBots();
 // A clean desktop profile starts with empty conversations. Keep the saved
 // examples, edited profiles and old transcripts of an upgrade exactly as saved.
 threads=state.botThreads??=window.__TAURI__?[]:seedThreads();
 botIdentities(state,()=>crypto.randomUUID());
 if(!threads[ui.thread]&&threads.length)ui.thread=0
}
bindBots();
const botPins=(()=>{
 const shortcuts=botShortcuts(localStorage,'skiff.view.botPins.'+storageKey);
 function choice(bot){
  const local=typeof bot==='number';
  if(!nativeProjects()||!(local?profiles[bot]?.shareId:bot?.peer&&bot.bot&&bot.home))return [];
  const peer=local?'':bot.peer,scope=local?'b:'+profiles[bot].shareId:bot.scope;
  return [{label:shortcuts.has(peer,scope)?'탐색기 고정 해제':'탐색기에 고정',icon:'Pin',run(){
   shortcuts.toggle(peer,scope);remoteUI.repaintTree()
  }}]
 }
 function localRows(){
  // Keep untouched starter profiles in the bot library, out of the project list.
  const defaults=nativeProjects()?initialBots():[];
  const used=new Set(threads.filter(t=>t.messages?.length||t.draft||!t.home).map(t=>t.bot));
  return [...profiles.keys()].filter(i=>used.has(i)||!defaults.some(p=>p.name===profiles[i].name&&p.prompt===profiles[i].prompt))
 }
 function rows(){
  // Pinned bots come first. A new bot is reachable without a separate pin.
  const rooms=remoteUI.rooms(),pins=shortcuts.list(profiles,rooms);
  const all=[...localRows(),...rooms.filter(r=>r.peer&&r.bot&&r.home)];
  const id=b=>typeof b==='number'?'local/'+b:remoteUI.keyOf(b);
  const pinned=new Set(pins.map(id));
  const visible=[...new Map([...pins,...all].map(b=>[id(b),b])).values()];
  return each(visible,b=>{
   const local=typeof b==='number',name=local?botName(b):b.name,host=local?'':b.host;
   return btn(local?'bot:'+b:'peer:room:'+remoteUI.keyOf(b),
    (local?botIcon(b,16):liveBots.icon(b,16))+'<span class="cut">'+esc(name)+'</span>'+
    (host?'<small class="end cut">'+esc(host)+'</small>':'')+(pinned.has(id(b))?ic('Pin',12,'fg3'):''),
    'navRow botShortcut'+(pinned.has(id(b))?' botPin':''),name+(host?' · '+host:''))
  })
 }
 return {choice,rows,localRows}
})();
const currentThread=()=>threads[ui.thread];
const homeId=b=>threads.findIndex(t=>t.bot===b&&t.home);
const threadIds=test=>threads.map((t,i)=>test(t)?i:-1).filter(i=>i>=0).reverse();
const threadTitle=t=>t.home?botName(t.bot):t.name;
const botChats=b=>threadIds(t=>t.bot===b&&!t.home&&t.routine==null);
const botRuns=test=>threadIds(t=>t.routine!=null&&test(t));
// botView: 'chat', 'routines' or 'new'. botRoutine: the routine being edited, or 'new'.
Object.assign(ui,{thread:0,botView:'chat',botPanel:0,botRoutine:null,botTabs:{},botDetails:false,botDrawer:false,botFold:false,botHide:true,newBot:null,routineDraft:null});
const narrowPanel=()=>innerWidth<=950;
const botPanelKey='skiff.view.botPanel.'+storageKey;
try{ui.botHide=localStorage.getItem(botPanelKey)!=='open'}catch{}
let beforeBots=null;
function rememberBotOrigin(){
 if(!ui.botPage)beforeBots=remoteUI.bookmark()
}
function returnFromBots(){
 const mark=beforeBots;
 beforeBots=null;
 ui.botPage=false;ui.drawer=false;
 if(!remoteUI.revisit(mark))update()
}
function openThread(id,details=false){
 rememberBotOrigin();
 remoteUI.leave();
 const t=threads[id];
 if(!t)return openBotPage('new');
 const same=ui.botPage&&ui.bot===t.bot,tabs=ui.botTabs[t.bot]??={chats:[],run:null};
 if(t.routine!=null)tabs.run=id;else if(!t.home&&!tabs.chats.includes(id))tabs.chats.push(id);
 Object.assign(ui,{botPage:true,botView:'chat',bot:t.bot,thread:id,botDrawer:false,botDetails:details,botRoutine:null});
 ui.botPanel=t.routine!=null?1:same&&ui.botPanel===2?2:0;
 update()
}
function openBotPage(view){
 rememberBotOrigin();
 remoteUI.leave();
 Object.assign(ui,{botPage:true,botView:view,botDrawer:false,botDetails:false,botRoutine:null});
 update()
}

/* Left: every bot, and the extra conversations of the open one. */
function botList(){
 const here=ui.botPage&&ui.botView==='chat'&&!remoteUI.current(),t=currentThread();
 return each(profiles,(p,i)=>{
  const home=threads[homeId(i)],last=home.latest||home.messages.at(-1),open=here&&i===ui.bot,extra=open&&!t.home&&t.routine==null;
  if(nativeProjects()){
   const need=last&&['중단','확인 필요'].includes(last.status);
   const state=need?'<small class="end gold">'+esc(last.status)+'</small>':last?.status==='작업 중'?'<i class="end spin" aria-label="작업 중"></i>':'';
   return btn('bot:'+i,botIcon(i,18)+'<span class="cut">'+esc(p.name)+'</span>'+state,
    'botRow navRow'+selected(open&&!extra),[p.name,last?.status,last?.text].filter(Boolean).join(' · '),open&&!extra?'aria-current="page"':'')+
    (open?each(botChats(i),id=>btn('thread:'+id,'<span class="cut grow">'+esc(threads[id].name)+'</span>'+(threads[id].draft?'<small>초안</small>':''),
     'botChat'+selected(id===ui.thread),threads[id].name,id===ui.thread?'aria-current="page"':'')):'')
  }
  return btn('bot:'+i,botIcon(i)+'<span class="grow"><span class="row"><span class="cut grow">'+esc(p.name)+'</span><time>'+esc(last?.time||'')+'</time></span><small class="cut">'+esc(last?.text||p.prompt||'새 봇')+'</small></span>','botRow'+selected(open&&!extra),p.name,open&&!extra?'aria-current="page"':'')+
   (open?each(botChats(i),id=>btn('thread:'+id,'<span class="cut grow">'+esc(threads[id].name)+'</span><time>'+esc(threads[id].draft?'초안':threads[id].latest?.time||threads[id].messages.at(-1)?.time||'')+'</time>','botChat'+selected(id===ui.thread),threads[id].name,id===ui.thread?'aria-current="page"':'')):'')
 })
}
function botNavigation(){
 const all=ui.botView==='routines'&&!remoteUI.current();
 return '<div class="botSection row">'+btn('projects',ic('Bot',15)+'<span>봇과 루틴</span>'+ic('ChevronDown',13),'navRow botLink grow','봇 목록 접고 이전 대화로 돌아가기','aria-expanded="true"')+
  ib('botAdd','Plus','봇 추가','flatIc',15)+'</div>'+
  '<div id="botList">'+botList()+'</div><div data-computers="bots">'+remoteUI.tree(true)+'</div>'+
  btn('routines',ic('CalendarClock',15)+'<span>루틴</span>','navRow'+selected(all),'모든 루틴',all?'aria-current="page"':'')
}
function botSide(){
 if(nativeProjects())return sideTree(null,true);
 const drag=desktop.enabled?'data-tauri-drag-region':'',all=ui.botView==='routines'&&!remoteUI.current();
 return `<aside class="tree col ${ui.botDrawer?'shown':''}" aria-label="봇 목록">
 <div class="panelTitle sideHead row" ${drag}><span class="wordmark">봇</span>${ib('botAdd','Plus','봇 추가','flatIc end',15)+ib('botList','PanelLeft','봇 목록 접기','flatIc',15)}</div>
 <div class="sideNav">${btn('projects',ic('ArrowLeft',15)+'<span>프로젝트</span>','navRow','프로젝트로 돌아가기')}${btn('search',ic('Search',15)+'<span>검색</span>'+shortKey('search'),'navRow','통합 검색')}${btn('routines',ic('CalendarClock',15)+'<span>모든 루틴</span><kbd>'+state.routines.length+'</kbd>','navRow'+selected(all),'모든 루틴',all?'aria-current="page"':'')}</div>
 <div class="scroll sideBody"><div id="botList">${botList()}</div><div data-computers="bots">${remoteUI.tree(true)}</div></div>${sideSettings()}</aside>`
}

/* Centre: conversation tabs, or one of the two pages. */
function botPanelToggle(){
 const shown=narrowPanel()?ui.botDetails:!ui.botHide;
 return btn('botDetails',ic('PanelRight',16),'flatIc botToggle'+(shown?' open':''),shown?'봇 패널 닫기':'봇 패널 열기','aria-expanded="'+shown+'"')
}
function botBar(){
 const drag=desktop.enabled?'data-tauri-drag-region':'',chat=ui.botView==='chat';
 return `<header class="appbar row" ${drag}>${ib('botList','PanelLeft','봇 목록','flatIc treeOpen',15)}
  ${nativeProjects()&&chat?ib('projects','ArrowLeft','이전 대화로 돌아가기','flatIc',15):''}${viewTabs(botTabs())}${chat&&ui.bot>=0&&(!nativeProjects()||ui.botFold||innerWidth<=1050)?ib('botChat','Plus','새 대화','flatIc tabAdd',15):''}
  ${chat&&ui.bot>=0?menuButton():''}<span class="dragSpacer grow" ${drag}></span>${chat&&desktop.enabled?'<small id="peerNetwork" role="status"></small>':''}
  <div class="row headerActions">${chat?botPanelToggle():''}</div>
  ${desktop.enabled?desktop.controls():''}</header>`
}
function botTabs(){
 if(ui.botView!=='chat'){
  const name=ui.botView==='new'?'새 봇':'모든 루틴';
  return viewTab(ui.botView==='new'?'botAdd':'routines','<span class="cut">'+name+'</span>',true,name,{cls:'chatTab',close:ib('botBack','X',name+' 닫기','flatIc',13)})
 }
 const b=ui.bot,{chats,run}=ui.botTabs[b]||{chats:[],run:null};
 const tab=(id,extra='')=>{
  const name=threadTitle(threads[id]);
  return viewTab('thread:'+id,'<span class="cut">'+esc(name)+'</span>'+extra,id===ui.thread,botName(b)+' · '+name,{cls:'chatTab',close:threads[id].home?'':ib('threadClose:'+id,'X',name+' 탭 닫기','flatIc',13)})
 };
 const t=threads[run];
 return (b>=0?tab(homeId(b)):'')+each(chats,id=>tab(id))+(t?tab(run,'<small>'+(t.date===dayStamp()?'':dayLabel(t.date)+' ')+t.time+'</small>'):'')
}
function botMenu(anchor){
 const t=currentThread(),box=anchor.getBoundingClientRect(),width=200;
 skiffMenus.list(anchor,[{label:'새 대화',icon:'SquarePen',go:'botChat'},{label:'제목 수정',icon:'Pencil',hint:'F2',go:'rename',disabled:!botRenamable()},
  ...botPins.choice(t?.bot),{label:'봇 설정',icon:'Settings',go:'botEdit',divider:true}],{name:'더 보기',width,toggle:true,point:{left:box.right-width,right:box.right,top:box.top,bottom:box.bottom+4}})
}
const botRenamable=()=>ui.botView==='chat'&&!currentThread().home&&currentThread().routine==null;
function botMessages(t){
 const name=esc(botName(t.bot));
 return each(t.messages,m=>m.me?`<article class="row mine"><div class="userBlock"><div class="utter">${esc(m.text)}</div><time class="row stamp">${m.time}</time></div></article>`:
  `<article class="reply"><i class="turnNode"></i><div><div class="row sender">${botIcon(t.bot,16)}<b>${name}</b><time>${m.time}</time></div>${renderReply(m)}</div></article>`)||
  '<div class="welcome botWelcome">'+botIcon(t.bot,48)+'<h2>'+esc(threadTitle(t))+'</h2></div>'
}
function botDock(t){
 const p=profiles[t.bot],name=botName(t.bot),provider=p&&providerOrder[p.model];
 return `<div class="composer botComposer"><div class="entry compDock">
 <textarea id="botDraft" rows="2" aria-label="${esc(name)}에게 메시지 입력" placeholder="${t.routine!=null?'이 실행 결과에 대해 질문하기…':esc(name)+'에게 메시지 입력…'}">${esc(t.draft)}</textarea>
 <div class="row inputBar compFoot"><span class="grow"></span>
 ${p?btn('botEdit',providerMark(provider)+'<span class="cut">'+esc(providerNames[provider]||'')+'</span>','cPill','봇 설정에서 바꾸기'):''}${btn('botSend',ic('ArrowUp',16),'sendIcon',name+'에게 보내기 · Enter')}</div></div></div>`
}
function botChatPanel(){
 const t=currentThread();
 if(nativeProjects())return liveBots.chat(t,remoteUI.botRoom());
 return `<main class="chat col"><div id="history" class="scroll dialogue"><div class="historyInner">${botMessages(t)}</div></div>${botDock(t)}</main>`
}

/* Right: the bot itself. Nothing here opens a dialog. */
const runRow=(id,name,time)=>btn('thread:'+id,'<span class="cut grow">'+esc(name)+'</span><small>'+time+'</small>','toolRow'+selected(ui.botView==='chat'&&id===ui.thread),name+' · '+time);
const byDay=(ids,row)=>[...new Set(ids.map(i=>threads[i].date))].map(day=>'<h3>'+dayLabel(day)+'</h3>'+each(ids.filter(i=>threads[i].date===day),row)).join('');
function nextRun(b){
 if(nativeProjects())return remoteUI.machine();
 const mine=state.routines.filter(r=>r.bot===b),times=mine.filter(r=>r.enabled).map(r=>r.time).sort();
 if(!times.length)return mine.length?'예약 중지됨':'예약 없음';
 const next=times.find(t=>t>now());
 return '다음 예약 '+(next?'오늘 '+next:'내일 '+times[0])
}
function botHome(b){
 const p=profiles[b],runs=botRuns(t=>t.bot===b);
 return '<div class="botId row">'+botIcon(b,28)+'<span class="grow"><b class="cut">'+esc(p.name)+'</b><small>'+esc(nextRun(b))+'</small></span></div>'+
  '<h3>루틴'+ib('routineForm','Plus','루틴 추가','flatIc end',14)+'</h3>'+
  each(state.routines,(r,i)=>r.bot===b?btn('routineEdit:'+i,'<span class="cut grow">'+esc(r.name)+'</span><small>'+(nativeProjects()?esc(routineUI.label(r)):r.enabled?'매일 '+r.time:'중지')+'</small>','toolRow'+((nativeProjects()?r.instruction:r.enabled)?'':' off'),r.name+' · '+(nativeProjects()?routineUI.detail(r):'루틴 수정')):'')+
  (runs.length?'<h3>최근 실행'+btn('botPanel:1','모두','flatBtn end','실행 기록 모두 보기')+'</h3>'+each(runs.slice(0,3),i=>runRow(i,threads[i].name,nearDay(threads[i].date)+' '+threads[i].time)):'')+
  (nativeProjects()?(p.projectLinks.length?'<h3>프로젝트</h3>'+each(p.projectLinks,(l,i)=>btn('botLink:'+i,ic('Folder',14)+'<span class="cut">'+esc(l.name)+'</span>','toolRow'+selected(currentThread().projectLink?.root===l.root),l.name+' 봇 대화')):''):p.projects.length?'<h3>프로젝트</h3>'+each(p.projects,i=>btn('botProject:'+i,'<span class="cut grow">'+esc(projects[i])+'</span>','toolRow',projects[i]+' 열기')):'')
}
const runState=t=>nativeProjects()?t.latest?.status||(t.live?'전송 전':'이전 기록'):'완료';
const routineAction=(id,r,label,cls)=>!nativeProjects()||r.instruction&&profiles[r.bot]?btn('runRoutine:'+id,label,cls,r.name+' 지금 실행'):'';
function routineHeader(id){
 const r=state.routines[id];
 return '<div class="botBack row">'+btn('routineCancel',ic('ChevronLeft',14)+'<span class="cut">'+esc(r?.name||'루틴 추가')+'</span>','flatBtn','돌아가기')+'<span class="grow"></span>'+(r?routineAction(id,r,'지금 실행','setPick'):'')+'</div>'
}
function routinePanel(id){
 const r=state.routines[id],runs=r?botRuns(t=>t.routine===id):[];
 return routineHeader(id)+routineForm(id,!!r)+(runs.length?'<h3>실행 기록</h3>'+each(runs,i=>runRow(i,nearDay(threads[i].date)+' '+threads[i].time,runState(threads[i]))):'')
}
function botInspector(){
 const b=ui.bot,p=profiles[b],editing=ui.botRoutine!=null,at=p?ui.botPanel:1;
 const runs=()=>byDay(botRuns(t=>t.bot===b),i=>runRow(i,threads[i].name,(nativeProjects()?runState(threads[i])+' · ':'')+threads[i].time))||'<p class="small">실행 기록이 없습니다.</p>';
 const body=editing?routinePanel(ui.botRoutine):[()=>botHome(b),runs,()=>botFields(p,true)][at]();
 return `<aside class="botInfo col ${ui.botDetails?'shown':''}" aria-label="봇 정보">
 <div class="toolHead row"><div class="tools row">${each(p?['홈','실행 기록','설정']:['실행 기록'],(n,i)=>btn('botPanel:'+(p?i:1),n,selected((p?i:1)===at),n,'aria-pressed="'+((p?i:1)===at)+'"'))}</div>${ib('botDetails','X','봇 패널 닫기','flatIc botClose',14)}</div>
 <div class="scroll toolRows" data-scroll="bot:${b}:${at}:${ui.botRoutine??''}">${body}</div></aside>`
}

/* Native routine edits always wait for explicit confirmation, including on blur.
   Saved bot profiles and demo routine edits are written when a field is left.
   Fields have ids so typing survives a redraw of the workspace. */
const botField=(name,control,hint='')=>'<label>'+name+(hint?'<small>'+hint+'</small>':'')+control+'</label>';
function botFields(p,live){
 const text=(key,holder='')=>'<input id="bot_'+key+'" name="'+key+'" value="'+esc(p[key])+'" placeholder="'+holder+'"'+(key==='name'?' maxlength="40" required':'')+'>';
 const area=(key,holder='')=>'<textarea id="bot_'+key+'" name="'+key+'" rows="3" placeholder="'+holder+'">'+esc(p[key])+'</textarea>';
 const pick=(icon,name,size)=>'<label class="botPick" title="'+name+'"><input type="radio" name="icon" value="'+icon+'" aria-label="'+name+'"'+(icon===p.icon?' checked':'')+'>'+botArt(icon,size)+'</label>';
 return '<form id="botProfile" class="botForm"'+(live?' data-live data-bot-id="'+esc(p.shareId)+'"':'')+' novalidate>'+botField('이름',text('name','봇 이름'))+
  '<details class="botIconField"><summary>아이콘 <span>'+botArt(p.icon,20)+'</span></summary>'+
   '<fieldset aria-label="아이콘 선택"><div class="botPicks">'+each(pixelBots.list,c=>pick(c.icon,c.name,23))+'</div><div class="botPicks line">'+each(lineIcons,([icon,name])=>pick(icon,name,20))+'</div></fieldset></details>'+
  (nativeProjects()?liveBots.fields(p):setChoice('에이전트','botModel',providerOrder.map(id=>providerNames[id]),p.model)+setChoice('실행 컴퓨터','botHost',hosts,p.host)+
  setLine('프로젝트','<span class="row wrap botProjects">'+each(projects,(name,i)=>'<label class="row"><input type="checkbox" name="project" value="'+i+'"'+(p.projects.includes(i)?' checked':'')+'>'+esc(name)+'</label>')+'</span>')+
  botField('기본 지침',area('prompt','맡길 일과 지켜야 할 점'),desktop.enabled?'이 봇을 공유하면 연결한 컴퓨터의 대화에도 적용':'')+
  botField('전용 메모리',area('memory','이 봇만 기억할 내용'),'비밀번호나 키는 입력하지 마세요')+
  botField('MCP',text('mcp','이름을 쉼표로 구분'))+botField('스킬',text('skills','이름을 쉼표로 구분')))+'</form>'
}
const lineIcons=[['Bot','봇'],['Infinity','무한'],['GitPullRequest','PR'],['ScanEye','화면 점검'],['ShieldCheck','방패'],['Inbox','받은 요청'],['Terminal','터미널'],['BookOpen','책']];
const pickedIndex=(form,key)=>form.querySelector('[data-select="'+key+'"]').selectedIndex;
function readBot(form){
 const f=new FormData(form),text=k=>f.get(k)||'';
 return {name:text('name').trim(),icon:f.get('icon')||'Bot',model:pickedIndex(form,'botModel'),
  prompt:text('prompt'),memory:text('memory'),...(nativeProjects()?liveBots.read(form,'live' in form.dataset?profiles[ui.bot]:ui.newBot):{
   host:pickedIndex(form,'botHost'),projects:f.getAll('project').map(Number),mcp:text('mcp'),skills:text('skills')})}
}
const blankBot=()=>({name:'',icon:pixelBots.list.find(c=>!profiles.some(p=>p.icon===c.icon))?.icon||'Bot',model:2,host:0,projects:[],projectLinks:[],prompt:'',memory:'',mcp:'',skills:''});
function routineForm(id,live){
 const native=nativeProjects();
 if(native)live=false;
 const kept=!live&&ui.routineDraft?.row===String(id)&&ui.routineDraft;
 const r=kept||state.routines[id]||{name:'',time:'09:00',bot:ui.botView==='chat'?ui.bot:-1,
  projectLink:ui.botView==='chat'?currentThread()?.projectLink:null};
 const clock='<div class="timeField"><label for="routineTime">'+(native?'실행 시각':'예시 시각')+'</label><div><input id="routineTime" name="time" inputmode="numeric" maxlength="5" placeholder="09:00" autocomplete="off" value="'+esc(r.time)+'" required>'+
  '<button type="button" data-clock aria-label="시와 분 선택" aria-expanded="false" class="flatIc" title="시와 분 선택">'+ic('Clock3',15)+'</button></div></div>';
 return '<form id="routine" class="botForm" data-row="'+id+'"'+(live?' data-live':'')+' novalidate>'+
  botField('이름','<input id="routineName" name="routineName" value="'+esc(r.name)+'" placeholder="예: 오전 업무 확인" maxlength="60" required>')+
  (native?routineUI.fields(r,clock):clock)+
  '<label data-field="bot">실행할 봇<select data-select="routineBot" aria-label="실행할 봇">'+options(['봇 없음',...profiles.map(p=>p.name)],r.bot+1)+'</select></label>'+
  (nativeProjects()?liveBots.routineTarget(r.bot,r.projectLink)+botField('지시문','<textarea name="instruction" id="routineInstruction" rows="2" placeholder="봇에 보낼 내용">'+esc(r.instruction||'')+'</textarea>'):'')+
  '<p id="routineError" class="red" role="alert" hidden></p>'+
  (native?routineUI.footer(r):live?setLine('예약 켜기',setSwitch('data-routine="'+id+'"',r.enabled,'예약 켜기'),'','label'):
   '<div class="row botFormEnd">'+btn('routineCancel','취소','flatBtn')+'<button class="setPick primary">'+(state.routines[id]?'저장':'추가')+'</button></div>')+'</form>'
}
function readRoutine(form){
 const bot=pickedIndex(form,'routineBot')-1;
 return {name:form.elements.routineName.value.trim(),time:form.elements.time.value,bot,botId:profiles[bot]?.shareId,
  ...(form.elements.instruction?{instruction:form.elements.instruction.value.trim(),projectLink:liveBots.routineLink(form),...routineUI.read(form)}:{} )}
}
function routineError(form,field,text){
 const error=$('#routineError');
 error.textContent=text;error.hidden=false;
 field.setAttribute('aria-invalid','true');field.setAttribute('aria-describedby','routineError');
 if(!('live' in form.dataset))field.focus()
}
// Returns false, with the reason shown, when the form cannot be stored.
function storeRoutine(form,quiet=false){
 const next=readRoutine(form),time=skiffMenus.timeText(next.time),r=state.routines[Number(form.dataset.row)];
 if(!next.name||!time){
  if(!quiet)routineError(form,next.name?form.elements.time:form.elements.routineName,next.name?'00:00부터 23:59 사이의 시각을 입력하세요.':'루틴 이름을 입력하세요.');
  return false
 }
 if(r)Object.assign(r,next,{time});
 else state.routines.push({...next,time,enabled:!nativeProjects(),uid:crypto.randomUUID(),scheduleState:'draft'});
 return true
}
function submitRoutine(form){
 if(nativeProjects())return routineUI.submit(form);
 if(!storeRoutine(form))return;
 if('live' in form.dataset)return leftField(form);
 ui.botRoutine=ui.routineDraft=null;update()
}
function storeBot(form){
 const p=readBot(form);
 if(!p.name)return form.elements.name.focus();
 if('live' in form.dataset)return leftField(form);
 const b=profiles.push({...blankBot(),...p,shareId:crypto.randomUUID()})-1;
 ui.newBot=null;
 openThread(threads.push(makeThread(b,'기본 대화',{home:true}))-1);
 $('#botDraft').focus()
}
function leftField(form){
 if(form.id==='routine'){
  if(!storeRoutine(form))return;
  form.elements.time.value=state.routines[form.dataset.row].time;
  $('.botBack .cut').textContent=form.elements.routineName.value.trim();
  if(nativeProjects())patchLiveContent($('.botBack'),routineHeader(+form.dataset.row))
 }else{
  const p=readBot(form),old=profiles[ui.bot];
  if(!old||form.dataset.botId!==old.shareId)return;
  if(!p.name){p.name=old.name;form.elements.name.value=old.name}
  Object.assign(old,p);
  // Everything that shows this bot follows; the form being used is left alone.
  patchLiveContent($('#botList'),botList(),true);
  patchLiveContent($('.viewTabs'),viewTabs(botTabs()));
  if(nativeProjects())liveBots.changed(currentThread());
  else{
   patchLiveContent($('#history>.historyInner'),botMessages(currentThread()),true);
   patchLiveContent($('.botComposer'),botDock(currentThread()))
  }
  if(!nativeProjects())patchLiveContent($('#app>footer'),botFooter())
 }
 save()
}
// A redraw can come from another window or computer while a field is in use.
function keepBotForms(){
 const live=$('.botForm[data-live]'),fresh=$('.botForm:not([data-live])');
 if(live?.contains(document.activeElement)){
  if(live.id==='routine')storeRoutine(live,true);
  else{const p=readBot(live);if(profiles[ui.bot]?.shareId===live.dataset.botId&&p.name)Object.assign(profiles[ui.bot],p)}
 }
 if(fresh)keepNew(fresh)
}
function keepNew(form){
 if(form.id==='botProfile')ui.newBot=readBot(form);
 else if(form.dataset.row===String(ui.botRoutine))ui.routineDraft={row:form.dataset.row,...readRoutine(form)}
}
document.addEventListener('input',e=>{
 const form=e.target.closest('#routine');
 if(!form)return;
 e.target.removeAttribute('aria-invalid');e.target.removeAttribute('aria-describedby');
 $('#routineError').hidden=true
});
document.addEventListener('change',e=>{
 const el=e.target,form=el.closest('.botForm');
 if(el.dataset.routine!=null){
  state.routines[el.dataset.routine].enabled=el.checked;save();
  el.closest('.botRoutine')?.classList.toggle('off',!el.checked);return
 }
 if(nativeProjects()&&form?.id==='routine')routineUI.change(form);
 if(nativeProjects()&&form?.id==='routine'&&el.dataset.select==='routineBot'){
  form.querySelector('.routineTarget').outerHTML=liveBots.routineTarget(el.selectedIndex-1)
 }
 if(form?.id==='botProfile'&&el.name==='icon'&&el.checked)form.querySelector('.botIconField summary span').innerHTML=botArt(el.value,20);
 if(nativeProjects()&&form?.id==='botProfile'){
  if(el.dataset.select==='botModel')liveBots.setModel(form,'');
  if(el.name==='botLink'){
   form.querySelector('[data-role-picker]').hidden=!form.querySelector('[name="botLink"]:checked')
  }
 }
 if(form&&'live' in form.dataset)leftField(form)
});
document.addEventListener('focusin',e=>{if(e.target.id==='routineTime')e.target.select()});
document.addEventListener('focusout',e=>{
 if(e.target.id!=='routineTime')return;
 const time=skiffMenus.timeText(e.target.value);
 if(time)e.target.value=time
});
addEventListener('blur',()=>{
 const form=$('.botForm[data-live]');
 if(form?.contains(document.activeElement)){keepBotForms();save()}
});

function routinesPage(){
 const native=nativeProjects();
 function last(i){
  const id=botRuns(t=>t.routine===i)[0],t=threads[id];
  if(!t)return '<span class="cut">기록 없음</span>';
  const time=nearDay(t.date)+' '+(t.latest?.time||t.time);
  return native?btn('thread:'+id,esc(runState(t))+'<small class="cut">'+esc(time)+'</small>','routineLast',t.name+' · '+runState(t)+' · '+time+' 열기'):
   '<span class="cut">'+esc(time)+'</span>'
 }
 const rows=each(state.routines,(r,i)=>{
  const host=native&&(!profiles[r.bot]||profiles[r.bot].host?'실행 기기 확인':remoteUI.machine());
  const where=native?[host,r.projectLink?.name].filter(Boolean).join(' · '):'';
  const note=r.instruction?.trim();
  const name='<span class="cut">'+esc(r.name)+'</span>'+(native&&note&&note!==r.name?'<small class="cut">'+esc(note)+'</small>':'');
  return '<div class="botRoutine'+(native?' manual':r.enabled?'':' off')+'">'+
   btn('routineEdit:'+i,name,'',[r.name,note,where,'루틴 수정'].filter(Boolean).join(' · '),'aria-expanded="'+(ui.botRoutine===i)+'"')+
   '<span class="cut" title="'+esc([botName(r.bot),where].filter(Boolean).join(' · '))+'">'+esc(botName(r.bot))+(where?'<small class="cut">'+esc(where)+'</small>':'')+'</span>'+
   (native?'<span class="cut" title="'+esc(routineUI.detail(r))+'">'+esc(routineUI.label(r))+'</span>':'<span>'+esc(r.time)+'</span>')+last(i)+
   (native?(routineAction(i,r,'실행','flatBtn')||'<span></span>'):routineAction(i,r,'실행','flatBtn')+setSwitch('data-routine="'+i+'"',r.enabled,r.name+' 예약'))+'</div>'+
   (ui.botRoutine===i?routineForm(i,false):'')
 });
 const runs=byDay(botRuns(()=>true),id=>{
  const t=threads[id];
  return btn('thread:'+id,'<span class="cut">'+esc(t.name)+'</span><span class="cut">'+esc(botName(t.bot))+'</span><span>'+t.time+'</span><span>'+esc(runState(t))+'</span>','botRoutine run',t.name+' · '+t.time)
 });
 return '<div class="botTitle row"><h2 class="grow">모든 루틴</h2>'+btn('routineForm','루틴 추가','setPick')+'</div>'+
  (native?'':'<p class="routineMode">'+ic('Clock3',14)+'예시 일정 · 실제 작업은 실행되지 않아요.</p>')+
  (ui.botRoutine==='new'?routineForm('new',false):'')+
  '<div class="botRoutine head'+(nativeProjects()?' manual':'')+'" aria-hidden="true"><span>이름</span><span>봇</span><span>'+(nativeProjects()?'방식':'시각')+'</span><span>마지막 실행</span></div>'+rows+
  (runs?'<h3 class="botRunsHead">실행 기록</h3>'+runs:'')
}
function botPage(){
 const make=ui.botView==='new';
 return '<main class="chat col"><div id="history" hidden></div><div class="scroll botPage" data-scroll="page:'+ui.botView+'"><div class="'+(make?'narrow':'')+'">'+
  (make?'<div class="botTitle row"><h2 class="grow">새 봇</h2>'+btn('botCancel','취소','flatBtn')+'<button class="setPick primary" form="botProfile">만들기</button></div>'+botFields(ui.newBot??=blankBot(),false):routinesPage())+'</div></div></main>'
}
function botFooter(){
 const p=ui.botView==='chat'&&profiles[ui.bot];
 if(nativeProjects())return '';
 return '<footer class="row">'+(p?btn('botEdit',ic('Monitor',13)+'<span class="cut">'+esc(hosts[p.host])+'</span>','cut','예시 컴퓨터 · '+hosts[p.host])+(p.projects.length?btn('botProject:'+p.projects[0],ic('Folder',13)+'<span class="cut">'+esc(p.projects.map(i=>projects[i]).join(', '))+'</span>','cut',projects[p.projects[0]]+' 열기'):''):'')+
  '<span class="grow"></span>'+demoLabel('모의 실행 · 자동으로 시작되지 않음')+'</footer>'
}
function botWorkspace(){
 const chat=ui.botView==='chat';
 return `<div class="desk botDesk${ui.botFold?' noTree':''}">${botSide()}<div class="stage col">${botBar()}<div class="pair botPair${ui.botHide?' noInfo':''}">${chat?botChatPanel()+botInspector():botPage()}</div></div></div>${botFooter()}`
}
function sendBot(){
 if(nativeProjects())return routineUI.suggest(currentThread())||remoteUI.sendBot(currentThread());
 const t=currentThread(),text=t.draft.trim();
 if(!text)return;
 nameOnFirstSend(t,text);
 t.messages.push({text,time:now(),me:true});t.draft='';
 const reply=t.routine!=null?'이 실행의 기록을 확인했어요.\n'+t.messages[0].text:
 /루틴|예약/.test(text)?state.routines.filter(r=>r.bot===t.bot).map(r=>r.time+' · '+r.name+' · '+(r.enabled?'활성':'중지')).join('\n')||'등록된 루틴이 없어요.':
 '「'+threadTitle(t)+'」에 요청을 남겼어요. 데모에서는 실제 작업을 실행하지 않아요.';
 t.messages.push({text:reply,time:now()});update(true);$('#botDraft').focus()
}
// Escape steps back once: a routine, then a page, then whatever slid over the conversation.
function botEscape(){
 if(ui.botRoutine!=null)ui.botRoutine=ui.routineOrigin=ui.routineDraft=null;
 else if(ui.botView!=='chat')ui.botView='chat';
 else ui.botDetails=ui.botDrawer=false;
 render()
}
const botActions=['botThreadModel','botRole','botPickModel','botTarget','botLink','bots','bot','thread','threadClose','botList','botDetails','botPanel','botProject','botAdd','botBack','botCancel','botEdit','botChat','botSend','routines','runRoutine','routineForm','routineEdit','routineCancel','routineMessage'];
function botAction(a,i){
 switch(a){
 case 'bots':return ui.botPage&&!remoteUI.current()&&ui.botView==='chat'?update():openThread(ui.bot>=0&&currentThread()?.bot===ui.bot?ui.thread:homeId(Math.max(ui.bot,0)));
 case 'bot':return openThread(homeId(i));
 case 'thread':return openThread(i);
 case 'threadClose':{
  const t=threads[i],tabs=ui.botTabs[t.bot],chats=tabs.chats,at=chats.indexOf(i);
  if(at>=0)chats.splice(at,1);else tabs.run=null;
  if(i!==ui.thread)break;
  const next=chats[Math.min(at<0?chats.length:at,chats.length-1)]??(tabs.run??homeId(t.bot));
  if(next<0)return openBotPage('routines');
  openThread(next);return $('.viewTab.selected .tabName')?.focus({preventScroll:true})
 }
 case 'botList':
  if(innerWidth<=1050){ui.botDrawer=!ui.botDrawer;ui.botDetails=false}else ui.botFold=!ui.botFold;
  break;
 case 'botDetails':
  if($('.botPreview')){
   remoteUI.dismissBotPage();
   if(narrowPanel()?ui.botDetails:!ui.botHide)break
  }
  if(narrowPanel()){ui.botDetails=!ui.botDetails;ui.botDrawer=false}
  else{
   ui.botHide=!ui.botHide;
   try{localStorage.setItem(botPanelKey,ui.botHide?'closed':'open')}catch{}
  }
  break;
 case 'botPanel':ui.botPanel=i;ui.botRoutine=null;break;
 case 'botEdit':
  Object.assign(ui,{botView:'chat',botPanel:2,botRoutine:null,botHide:false,botDrawer:false,botDetails:narrowPanel()});
  update();return $('#bot_name')?.focus({preventScroll:true});
 case 'botRole':return liveBots.role($('[data-go="botRole"]'));
 case 'botThreadModel':return liveBots.threadModel($('.botComposer [data-go="botThreadModel"]'));
 case 'botPickModel':return liveBots.model($('[data-go="botPickModel"]'));
 case 'botTarget':return liveBots.pickTarget($('[data-go="botTarget"]'));
 case 'botLink':return liveBots.chooseLink(profiles[ui.bot].projectLinks[i]);
 case 'botProject':ui.botPage=false;ui.drawer=false;return !cur().provider&&i===cur().p?update():chooseProject(i);
 case 'botAdd':openBotPage('new');return $('#bot_name').focus();
 case 'botCancel':ui.newBot=null;ui.botView='chat';break;
 case 'botBack':ui.botView='chat';ui.botRoutine=null;break;
 case 'botChat':{
  const projectLink=nativeProjects()?currentThread()?.projectLink:undefined;
  const blank=threads.findIndex(t=>t.bot===ui.bot&&t.projectLink?.root===projectLink?.root&&unusedChat(t)&&!t.latest);
  openThread(blank>=0?blank:threads.push(makeThread(ui.bot,blankTitle,{awaitingTitle:true,live:true,projectLink}))-1);
  return $('#botDraft').focus()
 }
 case 'botSend':return sendBot();
 case 'routines':return openBotPage('routines');
 case 'runRoutine':return nativeProjects()?liveBots.manual(i):openThread(threads.push(runRecord(i))-1);
 case 'routineMessage':return routineUI.asMessage();
 case 'routineForm':ui.routineOrigin=ui.routineDraft=null;ui.botRoutine='new';ui.botPanel=0;update();return $('#routineName').focus();
 case 'routineEdit':
  ui.routineOrigin=ui.routineDraft=null;
  ui.botRoutine=ui.botView==='routines'&&ui.botRoutine===i?null:i;ui.botPanel=0;break;
 case 'routineCancel':ui.botRoutine=ui.routineOrigin=ui.routineDraft=null;break;
 }
 update()
}
