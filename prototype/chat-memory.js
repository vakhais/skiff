'use strict';
// A persisted workspace contains metadata, the length of the immutable
// SQLite prefix and only a not-yet-flushed tail. A rendered window borrows
// contiguous pages in front of that tail. Never serialize borrowed rows.
const chatMemory=(()=>{
 const PAGE=50,MAX=5,TTL=5*60_000;
 const cached=Symbol('stored messages'),recent=new Map(),reading=new WeakMap(),failed=new WeakSet();
 const visible=new Set(),generation=new WeakMap(),painting=new WeakMap();
 let ready=false,timer,expiry,packing,dirty=false,warned=false;
 const local=()=>typeof desktop!=='undefined'&&desktop.enabled&&!desktop.child;
 const retained=s=>s.messages[cached]||0;
 const offset=s=>(s.storedCount||0)-retained(s);
 const count=s=>offset(s)+s.messages.length;
 const call=(op,args)=>localHost().command('transcript',{op,...args});
 function mark(s,n){
  const list=s.messages;
  if(!Object.hasOwn(list,cached)){
   Object.defineProperties(list,{
    [cached]:{value:0,writable:true},
    toJSON:{value(){return this.slice(this[cached])}}
   })
  }
  list[cached]=n
 }
 function trim(s,keep=0){
  const excess=Math.min(retained(s),s.messages.length-keep);
  if(excess<=0)return;
  s.messages.splice(0,excess);mark(s,retained(s)-excess);
  historyLimits.delete(s.uid);historyStarts.delete(s.uid);
  if(ui.historyLimit)delete ui.historyLimit[s.uid]
 }
 function sweep(at=Date.now()){
  clearTimeout(expiry);
  const byId=new Map(state.sessions.map(s=>[s.uid,s]));
  for(const [uid,time] of recent){
   const s=byId.get(uid);
   if(!s){recent.delete(uid);continue}
   if(visible.has(uid))continue;
   const drop=s.parent!=null||recent.size>MAX||at-time>=TTL||isArchived(s);
   trim(s,drop?0:PAGE);
   if(drop)recent.delete(uid)
  }
  let due=Infinity;
  for(const [id,time] of recent)if(!visible.has(id))due=Math.min(due,time+TTL);
  if(due<Infinity)expiry=setTimeout(()=>sweep(),Math.max(1,due-at))
 }
 function forget(uid){
  recent.delete(uid);visible.delete(uid);readingPositions.delete(uid);
  historyStarts.delete(uid);historyLimits.delete(uid);
  const s=state.sessions.find(t=>t.uid===uid);
  if(s){
   generation.set(s,(generation.get(s)||0)+1);reading.delete(s);
   painting.delete(s);failed.delete(s);
   trim(s)
  }
 }
 function touch(s){
  recent.delete(s.uid);recent.set(s.uid,Date.now())
 }
 async function read(s,limit,epoch){
  const list=s.messages,stop=Math.max(0,count(s)-limit);
  while(offset(s)>stop){
   const before=offset(s);
   const {start,messages}=await call('page',{session:s.uid,before,limit:Math.min(PAGE,before-stop)});
   if(generation.get(s)!==epoch||s.deleted||s.messages!==list||!state.sessions.includes(s)||offset(s)!==before)return;
   if(!messages?.length||messages.length>PAGE||start+messages.length!==before)throw Error('대화 기록 순서를 확인할 수 없어요.');
   list.unshift(...messages);mark(s,retained(s)+messages.length)
  }
 }
 function ensure(s,limit=PAGE){
  if(!local()||!s?.provider||s.deleted)return Promise.resolve();
  const epoch=generation.get(s);
  if(reading.has(s))return reading.get(s).then(()=>generation.get(s)===epoch&&s.messages.length<limit&&offset(s)>0?ensure(s,limit):undefined);
  if(!offset(s)||s.messages.length>=limit)return Promise.resolve();
  const result=read(s,limit,epoch).then(()=>{
   if(generation.get(s)!==epoch||s.deleted||!state.sessions.includes(s))return;
   failed.delete(s);touch(s)
  }).finally(()=>{if(reading.get(s)===result)reading.delete(s)});
  reading.set(s,result);
  return result
 }
 function paintPage(s){
  if(!visible.has(s.uid)||!state.sessions.includes(s))return;
  const inner=$('#history>.historyInner[data-session]');
  // The shell, editor, tree and tools were already mounted by openSession.
  // Preserve the scroll anchor from before a cold read, not the placeholder.
  if(cur()===s&&inner?.dataset.session===s.uid&&lay().mode===0&&!ui.detail){
   updateHistory(s,inner);refreshInspector();restoreHistory();desktop.syncTaskPage?.()
  }else render()
 }
 function load(s){
  const anchor=readingPositions.get(s.uid)?.anchor?.row;
  const limit=Number.isInteger(+anchor)?Math.max(PAGE,count(s)-Number(anchor)):PAGE;
  if(failed.has(s)||painting.has(s)||!offset(s)||s.messages.length>=limit)return;
  // An explicit ensure() may already be reading the page without a UI
  // observer. Attach one per visit, ignoring even a late failure after
  // forget() invalidates the page and a new visit starts.
  const page=ensure(s,limit);
  painting.set(s,page);
  const finish=ok=>{
   if(painting.get(s)!==page)return;
   painting.delete(s);
   if(s.deleted||!state.sessions.includes(s))return;
   if(!ok)failed.add(s);
   paintPage(s);sweep()
  };
  page.then(()=>finish(true),()=>finish(false))
 }
 // Called on actual navigation, including worker comparisons. Background
 // completions and sidebar counts must never hydrate entire conversations.
 function view(){
  if(!ready)return;
  const ids=[];
  if(!projectHome()&&!ui.botPage&&!remoteUI.current()){
   ids.push(state.current);
   if(lay().mode===4)ids.push(...peerIds());
   if(ui.detail!=null)ids.push(ui.detail)
  }
  const shown=ids.map(i=>state.sessions[i]).filter(s=>s?.provider&&!s.deleted);
  const next=new Set(shown.map(s=>s.uid));
  if(visible.size!==next.size||[...visible].some(k=>!next.has(k))){
   for(const k of visible)if(!next.has(k)&&recent.has(k))recent.set(k,Date.now());
   visible.clear();
   for(const s of shown){visible.add(s.uid);touch(s);failed.delete(s)}
   sweep()
  }
  for(const s of shown)load(s)
 }
 async function older(s){
  if(reading.has(s))return;
  try{
   const limit=historyLimits.get(s.uid)||PAGE;
   await ensure(s,limit+PAGE);
   if(cur()!==s||!visible.has(s.uid))return;
   rememberHistory();historyLimits.set(s.uid,limit+PAGE);render()
  }catch{toast('이전 메시지를 불러오지 못했어요. 다시 시도해 주세요.')}
 }
 async function at(s,pos){
  if(!s||s.deleted||pos<0||pos>=count(s))throw Error('메시지를 찾을 수 없어요.');
  if(pos>=offset(s))return s.messages[pos-offset(s)];
  const page=await call('page',{session:s.uid,before:pos+1,limit:1});
  if(s.deleted||page.start!==pos)throw Error('메시지를 찾을 수 없어요.');
  return page.messages[0]
 }
 function stable(s){
  if(!s.provider||s.deleted||s.messages.length===retained(s)||reading.has(s))return false;
  if(liveBlocked(s)||s.queue.length||s.team?.multi&&!s.team.multi.finished)return false;
  return !s.messages.some(m=>m.streaming||m.changes?.some(c=>!c.status&&reviewIds.has(c.id))||
   m.activity?.some(a=>!a.status&&approvalIds.has(a.id)))
 }
 async function pack(){
  if(!ready||!state.sessions.some(stable))return;
  // Never move the only durable copy. Repeating a staged append after a
  // crash is safe and does not change the order of the public transcript.
  await save();await hostStore.flush();
  if(!hostStore.synced())return;
  const work=state.sessions.filter(stable);
  for(let i=0;i<work.length;){
   const groups=[],records=[];
   let bytes=0;
   while(i<work.length&&groups.length<96&&bytes<600_000){
    const s=work[i++];
    if(!state.sessions.includes(s)||!stable(s))continue;
    const from=s.storedCount||0,messages=s.messages.slice(retained(s));
    const raw=JSON.stringify(messages);
    bytes+=raw.length;
    records.push({s,from,raw,list:s.messages});
    groups.push({session:s.uid,from,messages,turns:sessionHistory(messages,0,from)})
   }
   if(!groups.length)continue;
   const reply=await call('store',{groups});
   if(reply.written!==groups.reduce((n,g)=>n+g.messages.length,0))throw Error('대화 기록 저장 확인 실패');
   for(const {s,from,raw,list} of records){
    if(s.deleted||!state.sessions.includes(s)||list!==s.messages||(s.storedCount||0)!==from)continue;
    const entries=list.slice(retained(s));
    if(raw!==JSON.stringify(entries)){dirty=true;continue}
    s.storedCount=from+entries.length;
    s.storedTime=entries.findLast(m=>m.time)?.time||s.storedTime||'';
    if(s.parent!=null)s.replyPreview=entries.findLast(m=>!m.me&&m.text)?.text.slice(0,240)||s.replyPreview;
    mark(s,list.length);
    if(!visible.has(s.uid)&&!recent.has(s.uid))trim(s);
    else if(visible.has(s.uid)&&!historyLimits.has(s.uid)&&!readingPositions.get(s.uid)?.anchor&&list.length>PAGE){
     trim(s,PAGE);paintPage(s)
    }
   }
   sweep();await save();desktop.syncTaskPage?.();await hostStore.flush()
  }
 }
 function schedule(){
  if(!ready)return;
  dirty=true;
  if(!timer&&!packing)timer=setTimeout(settle,450)
 }
 async function settle(){
  clearTimeout(timer);timer=null;
  if(packing)return packing;
  dirty=false;
  packing=pack().then(()=>{warned=false}).catch(e=>{
   if(!warned){warned=true;toast('대화 기록 정리를 미뤘어요. 원래 기록을 유지합니다.');console.warn('conversation page',String(e))}
  }).finally(()=>{packing=null;if(dirty)schedule()});
  return packing
 }
 async function start(){
  if(!local())return;
  ready=true;
  if(!projectHome()&&cur().provider){
   touch(cur());visible.add(cur().uid);
   try{await ensure(cur())}catch{failed.add(cur())}
  }
  schedule()
 }
 // Structured clone ignores Array.toJSON and non-enumerable properties.
 // A detached tool must never persist a rendered page as a second tail.
 function context(current=state.current){
  const sessions=state.sessions.map(s=>s.deleted?{uid:s.uid,deleted:true}:retained(s)?{...s,messages:s.messages.toJSON()}:s);
  return {...state,current,sessions}
 }
 function taskPage(s){
  const n=retained(s);
  return n?{uid:s.uid,count:s.storedCount,rows:s.messages.slice(Math.max(0,n-PAGE),n)}:null
 }
 function acceptPage(s,page){
  if(!page||s.deleted||page.uid!==s.uid||page.count!==s.storedCount)return;
  s.messages.splice(0,retained(s),...page.rows);mark(s,page.rows.length)
 }
 function prepare(s){
  if(ready&&s?.provider&&!s.deleted&&s.parent==null&&!visible.has(s.uid)&&!isArchived(s))load(s)
 }
 return {PAGE,offset,count,retained,start,view,schedule,settle,ensure,at,older,forget,sweep,context,taskPage,acceptPage,prepare,
  failed:s=>failed.has(s),retry(s){failed.delete(s);load(s)},
  // Read-only windows must not become part of the serialized or live tail.
  window:(s,before,limit)=>call('page',{session:s.uid,before,limit}),
  find:(s,args)=>call('find',{...args,session:s.uid}),passage:(s,args)=>call('passage',{...args,session:s.uid}),
  search:(text,sessions,limit)=>call('search',{text,sessions,limit})}
})();
