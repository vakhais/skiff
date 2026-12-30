'use strict';
// Workers of a team that wait for each other are handed to the host as
// follow-ups. Here is what the window hands over, and what it says of a stop.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const scope=require('./test-scope.cjs'),{quiet}=scope;
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8');
const plain=v=>JSON.parse(JSON.stringify(v));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async f=>{for(let i=0;i<600&&!f();i++)await wait(3);assert.ok(f(),String(f))};

const silent=`afterLiveTurn besideCurrent btn each endApprovals group imagePayload nameOnFirstSend pendingQuestion projectFor queueGoesOn queueWait refreshFileTree refreshInspector
 refreshWorkerStrip render retryReadyQueues setMode settleSteers ib`;
// The line above an answer, without the rest of its page.
const sender=read('workspace.js').match(/^function turnTime[\s\S]*?(?=^function replySender)/m)[0];
// The shipped scripts on a small host that keeps runs the way host.rs does.
// `more`: the `roots`, what the planner says instead of `edges` (`plan`), and
// what the host answers to the start of a batch (`start`). `saved`: the stored
// conversations of a window that is gone, over the host it `left`.
function lab(edges,isolated=false,more={}){
 const {runs,events}=more.left||{runs:new Map(),events:[]},turns=[],cancels=[],toasts=[],gits=[],sums=[],h={runs,events,turns,cancels,toasts,gits,sums};
 let receive;
 const event=(run,body)=>{const e={seq:events.length+1,run,session:runs.get(run).turn.session,body};events.push(e);receive?.({event:e})};
 const end=(run,done)=>{runs.get(run).state='over';event(run,{done})};
 h.finish=(run,text='끝')=>{
  end(run,{result:{text,changes:[]}});
  // The host claims what waited for it. The run is open a while later.
  if(!h.full)for(const [id,r] of runs)if(r.state==='waiting'&&r.after.every(a=>runs.get(a)?.state==='over'))r.state='coming'
 };
 h.open=(run,delta)=>{runs.get(run).state='open';if(delta)event(run,{delta})};
 h.end=end;
 // `slots` are those still free, if a test counts them. `settle` holds a turn
 // up like the folder it is prepared.
 const slot=()=>h.slots===undefined||h.slots>0&&h.slots--;
 const answer=async(kind,a)=>{
  const r=runs.get(a.run);
  if(kind==='turn'){
   turns.push(a);await h.settle?.(a);
   if(!slot())throw full;
   runs.set(a.run,{state:'open',turn:a});return {accepted:true}
  }
  if(kind==='follow'){
   await h.take;
   if(h.refuse)throw h.refuse;
   if(!runs.has(a.turn.run))runs.set(a.turn.run,{state:h.slots!==undefined&&!a.after.length&&slot()?'coming':'waiting',after:a.after,turn:a.turn});
   return {accepted:true,run:a.turn.run,state:'waiting'}
  }
  if(kind==='resume')return {events:events.filter(e=>e.run===a.run),running:r?.state==='open',waiting:['waiting','coming'].includes(r?.state),coming:r?.state==='coming'};
  if(kind==='cancel'){
   cancels.push(a.run);
   if(!['waiting','coming','open'].includes(r?.state))throw '실행이 종료됐습니다.';
   end(a.run,{error:'stopped'});return {ok:true}
  }
  if(kind==='finale')return h.finale?h.finale(a):{state:'waiting'};
  if(kind==='git'){
   gits.push(a.request);
   return {value:a.request.action==='start'?{id:'b',repo:'front',branch:'main',...more.start?.(a.request)}:{retained:[]}}
  }
  return {}
 };
 const transport={async connect(from,r){
  receive=r;r({welcome:{head:0}});
  return {send:({cmd:{id,kind,args}})=>wait(1).then(()=>answer(kind,plain(args))).then(result=>r({reply:{id,result}}),e=>r({reply:{id,result:{error:String(e)}}}))}
 }};
 const main=more.saved?.[0]||{uid:'main',name:'main',provider:'codex',localId:'front',parent:null,messages:[],draft:'목표',refs:[],queue:[],p:0,h:0};
 const root={id:'front',name:'front',level:4},roots=more.roots||[root],sessions=more.saved||[main];let team;
 const given={state:{sessions,current:0},cur:()=>h.cur||main,desktop:{enabled:true},dialog:{open:true},ui:{},localRoots:roots,localRoot:s=>roots.find(r=>r.id===s?.localId),
  toast:t=>toasts.push(String(t)),hostStore:quiet({flush:async()=>{await h.flush?.()}}),chatMemory:{count:()=>0},gitView:quiet({}),asks:quiet({missed:()=>h.missed=true}),needLinks:quiet({}),
  hostQueue:quiet({on:()=>true,read:async()=>{},lead:()=>quiet({}),plans:()=>[]}),remoteUI:quiet({}),reviewView:quiet({}),reviewIds:new Set(),readyQueues:new Set(),
  permissionLevels:{4:{name:'auto'}},turnText:s=>s.draft,sameRefs:()=>true,validTurnRefs:()=>true,sessionModes:new Map(),planSessions:new Set(),testDecisions:new Map(),pickedFiles:new Map(),agentOn:()=>true,modeOf:()=>4,routingRoots:()=>roots,projectFor:()=>more.roots&&{id:'p',ids:roots.map(r=>r.id),roots},turnRefs:()=>[],
  explorerModel:()=>({forLocal:()=>null}),children:()=>[],tag:i=>'W'+i,promptTitle:t=>t,save:async()=>{},now:()=>'10:00',esc:String,
  newSession:(name,model,parent)=>({name,model,parent,messages:[],queue:[],refs:[],draft:''}),$:()=>null,document:{querySelector:()=>null},
  // Only a summary has a run of its own here. A null prompt looks on at one.
  summed:async(prompt,run)=>{if(run){sums.push({prompt,run});await h.sum?.()}},
  // Sooner than on the page, but for how long one answer may take. A test may
  // hold the second try of a registration.
  setInterval:f=>setInterval(f,4).unref(),clearInterval,setTimeout:(f,ms)=>ms===15000?setTimeout(f,ms).unref():ms===200&&h.hold?h.again=f:ms===750?0:setTimeout(f,Math.min(ms,8))};
 const page=scope.page(['client.js','scheduler.js','runs.js','places.js','session-sync.js','codex.js','team.js'].map(read).join('\n')+sender+
  '\nconst ask=coordinator;agentProviders=[{id:"codex",name:"Codex",ready:true}];let said='+JSON.stringify(more.plan?JSON.stringify(more.plan):null)+';coordinator=async(s,prompt,on,run)=>{const v=said||"요약";said=null;await summed(prompt,run);return v};return {canResumeTeam,teamBusy,teamBar,dispatchMain,connect:t=>localHostConnection=hostConnection(t),places,runTeam,teamScope,teamAction,recoverCodex,turnWorkspace,liveRuns,workerState,ask,turnSender}',given,silent);
 page.connect(transport);
 const n=edges.length;
 if(more.saved)h.over=Promise.resolve();
 else if(more.plan){main.uid='main';main.draft=more.goal||main.draft;h.over=page.dispatchMain(main,main.draft)}
 else team=main.team={goal:'목표',phase:'starting',isolated,slots:Array(n).fill('codex'),models:Array(n).fill('m'),tasks:['하나','둘','셋'].slice(0,n),edges,repoIds:null};
 const over=h.over||page.runTeam(main,team,page.teamScope(main));
 return Object.assign(h,{page,given,main,team:team||main.team,sessions,over,w:i=>sessions[i+1],act:(...a)=>page.teamAction(...a),
  follows:()=>[...runs.values()].filter(r=>r.after),
  reports:()=>main.messages.filter(m=>m.workerReport).map(m=>[m.workerUid===sessions[1].uid?1:2,m.workerReport.status,m.text])})
}
// Two workers. The second waits for the first, and the host has it.
async function pair(){
 const l=lab([[],[0]]);
 await until(()=>l.follows().length===1);await wait(10);
 return Object.assign(l,{first:l.turns[0].run,next:l.follows()[0].turn.run,b:l.w(1)})
}
const never='실행 전에 취소됐습니다.',full='동시 실행은 최대 6개입니다.';

