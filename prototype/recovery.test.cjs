'use strict';
// Trying again and correcting (docs/39 F2, F7): what is shown of it, and that
// a correction is handed over once and never costs what was typed.
const {test}=require('node:test');
const assert=require('node:assert/strict');
Object.assign(globalThis,{esc:x=>String(x),btn:(go,label)=>'['+go+'|'+label+']',ib:(go,icon,label)=>'['+go+'|'+label+']'});
const {recoverText,recoverRow,recoverEditBar,recoverMissing,requestTrail,recoverSend,recoverUnproven,recovery}=require('./recovery.js');
const UNPROVEN='이 대화에서 원래 요청을 확인하지 못했어요. 새 메시지로 보내세요.';
const failed={id:'a',run:'a2',state:'failed',version:3,class:'partial',act:'continue',redo:'continue',done:2,open:1,auto:{used:0,limit:3},text:'배포'};

// Two workers side by side with their main. `sent` is what reached the host.
function desk(){
 const talk=(uid,more)=>({uid,provider:'codex',draft:'',refs:[],messages:[{me:true,runId:'run-'+uid,text:'지시 '+uid}],...more});
 const [main,a,b]=[talk('main'),talk('a',{draft:'쓰던 글',refs:[{id:'mine'}]}),talk('b')];
 const d={main,a,b,open:main,sent:[],toasts:[],focused:[],rows:[]};
 Object.assign(globalThis,{state:{sessions:[main,a,b]},cur:()=>d.open,ui:{},remoteUI:{current:()=>null},save(){},update(){},
  focusDraft:()=>d.focused.push('draft'),toast:t=>d.toasts.push(t),turnText:s=>s.draft.trim(),turnRefs:s=>s.refs.map(r=>({...r})),
  document:{querySelector:q=>{const i=+/"(\d+)"/.exec(q)[1];return d.closed?null:{focus:()=>d.focused.push(state.sessions[i].uid)}}},
  hostQueue:{recovers:()=>true,recovery:s=>d.rows.filter(r=>r.s===s.uid),problem:()=>'',known:async()=>'unseen',withdraw:async()=>({ok:true}),
   revise:async(s,id,of,version,x)=>{d.sent.push([s.uid,of,version,x.text,x.refs.length]);return {id,state:'waiting'}}}});
 return d
}
const button=(html,op)=>new RegExp('\\[recover:('+op+':[^|]*)\\|').exec(html)[1].split(':');

test('a correction in a worker pane stays with that worker',async()=>{
 const d=desk();
 recovery.look(d.a);
 const pencil=button(recovery.stamp(d.a,d.a.messages[0]),'edit');
 await recovery.action(...pencil);
 assert.deepEqual([d.a.draft,d.a.refs,d.main.edit,d.b.edit,d.focused],['지시 a',[],undefined,undefined,['a']]);
 const cancel=button(recovery.bar(d.a),'leave');
 // Another conversation is opened before the control is used.
 d.open=d.b;d.closed=true;
 await recovery.action(...cancel);
 assert.deepEqual([d.a.draft,d.a.refs,d.a.edit,d.b.draft],['쓰던 글',[{id:'mine'}],undefined,'']);
 d.open=d.main;d.closed=false;
 await recovery.action(...pencil);d.a.draft='고친 지시';
 await recovery.submit(d.a);
 assert.deepEqual(d.sent,[['a','run-a',undefined,'고친 지시',0]]);
 assert.deepEqual([d.a.draft,d.a.refs,d.a.edit],['쓰던 글',[{id:'mine'}],undefined]);
 // A conversation that is gone is not replaced by the open one.
 await recovery.action('edit','run-main','removed');
 assert.equal(d.main.edit,undefined)
});

