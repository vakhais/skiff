'use strict';
// A paired host in memory: it answers each id once, can lose a request or a
// reply on the way, and reports turns through the same events as the real one.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPeerQueue}=require('./peer-queue.js');
const {projectSessionRows}=require('./session-sync.js');
const settle=async()=>{for(let i=0;i<30;i++)await new Promise(r=>setImmediate(r))};
const OFF='remote_offline: test';

function host(provider='codex'){
 const h={seen:new Map(),events:[],ran:[],steered:[],cancelled:[],active:null,lose:null,refuse:null,n:0};
 h.emit=(run,body)=>h.events.push({run,body,seq:h.events.length+1});
 h.begin=(text,by='viewer')=>{const run='r'+ ++h.n;h.active=run;h.ran.push(text);h.emit(run,{prompt:text,provider});return run};
 h.end=(error=null)=>{const run=h.active;h.active=null;h.emit(run,{done:error?{error}:{result:{text:'ok'}}})};
 h.rpc=async(room,q)=>{
  await null;
  if(h.lose==='request')throw OFF;
  const answer=()=>{
   if(h.seen.has(q.id)){const old=h.seen.get(q.id);if(old.error)throw old.error;return {...old,repeated:true}}
   const done=v=>{h.seen.set(q.id,v);if(v.error)throw v.error;return v};
   if(q.op==='cancel'){if(h.active!==q.run)return done({error:'실행이 종료됐습니다.'});h.cancelled.push(q.run);h.end('stopped');return done({ok:true})}
   if(q.op==='steer'){
    if(h.active!==q.run)throw '실행이 종료됐습니다.';
    h.steered.push(q.prompt);h.emit(q.run,{steer:{id:q.id,text:q.prompt,status:'sent',remote:true}});return done({ok:true})
   }
   if(h.refuse)throw h.refuse;
   if(q.composerRevision!==h.rev)throw '다른 기기에서 대화 설정이 바뀌었어요.';
   if(h.active)return done({error:'같은 세션의 실행이 진행 중입니다.'});
   return done({accepted:true,run:h.begin(q.prompt)})
  };
  const reply=answer();
  if(h.lose==='reply')throw OFF;
  return reply
 };
 h.rev='v1';
 return h
}
// The pairing is kept by the daemon, not in the storage of the window. One
// that was ended is replaced when the computer is paired again.
const pairs=new WeakMap();let paired=0;
const unpair=d=>pairs.set(d.disk,null);
function device(h,{disk=new Map(),key='p/a/1',provider='codex',wait,closed=false}={}){
 const notes=[],later=[],shows=[];let time=1e12,n=0,editing=false;
 const base={key,peer:'p',id:'a',start:1,session:true,provider,composer:{rev:'v1',mode:4,plan:false,model:'m'}};
 if(!pairs.has(disk))pairs.set(disk,'');else if(pairs.get(disk)===null)pairs.set(disk,'pairing '+ ++paired);
 const d={closed,disk,notes,later,shows,room:{...base},shown:true,edit:v=>editing=v,at:v=>time=v};
 const read=room=>{
  if(h.lose)throw OFF;
  room.rows=projectSessionRows(room,[],h.events.filter(e=>e.seq>(room.seq||0)));room.seq=h.events.length;
  room.run=room.rows.findLast(t=>t.streaming)?.run||null;room.offline=false;
  return room.rows
 };
 d.queue=createPeerQueue({
  store:{load:async()=>{d.loads=(d.loads||0)+1;const rows=d.closed?null:[...disk].map(([k,v])=>[k,structuredClone(v)]);await d.reading?.(d.loads);return rows},put:async rows=>{rows=structuredClone(rows);d.writes=(d.writes||0)+1;await d.slow?.(rows);if(d.full)return null;for(const [k,v] of rows)v?disk.set(k,v):disk.delete(k)}},
  pairing:peer=>peer==='p'?pairs.get(disk):'',
  id:()=>'id'+Math.random().toString(36).slice(2)+ ++n,time:()=>time,clock:()=>'10:00',
  cites:()=>h.cites,
  rpc:(room,q)=>h.rpc(room,q),offline:e=>String(e).startsWith('remote_offline:'),editing:()=>editing,
  notify:e=>notes.push(String(e)),later:f=>later.push(f),soon:f=>shows.push(f),wait,made:(old,room)=>({...base,...room,key:'p/'+room.id+'/1',hosted:true,rows:[]}),switched(old,next,accepted){d.accepted=accepted;d.moved=[old.key,next.key];d.room=next},current:k=>d.shown&&k===key?d.room:null,sync:async room=>read(room),
  payload:(room,item)=>({op:'turn',prompt:item.text,composerRevision:room.composer?.rev,...(item.cites?.length?{cites:item.cites}:{})}),
  changed(){},failed(room,e){if(String(e).startsWith('remote_offline:'))room.offline=true},started(room,run){if(run)room.run=run}
 });
 // The daemon has ended the pairing before the window hears of it.
 const {prune}=d.queue;d.queue.prune=(peer,visible,ended)=>{if(ended)unpair(d);return prune(peer,visible,ended)};
 d.poll=async()=>{try{read(d.room)}catch{d.room.offline=true;return settle()}d.queue.advance(d.room);await settle()};
 d.list=()=>d.queue.items(key).map(x=>x.text);
 d.add=(text,more)=>d.queue.add(d.room,{text,...more});
 return d
}

test('rechecking reads the host even at equal version, ignores stale replies and never retries',async()=>{
 const h=host(),d=device(h),list=version=>({version,items:[],recover:1,recovery:[{id:'x',act:'check'}]});
 await d.queue.ready;d.queue.take(d.room.key,list(2));
 const seen=[];
 h.rpc=async(_,q)=>{seen.push([q.op,q.action]);return {...list(2),recovery:[]}};
 const found=await d.queue.refresh(d.room);
 assert.deepEqual(found.recovery,[]);
 h.rpc=async(_,q)=>{seen.push([q.op,q.action]);return list(1)};
 assert.equal(await d.queue.refresh(d.room),found);
 assert.deepEqual(seen,[['queue','list'],['queue','list']]);
 assert.deepEqual(h.ran,[])
});
test('queued messages follow one completed turn at a time and survive a restart',async()=>{
 const h=host(),a=device(h);h.begin('첫 요청');await a.poll();
 await a.add('둘');await a.add('셋');await a.poll();
 assert.deepEqual(h.ran,['첫 요청']);
 // The app closes while the turn still runs and opens after it has ended.
 const b=device(h,{disk:a.disk});h.end();await b.poll();
 assert.deepEqual(h.ran,['첫 요청','둘']);assert.deepEqual(b.list(),['셋']);
 await b.poll();assert.deepEqual(h.ran,['첫 요청','둘']);
 h.end();await b.poll();h.end();await b.poll();
 assert.deepEqual(h.ran,['첫 요청','둘','셋']);assert.equal(b.disk.size,0)
});

test('a paired correction is kept with the draft it covers and never goes out by itself',async()=>{
 const h=host(),a=device(h),key='p/a/1';await a.poll();
 const e={of:'r1',replaces:true,text:'배포',draft:'검사만',prior:{draft:'쓰던 글'}};
 await a.queue.setEdit(key,e);
 await a.add('대기');await settle();
 const b=device(h,{disk:a.disk});await b.queue.ready;await b.poll();
 assert.deepEqual(b.queue.edit(key),e);
 assert.ok(!h.ran.includes('검사만')&&!b.list().includes('검사만'));
 // Changed notes and rows do not take it along, and it leaves nothing behind.
 b.queue.setNotes(key,[]);await settle();assert.equal(b.queue.edit(key).draft,'검사만');
 h.end();await b.poll();await b.queue.setEdit(key,null);await settle();
 assert.equal(b.queue.edit(key),null);assert.ok(![...b.disk.values()].some(v=>v?.edit));
 // The pairing ended: this device may not keep it.
 await b.queue.setEdit(key,e);await b.queue.prune('p',new Set(),true);
 assert.equal(b.queue.edit(key),null);assert.equal(b.disk.size,0)
});

test('only a host that names what did not complete is asked to correct it',async()=>{
 const a=device(host()),key='p/a/1',list={version:1,items:[],recovery:[{id:'x'}]};
 a.queue.take(key,list);
 assert.deepEqual([a.queue.recovers(key),a.queue.recovery(key)],[false,[]]);
 a.queue.take(key,{...list,version:2,recover:1});
 assert.deepEqual([a.queue.recovers(key),a.queue.recovery(key)],[true,[{id:'x'}]])
});