test('a follow-up works where the same worker would work if it were sent at once',async()=>{
 for(const edges of [[[],[0],[0]],[[],[]],[[],[0]]]){
  const l=lab(edges);
  await until(()=>l.turns.length+l.follows().length===edges.length);
  for(const {workspace,session} of [...l.turns,...l.follows().map(f=>f.turn)]){
   assert.deepEqual(workspace,plain(l.page.turnWorkspace(l.sessions.find(s=>s.uid===session))));
   assert.deepEqual([workspace.shareWith,workspace.toolRole,workspace.worktree],['main','worker',false])
  }
 }
 // One with a worktree of its own shares nobody's folder.
 const l=lab([[],[0]],true);
 await until(()=>l.follows().length===1);
 const {workspace}=l.follows()[0].turn;
 assert.deepEqual([workspace.shareWith,workspace.toolRole,workspace.worktree],[undefined,'worker',true])
});

// The host lets somebody else work in the folder while nobody of the team does.
test('a step waits in the host for its folder and a slot, and is shown as it ends',async()=>{
 for(const others of [1,6]){
  const l=lab([[],[0],[1]]);
  await until(()=>l.follows().length===2);await wait(10);
  const [next,last]=l.follows().map(f=>f.turn.run);
  for(let i=0;i<others;i++)l.page.liveRuns.set('other'+i,{id:'o'+i,root:others===1?l.page.places.folder(l.w(1)):null});
  l.finish(l.turns[0].run);
  await until(()=>l.page.liveRuns.get(l.w(1).uid)?.id===next);
  l.finish(next);
  await until(()=>l.page.liveRuns.get(l.w(2).uid)?.id===last);
  l.finish(last);
  if(others===6){
   // All six unrelated turns are still running when the last worker ends.
   await until(()=>l.team.phase==='synthesis'&&l.team.summaryRun);
   assert.equal(l.sums.length,0);
   l.page.liveRuns.delete('other5')
  }
  await until(()=>l.team.phase==='done');await l.over;
  assert.equal(l.sums.length,1);
  assert.deepEqual(l.sessions.slice(1).map(s=>s.status),['완료','완료','완료']);
  assert.deepEqual([l.team.phase,l.team.error,l.cancels,l.toasts],['done',undefined,[],[]]);
  assert.equal(l.turns.length,1)
 }
});

test('a step that cannot start here does not start in the host either, nor do those after it',async()=>{
 const l=lab([[],[0],[1]]);
 await until(()=>l.follows().length===2);await wait(10);
 l.w(1).followTask='x'.repeat(64001);
 l.finish(l.turns[0].run);await l.over;
 assert.deepEqual(l.sessions.slice(1).map(s=>[s.status,s.followRun]),[['완료',undefined],['실패',undefined],['실패',undefined]]);
 await until(()=>l.follows().every(f=>f.state==='over'));
 assert.equal(l.cancels.length,2)
});

test('a worker the host has not begun is stopped before it runs',async()=>{
 for(const state of ['waiting','coming']){
  const l=await pair();
  l.runs.get(l.next).state=state;
  await l.act('stop','2');
  assert.deepEqual([l.b.status,l.b.workerWaiting,l.b.followRun],['중단',undefined,undefined]);
  assert.deepEqual(l.reports(),[[2,'중단',never]]);
  assert.deepEqual([l.runs.get(l.next).state,l.toasts],['over',[]]);
  l.finish(l.first);await l.over;
  assert.equal(l.follows().length,1);assert.equal(l.turns.length,1,'nothing is sent instead')
 }
});

test('a follow-up the host prepares is shown as running, and a stop of it is kept',async()=>{
 const l=await pair();
 l.finish(l.first);
 await until(()=>l.page.liveRuns.has(l.b.uid));await wait(20);
 assert.equal(l.b.status,'실행 중');
 await l.act('stop','2');await l.over;
 assert.deepEqual([l.b.status,l.reports().at(-1).slice(0,2)],['중단',[2,'중단']])
});

