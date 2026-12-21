'use strict';
// Close is a window preference. Archive and deletion are owned by the host
// of the main session. Legacy per-view archives are imported only once.
const archiveKey='skiff.view.archive.'+storageKey;
const archiveId=r=>r.peer?remoteUI.keyOf(r):r.uid;
const conversations=(()=>{
 const versions=new Map(),pending=new Set();
 let legacy;
 try{legacy=new Set(JSON.parse(localStorage.getItem(archiveKey)||'[]'))}catch{legacy=new Set()}
 function discard(key){
  if(!legacy.delete(key))return;
  try{localStorage.setItem(archiveKey,JSON.stringify([...legacy]))}catch{}
 }
 const mainId=s=>s.parentUid||(s.parent!=null?state.sessions[s.parent]?.uid:s.uid);
 const revision=s=>s.peer?s.chatRevision:versions.get(mainId(s))||0;
 const archived=s=>!!s&&(revision(s)>0||!revision(s)&&legacy.has(archiveId(s)));
 function list(){
  const ids=new Set(legacy);
  for(const [id,v] of versions)if(v>0)ids.add(id);
  for(const r of remoteUI.rooms())if(r.peer&&!r.parent&&r.chatRevision>0)ids.add(archiveId(r));
  return ids
 }
 function ownedKey(k,ids){
  if(k.startsWith(storageKey+'.draft.'))return ids.has(k.slice((storageKey+'.draft.').length));
  return k.startsWith(queuePrefix)&&ids.has(k.slice(queuePrefix.length).split('/')[0])
 }
 function sanitize(doc,ids){
  let changed=false;
  for(const [i,s] of doc.sessions.entries()){
   if(!ids.has(s.uid)||s.deleted)continue;
   doc.sessions[i]=deletedSlot(s.uid);changed=true
  }
  for(const [k,v] of Object.entries(doc.lastProjectSession||{}))if(ids.has(v)){delete doc.lastProjectSession[k];changed=true}
  for(const k of Object.keys(doc.folds||{}))if([...ids].some(id=>k.includes(id))){delete doc.folds[k];changed=true}
  return changed
 }
 function clean(raw,ids){
  if(!raw)return raw;
  const doc=JSON.parse(raw);
  return sanitize(doc,ids)?JSON.stringify(doc):raw
 }
 function redact(ids,starting=false){
  const active=ids.has(cur()?.uid);
  const slots=state.sessions.map((s,i)=>!s.deleted&&ids.has(s.uid)?i:-1).filter(i=>i>=0);
  for(const id of ids)discard(id);
  for(const i of slots){
   const s=state.sessions[i];
   chatMemory.forget(s.uid);
   pickedFiles.delete(s.uid);sessionModes.delete(s.uid);planSessions.delete(s.uid);
   remoteUI.forget(s.uid);drawings.delete(i);peerPositions.delete(String(i));
   for(const stack of [backStack,forwardStack])for(let j=stack.length-1;j>=0;j--)if(stack[j]===i)stack.splice(j,1);
  }
  if(slots.length){
   browserDrafts.forgetSessions(ids);
   if(active){ui.showExample=false;ui.detail=null;ui.expanded=false;setClosedView(null)}
   if(ui.modal&&(['search','draftList','preview','rename','syncConflict'].includes(ui.modal)||
    ui.modal==='confirmChoice'&&(active||ids.has($('#choiceApply')?.dataset.session)))){
    closeModal();dialog.replaceChildren()
   }
  }
  const raw=localStorage.getItem(storageKey),next=clean(raw,ids);
  if(raw!==next)localStorage.setItem(storageKey,next);
  for(const k of Object.keys(localStorage))if(ownedKey(k,ids))localStorage.removeItem(k);
  const prior=previous;
  previous=raw===prior?next:clean(prior,ids);
  if(raw!==next||previous!==prior||slots.length)draftCache=undefined;
  sanitize(state,ids);
  if(slots.length&&!starting){
   liveBrowser.checkRoots(localRoots);remoteUI.changed();render()
  }
 }
 function apply(id,version,initial=false){
  const prior=versions.get(id);
  if(prior===0||prior!=null&&Math.abs(prior)>=Math.abs(version))return;
  versions.set(id,version);discard(id);
  if(version>0){
   // cur() is also the local view to return to when a peer tab closes.
   // Do not silently reopen an archived local chat behind that tab.
   if(!initial&&mainId(cur())===id)setClosedView(cur().uid);
   for(const t of state.sessions)if(mainId(t)===id&&(!initial||t!==cur()||projectHome()))chatMemory.forget(t.uid)
  }
  if(!initial)render()
 }
 function event(change){
  const {session,version,deleted}=change;
  if(deleted?.length){
   for(const uid of deleted)versions.set(uid,0);
   redact(new Set(deleted));return hostStore.refresh()
  }
  apply(session,version)
 }
 let initialized=false;
 function status(st){
  if(!st.lifecycle)return;
  const removed=[];
  for(const [id,v] of Object.entries(st.lifecycle)){
   if(v===0){if(!versions.has(id)||versions.get(id)!==0)removed.push(id);versions.set(id,0);continue}
   apply(id,v,!initialized)
  }
  if(removed.length){redact(new Set(removed));hostStore.refresh()}
  initialized=true;
  migrate(state.sessions.filter(s=>s.provider&&!s.deleted&&s.parent===null))
 }
 function migrate(rows){
  if(!legacy.size)return;
  for(const r of rows){
   const key=archiveId(r);
   if(!legacy.has(key)||pending.has(key)||r.parent!=null)continue;
   if(revision(r))discard(key);
   else if(!r.peer||r.chatRevision===0)archive(r,false,true)
  }
 }
 async function request(s,action,extra={}){
  if(!s||s.deleted||s.parent!=null)throw Error('메인 대화를 다시 선택해 주세요.');
  if(!s.peer){
   if(!state.sessions.includes(s)||state.sessions.some(t=>mainId(t)===s.uid&&(liveBlocked(t)||t.queue.length)))
    throw Error('실행, 승인 요청과 대기열이 모두 끝난 뒤 다시 시도해 주세요.');
   if(action==='preview')await chatMemory.settle();
   await save();await hostStore.flush();
   if(!hostStore.synced())throw Error('작업공간 동기화가 끝난 뒤 다시 시도해 주세요.')
  }else if(s.chatRevision==null)throw Error('실행 컴퓨터의 Skiff를 업데이트해 주세요.');
  const args={session:s.peer?s.id:s.uid,action,expected:revision(s),...extra};
  if(s.peer)return remoteUI.rpc(s.peer,{op:'conversation',start:s.start,...args});
  return remoteUI.api('conversation',args)
 }
 async function archive(s,restore,migration=false){
  const key=archiveId(s);
  if(pending.has(key))return false;
  pending.add(key);
  try{
   const result=await request(s,restore?'restore':'archive');
   discard(key);
   if(s.peer){
    const active=remoteUI.current();
    if(!restore&&!migration&&active?.peer===s.peer&&(active.id===s.id||active.parent===s.id)){remoteUI.leave();render()}
    await remoteUI.reloadPeer(s.peer)
   }else apply(s.uid,result.version,migration);
   return true
  }catch(e){if(!migration)toast(String(e));return false}
  finally{pending.delete(key)}
 }
 async function remove(s){
  const key=archiveId(s);
  if(pending.has(key))return;
  pending.add(key);
  try{
   const {workers,stamp}=await request(s,'preview');
   const name=s.peer?remoteUI.title(s):s.name;
   const machine=s.peer?s.host:remoteUI.machine(),expected=revision(s);
   const what=workers?'이 대화와 워커 '+workers+'명의 기록, 초안, 첨부를':'이 대화의 기록, 초안, 첨부를';
   confirmChoice('대화를 영구 삭제할까요?',machine+' · '+name+'\n'+what+' Skiff에서 삭제합니다. 연결된 기기에서도 사라지며 복구할 수 없어요. 프로젝트 파일과 Git 기록은 유지됩니다.','영구 삭제',async()=>{
    if(pending.has(key))return;
    pending.add(key);closeModal();
    try{
     const result=await request(s,'delete',{expected,stamp,confirm:s.peer?s.id:s.uid});
     discard(key);
     if(s.peer){
      const active=remoteUI.current();
      if(active?.peer===s.peer&&(active.id===s.id||active.parent===s.id)){remoteUI.leave();render()}
      await remoteUI.reloadPeer(s.peer)
     }else await event(result)
    }catch(e){toast(String(e))}
    finally{pending.delete(key)}
   });
   $('#choiceApply').className='softBtn red';
   $('#choiceApply').dataset.session=s.peer?s.id:s.uid
  }catch(e){toast(String(e))}
  finally{pending.delete(key)}
 }
 return {status,event,redact,clean,ownedKey,archived,list,migrate,archive,remove}
})();
const isArchived=conversations.archived;
const archivedChats=conversations.list;
const archiveChat=conversations.archive;
function archiveMenu(add,r){
 if(!r||r.parent!=null||r.deleted||(!r.peer&&!r.provider)||r.peer&&!r.session)return;
 const restore=isArchived(r);
 if(!restore||r.peer||localRoot(r))add(restore?'프로젝트로 복원':'보관',()=>archiveChat(r,restore));
 add('영구 삭제…',()=>conversations.remove(r))
}
