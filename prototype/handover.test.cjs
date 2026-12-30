'use strict';
// Another agent goes on with a request (docs/39 F9). The host decides it, with
// or without this window. Here is what the window makes of it: whose the
// conversation is now, and who said what so far.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const scope=require('./test-scope.cjs'),{quiet}=scope;
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8');
const plain=v=>JSON.parse(JSON.stringify(v));
const settle=async until=>{for(let i=0;i<300&&!until();i++)await new Promise(r=>setTimeout(r,2));assert.ok(until())};

// What the page has besides and these do not ask about.
const silent=`afterLiveTurn btn each endApprovals group imagePayload nameOnFirstSend pendingQuestion projectFor queueGoesOn queueWait refreshFileTree render
 retryReadyQueues setMode settleSteers tag`;
// The shipped scripts in one scope, as on the page.
function lab(sessions,more){
 const saved=[],host={runs:{},multi:null,sent:[],turns:[],leads:[],...more},noop=()=>undefined;
 const command=async(kind,a)=>{
  host.sent.push([kind,a]);
  if(kind==='multi')return host.multiple?host.multiple(a):host.multi;
  if(kind==='resume')return {events:host.runs[a.run]?[{}]:[]};
  if(kind==='queue')return host.worker(a);
  if(kind==='git')return host.git?.(a.request)||{value:{}};
  if(kind==='finale')return host.finale?.(a)||{state:'merged',result:{result:'병합됨',cleanup:{removed:[],retained:[]}}};
  if(kind==='cancel')return host.cancel(a.run);
  return {}
 };
 // One of the window's own: `answer` says how it ends.
 const turn=async(args,on)=>{
  host.turns.push(args);host.leads.push(['turn',args.session]);
  const {limit,text='끝',thread=args.provider+'-thread'}=await host.answer(args);
  if(limit){on({limit:{resetsAt:null}});throw '사용 한도'}
  on({thread});
  return {text,changes:[]}
 };
 const resume=async(uid,run,on)=>{
  const {thread,wait,text='끝',limit}=host.runs[run]||{};
  if(thread)on({thread});
  if(limit){on({limit:{resetsAt:null}});throw '사용 한도'}
  await wait;
  return {text,changes:[]}
 };
 const given={state:{sessions,current:0},cur:()=>sessions[0],desktop:{enabled:true},dialog:{open:false},ui:{},localRoots:[{id:'r',level:4}],
  places:quiet({folder:s=>s?.worktree?s.uid:'folder'}),chatMemory:{count:s=>s.messages.length},validTurnRefs:()=>true,toast:t=>host.toast=t,localHost:()=>({command,resume,turn}),hostStore:quiet({flush:async()=>{}}),
  hostQueue:quiet({on:()=>true,read:async s=>{host.read=s.run.phase},plans:()=>[],reserves:()=>true,lead:s=>{
   host.leads.push(['lead',s.uid]);let open=true;
   return {busy:async()=>{host.leads.push(['busy',s.uid]);return host.busy?.()},over(ok){if(open)host.leads.push(['over',ok]);open=false}}
  }}),gitView:quiet({}),chatMarks:quiet({}),chatFind:quiet({}),peerSearch:quiet({}),
  createPeerQueue:()=>quiet({}),createPeerTeam:()=>quiet({}),browserDrafts:quiet({}),conversations:quiet({}),centre:quiet({}),asks:quiet({}),
  sessionModes:new Map(),planSessions:new Set(),testDecisions:new Map(),approvalIds:new Set(),pickedFiles:new Map(),reviewIds:new Set(),readyQueues:new Set(),
  tag:i=>'W'+i,localRoot:()=>({id:'r',level:4}),agentOn:()=>true,modeOf:()=>4,defaultMode:()=>4,now:()=>'10:00',esc:v=>String(v),confirmRegistration:f=>f(),
  save:async()=>{saved.push(plain(sessions))},
  window:{setInterval:noop,addEventListener:noop},document:{querySelector:()=>null,querySelectorAll:()=>[],getElementById:()=>null,addEventListener:noop},$:()=>null,$$:()=>[],localSessionRequests:()=>[],children:i=>sessions.flatMap((s,j)=>s.parent===i?[j]:[]),setInterval:noop,
  // Not the usage read that follows a turn.
  setTimeout:(f,ms)=>ms===750?0:setTimeout(f,Math.min(ms,3)),localStorage:{getItem:()=>null,setItem:noop}};
 const remote=read('remote.js'),end=remote.lastIndexOf(' return {keeps,');
 assert.ok(end>0);
 const page=scope.page([read('scheduler.js'),read('runs.js'),read('session-sync.js'),read('codex.js'),read('recovery.js').split('\nfunction recoverText')[0],read('team.js'),remote.slice(0,end)+' return {incoming,adopt,keeps,'+remote.slice(end+' return {keeps,'.length)].join('\n')+
  '\nreturn {remoteUI,liveRuns,running,teamBusy,teamAction,teamScope,runTeam,askMain,threadOf,modelOf,agentLabel,watchMulti,resumeTeam,canResumeTeam,workerState,teamBar,agents:list=>agentProviders=list}',given,silent);
 page.agents([{id:'codex',name:'Codex',model:'gpt',ready:true},{id:'claude',name:'Claude Code',model:'opus',ready:false}]);
 return {...page,host,saved,given}
}
const chat=more=>({uid:'s',parent:null,provider:'claude',agentModel:'opus',localId:'r',model:1,messages:[{me:true,runId:'a',text:'배포'},{runId:'a',model:1,text:'여기까지',error:true}],
 queue:[],run:{id:'a',source:'claude',providerSessionId:'claude-thread',phase:'failed',seq:1},context:{used:1},...more});

