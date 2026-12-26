'use strict';
const assert=require('node:assert/strict');
const {dependencyGraph,sharedFolders,scheduleWorkers,integrationPassed,orderedWriter,confirmRegistration}=require('./scheduler.js');
// [edges, repository of each, first worker of each folder, whom each waits for]
function folders(){
 for(const [edges,repos,trees,turns] of [
  [[[],[]],'bb',[0,1],[[],[]]],
  [[[],[0]],'bb',[0,0],[[],[0]]],
  // The main's own repository first, then two that build on each other.
  [[[],[0],[1]],'abb',[0,1,1],[[],[0],[1]]],
  // Two that wait for another repository only do not build on each other.
  [[[],[0],[0]],'abb',[0,1,2],[[],[0],[0]]],
  // A fork takes turns, and so does one that joins two.
  [[[],[0],[0]],'bbb',[0,0,0],[[],[0],[0,1]]],
  [[[],[],[0,1]],'bbb',[0,0,0],[[],[0],[0,1]]],
  // Through another repository, and not in the order of the plan.
  [[[],[0],[1]],'bab',[0,1,0],[[],[0],[1,0]]],
  [[[1],[]],'bb',[1,1],[[1],[]]],
 ]){
  const before=JSON.stringify(edges);
  assert.deepEqual(sharedFolders(edges,[...repos]),{trees,edges:turns},before+repos);
  assert.equal(JSON.stringify(edges),before)
 }
}
async function test(){
 const delays=[],ids=new Set();
 let attempts=0;
 const register=async()=>{
  attempts++;
  if(attempts===1)throw Error('before write');
  ids.add('stable');
  if(attempts===2)throw Error('lost reply');
  return {run:attempts===3?'wrong':'stable'}
 };
 assert.deepEqual(await confirmRegistration(register,r=>r.run==='stable',n=>delays.push(n)),{run:'stable'});
 assert.deepEqual(delays,[200,400,800]);
 assert.equal(ids.size,1);
 let failures=0;
 await assert.rejects(confirmRegistration(async()=>{failures++;throw Error('denied')},()=>true,()=>{}),/denied/);
 assert.equal(failures,4);
 const chain=[[],[0],[1],[2]].map(needs=>({needs,checkoutLock:'repo'}));
 assert(chain.every(w=>orderedWriter(w,chain)));
 chain[3].needs=[0];
 assert(!orderedWriter(chain[1],chain));
 assert(!orderedWriter(chain[3],chain));
 chain[3].checkoutLock='other';
 assert(chain.every(w=>orderedWriter(w,chain)));
 for(const dependsOn of [[1],[0],[3],['2'],'2'])assert.throws(()=>dependencyGraph([{dependsOn},{}]));
 assert.throws(()=>dependencyGraph([{dependsOn:[2]},{dependsOn:[1]}]));
 const rows=[{dependsOn:[3,3]},{},{},{dependsOn:[1]},{dependsOn:[2]}];
 const edges=dependencyGraph(rows);
 assert.deepEqual(edges[0],[2]);
 folders();
 const workers=rows.map((_,i)=>({workerWaiting:true,i}));
 const starts=[],skips=[];
 const failed=await scheduleWorkers(workers,edges,async(w,deps)=>{
  starts.push(w.i);
  assert(deps.every(d=>d.status==='완료'));
  if(w.i===2)await new Promise(resolve=>setTimeout(resolve,20));
  w.status=w.i===1?'실패':'완료'
 },w=>skips.push(w.i),()=>false);
 assert.equal(failed,2);
 assert.deepEqual(starts,[1,2,0,3]);
 assert.deepEqual(skips,[4]);
 let active=0,peak=0;
 await scheduleWorkers([{workerWaiting:true,checkoutLock:'x'},{workerWaiting:true,checkoutLock:'x'}],[[],[]],async w=>{
  peak=Math.max(++active,peak);await Promise.resolve();active--;w.status='완료'
 },assert.fail,()=>false);
 assert.equal(peak,1);
 const finished={status:'완료',assignmentReport:{reply:'contract'}};
 const remaining={status:'중단',workerWaiting:true};
 assert.equal(await scheduleWorkers([finished,remaining],[[],[0]],async(w,inputs)=>{
  assert.equal(w,remaining);
  assert.deepEqual(inputs,[finished]);
  w.status='완료'
 },assert.fail,()=>false,true),0);
 assert.equal(remaining.status,'완료');
 let stopped=false;
 await scheduleWorkers([{workerWaiting:true},{workerWaiting:true}],[[],[0]],async w=>{
  assert(!stopped);stopped=true;w.status='완료'
 },assert.fail,()=>stopped);
 assert(integrationPassed('tested\nSKIFF_PASS'));
 for(const value of [null,'HOLD','SKIFF_PASS\nHOLD','not SKIFF_PASS'])assert(!integrationPassed(value));
 console.log('Scheduler checks passed')
}
test().catch(e=>{console.error(e);process.exitCode=1});
