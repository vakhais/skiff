'use strict';
const dbDrivers=['PostgreSQL','MySQL','MariaDB','SQL Server','Oracle'];
const dbPorts=[5432,3306,3306,1433,1521];
const environments=['개발','스테이징','운영'];
const accessLevels=['Auto','Ask','Deny'];
function environmentDefaults(kind,env){
 if(kind==='서버')return env==='운영'?['Ask','Ask','Ask']:['Auto','Auto','Ask'];
 return env==='운영'?['Ask','Deny','Deny']:['Auto','Ask','Ask']
}
// A visual group never grants access to another host's tool state.
state.toolOwner??=crypto.randomUUID();
const ownsTool=r=>r?.owner===state.toolOwner;
function toolProject(s=cur()){
 if(!s.localId)return s.p;
 const base=s.parentUid?state.sessions.find(x=>x.uid===s.parentUid)||s:s;
 const id=(state.repoGroups||[]).find(g=>g.ids.includes(base.localId))?.id||base.localId;
 return state.toolOwner+'/'+id
}
const toolHost=()=>cur().localId?remoteUI.machine():hosts[cur().h];
function toolGroups(){
 const named=projectCatalog().map(g=>[state.toolOwner+'/'+g.id,g.name]);
 return [...named,...projects.map((name,i)=>[i,name+' · 예시'])]
}
const toolLabel=p=>toolGroups().find(([id])=>id===p)?.[1]||'등록 해제';
state.profiles??=connections.flatMap((res,p)=>['서버','DB'].flatMap(kind=>res[kind].map(id=>({
 kind,id,env:id.includes('prod')?'운영':'개발',projects:[p],shared:true,source:p,revision:1,
 driver:kind==='DB'?dbDrivers[0]:'SSH',host:id+'.example',port:kind==='DB'?5432:22,
 user:'developer',database:kind==='DB'?projects[p].toLowerCase():''
}))));
for(const profile of state.profiles)profile.owner??=state.toolOwner;
const profileOf=(kind,id)=>state.profiles.find(r=>ownsTool(r)&&r.kind===kind&&r.id===id);
const isLinked=(kind,id,p=toolProject())=>profileOf(kind,id)?.projects.includes(p);
function resources(p=toolProject()){
 const list=k=>state.profiles.filter(v=>ownsTool(v)&&v.kind===k&&v.projects.includes(p)).map(r=>r.id);
 return {'서버':list('서버'),DB:list('DB'),tables:connections[typeof p==='number'?p:0].tables}
}
const envBadge=r=>badge(r.env,r.env==='운영'?'red':r.env==='개발'?'good':'gold');
const formatKind=k=>k==='서버'?'SSH':k;
const connInfo=r=>r.driver+' · '+r.host+':'+r.port+(r.database?' / '+r.database:'');
const connScope=r=>r.shared?esc(remoteUI.machine())+' 전역':esc(toolLabel(r.projects[0]))+' 전용';
const plusLink=kind=>btn('addLink:'+kind,ic('Plus',14)+formatKind(kind)+' 등록','miniBtn');
function connectionList(kind){
 const p=toolProject();
 const kinds=kind==='all'?['서버','DB']:[kind];
 const rows=k=>each(state.profiles,(r,i)=>{
  if(!ownsTool(r)||r.kind!==k||(!r.shared&&!r.projects.includes(p)&&kind!=='all'))return '';
  const on=r.projects.includes(p);
  return `<div class="setting row wrap connLine">
   <div class="grow"><div class="row wrap"><b>${esc(r.id)}</b>${envBadge(r)}${badge(connScope(r))}</div>
    <small>${esc(connInfo(r))}</small>${r.shared?'<small>연결된 프로젝트　'+(r.projects.map(j=>esc(toolLabel(j))).join(', ')||'없음')+'</small>':''}</div>
   ${r.shared?btn('linkToggle:'+i,on?'연결 해제':'프로젝트에 연결','miniBtn',r.id+' · '+toolLabel(p)+(on?' 연결 해제':' 연결')):''}
   ${on?btn('useLink:'+i,'열기','miniBtn',r.id+' 열기'):''}
   ${ib('editLink:'+i,'Pencil',r.id+' 수정')}
   </div>`
 });
 ui.linkList=kind;
 modal('linkList','예시 연결 관리 · '+esc(toolLabel(p)),`<p class="small">예시 터미널과 SQLite 편집기에서만 사용하는 연결입니다. 로컬 에이전트와 공유되지 않습니다.</p>
 ${each(kinds,k=>pane(formatKind(k),rows(k)||'<p class="small">아직 등록된 연결이 없어요.</p>',plusLink(k)))}
 ${btn('perms',ic('ShieldCheck')+'연결 권한 설정','softBtn')}`,true)
}
function linkForm(kind,index=-1){
 const r=state.profiles[index],db=kind==='DB',p=toolProject();
 const input=(key,label,ph,max=90)=>`<label>${label}<input name="${key}" placeholder="${ph}" maxlength="${max}" value="${esc(r?.[key])}" ${key==='id'&&r?'readonly':''} ${['id','host'].includes(key)?'required':''}></label>`;
 const initial=r?state.perms[kind][r.id]:environmentDefaults(kind,'개발');
 const selectedProjects=r?.projects||[p];
 modal('linkForm',formatKind(kind)+' 연결 '+(r?'수정':'등록'),`<form id="linkForm" autocomplete="off" data-kind="${kind}" data-index="${index}">
 <div class="row wrap formCols">${input('id','연결 이름',db?'orders-dev':'dev-web',40)}
 ${db?'<label>DB 종류'+select('driver',dbDrivers,dbDrivers.indexOf(r?.driver||dbDrivers[0]))+'</label>':''}
 <label>환경${select('env',environments,environments.indexOf(r?.env||'개발'))}</label></div>
 <div class="row formCols">${input('host','호스트',db?'db.example':'dev.example')}
 <label>포트<input name="port" type="number" required min="1" max="65535" value="${r?.port??(db?5432:22)}"></label></div>
 <div class="row formCols">${input('user','사용자','developer')}${db?input('database','데이터베이스','app'):''}</div>
 ${field('저장 범위',select('scope',['프로젝트 전용','전역 공유'],r?.shared?1:0))}
 <div class="row wrap">사용할 프로젝트　${each(toolGroups(),([j,name])=>`<label class="row"><input type="checkbox" name="linked" value="${esc(j)}" ${selectedProjects.includes(j)?'checked':''}>${esc(name)}</label>`)}</div>
 <details open><summary>작업 권한</summary>${each(initial,(v,j)=>field(actions[kind][j],select('access'+j,accessLevels,accessLevels.indexOf(v))))}</details>
 <small>모의 연결입니다. 비밀번호, 개인 키 등 민감한 정보는 입력하지 마세요. ${db?'쿼리는 로컬 SQLite 예제 데이터에서 실행돼요.':'실제 호스트에 접속하지 않아요.'}</small>
 <div class="row"><span id="formError" class="red" role="alert"></span><button class="primary act end">${r?'저장':'등록'}</button></div></form>`,true);
 const f=$('#linkForm');
 const sync=()=>{
  const shared=f.querySelector('[data-select=scope]').value==='1';
  for(const el of $$('input[name=linked]',f)){
   el.disabled=!shared;
   if(!shared)el.checked=el.value===String((r&&!r.shared?r.projects[0]:p))
  }
 };
 f.onchange=e=>{
  const k=e.target.dataset.select;
  if(k==='driver')f.elements.port.value=dbPorts[+e.target.value];
  if(k==='env')environmentDefaults(kind,environments[e.target.value]).forEach((v,i)=>f.querySelector('[data-select=access'+i+']').value=accessLevels.indexOf(v));
  if(k==='scope')sync()
 };
 sync();f.querySelector('input:not([readonly])').focus()
}
function detachProfile(r,p){
 if(r.kind==='서버')pruneTerminals(p,r.id);
 else clearDBView(p,r.id);
 if(toolProject()===p)syncConnections()
}
function syncConnections(){
 const res=resources();
 if(!res.DB.includes(ui.db)){ui.db=res.DB[0];ui.table=res.tables[0]}
 if(!res['서버'].includes(ui.server))ui.server=res['서버'][0]
}
function saveLink(f,v){
 const kind=f.dataset.kind,index=+f.dataset.index,prev=state.profiles[index],id=f.elements.id.value.trim();
 const error=text=>$('#formError').textContent=text;
 if(!/^[\p{L}\p{N}][\p{L}\p{N}._ -]{0,39}$/u.test(id)||id in Object.prototype||id==='local')return error('한글, 영문, 숫자, 공백, 점, 하이픈, 밑줄만 사용할 수 있어요.');
 if(!prev&&profileOf(kind,id))return error('이 이름은 이미 사용 중이에요.');
 const host=f.elements.host.value.trim();
 if(!host||/[\s@/]/.test(host))return error('호스트 이름이나 IP 주소를 입력하세요.');
 const linked=$$('input[name=linked]:checked',f).map(el=>el.value.includes('/')?el.value:+el.value);
 if(prev&&!ownsTool(prev))return error('다른 컴퓨터의 연결입니다.');
 const next={owner:state.toolOwner,kind,id,env:environments[v('env')],shared:!!v('scope'),projects:linked,
  source:prev?.source??(typeof linked[0]==='number'?linked[0]:0),revision:(prev?.revision||0)+1,
  driver:kind==='DB'?dbDrivers[v('driver')]:'SSH',host,port:+f.elements.port.value,
  user:f.elements.user.value.trim(),database:f.elements.database?.value.trim()||''};
 state.perms[kind][id]=actions[kind].map((_,j)=>accessLevels[v('access'+j)]);
 if(prev){
  state.profiles[index]=next;
  for(const p of prev.projects)if(!linked.includes(p))detachProfile(prev,p)
 }else state.profiles.push(next);
 syncConnections();update();
 if(!prev&&linked.includes(toolProject())&&!ui.botPage)return useLink(next);
 connectionList(ui.linkList||'all')
}
function useLink(r){
 if(!ownsTool(r)||!r.projects.includes(toolProject()))return;
 if(r.kind==='DB'){selectDB(r.id);tool(4)}
 else{newTerminalTab(r.id);tool(3);focusTerminal()}
}
function linkAction(a,v,i){
 if(['editLink','useLink','linkToggle'].includes(a)&&!ownsTool(state.profiles[i]))return;
 switch(a){
 case 'links':return connectionList(v);
 case 'addLink':ui.linkList=ui.modal==='linkList'?ui.linkList:v;return linkForm(v);
 case 'editLink':return linkForm(state.profiles[i].kind,i);
 case 'useLink':return useLink(state.profiles[i]);
 case 'linkToggle':{
  const r=state.profiles[i],p=toolProject();
  if(r.projects.includes(p)){
   r.projects=r.projects.filter(x=>x!==p);detachProfile(r,p)
  }else r.projects.push(p);
  r.revision++;syncConnections();render();return connectionList(ui.linkList)
 }
 }
}
