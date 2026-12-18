'use strict';
const dialog=$('#dialog');
function closeModal(){
 if(dialog.open)dialog.close();
 ui.modal='';ui.record='';ui.checked=[];
}
function modal(name,title,body,wide=false){
 ui.modal=name;
 dialog.className=wide?'wideModal':'';
 dialog.innerHTML=`<div class="dialogTitle row"><h2 id="dialogHeading">${title}</h2>${ib('close','X','닫기','end',19)}</div><div class="dialogContent">${body}</div>`;
 dialog.setAttribute('aria-labelledby','dialogHeading');
 for(const el of dialog.querySelectorAll('select[data-select]')){
  const name=el.closest('label')?.firstChild?.textContent.trim()||({project:'프로젝트 범위',routineBot:'실행 봇'})[el.dataset.select];
  if(name)el.setAttribute('aria-label',name)
 }
 if(!dialog.open)dialog.showModal();
}
const options=(arr,v)=>each(arr,(t,i)=>`<option value="${i}" ${i===v?'selected':''}>${esc(t)}</option>`);
const select=(key,arr,v)=>`<select aria-label="${key}" data-select="${key}">${options(arr,v)}</select>`;
const field=(title,control)=>`<label class="setting row">${title}<span class="end row">${control}</span></label>`;
const menuItem=(a,ico,t,sub='',on=false)=>btn(a,ic(ico,18,'accent')+`<div class="grow">${esc(t)}${sub?`<small>${esc(sub)}</small>`:''}</div>`+(on?ic('Check',16,'accent'):''),'menuItem'+selected(on));
const refTypes=['전체','세션','파일','폴더','커밋','워커','터미널','DB','서버','메모리'];
function references(){
 const arr=[],fileIds=filesForProject();
 const put=(type,label,icon,sub,id)=>arr.push({type,label,icon,sub,id});
 state.sessions.forEach((s,i)=>put('세션',s.name,'MessageSquare',projects[s.p]+' · '+hosts[s.h],i));
 fileIds.forEach(i=>put('파일',patches[i][0],'FileCode2',cur().branch,i));
 [...new Set(fileIds.map(i=>patches[i][0].split('/')[0]))].forEach(v=>put('폴더',v+'/','Folder',cur().branch,v));
 repos[cur().p].forEach((repo,j)=>repoCommits[j+(cur().p?3:0)].forEach(i=>put('커밋',commits[i][3]+' '+commits[i][0],'GitCommitHorizontal',repo,i)));
 children().forEach(i=>put('워커',sessionTitle(i),'Bot',state.sessions[i].status,i));
 put('터미널',cur().p?'검색 테스트':'롤백 테스트','Terminal','로컬 · cargo test','local');
 if(ui.server)put('터미널',ui.server+' · logs','Terminal','SSH',ui.server);
 for(const k of ['DB','서버'])resources()[k].forEach(id=>put(k,id,k==='DB'?'Database':'Server',profileOf(k,id).env,id));
 const memories=cur().p?['대화 원문은 필요할 때만 조회']:state.memories;
 memories.forEach((m,i)=>put('메모리',m,'BookOpen',projects[cur().p],i));
 return arr.map(r=>({...r,host:cur().h,project:cur().p}))
}
function showMention(q='',type=0){
 ui.popup='mention';ui.hover=0;ui.query=q;ui.type=type;
 const list=references().filter(x=>(!type||x.type===refTypes[type])&&[x.label,x.sub,x.type].join(' ').toLowerCase().includes(q.toLowerCase()));
 ui.results=list;
 const pop=$('#pop');
 pop.innerHTML=`<div class="row wrap categories">${each(refTypes,(v,i)=>btn('type:'+i,v,selected(i===type)))}</div>
 <div class="scroll choices">${each(list,(r,i)=>menuItem('choose:'+i,r.icon,r.label,r.type+' · '+r.sub,i===0))||'<p>일치하는 대상이 없습니다.</p>'}</div>`;
 const rect=$('.entry').getBoundingClientRect();
 pop.style.cssText=`display:block;left:${rect.x}px;bottom:${innerHeight-rect.top+5}px;width:${Math.min(Math.max(rect.width,400),innerWidth-rect.x-8)}px;max-height:${rect.top-14}px`;
}
function closePop(){ui.popup='';$('#pop').style.display='none'}
function findMentions(){
 const box=$('#draft'),before=box.value.slice(0,box.selectionStart);
 const match=before.match(/(?:^|\s)@([^\s@]*)$/u);
 if(!match)return closePop();
 ui.at=before.lastIndexOf('@');ui.atEnd=box.selectionStart;
 showMention(match[1]);
}
function search(reset=true){
 if(reset){ui.filter='';ui.project=-1;ui.session=-1;ui.checked=[]}
 const all=state.sessions.map((s,i)=>[s,i]).filter(([s])=>ui.project<0||s.p===ui.project);
 modal('search','통합 검색',`<div class="searchField row">${ic('Search',19)}<input id="query" placeholder="프로젝트, 세션, 이전 메시지 검색" value="${esc(ui.filter)}" autocomplete="off">${shortKey('search')}</div>
 <div class="row wrap filters">
 ${select('project',['모든 프로젝트',...projects],ui.project+1)}
 <select aria-label="세션 범위" data-select="session"><option value="-1">모든 세션</option>${each(all,([s,i])=>`<option value="${i}" ${ui.session===i?'selected':''}>${esc(s.name)}</option>`)}</select>
 ${btn('search','전체 보기','link end')}</div>
 <div id="hits"></div><div id="searchActions"></div>`,true);
 updateHits();$('#query').focus();$('#query').setSelectionRange(ui.filter.length,ui.filter.length);
}
function updateHits(){
 const q=ui.filter.trim().toLowerCase(),rows=[];
 const has=t=>t.toLowerCase().includes(q);
 state.sessions.forEach((s,i)=>{
 if((ui.project>=0&&s.p!==ui.project)||(ui.session>=0&&i!==ui.session))return;
 const sub=projects[s.p]+' · '+hosts[s.h]+' · '+s.name;
 if(has(sub))rows.push(menuItem('session:'+i,'MessageSquare',s.name,projects[s.p]+' · '+hosts[s.h]));
 s.messages.forEach((m,j)=>{
 if((q||ui.session>=0)&&has(m.text)){
 const id=i+'-'+j;
 rows.push(`<div class="row hit"><input type="checkbox" data-hit="${id}" aria-label="메시지 선택" ${ui.checked.includes(id)?'checked':''}>${menuItem('jump:'+i+':'+j,m.me?'User':'Bot',m.text,sub+' · '+m.time)}</div>`)
 }
 })
 });
 if(q&&ui.session<0&&ui.project<0){
  threads.forEach((t,i)=>{
   const sub=botName(t.bot)+' · '+t.name+(t.routine!=null?' · '+t.date+' #'+(i+1):'');
   if(has(sub))rows.push(menuItem('thread:'+i,'Bot',sub,'봇 대화'));
   t.messages.forEach((m,j)=>{if(has(m.text))rows.push(menuItem('botHit:'+i+':'+j,m.me?'User':'Bot',m.text,sub))})
  })
 }
 if(q&&ui.session<0&&[cur().p,-1].includes(ui.project)){
 references().filter(r=>!['세션','워커'].includes(r.type)&&has(r.label)).forEach(r=>rows.push(menuItem('found:'+r.type+':'+r.id,r.icon,r.label,r.type+' · '+r.sub+' · 참조 추가')))
 }
 $('#hits').innerHTML=rows.join('')||'<div class="empty">검색 결과가 없습니다.</div>';
 ui.hit=0;highlightHits();searchActions();
}
function highlightHits(){
 const ar=$$('#hits button');
 ar.forEach((b,i)=>b.classList.toggle('selected',i===ui.hit));ar[ui.hit]?.scrollIntoView({block:'nearest'})
}
function searchActions(){
 $('#searchActions').innerHTML=ui.checked.length?btn('quotes',ic('Paperclip')+ui.checked.length+'건을 '+esc(sessionTitle(state.current))+' 대화에 첨부','primary act'):'';
}
function layoutModal(){
 const l=lay();
 modal('layouts','전체 배치 · 레이아웃 관리',`<div class="row wrap">${each(modes,(v,i)=>btn('mode:'+i,ic(layoutIcons[i])+v,'softBtn'+selected(l.mode===i)))}</div>
 ${pane('짧은 대화 배치','<div class="row wrap">'+each(['하단 고정','중앙 균형','상단 밀집','상단 시작'],(name,id)=>btn('space:'+id,name,'softBtn'+selected((l.space??3)===id),name,'aria-pressed="'+((l.space??3)===id)+'"'))+'</div><p class="small">직접 조절한 패널 너비는 그대로 유지됩니다.</p>')}
 ${pane('패널 배치',`<div class="row wrap">${btn('swap',ic('ArrowLeftRight')+'위치 교환','softBtn')+btn('orient',ic(l.vertical?'Columns2':'Rows2')+(l.vertical?'좌우 분할':'상하 분할'),'softBtn')+btn('tree',ic('PanelLeft')+(l.hidden?'트리 열기':'트리 접기'),'softBtn')}</div><p class="small">패널 상단을 다른 패널의 가장자리로 드래그하거나 경계선을 끌어 크기를 조절해요. 도구 탭도 순서를 바꿀 수 있어요.</p>`)}
 ${pane('이 브라우저에 저장',`<form id="saveLayout" class="row"><input required maxlength="36" placeholder="레이아웃 이름" aria-label="레이아웃 이름"><button class="primary act">저장</button></form>`+each(state.saved,(x,i)=>`<div class="row setting">${btn('loadLayout:'+i,esc(x.name),'grow')}${ib('updateLayout:'+i,'Save','저장본 업데이트')+ib('forgetLayout:'+i,'Trash2','저장본 삭제')}</div>`))}
 ${ui.layoutUndo?.[cur().p]?btn('undoLayout','초기화 전 배치 복원','softBtn'):''}
 ${btn('resetLayout','기본 배치로 돌아가기','link') }`)
}

