'use strict';
const filesForProject=()=>cur().p?[6,7]:[0,1,2,3,4,5];
const logLines=['15:24:06  INFO   v2.4.1 deployed','15:24:08  200    GET /health','15:24:10  INFO   inject delay 8s','15:24:15  WARN   timeout 1/3','15:24:20  WARN   timeout 2/3'];
const runLog=logs=>`<div class="logs">${each(logs,x=>`<div class="${x.includes('WARN')||x.includes('…')?'gold':x.startsWith('✓')||x.includes('200')?'good':x.startsWith('$')?'blue':''}">${esc(x)}</div>`)}</div>`;
const workerBadge=i=>`<b class="workerId" data-worker="${tag(i)}">${tag(i)}</b>`;
const lastFailure=s=>!!failureMessage(s)||s.status==='실패';

function diffBar(adds,dels){
 const total=adds+dels;
 if(!total)return '<span class="dbar" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>';
 const filled=Math.min(5,Math.max(1,total));
 const g=adds?Math.max(1,Math.min(filled-(dels?1:0),Math.round(adds/total*filled))):0;
 const r=dels?Math.min(filled-g,Math.max(1,filled-g)):0;
 let html='';
 for(let k=0;k<5;k++)html+=k<g?'<i class="g"></i>':k<g+r?'<i class="r"></i>':'<i></i>';
 return `<span class="dbar" aria-hidden="true">${html}</span>`;
}

function flowState(i){
 const s=state.sessions[i],m=failureMessage(s);
 if(m&&s.status==='실행 중'){
  if(s.run?.phase==='retrying'&&m.eventId===s.run.errorId)return '재시도 중';
  return '오류 확인 필요'
 }
 if(s.status==='대기'){
  for(const uid of s.dependsOn||[]){
   const id=state.sessions.findIndex(t=>t.uid===uid);
   if(id<0||id===i)return '선행 작업 확인 필요';
   if(state.sessions[id].status!=='완료')return (tag(id)||'선행 작업')+' 검증 대기'
  }
 }
 return s.status
}

function failurePanel(i){
 const s=state.sessions[i],m=failureMessage(s),d=m?.diagnostic,diff=diagnosticText(m);
 const sub=flowState(i)==='재시도 중'||s.run?.retry?retryInfo(s):(d?.title?'<small class="fg3" style="font-size:12px">'+esc(d.title)+'</small>':'');
 const versionHtml=d?.expected&&d?.actual
  ?`<span class="fg3">예상</span><span class="good">${esc(d.expected)}</span><span class="fg3">→</span><span class="red">${esc(d.actual)}</span>`
  :(diff?`<span class="fg2 cut">${esc(diff)}</span>`:'');
 return `<div class="retryCard">
  <div class="row"><span class="mono gold" style="font-weight:600">${tag(i)}</span><span class="cut" style="font-weight:500;color:var(--fg)">${esc(s.name)}</span><span class="end gold" style="font-size:12px">${esc(flowState(i))}</span></div>
  ${!versionHtml&&m.text?`<div class="cut" title="${esc(m.text)}">${esc(m.text)}</div>`:''}
  ${sub}
  ${flowState(i)==='재시도 중'?btn('stopRetry:'+i,ic('CircleStop',13)+tag(i)+' 재시도 중단','flatBtn gold'):''}
  <div class="row retryDiff">${versionHtml}${btn(failureLink(i),'원문','flatBtn end','오류 원문 보기')}${btn('tool:3','로그','flatBtn','로그 보기')}${btn('direct:'+i,tag(i)+' 지시 ↗','bevelBtn',tag(i)+'에게 직접 지시')}</div>
 </div>`
}

function retryInfo(s){
 const r=s.run?.retry;
 if(!r)return '<small class="fg3" style="font-size:12px">재시도 횟수·중단 조건 미확인</small>';
 const count=Number.isInteger(r?.attempt)?r.attempt:'미확인';
 const limit=Number.isInteger(r?.limit)?'최대 '+r.limit+'회':'한도 미확인';
 return '<small class="fg3" style="font-size:12px">재시도 '+count+' · '+limit+' · 중단 조건 '+esc(r?.stopCondition||'미확인')+'</small>'
}

