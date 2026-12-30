'use strict';
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const scope={crypto:require('node:crypto'),now:()=>'12:00'};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'runs.js'),'utf8'),scope);
const {initRun,beginRun,applyRunEvent,failureMessage,diagnosticText}=scope;
const s={uid:'worker',status:'실행 중',messages:[{text:'네트워크 오류',error:true}]};
initRun(s);
const saved=JSON.stringify(s);
initRun(s);
assert.equal(JSON.stringify(s),saved);
assert.equal(failureMessage(s).text,'네트워크 오류');
const id=beginRun(s,'adapter','provider-1');
const emit=(seq,phase,fields={})=>applyRunEvent(s,{sessionId:s.uid,runId:id,seq,phase,...fields});
assert.equal(failureMessage(s),null);
assert(!emit(2,'failed'));
assert(!emit(1,'failed',{sessionId:'other'}));
assert(!emit(1,'retrying',{retry:{attempt:1,limit:0}}));
assert(emit(1,'retrying',{text:'연결 끊김',retry:{attempt:1,limit:3}}));
assert(!emit(1,'failed'));
assert.equal(failureMessage(s).text,'연결 끊김');
s.messages.push({text:'승인 확인'});
assert.equal(failureMessage(s).text,'연결 끊김');
assert.equal(diagnosticText(failureMessage(s)),'');
s.messages.pop();
assert(emit(2,'running'));
assert.equal(failureMessage(s),null);
assert(emit(3,'failed',{text:'불일치',diagnostic:{expected:'a',actual:'b'}}));
assert.equal(diagnosticText(failureMessage(s)),'예상 a · 실제 b');
assert(!emit(4,'running'));
beginRun(s,'adapter','provider-1',true);
assert.equal(s.run.retry.attempt,1);
assert(!emit(1,'completed'));
assert.equal(s.status,'실행 중');
// Startup recovery after the app quit mid-turn (codex.js recoverCodex).
{
 const pick=(file,name)=>{const src=fs.readFileSync(path.join(__dirname,file),'utf8');const at=src.indexOf('function '+name+'(');
  let depth=0,i=src.indexOf('{',at);for(;i<src.length;i++){if(src[i]==='{')depth++;else if(src[i]==='}'&&!--depth)break}return src.slice(at,i+1)};
 const ctx={crypto:require('node:crypto'),now:()=>'12:00',desktop:{enabled:true},approvalIds:new Set(['a1']),questionDrafts:new Map(),teamBusy:()=>false,state:{sessions:[]}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'runs.js'),'utf8')+pick('projects.js','endApprovals')+pick('codex.js','recoverCodex'),ctx);
 const mk=(streamed)=>{const t={uid:'u'+streamed,provider:'codex',status:'실행 중',messages:[{text:'질문',me:true}]};ctx.initRun(t);const run=ctx.beginRun(t,'codex','thread-1');
  t.messages.push({text:streamed?'부분 답변':'작업 중이에요…',runId:run,streaming:true,streamed:streamed||undefined,activity:[{id:'a1',kind:'command'}]});return t};
 const {observeTool}=require('./session-sync.js');
 const live={};
 observeTool(live,{id:'a',label:'명령',action:'테스트 실행 중'});
 observeTool(live,{id:'b',label:'파일 변경'});
 assert.equal(live.activityHint,'파일 변경 중');
 observeTool(live,{id:'b',label:''});
 assert.equal(live.activityHint,'테스트 실행 중');
 observeTool(live,{id:'a',label:''});
 assert.equal(live.activityHint,'테스트 실행');
 const partial=mk(true),empty=mk(false);ctx.state.sessions.push(partial,empty);
 ctx.recoverCodex();
 for(const t of [partial,empty]){
  const m=t.messages.at(-1);
  assert.equal(t.status,'중단');assert.equal(m.streaming,undefined);assert.equal(m.streamed,undefined);
  assert.equal(t.run.providerSessionId,'thread-1');assert.equal(m.activity[0].status,'응답 없음 · 실행 종료')
 }
 assert(partial.messages.at(-1).text.startsWith('부분 답변\n\n'));
 assert.equal(empty.messages.at(-1).text,'이전 연결이 종료됐어요. 메시지를 보내 대화를 이어가세요.');
 assert(!ctx.approvalIds.has('a1'))
}
{
 const main={uid:'m',team:{members:['active']}};
 const old={uid:'w',status:'대기',worktree:true,assignment:'task',parentUid:'m',messages:[]};
 initRun(old);
 assert.ok(scope.unusedAssignment(old,main));
 for(const data of [{uid:'active',run:null},{workerWaiting:true},{messages:[{text:'saved'}]},{run:{id:'real'}},{draft:'memo'},{queue:[{}]},{refs:[{}]}])
  assert.equal(scope.unusedAssignment({...old,...data},main),false)
}
console.log('Run checks passed');