test('a handover moves the conversation, and a request that waited for the old agent does not move it back',async()=>{
 const s=chat(),x=lab([s]);let go;
 x.host.runs.b={thread:'codex-thread',wait:new Promise(r=>go=r)};
 const handed=x.remoteUI.incoming({session:'s',run:'b',body:{prompt:'배포',provider:'codex',request:{refs:[]},attempt:{n:2,first:'a',kind:'handoff',agent:{provider:'codex',model:'gpt-x'}}}});
 await settle(()=>s.run.id==='b');
 assert.deepEqual([s.provider,s.agentModel,s.run.source,s.run.requestModel,s.context],['codex','gpt-x','codex','gpt-x',undefined]);
 assert.ok(x.saved.some(l=>l[0].provider==='codex'),'kept before it ends');
 // The thread of the old agent is not its own.
 assert.equal(x.saved.find(l=>l[0].provider==='codex')[0].run.providerSessionId,null);
 go();await handed;
 assert.deepEqual([s.run.phase,x.threadOf(s)],['completed','codex-thread']);
 assert.deepEqual(s.messages.filter(m=>!m.me).map(m=>x.agentLabel(s,m)),['Claude Code','Codex']);
 // Written before, for the agent of that time. It runs with it, and alone.
 x.host.runs.c={thread:'claude-new'};
 await x.remoteUI.incoming({session:'s',run:'c',body:{prompt:'다음',provider:'claude',request:{refs:[]}}});
 assert.deepEqual([s.provider,s.agentModel,s.run.source,s.run.requestModel],['codex','gpt-x','claude','opus']);
 assert.equal(x.threadOf(s),null,'its thread is not sent along with the next message');
 assert.equal(x.agentLabel(s,s.messages.at(-1)),'Claude Code');
 // The same run again, as on a replay.
 await x.remoteUI.incoming({session:'s',run:'b',body:{prompt:'배포',provider:'codex',attempt:{n:2,first:'a',kind:'handoff'}}});
 assert.equal(s.messages.length,6)
});

test('whether the host goes on is asked before a limit counts as a failure',async()=>{
 const s=chat(),x=lab([s]);
 x.host.runs.b={limit:true};
 await x.remoteUI.incoming({session:'s',run:'b',body:{prompt:'배포',provider:'claude',attempt:{n:2,first:'a',kind:'limit'}}});
 assert.deepEqual([x.host.read,s.run.phase],['running','failed'])
});

test('a repeat by the same agent and a host that names none change nothing',async()=>{
 const s=chat(),x=lab([s]);
 await x.remoteUI.incoming({session:'s',run:'b',body:{prompt:'배포',provider:'claude',attempt:{n:2,first:'a',kind:'limit'}}});
 assert.deepEqual([s.provider,s.agentModel,s.handed,s.run.providerSessionId],['claude','opus',undefined,'claude-thread']);
 await x.remoteUI.incoming({session:'s',run:'c',body:{prompt:'다음'}});
 assert.deepEqual([s.provider,s.run.source,s.run.providerSessionId],['claude','claude','claude-thread'])
});

test('a handover without a window is taken over when it opens, not written back',async()=>{
 const room={id:'s',root:'r',session:true,provider:'codex',model:'gpt-x',composer:{rev:3,mode:4,model:'gpt-x'}};
 const s=chat(),x=lab([s]);
 // Any other difference is this window's choice.
 await x.remoteUI.adopt({rooms:[{...room,pendingComposer:true}]});
 assert.equal(s.provider,'claude');
 await x.remoteUI.adopt({rooms:[{...room,pendingComposer:true,pendingProvider:true}]});
 assert.deepEqual([s.provider,x.modelOf(s),x.threadOf(s)],['codex','gpt-x',null]);
 assert.equal(x.saved.at(-1)[0].provider,'codex');
 assert.equal(x.agentLabel(s,s.messages[1]),'Claude Code');
 // Without the settings of the owner to take over as well.
 const other=chat(),y=lab([other]);
 await y.remoteUI.adopt({rooms:[{...room,composer:null,pendingProvider:true}]});
 assert.deepEqual([other.provider,other.agentModel],['codex','gpt-x']);
 // Its folder is another one by now.
 const moved=chat({localId:'else'}),z=lab([moved]);
 await z.remoteUI.adopt({rooms:[{...room,pendingProvider:true}]});
 assert.equal(moved.provider,'claude')
});