function focusPanel(ids){
 const alerts=ids.filter(id=>lastFailure(state.sessions[id])||flowState(id)!==state.sessions[id].status||['실패','중단','승인 대기'].includes(state.sessions[id].status));
 const requests=state.approvals.map((r,i)=>({r,i})).filter(({r})=>r.status==='대기'&&state.sessions[r.sid].p===cur().p);
 const normal=ids.filter(id=>!alerts.includes(id));
 const doneCount=ids.filter(i=>state.sessions[i].status==='완료').length;

 const approvalBlock=requests.length?`<section class="inspBlock">
  <div class="blkHead"><span>승인 대기</span><span class="mono gold">${requests.length}</span></div>
  ${each(requests,({r,i})=>{
   const scope=reviewType(r)==='scope',session=state.sessions[r.sid];
   if(scope){
    const principle=session.messages[2]?.text?'원칙: '+session.messages[2].text.replace(/\.$/,''):'지시 범위 밖';
    return `<div class="alertBox">
     <div class="row"><span class="alertTitle cut">${esc(r.title)}</span><span class="end alertTag">범위 불일치</span></div>
     <div class="alertSub">${esc(r.target)} · ${esc(principle)}</div>
     <div class="row alertFoot">${btn('review:'+i,'상세 검토 ›','bevelBtn bevelWarn',r.title+' 검토')}<span class="fg2" style="font-size:12px">직접 승인 불가</span></div>
    </div>`
   }
   return btn('review:'+i,dot('gold')+`<span class="cut">${esc(r.title)}</span><span class="end mono fg3" style="font-size:12px">${esc(session.branch)} ›</span>`,'approvalMini',r.title+' · '+r.desc)
  })}
 </section>`:'';

 const workBlock=`<section class="inspBlock">
  <div class="blkHead"><span>확인할 작업</span><span class="mono fg3">${doneCount}/${ids.length} 완료</span>${ib('worker','Plus','워커 추가','flatIc end',12)}</div>
  ${each(alerts,id=>failureMessage(state.sessions[id])?failurePanel(id):btn('detail:'+id,`<span class="mono fg3" style="width:22px;font-size:12px;flex:none">${tag(id)}</span><span class="cut fg2">${esc(state.sessions[id].name)}</span><span class="end fg3" style="font-size:12px">${esc(flowState(id))}</span>`,'workerRow',sessionTitle(id)+' 상세'))}
  ${alerts.length?'':'<p class="small">현재 확인이 필요한 워커가 없어요.</p>'}
  <div class="row normalToggleRow">
   ${normal.length?btn('toggleNormal',(lay().showNormal?'일반 워커 접기 ▴':'일반 워커 '+normal.length+'명 보기 ▾'),'flatBtn fg3','','aria-expanded="'+!!lay().showNormal+'"'):''}
   ${btn('mode:1','워커 흐름 ↗','flatBtn accent end')}
  </div>
  ${lay().showNormal&&normal.length?workerList(normal):''}
 </section>`;

 const current='<section class="inspBlock"><div class="blkHead">현재 작업</div><div class="row">'+dot(statusColor(flowState(state.current)))+'<span class="cut grow">'+esc(cur().name)+'</span><small>'+esc(flowState(state.current))+'</small></div></section>';
 const steps=each(ids,i=>{
  const t=state.sessions[i],st=flowState(i);
  return inspectorStep(tag(i)+' · '+t.name,st,sessionTime(t),lastFailure(t)?'warn':st==='완료'?'ok':'')
 });
 return approvalBlock+current+workBlock+(steps?'<section class="inspBlock"><div class="blkHead">작업 흐름</div><ol class="taskFlow">'+steps+'</ol></section>':'')
}

const changeList=()=>each(filesForProject().slice(0,3),(i,idx)=>{
 const [path,,lines]=patches[i];
 const adds=lines.filter(x=>x.startsWith('+')).length,dels=lines.filter(x=>x.startsWith('-')).length;
 const dotCls=idx===1?'gold':'good';
 return btn('file:'+i,dot(dotCls)+`<span class="mono cut${idx===0?' fg':' fg2'}">${esc(path)}</span><span class="end fileStats"><span class="good">+${adds}</span><span class="${dels?'red':'fg3'}">-${dels}</span></span>${diffBar(adds,dels)}`,'fileRow',path+' 변경 보기')
});

function workerList(ids){
 return each(ids,i=>btn('detail:'+i,`<span class="mono fg3" style="width:22px;font-size:12px;flex:none">${tag(i)}</span><span class="grow cut fg2">${esc(state.sessions[i].name)}</span>`+flag(flowState(i)),'workerRow',sessionTitle(i)+' 상세'))
}

function inlineWorkers(){
 if(cur().provider)return '';
 const ids=children(),mode=lay().mode;
 if(!ids.length||cur().parent!==null||mode!==5||lay().hidden)return '';
 const failed=ids.find(i=>lastFailure(state.sessions[i]));
 return '<div class="inlineFlow">'+btn('mode:4',ic('Workflow',13)+'워커 '+ids.length+'명','flatBtn accent')+
  (failed!=null?btn('detail:'+failed,tag(failed)+' · '+esc(flowState(failed))+' ↗','flatBtn gold'):'')+'</div>'
}

function compactPanel(){
 return '<div class="pad compactPanel">'+pane(esc(projects[cur().p]),'<div class="row small" style="padding:2px 6px">'+ic('GitBranch',13)+esc(cur().branch)+'</div>'+
  btn('mode:3',ic('FileCode2',14)+'변경 검토','treeItem')+btn('tool:1',ic('GitBranch',14)+'커밋 이력','treeItem'))+
  pane('승인 대기',btn('inbox',ic('ShieldCheck',14)+pending()+'건 검토','treeItem'))+
  pane('워커',each(children(),i=>btn('direct:'+i,workerBadge(i)+esc(agentLabel(state.sessions[i]))+'<small class="cut end">'+esc(state.sessions[i].name)+'</small>','treeItem',sessionTitle(i))))+'</div>'
}

