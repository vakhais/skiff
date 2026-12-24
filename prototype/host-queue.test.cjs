'use strict';
// The real outbox against a small host that keeps requests the way
// host/queue.rs does. docs/44 stage 1: nothing typed is lost, nothing runs
// twice, and nothing runs after a confirmed cancel.
const {test}=require('node:test');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=f=>fs.readFileSync(path.join(__dirname,f+'.js'),'utf8');
const wait=(ms=8)=>new Promise(r=>setTimeout(r,ms));
const plain=v=>JSON.parse(JSON.stringify(v));

function fakeHost(){
 const rows=new Map(),queues=new Map(),calls=[],started=[];
 const h={rows,calls,started,old:false,down:false,loseReply:0,refuse:null,changed:null};
 const q=s=>queues.get(s)||queues.set(s,{version:0,pause:null,held:false,context:''}).get(s);
 const waiting=s=>[...rows.values()].filter(x=>x.session===s&&x.state==='waiting').sort((a,b)=>a.rank-b.rank);
 const list=s=>({session:s,version:q(s).version,pause:q(s).pause,held:q(s).held,items:[...rows.values()].filter(x=>x.session===s&&x.state==='window').concat(waiting(s))
  .map((x,i)=>({id:x.id,state:x.state,version:x.version,text:x.body.text,refs:x.body.refs,live:x.body.live,window:x.body.window,ask:x.body.ask,...(i||!q(s).note?{}:{reason:q(s).note})})),
  ...(h.recover?{recover:1,recovery:[...rows.values()].filter(x=>x.session===s&&['failed','retry'].includes(x.state)).map(x=>
   ({id:x.id,run:x.id,runs:[x.id],state:x.state,version:x.version,class:'partial',act:'continue',redo:'continue',done:1,open:0,auto:{used:0,limit:3},text:x.body.text,refs:x.body.refs}))}:{})});
 const bump=s=>{q(s).version++;h.changed?.({session:s,version:q(s).version})};
 h.queue=q;h.list=list;h.bump=bump;
 h.command=async(kind,a)=>{
  calls.push([kind,plain(a)]);
  if(kind!=='queue')return {ok:true};
  if(h.old)throw '알 수 없는 명령입니다.';
  if(h.down)throw 'connection refused';
  a=plain(a);
  // As the daemon does: the name says that there are references.
  const cited=!!a.request?.refs?.some?.(r=>r.cite);
  if(/Cited$/.test(a.action)){if(h.older||!cited)throw '요청을 확인해 주세요.';a.action=a.action.slice(0,-5)}
  else if(cited)throw Error('it would run without them');
  const reply=answer(a);
  if(h.gate&&a.action===h.gate.action)await h.gate.wait;
  if(['submit','revise'].includes(a.action)&&h.loseReply){h.loseReply--;throw 'connection reset'}
  return plain(reply)
 };
 // As settle and attempts.rs do when a run ends without a result.
 h.fail=id=>{const x=rows.get(id);x.state='failed';x.version++;h.busy=false;if(waiting(x.session).length)q(x.session).pause='failed';bump(x.session)};
 function answer(a){
  const s=a.session,x=rows.get(a.request);
  switch(a.action){
   case 'list':return s?list(s):{queues:[...queues.keys()].map(list),...(h.recover?{recover:1,limits:{main:3,worker:3}}:{})};
   case 'limits':return {limits:{main:a.main??3,worker:a.worker??3}};
   case 'again':
    if(x.state!=='failed'||x.version!==a.version)return {conflict:true,request:{state:x.state},queue:list(s)};
    if(h.draft)return {draft:h.draft,queue:list(s)};
    x.state='running';x.version++;q(s).pause=null;h.busy=true;started.push(x.id);bump(s);return {ok:true,queue:list(s)};
   case 'revise':{
    const old=rows.get(a.id),of=rows.get(a.of),print=JSON.stringify([a.of,a.version??null,a.request]);
    if(old){if(old.print!==print)throw '다른 내용입니다.';return {id:a.id,state:old.state,queue:list(s)}}
    if(!of||of.session!==s)throw '이 대화에서 원래 요청을 확인하지 못했어요. 새 메시지로 보내세요.';
    const replaces=['failed','retry'].includes(of.state)&&a.version===of.version;
    if(!replaces&&(a.version!=null||!['running','done'].includes(of.state)))return {conflict:true,request:{state:of.state},queue:list(s)};
    if(replaces){of.state='replaced';q(s).pause=null}
    rows.set(a.id,{id:a.id,session:s,state:'waiting',version:1,rank:replaces?-1:Date.now()+rows.size,body:a.request,print});
    bump(s);h.run(s);return {id:a.id,state:rows.get(a.id).state,queue:list(s)}
   }
   case 'status':return {requests:a.requests.map(id=>({id,state:rows.get(id)?.state||'unseen'}))};
   case 'submit':{
    const old=rows.get(a.id);
    if(old){
     if(old.state!=='cancelled'&&old.print!==JSON.stringify(a.request))throw '다른 내용입니다.';
     return {id:a.id,state:old.state,queue:list(s)}
    }
    if(h.refuse)throw h.refuse;
    if(a.age>6*86400)return {id:a.id,state:'unknown',queue:list(s)};
    if(a.held)q(s).held=true;
    if(a.pause)q(s).pause=a.pause;
    q(s).context=a.context;
    rows.set(a.id,{id:a.id,session:s,state:'waiting',version:1,rank:Date.now()+rows.size,body:a.request,print:JSON.stringify(a.request)});
    bump(s);h.run(s);
    return {id:a.id,state:rows.get(a.id).state,queue:list(s)}
   }
   case 'cancel':
    if(!x)rows.set(a.request,{id:a.request,session:s,state:'cancelled'});
    else if(x.state!=='waiting'&&x.state!=='cancelled'||x.state==='waiting'&&a.version&&a.version!==x.version)return {conflict:true,queue:list(s)};
    else x.state='cancelled';
    bump(s);return {ok:true,queue:list(s)};
   case 'edit':
    if(x.version!==a.version||x.state!=='waiting')return {conflict:true,queue:list(s)};
    x.body.text=a.text;x.version++;bump(s);return {ok:true,queue:list(s)};
   case 'move':{
    if(q(s).version!==a.queue)return {conflict:true,queue:list(s)};
    const others=waiting(s).filter(y=>y!==x),at=a.before?others.findIndex(y=>y.id===a.before):others.length;
    others.splice(at,0,x);others.forEach((y,i)=>{y.rank=i});bump(s);return {ok:true,queue:list(s)}
   }
   case 'resume':q(s).pause=null;bump(s);h.run(s);return {ok:true,queue:list(s)};
   case 'hold':q(s).held=a.on;if(!a.on&&!a.ok&&waiting(s).length)q(s).pause='failed';bump(s);h.run(s);return {ok:true,queue:list(s)};
   case 'claim':
    if(x.state!=='waiting'||x.version!==a.version||waiting(s)[0]!==x)return {conflict:true,queue:list(s)};
    x.state='window';x.version++;q(s).held=true;bump(s);return {ok:true,item:{...x.body,id:x.id,state:x.state,version:x.version},queue:list(s)};
   case 'claimed':
    if(x.state!=='window')return {ok:true,queue:list(s)};
    if(a.ok)x.state='done';
    else{x.state='waiting';q(s).held=!!a.held;if(a.direct)delete x.body.window;else if(!a.retry)q(s).pause=a.pause}
    bump(s);h.run(s);return {ok:true,queue:list(s)};
   case 'context':q(s).context=a.text;return {ok:true};
  }
  throw Error(a.action)
 }
 h.busy=false;
 h.run=s=>{
  const head=waiting(s)[0];
  if(!head||q(s).pause||q(s).held)return;
  if(h.busy){if(!q(s).note){q(s).note='active';bump(s)}return}
  q(s).note=null;
  if(head.body.window){q(s).note='window';return bump(s)}
  h.busy=true;head.state='running';started.push(head.id);bump(s)
 };
 h.end=s=>{for(const x of rows.values())if(x.session===s&&x.state==='running')x.state='done';h.busy=false;bump(s);h.run(s)};
 h.texts=()=>started.map(id=>rows.get(id).body.text);
 return h
}

