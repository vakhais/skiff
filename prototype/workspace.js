'use strict';
const panelTitle=(name,actions='')=>`<div class="panelTitle row"><h2>${name}</h2><div class="row end">${actions}</div></div>`;
const label=(name,controls='')=>`<div class="row sectionLabel">${name}<span class="row end">${controls}</span></div>`;
const pane=(title,content,controls='')=>`<section class="section">${label(title,controls)}${content}</section>`;
const logo=(i=0,model=state.sessions[i].model)=>i===topId(i)?`<span class="agentLogo m${model}">${ic('Infinity',18)}</span>`:workerBadge(i);
const shortKey=key=>`<kbd>${esc(displayKey(state.keys[key]))}</kbd>`;
const linked=(i)=>btn('session:'+i,logo(i)+`<span class="cut">${esc(state.sessions[i].name)}</span>`+ic('ArrowUpRight',13),'linked',sessionTitle(i));
// The open conversation and its other views are tabs of the same strip. A view
// with nothing to show stays in the markup, hidden, until it has content.
const viewTab=(go,html,on,title,{cls='',close='',hidden=false,name=''}={})=>{
 on&&=ui.settingsPage?cls==='settingsTab':!projectEdit||cls==='projectTab';
 return '<div class="viewTab row'+(cls?' '+cls:'')+selected(on)+'"'+(hidden?' hidden':'')+'>'+btn(go,html,'tabName'+(name?' '+name:''),title,'aria-pressed="'+on+'"')+close+'</div>'
};
const viewTabs=html=>'<div class="viewTabs row" role="group" aria-label="열린 화면">'+html+(projectEdit||registrationDraft?projectTab():'')+settingsTab()+'</div>';
const reviewTab=(on,hidden)=>viewTab('mode:3','<span>변경 검토</span><span id="reviewCount" class="row">'+reviewView.countHtml()+'</span>',on,modes[3],{cls:'reviewTab',hidden});
const menuButton=()=>ib('viewMenu','Ellipsis','더 보기','flatIc viewMenu',16);
// Actions that are used now and then: the strip itself keeps only the tabs.
function viewMenu(){
 const anchor=$('.appbar [data-go="viewMenu"]');
 if(!anchor)return;
 if(skiffMenus.isOpen(anchor))return skiffMenus.close(true);
 if(ui.botPage&&!remoteUI.current())return botMenu(anchor);
 const peer=remoteUI.current(),s=cur(),mode=lay().mode;
 const items=[
  {label:'이전 대화',icon:'ChevronLeft',hint:displayKey('Alt+←'),go:'backChat',disabled:!backStack.length},
  {label:'다음 대화',icon:'ChevronRight',hint:displayKey('Alt+→'),go:'nextChat',disabled:!forwardStack.length}
 ];
 const first=items.length;
 if(s.provider&&!peer)items.push({label:'사용량 및 컨텍스트',icon:'Activity',go:'usage'});
 if(chatFind.target())items.push({label:'대화에서 찾기',icon:'Search',hint:displayKey('Ctrl+F'),go:'find'});
 if($('.reviewTab')?.hidden)items.push({label:modes[3],icon:'FileDiff',go:'mode:3'});
 if(!peer&&!projectHome()){
  if(children().length&&!$('.workerTab'))items.push({label:'작업 상세',icon:layoutIcons[4],go:'mode:4'});
  if(!s.provider&&!children().length)items.push({label:'워커 추가',icon:layoutIcons[4],go:'worker'});
  items.push({label:mode===5?'집중 끝내기':modes[5],icon:mode===5?'Minimize2':'Maximize2',go:mode===5?'mode:0':'mode:5'},
   {label:'배치',icon:'PanelsTopLeft',go:'layouts'},
   {label:'제목 수정',icon:'Pencil',hint:'F2',go:'rename',divider:true});
  if(nativeProjects()&&s.provider&&localRoot(s))
   items.push({label:remoteUI.isPrivate(s)?'프로젝트 공유 설정 적용':'비공개로 전환',icon:'Lock',run:()=>remoteUI.action('privacy:'+(s.parentUid||s.uid))});
  items.push(...editors.conversation(s).map((x,i)=>({...x,icon:x.label==='폴더에서 보기'?'FolderOpen':'ExternalLink',divider:!i})))
 }
 if(items[first])items[first].divider=true;
 const box=anchor.getBoundingClientRect(),width=224;
 skiffMenus.list(anchor,items,{name:'더 보기',width,toggle:true,point:{left:box.right-width,right:box.right,top:box.top,bottom:box.bottom+4}})
}

const breadcrumb=title=>title?'<span class="row chatCrumb" title="'+esc(title)+'"><span class="cut">'+esc(title)+'</span>'+ic('ChevronRight',12)+'</span>':'';
function topbar(){
 const drag=desktop.enabled?'data-tauri-drag-region':'';
 const s=cur(),l=lay(),main=s.parent!==null?state.sessions[s.parent]:s,workers=children().length;
 const talking=l.mode!==3&&!centre.active(),atWorkers=s.parent!==null||comparing(),project=s.localId?projectLabel(s):projects[s.p];
 return `<header class="appbar row" ${drag}>
  ${ib(l.mode===5?'focusTree':'tree','PanelLeft','탐색기 열기','flatIc treeOpen',15)}
  ${viewTabs(viewTab(s.parent!==null?'parent':'showChat',breadcrumb(project)+'<span class="cut">'+esc(main.name)+'</span>',talking&&!atWorkers,project+' · '+main.name,
    {cls:'chatTab',name:'editTitle',close:nativeProjects()&&s.provider?ib('closeSession','X','대화 닫기','flatIc',13):''})+
   reviewTab(l.mode===3,l.mode!==3&&!!s.provider&&!reviewView.changed())+centre.tabs()+
   (workers&&(atWorkers||!s.provider)?viewTab('mode:4','<span>작업 상세</span>',talking&&atWorkers,modes[4],{cls:'workerTab'}):''))}
  <span class="dragSpacer grow" ${drag}></span>
  <div class="row headerActions">
   ${nativeProjects()&&!s.provider?btn('leaveExample','예시 닫기','flatBtn'):''}
   ${desktop.out?desktop.recall():''}${menuButton()}
  </div>${desktop.enabled?desktop.controls():''}</header>`
}

