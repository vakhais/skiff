'use strict';
// Only messages that were sent belong in the peer transcript. Do not serialize
// the workspace, queue, drafts, references, activity or provider resume handles.
function sessionHistory(messages,from=0){
 const rows=[],pending=new Map();
 for(let i=from;i<messages.length;i++){
  const m=messages[i];
  if(m.workerReport||m.workerUid||m.streaming||typeof m.text!=='string')continue;
  const run=m.runId||'message-'+i;
  if(m.me){
   const t={run,prompt:m.text,time:m.time};
   if(m.runId)pending.set(run,t);
   rows.push(t)
  }else{
   const existing=pending.get(run);
   if(existing){
    if(m.error)existing.error=m.text;
    else Object.assign(existing,{text:m.text,replyTime:m.time,outcome:m.outcome})
   }else rows.push({run,text:m.text,replyTime:m.time,outcome:m.outcome,error:m.error?m.text:undefined})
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

function projectSessionRows(room,history,events){
 const list=room.rows??=[],turns=room.turns??=new Map();
 function newRow(run,prompt,provider,worker){
  const t={run,prompt,provider,worker,text:'',open:new Map(),streaming:true};
  turns.set(run,t);list.push(t);return t
 }
 for(const item of history){
  const t=turns.get(item.run)||newRow(item.run,item.prompt,room.provider,null);
  t.archived=true;t.streaming=false;t.open.clear();
  if(item.prompt!==undefined)t.prompt=item.prompt;
  t.time=item.time;t.replyTime=item.replyTime;
  if(item.text!==undefined)t.text=item.text;
  t.error=item.error||(item.outcome==='stopped'?'작업 중단':item.outcome==='failed'?t.error||'실행 실패':null);
  t.userOnly=item.prompt!==undefined&&item.text===undefined&&!t.error;
  t.revision=(t.revision||0)+1
 }
 for(const {body:b,run,at} of events){
  if(typeof b.prompt==='string'&&!turns.has(run)){
   const t=newRow(run,b.prompt,b.provider||null,b.worker||null);
   if(at)t.time=new Date(at*1000).toTimeString().slice(0,5)
  }
  const t=turns.get(run);if(!t||t.archived)continue;
  t.revision=(t.revision||0)+1;
  if(b.delta){t.text+=b.delta;t.streamed=true}
  const q=b.approval||b.question;
  if(q&&!q.status)t.open.set(q.id,q);
  if(b.resolved)t.open.delete(b.resolved.id);
  if(b.done){
   t.streaming=false;t.open.clear();
   t.text=b.done.result?.text||t.text;
   t.error=b.done.error==='host_interrupted'?'데몬 종료로 중단':b.done.error;
   if(at)t.replyTime=new Date(at*1000).toTimeString().slice(0,5)
  }
 }
 return list
}

// The completed-turn and live event cursors advance together. A failed page
// cannot consume part of a turn twice. A short page can also be byte-limited.
async function syncSession(room,read){
 const events=[],history=[],version=room.version;
 let seq=room.seq||0,rev=room.historyAfter||0,browserWaiting=false;
 for(let page=0;page<40;page++){
  const data=await read({op:'sync',session:room.id,start:room.start,from:seq,...(room.session?{historyAfter:rev}:{})});
  if(room.version!==version)throw Error('공유 권한을 다시 확인하세요.');
  if(data.start!==room.start)throw Error('공유 범위가 바뀌었어요. 다시 열어 주세요.');
  browserWaiting=data.browserWaiting===true;
  const prev=seq,old=rev;
  history.push(...(data.history||[]));
  rev=data.historyAfter??rev;
  for(const e of data.events)if(e.seq>seq){events.push(e);seq=e.seq}
  seq=Math.max(seq,data.next||0);
  if(!(data.more??(data.events.length===256))||prev===seq&&old===rev)break
 }
 const rows=projectSessionRows(room,history,events);
 room.seq=seq;room.historyAfter=rev;
 if(room.browserAccess)room.browserWaiting=browserWaiting;
 return rows
}

if(typeof module!=='undefined'&&module.exports)module.exports={sessionHistory,sessionCursor,projectSessionRows,syncSession};
