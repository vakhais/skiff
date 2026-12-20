'use strict';
// Project sessions and global bot conversations have separate identities and drafts.
state.botProfiles ??= bots.map(([name,,,icon],i)=>({
 name,icon:i?icon:'Infinity',model:[0,1,2,2][i],host:0,projects:i?[0,1]:[0],
 prompt:['배포 현황과 팀 요청을 모으고 확인이 필요한 작업을 알려줘.','열린 PR의 변경 사항과 테스트 결과를 검토해줘.','화면별 변경 내역을 비교해줘.','프로젝트 의존성을 점검해줘.'][i],
 memory:'',mcp:'',skills:''
}));
const profiles=state.botProfiles;
const botName=b=>profiles[b]?.name??'독립 실행';
const botIcon=b=>`<span class="botI b${b%4}">${ic(profiles[b]?.icon||'Workflow',18)}</span>`;
const dayStamp=()=>new Date().toLocaleDateString('sv-SE');
const makeThread=(bot,name,extra={})=>({bot,name,messages:[],draft:'',...extra});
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
const threads=state.botThreads??=seedThreads();
const currentThread=()=>threads[ui.thread];
const homeId=b=>threads.findIndex(t=>t.bot===b&&t.home);
const threadIds=test=>threads.map((t,i)=>test(t)?i:-1).filter(i=>i>=0).reverse();
Object.assign(ui,{thread:0,botPanel:0,botFilter:'',botDetails:false,botDrawer:false});
function openThread(id,details=false){
 remoteUI.leave();
 const t=threads[id];
 ui.botPage=true;ui.bot=t.bot;ui.thread=id;ui.botDrawer=false;ui.botDetails=details;ui.botFilter='';
 ui.botPanel=t.routine!=null?1:0;
 update()
}
function botList(){
 return each(profiles,(p,i)=>{
  if(!p.name.toLowerCase().includes(ui.botFilter.toLowerCase()))return '';
  const last=threads[homeId(i)].messages.at(-1);
  return btn('bot:'+i,botIcon(i)+`<span class="grow"><span class="row"><b class="cut">${esc(p.name)}</b><time class="end">${last?.time||''}</time></span><small class="cut">${esc(last?.text||p.prompt||'새 봇')}</small></span>`,'treeItem botRow'+selected(i===ui.bot),p.name)
 })||'<p class="small">일치하는 봇이 없어요.</p>'
}
function botSide(){
 const b=ui.bot,drag=desktop.enabled?'data-tauri-drag-region':'';
 const item=i=>btn('thread:'+i,ic(threads[i].home?'Pin':'MessageSquare',13)+`<span class="cut">${esc(threads[i].name)}</span>`+(threads[i].draft?ic('Pencil',12,'end dim'):''),'treeItem'+selected(i===ui.thread));
 const chats=b<0?'':pane('대화',item(homeId(b))+each(threadIds(t=>t.bot===b&&!t.home&&t.routine==null),item),ib('botChat','SquarePen','새 대화','flatIc',13));
 return `<aside class="tree col ${ui.botDrawer?'shown':''}" aria-label="봇 탐색기">
 <div class="panelTitle sideHead row" ${drag}><span class="wordmark">봇</span>${ib('botAdd','Plus','봇 추가','flatIc end',13)+ib('botList','X','목록 닫기','flatIc treeOpen',13)}</div>
 <div class="scroll sideBody">
 <label class="row botFind">${ic('Search',13)}<input id="botFind" aria-label="봇 검색" placeholder="봇 검색" value="${esc(ui.botFilter)}"></label>
 <div id="botList">${botList()}</div><div data-computers="bots">${remoteUI.tree(true)}</div>${chats}
 ${pane('루틴 실행 기록',runList(t=>t.bot===b),ib('allRuns','History','전체 실행 기록','flatIc',13))}
 </div></aside>`
}
function runList(test){
 const ids=threadIds(t=>t.routine!=null&&test(t));
 return each(ids,i=>{
  const t=threads[i];
  return btn('thread:'+i,ic('CircleCheck',15,'good')+`<span class="grow cut">${esc(t.name)}<small>${t.date} · ${t.time} · #${i+1}</small></span>`,'treeItem'+selected(ui.botPage&&i===ui.thread))
 })||'<p class="small">아직 실행 기록이 없어요.</p>'
}
function routineRows(filter){
 return each(state.routines,(r,i)=>filter(r)?`<div class="setting row routineRow">
 ${btn('routineEdit:'+i,'<b>'+esc(r.name)+'</b><small>'+esc(r.time)+' · '+esc(botName(r.bot))+' · '+(r.enabled?'활성':'중지')+'</small>','grow',r.name+' · 루틴 수정')}
 ${ib('runs:'+i,'History','실행 기록 · '+r.name)+ib('toggleRoutine:'+i,r.enabled?'Pause':'Play',(r.enabled?'예약 중지':'예약 재개')+' · '+r.name)+btn('runRoutine:'+i,'실행','miniBtn','실행 · '+r.name)}</div>`:'')||'<p class="small">등록된 루틴이 없어요.</p>'
}
function showRoutines(){
 modal('routines','전체 루틴','<p class="small">모의 실행 전용입니다. 설정한 시각에 자동으로 실행되지 않습니다.</p>'+pane('예약 목록',routineRows(()=>true),btn('routineForm',ic('Plus',13)+'루틴 추가','softBtn'))+
 pane('실행 기록',runList(()=>true)+each(state.history,x=>`<p class="small">${esc(x)}</p>`)),true)
}
function routineForm(id){
 const r=state.routines[id];
 ui.routineGlobal=ui.modal==='routines';
 const bot=r?r.bot+1:ui.routineGlobal?0:ui.bot+1;
 modal('routine',r?'루틴 수정':'루틴 추가',`<form id="routine" data-row="${r?id:-1}" novalidate>
 <label>루틴 이름<input name="routineName" value="${esc(r?.name||'')}" placeholder="예: 오전 업무 확인" required></label>
 <div class="routineFields"><div class="timeField"><label for="routineTime">실행 시각 · 24시간</label>
 <div><input id="routineTime" name="time" inputmode="numeric" maxlength="5" placeholder="09:00" autocomplete="off" value="${esc(r?.time||'09:00')}" required>
 <button type="button" data-clock aria-label="시와 분 선택" aria-expanded="false" class="flatIc" title="시와 분 선택">${ic('Clock3',15)}</button></div></div>
 <label>실행 방식${select('routineBot',['독립 실행',...profiles.map(p=>p.name)],bot)}</label></div>
 <p id="routineError" class="red" role="alert" hidden></p>
 <p class="small">모의 루틴으로 저장됩니다. 직접 실행하면 결과를 확인할 수 있어요.</p>
 <div class="routineActions row">${btn(ui.routineGlobal?'routines':'close','취소','softBtn end')}<button class="primary act">저장</button></div></form>`);
 const form=$('#routine'),time=form.elements.time;
 form.oninput=e=>{
  e.target.removeAttribute('aria-invalid');e.target.removeAttribute('aria-describedby');
  $('#routineError').hidden=true
 };
 time.onblur=()=>{const formatted=skiffMenus.timeText(time.value);if(formatted)time.value=formatted};
 time.onfocus=()=>time.select();
 form.elements.routineName.focus()
}
function storeRoutine(form){
 const name=form.elements.routineName.value.trim(),time=skiffMenus.timeText(form.elements.time.value);
 if(!name||!time){
  const field=name?form.elements.time:form.elements.routineName,error=$('#routineError');
  error.textContent=name?'00:00부터 23:59 사이의 시각을 입력하세요.':'루틴 이름을 입력하세요.';
  error.hidden=false;field.setAttribute('aria-invalid','true');field.setAttribute('aria-describedby','routineError');field.focus();return
 }
 const bot=Number(form.querySelector('[data-select="routineBot"]').value)-1;
 const r=state.routines[Number(form.dataset.row)];
 if(r)Object.assign(r,{name,time,bot});
 else state.routines.push({name,time,bot,enabled:true});
 update();
 if(ui.routineGlobal||bot!==ui.bot)showRoutines()
}
function botChatPanel(){
 const t=currentThread(),b=t.bot,p=profiles[b],name=botName(b),run=t.routine!=null;
 const msg=(m)=>m.me?`<article class="row mine"><div class="userBlock"><div class="utter">${esc(m.text)}</div><time class="row stamp">${m.time}</time></div></article>`:
 `<article class="reply"><i class="turnNode"></i><div><div class="row sender"><b>${esc(name)}</b><time>${m.time}</time></div>${renderReply(m)}</div></article>`;
 return `<main class="chat col">
 <div id="history" class="scroll dialogue"><div class="historyInner">
 ${run?`<div class="runHead row wrap">${ic('CircleCheck',15,'good')}<b>모의 실행 완료</b><time>${t.date}　${t.time}</time>${btn('runs:'+t.routine,'이전 실행 보기','end link')}</div>`:''}
 ${each(t.messages,msg)||(t.home?`<div class="empty">${ic('MessagesSquare',28)}<h2>${esc(t.name)}</h2>${esc(name)}에게 첫 메시지를 보내세요.</div>`:emptyConversation(t,name))}
 </div></div>
 <div class="composer"><div class="entry compDock">
 <div class="compHead">${dot('accent')}<span class="recvLabel cut">${esc(name)} · ${run?'루틴 실행 결과':'봇 대화'}</span>${p?`<span class="fg4 envSep">·</span><span class="envLabel cut">${esc(hosts[p.host])}</span>`:''}<span class="end fg3">모의 응답</span></div>
 <textarea id="botDraft" rows="2" aria-label="${esc(name)}에게 메시지 입력" placeholder="${run?'이 실행 결과에 대해 질문하기':esc(name)+'에게 메시지 입력…'}">${esc(t.draft)}</textarea>
 <div class="row inputBar compFoot">${ic(run?'Workflow':'MessageSquare',14,'dim')}<span class="small cut grow">${run?'실행 #'+(ui.thread+1):esc(t.name)}</span>
 ${p?btn('botEdit',dot('accent')+`<span>${models[p.model]}</span>`+ic('ChevronDown',12),'cPill','봇 프로필 설정'):''}${btn('botSend',ic('ArrowUp',15),'sendIcon',name+'에게 보내기 · Enter')}</div></div></div></main>`
}
function botInspector(){
 const b=ui.bot,p=profiles[b],t=currentThread();
 const routines=pane('등록된 루틴',routineRows(r=>r.bot===b),ib('routineForm','Plus','루틴 추가','flatIc',13));
 const recent=pane('최근 실행',runList(r=>r.bot===b));
 const settings=p?pane('봇 프로필',field('에이전트',models[p.model])+field('실행 호스트',hosts[p.host])+field('MCP',esc(p.mcp||'미지정'))+field('스킬',esc(p.skills||'미지정'))+btn('botEdit',ic('Settings',14)+'프로필 편집','softBtn wide'))+pane('기본 지침',esc(p.prompt||'없음'))+pane('전용 메모리',esc(p.memory||'없음')):'';
 const tasks=p?pane('최근 작업',each(threadIds(r=>r.bot===b&&r.routine!=null).slice(0,3),i=>btn('thread:'+i,`<span class="grow"><span class="row">${ic('CircleCheck',14,'good')}<b class="cut">${esc(threads[i].name)}</b><time class="end">${threads[i].time}</time></span><small>${esc(threads[i].messages[0].text)}</small></span>`,'botTask wide'))||'<p class="small">아직 완료된 작업이 없어요.</p>')+
 pane('연결된 예시 프로젝트',each(p.projects,i=>btn('botProject:'+i,ic('Folder',14,'accent')+projects[i]+ic('ArrowUpRight',13,'end dim'),'treeItem'))||'<p class="small">연결된 프로젝트가 없어요.</p>')+
 pane('모의 실행 환경',field('호스트',hosts[p.host])+field('에이전트',models[p.model])):'';
 const body=ui.botPanel===0?tasks:ui.botPanel===1?routines+(t.routine!=null?pane('같은 루틴의 실행 기록',runList(r=>r.routine===t.routine)):recent):settings;
 return `<aside class="col botInfo ${ui.botDetails?'shown':''}">
 <div class="row panelTitle">${p?each(['작업','루틴','설정'],(n,i)=>btn('botPanel:'+i,n,'botTab'+selected(ui.botPanel===i))):'<h2>독립 루틴</h2>'}${ib('botDetails','X','상세 닫기','flatIc infoOpen end',13)}</div>
 <div class="scroll pad">${body}</div></aside>`
}
function botWorkspace(){
 const p=profiles[ui.bot];
 return `<div class="desk botDesk">${rail()+botSide()}<div class="stage col">${topbar()}<div class="pair botPair">${botChatPanel()+botInspector()}</div></div></div>
 <footer class="row">${btn('projects',ic('ArrowLeft',13)+esc(workspaceLabel(cur()))+' 작업 공간','cut')}
 <span class="row cut">${p?'예시 호스트 · '+esc(hosts[p.host]):'독립 루틴'}</span>
 ${btn('settings:3','모의 실행','end footDemo')}</footer>`
}
const avatarChoices=['Bot','Infinity','GitPullRequest','ScanEye','ShieldCheck','Inbox','Terminal','BookOpen'];
function botForm(create){
 const p=create?{name:'',model:0,host:0,projects:[],prompt:'',memory:'',mcp:'',skills:''}:profiles[ui.bot];
 modal(create?'botAdd':'botEdit',create?'봇 추가':'봇 프로필 편집',`<form id="botProfile">
 <label>이름<input required name="name" maxlength="40" value="${esc(p.name)}" placeholder="봇 이름"></label>
 <div class="row wrap">아이콘　${each(avatarChoices,icon=>`<label class="avatarChoice"><input type="radio" name="icon" value="${icon}" aria-label="${icon}" ${icon===(p.icon||'Bot')?'checked':''}>${ic(icon,18)}</label>`)}</div>
 ${field('에이전트',select('botModel',models,p.model))+field('실행 호스트',select('botHost',hosts,p.host))}
 <div class="row wrap">연결된 프로젝트　${each(projects,(name,i)=>`<label class="row"><input type="checkbox" name="project" value="${i}" ${p.projects.includes(i)?'checked':''}>${name}</label>`)}</div>
 ${each([['prompt','기본 지침'],['memory','전용 메모리']],([key,label])=>`<label>${label}<textarea name="${key}" rows="2">${esc(p[key])}</textarea></label>`)}
 ${each([['mcp','MCP'],['skills','스킬']],([key,label])=>`<label>${label}<input name="${key}" value="${esc(p[key])}" placeholder="이름을 쉼표로 구분"></label>`)}
 <small>${desktop.enabled?'로컬 대화는 모의 실행입니다. 컴퓨터 공유 범위에 포함한 봇의 이름과 기본 지침은 공유 대화에도 적용됩니다.':'데모 설정은 이 브라우저에만 저장됩니다.'} 비밀번호나 키는 입력하지 마세요.</small><button class="primary act">저장</button></form>`);
 $('#botProfile input').focus()
}
function storeBot(form,v){
 const f=new FormData(form),name=f.get('name').trim(),create=ui.modal==='botAdd';
 if(!name)return;
 const p={...Object.fromEntries(f),name,model:v('botModel'),host:v('botHost'),projects:f.getAll('project').map(Number)};
 if(create){
  const b=profiles.push(p)-1;
  openThread(threads.push(makeThread(b,'기본 대화',{home:true}))-1)
 }else{Object.assign(profiles[ui.bot],p);update()}
}
function sendBot(){
 const t=currentThread(),text=t.draft.trim();
 if(!text)return;
 nameOnFirstSend(t,text);
 t.messages.push({text,time:now(),me:true});t.draft='';
 const reply=t.routine!=null?'실행 #'+(ui.thread+1)+'의 기록을 확인했어요.\n'+t.messages[0].text:
 /루틴|예약/.test(text)?state.routines.filter(r=>r.bot===t.bot).map(r=>r.time+' · '+r.name+' · '+(r.enabled?'활성':'중지')).join('\n')||'등록된 루틴이 없어요.':
 '「'+t.name+'」에 요청을 남겼어요. 데모에서는 실제 작업을 실행하지 않아요.';
 t.messages.push({text:reply,time:now()});update(true);$('#botDraft').focus()
}
function botAction(a,i){
 switch(a){
 case 'bots':return openThread(homeId(ui.bot<0?0:ui.bot));
 case 'bot':return openThread(homeId(i));
 case 'thread':return openThread(i);
 case 'botList':ui.botDrawer=!ui.botDrawer;ui.botDetails=false;break;
 case 'botDetails':ui.botDetails=!ui.botDetails;ui.botDrawer=false;break;
 case 'botPanel':ui.botPanel=i;break;
 case 'botProject':ui.botPage=false;ui.drawer=false;return !cur().provider&&i===cur().p?update():chooseProject(i);
 case 'botAdd':case 'botEdit':return botForm(a==='botAdd');
 case 'botChat':{
  const blank=threads.findIndex(t=>t.bot===ui.bot&&unusedChat(t));
  openThread(blank>=0?blank:threads.push(makeThread(ui.bot,blankTitle,{awaitingTitle:true}))-1);
  return $('#botDraft').focus()
 }
 case 'botSend':return sendBot();
 case 'routines':return showRoutines();
 case 'runs':case 'allRuns':return modal('runs',a==='runs'?esc(state.routines[i].name)+' · 실행 기록':'전체 실행 기록',runList(t=>a==='allRuns'||t.routine===i));
 case 'toggleRoutine':
  state.routines[i].enabled=!state.routines[i].enabled;save();
  if(ui.modal==='routines'){render();return showRoutines()}break;
 case 'runRoutine':return openThread(threads.push(runRecord(i))-1);
 case 'routineForm':return routineForm();
 case 'routineEdit':return routineForm(i);
 }
 update()
}