test('a host that does not keep reservations is never asked about one',async()=>{
 const h=host(),a=device(h),key='p/a/1',list={version:1,items:[],recover:1,recovery:[{id:'x',version:2}]},asked=[];
 h.rpc=async(room,q)=>{asked.push(q.action);return {ok:true}};
 a.queue.take(key,list);
 assert.equal(a.queue.reserves(key),false);
 for(const action of ['reserve','limit','mode','handover','handoff'])await assert.rejects(()=>a.queue.tell(a.room,{action,request:'x',version:2}),/업데이트/);
 assert.deepEqual(asked,[]);
 // What it knew before still works.
 for(const action of ['again','park'])await a.queue.tell(a.room,{action,request:'x',version:2});
 a.queue.take(key,{...list,version:2,reserve:1});
 assert.equal(a.queue.reserves(key),true);
 for(const action of ['reserve','handover'])await a.queue.tell(a.room,{action,request:'x',version:2});
 assert.deepEqual(asked,['again','park','reserve','handover'])
});

test('a first message refused by a turn this device never saw still runs once',async()=>{
 const h=host(),a=device(h);await a.poll();
 h.begin('먼저 시작한 글');
 assert.ok(a.queue.busy('같은 세션의 실행이 진행 중입니다.')&&!a.queue.busy(OFF));
 await a.add('늦은 글');await a.queue.advance(a.room,true);await settle();
 assert.deepEqual(h.ran,['먼저 시작한 글']);assert.deepEqual(a.list(),['늦은 글']);
 // That turn ends before this device reads anything.
 h.end();a.later.shift()();await settle();
 assert.deepEqual(h.ran,['먼저 시작한 글','늦은 글']);assert.deepEqual(a.list(),[])
});

test('a failed or stopped turn holds the queue until the user goes on',async()=>{
 for(const why of ['실행 실패','stopped']){
  const h=host(),d=device(h);h.begin('첫 요청');await d.poll();await d.add('다음');
  h.end(why);await d.poll();await d.poll();
  assert.deepEqual(h.ran,['첫 요청']);
  await device(h,{disk:d.disk}).poll();assert.deepEqual(h.ran,['첫 요청'],'not after a restart either');
  await d.queue.advance(d.room,true);assert.deepEqual(h.ran,['첫 요청','다음'])
 }
});

test('a lost cancellation reply still starts the interrupt exactly once after restart',async()=>{
 const h=host(),d=device(h);h.begin('first');await d.poll();
 h.lose='reply';await d.queue.interrupt(d.room,{text:'next'});
 h.lose=null;const again=device(h,{disk:d.disk});await again.poll();await again.poll();
 assert.deepEqual(h.ran,['first','next']);assert.equal(h.cancelled.length,1)
});

test('a lost stop request is retried after restart without cancelling a newer run',async()=>{
 for(const replaced of [false,true]){
  const h=host(),d=device(h),run=h.begin('first');await d.poll();
  h.lose='request';await d.queue.interrupt(d.room,{text:'next'});
  if(replaced){h.end();h.begin('another device')}
  h.lose=null;const again=device(h,{disk:d.disk});await again.poll();
  assert.deepEqual(h.cancelled,replaced?[]:[run]);
  if(replaced)h.end();
  await again.poll();await again.poll();
  assert.equal(h.ran.at(-1),'next');assert.equal(h.ran.filter(x=>x==='next').length,1)
 }
});

test('storage failure keeps the draft and never sends or cancels',async()=>{
 const h=host(),d=device(h);h.begin('first');await d.poll();d.full=true;
 const saved=()=>assert.fail('draft cleared');
 await assert.rejects(d.add('second'),/저장/);
 await assert.rejects(d.queue.interrupt(d.room,{text:'stop'},saved),/저장/);
 await assert.rejects(d.queue.steer(d.room,'steer',saved),/저장/);
 d.full=false;h.end();await d.poll();
 assert.deepEqual(d.list(),[]);assert.deepEqual(h.ran,['first']);assert.deepEqual(h.cancelled,[]);assert.deepEqual(h.steered,[])
});

test('interrupt stops the turn and runs its message first',async()=>{
 const h=host(),d=device(h);const run=h.begin('첫 요청');await d.poll();await d.add('나중');
 await d.queue.interrupt(d.room,{text:'지금'});await d.poll();
 assert.deepEqual(h.cancelled,[run]);assert.deepEqual(h.ran,['첫 요청','지금']);
 h.end();await d.poll();assert.deepEqual(h.ran,['첫 요청','지금','나중']);
 // The turn ends by itself first: nothing is stopped or lost.
 h.end();await d.poll();h.begin('또');await d.poll();h.end();
 await d.queue.interrupt(d.room,{text:'겹침'});await d.poll();
 assert.equal(h.cancelled.length,1);assert.equal(h.ran.at(-1),'겹침')
});

test('a lost request or reply never drops a message or runs it twice',async()=>{
 for(const lose of ['request','reply'])for(const restart of [false,true]){
  const h=host();let d=device(h);h.begin('첫 요청');await d.poll();await d.add('둘');await d.add('셋');
  h.end();await d.poll.call(d,h.lose=null);
  assert.deepEqual(h.ran,['첫 요청','둘']);
  h.end();d.room.rows=projectSessionRows(d.room,[],h.events.filter(e=>e.seq>d.room.seq));d.room.seq=h.events.length;d.room.run=null;
  h.lose=lose;await d.queue.advance(d.room);
  assert.deepEqual(d.list(),['셋'],'kept until confirmed');
  assert.equal(await d.queue.change(d.room.key,'edit',0,'바꿈'),null);
  assert.equal(await d.queue.change(d.room.key,'delete',0),null);
  if(restart)d=device(h,{disk:d.disk});
  h.lose=null;await d.poll();await d.poll();
  assert.deepEqual(h.ran,['첫 요청','둘','셋'],lose+restart);assert.deepEqual(d.list(),[])
 }
});

test('an id the host may have forgotten waits for the user',async()=>{
 const h=host(),d=device(h);h.begin('첫 요청');await d.poll();await d.add('다음');h.end();
 d.disk.get(d.room.key).items[0].sending=true;d.disk.get(d.room.key).items[0].sentAt=1e12-7*24*3600*1000;
 const later=device(h,{disk:d.disk});await later.poll();
 assert.deepEqual(h.ran,['첫 요청']);assert.deepEqual(later.list(),['다음'])
});

test('another device that got in first only delays the queue',async()=>{
 const h=host(),d=device(h);h.begin('첫 요청');await d.poll();await d.add('다음');
 h.end();h.active=null;
 d.room.rows=projectSessionRows(d.room,[],h.events.slice(d.room.seq));d.room.seq=h.events.length;d.room.run=null;
 h.begin('다른 기기');
 await d.queue.advance(d.room);
 assert.deepEqual(h.ran,['첫 요청','다른 기기']);assert.deepEqual(d.list(),['다음']);assert.equal(d.later.length,1);assert.deepEqual(d.notes,[]);
 await d.poll();h.end();await d.poll();
 assert.deepEqual(h.ran,['첫 요청','다른 기기','다음'])
});

test('two devices keep their own queues and each message runs once',async()=>{
 const h=host(),a=device(h),b=device(h);h.begin('첫 요청');await a.poll();await b.poll();
 await a.add('A');await b.add('B');h.end();
 await Promise.all([a.poll(),b.poll()]);
 for(let i=0;i<4;i++){if(h.active)h.end();await a.poll();await b.poll();for(const d of [a,b])for(const f of d.later.splice(0))f();await settle()}
 assert.deepEqual([...h.ran].sort(),['A','B','첫 요청'])
});

test('an instruction reaches the running turn or runs next, once',async()=>{
 const h=host(),d=device(h);const run=h.begin('첫 요청');await d.poll();await d.add('나중');
 await d.queue.steer(d.room,'하나');await d.queue.steer(d.room,'둘');await d.poll();
 assert.deepEqual(h.steered,['하나','둘']);
 const row=()=>d.room.turns.get(run);
 assert.deepEqual(row().steers.map(x=>x.status),['sent','sent']);
 h.emit(run,{steer:{id:row().steers[0].id,status:'delivered'}});h.emit(run,{steer:{id:row().steers[1].id,status:'returned'}});
 await d.poll();await d.poll();
 assert.deepEqual(d.list(),['둘','나중']);
 h.end();await d.poll();assert.deepEqual(h.ran,['첫 요청','둘']);
 h.end();await d.poll();assert.deepEqual(h.ran,['첫 요청','둘','나중'])
});

test('an instruction that came too late becomes the next message',async()=>{
 const h=host(),d=device(h);h.begin('첫 요청');await d.poll();h.end();
 await d.queue.steer(d.room,'늦음');await d.poll();
 assert.deepEqual(h.steered,[]);assert.deepEqual(h.ran,['첫 요청','늦음'])
});