// Only the browser build has a demo page to open from here.
const demoLabel=text=>desktop.enabled?'<span class="end footDemo">'+esc(text)+'</span>':btn('settings:3',esc(text),'end footDemo','데모 정보와 초기화');
function rail(){
 const n=inboxCount(),h=cur().h;
 const active=ui.settingsPage?'settings':ui.botPage?'bots':'projects';
 const nav=(go,ico,t,extra='')=>btn(go,ic(ico,17)+extra,selected(go===active),t,go===active?'aria-current="page"':'');
 return `<nav class="rail" aria-label="전역 메뉴">
  ${nav('projects','Folders','프로젝트')}
  ${nav('bots','Bot','봇')}
  ${nav('inbox','Inbox',inboxTitle(n),`<span class="rdot bell"${n?'':' hidden'}>${n||''}</span>`)}
  <div class="railFoot">
   ${nav('host',h===1?'Laptop':'Monitor',nativeProjects()?'컴퓨터 관리':'호스트'+(h!=null?' · '+hosts[h]:''))}
   ${nav('settings','Settings','설정',appUpdate.badge())}
  </div></nav>`
}

function projectNode(p){
 const active=!projectHome()&&!cur().provider&&cur().p===p,expanded=active&&!ui.projectCollapsed;
 const roots=state.sessions.map((s,i)=>!s.deleted&&s.p===p&&!s.localId&&!s.provider&&s.parent===null?i:-1).filter(i=>i!==-1);
 const sessionItem=(i,isWorker=false)=>{
  const t=state.sessions[i],st=flowState(i);
  const merge=state.approvals.some(r=>r.sid===i&&r.status==='대기'&&reviewType(r)==='merge');
  const warn=st!==t.status||t.status==='실패'||merge;
  if(!isWorker)return explorerRow('session:'+i,agentMark(t),t.name,hosts[t.h],repos[t.p][0]+' · '+t.branch,state.current===i,merge?'병합 대기':st,t.h>0,sessionTime(t),false,chatMarks.unread(t.uid),queueOf(t).length?'<span class="qPill">'+queueOf(t).length+'</span>':'');
  const lead=(t.status==='완료'?'<span class="good" style="font-size:12px;flex:none">✓</span>':st.includes('재시도')?'<span class="gold" style="font-size:12px;flex:none">↻</span>':dot(t.status==='대기'?'fg3':statusColor(st)));
  const tail=(st.includes('재시도')?'<span class="end treeMeta gold">재시도</span>':t.status==='대기'?'<span class="end treeMeta fg3">대기</span>':t.status==='중단'?'<span class="end treeMeta fg3">중단</span>':'');
  return btn('session:'+i,
   lead+providerMark(t.provider)+(isWorker?`<span class="workerTag">${tag(i)}</span>`:'')+`<span class="cut">${esc(t.name)}</span>`+tail,
   'treeItem'+selected(state.current===i)+(warn&&isWorker?' isWarn':''),
   t.name+' · '+hosts[t.h]+' · '+st+(merge?' · 병합 대기':''),
   state.current===i?'aria-current="true"':'')
 };
 const title=btn('project:'+p,
  `<span>${projects[p]}</span><span class="projectCount">${roots.length}</span>`,
  'projectLink grow',projects[p],`aria-expanded="${expanded}"`);
 return `<section class="projectNode ${active?'activeProject':''}">
  <div class="row projectRow">${title}${ib('newProjectSession:'+p,'Plus',projects[p]+' 새 대화','flatIc',12)}</div>
  ${expanded?`<div class="sessionList">${each(roots,i=>{
    const workers=children(i);
    return sessionItem(i)+(workers.length?`<div class="branch">${each(workers,id=>sessionItem(id,true))}</div>`:'')
  })}</div>`:''}
 </section>`
}

