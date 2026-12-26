'use strict';
// One active run per session. Provider transport, authentication and permissions
// stay outside this projection. A run ID is allocated before dispatch.
const runLabels={idle:'대기',running:'실행 중',retrying:'실행 중',waiting:'승인 대기',stopped:'중단',failed:'실패',completed:'완료'};
const runEdges={
 idle:['running','stopped'], running:['running','retrying','waiting','failed','completed','stopped'],
 retrying:['retrying','running','waiting','failed','completed','stopped'],
 waiting:['running','failed','stopped'], stopped:[],failed:[],completed:[]
};
function initRun(s){
 if(s.run)return;
 const phase=Object.keys(runLabels).find(k=>runLabels[k]===s.status)||'idle';
 const m=s.messages.at(-1);
 if(m?.error)m.eventId??=s.uid+'/legacy/'+(s.messages.length-1);
 s.run={id:s.uid+'/legacy',source:'demo',seq:0,phase,errorId:m?.error&&!['completed','stopped'].includes(phase)?m.eventId:null,retry:s.retry??null};
}
function beginRun(s,source='demo',providerSessionId=null,resume=false,id=null){
 initRun(s);
 const prior=s.run;
 s.run={id:id||crypto.randomUUID(),source,providerSessionId,previousId:prior.id,seq:0,phase:'running',
  model:s.model,host:s.h,branch:s.branch,errorId:null,retry:resume?prior.retry:null};
 s.status=runLabels.running;
 return s.run.id
}
// The provider's own conversation, which means nothing to another provider.
const threadOf=(s,provider=s.provider)=>(s.run?.source??provider)===provider&&s.run?.providerSessionId||null;
function applyRunEvent(s,e){
 const r=s.run;
 if(!r||!e||e.sessionId!==s.uid||e.runId!==r.id||e.seq!==r.seq+1||
    !runEdges[r.phase]?.includes(e.phase))return false;
 const id=r.id+'/'+e.seq;
 const retry=e.retry??r.retry;
 if(e.retry&&(!Number.isSafeInteger(retry.attempt)||retry.attempt<0||
    !Number.isSafeInteger(retry.limit)||retry.limit<0||retry.attempt>retry.limit||
    retry.attempt<(r.retry?.attempt??0)))return false;
 if(e.phase==='retrying'&&retry&&(!retry.attempt||retry.attempt>retry.limit))return false;
 if(e.text!=null&&typeof e.text!=='string'||e.time!=null&&typeof e.time!=='string')return false;
 if(e.retry?.stopCondition!=null&&typeof e.retry.stopCondition!=='string')return false;
 if(e.diagnostic&&['title','expected','actual','location'].some(k=>e.diagnostic[k]!=null&&typeof e.diagnostic[k]!=='string'))return false;
 const failure=['failed','retrying'].includes(e.phase);
 if(e.text||e.phase==='failed'){
  s.messages.push({eventId:id,runId:r.id,model:r.model??s.model,text:e.text||'실행 실패',
   time:e.time??now(),error:failure,diagnostic:failure&&e.diagnostic?{...e.diagnostic}:null});
  if(failure)r.errorId=id
 }
 if(!failure&&e.phase!=='waiting')r.errorId=null;
 Object.assign(r,{seq:e.seq,phase:e.phase,retry:retry?{...retry}:null});
 s.status=runLabels[r.phase];
 return true
}
function demoAvailable(s){
 if(!s.run||s.run.source==='demo')return true;
 toast('실행 어댑터가 연결되지 않아 요청을 실행하지 않았어요.');
 return false
}
function demoTransition(s,phase){
 initRun(s);
 return applyRunEvent(s,{sessionId:s.uid,runId:s.run.id,seq:s.run.seq+1,phase})
}
function failureMessage(s){
 const last=s.messages.at(-1);
 if(last?.error&&!last.runId&&s.run?.id===s.uid+'/legacy'&&!['완료','중단'].includes(s.status))return last;
 return s.run?.errorId?s.messages.find(m=>m.eventId===s.run.errorId&&m.error):null
}
function failureLink(i){
 const s=state.sessions[i],m=failureMessage(s);
 return m?'jump:'+i+':'+s.messages.indexOf(m):'detail:'+i
}
function diagnosticText(m){
 const d=m?.diagnostic;
 return d?.expected!=null&&d.actual!=null?'예상 '+d.expected+' · 실제 '+d.actual:''
}
const deliveryLabel=mode=>({Queue:'대기열',Steer:'바로 반영',Interrupt:'중단 후 실행'})[mode]||'대기열';

// Older clients published empty assignments while waiting for test approval.
// Keep real turns, drafts, attachments, queued messages and the active team.
function unusedAssignment(t,main){
 return !!(main&&t.parentUid===main.uid&&t.worktree&&t.assignment&&
  !main.team?.members?.includes(t.uid)&&!t.workerWaiting&&!t.storedCount&&!t.messages?.length&&
  !t.draft&&!t.refs?.length&&!t.queue?.length&&!t.sent&&t.status==='대기'&&
  (!t.run||(t.run.id===t.uid+'/legacy'&&t.run.phase==='idle'&&!t.run.providerSessionId)))
}