test('a worker the host handed over is shown and resumed under its new agent',async t=>{
 const main=chat({uid:'m',provider:'codex',agentModel:'gpt',messages:[],run:null}),worker=(uid,more)=>({...chat({uid,parent:0,parentUid:'m',worktree:true,assignment:'일 '+uid,messages:[],status:'대기'}),run:null,...more});
 const [a,b]=[worker('w1',{provider:'codex',agentModel:'gpt'}),worker('w2',{provider:'codex',agentModel:'gpt'})];
 main.team={phase:'working',isolated:true,members:['w1','w2'],tasks:['1','2'],slots:['codex','codex'],models:['gpt','gpt'],repoIds:['r','r'],batches:[{id:'b1',repo:'web'}],
  multi:{id:'t',jobs:[{uid:'w1',run:'r1'},{uid:'w2',run:'r2'}],projects:{b1:'r'}}};
 const x=lab([main,a,b]),done={};
 // The first attempt was stopped by the limit while this window looked on.
 a.run={id:'r1',source:'codex',providerSessionId:'codex-thread',phase:'failed',seq:1};a.status='실패';
 x.host.runs.r1b={thread:'claude-thread'};
 x.host.multi={state:'multi',result:{phase:'working',started:['r1'],attempts:{r1:'r1b'},agents:{r1:{provider:'claude',model:'opus'}}}};
 // Also when something below fails: it looks on until the team has ended.
 t.after(()=>{x.host.multi={state:'held',result:{}}});
 const watching=x.watchMulti(main);
 await settle(()=>a.run.id==='r1b'&&a.run.phase==='completed');
 assert.deepEqual([a.provider,a.agentModel,a.run.source,x.threadOf(a)],['claude','opus','claude','claude-thread']);
 assert.deepEqual([main.team.slots,main.team.models],[['claude','codex'],['opus','gpt']]);
 assert.equal(b.provider,'codex');
 x.host.multi={state:'held',result:{phase:'working',started:['r1'],attempts:{r1:'r1b'},agents:{r1:{provider:'claude',model:'opus'}},reason:'통합 보류'}};
 await watching;
 assert.equal(main.team.phase,'interrupted');
 // Accepted as the worker of this team: what is missing is its connection.
 a.status='중단';
 await assert.rejects(()=>x.resumeTeam(main),/공급자 연결을 확인/);
 main.team.slots[0]='codex';
 await assert.rejects(()=>x.resumeTeam(main),/달라 재개할 수 없습니다/)
});

// A team of the window itself. `w1` is through, `w2` stopped halfway and is
// resumed by the user, `w3` waits for it.
function windowTeam(answer,worker,more={}){
 const main=chat({uid:'m',provider:'codex',agentModel:'gpt',messages:[],run:null,draft:'',refs:[]});
 const member=(uid,given)=>({...chat({uid,parent:0,parentUid:'m',provider:'codex',agentModel:'gpt',worktree:true,assignment:'일 '+uid,messages:[{text:'전'}],status:'중단',needs:[]}),run:null,...given});
 const list=[member('w1',{status:'완료',run:{id:'r1',source:'codex',phase:'completed',hostTurn:true,seq:1},assignmentReport:{reply:'하나 끝'}}),member('w2'),member('w3',{needs:[1],...more})];
 main.team={goal:'목표',phase:'interrupted',isolated:true,members:['w1','w2','w3'],tasks:['1','2','3'],slots:['codex','codex','claude'],models:['gpt','gpt','opus'],edges:[[],[],[1]],batches:[{id:'b1',repo:'web'}]};
 Object.assign(list[2],{provider:'claude',agentModel:'opus'});
 const x=lab([main,...list],{answer,worker});
 x.agents([{id:'codex',name:'Codex',model:'gpt',ready:true},{id:'claude',name:'Claude Code',model:'opus',ready:true}]);
 return {x,main,list,asked:()=>x.host.turns.map(t=>t.session),facts:()=>x.host.sent.filter(c=>c[0]==='queue').map(c=>c[1])}
}
const reset=Date.now()+90*60_000;
const free=a=>a.answer?{reset:null,...(a.answer.endsWith('HANDOFF claude')&&{to:{provider:'claude',model:'opus',brief:'이어받기'}})}:{reset,ask:'물음'};
const limited=t=>t.session==='w2'&&t.provider==='codex';

test('a team of the window goes on with another of its agents where only a plan was used up',async()=>{
 const {x,main,list:[,b,c],asked,facts}=windowTeam(t=>limited(t)?{limit:true}:{text:t.prompt==='물음'?'그렇게 하죠\nHANDOFF claude':'끝'},free);
 await x.resumeTeam(main);
 assert.deepEqual(asked(),['w2','m','w2','w3','m']);
 const [first,ask,second]=x.host.turns;
 assert.deepEqual([first.provider,ask.workspace,ask.prior,second.provider,second.model,second.prompt,second.prior],['codex',null,null,'claude','opus','이어받기',null]);
 assert.deepEqual([main.team.phase,main.team.slots,main.team.models,b.provider,b.status,c.status,b.brief],['done',['codex','claude','claude'],['gpt','opus','opus'],'claude','완료','완료',undefined]);
 // The host is told what the main is asked about, and asked again after it.
 const [one,two]=facts();
 assert.deepEqual([facts().length,one.run,one.after,one.agents.map(a=>a.provider),two.answer],[2,first.run,['일 w3'],['codex','codex','claude','codex'],'그렇게 하죠\nHANDOFF claude']);
 assert.ok(one.finished[0].endsWith('하나 끝'));
 assert.deepEqual(main.messages.find(m=>m.workerReport?.limit).workerReport.limit,{provider:'codex',reset:new Date(reset).toISOString()})
});

test('a used up plan is left to the user where nobody is to take over',async()=>{
 for(const [name,answer,worker,questions] of [
  ['wait','WAIT',free,1],['hold','HOLD',free,1],['nobody free or unclear','',()=>({reset}),0],
  ['an older host','',()=>{throw '요청 정보를 확인하세요.'},0],
  ['the main is used up as well',null,free,1],
 ]){
  const {x,main,list:[,b],asked}=windowTeam(t=>limited(t)||answer===null?{limit:true}:{text:answer},worker);
  await x.resumeTeam(main);
  assert.deepEqual(asked(),['w2',...Array(questions).fill('m')],name);
  assert.deepEqual([b.provider,main.team.phase,x.canResumeTeam(main),main.team.limit?.reset],['codex','interrupted',true,name==='an older host'?undefined:reset],name);
  if(main.team.limit)assert.match(x.teamBar(main),/Codex · .+ 이후 가능/)
 }
});

