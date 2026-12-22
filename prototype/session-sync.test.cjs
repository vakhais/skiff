'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {sessionHistory,sessionCursor,projectSessionRows,syncSession,olderSession}=require('./session-sync.js');
const session=()=>({session:true,id:'first',start:66,provider:'codex'});
const event=(seq,body,run='a')=>({seq,run,body});
test('an older page does not rewind a live response or duplicate its history',async()=>{
 const r=session(),prev={run:'last',prompt:'p',text:'answer'};
 await syncSession(r,async a=>{
  assert.equal(a.recent,true);
  return {start:r.start,history:[prev],historyAfter:60,historyBefore:40,events:[event(71,{prompt:'next'})]}
 });
 let finish;
 const earlier=olderSession(r,a=>{
  assert.equal(a.before,40);
  return new Promise(ok=>{finish=ok})
 });
 await syncSession(r,async a=>{
  assert.equal(a.recent,false);assert.equal(a.historyAfter,60);assert.equal(a.from,71);
  return {start:r.start,events:[event(72,{delta:'live'})]}
 });
 finish({start:r.start,history:[{run:'old',text:'first'},prev],historyBefore:7});
 await earlier;
 assert.deepEqual(r.rows.map(t=>t.text),['first','answer','live']);
 assert.equal(r.seq,72);assert.equal(r.historyAfter,60);
 await assert.rejects(()=>olderSession(r,async()=>({start:r.start,historyBefore:7,history:[]})));
 await olderSession(r,async()=>{r.version=1;return {start:r.start,historyBefore:0,history:[{run:'late'}]}});
 assert.equal(r.historyBefore,7);assert.equal(r.rows.length,3)
});
test('handoff request is an authorized live hint, never transcript data',async()=>{
 const r={...session(),browserAccess:true};
 const read=async()=>({start:r.start,events:[],browserWaiting:true});
 assert.deepEqual(await syncSession(r,read),[]);
 assert.equal(r.browserWaiting,true);
 await assert.rejects(()=>syncSession(r,async()=>({start:r.start+1,events:[]})));
 assert.equal(r.browserWaiting,true);
 await syncSession(r,async()=>({start:r.start,events:[]}));
 assert.equal(r.browserWaiting,false);
 const other=session();
 await syncSession(other,read);
 assert.equal(other.browserWaiting,undefined)
});
const pair=(id,prompt='질문',text='대답')=>[
 {runId:id,me:true,text:prompt,time:'15:00',sources:'private'},
 {runId:id,text,time:'15:01',outcome:'completed',activity:[{raw:'private'}],workspaceChanges:{patch:'private'},usage:'private'}
];
test('only sent text, time and outcome cross the project boundary',()=>{
 const msgs=[...pair('a'),{workerReport:{},text:'private'},{workerUid:'x',text:'private'},
  {me:true,text:'plan'},{teamSummary:true,text:'done'},
  {me:true,text:'unfinished',runId:'b'},{streaming:true,runId:'b',text:'...'}];
 const rows=sessionHistory(msgs);
 assert.equal(rows.length,3);
 assert.deepEqual(rows[0],{run:'a',prompt:'질문',text:'대답',time:'15:00',replyTime:'15:01',outcome:'completed'});
 assert.equal(rows[1].prompt,'plan');assert.equal(rows[2].text,'done');
 assert.doesNotMatch(JSON.stringify(rows),/private|unfinished/);
 const next=sessionCursor(msgs);
 assert.equal(next,6);
 msgs.at(-1).streaming=false;
 assert.equal(sessionHistory(msgs,next)[0].prompt,'unfinished');
 assert.equal(sessionCursor(msgs,next),8)
});
test('paired messages keep measured durations and provider identity without exposing local metadata',()=>{
 const r=session(),messages=pair('a');
 Object.assign(messages[1],{elapsedMs:23456,startedAt:1000,model:0,resume:'private'});
 const [row]=sessionHistory(messages);
 assert.equal(row.elapsedMs,23456);
 assert.doesNotMatch(JSON.stringify(row),/startedAt|model|private/);
 const [turn]=projectSessionRows(r,[row],[]);
 assert.equal(turn.provider,'codex');
 assert.equal(turn.elapsedMs,23456);
 for(const value of [-1,NaN,'120',undefined]){
  messages[1].elapsedMs=value;
  assert.equal(sessionHistory(messages)[0].elapsedMs,undefined)
 }
 const legacy=projectSessionRows(r,sessionHistory(pair('old')),[]).at(-1);
 assert.equal(legacy.elapsedMs,undefined);
 const worker=projectSessionRows(r,[],[{...event(1,{prompt:'worker',provider:'claude',worker:{label:'W2'}},'w'),at:10}]).at(-1);
 assert.equal(worker.provider,'claude');assert.equal(worker.startedAt,10000);
 projectSessionRows(r,[],[{...event(2,{done:{result:{text:'done'}}},'w'),at:17}]);
 assert.equal(worker.elapsedMs,7000);assert.equal(worker.streaming,false)
});
test('an ongoing request folds into one finished turn, including approvals, with no duplicated deltas',()=>{
 const r=session();
 const t=projectSessionRows(r,[],[event(1,{prompt:'질문'}),event(2,{delta:'대'}),event(3,{approval:{id:'permit'}})])[0];
 assert.equal(t.open.size,1);
 projectSessionRows(r,[],[event(4,{resolved:{id:'permit'}}),event(5,{delta:'답'}),event(6,{done:{result:{text:'대답'}}})]);
 assert.equal(t.text,'대답');assert.equal(t.open.size,0);
 projectSessionRows(r,sessionHistory(pair('a')), [event(7,{delta:'대답'})]);
 assert.equal(t.text,'대답');assert.ok(!t.streaming);assert.equal(r.rows.length,1)
});
test('restarting a byte-limited replay after transport failure is atomic',async()=>{
 const room=session(),seen=[];
 const read=async a=>{
  seen.push([a.from,a.historyAfter]);
  if(a.historyAfter===0)return {start:66,history:sessionHistory(pair('old')),events:[],historyAfter:4,more:true};
  if(a.from===0)return {start:66,events:[event(5,{prompt:'live'}),event(6,{delta:'a'})],next:8,more:true};
  if(seen.length===3)throw Error('disconnected');
  return {start:66,events:[event(6,{delta:'a'}),event(9,{delta:'b'}),event(10,{done:{result:{}}})],next:13,more:false}
 };
 await assert.rejects(syncSession(room,read),/disconnected/);
 assert.equal(room.seq,undefined);assert.equal(room.rows,undefined);
 await syncSession(room,read);
 assert.equal(room.rows.length,2);
 assert.equal(room.rows[1].text,'ab');
 assert.deepEqual(seen.slice(0,3),seen.slice(3));
 assert.equal(room.historyAfter,4);assert.equal(room.seq,13)
});
test('a late page cannot repopulate a revoked or reissued session',async()=>{
 for(const invalidate of [true,false]){
  const room=session();
  await assert.rejects(syncSession(room,async()=>{
   if(invalidate)room.version=1;
   return {start:invalidate?66:67,events:[event(1,{prompt:'private'})]}
  }),/공유/);
  assert.equal(room.rows,undefined)
 }
});
test('isolated workers, tool approvals, interrupted sessions and user-only messages stay distinct',()=>{
 const r=session();
 const rows=projectSessionRows(r,[{run:'plan',prompt:'plan'}],[
  event(1,{prompt:'parent'}),event(2,{prompt:'child',worker:{label:'W1'}},'w'),
  event(3,{question:{id:'q'}},'w'),event(4,{done:{error:'host_interrupted'}})
 ]);
 assert.equal(rows.length,3);assert.equal(rows[0].userOnly,true);
 assert.equal(rows[1].streaming,false);assert.match(rows[1].error,/중단/);
 assert.equal(rows[2].open.size,1);assert.equal(rows[2].worker.label,'W1')
});

