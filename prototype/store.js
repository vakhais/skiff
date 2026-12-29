'use strict';
// Three-way merge only independent edits. Never concatenate prompts or
// splice together competing executions, queue items or layout arrays.
function mergeWorkspace(base,local,host){
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 function merge(b,l,h,key){
  if(same(l,h)||same(b,h))return l;
  if(same(b,l))return h;
  if(b&&l&&h&&[b,l,h].every(v=>typeof v==='object')){
   if(key==='sessions'&&[b,l,h].every(Array.isArray)&&b.length===l.length&&b.length===h.length&&
    b.every((v,i)=>v.uid&&v.uid===l[i].uid&&v.uid===h[i].uid))
    return b.map((v,i)=>merge(v,l[i],h[i],'session'));
   if(![b,l,h].some(Array.isArray)&&!['run','team'].includes(key)){
    if(key==='session'){
     const turn=v=>[v.run,v.storedCount,v.messages,v.status];
     if(!same(turn(l),turn(h))&&!same(turn(b),turn(l))&&!same(turn(b),turn(h)))throw Error('turn');
    }
    return Object.fromEntries([...new Set([...Object.keys(l),...Object.keys(h)])].map(k=>[k,merge(b[k],l[k],h[k],k)]))
   }
  }
  throw Error('conflict')
 }
 return JSON.stringify(merge(JSON.parse(base),JSON.parse(local),JSON.parse(host),'root'))
}
const hostStore=(()=>{
 const prefix='skiff-demo-v1';
 const mirrored=key=>key===prefix||key?.startsWith(prefix+'.');
 const dirty=new Set(),conflicts=new Map(),choices=new Map();
 let timer=0,flushing=Promise.resolve(),full=true,base,db,displayed,warned=false;
 const main=()=>typeof desktop!=='undefined'&&desktop.enabled&&!desktop.child;
 const localKeys=()=>Object.keys(localStorage).filter(mirrored);
 const {setItem,removeItem,clear}=Storage.prototype;
 // Keep the acknowledged common ancestor outside localStorage's draft quota.
 async function baseline(){
  if(base)return;
  db=await new Promise((resolve,reject)=>{
   const req=indexedDB.open(prefix+'-sync',1);
   req.onupgradeneeded=()=>req.result.createObjectStore('entries');
   req.onerror=()=>reject(req.error);req.onsuccess=()=>resolve(req.result)
  });
  base=await new Promise((resolve,reject)=>{
   const req=db.transaction('entries').objectStore('entries').get('base');
   req.onerror=()=>reject(req.error);req.onsuccess=()=>resolve(req.result||new Map())
  })
 }
 function persist(next){
  return new Promise((resolve,reject)=>{
   const tx=db.transaction('entries','readwrite');
   tx.oncomplete=()=>{base=next;resolve()};tx.onabort=()=>reject(tx.error);
   tx.objectStore('entries').put(next,'base')
  })
 }
 function mark(key){
  if(key===null)full=true;else dirty.add(key);
  timer||=setTimeout(()=>{timer=0;flush()},1000)
 }
 function show(){
  if(!conflicts.size||dialog.open||liveRuns.size)return;
  displayed=conflicts.entries().next().value;
  const [key,{local,host}]=displayed;
  let start=0;
  if(local&&host){
   while(start<local.length&&local[start]===host[start])start++;
   start=Math.max(0,start-80)
  }
  const preview=v=>v===null?'삭제됨':(start?'…':'')+esc(v.slice(start,start+400))+(v.length>start+400?'…':'');
  const name=key===prefix?'작업공간':key.startsWith(prefix+'.draft.')?'초안':'대기열 항목';
  modal('syncConflict',name+' 변경 충돌','<p>앱과 호스트에서 같은 항목이 변경됐어요. 닫으면 두 버전을 그대로 유지합니다.</p>'+
   '<h3>앱</h3><pre class="extra">'+preview(local)+'</pre><h3>호스트</h3><pre class="extra">'+preview(host)+'</pre>'+
   '<div class="row">'+btn('syncChoice:local','앱 버전 사용','softBtn')+btn('syncChoice:host','호스트 버전 사용','softBtn')+'</div>')
 }
 function choose(side){
  const first=displayed;displayed=null;
  closeModal();if(!first)return;
  const [key,pair]=first;
  choices.set(key,{...pair,side});mark(null);return flush()
 }
 function apply(pulls){
  for(const {key,value} of pulls){
   if(value===null)removeItem.call(localStorage,key);else setItem.call(localStorage,key,value)
  }
  const snapshot=sharedSnapshot();
  if(snapshot){
   state=identify(JSON.parse(snapshot));previous=snapshot;draftCache=undefined;
   if(typeof bindBots==='function')bindBots();
   if(!starting){recoverCodex();hostQueue.reload();render()}
  }
 }
 let starting=true;
 async function send(){
  if(!main())return;
  await baseline();
  const scan=full;full=false;
  let keys=[...dirty];dirty.clear();
  let remote=base;
  if(scan){
   const {docs,deleted}=await localHost().command('docs',{since:0});
   remote=new Map(docs.filter(d=>mirrored(d.key)).map(d=>[d.key,d.value]));
   if(deleted?.length){
    // Apply a permanent removal on both sides of the three-way merge.
    // Other edits (including drafts in a different session) still merge normally.
    const ids=new Set(deleted),clean=new Map(base);
    conversations.redact(ids,starting);
    const old=base.get(prefix),next=conversations.clean(old,ids);
    if(next!==old){
     clean.set(prefix,next);conflicts.delete(prefix);choices.delete(prefix)
    }
    for(const key of new Set([...base.keys(),...conflicts.keys(),...choices.keys()])){
     if(!conversations.ownedKey(key,ids))continue;
     clean.delete(key);conflicts.delete(key);choices.delete(key)
    }
    // Redact the persisted ancestor even if an unrelated edit defers the
    // pull. A later scan of an already clean base keeps its conflict choices.
    if(next!==old||clean.size!==base.size)await persist(clean)
   }
   keys=[...new Set([...keys,...localKeys(),...base.keys(),...remote.keys()])]
  }
  const next=new Map(base),entries=[],pulls=[];
  for(const key of keys){
   if(conflicts.has(key)&&!scan)continue;
   const local=localStorage.getItem(key),host=remote.get(key)??null,b=base.get(key)??null;
   let value=local;
   const choice=choices.get(key);choices.delete(key);
   if(choice&&choice.local===local&&choice.host===host)value=choice[choice.side];
   else if(local!==host&&host!==b){
    if(local===b)value=host;
    else try{
     if(key!==prefix||!b||!local||!host)throw Error('conflict');
     value=mergeWorkspace(b,local,host)
    }catch{conflicts.set(key,{local,host});continue}
   }
   conflicts.delete(key);
   if(local!==value)pulls.push({key,value,local});
   if(host!==value)entries.push({key,value,expected:host});
   if(value===null)next.delete(key);else next.set(key,value)
  }
  // Never replace a live session object while a provider still owns it.
  const busy=()=>!starting&&(liveRuns.size||state.sessions.some(teamBusy)||dialog.open||document.activeElement?.matches('input,textarea,[contenteditable=true]'));
  if(pulls.length&&busy()){
   mark(null);return
  }
  for(let i=0;i<entries.length;i+=256){
   const reply=await localHost().command('put',{writer:writerId,entries:entries.slice(i,i+256)});
   if(reply.conflict){mark(null);return}
  }
  if(pulls.length){
   if(pulls.some(p=>localStorage.getItem(p.key)!==p.local)||busy()){mark(null);return}
   apply(pulls)
  }
  if(scan||entries.length)await persist(next);
  warned=false;
  if(conflicts.size&&!starting)show()
 }
 function flush(){
  return flushing=flushing.then(send).catch(()=>{
   if(!warned)toast('작업공간 동기화가 지연되고 있어요. 다시 연결을 시도합니다.');
   warned=true;full=true;timer||=setTimeout(()=>{timer=0;flush()},5000)
  })
 }
 Storage.prototype.setItem=function(key,value){setItem.call(this,key,value);if(this===localStorage&&mirrored(String(key)))mark(String(key))};
 Storage.prototype.removeItem=function(key){removeItem.call(this,key);if(this===localStorage&&mirrored(String(key)))mark(String(key))};
 Storage.prototype.clear=function(){clear.call(this);if(this===localStorage)mark(null)};
 window.addEventListener('storage',e=>{if(e.storageArea===localStorage&&(e.key===null||mirrored(e.key)))mark(e.key)});
 return {flush,mirrored,choose,show,synced:()=>!warned&&!conflicts.size&&base?.get(prefix)===localStorage.getItem(prefix),changed({keys,writer}){
  if(writer!==writerId&&keys.some(mirrored))mark(null)
 },refresh:()=>{full=true;return flush()},async start(){
  await Promise.race([flush(),new Promise(resolve=>setTimeout(resolve,5000))]);starting=false
 }}
})();