test('a step that waits in the host for its folder or a slot is shown so and takes no slot here',async()=>{
 const l=await pair(),{page}=l;l.full=true;
 for(let i=0;i<5;i++)page.liveRuns.set('other'+i,{id:'o'+i,root:null});
 l.finish(l.first);
 await until(()=>page.liveRuns.has(l.b.uid));await wait(20);
 const answer=l.b.messages.at(-1),shown=()=>[page.workerState(l.b),page.turnSender(l.b,answer)];
 assert.equal(shown()[0],'순서 대기');
 assert.match(shown()[1],/순서 대기/);assert.doesNotMatch(shown()[1],/작업 중|째/);
 // Five run. The summary of another team is the sixth.
 page.ask({uid:'lead',provider:'codex',messages:[]},'정리').catch(e=>l.toasts.push(String(e)));
 await until(()=>l.turns.length===2);
 answer.startedAt-=60000;
 l.runs.get(l.next).state='coming';
 await until(()=>page.workerState(l.b)==='실행 중');
 assert.match(shown()[1],/작업 중/);assert.ok(Date.now()-answer.startedAt<30000,'the wait is not work');
 l.open(l.next);l.finish(l.next);
 await until(()=>l.team.phase==='synthesis'&&l.team.summaryRun);
 assert.equal(l.sums.length,0);
 l.finish(l.turns[1].run,'다른 팀 요약');
 await until(()=>l.team.phase==='done');await l.over;
 assert.equal(l.sums.length,1);
 assert.deepEqual([l.b.status,l.toasts],['완료',[]]);
 // One that is stopped meanwhile did not work at all.
 const s=await pair();s.full=true;s.finish(s.first);
 await until(()=>s.page.workerState(s.b)==='순서 대기'&&s.page.liveRuns.has(s.b.uid));await wait(20);
 await s.act('stop','2');await s.over;
 assert.deepEqual([s.b.status,s.b.messages.at(-1).elapsedMs],['중단',undefined])
});

test('a worker on screen below a dialog is drawn again once its wait is over',async()=>{
 const l=await pair();l.full=true;l.cur=l.b;
 l.finish(l.first);
 await until(()=>l.page.workerState(l.b)==='순서 대기'&&l.page.liveRuns.has(l.b.uid));await wait(20);
 l.missed=false;
 l.runs.get(l.next).state='coming';
 await until(()=>l.page.workerState(l.b)==='실행 중');
 const marked=l.missed;
 l.open(l.next);l.finish(l.next);await l.over;
 assert.ok(marked,'closing the dialog draws the page')
});

test('the last step is stopped when a restart of the host lost it',async()=>{
 const l=await pair();
 l.finish(l.first);
 await until(()=>l.page.liveRuns.has(l.b.uid));await wait(20);
 l.runs.delete(l.next);
 await until(()=>l.b.status==='중단');await l.over;
 assert.deepEqual([l.b.status,l.page.liveRuns.size,l.toasts],['중단',0,[]])
});

test('a worker the host has started already ends as it ended there',async()=>{
 const l=await pair();
 // This window has not heard of the end of the first.
 l.open(l.next,'여기까지');
 await l.act('stop','2');
 await until(()=>l.b.status==='중단');
 assert.equal(l.b.messages.at(-1).text,'여기까지');
 assert.deepEqual(l.reports(),[[2,'중단','여기까지']]);assert.deepEqual(l.toasts,[])
});

test('a stop the host refuses is not reported as done',async()=>{
 const l=await pair();
 l.end(l.next,{result:{text:'둘째 결과',changes:[]}});
 await l.act('stop','2');
 assert.deepEqual([l.b.workerWaiting,l.b.followRun],[true,l.next],'it still belongs to its run');
 assert.deepEqual([l.reports(),l.toasts],[[],['실행이 종료됐습니다.']]);
 l.finish(l.first);await l.over;
 assert.deepEqual([l.b.status,l.reports().at(-1)],['완료',[2,'완료','둘째 결과']]);
 // With the whole team nobody comes to it later.
 const all=await pair();
 all.end(all.next,{result:{text:'둘째 결과',changes:[]}});
 await all.act('cancel');await all.over;
 await until(()=>all.b.status==='완료');
 assert.ok(!all.reports().some(r=>r[2]===never))
});

test('a stop pressed while a follow-up is registered reaches the host after it',async()=>{
 let taken;const l=lab([[],[0]]);l.take=new Promise(r=>taken=r);
 await until(()=>l.w(1)?.followRun);await wait(10);
 const stop=l.act('stop','2');await wait(10);
 assert.deepEqual(l.reports(),[]);
 taken();await stop;
 assert.deepEqual([l.follows()[0].state,l.cancels.length,l.reports()],['over',2,[[2,'중단',never]]]);
 l.finish(l.turns[0].run);await l.over
});

test('a worker the host does not know is stopped, and stays so when it hears of it later',async()=>{
 const l=lab([[],[0]]);l.refuse='connection reset';l.hold=true;
 await until(()=>l.again);
 await l.act('stop','2');
 assert.deepEqual(l.reports(),[[2,'중단',never]]);
 l.refuse=null;l.again();
 await until(()=>l.follows()[0]?.state==='over');
 l.finish(l.turns[0].run);await l.over
});

test('a stop of the whole team ends its workers and what the host does after them',async()=>{
 for(const state of ['waiting','coming','open']){
  const l=lab([[],[0]],true),end={state:'waiting'};
  l.finale=a=>{if(a.stop)Object.assign(end,{state:'held',result:{reason:'작업 중단'}});return plain(end)};
  await until(()=>l.team.batches?.some(b=>b.finale));await wait(10);
  const [first,next]=[l.turns[0].run,l.follows()[0].turn.run];
  l.runs.get(next).state=state;
  await l.act('cancel');await l.over;
  assert.deepEqual([l.runs.get(first).state,l.runs.get(next).state,end.state],['over','over','held'],state);
  assert.deepEqual([l.team.phase,l.team.error,l.toasts],['interrupted',undefined,[]]);
  assert.deepEqual(l.sessions.slice(1).map(s=>[s.status,s.workerWaiting]),[['중단',undefined],['중단',undefined]]);
  assert.equal(l.page.liveRuns.size,0)
 }
});

test('a window follows the end of its team over a restart of the host',async()=>{
 const l=lab([[],[]],true);let asked=0;
 await until(()=>l.turns.length===2);
 // Away for longer than one question is repeated.
 l.finale=()=>{
  if(++asked<3)return {state:'integrating'};
  if(asked<10)throw 'connection reset';
  return asked===10?{state:'integrating'}:{state:'merged',check:'again',result:{result:'병합됨',cleanup:{removed:[],retained:[]}}}
 };
 for(const t of l.turns)l.finish(t.run);
 await l.over;
 assert.deepEqual([l.team.phase,l.team.error,l.team.batches[0].checkRun,l.toasts],['done',undefined,'again',[]]);
 assert.equal(asked,11);assert.ok(!l.gits.some(g=>['resume','integrate','finish'].includes(g.action)),'the host did it')
});

