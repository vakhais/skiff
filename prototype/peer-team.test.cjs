'use strict';
// A team this computer asked for on a paired one: what is shown and stopped.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPeerTeam}=require('./peer-team.js');

function lab(team,room={}){
 const calls=[],notes=[],host={team,answer:null},time={now:10000};
 const r={key:'k',hosted:1,seq:1,run:null,...room};
 let painted=0;
 const api=createPeerTeam({phases:{working:'워커 실행 중',finishing:'로컬 병합 중'},clock:()=>time.now,
  button:(go,text)=>'<button data-go="'+go+'">'+text+'</button>',escape:s=>String(s).replaceAll('<','&lt;'),
  offline:e=>String(e.message).startsWith('remote_offline:'),usable:r=>!!r.hosted&&!r.parent,writable:r=>!r.limited,
  changed:()=>painted++,notify:e=>notes.push(String(e.message??e)),
  rpc:async(_,a)=>{calls.push(a);if(host.answer)return host.answer(a);return {team:host.team}}});
 return {api,r,calls,notes,host,time,painted:()=>painted,later:ms=>{time.now+=ms}}
}
const running=(more={})=>({id:'t',state:'multi',phase:'working',repos:[{name:'app',applied:false},{name:'web',applied:false}],workers:5,...more});
// The button as it is drawn, pressed the way remote.js reads it.
const button=t=>/data-go="peer:teamStop:([^"]*)"/.exec(t.api.bar(t.r))?.[1];
const press=(t,id=button(t))=>t.api.stop(t.r,id);

test('the visible current crew owns progress and stop, with the dock as fallback',async()=>{
 const t=lab(running({run:'request-1'}));
 await t.api.tick(t.r);
 const p=t.api.progress(t.r);
 assert.equal(p.run,'request-1');assert.match(p.action,/peer:teamStop:t/);
 assert.equal(t.api.bar(t.r,p.id),'');
 assert.match(t.api.bar(t.r,'previous'),/peer:teamStop:t/);
 t.r.offline=true;assert.equal(t.api.progress(t.r),null);assert.equal(t.api.bar(t.r),'')
});

test('a running team is shown and stopped with the request the host has',async()=>{
 const t=lab(running());
 assert.equal(t.api.bar(t.r),'');
 await t.api.tick(t.r);
 assert.deepEqual(t.calls,[{action:'team'}]);
 assert.match(t.api.bar(t.r),/워커 실행 중/);assert.match(t.api.bar(t.r),/peer:teamStop/);
 let answer;t.host.answer=()=>new Promise(r=>answer=r);
 const first=press(t);await t.api.stop(t.r,'t');
 assert.deepEqual(t.calls.slice(1),[{action:'team',stop:'t'}]);
 assert.match(t.api.bar(t.r),/중단 요청 중/);assert.doesNotMatch(t.api.bar(t.r),/peer:teamStop/);
 // Accepted is not over yet: it says so until the host has ended it.
 answer({team:running({state:'stopping'})});await first;
 assert.match(t.api.bar(t.r),/중단 중/);assert.doesNotMatch(t.api.bar(t.r),/peer:teamStop/);
 t.host.answer=null;t.host.team=running({state:'held',reason:'작업 중단'});
 t.later(3000);await t.api.tick(t.r);
 assert.equal(t.api.bar(t.r),'');assert.deepEqual(t.notes,[])
});

test('what the host could not stop is said and stays on screen',async()=>{
 const t=lab(running());
 await t.api.tick(t.r);
 t.host.answer=()=>({team:running({state:'recovering'})});
 await press(t);
 assert.equal(t.notes.length,1);assert.match(t.api.bar(t.r),/다시 시작 중/);
 const done=lab(running());
 await done.api.tick(done.r);
 done.host.answer=()=>({team:running({state:'complete'})});
 await press(done);
 assert.deepEqual(done.notes,['이미 완료된 작업입니다.']);assert.equal(done.api.bar(done.r),'');
 const lost=lab(running());
 await lost.api.tick(lost.r);
 lost.host.answer=()=>{throw Error('remote_offline: x')};
 await press(lost);
 assert.equal(lost.notes.length,1);assert.match(lost.api.bar(lost.r),/peer:teamStop/);
 lost.r.offline=true;assert.equal(lost.api.bar(lost.r),'')
});

