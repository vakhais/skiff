'use strict';
// Desktop notifications for conversations that need the user. They follow the
// same rows as '확인할 대화'. The text is a title and a state, nothing else.
const noticeTypes={
 approval:['승인 요청',true],question:['질문',true],error:['오류',true],
 team:['팀 작업 완료',true],done:['일반 작업 완료',false]
};
// Compares what waits and what finished with the previous look. The first look
// after opening the app only records, so old requests are not announced again.
function noticeWatch(){
 let known=null;
 // rows: {key, wait, count, result, quiet, failed, team}. result is null while
 // running, team is the phase of a team that took part in the run.
 return rows=>{
  const next=new Map(),events=[];
  for(const r of rows){
   const old=known?.get(r.key),teamed=!!r.teamBusy||old?.result===null&&old.teamed;
   next.set(r.key,{...r,teamed,last:r.result??old?.last});
   if(!known)continue;
   if(r.wait&&(r.wait!==old?.wait||r.count>old.count))events.push({key:r.key,type:/^(질문|판단)/.test(r.wait)?'question':'approval'});
   // Between planning and the run itself the previous result shows again.
   else if(old&&old.result===null&&r.result&&r.result!==old.last&&!r.quiet){
    const type=r.failed?'error':teamed?{done:'team',failed:'error'}[r.team]:'done';
    if(type)events.push({key:r.key,type})
   }
  }
  known=next;
  return events
 }
}

const notices=(()=>{
 const watch=noticeWatch(),shown=new Set();
 let status='';
 const native=()=>desktop.enabled&&!desktop.child;
 const call=request=>window.__TAURI__.core.invoke('notice',{request});
 const wants=type=>state.notices?.[type]??noticeTypes[type][1];
 const usable=()=>native()&&['on','blocked'].includes(status);
 function rows(){
  const waits=new Map(waitingChats().map(r=>[r.key,r])),all=new Map();
  const add=(key,row)=>all.set(key,{key,wait:waits.get(key)?.kind||'',count:waits.get(key)?.count||0,title:waits.get(key)?.title||'',...row});
  for(const s of state.sessions){
   if(s.deleted||s.parent!==null||!s.provider)continue;
   add(s.uid,{title:s.name,where:projectFor(s)?.name,...localResult(s,teamBusy(s)),
    failed:['failed','stopped'].includes(s.run?.phase),team:s.team?.phase,teamBusy:teamBusy(s)})
  }
  for(const r of remoteUI.rooms())if(r.peer&&!r.parent&&!remoteUI.offline(r.peer))
   add(remoteUI.keyOf(r),{title:remoteUI.title(r),where:r.host,...remoteResult(r),failed:r.status==='실패'});
  for(const [key,r] of waits)if(!all.has(key))add(key,{result:null});
  return [...all.values()]
 }
 function sync(){
  if(!native()||!realWorkspace())return;
  const list=rows();
  for(const {key,type} of watch(list)){
   if(!usable()||!wants(type))continue;
   const r=list.find(x=>x.key===key);
   shown.add(key);
   call({action:'show',key,title:r.title||'Skiff',body:[r.wait||{error:'오류로 중단됨',team:'팀 작업 완료',done:'완료'}[type],r.where].filter(Boolean).join(' · ')})
    .then(x=>{status=x.state==='seen'?status:x.state},()=>{})
  }
 }
 function open(key){
  const row=[...waitingChats(),...unreadChats()].find(r=>r.key===key);
  if(dialog.open)closeModal();
  if(row)return perform(row.go);
  const i=state.sessions.findIndex(s=>s.uid===key&&!s.deleted);
  if(i>=0)return perform('session:'+i);
  if(remoteUI.rooms().some(r=>r.peer&&remoteUI.keyOf(r)===key))perform('peer:room:'+key)
 }
 function clear(){
  if(!shown.size)return;
  shown.clear();call({action:'clear'}).catch(()=>{})
 }
 async function start(){
  if(!native())return;
  window.addEventListener('focus',clear);
  window.__TAURI__.event.listen('notice-open',e=>open(e.payload));
  call({action:'clear'}).catch(()=>{});
  await check()
 }
 const check=()=>call({action:'status'}).then(r=>{status=r.state},()=>{status=''});
 const view=()=>(status==='blocked'?'<p class="gold">Windows 설정에서 Skiff 알림이 꺼져 있습니다.</p>':'')+
  each(Object.entries(noticeTypes),([type,[name]])=>field(name,'<input type="checkbox" data-notice="'+type+'" '+(wants(type)?'checked':'')+'>'));
 function set(type,on){(state.notices||={})[type]=on;save()}
 return {sync,start,check,view,set,usable,open}
})();
