'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./notice.js'),'utf8');
const {noticeWatch,noticeTypes}=vm.runInNewContext(source.slice(0,source.indexOf('const notices='))+'\n({noticeWatch,noticeTypes})');
const run=(watch,row)=>[...watch([{key:'a',wait:'',count:0,result:null,...row}])].map(e=>e.type);

test('only what happens after the first look is announced, once',()=>{
 const w=noticeWatch();
 assert.deepEqual(run(w,{wait:'승인 대기',count:1}),[]);
 assert.deepEqual(run(w,{}),[]);
 assert.deepEqual(run(w,{wait:'승인 대기',count:1}),['approval']);
 assert.deepEqual(run(w,{wait:'승인 대기',count:1}),[]);
 assert.deepEqual(run(w,{wait:'승인 대기',count:2}),['approval']);
 assert.deepEqual(run(w,{wait:'승인 대기',count:1}),[]);
 assert.deepEqual(run(w,{wait:'질문 대기',count:1}),['question']);
 assert.deepEqual(run(w,{result:'1/completed'}),['done']);
 assert.deepEqual(run(w,{result:'1/completed'}),[]);
 // Planning a new request shows the previous result again for a moment.
 assert.deepEqual([run(w,{teamBusy:true}),run(w,{result:'1/completed'}),run(w,{}),run(w,{result:'2/completed'})],[[],[],[],['done']])
});
test('results are told apart by how the run ended',()=>{
 const after=(busy,end)=>{const w=noticeWatch();run(w,{});run(w,busy);return run(w,{result:'1/x',...end})};
 assert.deepEqual(after({},{failed:true}),['error']);
 assert.deepEqual(after({},{quiet:true}),[],'stopped by the user');
 assert.deepEqual(after({teamBusy:true},{team:'done'}),['team']);
 assert.deepEqual(after({teamBusy:true},{team:'failed'}),['error']);
 assert.deepEqual(after({teamBusy:true},{team:'interrupted'}),[]);
 assert.deepEqual(after({},{team:'done'}),['done'],'a later turn after a finished team')
});
test('a team is announced although the main run never changes',()=>{
 const after=(team,row={})=>{const w=noticeWatch();run(w,{result:'1/completed'});run(w,{teamBusy:true});return run(w,{result:'1/completed',team,...row})};
 assert.deepEqual(after('done'),['team']);
 assert.deepEqual(after('failed'),['error']);
 assert.deepEqual(after('interrupted'),[],'cancelled by the user');
 assert.deepEqual(after('done',{failed:true}),['team'],'an earlier run failed, the team did not');
 // The main answered by itself and no look fell between planning and the run.
 const w=noticeWatch();run(w,{result:'1/completed'});run(w,{teamBusy:true});run(w,{});
 assert.deepEqual(run(w,{result:'2/completed'}),['done'])
});
test('a computer that connects or returns is announced once per conversation at most',()=>{
 const w=noticeWatch(),look=(...rows)=>[...w([{key:'here',result:'1/completed'},...rows])].map(e=>e.key+' '+e.type);
 const peer=(key,row)=>({key,source:'p',wait:'',count:0,result:null,...row});
 const waits={wait:'승인 대기',count:1};
 look();
 assert.deepEqual(look(peer('p/old',waits),peer('p/run'),peer('p/idle',{result:'완료/09:00'})),[],'first list after start');
 assert.deepEqual(look(peer('p/old',waits),peer('p/run'),peer('p/idle',{result:'완료/09:00'}),peer('p/new',waits)),['p/new approval'],'started while connected');
 look();look();
 assert.deepEqual(look(peer('p/old',waits),peer('p/run',{result:'실패/10:00',failed:true}),peer('p/idle',{result:'완료/10:05'}),peer('p/unknown',waits),peer('p/later',{result:'완료/10:01'})),
  ['p/run error','p/idle done'],'what already waited and what was never seen stays quiet');
 assert.deepEqual(look(peer('p/old',waits),peer('p/run',{result:'실패/10:00',failed:true}),peer('p/idle',{result:'완료/10:05'}),peer('p/unknown',waits)),[]);
 look();
 assert.deepEqual(look(peer('p/old',waits),peer('p/idle',{...waits})),['p/idle approval'])
});
test('looks while the app settles only record',()=>{
 const w=noticeWatch(),row={key:'a',wait:'승인 대기',count:1,result:null};
 w([{...row,wait:'',count:0}]);
 assert.equal(w([row],true).length,0);
 assert.equal(w([row]).length,0);
 assert.equal(w([{...row,count:2}]).length,1)
});