function setup({host=fakeHost(),map=new Map(),files=null,main=false}={}){
 const s={uid:'s1',provider:'codex',localId:'front',parent:null,messages:[],draft:'',refs:[],queue:[]},noop=()=>{},notes=[];
 const localStorage={getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>{if(localStorage.full)throw Error('quota');map.set(k,String(v))},removeItem:k=>map.delete(k),
  key:i=>[...map.keys()][i],get length(){return map.size}};
 const env=vm.createContext({state:{sessions:[s]},desktop:{enabled:true},dialog:{open:false},ui:{},crypto,TextEncoder,Date,console:{info:noop,warn:console.warn},
  localStorage,navigator:{},storageKey:'t',writing:false,planSessions:new Set(),pickedFiles:new Map(files?[['s1',files]]:[]),
  permissionLevels:{1:{name:'edit'},4:{name:'auto'}},cur:()=>s,localRoot:()=>({id:'front',level:4}),projectFor:()=>main?{repos:['front','back']}:null,now:()=>'10:00',
  modeOf:()=>files?1:4,explorerModel:()=>({forLocal:()=>null}),remoteUI:{offline:()=>false,current:()=>null,repaintTree:noop},agentOn:()=>!files,
  reviewIds:new Set(),reviewView:{attach:noop,beforeTeam:noop},nameOnFirstSend:noop,localHost:()=>host,toast:v=>notes.push(v),save:noop,render:noop,
  focusDraft:noop,update:noop,closeModal:noop,showActivity:noop,refreshFileTree:noop,gitView:{refresh:noop},endApprovals:noop,initRun:noop,
  liveBrowser:{discard:noop},esc:x=>x,each:(l,f)=>l.map(f).join(''),ic:n=>n,btn:noop,$:()=>null,pendingQueue:()=>'',queueItems:()=>'',patchLiveContent:noop,peerWaiting:()=>'',
  setTimeout,clearTimeout,document:{addEventListener:noop}});
 const data=read('data'),from=data.indexOf('const queuePrefix='),to=data.indexOf('function sharedSnapshot');
 vm.runInContext(data.slice(from,to)+'\nfunction exclusive(action){return action()}',env);
 for(const f of ['runs','codex','places','links','scheduler','team','live-queue','steer','host-queue','recovery'])vm.runInContext(read(f),env);
 vm.runInContext('requestUsage=()=>{};teamPaint=()=>{};globalThis.hq=hostQueue;globalThis.fix=recovery',env);
 if(main)env.routingRoots=()=>[{id:'front',level:4},{id:'back',level:4}];
 s.queue=plain(env.pendingItems(s));
 host.changed=e=>env.hq.event(e);
 const say=text=>{s.draft=text;return env.submitLive(s)};
 return {env,s,say,host,map,notes,localStorage,out:()=>plain(env.pendingItems(s)),rows:()=>plain(vm.runInContext('queueOf(state.sessions[0])',env)),
  start:()=>env.hq.start(),act:(...a)=>env.hq.act(s,...a),status:()=>env.hq.status(s)}
}
const submits=h=>h.calls.filter(([k,a])=>k==='queue'&&a.action==='submit').map(x=>x[1]);

