'use strict';
// Device-only storage. Never mirrored into workspace JSON or peer events.
// Compound keys keep each editor independent. Store the immutable bitmap
// once and use structured clone for the shared stroke arrays in undo/redo.
const browserDrafts=(()=>{
 let opening,warned=false;
 function warn(){
  if(!warned){warned=true;toast('화면 초안을 이 기기에 저장하거나 복원하지 못했어요. 저장 공간을 확인하세요.')}
 }
 function db(){
  return opening??=new Promise((resolve,reject)=>{
   const q=indexedDB.open('skiff-browser-drafts',1);
   q.onupgradeneeded=()=>q.result.createObjectStore('data');
   q.onsuccess=()=>{q.result.onclose=()=>{opening=null};resolve(q.result)};
   q.onerror=()=>{opening=null;reject(q.error)}
  })
 }
 async function tx(write,fn,durability='default'){
  try{
   const d=await db();
   return await new Promise((resolve,reject)=>{
    const t=d.transaction('data',write?'readwrite':'readonly',{durability});
    let read;
    t.onabort=()=>reject(t.error);
    t.oncomplete=()=>resolve(read?.());
    // Without this the part before the error would still be stored.
    try{read=fn(t.objectStore('data'))}catch(e){t.abort();reject(e)}
   })
  }catch(e){if(e?.name==='InvalidStateError')opening=null;warn();return null}
 }
 const range=scope=>IDBKeyRange.bound([scope],[scope,[]]);
 function get(scope,id){
  return tx(false,o=>{
   const input=o.get([scope,id]),edits=o.get([scope,id,'edits']);
   return ()=>input.result&&{...input.result,...edits.result}
  })
 }
 const remove=(scope,id)=>tx(true,o=>{
  o.delete([scope,id]);o.delete([scope,id,'edits'])
 });
 const clear=scope=>tx(true,o=>{o.delete(range(scope))});
 function prune(peer,keep){
  const prefix='peer/'+peer+'/';
  return tx(true,o=>{
   const q=o.openKeyCursor(IDBKeyRange.bound([prefix],[prefix+'\uffff']));
   q.onsuccess=()=>{
    const c=q.result;if(!c)return;
    if(!keep.has(c.key[0]))o.delete(c.key);
    c.continue()
   }
  })
 }
 const keys=scope=>tx(false,o=>{
  const q=o.getAllKeys(range(scope));
  return ()=>q.result.filter(a=>a.length===2).map(a=>a[1])
 });
 function edits({strokes,history,redo,pen,ink,zoom}){
  return {strokes,history,redo,pen,ink,zoom}
 }
 function track(scope,id,m,meta){
  const key=[scope,id,'edits'];
  if(meta){
   const source={...meta,bitmap:m.bitmap,viewport:m.viewport,targets:m.targets,time:Date.now()};
   tx(true,o=>{o.put(source,[scope,id]);o.put(edits(m),key)})
  }
  m.changed=()=>{const snapshot=edits(m);tx(true,o=>{o.put(snapshot,key)})}
 }
 async function decode(scope,id,row){
  const m=await browserCanvas.frame(row.bitmap.data,null,row.viewport,row.bitmap.mime);
  Object.assign(m,edits(row),{targets:row.targets});
  track(scope,id,m);
  return m
 }
 function compose(scope,items,text,pending,finish=false){
  return tx(true,o=>{
   if(items){
    if(items.length)o.put({items},[scope,'images']);
    else o.delete([scope,'images'])
   }
   if(text||pending)o.put({text,pending},[scope,'text']);
   else o.delete([scope,'text']);
   if(finish){o.delete([scope,'mark']);o.delete([scope,'mark','edits'])}
  })
 }
 // Unsent messages outlive a browser grant, so they have their own keys.
 // One transaction: all of these rows change, or none does.
 const putQueue=rows=>tx(true,o=>{for(const [key,row] of rows)row?o.put(row,['queue/'+key]):o.delete(['queue/'+key])},'strict');
 const queues=()=>tx(false,o=>{
  const range=IDBKeyRange.bound(['queue/'],['queue/\uffff']),keys=o.getAllKeys(range),rows=o.getAll(range);
  return ()=>keys.result.map((k,i)=>[k[0].slice(6),rows.result[i]])
 });
 const remote=r=>'peer/'+r.key+'/'+(r.browserGeneration??'legacy');
 function forgetSessions(ids){
  return tx(true,o=>{
   for(const id of ids){
    const prefix='local/'+id+'|';
    o.delete(IDBKeyRange.bound([prefix],[prefix+'\uffff']))
   }
  })
 }
 return {get,keys,remove,clear,prune,track,decode,compose,remote,forgetSessions,putQueue,queues,
  allows:(rows,d)=>rows.some(c=>c.connection===d.connection&&c.revision===d.revision&&c.capture!=='deny')}
})();
