'use strict';
// This catalog lives only in the tool settings page. It is never a workspace
// document and cannot be picked up by simulated shells, SQLite or a peer.
const hostTools=(()=>{
 const kinds={all:'전체',terminal:'터미널',ssh:'SSH',database:'DB',browser:'브라우저'};
 const names={local:'로컬 터미널',ssh:'SSH',postgres:'PostgreSQL',mysql:'MySQL',mariadb:'MariaDB',mssql:'SQL Server',oracle:'Oracle',http:'HTTP',https:'HTTPS'};
 const supportsSQL=id=>['postgres','mysql','mariadb'].includes(id);
 const envs={development:'개발',staging:'스테이징',production:'운영'};
 const rules={auto:'자동',ask:'승인 요청',deny:'차단'};
 const ops={check:'연결 확인',output:'출력 읽기',logs:'로그 조회',status:'상태 조회',command:'명령 실행',restart:'서비스 재시작',
  schema:'스키마 탐색',query:'데이터 조회',write:'데이터 수정',ddl:'구조 변경',inspect:'페이지 읽기',capture:'화면 캡처',navigate:'페이지 이동',interact:'클릭·입력',submit:'제출·변경 요청'};
 const status={unknown:'확인 전',disabled:'사용 중지',checking:'확인 중',reachable:'TCP 응답',authenticated:'접속 확인됨',unreachable:'응답 없음',local:'경로 확인됨'};
 const native=()=>desktop.enabled&&!desktop.child;
 const shortcut=kind=>native()&&(kind==='all'||localRoot(cur()))?
  btn('hostTools:list:'+kind,ic('Cable',14)+esc(remoteUI.machine())+' 연결'+(kind==='all'?' · 에이전트 권한':' 관리')+ic('ChevronRight',12,'end'),'softBtn wide hostShortcut'):'';
 // Do not queue a password or a live request in the reconnect buffer.
 const command=async(op,args={})=>{
  if(!Object.hasOwn(args,'dbPassword')&&op!=='database')return localHost().command('tools',{op,...args});
  const r=await window.__TAURI__.core.invoke('host_command',{id:crypto.randomUUID(),kind:'tools',args:{op,...args}});
  if(r.error)throw Error(r.error);
  return r
 };
 const button=(op,title,cls='softBtn',extra='')=>btn('hostTools:'+op,title,cls,'',extra);
 const input=(key,label,value,attrs='')=>'<label>'+label+'<input name="'+key+'" value="'+esc(value??'')+'" '+attrs+'></label>';
 const option=(value,label,active)=>'<option value="'+esc(value)+'"'+(active?' selected':'')+'>'+esc(label)+'</option>';
 const choices=(key,items,value)=>'<select name="'+key+'">'+each(Object.entries(items),([id,name])=>option(id,name,id===value))+'</select>';
 const toggle=(key,on)=>'<input type="checkbox" name="'+key+'"'+(on?' checked':'')+'>';
 let catalog,filter='all',editing,pending=false,seq=0;
 function reset(){++seq;catalog=editing=null;pending=false}
 const show=(title,body)=>settingsDetail(2,title,body);
 const driver=id=>catalog.drivers.find(d=>d.id===id);
 const find=id=>catalog?.profiles.find(row=>row.id===id);
 const target=r=>({owner:catalog.owner,id:r.id,revision:r.revision});
 const linked=(p,id)=>p.repos.includes(id);
 const selectedProject=()=>ui.botPage||remoteUI.current()?null:projectFor(cur());
 function repoFor(p){
  const own=selectedProject()?.roots;
  if(!own)return;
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
  const credential=supportsSQL(p.driver)?(row.hasPassword?'OS 저장소':p.driver==='postgres'&&p.address==='127.0.0.1'?'pgpass':'비밀번호 미설정'):'';
  const sqlLogin=credential&&p.login&&p.database&&(row.hasPassword||credential==='pgpass');
  const actors=[p.main?'메인':'',p.workers?'워커':''].filter(Boolean).join('·');
  const grant=driver(p.driver).kind==='browser'&&actors?(p.automation?' · 브라우저 조작 허용':' · 연결 정보만'):credential&&actors?(p.queries?' · 스키마/SQL 허용':' · 연결 정보만'):'';
  const access=[actors+grant,p.shared?'공유 프로젝트':'',p.peerUser?'원격 직접 실행':'',p.peerBrowser?'원격 화면·조작':''].filter(Boolean).join(' · ')||'사용자만';
  const link=p.computerWide?'기기 단위':repo?repo.name+(p.repos.length>1?' 외 '+(p.repos.length-1)+'개':''):p.repos.length?'다른 레포 '+p.repos.length+'개':'연결된 레포 없음';
  const type=driver(p.driver).kind;
  const icon=({browser:'Globe',database:'Database',ssh:'Server'})[type]||'Terminal';
  const state=health.state,ok=['reachable','authenticated','local'].includes(state);
  const info=(status[state]||status.unknown)+(checks?' · '+checks:'');
  const test=sqlLogin?'읽기 전용 계정으로 SELECT 1 실행':p.address?'TCP 응답 확인':'경로 확인';
  const cls='computerStatus'+(state==='unreachable'?' gold':ok?' online':'');
  const action=repo&&p.enabled;
  return '<div class="computerRow connLine" data-host-profile="'+esc(id)+'">'+ic(icon,16)+
   '<details class="computerName"><summary><strong>'+esc(p.name)+'</strong> <span class="small '+(p.environment==='production'?'red':p.environment==='staging'?'gold':'')+'">'+esc(label)+' · '+esc(names[p.driver])+'</span></summary>'+
   '<small>'+esc(destination(p))+(credential?' · '+(p.tls||p.caPem||row.tlsRequired?'TLS':'로컬')+' · '+credential:'')+'</small><small>'+esc(link)+' · '+esc(access)+'</small></details>'+
   (action?btn('hostTools:'+(sqlLogin?'test:':'check:')+id,esc(info),cls+' flatBtn',p.name+' · '+info+' · '+test,'data-health="'+esc(state)+'"'):
    '<span class="'+cls+'" data-health="'+esc(state)+'">'+esc(info)+'</span>')+
   (action?ib('hostTools:more:'+id,'MoreHorizontal',p.name+' 관리','flatIc',16):ib('hostTools:edit:'+id,'Pencil',p.name+' 설정','flatIc',14))+'</div>'
 }
 function list(kind){
  filter=Object.hasOwn(kinds,kind)?kind:'all';
  editing=null;
  const tabs=each(Object.entries(kinds),([id,label])=>button('filter:'+id,label,'gitTab'+selected(id===filter),'aria-pressed="'+(id===filter)+'"'));
  const entries=catalog.profiles.filter(r=>filter==='all'||driver(r.profile.driver)?.kind===filter);
  const project=selectedProject();
  const here=entries.filter(r=>repoFor(r.profile)),others=entries.filter(r=>!repoFor(r.profile));
  const title=project?'현재 프로젝트 · '+esc(project.name):'이 컴퓨터';
  const body='<div class="row wrap hostToolTabs">'+tabs+button('new',ic('Plus',14)+'연결 등록','flatBtn end')+'</div>'+
   (project?pane(title,each(here,line)||'<p class="small">이 프로젝트에 연결한 '+(filter==='all'?'도구':kinds[filter])+'가 없어요.</p>'):'')+
   (others.length||!project?pane(project?'그 외 연결':title,each(others,line)||'<p class="small">이 컴퓨터에 등록한 연결이 없어요.</p>'):'')+
   '<div id="hostFeedback" class="small" role="status"></div>';
  show(esc(remoteUI.machine()),body)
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
  const d=driver(initial),group=selectedProject(),env=p?.environment||'development';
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
   '<div id="hostAccount" class="row formCols">'+input('login','<span id="loginCaption">사용자 이름 (선택)</span>',p?.login,'maxlength="128"')+
   input('database','<span id="databaseCaption">데이터베이스 (선택)</span>',p?.database,'maxlength="80"')+'</div>'+
   '<div id="dbAccess">'+
   '<div class="row formCols"><label>비밀번호<input id="dbSecret" type="password" maxlength="1024" autocomplete="new-password" spellcheck="false"></label>'+
   '<label class="row dbEncryption">'+toggle('tls',p?.tls)+'TLS 인증서 검증</label></div>'+
   '<label id="dbClear" class="row">'+toggle('clearPassword',false)+'저장한 비밀번호 삭제</label>'+
   '<small id="dbHint"></small>'+
   '<details id="dbTrust"><summary>'+ic('ChevronRight',12)+'사설 CA 인증서 (PEM)</summary>'+
   '<p class="small">공개 인증서만 추가하세요. 등록하면 해당 CA로만 서버 인증서를 검증합니다.</p>'+
   '<input type="file" id="dbCertFile" aria-label="공개 CA 인증서 가져오기" accept=".pem,.crt,.cer">'+
   '<textarea name="caPem" rows="3" maxlength="32768" spellcheck="false" aria-label="공개 CA 인증서" placeholder="-----BEGIN CERTIFICATE-----">'+esc(p?.caPem||'')+'</textarea></details></div>'+
   '<small id="connectionHint"></small>'+
   '<details id="hostScope" open><summary>'+ic('ChevronRight',12)+'사용 범위<small id="scopeSummary" class="end"></small></summary><label class="row">'+toggle('computerWide',p?.computerWide??!eligible.length)+'기기 단위로 사용</label><small>프로젝트 등록 없이 허용한 기기에서 사용합니다. 로컬 명령은 별도 작업 폴더에서 실행됩니다.</small><div class="hostRepoList scroll">'+(repoList||'<p class="small">기기 단위 사용에는 레포가 필요하지 않습니다.</p>')+'</div>'+
   (missing.length?'<p class="gold small">등록 해제되었거나 권한이 바뀐 레포 '+missing.length+'개는 저장 시 연결에서 빠집니다.</p>':'')+'</details>'+
   (row?setLine('연결 사용',setSwitch('name="enabled"',p.enabled,'연결 사용'),'','label'):'')+
   '<details id="hostAdvanced" open><summary>'+ic('ChevronRight',12)+'고급 설정 · 권한<small id="accessSummary" class="end"></small></summary>'+
   (row?'':setLine('연결 사용',setSwitch('name="enabled"',true,'연결 사용'),'','label'))+
   '<div class="row wrap hostActors"><b>에이전트 접근</b><label>'+toggle('main',p?.main)+'메인</label><label>'+toggle('workers',p?.workers)+'워커</label>'+
   '<label id="webAccess">'+toggle('automation',p?.automation)+'브라우저 조작</label>'+
   '<label id="pgAccess">'+toggle('queries',p?.queries)+'스키마·SQL 조회</label></div>'+
   '<small id="actorNote" aria-live="polite"></small>'+
   '<label class="row">'+toggle('shared',p?.shared)+'공유 대화·기기 간 에이전트 사용 허용</label>'+
   '<small id="hostToolAudience"></small>'+
   '<label class="row" id="peerBrowserAccess">'+toggle('peerBrowser',p?.peerBrowser??true)+'허용한 기기에서 브라우저 보기·조작</label>'+
   '<small id="peerBrowserNote">기기별로 끄려면 컴퓨터 → 해당 기기 더보기 → 공유 예외를 여세요. 에이전트 화면을 이어받으려면 브라우저 조작과 공유 프로젝트 대화도 허용하세요.</small>'+
   '<label class="row" id="peerAccess">'+toggle('peerUser',p?.peerUser??true)+'허용된 기기에서 사용자가 직접 실행</label>'+
   '<small id="peerNote">컴퓨터 → 해당 기기 더보기 → 공유 예외에서 직접 실행을 끌 수 있습니다. 셸은 호스트 계정 권한으로 실행되고 DB는 읽기 전용입니다.</small>'+

   '<label class="row" id="commandAccess">'+toggle('commands',p?.commands)+'에이전트 셸 명령 허용</label>'+
   '<small id="commandNote">실행 호스트의 계정 권한으로 실행합니다. 프로젝트 밖에도 영향을 줄 수 있습니다. 명령과 결과가 대화에 포함될 수 있습니다.</small>'+
   '<details><summary>'+ic('ChevronRight',12)+'작업별 권한</summary><div id="toolPolicies"></div><small>에이전트의 직접 연결 확인은 기본 차단입니다. 허용하면 등록한 대상의 TCP 응답이나 로컬 경로를 검사할 수 있습니다.</small></details></details>'+
   '<span class="red small" role="alert" id="hostFeedback"></span>'+
   '<div class="row wrap hostSave">'+(row?button('remove:'+row.id,'연결 삭제','flatBtn red'):'')+'<span class="grow"></span>'+button('back','취소')+submit+'</div></form>';
  show((row?'연결 설정 · ':'연결 등록 · ')+esc(remoteUI.machine()),html);
  const f=$('#hostConnection'),el=f.elements;
  const display=(node,show)=>{node.hidden=!show;for(const input of $$('input,textarea',node))input.disabled=!show};
  const secret=$('#dbSecret',f);
  const tlsOptions=()=>{
   if(!supportsSQL(el.driver.value))return;
   const address=el.address.value.trim(),ca=el.caPem.value.trim();
   const loopback=address==='::1'||/^127(?:\.\d{1,3}){3}$/.test(address);
   const forced=!!ca||!loopback;
   el.tls.disabled=forced;
   el.tls.checked=forced||el.tls.dataset.choice==='yes';
   const same=row?.hasPassword&&el.driver.value===p.driver&&address===p.address&&Number(el.port.value)===p.port&&
    el.database.value.trim()===p.database&&el.login.value.trim()===p.login&&el.environment.value===p.environment&&
    !!p.tls===el.tls.checked&&(p.caPem||'').trim()===ca;
   $('#dbClear').hidden=!same;
   if(!same)el.clearPassword.checked=false;
   if(el.clearPassword.checked)secret.value='';
   secret.disabled=el.clearPassword.checked;
   const legacy=el.driver.value==='postgres'&&address==='127.0.0.1';
   secret.placeholder=same?'저장됨 · 변경할 때만 입력':legacy?'비우면 pgpass 사용':'이 컴퓨터에만 저장';
   $('#dbHint').textContent=[
    forced?'TLS 필수':'루프백 연결',mac?'macOS 키체인':'Windows 자격 증명 관리자',
    row?.hasPassword&&!same?'저장하면 이전 대상의 비밀번호를 지웁니다.':legacy&&!same?remoteUI.machine()+'의 pgpass를 사용합니다.':'SQL 조회에는 사용자 이름, DB 이름과 조회 전용 비밀번호가 필요합니다.'
   ].join(' · ')
  };
  el.tls.dataset.choice=p?.tls?'yes':'no';
  el.tls.onchange=()=>{el.tls.dataset.choice=el.tls.checked?'yes':'no';tlsOptions()};
  for(const item of [el.address,el.port,el.database,el.login,el.caPem,el.clearPassword])item.addEventListener('input',tlsOptions);
  $('#dbCertFile').onchange=async e=>{
   const file=e.target.files?.[0];if(!file)return;
   e.target.value='';
   try{
    if(file.size>32768)throw Error();
    const pem=(await file.text()).trim();
    if(!/^-----BEGIN CERTIFICATE-----/.test(pem)||pem.includes('PRIVATE KEY'))throw Error();
    el.caPem.value=pem;tlsOptions();feedback('')
   }catch{feedback('32KB 이하의 공개 CA 인증서(PEM)를 선택하세요.')}
  };
  // Defaults apply once. Choosing a different driver must not re-enable a
  // role, a scope or an operation already turned off in this form.
  const choicesMade=new Map();
  for(const name of ['commands','queries','automation','peerUser','peerBrowser']){
   el[name].addEventListener('change',()=>choicesMade.set(name,el[name].checked))
  }
  const sync=reset=>{
   const spec=driver(el.driver.value);
   const sql=supportsSQL(spec.id);
   const requirement=sql?' (SQL 조회 시 필수)':' (선택)';
   $('#loginCaption').textContent='사용자 이름'+requirement;
   $('#databaseCaption').textContent='데이터베이스'+requirement;
   $('#hostAdvanced').open=false;
   if(!p&&!reset)el.computerWide.checked=el.main.checked=el.workers.checked=el.shared.checked=true;
   $('#hostScope').open=!!missing.length||(!el.computerWide.checked&&!$('input[name=repo]:checked',f));
   el.address.placeholder=sql?'db.example.com 또는 127.0.0.1':'localhost';
   $('#connectionHint').textContent=sql?'':
    spec.kind==='database'?'현재 이 종류는 연결 설정과 TCP 응답 확인만 지원합니다.':
    spec.kind==='terminal'?remoteUI.machine()+'의 기본 셸을 엽니다.':'비밀번호나 개인 키는 입력하지 마세요. '+remoteUI.machine()+'에는 연결 설정만 저장합니다.';
   display($('#hostPort'),!!spec.port);display($('#hostAddress'),!!spec.port);
   display($('#hostAccount'),['ssh','database'].includes(spec.kind));
   display(el.database.parentElement,spec.kind==='database');
   const shell=['terminal','ssh'].includes(spec.kind);
   display($('#commandAccess'),shell);$('#commandNote').hidden=!shell;
   display($('#webAccess'),spec.kind==='browser');
   display($('#peerBrowserAccess'),spec.kind==='browser');$('#peerBrowserNote').hidden=spec.kind!=='browser';
   if(reset||!p||spec.kind!=='browser')el.peerBrowser.checked=spec.kind==='browser'&&choicesMade.get('peerBrowser')!==false;
   display($('#pgAccess'),sql);display($('#dbAccess'),sql);
   display($('#peerAccess'),shell||sql);$('#peerNote').hidden=!shell&&!sql;
   if(reset){secret.value='';el.caPem.value='';el.clearPassword.checked=false;el.tls.dataset.choice='no'}
   if(reset||!p||!(shell||sql))el.peerUser.checked=(shell||sql)&&choicesMade.get('peerUser')!==false;
   if(!p){
    el.commands.checked=shell&&choicesMade.get('commands')!==false;
    el.queries.checked=sql&&choicesMade.get('queries')!==false;
    el.automation.checked=spec.kind==='browser'&&choicesMade.get('automation')!==false
   }else if(reset){
    el.commands.checked=el.queries.checked=el.automation.checked=false;
    el.main.checked=el.workers.checked=el.shared.checked=false
   }
   if(reset)el.port.value=spec.port||'';
   tlsOptions();audience();
   accessForm(f,reset?null:p)
  };
  const audience=()=>{
   const sql=supportsSQL(el.driver.value);
   const actors=[el.main.checked?'메인':'',el.workers.checked?'워커':''].filter(Boolean).join('·');
   const web=driver(el.driver.value).kind==='browser';
   el.automation.disabled=!actors||!web;
   if(!actors||!web)el.automation.checked=false;
   el.queries.disabled=!actors||!sql;
   if(!actors)el.queries.checked=false;
   $('#actorNote').textContent=web?
    !actors?'사용자만 열 수 있어요. 역할을 선택하고 브라우저 조작을 켜면 각 작업이 별도 페이지를 엽니다.':
    el.automation.checked?actors+' 작업마다 별도 페이지를 엽니다. 화면의 글과 요청한 캡처가 에이전트에게 전달됩니다. 클릭·입력과 제출은 작업별 권한을 따릅니다.':
    actors+'에게 연결 정보만 표시합니다. 페이지를 열려면 브라우저 조작을 켜세요.':
    !sql?'다음 실행부터 연결 이름, 환경, 마지막 확인 결과와 권한을 조회합니다. 주소와 계정은 보내지 않습니다.':
    !actors?'사용자만 조회합니다. 에이전트도 사용하려면 역할을 선택하고 스키마·SQL 조회를 켜세요.':
    el.queries.checked?actors+'에게 읽기 전용 조회를 허용합니다. 다음 실행부터 작업별 권한에 따라 SQL과 결과가 전달됩니다.':
    actors+'에게 연결 정보만 표시합니다. SQL을 실행하려면 스키마·SQL 조회를 켜세요.';
   el.shared.disabled=!el.main.checked&&!el.workers.checked;
   if(el.shared.disabled)el.shared.checked=false;
   $('#hostToolAudience').hidden=!el.shared.checked;
   $('#hostToolAudience').textContent=el.computerWide.checked?
    '연결한 기기의 에이전트와 도구 사용을 허용한 봇이 선택한 역할로 사용합니다.':
    '이 프로젝트를 공유받은 기기에서도 대화에 나온 연결 정보를 볼 수 있습니다.';
   $('#accessSummary').textContent=[
    actors?actors+(sql?(el.queries.checked?' SQL 조회':' 정보만'):''):'사용자만',el.shared.checked?'공유 에이전트':'',
    !el.peerUser.disabled&&el.peerUser.checked?'원격 사용자 실행':''
   ].filter(Boolean).join(' · ');
   $('#scopeSummary').textContent=[el.computerWide.checked?'기기 단위':'',
    ...$$('input[name=repo]:checked',f).map(i=>eligible.find(r=>r.id===i.value)?.name)
   ].filter(Boolean).join(' · ')||'선택 필요'
  };
  f.addEventListener('change',audience);
  el.driver.onchange=()=>sync(true);
  el.environment.onchange=()=>{
   tlsOptions();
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
  show(esc(row.profile.name)+' · 작업별 권한',
   '<p class="small">'+esc(remoteUI.machine())+' / '+esc(repo.name)+' · '+envs[row.profile.environment]+(planSessions.has(cur().uid)?' · 계획 모드':'')+'</p>'+
   '<table class="hostPolicies"><thead><tr><th>작업</th><th>사용자</th><th>메인</th><th>워커</th></tr></thead><tbody>'+rows+'</tbody></table>'+
   '<p class="small">현재 모드의 정책입니다. 터미널·SSH, 읽기 전용 DB 조회와 독립 브라우저를 지원합니다. 브라우저는 페이지 읽기와 이동이 모두 허용돼야 열 수 있습니다. DB 쓰기와 파일 업로드는 지원하지 않습니다.</p>'+
   '<div class="row">'+button('back','목록')+button('edit:'+row.id,'설정 수정','softBtn end')+'</div>')
 }
 async function request(work){
  if(pending||!native())return;
  const token=++seq,session=cur().uid;
  pending=true;
  const valid=()=>token===seq&&native()&&cur().uid===session&&settingsAt(2)&&!!$('#hostPage');
  try{await work(valid)}catch(e){
   if(valid())feedback(String(e).includes('알 수 없는 명령')?'실행 중인 데몬을 업데이트한 뒤 다시 열어 주세요.':e)
  }finally{if(seq===token)pending=false}
 }
 async function action(op,id){
  if(!native())return;
  if(op==='list'||op==='create'||op==='settings'){
   if(pending)return;
   catalog=null;editing=null;
   show(esc(remoteUI.machine())+' 연결','<p id="hostFeedback" role="status">연결을 읽는 중…</p>');
   return request(async valid=>{
    const data=await command('catalog');
    if(!valid())return;
    catalog=data;list(op==='settings'?'all':id);
    if(op==='create')form(null);
    else if(op==='settings'&&find(id))form(find(id))
   })
  }
  if(!catalog||pending||!settingsAt(2))return;
  if(op==='filter')return list(id);
  if(op==='back')return list(filter);
  if(op==='new')return form(null);
  const row=find(id);if(!row)return;
  if(op==='more'){
   const anchor=$('[data-go="hostTools:more:'+CSS.escape(id)+'"]');
   const items=[{go:'hostTools:edit:'+id,label:'연결 설정',icon:'Pencil'},{go:'hostTools:preview:'+id,label:'작업별 권한',icon:'ShieldCheck'}];
   if($('[data-go="hostTools:test:'+CSS.escape(id)+'"]'))items.push({go:'hostTools:check:'+id,label:'TCP 응답 확인'});
   return skiffMenus.list(anchor,items,{name:row.profile.name+' 관리',choice:true,end:true})
  }
  if(op==='edit')return form(row);
  if(op==='remove')return show('연결 삭제',
   '<p>'+esc(row.profile.name)+' 연결 설정을 '+esc(remoteUI.machine())+'에서 삭제할까요?</p><p class="small">해당 연결은 모든 프로젝트와 에이전트에서 사용할 수 없게 됩니다.</p>'+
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
   if(op==='test'){
    feedback('로그인과 읽기 권한을 확인하고 있어요…');
    try{
     const res=await command('database',{...args,action:'test',request:crypto.randomUUID()});
     if(!valid())return;
     row.health={state:'authenticated',at:Date.now()/1000};list(filter);
     feedback(row.profile.name+' · '+(res.tls?'TLS · ':'')+'조회 성공 · '+res.elapsedMs+' ms')
    }catch(e){
     if(valid()){row.health={state:'unreachable',at:Date.now()/1000};list(filter);feedback(e)}
    }
    if(valid())$('[data-go="hostTools:test:'+row.id+'"]')?.focus()
   }
   if(op==='check'){
    feedback('연결 확인 중…');
    const health=await command('check',args);
    if(!valid())return;
    row.health=health;list(filter);feedback(row.profile.name+' · '+status[health.state]);
    $('[data-go="hostTools:check:'+row.id+'"],[data-go="hostTools:more:'+row.id+'"]')?.focus()
   }
  })
 }
 async function save(op,args,valid){
  const receipt=await command(op,args);
  toolSurface.invalidate();
  const data=await command('catalog');
  liveBrowser.checkCatalog(data);
  if(!valid())return;
  catalog=data;list(filter);feedback(receipt.warning||(op==='remove'?'연결을 삭제했어요.':remoteUI.machine()+'에 저장했어요.'))
 }
 async function submit(f){
  if(!editing||!catalog||!settingsAt(2)||f!==$('#hostConnection'))return;
  const data=new FormData(f),value=k=>String(data.get(k)||'').trim();
  const profile={name:value('name'),driver:value('driver'),environment:value('environment'),address:value('address'),
   port:Number(value('port'))||null,login:value('login'),database:value('database'),repos:data.getAll('repo'),computerWide:data.has('computerWide'),
   peerBrowser:data.has('peerBrowser'),peerUser:data.has('peerUser'),commands:data.has('commands'),queries:data.has('queries'),automation:data.has('automation'),main:data.has('main'),workers:data.has('workers'),shared:data.has('shared'),enabled:data.has('enabled'),overrides:{}};
  for(const op of driver(profile.driver).operations){
   const policy=value('policy_'+op.id);
   if(policy)profile.overrides[op.id]=policy
  }
  const args={...target(editing),profile};
  if(supportsSQL(profile.driver)){
   profile.caPem=value('caPem');profile.tls=f.elements.tls.checked;
   if(profile.caPem.includes('PRIVATE KEY'))return feedback('개인 키는 입력할 수 없습니다. 공개 CA 인증서만 입력하세요.');
   const secret=$('#dbSecret',f);
   if(data.has('clearPassword'))args.clearPassword=true;
   else if(secret.value)args.dbPassword=secret.value;
   secret.value=''
  }
  return request(async valid=>{
   if(filter!=='all')filter=driver(profile.driver).kind;
   await save('save',args,valid)
  })
 }
 return {shortcut,action,submit,reset}
})();
