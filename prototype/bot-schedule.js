'use strict';
// Only an explicit save on the owner arms a clock. An old time, a draft,
// a quoted answer or a message arriving from a peer is never a trigger.
const botClock=(()=>{
 const week=['일','월','화','수','목','금','토'];
 const two=v=>String(v).padStart(2,'0');
 const day=d=>[d.getFullYear(),two(d.getMonth()+1),two(d.getDate())].join('-');
 const defaults=()=>({repeat:'manual',missed:'once',overlap:'queue',grace:180});
 const sameTarget=(a,b)=>!a&&!b||!!a&&!!b&&a.root===b.root&&a.id===b.id;
 function samePlan(a,b){
  return !!a&&['scheduleHost','scheduleState','botId','name','time','instruction'].every(k=>a[k]===b[k])&&
   sameTarget(a.projectLink,b.projectLink)&&['repeat','date','weekday','minutes','grace','missed','overlap'].every(k=>a.rule?.[k]===b.rule?.[k])
 }
 // Registration and the window snapshot can lose a reply independently.
 // Match the exact revision before clearing the user's draft. In particular
 // a rejected new schedule must never start on a later, unrelated save.
 async function commit(rows,index,r,{persist,publish,status}){
  const prev=rows[index];
  if(samePlan(prev,r)&&prev.revision)r.revision=prev.revision;
  rows[index]=r;
  try{
   await persist();
   if(!r.enabled&&prev?.scheduleState!=='active')return;
   let failure,st;
   try{await publish()}catch(e){failure=e}
   try{st=await status()}catch(e){failure??=e}
   const found=st?.schedules?.find(p=>p.id===r.uid);
   if(st?.routineSync===1&&st.id===r.scheduleHost&&(r.enabled?found?.revision===r.revision:!found))return;
   throw failure||Error('예약 저장을 확인하지 못했어요. 봇과 프로젝트 연결을 확인하세요.')
  }catch(e){
   if(rows[index]===r){
    if(prev)rows[index]=prev;else rows.splice(index,1);
    await persist();
    try{await publish(true)}catch{
     throw Error('데몬에서 변경 여부를 확인하지 못했어요. 다시 연결한 뒤 예약 상태를 확인하세요.')
    }
   }
   throw e
  }
 }
 function catalog(data,host){
  const schedules=[];
  for(const r of data.routines||[]){
   if(!host||r.scheduleState!=='active'||r.scheduleHost!==host||!r.rule||!r.revision)continue;
   const p=data.botProfiles[r.bot];
   if(!p||p.shareId!==r.botId)continue;
   const link=r.projectLink;
   const t=data.botThreads.find(t=>t.botId===r.botId&&(link?t.projectHome&&sameTarget(t.projectLink,link):t.home));
   if(!t)continue;
   schedules.push({id:r.uid,host,revision:r.revision,scope:'b:'+p.shareId,topic:t.roomId||t.uid,
    root:link?.root,projectScope:link?'p:'+link.id:null,name:r.name,prompt:r.instruction,rule:{...r.rule,time:r.time}})
  }
  return schedules
 }
 function adopt(data,rooms){
  let changed=false;
  const known=new Map(data.botThreads.map(t=>[t.roomId||t.uid,t]));
  for(const r of rooms.filter(r=>r.bot&&r.scheduledAt&&!r.peer).sort((a,b)=>a.runAt-b.runAt)){
   const bot=data.botProfiles.findIndex(p=>'b:'+p.shareId===r.scope);
   const routine=data.routines.findIndex(v=>v.uid===r.routineId);
   if(bot<0||routine<0)continue;
   const p=data.botProfiles[bot],link=r.botProject&&{id:r.projectScope.slice(2),root:r.botProject,name:r.repo||'연결 확인 필요'};
   let t=known.get(r.id);
   if(!t){
    const date=new Date(r.runAt);
    t={uid:r.id,bot,botId:p.shareId,name:r.name,draft:'',messages:[],live:true,runId:r.id,routine,routineId:r.routineId,
     date:day(date),time:date.toTimeString().slice(0,5),projectLink:link||null,runAt:r.runAt,
     scheduledAt:r.scheduledAt,scheduledFrom:r.scheduledFrom,scheduledCount:r.scheduledCount};
    data.botThreads.push(t);known.set(r.id,t);changed=true
   }
   if(t.botId!==p.shareId||t.routineId!==r.routineId)continue;
   const last=r.scheduleResult;
   if(last&&(!t.latest||last.seq>t.latest.seq||last.run===t.latest.run&&r.status&&r.status!==t.latest.status)){
    const status=['승인 대기','질문 대기'].includes(r.status)?'확인 필요':last.status;
    if(t.latest?.seq>=last.seq&&status===t.latest.status)continue;
    t.latest={run:last.run,seq:last.seq,status,time:new Date(last.at).toTimeString().slice(0,5),text:status};changed=true
   }else if(!last&&r.scheduleError&&!t.latest){
    t.latest={seq:0,status:'중단',time:t.time,text:r.scheduleError};changed=true
   }
  }
  return changed
 }
 function label(r,plan){
  if(!r.rule||r.scheduleState==='draft')return r.instruction?'수동':'초안';
  if(r.scheduleState==='paused')return '일시정지';
  if(!plan||plan.revision!==r.revision)return '예약 확인 중';
  if(plan.waiting)return '실행 대기';
  if(plan.notice)return '확인 필요';
  if(!plan.next)return '예약 종료';
  const c=r.rule;
  if(c.repeat==='interval')return c.minutes+'분마다';
  const when=new Date(plan.next);
  const prefix=c.repeat==='once'?when.getMonth()+1+'/'+when.getDate():c.repeat==='weekly'?week[c.weekday]+'요일':c.repeat==='weekdays'?'평일':'매일';
  return prefix+' '+r.time
 }
 // Parse only a leading schedule or a named edit. Every match opens an
 // editable review in the existing routine form, never a hidden model call.
 function timing(raw,now){
  const every=raw.match(/^(\d+)\s*(분|시간)\s*마다\s*/);
  if(every){
   return {rule:{repeat:'interval',minutes:Number(every[1])*(every[2]==='시간'?60:1)},time:'09:00',rest:raw.slice(every[0].length)}
  }
  const m=raw.match(/^(매일|평일(?:마다)?|매주\s*[일월화수목금토]요일|오늘|내일|모레|\d{4}-\d\d-\d\d)?\s*(오전|오후)?\s*(\d{1,2})(?::(\d\d)|시(?:\s*(?:(\d{1,2})분|(반)))?)(?:에|마다|로|으로)?\s*/);
  if(!m)return null;
  const stamp=m[1]||'',ampm=m[2],h=Number(m[3]),min=Number(m[4]||m[5]||(m[6]?30:0));
  if((ampm&&(h<1||h>12))||h>23||min>59)return null;
  const hour=ampm?h%12+(ampm==='오후'?12:0):h;
  const time=two(hour)+':'+two(min),rest=raw.slice(m[0].length);
  const rule=stamp==='매일'?{repeat:'daily'}:stamp.startsWith('평일')?{repeat:'weekdays'}:
   stamp.startsWith('매주')?{repeat:'weekly',weekday:week.indexOf(stamp.at(-3))}:null;
  if(rule)return {time,rule,rest};
  const at=new Date(now);at.setHours(hour,min,0,0);
  at.setDate(at.getDate()+(stamp==='모레'?2:stamp==='내일'||!stamp&&at<=now?1:0));
  return {time,rule:{repeat:'once',date:/^\d/.test(stamp)?stamp:day(at)},rest,noDay:!stamp}
 }
 function intent(text,items,now=new Date()){
  const raw=text.trim().replace(/^\/(?:예약|schedule)\s+/i,'');
  if(!raw||raw.length>16000)return;
  const clean=name=>name.trim().replace(/[을를]$/,'').replace(/(?:\s*(?:루틴|예약))$/,'').trim().replace(/^["'“‘]|["'”’]$/g,'');
  const find=name=>{
   const key=clean(name);
   const matches=items.filter(v=>!key||v.name===key);
   return matches.length===1?matches[0]:null
  };
  const control=raw.match(/^(.*?)\s*(일시\s*정지|잠시\s*중지|중지|재개|다시\s*시작|다시\s*켜)(?:해|시켜)?\s*(?:줘|주세요)?[.!]?$/);
  if(control){
   const r=find(control[1]);
   if(r?.rule&&r.rule.repeat!=='manual'&&(clean(control[1])||/예약|루틴/.test(raw)))
    return {row:r.uid,edit:{...r,scheduleState:/재개|다시/.test(control[2])?'active':'paused'}}
  }
  const change=raw.match(/^(.*?)(?=(?:매일|매주|평일|오전|오후|내일|오늘|모레|\d))(.+?)(?:으로|로)?\s*(?:변경|바꿔|옮겨|수정)(?:해)?\s*(?:줘|주세요)?[.!]?$/);
  if(change){
   const r=find(change[1]),t=timing(change[2],now);
   if(r&&t&&!t.rest.trim()&&(clean(change[1])||/루틴|예약/.test(raw))){
    return {row:r.uid,edit:{...r,time:t.time,rule:t.noDay&&r.rule&&['daily','weekdays','weekly'].includes(r.rule.repeat)?r.rule:
     {...defaults(),...r.rule,...t.rule},scheduleState:r.scheduleState==='paused'?'paused':'active'}}
   }
  }
  const t=timing(raw,now);
  if(!t||t.noDay&&!/예약/.test(text)||/[?？]$/.test(raw))return;
  const prompt=t.rest.replace(/\s*(?:으?로\s*)?예약(?:해|해\s*줘|해\s*주세요)?[.!]?$/,'').trim();
  if(!prompt)return;
  return {row:null,edit:{name:prompt.split('\n')[0].slice(0,60),instruction:prompt,time:t.time,
   rule:{...defaults(),...t.rule},scheduleState:'active'}}
 }
 return {defaults,week,day,catalog,adopt,label,intent,sameTarget,commit}
})();
if(typeof module!=='undefined'&&module.exports)module.exports=botClock;
