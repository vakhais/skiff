'use strict';
const assert=require('node:assert/strict');
const {dependencyGraph,scheduleWorkers,integrationPassed}=require('./scheduler.js');
async function test(){
 for(const dependsOn of [[1],[0],[3],['2'],'2'])assert.throws(()=>dependencyGraph([{dependsOn},{}]));
 assert.throws(()=>dependencyGraph([{dependsOn:[2]},{dependsOn:[1]}]));
 const rows=[{dependsOn:[3,3]},{},{},{dependsOn:[1]},{dependsOn:[2]}];
 const edges=dependencyGraph(rows);
 assert.deepEqual(edges[0],[2]);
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