test('a picture that cannot come along is left out only when the user says so',async()=>{
 const d=desk();
 d.a.messages[0].shots=2;
 await recovery.action('edit','run-a','a');
 assert.match(recovery.bar(d.a),/원래 화면 2개 없음.*\[recover:without:0:a\|제외\]/);
 await recovery.submit(d.a);
 assert.deepEqual([d.sent,d.a.draft,d.toasts.length],[[],'지시 a',1]);
 d.a.refs=[{id:'new'}];
 assert.match(recovery.bar(d.a),/원래 화면 1개 없음/);
 await recovery.action(...button(recovery.bar(d.a),'without'));
 assert.doesNotMatch(recovery.bar(d.a),/없음/);
 // One that goes missing later is noticed as well.
 assert.equal(recoverMissing(d.a.edit,0),1);
 await recovery.submit(d.a);
 assert.deepEqual(d.sent,[['a','run-a',undefined,'지시 a',1]]);
 // An original with its own pictures brings copies along.
 const own={browserImage:true,id:'own'};
 d.b.messages[0].refs=[own];
 await recovery.action('edit','run-b','b');
 assert.deepEqual([d.b.refs,d.b.refs[0]===own,recoverMissing(d.b.edit,1)],[[own],false,0]);
 assert.doesNotMatch(recoverEditBar('x','go'),/없음/)
});