test('nothing takes room without a team, and reading only shows no button',async()=>{
 for(const team of [null,running({state:'held'}),running({state:'complete'})]){
  const t=lab(team);await t.api.tick(t.r);
  assert.equal(t.api.bar(t.r),'');assert.equal(t.painted(),0)
 }
 const read=lab(running(),{limited:true});
 await read.api.tick(read.r);
 assert.match(read.api.bar(read.r),/워커 실행 중/);assert.doesNotMatch(read.api.bar(read.r),/<button/);
 await read.api.stop(read.r,'t');assert.equal(read.calls.length,1);
 const applying=lab(running({phase:'finishing',repos:[{name:'app',applied:true},{name:'web',applied:false}]}));
 await applying.api.tick(applying.r);
 assert.match(applying.api.bar(applying.r),/로컬 병합 중 · 반영 1\/2/);assert.doesNotMatch(applying.api.bar(applying.r),/<button/);
 // Pressed before it began to apply, or after that in another phase.
 await applying.api.stop(applying.r,'t');
 applying.r.team.phase='working';assert.equal(button(applying),undefined);
 await applying.api.stop(applying.r,'t');assert.equal(applying.calls.length,1)
});

test('a stop is only for the team of the button that was pressed',async()=>{
 const t=lab(running({id:'old'}));
 await t.api.tick(t.r);
 const old=button(t);assert.equal(old,'old');
 t.host.team=running({id:'new'});t.later(3000);await t.api.tick(t.r);
 await press(t,old);await press(t,'');await t.api.stop(t.r);
 assert.equal(t.calls.length,2);assert.equal(t.notes.length,1);assert.equal(button(t),'new');
 // Only the host knows yet that there is another one: it is shown, not stopped.
 t.host.team=running({id:'third'});
 await press(t);
 assert.deepEqual(t.calls.at(-1),{action:'team',stop:'new'});
 assert.equal(t.notes.length,2);assert.equal(button(t),'third')
});

test('a late answer changes neither what a stop said nor another conversation',async()=>{
 const t=lab(running());
 await t.api.tick(t.r);
 // Asked before the stop, answered after it.
 let late;t.host.answer=a=>a.stop?{team:running({state:'stopping'})}:new Promise(r=>late=r);
 t.later(3000);const reading=t.api.tick(t.r);
 await press(t);assert.match(t.api.bar(t.r),/중단 중/);
 late({team:running()});await reading;
 assert.match(t.api.bar(t.r),/중단 중/);assert.equal(button(t),undefined);
 for(const act of [x=>{x.later(3000);return x.api.tick(x.r)},x=>press(x)]){
  for(const fails of [false,true]){
   const moved=lab(running(),{id:'a',peer:'p',start:1});
   await moved.api.tick(moved.r);
   let settle;moved.host.answer=()=>new Promise((ok,no)=>settle=()=>fails?no(Error('x')):ok({team:running({state:'stopping'})}));
   const wait=act(moved);
   Object.assign(moved.r,{id:'b',team:running({id:'b1'})});
   settle();await wait;
   assert.equal(button(moved),'b1');assert.deepEqual(moved.notes,[]);assert.ok(!moved.r.teamless)
  }
 }
});

test('an idle conversation is not asked again, and an older host only once',async()=>{
 const t=lab(null);
 await t.api.tick(t.r);t.later(60000);await t.api.tick(t.r);
 assert.equal(t.calls.length,1);
 t.r.seq=2;t.host.team=running();await t.api.tick(t.r);
 assert.equal(t.calls.length,2);
 t.later(1000);await t.api.tick(t.r);assert.equal(t.calls.length,2);
 t.later(2000);await t.api.tick(t.r);assert.equal(t.calls.length,3);
 const old=lab(null);
 old.host.answer=()=>{throw Error('허용되지 않은 명령입니다.')};
 await old.api.tick(old.r);old.r.seq=9;old.later(9000);await old.api.tick(old.r);
 assert.equal(old.calls.length,1);assert.deepEqual(old.notes,[]);
 const away=lab(running());
 away.host.answer=()=>{throw Error('remote_offline: x')};
 await away.api.tick(away.r);away.host.answer=null;away.later(3000);await away.api.tick(away.r);
 assert.match(away.api.bar(away.r),/워커 실행 중/);
 const child=lab(running(),{parent:'p'});
 await child.api.tick(child.r);assert.equal(child.calls.length,0)
});