test('nobody is asked while something else is wrong, and a worker changes hands once',async()=>{
 // Its own failure, not one that follows from the limit.
 const wrong=windowTeam(t=>limited(t)?{limit:true}:Promise.reject('오류'),free,{needs:[]});
 await wrong.x.resumeTeam(wrong.main);
 assert.deepEqual([wrong.facts().length,wrong.asked().includes('m')],[0,false]);
 // The next one is used up too.
 const twice=windowTeam(t=>t.session==='w2'?{limit:true}:{text:'HANDOFF claude'},free);
 await twice.x.resumeTeam(twice.main);
 assert.deepEqual(twice.asked(),['w2','m','w2']);
 assert.deepEqual([twice.main.team.phase,twice.main.team.limit.provider],['interrupted','claude'])
});

test('a main that has to ask or only plans by then hands nothing over',async()=>{
 for(const [name,lower] of [['edits allowed',x=>x.given.modeOf=()=>3],['plan',x=>x.given.planSessions.add('m')]]){
  // Changed by the user while the worker runs.
  const {x,main,list:[,b],asked,facts}=windowTeam(t=>{if(!limited(t))return {text:'HANDOFF claude'};lower(x);return {limit:true}},free);
  await x.resumeTeam(main);
  assert.deepEqual([asked(),facts().length,b.provider,main.team.slots,main.team.phase,x.canResumeTeam(main)],[['w2'],0,'codex',['codex','codex','claude'],'interrupted',true],name)
 }
});

test('the user who resumes while the main decides goes first, and once',async()=>{
 let stop,free2=false;
 const at=windowTeam(t=>t.prompt==='물음'?new Promise((_,no)=>{stop=()=>no('stopped')}):limited(t)&&!free2?{limit:true}:{},free),{x,main}=at;
 x.host.cancel=run=>{assert.equal(run,x.host.turns[1].run);stop();return {}};
 const team=x.resumeTeam(main);
 await settle(()=>x.host.turns.length===2);
 free2=true;
 await Promise.all([x.resumeTeam(main),x.resumeTeam(main),team]);
 assert.deepEqual(at.asked(),['w2','m','w2','w3','m']);
 assert.deepEqual([x.host.turns[2].provider,main.team.phase,main.team.slots[1]],['codex','done','codex']);
 // The same while the host is still looking up the plans.
 let look;
 const early=windowTeam(t=>limited(t)&&early.x.host.turns.length===1?{limit:true}:{},()=>new Promise(r=>look=()=>r({reset,ask:'물음'})));
 const run=early.x.resumeTeam(early.main);
 await settle(()=>look);
 const again=early.x.resumeTeam(early.main);look();
 await Promise.all([run,again]);
 assert.deepEqual(early.asked(),['w2','w2','w3','m'])
});

test('the main waits from the click until its resumed team is over',async()=>{
 const good=windowTeam(()=>({}),free),{x,main}=good;
 await Promise.all([x.resumeTeam(main),x.resumeTeam(main)]);
 const calls=x.host.leads;
 assert.deepEqual([calls[0],calls.find(c=>c[0]==='busy')],[['lead','m'],['busy','m']]);
 assert.ok(calls.findIndex(c=>c[0]==='busy')<calls.findIndex(c=>c[0]==='turn'));
 // The second click started nothing and called nothing off.
 assert.deepEqual(calls.filter(c=>c[0]!=='busy').slice(1),[['lead','m'],['over',undefined],['turn','w2'],['turn','w3'],['turn','m'],['over',true]]);
 // Stopped by its plan: the user goes first again, before the main is asked.
 const bad=windowTeam(t=>limited(t)?{limit:true}:{text:'HOLD'},free);
 await bad.x.resumeTeam(bad.main);
 assert.deepEqual(bad.x.host.leads.slice(2),[['turn','w2'],['over',false],['turn','m']]);
 // What it says when it goes on has a time, for what stands between two teams.
 assert.ok(bad.main.messages.some(m=>m.text.startsWith('완료된 작업은 유지')&&Date.now()-m.at<60000));
 // The user stopped it: what waits does not start behind their back.
 const cut=windowTeam(()=>{cut.main.team.cancelled=true;return {}},free);
 await cut.x.resumeTeam(cut.main);
 assert.deepEqual([cut.main.team.phase,cut.x.host.leads.slice(2)],['interrupted',[['turn','w2'],['over',false]]]);
 // Another turn of the main was first, and one that is over here is not.
 for(const [run,turns] of [['other',0],['r0',3]]){
  const at=windowTeam(()=>({}),free);
  at.main.run={id:'r0',source:'codex',phase:'completed',seq:1};at.x.host.busy=()=>run;
  const end=at.x.resumeTeam(at.main);
  if(turns)await end;else await assert.rejects(()=>end,/다른 실행이 끝난 뒤/);
  assert.deepEqual([at.asked().length,at.main.team.phase,at.x.host.leads.at(-1)],[turns,turns?'done':'interrupted',['over',turns?true:undefined]])
 }
 // Nothing of it began, so nothing failed.
 const off=windowTeam(()=>({}),free);off.x.agents([]);
 await assert.rejects(()=>off.x.resumeTeam(off.main),/공급자 연결/);
 assert.deepEqual(off.x.host.leads.at(-1),['over',undefined])
});