const sideSettings=()=>btn('settings',ic('Settings',15)+'<span>설정</span>'+appUpdate.badge()+shortKey('settings'),'navRow sideSettings'+selected(ui.settingsPage),'설정');
function sideTree(cursor=state.current,bots=false){
 const s=cur(),drag=desktop.enabled?'data-tauri-drag-region':'',waiting=inboxCount();
 const drawer=bots?ui.botDrawer:ui.drawer;
 const canStart=!bots||ui.botView==='chat'&&!remoteUI.current()&&ui.bot>=0;
 const first=canStart?btn('new',ic('SquarePen',15)+'<span>새 대화</span>'+(nativeProjects()?shortKey('new'):''),'navRow'+selected(newChat.active()&&projectHome()),bots?'이 봇과 새 대화':'새 대화'):
  btn('projects',ic('ArrowLeft',15)+'<span>프로젝트</span>','navRow','이전 대화로 돌아가기');
 const wtNames=[...new Set(treeIds().map(i=>state.sessions[i].branch))];
 return `<aside class="tree col ${drawer?'shown':''}" aria-label="프로젝트 탐색기">
  <div class="panelTitle sideHead row" ${drag}>
   <span class="wordmark skiffMark">Skiff</span>
   ${ib(bots?'botList':'tree','PanelLeft','탐색기 접기','flatIc end foldTree',15)}
   ${ib('search','Search','통합 검색 · '+displayKey(state.keys.search),'flatIc',15)}
  </div>
  <div class="sideNav">${first}${btn('inbox',ic('Inbox',15)+'<span>확인할 대화</span><b class="end">'+(waiting||'')+'</b>','navRow waiting'+(waiting?' attn':''),inboxTitle(waiting))}</div>
  <div class="scroll sideBody">
   <div data-computers="projects">${localTree(cursor)}</div>
   ${nativeProjects()?'':'<div class="projectList">'+each(projects,(_,p)=>projectNode(p))+'</div>'}

   ${s.localId||nativeProjects()?'':pane('저장소',each(repos[s.p],(name,i)=>btn('pickRepo:'+i,`<span class="cut${i===ui.repo?' fg':''}">${name}</span>`+(i===ui.repo?'<span class="end good" style="font-size:12px">✓</span>':''),'treeItem repoItem',name+' Git 이력')),`<span class="projectCount">${repos[s.p].length}</span>`)}
   ${s.localId||nativeProjects()?'':pane('워크트리',each(wtNames,name=>{
    const id=treeIds().find(i=>state.sessions[i].branch===name);
    const wTag=id===topId(id)?'main':tag(id);
    const isWarn=lastFailure(state.sessions[id]);
    return btn('session:'+id,`<span class="cut${s.branch===name?' fg':''}">${esc(name)}</span><span class="end mono treeMeta ${isWarn?'gold':'fg3'}">${wTag}</span>`,'treeItem wtItem'+(s.branch===name?' accent':''),name+' 대화 열기')
   }),`<span class="projectCount">${wtNames.length}</span>`)}
   ${bots?botNavigation():btn('bots',ic('Bot',15)+'<span>봇과 루틴</span><span class="end">'+ic('ChevronRight',13)+'</span>','navRow botLink','봇과 루틴','aria-expanded="false"')}
   ${!bots&&nativeProjects()?'<div data-computers="pins">'+botPins.rows()+'</div>':''}
  </div>
  ${conversationArchive()}
  ${sideSettings()}
 </aside>`
}

function layoutBar(){
 const count=inboxCount();
 return `<div class="layoutbar row">
  ${ib('tree','PanelLeft','세션 탐색기','flatIc treeOpen',15)}
  <div class="narrowSignals row">${(cur().parent!==null||comparing()?[]:children()).filter(i=>lastFailure(state.sessions[i])).slice(0,1).map(i=>btn(failureLink(i),tag(i)+(flowState(i).includes('재시도')?' 재시도':' 오류'),'gold')).join('')}${btn('inbox','확인 '+count,'gold narrowInbox','',count?'':'hidden')}</div>

 </div>`
}

function highlightCode(raw,deleted=false){
 if(deleted)return `<span class="sd">${esc(raw)}</span>`;
 const re=/"[^"]*"|'[^']*'|\$[A-Z_][A-Z0-9_]*|--[\w-]+|\b(?:pub|async|fn|let|const|return|deploy|healthcheck|rollback|await|assert_eq|CREATE|TABLE|PRIMARY|KEY|NOT|NULL|steps|run|timeout-minutes|PREV)\b|\|\||&&|->|=>|::|\b\d+\b/g;
 let out='',last=0,m;
 while((m=re.exec(raw))){
  if(m.index>last)out+=esc(raw.slice(last,m.index));
  const tok=m[0];
  let cls='sk';
  if(tok[0]==='"'||tok[0]==="'")cls='ss';
  else if(tok[0]==='$'||tok==='PREV'||/^\d+$/.test(tok))cls='sv';
  else if(/^(--|\|\||&&|->|=>|::)/.test(tok))cls='so';
  out+=`<span class="${cls}">${esc(tok)}</span>`;
  last=m.index+tok.length;
 }
 if(last<raw.length)out+=esc(raw.slice(last));
 return out;
}

function patch(idx,withHeader=true){
 const [path,start,lines]=patches[idx];
 let n=start,old=start;
 const adds=lines.filter(x=>x[0]==='+').length,dels=lines.filter(x=>x[0]==='-').length;
 const header=withHeader?`<div class="codeHeader row">${ic('FileCode2',13,'accent')}<span class="cut mono">${path}</span><span class="end mono good">+${adds}</span><span class="mono red">−${dels}</span>${ib('file:'+idx,'Maximize2','파일 변경 보기','flatIc',12)}</div>`:'';
 return `<div class="patch">${header}<div class="codeBody">${each(lines,x=>{
  const sign=x[0],num=sign==='-'?old:n,body=x.slice(1).replace(/^ /,'');
  if(sign!=='-')n++;if(sign!=='+')old++;
  return `<div class="codeLine ${sign==='+'?'add':sign==='-'?'remove':''}"><span>${num}</span><i class="diffSig">${sign===' '?'&nbsp;':esc(sign)}</i><code>${highlightCode(body,sign==='-')}</code></div>`
 })}</div></div>`
}

