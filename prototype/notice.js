'use strict';
// Desktop notifications for conversations that need the user. They follow the
// same rows as '확인할 대화'. The text is a title and a state, nothing else.
const noticeTypes={
 approval:['승인 요청',true],question:['질문',true],error:['오류',true],
 team:['팀 작업 완료',true],done:['일반 작업 완료',false]
};
// Compares what waits and what finished with the previous look. The first look
// after opening the app only records, so old requests are not announced again.
// The same goes for a computer that connects: its unknown conversations are
// recorded. One that was away keeps its last look, so what changed meanwhile is
// announced once and what already waited is not.
function noticeWatch(){
 let known=null,present=new Set();
 // rows: {key, source, wait, count, result, quiet, failed, team, teamBusy, plans}.
 // source is the paired computer, '' for this one. result is null while
 // running, team is the phase of a team that took part in the run.
 return (rows,settling=false)=>{
  const next=new Map(),events=[],sources=new Set(rows.map(r=>r.source||''));
  for(const [key,old] of known||[])if(!sources.has(old.source||''))next.set(key,old);
  for(const r of rows){
   const old=known?.get(r.key),back=!present.has(r.source||'');
   const teamed=!!r.teamBusy||old?.result===null&&old.teamed;
   next.set(r.key,{...r,teamed,last:r.result??old?.last});
   if(!known||settling||!old&&back)continue;
   const over=r.plans?.find(p=>!p.open&&p.over&&old?.plans?.some(x=>x.id===p.id&&x.open));
   if(r.wait&&r.daemonWait)continue;
   if(r.wait&&(r.wait!==old?.wait||r.count>old.count))events.push({key:r.key,type:/^(질문|판단)/.test(r.wait)?'question':'approval'});
   else if(over)events.push({key:r.key,type:'error',plan:over.id});
   else if(old&&r.result&&(old.result===null||back)){
    // A team ends without a run of its own, so the result can look the same.
    // Between planning and the run itself the previous result shows again.
    const type=teamed&&r.team?{done:'team',failed:'error'}[r.team]:r.result===old.last||r.quiet?'':r.failed?'error':'done';
    const plan=teamed&&r.team?null:r.plans?.find(p=>p.last&&!p.open);
    if(type)events.push({key:r.key,type,...(plan&&{plan:plan.id})})
   }
  }
  known=next;present=sources;
  return events
 }
}