// Workers share one tab. Its row picks a worker, whose own conversation fills
// the centre. Two of them side by side belong to the main conversation.
const comparing=()=>!desktop.child&&!ui.expanded&&lay().mode===4&&lay().solo===false&&cur().parent===null&&children().length>1;
const stateOf=i=>state.sessions[i].provider?workerState(state.sessions[i]):flowState(i);
function workerMark(i){
 const v=stateOf(i);
 return v==='실행 중'?'<i class="spin" role="img" aria-label="실행 중"></i>':'<small class="'+(v==='실패'?'red':asksUser(v)||/재시도/.test(v)?'gold':'')+'">'+esc(/^(선행 작업|순서) 대기$/.test(v)?'대기':v)+'</small>'
}
const workerPlace=t=>{
 const root=localRoot(t);
 return t.provider?[root?.name,root?t.worktree?t.branch:root.branch:''].filter(Boolean).join(' · '):hosts[t.h]+' · '+t.branch
};
function rankWorkers(ids){
 const rank=i=>asksUser(stateOf(i))?0:lastFailure(state.sessions[i])?1:stateOf(i)==='실행 중'?2:3;
 return ids.slice().sort((a,b)=>rank(a)-rank(b))
}
// The worker looked at last, or the one that needs a look first.
function nextWorker(ids=children()){
 const seen=ui.lastWorker?.[state.sessions[topId()].uid];
 return ids.find(i=>state.sessions[i].uid===seen)??rankWorkers(ids)[0]
}
function openWorkers(){
 const ids=children();
 if(!ids.length)return cur().provider?toast('이 대화에는 워커가 없습니다.'):workerForm();
 if(cur().parent===null)return openSession(nextWorker(ids));
 exitReview();update();focusDraft()
}
function compareWorkers(){
 const ids=children(),main=topId(),l=lay();
 if(ids.length<2)return;
 const first=cur().parent===null?nextWorker(ids):state.current,second=rankWorkers(ids.filter(i=>i!==first))[0];
 (l.peers??={})[state.sessions[main].uid]=[first,second].sort((a,b)=>a-b).map(i=>state.sessions[i].uid);
 if(state.current!==main)openSession(main);
 exitReview();
 (l.widths??={})[l.mode]=l.ratio;
 l.mode=4;l.solo=false;ui.mobileTool=false;update();focusPeer(first)
}
function workerMenu(){
 const i=state.current,t=cur(),anchor=$('[data-go="workerMenu"]');
 skiffMenus.list(anchor,[{label:'변경 검토',icon:'FileDiff',go:'mode:3'},
  !t.provider&&{label:'메인 대화에 결과 참조',icon:'AtSign',run:()=>{openSession(topId());attach(getRef('워커',i))}},
  {label:'작업 중단',icon:'CircleStop',go:'stop',disabled:t.status!=='실행 중',divider:true}].filter(Boolean),{name:tag(i)+' 메뉴',width:210,toggle:true,end:true})
}
function workerSwitch(){
 if(cur().parent===null||desktop.child)return '';
 const ids=children();
 return '<div class="workerSwitch row"><div class="row workerTabs" role="group" aria-label="워커">'+each(ids,i=>{
  const on=i===state.current;
  return btn('session:'+i,'<span class="workerTag">'+tag(i)+'</span><span class="cut">'+esc(state.sessions[i].name)+'</span>'+workerMark(i),selected(on),sessionTitle(i)+' · '+stateOf(i),'aria-pressed="'+on+'"')
 })+'</div>'+(ids.length>1?ib('compare','Columns2','두 워커 나란히 보기','flatIc end',15):'')+btn('workerMenu',ic('Ellipsis',15),'flatIc'+(ids.length>1?'':' end'),'워커 메뉴','aria-haspopup="menu" aria-expanded="false"')+'</div>'
}

