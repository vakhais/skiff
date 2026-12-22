'use strict';
// Messages for a paired conversation that its computer has not started yet.
// They stay on the device that wrote them, one list per recipient. An id is
// kept until the host has answered it, so a lost reply never runs twice.
function createPeerQueue(io){
 const all=new Map(),shadows=new Map(),KEPT=6*24*3600*1000;
 const fresh=()=>({items:[],steers:[],notes:[],after:null,stopped:null});
 const ready=Promise.resolve(io.store.load()).then(rows=>{
  for(const [key,row] of rows||[]){
   const now=all.get(key),old={...fresh(),...row};
   // The host forgets an id after a week. Then only the user can tell.
   for(const x of old.items)if(x.sending&&io.time()-x.sentAt>KEPT){x.sending=false;x.id=io.id();old.after=null}
   for(const p of old.steers)p.unsure=true;
   all.set(key,now?{...old,items:[...old.items,...now.items],steers:[...old.steers,...now.steers],notes:[...old.notes,...now.notes]}:old)
  }
 }).catch(()=>{});
 const get=key=>all.get(key)||all.set(key,fresh()).get(key);
 const items=key=>all.get(key)?.items||[];
 const notes=key=>all.get(key)?.notes||[];
 function keep(key){
  const q=all.get(key);
  if(!q)return;
  if(!q.items.length&&!q.steers.length&&!q.notes.length){all.delete(key);shadows.delete(key);return io.store.put(key,null)}
  const {items,steers,notes,after,stopped}=q;
  return io.store.put(key,{items,steers:steers.map(({busy,...p})=>p),notes,after,stopped})
 }
 const scope=r=>({provider:r.provider,mode:r.composer?.mode??null,plan:r.composer?.plan??null,model:r.composer?.model??null});
 // A model the host had not named yet is not a changed one.
 const same=(a,b)=>['provider','mode','plan','model'].every(k=>a[k]===b[k]||k==='model'&&(a[k]==null||b[k]==null));
 function reason(room,item=items(room.key)[0]){
  if(!item||item.sending)return '';
  if(item.lost)return '첨부한 화면의 브라우저 권한이 바뀌었습니다. 초안으로 옮겨 확인하세요.';
  return same(item.scope,scope(room))?'':'수신자, 모델 또는 권한이 달라 대기 중입니다.'
 }
 const locked=r=>r.worktree||r.limited||r.blocked;
 const busy=e=>/실행 중입니다|실행이 진행 중/.test(String(e));
 // One being confirmed stays first, then the ones a turn gave back.
 const front=q=>{const i=q.items.findIndex(x=>!x.sending&&!x.back);return i<0?q.items.length:i};
 async function add(room,{text,refs=[],shots=null,id=io.id()},first=false){
  await ready;
  const q=get(room.key),item={id,text,refs,shots,scope:scope(room)};
  q.items.splice(first&&q.items.length?+!!q.items[0].sending:q.items.length,0,item);
  if(room.run)q.after=room.run;
  await keep(room.key);io.changed(room.key);
  return item
 }
 async function interrupt(room,item){
  const run=room.run;
  await add(room,item,true);
  const q=get(room.key);
  if(!run)return advance(room);
  q.stopped=run;await keep(room.key);
  try{const r=await io.rpc(room,{op:'cancel',id:io.id(),run});if(r?.error)throw r.error}
  catch(e){
   // It may have ended by itself; then the queue goes on as usual.
   if(q.stopped===run)q.stopped=null;
   await keep(room.key);io.failed(room,e)
  }
 }
 const row=(room,run)=>room.turns?.get(run);
 function echo(room,p){
  const t=row(room,p.run);
  if(!t||t.steers?.some(x=>x.id===p.id))return;
  (t.steers||=[]).push({id:p.id,text:p.text,status:'sent',time:p.time});t.revision=(t.revision||0)+1
 }
 async function steer(room,text){
  await ready;
  const q=get(room.key),p={id:io.id(),text,run:room.run,time:io.clock(),unsure:true};
  q.steers.push(p);echo(room,p);
  await keep(room.key);io.changed(room.key);
  return pass(room,q,p)
 }
 async function pass(room,q,p){
  if(p.busy)return;
  p.busy=true;
  try{
   const r=await io.rpc(room,{op:'steer',id:p.id,run:p.run,prompt:p.text});
   if(r?.error)throw r.error;
   p.unsure=false
  }catch(e){
   if(io.offline(e))return io.failed(room,e);
   back(room,q,p,true)
  }finally{p.busy=false}
  await keep(room.key);settle(room,q);io.changed(room.key);
  if(!room.run)return advance(room)
 }
 // The turn did not take it: next in line, once.
 function back(room,q,p,known){
  const i=q.steers.indexOf(p);
  if(i<0)return;
  q.steers.splice(i,1);
  q.items.splice(front(q),0,{id:io.id(),text:p.text,refs:[],shots:null,scope:scope(room),back:true});
  q.after=known?room.run||p.run:null;
  const t=row(room,p.run),x=t?.steers?.find(x=>x.id===p.id);
  if(x){x.status='returned';t.revision=(t.revision||0)+1}
 }
 function settle(room,q){
  let changed=false;
  for(const p of [...q.steers]){
   if(p.busy||p.unsure)continue;
   const t=row(room,p.run),x=t?.steers?.find(x=>x.id===p.id);
   if(x?.status==='delivered'){q.steers.splice(q.steers.indexOf(p),1);changed=true}
   else if(x?.status==='returned'||t&&!t.streaming){back(room,q,p,x?.status==='returned');changed=true}
  }
  if(changed){keep(room.key);io.changed(room.key)}
 }
 // Runs the next message when the turn before it completed, or was stopped to
 // make room. Anything else keeps the queue until the user continues it.
 async function advance(room,force=false){
  await ready;
  const key=room.key,q=all.get(key);
  if(!q||room.offline||!room.rows)return;
  for(const p of [...q.steers])if(p.unsure&&!p.busy)await pass(room,q,p);
  settle(room,q);
  const head=q.items[0];
  if(!head||q.busy||room.offline)return;
  if(!head.sending){
   if(room.run){if(q.after!==room.run){q.after=room.run;await keep(key)}return}
   if(room.setting||locked(room)||!force&&(io.editing()||!q.after))return;
   if(!force){
    const t=row(room,q.after);
    if(!t||t.streaming)return;
    if(t.error&&q.stopped!==q.after){q.after=null;await keep(key);return io.changed(key)}
   }
   if(reason(room,head))return io.changed(key)
  }
  return deliver(room,q,head)
 }
 async function deliver(room,q,item){
  const key=room.key;
  q.busy=true;
  try{
   let request;
   try{request=io.payload(room,item)}catch(e){q.after=null;io.notify(e);return}
   if(!request)return;
   // Ask about the same request, not one with today's settings.
   if(item.sending)request.composerRevision=item.rev;
   else{Object.assign(item,{sending:true,rev:request.composerRevision,sentAt:io.time()});await keep(key)}
   if(request.composerRevision===undefined)delete request.composerRevision;
   let result;
   try{result=await io.rpc(room,{...request,id:item.id});if(result?.error)throw result.error}
   catch(e){
    if(io.offline(e))return io.failed(room,e);
    // Refused before it started, so the next try is a new request.
    Object.assign(item,{sending:false,rev:undefined,sentAt:undefined,id:io.id()});
    // Without a turn to wait for, only trying again tells when it is free.
    if(busy(e))io.later(()=>advance(io.current(key)||room,!q.after));
    else{q.after=null;io.failed(room,e);io.notify(e)}
    await keep(key);return
   }
   const at=q.items.indexOf(item);if(at>=0)q.items.splice(at,1);
   q.after=result?.run||null;q.stopped=null;room.run=result?.run||room.run;
   await keep(key);io.started(room,result?.run)
  }finally{q.busy=false;io.changed(key)}
 }
 // Edits never touch a message whose result is still being confirmed.
 async function change(key,op,i,text){
  await ready;
  const q=all.get(key),item=q?.items[i];
  if(!item||item.sending)return null;
  if(op==='edit')item.text=text;
  else if(op==='delete')q.items.splice(i,1);
  else{
   const to=op==='up'?i-1:i+1;
   if(!q.items[to]||q.items[to].sending)return null;
   q.items.splice(i,1);q.items.splice(to,0,item)
  }
  delete item.back;
  await keep(key);io.changed(key);
  return item
 }
 function setNotes(key,list){
  const q=get(key);q.notes=list;keep(key)
 }
 function clear(key){all.delete(key);shadows.delete(key);return io.store.put(key,null)}
 // Conversations this device may no longer open take their messages along.
 async function prune(peer,visible){
  await ready;
  for(const key of [...all.keys()])if(key.startsWith(peer+'/')&&!visible.has(key))await clear(key)
 }
 async function dropShots(peer,scopes){
  await ready;
  for(const [key,q] of all)if(key.startsWith(peer+'/')){
   const gone=q.items.filter(x=>x.shots&&!scopes.has(x.shots.scope));
   if(!gone.length)continue;
   for(const x of gone){x.refs=[];x.shots=null;x.lost=true}
   await keep(key);io.changed(key)
  }
 }
 // A conversation that is not on screen still goes on with its queue.
 async function tick(rooms,shown){
  await ready;
  for(const r of rooms){
   const q=all.get(r.key);
   if(!q||!q.items.length&&!q.steers.length||r.key===shown||
    !q.after&&!q.steers.length&&!q.items[0]?.sending&&r.status!=='실행 중'){shadows.delete(r.key);continue}
   const room=shadows.get(r.key)||{nextId:0};
   shadows.set(r.key,Object.assign(room,r));
   if(room.reading)continue;
   room.reading=true;
   try{
    const rows=await io.sync(room);
    room.rows=rows;room.run=(rows.findLast(t=>!t.worker&&t.streaming)||rows.findLast(t=>t.streaming))?.run||null;
    if(!io.current(r.key))await advance(room)
   }catch(e){if(!io.offline(e))shadows.delete(r.key)}
   finally{room.reading=false}
  }
 }
 return {ready,items,notes,setNotes,add,interrupt,steer,advance,change,clear,prune,dropShots,tick,reason,busy}
}
if(typeof module!=='undefined'&&module.exports)module.exports={createPeerQueue};
