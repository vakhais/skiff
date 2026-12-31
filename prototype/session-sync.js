'use strict';
// A retry clears only the same command in the same working directory of
// this one turn. Never send command strings, output, cwd or approval details.
function commandResults(activity){
 const commands=[],pending=new Map(),retried=new Map();
 let passed=0;
 for(const a of activity||[]){
  if(a.kind||typeof a.command!=='string')continue;
  commands.push(a);
  const key=JSON.stringify([a.cwd??a.directory??null,a.command]);
  if(a.status==='completed'&&!a.exitCode){
   passed++;
   if(pending.delete(key))retried.set(key,a)
  }else{
   retried.delete(key);pending.set(key,a)
  }
 }
 return {commands,issues:[...pending.values()],rechecks:[...retried.values()],
  counts:{passed,unresolved:pending.size,retested:retried.size}}
}
// File names follow the Git grant: the host drops them for other devices, and
// only files Git tracks are handed over in the first place.
function sharedFiles(changes){
 const rows=Array.isArray(changes?.rows)?changes.rows.filter(r=>r.tracked===true).map(({path,kind})=>({path,kind,tracked:true})):[];
 return rows.length?{rows,partial:!!changes.partial,...(changes.record?{record:true}:{})}:undefined
}
// Only messages that were sent belong in the peer transcript. Do not serialize
// the workspace, queue, drafts, references, activity or provider resume handles.
function sessionHistory(messages,from=0,offset=0){
 const rows=[],pending=new Map();
 for(let i=from;i<messages.length;i++){
  const m=messages[i];
  if(m.workerReport||m.workerUid||m.streaming||typeof m.text!=='string')continue;
  if(m.crewId&&(m.mergeResult||m.testResult?.status==='passed'&&m.testResult.code===0))continue;
  const run=m.runId||'message-'+(offset+i);
  if(m.me){
   const t={run,prompt:m.text,time:m.time,...(m.at?{at:m.at}:{}),...(m.attempt?{attempt:m.attempt}:{}),...(m.revises?{revises:m.revises}:{}),...(m.shots||m.refs?.length?{shots:m.shots||m.refs.length}:{})};
   if(m.runId)pending.set(run,t);
   rows.push(t)
  }else{
   const existing=pending.get(run);
   if(existing){
    if(m.error)existing.error=m.text;
    else Object.assign(existing,{text:m.text,replyTime:m.time,outcome:m.outcome})
   }else rows.push({run,text:m.text,replyTime:m.time,outcome:m.outcome,error:m.error?m.text:undefined})
   if(m.teamPlan&&m.crewId)(existing||rows.at(-1)).crewId=m.crewId;
   // When it began, for what has to stand between two of them.
   if(m.startedAt||m.at)(existing||rows.at(-1)).at=m.startedAt||m.at;
   if(m.activity?.length){
    const result=commandResults(m.activity);
    if(result.commands.length)(existing||rows.at(-1)).commandCounts=result.counts
   }
   const files=sharedFiles(m.workspaceChanges);
   if(files)(existing||rows.at(-1)).files=files;
   if(m.found)(existing||rows.at(-1)).found=true;
   // One that was not taken is a draft again, so its text stays here.
   if(m.steers?.length)(existing||rows.at(-1)).steers=m.steers.map(({id,text,status,time})=>status==='returned'?{id,status}:{id,text,status,time});
   if(Number.isSafeInteger(m.elapsedMs)&&m.elapsedMs>=0)(existing||rows.at(-1)).elapsedMs=m.elapsedMs
  }
 }
 // A streamed pair is published by the host until the final result is saved.
 const live=new Set(messages.slice(from).filter(m=>m.streaming).map(m=>m.runId));
 return rows.filter(r=>!live.has(r.run))
}

function sessionCursor(messages,from=0){
 // Revisit unfinished turns on the next flush, including a pending user bubble.
 let index=messages.length;
 for(let i=from;i<messages.length;i++){
  const m=messages[i];
  if(m.streaming){
   const ask=messages.findLastIndex((p,j)=>j<i&&p.me&&p.runId===m.runId);
   index=Math.min(index,ask<0?i:ask);break
  }
  if(m.me&&m.runId&&i===messages.length-1)index=Math.min(index,i)
 }
 return index
}