test('a daemon that is still the older one runs nothing without its references',async()=>{
 const t=setup();await t.start();
 t.host.older=true;t.s.refs=[{cite:'c1',type:'file',session:'s1',label:'@파일 · a.txt'}];
 await t.say('이 파일 설명');
 assert.deepEqual(t.host.texts(),[]);assert.equal(submits(t.host).length,0,'never under the old name');
 const [item]=t.out();
 assert.equal(item.failed,'요청을 확인해 주세요.');assert.deepEqual(item.refs.map(r=>r.cite),['c1']);
 // Any other message goes to it as before.
 const plainOne=setup({host:Object.assign(fakeHost(),{older:true})});await plainOne.start();
 await plainOne.say('그냥');assert.deepEqual(plainOne.host.texts(),['그냥'])
});

test('a first message of the start screen keeps its id over a crash',async()=>{
 const host=fakeHost(),first={id:'11111111-1111-8111-8111-111111111111',text:'첫 지시'};
 const one=setup({host});await one.start();
 one.s.first={...first};await one.say('첫 지시');
 // Nothing this window wrote was kept, and the draft was sent once more.
 const two=setup({host});await two.start();
 two.s.first={...first};await two.say('첫 지시');
 assert.deepEqual(host.texts(),['첫 지시']);assert.deepEqual(two.out(),[]);
 assert.ok(!('first' in two.s));
 // Other words, or the same ones later, are requests of their own.
 host.end('s1');await two.say('첫 지시');
 assert.deepEqual(host.texts(),['첫 지시','첫 지시']);
 two.s.first={...first};host.end('s1');await two.say('고친 지시');
 assert.deepEqual(host.texts().slice(-1),['고친 지시'])
});