test('reconnecting a visible approval retries the whole gap and retires only resolved requests',async()=>{
 const room=session();
 await syncSession(room,async()=>({start:66,historyAfter:10,next:71,events:[
  event(70,{prompt:'첫 질문'}),event(71,{approval:{id:'old'}})
 ]}));
 const first=room.rows[0],calls=[];
 let disconnected=true;
 async function read({from,historyAfter}){
  calls.push([from,historyAfter]);
  if(historyAfter===10)return {start:66,history:sessionHistory(pair('a','첫 질문','완료')),historyAfter:11,events:[],next:71,more:true};
  if(disconnected)throw Error('remote_offline: lost connection');
  return {start:66,next:85,events:[
   event(72,{resolved:{id:'old'}}),event(73,{done:{result:{text:'이전 이벤트'}}}),
   event(81,{prompt:'다음 질문'},'b'),event(82,{delta:'확인 중'},'b'),
   event(83,{approval:{id:'new'}},'b')
  ]}
 }
 await assert.rejects(syncSession(room,read),/remote_offline/);
 assert.deepEqual([room.seq,room.historyAfter,room.rows.length],[71,10,1]);
 assert.ok(first.open.has('old')&&first.streaming);
 disconnected=false;
 await syncSession(room,read);
 assert.deepEqual(calls,[[71,10],[71,11],[71,10],[71,11]]);
 assert.equal(room.rows[0],first);
 assert.deepEqual(room.rows.map(t=>[t.run,t.prompt,t.text,t.streaming,[...t.open.keys()]]),[
  ['a','첫 질문','완료',false,[]],['b','다음 질문','확인 중',true,['new']]
 ]);
 await syncSession(room,async()=>({start:66,next:91,historyAfter:12,events:[],history:[
  {run:'b',prompt:'다음 질문',text:'확인 중',outcome:'stopped'}
 ]}));
 assert.equal(room.rows.length,2);
 assert.equal(room.rows[1].error,'작업 중단');
 assert.equal(room.rows[1].open.size,0);
 assert.equal(room.rows[1].streaming,false)
});