// The window goes away while both workers run and the host has the end of the
// team. They end without it. `change` is made to what the window had stored.
async function gone(change=()=>{}){
 const l=lab([[],[]],true);
 await until(()=>l.turns.length===2&&l.team.batches?.[0]?.finale);await wait(10);
 const saved=plain(l.sessions);change(saved[0].team,saved);
 return {saved,left:{runs:new Map(l.runs),events:[...l.events]},finish:true}
}
// A new window over that. `finale` is what the host says, and `asked` how often.
function reopen({saved,left,finish},finale){
 const l=lab([],true,{saved,left}),asked=[];
 if(finish)for(const [id,r] of l.runs)if(r.state==='open')l.finish(id);
 l.finale=a=>{asked.push(a);return finale(a,asked.length)};
 l.page.recoverCodex();
 return Object.assign(l,{asked,said:k=>l.main.messages.filter(m=>m[k]).length,again:f=>reopen({saved:plain(l.sessions),left:{runs:l.runs,events:l.events}},f)})
}
const merged={state:'merged',result:{result:'병합됨',cleanup:{removed:[],retained:[]}}};
const oldTip='워커 작업이 중단됐습니다. 메인에서 4단계 이상을 선택하고 “이어서 진행해줘”라고 보내세요.';
// Nothing of it is started, registered or merged by the window.
const onlyLooks=l=>assert.deepEqual([l.turns.length,l.follows().length,l.asked.filter(a=>a.after).length,l.gits.filter(g=>!['forget','release'].includes(g.action)).length,l.toasts],[0,0,0,0,[]]);

test('a team that the host merged without a window is shown as done, once',async()=>{
 for(const phase of ['working','integrating','checking','interrupted']){
  const l=reopen(await gone(t=>{t.phase=phase;if(phase==='interrupted')t.error=oldTip}),()=>merged);
  let go;const summing=new Promise(r=>go=r);l.sum=()=>summing;
  await until(()=>l.sums.length===1);
  // The workspace can be read again meanwhile.
  l.page.recoverCodex();await wait(20);
  assert.equal(l.team.phase,'synthesis');
  go();await until(()=>l.team.phase==='done');await wait(20);
  assert.deepEqual([l.said('mergeResult'),l.said('teamSummary'),l.sums.length,l.team.error,l.page.canResumeTeam(l.main)],[1,1,1,undefined,false],phase);
  assert.deepEqual([l.sessions.slice(1).map(s=>s.status),l.said('workerReport'),l.page.liveRuns.size],[['완료','완료'],2,0]);
  assert.ok(l.sums[0].prompt.includes('끝'),'the summary has the reports');
  assert.equal(l.asked.some(a=>a.stop),false);onlyLooks(l);
  const next=l.again(()=>merged);await wait(30);
  assert.deepEqual([next.team.phase,next.asked.length,next.sums.length,next.said('mergeResult'),next.said('teamSummary')],['done',0,0,1,1])
 }
});

test('a reopened window follows what the host still does, also when it cannot be reached at first',async()=>{
 let at='away';
 const l=reopen(await gone(),()=>{
  if(at==='away')throw 'connection reset';
  return at==='merged'?{...merged,check:'c1'}:{state:at,check:'c1',result:at==='checking'?{prompt:'검증'}:null}
 });
 // It does not stay busy for as long as nobody answers.
 await until(()=>l.team.phase==='interrupted');
 assert.equal(l.page.teamBusy(l.main),false);assert.match(l.team.error,/자동으로 이어서/);
 for(const [state,phase] of [['waiting','working'],['recovering','integrating'],['integrating','integrating']]){
  at=state;await until(()=>l.team.phase===phase);assert.equal(l.team.error,undefined)
 }
 l.runs.set('c1',{state:'open',turn:{session:'b'}});at='checking';
 const check=()=>l.sessions.find(s=>s.uid==='b');
 await until(()=>check()&&l.page.liveRuns.get('b')?.id==='c1');
 assert.equal(l.team.phase,'checking');
 l.finish('c1','SKIFF_PASS');at='merged';
 await until(()=>l.team.phase==='done');
 assert.deepEqual([check().messages.filter(m=>m.me).length,check().status,l.team.batches[0].checkRun],[1,'완료','c1']);
 assert.deepEqual([l.said('mergeResult'),l.said('teamSummary'),l.sums.length],[1,1,1]);
 assert.ok(l.sums[0].prompt.includes('SKIFF_PASS'));onlyLooks(l)
});

test('what the host holds waits for the user, and says why',async()=>{
 const held={state:'held',result:{reason:'통합 검증 미통과',reply:'HOLD'}};
 const l=reopen(await gone(),()=>held);
 await until(()=>l.team.phase==='interrupted'&&/통합 검증 미통과 · HOLD/.test(l.team.error));await wait(20);
 assert.deepEqual([l.page.canResumeTeam(l.main),l.said('mergeResult'),l.said('teamSummary'),l.sums.length],[true,0,0,0]);
 onlyLooks(l);
 const {error}=l.team,count=l.main.messages.length,next=l.again(()=>held);await wait(30);
 assert.deepEqual([next.team.phase,next.team.error,next.main.messages.length],['interrupted',error,count]);onlyLooks(next)
});

test('an approval that is open stays open, and its answer is followed',async()=>{
 let now={state:'held',result:{reason:'승인 대기',block:'approval',apply:'b'}};
 const l=reopen(await gone(),()=>now);
 await until(()=>/승인 대기/.test(l.team.error));await wait(30);
 assert.deepEqual([l.team.phase,!!l.team.batches[0].finale,l.asked.some(a=>a.stop),l.sums.length],['interrupted',true,false,0]);
 onlyLooks(l);
 now=merged;await until(()=>l.team.phase==='done');
 assert.deepEqual([l.said('mergeResult'),l.said('teamSummary')],[1,1]);onlyLooks(l)
});

test('a stopped team stays stopped, and a merge that was faster is only reported',async()=>{
 for(const end of [{state:'held',result:{reason:'작업 중단'}},merged]){
  let state='integrating';
  const l=reopen(await gone(t=>{t.cancelled=true;t.phase='checking'}),a=>{
   if(state==='over')return end;
   if(a.stop){state='over';return {state:'stopping'}}
   return {state}
  });
  await until(()=>l.team.phase==='interrupted'&&(end!==merged||l.team.batches[0].result));await wait(20);
  assert.deepEqual([l.team.cancelled,l.team.error,l.said('mergeResult'),l.said('teamSummary'),l.sums.length],[true,undefined,end===merged?1:0,0,0]);
  onlyLooks(l)
 }
});