// A turn has a purpose before a tool starts. Classify only the displayed
// question. Do not echo the prompt, provider titles, paths or command arguments.
function turnActivityStart(prompt){
 const activityHint=initialTurnHint(prompt);
 return {activityHint,exploring:activityHint==='프로젝트 구조와 주요 기능 파악 중'}
}
function initialTurnHint(prompt){
 const goal=String(prompt||'').slice(0,500);
 if(/(?:프로젝트|저장소|레포|코드베이스|코드 베이스).{0,30}(?:파악|구조|분석|어떤|설명|살펴|요약|뭐|이해)|(?:파악|설명|어떤|무슨|분석).{0,15}(?:프로젝트|레포|저장소)|\b(?:understand|explain|explore|summarize)\b.{0,30}\b(?:project|repo|codebase)\b/i.test(goal))return '프로젝트 구조와 주요 기능 파악 중';
 if(/(?:오류|에러|버그|실패).{0,24}(?:원인|조사|분석|확인|왜)/.test(goal))return '오류 원인 파악 중';
 if(/(?:변경|수정)\s*(?:사항|내용|내역|분).{0,15}(?:검토|확인|리뷰|요약)/.test(goal))return '변경 내용 검토 중';
 return '요청 확인 중'
}
// Present the purpose of a group of reads. Repeated calls and their end
// events do not toggle a running/waiting label or a concurrency counter.
const readPurposes=new Map([
 ['변경 사항 확인 중','작업 트리의 변경 사항 확인'],
 ['커밋 기록 확인 중','최근 변경 이력 확인'],
 ['폴더 구조 확인 중','폴더와 주요 파일 구성 확인'],
 ['프로젝트 설정 확인 중','설정 파일에서 기술 스택 확인'],
 ['프로젝트 문서 읽는 중','문서에서 프로젝트 사용법 확인'],
 ['화면 코드 확인 중','화면 구성과 동작 확인'],
 ['테스트 코드 확인 중','테스트가 검증하는 동작 확인'],
 ['진입점 확인 중','앱이 시작되는 흐름 확인'],
 ['SQL 확인 중','SQL에서 데이터 구조 확인'],
 ['파일 읽는 중','파일 내용 확인'],
 ['코드 검색 중','관련 코드 위치 찾기'],
 ['파일 검색 중','관련 파일 찾기'],
 ['연결된 저장소 확인 중','연결된 저장소의 역할 확인'],
 ['이전 대화 확인 중','이전 대화에서 관련 내용 찾기'],
 ['웹 검색 중','웹에서 관련 자료 찾기']
]);
const readingSteps=new WeakMap();
function clearReadingSteps(live){
 const steps=readingSteps.get(live);
 if(steps?.timer)clearTimeout(steps.timer);
 readingSteps.delete(live)
}
// Both views receive the same ordered events but a sync page can contain
// several starts and finishes. Let a short read remain legible. Never queue
// writes, approvals, answers or completed turns behind these labels.
function showReadingStep(live,text,repaint){
 if(!repaint||live.worker)return setTurnHint(live,text);
 let steps=readingSteps.get(live);
 if(!steps){
  steps={since:Date.now(),next:[]};
  readingSteps.set(live,steps);
  return setTurnHint(live,text)
 }
 if((steps.next.at(-1)||live.activityHint)===text)return false;
 const advance=()=>{
  steps.timer=null;steps.since=Date.now();
  if(setTurnHint(live,steps.next.shift()))repaint(live);
  if(steps.next.length&&readingSteps.get(live)===steps)steps.timer=setTimeout(advance,700)
 };
 const remaining=700-(Date.now()-steps.since);
 if(!steps.timer&&remaining<=0){
  steps.since=Date.now();
  return setTurnHint(live,text)
 }
 if(steps.next.length===2)steps.next.pop();
 steps.next.push(text);
 steps.timer??=setTimeout(advance,remaining);
 return false
}
function setTurnHint(live,text){
 if(live.activityHint===text)return false;
 live.activityHint=text;
 return true
}
function observeTool(live,{id,label,action},repaint){
 const entries=live.activeTools??=new Map();
 if(label){
  const raw=action||({명령:'명령 실행 중',검색:'파일 검색 중','파일 읽기':'파일 읽는 중','파일 변경':'파일 변경 중',MCP:'도구 사용 중','하위 작업':'하위 작업 진행 중'}[label]||'도구 사용 중');
  entries.set(id,raw)
 }else if(!entries.delete(id))return false;
 const latest=[...entries.values()].at(-1);
 if(!latest){
  if(!readingSteps.has(live)&&live.activityHint?.endsWith(' 중'))return setTurnHint(live,live.activityHint.slice(0,-2));
  return false
 }
 const purpose=readPurposes.get(latest);
 if(purpose)return showReadingStep(live,live.exploring&&latest==='파일 읽는 중'?'주요 파일에서 기능과 구조 파악':purpose,repaint);
 clearReadingSteps(live);
 return setTurnHint(live,latest)
}
function answerStarted(live){
 clearReadingSteps(live);
 return !live.activeTools?.size&&setTurnHint(live,'')
}
function projectSessionRows(room,history,events,repaint){
 const list=room.rows??=[],turns=room.turns??=new Map();
 function newRow(run,prompt,provider,worker){
  const t={run,prompt,provider,worker,text:'',open:new Map(),streaming:true};
  turns.set(run,t);list.push(t);return t
 }
 for(const item of history){
  const t=turns.get(item.run)||newRow(item.run,item.prompt,item.provider||room.provider,null);
  if(item.provider)t.provider=item.provider;
  clearReadingSteps(t);
  delete t.activityHint;delete t.activeTools;t.archived=true;t.streaming=false;t.open.clear();
  if(item.prompt!==undefined)t.prompt=item.prompt;
  t.time=item.time;t.replyTime=item.replyTime;
  if(Number.isSafeInteger(item.at)&&item.at>0)t.startedAt=item.at;
  if(Number.isSafeInteger(item.elapsedMs)&&item.elapsedMs>=0)t.elapsedMs=item.elapsedMs;
  else delete t.elapsedMs;
  if(item.text!==undefined)t.text=item.text;
  if(item.files)t.workspaceChanges=item.files;
  if(item.found)t.found=true;
  if(item.commandCounts)t.commandCounts=item.commandCounts;
  if(item.crewId)t.crewId=item.crewId;
  for(const k of ['attempt','revises','shots'])if(item[k])t[k]=item[k];
  if(item.steers)t.steers=item.steers.map(x=>({text:'',time:'',...x}));
  t.error=item.error||(item.outcome==='stopped'?'작업 중단':item.outcome==='failed'?t.error||'실행 실패':null);
  t.userOnly=item.prompt!==undefined&&item.text===undefined&&!t.error;
  t.revision=(t.revision||0)+1
 }
 for(const {body:b,run,at} of events){
  if(typeof b.prompt==='string'&&!turns.has(run)){
   const t=newRow(run,b.prompt,b.provider||null,b.worker||null);
   Object.assign(t,turnActivityStart(b.prompt));
   for(const k of ['attempt','revises','shots','selection','side'])if(b[k])t[k]=b[k];
   if(at){t.startedAt=at*1000;t.time=new Date(t.startedAt).toTimeString().slice(0,5)}
  }
  const t=turns.get(run);if(!t||t.archived)continue;
  t.revision=(t.revision||0)+1;
  if(b.progress)observeTool(t,b.progress,repaint);
  if(b.delta){t.text+=b.delta;t.streamed=true;answerStarted(t)}
  if(b.startupRetry)t.startupRetry=b.startupRetry;
  if(b.files)t.workspaceChanges=b.files;
  if(b.found)t.found=true;
  if(b.steer){
   const x=(t.steers||=[]).find(x=>x.id===b.steer.id);
   if(!x){if(b.steer.text)t.steers.push({...b.steer,time:at?new Date(at*1000).toTimeString().slice(0,5):''})}
   else if(x.status==='sent')x.status=b.steer.status
  }
  const q=b.approval||b.question;
  if(q&&!q.status){clearReadingSteps(t);t.open.set(q.id,q)}
  if(b.resolved)t.open.delete(b.resolved.id);
  if(b.effect){
   // Whether it ran is settled on the computer that started it.
   const left=t.unsure||=new Set();
   if(b.effect.state==='unknown')left.add(b.effect.id);
   else left.delete(b.effect.id)
  }
  if(b.done){
   clearReadingSteps(t);
   delete t.activityHint;delete t.activeTools;t.streaming=false;t.open.clear();
   t.text=b.done.result?.text||t.text;
   if(b.done.result?.teamPlan===true)t.crewId=run;
   t.error=b.done.error==='host_interrupted'?'데몬 종료로 중단':b.done.error;
   if(at)t.replyTime=new Date(at*1000).toTimeString().slice(0,5);
   if(at&&t.startedAt!=null)t.elapsedMs=Math.max(0,at*1000-t.startedAt)
  }
 }
 return list
}