test('a worker that waits for its plan in the host says so, and the button names the reset',async t=>{
 const main=chat({uid:'m',provider:'codex',agentModel:'gpt',messages:[],run:null}),a={...chat({uid:'w1',parent:0,parentUid:'m',provider:'codex',worktree:true,assignment:'일',messages:[],status:'실패'}),run:{id:'r1',source:'codex',phase:'failed',seq:1}};
 main.team={phase:'working',isolated:true,members:['w1'],tasks:['1'],slots:['codex'],batches:[{id:'b1',repo:'web'}],multi:{id:'t',jobs:[{uid:'w1',run:'r1'}],projects:{b1:'r'}}};
 const x=lab([main,a]),limit={r1:{provider:'codex',run:'r1',decision:'wait',reset}};
 x.host.multi={state:'multi',result:{phase:'working',started:['r1'],waiting:true,limit}};
 t.after(()=>{x.host.multi={state:'held',result:{}}});
 const watching=x.watchMulti(main);
 await settle(()=>a.waitsUntil===reset);
 assert.match(x.workerState(a),/이후 재개 예정$/);
 x.host.multi={state:'held',result:{phase:'working',started:['r1'],block:'limit',reason:'보류',limit}};
 await watching;
 assert.deepEqual([a.waitsUntil,x.workerState(a),main.team.limit.reset,main.team.phase],[undefined,'실패',reset,'interrupted']);
 assert.match(x.teamBar(main),/Codex · .+ 이후 가능/)
});

// The button of a conversation, as app.js has it.
const button=read('app.js').split('\n').find(l=>l.includes("command('cancel',")&&l.includes('s.provider')).trim();
const pressStop=(x,s)=>Function('s','localHost','toast','liveRuns',button)(s,x.given.localHost,x.given.toast,x.liveRuns);

test('the stop button of a main ends what it is asked about its team',async()=>{
 for(const run of [null,{id:'old',source:'codex',phase:'completed',seq:1}]){
  let stop,shown;
  const at=windowTeam(t=>t.prompt==='물음'?new Promise((_,no)=>stop=()=>no('stopped')):limited(t)?{limit:true}:{},free),{x,main}=at,stopped=[];
  main.run=run;x.given.render=()=>shown=x.running(main);
  x.host.cancel=id=>{stopped.push(id);if(id!==x.host.turns[1].run)throw '실행이 종료됐습니다.';stop();return {}};
  const team=x.resumeTeam(main);
  await settle(()=>x.host.turns.length===2);
  assert.equal(shown,true,'the button is there');
  await pressStop(x,main);await team;
  assert.deepEqual([stopped,x.host.toast,at.asked(),main.team.phase,shown],[[x.host.turns[1].run],undefined,['w2','m'],'interrupted',false])
 }
});

test('progress is task-first, and identities only go with an assignment question',async()=>{
 const {x,main}=windowTeam(()=>({text:'확인 중이에요.'}),()=>({ask:null}));
 main.team.phase='working';
 for(const q of ['지금 어디까지 됐어?','누가 맡았어?'])await x.askMain(main,q);
 await x.askMain(main,'누가 맡았어?',{sharedAsk:true});
 const [progress,people,shared]=x.host.turns;
 const data=t=>JSON.parse(t.prompt.split('\n')[1]);
 assert.equal(data(progress).tasks.length,3);
 assert.ok(data(progress).tasks.every(t=>!('provider' in t)&&!('assignee' in t)));
 assert.ok(data(people).tasks.every(t=>t.assignee&&t.provider));
 assert.deepEqual(Object.keys(data(shared)),['phase','scope']);
 assert.ok(x.host.turns.every(t=>t.side&&t.prior===null&&t.workspace===null))
});

test('the stop button of a main ends its answer beside the team',async()=>{
 let stop,fail;
 const {x,main}=windowTeam(t=>new Promise((_,no)=>{if(t.session==='m')stop=()=>no('stopped');else fail=()=>no('실패')}),()=>({ask:null})),stopped=[];
 x.host.cancel=id=>{stopped.push(id);stop();return {}};
 const team=x.resumeTeam(main);
 await settle(()=>fail);
 main.draft='어디까지?';const asked=x.askMain(main);
 await settle(()=>stop);
 await pressStop(x,main);await asked;
 assert.deepEqual([stopped,x.host.toast],[[x.host.turns.find(t=>t.session==='m').run],undefined]);
 fail();await team
});

// The end of a team as host.rs goes through it: `state` is moved by the test.
function finaleHost(t,x,{old=false}={}){
 const h={state:'integrating',result:null,asked:[],plans:new Map()};
 x.host.finale=a=>{
  h.asked.push(a);
  if(a.check&&!h.plans.has(a.id)){if(h.plans.size)Object.assign(h,{state:'integrating',result:null});h.plans.set(a.id,a)}
  if(a.stop&&!old){if(h.state==='waiting')h.hold();else if(['integrating','checking','merging'].includes(h.state))h.state='stopping'}
  return {state:h.state,result:h.result}
 };
 h.hold=()=>{h.state='held';h.result={reason:'작업 중단'}};
 h.merge=()=>{h.state='merged';h.result={result:'main abc',cleanup:{removed:[],retained:[]}}};
 h.stops=()=>h.asked.filter(a=>a.stop);
 x.host.cancel=()=>{throw '실행이 종료됐습니다.'};
 // Also when something below fails: it looks on until the end is over.
 t.after(h.hold);
 return h
}

