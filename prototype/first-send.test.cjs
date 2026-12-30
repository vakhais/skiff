'use strict';
// A first message to a paired computer, over the points at which the app can
// end. The shipped remote.js, peer-queue.js and refs.js run together. Only the
// page, the disk and that computer are stood in for.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createPeerQueue}=require('./peer-queue.js');
const {createStartIds,firstRequestId}=require('./refs.js');
const {quiet,page}=require('./test-scope.cjs');
const read=name=>fs.readFileSync(require.resolve('./'+name+'.js'),'utf8');
const settle=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r))};
const DENY='페어링과 공유 권한을 확인하세요.';

// The other computer. What it has survives the app.
function computer(){
 const h={rooms:new Map(),rows:new Map(),ran:[],asked:[],cites:true,named:true};
 const list=()=>({version:h.rows.size,items:[],recovery:[]});
 const room=(id,key)=>({id,start:1,session:true,target:'t',scope:'p:x',name:'새 대화',provider:'codex',composer:{rev:1,mode:2},createKey:key});
 h.answer=q=>{
  h.asked.push(q);
  if(q.op==='list')return {revision:h.asked.length,live:1,...(h.hosted===false?{}:{queue:1}),search:1,...(h.named?{cites:1}:{}),rooms:[...h.rooms].map(([k,id])=>room(id,k)),
   targets:[{id:'t',name:'repo',scope:'p:x',choices:['codex']}]};
  if(q.op!=='queue')return {};
  let action=q.action;
  // As the daemon before references: a name it does not know is refused, and
  // a field it does not know is ignored.
  if(/Cited$/.test(action)){if(!h.cites)throw DENY;action=action.slice(0,-5)}
  if(action!=='submit')throw DENY;
  const made=q.create?h.rooms.get(q.create.id)||'s'+h.rooms.size:q.session,print=JSON.stringify([q.prompt,q.cites||[]]),old=h.rows.get(q.id);
  if(old&&old!==print)throw '같은 요청 ID로 다른 내용을 보낼 수 없습니다.';
  if(q.create)h.rooms.set(q.create.id,made);
  if(!old){h.rows.set(q.id,print);h.ran.push([q.prompt,h.cites?q.cites||[]:[]])}
  return {id:q.id,state:'done',...(q.create?{room:room(made,q.create.id)}:{}),queue:list()}
 };
 return h
}

// One start of the app on what the last one left on its disk.
async function app(h,disk,{away=false,hosted=true}={}){
 h.hosted=hosted;
 const timers=[],expiry=[],notes=[];let dead=false;
 const line={away,lose:false};
 const given={ui:{},dialog:{},mac:false,lay:()=>({mode:0}),centre:{active:()=>false},$:()=>undefined,$$:()=>[],esc:String,ic:()=>'',btn:()=>'',
  window:{setInterval(){},addEventListener(){}},document:{querySelector:()=>null,addEventListener(){}},
  setTimeout:(f,ms)=>{(ms===90000?expiry:timers).push(f);return 0},clearTimeout(){},firstRequestId,promptTitle:t=>t,now:()=>'10:00',toast:t=>notes.push(t),state:{sessions:[]},cur:()=>null,desktop:{enabled:true},
  pairedTurnPayload:(r,text)=>({op:'turn',prompt:text,composerRevision:r.composer?.rev}),
  createPeerQueue:io=>createPeerQueue({...io,store:{load:async()=>[...disk.queue].map(([k,v])=>[k,structuredClone(v)]),
   put:async rows=>{if(dead)return null;for(const [k,v] of rows)v?disk.queue.set(k,structuredClone(v)):disk.queue.delete(k);return true}}}),
  createPeerTeam:()=>quiet({}),localHost:()=>({command:async(kind,a)=>{
   if(dead)return new Promise(()=>{});
   if(a.op!=='rpc')return {};
   if(line.away)throw 'remote_offline: 끊김';
   const reply=h.answer(structuredClone(a.request));
   if(line.lose&&a.request.op==='queue')return new Promise(()=>{});
   return structuredClone(reply)
  }})};
 for(const k of ['chatMarks','newChat','notices','gitView','chatMemory','hostQueue','liveBrowser','needLinks','applyDialog','peerBrowser','reviewView','browserComputer','conversations','browserDrafts','chatFind','peerSearch','pickedRefs','skiffMenus','teamPhases'])given[k]=quiet({});
 const source=read('remote').replace(/ function view\(item,[^)]*\)\{/,' function view(item,mark,firstEcho){active={...item,key:keyOf(item),rows:[],firstEcho};return}\n function pageView(item,mark,firstEcho){'),end=source.lastIndexOf(' return {keeps,');
 const boot=` const boot=async()=>{status={peers:{mac:{pairing:'one'}}};
  const feed={peer:'mac',host:'Mac',order:0,targets:[{id:'t',peer:'mac',name:'repo',scope:'p:x',choices:['codex']}],live:1,hosted:1,cites:1,loaded:true};
  feeds.set('mac',feed);await queue.ready;await refreshPeer(feed)};
 return {boot,shown:()=>active,waiting:()=>queue.unmade('mac').flatMap(r=>queue.items(keyOf(r))),
  rememberRoom,recentRooms,pendingPrompt,keeps,`;
 const remote=page(source.slice(0,end)+boot+source.slice(end+' return {keeps,'.length)+'\nreturn remoteUI',given,'isArchived queueWait refreshRequests syncProjectOwners');
 await remote.boot();
 const ids=createStartIds(disk.local,'ids',()=>crypto.randomUUID());
 // As newchat.js: the draft goes when the message is stored, in one step.
 const send=({keep=false}={})=>{
  const draft=JSON.parse(disk.local.getItem('draft'));
  return remote.start('mac','t','codex',{id:ids.of('mac/t','codex'),text:draft.text,cites:draft.cites,here:()=>true,
   opened:()=>{if(!keep&&!dead){disk.local.setItem('draft','null');ids.drop('mac/t')}}})
 };
 return {remote,line,notes,send,expiry,write:(text,cites=[])=>{ids.of('mac/t','codex');disk.local.setItem('draft',JSON.stringify({text,cites}))},
  end:()=>{dead=true},reconnect:async()=>{line.away=false;await remote.refresh?.().catch(()=>{});await remote.boot();await settle()}}
}
const disk=()=>{const data={};return {queue:new Map(),local:{getItem:k=>data[k]??null,setItem(k,v){data[k]=v}}}};