// A correction in the draft field of a local conversation (recovery.js).
const revisions=h=>h.calls.filter(([k,a])=>k==='queue'&&a.action==='revise').map(x=>x[1]);
async function broken(text='배포'){
 const t=setup();t.host.recover=true;await t.start();
 await t.say(text);const id=t.host.started[0];
 t.s.messages.push({me:true,runId:id,text},{runId:id,text:'끊김',error:true});
 t.host.fail(id);await wait();
 return {...t,id}
}
test('a correction covers the draft, replaces what failed and gives the draft back',async()=>{
 const t=await broken();
 t.s.draft='쓰던 글';t.env.fix.edit(t.s,t.id);
 assert.deepEqual([t.s.draft,t.s.edit.prior.draft,revisions(t.host).length],['배포','쓰던 글',0],'opening it changes nothing');
 t.env.fix.leave(t.s);assert.deepEqual([t.s.draft,t.s.edit],['쓰던 글',undefined]);
 t.env.fix.edit(t.s,t.id);
 // Stored and read again, as after a restart: still a correction.
 t.s.edit=plain(t.s.edit);await t.say('검사만');
 assert.deepEqual(t.host.texts(),['배포','검사만']);
 assert.equal(t.host.rows.get(t.id).state,'replaced');assert.equal(submits(t.host).length,1);
 assert.deepEqual([t.s.draft,t.s.edit],['쓰던 글',undefined])
});

test('a correction with a lost answer runs once and what was typed since stays',async()=>{
 const t=await broken();t.env.fix.edit(t.s,t.id);
 t.host.loseReply=1;await t.say('검사만');
 assert.equal(t.s.draft,'검사만');assert.ok(t.s.edit.id,'kept until the host is asked');
 await t.say('검사하고 보고');
 assert.deepEqual(t.host.texts(),['배포','검사만']);assert.equal(revisions(t.host).length,1);
 assert.deepEqual([t.s.draft,t.s.edit],['검사하고 보고',undefined]);assert.match(t.notes.at(-1),/이미 접수/)
});

test('a stale correction stays a draft and what it covered is kept',async()=>{
 const t=await broken();t.s.draft='쓰던 글';t.env.fix.edit(t.s,t.id);
 const x=t.host.rows.get(t.id);x.state='replaced';x.version++;
 await t.say('검사만');
 assert.deepEqual([t.s.draft,plain(t.s.draftCopies)],['검사만',{[t.id]:'쓰던 글'}]);assert.equal(t.s.edit,undefined);
 assert.deepEqual(t.host.texts(),['배포'])
});

test('a finished request is corrected as the next one, an unknown one is not',async()=>{
 const t=await broken();t.host.rows.get(t.id).state='done';t.host.bump('s1');await wait();
 t.env.fix.edit(t.s,t.id);await t.say('이렇게 다시');
 assert.deepEqual([revisions(t.host)[0].of,'version' in revisions(t.host)[0]],[t.id,false]);
 assert.deepEqual(t.host.texts(),['배포','이렇게 다시']);
 t.s.messages.push({me:true,runId:'gone',text:'옛 지시'});
 t.env.fix.edit(t.s,'gone');await t.say('고친 옛 지시');
 assert.deepEqual([t.s.draft,t.s.edit],['고친 옛 지시',undefined]);assert.equal(t.host.texts().length,2)
});

