'use strict';
// Messages for a paired conversation that its computer has not started yet.
// They stay on the device that wrote them, one list per recipient. An id is
// kept until the host has answered it, so a lost reply never runs twice.
// A host that keeps requests itself (room.hosted, docs/38) takes each one
// over with its answer. It owns their order and their start from then on.
function createPeerQueue(io){
 const all=new Map(),shadows=new Map(),KEPT=6*24*3600*1000;
 // What such hosts have, and what was written too recently to show.
 const kept=new Map(),young=new Set();
 // The pairing a list was written under: '' for one from before they had an
 // id, null for a computer that is not paired, undefined while not known.
 const link=key=>io.pairing(key.split('/')[0]);
 const fresh=key=>({items:[],steers:[],notes:[],after:null,stopped:null,pair:link(key)??undefined});
 let unreadable=false,reading=null;
 // An older version deletes the lists of conversations its host does not
 // name. One that is not made yet has a name that version leaves alone.
 // It would also send what was taken back here and is not cancelled there yet,
 // and a message without its references or the work it waits for. From the
 // first such one on, a list has a name of its own as well.
 const UNMADE='new:',LATER='later:';
 const empty=q=>!q.items.length&&!q.steers.length&&!q.notes.length&&!q.edit;
 const rowsOf=(key,row)=>{
  const made=!key.endsWith('/0'),own=made||!row?.room?row:null;
  const live=own?.items.filter(x=>!x.drop)||[],at=live.findIndex(x=>x.cites?.length||x.needs?.length||x.ask);
  const first=own&&{...own,items:at<0?live:live.slice(0,at)},rest=own?.items.filter(x=>!first.items.includes(x))||[];
  return [...(made?[]:[[UNMADE+key,own?null:row]]),[key,first&&!empty(first)?first:null],
   [LATER+key,rest.length?{items:rest,steers:[],notes:[],after:own.after,stopped:own.stopped,pair:own.pair}:null]]
 };
 // What was taken back is told first, the others go behind the rest again.
 const joined=rows=>{
  const all=new Map(rows);
  for(const [name,row] of rows)if(name.startsWith(LATER)){
   const key=name.slice(LATER.length),own=all.get(key)||{...row,items:[]};
   all.delete(name);
   all.set(key,{...own,items:[...row.items.filter(x=>x.drop),...own.items,...row.items.filter(x=>!x.drop)]})
  }
  return all
 };
 // All lists come in at once, so that is done once, also when several of
 // them find that the storage did not open. A failed read can be repeated.
 const read=()=>reading??=Promise.resolve().then(io.store.load).then(rows=>{
  if(rows===null)throw Error('storage');
  unreadable=false;
  for(const [name,row] of joined(rows||[])){
   const key=name.startsWith(UNMADE)?name.slice(UNMADE.length):name;
   // It was removed while the storage could not be reached.
   if(gone.has(key))continue;
   const now=all.get(key),old={...fresh(key),pair:undefined,...row};
   // The host forgets an id after a week. Then only the user can tell, and
   // only the user's decision makes it another request.
   for(const x of old.items)if(x.sending&&io.time()-x.sentAt>KEPT){x.sending=false;x.unsure=true;old.after=null}
   for(const p of old.steers)p.unsure=true;
   // An id is one request. What is here already is newer than what was read.
   const more=k=>{const ids=new Set(now?.[k].map(x=>x.id));return old[k].filter(x=>!ids.has(x.id)&&ids.add(x.id)).concat(now?.[k]||[])};
   const list={...old,...(now?.room?{room:now.room}:{}),...(now?.edit?{edit:now.edit}:{}),items:more('items'),steers:more('steers'),notes:more('notes')};
   all.set(key,now?Object.assign(now,list):list)
  }
  sift()
 }).catch(()=>{unreadable=true}).finally(()=>{reading=null});
 const ready=read();

 // Storing. A change is made to a copy, written, and only then does it count.
 // One after another for each list, so that a slow write is never followed
 // by an older state.
 const lanes=new Map(),moved=new Map(),faults=new Map(),stale=new Set(),gone=new Set(),passing=new WeakSet(),saving=new Set();
 const FULL='대기열을 저장하지 못했어요. 저장 공간을 확인하고 다시 시도하세요.';
 function lane(key,run){
  const done=(lanes.get(key)||ready).then(run);
  const end=done.catch(()=>{}).then(()=>{if(lanes.get(key)===end)lanes.delete(key)});
  lanes.set(key,end);
  return done
 }
 // Unpairing ends what was written under that pairing, also when it could
 // not be removed then and the same computer is paired again.
 function sift(){
  for(const [key,q] of all){
   const now=link(key);
   if(now===undefined||q.pair===now)continue;
   if(now!==null&&(q.pair===undefined||!now)){
    const old=q.pair===undefined&&!now;
    q.pair=now;
    if(old)continue;
    // An older version wrote the list or the pairing, and nothing tells
    // whether they belong together. The user decides.
    q.items=[...q.steers.map(p=>({id:p.id,text:p.text,refs:[],shots:null,scope:{}})),...q.items];q.steers=[];q.after=null;
    for(const x of q.items)Object.assign(x,{sending:false,unsure:true,asked:true});
   }else forget(key);
   settled(key,()=>{})
  }
 }
 function forget(key){
  kept.delete(key);all.delete(key);shadows.delete(key);faults.delete(key);gone.add(key);stale.add(key)
 }
 const written=key=>{gone.delete(key);stale.delete(key)};
 // All of these lists or none of them.
 async function write(changes){
  if(unreadable)return false;
  const rows=changes.flatMap(([key,q])=>{
   if(!q||empty(q))return rowsOf(key,null);
   const {items,steers,notes,after,stopped,room,pair,edit}=q;
   return rowsOf(key,{...(room?{room}:{}),...(edit?{edit}:{}),items,steers,notes,after,stopped,pair})
  });
  try{return await io.store.put(rows)!==null}catch{return false}
 }
 function fault(key,quiet){
  const known=faults.has(key);
  // What goes on by itself tries again after a while, and says so once.
  faults.set(key,io.time()+3000);
  if(!quiet||!known)io.notify(FULL);
  io.changed(key)
 }
 function replace(old,x){
  for(const k of Object.keys(old))if(!(k in x))delete old[k];
  return Object.assign(old,x)
 }
 // `settled`: it has already happened at the host and counts either way.
 // `auto`: not a decision of the user. `own`: the caller reports a failure.
 // Resolves with false if it could not be stored, null if nothing changed.
 function commit(key,change,{settled=false,auto=settled,own=false,room=null}={}){
  return lane(key,async()=>{
   const to=moved.get(key);
   if(to)return commit(to.key,change,{settled,auto,own});
   if(unreadable)await read();
   sift();
   const now=all.get(key)||fresh(key),was=new Map();
   const copy=x=>{const c={...x};was.set(c,x);return c};
   const next={...now,room:now.room||room,items:now.items.map(copy),steers:now.steers.map(copy)};
   if(change(next)===false)return null;
   const kept=await write([[key,next]]);
   if(kept){faults.delete(key);written(key)}
   else{
    if(!own)fault(key,auto);
    if(!settled)return false;
    stale.add(key)
   }
   const live=x=>was.has(x)?replace(was.get(x),x):x;
   Object.assign(now,{items:next.items.map(live),steers:next.steers.map(live),after:next.after,stopped:next.stopped});
   if(next.room)now.room=next.room;
   if(empty(now)){all.delete(key);shadows.delete(key)}else all.set(key,now);
   return kept
  })
 }
 const settled=(key,change)=>commit(key,change,{settled:true});
 const byId=(q,item)=>q.items.find(x=>x.id===item.id);
 const get=key=>all.get(key)||all.set(key,fresh(key)).get(key);
 const mine=key=>all.get(key)?.items||[];
 // Shown here: not too recent, and not in the host's list already.
 function own(key){
  const at=new Set(kept.get(key)?.items.map(x=>x.id));
  return mine(key).filter(x=>!young.has(x.id)&&(x.drop||!at.has(x.id)))
 }
 // The host's rows first, then what it has not confirmed.
 const claimed=key=>kept.get(key)?.items.find(x=>x.state==='window');
 function items(key){
  const list=kept.get(key);
  return [...(list?list.items.map((x,i)=>({...x,host:true,refs:(x.screens||[]).map(r=>({...r,browserImage:true})),sending:x.state!=='waiting',
    quiet:!i&&x.state==='waiting'&&!x.reason&&!x.hold&&!list.pause&&!list.held})).filter(x=>!x.quiet&&x.state!=='returned'&&x.state!=='window'):[]),
   ...own(key)]
 }
 const notes=key=>all.get(key)?.notes||[];
 const scope=r=>({provider:r.provider,mode:r.composer?.mode??null,plan:r.composer?.plan??null,model:r.composer?.model??null,...(r.composer?.effort?{effort:r.composer.effort}:{})});
 // A model the host had not named yet is not a changed one.
 const same=(a,b)=>['provider','mode','plan','model','effort'].every(k=>a[k]===b[k]||k==='model'&&(a[k]==null||b[k]==null));
 const unsure='실행 여부를 확인하지 못했어요. 대화를 확인하고 다시 보내세요.';
 const changedScope='수신자, 모델 또는 권한이 달라 대기 중입니다.';
 function reason(room,item=mine(room.key)[0]){
  if(!item||item.sending)return '';
  if(item.unsure)return unsure;
  if(item.lost)return '첨부한 화면의 브라우저 권한이 바뀌었습니다. 초안으로 옮겨 확인하세요.';
  return same(item.scope,scope(room))?'':changedScope
 }
 // Why the first message waits, and whether the user can send it on.
 function status(room){
  if(!room.hosted){
   const why=reason(room);
   return {reason:why||(room.run?'이 기기에서 전송 대기':''),go:!room.run&&(!why||mine(room.key)[0]?.unsure)}
  }
  const list=kept.get(room.key),told=list&&io.wait(list,room.host);
  const rest=own(room.key),item=rest[0];
  if(item&&faults.has(room.key))return {reason:FULL,go:!room.offline};
  // What the host holds goes first. When that needs no word, a message here
  // that has not reached it does, but the button is not about that one.
  if(told&&(told.reason||told.go||!item))return told;
  if(!item)return {reason:'',go:false};
  if(told)return {reason:item.failed||(item.unsure||item.lost?reason(room,item):room.offline?rest.length+'건 연결되면 전송':rest.length+'건 접수 확인 중'),go:false};
  if(item.drop)return {reason:'취소 확인 중',go:false};
  if(item.lost)return {reason:reason(room,item),go:false};
  if(item.unsure||item.failed)return {reason:item.failed||unsure,go:!room.offline};
  if(!item.way&&!item.sending&&all.get(room.key).after===null)return {reason:reason(room,item),go:!room.offline&&same(item.scope,scope(room))};
  return {reason:room.offline?'연결되면 전송':'이 기기에 저장됨 · 접수 확인 중',go:false}
 }
 const locked=r=>r.worktree||r.limited||r.blocked;
 const busy=e=>/실행 중입니다|실행이 진행 중/.test(String(e));
 // One being confirmed stays first, then the ones a turn gave back.
 const front=q=>{const i=q.items.findIndex(x=>!x.sending&&!x.back);return i<0?q.items.length:i};
 async function add(room,{text,refs=[],shots=null,id=io.id()},first=false){
  const {key,run}=room,item={id,text,refs,shots,scope:scope(room)};
  await saveNew(key,q=>{
   q.items.splice(first&&q.items.length?+!!q.items[0].sending:q.items.length,0,item);
   if(run)q.after=run;
   if(first&&run){q.stopped=run;item.cancel={run,id:io.id()}}
  });
  io.changed(key);
  return item
 }
 // One at a time: a second click finds the first one still being stored.
 async function saveNew(key,change,room){
  if(saving.has(key))throw Error('대기열을 저장 중입니다.');
  saving.add(key);
  try{if(!await commit(key,change,{own:true,room}))throw Error('대기열을 저장하지 못했어요. 초안을 확인하세요.')}
  finally{saving.delete(key)}
 }
 async function interrupt(room,item,saved=()=>{}){
  const head=await add(room,item,true);
  saved();
  if(!head.cancel)return advance(room);
  return stop(room,head)
 }
 // Replay an unacknowledged interrupt only against its original run.
 async function stop(room,head){
  const key=room.key,q=all.get(key);
  if(!q||q.cancelling||!q.items.includes(head))return;
  const {run,id}=head.cancel;
  q.cancelling=true;
  try{
   const r=await io.rpc(room,{op:'cancel',id,run});
   if(r?.error)throw r.error;
   await settled(key,n=>{const x=byId(n,head);if(!x)return false;delete x.cancel})
  }
  catch(e){
   if(!io.offline(e))await settled(key,n=>{
    if(n.stopped===run)n.stopped=null;
    const x=byId(n,head);if(x)delete x.cancel
   });
   io.failed(room,e)
  }finally{q.cancelling=false}
 }
 // One message for a host that keeps them. It is stored before the draft
 // goes, and handed over in the order it was written.
 async function send(room,{text,refs=[],shots=null,needs=null,cites=null,ask=false,id=io.id()},way='queue',saved=()=>{}){
  // What was picked cannot join a turn that runs, like a picture.
  if(needs||cites?.length&&way==='steer')way='queue';
  // A first message knows its id. Stored before the app ended, it is here.
  await ready;
  const kept=all.get(room.key)?.items.find(x=>x.id===id&&!x.drop);
  if(kept){saved();hand(room);return kept}
  const item={id,text,refs,shots,...(ask?{ask:true}:{}),...(needs?{needs}:{}),...(cites?.length?{cites}:{}),scope:scope(room),way,...(way==='queue'?{}:{target:room.run}),
   ...(room.composer?.rev?{rev:room.composer.rev}:{}),...(room.chatRevision==null?{}:{chat:room.chatRevision})};
  young.add(id);
  try{await saveNew(room.key,q=>{q.items.push(item)},room.unmade?record(room):null)}
  catch(e){young.delete(id);throw e}
  const at=moved.get(room.key)||room,key=at.key;
  saved();
  io.soon(()=>{if(young.delete(id)&&mine(key).includes(item))io.changed(key)});
  io.changed(key);hand(at);
  return item
 }
 // A conversation that is written while its computer is away. It has a fixed
 // id until that computer makes it, together with its first message.
 // The same way while it is there: stored first, so neither the message nor
 // what it refers to can get lost between the two.
 const begin=(room,message,saved)=>send(room,message,'queue',saved);
 const record=r=>Object.fromEntries(['key','peer','id','start','session','unmade','untitled','target','provider','first','scope','group','repoKey','repoCount','repo','name','status']
  .filter(k=>r[k]!==undefined).map(k=>[k,r[k]]));
 // What it became since the app started.
 const creation=({id,target,provider,first})=>({id,target,provider,composer:true,...(first?{first}:{})});
 const made=key=>moved.get(key);
 const unmade=peer=>[...all.values()].map(q=>q.room).filter(r=>r&&r.peer===peer);
 // The rest follows into the conversation that was made. It is stored there
 // and removed here in one step. Until that is done this one stays as it is,
 // and asking again under the same ids gives the same conversation.
 const become=(room,made,done=null)=>lane(room.key,()=>{
  const key=room.key,q=all.get(key);
  if(!q)return null;
  const next=io.made(room,made);
  return lane(next.key,async()=>{
   if(unreadable)await read();
   const old=all.get(next.key)||fresh(next.key),ids=new Set(old.items.map(x=>x.id));
   // One that was taken back meanwhile goes along, to be cancelled there.
   const items=q.items.filter(x=>!ids.has(x.id)&&(x.id!==done?.id||x.drop)).concat(old.items);
   const rest={...old,items,steers:[...q.steers,...old.steers],notes:[...q.notes,...old.notes],after:q.after??old.after,stopped:q.stopped??old.stopped,pair:q.pair};
   if(!await write([[next.key,rest],[key,null]])){fault(key,true);return null}
   for(const k of [key,next.key]){faults.delete(k);written(k)}
   all.delete(key);
   if(!empty(rest))all.set(next.key,Object.assign(old,rest));
    moved.set(key,next);
    // Presentation only. Do not copy the accepted request into either
    // durable queue, even while the first history page is in flight.
    io.switched(room,next,done&&!done.drop?{id:done.id,text:done.text,at:done.sentAt,picked:done.cites?.length}:null);
   return next
  })
 });
 // It does not wait for a turn. Without an answer the same request is asked
 // for again, never a new one.
 async function hand(room){
  await ready;
  sift();
  const key=room.key,q=all.get(key);
  if(!q||q.handing||room.offline||link(key)==null||io.time()<faults.get(key))return;
  q.handing=true;
  const change=(item,fn,options={auto:true})=>commit(key,n=>{const x=byId(n,item);return x?fn(x,n):false},options);
  const final={settled:true};
  let started;
  try{
   for(let item;(item=q.items[0])&&all.get(key)===q;){
    if(item.drop){
     // Before the message itself, which may still arrive.
     if(q.room){
      const made=await io.rpc(room,{op:q.room.first?'createFirst':'create',...creation(q.room)});
      if(made?.error)throw made.error;
      const next=await become(room,made);
      return void(next&&hand(next))
     }
     const r=await io.rpc(room,{op:'queue',action:'cancel',id:item.drop,request:item.id});
     if(r?.error)throw r.error;
     await change(item,(x,n)=>{n.items=n.items.filter(y=>y!==x)},final);take(key,r.queue);
     if(r.conflict)io.notify('이미 시작한 요청이에요.');
     continue
    }
    if(item.failed||item.lost||item.unsure&&item.asked)return;
    if(!item.way){
     // Written for the queue of this device. One that waited for the user
     // still does.
     if(!item.sending&&!item.unsure&&(q.after===null||!same(item.scope,scope(room))))return;
     if(await change(item,x=>{Object.assign(x,x.cancel?{way:'interrupt',target:x.cancel.run}:{way:'queue'});delete x.cancel})===false)return;
     continue
    }
    // An older host would run it as if nothing had been picked. Not known yet
    // is not a no: the list of that computer tells.
    if(item.cites?.length&&!item.sending&&!item.unsure){
     const able=io.cites?io.cites(room):true;
     if(able===undefined)return;
     if(!able){await refuse(room,item,'실행 컴퓨터의 Skiff를 업데이트해야 참조를 보낼 수 있어요.');return}
    }
    const {text}=item,cited=!!item.cites?.length,again=item.sending||item.unsure;
    let request;
    try{request=io.payload(room,item)}catch(e){await refuse(room,item,e);return}
    if(!request)return;
    if(!item.sending&&!item.unsure){
     // What is sent is what is stored, also when it was just edited or moved.
     const marked=await change(item,(x,n)=>n.items[0]===x&&x.text===text&&!x.lost&&void Object.assign(x,{sending:true,sentAt:x.sentAt??io.time(),rev:x.rev??request.composerRevision}));
     if(marked===false)return;
     if(!marked||item.drop)continue
    }
    const {op,composerRevision,...rest}=request;
    let reply;
    try{
     // A name of its own: an older host refuses it instead of running the rest.
     reply=await io.rpc(room,{...rest,op:q.room?.first?'queueFirst':'queue',action:item.ask?'submitQuestion':cited?'submitCited':'submit',...(q.room?{create:creation(q.room)}:{}),id:item.id,way:item.way,...(item.target?{target:item.target}:{}),...(item.needs?{needs:item.needs}:{}),
      ...(item.rev?{composerRevision:item.rev}:{}),...(item.chat==null?{}:{chat:item.chat}),age:Math.max(0,Math.floor((io.time()-item.sentAt)/1000))});
     if(reply?.error)throw reply.error
    }catch(e){
     if(io.offline(e))throw e;
     // Asked before without an answer, and this host may be an older one now:
     // it can have run. Only the user can tell.
     if((item.ask||cited||q.room?.first)&&again){await change(item,x=>{Object.assign(x,{sending:false,unsure:true,asked:true})},final);io.failed(room,e);return}
     await refuse(room,item,cited&&/페어링과 공유 권한/.test(String(e?.message??e))?'실행 컴퓨터가 참조가 있는 요청을 받지 않았어요. 공유 설정과 Skiff 버전을 확인하세요.':e);return
    }
    if(reply.state==='unknown'){await change(item,x=>{Object.assign(x,{sending:false,unsure:true,asked:true})},final);return}
    if(item.way==='steer'&&reply.state==='steer')echo(room,{...item,run:item.target,time:io.clock()});
    if(q.room&&reply.room){
     const next=await become(room,reply.room,item);
     if(!next)return;
     take(next.key,reply.queue);
     return void hand(next)
    }
    // Taken back meanwhile. The host has it now, so that is asked next.
    if(await change(item,(x,n)=>!x.drop&&void(n.items=n.items.filter(y=>y!==x)),final)===null&&item.drop&&q.items.includes(item))continue;
    take(key,reply.queue);
    started={run:reply.run||null}
   }
  }catch(e){io.failed(room,e);if(!io.offline(e))io.notify(e)}
  finally{
   q.handing=false;io.changed(key);
   if(started)io.started(room,started.run)
  }
 }
 // The host never had it, so it can be sent on under the same id.
 async function refuse(room,item,e){
  young.delete(item.id);
  await settled(room.key,n=>{const x=byId(n,item);return !!x&&void Object.assign(x,{sending:false,failed:String(e?.message??e)})});
  io.failed(room,e);io.notify(e)
 }
 // The host's list, from an answer or from reading the conversation. One of
 // them can name a message before its own answer is here.
 function take(key,list){
  if(!list||kept.get(key)?.version>=list.version)return;
  kept.set(key,list);
  const q=all.get(key),ids=new Set(list.items.map(x=>x.id));
  if(q?.items.some(x=>ids.has(x.id)&&!x.drop))settled(key,n=>{n.items=n.items.filter(x=>!ids.has(x.id)||x.drop)});
  io.changed(key)
 }
 const version=key=>kept.get(key)?.version??-1;
 // Explicit recheck is read-only. An older reply cannot rewind the queue.
 async function refresh(room){
  const list=await io.rpc(room,{op:'queue',action:'list',id:io.id()});
  if(list?.error)throw list.error;
  if(!Number.isSafeInteger(list?.version)||!Array.isArray(list.items))throw Error('실행 결과를 확인하지 못했어요.');
  if(list.version===version(room.key)){
   kept.set(room.key,list);io.changed(room.key)
  }else take(room.key,list);
  return kept.get(room.key)
 }
 // What a host without `reserve` does not know is never sent to it.
 const later=new Set(['reserve','limit','mode','handover','handoff']);
 async function tell(room,args){
  if(later.has(args.action)&&!reserves(room.key))throw Error('실행 컴퓨터의 Skiff를 업데이트해 주세요.');
  const r=await io.rpc(room,{op:'queue',id:io.id(),...args});
  if(r?.error)throw r.error;
  take(room.key,r.queue);
  return r
 }
 // Requests that did not complete (recovery.js). An older host does not name
 // them and rejects a correction, so none is offered.
 const recovers=key=>kept.get(key)?.recover===1;
 const reserves=key=>kept.get(key)?.reserve===1;
 const recovery=key=>recovers(key)&&kept.get(key).recovery||[];
 async function ask(room,args){
  const r=await tell(room,args);
  if(r.conflict)io.notify('다른 기기에서 대기열이 변경됐어요. 다시 확인하세요.');
  return !r.conflict
 }
 // One action on a row that is shown. What it returns is false when the row
 // was no longer what the user saw.
 async function act(room,op,i,text,seen){
  const key=room.key,item=items(key)[i];
  if(!item)return false;
  if(!item.host){
   let took=false;
   const done=await commit(key,q=>{
    const at=q.items.findIndex(x=>x.id===item.id),x=q.items[at];
    if(!x)return false;
    // It may be with the host. That is asked before it goes from here.
    if(x.sending){if(op!=='delete'||x.drop)return false;x.drop=io.id();took=true;return}
    // What follows was not written as a first message.
    const second=q.room&&!at&&(op==='delete'||op==='restore')&&q.items[1];
    if(second)second.failed='첫 메시지를 지웠어요. 내용을 확인하고 보내세요.';
    return alter(q,op,at,text)
   });
   const to=moved.get(key)||room;
   io.changed(to.key);
   if(done&&took)hand(to);
   // The host took it over in the meantime.
   const at=done===null&&(op==='delete'||op==='restore')?items(to.key).findIndex(x=>x.host&&x.id===item.id):-1;
   return at<0?!!done:act(to,op,at)
  }
  if(op==='link')return ask(room,{action:'link',request:item.id,version:seen??item.version,needs:text});
  if(op==='edit')return ask(room,{action:'edit',request:item.id,version:seen??item.version,text,...(item.ask&&followIntent(text)==='work'?{asWork:true}:{})});
  if(op==='delete'||op==='restore')return ask(room,{action:'cancel',request:item.id,version:item.version});
  const list=kept.get(key),rows=list.items.filter(x=>x.state==='waiting'),at=rows.findIndex(x=>x.id===item.id);
  if(!rows[op==='up'?at-1:at+1])return false;
  return ask(room,{action:'move',request:item.id,before:rows[op==='up'?at-1:at+2]?.id||null,queue:list.version})
 }
 async function goOn(room){
  const key=room.key,head=kept.get(key)?.items.find(x=>x.state==='waiting');
  if(head){
   if(head.hold&&!await ask(room,{action:'release',request:head.id,version:head.version}))return;
   if(kept.get(key)?.pause)await ask(room,{action:'resume'});
   return
  }
  const item=mine(key)[0];
  if(!item||item.lost)return;
  const {id}=item;
  faults.delete(key);
  if(!item.sending&&!await commit(key,q=>{
   const x=q.items[0];
   if(x?.id!==id||x.sending||x.lost)return false;
   // The host may issue a new revision for the same settings. Pin it here,
   // without adopting another device's model, plan or execution mode.
   if(!same(x.scope,scope(room))){io.notify(changedScope);return false}
   if(x.unsure){x.id=io.id();delete x.sentAt}
   for(const k of ['unsure','asked','failed'])delete x[k];
   x.way ||= 'queue';
   x.rev=room.composer?.rev
  }))return;
  io.changed(key);
  return hand(room)
 }
 const row=(room,run)=>room.turns?.get(run);
 function echo(room,p){
  const t=row(room,p.run);
  if(!t||t.steers?.some(x=>x.id===p.id))return;
  (t.steers||=[]).push({id:p.id,text:p.text,status:'sent',time:p.time});t.revision=(t.revision||0)+1
 }
 async function steer(room,text,saved=()=>{}){
  const run=room.run,p={id:io.id(),text,run,time:io.clock(),unsure:true};
  await saveNew(room.key,q=>{q.steers.push(p)});saved();echo(room,p);io.changed(room.key);
  return pass(room,p)
 }
 async function pass(room,p){
  if(passing.has(p))return;
  passing.add(p);
  const key=room.key;
  try{
   const r=await io.rpc(room,{op:'steer',id:p.id,run:p.run,prompt:p.text});
   if(r?.error)throw r.error;
   await settled(key,n=>{const x=n.steers.find(x=>x.id===p.id);return !!x&&void(x.unsure=false)})
  }catch(e){
   if(io.offline(e))return io.failed(room,e);
   await settled(key,n=>back(room,n,p,true))
  }finally{passing.delete(p)}
  await settle(room);io.changed(key);
  if(!room.run)return advance(room)
 }
 // The turn did not take it: next in line, once.
 function back(room,q,p,known){
  const i=q.steers.findIndex(x=>x.id===p.id);
  if(i<0)return false;
  q.steers.splice(i,1);
  q.items.splice(front(q),0,{id:io.id(),text:p.text,refs:[],shots:null,scope:scope(room),back:true});
  q.after=known?room.run||p.run:null;
  const t=row(room,p.run),x=t?.steers?.find(x=>x.id===p.id);
  if(x){x.status='returned';t.revision=(t.revision||0)+1}
 }
 async function settle(room){
  const key=room.key,ended=[];
  for(const p of all.get(key)?.steers||[]){
   if(passing.has(p)||p.unsure)continue;
   const t=row(room,p.run),x=t?.steers?.find(x=>x.id===p.id);
   if(x?.status==='delivered')ended.push([p]);
   else if(x?.status==='returned'||t&&!t.streaming)ended.push([p,true,x?.status==='returned'])
  }
  if(!ended.length)return;
  await settled(key,n=>{
   for(const [p,again,known] of ended)if(again)back(room,n,p,known);else n.steers=n.steers.filter(x=>x.id!==p.id)
  });
  io.changed(key)
 }
 // Runs the next message when the turn before it completed, or was stopped to
 // make room. Anything else keeps the queue until the user continues it.
 async function advance(room,force=false){
  await ready;
  sift();
  const key=room.key;let q=all.get(key);
  if(link(key)==null)return;
  if(room.hosted&&!q?.steers.length&&room.rows)return force?goOn(room):hand(room);
  if(!q||room.offline||!room.rows)return;
  for(const p of [...q.steers])if(p.unsure)await pass(room,p);
  await settle(room);
  if(room.hosted)return force?goOn(room):hand(room);
  q=all.get(key);
  const head=q?.items[0];
  if(!head||q.busy||q.cancelling||room.offline)return;
  if(head.cancel){
   if(room.run===head.cancel.run)return stop(room,head);
   await settled(key,n=>{const x=byId(n,head);if(!x)return false;delete x.cancel})
  }
  if(!head.sending){
   const {run}=room;
   if(run){if(q.after!==run)await settled(key,n=>{n.after=run});return}
   if(room.setting||locked(room)||!force&&(io.editing()||!q.after))return;
   if(!force){
    const t=row(room,q.after);
    if(!t||t.streaming)return;
    if(t.error&&q.stopped!==q.after){await settled(key,n=>{n.after=null});return io.changed(key)}
   }
   // Sent again on the user's decision, so it is another request.
   if(force&&head.unsure&&!await commit(key,n=>{const x=byId(n,head);if(!x?.unsure)return false;x.id=io.id();delete x.unsure;delete x.sentAt}))return;
   if(reason(room,head))return io.changed(key)
  }
  return deliver(room,q,head)
 }
 async function deliver(room,q,item){
  if(q.busy)return;
  const key=room.key,hold=n=>{n.after=null};
  q.busy=true;
  try{
   let request;
   const {text}=item;
   try{request=io.payload(room,item)}catch(e){await settled(key,hold);io.notify(e);return}
   if(!request)return;
   // Ask about the same request, not one with today's settings.
   if(item.sending)request.composerRevision=item.rev;
   else{
    const marked=await commit(key,n=>{
     const x=n.items[0];
     return x?.id===item.id&&x.text===text&&!x.lost&&void Object.assign(x,{sending:true,rev:request.composerRevision,sentAt:io.time()})
    });
    if(marked===false)await settled(key,hold);
    if(!marked)return
   }
   if(all.get(key)!==q||item.lost)return;
   if(request.composerRevision===undefined)delete request.composerRevision;
   let result;
   try{result=await io.rpc(room,{...request,id:item.id});if(result?.error)throw result.error}
   catch(e){
    if(io.offline(e))return io.failed(room,e);
    // Refused before it started, so the next try is a new request.
    await settled(key,n=>{
     const x=byId(n,item);
     if(x)Object.assign(x,{sending:false,rev:undefined,sentAt:undefined,id:io.id()});
     if(!busy(e))n.after=null
    });
    // Without a turn to wait for, only trying again tells when it is free.
    if(busy(e))io.later(()=>advance(io.current(key)||room,!q.after));
    else{io.failed(room,e);io.notify(e)}
    return
   }
   room.run=result?.run||room.run;
   await settled(key,n=>{n.items=n.items.filter(x=>x.id!==item.id);n.after=result?.run||null;n.stopped=null});
   io.started(room,result?.run)
  }finally{q.busy=false;io.changed(key)}
 }
 // Edits never touch a message whose result is still being confirmed.
 function alter(q,op,i,text){
  const item=q.items[i];
  if(!item||item.sending)return false;
  if(op==='edit'){item.text=text;if(item.ask&&followIntent(text)==='work')delete item.ask}
  else if(op==='delete'||op==='restore')q.items.splice(i,1);
  else{
   const to=op==='up'?i-1:i+1;
   if(!q.items[to]||q.items[to].sending)return false;
   q.items.splice(i,1);q.items.splice(to,0,item)
  }
  delete item.back;
  // Changed after it was refused: the new text has not been tried.
  if(op==='edit'&&item.unsure){item.id=io.id();delete item.unsure;delete item.asked}
 }
 async function change(key,op,i,text){
  const done=await commit(key,q=>alter(q,op,i,text));
  io.changed(key);
  return done
 }
 function setNotes(key,list){
  get(key).notes=list;settled(key,()=>{})
 }
 // The correction being written, with the draft it covers. It is no message
 // yet: nothing of it goes out by itself.
 const edit=key=>all.get(key)?.edit||null;
 function setEdit(key,e){
  if(e)get(key).edit=e;
  else if(all.has(key))delete all.get(key).edit;
  else return Promise.resolve(null);
  return settled(key,()=>{})
 }
 // The device may not keep these any longer, so they go in any case.
 const clear=key=>lane(key,async()=>{
  forget(key);
  if(await write([[key,null]]))written(key)
 });
 // Conversations this device may no longer open take their messages along.
 async function prune(peer,visible,unpaired=false){
  await ready;
  for(const key of new Set([...all.keys(),...kept.keys()]))if(key.startsWith(peer+'/')&&!visible.has(key)&&(unpaired||!all.get(key)?.room))await clear(key)
 }
 async function dropShots(peer,scopes){
  await ready;
  for(const [key,q] of all)if(key.startsWith(peer+'/')){
   const gone=x=>x.shots&&!scopes.has(x.shots.scope);
   if(!q.items.some(gone))continue;
   await settled(key,n=>{
    for(const x of n.items.filter(gone)){
     x.refs=[];x.shots=null;x.lost=true;
     // Never retry an uncertain image send as a text-only turn.
     x.sending=false;delete x.cancel
    }
   });
   io.changed(key)
  }
 }
 // A conversation that is not on screen still goes on with its queue.
 async function tick(rooms,shown){
  await ready;
  sift();
  for(const key of stale)settled(key,()=>{});
  for(const r of rooms){
   const q=all.get(r.key);
   if(r.hosted&&!q?.steers.length){
    shadows.delete(r.key);
    if(q?.items.length&&r.key!==shown)hand({...r,rows:[]});
    continue
   }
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
 return {ready,sift,tell,refresh,recovers,reserves,recovery,edit,setEdit,pair:key=>all.get(key)?.pair,items,claimed,status,send,begin,made,unmade,act,take,version,notes,setNotes,add,interrupt,steer,advance,change,clear,prune,dropShots,tick,reason,busy}
}
if(typeof module!=='undefined'&&module.exports)module.exports={createPeerQueue};
