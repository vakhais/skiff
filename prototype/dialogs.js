'use strict';
const dialog=$('#dialog');
function closeModal(){
 skiffMenus.close();
 if(dialog.open)dialog.close();
 if(ui.modal==='peerAdd'||ui.modal==='peerInvite'||ui.modal==='confirmChoice')dialog.replaceChildren();
 ui.modal='';ui.record='';ui.checked=[];delete ui.searchIndex;
}
function modal(name,title,body,wide=false){
 skiffMenus.close();
 const notice=$('#notice');
 if(!notice.querySelector('button'))notice.classList.remove('visible');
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
// Keep confirmation buttons within the same WebView and make cancel the
// initial keyboard target. The submitter re-checks that its target still exists.
function confirmChoice(title,description,action,apply,cancel=closeModal){
 modal('confirmChoice',title,'<p id="choiceDescription">'+esc(description)+'</p>'+
  '<div class="row"><button class="softBtn end" type="button" id="choiceCancel">취소</button>'+
  '<button type="button" id="choiceApply" class="primary act" aria-describedby="choiceDescription">'+esc(action)+'</button></div>');
 const back=$('#choiceCancel');
 back.onclick=cancel;
 $('#choiceApply').onclick=()=>{if(dialog.open&&ui.modal==='confirmChoice')apply()};
 back.focus()
}
const options=(arr,v)=>each(arr,(t,i)=>`<option value="${i}" ${i===v?'selected':''}>${esc(t)}</option>`);
const select=(key,arr,v)=>`<select aria-label="${key}" data-select="${key}">${options(arr,v)}</select>`;
const field=(title,control)=>`<label class="setting row">${title}<span class="end row">${control}</span></label>`;
const menuItem=(a,ico,t,sub='',on=false)=>btn(a,ic(ico,18,'accent')+`<div class="grow">${esc(t)}${sub?`<small>${esc(sub)}</small>`:''}</div>`+(on?ic('Check',16,'accent'):''),'menuItem'+selected(on));
const refTypes=['전체','세션','파일','폴더','커밋','워커','터미널','DB','서버','메모리'];
function references(){
 const arr=[],fileIds=filesForProject();
 const put=(type,label,icon,sub,id)=>arr.push({type,label,icon,sub,id});
 state.sessions.forEach((s,i)=>{if(!s.deleted)put('세션',s.name,'MessageSquare',projects[s.p]+' · '+hosts[s.h],i)});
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
// The search selector follows the same host/project groups as Explorer.
// Demo indices (s.p, s.h) are not identifiers for a real agent workspace.
function searchIndex(){
 const demo=projects.map((label,i)=>({label:(nativeProjects()?'예시 · ':'')+label,demo:i,rooms:[]}));
 const groups=nativeProjects()?explorerModel().groups.map(g=>({label:g.name,local:g.local,rooms:g.rooms})):[];
 const archive={label:'대화 보관함',rooms:[]};
 const byRepo=new Map();
 for(const group of groups)for(const id of group.local?.ids||[])byRepo.set(id,group);
 const byId=new Map(state.sessions.map(s=>[s.uid,s]));
 const sessions=state.sessions.map((s,i)=>{
  const parent=s.parentUid?byId.get(s.parentUid):s;
  const group=s.provider?byRepo.get(parent?.localId)||archive:demo[s.p];
  const label=s.provider?[group.label,remoteUI.machine(),localRoot(s)?.name,agentLabel(s)]:[group?.label,hosts[s.h]];
  return {s,i,group,sub:[...new Set(label.filter(Boolean))].join(' · ')}
 });
 if(sessions.some(r=>r.group===archive))groups.push(archive);
 return {sessions:sessions.filter(r=>!r.s.deleted),groups:[...groups,...demo],samples:realWorkspace()}
}
function search(reset=true){
 if(reset){ui.filter='';ui.project=-1;ui.session=-1;ui.checked=[];ui.searchIndex=searchIndex()}
 const {groups,sessions,samples}=ui.searchIndex;
 const scope=groups[ui.project];
 const all=sessions.filter(r=>scope?r.group===scope:!samples||!!r.s.provider);
 modal('search','통합 검색',`<div class="searchField row">${ic('Search',19)}<input id="query" aria-label="대화 검색" placeholder="프로젝트, 세션, 이전 메시지 검색" value="${esc(ui.filter)}" autocomplete="off">${shortKey('search')}</div>
 <div class="row wrap filters">
 ${select('project',['모든 프로젝트',...groups.map(g=>g.label)],ui.project+1)}
 <select aria-label="세션 범위" data-select="session"><option value="-1">모든 세션</option>${each(all,({s,i})=>`<option value="${i}" ${ui.session===i?'selected':''}>${esc(s.name)}</option>`)}</select>
 ${btn('commands','명령 팔레트','link end')}${btn('search','초기화','link')}</div>
 <div id="hits"></div><div id="searchActions"></div>`,true);
 updateHits();$('#query').focus();$('#query').setSelectionRange(ui.filter.length,ui.filter.length);
}
let searchRevision=0;
async function updateHits(more=false){
 const ticket=++searchRevision,index=ui.searchIndex;
 const {groups,sessions,samples}=ui.searchIndex,scope=groups[ui.project];
 const q=ui.filter.trim().toLowerCase(),rows=[];
 const has=t=>String(t??'').toLowerCase().includes(q);
 const limit=ui.hitLimit=more?ui.hitLimit+80:80;
 const excerpt=t=>{
  const text=String(t??'');
  const start=Math.max(0,text.toLowerCase().indexOf(q)-45);
  return (start?'…':'')+text.slice(start,start+160).replace(/\s+/g,' ')+(text.length>start+160?'…':'')
 };
 const include=!cur().provider&&!remoteUI.current()&&!desktop.child;
 const action=include?'메시지 선택':'복사할 메시지 선택';
 const matches=new Map(),cold=[];
 if(nativeProjects()&&(q||ui.session>=0)){
  for(const {s,i,group} of sessions){
   if(!s.provider||!chatMemory.offset(s)||(scope&&group!==scope)||(ui.session>=0&&i!==ui.session))continue;
   cold.push({session:s.uid,before:chatMemory.offset(s)})
  }
 }
 if(cold.length){
  try{
   const {hits}=await chatMemory.search(q,cold,limit+1);
   for(const m of hits){
    if(!matches.has(m.session))matches.set(m.session,[]);
    matches.get(m.session).push(m)
   }
  }catch{if(ticket===searchRevision)toast('저장된 대화 검색을 완료하지 못했어요.')}
  if(ticket!==searchRevision||index!==ui.searchIndex||ui.modal!=='search')return
 }
 for(const {s,i,group,sub} of sessions){
  if(rows.length>limit)break;
  if(scope?group!==scope:samples&&!s.provider)continue;
  if(ui.session>=0&&ui.session!==i)continue;
  const path=sub+' · '+s.name;
  if(has(path))rows.push(menuItem('session:'+i,'MessageSquare',s.name,sub));
  if(!q&&ui.session<0)continue;
  const hit=(m,pos)=>{
   const id=i+'-'+pos;
   const check=include&&s.provider?'':`<input type="checkbox" data-hit="${id}" aria-label="${action}" ${ui.checked.includes(id)?'checked':''}>`;
   rows.push(`<div class="row hit">${check}${menuItem((s.provider?'storedHit:':'jump:')+i+':'+pos,m.me?'User':'Bot',excerpt(m.text),path+(m.time?' · '+m.time:''))}</div>`)
  };
  const offset=chatMemory.offset(s);
  for(const m of matches.get(s.uid)||[])if(m.pos<offset&&rows.length<=limit)hit(m,m.pos);
  for(let j=0;j<s.messages.length&&rows.length<=limit;j++){
   const m=s.messages[j];if(m.text&&has(m.text))hit(m,offset+j)
  }
 }
 if(ui.session<0){
  for(const group of scope?[scope]:groups){
   for(const r of group.rooms){
    const sub=group.label+' · '+(r.peer?r.host:remoteUI.machine())+' · 공유 대화',name=remoteUI.title(r);
    if(has(sub+' '+name)&&rows.length<=limit)rows.push(menuItem('peer:room:'+remoteUI.keyOf(r),'Server',name,sub))
   }
  }
 }
 if(q&&ui.session<0&&ui.project<0){
  for(const [i,t] of threads.entries()){
   if(rows.length>limit)break;
   const sub=botName(t.bot)+' · '+t.name+(t.routine!=null?' · '+t.date+' #'+(i+1):'');
   if(has(sub))rows.push(menuItem('thread:'+i,'Bot',sub,'모의 봇 대화'));
   t.messages.forEach((m,j)=>{if(rows.length<=limit&&has(m.text))rows.push(menuItem('botHit:'+i+':'+j,m.me?'User':'Bot',excerpt(m.text),sub))})
  }
 }
 if(include&&q&&ui.session<0&&(!scope||cur().p===scope.demo)){
  references().filter(r=>!['세션','워커'].includes(r.type)&&has(r.label)).forEach(r=>rows.push(menuItem('found:'+r.type+':'+r.id,r.icon,r.label,r.type+' · '+r.sub+' · 참조 추가')))
 }
 $('#hits').innerHTML=rows.slice(0,limit).join('')+(rows.length>limit?btn('moreHits','더 보기','softBtn wide'):'')||'<div class="empty">검색 결과가 없습니다.</div>';
 ui.hit=more?limit-80:0;highlightHits();searchActions();
}
function highlightHits(){
 const ar=$$('#hits button');
 ar.forEach((b,i)=>b.classList.toggle('selected',i===ui.hit));ar[ui.hit]?.scrollIntoView({block:'nearest'})
}
function searchActions(){
 if(cur().provider||remoteUI.current()||desktop.child){
  $('#searchActions').innerHTML=ui.checked.length?btn('copyHits',ic('Copy',14)+ui.checked.length+'건 복사','softBtn'):'';
  return
 }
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
 const previous=dialog.open&&ui.modal==='settings';
 const category=previous&&document.activeElement.closest('.settingsNav');
 const same=previous&&ui.settings===tab;
 const scroll=same?$('.settingsBody')?.scrollTop:0;
 const action=same&&document.activeElement.dataset.go;
 const draft=same&&$('#saveTheme input')?.value;
 ui.settings=tab;const t=state.theme;
 const input=(key,a,b)=>`<input type="range" min="${a}" max="${b}" data-theme="${key}" value="${t[key]}"><output>${t[key]}</output>`;
 const toggle=key=>`<input type="checkbox" data-theme="${key}" ${t[key]?'checked':''}>`;
 const body=[
 ()=>` ${field('패널 외관',each(['Seamless','Tiled'],(n,i)=>btn('appearance:'+i,n,'softBtn'+selected(state.appearance===n),n,'aria-pressed="'+(state.appearance===n)+'"')))}
 <div class="themeGrid">${each([neutralId,...accents.map((_,i)=>i+slateId).filter(i=>i!==neutralId),...themes.slice(0,slateId).map((_,i)=>i)],i=>{
 const [name,_,colors]=themes[i];
 const c=colors.split(' ');
 return btn('color:'+i,`<i aria-hidden="true" style="--t0:#${c[0]};--t1:#${c[1]};--t2:#${c[2]};--t3:#${c[6]}"><em></em></i>${name}${t.id===i?ic('Check',14,'end'):''}`,'softBtn'+selected(t.id===i),'','aria-pressed="'+(t.id===i)+'"')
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
 ${pane('사용자 테마',`<form class="row" id="saveTheme"><input aria-label="테마 이름" placeholder="테마 이름" required maxlength="30"><button class="act primary">저장</button></form>`+each(state.custom,(x,i)=>`<div class="row setting">${btn('custom:'+i,esc(x.name),'grow')+ib('delTheme:'+i,'Trash2','테마 삭제')}</div>`))}
 ${btn('resetTheme','테마 기본값 복원','link') }`,
 ()=>`<p class="small">Ctrl + Enter는 SQL 실행 전용이에요. 단축키를 선택하고 새 조합을 누르세요. Esc로 취소하고 Delete로 해제해요.</p>
 ${each(Object.keys(keyNames),k=>field(keyNames[k],btn('record:'+k,ui.record===k?'키 입력 대기':esc(displayKey(state.keys[k])),'softBtn'+selected(ui.record===k))+ib('keyReset:'+k,'RotateCcw','기본값 복원')))}`,
 ()=>`${btn('links:all',ic('Cable')+'예시 연결 관리','softBtn wide')}<p class="small">모의 연결별 작업 권한 · Auto 자동 실행 / Ask 승인 요청 / Deny 차단</p>${each(Object.entries(state.perms),([kind,profiles])=>each(Object.entries(profiles).filter(([id])=>profileOf(kind,id)),([id,values])=>pane(kind+' · '+esc(id),each(values,(v,i)=>field(actions[kind][i],select('perm:'+kind+':'+id+':'+i,['Auto','Ask','Deny'],['Auto','Ask','Deny'].indexOf(v))))))) }${btn('resetPerm','환경 기본값 복원','link')}`,
 ()=>`<h2>Skiff · 로컬 UI 프로토타입</h2><p>대화, 로그, 호스트, 승인 결과는 모두 예시입니다. 실제 서비스나 CLI에 연결하지 않아요.</p><p>대화와 첨부, 설정은 이 브라우저에 저장됩니다. 민감한 정보는 입력하지 마세요.</p>${btn('reset',ic('RotateCcw')+'데모 초기화','softBtn red')}`
 ];
 if(desktop.enabled){
  const sample=body[2];
  body[2]=()=>hostTools.shortcut('all')+
   '<p class="small">연결마다 사용자, 메인, 워커의 작업 권한을 확인하거나 수정합니다.</p>'+
   '<details><summary>'+ic('ChevronRight',13)+'예시 프로젝트 권한</summary>'+sample()+'</details>';
  body[3]=()=>pane(esc(remoteUI.machine())+' · 도구',[
   ['Git · 파일','현재 레포의 변경 내역과 파일을 확인합니다.'],
   ['터미널 · SSH','등록한 셸을 직접 열거나 에이전트에게 한 번 제어를 넘길 수 있습니다.'],
   ['DB 조회','PostgreSQL·MySQL·MariaDB에서 조회 전용 계정으로 스키마와 데이터를 확인합니다.'],
   ['브라우저','주소를 열고 화면에 표시한 뒤 대화에 첨부할 수 있습니다.']
  ].map(([name,desc])=>'<div class="setting"><b>'+name+'</b><small>'+desc+'</small></div>').join('')+
   '<p class="small">브라우저·터미널·DB는 도구 탭에서 실행 컴퓨터를 선택할 수 있습니다.</p>'+hostTools.shortcut('all'))+
   pane('예시 데이터','<p class="small">보관함의 예시 프로젝트와 로컬 봇·루틴은 모의 실행용입니다. 실제 프로젝트 대화와 공유 대화에서는 에이전트가 작업을 실행합니다.</p>')
 }
 body.push(agentSettings);
 if(desktop.enabled&&!desktop.child)body.push(appUpdate.view);
 const names=['테마','단축키','연결 권한',desktop.enabled?'도구 안내':'데모','에이전트',...(body.length>5?['업데이트']:[])];
 const icons=['Palette','Keyboard','ShieldCheck','BookOpen','Bot','Download'];
 const nav=each(names,(v,i)=>btn('settings:'+i,ic(icons[i],16)+v,selected(tab===i),'','aria-pressed="'+(tab===i)+'"'));
 modal('settings','설정',`<nav class="settingsNav" aria-label="설정 카테고리">${nav}</nav><div class="settingsBody scroll" data-panel="${tab}"><h2>${names[tab]}</h2>${body[tab]()}</div>`,true);
 dialog.classList.add('settingsDialog');
 if(draft&&$('#saveTheme input'))$('#saveTheme input').value=draft;
 if(scroll)$('.settingsBody').scrollTop=scroll;
 if(category)$('.settingsNav [aria-pressed=true]')?.focus();
 else if(action)dialog.querySelector('[data-go="'+CSS.escape(action)+'"]')?.focus({preventScroll:true})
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
function realWorkspace(){
 return nativeProjects()&&!!(remoteUI.current()||cur().provider||projectHome())
}
// Jump to the original request. All decisions still go through its own
// command, session and approval id, even when a worker is running elsewhere.
function localSessionRequests(ids){
 const requests=[];
 if(!approvalIds.size)return requests;
 for(const i of ids){
  const s=state.sessions[i];
  if(!s?.provider)continue;
  for(let j=s.messages.length-1;j>=0;j--){
   for(const item of s.messages[j].activity||[]){
    if(item.status||!approvalIds.has(item.id))continue;
    const kind=item.questions?'답변 대기':item.kind==='command'?'명령 실행':item.kind==='tool'?'도구 사용':item.kind==='mcp'?'MCP 도구':'승인 대기';
    requests.push({i,item,kind,go:'jump:'+i+':'+j})
   }
  }
 }
 return requests
}
function nativeRequests(){
 const room=remoteUI.current();
 const requests=localSessionRequests(state.sessions.keys()).map(({i,kind,go})=>{
  const s=state.sessions[i];
  return {go,title:kind+' · '+s.name,sub:[projectFor(s)?.name,remoteUI.machine(),agentLabel(s),tag(i)].filter(Boolean).join(' · ')}
 });
 if(room&&!room.offline){
  for(const [i,{label,a}] of room.pending||[]){
   requests.push({go:'peer:locate:'+i,title:(a.questions?'답변 대기':'승인 대기')+' · '+label,sub:room.name+' · '+room.host})
  }
 }
 return requests
}
function inboxCount(){
 return realWorkspace()?approvalIds.size+(remoteUI.current()?.offline?0:remoteUI.current()?.pending?.size||0):pending()
}
function refreshRequests(){
 const count=inboxCount(),bell=$('.bell');
 const narrow=$('.narrowInbox');
 if(narrow){
  narrow.hidden=!count;
  narrow.textContent='승인 '+count
 }
 if(bell&&bell.textContent!==String(count||'')){
  bell.textContent=count||'';bell.hidden=!count;
  const button=bell.closest('button');button.title='승인함'+(count?' ('+count+')':'');button.setAttribute('aria-label',button.title)
 }
 const list=$('#realRequests');
 if(!list||!dialog.open||ui.modal!=='realInbox')return;
 const rows=each(nativeRequests(),item=>menuItem(item.go,'ShieldCheck',item.title,item.sub))||
  '<div class="empty">지금 확인할 요청이 없습니다.</div>';
 if(rows!==list.rendered){list.innerHTML=rows;list.rendered=rows}
}
function openRequests(){
 if(!realWorkspace())return inbox();
 modal('realInbox','승인 및 답변','<div id="realRequests"></div><p class="small">'+esc(remoteUI.machine())+'의 에이전트와 현재 열어 둔 공유 대화의 요청입니다. 원래 대화에서 내용을 검토하고 응답하세요.</p>');
 refreshRequests()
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