test('an instruction whose reply was lost is confirmed, not repeated',async()=>{
 for(const lose of ['request','reply']){
  const h=host(),d=device(h);const run=h.begin('첫 요청');await d.poll();
  h.lose=lose;await d.queue.steer(d.room,'확인');
  const next=device(h,{disk:d.disk});h.lose=null;await next.poll();await next.poll();
  assert.deepEqual(h.steered,['확인'],lose);
  h.emit(run,{steer:{id:next.room.turns.get(run).steers[0].id,status:'delivered'}});await next.poll();
  h.end();await next.poll();
  assert.deepEqual(h.ran,['첫 요청']);assert.equal(next.disk.size,0)
 }
});

test('a cut off turn gives the instruction back without running it',async()=>{
 const h=host(),d=device(h);h.begin('첫 요청');await d.poll();await d.queue.steer(d.room,'중간');
 h.end('host_interrupted');await d.poll();await d.poll();
 assert.deepEqual(d.list(),['중간']);assert.deepEqual(h.ran,['첫 요청'])
});

test('a changed recipient, mode or attachment grant blocks the message',async()=>{
 const h=host(),d=device(h);h.begin('첫 요청');await d.poll();
 await d.add('다음',{refs:[{jpeg:'x'}],shots:{scope:'s1',start:1}});h.end();
 d.room.composer={...d.room.composer,mode:5};await d.poll();
 assert.deepEqual(h.ran,['첫 요청']);assert.match(d.queue.reason(d.room),/권한이 달라/);
 d.room.composer={...d.room.composer,mode:4};
 await d.queue.dropShots('p',new Set());
 assert.match(d.queue.reason(d.room),/첨부한 화면/);assert.ok(!JSON.stringify([...d.disk]).includes('jpeg'));
 await d.poll();assert.deepEqual(h.ran,['첫 요청'])
});

test('a refusal keeps the message and tells why',async()=>{
 const h=host(),d=device(h);h.begin('첫 요청');await d.poll();await d.add('다음');
 h.refuse='공유 권한이 없습니다.';h.end();await d.poll();await d.poll();
 assert.deepEqual(d.notes,['공유 권한이 없습니다.']);assert.deepEqual(d.list(),['다음']);
 h.refuse=null;await d.queue.advance(d.room,true);assert.deepEqual(h.ran,['첫 요청','다음'])
});

test('order changes, open editors and other conversations are respected',async()=>{
 const h=host(),d=device(h);h.begin('첫 요청');await d.poll();
 for(const x of ['a','b','c'])await d.add(x);
 await d.queue.change(d.room.key,'up',2);await d.queue.change(d.room.key,'edit',0,'A');await d.queue.change(d.room.key,'down',0);
 assert.deepEqual(d.list(),['c','A','b']);
 d.edit(true);h.end();await d.poll();assert.deepEqual(h.ran,['첫 요청']);
 d.edit(false);await d.poll();assert.deepEqual(h.ran,['첫 요청','c']);
 // Not on screen: the list of conversations moves it on.
 d.shown=false;h.end();await d.queue.tick([{...d.room,rows:undefined,turns:undefined,seq:0}],null);await settle();
 assert.deepEqual(h.ran,['첫 요청','c','A']);
 d.queue.setNotes('p/b/1',[{id:'n'}]);
 await d.queue.prune('p',new Set(['p/b/1']));
 assert.deepEqual(d.list(),[]);assert.deepEqual([...d.disk.keys()],['p/b/1'])
});

// A host that keeps requests, the way host/remote/requests.rs answers.
function keeper(){
 const h=host(),rows=new Map(),q={version:0,pause:null};
 const waiting=()=>[...rows.values()].filter(x=>x.state==='waiting').sort((a,b)=>a.rank-b.rank);
 const list=()=>({session:'a',version:q.version,pause:q.pause,held:false,items:waiting().map((x,i)=>({id:x.id,state:x.state,version:x.version,text:x.text,mine:true,...(i?{}:{reason:h.active?'active':undefined})}))});
 const bump=()=>{q.version++};
 h.run=()=>{const x=waiting()[0];if(!x||h.active||q.pause)return;x.state='running';h.active=x.id;h.ran.push(x.text);h.emit(x.id,{prompt:x.text,provider:'codex'});bump()};
 h.finish=()=>{const run=h.active;h.active=null;h.emit(run,{done:{result:{text:'ok'}}});if(rows.get(run))rows.get(run).state='done';bump();h.run()};
 h.rows=rows;h.q=q;h.list=list;h.bump=bump;h.asked=[];
 h.rpc=async(room,a)=>{
  await null;h.asked.push(structuredClone(a));
  if(h.lose==='request')throw OFF;
  if(a.op==='queueFirst'){
   if(h.older)throw '페어링과 공유 권한을 확인하세요.';
   assert.ok(a.create?.first);a={...a,op:'queue'}
  }
  // A host from before references knows neither the name nor the field.
  if(/Cited$/.test(a.action||'')){
   if(h.older)throw '페어링과 공유 권한을 확인하세요.';
   assert.ok(a.cites?.length);a={...a,action:a.action.slice(0,-5)}
  }else assert.ok(!a.cites,'it would run without them');
  if(a.op==='create'){h.made??=new Map();if(!h.made.has(a.id))h.made.set(a.id,'s'+h.made.size);if(h.lose==='reply')throw OFF;return {id:h.made.get(a.id)}}
  assert.equal(a.op,'queue','a kept request never goes as a turn');
  const x=rows.get(a.request);let r;
  if(a.action==='submit'||a.action==='submitQuestion'){
   const old=rows.get(a.id);
   if(old)r={id:a.id,state:old.state,queue:list()};
   else if(h.refuse)throw h.refuse;
   else if(!a.create&&a.composerRevision!==h.rev)throw '다른 기기에서 대화 설정이 바뀌었어요.';
   else if(a.age>6*86400)r={id:a.id,state:'unknown',queue:list()};
   else{
    rows.set(a.id,{id:a.id,state:'waiting',version:1,rank:rows.size,text:a.prompt});bump();h.run();
    r={id:a.id,state:rows.get(a.id).state,run:rows.get(a.id).state==='running'?a.id:undefined,queue:list()}
   }
   if(a.create){h.made??=new Map();if(!h.made.has(a.create.id))h.made.set(a.create.id,'s'+h.made.size);r.room={id:h.made.get(a.create.id)}}
  }else if(a.action==='cancel'){
   if(!x)rows.set(a.request,{id:a.request,state:'cancelled'});
   if(x&&(x.state!=='waiting'||a.version&&a.version!==x.version))r={conflict:true,queue:list()};
   else{if(x)x.state='cancelled';bump();r={ok:true,queue:list()}}
  }else if(a.action==='edit'){
   if(x.state!=='waiting'||x.version!==a.version)r={conflict:true,queue:list()};
   else{x.text=a.text;x.version++;bump();r={ok:true,queue:list()}}
  }else if(a.action==='move'){
   if(a.queue!==q.version)r={conflict:true,queue:list()};
   else{const o=waiting().filter(y=>y!==x),at=a.before?o.findIndex(y=>y.id===a.before):o.length;o.splice(at,0,x);o.forEach((y,i)=>{y.rank=i});bump();r={ok:true,queue:list()}}
  }else if(a.action==='resume'){q.pause=null;bump();h.run();r={ok:true,queue:list()}}
  if(h.lose==='reply')throw OFF;
  return structuredClone(r)
 };
 return h
}
const waitFor=list=>{const head=list.items[0];return head?list.pause?{reason:'멈춤',go:true}:{reason:'',go:false}:null};
function owner(h,options){
 const d=device(h,{...options,wait:waitFor});d.room.hosted=true;
 const poll=d.poll;d.poll=async()=>{await poll();if(!h.lose)d.queue.take(d.room.key,structuredClone(h.list()));await settle()};
 d.say=async(text,way)=>{await d.queue.send(d.room,{text},way);await settle()};
 return d
}

test('a shared claim is shown once and the following queued turn stays visible',async()=>{
 const h=keeper(),d=owner(h);await d.poll();
 const first={state:'window',id:'a',version:1,text:'배정 중'},next={state:'waiting',id:'b',version:1,text:'다음 지시'};
 const take=(version,items)=>d.queue.take(d.room.key,{...h.list(),version,items});
 take(10,[first,next]);
 assert.equal(d.queue.claimed(d.room.key)?.text,first.text);
 assert.deepEqual(d.list(),[next.text]);
 take(11,[{...first,state:'waiting',reason:'window'},next]);
 assert.equal(d.queue.claimed(d.room.key),undefined);
 assert.deepEqual(d.list(),[first.text,next.text]);
 take(10,[first,next]);assert.equal(d.queue.claimed(d.room.key),undefined,'stale claim ignored');
 take(12,[]);assert.deepEqual(d.list(),[]);assert.equal(h.ran.length,0)
});
test('why a request waits names the computer it waits on',async()=>{
 const h=keeper(),told=[],d=device(h,{wait:(list,host)=>{told.push(host);return waitFor(list)}});
 Object.assign(d.room,{hosted:true,host:'맥북'});await d.poll();d.queue.take(d.room.key,structuredClone(h.list()));await settle();
 d.queue.status(d.room);assert.equal(told.at(-1),'맥북')
});
test('a host that keeps requests gets each one at once, in order',async()=>{
 const h=keeper(),d=owner(h);await d.poll();
 for(const x of ['하나','둘','셋'])await d.say(x);
 assert.deepEqual(h.ran,['하나']);assert.equal(d.disk.size,0,'nothing is left to this device');
 assert.deepEqual(d.list(),['둘','셋']);
 // This device is gone. The host goes on.
 h.finish();h.finish();assert.deepEqual(h.ran,['하나','둘','셋'])
});