test('a reservation that ends is announced once, whatever else the conversation did',()=>{
 const w=noticeWatch(),wait=(over,more)=>({failed:true,result:'1/failed'+(over||''),quiet:!over,plans:[{id:'q',last:true,open:!over,over:over||''}],...more});
 run(w,{});
 assert.deepEqual(run(w,{result:'1/failed',failed:true,plans:[{id:'q',last:true,open:false,over:''}]}),['error']);
 assert.deepEqual(run(w,wait()),[]);
 assert.deepEqual(run(w,wait('used')),['error']);
 assert.deepEqual(run(w,wait('used')),[]);
 // Reserved again and called off by the user, or started: nothing to say.
 assert.deepEqual([run(w,wait()),run(w,{...wait(),plans:[{id:'q',last:true,open:false,over:''}]}),run(w,wait()),run(w,{})],[[],[],[],[]]);
 // Its own attempt met the limit once more and it goes on waiting.
 assert.deepEqual(run(w,wait('',{result:'2/failed'})),[]);
 assert.deepEqual(run(w,{}),[]);
 assert.deepEqual(run(w,wait('expired',{result:'3/failed'})),['error']);
 // An earlier request ends its wait while another one runs.
 const v=noticeWatch(),old=over=>({plans:[{id:'q',last:false,open:!over,over:over||''}]});
 run(v,old());assert.deepEqual(run(v,old('account')),['error'])
});

test('a limit that ends while a result is unknown is one notice',()=>{
 const w=noticeWatch(),at=(wait,over)=>({failed:true,wait,count:wait?1:0,result:'1/failed'+over,quiet:!over,plans:[{id:'q',last:true,open:!over,over}]});
 run(w,at('',''));
 assert.deepEqual(run(w,at('결과 확인','used')),['approval']);
 assert.deepEqual([run(w,at('결과 확인','used')),run(w,at('','used'))],[[],[]])
});