test('a failed team and one the host has no end of are left as they are',async()=>{
 const failed=reopen(await gone(t=>{t.phase='failed';t.error='오류'}),()=>merged);await wait(30);
 assert.deepEqual([failed.team.phase,failed.team.error,failed.asked.length],['failed','오류',0]);
 const l=reopen(await gone(),()=>{throw '통합 기록이 없습니다.'});
 await until(()=>l.team.phase==='interrupted');
 assert.equal(l.team.error,'워커 작업이 중단됐습니다.');
 assert.equal(l.page.canResumeTeam(l.main),true);onlyLooks(l);
 // Without a registered end only the words of an earlier version change.
 const old=reopen(await gone(t=>{t.phase='interrupted';t.error=oldTip;delete t.batches[0].finale}),()=>{throw '통합 기록이 없습니다.'});await wait(30);
 assert.deepEqual([old.team.phase,old.asked.map(a=>Object.keys(a)),old.team.error],['interrupted',[['find']],l.team.error])
});

test('the end of a team is stored before the host has it, once, and not sent after a stop',async()=>{
 for(const cancel of [false,true]){
  const l=lab([[],[]],true),asked=[],stored=[];let go;
  l.finale=a=>{asked.push(a);return a.stop?{state:'held',result:{reason:'작업 중단'}}:{state:'waiting'}};
  l.flush=()=>{stored.push(plain(l.team.batches[0]));return new Promise(r=>go=r)};
  await until(()=>go);await wait(30);
  assert.deepEqual([asked.length,stored.length,!!stored[0].finale,!!stored[0].checkRun],[0,1,true,true]);
  l.flush=null;
  if(cancel){
   await l.act('cancel');go();await l.over;await wait(20);
   assert.ok(asked.length&&asked.every(a=>a.stop&&a.id===stored[0].finale));
   assert.equal(l.team.phase,'interrupted');continue
  }
  go();await until(()=>asked.length);await wait(20);
  l.finale=a=>{asked.push(a);return merged};
  for(const t of l.turns)l.finish(t.run);
  await l.over;
  assert.deepEqual(asked.filter(a=>a.after).map(a=>[a.id,a.check.run]),[[stored[0].finale,stored[0].checkRun]]);
  assert.deepEqual([l.team.phase,l.toasts],['done',[]])
 }
});

// The window was gone before it had stored the id of the end.
const lostId=(more=()=>{})=>gone((t,saved)=>{delete t.batches[0].finale;delete t.batches[0].checkRun;more(t,saved)});
const cut=t=>{t.phase='interrupted';t.error=oldTip};
const bar=l=>{l.given.btn=(_,label)=>label;l.given.group=(_,title)=>title;return l.page.teamBar(l.main)};

test('an end whose id was lost is found by its exact team and shown once',async()=>{
 for(const change of [()=>{},cut]){
  const c=await lostId(change);let answer;const slow=new Promise(r=>answer=r);
  const l=reopen(c,a=>a.find?slow:merged);
  await until(()=>l.asked.length===1);
  l.page.recoverCodex();await wait(20);
  assert.deepEqual(l.asked,[{find:{batch:'b',session:'main',project:'front',workers:c.saved.slice(1).map(s=>s.uid)}}]);
  assert.doesNotMatch(bar(l),/재개 후|중단됐습니다/,'no retry while the host is asked');
  answer({id:'end'});
  await until(()=>l.team.phase==='done');await wait(20);
  assert.deepEqual([l.team.batches[0].finale,l.said('mergeResult'),l.said('teamSummary'),l.sums.length,l.team.error],['end',1,1,1,undefined]);
  assert.deepEqual(l.asked.slice(1),[{id:'end'}]);onlyLooks(l);
  const next=l.again(()=>merged);await wait(30);
  assert.deepEqual([next.asked.length,next.said('mergeResult'),next.said('teamSummary')],[0,1,1])
 }
});

test('without an end for it a team stays cut off, and the user can go on',async()=>{
 // None, a daemon that knows no such question, and an answer that names none.
 for(const say of [()=>{throw '통합 기록이 없습니다.'},()=>{throw '통합 요청을 확인하세요.'},()=>merged])for(const change of [()=>{},cut]){
  const l=reopen(await lostId(change),say);await until(()=>l.team.phase==='interrupted'&&l.asked.length);await wait(30);
  assert.equal(l.team.error,'워커 작업이 중단됐습니다.');assert.match(bar(l),/재개 후/);
  assert.deepEqual([l.asked.length,l.team.batches[0].finale,l.page.canResumeTeam(l.main),l.said('mergeResult'),l.sums.length],[1,undefined,true,0,0]);
  onlyLooks(l)
 }
});

test('a stopped team offers one button, or what is in its way with the switch for it',async()=>{
 const l=reopen(await lostId(cut),()=>{throw '통합 기록이 없습니다.'});
 await until(()=>l.asked.length&&l.sessions.slice(1).every(s=>s.status==='완료'&&!s.batchRunning));await wait(30);
 const show=()=>{
  Object.assign(l.given,{btn:(go,label)=>'['+go+'|'+label+']',each:(list,f)=>list.map(f).join(''),group:(_,title)=>title});
  const html=l.page.teamBar(l.main);return {html,buttons:html.match(/\[(team:resume|local|settings)[^\]]*\]/g)||[]}
 };
 const resume='[team:resume|재개 후 검증·병합]';
 assert.deepEqual(show().buttons,[resume]);
 // What an earlier version stored asks for a sentence to be typed.
 l.team.error='워커 작업이 중단됐습니다. 메인을 자동 승인 또는 전체 액세스 모드로 설정하고 “이어서 진행해줘”라고 보내세요.';
 assert.match(show().html,/중단됐습니다\./);assert.doesNotMatch(show().html,/이어서 진행해줘/);
 const plan='[localPlan|계획 모드 해제]',mode='[localModeSet:4|자동 승인으로 전환]';
 l.given.planSessions.add('main');assert.deepEqual(show().buttons,[plan]);
 l.given.modeOf=()=>2;assert.deepEqual(show().buttons,[plan,mode]);
 l.given.planSessions.clear();assert.deepEqual(show().buttons,[mode]);
 // The other ways to resume are refused for the same reason, and start nothing.
 await l.act('resume');
 assert.match(l.toasts.pop(),/자동 승인 이상/);assert.equal(l.team.phase,'interrupted');
 l.given.modeOf=()=>4;assert.deepEqual(show().buttons,[resume]);
 const worker=l.w(0);
 worker.status='중단';worker.provider=l.team.slots[0]='antigravity';
 assert.deepEqual(show().buttons,['[settings:4|연결 확인]']);
 l.team.slots[0]='codex';
 assert.deepEqual(show().buttons,[]);assert.match(show().html,/범위가 달라 재개할 수 없습니다/);
 onlyLooks(l)
});