function peerIds(){
 const ids=children().filter(i=>i!==state.current),pinned=lay().peers?.[state.sessions[topId()].uid]||[];
 const kept=pinned.map(uid=>ids.find(i=>state.sessions[i].uid===uid)).filter(i=>i!=null);
 return [...new Set([...kept,...rankWorkers(ids)])].slice(0,2)
}
function peerHead(i,slot){
 const t=state.sessions[i],w=tag(i),busy=stateOf(i)==='재시도 중'?'stopRetry:'+i:t.provider&&(running(t)||t.workerWaiting)?'team:stop:'+i:'';
 return '<div class="row peerHead">'+agentMark(t)+'<span class="workerTag">'+w+'</span>'+
  btn('peerSwap:'+slot,'<span class="cut">'+esc(t.name)+'</span>'+ic('ChevronDown',12),'flatBtn',t.name+' · 다른 워커로 바꾸기','aria-haspopup="menu" aria-expanded="false"')+
  '<small class="cut peerEnv">'+esc(workerPlace(t))+'</small><span class="grow"></span>'+workerMark(i)+
  (busy?ib(busy,'Square',w+' 작업 중단','flatIc',11):'')+ib('peerClose:'+i,'X',w+' 닫고 하나만 보기','flatIc',14)+'</div>'
}
function peerHistory(i){
 const t=state.sessions[i],start=Math.max(0,t.messages.length-(ui.historyLimit?.[t.uid]||12)),remaining=chatMemory.offset(t)+start;
 // Requests are answered in the worker's own conversation, which owns them.
 const seen=m=>({...m,activity:(m.activity||[]).filter(a=>!approvalIds.has(a.id))});
 recovery.look(t);
 return (remaining?btn('peerEarlier:'+i,'이전 메시지 '+Math.min(remaining,12)+'개 보기','softBtn earlier'):'')+
  t.messages.slice(start).map((m,k)=>{
   if(recovery.hidden(m))return '';
   const linked=steerRows(m,remaining+k).map(([,html])=>html).join('');
   const line=m.me?
   '<article data-row="'+(remaining+k)+'" class="mine row"><div class="userBlock"><div class="utter">'+esc(m.text||'첨부 자료')+'</div><div class="stamp row">'+recovery.stamp(t,m)+esc(m.time||'')+'</div></div></article>':
   '<article data-row="'+(remaining+k)+'" class="reply'+(m.error?' isWarn':m.streaming?' live':'')+'"><i class="turnNode"></i><div class="col"><div class="row sender">'+agentMark(t,m)+'<b>'+esc(agentLabel(t,m))+'</b>'+recovery.count(m)+'<time>'+esc(m.time||'')+'</time></div>'+
    renderReply(m,liveRuns.get(t.uid)?.activityHint)+(t.provider?agentActivity(seen(m))+changeSummary(m,'peer',restores.head(t,m.runId,m.workspaceChanges?.record)):'')+
    (m.error?(diagnosticText(m)?'<div class="peerError mono">'+esc(diagnosticText(m))+'</div>':'')+btn('jump:'+i+':'+t.messages.indexOf(m),'오류 원문','flatBtn'):'')+recovery.row(t,m,start+k)+'</div></article>';
   return m.streaming?line+linked:linked+line
  }).join('')+
  (asksUser(stateOf(i))?btn('direct:'+i,esc(stateOf(i))+' · 확인하기','bevelBtn peerAsk'):'')+
  (t.messages.length?'':'<p class="small">'+esc(t.assignment||'첫 지시 대기')+'</p>')
}
function peerWaiting(t){
 const copies=Object.keys(t.draftCopies||{}).length;
 const text=[t.refs.length?'첨부 '+t.refs.length:'',queueOf(t).length?'대기열 '+queueOf(t).length:'',copies?'보관한 초안 '+copies:''].filter(Boolean).join(' · ');
 return '<div class="peerWaiting">'+(text?btn('direct:'+state.sessions.indexOf(t),text,'flatBtn','전체 대화에서 보기'):'')+recovery.bar(t)+'</div>'
}
function peerPanel(){
 const ids=peerIds();
 (lay().peers??={})[state.sessions[topId()].uid]=ids.map(i=>state.sessions[i].uid);
 return '<div class="peerArea comparing"><div class="peerStack">'+each(ids,(i,slot)=>{
  const t=state.sessions[i];
  return '<section class="peerPane" data-worker="'+i+'" aria-label="'+esc(sessionTitle(i))+'">'+peerHead(i,slot)+
   '<div class="scroll peerHistory" tabindex="0" data-history="'+i+'">'+peerHistory(i)+'</div>'+peerWaiting(t)+
   '<div class="entry peerEntry row"><textarea rows="1" data-peer="'+i+'" aria-label="'+esc(sessionTitle(i))+'에게 메시지 입력" placeholder="'+tag(i)+'에게 메시지 입력…">'+esc(t.draft)+'</textarea>'+
   addressedSend('peerSend:'+i,i)+'</div></section>'
 })+'</div></div>'
}
function swapPeer(slot){
 const ids=peerIds(),others=children().filter(i=>i!==ids[slot]&&i!==state.current);
 skiffMenus.list($('[data-go="peerSwap:'+slot+'"]'),others.map(i=>({label:tag(i)+' · '+state.sessions[i].name,note:stateOf(i),run:()=>{selectPeer(slot,i);focusPeer(i)}})),{name:'워커 바꾸기',width:300})
}
// A worker moved on while its main conversation or a sibling is open.
const besideCurrent=s=>!!s.parentUid&&[cur().uid,cur().parentUid].includes(s.parentUid);
function refreshWorkers(){
 if(ui.botPage||remoteUI.current()||projectHome())return;
 const row=$('.workerSwitch');
 if(row){
  const box=$('.workerTabs',row),x=box.scrollLeft;
  patchLiveContent(row,workerSwitch());$('.workerTabs').scrollLeft=x
 }
 for(const el of $$('.peerPane')){
  const i=+el.dataset.worker,slot=peerIds().indexOf(i),log=$('.peerHistory',el);
  if(slot<0)return render();
  const end=log.scrollHeight-log.clientHeight-log.scrollTop<3;
  patchLiveContent($('.peerHead',el),peerHead(i,slot));
  patchLiveContent(log,peerHistory(i),true);
  patchLiveContent($('.peerWaiting',el),peerWaiting(state.sessions[i]));
  if(end&&!chatFind.holds())log.scrollTop=log.scrollHeight
 }
 if(lay().mode===4)chatFind.mount()
}

function reviewPanel(){
 const ids=filesForProject(),file=ids.includes(ui.reviewFile)?ui.reviewFile:ids[0];
 return '<div class="pad gitPanel">'+pane('변경 파일 '+ids.length,each(ids,i=>{
  const [path,,lines]=patches[i];
  const adds=lines.filter(x=>x.startsWith('+')).length,dels=lines.filter(x=>x.startsWith('-')).length;
  return btn('reviewFile:'+i,ic('FileCode2',13,'dim')+'<span class="mono cut">'+esc(path)+'</span><span class="end fileStats"><span class="good">+'+adds+'</span><span class="'+(dels?'red':'fg3')+'">-'+dels+'</span></span>'+diffBar(adds,dels),'fileRow'+selected(i===file))
 }),btn('gitHistory',ic('GitBranch',13)+'커밋 이력','flatBtn accent'))+
 (desktop.child||ui.expanded? pane('변경 내용',patch(file),btn('file:'+file,'파일 열기','link')):'')+
 pane('워크트리',each(treeIds(),i=>btn('session:'+i,ic('GitBranch',13,'dim')+'<span class="mono cut">'+esc(state.sessions[i].branch)+'</span>'+(tag(i)?'<span class="end mono fg3" style="font-size:12px">'+tag(i)+'</span>':''),'treeItem'+selected(i===state.current))))+
 (cur().p?'':pane('테스트 로그',runLog(logLines),btn('tool:3','터미널','flatBtn accent')))+'</div>'
}