function turnTime(ms){
 const sec=Math.floor(Math.max(0,ms)/1000);
 return sec<60?sec+'초':Math.floor(sec/60)+'분 '+sec%60+'초'
}
function turnSender(s,m){
 const name=esc(agentLabel(s,m));
 if(!Number.isFinite(m.startedAt))return '<b>'+name+'</b>';
 const active=m.streaming&&(m.mainChat||s.run?.id===m.runId);
 if(active&&liveRuns.get(s.uid)?.waits)return turnStatus(name,{},true,'순서 대기');
 const phase=active?(m.mainChat?'running':s.run.phase):m.outcome;
 const label=m.startupRetry?.waiting?'연결 재시도 '+Number(m.startupRetry.attempt)+'/'+Number(m.startupRetry.limit):phase==='running'?'작업 중':phase==='completed'?'작업 완료':runLabels[phase]||'';
 if(!label)return '<b>'+name+'</b>';
 return turnStatus(name,m,active,label+(!active&&m.startupRetry?' · 연결 재시도 '+Number(m.startupRetry.attempt)+'회':''))
}
// A finished turn keeps its duration in the name's tooltip.
function turnStatus(name,m,active,label){
 const time=active&&Number.isFinite(m.startedAt)?'<span data-turn-start="'+m.startedAt+'">'+turnTime(Date.now()-m.startedAt)+'</span>째 ':
  Number.isFinite(m.elapsedMs)?turnTime(m.elapsedMs)+' ':'';
 if(!active&&label==='작업 완료')return '<b title="'+time+label+'">'+name+'</b>';
 return '<b>'+name+'</b><span class="turnState">'+time+esc(label)+'</span>'
}
function replySender(mark,byline,worker,time,copy){
 return '<div class="row sender">'+mark+byline+(worker?'<span class="mono gold">'+esc(worker)+'</span>':'')+
  (time?'<time>'+esc(time)+'</time>':'')+(copy?ib(copy,'Copy','답변 복사','flatIc end copy',12):'')+'</div>'
}
window.setInterval(()=>{
 if(!liveRuns.size&&!remoteUI.current()?.run)return;
 for(const el of document.querySelectorAll('#history [data-turn-start]'))
  el.textContent=turnTime(Date.now()-Number(el.dataset.turnStart))
},1000);
function group(key,heading,content,open=false,cls='',status=''){
 const lazy=typeof content==='function',expanded=state.folds[key]??open;
 return `<details class="group ${cls}" data-fold="${esc(key)}" ${open?'data-auto-open':''} ${expanded?'open':lazy?'data-lazy':''}><summary${status?' aria-label="'+esc('작업 상세 · '+status)+'"':''}>${ic('ChevronRight',13,'caret')}${heading}</summary>${lazy?(expanded?content():''):content}</details>${status?'<span class="srOnly" role="status">'+esc(status)+'</span>':''}`
}

function refHtml(ref,i=-1){
 const rem=i>=0?ib('unref:'+i,'X','첨부 제거','',11):'';
 const inDraft=i>=0;
 return `<span class="ref">${inDraft?btn('refPreview:'+i,ic(ref.icon,12)+`<span class="cut">${esc(ref.label)}</span>`,'',ref.label):ic(ref.icon,12)+esc(ref.label)}${rem}</span>`
}

const foundSources=createFound({esc:s=>esc(s),icon:(...a)=>ic(...a),
 body:key=>$$('details[data-found]').find(d=>d.dataset.found===key)?.querySelector('.foundBody'),
 valid([peer,id,start]){
  if(start===null)return state.sessions.some(s=>s.uid===id);
  const same=[...remoteUI.rooms(),remoteUI.current()].filter(r=>r&&(r.peer??null)===peer&&r.id===id&&r.start===start);
  return same.length>0&&!same.some(r=>r.offline)
 },
 ask:([peer,id,start,run])=>start===null?localHost().command('cite',{action:'found',session:id,run}):
  remoteUI.read({peer,id,start},{op:'cite',action:'found',run})});