test('first prompt stays until history arrives and recent history cannot outlive its scope',async()=>{
 const h=computer(),one=await app(h,disk()),{remote}=one;
 one.write('질문');await one.send();await settle();
 const room=remote.shown();
 assert.equal(remote.pendingPrompt(room,[]).text,'질문');
 const row={run:'r',prompt:'질문',text:'답',open:new Set(),streaming:true};
 assert.equal(remote.pendingPrompt(room,[row]),undefined);
 assert.equal(room.firstEcho,undefined);
 Object.assign(room,{synced:'10:00',rows:[row],turns:new Map([['r',row]]),inputs:[{}],browserPanel:{}});
 remote.rememberRoom(room);
 assert.equal(remote.recentRooms.size,0);
 row.streaming=false;
 remote.rememberRoom(room);
 const cached=remote.recentRooms.get(room.key);
 assert.ok(cached?.matches(room));
 assert.equal(cached.matches({...room,chatRevision:999}),false);
 assert.equal(cached.matches({...room,gitRead:!room.gitRead}),false);
 assert.equal(cached.matches({...room,offline:true}),false);
 assert.equal(cached.data.inputs,undefined);
 assert.equal(cached.data.browserPanel,undefined);
 one.expiry.pop()();
 assert.equal(remote.recentRooms.size,0);
 assert.equal(h.ran.length,1)
});

test('the app can end at any point of a first send: it runs once, with its references',async()=>{
 for(const point of ['stored, not asked','answer lost','answered, draft still there']){
  const h=computer(),d=disk(),one=await app(h,d);
  one.write('이 줄 설명',['c1']);
  if(point==='stored, not asked')one.line.away=true;
  if(point==='answer lost')one.line.lose=true;
  // What was cleared never reached the disk.
  await one.send({keep:true});await settle();one.end();
  const two=await app(h,d);await settle();
  await two.send();await settle();
  assert.deepEqual(h.ran,[['이 줄 설명',['c1']]],point);
  assert.equal(h.rooms.size,1,point);assert.equal(d.queue.size,0,point);
  assert.equal(two.remote.shown().id,'s0','it opens the conversation that was made · '+point);
  // The same words again, on purpose.
  two.write('이 줄 설명',['c1']);await two.send();await settle();
  assert.equal(h.ran.length,2,point);assert.equal(h.rooms.size,2,point)
 }
});

test('written while that computer is away, it goes once when it is back',async()=>{
 const h=computer(),d=disk(),one=await app(h,d);
 one.line.away=true;one.write('이 줄 설명',['c1']);await one.send();await settle();
 assert.deepEqual(h.ran,[]);one.end();
 const two=await app(h,d);await settle();
 assert.deepEqual(h.ran,[['이 줄 설명',['c1']]]);assert.equal(d.queue.size,0);
 two.end()
});

test('a computer from before the queue is never asked to start without the references',async()=>{
 const h=computer(),d=disk(),one=await app(h,d,{hosted:false});
 one.write('이 줄 설명',['c1']);const asked=h.asked.length;
 await assert.rejects(one.send(),/업데이트해야/);
 assert.equal(h.asked.length,asked);assert.equal(h.rooms.size,0);assert.equal(d.queue.size,0);
 assert.equal(JSON.parse(d.local.getItem('draft')).text,'이 줄 설명')
});

test('a computer that went back to an older version runs nothing it would strip',async()=>{
 const h=computer(),d=disk(),one=await app(h,d);
 // Its last list still said that it knows references.
 h.cites=false;one.write('이 줄 설명',['c1']);await one.send();await settle();
 assert.deepEqual(h.ran,[]);
 assert.deepEqual(one.remote.waiting().map(x=>[x.text,x.cites]),[['이 줄 설명',['c1']]]);
 assert.ok(one.notes.some(n=>/버전/.test(String(n?.message??n))));
 // Also after a restart, when its list tells the truth.
 one.end();h.named=false;const two=await app(h,d);await settle();
 assert.deepEqual(h.ran,[]);assert.equal(two.remote.waiting().length,1);
 // A first message without any goes there as before.
 two.write('그냥 질문');await two.send();await settle();
 assert.deepEqual(h.ran,[['그냥 질문',[]]])
});
