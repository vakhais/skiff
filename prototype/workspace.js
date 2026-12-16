'use strict';
const panelTitle=(name,actions='')=>`<div class="panelTitle row"><h2>${name}</h2><div class="row end">${actions}</div></div>`;
const label=(name,controls='')=>`<div class="row sectionLabel">${name}<span class="row end">${controls}</span></div>`;
const pane=(title,content,controls='')=>`<section class="section">${label(title,controls)}${content}</section>`;
const logo=(i=0,model=state.sessions[i].model)=>i===topId(i)?`<span class="agentLogo m${model}">${ic('Infinity',21)}</span>`:workerBadge(i);
const shortKey=key=>`<kbd>${esc(displayKey(state.keys[key]))}</kbd>`;
const linked=(i)=>btn('session:'+i,logo(i)+`<span class="cut">${esc(state.sessions[i].name)}</span>`+ic('ArrowUpRight',13),'linked',sessionTitle(i));
function topbar(){
 const h=ui.botPage?profiles[ui.bot]?.host:cur().h;
 return `<header class="appbar row" ${desktop.enabled?'data-tauri-drag-region':''}>
   <div class="wordmark row"><svg viewBox="0 0 30 30" width="28" height="28" aria-hidden="true"><path fill="currentColor" d="M14 1 3 19l11-3zm2 5v10l11 3zM2 21q12 3 26-1l-6 7H8Z"/></svg>Skiff</div>
   ${ui.botPage?'':'<nav class="travel row" aria-label="대화 이동">'+btn('backChat',ic('ChevronLeft',17),'icon','이전 대화 · Alt + ←',backStack.length?'':'disabled')+btn('nextChat',ic('ChevronRight',17),'icon','다음 대화 · Alt + →',forwardStack.length?'':'disabled')+'</nav>'}
   ${btn('search',ic('Search',16)+'<span>프로젝트, 세션, 대화 검색</span>'+shortKey('search'),'searchBtn','통합 검색')}
   <div class="row end headerActions">
    ${h==null?'':btn(ui.botPage?'botEdit':'host',ic(h===1?'Laptop':'Monitor')+esc(hosts[h])+dot()+ic('ChevronDown',13),'headerBtn hostBtn',ui.botPage?'봇 실행 호스트 설정':'실행 호스트와 세션')}
    ${ib('commands','Command','명령 팔레트','sys',17)}
    ${ib('theme','Palette','테마 편집','',18)}
    ${btn('inbox',ic('Bell',19)+(pending()?`<sup>${pending()}</sup>`:''),'icon bell','승인함')}
    ${btn('settings','H','profile','환경 설정')}
   </div>${desktop.controls()}</header>`
}
function rail(){
 const globalItems=[['projects','Folders','프로젝트'],['search','Search','검색'],['bots','Bot','봇'],['routines','Workflow','루틴'],['inbox','Inbox','승인함']];
 const utilities=[['host','Monitor','호스트'],['settings','Settings','설정']];
 const active=ui.botPage?(ui.bot<0?'routines':'bots'):'projects';
 const links=items=>each(items,([go,ico,t])=>btn(go,ic(ico,20)+t,selected(go===active),t,go===active?'aria-current="page"':''));
 return `<nav class="rail" aria-label="전역 메뉴">${links(globalItems)}
 <div class="railFoot">${links(utilities)}</div></nav>`
}
function projectNode(p){
 const active=cur().p===p,expanded=active&&!ui.projectCollapsed;
 const roots=state.sessions.map((s,i)=>s.p===p&&s.parent===null?i:-1).filter(i=>i!==-1);
 const root=topId();
 const sessionItem=(i,isWorker=false)=>{
  const t=state.sessions[i];
  const icon=isWorker?workerBadge(i):ic(root===i?'MessageSquareText':'MessageSquare',16);
  return btn('session:'+i,icon+`<span class="cut">${esc(t.name)}</span>`+(t.queue.length?badge(t.queue.length):'')+
  `<span class="end">${t.status==='완료'?ic('Check',14,'good'):flowState(i)!==t.status?ic(t.status==='대기'?'Clock':'RefreshCw',14,'gold'):dot(statusColor(t.status))}</span>`,
  'treeItem'+selected(state.current===i),t.name+' · '+hosts[t.h]+' · '+flowState(i),state.current===i?'aria-current="true"':'')
 };
 const title=btn('project:'+p,ic(expanded?'ChevronDown':'ChevronRight',14)+ic(expanded?'FolderOpen':'Folder',17,active?'accent':'dim')+
 `<b class="cut">${projects[p]}</b>${badge(roots.length)}`,'projectLink grow',projects[p],`aria-expanded="${expanded}"`);
 return `<section class="projectNode ${active?'activeProject':''}">
  <div class="row projectRow">${title}${ib('newProjectSession:'+p,'Plus',projects[p]+' 새 대화')}</div>
  ${expanded?`<div class="sessionList">${each(roots,i=>{
    const workers=children(i);
    return sessionItem(i)+(workers.length?`<div class="branch">${each(workers,id=>sessionItem(id,true))}</div>`:'')
  })}</div>`:''}
 </section>`
}
function sideTree(){
 const s=cur();
 return `<aside class="tree col ${ui.drawer?'shown':''}" aria-label="프로젝트 탐색기">
 ${panelTitle('프로젝트',ib('tree','PanelLeftClose','탐색기 접기'))}
 <div class="scroll sideBody">
 <div class="projectList">${each(projects,(_,p)=>projectNode(p))}</div>
 ${pane(projects[s.p]+' · 저장소',each(repos[s.p],(name,i)=>btn('pickRepo:'+i,ic('FolderGit2',15)+`<span class="cut">${name}</span>`+(i===ui.repo?ic('Check',14,'end accent'):''),'treeItem repoItem',name+' Git 이력')))}
 ${pane('워크트리',each([...new Set(treeIds().map(i=>state.sessions[i].branch))],name=>{
  const id=treeIds().find(i=>state.sessions[i].branch===name);
  return btn('session:'+id,ic('GitBranch',14)+`<span class="cut">${esc(name)}</span><span class="end small">${tag(id)}</span>`,'treeItem'+(s.branch===name?' accent':''),name+' 대화 열기')
 }))}
 </div>
 <div class="sideBottom">${btn('new',ic('SquarePen')+'새 대화','softBtn wide')}</div>
 </aside>`
}
function layoutBar(){
 const l=lay();
 return `<div class="layoutbar row">
 ${ib('tree','PanelLeft','세션 탐색기','treeOpen')}
 <div class="row crumbs">${ic('FolderOpen',15)} <b>${projects[cur().p]}</b>${cur().parent===null?'':ic('ChevronRight',13)+btn('parent','<span class="cut">'+esc(sessionTitle(topId()))+'</span>','',sessionTitle(topId())+' 대화로 돌아가기')}</div>
 <div class="narrowSignals row">${children().filter(i=>lastFailure(state.sessions[i])).slice(0,1).map(i=>btn('jump:'+i+':'+(state.sessions[i].messages.length-1),tag(i)+(flowState(i).includes('재시도')?' 재시도':' 오류'),'gold')).join('')}${pending()?btn('inbox','승인 '+pending()):''}</div>
 <div class="modes row end" aria-label="작업 화면 배치">${each(modes,(m,i)=>btn('mode:'+i,ic(layoutIcons[i],15)+`<span>${m}</span>`,selected(l.mode===i),m))}</div>
 ${ib('layouts','SlidersHorizontal','레이아웃 관리')}
 ${ib('mobile','PanelsTopLeft','대화와 도구 전환','mobileOnly')}
 </div>`
}
function patch(idx){
 const [path,start,lines]=patches[idx];
 let n=start,old=start;
 return `<div class="patch">
 <div class="codeHeader row">${ic('FileCode2',15,'accent')}<span class="cut">${path}</span><span class="end good">+${lines.filter(x=>x[0]==='+').length}</span><span class="red">−${lines.filter(x=>x[0]==='-').length}</span>${ib('file:'+idx,'Maximize2','파일 변경 보기','',13)}</div>
 <div class="codeBody">${each(lines,x=>{
 const sign=x[0],num=sign==='-'?old:n;
 if(sign!=='-')n++;if(sign!=='+')old++;
 return `<div class="codeLine ${sign==='+'?'add':sign==='-'?'remove':''}"><span>${num}</span><code>${esc(x)}</code></div>`
 })}</div></div>`
}
function group(key,heading,content,open=false,cls=''){
 return `<details class="group ${cls}" data-fold="${key}" ${(state.folds[key]??open)?'open':''}><summary>${ic('ChevronRight',14,'caret')}${heading}</summary>${content}</details>`
}
function refHtml(ref,i=-1){
 const rem=i>=0?ib('unref:'+i,'X','첨부 제거','',12):'';
 const inDraft=i>=0;
 return `<span class="ref">${inDraft?btn('refPreview:'+i,ic(ref.icon,14)+`<span class="cut">${esc(ref.label)}</span>`,'',ref.label):ic(ref.icon,14)+esc(ref.label)}${rem}</span>`
}
function message(m,j){
 const id=state.current,k=id+'-'+j;
 const refs=each(m.refs||[],(r,i)=>btn('viewRef:'+j+':'+i,ic(r.icon,14)+`<span class="cut">${esc(r.label)}</span>`,'ref',r.label));
 if(m.me)return `<article class="mine row"><div class="userBlock"><div class="utter">${refs?`<div class="refList">${refs}</div>`:''}${esc(m.text)}</div><div class="stamp row">${m.time}${ic('CheckCheck',14,'accent')}</div></div><span class="avatar">H</span></article>`;
 const big=m.patch!=null;
 const groupInfo=m.group?group(k+'g',ic('FolderSearch',14)+'배포 경로 탐색 <span class="sub">파일 읽기 24건 · 검색 6건</span><span class="end sub">8초</span>',`<div class="extra">${each(Array.from({length:30},(_,i)=>i),i=>`<div>${i<24?'읽기':'검색'} · ${['scripts/deploy.sh','src/api/deploy.rs','tests/rollback.rs','.github/workflows/deploy.yml'][i%4]} · ${i*10+1}–${i*10+10}행</div>`)}</div>`):'';
 return `<article class="reply">${logo(id,m.model)}<div>
 <div class="row sender"><b>${models[m.model]}</b><time>${m.time}</time>${ib('copyMsg:'+j,'Copy','답변 복사','end copy',14)}</div>
 ${groupInfo}<p>${esc(m.text)}</p>
 ${big?group(k+'d',ic('GitCompareArrows',15,'good')+'변경 사항',patch(m.patch),true,'change'):''}
 ${m.error?group(k+'e',ic('CircleAlert',15,'red')+'테스트 실패 · restore_on_timeout','<div class="extra">예상 태그 v2.4.0 · 실제 태그 v2.4.1<br>tests/rollback.rs · 45행</div>',true,'failure'):''}
 ${m.log?group(k+'l',ic('Link',14)+'참조 내역',`<div class="extra">${esc(m.log)}</div>`):''}
 ${m.link!=null?`<div class="row moreMsg">${linked(m.link)}${btn('tool:3',ic('Terminal',14)+'로그 보기','link')}</div>`:''}
 </div></article>`
}
function queueItems(queue){
 return `<div class="queue">${label('대기열 '+badge(queue.length))}${each(queue,(q,j)=>`<div class="row queueRow">${j+1}<span class="cut grow">${esc(q.text||q.refs[0]?.label)}</span>${j?ib('up:'+j,'ArrowUp','위로 이동'):''}${j<queue.length-1?ib('down:'+j,'ArrowDown','아래로 이동'):''}${ib('edit:'+j,'Pencil','대기 메시지 수정')+ib('delete:'+j,'Trash2','대기 메시지 삭제')}</div>`)}${btn('next',ic('Play',13)+'다음 요청 실행','link')}</div>`
}
function draftCopiesButton(){
 return Object.keys(cur().draftCopies||{}).length?btn('draftList','초안 비교','link'):''
}
function refreshDraftCopies(){
 const el=$('#draftCopies');if(el)el.innerHTML=draftCopiesButton()
}
function composer(){
 const s=cur(),queue=s.queue;
 return `<div class="composer">
 ${queue.length?btn('showQueue',ic('ListPlus',14)+'대기열 '+queue.length+'건 · 편집','queueToggle link')+queueItems(queue):''}
 <div class="entry">
 ${s.refs.length?`<div class="refList">${each(s.refs,refHtml)}</div>`:''}
 ${s.parent===null?'':'<div class="recipient row">'+workerBadge(state.current)+'<strong class="cut">'+esc(s.name)+'</strong>에게 직접 지시</div>'}
 <div id="draftCopies">${draftCopiesButton()}</div>
 <textarea id="draft" rows="2" spellcheck="false" placeholder="${s.parent===null?'':tag(state.current)+'에게 '}메시지 입력…  @로 참조" aria-label="${esc(sessionTitle(state.current))}에게 메시지 입력">${esc(s.draft)}</textarea>
 <div class="row inputBar">
 ${ib('attach','Paperclip','로컬 파일 첨부','',17)}
 ${ib('mention','AtSign','작업 대상 참조','',17)}
 ${ib('mark','PenLine','브라우저 마킹','',17)}
 <span class="grow"></span>
 ${btn('model',models[s.model]+ic('ChevronDown',13),'inputChoice','에이전트 선택')}
 <i class="sep"></i>
 ${btn('sendMode',ic('ListPlus',15)+(s.sendMode==='Queue'?'대기열':s.sendMode)+ic('ChevronDown',13),'inputChoice','메시지 처리 방식')}
 ${ib('send','ArrowUp','전송 · Enter','primary send',19)}
 </div></div>
 <div class="row small inputHint">${ic('CornerDownLeft',12)} Enter 전송 · Shift + Enter 줄바꿈<span class="end cut">${esc(hosts[s.h])}${s.parent===null?'':' / '+tag(state.current)}</span></div>
 </div>`
}
const editTitle=name=>btn('rename','<span class="cut">'+esc(name)+'</span>'+ic('Pencil',13),'editTitle',name+' · 제목 수정 (F2)');
function emptyConversation(t,project){
 return `<div class="welcome">
 <svg viewBox="0 0 220 80" width="204" height="74" fill="none" aria-hidden="true">
  <g stroke="currentColor" stroke-linecap="round">
   <path opacity=".35" d="M10 53Q38 51 57 56T100 58M138 54Q161 49 186 52L210 55M53 68Q78 64 103 68T163 67"/>
   <path opacity=".72" d="M30 59Q48 57 76 61T132 61T192 60M70 24q4-2 8 2 2-5 7-5M146 35q3-2 6 1 2-4 5-4"/>
  </g>
  <path fill="currentColor" d="M109 7 89 44l20-5zM113 17v22l18 5zM85 47q26 5 50-1l-11 11H96z"/>
 </svg>
 <h2>${esc(t.awaitingTitle?project:t.name)}</h2>
 <p>${t.awaitingTitle?'첫 메시지를 보내면 대화 제목이 자동으로 정해져요.':'첫 메시지를 입력하세요.'}</p>
 </div>`
}
const historyStarts=new Map();
const historyLimits=new Map();
function recentMessages(s){
 const start=Math.max(0,s.messages.length-(historyLimits.get(s.uid)||80));
 historyStarts.set(s.uid,start);
 return (start?btn('earlier','이전 메시지 '+Math.min(start,80)+'개 보기','softBtn earlier'):'')+
   each(s.messages.slice(start),(m,i)=>message(m,start+i))
}
function chatPanel(){
 const s=cur();
 return `<main class="chat col" data-zone="chat">
 <div class="panelTitle row" data-grip="chat" draggable="true">${ic('GripVertical',15,'dim')}${logo(state.current)}
 <div class="grow"><h2 class="cut">${editTitle(s.name)}</h2><div class="small row">${ic('GitBranch',12)}<span class="cut">${esc(s.branch)}</span> · ${models[s.model]}</div></div>${flag(flowState(state.current))}
 ${s.parent!==null?btn('parent',ic('CornerUpLeft',15)+'<span>상위 대화</span>','link parentLink',sessionTitle(s.parent)+' 대화로 돌아가기'):''}
 ${ib(s.status==='실행 중'?'stop':'resume',s.status==='실행 중'?'CircleStop':'Play',s.status==='실행 중'?'작업 중단':'작업 재개')}
 ${desktop.out?desktop.recall():''}${desktop.allOut?'':ib('collapse',lay().closed?'PanelRight':'PanelRightClose',lay().closed?'도구 펼치기':'도구 접기')}
 </div>
 <div class="scroll dialogue" id="history"><div class="historyInner">${s.messages.length?recentMessages(s):emptyConversation(s,projects[s.p])}</div></div>
 ${composer()}</main>`
}
function footer(){
 return `<footer class="row">
 ${btn('tool:1',ic('GitBranch',14)+esc(cur().branch),'cut')}<i class="sep"></i>
 <span class="row">${dot()}${esc(hosts[cur().h])}</span><span class="row sys">${ic('Wifi',14)}예시 24 ms</span>
 <span class="small sys">세션 ${treeIds().length}개 · 실행 중 ${treeIds().filter(i=>state.sessions[i].status==='실행 중').length}개</span>
 ${btn('settings:3',ic('CircleDot',12)+'로컬 데모','end row footDemo','데모 정보와 초기화')}
 ${btn('usage',ic('Cpu',15)+'예시 CPU 14%　 RAM 5.6 / 16 GB　'+ic('Gauge',14)+' 32%','sys','사용량 예시')}
 </footer>`
}
function workspace(){
 if(ui.botPage)return botWorkspace();
 const l=lay();
 const both=desktop.child||(!desktop.allOut&&!l.closed);
 const pair=desktop.enabled?dockLayout(both):`<div class="pair ${l.vertical?'vertical':''} ${l.reverse?'reverse':''} ${both?'':'alone'} ${ui.mobileTool&&both?'showTools':''}">${chatPanel()}${both?'<div class="split" data-split="tools"></div>'+toolsPanel():''}</div>`;
 return `${topbar()}<div class="desk ${l.hidden?'noTree':''}">${rail()}${sideTree()}<div class="split treeSplit" data-split="tree"></div>
 <div class="stage col">${layoutBar()}${pair}</div></div>${footer()}`
}
