'use strict';
// Native selection tokens and unapproved diffs live only for this app instance.
let localRoots=[];
const pickedFiles=new Map(),reviewIds=new Set(),planSessions=new Set(),approvalIds=new Set(),questionDrafts=new Map();
// Each conversation picks a mode in the composer: 0 read, 1 propose, then the
// agent tiers 2 ask, 3 accept edits, 4 Codex reviewer, 5 full access.
// It stays until changed, starts from the project's last choice and never
// exceeds the project ceiling.
const sessionModes=new Map(),projectModes=new Map();
const modeOf=s=>Math.min(sessionModes.get(s.uid)??projectModes.get(s.localId)??0,localRoot(s)?.level||0);
function setMode(s,n){sessionModes.set(s.uid,n);projectModes.set(s.localId,n)}
const agentOn=s=>!!s.localId&&modeOf(s)>=2;
const sourceApi=(name,args)=>window.__TAURI__.core.invoke(name,args);
const localRoot=s=>localRoots.find(r=>r.id===s.localId);
async function refreshRoots(){
 if(!desktop.enabled||desktop.child)return;
 localRoots=await sourceApi('local_projects',{action:'list',id:null})
}
function localTree(){
 if(!desktop.enabled||desktop.child)return '';
 const rows=each(localRoots,r=>{
  const chats=state.sessions.map((s,i)=>s.localId===r.id?i:-1).filter(i=>i>=0);
  return '<section class="projectNode"><div class="row projectRow">'+
    btn('localOpen:'+r.id,ic('Folder',13)+'<span class="cut">'+esc(r.name)+'</span>','projectLink grow',r.path)+
    ib('localNew:'+r.id,'Plus','새 대화','flatIc',13)+
    ib('localRemove:'+r.id,'X','폴더 등록 해제','flatIc',13)+'</div>'+
    (cur().localId===r.id?'<div class="sessionList">'+each(chats,i=>btn('session:'+i,dot(statusColor(state.sessions[i].status))+'<span class="cut">'+esc(state.sessions[i].name)+'</span>','treeItem'+selected(i===state.current)))+'</div>':'')+'</section>'
 });
 return '<div class="projectList">'+btn('localAdd',ic('Folder',14)+'로컬 폴더 등록','treeItem','이 PC의 프로젝트 폴더 등록')+rows+each(state.sessions,(t,i)=>t.localId&&!localRoot(t)?btn('session:'+i,'등록 해제 · '+esc(t.name),'treeItem cut'):'')+'</div>'
}
// Folder listings carry names only. File contents leave the PC only when a
// message is sent with the session's selection.
const fileTrees=new Map();
let picking=false;
function treeOf(id){
 let t=fileTrees.get(id);
 if(!t)fileTrees.set(id,t={open:new Set(),dirs:new Map()});
 return t
}
async function loadDir(id,dir){
 const t=treeOf(id);
 if(t.dirs.has(dir))return;
 t.dirs.set(dir,{loading:true});
 try{t.dirs.set(dir,await sourceApi('list_tree',{project:id,dir}))}
 catch(err){t.dirs.set(dir,{error:String(err)})}
 if(fileTrees.get(id)===t&&cur().localId===id&&!dialog.open)render()
}
function fileTree(s){
 const r=localRoot(s);
 if(!r)return '';
 const t=treeOf(r.id),chosen=new Set(pickedFiles.get(s.uid)?.files||[]);
 const note=(text,cls='')=>'<small class="treeNote '+cls+'">'+esc(text)+'</small>';
 const level=dir=>{
  const d=t.dirs.get(dir);
  if(!d){queueMicrotask(()=>loadDir(r.id,dir));return note('불러오는 중…')}
  if(d.loading)return note('불러오는 중…');
  if(d.error)return note(d.error,'red');
  if(!d.entries.length)return note('빈 폴더');
  return each(d.entries,e=>{
   if(e.blocked)return '<div class="treeItem fileNode isBlocked" title="'+esc(e.path+' · '+e.blocked+' · 선택 불가')+'">'+
    '<span class="fileCheck"></span>'+ic(e.dir?'Folder':'File',13)+'<span class="cut">'+esc(e.name)+'</span><span class="end treeMeta">'+ic('Lock',11)+esc(e.blocked)+'</span></div>';
   if(e.dir){
    const open=t.open.has(e.path);
    return btn('localDir:'+e.path,'<span class="fileCheck">'+ic(open?'ChevronDown':'ChevronRight',12)+'</span>'+ic(open?'FolderOpen':'Folder',13)+'<span class="cut">'+esc(e.name)+'</span>',
     'treeItem fileNode',e.path,'aria-expanded="'+open+'"')+(open?'<div class="branch">'+level(e.path)+'</div>':'')
   }
   const on=chosen.has(e.path);
   return btn('localFile:'+e.path,'<span class="fileCheck">'+(on?ic('Check',12):'')+'</span>'+ic('FileText',13)+'<span class="cut">'+esc(e.name)+'</span>',
    'treeItem fileNode'+(on?' picked':''),(on?'선택 해제 · ':'이번 요청에 포함 · ')+e.path,'aria-pressed="'+on+'"')
  })+(d.truncated?note('처음 400개만 표시'):'')
 };
 return pane('파일','<div class="fileTree" role="group" aria-label="'+esc(r.name)+' 파일">'+level('')+'</div>',
  '<span class="projectCount" title="선택한 파일 / 최대">'+chosen.size+'/8</span>'+ib('localRefresh','RefreshCw','파일 목록 새로고침','flatIc',12))
}
// Only what this request carries: the chosen files, or Codex's question.
function sourceBar(s){
 const root=localRoot(s),selection=pickedFiles.get(s.uid);
 if(!root)return '<div class="sourceBar"><small>등록되지 않은 폴더 · 전송 불가</small></div>';
 if(agentOn(s))return questionPanel(s);
 if(!selection)return '';
 return '<div class="sourceBar"><div class="row"><div class="sourceNames grow">'+each(selection.files,n=>'<code>'+esc(n)+'</code>')+'</div>'+
  ib('localClear','X','선택 해제','flatIc',13)+'</div><small>보낼 때마다 선택한 파일의 현재 내용이 OpenAI에 전달됩니다.'+
  (modeOf(s)===1?' 변경은 파일별로 승인하기 전까지 디스크에 반영되지 않습니다.':'')+'</small></div>'
}
const modeIcons=['Eye','PenLine','ShieldCheck','SquarePen','Bot','ShieldAlert'];
// Composer controls left of the input's end: files, run mode, plan.
function localTools(s){
 const root=localRoot(s);
 if(!root)return '';
 const n=modeOf(s),name=permissionLevels[n].name,picked=pickedFiles.get(s.uid);
 return (agentOn(s)?'':ib('localPick','Paperclip',picked?'파일 다시 선택 · 탐색기 트리에서도 선택 · 최대 8개':'파일 선택 · 탐색기 트리에서도 선택 · 최대 8개','flatIc',15))+
  // The higher-risk modes keep the warning color.
  btn('localModes',ic(modeIcons[n],12)+'<span>'+esc(name)+'</span>'+ic('ChevronDown',12),'cPill'+(n?' gold':''),'이 대화의 실행 모드 · '+name,'aria-haspopup="listbox" aria-expanded="'+(ui.popup==='mode')+'"')+
  (agentOn(s)?btn('localPlan',ic('ListChecks',12)+'<span>계획 먼저</span>','cPill'+(planSessions.has(s.uid)?' gold':''),'에이전트가 질문하고 계획만 세웁니다. 파일을 바꾸지 않습니다.','aria-pressed="'+planSessions.has(s.uid)+'"'):'')
}
// A dropdown anchored to the mode pill, like the mention list.
function modeMenu(s,anchor){
 const root=localRoot(s),n=modeOf(s),pop=$('#pop');
 ui.popup='mode';ui.hover=n;
 pop.innerHTML='<div class="choices" role="listbox" aria-label="이 대화의 실행 모드">'+each(permissionLevels,(l,m)=>menuItem('localModeSet:'+m,modeIcons[m],l.name,
  l.note,n===m))+'</div>';
 const r=anchor.getBoundingClientRect(),w=Math.min(360,innerWidth-16);
 pop.style.cssText='display:block;left:'+Math.max(8,Math.min(r.left,innerWidth-w-8))+'px;bottom:'+(innerHeight-r.top+6)+'px;width:'+w+'px;max-height:'+(r.top-14)+'px';
}
// Each change says what approval will do to the disk.
const changeKinds={
 update:{label:'수정',apply:'승인하고 파일에 저장',done:'저장 완료'},
 create:{label:'새 파일',apply:'승인하고 파일 생성',done:'생성 완료'},
 delete:{label:'삭제',apply:'승인하고 휴지통으로 이동',done:'휴지통으로 이동'}
};
const changeKind=c=>changeKinds[c.op]||changeKinds.update;
function sourceButtons(m){
 return each(m.changes||[],c=>c.status||!reviewIds.has(c.id)?
  '<div class="small">'+esc(c.name)+' · '+esc(c.status||'검토 만료')+'</div>':
  btn('localView:'+c.id,ic('GitBranch',14)+esc(c.name)+' · '+changeKind(c).label+' 검토','bevelBtn'))
}
// What Codex did and asked for during one agent run, in order.
// One run's work as a folded step list, like a work log: one line per
// command, file change, MCP call or question. Only requests still waiting
// on the user are full cards.
function agentActivity(m){
 const list=m.activity||[];
 if(!list.length)return '';
 const asks=new Map(list.filter(a=>a.kind&&a.item).map(a=>[a.item,a]));
 const rows=[],count={명령:0,파일:0,MCP:0,도구:0,권한:0,질문:0,검토:0};
 // Every answered approval that was not granted, merged into a result row or not.
 const granted=a=>a.status==='승인함'||a.status==='자동 승인';
 const refused=list.filter(a=>a.kind&&a.status&&!granted(a)&&a.status!=='응답 전달 중');
 const row=(dot,key,verb,path,end,extra)=>'<div class="stepItem"><span class="stepDot '+dot+'"></span>'+
  (extra?group('act-'+key,'<span class="traceVerb">'+verb+'</span><span class="tracePath cut">'+esc(path)+'</span><span class="end mono fg4">'+esc(end)+'</span>','<div class="extra">'+extra+'</div>'):
  '<div class="traceRow logRow"><span class="traceVerb">'+verb+'</span><span class="tracePath cut">'+esc(path)+'</span><span class="end mono fg4">'+esc(end)+'</span></div>')+'</div>';
 const decided=a=>a?'<div class="'+(granted(a)?'good':'gold')+'">'+esc(a.status||'')+(a.reason?' · '+esc(a.reason):'')+'</div>':'';
 for(const a of list){
  if(a.kind&&!a.status&&approvalIds.has(a.id))continue;
  if(a.kind&&a.item&&list.some(x=>!x.kind&&x.id===a.item))continue;
  if(a.note){rows.push('<div class="stepItem"><span class="stepDot"></span><div class="traceRow small">'+esc(a.note)+'</div></div>');continue}
  if(a.review){
   const r=a.review;
   count.검토++;
   rows.push(row(r.status==='approved'?'ok':'warn',r.id,'자동 검토',r.action,reviewText[r.status]||r.status,
    (r.risk?'<div>위험도 · '+esc(riskText[r.risk]||r.risk)+'</div>':'')+(r.rationale?'<div>'+esc(r.rationale)+'</div>':'')));continue
  }
  if(a.questions){
   count.질문++;
   const text=a.questions.map(q=>q.header+' → '+(a.answers?.[q.id]?.join(', ')||'—')).join(' · ');
   rows.push(row(a.status==='answered'?'ok':'warn',a.id,'질문',text,questionText[a.status]||'답변 대기'));continue
  }
  const ask=asks.get(a.id);
  if(a.kind){
   count[{permissions:'권한',mcp:'MCP',command:'명령',tool:'도구'}[a.kind]||'파일']++;
   const path=a.kind==='permissions'?(a.lines||[]).join(', '):a.kind==='tool'?a.tool+' · '+(a.summary||''):a.kind==='mcp'?a.server+' · '+a.tool:a.kind==='command'?a.command:(a.changes||[]).map(c=>c.path).join(', ');
   rows.push(row(granted(a)?'ok':'warn',a.id,a.kind==='permissions'?'권한':a.kind==='tool'?'도구':a.kind==='mcp'?'MCP':a.kind==='command'?'명령':'파일 변경',path,a.status||'',approvalFlags(a)+decided(a)));continue
  }
  if(a.tool){
   count.MCP++;
   rows.push(row(a.status==='completed'?'ok':'err',a.id,'MCP',a.server+' · '+a.tool,a.status==='completed'?'완료':'실패',
    decided(ask)+(ask?.params?.length?each(ask.params,x=>'<div>'+esc(x.name)+' '+esc(x.value)+'</div>'):'')+(a.error?'<div class="red">'+esc(a.error)+'</div>':'')));continue
  }
  if(a.command!=null){
   count.명령++;
   const ok=a.status==='completed'&&!a.exitCode;
   rows.push(row(ok?'ok':a.status==='declined'?'warn':'err',a.id,'명령',a.command.split('\n')[0],commandStatus(a),
    decided(ask)+(a.output?esc(a.output):'')));continue
  }
  count.파일++;
  rows.push(row(a.status==='completed'?'ok':'warn',a.id,'파일 변경',(a.paths||[]).join(', '),a.status==='completed'?'반영됨':'반영 안 됨',
   decided(ask)+each(ask?.changes||[],c=>'<div class="blue">'+esc(c.path)+'</div>'+each(c.diff.replace(/\n$/,'').split('\n'),x=>'<div class="'+(x[0]==='+'?'good':x[0]==='-'?'red':'')+'">'+esc(x)+'</div>'))));
 }
 const open=list.filter(a=>a.kind&&!a.status&&approvalIds.has(a.id));
 const summary=Object.entries(count).filter(([,n])=>n).map(([k,n])=>k+' '+n).join(' · ')||'진행 기록';
 const log=rows.length?'<div class="steps"><div class="stepItem"><span class="stepDot'+(m.streaming?'':' ok')+'"></span>'+
  group('act-'+m.runId,'<span class="traceVerb">작업</span><span>'+esc(summary)+'</span>'+(refused.length?'<span class="end gold">거절 '+refused.length+'</span>':''),
   '<div class="steps">'+rows.join('')+'</div>')+
  // While the run goes on, its latest step shows under the folded log.
  (m.streaming?'<div class="steps">'+rows.at(-1)+'</div>':'')+'</div></div>':'';
 return log+each(open,approvalCard)
}
const questionText={answered:'답함',skipped:'건너뜀',cancel:'취소됨',expired:'응답 없음'};
// Questions Codex asks in plan mode wait above the composer, one panel per run.
function pendingQuestion(s){
 for(const m of s.messages)for(const a of m.activity||[])if(a.questions&&!a.status&&approvalIds.has(a.id))return a;
 return null
}
function questionPanel(s){
 const q=pendingQuestion(s);
 if(!q)return '';
 const draft=questionDrafts.get(q.id)||{};
 return '<div class="sourceBar"><b>'+esc(providerOf(s).name)+'의 질문</b>'+each(q.questions,(x,i)=>'<div><small>'+esc(x.header)+'</small><p>'+esc(x.question)+'</p>'+
  (x.options.length?'<div class="levels" role="radiogroup" aria-label="'+esc(x.header)+'">'+each(x.options,(o,j)=>{
   const on=draft[x.id]===o.label;
   return btn('localAnswer:'+i+'.'+j,'<span class="fileCheck">'+(on?ic('Check',12):'')+'</span><span class="grow"><b>'+esc(o.label)+'</b><small>'+esc(o.description)+'</small></span>',
    'treeItem levelRow'+(on?' selected':''),'','role="radio" aria-checked="'+on+'"')
  })+'</div>':'')+
  (x.isOther||!x.options.length?'<input data-question="'+esc(x.id)+'" type="'+(x.isSecret?'password':'text')+'" maxlength="4000" aria-label="'+esc(x.header)+' 직접 입력" placeholder="'+(x.options.length?'직접 입력 (선택 대신)':'답변 입력')+'">':'')+'</div>')+
  '<div class="row reviewActions">'+btn('localSkip:'+q.id,'건너뛰기','softBtn')+btn('localReply:'+q.id,'답하기','primary act end')+'</div></div>'
}
const commandStatus=a=>a.status==='completed'?'종료 코드 '+(a.exitCode??0):a.status==='declined'?'실행 안 함':'실패'+(a.exitCode!=null?' · 종료 코드 '+a.exitCode:'');
// What a request reaches beyond the sandbox or the project folder.
function approvalFlags(a){
 const flags=[];
 if(a.destructive)flags.push('되돌릴 수 없는 작업일 수 있음');
 if(a.openWorld)flags.push('외부 서비스에 접근');
 if(a.escalate&&a.kind!=='permissions')flags.push(a.grantRoot?'폴더 쓰기 권한 요청 · '+a.grantRoot+' · 이번 실행 동안 유지':'샌드박스 밖에서 실행 · 쓰기와 네트워크 제한 없음');
 if(a.network)flags.push('네트워크 접근 요청');
 if(a.outside)flags.push('프로젝트 폴더 밖');
 if(a.protected)flags.push('보호 경로 포함');
 if(a.unknown)flags.push(a.kind==='permissions'?'요청한 권한을 읽지 못했습니다':'변경 내용을 받지 못했습니다');
 if(a.extra?.length)flags.push('앞서 허용한 추가 권한으로 실행 · '+a.extra.join(', '));
 return flags.length?'<p class="gold">'+each(flags,f=>esc(f)+'<br>')+'</p>':''
}
function approvalCard(a){
 const open=!a.status&&approvalIds.has(a.id);
 const body=a.kind==='tool'?'<p class="mono">'+esc(a.tool)+'</p>'+(a.summary?'<small>'+esc(a.summary)+'</small>':''):a.kind==='permissions'?'<div class="logs">'+each(a.lines||[],x=>'<div>'+esc(x)+'</div>')+'</div><small>허용하면 이번 실행이 끝날 때까지 유지됩니다. 명령은 따로 승인합니다.</small>':
  a.kind==='mcp'?'<p class="mono">'+esc(a.server+' · '+a.tool)+'</p>'+(a.description?'<small>'+esc(a.description)+'</small>':'')+
  (a.params?.length?'<div class="logs">'+each(a.params,x=>'<div><span class="blue">'+esc(x.name)+'</span> '+esc(x.value)+'</div>')+'</div>':''):
  a.kind==='command'?'<div class="logs"><div class="blue">$ '+esc(a.command)+'</div></div><small>실행 위치 · '+esc(a.cwd||'프로젝트 폴더')+'</small>':
  each(a.changes||[],c=>'<div class="patch"><div class="codeHeader row">'+ic('FileCode2',13,'accent')+'<span class="cut mono">'+esc(c.path)+'</span><span class="end mono">'+esc(fileKinds[c.kind]||c.kind)+'</span></div>'+
   '<pre class="sourceDiff">'+each(c.diff.replace(/\n$/,'').split('\n'),x=>'<span class="'+(x[0]==='+'?'good':x[0]==='-'?'red':'')+'">'+esc(x)+'</span>\n')+'</pre></div>');
 return '<div class="approval instruction"><b>'+(a.kind==='tool'?'도구 사용 승인':a.kind==='permissions'?'추가 권한 승인':a.kind==='mcp'?'MCP 도구 승인':a.kind==='command'?'명령 실행 승인':'파일 변경 승인')+'</b>'+approvalFlags(a)+(a.reason?'<p>'+esc(a.reason)+'</p>':'')+body+
  (open?'<div class="row reviewActions">'+btn('localDecline:'+a.id,'거절','softBtn')+btn('localAccept:'+a.id,a.kind==='permissions'?'이번 실행 동안 허용':a.escalate?'승인':a.kind==='mcp'||a.kind==='tool'?'이번 호출 허용':a.kind==='command'?'이번 명령 실행':'이번 변경 반영','primary act end')+'</div>':
  '<p class="small">'+esc(a.note||a.status||'응답 없음 · 만료')+'</p>')+'</div>'
}
const fileKinds={add:'새 파일',delete:'삭제',update:'수정'};
const reviewText={approved:'승인',denied:'거절',timedOut:'시간 초과',aborted:'중단'},riskText={low:'낮음',medium:'보통',high:'높음',critical:'매우 높음'};
const decisionText={accept:'승인함',decline:'거절함',cancel:'중단으로 취소됨',closed:'에이전트가 요청을 거뒀습니다'};
// Channel events from a running agent turn.
function agentEvent(s,pending,e){
 const list=pending.activity||=[];
 if(e.approval){
  const a={...e.approval};
  if(!a.status)approvalIds.add(a.id);
  list.push(a);
  if(!a.status&&cur()!==s)toast(s.branch+' · 승인 요청')
 }else if(e.question){
  list.push({...e.question});approvalIds.add(e.question.id);
  if(cur()!==s)toast(s.branch+' · '+providerOf(s).name+'의 질문')
 }else if(e.resolved){
  const a=list.find(x=>x.id===e.resolved.id);
  approvalIds.delete(e.resolved.id);
  if(a?.questions){questionDrafts.delete(a.id);if(!a.status||a.status==='응답 전달 중')a.status=e.resolved.decision}
  else if(a&&(!a.status||a.status==='응답 전달 중'))a.status=decisionText[e.resolved.decision]||e.resolved.decision
 }else if(e.command)list.push(e.command);
 else if(e.mcp)list.push(e.mcp);
 else if(e.fileChange)list.push(e.fileChange);
 else if(e.note)list.push({note:e.note});
 else if(e.review)list.push({review:e.review});
 if(!ui.botPage&&cur()===s)render()
}
function endApprovals(pending){
 for(const a of pending.activity||[])if((a.kind||a.questions)&&(!a.status||a.status==='응답 전달 중')){
  approvalIds.delete(a.id);questionDrafts.delete(a.id);a.status=a.questions?'expired':'응답 없음 · 실행 종료'
 }
}
// Project ceiling for every session in the folder. 2–5 are the usual ADE
// agent tiers, run through Codex's sandbox and approval settings.
const permissionLevels=[
 {name:'읽기 전용',note:'선택한 파일을 읽고 답합니다.'},
 {name:'변경 제안',note:'수정·새 파일·삭제를 제안하고 파일별로 승인합니다.'},
 {name:'승인 요청',note:'명령과 파일 변경마다 승인합니다.'},
 {name:'편집 허용',note:'폴더 안 파일 변경은 바로 반영하고, 명령은 승인합니다.'},
 {name:'대신 승인',note:'샌드박스 안 작업은 묻지 않고, 밖으로 나가는 요청은 에이전트의 자동 검토가 판단합니다.'},
 {name:'전체 액세스',note:'샌드박스와 승인 없이 이 PC에서 무엇이든 실행합니다.'}
];
const levelName=root=>permissionLevels[root?.level||0].name;
// The ceiling is raised from the composer, where the mode is chosen; here it
// can only be lowered.
function levelPicker(root){
 return '<div class="levels" role="radiogroup" aria-label="프로젝트 권한 상한">'+each(permissionLevels,(l,n)=>{
  const on=root.level===n,above=n>root.level;
  return btn('localLevel:'+n,'<span class="fileCheck">'+(on?ic('Check',12):'')+'</span><span class="grow"><b>'+n+' · '+esc(l.name)+'</b><small>'+
   esc(l.note)+'</small></span>','treeItem levelRow'+(on?' selected':''),above?'입력창의 실행 모드에서 올립니다':'','role="radio" aria-checked="'+on+'"'+(above?' disabled':''))
 })+'</div><p class="small">상한은 이 폴더의 모든 대화에 적용되며 입력창의 실행 모드에서 올리고 여기서 낮춥니다. 선택한 파일만 요청에 포함되고, 같은 대화에서는 이전에 보낸 내용도 참조될 수 있습니다. 단계는 이 PC에만 저장됩니다.</p>'
}
function projectInspector(){
 const s=cur(),root=localRoot(s);
 return '<div class="pad">'+pane('로컬 프로젝트','<p class="sourcePath">'+esc(root?.path||'등록 해제됨')+'</p>')+
 (root?pane('권한 상한',levelPicker(root)):'')+
 pane('변경 내역',s.messages.map(sourceButtons).join('')||'<small>아직 변경 제안이 없습니다.</small>')+
 '<p class="small">Git · 브라우저 · 터미널 · DB · 파일 탭은 예시 환경입니다.</p></div>'
}
function changePreview(data){
 const rows=text=>text.replace(/\r?\n$/,'').split(/\r?\n/);
 const whole=(text,sign,cls,note)=>'<p class="sourcePath">'+esc(data.name)+' · '+note+'</p><pre class="sourceDiff"><span class="'+cls+'">'+
  rows(text).map(x=>sign+' '+esc(x)).join('\n')+'</span></pre>';
 if(data.op==='create')return whole(data.after,'+','good','새 파일 · '+rows(data.after).length+'행');
 if(data.op==='delete')return whole(data.before,'−','red','삭제 · 승인하면 휴지통으로 이동합니다');
 const a=data.before.split('\n'),b=data.after.split('\n');
 let i=0,j=0;
 while(i<a.length&&i<b.length&&a[i]===b[i])i++;
 while(j<a.length-i&&j<b.length-i&&a[a.length-1-j]===b[b.length-1-j])j++;
 const lines=(arr,sign)=>arr.map(x=>sign+' '+esc(x)).join('\n');
 return '<p class="sourcePath">'+esc(data.name)+' · '+(i+1)+'행부터</p><pre class="sourceDiff">'+
 '<span class="red">'+lines(a.slice(i,a.length-j),'−')+'</span>\n<span class="good">'+lines(b.slice(i,b.length-j),'+')+'</span></pre>'+
 '<details><summary>적용 후 전체 파일</summary><pre class="sourceDiff">'+esc(data.after)+'</pre></details>'
}
async function localAction(action,key){
 const s=cur(),r=localRoots.find(x=>x.id===key);
 try{
  if(action==='localAdd'){
   const info=await sourceApi('local_projects',{action:'add',id:null});
   if(!info)return;
   await refreshRoots();return localAction('localOpen',info.id)
  }
  if(action==='localOpen'||action==='localNew'){
   if(!r)return;
   const i=state.sessions.findLastIndex(t=>t.localId===key);
   if(i>=0&&action==='localOpen')return openSession(i);
   return newAgentChat(s?.localId===r.id&&s.provider?s.provider:'codex',r)
  }
  if(action==='localRemove'&&r)return modal('removeProject','폴더 등록 해제','<p class="sourcePath">'+esc(r.path)+'</p><p>원본 파일과 대화 기록은 남고 미승인 제안은 만료됩니다.</p>'+btn('localForget:'+key,'등록 해제','primary act'));
  if(action==='localForget'&&r){
   if(liveRun)return toast('응답이 끝난 뒤 등록을 해제하세요.');
   await sourceApi('local_projects',{action:'remove',id:key});
   fileTrees.delete(key);
   for(const t of state.sessions.filter(t=>t.localId===key)){
    pickedFiles.delete(t.uid);sessionModes.delete(t.uid);planSessions.delete(t.uid);
    for(const m of t.messages)for(const c of m.changes||[])reviewIds.delete(c.id)
   }
   await refreshRoots();return update()
  }
  if(!s.localId)return;
  const scope={project:s.localId,session:s.uid};
  if(action==='localPick'){
   const pick=await sourceApi('pick_sources',scope);
   if(pick){pickedFiles.set(s.uid,pick);update()}
   return
  }
  if(action==='localClear'){pickedFiles.delete(s.uid);return update()}
  if(action==='localLevel'||action==='localRaise'){
   const level=Number(key),root=localRoot(s);
   if(!root||!Number.isInteger(level)||!(level in permissionLevels)||level===root.level)return;
   if(liveRun)return toast('응답이 끝난 뒤 권한 단계를 바꾸세요.');
   if(action==='localLevel'&&level>root.level)
    return modal('raiseLevel',root.name+' · 권한 단계 올리기','<p class="sourcePath">'+esc(root.path)+'</p><p><b>'+level+' · '+esc(permissionLevels[level].name)+'</b></p><p>'+esc(permissionLevels[level].note)+'</p>'+
     (level===5?'<p class="gold">폴더 밖 파일 수정, 네트워크 접근, 삭제가 승인 없이 일어날 수 있습니다.</p>':'')+
     (level>=2?'<p>에이전트가 이 폴더의 파일을 직접 읽을 수 있고, 읽은 내용은 에이전트 공급자에게 전달됩니다. 읽기는 프로젝트 폴더로 제한되지 않습니다. 비밀 파일이 있는 폴더라면 올리지 마세요.</p><p>이 PC의 에이전트 설정(규칙·훅·플러그인·MCP 서버)이 그대로 적용됩니다. 설정의 허용 규칙에 맞는 명령은 승인 요청 없이 실행될 수 있습니다.</p><p class="gold">승인한 명령은 이 PC에서 실제로 실행되고, 승인한 파일 변경은 바로 디스크에 반영됩니다. 명령 실행으로 바뀐 파일은 휴지통으로 되돌릴 수 없습니다.</p>':
      '<p>이 폴더의 모든 대화에서 입력창의 실행 모드로 변경 제안을 고를 수 있습니다. 변경은 승인하기 전까지 디스크에 반영되지 않습니다.</p>')+
     '<div class="row">'+btn('close','취소','softBtn')+btn('localRaise:'+level,'단계 올리기','primary act end')+'</div>');
   if(action==='localRaise'&&ui.modal!=='raiseLevel')return;
   await sourceApi('local_projects',{action:'level',id:root.id,level});
   for(const t of state.sessions.filter(t=>t.localId===root.id)){
    if(level<2)planSessions.delete(t.uid);
    if(sessionModes.get(t.uid)>level)sessionModes.set(t.uid,level);
    if(level>=1)continue;
    for(const m of t.messages)for(const c of m.changes||[])reviewIds.delete(c.id)
   }
   if(projectModes.get(root.id)>level)projectModes.set(root.id,level);
   // Raising happens from the composer, so it also picks that mode here.
   if(action==='localRaise')setMode(s,level);
   await refreshRoots();update();return toast(root.name+' · 권한 '+level+' · '+permissionLevels[level].name)
  }
  if(action==='localDir'){
   const t=treeOf(s.localId);
   t.open.has(key)?t.open.delete(key):t.open.add(key);
   return render()
  }
  if(action==='localRefresh'){treeOf(s.localId).dirs.clear();return render()}
  if(action==='localFile'){
   // One request at a time keeps the native token in step with the view.
   if(picking)return;
   const prev=pickedFiles.get(s.uid),files=(prev?.files||[]).filter(f=>f!==key);
   if(files.length===(prev?.files.length||0)){
    if(files.length>=8)return toast('한 번에 최대 8개 파일까지 선택할 수 있어요.');
    files.push(key)
   }
   if(!files.length){pickedFiles.delete(s.uid);return render()}
   picking=true;
   try{
    const pick=await sourceApi('select_sources',{...scope,files});
    pickedFiles.set(s.uid,pick)
   }finally{picking=false}
   return render()
  }
  if(action==='localModes'){
   if(ui.popup==='mode')return closePop();
   const anchor=document.querySelector('[data-go="localModes"]');
   return localRoot(s)&&anchor&&modeMenu(s,anchor)
  }
  if(action==='localModeSet'){
   const n=Number(key),root=localRoot(s);
   if(!root||!Number.isInteger(n)||!(n in permissionLevels))return;
   if(liveRun)return toast('응답이 끝난 뒤 전환하세요.');
   if(n>root.level)return localAction('localLevel',String(n));
   setMode(s,n);update();return focusDraft()
  }
  if(action==='localPlan'){
   if(liveRun)return toast('응답이 끝난 뒤 전환하세요.');
   planSessions.has(s.uid)?planSessions.delete(s.uid):planSessions.add(s.uid);
   return update()
  }
  if(action==='localAnswer'){
   const q=pendingQuestion(s),[i,j]=key.split('.').map(Number),x=q?.questions[i],o=x?.options[j];
   if(!o)return;
   const draft=questionDrafts.get(q.id)||{};
   draft[x.id]=draft[x.id]===o.label?undefined:o.label;
   questionDrafts.set(q.id,draft);return render()
  }
  if(action==='localReply'||action==='localSkip'){
   const q=pendingQuestion(s);
   if(!q||q.id!==key||liveRun!==s.run?.id)return;
   const draft=questionDrafts.get(q.id)||{},answers={};
   if(action==='localReply')for(const x of q.questions){
    const typed=document.querySelector('[data-question="'+CSS.escape(x.id)+'"]')?.value.trim();
    const value=typed||draft[x.id];
    if(value)answers[x.id]=[value]
   }
   if(action==='localReply'&&!Object.keys(answers).length)return toast('답을 고르거나 입력하세요.');
   await sourceApi('agent_answer',{run:s.run.id,id:q.id,decision:action==='localReply'?{answers}:'decline'});
   // Secret answers are not kept in the conversation.
   q.answers=Object.fromEntries(Object.entries(answers).map(([k,v])=>[k,q.questions.find(x=>x.id===k)?.isSecret?['••••']:v]));
   approvalIds.delete(q.id);q.status='응답 전달 중';
   return update()
  }
  if(action==='localAccept'||action==='localDecline'){
   if(!approvalIds.has(key)||liveRun!==s.run?.id)return;
   const ask=s.messages.flatMap(m=>m.activity||[]).find(x=>x.id===key);
   await sourceApi('agent_answer',{run:s.run.id,id:key,decision:action==='localAccept'?'accept':'decline'});
   // The native side confirms with a resolved event; hide the buttons meanwhile.
   approvalIds.delete(key);if(ask&&!ask.status)ask.status='응답 전달 중';
   return render()
  }
  const change=s.messages.flatMap(m=>m.changes||[]).find(c=>c.id===key);
  if(!change||!reviewIds.has(key))return;
  const request={...scope,id:key};
  if(action==='localView'){
   const view=await sourceApi('review_source',{...request,action:'view'});
   if(cur()!==s)return;
   return modal('sourceReview','변경 검토','<p class="sourcePath">'+esc(localRoot(s)?.path||'')+'</p>'+changePreview(view)+
    '<div class="row">'+btn('localReject:'+key,'거절','softBtn')+btn('localApply:'+key,changeKind(view).apply,'primary act end')+'</div>',true)
  }
  if(!['localApply','localReject'].includes(action)||ui.modal!=='sourceReview')return;
  const apply=action==='localApply';
  await sourceApi('review_source',{...request,action:apply?'apply':'reject'});
  reviewIds.delete(key);change.status=apply?changeKind(change).done:'거절됨';
  if(apply){
   // The disk changed: reload the tree, and stop sending a deleted file.
   treeOf(s.localId).dirs.clear();
   const pick=pickedFiles.get(s.uid);
   if(change.op==='delete'&&pick?.files.includes(change.name)){
    const files=pick.files.filter(f=>f!==change.name);
    if(!files.length)pickedFiles.delete(s.uid);
    else try{pickedFiles.set(s.uid,await sourceApi('select_sources',{...scope,files}))}
    catch{pickedFiles.delete(s.uid)}
   }
  }
  update();toast(change.name+' · '+change.status)
 }catch(err){
  if(dialog.open)dialog.querySelector('.dialogContent').insertAdjacentHTML('afterbegin','<p class="red">'+esc(String(err))+'</p>');
  else toast(String(err))
 }
}
