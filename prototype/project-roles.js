'use strict';
// The coordinator selects ordinals, never provider settings, launch commands or
// instructions. Only the executing daemon can turn those ordinals into a role.
const projectRoles=(()=>{
 async function guide(s,plan){
  if(!s.localId||!agentOn(s)||!desktop.enabled)return null;
  const projects=plan?plan.allowed.map(r=>r.id):[s.localId];
  const {brief,stamp}=await localHost().command('projectRoles',{op:'guide',projects});
  return brief?{brief,projects,stamp,multi:!!plan}:null
 }
 async function resolve(guide,rows){
  if(!guide||!rows.length)return [];
  const {projects,stamp,multi}=guide;
  const picks=rows.map(row=>{
   const repo=multi?row.repo:1;
   if(!Number.isInteger(repo)||!projects[repo-1])throw Error('분배된 레포를 확인할 수 없어요.');
   return {project:projects[repo-1],profile:row.profile??null,include:row.include,exclude:row.exclude}
  });
  const {workers}=await localHost().command('projectRoles',{op:'resolve',projects,stamp,workers:picks});
  if(!Array.isArray(workers)||workers.length!==rows.length||workers.some((w,i)=>picks[i].profile!=null&&(!w?.choice||!w.preview)))throw Error('워커 역할을 확인하지 못했어요.');
  return workers
 }
 function describe(roles,rows,goal,defaults){
  return roles.map((role,i)=>role?{
   choice:role.choice,preview:role.preview,
   source:workerHint(rows[i],goal,defaults,role)||rows[i].model?'사용자 지정':role.provider||role.model?'역할 설정':'워커 기본값'
  }:null)
 }
 function detail(t){
  const role=t.roleProfile,p=role?.preview;
  if(!p)return '';
  const group=(names,inherit)=>names?.length?names.join(', '):inherit?'프로젝트 기본값':'선택 안 함';
  const line=(label,value)=>'<div class="small">'+esc(label)+' · '+esc(value)+'</div>';
  return '<details class="group workerRole" data-worker-role="'+esc(t.uid)+'"><summary>'+ic('ChevronRight',13,'caret')+'역할 · '+esc(p.name)+'</summary>'+
   line(role.source,providerNames[t.provider]+' · '+modelOf(t))+
   line('배정한 MCP',group(p.mcp,p.inheritMcp))+line('배정한 스킬',group(p.skills,p.inheritSkills))+
   (p.include?.length?line('이번 워커에 추가',p.include.join(', ')):'')+
   (p.exclude?.length?line('이번 워커에서 제외',p.exclude.join(', ')):'')+
   '<small class="fg3" data-role-receipt></small></details>'
 }
 async function receipt(el){
  const session=el?.dataset?.workerRole;
  if(!session||!el.open)return;
  const status=el.querySelector('[data-role-receipt]');
  if(!status)return;
  try{
   const {applied:a}=await localHost().command('projectRoles',{op:'applied',session});
   if(!el.open||!el.isConnected)return;
   const mcp=a?.managed?(a.mcp.join(', ')||'없음'):'CLI 기본값';
   status.textContent=a?'최근 완료한 실행에 전달 · '+providerNames[a.provider]+' '+(a.model||'기본 모델')+
    ' · MCP '+mcp+' · 스킬 '+(a.skills.join(', ')||'없음'):'아직 완료한 실행이 없어요.'
  }catch{status.textContent='최근 실행 구성을 확인하지 못했어요.'}
 }
 if(typeof document!=='undefined')document.addEventListener('toggle',ev=>receipt(ev.target),true);
 return {guide,resolve,describe,detail,receipt}
})();
