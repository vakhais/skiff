'use strict';
// This catalog lives only in the host settings dialog. It is never a workspace
// document and cannot be picked up by simulated shells, SQLite or a peer.
const hostTools=(()=>{
 const kinds={all:'전체',terminal:'터미널',ssh:'SSH',database:'DB',browser:'브라우저'};
 const names={local:'로컬 터미널',ssh:'SSH',postgres:'PostgreSQL',mysql:'MySQL',mariadb:'MariaDB',mssql:'SQL Server',oracle:'Oracle',http:'HTTP',https:'HTTPS'};
 const envs={development:'개발',staging:'스테이징',production:'운영'};
 const rules={auto:'자동',ask:'승인 요청',deny:'차단'};
 const ops={check:'연결 확인',output:'출력 읽기',logs:'로그 조회',status:'상태 조회',command:'명령 실행',restart:'서비스 재시작',
  schema:'스키마 탐색',query:'데이터 조회',write:'데이터 수정',ddl:'구조 변경',inspect:'페이지 읽기',capture:'화면 캡처',navigate:'페이지 이동',interact:'클릭·입력',submit:'폼 제출'};
 const status={unknown:'확인 전',disabled:'사용 중지',checking:'확인 중',reachable:'TCP 응답',unreachable:'응답 없음',local:'경로 확인됨'};
 const native=()=>desktop.enabled&&!desktop.child&&!remoteUI.current();
 const shortcut=kind=>native()&&(kind==='all'||localRoot(cur()))?
  btn('hostTools:list:'+kind,ic('Cable',14)+'이 PC 연결'+(kind==='all'?' · 에이전트 권한':' 관리')+ic('ChevronRight',12,'end'),'softBtn wide hostShortcut'):'';
 const command=(op,args={})=>localHost().command('tools',{op,...args});
 const button=(op,title,cls='softBtn',extra='')=>btn('hostTools:'+op,title,cls,'',extra);
 const input=(key,label,value,attrs='')=>'<label>'+label+'<input name="'+key+'" value="'+esc(value??'')+'" '+attrs+'></label>';
 const option=(value,label,active)=>'<option value="'+esc(value)+'"'+(active?' selected':'')+'>'+esc(label)+'</option>';
 const choices=(key,items,value)=>'<select name="'+key+'">'+each(Object.entries(items),([id,name])=>option(id,name,id===value))+'</select>';
 const toggle=(key,on)=>'<input type="checkbox" name="'+key+'"'+(on?' checked':'')+'>';
 let catalog,filter='all',editing,pending=false,seq=0;
 dialog.addEventListener('close',()=>{
  if(dialog.open&&ui.modal==='hostTools')return;
  ++seq;catalog=editing=null;pending=false;
  if(!dialog.open&&dialog.querySelector('#hostConnection,#hostFeedback,.hostPolicies'))dialog.replaceChildren()
 });
 const driver=id=>catalog.drivers.find(d=>d.id===id);
 const find=id=>catalog?.profiles.find(row=>row.id===id);
 const target=r=>({owner:catalog.owner,id:r.id,revision:r.revision});
 const linked=(p,id)=>p.repos.includes(id);
 function repoFor(p){
  const own=projectFor(cur())?.roots||[];
  return [localRoot(cur()),...own].find(r=>r&&r.level>=2&&linked(p,r.id))
 }
 function destination(p){
  const name=names[p.driver];
  if(!p.address)return name;
  const address=p.address.includes(':')?'['+p.address+']':p.address;
  return name+' · '+address+':'+p.port+(p.database?' / '+p.database:'')
 }
 function line(row){
  const {profile:p,id,health}=row,repo=repoFor(p);
  const label=envs[p.environment],checks=health.at?new Date(health.at*1000).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',hour12:false}):'';
  const access=[p.main?'메인':'',p.workers?'워커':'',p.shared?'공유 프로젝트':'',p.peerUser?'원격 직접 실행':''].filter(Boolean).join('·')||'사용자만';
  const link=repo?repo.name+(p.repos.length>1?' 외 '+(p.repos.length-1)+'개':''):p.repos.length?'다른 레포 '+p.repos.length+'개':'연결된 레포 없음';
  return '<div class="setting row wrap connLine" data-host-profile="'+esc(id)+'"><div class="grow">'+
   '<div class="row wrap"><b>'+esc(p.name)+'</b>'+badge(label,p.environment==='production'?'red':p.environment==='staging'?'gold':'')+
   '<span class="small '+(health.state==='unreachable'?'gold':'')+'" data-health="'+esc(health.state)+'">'+status[health.state]+' '+esc(checks)+'</span></div>'+
   '<small>'+esc(destination(p))+'</small><small>'+esc(link)+' · '+access+'</small></div>'+
   (repo&&p.enabled?button('check:'+id,health.state==='unreachable'?'다시 확인':'연결 확인','miniBtn')+button('preview:'+id,'권한','miniBtn'):'')+
   ib('hostTools:edit:'+id,'Pencil',p.name+' 설정')+'</div>'
 }
 function list(kind){
  filter=Object.hasOwn(kinds,kind)?kind:'all';
  editing=null;
  const tabs=each(Object.entries(kinds),([id,label])=>button('filter:'+id,label,'gitTab'+selected(id===filter),'aria-pressed="'+(id===filter)+'"'));
  const entries=catalog.profiles.filter(r=>filter==='all'||driver(r.profile.driver)?.kind===filter);
  const project=projectFor(cur());
  const here=entries.filter(r=>repoFor(r.profile)),others=entries.filter(r=>!repoFor(r.profile));
  const title=project?'현재 프로젝트 · '+esc(project.name):'이 컴퓨터';
  const body='<div class="row wrap hostToolTabs">'+tabs+button('new',ic('Plus',14)+'연결 등록','primary act end')+'</div>'+
   (project?pane(title,each(here,line)||'<p class="small">이 프로젝트에 연결한 '+(filter==='all'?'도구':kinds[filter])+'가 없어요.</p>'):'')+
   (others.length||!project?pane(project?'그 외 연결':title,each(others,line)||'<p class="small">이 컴퓨터에 등록한 연결이 없어요.</p>'):'')+
   '<p class="small">연결 확인은 로컬 경로나 TCP 응답만 검사합니다. 로그인, 명령 실행, 쿼리 전송, 페이지 이동은 하지 않습니다.</p>'+
   '<div id="hostFeedback" class="small" role="status"></div>';
  modal('hostTools','이 PC 연결',body,true)
 }
 function accessForm(f,profile){
  const d=driver(f.elements.driver.value),env=f.elements.environment.value;
  const controls=each(d.operations,op=>field(ops[op.id],
   choices('policy_'+op.id,{'':'기본 · '+rules[op[env]],...rules},profile?.overrides?.[op.id]||'')));
  $('#toolPolicies',f).innerHTML=controls
 }
 function form(row){
  editing=row||{id:crypto.randomUUID(),revision:0};
  const p=row?.profile,initial=p?.driver||({all:'local',terminal:'local',database:'postgres',browser:'http',ssh:'ssh'}[filter]);
  const d=driver(initial),group=projectFor(cur()),env=p?.environment||'development';
  const groups=projectCatalog();
  const eligible=groups.flatMap(g=>g.roots).filter(r=>r.level>=2);
  const ids=p?.repos??group?.roots.filter(r=>r.level>=2).map(r=>r.id)??[];
  const repoList=each(groups,g=>each(g.roots,r=>r.level<2?'':field(esc(g.name)+(r.name===g.name?'':' / '+esc(r.name)),
   '<input type="checkbox" name="repo" value="'+esc(r.id)+'"'+(ids.includes(r.id)?' checked':'')+'>')));
  const missing=ids.filter(id=>!eligible.some(r=>r.id===id));
  const submit='<button class="primary act end" type="submit">'+(row?'저장':'등록')+'</button>';
  const html='<form id="hostConnection" autocomplete="off">'+
   '<div class="row formCols">'+input('name','연결 이름',p?.name,'required maxlength="80" placeholder="예: 개발 API"')+
   '<label>환경'+choices('environment',envs,env)+'</label></div>'+
   '<div class="row formCols"><label>종류'+choices('driver',names,initial)+'</label><label id="hostPort">포트<input name="port" type="number" min="1" max="65535" required value="'+(p?.port||d.port||'')+'"></label></div>'+
   '<div id="hostAddress">'+input('address','호스트 이름 또는 IP',p?.address,'maxlength="253" required')+'</div>'+
   '<div id="hostAccount" class="row formCols">'+input('login','사용자 이름 (선택)',p?.login,'maxlength="128"')+
   input('database','데이터베이스 (선택)',p?.database,'maxlength="80"')+'</div>'+
   '<small id="connectionHint"></small>'+
   '<details open><summary>'+ic('ChevronRight',12)+'프로젝트와 레포</summary><div class="hostRepoList scroll">'+(repoList||'<p class="small">연결할 수 있는 레포가 없어요. 프로젝트에서 실행 권한을 확인하세요.</p>')+'</div>'+
   (missing.length?'<p class="gold small">등록 해제되었거나 권한이 바뀐 레포 '+missing.length+'개는 저장 시 연결에서 빠집니다.</p>':'')+'</details>'+
   field('연결 사용',toggle('enabled',p?.enabled??true))+
   '<div class="row wrap hostActors"><b>에이전트 조회 허용</b><label>'+toggle('main',p?.main)+'메인</label><label>'+toggle('workers',p?.workers)+'워커</label></div>'+
   '<small>다음 실행부터 연결 이름, 환경, 마지막 확인 결과와 권한을 조회합니다. 주소와 계정은 보내지 않습니다.</small>'+
   '<label class="row">'+toggle('shared',p?.shared)+'공유 프로젝트 대화에서도 허용</label>'+
   '<small id="hostToolAudience">이 프로젝트를 공유받은 기기에서도 대화에 나온 연결 정보를 볼 수 있습니다.</small>'+
   '<label class="row" id="peerAccess">'+toggle('peerUser',p?.peerUser)+'허용된 기기에서 사용자가 직접 실행</label>'+
   '<small id="peerNote">기기 설정에서도 직접 실행을 허용해야 합니다. 셸은 호스트 계정 권한으로 실행되고 DB는 읽기 전용입니다.</small>'+
   '<div id="pgAccess"><label class="row">'+toggle('queries',p?.queries)+'에이전트 스키마·SQL 조회 허용</label>'+
   '<small>SQL과 조회 결과가 허용한 에이전트에게 전달됩니다. 데이터와 구조는 수정할 수 없습니다.</small></div>'+
   '<label class="row" id="commandAccess">'+toggle('commands',p?.commands)+'에이전트 셸 명령 허용</label>'+
   '<small id="commandNote">실행 호스트의 계정 권한으로 실행합니다. 프로젝트 밖에도 영향을 줄 수 있습니다. 명령과 결과가 대화에 포함될 수 있습니다.</small>'+
   '<details><summary>'+ic('ChevronRight',12)+'작업별 권한</summary><div id="toolPolicies"></div><small>에이전트의 직접 연결 확인은 기본 차단입니다. 허용하면 등록한 대상의 TCP 응답이나 로컬 경로를 검사할 수 있습니다.</small></details>'+
   '<span class="red small" role="alert" id="hostFeedback"></span>'+
   '<div class="row wrap hostSave">'+(row?button('remove:'+row.id,'연결 삭제','flatBtn red'):'')+'<span class="grow"></span>'+button('back','취소')+submit+'</div></form>';
  modal('hostTools',row?'연결 설정 · 이 PC':'연결 등록 · 이 PC',html,true);
  const f=$('#hostConnection'),el=f.elements;
  const display=(node,show)=>{node.hidden=!show;for(const input of $$('input',node))input.disabled=!show};
  const sync=reset=>{
   const spec=driver(el.driver.value);
   const pg=spec.id==='postgres';
   el.address.placeholder=pg?'127.0.0.1':'localhost';
   $('#connectionHint').textContent=pg?
    '직접 조회하려면 127.0.0.1, 사용자 이름, 데이터베이스를 지정하고 이 PC의 pgpass에 조회 전용 계정을 설정하세요.':
    spec.kind==='database'?'현재 이 종류는 연결 설정과 TCP 응답 확인만 지원합니다.':
    spec.kind==='terminal'?'현재 실행 레포에서 이 PC의 기본 셸을 엽니다.':'비밀번호나 개인 키는 입력하지 마세요. 이 PC에는 연결 설정만 저장합니다.';
   display($('#hostPort'),!!spec.port);display($('#hostAddress'),!!spec.port);
   display($('#hostAccount'),['ssh','database'].includes(spec.kind));
   display(el.database.parentElement,spec.kind==='database');
   const shell=['terminal','ssh'].includes(spec.kind);
   display($('#commandAccess'),shell);$('#commandNote').hidden=!shell;
   display($('#pgAccess'),spec.id==='postgres');
   display($('#peerAccess'),shell||spec.id==='postgres');$('#peerNote').hidden=!shell&&spec.id!=='postgres';
   if(reset)el.peerUser.checked=false;
   if(reset)el.commands.checked=el.queries.checked=false;
   if(reset){el.port.value=spec.port||'';el.main.checked=el.workers.checked=el.shared.checked=false}
   audience();
   accessForm(f,reset?null:p)
  };
  const audience=()=>{
   el.shared.disabled=!el.main.checked&&!el.workers.checked;
   if(el.shared.disabled)el.shared.checked=false;
   $('#hostToolAudience').hidden=!el.shared.checked
  };
  el.main.onchange=el.workers.onchange=el.shared.onchange=audience;
  el.driver.onchange=()=>sync(true);
  el.environment.onchange=()=>{
   const overrides=Object.fromEntries(driver(el.driver.value).operations.map(op=>[op.id,el['policy_'+op.id].value]));
   accessForm(f,{overrides})
  };
  sync(false);el.name.focus()
 }
 function feedback(message){
  const el=$('#hostFeedback');
  if(el)el.textContent=String(message);else toast(String(message))
 }
 function preview(row,policy,repo){
  const columns=['user','main','worker'];
  const permission=key=>'<span class="'+(key==='deny'?'red':key==='ask'?'gold':'fg2')+'">'+rules[key]+'</span>';
  const rows=each(policy.user,({id},i)=>'<tr><th scope="row">'+ops[id]+'</th>'+each(columns,key=>'<td>'+permission(policy[key][i].policy)+'</td>')+'</tr>');
  modal('hostTools',esc(row.profile.name)+' · 작업별 권한',
   '<p class="small">이 PC / '+esc(repo.name)+' · '+envs[row.profile.environment]+(planSessions.has(cur().uid)?' · 계획 모드':'')+'</p>'+
   '<table class="hostPolicies"><thead><tr><th>작업</th><th>사용자</th><th>메인</th><th>워커</th></tr></thead><tbody>'+rows+'</tbody></table>'+
   '<p class="small">현재 모드의 정책입니다. 터미널·SSH와 로컬 PostgreSQL 조회를 지원합니다. 데이터 수정·구조 변경과 페이지 조작은 아직 실행할 수 없습니다.</p>'+
   '<div class="row">'+button('back','목록')+button('edit:'+row.id,'설정 수정','softBtn end')+'</div>',true)
 }
 async function request(work){
  if(pending||!native())return;
  const token=++seq,session=cur().uid;
  pending=true;
  const valid=()=>token===seq&&native()&&cur().uid===session&&dialog.open&&ui.modal==='hostTools';
  try{await work(valid)}catch(e){
   if(valid())feedback(String(e).includes('알 수 없는 명령')?'실행 중인 데몬을 업데이트한 뒤 다시 열어 주세요.':e)
  }finally{if(seq===token)pending=false}
 }
 async function action(op,id){
  if(!native())return;
  if(op==='list'){
   if(pending)return;
   catalog=null;editing=null;
   modal('hostTools','이 PC 연결','<p id="hostFeedback" role="status">연결을 읽는 중…</p>',true);
   return request(async valid=>{
    const data=await command('catalog');
    if(valid()){catalog=data;list(id)}
   })
  }
  if(!catalog||pending||ui.modal!=='hostTools')return;
  if(op==='filter')return list(id);
  if(op==='back')return list(filter);
  if(op==='new')return form(null);
  const row=find(id);if(!row)return;
  if(op==='edit')return form(row);
  if(op==='remove')return modal('hostTools','연결 삭제',
   '<p>'+esc(row.profile.name)+' 연결 설정을 이 PC에서 삭제할까요?</p><p class="small">해당 연결은 모든 프로젝트와 에이전트에서 사용할 수 없게 됩니다.</p>'+
   '<div class="row">'+button('edit:'+id,'취소')+button('delete:'+id,'삭제','softBtn red end')+'</div>');
  return request(async valid=>{
   if(op==='delete')return save('remove',target(row),valid);
   const repo=repoFor(row.profile);
   if(!repo)return;
   const args={...target(row),repo:repo.id};
   if(op==='preview'){
    const policy=await command('preview',{...args,tier:Math.min(modeOf(cur()),repo.level),plan:planSessions.has(cur().uid)});
    if(valid())preview(row,policy,repo)
   }
   if(op==='check'){
    feedback('연결 확인 중…');
    const health=await command('check',args);
    if(!valid())return;
    row.health=health;list(filter);feedback(row.profile.name+' · '+status[health.state]);
    $('[data-go="hostTools:check:'+row.id+'"]')?.focus()
   }
  })
 }
 async function save(op,args,valid){
  await command(op,args);
  toolSurface.invalidate();
  const data=await command('catalog');
  if(!valid())return;
  catalog=data;list(filter);feedback(op==='remove'?'연결을 삭제했어요.':'이 PC에 저장했어요.')
 }
 async function submit(f){
  if(!editing||!catalog||ui.modal!=='hostTools'||f!==$('#hostConnection'))return;
  const data=new FormData(f),value=k=>String(data.get(k)||'').trim();
  const profile={name:value('name'),driver:value('driver'),environment:value('environment'),address:value('address'),
   port:Number(value('port'))||null,login:value('login'),database:value('database'),repos:data.getAll('repo'),
   peerUser:data.has('peerUser'),commands:data.has('commands'),queries:data.has('queries'),main:data.has('main'),workers:data.has('workers'),shared:data.has('shared'),enabled:data.has('enabled'),overrides:{}};
  for(const op of driver(profile.driver).operations){
   const policy=value('policy_'+op.id);
   if(policy)profile.overrides[op.id]=policy
  }
  const args={...target(editing),profile};
  return request(async valid=>{
   if(filter!=='all')filter=driver(profile.driver).kind;
   await save('save',args,valid)
  })
 }
 return {shortcut,action,submit}
})();