test('written offline, restarted, first answer lost: three messages, each once',async()=>{
 const h=keeper(),d=owner(h);await d.poll();h.lose='request';await d.poll();
 for(const x of ['하나','둘','셋'])await d.say(x);
 for(const f of d.shows)f();
 assert.deepEqual(d.list(),['하나','둘','셋']);assert.equal(d.queue.status(d.room).reason,'연결되면 전송');
 const next=owner(h,{disk:d.disk});h.lose='reply';next.room.rows=[];await next.queue.advance(next.room);await settle();
 h.lose=null;await next.poll();await next.poll();
 assert.deepEqual(h.ran,['하나']);assert.deepEqual(next.list(),['둘','셋']);
 h.finish();h.finish();assert.deepEqual(h.ran,['하나','둘','셋']);assert.equal(next.disk.size,0)
});

test('what was picked is stored with the message offline and never joins a running turn',async()=>{
 const h=keeper(),d=owner(h);await d.poll();await d.say('실행');
 d.room.offline=true;d.room.run='r1';
 const item=await d.queue.send(d.room,{text:'이것만 정리',cites:['c1','c2']},'steer');
 assert.equal(item.way,'queue');assert.equal(item.target,undefined);
 assert.ok(JSON.stringify([...d.disk.values()]).includes('"cites":["c1","c2"]'),'a restart keeps them');
 const plain=await d.queue.send(d.room,{text:'그냥',cites:[]},'queue');
 assert.ok(!('cites' in plain),'an older host sees the request it always saw')
});

test('a host that would drop references gets nothing, and the message stays',async()=>{
 const h=keeper(),d=owner(h);d.room=away;
 await d.queue.begin(away,{text:'이 줄 설명',cites:['c1']});
 const next=later(h,d.disk);await next.queue.ready;
 // Not known yet: it neither goes nor fails.
 h.cites=undefined;await next.queue.advance(next.room);await settle();
 assert.deepEqual(h.asked,[]);assert.ok(!next.queue.items('p/new/0')[0].failed);
 h.cites=false;await next.queue.advance(next.room);await settle();
 assert.deepEqual(h.asked,[]);assert.deepEqual(h.ran,[]);
 const [item]=next.queue.items('p/new/0');
 assert.match(item.failed,/업데이트/);assert.deepEqual(item.cites,['c1'],'it can be taken back with them')
});

test('the first mode, model and plan survive offline storage and a lost reply without a second run',async()=>{
 const first={mode:2,plan:true,model:'haiku'};
 for(const legacy of [false,true]){
  const h=keeper(),d=owner(h);h.older=legacy;d.room={...away,first};
  await d.queue.begin(d.room,{text:'첫 요청'});
  let next=later(h,d.disk);await next.queue.ready;
  if(!legacy)h.lose='reply';
  await next.queue.advance(next.room);await settle();
  h.lose=null;next=later(h,next.disk);await next.queue.ready;
  await next.queue.advance(next.room);await settle();
  assert.ok(h.asked.length);
  for(const a of h.asked){assert.equal(a.op,'queueFirst');assert.deepEqual(a.create.first,first)}
  assert.deepEqual(h.ran,legacy?[]:['첫 요청'])
 }
});

test('a first message with references is made once when its answer is lost',async()=>{
 const h=keeper(),d=owner(h);h.cites=true;d.room=away;
 await d.queue.begin(away,{text:'이 줄 설명',cites:['c1']});
 let next=later(h,d.disk);await next.queue.ready;
 h.lose='request';await next.queue.advance(next.room);await settle();
 h.lose=null;next=later(h,next.disk);await next.queue.ready;
 await next.queue.advance(next.room);await settle();
 assert.equal(h.made.size,1);assert.deepEqual(h.ran,['이 줄 설명']);assert.equal(next.disk.size,0)
});

test('a host that went back to an older version runs nothing without its references',async()=>{
 // The list still says that it knows them.
 for(const asked of [false,true]){
  const h=keeper(),d=owner(h);h.cites=true;d.room=away;
  await d.queue.begin(away,{text:'이 줄 설명',cites:['c1']});await d.say('다음');
  let next=later(h,d.disk);await next.queue.ready;
  // The first answer was lost: it may have run before the host was replaced.
  if(asked){h.lose='request';await next.queue.advance(next.room);await settle();h.lose=null;next=later(h,next.disk);await next.queue.ready}
  h.older=true;
  for(let i=0;i<2;i++){await next.queue.advance(next.room);await settle()}
  assert.deepEqual(h.ran,[]);
  const [item]=next.queue.items('p/new/0');
  assert.deepEqual([item.text,item.cites],['이 줄 설명',['c1']]);
  if(asked)assert.ok(item.unsure&&!item.failed,'only the user can tell');
  else assert.match(item.failed,/버전/);
  assert.ok(h.asked.every(a=>a.action!=='submit'),'never as an ordinary message')
 }
 // What names none goes to that host as it always did.
 const h=keeper(),d=owner(h);h.older=true;await d.poll();await d.say('그냥');assert.deepEqual(h.ran,['그냥'])
});

test('a first message that is stored already is not stored again',async()=>{
 const h=keeper(),d=owner(h);d.room=away;let cleared=0;
 const first={id:'11111111-1111-8111-8111-111111111111',text:'첫 지시'};
 await d.queue.begin(away,first,()=>cleared++);
 const next=later(h,d.disk);await next.queue.ready;
 await next.queue.begin(away,first,()=>cleared++);
 assert.equal(cleared,2);assert.equal(next.queue.items('p/new/0').length,1)
});

test('one that has not reached the host is not hidden behind those that have',async()=>{
 const h=keeper(),d=owner(h);await d.poll();await d.say('실행');await d.say('받음');
 assert.deepEqual({...d.queue.status(d.room)},{reason:'',go:false});
 h.lose='request';await d.poll();d.room.offline=true;await d.say('여기만');for(const f of d.shows)f();
 assert.deepEqual(d.list(),['받음','여기만']);
 assert.deepEqual({...d.queue.status(d.room)},{reason:'1건 연결되면 전송',go:false});
 h.lose=null;d.room.offline=false;await d.poll();await d.queue.advance(d.room);await settle();
 assert.deepEqual({...d.queue.status(d.room)},{reason:'',go:false});
 h.finish();h.finish();assert.deepEqual(h.ran,['실행','받음','여기만'])
});

test('the host names a message before its answer arrives: one row',async()=>{
 const h=keeper(),d=owner(h);await d.poll();await d.say('실행');
 const rpc=h.rpc;let open;h.rpc=async(...a)=>{const r=await rpc(...a);if(a[1].action==='submit')await new Promise(f=>open=f);return r};
 await d.say('다음');for(const f of d.shows)f();
 d.queue.take(d.room.key,structuredClone(h.list()));
 assert.deepEqual(d.list(),['다음']);
 open();await settle();assert.deepEqual(d.list(),['다음']);assert.equal(d.disk.size,0)
});

test('taken back while it is on its way, it never runs',async()=>{
 for(const lose of ['request','reply']){
  const h=keeper(),d=owner(h);await d.poll();h.begin('다른 실행');h.lose=lose;await d.say('취소');for(const f of d.shows)f();
  const id=h.asked.at(-1).id;
  assert.equal(await d.queue.act(d.room,'delete',0),true);
  assert.equal(d.queue.status(d.room).reason,'취소 확인 중');
  const next=owner(h,{disk:d.disk});h.lose=null;await next.poll();await next.poll();
  assert.equal(h.rows.get(id).state,'cancelled');assert.deepEqual(next.list(),[]);
  h.end();h.run();assert.deepEqual(h.ran,['다른 실행'],lose)
 }
});