test('going on uses the version that was shown, and an older host offers nothing',async()=>{
 const t=await broken(),shown=plain(t.env.hq.recovery(t.s))[0];
 assert.equal(shown.version,t.host.rows.get(t.id).version);
 await t.env.fix.action('again',t.id);
 assert.equal(t.host.rows.get(t.id).state,'running');assert.equal(t.env.hq.recovery(t.s).length,0);
 t.host.fail(t.id);await wait();t.host.draft='남은 작업';t.s.draft='쓰던 글';
 await t.env.fix.action('again',t.id);
 assert.deepEqual([t.s.draft,plain(t.s.draftCopies)],['쓰던 글',{[t.id]:'남은 작업'}]);
 const old=setup();await old.start();await old.say('하나');
 const id=old.host.started[0];
 old.s.messages.push({me:true,runId:id,text:'하나'});old.env.fix.edit(old.s,id);
 assert.equal(old.s.edit,undefined);
 // Opened with a newer host and sent with this one: never a plain message.
 old.s.edit={of:id,replaces:false,text:'하나',prior:{draft:'',refs:[]}};await old.say('둘');
 assert.equal(submits(old.host).length,1);assert.equal(old.s.draft,'둘')
});

test('a first message is stored, accepted once and runs',async()=>{
 const t=setup();await t.start();
 await t.say('첫 요청');
 assert.deepEqual(t.host.texts(),['첫 요청']);
 assert.equal(t.s.draft,'');assert.equal(t.out().length,0);
 assert.equal(t.host.calls.filter(([k])=>k==='turn').length,0,'only the host starts it')
});

test('a message written while the team is being planned is accepted and waits',async()=>{
 const t=setup();await t.start();t.s.team={phase:'planning'};
 await t.say('계획 중에 보냄');
 assert.equal(t.s.draft,'');assert.equal(t.out().length,0);assert.equal(submits(t.host)[0].held,true);
 assert.deepEqual(t.host.texts(),[]);assert.deepEqual(t.rows().map(x=>x.text),['계획 중에 보냄']);
 t.s.team=null;await t.host.command('queue',{action:'hold',session:'s1',on:false,ok:true});
 assert.deepEqual(t.host.texts(),['계획 중에 보냄'])
});

test('two clicks are one request, and later typing stays',async()=>{
 const t=setup();await t.start();
 t.s.draft='한 번만';
 const both=[t.env.submitLive(t.s),t.env.submitLive(t.s)];
 t.s.draft='다음 초안';await Promise.all(both);
 assert.equal(submits(t.host).length,1);assert.equal(t.s.draft,'다음 초안')
});

test('a message that cannot be stored stays in the draft',async()=>{
 const t=setup();await t.start();t.localStorage.full=true;
 await t.say('저장 실패');
 assert.equal(t.s.draft,'저장 실패');assert.equal(submits(t.host).length,0);assert.equal(t.notes.length,1)
});

test('messages go over in order without waiting for the turn',async()=>{
 const t=setup();await t.start();
 await Promise.all(['하나','둘','셋'].map(t.say));
 assert.deepEqual(submits(t.host).map(a=>a.request.text),['하나','둘','셋']);
 assert.deepEqual(t.host.texts(),['하나']);
 t.host.end('s1');t.host.end('s1');
 assert.deepEqual(t.host.texts(),['하나','둘','셋'])
});

test('a lost answer is asked for again and nothing runs twice',async()=>{
 const t=setup();await t.start();t.host.loseReply=1;
 await t.say('응답 유실');await wait();
 assert.deepEqual(t.host.texts(),['응답 유실']);
 assert.equal(t.out().length,0);assert.equal(t.notes.length,0)
});