test('only a team that may have lost its end is looked up',async()=>{
 for(const change of [
  t=>{t.phase='interrupted';t.error='통합 검증 미통과 · front 보류 skiff/b'},t=>{t.phase='interrupted';t.cancelled=true},
  t=>{t.phase='failed';t.error='오류'},t=>{t.isolated=false},t=>{t.batches.push({id:'c',repo:'back'})},t=>{cut(t);t.multi={id:'x',finished:true}}
 ]){
  const l=reopen(await lostId(change),()=>merged);await wait(30);
  assert.deepEqual([l.asked.length,l.page.teamBusy(l.main),l.said('mergeResult')],[0,false,0],String(change));onlyLooks(l)
 }
});

test('a hold and a stop found this way stay what they are',async()=>{
 const held={state:'held',result:{reason:'통합 검증 미통과',reply:'HOLD'}};
 const l=reopen(await lostId(cut),a=>a.find?{id:'end'}:held);
 await until(()=>/통합 검증 미통과/.test(l.team.error));await wait(20);
 assert.match(bar(l),/재개 후/);onlyLooks(l);
 const next=l.again(()=>held);await wait(30);
 assert.deepEqual([next.asked.length,next.team.error],[0,l.team.error],'not asked again');
 let state='checking';
 const s=reopen(await lostId(t=>{t.cancelled=true}),a=>{
  if(a.find)return {id:'end'};
  if(a.stop)state='held';
  return {state,result:{reason:'작업 중단'}}
 });
 await until(()=>s.team.phase==='interrupted');await wait(20);
 assert.deepEqual([s.asked.filter(a=>a.stop),s.said('mergeResult'),s.sums.length],[[{id:'end',stop:true}],0,0]);onlyLooks(s)
});

test('a daemon that cannot be reached is asked again, also by the next window',async()=>{
 const away=()=>{throw 'connection reset'};
 for(const change of [()=>{},cut]){
  const l=reopen(await lostId(change),away);
  await until(()=>/재개 후/.test(bar(l)));
  assert.equal(l.team.phase,'interrupted');
  const next=l.again(a=>a.find?{id:'end'}:merged);
  await until(()=>next.team.phase==='done');
  assert.deepEqual([next.said('mergeResult'),next.said('teamSummary'),next.sums.length],[1,1,1]);onlyLooks(next);
  // The first window has no one to look on for any more.
  l.main.deleted=true
 }
});

test('the user who resumes while the id is looked up gets the one merge',async()=>{
 let answer;const slow=new Promise(r=>answer=r);
 const l=reopen(await lostId(cut),(a,n)=>n===1?slow:a.find?{id:'end'}:merged);
 await until(()=>l.asked.length===1&&l.sessions.slice(1).every(s=>s.status==='완료'&&!s.batchRunning));
 await l.act('resume');answer({id:'end'});await wait(30);
 assert.deepEqual([l.team.phase,l.said('mergeResult'),l.said('teamSummary'),l.sums.length],['done',1,1,1]);onlyLooks(l)
});

test('the user who resumes while the host is asked gets one result',async()=>{
 let answer;const slow=new Promise(r=>answer=r);
 const l=reopen(await gone(t=>{t.phase='interrupted';t.error=oldTip}),(a,n)=>n===1?slow:merged);
 await until(()=>l.asked.length===1&&l.sessions.slice(1).every(s=>s.status==='완료'&&!s.batchRunning));
 const resumed=l.act('resume');await until(()=>l.asked.length>1);answer(merged);await resumed;await wait(30);
 assert.deepEqual([l.team.phase,l.said('mergeResult'),l.said('teamSummary'),l.sums.length],['done',1,1,1]);onlyLooks(l)
});

test('a summary the window left behind is taken up, not asked for twice',async()=>{
 for(const known of [true,false]){
  const c=await gone((t,saved)=>{
   t.phase='synthesis';t.summaryRun='sum';Object.assign(t.batches[0],{result:'병합됨',cleanup:{removed:[],retained:[]}});
   saved[0].messages.push({mergeResult:true,text:'병합됨'})
  });
  if(known)c.left.runs.set('sum',{state:'open',turn:{session:'main'}});
  // Of the workers only: the summary is still under way.
  for(const [id,r] of c.left.runs)if(id!=='sum'&&r.state==='open'){r.state='over';c.left.events.push({seq:c.left.events.length+1,run:id,session:r.turn.session,body:{done:{result:{text:'끝',changes:[]}}}})}
  const l=reopen({...c,finish:false},()=>merged);
  await until(()=>l.team.phase==='done');
  assert.deepEqual([l.sums.map(s=>[s.run,s.prompt===null]),l.asked.length,l.said('mergeResult'),l.said('teamSummary')],[[['sum',known]],0,1,1]);onlyLooks(l)
 }
});

test('a summary before the providers are loaded names no model, but keeps a chosen one',async()=>{
 for(const provider of ['claude','antigravity'])for(const [own,general,sent] of [[undefined,undefined,undefined],['','',undefined],['own','general','own'],[undefined,'general','general']]){
  const l=lab([],false,{saved:[{uid:'lead',provider,agentModel:own,parent:null,messages:[]}]});
  l.given.state.agentModels={[provider]:general};
  const text=l.page.ask(l.main,'정리');
  await until(()=>l.turns.length===1&&l.runs.has(l.turns[0].run));
  const [turn]=l.turns;
  assert.deepEqual([turn.provider,'model' in turn,turn.model],[provider,sent!==undefined,sent]);
  l.finish(turn.run,'요약');assert.equal(await text,'요약')
 }
});

test('the run of a summary is stored before it is sent, and sent once',async()=>{
 // What happens while it is stored.
 for(const during of ['nothing','full','stop','closed','failed']){
  const l=reopen(await gone(),()=>merged),stored=[];let go;
  l.flush=()=>{if(l.team.summaryRun){stored.push(plain(l.sessions));return new Promise(r=>go=r)}};
  await until(()=>go);
  l.page.recoverCodex();await wait(20);
  const run=stored[0][0].team.summaryRun;
  assert.ok(run);assert.deepEqual([stored.length,l.sums.length,l.team.phase],[1,0,'synthesis'],during);
  l.flush=null;
  if(during==='closed'||during==='failed'){
   // The first window is gone. In one case the host had the run and it failed.
   l.main.deleted=true;
   if(during==='failed'){l.runs.set(run,{state:'open',turn:{session:'main'}});l.end(run,{error:'한도 초과'})}
   const next=reopen({saved:stored[0],left:{runs:l.runs,events:l.events}},()=>merged);
   await until(()=>next.sums.length===1);go();await wait(20);
   assert.deepEqual([next.sums[0].run,next.sums[0].prompt===null,next.sums.length,l.sums.length,next.said('mergeResult')],[run,during==='failed',1,0,1],during);
   onlyLooks(next);continue
  }
  if(during==='stop'){
   await l.act('cancel');go();
   await until(()=>l.team.phase==='interrupted');await wait(20);
   assert.deepEqual([l.sums.length,l.said('teamSummary'),l.said('mergeResult')],[0,0,1]);continue
  }
  if(during==='full'){
   for(let i=0;i<6;i++)l.page.liveRuns.set('other'+i,{id:'o'+i,root:null});
   go();await wait(30);
   assert.deepEqual([l.sums.length,l.team.phase],[0,'synthesis']);
   l.page.liveRuns.clear()
  }
  go();await until(()=>l.team.phase==='done');
  assert.deepEqual([l.sums.map(s=>s.run),l.said('teamSummary'),l.said('mergeResult')],[[run],1,1],during);onlyLooks(l)
 }
});