test('instruction review keeps the same finale and queue lead until the merge',async t=>{
 const {x,main}=windowTeam(()=>({}),free),h=finaleHost(t,x);
 x.given.newSession=fresh;
 x.given.btn=(_,label)=>label;x.given.group=(_,title)=>title;
 const pending=x.resumeTeam(main);
 await settle(()=>h.plans.size&&main.team.phase==='integrating');
 h.state='held';h.result={apply:'b1',block:'instructions',reason:'추가 지시 확인'};
 await settle(()=>main.team.phase==='review');
 assert.ok(x.teamBusy(main)&&!x.canResumeTeam(main));
 assert.match(x.teamBar(main),/순서 선택/);
 assert.equal(x.host.leads.some(([action])=>action==='over'),false);
 assert.equal(x.host.turns.some(turn=>turn.session==='m'),false);
 h.merge();await pending;
 assert.equal(main.team.phase,'done');
 assert.equal(main.team.error,undefined);
 assert.equal(h.plans.size,1);
 assert.equal(main.messages.filter(m=>m.teamSummary).length,1);
 assert.deepEqual(x.host.leads.filter(([action])=>action==='over'),[['over',true]])
});

test('a stop of the whole team reaches its end in the host at once, and the team can go on',async t=>{
 for(const state of ['integrating','checking']){
  const {x,main}=windowTeam(()=>({}),free),h=finaleHost(t,x);
  x.given.newSession=fresh;
  const team=x.resumeTeam(main);
  await settle(()=>main.team.phase==='integrating');
  h.state=state;
  await settle(()=>main.team.phase===state);
  // The window may be gone right after the press.
  const pressed=x.teamAction('cancel');
  const [plan]=h.plans.values();
  assert.deepEqual(h.stops(),[{...plan,stop:true}],'with all it needs to overtake the registration');
  await pressed;
  assert.deepEqual([h.state,main.team.phase],['stopping',state],'it is not over before the host says so');
  h.hold();await team;
  assert.deepEqual([main.team.phase,x.canResumeTeam(main),x.host.toast,main.messages.some(m=>m.mergeResult)],['interrupted',true,undefined,false]);
  assert.equal(x.host.turns.filter(t=>t.session==='m').length,0,'nothing is summed up');
  // Another window can still see how it stops. The old end is not taken up.
  h.state='stopping';
  const again=x.resumeTeam(main);
  await new Promise(r=>setTimeout(r,20));
  assert.equal(h.plans.size,1);
  h.hold();
  await settle(()=>h.plans.size===2);
  h.merge();await again;
  assert.deepEqual([main.team.phase,h.stops().every(a=>a.id===plan.id)],['done',true])
 }
});

test('a merge that was under way when the team was stopped is reported as one',async t=>{
 for(const when of ['the end','the last worker']){
  let last;
  const {x,main}=windowTeam(a=>when==='the end'||a.session!=='w3'?{}:new Promise(r=>last=()=>r({})),free),h=finaleHost(t,x);
  x.given.btn=(_,label)=>label;x.given.group=(_,title)=>title;
  // It registers the end while the last worker runs.
  x.given.setInterval=(f,ms)=>ms===400?setInterval(f,2):0;
  const team=x.resumeTeam(main);
  if(when==='the end')await settle(()=>main.team.phase==='integrating');
  else{await settle(()=>last&&h.plans.size);x.host.cancel=()=>({})}
  h.state='merging';
  await x.teamAction('cancel');
  assert.equal(h.stops()[0].id,main.team.batches[0].finale);
  last?.();
  await new Promise(r=>setTimeout(r,20));
  h.merge();await team;
  assert.deepEqual([main.team.batches[0].result,main.messages.filter(m=>m.mergeResult).length,x.canResumeTeam(main),x.teamBar(main),x.host.toast],['main abc',1,false,'',undefined],when)
 }
});

test('a host that knows no stop of the end lets the window go as before',async t=>{
 const {x,main}=windowTeam(()=>({}),free),h=finaleHost(t,x,{old:true});
 const team=x.resumeTeam(main);
 await settle(()=>main.team.phase==='integrating');
 await x.teamAction('cancel');await team;
 assert.deepEqual([h.state,main.team.phase,x.host.toast,main.team.error,x.canResumeTeam(main)],['integrating','interrupted',undefined,undefined,true])
});

const fresh=(name,model,parent)=>({name,model,parent,messages:[],queue:[],status:'대기'});
// A new team over two repositories up to its plan, and the host for it.
function twoRepos(t){
 const main=chat({uid:'m',provider:'codex',agentModel:'gpt',messages:[],run:null,draft:'목표',refs:[]});
 main.team={goal:'목표',phase:'starting',isolated:true,tasks:['1','2'],slots:['codex','codex'],models:['gpt','gpt'],repoIds:['r','q'],edges:[[],[]]};
 const x=lab([main],{cancel:()=>({})}),roots=[{id:'r',name:'web',level:4},{id:'q',name:'api',level:4}],h={order:[],state:null};let id=0;
 x.given.localRoots.splice(0,1,...roots);
 Object.assign(x.given,{projectFor:()=>({roots,ids:['r','q'],testCommand:'node t.js'}),routingRoots:()=>roots,projectBusy:()=>false,promptTitle:t=>t,turnText:s=>s.draft,sameRefs:()=>true,
  newSession:fresh,hostStore:{flush:()=>h.stored?Promise.resolve():new Promise(r=>h.stored=r)}});
 x.host.git=r=>({value:r.action==='start'?{id:'b'+ ++id,branch:'main'}:null});
 // As multi.rs: without the plan there is nothing to stop.
 x.host.multiple=async a=>{
  h.order.push(['plan','stop','cancel'].find(k=>a[k])||'look');
  if(a.plan){await h.way;h.state='multi'}
  if(!h.state)throw a.cancel?'실행 중인 팀의 워커가 아닙니다.':'멀티 레포 실행 기록 없음';
  if(a.stop)h.state='held';
  return {state:h.state,result:{phase:'working',started:[],...(h.state==='held'&&{reason:'작업 중단'})}}
 };
 t.after(()=>{h.state='held'});
 return {x,main,h,team:x.runTeam(main,main.team,x.teamScope(main))}
}

