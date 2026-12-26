'use strict';
// Planner indexes start at 1. Validate the entire graph before touching Git.
function dependencyGraph(rows){
 const edges=rows.map((r,i)=>{
  const deps=r.dependsOn??[];
  if(!Array.isArray(deps)||deps.some(n=>!Number.isInteger(n)||n<1||n>rows.length||n===i+1))
   throw Error('선행 작업 번호를 확인하세요.');
  return [...new Set(deps.map(n=>n-1))]
 });
 const active=new Set(),done=new Set();
 function visit(i){
  if(active.has(i))throw Error('작업 사이에 순환 의존성이 있습니다.');
  if(done.has(i))return;
  active.add(i);edges[i].forEach(visit);active.delete(i);done.add(i)
 }
 rows.forEach((_,i)=>visit(i));
 return edges
}

// Workers of one repository that build on each other, directly or through
// workers of other repositories, share a folder and take turns in it: each also
// waits for the one before. `trees` names the first of its folder for everyone.
function sharedFolders(edges,repos){
 const order=[],above=[],trees=edges.map((_,i)=>i),last=new Map();
 while(order.length<edges.length){
  const i=edges.findIndex((deps,i)=>!above[i]&&deps.every(j=>above[j]));
  above[i]=new Set(edges[i].flatMap(j=>[j,...above[j]]));
  const linked=new Set([i,...above[i]].filter(j=>repos[j]===repos[i]).map(j=>trees[j]));
  order.push(i);
  const first=order.find(j=>linked.has(trees[j]));
  trees.forEach((t,j)=>{if(linked.has(t))trees[j]=first})
 }
 const turns=edges.map(deps=>[...deps]);
 for(const i of order){
  const before=last.get(trees[i]);
  if(before!==undefined&&!turns[i].includes(before))turns[i].push(before);
  last.set(trees[i],i)
 }
 return {trees,edges:turns}
}

// A host follow can bypass the window's lock only when the dependency
// graph itself excludes overlap with every other writer of this checkout.
function orderedWriter(t,workers){
 if(!t.checkoutLock)return true;
 function depends(a,b,seen=new Set()){
  if(seen.has(a))return false;
  seen.add(a);
  return a.needs.some(i=>workers[i]===b||depends(workers[i],b,seen))
 }
 return workers.every(w=>w===t||w.checkoutLock!==t.checkoutLock||depends(t,w)||depends(w,t))
}

// A lost acknowledgement is ambiguous. Replay the same request ID, never
// expose a speculative dependency to another follow or a finale.
async function confirmRegistration(send,valid,delay=ms=>new Promise(r=>setTimeout(r,ms))){
 for(let attempt=0;;attempt++){
  try{
   const reply=await send();
   if(!valid(reply))throw Error('데몬 등록 응답을 확인하지 못했습니다.');
   return reply
  }catch(e){
   if(attempt===3)throw e;
   await delay(200*2**attempt)
  }
 }
}

// A shared checkout has one writer. Isolated trees can proceed independently.
async function scheduleWorkers(workers,edges,execute,blocked,cancelled,resuming=false){
 const waiting=new Set(workers.map((_,i)=>i)),running=new Map(),locks=new Set();
 const passed=new Set(),failed=new Set();
 if(resuming)for(const i of waiting)if(workers[i].status==='완료'){
  waiting.delete(i);passed.add(i)
 }
 while(waiting.size||running.size){
  if(!cancelled())for(const i of waiting){
   const t=workers[i],lock=t.checkoutLock;
   if(!t.workerWaiting||edges[i].some(j=>failed.has(j))){
    waiting.delete(i);failed.add(i);
    if(t.workerWaiting)blocked(t,'선행 작업이 완료되지 않아 실행을 건너뛰었습니다.');
    continue
   }
   if(edges[i].some(j=>!passed.has(j))||lock&&locks.has(lock))continue;
   waiting.delete(i);
   if(lock)locks.add(lock);
   const task=Promise.resolve().then(()=>execute(t,edges[i].map(j=>workers[j]))).then(()=>{
    (t.status==='완료'?passed:failed).add(i)
   }).catch(e=>{failed.add(i);blocked(t,String(e))}).finally(()=>{
    if(lock)locks.delete(lock);
    running.delete(i)
   });
   running.set(i,task)
  }
  if(running.size)await Promise.race(running.values());
  else if(cancelled())break;
  else if(waiting.size&&![...waiting].some(i=>edges[i].some(j=>failed.has(j))))throw Error('실행할 수 없는 작업 순서입니다.')
 }
 return failed.size
}
function integrationPassed(answer){
 return typeof answer==='string'&&answer.trim().split(/\r?\n/).at(-1)==='SKIFF_PASS'
}
if(typeof module!=='undefined'&&module.exports)module.exports={dependencyGraph,sharedFolders,scheduleWorkers,integrationPassed,orderedWriter,confirmRegistration};