const two=[{id:'front',name:'front',level:4},{id:'back',name:'back',level:4}];
const step=(repo,dependsOn,isolated=true)=>({task:'일',provider:null,model:null,repo,dependsOn,isolated});
const trees=r=>({trees:r.crew});
// The host is asked about the end of the team until it knows one.
const over=l=>{l.finale=()=>({state:'held',result:{reason:'끝'}});return l.over};

test('steps of one repository that build on each other go on in one worktree',async()=>{
 const l=lab([1,2],true,{roots:two,plan:[step(2,[]),step(2,[1])],start:trees});
 await until(()=>l.follows().length===1);
 const [a,b]=l.sessions.slice(1),start=l.gits.find(g=>g.action==='start');
 assert.equal(l.team.isolated,true);
 assert.deepEqual([start.project,start.workers,start.crew],['back',[a.uid,b.uid],{[a.uid]:a.uid,[b.uid]:a.uid}]);
 assert.deepEqual([a.branch,b.branch],['skiff/'+a.uid,'skiff/'+a.uid]);
 assert.equal(l.page.places.folder(a),l.page.places.folder(b));
 const {turn,after}=l.follows()[0];
 assert.deepEqual([after,turn.session,turn.workspace.worktree],[[l.turns[0].run],b.uid,true]);
 assert.match(b.assignment,/앞선 작업의 변경/);assert.doesNotMatch(a.assignment,/앞선 작업의 변경/);
 l.finish(l.turns[0].run);await until(()=>l.page.liveRuns.has(b.uid));
 l.finish(turn.run);await over(l);
 assert.deepEqual([a.status,b.status,l.turns.length],['완료','완료',1],'the second one is sent by the host only')
});

test('a previous hold leaves the requested five workers isolated and one original prompt',async()=>{
 const goal='이전에 병합 보류한 작업을 워커 5명으로 나눠 줘. 새 하위 워커는 만들지 마. 통과하면 자동 병합해.';
 const plan=Array.from({length:5},()=>step(2,[]));
 const l=lab(plan,true,{roots:two,goal,plan,start:trees});
 await until(()=>l.turns.length===5);
 assert.equal(l.team.isolated,true);
 assert.equal(new Set(l.sessions.slice(1).map(w=>w.branch)).size,5);
 assert.deepEqual(l.main.messages.filter(m=>m.me).map(m=>[m.text,m.sources]),[[goal,undefined]]);
 assert.equal(l.main.messages.filter(m=>m.teamPlan).length,1);
 assert.ok(l.turns.every(t=>t.workspace.worktree));
 await through(l)
});
test('an explicit current hold takes priority over an isolated planner response',async()=>{
 const goal='이전에 병합 보류한 작업을 워커 2명으로 나눠 줘. 이번에도 병합은 보류해.';
 const l=lab([1,2],true,{roots:two,goal,plan:[step(2,[]),step(2,[])],start:trees});
 await until(()=>l.turns.length+l.follows().length===2);
 assert.equal(l.team.isolated,false);
 assert.ok(!l.gits.some(g=>g.action==='start'));
 await through(l)
});
test('independent workers keep a worktree of their own',async()=>{
 const l=lab([1,2],true,{roots:two,plan:[step(2,[]),step(2,[])],start:trees});
 await until(()=>l.turns.length===2);
 const [a,b]=l.sessions.slice(1),start=l.gits.find(g=>g.action==='start');
 assert.equal('crew' in start,false);
 assert.deepEqual([a.branch,b.branch],['skiff/'+a.uid,'skiff/'+b.uid]);
 assert.notEqual(l.page.places.folder(a),l.page.places.folder(b))
});

test('a fork takes turns in one worktree',async()=>{
 const l=lab([1,2,3],true,{roots:two,plan:[step(2,[]),step(2,[1]),step(2,[1])],start:trees});
 await until(()=>l.follows().length===2);
 const [a,b,c]=l.sessions.slice(1),of=t=>l.follows().find(f=>f.turn.session===t.uid);
 assert.deepEqual([b.branch,c.branch],['skiff/'+a.uid,'skiff/'+a.uid]);
 assert.deepEqual(of(b).after,[l.turns[0].run]);
 assert.deepEqual(of(c).after,[l.turns[0].run,of(b).turn.run])
});

test('without worktrees the later steps go on in the folder of the first',async()=>{
 const l=lab([1,2],false,{roots:two,plan:[step(2,[],false),step(2,[1],false)]});
 await until(()=>l.follows().length===1);
 const [a,b]=l.sessions.slice(1),work=t=>[t.workspace.project,t.workspace.shareWith,t.workspace.lead];
 assert.equal(l.team.isolated,false);assert.equal(l.gits.length,0);
 assert.deepEqual(work(l.turns[0]),['back',undefined,undefined]);
 assert.deepEqual(work(l.follows()[0].turn),['back',a.uid,true]);
 assert.equal(l.page.places.folder(a),l.page.places.folder(b));
 assert.match(b.assignment,/앞선 작업의 변경/)
});

