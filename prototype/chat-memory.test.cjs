'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {sessionHistory}=require('./session-sync.js');

function fixture(){
 const sessions=Array.from({length:8},(_,i)=>({
  uid:'session-'+i,provider:'codex',parent:i===7?0:null,queue:[],draft:'draft '+i,run:{providerSessionId:'resume-'+i},
  messages:Array.from({length:83},(_,j)=>({me:j%2===0,text:'msg '+j,time:'12:00'}))
 }));
 const state={sessions,current:0},rows=new Map(),host={};
 host.command=async(kind,a)=>{
  assert.equal(kind,'transcript');
  if(a.op==='store'){
   let written=0;
   for(const group of a.groups){
    const {session,from,messages}=group;
    const body=rows.get(session)||[];
    assert.ok(from<=body.length);
    for(const [j,m] of messages.entries())body[from+j]=structuredClone(m);
    rows.set(session,body);written+=messages.length
   }
   return {written}
  }
  assert.equal(a.op,'page');
  const start=Math.max(0,a.before-a.limit);
  return {start,messages:rows.get(a.session).slice(start,a.before)}
 };
 const sandbox={
  sessionHistory,state,desktop:{enabled:true},localHost:()=>host,hostStore:{flush:async()=>{},synced:()=>true},
  setTimeout:()=>1,clearTimeout:()=>{},save:async()=>{},cur:()=>sessions[state.current],ui:{},lay:()=>({mode:0}),
  projectHome:()=>false,remoteUI:{current:()=>null},liveBlocked:s=>!!s.active,isArchived:s=>!!s.archived,
  historyStarts:new Map(),historyLimits:new Map(),readingPositions:new Map(),approvalIds:new Set(),reviewIds:new Set(),
  $:()=>null,render:()=>{},toast:()=>{},console:{warn:()=>{}}
 };
 const api=vm.runInNewContext(fs.readFileSync(path.join(__dirname,'chat-memory.js'),'utf8')+'\nchatMemory',sandbox);
 return {state,sessions,host,rows,sandbox,api}
}
test('bounded windows keep the authoritative prefix separate from unsaved edits and detached tools',async()=>{
 const {sessions,api,rows}=fixture();
 const t=sessions[0];
 await api.start();await api.settle();
 assert.equal(rows.get(t.uid).length,83);
 assert.equal(t.messages.length,50);assert.equal(api.offset(t),33);
 assert.equal(t.messages[0].text,'msg 33');
 assert.equal((await api.at(t,9)).text,'msg 9');
 assert.equal(JSON.parse(JSON.stringify(t)).messages.length,0);
 assert.equal(sessions[7].messages.length,0);
 const tool=structuredClone(api.context()).sessions[0];
 assert.equal(tool.messages.length,0);
 api.acceptPage(tool,structuredClone(api.taskPage(t)));
 assert.equal(tool.messages.length,50);
 assert.equal(JSON.parse(JSON.stringify(tool)).messages.length,0);
 t.messages.push({text:'draft answer',streaming:true});
 await api.settle();assert.equal(api.count(t),84);assert.equal(t.storedCount,83);
 assert.equal(JSON.parse(JSON.stringify(t)).messages.length,1);
 t.messages.at(-1).streaming=false;await api.settle();
 assert.equal(t.storedCount,84);assert.equal(t.messages.length,50);
 await api.ensure(t,84);assert.equal(t.messages.at(-1).text,'draft answer');
 assert.equal(t.run.providerSessionId,'resume-0');assert.equal(t.draft,'draft 0')
});
test('recent conversations expire, workers and archives release their rows when hidden',async()=>{
 const {sessions,state,api}=fixture();
 const select=async i=>{state.current=i;api.view();await api.ensure(sessions[i])};
 await api.start();await api.settle();
 for(let i=1;i<=6;i++)await select(i);
 assert.equal(sessions.filter(s=>s.messages.length).length,5);
 assert.equal(sessions[0].messages.length,0);
 await select(7);await select(6);
 assert.equal(sessions[7].messages.length,0);
 sessions[6].archived=true;await select(3);
 assert.equal(sessions[6].messages.length,0);
 api.sweep(Date.now()+301_000);
 assert.equal(sessions.filter(s=>s.messages.length).length,1);
 assert.equal(sessions[3].messages.length,50)
});
test('deferred storage, failed IPC, queued instructions and a late read do not lose or resurrect messages',async()=>{
 const {sessions,sandbox,api,host,state}=fixture(),first=sessions[0];
 const call=host.command;
 sandbox.hostStore.synced=()=>false;
 await api.start();await api.settle();assert.equal(first.messages.length,83);
 sandbox.hostStore.synced=()=>true;
 host.command=async()=>{throw Error('offline')};await api.settle();assert.equal(first.storedCount,undefined);
 first.queue.push({text:'next'});sessions[1].active=true;
 host.command=call;await api.settle();
 assert.equal(first.messages.length,83);assert.equal(sessions[1].messages.length,83);
 let reply;
 const pending=sessions[2];
 host.command=(kind,a)=>new Promise(resolve=>{reply=()=>resolve(call(kind,a))});
 const reading=api.ensure(pending);
 state.sessions[2]={uid:pending.uid,deleted:true};
 reply();await reading;
 assert.equal(pending.messages.length,0);assert.equal(state.sessions[2].messages,undefined)
});
test('navigation shares the pressed page read, ignores archived previews and drops invalidated results',async()=>{
 const {api,state,sessions,host}=fixture();
 await api.start();await api.settle();
 const load=host.command,turns=[];
 host.command=(kind,args)=>new Promise(resolve=>turns.push(()=>resolve(load(kind,args))));
 sessions[2].archived=true;
 api.prepare(sessions[2]);api.prepare(sessions[7]);
 assert.equal(turns.length,0);
 api.prepare(sessions[1]);api.prepare(sessions[1]);
 state.current=1;api.view();
 const opened=api.ensure(sessions[1]);
 assert.equal(turns.length,1);
 turns.shift()();await opened;
 assert.equal(sessions[1].messages.length,50);
 api.prepare(sessions[3]);
 const next=api.ensure(sessions[3]);
 api.forget(sessions[3].uid);
 turns.shift()();await next;
 assert.equal(sessions[3].messages.length,0);
 const id=sessions[3].uid;
 state.sessions[3]={uid:id,deleted:true};
 assert.deepEqual(JSON.parse(JSON.stringify(api.context().sessions[3])),{uid:id,deleted:true})
});
test('an in-flight read paints once on navigation and a rejected old visit cannot poison a new page',async()=>{
 const {api,state,sessions,sandbox,host}=fixture();
 await api.start();await api.settle();
 const call=host.command,reads=[],painted=[];
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 sandbox.render=()=>painted.push(state.current);
 host.command=(kind,args)=>new Promise((resolve,reject)=>reads.push({ok:()=>resolve(call(kind,args)),reject}));
 const background=api.ensure(sessions[1]);
 state.current=1;api.view();api.view();
 assert.equal(reads.length,1);
 reads.shift().ok();await background;await tick();
 assert.deepEqual(painted,[1]);
 const target=sessions[2];
 state.current=2;api.view();
 api.forget(target.uid);api.view();
 assert.equal(reads.length,2);
 reads.pop().ok();await tick();
 reads.shift().reject(Error('old page'));await tick();
 assert.equal(api.failed(target),false);
 assert.deepEqual(painted,[1,2]);
 assert.equal(target.messages.length,50);
 api.forget(target.uid);api.view();
 reads.shift().reject(Error('offline'));await tick();
 assert.equal(api.failed(target),true);
 api.retry(target);reads.shift().ok();await tick();
 assert.equal(api.failed(target),false);
 assert.deepEqual(painted,[1,2,2,2])
});