function settings(tab=ui.settings){
 ui.settings=tab;const t=state.theme;
 const input=(key,a,b)=>`<input type="range" min="${a}" max="${b}" data-theme="${key}" value="${t[key]}"><output>${t[key]}</output>`;
 const toggle=key=>`<input type="checkbox" data-theme="${key}" ${t[key]?'checked':''}>`;
 const body=[
 ()=>` ${field('패널 외관',each(['Seamless','Tiled'],(n,i)=>btn('appearance:'+i,n,'softBtn'+selected(state.appearance===n),n,'aria-pressed="'+(state.appearance===n)+'"')))}
 <div class="themeGrid">${each([...accents.map((_,i)=>i+slateId),...themes.slice(0,slateId).map((_,i)=>i)],i=>{
 const [name,_,colors]=themes[i];
 const c=colors.split(' ');
 return btn('color:'+i,`<i style="background:linear-gradient(120deg,#${c[1]} 55%,#${c[6]} 55%)"></i>${name}${t.id===i?ic('Check',14,'end'):''}`,'softBtn'+selected(t.id===i))
 })}</div>
 ${field('강조색',`<input type="color" value="${t.accent||'#'+themes[t.id][2].split(' ')[6]}" data-theme="accent">`+btn('autoColor','초기화','link'))}
 <small id="accentHelp" role="status">${t.accent&&t.accent!==readableAccent(t.accent,themes[t.id][2].split(' ')[1],'')?'대비가 낮아 기본 강조색을 적용했어요.':''}</small>
 ${field('글꼴',select('font',['기본','맑은 고딕','돋움','Consolas'],['기본','맑은 고딕','돋움','Consolas'].indexOf(t.font)))}
 ${field('대화 글자 크기',input('size',12,19))}
 ${field('화면 밀도',select('density',['좁게','보통','여유롭게'],['좁게','보통','여유롭게'].indexOf(t.density)))}
 ${field('패널 모서리',input('radius',0,18))}
 ${field('패널 불투명도 (%)',input('opacity',70,100))}
 ${field('블러',toggle('blur'))}
 ${field('배경 효과',toggle('bg'))}
 ${t.id===auroraId?field('사이드바 풍경',toggle('scenery')):''}
 <div class="row wrap">${btn('extract',ic('Image')+'이미지에서 색상 추출','softBtn')+btn('export',ic('Download')+'JSON 저장','softBtn')+btn('import',ic('Upload')+'가져오기','softBtn')}</div>
 ${pane('사용자 테마',`<form class="row" id="saveTheme"><input placeholder="테마 이름" required maxlength="30"><button class="act primary">저장</button></form>`+each(state.custom,(x,i)=>`<div class="row setting">${btn('custom:'+i,esc(x.name),'grow')+ib('delTheme:'+i,'Trash2','테마 삭제')}</div>`))}
 ${btn('resetTheme','테마 기본값 복원','link') }`,
 ()=>`<p class="small">Ctrl + Enter는 SQL 실행 전용이에요. 단축키를 선택하고 새 조합을 누르세요. Esc로 취소하고 Delete로 해제해요.</p>
 ${each(Object.keys(keyNames),k=>field(keyNames[k],btn('record:'+k,ui.record===k?'키 입력 대기':esc(displayKey(state.keys[k])),'softBtn'+selected(ui.record===k))+ib('keyReset:'+k,'RotateCcw','기본값 복원')))}`,
 ()=>`${btn('links:all',ic('Cable')+'연결 관리','softBtn wide')}<p class="small">모의 연결별 작업 권한 · Auto 자동 실행 / Ask 승인 요청 / Deny 차단</p>${each(Object.entries(state.perms),([kind,profiles])=>each(Object.entries(profiles),([id,values])=>pane(kind+' · '+esc(id),each(values,(v,i)=>field(actions[kind][i],select('perm:'+kind+':'+id+':'+i,['Auto','Ask','Deny'],['Auto','Ask','Deny'].indexOf(v))))))) }${btn('resetPerm','환경 기본값 복원','link')}`,
 ()=>`<h2>Skiff · 로컬 UI 프로토타입</h2><p>대화, 로그, 호스트, 승인 결과는 모두 예시입니다. 실제 서비스나 CLI에 연결하지 않아요.</p><p>대화와 첨부, 설정은 이 브라우저에 저장됩니다. 민감한 정보는 입력하지 마세요.</p>${btn('reset',ic('RotateCcw')+'데모 초기화','softBtn red')}`
 ];
 body.push(agentSettings);
 modal('settings','설정',`<div class="row wrap categories">${each(['테마','단축키','연결 권한','데모','에이전트'],(v,i)=>btn('settings:'+i,v,selected(tab===i)))}</div>${body[tab]()}`,true)
}
function reviewType(r){
 if(r.sid===0&&r.target==='prod-api'&&r.title==='운영 API 로그 조회')return 'scope';
 if(r.sid===5&&!r.kind&&r.title==='결제 수정 최종 병합')return 'merge';
 return ''
}
function approvalRow(r,i){
 const kind=reviewType(r),scope=kind==='scope',merge=kind==='merge',waiting=r.status==='대기';
 const t=state.sessions[r.sid],source=scope?2:merge?0:t.messages.findLastIndex(m=>m.me);
 const context=scope||merge?'<p class="instruction">'+esc(t.messages[source]?.text||'원래 지시 없음')+'</p>':'';
 const controls=scope?btn('revise:'+i,'개발 서버로 다시 요청','primary act'):
 merge&&!r.evidence?btn('revise:'+i,'변경 내역과 테스트 요청','primary act'):
 btn('allow:'+i,ic('Check')+(merge?'main 병합 승인':'승인'),'primary act',r.title+(merge?' main 병합':'')+' 승인 · '+r.desc);
 const queued=scope&&t.queue.some(m=>m.requestId===r.uid);
 const delivered=scope&&t.messages.some(m=>m.me&&m.requestId===r.uid);
 const scopeNote=waiting?'개발 서버 전용 지시와 달라 운영 조회를 보류했어요.':
   queued?'운영 조회 반려 · 개발 서버 확인 지시 대기 중':
   delivered?'운영 조회 반려 · 대체 지시 전달됨':'운영 조회 '+r.status;
 const proof=merge?(r.evidence?`<details open><summary>예제 검증 · 테스트 2건 통과 · 변경 파일 1개</summary>
 <p class="small">중복 요청 · 결제 취소 후 재요청</p>
 <div class="patch"><div class="codeHeader">src/payment.ts</div><div class="codeLine remove"><span>42</span><code>- await charge(order)</code></div><div class="codeLine add"><span>42</span><code>+ await charge(order, order.id)</code></div></div></details>`:'<p class="gold">변경 내역 미첨부 · 테스트 미확인</p>'):'';
 return `<div class="box approval" data-review="${i}"><div class="row" tabindex="-1" role="heading" aria-level="3"><b>${esc(r.title)}</b><span class="end">${flag(r.status)}</span></div>
 <p>${esc(r.desc)}</p><small>${esc(hosts[t.h])} · ${esc(t.branch)}</small>
 ${r.kind?'<p class="gold">'+esc(r.kind+' · '+r.target+' · '+(profileOf(r.kind,r.target)?.env||'환경 미확인'))+'</p>':''}
 ${r.sql?'<div class="logs">'+esc(r.sql)+'</div><small>'+esc(r.report||'')+'</small>':''}
 ${context}
 ${scope?'<p class="gold">'+esc(scopeNote)+'</p>':''}
 ${queued?btn('requestQueue:'+i,'개발 서버 지시 대기열 보기','link'):''}
 ${merge&&waiting?'<p class="gold">원래 지시는 원인 조사입니다. 승인하면 harbor.api의 fix/payment 변경을 main에 병합합니다.</p>':''}
 ${proof}
 ${btn(source<0?'session:'+r.sid:'jump:'+r.sid+':'+source,ic('MessageSquare',14)+esc(sessionTitle(r.sid))+' · 원문 보기','link')}
 ${waiting?'<div class="row wrap reviewActions">'+controls+btn('deny:'+i,ic('X')+'거절','softBtn',r.title+' 거절 · '+r.desc)+'</div>':''}</div>`
}
function inbox(index,acted=false){
 const ids=state.approvals.map((_,i)=>i);
 const result=acted?state.approvals[index]:null;
 const focus=result&&result.status!=='대기'?null:index;
 const rank=i=>i===focus?0:state.approvals[i].status==='대기'?1:2;
 ids.sort((a,b)=>rank(a)-rank(b));
 const queued=result&&reviewType(result)==='scope'&&state.sessions[result.sid].queue.some(m=>m.requestId===result.uid);
 const notice=result?'<p class="approvalResult" role="status">'+esc(result.title)+' · '+
  (queued?'반려 · 개발 서버 확인 지시 대기 중':result.status==='대기'&&result.evidence?'검증 근거 추가됨':esc(result.status))+
  (queued?btn('requestQueue:'+index,'대기열 보기','link'):'')+'</p>':'';
 modal('inbox','승인함 · '+pending()+'건 대기',notice+'<p class="small">검토용 예시입니다. 실제 서버나 저장소에는 반영되지 않아요.</p>'+each(ids,i=>approvalRow(state.approvals[i],i)));
 $('.dialogContent').scrollTop=0;
 if(acted){
  const next=$('.approval [role=heading]');
  if(next){$('.approvalResult').id='decisionResult';next.setAttribute('aria-describedby','decisionResult');next.focus({preventScroll:true})}
 }
}
function renameDialog(){
 const t=ui.botPage?currentThread():cur();
 modal('rename','대화 제목 수정',`<form id="renameChat"><input aria-label="대화 제목" value="${esc(t.name)}" maxlength="64" required>
 <div class="row end">${btn('close','취소','softBtn')}<button class="primary act">저장</button></div></form>`);
 $('#renameChat input').select()
}
function workerForm(host=cur().h){
 modal('worker','워커 추가',`<form id="sessionForm" data-host="${host}"><label>워커 이름<input id="sessionName" placeholder="예) 배포 검증" maxlength="60" required></label><label>첫 지시 (선택)<textarea id="firstTask" rows="3" placeholder="생성 후 바로 전달할 내용"></textarea></label>
 ${field('실행 호스트',hosts[host])}${field('에이전트',select('newModel',models,2))}
 ${field('워크트리',select('worktree',['분리','상위 대화와 공유'],0))}
 <button class="primary act wide">워커 생성</button></form>`);
 $('#sessionName').focus()
}