function summaryPanel(){
 const all=children();
 if(!all.length&&!cur().messages.length){
  const s=cur();
  return `<div class="pad">
   ${pane('작업 환경',field('프로젝트',projects[s.p])+field('실행 호스트',hosts[s.h])+field('에이전트',btn('model',agentMark(s)+esc(agentLabel(s))+ic('ChevronDown',13),'miniBtn'))+field('워크트리',`<span class="mono">${esc(s.branch)}</span>`))}
   ${pane('이전 대화',each(state.sessions,(t,i)=>t.p===s.p&&t.parent===null&&i!==state.current&&t.messages.length?btn('session:'+i,ic('MessageSquare',13,'dim')+'<span class="cut">'+esc(t.name)+'</span>'+ic('ArrowUpRight',13,'end dim'),'treeItem',t.name):''),ib('search','Search','이전 대화 검색','flatIc',13))}
   ${pane('워커',btn('worker',ic('Plus',13)+'워커 추가','softBtn'))}
  </div>`
 }
 const serverName=resources()['서버'][0]||'로컬';
 const isSkiff=cur().p===1;
 const level=isSkiff?'INFO':'WARN';
 const latest=isSkiff?'200 GET /search':'timeout 2/3';
 return `<div class="summaryWrap">
  <div class="summaryScroll">
   ${focusPanel(all)}
   <section class="inspBlock">
    <div class="blkHead"><span>변경 파일</span><span class="mono fg3">${filesForProject().slice(0,3).length}</span>${btn('tool:1','Git ›','flatBtn end','Git 이력')}</div>
    ${changeList()}
   </section>
  </div>
  <div class="termDrawer">
   <span class="accent">›_</span>
   <span class="fg3">${esc(serverName)}</span>
   <span class="${level==='WARN'?'gold':'good'}">${level}</span>
   <span class="cut fg2">${esc(latest)}</span>
   ${btn('devLog','열기 ↗','flatBtn end','터미널 열기')}
  </div>
 </div>`
}

