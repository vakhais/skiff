'use strict';
const dialog=$('#dialog');
// The browser gives focus back when a dialog closes, but a text field that
// lost it to an input in the dialog starts again at its first character.
let caretBack=null;
function showDialog(){
 if(dialog.open)return;
 const el=document.activeElement;
 caretBack=el.matches('textarea')?[el,el.selectionStart,el.selectionEnd]:null;
 dialog.showModal()
}
function closeModal(){
 skiffMenus.close();
 if(dialog.open){
  dialog.close();
  if(caretBack?.[0]===document.activeElement)caretBack[0].setSelectionRange(caretBack[1],caretBack[2]);
  caretBack=null
 }
 if(ui.modal==='peerAdd'||ui.modal==='peerInvite'||ui.modal==='confirmChoice'||ui.modal==='kept')dialog.replaceChildren();
 if(ui.modal==='search'){peerSearch.clear();dialog.replaceChildren()}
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
 showDialog();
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
const field=(title,control)=>{
 const inputs=String(control).match(/<(input|textarea|select)\b/g);
 const tag=inputs?.length===1&&!/<button\b/.test(control)?'label':'div';
 return '<'+tag+' class="setting row">'+title+'<span class="end row">'+control+'</span></'+tag+'>'
};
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
function showMention(anchor,type=0){
 if(!mentionCurrent(anchor,$('#draft'),cur().uid))return closePop();
 ui.mention=anchor;
 const q=anchor.query;
 ui.popup='mention';ui.hover=0;ui.query=q;ui.type=type;
 const list=references().filter(x=>(!type||x.type===refTypes[type])&&[x.label,x.sub,x.type].join(' ').toLowerCase().includes(q.toLowerCase()));
 ui.results=list;
 const pop=$('#pop');
 pop.innerHTML=`<div class="row wrap categories">${each(refTypes,(v,i)=>btn('type:'+i,v,selected(i===type)))}</div>
 <div class="scroll choices">${each(list,(r,i)=>menuItem('choose:'+i,r.icon,r.label,r.type+' · '+r.sub,i===0))||'<p>일치하는 대상이 없습니다.</p>'}</div>`;
 const rect=$('.entry').getBoundingClientRect();
 pop.style.cssText=`display:block;left:${rect.x}px;bottom:${innerHeight-rect.top+5}px;width:${Math.min(Math.max(rect.width,400),innerWidth-rect.x-8)}px;max-height:${rect.top-14}px`;
}
function closePop(){
 if(ui.popup==='mention'){delete ui.mention;ui.results=[];ui.query='';$('#pop').replaceChildren()}
 if(ui.popup==='cites')pickedRefs.close();
 ui.popup='';$('#pop').style.display='none'
}
function findMentions(e){
 const box=$('#draft');
 if(!box||e?.target!==box||cur().provider)return;
 if(e.isComposing||composingFields.has(box)||/^insertFrom(?:Paste|Drop)/.test(e.inputType))return closePop();
 showMention(mentionAnchor(box,cur().uid))
}
// The search selector follows the same host/project groups as Explorer.
// Demo indices (s.p, s.h) are not identifiers for a real agent workspace.
function searchIndex(){
 const demo=projects.map((label,i)=>({label:(nativeProjects()?'예시 · ':'')+label,demo:i,rooms:[]}));
 const groups=nativeProjects()?explorerModel().groups.map(g=>({label:g.name,local:g.local,rooms:g.rooms})):[];
 const archive={label:'대화 보관함',rooms:remoteUI.rooms().filter(r=>r.peer&&r.session&&isArchived(r)),archive:true};
 const byRepo=new Map();
 for(const group of groups)for(const id of group.local?.ids||[])byRepo.set(id,group);
 const byId=new Map(state.sessions.map(s=>[s.uid,s]));
 const sessions=state.sessions.map((s,i)=>{
  const parent=s.parentUid?byId.get(s.parentUid):s;
  const group=s.provider?!isArchived(s)&&byRepo.get(parent?.localId)||archive:demo[s.p];
  const label=s.provider?[group.label,remoteUI.machine(),localRoot(s)?.name,agentLabel(s)]:[group?.label,hosts[s.h]];
  const join=parts=>[...new Set(parts.filter(Boolean))].join(' · ');
  // The row names the place; machine and agent can still be searched for.
  return {s,i,group,sub:join(label),place:join(s.provider?[group.label,localRoot(s)?.name]:label)}
 });
 if(archive.rooms.length||sessions.some(r=>!r.s.deleted&&r.group===archive))groups.push(archive);
 return {sessions:sessions.filter(r=>!r.s.deleted),groups:[...groups,...demo],samples:realWorkspace()}
}
// Search and commands share one panel. Results come first; the rest of the
// window stays in place and readable behind it.
function palette(name,title,head,list){
 skiffMenus.close();
 ui.modal=name;
 dialog.className='palette';
 dialog.innerHTML='<div class="palHead row">'+head+'</div>'+list;
 dialog.removeAttribute('aria-labelledby');dialog.setAttribute('aria-label',title);
 showDialog()
}
function marked(text,q){
 const s=String(text??''),i=q?s.toLowerCase().indexOf(q.toLowerCase()):-1;
 return i<0?esc(s):esc(s.slice(0,i))+'<mark>'+esc(s.slice(i,i+q.length))+'</mark>'+esc(s.slice(i+q.length))
}
const palItem=(go,lead,name,q,{sub='',tail='',title=''}={})=>
 btn(go,lead+'<span class="palName cut">'+marked(name,q)+'</span><span class="palSub cut">'+marked(sub,q)+'</span>'+(tail?'<span class="palTail">'+esc(tail)+'</span>':''),'palItem',title);
function search(reset=true){
 // A quote goes to the draft that was open here, whatever opens meanwhile.
 if(reset){ui.filter='';ui.searchRelated=false;ui.project=-1;ui.session=-1;ui.checked=[];peerSearch.clear();delete ui.hitFor;ui.quoteTo=peerSearch.recipient();ui.searchIndex=searchIndex()}
 const {groups,sessions,samples}=ui.searchIndex;
 const scope=groups[ui.project];
 const all=sessions.filter(r=>scope?r.group===scope:!r.group?.archive&&(!samples||!!r.s.provider));
 palette('search','통합 검색',ic('Search',16)+
  `<input id="query" aria-label="대화 검색" placeholder="프로젝트, 대화, 메시지, 명령 검색" value="${esc(ui.filter)}" autocomplete="off" spellcheck="false">
  <select aria-label="프로젝트 범위" data-select="project">${options(['모든 프로젝트',...groups.map(g=>g.label)],ui.project+1)}</select>
  <select aria-label="대화 범위" data-select="session"><option value="-1">모든 대화</option>${each(all,({s,i})=>`<option value="${i}" ${ui.session===i?'selected':''}>${esc(s.name)}</option>`)}</select>`,
  '<div id="hits"></div><div id="searchActions"></div>');
 updateHits();$('#query').focus();$('#query').setSelectionRange(ui.filter.length,ui.filter.length);
}
function openCommands(){
 palette('commands','명령 팔레트',ic('Search',16)+'<input id="cmd" aria-label="명령 검색" placeholder="명령 검색" autocomplete="off" spellcheck="false">','<div id="commands"></div>');
 filterCommands('');$('#cmd').focus()
}
let searchRevision=0;
async function updateHits(next=false){
 const ticket=++searchRevision,index=ui.searchIndex;
 const {groups,sessions,samples}=ui.searchIndex,scope=groups[ui.project];
 const text=ui.filter.trim(),q=text.toLowerCase();
 peerSearch.typed(text);
 const chats=[],related=[],messages=[],bots=[],refs=[],shown=ui.hitShown;
 const has=t=>String(t??'').toLowerCase().includes(q);
 // A repaint of the same search keeps what "more" has shown, and with it the
 // rows that are selected there.
 const asks=JSON.stringify([q,ui.project,ui.session]),same=ui.hitFor===asks;
 ui.hitFor=asks;
 const limit=ui.hitLimit=next?ui.hitLimit+80:same&&ui.hitLimit||80;
 const excerpt=t=>{
  const text=String(t??'').replace(/\s+/g,' ');
  const at=text.toLowerCase().indexOf(q),cut=Math.max(0,at-20),space=cut?text.indexOf(' ',cut)+1:0;
  const start=space&&space<=at?space:cut;
  return (start?'…':'')+text.slice(start,start+160)+(text.length>start+160?'…':'')
 };
 const include=!!ui.quoteTo?.demo;
 const action=ui.quoteTo?'메시지 선택':'복사할 메시지 선택';
 const matches=new Map(),cold=[];
 if(nativeProjects()&&(q||ui.session>=0)){
  for(const {s,i,group} of sessions){
   if(!s.provider||!chatMemory.offset(s)||(scope?group!==scope:ui.session<0&&group.archive)||(ui.session>=0&&i!==ui.session))continue;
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
 // Newest conversation first. Messages follow the order inside each one.
 for(const {s,i,group,sub,place} of sessions.toReversed()){
  if(scope?group!==scope:samples&&!s.provider||ui.session<0&&group?.archive)continue;
  if(ui.session>=0&&ui.session!==i)continue;
  const bucket=s.parentUid||s.parent!=null?related:chats;
  if(bucket.length<=limit&&has(sub+' · '+s.name))bucket.push(palItem('session:'+i,agentMark(s),s.name,text,{sub:place,tail:sessionTime(s),title:s.name+' · '+sub}));
  if(!q&&ui.session<0)continue;
  const hit=(m,pos,body=m.text,part='text',version)=>{
   const id=i+'-'+pos;
   peerSearch.local(id,s,pos,body,part,version);
   const check=include&&s.provider?'':`<label><input type="checkbox" data-hit="${id}" aria-label="${action}" ${ui.checked.includes(id)?'checked':''}></label>`;
   messages.push('<div class="palMsg row">'+check+btn((s.provider?'storedHit:':'jump:')+i+':'+pos,'<span class="cut">'+marked(excerpt(body),text)+'</span><small class="cut">'+esc([m.me||part.startsWith('steer:')?'내 메시지':'',s.name,m.time].filter(Boolean).join(' · '))+'</small>')+'</div>')
  };
  const offset=chatMemory.offset(s);
  recovery.look(s);
  // An attempt and its repetition can be on both sides of the stored part.
  const asked=new Set();
  for(const m of matches.get(s.uid)||[])if(m.pos<offset&&messages.length<=limit&&(m.me||!recovery.hidden({runId:m.run}))){
   if(m.me&&m.run)asked.add(m.run);
   hit(m,m.pos,m.text,m.part,m.version)
  }
  for(let j=0;j<s.messages.length&&messages.length<=limit;j++){
   const m=s.messages[j],found=!recovery.hidden(m)&&!(m.me&&asked.has(m.attempt?.first))&&messageParts(m).find(([,x])=>has(x));
   if(found)hit(m,offset+j,found[1],found[0])
  }
 }
 if(ui.session<0){
  for(const group of scope?[scope]:groups){
   for(const r of group.rooms){
    if(!remoteUI.rooms().includes(r)||!!scope?.archive!==isArchived(r))continue;
    const place=[group.label,r.peer?r.host:remoteUI.machine(),'공유'].join(' · '),name=remoteUI.title(r);
    const bucket=r.parent||r.worker?related:chats;
    if(has(place+' '+name)&&bucket.length<=limit)bucket.push(palItem('peer:room:'+remoteUI.keyOf(r),providerMark(r.provider)||ic('Server',14),name,text,{sub:place,tail:r.time||'',title:name+' · '+place}))
   }
  }
 }
 if(q&&ui.session<0&&ui.project<0){
  for(const [i,t] of threads.entries()){
   if(bots.length>limit)break;
   const name=t.name+(t.routine!=null?' #'+(i+1):''),place=[botName(t.bot),t.routine!=null&&t.date,desktop.enabled?'봇 대화':'모의 봇 대화'].filter(Boolean).join(' · ');
   if(has(name+' '+place))bots.push(palItem('thread:'+i,ic('Bot',14),name,text,{sub:place}));
   t.messages.forEach((m,j)=>{if(bots.length<=limit&&has(m.text))bots.push(palItem('botHit:'+i+':'+j,ic(m.me?'User':'Bot',14),excerpt(m.text),text,{sub:name}))})
  }
 }
 if(include&&q&&ui.session<0&&(!scope||cur().p===scope.demo)){
  references().filter(r=>!['세션','워커'].includes(r.type)&&has(r.label)).forEach(r=>refs.push(palItem('found:'+r.type+':'+r.id,ic(r.icon,14),r.label,text,{sub:r.type+' · '+r.sub})))
 }
 const peers=nativeProjects()&&!desktop.child&&ui.session<0?peerSearch.rows(scope,text):{found:[],sources:[]};
 messages.push(...peers.found);
 // Cold, archived and worker conversations remain explicitly searchable.
 // On entry, one disclosure keeps internal steps out of the main results.
 const shortcuts=ui.session<0&&ui.project<0&&nativeProjects()&&!desktop.child?
  [['localCreate','FolderPlus','프로젝트 추가'],['settings:7','Monitor','컴퓨터 설정'],['settings:4','Bot','에이전트 설정']]
   .filter(([,icon,label])=>has(label)).map(([go,icon,label])=>palItem('searchGo:'+go,ic(icon,14),label,text)):[];
 const showRelated=!!q||ui.session>=0||ui.searchRelated;
 const moreWork=related.length&&!showRelated?[palItem('showRelated',ic('GitBranch',14),'하위 작업 보기','',{tail:'›'})]:related;
 const lists=[['대화',chats],['관련 작업',moreWork],['메시지',messages],['봇',bots],['참조 추가',refs],['다른 기기',peers.sources],['명령',shortcuts]];
 const more=lists.some(([,rows])=>rows.length>limit);
 $('#hits').innerHTML=each(lists.filter(([,rows])=>rows.length),([name,rows])=>'<h3>'+name+'</h3>'+rows.slice(0,limit).join(''))+(more?btn('moreHits','더 보기','palMore'):'')||'<div class="palNone">일치하는 결과가 없습니다.</div>';
 ui.hitShown=lists.map(([,rows])=>Math.min(rows.length,limit));
 // "More" continues at the first row that was not there before.
 const grown=next?ui.hitShown.findIndex((n,i)=>n>(shown?.[i]??0)):-1;
 ui.hit=grown<0?!next&&same?Math.min(ui.hit||0,Math.max(0,ui.hitShown.reduce((a,b)=>a+b,0)-1)):0:ui.hitShown.slice(0,grown).reduce((a,b)=>a+b,0)+(shown?.[grown]??0);
 highlightHits(next||!same);searchActions();
}
function highlightHits(show=true){
 const ar=$$('#hits button');
 ar.forEach((b,i)=>b.classList.toggle('selected',i===ui.hit));if(show)ar[ui.hit]?.scrollIntoView({block:'nearest'})
}
function searchActions(){
 const n=ui.checked.length,to=ui.quoteTo,live=peerSearch.waits(to),bar=$('#searchActions');
 // A sample takes sample messages only, by their place in this window.
 const demo=live&&to.demo&&!ui.checked.some(id=>id.startsWith('@')),real=live&&!to.demo;
 $('#hits').classList.toggle('any',!!n);
 const html=n?'<span class="grow">'+n+'건 선택</span>'+(demo?btn('quotes','대화에 첨부','setPick',to.s.name+' 대화에 첨부'):(real?btn('attachHits','대화에 첨부','setPick')+btn('quoteHits','초안에 인용','setPick'):'')+btn('copyHits','복사','setPick','선택한 메시지 복사')):'';
 // Repeated while the catalog changes: a button keeps its focus.
 if(bar.shown!==html)bar.innerHTML=bar.shown=html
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
 return nativeProjects()&&!!(ui.botPage||remoteUI.current()||cur().provider||projectHome())
}
// Open requests of these conversations. All decisions still go through their
// own command, session and approval id, even when a worker is running elsewhere.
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
    requests.push({i,j,item,kind,go:'ask:'+item.id})
   }
  }
 }
 return requests
}
function inboxCount(){
 return waitingChats().length
}
const inboxTitle=n=>'확인할 대화'+(n?' '+n+'개':'');
function refreshRequests(){
 const pending=waitingChats(),count=pending.length,bell=$('.bell');
 const links=$('.waitingRows');
 if(links){
  const html=waitingRows(pending);
  if(links.rowsHtml!==html){patchLiveContent(links,html,true);links.rowsHtml=html}
 }
 const narrow=$('.narrowInbox');
 if(narrow){
  narrow.hidden=!count;
  narrow.textContent='확인 '+count
 }
 if(bell&&bell.textContent!==String(count||'')){
  bell.textContent=count||'';bell.hidden=!count;
  const button=bell.closest('button');button.title=inboxTitle(count);button.setAttribute('aria-label',button.title)
 }
 const row=$('.navRow.waiting');
 if(row&&row.lastElementChild.textContent!==String(count||'')){
  row.lastElementChild.textContent=count||'';row.classList.toggle('attn',!!count);
  row.title=inboxTitle(count);row.setAttribute('aria-label',row.title)
 }
 const list=$('#realRequests');
 if(!list||!dialog.open||ui.modal!=='realInbox')return;
 const rows=attentionList();
 if(rows!==list.rendered){list.innerHTML=rows;list.rendered=rows}
}
function openRequests(){
 if(!realWorkspace())return inbox();
 modal('realInbox','확인할 대화','<div id="realRequests"></div>');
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
 modal('inbox','확인할 대화 · 승인 '+pending()+'건 대기',notice+'<p class="small">검토용 예시입니다. 실제 서버나 저장소에는 반영되지 않아요.</p>'+each(ids,i=>approvalRow(state.approvals[i],i)));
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