const notices=(()=>{
 const watch=noticeWatch(),shown=new Set();
 // Runs that went on without a window replay their requests right after start.
 let status='',settled=Infinity,target=null;
 // macOS keeps notifications after Skiff quits, so each one goes only when its
 // own conversation is read. Windows clears only window-owned chat alerts.
 let ready=false,reading=0,last=null;
 const native=()=>desktop.enabled&&!desktop.child;
 const call=request=>window.__TAURI__.core.invoke('notice',{request});
 const wants=type=>state.notices?.[type]??noticeTypes[type][1];
 const usable=()=>native()&&['on','ask','blocked'].includes(status);
 const selectedBot=()=>remoteUI.botRoom?.()?.key||(remoteUI.current?.()?.bot?remoteUI.current().key:null);
 const selected=()=>selectedBot()||openChat();
 const mainKey=()=>selectedBot()||openMain();
 // Why a request that waited for its plan needs the user.
 const remotePlans=r=>(r.limits||[]).map(l=>({id:l.id,last:l.last,open:l.open,over:l.over||'',text:l.over?limitText(limitOf({limit:l})):recoverClass.quota}));
 function rows(){
  const waits=new Map(waitingChats().map(r=>[r.key,r])),all=new Map();
  const add=(key,row)=>all.set(key,{key,wait:waits.get(key)?.kind||'',count:waits.get(key)?.count||0,title:waits.get(key)?.title||'',...row});
  for(const s of state.sessions){
   if(s.deleted||s.parent!==null||!s.provider)continue;
   const plans=hostQueue.plans(s);
   add(s.uid,{title:s.name,where:projectFor(s)?.name,...localResult(s,teamBusy(s),plans),plans,
    failed:['failed','stopped'].includes(s.run?.phase),team:teamResult(s)||s.team?.phase,teamBusy:teamBusy(s)})
  }
  const allRooms=remoteUI.rooms(),rooms=allRooms.filter(r=>r.peer&&!remoteUI.offline(r.peer)),teams=remoteTeams(rooms);
  for(const r of rooms)if(!r.parent)
   add(remoteUI.keyOf(r),{source:r.peer,title:remoteUI.title(r),where:r.host,...remoteResult(r),plans:remotePlans(r),failed:r.status==='실패',
    team:{완료:'done',실패:'failed'}[r.status],teamBusy:teams.has(r.peer+'/'+r.id)});
  for(const key of waits.keys()){
   const source=key.includes('/')?key.split('/')[0]:'';
   if(!all.has(key)&&!(source&&remoteUI.offline(source)))add(key,{source,result:null})
  }
  // The owner AND each paired daemon observe the original scheduled turn.
  // Its follow-ups go back to the usual desktop notification rules.
  for(const r of allRooms)if(r.bot&&r.daemonWait){
   const row=all.get(remoteUI.keyOf(r));if(row)row.daemonWait=true
  }
  return [...all.values()]
 }
 function sync(){
  if(!native())return;
  // A click can arrive before the other computer's list does.
  if(target&&!awaited())target=null;
  else if(target&&!target.found&&find(target.key)){
   const t=target;t.found=true;setTimeout(()=>{if(target===t)open(t.key)},0)
  }
  if(mac){const key=mainKey();if(key!==last){last=key;look()}}
  if(!realWorkspace())return;
  const list=rows();
  for(const {key,type,plan} of watch(list,Date.now()<settled)){
   if(!usable()||!wants(type))continue;
   const r=list.find(x=>x.key===key);
   shown.add(key);
   call({action:'show',key,title:r.title||'Skiff',body:[plan&&r.plans.find(p=>p.id===plan).text||r.wait||{error:'오류로 중단됨',team:'팀 작업 완료',done:'완료'}[type],r.where].filter(Boolean).join(' · ')})
    .then(x=>{status=x.state==='seen'?status:x.state},()=>{})
  }
 }
 function find(key){
  const row=[...waitingChats(),...unreadChats()].find(r=>r.key===key);
  if(row)return row.go;
  const i=state.sessions.findIndex(s=>s.uid===key&&!s.deleted);
  if(i>=0)return 'session:'+i;
  const room=remoteUI.rooms().find(r=>remoteUI.keyOf(r)===key);
  if(room?.bot&&!room.peer){
   const thread=threads.findIndex(t=>liveBots.matches(t,room));
   return thread>=0?'thread:'+thread:''
  }
  return room?.peer?'peer:room:'+key:''
 }
 function open(key){
  // The latest click wins over one still waiting for its computer.
  target=null;
  const go=find(key);
  if(dialog.open)closeModal();
  if(go){look();return perform(go)}
  if(key.includes('/'))target={key,until:Date.now()+30000,from:selected()}
 }
 function awaited(){return !!target&&Date.now()<=target.until&&selected()===target.from}
 // A click brings Skiff forward before it names its conversation. The wait
 // keeps the one that was open until then from counting as read.
 function look(){
  if(!ready)return;
  clearTimeout(reading);reading=setTimeout(read,1000)
 }
 function read(){
  if(awaited())return look();
  const key=mainKey();
  // The host does nothing unless Skiff is in front.
  if(key&&!document.hidden)call({action:'read',key}).catch(()=>{})
 }
 function clear(){
  if(!shown.size)return;
  shown.clear();call({action:'clear'}).catch(()=>{})
 }
 async function routine(){
  if(mac||!native())return;
  const result=await call({action:'routine'}).catch(()=>null);
  if(result?.key)open(result.key)
 }
 async function start(){
  if(!native())return;
  settled=Date.now()+5000;
  window.addEventListener('focus',()=>{
   // The user may be coming back from System Settings.
   if(mac)refresh('status');
   else clear()
  });
  const {listen}=window.__TAURI__.event,heard=[listen('notice-open',e=>open(e.payload))];
  if(!mac)call({action:'clear'}).catch(()=>{});
  const checked=check();
  if(mac){
   // Any Skiff window came forward, not only this one.
   heard.push(listen('notice-focus',look));
   document.addEventListener('visibilitychange',look);
   await Promise.all(heard);
   // The click that started the app came before anyone listened. Nothing
   // counts as read until it has opened its conversation.
   const {key}=await call({action:'opened'}).catch(()=>({}));
   if(key)open(key);
   ready=true;look()
  }else await routine();
  await checked
 }
 const check=(action='status')=>call({action}).then(r=>{status=r.state},error=>{
  if(action==='ask')toast(String(error));
  else status=''
 });
 async function refresh(action){
  const before=status;
  await check(action);
  if(status!==before)refreshSettings(6)
 }
 const view=()=>(status==='blocked'?'<p class="gold">'+(mac?'macOS 시스템 설정':'Windows 설정')+'에서 Skiff 알림이 꺼져 있습니다.</p>':'')+
  setGroup('',(status==='ask'?setLine('macOS 알림',btn('noticeAsk','허용','setPick')):'')+
   each(Object.entries(noticeTypes),([type,[name]])=>setToggle(name,'data-notice="'+type+'"',wants(type))));
 async function set(type,on){
  (state.notices||={})[type]=on;await save();
  if(native()&&['approval','question'].includes(type))await hostStore.flush()
 }
 return {sync,start,view,set,usable,open,routine,ask:()=>refresh('ask')}
})();