test('an older window finds no message that was taken back, and it is cancelled later',async()=>{
 for(const older of ['reads','clears'])for(const key of ['p/a/1','p/a/0']){
  const h=keeper(),d=owner(h,{key});await d.poll();h.lose='request';
  await d.say('취소할 말');await d.say('남는 말');for(const f of d.shows)f();
  const [gone,kept]=d.queue.items(key);
  assert.equal(await d.queue.act(d.room,'delete',0),true);
  // v0.4.2 sends the first of these that is marked as sent, whatever else it
  // says. A name with a prefix is no conversation of its computers to it.
  const seen=[...d.disk].filter(([name])=>name.startsWith('p/')).flatMap(([,row])=>row.items);
  assert.deepEqual(seen.map(x=>[x.text,!!x.sending]),[['남는 말',false]]);
  if(older==='clears')d.disk.delete(key);
  const next=owner(h,{disk:d.disk,key});await next.queue.ready;
  assert.deepEqual(next.list(),older==='reads'?['취소할 말','남는 말']:['취소할 말']);
  h.lose=null;h.asked.length=0;await next.poll();await next.poll();
  assert.deepEqual([h.asked[0].action,h.asked[0].request],['cancel',gone.id]);
  assert.deepEqual(h.ran,older==='reads'?['남는 말']:[]);assert.equal(h.rows.has(kept.id),older==='reads');
  assert.equal(next.disk.size,0)
 }
});

test('an older window finds no message that it would send without its references or links',async()=>{
 for(const extra of [{cites:['c1']},{needs:[{request:'r1',stage:'applied',goal:1}]}]){
  const h=keeper(),d=owner(h);await d.poll();h.lose='request';
  await d.say('먼저');await d.queue.send(d.room,{text:'딸린 말',...extra});await settle();await d.say('나중');for(const f of d.shows)f();
  const seen=[...d.disk].filter(([name])=>name.startsWith('p/')).flatMap(([,row])=>row.items.map(x=>x.text));
  assert.deepEqual(seen,['먼저']);
  // It sent the first one, and wrote its list without it.
  d.disk.delete('p/a/1');
  const next=owner(h,{disk:d.disk});await next.queue.ready;
  assert.deepEqual(next.list(),['딸린 말','나중']);
  const [kept]=next.queue.items('p/a/1');assert.deepEqual({cites:kept.cites,needs:kept.needs},{cites:undefined,needs:undefined,...extra});
  const both=owner(h,{disk:new Map([...d.disk,['p/a/1',{items:[{id:'old',text:'이전 창의 말',refs:[],shots:null,scope:{}}],steers:[],notes:[],after:null,stopped:null}]])});
  await both.queue.ready;assert.deepEqual(both.list(),['이전 창의 말','딸린 말','나중'])
 }
});

test('one that started before it was taken back is told, not stopped',async()=>{
 const h=keeper(),d=owner(h);await d.poll();h.lose='reply';await d.say('이미 시작');for(const f of d.shows)f();
 await d.queue.act(d.room,'delete',0);h.lose=null;await d.poll();await d.poll();
 assert.deepEqual(h.ran,['이미 시작']);assert.deepEqual(h.cancelled,[]);assert.match(d.notes.at(-1),/이미 시작/);assert.equal(d.disk.size,0)
});

test('an unconfirmed message over six days old is only asked about',async()=>{
 const h=keeper(),d=owner(h);await d.poll();h.lose='request';await d.say('오래됨');
 const row=d.disk.get(d.room.key).items[0],id=row.id;row.sentAt-=7*86400e3;h.lose=null;
 const next=owner(h,{disk:d.disk});await next.poll();await next.poll();
 assert.deepEqual(h.ran,[]);assert.equal(next.disk.get(next.room.key).items[0].id,id);assert.equal(next.queue.status(next.room).go,true);
 await next.queue.advance(next.room,true);await settle();
 assert.deepEqual(h.ran,['오래됨']);assert.ok(!h.rows.has(id))
});

test('one the host did take before that long is not sent again',async()=>{
 const h=keeper(),d=owner(h);await d.poll();h.lose='reply';await d.say('이미 받음');h.lose=null;h.finish();
 d.disk.get(d.room.key).items[0].sentAt-=7*86400e3;
 const next=owner(h,{disk:d.disk});await next.poll();
 assert.deepEqual(h.ran,['이미 받음']);assert.equal(next.disk.size,0)
});

test('a refusal holds what follows and keeps its id',async()=>{
 const h=keeper(),d=owner(h);await d.poll();h.rev='v2';await d.say('첫째');await d.say('둘째');for(const f of d.shows)f();
 assert.deepEqual(h.ran,[]);assert.match(d.queue.status(d.room).reason,/설정이 바뀌었어요/);
 const id=d.queue.items(d.room.key)[0].id;d.room.composer.rev='v2';
 await d.queue.advance(d.room,true);await settle();
 assert.equal(h.active,id);assert.deepEqual(h.ran,['첫째'])
});

test('a paired question stays read-only with the same id after a lost reply and restart',async()=>{
 const h=keeper(),d=owner(h);await d.poll();h.lose='reply';
 await d.queue.send(d.room,{text:'어디까지 됐어?',ask:true});await settle();
 h.lose=null;const next=owner(h,{disk:d.disk});await next.poll();await settle();
 assert.ok(h.asked.length);assert.ok(h.asked.every(a=>a.action!=='submit'));
 assert.equal(new Set(h.asked.filter(a=>a.action==='submitQuestion').map(a=>a.id)).size,1);
 assert.deepEqual(h.ran,['어디까지 됐어?'])
});
for(const [key,value] of [['model','other'],['effort','high'],['plan',true],['mode',2]])test('paired retry holds a changed '+key+' until restored',async()=>{
 const h=keeper(),d=owner(h);await d.poll();
 h.refuse='접수 거절';await d.say('다음 작업');h.refuse=null;
 const original=d.room.composer,[first]=h.asked;
 h.rev='v2';d.room.composer={...original,rev:h.rev,[key]:value};
 await d.queue.advance(d.room,true);await settle();
 assert.equal(h.asked.length,1);
 assert.deepEqual(h.ran,[]);
 assert.deepEqual(d.list(),['다음 작업']);
 assert.equal(d.disk.get(d.room.key).items[0].scope[key],original[key]);
 h.rev='v3';d.room.composer={...original,rev:h.rev};
 await d.queue.advance(d.room,true);await settle();
 assert.equal(h.active,first.id);assert.deepEqual(h.ran,['다음 작업'])
});
for(const way of ['queue','steer','interrupt'])test('paired retry keeps '+way+' and its conditions',async()=>{
 const h=keeper(),d=owner(h);await d.poll();
 if(way!=='queue')d.room.run='r0';
 const needs=way==='queue'?[{request:'before',stage:'applied',goal:2}]:undefined;
 h.refuse='접수 거절';await d.queue.send(d.room,{text:'다음 작업',needs},way);await settle();
 h.refuse=null;await d.queue.advance(d.room,true);await settle();
 assert.equal(h.asked.length,2);
 const [a,b]=h.asked;
 assert.deepEqual([a.needs,a.way,a.target],[needs,way,way==='queue'?undefined:'r0']);
 assert.deepEqual(b,a);
 assert.deepEqual(h.ran,['다음 작업'])
});
test('a refused paired request keeps its age and only explicit resending gets another id',async()=>{
 const h=keeper(),d=owner(h);await d.poll();
 h.refuse='접수 거절';await d.say('확인 필요');h.refuse=null;
 const first=h.asked[0];
 d.at(1e12+7*86400e3);
 await d.queue.advance(d.room,true);await settle();
 assert.equal(h.asked[1].id,first.id);assert.deepEqual(h.ran,[]);
 assert.equal(d.disk.get(d.room.key).items[0].unsure,true);
 await d.queue.advance(d.room,true);await settle();
 assert.notEqual(h.active,first.id);assert.deepEqual(h.ran,['확인 필요'])
});

test('what an older version left moves over once, or waits for the user',async()=>{
 const h=keeper(),old=device(h);old.room.rows=[];h.begin('실행');await old.poll();await old.add('가');await old.add('나');
 const next=owner(h,{disk:old.disk});await next.poll();
 assert.deepEqual(h.asked.map(a=>a.prompt),['가','나']);h.finish();h.finish();
 assert.deepEqual(h.ran,['실행','가','나']);
 // Held after a failure: still held.
 const g=keeper(),held=device(g);held.room.rows=[];g.begin('실행');await held.poll();await held.add('보류');g.end('실패');
 held.disk.get(held.room.key).after=null;
 const after=owner(g,{disk:held.disk});await after.poll();
 assert.deepEqual(g.ran,['실행']);assert.equal(after.queue.status(after.room).go,true);
 await after.queue.advance(after.room,true);await settle();assert.deepEqual(g.ran,['실행','보류'])
});

test('two devices see one order, and the late edit is told',async()=>{
 const h=keeper(),a=owner(h),b=owner(h);await a.poll();await b.poll();
 await a.say('실행');await a.say('가');await b.say('나');await a.poll();await b.poll();
 assert.deepEqual(a.list(),['가','나']);assert.deepEqual(b.list(),['가','나']);
 assert.equal(await b.queue.act(b.room,'up',1),true);
 assert.equal(await a.queue.act(a.room,'down',0),false);assert.match(a.notes.at(-1),/변경됐어요/);
 assert.deepEqual(a.list(),['나','가']);
 assert.equal(await a.queue.act(a.room,'edit',1,'가!'),true);
 assert.equal(await b.queue.act(b.room,'edit',1,'늦음'),false);
 h.finish();h.finish();assert.deepEqual(h.ran,['실행','나','가!'])
});