// The whole module with the page around it replaced.
function app({mac=true,state='on',opened=null,askError=null,toast=()=>{}}={}){
 const calls=[],heard={},performed=[],timers=new Map(),document={hidden:false,addEventListener:(name,f)=>heard[name]=f};
 let timer=0;
 const c={sessions:[],rooms:[],away:new Set(),waits:[],now:1e6,open:'main'};
 const attention=fs.readFileSync(require.resolve('./attention.js'),'utf8');
 const page={mac,toast,desktop:{enabled:true},state:{sessions:c.sessions},dialog:{open:false},ui:{},
  document,Date:{now:()=>c.now},setTimeout:f=>{timers.set(++timer,f);return timer},clearTimeout:id=>timers.delete(id),
  window:{addEventListener:(name,f)=>heard[name]=f,__TAURI__:{event:{listen:async(name,f)=>{heard[name]=f}},
   core:{invoke:async(_,{request})=>{calls.push(request);if(askError&&request.action==='ask')throw askError;return request.action===(mac?'opened':'routine')?{key:opened}:{state}}}}},
  waitingChats:()=>c.waits,unreadChats:()=>[],openChat:()=>c.open,openMain:()=>c.main??c.open,realWorkspace:()=>true,projectFor:()=>({name:'Skiff Lab'}),
  teamBusy:s=>s.team?.phase==='working',hostQueue:{plans:s=>s.plans||[]},perform:go=>performed.push(go),
  setLine:(a,b)=>a+b,setToggle:a=>a,setGroup:(_,lines)=>lines,btn:(go,label)=>'['+go+' '+label+']',each:(a,f)=>a.map(f).join(''),save(){},
  remoteUI:{rooms:()=>c.rooms,offline:p=>c.away.has(p),keyOf:r=>r.peer+'/'+r.id+'/0',title:r=>r.name}};
 const recovery=fs.readFileSync(require.resolve('./recovery.js'),'utf8');
 const notices=vm.runInNewContext(attention.slice(0,attention.indexOf('const readKey='))+recovery.slice(0,recovery.indexOf('function recoverText'))+source+'\nnotices',page);
 const shown=()=>calls.filter(r=>r.action==='show').map(r=>r.key+' | '+r.title+' | '+r.body);
 const read=()=>calls.filter(r=>r.action==='read').map(r=>r.key);
 return {...c,c,page,notices,calls,heard,performed,shown,read,run:()=>{for(const [id,f] of [...timers])if(timers.delete(id))f()}}
}
test('a scheduled wait belongs to the daemon, a later manual request belongs to the window',()=>{
 const watch=noticeWatch();
 run(watch,{});
 for(const wait of ['승인 대기','질문 대기'])assert.deepEqual(run(watch,{wait,daemonWait:true,count:1}),[]);
 run(watch,{result:'1/completed'});
 assert.deepEqual(run(watch,{wait:'질문 대기',count:1}),['question'])
});
test('a cold click on a scheduled bot waits for the right catalog, on both platforms',async()=>{
 for(const mac of [true,false])for(const peer of ['','other']){
  const key=peer+'/topic/0',a=app({mac,opened:key});
  a.page.threads=[{id:'unrelated'},{id:'topic'}];
  a.page.liveBots={matches:(t,r)=>r.id===t.id};
  await a.notices.start();a.run();
  assert.deepEqual(a.performed,[]);
  a.rooms.push({id:'topic',peer,bot:true,name:'예약',status:'완료'});
  a.notices.sync();a.run();a.notices.sync();a.run();
  assert.deepEqual(a.performed,[peer?'peer:room:'+key:'thread:1'])
 }
});
test('a click waiting on another host does not interrupt a subsequent bot selection',async()=>{
 const a=app({mac:false,opened:'p/topic/0'});
 await a.notices.start();
 a.page.remoteUI.botRoom=()=>({key:'/another/1'});
 a.rooms.push({id:'topic',peer:'p',bot:true,name:'예약'});
 a.notices.sync();a.run();assert.deepEqual(a.performed,[])
});
test('save the user’s wait preferences before the last window exits',async()=>{
 const a=app(),actions=[];
 a.page.hostStore={flush:async()=>actions.push('flush')};
 a.page.save=async()=>actions.push('save');
 await a.notices.set('approval',false);await a.notices.set('question',false);
 assert.deepEqual(actions,['save','flush','save','flush'])
});
const main=extra=>({uid:'main',name:'필터 개선',parent:null,provider:'codex',run:{id:'1',phase:'completed'},...extra});
test('an authorization error is visible and leaves the macOS retry button available',async()=>{
 const errors=[],a=app({state:'ask',askError:'unavailable',toast:e=>errors.push(e)});
 await a.notices.start();await a.notices.ask();
 assert.deepEqual(errors,['unavailable']);
 assert.match(a.notices.view(),/noticeAsk/);
});
test('requests of workers and results of teams name the main conversation only',async()=>{
 const a=app();a.sessions.push(main(),{...main(),uid:'worker',parent:0});
 await a.notices.start();a.notices.sync();a.c.now+=6000;a.notices.sync();
 a.c.waits=[{key:'main',kind:'질문 대기',count:1,title:'필터 개선',go:'jump:1:2'}];
 a.notices.sync();a.notices.sync();
 assert.deepEqual(a.shown(),['main | 필터 개선 | 질문 대기 · Skiff Lab']);
 a.heard['notice-open']({payload:'main'});
 assert.deepEqual(a.performed,['jump:1:2']);
 a.c.waits=[];a.sessions[0].team={phase:'working'};a.notices.sync();
 a.sessions[0].team={phase:'done'};a.notices.sync();
 a.sessions[0].team={phase:'working'};a.notices.sync();
 a.sessions[0].team={phase:'interrupted',error:'병합 보류'};a.notices.sync();
 assert.deepEqual(a.shown().slice(1),['main | 필터 개선 | 팀 작업 완료 · Skiff Lab','main | 필터 개선 | 오류로 중단됨 · Skiff Lab'])
});
test('a limit names itself and why it no longer waits',async()=>{
 const a=app(),p={id:'q',last:true,open:false,over:'',text:'사용 한도 도달'},s=main({run:{id:'1',phase:'running'}});a.sessions.push(s);
 await a.notices.start();a.c.now+=6000;a.notices.sync();
 s.run.phase='failed';s.plans=[p];a.notices.sync();
 s.plans=[{...p,open:true}];a.notices.sync();
 // An approval of a worker is open as well: this is about the reservation.
 a.c.waits=[{key:'main',kind:'승인 대기',count:1,title:'필터 개선'}];a.notices.sync();
 s.plans=[{...p,over:'expired',text:'예약이 만료됐어요'}];a.notices.sync();a.notices.sync();
 assert.deepEqual(a.shown(),['사용 한도 도달','승인 대기','예약이 만료됐어요'].map(x=>'main | 필터 개선 | '+x+' · Skiff Lab'))
});
test('a reservation of a paired computer that ends is told once, one that waits is not',async()=>{
 const a=app(),room={peer:'p',id:'r',name:'원격 대화',host:'작업 PC',status:'실패',time:'10:00'},limit={id:'q',provider:'codex',state:'reserved',reset:9e6,over:null,open:true};
 a.sessions.push(main());a.rooms.push(room);
 await a.notices.start();a.c.now+=6000;a.notices.sync();
 room.limits=[limit];a.notices.sync();
 // Its own attempt was turned down again and is looked at.
 room.limits=[{...limit,state:'checking'}];a.notices.sync();
 assert.deepEqual(a.shown(),[]);
 room.limits=[{...limit,state:'unknown',over:'expired',open:false}];a.notices.sync();a.notices.sync();
 assert.deepEqual(a.shown(),['p/r/0 | 원격 대화 | 예약이 만료됐어요 · 작업 PC']);
 // One that was called off says nothing.
 room.limits=[limit];a.notices.sync();delete room.limits;a.notices.sync();
 assert.equal(a.shown().length,1)
});
test('what an earlier request came to says nothing about a later run',async()=>{
 const a=app(),s=main({run:{id:'2',phase:'running'}}),old={id:'q',last:false,open:false,over:'expired',text:'예약이 만료됐어요'};
 const next=async(phase,plans)=>{s.run.phase=phase;s.plans=plans;a.notices.sync();return a.shown().map(x=>x.split(' | ')[2])};
 a.sessions.push(s);s.plans=[old];
 await a.notices.start();a.c.now+=6000;a.notices.sync();
 assert.deepEqual(await next('failed',[old]),['오류로 중단됨 · Skiff Lab']);
 a.calls.length=0;s.run.id='3';await next('running',[old]);
 // This one waits for its plan and goes on by itself.
 assert.deepEqual(await next('failed',[old,{id:'n',last:true,open:true,over:'',text:'사용 한도 도달'}]),[]);
 // A team that fails later is not stopped by the limit of the last run.
 const p={id:'n',last:true,open:false,over:'',text:'사용 한도 도달'};
 s.plans=[p];s.team={phase:'working'};a.notices.sync();s.team={phase:'failed'};a.notices.sync();
 assert.deepEqual(a.shown().map(x=>x.split(' | ')[2]),['오류로 중단됨 · Skiff Lab'])
});
test('a paired conversation names the limit that stopped it and is quiet while it waits',async()=>{
 const a=app(),room={peer:'p',id:'r',name:'원격 대화',host:'작업 PC',status:'실행 중',time:'10:00'},limit={id:'q',last:true,provider:'codex',state:'checking',reset:null,over:null,open:false};
 const next=(status,time,...limits)=>{Object.assign(room,{status,time,limits});a.notices.sync();return a.shown().map(x=>x.split(' | ')[2])};
 a.sessions.push(main());a.rooms.push(room);
 await a.notices.start();a.c.now+=6000;a.notices.sync();
 assert.deepEqual(next('실패','10:01',limit),['사용 한도 도달 · 작업 PC']);
 a.calls.length=0;
 const wait={...limit,state:'reserved',reset:9e6,open:true};
 next('실패','10:01',wait);next('실행 중','10:05');
 assert.deepEqual(next('실패','10:06',wait),[],'turned down once more');
 next('실행 중','10:10');
 assert.deepEqual(next('실패','10:11',{...limit,last:false,state:'unknown',over:'expired'}),['오류로 중단됨 · 작업 PC'])
});
test('a remote conversation whose workers took part finishes as a team',async()=>{
 const a=app(),room={peer:'p',id:'r',name:'원격 대화',host:'작업 PC',status:'실행 중'};
 a.sessions.push(main());a.rooms.push(room,{peer:'p',id:'w',parent:'r',status:'실행 중'});
 await a.notices.start();a.c.now+=6000;a.notices.sync();
 a.rooms[1].status='완료';a.notices.sync();
 a.c.away.add('p');a.notices.sync();
 Object.assign(room,{status:'완료',time:'10:00'});a.c.away.clear();a.notices.sync();a.notices.sync();
 assert.deepEqual(a.shown(),['p/r/0 | 원격 대화 | 팀 작업 완료 · 작업 PC']);
 // Ordinary completion is off by default.
 room.status='실행 중';a.notices.sync();Object.assign(room,{status:'완료',time:'10:09'});a.notices.sync();
 assert.equal(a.shown().length,1)
});
test('a click that started the app waits for the other computer',async()=>{
 const a=app({opened:'p/r/0'});a.sessions.push(main());
 await a.notices.start();
 assert.deepEqual(a.performed,[]);
 a.rooms.push({peer:'p',id:'r',status:'완료'});a.notices.sync();a.run();
 assert.deepEqual(a.performed,['peer:room:p/r/0']);
 const b=app({opened:'p/r/0'});b.sessions.push(main());
 await b.notices.start();b.c.open='other';b.notices.sync();b.c.open='main';
 b.rooms.push({peer:'p',id:'r',status:'완료'});b.notices.sync();b.run();
 assert.deepEqual(b.performed,[],'the user went elsewhere first')
});
test('starting or returning to Skiff on macOS keeps the notifications of other conversations',async()=>{
 const a=app();a.sessions.push(main(),{...main(),uid:'other'});
 a.notices.sync();await a.notices.start();a.heard.focus();a.heard['notice-focus']();a.run();
 assert.deepEqual(a.read(),['main'],'only the conversation on screen');
 assert.ok(a.calls.every(r=>r.action!=='clear'));
 a.notices.sync();a.run();
 assert.deepEqual(a.read(),['main'],'drawing the same conversation again asks nothing');
 a.c.open='worker';a.c.main='other';a.notices.sync();a.run();
 assert.deepEqual(a.read(),['main','other'],'a worker reads its main conversation');
 a.c.main=null;a.c.open=null;a.heard['notice-focus']();a.run();
 a.c.open='main';a.page.document.hidden=true;a.heard['notice-focus']();a.run();
 assert.equal(a.read().length,2,'no conversation in view');
 a.page.document.hidden=false;a.heard.visibilitychange();a.run();
 assert.deepEqual(a.read().slice(2),['main']);
 assert.deepEqual(a.shown(),[])
});
test('a click is opened before the conversation it replaces can count as read',async()=>{
 const a=app({opened:'other'});a.sessions.push(main(),{...main(),uid:'other'});
 a.page.perform=go=>{a.performed.push(go);a.c.open=a.sessions[+go.split(':')[1]].uid;a.notices.sync()};
 a.notices.sync();
 const started=a.notices.start();
 // Focus and drawing arrive while the click that started the app is fetched.
 a.heard['notice-focus']();a.notices.sync();a.run();
 await started;a.run();
 assert.deepEqual([a.performed,a.read()],[['session:1'],['other']]);
 // While running, macOS brings the window forward first.
 a.heard['notice-focus']();a.heard['notice-open']({payload:'main'});a.run();
 assert.deepEqual([a.performed.at(-1),a.read()],['session:0',['other','main']])
});
test('nothing counts as read while a click waits for the other computer',async()=>{
 const a=app({opened:'p/r/0'});a.sessions.push(main(),{...main(),uid:'other'});
 await a.notices.start();a.run();a.heard['notice-focus']();a.run();
 assert.deepEqual(a.read(),[]);
 a.c.now+=31000;a.run();
 assert.deepEqual(a.read(),['main'],'the computer never came');
 // A later click replaces the one that waits.
 a.heard['notice-open']({payload:'p/r/0'});a.heard['notice-open']({payload:'main'});
 a.rooms.push({peer:'p',id:'r',status:'완료'});a.notices.sync();a.run();
 assert.deepEqual(a.performed,['session:0'])
});
test('requests kept across a restart are not announced again',async()=>{
 const a=app();a.sessions.push(main());
 a.c.waits=[{key:'main',kind:'승인 대기',count:1,title:'필터 개선',go:'session:0'}];
 await a.notices.start();a.notices.sync();a.c.now+=6000;a.notices.sync();
 assert.deepEqual(a.shown(),[])
});
test('Windows clears desktop chat notifications and asks for a pending daemon click on startup',async()=>{
 const a=app({mac:false});a.sessions.push(main());
 await a.notices.start();a.notices.sync();a.c.now+=6000;a.notices.sync();
 a.c.waits=[{key:'main',kind:'승인 대기',count:1,title:'필터 개선',go:'session:0'}];a.notices.sync();
 a.heard.focus();a.run();
 assert.deepEqual(a.calls.map(r=>r.action),['clear','status','routine','show','clear'])
});
test('settings name the system that blocks notifications',async()=>{
 const text=async options=>{const a=app(options);await a.notices.start();return a.notices.usable()?a.notices.view():''};
 assert.match(await text({state:'blocked'}),/macOS 시스템 설정에서 Skiff 알림이 꺼져/);
 assert.match(await text({state:'blocked',mac:false}),/Windows 설정에서 Skiff 알림이 꺼져/);
 assert.match(await text({state:'ask'}),/\[noticeAsk 허용\]/);
 assert.doesNotMatch(await text({state:'on'}),/허용|꺼져/);
 assert.equal(await text({state:'unsupported'}),'');
 const windows=app({mac:false});await windows.notices.start();
 assert.deepEqual(windows.calls.map(r=>r.action),['clear','status','routine'])
});
test('defaults follow the notification document',()=>{
 assert.deepEqual(Object.entries(noticeTypes).filter(([,v])=>v[1]).map(([k])=>k),['approval','question','error','team'])
});
