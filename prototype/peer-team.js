'use strict';

// The team this computer asked for in a paired conversation. Its host runs it
// and says what it does; here it is only shown while it lives, and stopped.
// How it ended is written into the conversation by the host.
const createPeerTeam=({rpc,usable,writable,phases,button,escape,offline,changed,notify,clock=Date.now})=>{
 const states={asking:'통합 검사 승인 대기',recovering:'다시 시작 중',stopping:'중단 중'};
 const live=t=>!!t&&(t.state==='multi'||!!states[t.state]);
 // Applying is not left half done, and one that starts again is not ready.
 const begun=t=>t.phase==='finishing'||(t.repos||[]).some(x=>x.applied);
 const stoppable=r=>writable(r)&&!r.offline&&(r.team.state==='asking'||r.team.state==='multi'&&!begun(r.team));
 // An answer counts for the conversation it was asked in, and only until a
 // stop was sent after it.
 const asked=r=>{
  const {id,peer,start}=r,stops=r.teamStops||0;
  return ()=>r.id===id&&r.peer===peer&&r.start===start&&(r.teamStops||0)===stops&&usable(r)
 };
 const put=(r,team)=>{
  const next=live(team)?team:null,same=JSON.stringify(next)===JSON.stringify(r.team||null);
  r.team=next;
  if(!same)changed(r)
 };
 // Asked again when the conversation moved, and in between while one runs.
 async function tick(r){
  if(!usable(r)||r.offline||r.teamAsking||r.teamStopping||r.teamless)return;
  const mark=r.seq+' '+(r.run||''),at=clock(),current=asked(r);
  if(!r.team&&r.teamMark===mark||at-(r.teamAt??-Infinity)<3000)return;
  r.teamAsking=true;r.teamAt=at;
  try{
   const {team}=await rpc(r,{action:'team'});
   // An answer from before the stop says less than the one to it.
   if(!current())return;
   r.teamMark=mark;put(r,team)
  }catch(e){
   // An older host has no such request. Asked again when it is opened again.
   if(!offline(e)&&current()){r.teamless=true;put(r,null)}
  }finally{r.teamAsking=false}
 }
 // `id` is the team of the button that was pressed, not the one known by now.
 async function stop(r,id){
  if(!r?.team||!id||r.teamStopping)return;
  if(r.team.id!==id)return notify('다른 팀 작업으로 바뀌어 중단하지 않았습니다.');
  if(!stoppable(r))return;
  r.teamStopping=true;r.teamStops=(r.teamStops||0)+1;
  const current=asked(r);
  changed(r);
  try{
   const {team}=await rpc(r,{action:'team',stop:id});
   if(!current())return;
   put(r,team);
   if(team&&team.id!==id)notify('다른 팀 작업으로 바뀌어 중단하지 않았습니다.');
   else if(team?.state==='complete')notify('이미 완료된 작업입니다.');
   else if(['multi','recovering'].includes(team?.state))notify('지금은 중단할 수 없습니다.')
  }catch(e){if(current())notify(e)}
  finally{r.teamStopping=false;r.teamAt=clock();changed(r)}
 }
 function progress(r){
  const t=r.team;
  // With no connection or grant there's no current state to report.
  if(!live(t)||!usable(r)||r.offline)return null;
  const total=t.repos?.length||0,applied=(t.repos||[]).filter(x=>x.applied).length;
  const label=(states[t.state]||phases[t.phase]||'작업 중')+(applied?' · 반영 '+applied+'/'+total:'');
  const action=r.teamStopping?'<span class="end">중단 요청 중</span>':stoppable(r)?button('peer:teamStop:'+t.id,'전체 작업 중단','flatBtn end'):'';
  return {run:t.run,id:t.id,label,action}
 }
 function bar(r,inlineId){
  const p=progress(r);
  if(!p||inlineId&&p.id===inlineId)return '';
  return '<div class="teamStrip"><div class="row wrap"><span role="status">'+escape(p.label)+'</span>'+p.action+'</div></div>'
 }
 return {tick,stop,bar,progress}
};
if(typeof module!=='undefined'&&module.exports)module.exports={createPeerTeam};