test('a stopped queue goes on only when the user says so',async()=>{
 const h=keeper(),d=owner(h);await d.poll();await d.say('실행');await d.say('다음');h.q.pause='stopped';h.finish();await d.poll();await d.poll();
 assert.deepEqual(h.ran,['실행']);assert.equal(d.queue.status(d.room).go,true);
 await d.queue.advance(d.room,true);assert.deepEqual(h.ran,['실행','다음'])
});

test('joining or stopping a turn names the turn it was meant for',async()=>{
 const h=keeper(),d=owner(h);await d.poll();await d.say('실행');await d.poll();const run=h.active;
 await d.say('바로','steer');await d.say('먼저','interrupt');
 assert.deepEqual(h.asked.slice(-2).map(a=>[a.way,a.target]),[['steer',run],['interrupt',run]])
});

test('a full disk keeps the draft for such a host too',async()=>{
 const h=keeper(),d=owner(h);await d.poll();d.full=true;
 await assert.rejects(d.queue.send(d.room,{text:'x'},'queue',()=>assert.fail('draft cleared')),/저장/);
 await settle();assert.deepEqual(h.asked,[]);assert.deepEqual(d.list(),[])
});

const away={key:'p/new/0',peer:'p',id:'new',start:0,session:true,unmade:true,target:'t',provider:'codex',hosted:true,offline:true};
function later(h,disk){const d=owner(h,{disk,key:'p/new/0'});d.room={...away,rows:[],offline:false};return d}
test('a conversation written offline is made once, with its messages in order',async()=>{
 for(const lose of [null,'request','reply']){
  const h=keeper(),d=owner(h);d.room=away;let cleared=0;
  await d.queue.begin(away,{text:'첫째'},()=>cleared++);await d.say('둘째');await d.say('셋째');
  assert.equal(cleared,1);assert.deepEqual(h.asked,[]);
  assert.ok(![...d.disk.keys()].some(k=>k.startsWith('p/')),'an older version would delete it');
  // Restart, and the first answer can get lost.
  let next=later(h,d.disk);await next.queue.ready;
  assert.deepEqual(next.queue.unmade('p').map(r=>r.id),['new']);
  await next.queue.prune('p',new Set());
  if(lose){h.lose=lose;await next.queue.advance(next.room);await settle();h.lose=null;next=later(h,next.disk)}
  await next.queue.advance(next.room);await settle();
  assert.equal(h.made.size,1);assert.deepEqual(next.moved,['p/new/0','p/s0/1']);
  assert.equal(next.accepted.text,'첫째');
  assert.ok(next.accepted.id&&!('refs' in next.accepted)&&!('shots' in next.accepted));
  h.finish();h.finish();h.finish();assert.deepEqual(h.ran,['첫째','둘째','셋째'],String(lose));
  assert.equal(next.disk.size,0);assert.deepEqual(next.queue.unmade('p'),[])
 }
});
test('without its first message a conversation does not start by itself',async()=>{
 const h=keeper(),d=owner(h);d.room=away;await d.queue.begin(away,{text:'첫째'},()=>{});await d.say('둘째');for(const f of d.shows)f();
 await d.queue.act(d.room,'delete',0);
 const next=later(h,d.disk);await next.queue.advance(next.room);await settle();
 assert.deepEqual(h.asked,[]);assert.equal(next.queue.status(next.room).go,true);
 await next.queue.advance(next.room,true);await settle();assert.deepEqual(h.ran,['둘째'])
});
test('a first message taken back after an unclear send never runs',async()=>{
 const h=keeper(),d=owner(h);d.room=away;await d.queue.begin(away,{text:'첫째'},()=>{});
 const next=later(h,d.disk);h.lose='request';await next.queue.advance(next.room);await settle();
 const id=next.disk.get('new:p/new/0').items[0].id;
 await next.queue.act({...next.room,offline:true},'delete',0);h.lose=null;
 const last=later(h,next.disk);await last.queue.advance(last.room);await settle();
 assert.equal(h.rows.get(id).state,'cancelled');assert.deepEqual(h.ran,[]);assert.equal(last.disk.size,0)
});

// docs/45: what could not be stored has not happened.
async function apart(texts,more={}){
 const h=keeper(),d=owner(h);await d.poll();d.room.offline=true;
 for(const text of texts){await d.queue.send(d.room,{text,...more[text]});await settle()}
 for(const f of d.shows)f();
 return {h,d}
}
const later2=(h,d)=>owner(h,{disk:d.disk});
async function runAll(h,d){await d.poll();for(let i=0;i<6;i++){if(h.active)h.finish();await d.poll()}return h.ran}
for(const [op,at,text] of [['delete',0],['edit',1,'고침'],['up',1],['down',0],['restore',1]])test('a change that could not be stored did not happen: '+op,async()=>{
 const {h,d}=await apart(['하나','둘','셋']);d.full=true;
 assert.equal(await d.queue.act(d.room,op,at,text),false);
 assert.deepEqual(d.list(),['하나','둘','셋']);
 assert.match(d.notes.at(-1),/저장하지 못했어요/);assert.match(d.queue.status(d.room).reason,/저장하지 못했어요/);
 assert.deepEqual(await runAll(h,later2(h,d)),['하나','둘','셋'],'what a restart runs is what was shown');
 // The same action works once there is room, and the notice goes.
 const again=await apart(['하나','둘','셋']);again.d.full=true;await again.d.queue.act(again.d.room,op,at,text);
 again.d.full=false;assert.equal(await again.d.queue.act(again.d.room,op,at,text),true);
 assert.equal(again.d.queue.status(again.d.room).reason,'연결되면 전송');
 const shown=again.d.list();assert.notDeepEqual(shown,['하나','둘','셋']);
 assert.deepEqual(await runAll(again.h,later2(again.h,again.d)),shown)
});
test('taking back a message that may have arrived needs to be stored first',async()=>{
 const h=keeper(),d=owner(h);await d.poll();h.lose='request';await d.say('하나');for(const f of d.shows)f();
 d.full=true;assert.equal(await d.queue.act(d.room,'delete',0),false);
 assert.deepEqual(d.list(),['하나']);assert.notEqual(d.queue.status(d.room).reason,'취소 확인 중');
 h.lose=null;assert.deepEqual(await runAll(h,later2(h,d)),['하나']);
 // Stored, it holds after a restart too, before anything else is asked.
 const g=keeper(),e=owner(g);await e.poll();g.lose='request';await e.say('하나');for(const f of e.shows)f();
 assert.equal(await e.queue.act(e.room,'delete',0),true);g.lose=null;g.asked.length=0;
 assert.deepEqual(await runAll(g,later2(g,e)),[]);assert.equal(g.asked[0].action,'cancel')
});
test('trying again under a new id is stored before it is sent',async()=>{
 const h=keeper(),d=owner(h);await d.poll();h.lose='request';await d.say('하나');h.lose=null;d.at(1e12+7*86400e3);
 const next=later2(h,d);next.at(1e12+7*86400e3);await next.poll();for(const f of d.shows)f();
 assert.deepEqual(h.ran,[]);assert.equal(next.queue.status(next.room).go,true);
 next.full=true;h.asked.length=0;await next.queue.advance(next.room,true);await settle();
 assert.deepEqual(h.ran,[]);assert.equal(h.asked.some(a=>a.action==='submit'),false);
 next.full=false;await next.queue.advance(next.room,true);await settle();assert.deepEqual(h.ran,['하나'])
});
test('a slow save neither loses what follows nor brings back what was before',async()=>{
 const {h,d}=await apart(['하나','둘']);const gates=[];d.slow=()=>new Promise(r=>gates.push(r));
 const edit=d.queue.act(d.room,'edit',0,'하나!'),move=d.queue.act(d.room,'down',0),third=d.queue.send(d.room,{text:'셋'});
 await settle();
 assert.deepEqual(d.list(),['하나','둘'],'nothing counts before it is stored');
 await assert.rejects(d.queue.send(d.room,{text:'셋'}),/저장 중/);
 while(gates.length){gates.shift()();await settle()}
 assert.equal(await edit,true);assert.equal(await move,true);await third;d.slow=null;for(const f of d.shows)f();
 assert.deepEqual(d.list(),['둘','하나!','셋']);
 assert.deepEqual(await runAll(h,later2(h,d)),['둘','하나!','셋'])
});
test('a failed change does not take a newer message with it',async()=>{
 const {h,d}=await apart(['하나','둘']);let n=0;
 d.slow=async()=>{d.full=++n===1};
 const [gone]=await Promise.all([d.queue.act(d.room,'delete',0),d.queue.send(d.room,{text:'셋'})]);for(const f of d.shows)f();
 assert.equal(gone,false);assert.deepEqual(d.list(),['하나','둘','셋']);
 assert.deepEqual(await runAll(h,later2(h,d)),['하나','둘','셋'])
});
test('an edit and a deletion at once end in one of them',async()=>{
 const {h,d}=await apart(['하나','둘']);
 assert.deepEqual(await Promise.all([d.queue.act(d.room,'delete',0),d.queue.act(d.room,'edit',0,'늦음')]),[true,false]);
 assert.deepEqual(d.list(),['둘']);assert.deepEqual(await runAll(h,later2(h,d)),['둘'])
});
test('reordering while the connection returns runs what is shown',async()=>{
 const {h,d}=await apart(['하나','둘','셋']);
 const move=d.queue.act(d.room,'down',0);await Promise.all([move,runAll(h,d)]);
 assert.deepEqual([...h.ran].sort(),['둘','셋','하나'].sort());assert.equal(new Set(h.ran).size,3);
 assert.deepEqual(h.ran,await move?['둘','하나','셋']:['하나','둘','셋'])
});
test('an edited message keeps its screens, and loses none to a failed save',async()=>{
 const shots={refs:[{jpeg:'x',browserImage:true}],shots:{scope:'s1',start:1}},{d}=await apart(['화면'],{화면:shots});
 for(const full of [true,false]){
  d.full=full;assert.equal(await d.queue.act(d.room,'edit',0,'고침'),!full);
  const [item]=d.queue.items(d.room.key);
  assert.equal(item.text,full?'화면':'고침');assert.deepEqual([item.refs,item.shots],[shots.refs,shots.shots]);
  assert.deepEqual([...d.disk.values()][0].items[0].refs,shots.refs)
 }
});
test('storage that did not open is read before anything is written',async()=>{
 const {h,d}=await apart(['하나']),next=owner(h,{disk:d.disk,closed:true});
 await next.queue.ready;next.room.offline=true;
 await assert.rejects(next.queue.send(next.room,{text:'둘'}),/저장하지 못했어요/);
 next.closed=false;await next.queue.send(next.room,{text:'둘'});for(const f of next.shows)f();
 assert.deepEqual(next.list(),['하나','둘'])
});
test('a refused first message keeps the conversation that is not made yet',async()=>{
 const h=keeper(),d=owner(h);d.room=away;await d.queue.begin(away,{text:'첫째'},()=>{});await d.say('둘째');
 const next=later(h,d.disk);h.refuse='공유 권한이 없습니다.';await next.queue.advance(next.room);await settle();
 const left=later(h,next.disk);await left.queue.ready;assert.deepEqual(left.list(),['첫째','둘째']);
 await left.queue.prune('p',new Set());assert.equal(left.queue.unmade('p').length,1);
 await left.queue.prune('p',new Set(),true);assert.equal(left.disk.size,0,'gone with the pairing')
});