// Both sides show the same question. Keep local delivery metadata in the
// tooltip, and keep explicitly chosen files and worktree names visible.
function userBubble(text,stamp='',refs='',source='',run=''){
 // Older team messages stored a generated routing label as a file source.
 // Leave the saved row alone, and keep real file sources and references.
 if(/^워커 분배 · [1-5]개(?: · 독립 워크트리 → .+ 자동 병합)?$/s.test(source))source='';
 const meta=source==='원격 지시'||source.startsWith('에이전트 · ');
 const files=source&&!meta?'<div class="sourceNames">'+esc(source)+'</div>':'';
 return `<article${run?' data-key="user-'+esc(run)+'"':''} class="mine row"><div class="userBlock"><div class="utter"${meta?' title="'+esc(source)+'"':''}>${refs?'<div class="refList">'+refs+'</div>':''}${files}${esc(text)}</div><div class="stamp row">${stamp}</div></div></article>`
}
// A transient row, never a saved duplicate or an editable history item.
function claimedBubble(item){
 const stamp=item.at?new Date(item.at<1e12?item.at*1000:item.at).toTimeString().slice(0,5):'';
 const count=(item.shots||0)+(item.picked||0)||item.refs?.length;
 return userBubble(item.text,stamp?'<time>'+esc(stamp)+'</time>':'',count?'<span class="ref">'+esc('첨부 '+count+'건')+'</span>':'')
}
function message(m,j){
 const id=state.current,k=id+'-'+j,s=cur();
 const refs=each((m.refs||[]).map(r=>r?.cite?cleanCite(r):r),(r,i)=>btn('viewRef:'+j+':'+i,ic(r.icon,12)+`<span class="cut">${esc(r.label)}</span>`,'ref',r.label));
 if(m.me)return userBubble(m.text,recovery.stamp(s,m)+'<time>'+esc(m.time)+'</time>',refs,m.sources||'');
 const stepList=[];
 if(m.group){
  stepList.push(`${group(k+'g','<span class="traceVerb">배포 경로 탐색</span><span>파일 읽기 24건 · 검색 6건</span><span class="end mono fg3" style="font-size:12px">8.0s</span>',`<div class="extra">${each(Array.from({length:30},(_,i)=>i),i=>`<div>${i<24?'읽기':'검색'} · ${['scripts/deploy.sh','src/api/deploy.rs','tests/rollback.rs','.github/workflows/deploy.yml'][i%4]} · ${i*10+1}–${i*10+10}행</div>`)}</div>`)}`);
 }
 if(m.patch!=null){
  const [pPath,,pLines]=patches[m.patch];
  const adds=pLines.filter(x=>x[0]==='+').length,dels=pLines.filter(x=>x[0]==='-').length;
  stepList.push(`${group(k+'d',`<span class="traceVerb">변경 사항</span><span class="tracePath cut">${esc(pPath)}</span><span class="end mono" style="font-size:12px"><span class="good">+${adds}</span> <span class="red">-${dels}</span></span>${ib('file:'+m.patch,'Maximize2','파일 변경 보기','flatIc',11)}`,patch(m.patch,false),true,'change')}`);
 }
 if(m.error){
  stepList.push(`${group(k+'e',`<span class="traceVerb">${esc(m.diagnostic?.title||'실행 오류')}</span>`+(m.diagnostic?.location?`<span class="end mono fg3" style="font-size:12px">${esc(m.diagnostic.location)}</span>`:''),'<div class="extra">'+esc([diagnosticText(m),m.diagnostic?.location].filter(Boolean).join(' · ')||m.text)+'</div>',true,'failure')}`);
 }
 if(m.log){
  stepList.push(`${group(k+'l','<span class="traceVerb">참조 내역</span>',()=>`<div class="extra">${esc(m.log)}</div>`)}`);
 }
 if(m.found&&!m.streaming&&m.runId)stepList.push(foundSources.html(null,s.uid,null,m.runId));
 if(m.link!=null){
  const target=state.sessions[m.link],st=flowState(m.link),warn=lastFailure(target);
  stepList.push(`<div class="traceRow moreMsg">${btn('session:'+m.link,`<span class="mono ${warn?'gold':'accent'}" style="font-weight:600">${tag(m.link)}</span><span>${esc(target.name)} ↗</span>`,'linked',sessionTitle(m.link))}${warn?`<span class="gold">${esc(st)}</span>`:''}${st==='재시도 중'?btn('stopRetry:'+m.link,ic('CircleStop',12)+'중단','flatBtn gold end',tag(m.link)+' 재시도 중단'):''}${btn('tool:3','로그 보기 ›','flatBtn'+(st==='재시도 중'?'':' end'))}</div>`);
 }
 const warnReply=!!m.error||(s.parent!==null&&lastFailure(s));
 return `<article class="reply${warnReply?' isWarn':m.streaming?' live':''}"><i class="turnNode"></i><div class="col">
  ${replySender(agentMark(s,m),turnSender(s,m)+recovery.count(m),'',m.time,'copyMsg:'+j)}
  ${renderReply(m,liveRuns.get(s.uid)?.progress)}
  ${recovery.row(s,m,j)||(s.run?.interrupted&&m.runId===s.run.id&&m.outcome==='stopped'?'<div class="traceRow gold">데몬이 종료돼 작업이 중단됐어요. 이미 실행된 명령이 있을 수 있어요.'+btn('recoverTurn:'+s.run.id,'이어서 작업할 초안 작성','softBtn end')+'</div>':'')}
  ${refs?`<div class="refList">${refs}</div>`:''}
  ${sourceButtons(m)}${agentActivity(m)}${changeSummary(m,'chat',restores.head(s,m.runId,m.workspaceChanges?.record))}${m.limit?handoffButtons(s,j):''}
  ${stepList.length?`<div class="steps">${stepList.join('')}</div>`:''}
 </div></article>`
}

function localQueue(queue){
 const s=cur(),live=!!s.provider;
 if(live&&hostQueue.on()){
  const {reason,go}=hostQueue.status(s);
  return {live,reason,waiting:!go,ready:go,go:''}
 }
 return {live,reason:live&&queueReason(s,queue[0]),waiting:live&&liveBlocked(s),go:''}
}
// `go` leads the actions of a paired conversation's queue to its owner.
function queueItems(queue,{live,reason,waiting,ready,drop,go,title}=localQueue(queue)){
 return `<div class="queue" role="group" aria-label="대기열 ${queue.length}건${waiting?' · 완료 후 자동 실행':''}">
 ${waiting&&!reason?'':`<div class="row queueHead"><span class="gold small grow">${esc(reason||'')}</span>${waiting?'':btn(go+'next',ic('Play',12)+'다음 요청 실행','flatBtn','',reason&&!ready?'disabled':'')}</div>`}
 ${each(queue,(q,j)=>`<div class="row queueRow"><span class="qNum">대기 ${j+1}</span>
 <span class="cut grow" title="${esc(q.text||q.refs?.[0]?.label||'')}">${esc(q.text||q.refs?.[0]?.label||'')}</span>
 ${q.live||go?each(q.refs||[],(r,k)=>r.browserImage?ib(go+'queueImage:'+j+':'+k,'Image',r.label+' · 대기열 첨부 보기','flatIc',14):''):''}${citedCount(q)?'<span class="small fg3">자료 '+citedCount(q)+'건</span>':''}
 ${q.live?.files?.length?'<span class="small muted" title="'+esc(q.live.files.join(', '))+'">파일 '+q.live.files.length+'</span>':''}
 ${q.host?needLinks.row(q,j,go,title):''}
 ${q.sending?'<i class="spin" role="img" aria-label="전송 확인 중"></i>'+(drop&&!q.host&&!q.drop?ib(go+'delete:'+j,'Trash2','대기 메시지 삭제','flatIc',14):''):(j&&!queue[j-1].sending?ib(go+'up:'+j,'ArrowUp','위로 이동','flatIc',14):'')+
  (j<queue.length-1?ib(go+'down:'+j,'ArrowDown','아래로 이동','flatIc',14):'')+
  (live&&(q.live||go)?ib(go+'restoreQueued:'+j,'CornerUpLeft','초안으로 옮기기','flatIc',14):'')+
  ib(go+'edit:'+j,'Pencil','대기 메시지 수정','flatIc',14)+ib(go+'delete:'+j,'Trash2','대기 메시지 삭제','flatIc',14)}</div>`)}</div>`
}
function draftCopiesButton(){
 return !cur().edit&&Object.keys(cur().draftCopies||{}).length?btn('draftList','초안 비교','link'):''
}
function refreshDraftCopies(){
 const el=$('#draftCopies');if(el)el.innerHTML=draftCopiesButton()
}
function pendingQueue(queue,view){
 return queue.length?btn((view?.go||'')+'showQueue',ic('ListPlus',13)+'대기열 '+queue.length+'건 · 편집','queueToggle link')+queueItems(queue,view):''
}
function deliveryText(s){
 const queue=s.queue;
 return s.sendMode==='Steer'?'현재 작업에 반영':s.sendMode==='Interrupt'?'현재 작업 중단 후 실행':
  queue.length?'대기열 '+(queue.length+1)+'번째로 추가':s.status==='실행 중'?'현재 작업 종료 후 실행':'바로 실행';
}

