'use strict';
const panelTitle=(name,actions='')=>`<div class="panelTitle row"><h2>${name}</h2><div class="row end">${actions}</div></div>`;
const label=(name,controls='')=>`<div class="row sectionLabel">${name}<span class="row end">${controls}</span></div>`;
const pane=(title,content,controls='')=>`<section class="section">${label(title,controls)}${content}</section>`;
const logo=(i=0,model=state.sessions[i].model)=>i===topId(i)?`<span class="agentLogo m${model}">${ic('Infinity',18)}</span>`:workerBadge(i);
const shortKey=key=>`<kbd>${esc(displayKey(state.keys[key]))}</kbd>`;
const linked=(i)=>btn('session:'+i,logo(i)+`<span class="cut">${esc(state.sessions[i].name)}</span>`+ic('ArrowUpRight',13),'linked',sessionTitle(i));
const purposeShort={0:'통합',3:'검토',4:'워커',5:'집중'};

function topbar(){
 const drag=desktop.enabled?'data-tauri-drag-region':'';
 if(ui.botPage){
  const t=currentThread(),b=t.bot,p=profiles[b],run=t.routine!=null,h=p?.host;
  return `<header class="appbar row" ${drag}>
   ${ib('botList','PanelLeft','봇 목록','flatIc treeOpen',15)}
   <span class="crumbParent cut">봇</span><span class="crumbSep">/</span>
   <span class="crumbParent cut">${esc(botName(b))}</span><span class="crumbSep">/</span>
   ${run||t.home?`<span class="cut" style="font-weight:600;font-size:12px">${esc(t.name)}${run?' · #'+(ui.thread+1):''}</span>`:editTitle(t.name)}
   <span class="dragSpacer grow" ${drag}></span>
   <div class="row headerActions">
    ${h==null?'':btn('botEdit',ic(h===1?'Laptop':'Monitor',13)+'<span class="cut">'+esc(hosts[h])+'</span>','flatBtn','봇 실행 호스트 설정 · '+hosts[h])}
    ${b>=0?ib('botChat','SquarePen','별도 대화 만들기','flatIc',14):''}
    ${ib('botDetails','PanelRight','봇 상세 정보','flatIc infoOpen',14)}
   </div>${desktop.enabled?'<i class="sep"></i>'+desktop.controls():''}</header>`
 }
 const s=cur(),l=lay(),st=teamBusy(s)?teamPhases[s.team.phase]:flowState(state.current),running=s.status==='실행 중';
 const statusHint=st==='실행 중'?'':st==='재시도 중'?'재시도':st;
 return `<header class="appbar row" ${drag}>
  ${ib('tree','PanelLeft','탐색기 열기','flatIc treeOpen',15)}
  ${nativeProjects()&&!s.provider?btn('leaveExample',ic('X',13)+'예시 닫기','flatBtn'):''}
  <span class="crumbParent cut">${esc(s.localId?projectLabel(s):s.parent!==null?state.sessions[s.parent].name:projects[s.p])}</span>
  <span class="crumbSep">/</span>
  ${s.parent!==null?workerBadge(state.current):''}${editTitle(s.name)}
  ${nativeProjects()&&s.provider?ib('closeSession','X','대화 닫기','flatIc',14):''}
  <span class="runPill" title="${esc(agentLabel(s)+' · '+st)}">
   ${dot(statusColor(st))}${agentMark(s)}<span class="mono">${esc(agentLabel(s))}</span>
   ${statusHint?`<span class="treeMeta ${statusColor(st)}">${esc(statusHint)}</span>`:''}
   ${s.provider&&!running?'':ib(running?'stop':'resume',running?'Square':'Play',running?'작업 중단':'작업 재개','runStop'+(running?'':' resume'),10)}
  </span>
  ${remoteUI.privacyButton(s)}
  ${s.parent!==null?btn('parent',ic('CornerUpLeft',13)+'<span>상위 대화</span>','flatBtn accent parentLink',sessionTitle(s.parent)+' 대화로 돌아가기'):''}
  ${l.mode===5?btn('focusTree',ic('PanelLeft',13)+'<span>'+(l.hidden?'트리 열기':'트리 접기')+'</span>','flatBtn',l.hidden?'트리 열기':'트리 접기'):''}
  ${desktop.out?desktop.recall():''}
  <span class="dragSpacer grow" ${drag}></span>
  <div class="row headerActions">
   <div class="seg" role="group" aria-label="작업 목적">${[0,3,4,5].map(i=>
    btn('mode:'+i,purposeShort[i],selected(l.mode===i),modes[i],'aria-pressed="'+(l.mode===i)+'"')
   ).join('')}</div>
   ${btn('layouts','<span>배치</span>'+ic('ChevronDown',12),'flatBtn layoutChoice','전체 배치 · '+modes[l.mode])}
  </div>${desktop.enabled?'<i class="sep"></i>'+desktop.controls():''}</header>`
}