test('each state has one main action',()=>{
 const row=(more,at)=>recoverRow({...failed,...more},at);
 assert.match(row({}),/완료 2건 · 미완료 1건.*\[recover:again:a\|이어서 진행\]\[recover:edit:a2\|고쳐서 보내기\]/);
 assert.match(row({class:'unsent',act:'retry',redo:'retry',done:0,open:0}),/전달하지 못함<.*\[recover:again:a\|다시 시도\]/);
 const waits=row({state:'retry',act:'cancel',auto:{used:1,limit:3},next:{kind:'auto'}});
 assert.match(waits,/연결 재시도 2\/3 대기.*\[recover:park:a\|재시도 취소\]/);assert.doesNotMatch(waits,/again/);
 // An open result is looked at before anything runs again, where it ran.
 const check=row({act:'check',hold:'보류'});
 assert.match(check,/실행 결과 확인 필요.*\[recover:check:a\|결과 확인\]/);assert.doesNotMatch(check,/again|edit/);
 const there=row({act:'check'},{go:'peer:recover:',host:'맥북'});
 assert.match(there,/맥북에서 확인/);assert.doesNotMatch(there,/\[/);
 assert.match(row({act:'login'},{provider:'codex'}),/\[agentLogin:codex\|로그인\]\[recover:again:a/);
 assert.doesNotMatch(row({act:'login'},{go:'peer:recover:',host:'맥북'}),/agentLogin/);
 assert.equal(recoverText({...failed,hold:'작업 폴더의 브랜치나 커밋이 바뀌었어요.'}),'작업 폴더의 브랜치나 커밋이 바뀌었어요.')
});

test('one question for all attempts, and only what got out is shown',()=>{
 const again=(run,n,unsent)=>({runId:run,attempt:{n,first:'a',kind:'auto',unsent}});
 const list=[{me:true,runId:'a'},{runId:'a'},{me:true,...again('b',2,['a'])},again('b',2,['a']),{me:true,...again('c',3,['a'])},again('c',3,['a']),
  {me:true,runId:'d',revises:'c'},{runId:'d'}];
 const t=requestTrail(list);
 assert.deepEqual(list.filter(m=>m.me&&!t.repeats(m)).map(m=>m.runId),['a','d']);
 assert.deepEqual([...t.folded],['a']);
 assert.deepEqual(list.filter(m=>!m.me).map(t.count),[0,0,3,0]);
 assert.equal(t.mark(list[6]),'수정본');assert.equal(t.mark({runId:'c'}),'수정됨');
 // The first attempt is on a page that is not loaded, or it is a paired row.
 assert.equal(requestTrail([{me:true,...again('b',2)}]).repeats(again('b',2)),false);
 const rows=[{run:'a',prompt:'x'},{run:'b',prompt:'x',attempt:{n:2,first:'a'}}];
 assert.deepEqual(rows.map(requestTrail(rows).repeats),[false,true])
});

function host(){
 const h={rows:new Map(),calls:[],lose:false,reply:null,kept:0,n:0};
 h.io={id:()=>'n'+ ++h.n,keep:async()=>{h.kept++},state:async id=>h.rows.get(id)||'unseen',
  cancel:async id=>{h.calls.push('cancel '+id);if(h.late)h.rows.set(id,'running');if(h.rows.has(id)&&h.rows.get(id)!=='waiting')return {conflict:true};h.rows.set(id,'cancelled');return {}},
  revise:async(id,of,version)=>{
   h.calls.push(['revise',id,of,version??null].join(' '));
   if(h.lose==='request')throw 'connection reset';
   if(h.reply instanceof Error)throw h.reply;
   if(h.reply)return h.reply;
   h.rows.set(id,'waiting');
   if(h.lose)throw 'connection reset';
   return {id,state:'waiting'}
  }};
 return h
}

test('a lost answer never makes a second request',async()=>{
 const h=host(),e={of:'a',replaces:true};
 h.lose='reply';
 await assert.rejects(async()=>recoverSend(e,'고침',3,h.io));
 assert.equal(e.id,'n1');h.lose=false;
 // The original was replaced by it meanwhile, so there is no version left.
 assert.equal((await recoverSend({...e},'고침',undefined,h.io)).state,'sent');
 // Something else is written now. The host has the first one: it stays that.
 assert.equal((await recoverSend({...e},'다시 고침',undefined,h.io)).state,'changed');
 assert.deepEqual(h.calls,['revise n1 a 3'])
});

test('a request that did not arrive is called off before another is sent',async()=>{
 const h=host(),e={of:'a',replaces:true};
 h.lose='request';await assert.rejects(async()=>recoverSend(e,'고침',3,h.io));h.lose=false;
 assert.equal((await recoverSend(e,'다시 고침',3,h.io)).state,'sent');
 assert.deepEqual(h.calls,['revise n1 a 3','cancel n1','revise n2 a 3']);
 assert.equal(h.rows.get('n1'),'cancelled','a late copy is turned away');
 // It arrived and started between the question and the cancellation.
 const late=host(),f={of:'a',replaces:false};
 late.lose='request';await assert.rejects(async()=>recoverSend(f,'고침',undefined,late.io));late.lose=false;late.late=true;
 assert.equal((await recoverSend(f,'고침',undefined,late.io)).state,'sent');
 assert.equal(late.calls.length,2)
});

test('a correction that comes too late is said to be one',async()=>{
 const h=host(),e={of:'a',replaces:true};
 // It is gone from the list: nothing is sent until the user sends again.
 assert.equal((await recoverSend(e,'고침',undefined,h.io)).state,'next');
 assert.deepEqual([h.calls,e.replaces],[[],false]);
 h.reply={conflict:true,request:{state:'running'}};
 const f={of:'a',replaces:true};
 assert.equal((await recoverSend(f,'고침',3,h.io)).state,'next');
 assert.deepEqual([f.id,f.replaces],[undefined,false]);
 h.reply={conflict:true,request:{state:'replaced'}};
 assert.equal((await recoverSend({of:'a',replaces:true},'고침',3,h.io)).state,'draft');
 h.reply=Error(UNPROVEN);
 assert.ok(recoverUnproven(h.reply));
 const g={of:'z',replaces:false};
 assert.equal((await recoverSend(g,'고침',undefined,h.io)).state,'draft');assert.equal(g.id,undefined);
 // Any other refusal keeps the correction open.
 h.reply=Error('권한이 없습니다.');
 await assert.rejects(async()=>recoverSend({of:'a',replaces:false},'고침',undefined,h.io),/권한/)
});