test('a stop before the host has the plan of a team holds',async t=>{
 // Not sent yet: it is not sent at all.
 const early=twoRepos(t);
 await settle(()=>early.h.stored);
 const pressed=early.x.teamAction('cancel');
 early.h.stored();await pressed;await settle(()=>early.main.team.phase==='interrupted');
 assert.deepEqual([early.h.order,early.x.host.toast,early.main.team.multi],[[],undefined,undefined]);
 // On its way: the stop goes right after it.
 const late=twoRepos(t);let go;late.h.way=new Promise(r=>go=r);
 await settle(()=>late.h.stored);late.h.stored();
 await settle(()=>late.h.order.length);
 const stop=late.x.teamAction('cancel');
 await new Promise(r=>setTimeout(r,10));
 assert.deepEqual(late.h.order,['plan']);
 go();await Promise.all([stop,late.team]);
 assert.deepEqual([late.h.order.slice(0,2),late.x.host.toast,late.main.team.phase,late.main.team.error],[['plan','stop'],undefined,'interrupted','작업 중단'])
});

test('a worker stopped before the host has the plan of its team is called off after it',async t=>{
 const {x,main,h,team}=twoRepos(t);
 await settle(()=>h.stored);
 const stop=x.teamAction('stop','1');
 h.stored();await stop;
 assert.deepEqual([h.order.filter(k=>k!=='look'),x.host.toast],[['plan','cancel'],undefined]);
 h.state='held';await team
});

// The window goes on with a team over two repositories whose workers are done.
function resumedTeam(){
 const roots=[{id:'r',name:'web',level:4},{id:'q',name:'api',level:4}];
 const main=chat({uid:'m',provider:'codex',agentModel:'gpt',messages:[],run:null,draft:'',refs:[]});
 const done=(uid,localId)=>chat({uid,provider:'codex',agentModel:'gpt',parent:0,parentUid:'m',localId,worktree:true,status:'완료',needs:[],messages:[],run:{id:'run-'+uid,hostTurn:true,phase:'done'},assignment:'일',assignmentReport:{status:'완료',request:'일'}});
 main.team={goal:'목표',phase:'interrupted',isolated:true,tasks:['1','2'],slots:['codex','codex'],models:['gpt','gpt'],repoIds:['r','q'],edges:[[],[]],members:['w1','w2'],batches:[{id:'b1',repo:'web'},{id:'b2',repo:'api'}]};
 const x=lab([main,done('w1','r'),done('w2','q')],{cancel:()=>({}),answer:a=>({text:a.session.startsWith('b')?'SKIFF_PASS':'요약'})}),h={git:[],asked:[],tips:{b1:'c1',b2:'c2'},steps:{}};
 x.given.localRoots.splice(0,1,...roots);
 Object.assign(x.given,{projectFor:()=>({roots,ids:['r','q'],testCommand:'node t.js'}),routingRoots:()=>roots,projectBusy:()=>false,newSession:fresh});
 x.host.git=r=>{
  h.git.push(r.action+' '+(r.id||''));h.asked.push(r);
  const step=h.steps[r.action]?.(r);
  if(step!==undefined)return step;
  return {value:{authorizeTest:null,resume:{},integrate:'a.txt | 1 +',scope:{commit:h.tips[r.id]},test:{status:'passed',code:0,ms:1},advance:'main abc',
   finish:{result:'main abc',cleanup:{removed:[],retained:[]}}}[r.action]??null}
 };
 h.checks=()=>x.host.turns.filter(t=>t.session.startsWith('b')).length;
 h.count=a=>h.git.filter(g=>g.startsWith(a+' ')).length;
 return {x,main,h}
}

function heldJournal(){
 const lab=resumedTeam(),{main}=lab;
 main.team.multi={id:'original',finished:true,command:'node t.js',testId:'b1',testRoot:'r',
  jobs:['w1','w2'].map(uid=>({uid,run:'run-'+uid})),projects:{b1:'r',b2:'q'}};
 return lab
}

test('a lost reply to manual resume rejoins exactly the host attempt and never starts a window merge',async()=>{
 const {x,main,h}=heldJournal();
 const calls=[];let token;
 x.host.multiple=a=>{
  calls.push(a);
  if(a.resume){token=a.resume.token;throw Error('ack lost')}
  return {state:'complete',result:{resumed:token,started:['run-w1','run-w2'],checks:[],
   applied:['b1','b2'],merged:{b1:{result:'a',cleanup:{removed:[],retained:[]}},b2:{result:'b',cleanup:{removed:[],retained:[]}}},
   test:{id:'final',code:0,status:'passed'},summary:'merged'}}
 };
 await x.resumeTeam(main);
 assert.equal(main.team.phase,'done',main.team.error);
 assert.equal(main.team.multi.resumeId,token);
 assert.ok(calls.length>=2&&calls.every(c=>c.id==='original'&&!c.plan));
 assert.ok(calls.slice(0,-1).every(c=>c.resume.token===token),'transport retries must have one identity');
 assert.deepEqual(calls.at(-1),{id:'original'});
 assert.deepEqual(calls[0].resume.jobs.map(j=>j.completed),['run-w1','run-w2']);
 assert.equal(x.host.turns.length,0);
 assert.equal(h.count('test')+h.count('advance')+h.count('integrate'),0);
 assert.equal(main.messages.filter(m=>m.teamSummary).length,1)
});