function workerEvents(i){
 const s=state.sessions[i];
 const logs=s.run?.source==='demo'&&s.uid==='session-'+i?workerLogs[i]||[]:[];
 return logs.concat(state.sessions[i].messages.slice(logs.length?4:0).map(m=>m.text||'첨부 자료 전달'))
}
function workerDetail(i){
 const t=state.sessions[i];
 return `<div class="pad">
  ${pane(esc(t.name),`<div class="row">${logo(i)} <span>${esc(agentLabel(t))}</span><span class="end">${flag(flowState(i))}</span></div>
  <p class="small mono" style="margin:6px 0 8px">${ic('GitBranch',12)} ${esc(t.branch)}</p>
  ${t.roleProfile?projectRoles.detail(t):''}
  <div class="row wrap">${failureMessage(t)?btn(failureLink(i),'오류 원문','flatBtn gold'):''}${btn('direct:'+i,tag(i)+'에게 지시 ↗','bevelBtn')+btn('refWorker:'+i,ic('AtSign',13)+'결과 참조','flatBtn')}</div>`,ib('backDetail','X','상세 닫기','flatIc',13))}
  ${pane('최근 응답',`<p>${esc(t.messages.filter(m=>!m.me).at(-1)?.text||'아직 응답이 없습니다.')}</p>`)}
  ${pane('실행 기록',runLog(workerEvents(i).length?workerEvents(i):[t.status]))}
  ${t.messages.some(m=>m.patch!=null)?pane('변경 내용',patch(t.messages.findLast(m=>m.patch!=null).patch)):''}
 </div>`
}
function flowPath(){
 const ids=children(),linked=new Set(),edges=[];
 const node=i=>btn('detail:'+i,workerBadge(i)+'<span class="cut">'+esc(state.sessions[i].name)+'</span>',flowState(i)!==state.sessions[i].status?'flowHot':'',sessionTitle(i));
 for(const i of ids)for(const uid of state.sessions[i].dependsOn||[]){
  const from=ids.find(id=>state.sessions[id].uid===uid);
  if(from==null||from===i)continue;
  linked.add(from);linked.add(i);
  edges.push('<div class="row">'+node(from)+ic('ArrowRight',13)+node(i)+'</div>')
 }
 const other=ids.filter(i=>!linked.has(i));
 return ids.length?'<div class="flowPath">'+edges.join('')+(other.length?'<div class="row small">'+each(other,node)+'별도 진행</div>':'')+'</div>':''
}
function workerTile(i){
 const t=state.sessions[i],last=failureMessage(t),failed=lastFailure(t);
 const status=flowState(i),current=i===state.current;
 const events=workerEvents(i);
 const latest=failed?(last?.text||'작업 실패'):t.status==='중단'?'작업 중단':events.at(-1)||'첫 지시 대기';
 const key='log-'+t.uid+'-'+(failed?'error-'+(last?.eventId||t.messages.length):'normal');
 const name=esc(sessionTitle(i)),open=state.folds[key]??failed;
 return `<article class="tile box${current?' currentTile':''}${failed?' tileError':''}" data-worker-id="${i}">
  ${btn('detail:'+i,workerBadge(i)+'<strong class="grow cut">'+esc(t.name)+'</strong>'+flag(status),'tileBody row',sessionTitle(i)+' 상세 · '+status,current?'aria-current="true"':'')}
  <details class="workerEvents" data-fold="${esc(key)}" ${failed?'data-auto-open':''} ${open?'open':''}>
  <summary title="${esc(latest)}" aria-label="${name} 실행 기록 · ${esc(latest)}">${ic('ChevronRight',12,'caret')}<span class="cut">${esc(latest)}</span></summary>
  <div class="eventBody">
  ${failed&&last?runLog([last.text,diagnosticText(last),last.diagnostic?.location].filter(Boolean)):runLog(events.length?events:['아직 실행 기록이 없어요.'])}
  ${failed&&last?btn(failureLink(i),'오류 원문 보기 ↗','link'):''}
  </div></details>
  <div class="row tileActions">${agentMark(t)}<small>${esc(agentLabel(t))}</small>${ic('GitBranch',12,'dim')}<small class="cut grow mono">${esc(t.branch)}</small>
  ${btn('direct:'+i,tag(i)+'에게 지시 ↗','link',sessionTitle(i)+'에게 직접 지시')}</div></article>`
}
function tilesPanel(){
 const ids=children();
 return `<div class="pad flowPanel">${label('워커 '+badge(ids.length),btn('worker',ic('Plus',13)+'워커 추가','miniBtn'))}
  ${flowPath()}<div class="tiles">${each(ids,workerTile)}</div>
  ${!ids.length?'<p class="small">워커 추가로 이 세션에 작업을 배정할 수 있어요.</p>':''}
  ${cur().parent===null?'':pane('상위 대화',linked(topId()))}</div>`
}
function gitPanel(){
 const repo=ui.repo+(cur().p?3:0),list=repoCommits[repo];
 if(!list.includes(ui.commit))ui.commit=list[0];
 const c=commits[ui.commit],n=list.length;
 return `<div class="pad gitPanel">
  ${lay().mode===3?btn('mode:3',ic('ChevronLeft',13)+'변경 파일로 돌아가기','flatBtn accent'):''}
  ${pane('커밋 히스토리',`<div class="row">${btn('repo',ic('FolderGit2',14)+repos[cur().p][ui.repo]+ic('ChevronDown',12),'softBtn')}<span class="small end">읽기 전용</span></div>
  <div class="graph box">
  <svg width="38" height="${n*53}" aria-hidden="true"><path d="M10 26V${53*n}" stroke="var(--tone)" fill="none" stroke-width="1.6"/>${n>3?'<path d="M10 26 C10 53 28 53 28 79V132 C28 159 10 159 10 185" stroke="var(--blue)" fill="none" stroke-width="1.6"/>':''}
  ${each(list,(a,j)=>`<circle cx="${j===1||j===2?28:10}" cy="${26+j*53}" r="${a===ui.commit?5:4}" fill="var(--${j===1||j===2?'blue':'tone'})" stroke="var(--base)"/>`)}</svg>
  ${each(list,i=>btn('commit:'+i,`<span class="cut">${commits[i][0]}</span><span class="row small">${commits[i][1]} · ${commits[i][2]}<code class="end">${commits[i][3]}</code></span>`,'commit'+selected(i===ui.commit)))}</div>`)}
  ${pane('커밋 상세',`<p>${c[0]}</p><div class="small mono">${c[1]} · ${c[2]} · ${c[3]}</div>${patch(c[4])}
  ${btn('commitRef',ic('AtSign',14)+'커밋 참조','softBtn')}`)}
 </div>`
}
function filesPanel(){
 const f=filesForProject(); if(!f.includes(ui.file))ui.file=f[0];
 return `<div class="pad filesPanel">${pane('프로젝트 파일',each(f,i=>{
  const [path,,lines]=patches[i];
  const adds=lines.filter(x=>x.startsWith('+')).length,dels=lines.filter(x=>x.startsWith('-')).length;
  return btn('file:'+i,ic('FileCode2',13,'dim')+`<span class="mono cut">${esc(path)}</span><span class="end fileStats"><span class="good">+${adds}</span><span class="${dels?'red':'fg3'}">-${dels}</span></span>`,'fileRow'+selected(ui.file===i))
 }))}
 ${pane('변경 내용',patch(ui.file)+btn('fileRef',ic('Paperclip',14)+'파일 참조','softBtn'))}</div>`
}
const tables=['deployments','services','orders','projects','sessions'];
const datasets=[
 [['id','tag','status'],[128,'v2.4.1','testing'],[127,'v2.4.0','success'],[126,'v2.3.9','rollback'],[125,'v2.3.8','success']],
 [['id','name','port'],[1,'api',8080],[2,'web',3000],[3,'db',5432]],
 [['id','amount','state'],[501,32900,'paid'],[500,21900,'cancelled'],[499,8900,'paid']],
 [['id','name','repos'],[1,'Skiff',2],[2,'Notes',1]],
 [['id','agent','scope'],[21,'Codex','session'],[22,'agy','project']]
];
function shapes(strokes){
 return each(strokes,s=>{
  const [[x,y]]=s.xy,[a,b]=s.xy.at(-1);
  const attrs=`stroke="${s.color}" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round" fill="none" vector-effect="non-scaling-stroke"`;
  if(s.type==='box')return `<rect x="${Math.min(x,a)}" y="${Math.min(y,b)}" width="${Math.abs(a-x)}" height="${Math.abs(b-y)}" ${attrs}/>`;
  if(s.type==='arrow'){
   const angle=Math.atan2(b-y,a-x),pt=d=>[a-35*Math.cos(angle+d),b-35*Math.sin(angle+d)];
   return `<polyline points="${[[x,y],[a,b],pt(.52),[a,b],pt(-.52)].join(' ')}" ${attrs}/>`
  }
  return `<polyline points="${s.xy.join(' ')}" ${attrs}/>`
 })
}
function previewPage(strokes,active=false){
 const skiff=cur().p===1;
 const metrics=skiff?[['세션','12'],['검색 성공률','99.1%'],['평균 응답','42 ms']]:[['현재 버전','v2.4.1'],['성공률','98.7%'],['평균 응답','142 ms']];
 const records=skiff?[['세션 검색','정상','good'],['프로젝트 검색','정상','good'],['인덱스 갱신','진행 중','accent']]:[['v2.4.1','검증 중','accent'],['v2.4.0','성공','good'],['v2.3.9','이전 버전 복구','gold']];
 return `<div class="webpage">
  <div class="row webhead">${ic('Layers',18,'accent')}${projects[cur().p]} <span class="end small">개발 서버</span></div>
  <h2>${skiff?'검색 현황':'배포 현황'}</h2>
  <div class="metrics">${each(metrics,a=>`<div><small>${a[0]}</small><strong>${a[1]}</strong></div>`)}</div>
  <div class="row"><b>응답 시간</b><small class="end">최근 7일</small></div>
  <svg viewBox="0 0 440 132" class="plot" preserveAspectRatio="none" aria-label="최근 7일 응답 시간 추이">
  <path d="M0 22H440M0 54H440M0 86H440M0 118H440" stroke="var(--border)"/>
  <path d="M0 86 73 65 146 72 220 34 293 46 367 80 440 68V119H0Z" fill="var(--sel)"/>
  <path d="M0 86 73 65 146 72 220 34 293 46 367 80 440 68" fill="none" stroke="var(--tone)" stroke-width="2.5"/>
  <circle cx="220" cy="34" r="4" fill="var(--tone)"/></svg>
  <div class="row spread small">12.10 <span>12.13</span> 12.16</div>
  ${pane(skiff?'검색 서비스':'배포 이력',each(records,(a,i)=>`<div class="row webrow">${ic(skiff?'Search':'GitBranch',13)}${a[0]}<span class="small">${['15:24','14:37','11:42'][i]}</span><span class="end ${a[2]}">${a[1]}</span></div>`))}
  <svg viewBox="0 0 1000 1000" class="ink ${active?'drawing':''}" preserveAspectRatio="none" aria-label="펜 마킹">${shapes(strokes)}</svg></div>`
}
function webPanel(){
 if(toolSurface.live()&&browserComputer.selected())return '<div class="pagePanel col">'+browserComputer.panel()+'</div>';
 const live=toolSurface.live();
 if(live&&(!cur().uid||ui.webExample!==cur().uid))return toolSurface.browser();
 return `<div class="pad">
  ${live?'<div class="row serviceHead">'+btn('webIndex',ic('ChevronLeft',13)+'웹 연결','flatBtn')+'<small>마킹 예시</small></div>':hostTools.shortcut('browser')}
  <div class="row address">${ic('Globe',14)}<span class="cut mono">${cur().p?'dev.skiff.local/search':'dev.harbor.local/deployments'}</span>${ib('webWidth',ui.width?'Monitor':'Smartphone','미리보기 너비 전환','flatIc end',14)}</div>
  <div class="row wrap drawingBar">
  ${each([['pen','PenLine','펜'],['box','Square','사각형'],['arrow','ArrowUpRight','화살표']],([p,ico,t])=>ib('draw:'+p,ico,t,'flatIc'+selected(ui.mark&&ui.pen===p),14))}
  <input type="color" value="${ui.ink}" id="penColor" aria-label="펜 색상">
  <i class="sep"></i>${ib('undo','Undo2','실행 취소','flatIc',14)+ib('redo','Redo2','다시 실행','flatIc',14)+ib('erase','Trash2','모두 지우기','flatIc',14)}
  ${ui.previousTool?btn('cancelMark','취소','link'):''}${live?'':btn('capture',ic('Camera',14)+'대화에 첨부','primary act end')}
  </div>
  <div class="${ui.width?'phone':''}">${previewPage(ui.strokes,ui.mark)}</div>
  <p class="small">${ui.mark?'표시할 곳을 드래그하세요.':'펜이나 도형을 선택해 화면에 표시하세요.'} · 데모 페이지</p>
 </div>`
}
// When a narrow panel shows tabs as icons, the same tabs by name.
function toolMenu(){
 const anchor=document.activeElement?.closest?.('[data-go="toolList"]')||$$('[data-go="toolList"]').find(b=>b.offsetWidth);
 if(!anchor)return;
 const work=anchor.closest('.work'),ids=$$('[data-tab]',work).map(b=>+b.dataset.tab);
 skiffMenus.list(anchor,ids.map(i=>({go:'tool:'+i,label:toolNames[i],icon:toolIcons[i]})),{
  name:'도구 탭',width:190,selected:ids.indexOf(+work.dataset.active)
 })
}
function toolMachine(host='',offline=false,peer=''){
 const name=host||remoteUI.machine(),title='실행 컴퓨터 · '+name+(offline?' · 연결 끊김':'');
 return '<span class="toolMachine row '+(offline?'gold':'')+'" data-peer="'+esc(peer)+'"'+(offline?' data-offline':'')+' title="'+esc(title)+'" aria-label="'+esc(title)+'">'+ic(offline?'Wifi':(host||!mac?'Monitor':'Laptop'),14)+'<span class="cut">'+esc(name)+'</span></span>'
}
// An independently selected computer keeps its own place above the tool.
function toolPlace({host='',offline=false,peer='',synced='',go='',network=false}){
 const body=toolMachine(host,offline,peer)+(offline?'<small class="end cut">연결 끊김'+(synced?' · 마지막 동기화 '+esc(synced):'')+'</small>':network?'<small>경유</small>':'')+(go?ic('ChevronDown',12,offline?'':'end'):'');
 return go?btn(go,body,'toolPlace browserComputer'+(offline?' gold':''),network?'주소 조회와 웹 접속은 선택한 컴퓨터에서 하고 화면은 이 기기에서 표시합니다.':'실행 컴퓨터 바꾸기'):'<div class="toolPlace row'+(offline?' gold':'')+'">'+body+'</div>'
}
// One row for everything a tool can start with: connections, shells, databases.
function toolRow(go,icon,name,note='',{warn=false,off='',tip=''}={}){
 return btn(go,ic(icon,15)+'<span class="cut grow">'+esc(name)+'</span>'+(note?'<small class="cut'+(warn?' gold':'')+'">'+esc(note)+'</small>':''),'toolRow start',tip||name,off?'disabled':'')
}
const toolKind=i=>({2:'browser',3:'shell',4:'sql'})[i];
function toolMore(){
 const all=$$('[data-go="toolMore"]'),anchor=all.find(b=>b===document.activeElement)||all.find(b=>b.offsetWidth);
 if(!anchor)return;
 const work=anchor.closest('.work'),i=+work.dataset.active,kind=toolKind(i),side=work.dataset.side;
 const items=cur().provider&&kind?[{label:'실행 컴퓨터',icon:'Monitor',note:browserComputer.selected(kind)?.host||remoteUI.machine(),go:'webComputer:choose:'+kind}]:[];
 if(desktop.enabled){
  if(!toolSurface.mainOnly(i))items.push({label:'새 창으로 분리',icon:'ExternalLink',hint:displayKey('Ctrl+Shift+D'),go:'detach'});
  items.push({label:'탭 배치…',icon:'PanelsTopLeft',go:'dockMenu'})
 }
 if(side&&new Set(desktop.tabs().map(sideOf)).size>1)items.push({label:'이 분할을 다른 패널에 합치기',icon:'X',go:'collapse:'+side});
 skiffMenus.list(anchor,items,{name:'패널 메뉴',width:236,choice:true,end:true})
}
function toolTab(i,action,on,attrs='',reason=''){
 return btn(action,ic(toolIcons[i],13)+'<span>'+toolNames[i]+'</span>',selected(on),reason||toolNames[i],
  'data-tool-index="'+i+'" aria-pressed="'+on+'" '+attrs+(reason?' disabled':''))
}
function toolsPanel(tabs=lay().order,active=lay().tool,side=''){
 const l=lay(),kind=toolKind(active),pin=cur().provider&&kind&&browserComputer.selected(kind);
 return `<aside class="work col" data-zone="tools" data-side="${side}" data-active="${active}">
  <div class="toolHead row">
  <div class="toolContext row">${ic('Folder',14,'accent')}<b class="cut">${esc(workspaceLabel(cur()))}</b><span class="small cut">${esc(cur().provider?'':toolHost())}</span></div>
  <span class="toolCaption row">${ic(toolIcons[active],14)}${toolNames[active]}</span>
  ${cur().provider&&!pin?(kind?browserComputer.button('',false,kind):toolMachine()):''}
  <span class="grip" draggable="true" data-grip="tools" title="끌어서 패널 이동">${ic('GripVertical',13,'dim')}</span>
  <div class="tools row">${each(tabs,i=>toolTab(i,'tool:'+i,active===i,'draggable="'+!desktop.enabled+'" data-tab="'+i+'"'))}</div>
  ${btn('toolList',ic('LayoutList',13),'flatIc toolList','탭 목록','aria-haspopup="listbox"')}
  ${!desktop.child&&(cur().provider||desktop.enabled)?btn('toolMore',ic('Ellipsis',15),'flatIc','패널 메뉴','aria-haspopup="menu" aria-expanded="false"'):''}
  ${btn('expandTool','','expandTool flatIc','도구 전체 화면')}${toolTray.close()}</div>
  ${pin?browserComputer.button('',false,kind):''}
  <div class="scroll workBody">${cur().provider&&kind&&active!==2&&browserComputer.selected(kind)?browserComputer.panel(kind):cur().provider&&active===1?(lay().mode===3&&!desktop.child&&!ui.expanded?reviewView.side():gitView.slot()):cur().localId&&active===5?projectFiles(cur()):cur().provider&&active===0?'<div class="pad liveInspector"></div>':ui.detail!==null&&active===0?workerDetail(ui.detail):[[summaryPanel,tilesPanel,summaryPanel,summaryPanel,summaryPanel,compactPanel][l.mode],l.mode===3&&!ui.showHistory?reviewPanel:gitPanel,webPanel,termPanel,dbPanel,filesPanel][active]()}</div>
 </aside>`
}
