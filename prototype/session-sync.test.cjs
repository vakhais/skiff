'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {sessionHistory,sessionCursor,projectSessionRows,syncSession,olderSession}=require('./session-sync.js');
const session=()=>({session:true,id:'first',start:66,provider:'codex'});
const event=(seq,body,run='a')=>({seq,run,body});
test('a delegated follow-up uses the same progress row live and after replay, preserving an optional introduction and the final reply',()=>{
 for(const text of ['','두 저장소의 날짜 규칙을 함께 수정할게요.']){
  const goal='두 저장소를 같이 수정해 줘',answer='통합 검사가 통과했고 모두 반영했어요.';
  const live=projectSessionRows(session(),[],[
   event(1,{prompt:goal}),event(2,{done:{result:{text,teamPlan:true}}}),
   event(3,{prompt:'',report:true},'b'),event(4,{done:{result:{text:answer}}},'b')
  ]);
  const saved=sessionHistory([{me:true,runId:'a',text:goal},{runId:'a',teamPlan:true,crewId:'a',text},{runId:'b',text:answer}]);
  for(const rows of [live,projectSessionRows(session(),saved,[])]){
   assert.deepEqual(rows.map(t=>[t.run,t.crewId,t.text]),[['a','a',text],['b',undefined,answer]]);
   assert.equal(rows[0].prompt,goal)
  }
 }
});
test('a team request reads the same before and after a replay, including older local labels',()=>{
 const source=require('node:fs').readFileSync(require.resolve('./workspace.js'),'utf8');
 const {message,userBubble,claimedBubble}=require('./test-scope.cjs').page(source+'\nreturn {message,userBubble,claimedBubble}',{
  window:{setInterval(){}},state:{current:0},storageKey:'test',cur:()=>({}),recovery:{stamp:()=>''},each:(items,fn)=>items.map(fn).join(''),
  esc:s=>s.replaceAll('<','&lt;'),ic:()=>'',btn:(go,label)=>label
 },'createFound');
 const text='워커 분배 · 5개\n사용자 요청 <test>',plan={crewId:'crew',teamPlan:true,text:'계획'};
 const prompt=html=>html.match(/<div class="utter">(.*?)<\/div>/s)?.[1];
 for(const sources of [undefined,'워커 분배 · 5개','워커 분배 · 2개 · 독립 워크트리 → web / main, api / main 자동 병합']){
  const saved=Object.freeze({me:true,time:'10:11',text,sources});
  const rows=projectSessionRows(session(),sessionHistory([saved,plan]),[]);
  assert.equal(rows.length,2);
  assert.equal(rows[1].crewId,'crew');
  const peer=prompt(userBubble(rows[0].prompt,'','','',rows[0].run));
  assert.equal(peer,'워커 분배 · 5개\n사용자 요청 &lt;test>');
  assert.equal(prompt(claimedBubble(saved)),peer);
  assert.equal(prompt(message(saved,0)),peer);
  assert.ok(!JSON.stringify(rows).includes('web / main'));
  assert.match(message({...saved,refs:[{icon:'File',label:'첨부'}]},0),/첨부/);
 }
 for(const sources of ['읽기 전용 · src/app.js','skiff/worker','충돌 해결 기준','워커 분배 · 2개.txt']){
  assert.ok(message({me:true,text,time:'10:11',sources},0).includes('class="sourceNames">'+sources+'</div>'))
 }
});
test('peer keeps main turns, crew anchor and missed check, never the private worker reports',()=>{
 const crewId='test-team';
 const history=sessionHistory([{text:'plan',crewId,teamPlan:true},{text:'private',workerReport:{},crewId},
  {text:'main progress'},{text:'skip',crewId,testResult:{code:0,status:'skipped'}},
  {text:'internal',crewId,testResult:{code:0,status:'passed'}},{text:'internal',crewId,mergeResult:true},{text:'main result'}]);
 assert.deepEqual(history.map(m=>m.text),['plan','main progress','skip','main result']);
 assert.equal(projectSessionRows(session(),history,[])[0].crewId,crewId)
});
test('only the identical command in the same directory settles a failure, peers get counts only',()=>{
 const run='test', activity=[], emit=(command,exitCode=0,cwd='private')=>activity.push({command,exitCode,cwd,status:'completed',output:'private'});
 const project=()=>sessionHistory([{runId:run,text:'done',activity}])[0];
 emit('secret',1);
 for(let i=1;i<=5;i++)emit('unrelated '+i);
 assert.deepEqual(project().commandCounts,{passed:5,unresolved:1,retested:0});
 emit('secret',0,'other');
 assert.equal(project().commandCounts.unresolved,1);
 emit('secret');
 const row=project();
 assert.doesNotMatch(JSON.stringify(row),/secret|private|unrelated/);
 assert.deepEqual(projectSessionRows(session(),[row],[])[0].commandCounts,{passed:7,unresolved:0,retested:1});
 emit('secret',1);
 assert.deepEqual(project().commandCounts,{passed:7,unresolved:1,retested:0})
});
test('attempts and corrections reach a paired device, live and as history',async()=>{
 const attempt={n:2,first:'a',kind:'auto',unsent:['a']};
 const kept=sessionHistory([{me:true,runId:'b',text:'q',attempt},{runId:'b',text:'x',attempt},{me:true,runId:'c',text:'r',revises:'b'},{runId:'c',text:'y'}]);
 assert.deepEqual(kept.map(r=>[r.attempt,r.revises]),[[attempt,undefined],[undefined,'b']]);
 const r=session();
 await syncSession(r,async()=>({start:r.start,history:kept,historyAfter:2,historyBefore:0,events:[event(70,{prompt:'s',revises:'c'},'d')]}));
 assert.deepEqual(r.rows.map(t=>[t.run,t.attempt,t.revises]),[['b',attempt,undefined],['c',undefined,'b'],['d',undefined,'c']])
});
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
test('bot tab hints require the current owner grant and never enable project tools',async()=>{
 const room={id:'bot',bot:true,start:7},browserPanel={target:'other',tab:'example'};
 const read=botBrowser=>async()=>({start:7,events:[],browserPanel,botBrowser});
 await syncSession(room,read(true));
 assert.deepEqual(room.browserPanel,browserPanel);
 assert.equal(room.browserAccess,undefined);
 await syncSession(room,read(false));
 assert.equal(room.browserPanel,null);
 await syncSession(room,read(undefined));
 assert.equal(room.botBrowser,false);
 assert.equal(room.browserPanel,null);
 const plain=session();
 await syncSession(plain,async()=>({...await read(true)(),start:plain.start}));
 assert.equal(plain.browserPanel,null)
});
test('a paired viewer learns that an outcome is open, and when it no longer is',()=>{
 const r=session(),seen=()=>[...(r.rows[0].unsure||[])];
 projectSessionRows(r,[],[event(1,{prompt:'p'}),event(2,{effect:{id:'e',kind:'command',state:'unknown'}}),event(3,{done:{result:{text:'x'}}})]);
 assert.deepEqual(seen(),['e']);
 const before=r.rows[0].revision;
 projectSessionRows(r,[],[event(4,{effect:{id:'e',kind:'command',state:'ran'}})]);
 assert.deepEqual(seen(),[]);assert(r.rows[0].revision>before)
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
test('a change summary carries tracked files only and survives the switch to stored history',()=>{
 const r=session(),messages=pair('a');
 messages[1].workspaceChanges={counts:[1,1,0],partial:false,secret:'private',rows:[
  {path:'src/a.js',kind:'modified',tracked:true,size:'private'},{path:'private.txt',kind:'added'}]};
 const [row]=sessionHistory(messages);
 assert.deepEqual(row.files,{rows:[{path:'src/a.js',kind:'modified',tracked:true}],partial:false});
 assert.doesNotMatch(JSON.stringify(row),/private/);
 const files={counts:[0,1,0],partial:false,rows:[{path:'src/a.js',kind:'modified'}]};
 projectSessionRows(r,[],[event(1,{prompt:'p'}),event(2,{files}),event(3,{done:{result:{text:'ok'}}})]);
 assert.equal(r.rows[0].workspaceChanges.counts[1],1);
 projectSessionRows(r,[{run:'a',prompt:'p',text:'ok',files}],[]);
 assert.equal(r.rows.length,1);assert.equal(r.rows[0].workspaceChanges,files)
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
 // Written before the conversation went to another agent, on any page.
 const given={run:'h',prompt:'q',text:'a',provider:'claude'};
 assert.deepEqual(projectSessionRows(session(),[given,{...given,run:'i',provider:undefined}],[]).map(t=>t.provider),['claude','codex']);
 const legacy=projectSessionRows(r,sessionHistory(pair('old')),[]).at(-1);
 assert.equal(legacy.elapsedMs,undefined);
 const worker=projectSessionRows(r,[],[{...event(1,{prompt:'worker',provider:'claude',worker:{label:'W2'}},'w'),at:10}]).at(-1);
 assert.equal(worker.provider,'claude');assert.equal(worker.startedAt,10000);
 projectSessionRows(r,[],[{...event(2,{done:{result:{text:'done'}}},'w'),at:17}]);
 assert.equal(worker.elapsedMs,7000);assert.equal(worker.streaming,false);
 projectSessionRows(r,[{run:'w',text:'done'}],[]);
 assert.equal(worker.elapsedMs,undefined)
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
test('instructions added mid-turn keep their outcome live and in history',()=>{
 const steers=[{id:'a',text:'반영',status:'delivered',time:'15:01'},{id:'b',text:'돌아온 초안',status:'returned',time:'15:02'}];
 const [sent]=sessionHistory([{runId:'r',me:true,text:'p',time:'15:00'},{runId:'r',text:'t',time:'15:03',outcome:'completed',steers}]);
 assert.deepEqual(sent.steers,[steers[0],{id:'b',status:'returned'}]);
 const r=session();
 projectSessionRows(r,[],[event(1,{prompt:'p'}),event(2,{steer:{id:'a',text:'반영',status:'sent'}}),event(3,{steer:{id:'a',status:'delivered'}}),event(4,{steer:{id:'a',status:'returned'}}),event(5,{steer:{id:'x',status:'returned'}})]);
 assert.deepEqual(r.rows[0].steers.map(x=>[x.text,x.status]),[['반영','delivered']]);
 projectSessionRows(r,[{...sent,run:'a'}],[]);
 assert.deepEqual(r.rows[0].steers.map(x=>x.status),['delivered','returned'])
});
test('the stamp of restores is the one of the last answer, and goes with the access',async()=>{
 const r=session(),page=more=>({start:r.start,next:1,events:[],...more});
 await syncSession(r,async()=>page({changes:'5:1'}));assert.equal(r.changes,'5:1');
 await syncSession(r,async()=>page());assert.equal(r.changes,undefined)
});
