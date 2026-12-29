'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const clock=require('./bot-schedule.js');
const evening=new Date(2026,11,31,20);
const parse=(text,rows=[])=>clock.intent(text,rows,evening);
test('bot conversation previews one-off dates, local noon, intervals and weekdays',()=>{
 const daily=parse('매일 오전 9시 반에 업무를 정리해줘').edit;
 assert.equal(daily.instruction,'업무를 정리해줘');
 assert.equal(daily.time,'09:30');
 assert.deepEqual(daily.rule,{repeat:'daily',missed:'once',overlap:'queue',grace:180});
 assert.equal(parse('매주 금요일 오후 12시 20분에 정리해 줘').edit.rule.weekday,5);
 assert.equal(parse('평일 18:10에 브리핑').edit.rule.repeat,'weekdays');
 assert.equal(parse('내일 오전 12시에 요약해 줘').edit.time,'00:00');
 assert.equal(parse('내일 오전 12시에 요약해 줘').edit.rule.date,'2027-01-01');
 assert.equal(parse('오후 1시에 점검 예약해줘').edit.rule.date,'2027-01-01');
 assert.equal(parse('2시간마다 확인').edit.rule.minutes,120);
 assert.equal(parse('2027-01-04 21:30에 빌드 확인').edit.rule.date,'2027-01-04');
 for(const text of ['좋아','매일 오전 9시에 할 수 있어?','작업 재개','이 작업 중지','오전 9시에 무슨 일 있었지','문서에 매일 7시라고 써줘','매일 24:30에 확인'])assert.equal(parse(text),undefined,text)
});
test('named changes preserve target, instruction and cadence, and never pick between two identical names',()=>{
 const r={uid:'a',name:'업무 확인',instruction:'keep',scheduleState:'active',rule:{repeat:'weekly',weekday:1}};
 const rows=[r,{...r,uid:'b',name:'다른 일'}];
 const change=parse('업무 확인 루틴 오후 2시로 변경해줘',rows);
 assert.equal(change.row,'a');
 assert.equal(change.edit.time,'14:00');
 assert.deepEqual(change.edit.rule,r.rule);
 assert.equal(change.edit.instruction,'keep');
 assert.equal(parse('업무 확인 예약 일시정지해줘',rows).edit.scheduleState,'paused');
 assert.equal(parse('업무 확인 예약 재개해줘',rows).edit.scheduleState,'active');
 assert.equal(parse('업무 확인 예약 일시정지해줘',[r,{...r,uid:'c'}]),undefined);
 assert.equal(parse('예약 중지',rows),undefined);
 assert.equal(r.scheduleState,'active')
});
function state(){
 return {botProfiles:[{shareId:'bot'}],botThreads:[{botId:'bot',home:true,uid:'home',roomId:'published',draft:'PRIVATE'}],
  routines:[{name:'report',uid:'r',instruction:'work',bot:0,botId:'bot',scheduleState:'draft',time:'11:45',enabled:true}]}
}
test('legacy times, unconfirmed form drafts, other hosts and paused rules have no clock',()=>{
 const data=state(),r=data.routines[0];
 const plans=()=>clock.catalog(data,'here');
 assert.deepEqual(plans(),[]);
 Object.assign(r,{rule:{repeat:'daily'},scheduleState:'active',revision:'new',scheduleHost:'elsewhere'});
 assert.deepEqual(plans(),[]);
 r.scheduleHost='here';
 assert.equal(plans()[0].topic,'published');
 assert.doesNotMatch(JSON.stringify(plans()),/PRIVATE/);
 r.scheduleState='paused';
 assert.deepEqual(plans(),[]);
 r.scheduleState='active';r.projectLink={id:'one',root:'repo'};
 assert.deepEqual(plans(),[]);
 data.botThreads.push({uid:'p',botId:'bot',projectHome:true,projectLink:{...r.projectLink}});
 assert.equal(plans()[0].topic,'p');
 r.projectLink.root='other';
 assert.deepEqual(plans(),[])
});
test('a daemon-created conversation is adopted once, in order, without copying peers or erasing drafts',()=>{
 const data=state();
 const room={id:'run',scope:'b:bot',bot:true,runAt:10000,scheduledAt:9000,routineId:'r',name:'report',
  scheduleResult:{run:'done',seq:4,status:'완료',at:11000}};
 const list=[{...room,peer:'other',id:'other'},room,{...room,id:'early',runAt:8000}];
 assert.ok(clock.adopt(data,list));
 assert.equal(data.botThreads.length,3);
 assert.deepEqual(data.botThreads.map(t=>t.uid),['home','early','run']);
 data.botThreads[2].draft='working';
 assert.equal(clock.adopt(data,list),false);
 assert.equal(data.botThreads[2].latest.status,'완료');
 assert.equal(data.botThreads[2].draft,'working');
 assert.equal(data.botThreads[0].draft,'PRIVATE')
});
test('a lost registration reply is acknowledged by the same clock, not a second timer',async()=>{
 const rows=[],r={uid:'r',revision:'a',scheduleHost:'local',enabled:true,scheduleState:'active',rule:{repeat:'interval',minutes:10}};
 let sends=0;
 const io={persist:async()=>{},publish:async()=>{sends++;throw Error('lost reply')},
  status:async()=>({id:'local',routineSync:1,schedules:[{id:'r',revision:'a'}]})};
 await clock.commit(rows,0,r,io);
 assert.equal(sends,1);
 assert.equal(rows.length,1);
 await clock.commit(rows,0,{...r,revision:'b'},io);
 assert.equal(rows[0].revision,'a','no-op save must not restart the interval')
});
test('failed new registration, edit or pause reverts and republishes the last confirmed state',async()=>{
 const rows=[],r={uid:'r',revision:'a',scheduleHost:'local',enabled:true,scheduleState:'active',rule:{repeat:'daily'}};
 let forced=0;
 const io={persist:async()=>{},publish:async(force)=>{if(force)forced++},
  status:async()=>({id:'local',routineSync:1,schedules:[]})};
 await assert.rejects(clock.commit(rows,0,r,io),/예약 저장/);
 assert.deepEqual(rows,[]);
 rows.push(r);
 io.status=async()=>({id:'local',routineSync:1,schedules:[{id:'r',revision:'a'}]});
 await assert.rejects(clock.commit(rows,0,{...r,name:'edit',revision:'b'},io),/예약 저장/);
 await assert.rejects(clock.commit(rows,0,{...r,scheduleState:'paused',enabled:false},io),/예약 저장/);
 assert.equal(forced,3);
 assert.deepEqual(rows,[r]);
 io.status=async()=>({id:'other',routineSync:1,schedules:[{id:'r',revision:'a'}]});
 await assert.rejects(clock.commit(rows,0,{...r},io),/예약 저장/)
});