test('an unreachable host is tried again under the same id',async()=>{
 const t=setup();await t.start();t.host.down=true;
 await t.say('연결 전');
 const [kept]=t.out();assert.ok(kept.out.at);assert.ok(!kept.failed);
 await wait(710);
 assert.match(t.status().reason,/접수 확인 중/);assert.equal(t.rows().length,1);
 t.host.down=false;await wait(400);
 assert.deepEqual(t.host.started,[kept.requestId]);assert.equal(t.out().length,0)
});

test('a window that closed before the answer sends the same request again',async()=>{
 const t=setup();await t.start();t.host.down=true;await t.say('창 종료');
 const id=t.out()[0].requestId;t.host.down=false;
 const again=setup({host:t.host,map:t.map});await again.start();await wait();
 assert.deepEqual(t.host.started,[id]);
 const third=setup({host:t.host,map:t.map});await third.start();await wait();
 assert.deepEqual(t.host.started,[id]);assert.equal(third.out().length,0)
});

test('a refused message stays with its reason and keeps its id',async()=>{
 const t=setup();await t.start();t.host.refuse='권한이 변경됐습니다.';
 await t.say('거절');
 const [item]=t.out();assert.equal(item.failed,'권한이 변경됐습니다.');
 assert.deepEqual(plain(t.status()),{reason:'권한이 변경됐습니다.',go:true});
 t.host.refuse=null;await t.act('next');await wait();
 assert.deepEqual(t.host.started,[item.requestId])
});

test('a refused message is not hidden behind those the host has',async()=>{
 const t=setup();await t.start();
 for(const x of ['하나','둘'])await t.say(x);
 assert.equal(t.status().reason,'');
 t.host.refuse='권한이 변경됐습니다.';await t.say('셋');await wait(20);
 assert.deepEqual(plain(t.status()),{reason:'권한이 변경됐습니다.',go:false})
});

test('an old unconfirmed message is shown, never sent by itself',async()=>{
 const t=setup();await t.start();t.host.down=true;await t.say('오래됨');
 const [item]=t.out();item.out.at=Date.now()-7*86400e3;
 t.env.writeItem(t.s,item);t.host.down=false;
 const later=setup({host:t.host,map:t.map});await later.start();await wait();
 assert.equal(t.host.started.length,0);assert.ok(later.out()[0].unsure);
 assert.equal(later.out()[0].requestId,item.requestId);assert.equal(later.status().go,true);
 await later.act('next');await wait();
 assert.equal(t.host.started.length,1);assert.notEqual(t.host.started[0],item.requestId)
});

test('messages of an older version keep their order and wait for a decision',async()=>{
 const t=setup();
 for(const text of ['예전 1','예전 2']){
  t.env.changeQueue(t.s,'append',{text,refs:[],requestId:crypto.randomUUID(),live:t.env.queueScope(t.s)})
 }
 const ids=t.out().map(x=>x.requestId);
 await t.start();await wait();
 assert.equal(t.host.started.length,0);assert.equal(t.out().length,0);
 assert.deepEqual(t.rows().map(x=>x.id),ids);
 assert.deepEqual(plain(t.status()),{reason:'확인 필요',go:true});
 await t.act('next');t.host.end('s1');
 assert.deepEqual(t.host.started,ids)
});

test('one that no longer fits its conversation stays here',async()=>{
 const t=setup();
 const live=t.env.queueScope(t.s);live.model='gone';
 t.env.changeQueue(t.s,'append',{text:'다른 모델',refs:[],requestId:crypto.randomUUID(),live});
 await t.start();await wait();
 assert.equal(submits(t.host).length,0);assert.equal(t.out()[0].text,'다른 모델');assert.equal(t.status().go,true)
});

test('an older host keeps the queue of this window',async()=>{
 const host=fakeHost();host.old=true;
 const turns=[];host.turn=a=>new Promise(()=>turns.push(a));
 const t=setup({host});await t.start();
 assert.equal(t.env.hq.on(),false);
 t.say('예전 방식');await wait();
 assert.equal(turns.length,1);assert.equal(submits(host).length,0)
});