// The app ends at one point of the way from the temporary conversation to
// the real one, and is opened again. Everything runs once and in order.
const points={accepted:'the host has the first message, no answer yet',named:'the real id is known',before:'before the save',during:'during the save, not completed',
 saved:'the save completed, unknown to the app',removed:'after the old list went',asking:'a follow-up is on its way',asked:'a follow-up arrived, no answer yet'};
for(const [point,why] of Object.entries(points))test('killed when '+why,async()=>{
 const h=keeper(),d=owner(h);d.room={...away,name:'이름',composer:{model:'m',mode:4,plan:false}};
 const shot={refs:[{jpeg:'x',browserImage:true}],shots:{scope:'s1',start:1}};
 await d.queue.begin(d.room,{text:'one'},()=>{});await d.queue.send(d.room,{text:'two',...shot});await d.queue.send(d.room,{text:'three'});await settle();
 const wrote=structuredClone([...d.disk.values()][0].items.slice(1));let kept;
 assert.deepEqual(wrote[0].scope,{provider:'codex',mode:4,plan:false,model:'m'});
 const next=later(h,d.disk),never=new Promise(()=>{}),rpc=h.rpc;let dead=false,submits=0;
 const die=()=>{dead=true;return never};
 h.rpc=async(room,a)=>{
  if(dead)return never;
  const n=a.action==='submit'?++submits:0;
  if(n===2&&point==='asking')return die();
  const reply=await rpc(room,a);
  return n===1&&point==='accepted'||n===2&&point==='asked'?die():reply
 };
 next.slow=async rows=>{
  if(dead)return never;
  if(!rows.some(([k,v])=>k==='p/s0/1'&&v?.items.length===2))return;
  kept??=rows[0][1].items;
  if(point==='named'||point==='before'||point==='during')return die();
  if(point==='saved'||point==='removed'){for(const [k,v] of rows)v?next.disk.set(k,v):next.disk.delete(k);return die()}
 };
 next.queue.advance(next.room);await settle();assert.equal(dead,true,'reached');
 h.rpc=rpc;
 // Opened again: the temporary conversation if it is still there, the real one too.
 const temp=later(h,next.disk);await temp.queue.ready;
 if(temp.queue.unmade('p').length){assert.deepEqual(temp.list(),['one','two','three']);await temp.queue.advance(temp.room);await settle()}
 const real=owner(h,{disk:temp.disk,key:'p/s0/1'});real.room.id='s0';
 await real.poll();for(let i=0;i<4;i++){if(h.active)h.finish();await real.poll()}
 assert.deepEqual(h.ran,['one','two','three']);assert.equal(h.made.size,1);assert.equal(real.disk.size,0);
 if(kept)assert.deepEqual(kept,wrote,'text, screens, recipient and order as they were written');
 for(const text of ['one','two','three'])assert.equal(new Set(h.asked.filter(a=>a.prompt===text).map(a=>a.id)).size,1,'the same request each time')
});
test('messages written in the real conversation meanwhile are kept behind',async()=>{
 const h=keeper(),d=owner(h);d.room=away;await d.queue.begin(away,{text:'one'},()=>{});await d.say('two');
 const next=later(h,d.disk);next.full=false;let n=0;
 next.slow=async rows=>{next.full=rows.some(([k])=>k==='p/s0/1')&&++n===1};
 await next.queue.advance(next.room);await settle();next.slow=null;next.full=false;
 assert.equal(next.moved,undefined);assert.deepEqual(next.list(),['one','two']);
 const real={...next.room,unmade:false,key:'p/s0/1',id:'s0',offline:true};await next.queue.send(real,{text:'three'});
 next.at(1e12+5000);await next.queue.advance(next.room);await settle();
 assert.deepEqual(next.moved,['p/new/0','p/s0/1']);assert.equal(h.made.size,1);
 for(let i=0;i<4;i++)if(h.active)h.finish();
 assert.deepEqual(h.ran,['one','two','three']);assert.equal(next.disk.size,0);
 // A late send from the old view goes to the conversation it became.
 await next.queue.send({...away},{text:'four'});await settle();for(let i=0;i<2;i++)if(h.active)h.finish();
 assert.deepEqual(h.ran.at(-1),'four');assert.equal(h.made.size,1)
});