function contextUsage(s){
 const ctx=s?.run?.context??s?.context;
 if(!ctx||s.provider&&ctx.model&&ctx.model!==modelOf(s))return null;
 const {used,limit}=ctx;
 if(!Number.isSafeInteger(used)||!Number.isSafeInteger(limit)||used<0||limit<=0)return null;
 const pct=Math.min(100,Math.floor(used/limit*100));
 const fmt=n=>n>=1000?Math.round(n/1000)+'k':String(Math.round(n));
 return {used,limit,pct,usedText:fmt(used),limitText:fmt(limit),warn:pct>=75};
}
// Show high context use in the dock. Usage is always available in the menu. `go` '' has no action.
function contextStatus(s,go='usage'){
 const info=contextUsage(s);
 if(!info?.warn)return go?'<span hidden id="contextUse"></span>':'';
 const tip='컨텍스트 사용량 '+info.pct+'% ('+info.usedText+' / '+info.limitText+')',text='컨텍스트 '+info.pct+'%',cls=info.warn?'gold':'';
 return go?btn(go,text,cls,tip,'id="contextUse"'):'<span id="contextUse" class="row cut '+cls+'" title="'+tip+'">'+text+'</span>'
}
function refreshContext(s){
 const el=$('#contextUse');
 if(el&&cur()===s&&!remoteUI.current())el.outerHTML=contextStatus(s)
}

function addressedSend(action,id){
 const isWorker=state.sessions[id].parent!==null;
 const who=isWorker?tag(id)+' · '+state.sessions[id].name:'메인 세션';
 return btn(action,ic('ArrowUp',15),'sendIcon'+(isWorker?' workerSend':''),who+'에게 보내기 · Enter')
}

function composer(){
 if(cur().provider)return liveComposer(cur());
 const s=cur(),queue=s.queue,timing=deliveryText(s),isWorker=s.parent!==null;
 return `<div class="composer">
  <div class="entry compDock${isWorker?' workerMode':''}">
   ${composerContext({delivery:timing,worker:isWorker&&workerTo(s)})}
   <div id="pendingQueue">${pendingQueue(queue)}</div>
   <div id="draftCopies">${draftCopiesButton()}</div>
   ${s.refs.length?`<div class="refList">${each(s.refs,refHtml)}</div>`:''}
   <textarea id="draft" aria-describedby="delivery" rows="2" spellcheck="false" placeholder="${isWorker?tag(state.current)+'에게 메시지 입력…':'메시지를 입력하세요… (@ 파일 · 커밋 · 워커 참조)'}" aria-label="${esc(sessionTitle(state.current))}에게 메시지 입력">${esc(s.draft)}</textarea>
   <div class="row inputBar compFoot">
    ${ib('attach','Paperclip','로컬 파일 첨부','cIc',15)}
    ${ib('mention','AtSign','@ 작업 대상 참조','cIc',15)}
    ${ib('mark','PenLine','브라우저 마킹','cIc',15)}
    <span class="grow"></span>
    ${btn('model',dot('accent')+`<span>${models[s.model]}</span>`+ic('ChevronDown',12),'cPill','에이전트 선택 · '+models[s.model])}
    ${btn('sendMode',`<span>${deliveryLabel(s.sendMode)}</span>`+ic('ChevronDown',12),'cPill','메시지 처리 방식 · '+deliveryLabel(s.sendMode))}
    ${ib(s.status==='실행 중'?'stop':'resume',s.status==='실행 중'?'Square':'Play',s.status==='실행 중'?'작업 중단':'작업 재개','cIc',15)}
    ${addressedSend('send',state.current)}
   </div>
  </div>
 </div>`
}