test('cancelling before the answer leaves nothing to run',async()=>{
 const t=setup();await t.start();t.host.down=true;await t.say('취소할 요청');await wait(710);
 const id=t.out()[0].requestId;t.host.down=false;
 await t.act('delete',0);await wait(1100);
 assert.equal(t.host.rows.get(id).state,'cancelled');
 assert.equal(t.host.started.length,0);assert.equal(t.out().length,0)
});

test('what is typed over an unconfirmed message is the only one that runs',async()=>{
 const t=setup();await t.start();t.host.down=true;await t.say('고치기 전');await wait(710);
 const id=t.out()[0].requestId;t.host.down=false;
 await t.act('edit',0,'고친 뒤');await wait(20);
 assert.deepEqual(t.host.texts(),['고친 뒤']);assert.notEqual(t.host.started[0],id)
});

test('an edit another device was ahead of keeps both texts',async()=>{
 const t=setup();await t.start();await t.say('실행');await t.say('대기');await wait();
 const item=t.rows()[0],row=t.host.rows.get(item.id);
 row.body.text='다른 기기';row.version++;
 await t.act('edit',0,'내 수정',item.version);await wait();
 assert.equal(row.body.text,'다른 기기');assert.equal(t.s.draft,'내 수정')
});

test('a waiting message can be edited, moved and taken back',async()=>{
 const t=setup();await t.start();for(const x of ['실행','가','나','다'])await t.say(x);
 await wait();
 assert.deepEqual(t.rows().map(x=>x.text),['가','나','다']);
 await t.act('up',2);await t.act('down',0);await t.act('edit',0,'다!');
 assert.deepEqual(t.rows().map(x=>x.text),['다!','가','나']);
 t.s.draft='쓰던 글';await t.act('restore',1);assert.equal(t.rows().length,3,'nothing is cancelled for it');
 t.s.draft='';await t.act('restore',1);
 assert.equal(t.s.draft,'가');
 t.host.end('s1');t.host.end('s1');t.host.end('s1');
 assert.deepEqual(t.host.texts(),['실행','다!','나'])
});

test('an older answer does not bring back a row that is gone',async()=>{
 const t=setup();await t.start();await t.say('실행');await t.say('대기');await wait();
 let open;t.host.gate={action:'list',wait:new Promise(r=>open=r)};
 t.host.bump('s1');await wait();
 t.host.gate=null;await t.act('delete',0);
 open();await wait();
 assert.equal(t.rows().length,0)
});

test('a file choice that expired is not sent without the file',async()=>{
 const files={token:'private',files:['a.md']},t=setup({files});await t.start();t.host.down=true;
 await t.say('파일');
 assert.ok(!JSON.stringify([...t.map.values()]).includes('private'),'the token is never stored');
 t.host.down=false;
 const later=setup({host:t.host,map:t.map,files});await later.start();await wait();
 assert.equal(submits(t.host).length,1,'only the attempt before');assert.match(later.out()[0].failed,/만료/)
});

test('a request to split is claimed once and its turn stays with the window',async()=>{
 const t=setup({main:true});await t.start();
 const taken=[];t.env.sendCodex=async(s,a,b,work)=>{taken.push(work.id);t.env.claimQueued(s,work);s.messages.push({me:true,runId:work.id});s.run={id:work.id,phase:'completed'}};
 await t.say('나눠서 처리');await wait(20);
 assert.equal(taken.length,1);assert.equal(t.host.rows.get(taken[0]).state,'done');
 assert.equal(t.host.started.length,0);
 await t.say('다음');await wait(20);
 assert.equal(taken.length,2);assert.equal(t.host.queue('s1').pause,null)
});

test('nothing to split goes back to the host, once',async()=>{
 const t=setup({main:true});await t.start();
 t.env.sendCodex=async(s,a,b,work)=>{work.direct=true};
 await t.say('단순 질문');await wait(20);
 assert.deepEqual(t.host.texts(),['단순 질문'])
});

