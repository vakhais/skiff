'use strict';
const filesForProject=()=>cur().p?[6,7]:[0,1,2,3,4,5];
const logLines=['15:24:06  INFO   v2.4.1 deployed','15:24:08  200    GET /health','15:24:10  INFO   inject delay 8s','15:24:15  WARN   timeout 1/3','15:24:20  WARN   timeout 2/3'];
const runLog=logs=>`<div class="logs">${each(logs,x=>`<div class="${x.includes('WARN')||x.includes('…')?'gold':x.startsWith('✓')||x.includes('200')?'good':x.startsWith('$')?'blue':''}">${esc(x)}</div>`)}</div>`;
const workerBadge=i=>`<b class="workerId" data-worker="${tag(i)}">${tag(i)}</b>`;
// The seed records describe a single example run. Never infer dependencies by tile position.
function lastFailure(s){
 const last=s.messages.at(-1);
 return last?.error||s.status==='실패'
}
function flowState(i){
 const s=state.sessions[i];
 if(i===2&&s.status==='실행 중'&&s.messages.at(-1)?.error)return '태그 불일치 · 재시도 중';
 if(lastFailure(s)&&s.status==='실행 중')return '오류 확인 필요';
 if(i===4&&s.status==='대기'&&state.sessions[2].status!=='완료')return 'W2 검증 대기';
 return s.status
}
function focusPanel(ids){
 const alerts=ids.filter(id=>lastFailure(state.sessions[id])||flowState(id)!==state.sessions[id].status||['실패','중단','승인 대기'].includes(state.sessions[id].status));
 const requests=state.approvals.map((r,i)=>({r,i})).filter(({r})=>r.status==='대기'&&state.sessions[r.sid].p===cur().p);
 const retry=alerts.includes(2)&&flowState(2).includes('재시도');
 return pane('확인할 작업',`
 ${retry?`<div class="retry">
 <div class="row">${workerBadge(2)}<b>롤백 테스트</b><span class="end gold row">${ic('RefreshCw',14)}재시도 중</span></div>
 <p>복구된 태그가 예상과 달라요.</p>
 <div class="versions"><span>예상 <code class="good">v2.4.0</code></span>${ic('ArrowRight',15)}<span>실제 <code class="red">v2.4.1</code></span></div>
 ${btn('jump:2:3',ic('FileCode2',15)+'오류 원문','link')}${btn('direct:2','W2에게 지시'+ic('ArrowUpRight',14),'softBtn')}
 </div>`:''}
 ${each(alerts.filter(id=>!retry||id!==2),id=>btn('detail:'+id,workerBadge(id)+'<span class="cut">'+esc(state.sessions[id].name)+'</span><small class="end">'+flowState(id)+'</small>'+ic('ChevronRight',14),'workerRow'))}
 ${alerts.length?'':'<p class="small">현재 확인이 필요한 워커가 없어요.</p>'}
 <div class="row small flowSummary">${ids.length}개 워커 · 완료 ${ids.filter(i=>state.sessions[i].status==='완료').length}${btn('mode:1','작업 흐름 보기'+ic('ArrowUpRight',14),'link end')}</div>`,ib('worker','Plus','워커 추가'))+
 (requests.length?pane('승인 대기 '+badge(requests.length),each(requests,({r,i})=>btn('review:'+i,ic(r.kind?'ShieldCheck':'GitMerge',17,'gold')+'<span class="grow cut">'+esc(r.title)+'<small class="cut">'+esc(reviewType(r)==='scope'?'지시 범위 밖 · '+r.target:r.desc)+'</small></span>검토'+ic('ChevronRight',14),'reviewRow'))):'')
}
const changeList=()=>each(filesForProject().slice(0,3),i=>btn('file:'+i,ic('FileCode2',15,'dim')+`<span class="cut">${patches[i][0]}</span><span class="end good">+${patches[i][2].filter(x=>x.startsWith('+')).length}</span><span class="red">−${patches[i][2].filter(x=>x.startsWith('-')).length}</span>`,'fileRow'));
function summaryPanel(){
 const all=children();
 if(!all.length&&!cur().messages.length){
  const s=cur();
  return `<div class="pad">
  ${pane('작업 환경',field('프로젝트',projects[s.p])+field('실행 호스트',hosts[s.h])+field('에이전트',btn('model',models[s.model]+ic('ChevronDown',14),'miniBtn'))+field('워크트리',esc(s.branch)))}
  ${pane('이전 대화',each(state.sessions,(t,i)=>t.p===s.p&&t.parent===null&&i!==state.current&&t.messages.length?btn('session:'+i,ic('MessageSquare',15,'dim')+'<span class="cut">'+esc(t.name)+'</span>'+ic('ArrowUpRight',14,'end dim'),'treeItem',t.name):''),ib('search','Search','이전 대화 검색'))}
  ${pane('워커',btn('worker',ic('Plus',15)+'워커 추가','softBtn'))}
  </div>`
 }
 return `<div class="pad">
 ${focusPanel(all)}
 ${pane('변경 파일',changeList(),btn('tool:1','Git 이력 '+ic('ArrowUpRight',13),'link'))}
 ${pane('터미널',`<div class="box"><div class="row codeHeader">${ic('Terminal',14,'accent')}${esc(resources()['서버'][0]||'로컬')} · 이전 로그 ${ib('devLog','Maximize2','터미널 열기','end',13)}</div>${runLog(cur().p?['12:20:06  INFO   index ready','12:20:09  INFO   12 sessions','12:20:10  200    GET /search']:logLines.slice(-3))}</div>`)}
 </div>`
}
function workerEvents(i){
 const logs=workerLogs[i]||[];
 return logs.concat(state.sessions[i].messages.slice(logs.length?4:0).map(m=>m.text||'첨부 자료 전달'))
}
function workerDetail(i){
 const t=state.sessions[i];
 return `<div class="pad">
 ${pane(esc(t.name),`<div class="row">${logo(i)} ${models[t.model]}<span class="end">${flag(flowState(i))}</span></div>
 <p class="mutetext">${ic('GitBranch',13)} ${esc(t.branch)}</p>
 <div class="row wrap">${i===2?btn('jump:2:3','오류 원문','link'):''}${btn('direct:'+i,tag(i)+'에게 지시 '+ic('ArrowUpRight'),'primary act')+btn('refWorker:'+i,ic('AtSign',14)+'결과 참조','softBtn')}</div>`,ib('backDetail','X','상세 닫기'))}
 ${pane('최근 응답',`<p>${esc(t.messages.filter(m=>!m.me).at(-1)?.text||'아직 응답이 없습니다.')}</p>`)}
 ${pane('실행 기록',runLog(workerEvents(i).length?workerEvents(i):[t.status]))}
 ${t.messages.some(m=>m.patch!=null)?pane('변경 내용',patch(t.messages.findLast(m=>m.patch!=null).patch)):''}
 </div>`
}
function flowPath(){
 const ids=children(),chain=topId()===0?[1,2,4]:[];
 const independent=ids.filter(id=>!chain.includes(id));
 const node=i=>btn('detail:'+i,workerBadge(i)+'<span class="cut">'+esc(['','배포','검증','화면','리뷰'][i]||state.sessions[i].name)+'</span>',flowState(i)!==state.sessions[i].status?'flowHot':'',sessionTitle(i));
 if(!ids.length)return '';
 return `<div class="flowPath">
 ${chain.length?'<div class="row">'+chain.map(node).join(ic('ArrowRight',14))+'</div>':''}
 ${independent.length?'<div class="row small">'+each(independent,node)+'별도 진행</div>':''}</div>`
}
function workerTile(i){
 const t=state.sessions[i],last=t.messages.at(-1),failed=lastFailure(t);
 const status=flowState(i),current=i===state.current;
 const events=workerEvents(i);
 const latest=failed?(last?.text||'작업 실패'):t.status==='중단'?'작업 중단':events.at(-1)||'첫 지시 대기';
 const key='log-'+t.uid+'-'+(failed?'error-'+t.messages.length:'normal');
 const name=esc(sessionTitle(i)),open=state.folds[key]??failed;
 return `<article class="tile box${current?' currentTile':''}${failed?' tileError':''}" data-worker-id="${i}">
 ${btn('detail:'+i,workerBadge(i)+'<strong class="grow cut">'+esc(t.name)+'</strong>'+flag(status),'tileBody row',sessionTitle(i)+' 상세 · '+status,current?'aria-current="true"':'')}
 <details class="workerEvents" data-fold="${key}" ${open?'open':''}>
 <summary title="${esc(latest)}" aria-label="${name} 실행 기록 · ${esc(latest)}">${ic('ChevronRight',13,'caret')}<span class="cut">${esc(latest)}</span></summary>
 <div class="eventBody">
 ${i===2&&failed?'<div class="red">restore_on_timeout · tests/rollback.rs:45</div><div>예상 v2.4.0 → 실제 v2.4.1</div>':runLog(events.length?events:['아직 실행 기록이 없어요.'])}
 ${failed&&last?btn('jump:'+i+':'+(t.messages.length-1),'오류 원문 보기'+ic('ArrowUpRight',13),'link'):''}
 </div></details>
 <div class="row tileActions"><small>${models[t.model]}</small>${ic('GitBranch',12,'dim')}<small class="cut grow">${esc(t.branch)}</small>
 ${btn('direct:'+i,tag(i)+'에게 지시'+ic('ArrowUpRight',13),'link',sessionTitle(i)+'에게 직접 지시')}</div></article>`
}
function tilesPanel(){
 const ids=children();
 return `<div class="pad flowPanel">${label('워커 '+badge(ids.length),btn('worker',ic('Plus',14)+'워커 추가','miniBtn'))}
 ${flowPath()}<div class="tiles">${each(ids,workerTile)}</div>
 ${!ids.length?'<p class="small">워커 추가로 이 세션에 작업을 배정할 수 있어요.</p>':''}
 ${cur().parent===null?'':pane('상위 대화',linked(topId()))}</div>`
}
function gitPanel(){
 const repo=ui.repo+(cur().p?3:0),list=repoCommits[repo];
 if(!list.includes(ui.commit))ui.commit=list[0];
 const c=commits[ui.commit],n=list.length;
 return `<div class="pad gitPanel">
 ${pane('커밋 히스토리',`<div class="row">${btn('repo',ic('FolderGit2')+repos[cur().p][ui.repo]+ic('ChevronDown',13),'softBtn')}<span class="small end">읽기 전용</span></div>
 <div class="graph box">
 <svg width="38" height="${n*53}" aria-hidden="true"><path d="M10 26V${53*n}" stroke="var(--tone)" fill="none" stroke-width="1.6"/>${n>3?'<path d="M10 26 C10 53 28 53 28 79V132 C28 159 10 159 10 185" stroke="var(--blue)" fill="none" stroke-width="1.6"/>':''}
 ${each(list,(a,j)=>`<circle cx="${j===1||j===2?28:10}" cy="${26+j*53}" r="${a===ui.commit?5:4}" fill="var(--${j===1||j===2?'blue':'tone'})" stroke="var(--base)"/>`)}</svg>
 ${each(list,i=>btn('commit:'+i,`<span class="cut">${commits[i][0]}</span><span class="row small">${commits[i][1]} · ${commits[i][2]}<code class="end">${commits[i][3]}</code></span>`,'commit'+selected(i===ui.commit)))}</div>`)}
 ${pane('커밋 상세',`<p>${c[0]}</p><div class="small">${c[1]} · ${c[2]} · ${c[3]}</div>${patch(c[4])}
 ${btn('commitRef',ic('AtSign',15)+'커밋 참조','softBtn')}`)}
 </div>`
}
function filesPanel(){
 const f=filesForProject(); if(!f.includes(ui.file))ui.file=f[0];
 return `<div class="pad filesPanel">${pane('프로젝트 파일',each(f,i=>btn('file:'+i,ic('FileCode2')+patches[i][0],'fileRow'+selected(ui.file===i))))}
 ${pane('변경 내용',patch(ui.file)+btn('fileRef',ic('Paperclip')+'파일 참조','softBtn'))}</div>`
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
 <div class="row webhead">${ic('Layers',19,'accent')}${projects[cur().p]} <span class="end small">개발 서버</span></div>
 <h2>${skiff?'검색 현황':'배포 현황'}</h2>
 <div class="metrics">${each(metrics,a=>`<div><small>${a[0]}</small><strong>${a[1]}</strong></div>`)}</div>
 <div class="row"><b>응답 시간</b><small class="end">최근 7일</small></div>
 <svg viewBox="0 0 440 132" class="plot" preserveAspectRatio="none" aria-label="최근 7일 응답 시간 추이">
 <path d="M0 22H440M0 54H440M0 86H440M0 118H440" stroke="var(--line)"/>
 <path d="M0 86 73 65 146 72 220 34 293 46 367 80 440 68V119H0Z" fill="var(--sel)"/>
 <path d="M0 86 73 65 146 72 220 34 293 46 367 80 440 68" fill="none" stroke="var(--tone)" stroke-width="2.5"/>
 <circle cx="220" cy="34" r="4" fill="var(--tone)"/></svg>
 <div class="row spread small">12.10 <span>12.13</span> 12.16</div>
 ${pane(skiff?'검색 서비스':'배포 이력',each(records,(a,i)=>`<div class="row webrow">${ic(skiff?'Search':'GitBranch',13)}${a[0]}<span class="small">${['15:24','14:37','11:42'][i]}</span><span class="end ${a[2]}">${a[1]}</span></div>`))}
 <svg viewBox="0 0 1000 1000" class="ink ${active?'drawing':''}" preserveAspectRatio="none" aria-label="펜 마킹">${shapes(strokes)}</svg></div>`
}
function webPanel(){
 return `<div class="pad">
 <div class="row address">${ic('Globe',15)}<span class="cut">${cur().p?'dev.skiff.local/search':'dev.harbor.local/deployments'}</span>${ib('webWidth',ui.width?'Monitor':'Smartphone','미리보기 너비 전환','end')}</div>
 <div class="row wrap drawingBar">
 ${each([['pen','PenLine','펜'],['box','Square','사각형'],['arrow','ArrowUpRight','화살표']],([p,ico,t])=>ib('draw:'+p,ico,t,selected(ui.mark&&ui.pen===p)))}
 <input type="color" value="${ui.ink}" id="penColor" aria-label="펜 색상">
 <i class="sep"></i>${ib('undo','Undo2','실행 취소')+ib('redo','Redo2','다시 실행')+ib('erase','Trash2','모두 지우기')}
 ${ui.previousTool?btn('cancelMark','취소','link'):''}${btn('capture',ic('Camera',15)+'대화에 첨부','primary act end')}
 </div>
 <div class="${ui.width?'phone':''}">${previewPage(ui.strokes,ui.mark)}</div>
 <p class="small">${ui.mark?'표시할 곳을 드래그하세요.':'펜이나 도형을 선택해 화면에 표시하세요.'} · 데모 페이지</p>
 </div>`
}
function toolsPanel(tabs=lay().order,active=lay().tool,side=''){
 const l=lay();
 return `<aside class="work col" data-zone="tools" data-side="${side}" data-active="${active}">
 <div class="toolHead row">
 <div class="toolContext row">${ic('Folder',16,'accent')}<b>${esc(projects[cur().p])}</b><span class="small cut">${esc(hosts[cur().h])}</span></div>
 <span class="grip" draggable="true" data-grip="tools" title="끌어서 패널 이동">${ic('GripVertical',15,'dim')}</span>
 <div class="tools row">${each(tabs,i=>btn('tool:'+i,ic(toolIcons[i],15)+`<span>${toolNames[i]}</span>`,selected(active===i),toolNames[i],'draggable="'+!desktop.enabled+'" data-tab="'+i+'"'))}</div>
 ${desktop.enabled&&!desktop.child?ib('detach','ExternalLink','현재 탭 분리 · Ctrl + Shift + D','detach')+ib('dockMenu','ChevronDown','탭 배치 및 창 관리','dockOptions'):''}
 ${btn('expandTool','','expandTool icon','도구 전체 화면')}
 ${ib(side?'collapse:'+side:'collapse','X','패널 닫기','',15)}</div>
 <div class="scroll workBody">${ui.detail!==null&&active===0?workerDetail(ui.detail):[l.mode===1?tilesPanel:summaryPanel,gitPanel,webPanel,termPanel,dbPanel,filesPanel][active]()}</div>
 </aside>`
}