test('a stale command or a host without resume support cannot silently fall back to the window',async()=>{
 for(const changed of [true,false]){
  const {x,main,h}=heldJournal();
  if(changed)main.team.multi.command='node previous.js';
  x.host.multi={state:'held',result:{reason:'old'}};
  await x.resumeTeam(main);
  assert.equal(main.team.phase,'interrupted');
  assert.equal(main.team.multi.id,'original');
  assert.equal(main.team.multi.finished,true);
  assert.equal(h.count('authorizeTest'),changed?0:1);
  assert.equal(h.count('test')+h.count('advance')+h.count('integrate'),0);
  assert.equal(x.host.turns.length,0);
  assert.equal(main.messages.filter(m=>m.teamSummary).length,0)
 }
});

test('a team over several repositories can go on after its test or its merge was refused',async()=>{
 const {x,main,h}=resumedTeam();
 assert.ok(x.canResumeTeam(main));
 const attempt=async()=>{x.host.toast=undefined;await x.resumeTeam(main);return [main.team.phase,x.canResumeTeam(main),h.checks(),h.count('advance')]};
 // Nothing ran: the user has to allow the changed test.
 h.steps.test=()=>({value:{status:'script',code:null,reason:'검사 파일이 바뀌었습니다.'}});
 assert.deepEqual(await attempt(),['interrupted',true,2,0]);
 assert.match(main.team.error,/검사 파일이 바뀌었습니다/);
 // What the main checked is still the same commit.
 h.steps.test=()=>({value:{status:'failed',code:1,ms:1}});
 assert.deepEqual(await attempt(),['interrupted',true,2,0]);
 delete h.steps.test;
 h.steps.advance=()=>{throw '반영하려면 승인이 필요합니다.'};
 assert.deepEqual(await attempt(),['interrupted',true,2,1]);
 // Another commit in one of them is looked at.
 delete h.steps.advance;h.tips.b2='c3';
 assert.deepEqual(await attempt(),['done',false,3,3]);
 assert.equal(main.messages.filter(m=>m.mergeResult).length,2)
});

test('a team that a hook stops says why and goes on from there',async()=>{
 const {x,main,h}=resumedTeam();
 const attempt=async()=>{x.host.toast=undefined;await x.resumeTeam(main);return [main.team.phase,x.canResumeTeam(main),h.checks(),h.count('test')]};
 const reason='작업이 바꾼 훅의 실행을 확인하세요.';
 h.steps.integrate=r=>r.id==='b1'?{value:{block:'hooks',reason}}:undefined;
 assert.deepEqual(await attempt(),['interrupted',true,0,0]);
 assert.ok(main.team.error.includes(reason)&&!/확인하지 못했습니다/.test(main.team.error),main.team.error);
 // All of it, so that the host asks on the one row of the team.
 assert.deepEqual(h.asked.find(r=>r.action==='integrate').group.map(g=>g.batch),['b1','b2']);
 delete h.steps.integrate;
 assert.equal((await attempt())[0],'done');
 assert.ok(x.host.turns.every(t=>!['w1','w2'].includes(t.session)),'no worker runs again')
});

test('a team whose check in the window did not pass can go on too, whatever the order of its repositories',async()=>{
 const {x,main,h}=resumedTeam();
 // Planned by the host: the base repository first, not the one of the first worker.
 main.team.batches=[{id:'b2',repo:'api',project:'q'},{id:'b1',repo:'web',project:'r'}];
 const pass=x.host.answer;
 x.host.answer=()=>({text:'고쳐야 합니다.\nHOLD'});
 await x.resumeTeam(main);
 assert.deepEqual([main.team.phase,x.canResumeTeam(main),h.count('test')],['interrupted',true,0]);
 assert.match(main.team.error,/통합 검증 미통과/);
 x.host.answer=pass;
 await x.resumeTeam(main);
 assert.equal(main.team.phase,'done');
 assert.deepEqual(h.asked.filter(r=>r.action==='resume').map(r=>[r.id,r.project]).slice(0,2),[['b1','r'],['b2','q']])
});

test('a team of one repository whose conflict the window resolved can go on after a refusal',async()=>{
 const {x,main,h}=resumedTeam();
 Object.assign(main.team,{tasks:['1'],slots:['codex'],models:['gpt'],repoIds:['r'],edges:[[]],members:['w1'],batches:[{id:'b1',repo:'web'}]});
 let open=true;
 h.steps.resume=()=>({value:{conflict:open?{conflicts:['a.txt'],worker:'w1'}:null}});
 h.steps.finish=()=>{throw '반영하려면 승인이 필요합니다.'};
 x.host.answer=a=>({text:open&&a.session==='b1'?(open=false,'SKIFF_RESOLVED'):a.session==='b1'?'SKIFF_PASS':'요약'});
 await x.resumeTeam(main);
 assert.deepEqual([main.team.phase,x.canResumeTeam(main),h.count('finish'),h.checks()],['interrupted',true,1,2]);
 assert.match(main.team.error,/승인이 필요합니다/);
 // Approved: the host does the rest of it.
 await x.resumeTeam(main);
 assert.deepEqual([main.team.phase,main.team.batches[0].result,h.count('finish')],['done','병합됨',1])
});

test('a team that is over in one repository is not started again',async()=>{
 const {x,main,h}=resumedTeam();
 h.steps.finish=r=>{if(r.id==='b2')throw '정리하지 못했습니다.'};
 await x.resumeTeam(main);
 assert.deepEqual([main.team.phase,x.canResumeTeam(main),main.team.batches.map(b=>b.result)],['failed',false,['main abc',undefined]])
});