// The completed-turn and live event cursors advance together. A failed page
// cannot consume part of a turn twice. A short page can also be byte-limited.
async function syncSession(room,read,repaint){
 const events=[],history=[],version=room.version;
 let seq=room.seq||0,rev=room.historyAfter||0,before=room.historyBefore||0,browserWaiting=false,browserPanel,botBrowser=false,changes;
 for(let page=0;page<40;page++){
  const recent=room.session&&rev===0&&seq===0&&page===0;
  const data=await read({op:'sync',session:room.id,start:room.start,from:seq,...(room.session?{historyAfter:rev,recent}:{})});
  if(room.version!==version)throw Error('공유 권한을 다시 확인하세요.');
  if(data.start!==room.start)throw Error('공유 범위가 바뀌었어요. 다시 열어 주세요.');
  browserWaiting=data.browserWaiting===true;browserPanel=data.browserPanel;changes=data.changes;
  botBrowser=data.botBrowser===true;
  const prev=seq,old=rev;
  history.push(...(data.history||[]));
  if(recent)before=data.historyBefore||0;
  rev=data.historyAfter??rev;
  for(const e of data.events)if(e.seq>seq){events.push(e);seq=e.seq}
  seq=Math.max(seq,data.next||0);
  if(!(data.more??(data.events.length===256))||prev===seq&&old===rev)break
 }
 const rows=projectSessionRows(room,history,events,repaint);
 room.seq=seq;room.historyAfter=rev;
 if(room.historyBefore==null)room.historyBefore=before;
 if(room.browserAccess)room.browserWaiting=browserWaiting;
 if(room.bot)room.botBrowser=botBrowser;
 room.browserPanel=(room.bot?botBrowser:room.browserAccess)?browserPanel:null;
 // Restores (restore.js) are read again when this differs.
 room.changes=changes;
 return rows
}

async function olderSession(room,read){
 const before=room.historyBefore,version=room.version;
 if(!before)return;
 const data=await read({op:'earlier',session:room.id,start:room.start,before});
 if(room.version!==version||room.start!==data.start||room.historyBefore!==before)return;
 if(!Array.isArray(data.history)||!Number.isSafeInteger(data.historyBefore)||data.historyBefore<0||data.historyBefore>=before)
  throw Error('이전 기록을 확인할 수 없어요.');
 const prior=projectSessionRows({provider:room.provider},data.history,[]).filter(t=>!room.turns.has(t.run));
 for(const t of prior)room.turns.set(t.run,t);
 room.rows.unshift(...prior);room.historyBefore=data.historyBefore;
 return true
}
if(typeof module!=='undefined'&&module.exports)module.exports={turnActivityStart,answerStarted,observeTool,sharedFiles,sessionHistory,sessionCursor,projectSessionRows,syncSession,olderSession};
