'use strict';
// Whose folder the Git panel asks the host for, and what it does with the answer.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const scope=require('./test-scope.cjs'),{quiet}=scope;
const source=fs.readFileSync(path.join(__dirname,'git.js'),'utf8');
const GONE='이 대화의 작업 폴더와 브랜치가 없습니다.';

// `place`: what the host says of the folder of a conversation, or throws.
async function panel(place,me='main',room=null){
 const chat=(uid,more={})=>({uid,name:uid,provider:'codex',localId:'front',parent:0,parentUid:'main',...more});
 const sessions=[chat('main',{parent:null,parentUid:null}),chat('w1',{worktree:true}),chat('beside')],asked=[],root={id:'front',name:'front',level:4},other={id:'db',name:'db',level:4};let view;
 const x={asked,sessions,me,get view(){return view}},desktop=quiet({enabled:true,gitOut:!room,child:false,syncGit:v=>view=v||view});
 const answer=request=>{
  asked.push(request);
  if(request.action!=='status')return {commits:[],next:null};
  const at=place(request.at?.session);
  return {stamp:'1',files:[],trees:[],branches:['main','skiff/w1'].map(name=>({name,id:'id-'+name})),...(at?{place:at}:{})}
 };
 const cur=()=>sessions.find(s=>s.uid===x.me),tree=s=>s.worktree?s.uid:'';
 const slot={dataset:{},contains:()=>false,querySelector:()=>null,querySelectorAll:()=>[]};
 const git=scope.page(source+'\nreturn gitView',{state:{sessions,current:0},ui:{expanded:!!room},desktop,cur,modeOf:()=>4,localRoot:()=>root,projectFor:()=>({roots:[root,other]}),
  seatOf:s=>({session:s.uid,owner:s.uid==='beside'?'main':s.uid,worker:s.parent!=null,team:!!s.worktree}),reviewOf:({place:p},s)=>p.kind==='team'?tree(s):p.kind==='folder'?tree(s)?null:'':null,
  noFolder:p=>['kept','none'].includes(p?.kind),placeLabel:p=>'['+p.kind+']',btn:(go,label)=>'<'+go+' '+label+'>',
  places:{tree,of:()=>null},remoteUI:quiet({current:()=>room,rooms:()=>room?[room]:[],rpc:async(_,{request})=>answer(request)}),reviewView:quiet({}),centre:quiet({}),tag:i=>'W'+i,esc:String,each:(a,f)=>a.map(f).join(''),selected:()=>'',gitLanes:()=>[],
  document:{querySelector:()=>slot,querySelectorAll:()=>[slot],addEventListener(){},hidden:true},clearTimeout,setTimeout:()=>0,
  sourceApi:async(name,{request})=>answer(request)},'perform ib ic icon gitPage gitEndpoints');
 const settle=async()=>{for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r))};
 return Object.assign(x,{git,slot,settle,look:async uid=>{if(uid)git.workerHistory(uid);git.mount();await settle();return view},
  act:async(...a)=>{git.act(...a);await settle();return view},last:action=>asked.findLast(a=>a.action===action)})
}
const team={kind:'team',worker:'w1',branch:'skiff/w1'},kept={kind:'kept',commit:'c'.repeat(40),branch:'skiff/w1',partial:false};

test('status and history are of the open conversation, which the host is told and no path',async()=>{
 for(const [me,seat,place,worker] of [['main',{session:'main',owner:'main',worker:false,team:false},{kind:'folder'},''],['w1',{session:'w1',owner:'w1',worker:true,team:true},team,'w1'],
  ['beside',{session:'beside',owner:'main',worker:true,team:false},{kind:'folder'},'']]){
  const x=await panel(()=>place,me),v=await x.look();
  assert.deepEqual([v.problem,v.worker],['',worker],me);
  for(const action of ['status','log']){assert.deepEqual(x.last(action).at,seat,me+' '+action);assert.ok(!('worker' in x.last(action)))}
 }
 // Seen from the main, as the review of a tidied worker does it.
 const x=await panel(()=>team);
 assert.equal((await x.look('w1')).worker,'w1');assert.equal(x.last('log').at.session,'w1')
});

test('what is kept opens at its branch, and another choice of the user stays',async()=>{
 let place=kept;
 const x=await panel(()=>place,'w1'),v=await x.look();
 assert.deepEqual([v.refName,x.last('log').ref],['skiff/w1','id-skiff/w1']);
 assert.ok(x.slot.innerHTML.includes('[kept]'));
 await x.act('ref','-1');await x.act('refresh');
 assert.deepEqual([v.refName,x.last('log').ref],['','']);
 // It works again: the branch that stood for the folder is not a filter any more.
 await x.act('ref','1');place=team;await x.act('refresh');
 assert.equal(x.last('log').ref,'')
});

test('without a folder nothing else is read until the user asks for it',async()=>{
 const x=await panel(uid=>{if(uid)throw GONE;return null},'w1');
 let v=await x.look();
 assert.deepEqual([v.problem,v.base,x.asked.length],[GONE,null,1]);
 v=await x.act('root');
 assert.deepEqual([v.problem,v.own,x.last('status').at],['','',undefined]);
 // The same button leads back.
 assert.ok(x.slot.innerHTML.includes('vcs:home')&&!x.slot.innerHTML.includes('vcs:root'));
 v=await x.act('home');
 assert.deepEqual([v.problem,x.last('status').at.session],[GONE,'w1']);
 // A conversation that is not there any more is no reason for another folder.
 x.sessions.splice(1,1);x.me='main';
 const n=x.asked.length;x.git.workerHistory('w1');assert.equal(x.asked.length,n)
});

test('another repository of the project is its registered folder, and its own one leads back',async()=>{
 const x=await panel(uid=>uid?team:null,'w1');await x.look();
 let v=await x.act('repo','1');
 assert.deepEqual([v.id,v.own,v.worker,x.last('status').at],['db','','',undefined]);
 v=await x.act('repo','0');
 assert.deepEqual([v.own,v.worker,x.last('status').at.session],['w1','w1','w1'])
});

test('a paired conversation names nobody and starts at the branch that was kept',async()=>{
 const room={key:'peer/r',id:'r',peer:'peer',host:'Mac',scope:'p:x',name:'r',start:1,gitRead:true};
 const x=await panel(()=>({...kept,commit:'c'.repeat(9)}),'main',room);await x.look();
 assert.equal(x.last('log').ref,'id-skiff/w1');
 for(const a of x.asked)assert.ok(!('at' in a||'seat' in a||'worker' in a||'project' in a));
 assert.ok(x.slot.innerHTML.includes('[kept]'))
});
