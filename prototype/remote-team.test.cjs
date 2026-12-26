'use strict';
// The owner's window and a team that a paired computer asked for.
const test=require('node:test'),assert=require('node:assert'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'team.js'),'utf8');

const turn=(session,run,project)=>({session,run,provider:'codex',model:null,prompt:'일 '+session,workspace:{project}});
const plan={goal:'목표',command:'node check.js',
 lanes:[{name:'web',batch:'b1',git:{project:'p1'}},{name:'api',batch:'b2',git:{project:'p2'}}],
 workers:[{turn:turn('w1','r1','p1'),after:[]},{turn:turn('w2','r2','p2'),after:['r1']}]};
const settle=async until=>{for(let i=0;i<200&&!until();i++)await new Promise(r=>setTimeout(r,5));assert.ok(until())};

function lab(){
 const calls=[],chat={uid:'chat',parent:null,provider:'codex',p:0,h:0,messages:[],queue:[]};
 const host={state:'asking',result:{phase:'decision'},ask:{approval:{command:'node check.js',repos:['/x/web'],executable:'node'}},reply:null};
 const command=async(kind,args)=>{
  calls.push([kind,args]);
  if(args.op==='teams')return {teams:['asking','multi'].includes(host.state)?[{id:'t1',state:host.state,session:'chat',ask:host.ask,plan}]:[]};
  if(args.op==='teamDecide')return host.decide(args);
  if(kind==='multi')return {state:host.state,result:host.result};
  return {}
 };
 const box=vm.createContext({console,crypto,TextEncoder,structuredClone,
  setTimeout:(f,ms)=>setTimeout(f,Math.min(ms,2)),clearTimeout,
  state:{sessions:[chat],current:0},sessionModes:new Map(),localHost:()=>({command}),modelOf:()=>'first',providerIndex:()=>0,
  newSession:(name,model,parent,p,h,branch)=>({name,model,parent,p,h,branch,messages:[],queue:[]}),
  save:async()=>{},hostStore:{flush:async()=>{}},hostQueue:{settle(){},context(){}},dialog:{open:true},ui:{},toast:e=>{throw Error(e)},
  confirmRegistration:ask=>ask(),now:()=>'',attachRun:async()=>{},afterLiveTurn(){},refreshFileTree(){},gitView:{refresh(){}},asks:{missed(){}},liveRuns:new Map(),approvalIds:new Set(),planSessions:new Set()});
 const api=vm.runInContext(source+'\n;({adoptTeams,testDecisions,teamBusy})',box);
 return {api,box,chat,host,calls,decisions:()=>calls.filter(c=>c[1].op==='teamDecide').map(c=>c[1])}
}

test('a remote team appears once and starts only with the owner\'s answer',async()=>{
 const {api,box,chat,host,decisions}=lab();
 host.decide=()=>{host.state='multi';host.result={phase:'working',started:[]};return {state:'multi'}};
 await api.adoptTeams();await api.adoptTeams();
 const workers=box.state.sessions.filter(s=>s.parentUid==='chat');
 assert.deepEqual(workers.map(w=>[w.uid,w.localId,[...w.needs].join()]),[['w1','p1',''],['w2','p2','0']]);
 assert.equal(decisions().length,0);
 assert.ok(api.teamBusy(chat));
 api.testDecisions.get(chat.team).resolve(true);
 await settle(()=>decisions().length===1);
 assert.equal(decisions()[0].allow,true);
 assert.deepEqual(decisions()[0].scope,host.ask);
 host.state='complete';host.result={phase:'synthesis',summary:'끝',merged:{},applied:[]};
 await settle(()=>chat.team.multi.finished);
 // The host reports the result itself. The window does not repeat it.
 assert.ok(!chat.messages.some(m=>m.text==='끝'));
 assert.equal(chat.team.phase,'done')
});

test('a changed command is shown again, and an answer given elsewhere closes the question',async()=>{
 const {api,chat,host,decisions}=lab();
 const other={approval:{command:'node other.js',repos:[],executable:'node'}};
 host.decide=()=>({state:'asking',ask:other});
 await api.adoptTeams();
 api.testDecisions.get(chat.team).resolve(true);
 await settle(()=>api.testDecisions.get(chat.team)?.approval===other.approval);
 host.state='held';host.result={reason:'중단'};
 await settle(()=>chat.team.multi.finished&&!api.testDecisions.has(chat.team));
 assert.equal(decisions().length,1);
 assert.equal(chat.team.error,'중단')
});

test('a worker that goes on in the worktree of another one is shown on its branch',async()=>{
 const {api,box,host}=lab();
 host.ask=null;host.state='multi';host.result={phase:'working',started:[]};
 plan.workers.push({turn:turn('w3','r3','p2'),after:['r2']});plan.lanes[1].trees={w2:'w2',w3:'w2'};
 try{
  await api.adoptTeams();
  assert.deepEqual(box.state.sessions.filter(s=>s.parentUid==='chat').map(w=>w.branch),['skiff/w1','skiff/w2','skiff/w2'])
 }finally{plan.workers.pop();delete plan.lanes[1].trees;host.state='held';host.result={reason:'끝'}}
});
