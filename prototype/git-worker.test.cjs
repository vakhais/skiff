'use strict';
// Whose folder the Git panel asks the host for, and what it does with the answer.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const scope=require('./test-scope.cjs'),{quiet}=scope;
const source=fs.readFileSync(path.join(__dirname,'git.js'),'utf8');
const gitSharedRepos=scope.page(fs.readFileSync(path.join(__dirname,'git-model.js'),'utf8')+'\nreturn gitSharedRepos',{});
const GONE='이 대화의 작업 폴더와 브랜치가 없습니다.';

// `place`: what the host says of the folder of a conversation, or throws.
async function panel(place,me='main',room=null,docked=false){
 const chat=(uid,more={})=>({uid,name:uid,provider:'codex',localId:'front',parent:0,parentUid:'main',...more});
 const sessions=[chat('main',{parent:null,parentUid:null}),chat('w1',{worktree:true}),chat('beside')],asked=[],root={id:'front',name:'front',level:4},other={id:'db',name:'db',level:4};let view;
 const x={asked,sessions,me,rooms:room?[room]:[],detail:null,get view(){return view}},desktop=quiet({enabled:true,gitOut:!room&&!docked,child:false,syncGit:v=>view=v||view});
 const answer=request=>{
  asked.push(request);
  if(request.action!=='status')return {commits:[],next:null};
  const at=place(request.at?.session);
  return {stamp:'1',files:[],trees:[],branches:['main','skiff/w1'].map(name=>({name,id:'id-'+name})),...(at?{place:at}:{})}
 };
 const cur=()=>sessions.find(s=>s.uid===x.me),tree=s=>s.worktree?s.uid:'';
 const slot={dataset:{},contains:()=>false,querySelector:()=>null,querySelectorAll:()=>[],closest:()=>x.closed};
 const git=scope.page(source+'\nreturn gitView',{state:{sessions,current:0},ui:{expanded:!!room},desktop,cur,modeOf:()=>4,localRoot:()=>root,projectFor:()=>({roots:[root,other]}),
  seatOf:s=>({session:s.uid,owner:s.uid==='beside'?'main':s.uid,worker:s.parent!=null,team:!!s.worktree}),reviewOf:({place:p},s)=>p.kind==='team'?tree(s):p.kind==='folder'?tree(s)?null:'':null,
  noFolder:p=>['kept','none'].includes(p?.kind),placeLabel:p=>'['+p.kind+']',btn:(go,label)=>'<'+go+' '+label+'>',
  places:{tree,of:()=>null},gitSharedRepos,remoteUI:quiet({current:()=>room,rooms:()=>x.rooms,rpc:async(_,req)=>x.handle?x.handle(req,answer):answer(req.request)}),
  reviewView:quiet({}),centre:quiet({read:()=>x.detail,action:op=>{if(op==='close')x.detail=null}}),tag:i=>'W'+i,esc:String,each:(a,f)=>a.map(f).join(''),selected:()=>'',gitLanes:()=>[],
  document:{querySelector:q=>q.startsWith('.trayClosed')&&!x.closed?null:slot,querySelectorAll:()=>[slot],addEventListener(){},hidden:!docked},
  clearTimeout:id=>{if(x.watcher===id)x.watcher=null},setTimeout:(fn,ms)=>ms===6000&&docked?(x.watcher=fn):0,
  sourceApi:async(name,{request})=>answer(request)},'perform ib ic icon gitPage gitEndpoints');
 const settle=async()=>{for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r))};
 return Object.assign(x,{git,slot,settle,look:async uid=>{if(uid)git.workerHistory(uid);git.mount();await settle();return view},
  act:async(...a)=>{git.act(...a);await settle();return view},last:action=>asked.findLast(a=>a.action===action)})
}
test('closing and reopening a docked Git view resumes its watcher without reloading history',async()=>{
 const x=await panel(()=>null,'main',null,true);
 await x.look();
 assert.equal(typeof x.watcher,'function');
 const old=x.asked.length;
 x.closed=true;
 await x.watcher();
 assert.equal(x.watcher,null);
 await x.look();
 assert.equal(x.watcher,null);
 x.closed=false;
 await x.look();
 assert.equal(typeof x.watcher,'function');
 assert.equal(x.asked.length,old)
});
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

test('a broken sibling clears only Git detail and late responses cannot restore it',async()=>{
 const room={key:'peer/r',id:'r',target:'app',peer:'peer',host:'Mac',scope:'p:x',name:'r',start:1,gitRead:true,crewId:'crew'};
 const x=await panel(()=>null,'main',room);
 const db={...room,id:'w',target:'db',parent:'r',start:2,name:'db'};
 x.rooms.push(db);
 await x.look();
 let late,asked=[];
 x.handle=async(req,answer)=>{
  asked.push(req);
  if(req.session==='w')throw GONE;
  if(!late)return new Promise(r=>late=()=>r(answer(req.request)));
  return answer(req.request)
 };
 x.detail={kind:'git',id:'r'};
 await x.act('refresh');
 x.git.act('repo',1);
 assert.equal(x.detail,null);
 await x.settle();
 assert.match(x.slot.innerHTML,new RegExp(GONE));
 late();await x.settle();
 assert.deepEqual(asked.map(a=>a.session),['r','w']);
 assert.ok(x.slot.innerHTML.includes(GONE));
 x.detail={kind:'file',id:'r'};
 await x.act('refresh');
 assert.equal(x.detail.kind,'file');
 db.gitRead=false;await x.look();
 assert.equal(asked.at(-1).session,'r');
 assert.ok(!x.slot.innerHTML.includes(GONE));
});

test('the selected target survives the transition to published commits without reusing a worker filter',async()=>{
 const room={key:'peer/r',id:'r',target:'app',peer:'peer',host:'Mac',scope:'p:x',name:'app',start:1,gitRead:true,crewId:'crew'};
 const x=await panel(()=>null,'main',room);
 const api={...room,id:'w',target:'api',parent:'r',start:2,name:'api'};
 x.rooms.push(api);
 const calls=[];
 x.handle=(req,answer)=>{calls.push(req);return answer(req.request)};
 await x.look();await x.act('repo',1);await x.act('search',null,'worker filter');
 assert.equal(calls.at(-1).request.query,'worker filter');
 api.gitMerged=true;await x.look();
 assert.equal(calls.at(-1).request.query,'');
 assert.equal(calls.at(-1).session,'w');
 assert.equal(calls.at(-1).via.session,room.id);
 api.start++;await x.look();
 assert.equal(calls.at(-1).session,room.id);
});