test('a window that vanished while splitting leaves the decision to the user',async()=>{
 const t=setup({main:true});await t.start();t.env.sendCodex=()=>new Promise(()=>{});
 await t.say('나누는 중 종료');await wait(20);
 const later=setup({host:t.host,map:t.map,main:true});await later.start();await wait();
 assert.equal(later.rows()[0].text,'나누는 중 종료');assert.equal(later.status().go,true);
 assert.equal(t.host.started.length,0)
});

// Another window edits a request between the moment this one reads it and
// the moment it takes it. What runs is what the host confirms.
function overtaken(t,text='수정 후'){
 const command=t.host.command;let done=false;
 t.host.command=async(kind,a)=>{
  if(a.action==='claim'&&!done){
   done=true;const x=t.host.rows.get(a.request);
   x.body.refs=[{browserImage:'new',session:'s1',repo:'front'}];
   assert.equal((await command(kind,{action:'edit',session:a.session,request:a.request,version:x.version,text})).ok,true)
  }
  return command(kind,a)
 };
 return ()=>done
}
test('splitting takes the version that is current, with all that belongs to it',async()=>{
 const t=setup({main:true});await t.start();const edited=overtaken(t),got=[];
 t.env.sendCodex=async(s,a,b,work)=>{got.push(plain(work));t.env.claimQueued(s,work);s.messages.push({me:true,runId:work.id});s.run={id:work.id,phase:'completed'}};
 await t.say('수정 전');await wait(60);
 assert.equal(edited(),true);assert.deepEqual(got.map(w=>[w.text,w.refs[0].browserImage,w.live.mode]),[['수정 후','new',4]]);
 const claims=t.host.calls.filter(([,a])=>a.action==='claim').map(([,a])=>a.version);
 assert.equal(new Set(claims).size,2,'the refused version is not asked for again '+claims);
 assert.equal([...t.host.rows.values()][0].state,'done')
});
test('a question about running work is the one that was confirmed',async()=>{
 const t=setup({main:true});await t.start();const edited=overtaken(t,'고친 질문'),asked=[];
 t.s.team={phase:'working',members:[]};t.env.askMain=(s,text)=>{asked.push(text);return Promise.resolve()};
 await t.say('처음 질문');await wait(60);
 assert.equal(edited(),true);assert.deepEqual(asked,['고친 질문'])
});
test('a claim refused for good is not repeated in a loop',async()=>{
 const t=setup({main:true});await t.start();const command=t.host.command;
 t.host.command=(kind,a)=>a.action==='claim'?(t.host.calls.push([kind,plain(a)]),Promise.resolve({conflict:true,queue:plain(t.host.list('s1'))})):command(kind,a);
 t.env.sendCodex=()=>assert.fail('not confirmed');
 await t.say('나눠 줘');await wait(80);
 assert.equal(t.host.calls.filter(([,a])=>a.action==='claim').length,1)
});
test('a change this window could not store did not happen',async()=>{
 for(const [action,at] of [['edit',0],['up',1],['down',0]]){
  const t=setup();await t.start();t.host.down=true;for(const x of ['하나','둘'])await t.say(x);
  // Refused by the host, so both are still this window's.
  for(const item of t.out()){delete item.out.at;item.failed='거절';t.env.writeItem(t.s,item)}
  t.s.queue=t.env.pendingItems(t.s);await wait(710);
  t.localStorage.full=true;await t.act(action,at,'고침');
  assert.deepEqual(t.out().map(x=>[x.text,x.out.request.text]),[['하나','하나'],['둘','둘']],action);
  assert.deepEqual(t.rows().map(x=>x.text),['하나','둘']);assert.match(t.notes.at(-1),/저장하지 못했어요/);
  if(action==='edit')assert.equal(t.s.draft,'고침','what was typed is not lost');
  t.localStorage.full=false;t.s.draft='';await t.act(action,at,'고침');
  assert.deepEqual(t.out().map(x=>[x.text,x.out.request.text]),action==='edit'?[['고침','고침'],['둘','둘']]:[['둘','둘'],['하나','하나']],action);
  t.host.down=false
 }
});