function emptyConversation(t,project){
 const g=projectFor(t);
 if(t.workerWaiting){
  const members=state.sessions[t.parent]?.team?.members||[];
  const before=(t.needs||[]).map(n=>state.sessions.findIndex(x=>x.uid===members[n])).filter(i=>i>=0).map(tag).join(', ');
  return '<div class="welcome"><h2>'+esc(t.name)+'</h2><p>'+esc(t.assignment||'')+'<br>'+(before?before+' 완료 후 시작합니다.':'앞선 작업이 끝나면 시작합니다.')+'</p></div>'
 }
 if(g?.roots.length>1&&t.parent===null)return '<div class="welcome"><h2>'+esc(g.name)+'</h2><p>'+esc(g.roots.map(r=>r.name).join(' · '))+'<br>'+(agentOn(t)?'작업에 따라 레포를 선택합니다. @레포명으로 대상을 지정할 수 있습니다.':'시작 레포에서 파일을 선택하거나 에이전트 모드로 전환하세요.')+'</p></div>';
 if(t.localId&&agentOn(t))return '<div class="welcome"><h2>'+esc(agentLabel(t))+' · '+esc(t.branch)+'</h2><p>'+esc(permissionLevels[modeOf(t)].name)+' 모드 · '+esc(t.worktree?'독립 작업 폴더에서 작업합니다.':places.intro(places.of(t),planSessions.has(t.uid)))+'</p></div>';
 if(t.localId)return '<div class="welcome"><h2>'+esc(t.branch)+'</h2><p>선택 파일만 사용 · '+esc(permissionLevels[modeOf(t)].name)+'<br>변경 제안은 승인한 뒤에만 파일에 반영됩니다.</p></div>';
 if(t.provider)return '<div class="welcome"><h2>'+esc(agentLabel(t))+' · 텍스트 대화</h2><p>'+esc(remoteUI.machine())+'에서 로그인한 '+esc(agentLabel(t))+' 계정을 사용합니다.<br>메시지는 해당 서비스로 전송되며 대화 기록은 로컬에 저장됩니다.<br>예시 프로젝트와 파일은 자동으로 첨부되지 않습니다.</p></div>';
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

function reviewId(){
 const ids=filesForProject();
 return ids.includes(ui.reviewFile)?ui.reviewFile:ids[0]
}
function splitPatch(id){
 const [,start,lines]=patches[id];
 let left=start,right=start;
 const rows=[];
 const cell=(text,n,cls='')=>{
  const sign=text[0],body=text.slice(1).replace(/^ /,'');
  return '<div class="codeLine '+cls+'"><span>'+n+'</span><i class="diffSig">'+(sign===' '?'&nbsp;':esc(sign))+'</i><code>'+highlightCode(body,sign==='-')+'</code></div>';
 };
 for(let i=0;i<lines.length;){
  if(!/^[+-]/.test(lines[i])){
   const text=lines[i++];rows.push(cell(text,left++)+cell(text,right++));continue
  }
  const old=[],next=[];
  while(i<lines.length&&/^[+-]/.test(lines[i])){
   const text=lines[i++];
   if(text.startsWith('-'))old.push(cell(text,left++,'remove'));
   else next.push(cell(text,right++,'add'))
  }
  for(let k=0;k<Math.max(old.length,next.length);k++)rows.push((old[k]||'<div></div>')+(next[k]||'<div></div>'))
 }
 return '<div class="splitPatch"><small>이전</small><small>변경 후</small>'+rows.join('')+'</div>'
}
function reviewCenter(){
 if(cur().provider)return reviewView.slot();
 const ids=filesForProject(),selectedId=reviewId();
 return '<section class="reviewCenter col" aria-label="변경 검토"><div class="row reviewBar">'+
  btn('mode:0',ic('ChevronLeft',13)+'대화','flatBtn accent','대화로 돌아가기')+
  '<strong class="cut mono" style="font-size:12px">'+esc(patches[selectedId][0])+'</strong><div class="row end">'+
  each(['자동','통합','좌우'],(name,i)=>btn('diffStyle:'+i,name,'miniBtn'+selected((lay().diffStyle??0)===i),name+' 비교','aria-pressed="'+((lay().diffStyle??0)===i)+'"'))+
  '</div></div><div class="scroll reviewScroll" tabindex="0" data-style="'+(lay().diffStyle??0)+'">'+
  each(ids,id=>'<article data-diff="'+id+'">'+patch(id)+splitPatch(id)+'</article>')+'</div></section>'
}
function revealFile(id){
 const view=$('.reviewScroll');
 if(!view)return;
 for(const row of view.children)row.classList.toggle('chosen',+row.dataset.diff===id);
 const row=view.querySelector('.chosen');
 if(row)view.scrollTop+=row.getBoundingClientRect().top-view.getBoundingClientRect().top-5
}

function chatPanel(){
 const s=cur(),duo=comparing(),talking=lay().mode!==3&&!centre.active();
 return `<main class="chat col${duo?' duo':''}" data-zone="chat">
  ${lay().mode===3?reviewCenter():centre.view()}
  ${duo?peerPanel():talking?workerSwitch():''}
  <div class="scroll dialogue" ${duo||!talking?'hidden':''} id="history"><div class="historyInner" data-session="${esc(s.uid)}"></div></div>
  ${composer()}</main>`
}

function sessionLocation(s){
 const root=localRoot(s),branch=root&&(s.worktree?s.branch:root.branch);
 const place=root&&!s.worktree&&agentOn(s)&&desktop.enabled&&!desktop.child;
 if(place)places.load(s);
 return `<div class="row dockLocation" role="group" aria-label="실행 위치">
  ${btn('host',ic('Monitor',13)+'<span class="cut">'+esc(remoteUI.machine())+'</span>','cut','실행 컴퓨터 · '+remoteUI.machine())}
  ${root?btn('tool:5',ic('Folder',13)+'<span class="cut">'+esc(root.name)+'</span>','cut','파일 · '+root.name):''}
  ${place?places.button('place',places.of(s),root.branch,needLinks.of(s.uid).length):branch?btn('tool:1',ic('GitBranch',13)+'<span class="cut">'+esc(branch)+'</span>','cut','Git · '+branch):''}
  ${remoteUI.privacyButton(s)}${contextStatus(s)}
 </div>`
}
function footer(){
 const s=cur();
 if(s.provider)return '';
 const count=treeIds().length,running=treeIds().filter(i=>state.sessions[i].status==='실행 중').length;
 return `<footer class="row">
  ${usageBar()}
  ${btn('tool:1',`<span class="mono fg2">${esc(cur().branch)}</span>`,'cut','Git 이력')}
  <span class="row" style="gap:4px">${dot('good')}${esc(hosts[cur().h])}<span class="sys"> · 예시 24ms</span></span>
  <span class="small sys">세션 ${count} · 실행 ${running}</span>
  ${demoLabel(cur().localId?'로컬 프로젝트 · 도구는 예시':cur().provider?providerOf(cur()).name+' 연결 · 도구는 예시':'로컬 데모')}
  ${btn('usage','<span class="mono">예시 CPU 14% · RAM 5.6/16 GB</span>','sys','사용량 및 컨텍스트 상태')}
 </footer>`
}

// Closing a view never changes the session cursor used by runs, queues or detached tools.
// Keep this choice on the viewing computer, outside the synced workspace.
const closedViewKey='skiff.view.closedSession.'+storageKey;
let closedView=null;
try{closedView=localStorage.getItem(closedViewKey)}catch{}
function setClosedView(uid){
 if(closedView===uid)return;
 closedView=uid;
 try{
  if(uid)localStorage.setItem(closedViewKey,uid);
  else localStorage.removeItem(closedViewKey)
 }catch{toast('이 창의 대화 열림 상태를 저장하지 못했어요.')}
}
function projectHome(){
 return nativeProjects()&&!ui.botPage&&!remoteUI.current()&&
  (newChat.active()||(cur().provider?closedView===cur().uid:!ui.showExample))
}
function canCloseSession(){
 return nativeProjects()&&!ui.botPage&&!remoteUI.current()&&!!cur().provider&&!projectHome()
}
function canStartChat(s,project=projectFor(s)){
 return !!s.provider&&(!s.localId||!!project)
}
function landingIntro(){
 if(cur().provider||localRoots.length||remoteUI.targets().length||remoteUI.rooms().some(r=>r.peer&&r.scope?.startsWith('p:')))
  return '<h2>대화를 선택하세요</h2><p>탐색기에서 대화를 열거나 프로젝트 옆 +로 새 대화를 시작하세요.</p>';
 if(Object.keys(remoteUI.peers()).length)
  return '<h2>표시할 프로젝트가 없어요</h2><p>연결한 컴퓨터의 공유 범위를 확인하거나 이 컴퓨터에 프로젝트를 추가하세요.</p>';
 return '<h2>프로젝트로 시작하기</h2><p>이 컴퓨터의 저장소를 추가하거나 공유 컴퓨터에 연결하세요.</p>'
}
// With a dock, the input sits where an open conversation has it.
function landingShell(title,content,aside,bare=false,dock='',area='home'){
 return `<div class="desk ${lay().hidden?'noTree':''}">${rail()}${sideTree()}<div class="split treeSplit" data-split="tree"></div>
 <div class="stage col"><header class="appbar row" data-tauri-drag-region>
 ${ib('tree','PanelLeft','탐색기 열기','flatIc treeOpen',15)}${title}<span class="dragSpacer grow" data-tauri-drag-region></span><div class="row headerActions">${desktop.out?desktop.recall():''}${area==='registration'?'':menuButton()}</div>${desktop.controls()}</header>
 <div class="pair"><main class="chat col"><div id="history" class="scroll dialogue"><div class="historyInner">${content}</div></div>${dock}</main>
 <aside class="work col${bare?' bare':''}" data-active="${area}"><div class="workBody scroll">${aside}</div></aside></div></div></div>
 <!-- The target is shown next to the new draft. -->`
}
function projectLanding(){
 const s=cur(),project=projectFor(s);
 const actions=s.provider?
  ((canStartChat(s,project)||newChat.any()?btn('new',ic('Plus',14)+'새 대화','softBtn'):'')+
   btn('session:'+state.current,ic('History',14)+'이전 대화 열기','flatBtn','이전 대화 열기 · '+s.name)):
  (newChat.any()?btn('new',ic('Plus',14)+'새 대화','softBtn'):'')+btn('localCreate',ic('Plus',14)+'프로젝트 추가','softBtn')+btn('host',ic('Monitor',14)+'컴퓨터 관리','softBtn');
 const title='<span class="homeTitle cut">'+esc(project?projectLabel(s):'프로젝트')+'</span>';
 return landingShell(ui.settingsPage||projectEdit||registrationDraft?viewTabs(viewTab('showChat',title,true,project?projectLabel(s):'프로젝트',{cls:'chatTab'})):title,
  '<div class="welcome"><div id="landingIntro">'+landingIntro()+'</div><div class="row welcomeActions">'+actions+'</div></div>',
  panelTitle('작업')+'<div class="empty">대화를 열면 작업과 변경 내역이 표시됩니다.</div>')
}
function workspace(frame){
 if(projectEdit?.page&&!desktop.child)return projectWorkspace(projectEdit);
 const peer=remoteUI.inline();if(peer)return peer;
 if(ui.botPage)return botWorkspace();
 if(newChat.active()&&projectHome())return newChat.page();
 if(projectHome())return projectLanding();
 const l=lay();
 const pair=desktop.enabled?dockLayout(frame):`<div class="pair ${l.vertical?'vertical':''} ${l.reverse?'reverse':''}">${chatPanel()}<div class="split" data-split="tools"></div>${toolsPanel()}</div>`;
 // For a single native task pane the cursor moves independently of the
 // project list. Still render the actual list when its contents change.
 const nav=rail(),tree=sideTree(frame?.tools?null:state.current),header=topbar(),strip=layoutBar(),foot=footer();
 if(frame?.tools)Object.assign(frame,{nav,tree,header,strip,foot,hidden:l.hidden,workers:workerSwitch()});
 return `<div class="desk ${l.hidden?'noTree':''}">${nav}${tree}<div class="split treeSplit" data-split="tree"></div>
  <div class="stage col">${header}${strip}${pair}</div></div>${foot}`
}