// The storage did not open at the start and does later. Everything in it
// comes back once, whatever else is being stored at that moment.
const room=(d,id,peer='p')=>({...d.room,key:peer+'/'+id+'/1',peer,id,offline:true});
const texts=(d,key)=>(d.disk.get(key)?.items||[]).map(x=>x.text);
async function reopened(written,more){
 const {h,d}=await apart(written,more),next=owner(h,{disk:d.disk,closed:true});
 await next.queue.ready;next.room.offline=true;next.closed=false;next.loads=0;
 return {h,d,next,shown(){for(const f of next.shows.splice(0))f();return next.list()}}
}
for(const count of [2,5,8])test(count+' conversations that store at once bring the list back once',async()=>{
 const {h,next,shown}=await reopened(['original']),others=Array.from({length:count-1},(_,i)=>room(next,'b'+i));
 await Promise.all([next.queue.send(next.room,{text:'a2'}),...others.map((r,i)=>next.queue.send(r,{text:'b'+i}))]);
 assert.equal(next.loads,1);
 assert.deepEqual(shown(),['original','a2']);assert.deepEqual(texts(next,'p/a/1'),['original','a2']);
 others.forEach((r,i)=>assert.deepEqual([next.queue.items(r.key).map(x=>x.text),texts(next,r.key)],[['b'+i],['b'+i]]));
 const again=later2(h,next);await again.queue.ready;assert.deepEqual(again.list(),['original','a2']);
 assert.deepEqual(await runAll(h,again),['original','a2'])
});
test('messages one after another follow what came back',async()=>{
 const {h,next,shown}=await reopened(['original']);
 const other=next.queue.send(room(next,'b'),{text:'b1'});
 for(const text of ['a2','a3','a4'])await next.queue.send(next.room,{text});
 await other;assert.deepEqual(shown(),['original','a2','a3','a4']);
 assert.deepEqual(await runAll(h,later2(h,next)),['original','a2','a3','a4'])
});
// A second read that began before the change must not bring back what was.
for(const [op,at,text,want] of [['edit',0,'고침',['고침','둘','새']],['delete',0,null,['둘','새']],['down',0,null,['둘','하나','새']]])test('changed while the storage is read for another conversation: '+op,async()=>{
 const {h,next,shown}=await reopened(['하나','둘']);let release;
 next.reading=n=>n>1?new Promise(r=>release=r):null;
 const own=next.queue.send(next.room,{text:'새'}),other=next.queue.send(room(next,'b'),{text:'b1'});
 await own;shown();assert.equal(await next.queue.act(next.room,op,at,text),true);
 release?.();await other;await settle();
 assert.deepEqual(shown(),want);assert.deepEqual(texts(next,'p/a/1'),want);
 assert.deepEqual(await runAll(h,later2(h,next)),want)
});
test('screens, recipient and ids come back as they were written',async()=>{
 const shot={refs:[{jpeg:'x',browserImage:true}],shots:{scope:'s1',start:1}};
 const {d,next}=await reopened(['화면','글'],{화면:shot}),before=structuredClone(d.disk.get('p/a/1').items);
 await Promise.all([next.queue.send(next.room,{text:'새'}),next.queue.send(room(next,'b'),{text:'b1'})]);
 assert.deepEqual(next.disk.get('p/a/1').items.slice(0,2),before)
});
test('a conversation that is not made yet comes back next to a real one',async()=>{
 const {h,d}=await apart(['original']),temp={...away};
 await d.queue.begin(temp,{text:'첫째'},()=>{});
 const next=owner(h,{disk:d.disk,closed:true});await next.queue.ready;next.closed=false;next.room.offline=true;
 await Promise.all([next.queue.send(next.room,{text:'a2'}),next.queue.send({...temp,offline:true},{text:'둘째'})]);
 assert.deepEqual(texts(next,'p/a/1'),['original','a2']);assert.deepEqual(texts(next,'new:p/new/0'),['첫째','둘째']);
 const last=later(h,next.disk);await last.queue.ready;assert.equal(last.queue.unmade('p').length,1);
 await last.queue.advance(last.room);await settle();for(let i=0;i<3;i++)if(h.active)h.finish();
 assert.deepEqual(h.ran,['첫째','둘째']);assert.equal(h.made.size,1)
});
test('a read that fails again loses nothing and can be repeated',async()=>{
 const {h,next,shown}=await reopened(['original']);next.closed=true;
 for(let i=0;i<2;i++)for(const x of await Promise.allSettled([next.queue.send(next.room,{text:'a2'}),next.queue.send(room(next,'b'),{text:'b1'})]))assert.match(String(x.reason),/저장하지 못했어요/);
 assert.deepEqual(texts(next,'p/a/1'),['original']);
 next.closed=false;await Promise.all([next.queue.send(next.room,{text:'a2'}),next.queue.send(room(next,'b'),{text:'b1'})]);
 assert.deepEqual(shown(),['original','a2']);assert.deepEqual(await runAll(h,later2(h,next)),['original','a2'])
});
test('the app ends while the storage is read again',async()=>{
 const {h,next}=await reopened(['original']);next.reading=()=>new Promise(()=>{});
 next.queue.send(next.room,{text:'lost with the app'});next.queue.send(room(next,'b'),{text:'b1'});await settle();
 const again=later2(h,next);await again.queue.ready;
 assert.deepEqual(again.list(),['original']);assert.deepEqual(await runAll(h,again),['original'])
});
test('the same text twice is two requests, the same id twice is one',async()=>{
 const {h,d,next,shown}=await reopened(['같은 글','같은 글']);
 // A build before this one could store a list doubled.
 const row=d.disk.get('p/a/1');row.items.push(structuredClone(row.items[0]));
 await Promise.all([next.queue.send(next.room,{text:'끝'}),next.queue.send(room(next,'b'),{text:'b1'})]);
 assert.deepEqual(shown(),['같은 글','같은 글','끝']);assert.deepEqual(await runAll(h,later2(h,next)),['같은 글','같은 글','끝'])
});
test('what was removed while the storage was closed does not come back',async()=>{
 const {h,next,shown}=await reopened(['original']);next.closed=true;
 await next.queue.clear('p/a/1');next.closed=false;
 await next.queue.send(room(next,'b'),{text:'b1'});await next.queue.tick([],null);await settle();
 assert.deepEqual(shown(),[]);assert.ok(!next.disk.has('p/a/1'));assert.deepEqual(await runAll(h,later2(h,next)),[])
});

// Unpairing ends what was written before, whatever the storage or the app
// did at that moment. Pairing the same computer again starts from nothing.
async function repaired(h,disk,real){
 const next=real?owner(h,{disk}):later(h,disk);await next.queue.ready;
 await next.queue.tick(real?[{...next.room,offline:false}]:next.queue.unmade('p').map(r=>({...r,hosted:true,offline:false})),null);await settle();
 return next
}
for(const real of [false,true])for(const failure of ['none','read','write','killed'])test('unpaired with '+(real?'a conversation':'a new conversation')+', '+failure,async()=>{
 const h=keeper(),d=owner(h),shot={refs:[{jpeg:'x',browserImage:true}],shots:{scope:'s1',start:1}};
 if(real){await d.poll();d.room.offline=true;await d.queue.send(d.room,{text:'old'})}else{d.room={...away};await d.queue.begin(d.room,{text:'old'},()=>{})}
 await d.queue.send(room(d,'x','other'),{text:'another computer',...shot});
 const y=owner(h,{disk:d.disk,closed:failure==='read'});await y.queue.ready;y.full=failure==='write';
 if(failure==='killed')unpair(y);else await y.queue.prune('p',new Set(),true);
 const next=await repaired(h,d.disk,real);
 assert.deepEqual(h.ran,[]);assert.deepEqual(h.asked.filter(a=>a.prompt),[],'nothing was even asked for');
 assert.deepEqual([...next.disk.keys()],['other/x/1']);assert.deepEqual(next.disk.get('other/x/1').items[0].refs,shot.refs);
 // Under the new pairing a message runs once, also over a restart.
 if(real){next.room.offline=true;await next.queue.send(next.room,{text:'new'})}else await next.queue.begin({...away},{text:'new'},()=>{});
 await repaired(h,next.disk,real);await repaired(h,next.disk,real);
 assert.deepEqual(h.ran,['new'])
});
test('unpaired in this window: nothing waiting is sent, and nothing is left',async()=>{
 const {h,d}=await apart(['old']);d.full=true;unpair(d);d.queue.sift();await settle();
 assert.deepEqual(d.list(),[]);await d.queue.advance({...d.room,offline:false});await settle();assert.deepEqual(h.ran,[]);
 d.full=false;await d.queue.tick([],null);await settle();assert.equal(d.disk.size,0)
});
test('a lost connection, a restart or a refusal is not an unpairing',async()=>{
 const h=keeper(),disk=new Map();pairs.set(disk,'one');
 const d=owner(h,{disk});await d.poll();d.room.offline=true;for(const x of ['하나','둘'])await d.queue.send(d.room,{text:x});
 assert.equal(disk.get('p/a/1').pair,'one');
 h.refuse='공유 권한이 없습니다.';let next=later2(h,d);await next.poll();assert.deepEqual(h.ran,[]);h.refuse=null;
 next=later2(h,d);await next.poll();assert.equal(next.queue.status(next.room).go,true);
 await next.queue.advance(next.room,true);await settle();assert.deepEqual(await runAll(h,next),['하나','둘'])
});
test('without a sign of its pairing a message waits for the user',async()=>{
 for(const sending of [false,true])for(const older of ['list','pairing']){
  const {h,d}=await apart(['하나','둘']);
  // An older version stored the list, or paired again. It knows no ids.
  const row=d.disk.get('p/a/1');if(sending)Object.assign(row.items[0],{sending:true,sentAt:1e12});
  if(older==='list'){delete row.pair;pairs.set(d.disk,'one')}else row.pair='one';
  const next=later2(h,d);await next.poll();await next.poll();
  assert.deepEqual(h.ran,[]);assert.deepEqual(next.list(),['하나','둘']);assert.equal(next.queue.status(next.room).go,true);
  await next.queue.advance(next.room,true);await settle();assert.deepEqual(h.ran,['하나']);
  const last=later2(h,next);await last.poll();h.finish();await last.poll();assert.deepEqual(h.ran,['하나'],'each one is asked about')
 }
});
test('what the host took over before the unpairing goes on there',async()=>{
 const h=keeper(),d=owner(h);await d.poll();for(const x of ['하나','둘'])await d.say(x);
 await d.queue.prune('p',new Set(),true);h.finish();h.finish();
 await repaired(h,d.disk,true);assert.deepEqual(h.ran,['하나','둘'])
});
