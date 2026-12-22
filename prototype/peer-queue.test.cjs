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
function device(h,{disk=new Map(),key='p/a/1',provider='codex'}={}){
 const notes=[],later=[];let time=1e12,n=0,editing=false;
 const base={key,peer:'p',id:'a',start:1,session:true,provider,composer:{rev:'v1',mode:4,plan:false,model:'m'}};
 const d={disk,notes,later,room:{...base},shown:true,edit:v=>editing=v,at:v=>time=v};
 const read=room=>{
  if(h.lose)throw OFF;
  room.rows=projectSessionRows(room,[],h.events.filter(e=>e.seq>(room.seq||0)));room.seq=h.events.length;
  room.run=room.rows.findLast(t=>t.streaming)?.run||null;room.offline=false;
  return room.rows
 };
 d.queue=createPeerQueue({
  store:{load:()=>[...disk].map(([k,v])=>[k,structuredClone(v)]),put:async(k,v)=>{if(d.full)return null;v?disk.set(k,structuredClone(v)):disk.delete(k)}},
  id:()=>'id'+Math.random().toString(36).slice(2)+ ++n,time:()=>time,clock:()=>'10:00',
  rpc:(room,q)=>h.rpc(room,q),offline:e=>String(e).startsWith('remote_offline:'),editing:()=>editing,
  notify:e=>notes.push(String(e)),later:f=>later.push(f),current:k=>d.shown&&k===key?d.room:null,sync:async room=>read(room),
  payload:(room,item)=>({op:'turn',prompt:item.text,composerRevision:room.composer.rev}),
  changed(){},failed(room,e){if(String(e).startsWith('remote_offline:'))room.offline=true},started(room,run){if(run)room.run=run}
 });
 d.poll=async()=>{try{read(d.room)}catch{d.room.offline=true;return settle()}d.queue.advance(d.room);await settle()};
 d.list=()=>d.queue.items(key).map(x=>x.text);
 d.add=(text,more)=>d.queue.add(d.room,{text,...more});
 return d
}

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