// The host gives each of them a folder. One of them waits there if it cannot.
test('without worktrees an independent worker in another repository is shown as it runs',async()=>{
 const l=lab([1,2,3],false,{roots:two,plan:[step(2,[],false),step(2,[1],false),step(2,[],false)]});
 await until(()=>l.follows().length===2);
 const [a,b,c]=l.sessions.slice(1),of=t=>l.follows().find(f=>f.turn.session===t.uid);
 assert.deepEqual([l.turns.map(t=>t.session),of(b).after,of(c).after,of(c).turn.workspace.shareWith],[[a.uid],[l.turns[0].run],[],undefined]);
 await until(()=>l.page.liveRuns.has(c.uid));l.open(of(c).turn.run);
 assert.deepEqual([a.status,b.workerWaiting,c.status],['실행 중',true,'실행 중']);
 for(const run of [l.turns[0].run,of(b).turn.run]){l.finish(run);await until(()=>l.page.liveRuns.size<=2)}
 l.finish(of(c).turn.run);await l.over;
 assert.deepEqual([a.status,b.status,c.status,l.turns.length,l.follows().length,l.toasts],['완료','완료','완료',1,2,[]])
});

const three=[...two,{id:'api',name:'api',level:4}];
// A team beside `others` that run, and the slots they leave free in the host.
function beside(others,rows,settle,isolated=false){
 const l=lab(rows,isolated,{roots:three,start:trees,plan:rows.map(([repo,after=[]])=>step(repo,after,isolated))});
 for(let i=0;i<others;i++)l.page.liveRuns.set('other'+i,{id:'o'+i,root:null});
 return Object.assign(l,{slots:6-others,settle,sent:()=>l.sessions.slice(1).map(s=>l.turns.some(t=>t.session===s.uid)?'turn':l.follows().some(f=>f.turn.session===s.uid)?'follow':'')})
}
// Lets everything end that can, one after the other.
async function through(l){
 let over=false;l.over.finally(()=>over=true);l.finale=()=>({state:'held',result:{reason:'끝'}});
 while(!over){
  for(const [run,r] of l.runs)if(r.state==='open'||['waiting','coming'].includes(r.state)&&r.after.every(a=>l.runs.get(a)?.state==='over'))l.finish(run);
  await wait(3)
 }
}
test('a worker that only waits for a slot or the folder comes after the first turns',async()=>{
 // Two in one repository, in either of them, and one beside them whose folder takes a while.
 for(const repo of [2,1]){
  let ready;const slow=new Promise(r=>ready=r);
  const l=beside(4,[[repo],[repo],[3]],a=>a.session===l.w(2).uid?slow:0);
  await until(()=>l.turns.length===2);await wait(30);
  assert.deepEqual([l.sent(),l.page.workerState(l.w(1))],[['turn','','turn'],'순서 대기']);
  ready();await until(()=>l.follows().length===1);
  const next=l.follows()[0];
  await until(()=>l.page.workerState(l.w(1))==='순서 대기');
  assert.deepEqual([next.state,next.after,l.w(2).status],['waiting',[],'실행 중']);
  for(const t of l.turns)l.finish(t.run);
  await until(()=>l.page.liveRuns.has(l.w(1).uid));l.finish(next.turn.run);await l.over;
  assert.deepEqual([l.sessions.slice(1).map(s=>s.status),l.team.phase,l.toasts],[['완료','완료','완료'],'done',[]])
 }
});
test('a first turn that is refused holds nobody up, and a stop ends what waits for it',async()=>{
 const l=beside(4,[[2],[2],[3]],a=>{if(a.session===l.w(0).uid)throw 'x'});
 await until(()=>l.follows().length===1);
 l.finish(l.turns[1].run);await until(()=>l.page.liveRuns.has(l.w(1).uid));
 l.finish(l.follows()[0].turn.run);await l.over;
 assert.deepEqual(l.sessions.slice(1).map(s=>s.status),['실패','완료','완료']);
 for(const all of [false,true]){
  let ready;const slow=new Promise(r=>ready=r),s=beside(4,[[2],[2],[3]],()=>slow);
  await until(()=>s.turns.length===2);
  const stop=all?s.act('cancel'):s.act('stop','2');await wait(10);
  ready();await stop;
  if(!all)for(const t of s.turns){await until(()=>s.runs.has(t.run));s.finish(t.run)}
  await s.over;
  assert.deepEqual([s.sessions.slice(1).map(s=>s.status),s.follows().length,s.toasts],[all?['중단','중단','중단']:['완료','중단','완료'],0,[]])
 }
});
test('a team needs a slot for each worker that starts at once',async()=>{
 for(const [others,rows,sent,isolated] of [
  [5,[[2],[2],[2]],['turn','follow','follow']],[5,[[1],[2,[1]],[3,[1]]],['turn','follow','follow']],[4,[[2],[2],[3]],['turn','follow','turn']],
  [5,[[2],[3]]],[5,[[1],[1],[2]]],[6,[[2]]],
  // With worktrees independent ones start side by side.
  [5,[[2],[2,[1]]],['turn','follow'],true],[4,[[2],[2]],['turn','turn'],true],[5,[[2],[2]],null,true]
 ]){
  const l=beside(others,rows,null,isolated);
  if(sent){
   await until(()=>l.turns.length+l.follows().length===rows.length);
   assert.deepEqual([l.sent(),l.team.error],[sent,undefined]);
   await through(l);assert.ok(l.sessions.slice(1,rows.length+1).every(s=>s.status==='완료'))
  }else{await l.over;assert.deepEqual([l.team.error,l.turns.length],['Error: 실행 슬롯이 부족합니다.',0])}
 }
});

test('one line of steps in the repository of the main goes on in its folder',async()=>{
 const l=lab([1,2],false,{roots:two,plan:[step(1,[]),step(1,[1])]});
 await until(()=>l.follows().length===1);
 assert.equal(l.team.isolated,false);assert.equal(l.gits.length,0);
 for(const {workspace:w} of [l.turns[0],l.follows()[0].turn])assert.deepEqual([w.shareWith,w.lead],['main',undefined])
});

test('a daemon that cannot share a worktree starts nobody and keeps nothing',async()=>{
 const l=lab([1,2],true,{roots:two,plan:[step(2,[]),step(2,[1])]});
 await l.over;
 assert.equal(l.team.error,'Error: 실행 중인 데몬을 업데이트한 뒤 다시 시도하세요.');
 assert.deepEqual([l.turns.length,l.follows().length],[0,0]);
 assert.deepEqual(l.gits.map(g=>g.action),['start','discardUnstarted'])
});

test('a second step is handed to the host even when the first one is over at once',async()=>{
 const l=lab([1,2],true,{roots:two,plan:[step(2,[]),step(2,[1])],start:trees});
 await until(()=>l.turns.length===1);l.finish(l.turns[0].run);
 await until(()=>l.follows().length===1);
 const next=l.follows()[0];
 assert.deepEqual(next.after,[l.turns[0].run]);
 l.finish(next.turn.run);await over(l);
 assert.deepEqual([l.turns.length,l.w(1).status],[1,'완료'])
});