function rail(){
 const n=inboxCount(),editBot=ui.botPage&&ui.bot>=0&&!remoteUI.current(),h=editBot?profiles[ui.bot]?.host:cur().h;
 const active=ui.botPage?(ui.bot<0?'routines':'bots'):'projects';
 const drag=desktop.enabled?'data-tauri-drag-region':'';
 const nav=(go,ico,t,extra='')=>btn(go,ic(ico,15)+extra,selected(go===active),t,go===active?'aria-current="page"':'');
 return `<nav class="rail" aria-label="전역 메뉴">
  <div class="railBrand" ${drag}><span class="logoMark" aria-hidden="true"><svg viewBox="0 0 30 30" width="11" height="11"><path fill="currentColor" d="M14 1 3 19l11-3zm2 5v10l11 3zM2 21q12 3 26-1l-6 7H8Z"/></svg></span></div>
  ${nav('projects','Folders','프로젝트')}
  ${nav('search','Search','통합 검색 ('+displayKey(state.keys.search)+')')}
  ${nav('bots','Bot','봇')}
  ${nav('routines','Workflow','루틴')}
  ${nav('inbox','ShieldCheck','승인함'+(n?' ('+n+')':''),`<span class="rdot bell"${n?'':' hidden'}>${n||''}</span>`)}
  <div class="railFoot">
   ${nav('commands','Command','명령 팔레트 ('+displayKey(state.keys.commands)+')')}
   ${nav('theme','Palette','테마 편집')}
   ${nav(editBot?'botEdit':'host',h===1?'Laptop':'Monitor',editBot?'봇 프로필 편집':nativeProjects()?'컴퓨터 관리':'호스트'+(h!=null?' · '+hosts[h]:''))}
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
  if(!isWorker)return explorerRow('session:'+i,agentMark(t),t.name,hosts[t.h],t.branch,state.current===i,merge?'병합 대기':st,false,sessionTime(t),false,t.queue.length?'<span class="qPill">'+t.queue.length+'</span>':'');
  const lead=(t.status==='완료'?'<span class="good" style="font-size:11px;flex:none">✓</span>':st.includes('재시도')?'<span class="gold" style="font-size:11px;flex:none">↻</span>':dot(t.status==='대기'?'fg3':statusColor(st)));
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

function sideTree(cursor=state.current){
 const s=cur(),drag=desktop.enabled?'data-tauri-drag-region':'';
 const wtNames=[...new Set(treeIds().map(i=>state.sessions[i].branch))];
 return `<aside class="tree col ${ui.drawer?'shown':''}" aria-label="프로젝트 탐색기">
  <div class="panelTitle sideHead row" ${drag}>
   <svg class="skiffTide" aria-hidden="true" viewBox="0 0 320 90" preserveAspectRatio="none">
    <path fill="currentColor" opacity=".12" d="M0 35 Q58 -1 151 23 T320 9 V0 H0Z"/>
    <g fill="none" stroke="currentColor" stroke-width="1">
     <path d="M-10 40 Q58 -1 151 23 T332 3"/>
     <path d="M-10 47 Q61 0 154 28 T332 12" opacity=".64"/>
     <path d="M-10 56 Q65 2 157 34 T332 21" opacity=".4"/>
    </g>
   </svg><span class="wordmark">Skiff</span>
   <nav class="travel row" aria-label="대화 이동">
    ${btn('backChat',ic('ChevronLeft',13),'flatIc','이전 대화 · Alt + ←',backStack.length?'':'disabled')}
    ${btn('nextChat',ic('ChevronRight',13),'flatIc','다음 대화 · Alt + →',forwardStack.length?'':'disabled')}
   </nav>
   ${ib('new','Plus','새 대화','flatIc end',13)}
   ${ib('tree','PanelLeft','탐색기 접기','flatIc',13)}
  </div>
  <div class="sideSearch">${btn('search',ic('Search',12)+'<span>검색 · 명령</span>'+shortKey('search'),'searchIn','통합 검색')}</div>
  <div class="scroll sideBody">
   <div data-computers="projects">${localTree(cursor)}</div>
   ${nativeProjects()?'':'<div class="projectList">'+each(projects,(_,p)=>projectNode(p))+'</div>'}

   ${s.localId||nativeProjects()?'':pane('저장소',each(repos[s.p],(name,i)=>btn('pickRepo:'+i,`<span class="cut${i===ui.repo?' fg':''}">${name}</span>`+(i===ui.repo?'<span class="end good" style="font-size:11px">✓</span>':''),'treeItem repoItem',name+' Git 이력')),`<span class="projectCount">${repos[s.p].length}</span>`)}
   ${s.localId||nativeProjects()?'':pane('워크트리',each(wtNames,name=>{
    const id=treeIds().find(i=>state.sessions[i].branch===name);
    const wTag=id===topId(id)?'main':tag(id);
    const isWarn=lastFailure(state.sessions[id]);
    return btn('session:'+id,`<span class="cut${s.branch===name?' fg':''}">${esc(name)}</span><span class="end mono treeMeta ${isWarn?'gold':'fg3'}">${wTag}</span>`,'treeItem wtItem'+(s.branch===name?' accent':''),name+' 대화 열기')
   }),`<span class="projectCount">${wtNames.length}</span>`)}
  </div>
  ${conversationArchive()}
 </aside>`
}

function layoutBar(){
 const count=inboxCount();
 return `<div class="layoutbar row">
  ${ib('tree','PanelLeft','세션 탐색기','flatIc treeOpen',15)}
  <div class="narrowSignals row">${children().filter(i=>lastFailure(state.sessions[i])).slice(0,1).map(i=>btn(failureLink(i),tag(i)+(flowState(i).includes('재시도')?' 재시도':' 오류'),'gold')).join('')}${btn('inbox','승인 '+count,'gold narrowInbox','',count?'':'hidden')}</div>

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
 const phase=active?(m.mainChat?'running':s.run.phase):m.outcome;
 const label=m.startupRetry?.waiting?'연결 재시도 '+Number(m.startupRetry.attempt)+'/'+Number(m.startupRetry.limit):phase==='running'?'작업 중':phase==='completed'?'작업 완료':runLabels[phase]||'';
 if(!label)return '<small>'+name+'</small>';
 return turnStatus(name,m,active,label+(!active&&m.startupRetry?' · 연결 재시도 '+Number(m.startupRetry.attempt)+'회':''))
}
function turnStatus(name,m,active,label){
 const time=active&&Number.isFinite(m.startedAt)?'<span data-turn-start="'+m.startedAt+'">'+turnTime(Date.now()-m.startedAt)+'</span> ':
  Number.isFinite(m.elapsedMs)?turnTime(m.elapsedMs)+' ':'';
 return '<small title="'+name+'">'+name+' · '+time+esc(label)+'</small>'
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
function group(key,heading,content,open=false,cls=''){
 const lazy=typeof content==='function',expanded=state.folds[key]??open;
 return `<details class="group ${cls}" data-fold="${esc(key)}" ${open?'data-auto-open':''} ${expanded?'open':lazy?'data-lazy':''}><summary>${ic('ChevronRight',13,'caret')}${heading}</summary>${lazy?(expanded?content():''):content}</details>`
}

function refHtml(ref,i=-1){
 const rem=i>=0?ib('unref:'+i,'X','첨부 제거','',11):'';
 const inDraft=i>=0;
 return `<span class="ref">${inDraft?btn('refPreview:'+i,ic(ref.icon,12)+`<span class="cut">${esc(ref.label)}</span>`,'',ref.label):ic(ref.icon,12)+esc(ref.label)}${rem}</span>`
}

function message(m,j){
 const id=state.current,k=id+'-'+j,s=cur();
 const refs=each(m.refs||[],(r,i)=>btn('viewRef:'+j+':'+i,ic(r.icon,12)+`<span class="cut">${esc(r.label)}</span>`,'ref',r.label));
 if(m.me)return `<article class="mine row"><div class="userBlock"><div class="utter">${refs?`<div class="refList">${refs}</div>`:''}${m.sources?'<div class="sourceNames">'+esc(m.sources)+'</div>':''}${esc(m.text)}</div><div class="stamp row">${m.time}</div></div></article>`;
 const stepList=[];
 if(m.group){
  stepList.push(`<div class="stepItem"><span class="stepDot ok"></span>${group(k+'g','<span class="traceVerb">배포 경로 탐색</span><span>파일 읽기 24건 · 검색 6건</span><span class="end mono fg3" style="font-size:11px">8.0s</span>',`<div class="extra">${each(Array.from({length:30},(_,i)=>i),i=>`<div>${i<24?'읽기':'검색'} · ${['scripts/deploy.sh','src/api/deploy.rs','tests/rollback.rs','.github/workflows/deploy.yml'][i%4]} · ${i*10+1}–${i*10+10}행</div>`)}</div>`)}</div>`);
 }
 if(m.patch!=null){
  const [pPath,,pLines]=patches[m.patch];
  const adds=pLines.filter(x=>x[0]==='+').length,dels=pLines.filter(x=>x[0]==='-').length;
  stepList.push(`<div class="stepItem"><span class="stepDot ok"></span>${group(k+'d',`<span class="traceVerb">변경 사항</span><span class="tracePath cut">${esc(pPath)}</span><span class="end mono" style="font-size:11px"><span class="good">+${adds}</span> <span class="red">-${dels}</span></span>${ib('file:'+m.patch,'Maximize2','파일 변경 보기','flatIc',11)}`,patch(m.patch,false),true,'change')}</div>`);
 }
 if(m.error){
  stepList.push(`<div class="stepItem"><span class="stepDot warn"></span>${group(k+'e',`<span class="traceVerb">${esc(m.diagnostic?.title||'실행 오류')}</span>`+(m.diagnostic?.location?`<span class="end mono fg3" style="font-size:11px">${esc(m.diagnostic.location)}</span>`:''),'<div class="extra">'+esc([diagnosticText(m),m.diagnostic?.location].filter(Boolean).join(' · ')||m.text)+'</div>',true,'failure')}</div>`);
 }
 if(m.log){
  stepList.push(`<div class="stepItem"><span class="stepDot"></span>${group(k+'l','<span class="traceVerb">참조 내역</span>',()=>`<div class="extra">${esc(m.log)}</div>`)}</div>`);
 }
 if(m.link!=null){
  const target=state.sessions[m.link],st=flowState(m.link),warn=lastFailure(target);
  stepList.push(`<div class="stepItem"><span class="stepDot ${warn?'warn':'ok'}"></span><div class="traceRow moreMsg">${btn('session:'+m.link,`<span class="mono ${warn?'gold':'accent'}" style="font-weight:600">${tag(m.link)}</span><span>${esc(target.name)} ↗</span>`,'linked',sessionTitle(m.link))}${warn?`<span class="gold">${esc(st)}</span>`:''}${st==='재시도 중'?btn('stopRetry:'+m.link,ic('CircleStop',12)+'중단','flatBtn gold end',tag(m.link)+' 재시도 중단'):''}${btn('tool:3','로그 보기 ›','flatBtn'+(st==='재시도 중'?'':' end'))}</div></div>`);
 }
 const warnReply=!!m.error||(s.parent!==null&&lastFailure(s));
 return `<article class="reply${warnReply?' isWarn':''}"><i class="turnNode"></i><div class="col">
  ${replySender(agentMark(s,m),turnSender(s,m),s.parent!==null?tag(id):'',m.time,'copyMsg:'+j)}
  ${renderReply(m,liveRuns.get(s.uid)?.progress)}
  ${s.run?.interrupted&&m.runId===s.run.id&&m.outcome==='stopped'?'<div class="traceRow gold">데몬이 종료돼 작업이 중단됐어요. 이미 실행된 명령이 있을 수 있어요.'+btn('recoverTurn:'+s.run.id,'이어서 작업할 초안 작성','softBtn end')+'</div>':''}
  ${refs?`<div class="refList">${refs}</div>`:''}
  ${sourceButtons(m)}${agentActivity(m)}${changeSummary(m)}${m.limit?handoffButtons(s,j):''}
  ${stepList.length?`<div class="steps">${stepList.join('')}</div>`:''}
 </div></article>`
}

function queueItems(queue){
 const s=cur(),live=!!s.provider,reason=live&&queueReason(s,queue[0]);
 const waiting=live&&liveBlocked(s);
 return `<div class="queue"><div class="row queueHead"><b>대기열</b><span class="mono">${queue.length}</span>${waiting?'<span class="end muted">완료 후 자동 실행</span>':btn('next',ic('Play',11)+'다음 요청 실행','flatBtn accent end','',reason?'disabled':'')}</div>
 ${reason?'<div class="gold small">'+esc(reason)+'</div>':''}
 ${each(queue,(q,j)=>`<div class="row queueRow"><span class="qNum">${j+1}</span>
 <span class="cut grow" title="${esc(q.text||q.refs?.[0]?.label||'')}">${esc(q.text||q.refs?.[0]?.label||'')}</span>
 ${q.live?each(q.refs||[],(r,k)=>r.browserImage?ib('queueImage:'+j+':'+k,'Image',r.label+' · 대기열 첨부 보기','flatIc',12):''):''}
 ${q.live?.files?.length?'<span class="small muted" title="'+esc(q.live.files.join(', '))+'">파일 '+q.live.files.length+'</span>':''}
 ${live&&q.live?ib('restoreQueued:'+j,'CornerUpLeft','초안으로 옮기기','flatIc',12):''}
 ${j?ib('up:'+j,'ArrowUp','위로 이동','flatIc',12):''}
 ${j<queue.length-1?ib('down:'+j,'ArrowDown','아래로 이동','flatIc',12):''}
 ${ib('edit:'+j,'Pencil','대기 메시지 수정','flatIc',12)+ib('delete:'+j,'Trash2','대기 메시지 삭제','flatIc',12)}</div>`)}</div>`
}
function draftCopiesButton(){
 return Object.keys(cur().draftCopies||{}).length?btn('draftList','초안 비교','link'):''
}
function refreshDraftCopies(){
 const el=$('#draftCopies');if(el)el.innerHTML=draftCopiesButton()
}
function pendingQueue(queue){
 return queue.length?btn('showQueue',ic('ListPlus',13)+'대기열 '+queue.length+'건 · 편집','queueToggle link')+queueItems(queue):''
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
// `go` null shows the gauge without an action (the Codex composer).
function contextGauge(s,go='usage',unknownTip='컨텍스트 사용량 미확인 · 실제 에이전트 연결 시 표시됩니다'){
 const info=contextUsage(s),C=40.84;
 const wrap=(cls,tip,html)=>go?`<button type="button" data-go="${go}" class="${cls}" title="${tip}" aria-label="${tip}">${html}</button>`:`<span class="${cls}" role="img" title="${tip}" aria-label="${tip}">${html}</span>`;
 if(!info){
  return wrap('ctxPill unknown',unknownTip,`<svg class="ctxRing" viewBox="0 0 18 18" aria-hidden="true"><circle class="ctxTrack" cx="9" cy="9" r="6.5"/></svg><span class="ctxLabel"><span class="ctxWord">컨텍스트 </span>미확인</span>`);
 }
 const offset=(C*(1-info.pct/100)).toFixed(2);
 const tip=`컨텍스트 사용량 ${info.pct}% (${info.usedText} / ${info.limitText})`;
 return wrap('ctxPill'+(info.warn?' warn':''),tip,`<svg class="ctxRing" viewBox="0 0 18 18" aria-hidden="true"><circle class="ctxTrack" cx="9" cy="9" r="6.5"/><circle class="ctxFill" cx="9" cy="9" r="6.5" stroke-dasharray="${C}" stroke-dashoffset="${offset}"/></svg><span class="mono">${info.pct}%</span><span class="mono ctxTok">${info.usedText}</span>`);
}

function addressedSend(action,id){
 const isWorker=state.sessions[id].parent!==null;
 const who=isWorker?tag(id)+' · '+state.sessions[id].name:'메인 세션';
 return btn(action,ic('ArrowUp',15),'sendIcon'+(isWorker?' workerSend':''),who+'에게 보내기 · Enter')
}

function composerContext({recipient,host,repo,branch,delivery,worker,workerTitle,remote}){
 const part=(icon,value)=>value?'<span class="row dockPart"'+(icon==='Server'||icon==='Monitor'?' data-dock-host':'')+' title="'+esc(value)+'">'+ic(icon,12)+'<span class="cut">'+esc(value)+'</span></span>':'';
 return '<div class="compHead dockContext'+(worker?' workerHead':'')+'">'+
  (recipient?'<span class="row recvLabel"'+(worker?' title="'+esc(workerTitle||sessionTitle(state.current)+' · 직접 지시')+'"':'')+'>'+recipient+'</span>':'')+part(remote?'Server':'Monitor',host)+
  part('Folder',repo)+part('GitBranch',branch)+'<span id="delivery">'+esc(delivery)+'</span></div>'
}
function composer(){
 if(cur().provider)return liveComposer(cur());
 const s=cur(),queue=s.queue,timing=deliveryText(s),isWorker=s.parent!==null;
 const recvText=isWorker?`${tag(state.current)} · ${esc(s.name)} (직접 지시)`:'메인 세션';
 return `<div class="composer">
  <div id="pendingQueue">${pendingQueue(queue)}</div>
  <div class="entry compDock${isWorker?' workerMode':''}">
   <div id="draftCopies">${draftCopiesButton()}</div>
   ${s.refs.length?`<div class="refList">${each(s.refs,refHtml)}</div>`:''}
   <textarea id="draft" aria-describedby="delivery" rows="2" spellcheck="false" placeholder="메시지를 입력하세요… (@ 파일 · 커밋 · 워커 참조)" aria-label="${esc(sessionTitle(state.current))}에게 메시지 입력">${esc(s.draft)}</textarea>
   <div class="row inputBar compFoot">
    ${ib('attach','Paperclip','로컬 파일 첨부','cIc',15)}
    ${ib('mention','AtSign','@ 작업 대상 참조','cIc',15)}
    ${ib('mark','PenLine','브라우저 마킹','cIc',15)}
    <span class="grow"></span>
    ${contextGauge(s)}
    <i class="sep"></i>
    ${btn('model',dot('accent')+`<span>${models[s.model]}</span>`+ic('ChevronDown',12),'cPill','에이전트 선택 · '+models[s.model])}
    ${btn('sendMode',`<span>${deliveryLabel(s.sendMode)}</span>`+ic('ChevronDown',12),'cPill','메시지 처리 방식 · '+deliveryLabel(s.sendMode))}
    ${addressedSend('send',state.current)}
   </div>
  </div>
  ${composerContext({recipient:recvText,host:hosts[s.h],branch:s.branch,delivery:timing,worker:isWorker})}
 </div>`
}

const editTitle=name=>btn('rename','<span class="cut">'+esc(name)+'</span>'+ic('Pencil',12),'editTitle',name+' · 제목 수정 (F2)');

function emptyConversation(t,project){
 const g=projectFor(t);
 if(g?.roots.length>1&&t.parent===null)return '<div class="welcome"><h2>'+esc(g.name)+'</h2><p>'+esc(g.roots.map(r=>r.name).join(' · '))+'<br>'+(agentOn(t)?'작업에 따라 레포를 선택합니다. @레포명으로 대상을 지정할 수 있습니다.':'시작 레포에서 파일을 선택하거나 에이전트 모드로 전환하세요.')+'</p></div>';
 if(t.localId&&agentOn(t))return '<div class="welcome"><h2>'+esc(agentLabel(t))+' · '+esc(t.branch)+'</h2><p>'+esc(permissionLevels[modeOf(t)].name)+' 모드로 프로젝트 폴더에서 작업합니다.</p></div>';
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
 if(cur().provider)return gitView.slot(true);
 const ids=filesForProject(),selectedId=reviewId();
 return '<section class="reviewCenter col" aria-label="변경 검토"><div class="row reviewBar">'+
  btn('mode:0',ic('ChevronLeft',13)+'대화','flatBtn accent','대화로 돌아가기')+
  '<strong class="cut mono" style="font-size:11.5px">'+esc(patches[selectedId][0])+'</strong><div class="row end">'+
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
 const s=cur();
 return `<main class="chat col" data-zone="chat">
  ${lay().mode===3?reviewCenter():''}
  ${lay().mode===5&&lay().hidden?peerStrip([],true):''}
  <div class="scroll dialogue" ${lay().mode===3?'hidden':''} id="history"><div class="historyInner" data-session="${esc(s.uid)}"></div></div>
  ${composer()}</main>`
}

function footer(){
 const s=cur(),root=localRoot(s);
 if(s.provider)return `<footer class="row">
  ${usageBar()}<span class="row cut">${ic('Monitor',12)} ${esc(remoteUI.machine())}</span>
  ${root?btn('tool:1',ic('GitBranch',12)+esc(s.worktree?s.branch:root.branch||root.name),'row cut flatBtn',remoteUI.machine()+' · Git 변경 검토'):''}
  ${teamBusy(s)?'':'<span class="small sys">'+esc(workerState(s))+'</span>'}
  ${btn('settings:3','도구 연결 안내','end footDemo','도구 안내')}
  ${btn('usage',ic('Activity',13),'sys','사용량 및 컨텍스트 상태')}
 </footer>`;
 const count=treeIds().length,running=treeIds().filter(i=>state.sessions[i].status==='실행 중').length;
 return `<footer class="row">
  ${usageBar()}
  ${btn('tool:1',`<span class="mono fg2">${esc(cur().branch)}</span>`,'cut','Git 이력')}
  <span class="row" style="gap:4px">${dot('good')}${esc(hosts[cur().h])}<span class="sys"> · 예시 24ms</span></span>
  <span class="small sys">세션 ${count} · 실행 ${running}</span>
  ${btn('settings:3',cur().localId?'로컬 프로젝트 · 도구는 예시':cur().provider?providerOf(cur()).name+' 연결 · 도구는 예시':'로컬 데모','end footDemo','데모 정보와 초기화')}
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
  (cur().provider?closedView===cur().uid:!ui.showExample)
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
function projectLanding(){
 const s=cur(),project=projectFor(s);
 const actions=s.provider?
  ((canStartChat(s,project)?btn('new',ic('Plus',14)+'새 대화','softBtn'):'')+
   btn('session:'+state.current,ic('History',14)+'이전 대화 열기','flatBtn','이전 대화 열기 · '+s.name)):
  btn('localCreate',ic('Plus',14)+'프로젝트 추가','softBtn')+btn('host',ic('Monitor',14)+'컴퓨터 관리','softBtn');
 return `<div class="desk ${lay().hidden?'noTree':''}">${rail()}${sideTree()}<div class="split treeSplit" data-split="tree"></div>
 <div class="stage col"><header class="appbar row" data-tauri-drag-region>
 ${ib('tree','PanelLeft','탐색기 열기','flatIc treeOpen',15)}<span class="cut">${esc(project?projectLabel(s):'프로젝트')}</span><span class="dragSpacer grow" data-tauri-drag-region></span>${desktop.out?desktop.recall():''}${desktop.controls()}</header>
 <div class="pair"><main class="chat col"><div id="history" class="scroll dialogue"><div class="historyInner"><div class="welcome">
 <div id="landingIntro">${landingIntro()}</div>
 <div class="row welcomeActions">${actions}</div>
 </div></div></div></main>
 <aside class="work col" data-active="home"><div class="workBody scroll">
 <div class="panelTitle row">작업</div><div class="empty">대화를 열면 작업과 변경 내역이 표시됩니다.</div>
 ${btn('inbox','승인 및 답변 · '+inboxCount(),'flatBtn')}</div></aside></div></div></div>
 <footer class="row">${usageBar()}${btn('host',ic('Monitor',12)+'이 컴퓨터','flatBtn end')}</footer>`
}
function workspace(frame){
 const peer=remoteUI.inline();if(peer)return peer;
 if(ui.botPage)return botWorkspace();
 if(projectHome())return projectLanding();
 const l=lay();
 const pair=desktop.enabled?dockLayout(frame):`<div class="pair ${l.vertical?'vertical':''} ${l.reverse?'reverse':''}">${chatPanel()}<div class="split" data-split="tools"></div>${toolsPanel()}</div>`;
 // For a single native task pane the cursor moves independently of the
 // project list. Still render the actual list when its contents change.
 const nav=rail(),tree=sideTree(frame?.tools?null:state.current),header=topbar(),strip=layoutBar(),foot=footer();
 if(frame?.tools)Object.assign(frame,{nav,tree,header,strip,foot,hidden:l.hidden});
 return `<div class="desk ${l.hidden?'noTree':''}">${nav}${tree}<div class="split treeSplit" data-split="tree"></div>
  <div class="stage col">${header}${strip}${pair}</div></div>${foot}`
}
