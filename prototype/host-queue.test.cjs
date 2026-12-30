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
// The daemon answers with the names of every object in order.
const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;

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
  return sorted(plain(reply))
 };
 // As settle and attempts.rs do when a run ends without a result.
 h.fail=id=>{const x=rows.get(id);x.state='failed';x.version++;h.busy=false;if(waiting(x.session).length)q(x.session).pause='failed';bump(x.session)};
 function answer(a){
  const s=a.session,x=rows.get(a.request);
  switch(a.action){
   case 'list':return s?list(s):{queues:[...queues.keys()].map(list),...(h.restore?{restore:h.restore}:{}),...(h.lead?{lead:1}:{}),...(h.recover?{recover:1,limits:{main:3,worker:3}}:{})};
   case 'lead':if(!h.lead)throw '요청을 확인해 주세요.';return {busy:h.lead};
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
    if(x.state!=='waiting'||x.version!==a.version||waiting(s).find(y=>!a.ask||!q(s).held||y.body.ask)!==x)return {conflict:true,queue:list(s)};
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
 for(const f of ['runs','session-sync','codex','places','links','scheduler','team','live-queue','steer','host-queue','recovery'])vm.runInContext(read(f),env);
 vm.runInContext('requestUsage=()=>{};teamPaint=()=>{};globalThis.hq=hostQueue;globalThis.fix=recovery',env);
 if(main)env.routingRoots=()=>[{id:'front',level:4},{id:'back',level:4}];
 s.queue=plain(env.pendingItems(s));
 host.changed=e=>env.hq.event(e);
 const say=text=>{s.draft=text;return env.submitLive(s)};
 return {env,s,say,host,map,notes,localStorage,out:()=>plain(env.pendingItems(s)),rows:()=>plain(vm.runInContext('queueOf(state.sessions[0])',env)),
  start:()=>env.hq.start(),act:(...a)=>env.hq.act(s,...a),status:()=>env.hq.status(s)}
}
const submits=h=>h.calls.filter(([k,a])=>k==='queue'&&a.action==='submit').map(x=>x[1]);

test('a restore only the user can explain is named, not a folder in use',()=>{
 const {env}=setup(),list=reason=>({pause:null,items:[{id:'a',state:'waiting',reason}]});
 const wait=vm.runInContext('queueWait',env);
 assert.deepEqual(plain(wait(list('restore'))),{reason:'복구 결과 확인 필요',go:false});
 assert.deepEqual(plain(wait(list('restore'),'맥북')),{reason:'복구 결과 확인 필요 · 맥북에서 확인',go:false});
 assert.equal(wait(list('folder'),'맥북').reason,'작업 폴더 사용 중')
});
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

test('what waits for a plan is known before its run counts as failed',async()=>{
 const t=setup();t.host.recover=true;await t.start();
 await t.say('배포');const [id]=t.host.started,row={id,run:id,runs:[id],state:'failed',version:2,class:'quota',act:'reserve',redo:'continue',done:0,open:0,auto:{used:0,limit:3},text:'배포'};
 const limit=more=>({provider:'codex',reset:Date.now()+36e5,left:2,by:null,state:'known',over:null,handoff:true,...more});
 let rows=[{...row,limit:limit()}];
 const {command}=t.host;
 t.host.command=async(kind,a)=>{
  const reply=await command(kind,a);
  return a.action==='list'&&a.session?{...reply,version:reply.version+100+rows.length+ ++n,recovery:rows}:reply
 };
 let n=0;
 const s=t.s,seen=[];s.run={id,phase:'running'};
 assert.deepEqual(plain(t.env.hq.plans(s)),[]);
 // As trackHostTurn does when the provider refuses for its plan.
 vm.runInContext('desktop.child=false',t.env);
 t.env.remoteUI.repaintTree=()=>seen.push(plain(t.env.hq.plans(s)));
 await t.env.hq.read(s);
 assert.deepEqual(plain(t.env.hq.plans(s)),[{id,last:true,open:false,over:'',text:'사용 한도 도달'}]);
 assert.equal(seen.length,1,'the marks look again');
 rows=[{...row,limit:limit({by:'user',state:'reserved'})}];await t.env.hq.read(s);
 assert.equal(t.env.hq.plans(s)[0].open,true);
 // Its own attempt met the limit and it waits on.
 s.messages.push({runId:id,attempt:{kind:'limit'}});
 rows=[{...row,limit:limit({by:'user',state:'reserved',left:1})}];await t.env.hq.read(s);
 assert.equal(t.env.hq.plans(s)[0].open,true);
 rows=[{...row,limit:limit({state:'unknown',reset:null,over:'expired',ended:true})}];await t.env.hq.read(s);
 assert.deepEqual(plain(t.env.hq.plans(s)),[{id,last:true,open:false,over:'expired',text:'예약이 만료됐어요'}]);
 // The user looks again. That is no reservation, and neither is what it says.
 for(const l of [{state:'checking'},{state:'unknown',over:'unknown'},{state:'unknown',over:'login'},{state:'open',over:'open'}]){
  rows=[{...row,limit:limit({reset:null,...l})}];await t.env.hq.read(s);
  assert.deepEqual(plain(t.env.hq.plans(s)),[{id,last:true,open:false,over:'',text:'사용 한도 도달'}],l.state)
 }
});

test('a row in a pane beside the open conversation follows its host',async()=>{
 const t=setup();t.host.recover=true;await t.start();
 const w={...t.s,uid:'w',parent:0,parentUid:'s1',messages:[],queue:[],refs:[]},drawn=[];
 let state='checking',n=0;
 const {command}=t.host;
 t.host.command=async(kind,a)=>a.action==='list'&&a.session==='w'?{session:'w',version:++n,pause:null,held:false,items:[],recover:1,recovery:[{id:'q',run:'r',state:'failed',version:n,limit:{state}}]}:command(kind,a);
 t.env.state.sessions.push(w);t.env.refreshWorkers=()=>drawn.push(t.env.hq.recovery(w)[0].limit.state);
 t.env.$=q=>q==='.peerPane[data-worker="1"]'?{}:null;
 vm.runInContext('desktop.child=false',t.env);
 await t.env.hq.read(w);
 state='known';await t.env.hq.read(w);
 state='reserved';await t.env.hq.read(w);
 assert.deepEqual(drawn,['checking','known','reserved']);
 // The clock asks for it as well. One that is not shown is left alone.
 t.env.hq.redraw(w);t.env.$=()=>null;t.env.hq.redraw(w);
 assert.equal(drawn.length,4)
});

test('the queue goes on as a whole, a request by its own version',async()=>{
 const t=setup();t.host.recover=true;await t.start();
 const r={id:'q',version:7},sent=()=>t.host.calls.filter(([k])=>k==='queue').at(-1)[1];
 const {command}=t.host;t.host.command=async(kind,a)=>['resume','reserve','handoff','resumeLimits'].includes(a.action)?(t.host.calls.push([kind,plain(a)]),{ok:true,resume:['front']}):command(kind,a);
 await t.env.hq.recover(t.s,'resume',r);assert.deepEqual(sent(),{action:'resume',session:'s1'});
 await t.env.hq.recover(t.s,'reserve',r);assert.deepEqual(sent(),{action:'reserve',session:'s1',request:'q',version:7});
 await t.env.hq.recover(t.s,'handoff',r,{provider:'claude',version:6});assert.deepEqual(sent(),{action:'handoff',session:'s1',request:'q',version:6,provider:'claude'});
 assert.equal(t.env.hq.resumes('front'),false);
 await t.env.hq.setResume('front',true);
 assert.deepEqual([sent(),t.env.hq.resumes('front')],[{action:'resumeLimits',project:'front',on:true},true])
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

// A refusal before acceptance is different from a failed turn. The stored
// envelope must still describe the original request when the user tries again.
async function refuse(t,text='다음 작업'){
 t.host.refuse='접수 거절';
 await t.say(text);
 t.host.refuse=null;
 const [item]=t.out(),[first]=submits(t.host);
 assert.equal(item.failed,'접수 거절');
 const sent=plain(first.request);
 if(sent.turn.workspace)delete sent.turn.workspace.token;
 assert.deepEqual(item.out.request,sent);
 assert.equal(t.host.rows.size,0);
 return first
}
async function retryOnce(t,first){
 await t.act('next');
 const sent=submits(t.host);
 assert.equal(sent.length,2);
 assert.equal(sent[1].id,first.id);
 assert.deepEqual(sent[1].request,first.request);
 assert.deepEqual(t.host.started,[first.id]);
 assert.deepEqual(t.out(),[])
}
function targetRun(t,way){
 t.s.run={id:'r0',phase:'running'};t.s.messages=[{runId:'r0',streaming:true}];
 vm.runInContext("liveRuns.set('s1',{})",t.env);t.env.setSendWay(t.s,way)
}
test('retry after refusal keeps the dependency, its stage and goal',async()=>{
 const t=setup();await t.start();
 vm.runInContext("needLinks.back('s1',[{request:'before',stage:'applied',goal:2,session:'other'}])",t.env);
 const first=await refuse(t);
 assert.deepEqual(first.request.needs,[{request:'before',stage:'applied',goal:2}]);
 await retryOnce(t,first)
});
for(const way of ['Steer','Interrupt'])test('retry after refusal keeps '+way+' and its original run',async()=>{
 const t=setup();await t.start();targetRun(t,way);
 const first=await refuse(t);
 assert.deepEqual([first.request.way,first.request.target],[way.toLowerCase(),'r0']);
 await retryOnce(t,first)
});
for(const change of ['model','plan','plan after restart'])test('retry after refusal holds a changed '+change+' until restored',async()=>{
 let t=setup();await t.start();
 if(change!=='model')t.env.planSessions.add(t.s.uid);
 const first=await refuse(t),before=t.out();
 if(change==='model')t.s.agentModel='different-model';
 else if(change==='plan')t.env.planSessions.delete(t.s.uid);
 else{
  t=setup({map:t.map,host:t.host});await t.start()
 }
 await t.act('next');
 assert.equal(submits(t.host).length,1);
 assert.deepEqual(t.host.started,[]);
 assert.deepEqual(t.out(),before);
 assert.ok(t.notes.length);
 if(change==='model')delete t.s.agentModel;
 else t.env.planSessions.add(t.s.uid);
 await retryOnce(t,first)
});

test('retry rechecks scope under the storage lock and can return a draft',async()=>{
 const t=setup();await t.start();
 const refs=[{browserImage:'image',repo:t.s.localId,session:t.s.uid}];t.s.refs=refs;
 await refuse(t);
 const locked=t.env.exclusive;
 t.env.exclusive=action=>{t.env.modeOf=()=>2;return action()};
 await t.act('next');
 assert.equal(submits(t.host).length,1);assert.equal(t.out().length,1);
 t.env.exclusive=locked;
 await t.act('restore',0);
 assert.equal(t.s.draft,'다음 작업');assert.deepEqual(plain(t.s.refs),refs);assert.deepEqual(t.out(),[])
});
test('retry preserves the target even when another turn has started',async()=>{
 const t=setup();await t.start();targetRun(t,'Interrupt');
 const first=await refuse(t);
 t.s.run={id:'r1',phase:'running',providerSessionId:'new-thread'};
 await retryOnce(t,first)
});
test('a refused edit keeps its condition, including after two clicks and a lost answer',async()=>{
 const t=setup();await t.start();
 vm.runInContext("needLinks.back('s1',[{request:'before',stage:'result',goal:1}])",t.env);
 const first=await refuse(t);
 await t.act('edit',0,'수정 후');
 t.host.loseReply=1;
 await Promise.all([t.act('next'),t.act('next')]);
 assert.deepEqual(submits(t.host).map(x=>x.id),[first.id,first.id]);
 assert.deepEqual(submits(t.host)[1].request,{...first.request,text:'수정 후'});
 assert.deepEqual(t.host.texts(),['수정 후']);assert.deepEqual(t.out(),[])
});
test('a delayed click cannot release a replacement or an edit in another window',async()=>{
 const t=setup();await t.start();
 await refuse(t);
 const other=setup({map:t.map,host:t.host});await other.start();
 await other.act('edit',0,'다른 창');
 await t.act('next');
 assert.equal(submits(t.host).length,1);
 assert.equal(t.out()[0].text,'다른 창');
 await other.act('next');
 assert.deepEqual(t.host.texts(),['다른 창'])
});
test('a refused request keeps its first send time until a new request is explicit',async()=>{
 const t=setup();await t.start();targetRun(t,'Steer');
 const first=await refuse(t),[item]=t.out();
 item.out.at=Date.now()-7*86400e3;t.env.writeItem(t.s,item);
 await t.act('next');
 assert.ok(t.out()[0]?.unsure);assert.deepEqual(t.host.started,[]);
 assert.equal(submits(t.host)[1].id,first.id);
 await t.act('next');
 const last=submits(t.host)[2];
 assert.notEqual(last.id,first.id);assert.deepEqual(last.request,first.request);
 assert.deepEqual(t.host.started,[last.id])
});
test('retry cannot pick up a replacement file token, even for the same file name',async()=>{
 const files={token:'one-use-token',files:['a.md']},t=setup({files});await t.start();
 const first=await refuse(t);
 t.env.pickedFiles.set(t.s.uid,{...files,token:'different-token'});
 await t.act('next');
 assert.equal(submits(t.host).length,1);assert.match(t.notes.at(-1),/만료/);
 assert.ok(!JSON.stringify([...t.map.values()]).includes('one-use-token'));
 t.env.pickedFiles.set(t.s.uid,files);
 await retryOnce(t,first)
});
test('a retry that cannot be stored stays refused and sends nothing',async()=>{
 const t=setup();await t.start();const first=await refuse(t),stored=t.out();
 t.localStorage.full=true;await t.act('next');
 assert.deepEqual(t.out(),stored);assert.equal(submits(t.host).length,1);
 t.localStorage.full=false;await retryOnce(t,first)
});
test('a mixed turn left by an older retry is reconciled before being held',async()=>{
 for(const accepted of [false,true]){
  const t=setup();await t.start();
  const first=await refuse(t),[item]=t.out();
  // The previous version used the new setting for the turn but not live.
  delete item.failed;item.out.request.turn.workspace.plan=true;
  t.env.writeItem(t.s,item);
  if(accepted)t.host.rows.set(first.id,{id:first.id,session:t.s.uid,state:'done'});
  const x=setup({host:t.host,map:t.map});await x.start();await x.env.hq.pump(x.s);
  assert.equal(submits(t.host).length,1);
  if(accepted)assert.deepEqual(x.out(),[]);
  else{
   assert.match(x.out()[0].failed,/초안/);
   await x.act('restore',0);
   assert.equal(x.s.draft,first.request.text)
  }
 }
});
test('object key order in the store does not change a retry scope',async()=>{
 const t=setup();await t.start();const first=await refuse(t);
 t.env.writeItem(t.s,sorted(t.out()[0]));
 await retryOnce(t,first)
});
test('a new request after unknown transfers only the original in-memory file selection',async()=>{
 const files={token:'temporary-selection',files:['a.md']},t=setup({files});await t.start();
 const first=await refuse(t),[item]=t.out();
 item.out.at=Date.now()-7*86400e3;t.env.writeItem(t.s,item);
 await t.act('next');assert.ok(t.out()[0].unsure);
 await t.act('next');
 const last=submits(t.host).at(-1);
 assert.notEqual(last.id,first.id);assert.deepEqual(last.request,first.request);
 assert.deepEqual(t.host.started,[last.id]);assert.equal(vm.runInContext('queuedPicks.size',t.env),0)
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

test('queue snapshots keep the worker preset even if it is changed before dispatch',()=>{
 const t=setup({main:true}),{env,s}=t;
 env.state.projectModels={};
 env.modelDefault=(_g,worker)=>worker&&env.state.projectModels.review;
 env.state.projectModels.review={provider:'claude',model:'review-v2',effort:'high'};
 s.effort='low';
 const live=env.queueScope(s);
 env.state.projectModels.review.effort='max';
 assert.equal(live.workerDefault.effort,'high');
 assert.equal(live.effort,'low');
 assert.equal(env.hq.scopeKept(s,{live}),true);
 s.effort='high';assert.equal(env.hq.scopeKept(s,{live}),false);
 s.parent=0;assert.equal(env.queueScope(s).workerDefault,null)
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

// v0.4.2 shows an unconfirmed message as a row of its own queue, and changes
// only the text it knows of.
test('what was edited in an older window is what runs',async()=>{
 const edited=async(sent,more)=>{
  const t=setup();await t.start();t.host.down=true;await t.say('고치기 전');await wait(20);
  const [item]=t.out();
  if(!sent)delete item.out.at;
  t.env.writeItem(t.s,{...item,text:'고친 뒤'});
  t.host.down=false;more?.(t.host,item);
  const again=setup({host:t.host,map:t.map});await again.start();await wait(20);
  assert.equal(again.out().length,0);
  return again
 };
 for(const sent of [true,false])assert.deepEqual((await edited(sent)).host.texts(),['고친 뒤']);
 // The host has it, and it still waits: the text of before never runs.
 const late=(state)=>(host,x)=>{
  host.queue('s1').pause='failed';
  host.rows.set(x.requestId,{id:x.requestId,session:'s1',state,version:1,rank:1,body:x.out.request,print:JSON.stringify(x.out.request)})
 };
 const waits=await edited(true,late('waiting'));
 assert.deepEqual(waits.rows().map(x=>x.text),['고친 뒤']);assert.deepEqual(waits.host.texts(),[]);
 // It ran already: what was written since is a draft.
 const ran=await edited(true,late('done'));
 assert.deepEqual([ran.host.texts(),ran.s.draft],[[],'고친 뒤'])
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

test('a multi-repo greeting, overview or explicit solo request never needs a planner',async()=>{
 const t=setup({main:true});await t.start();
 const direct=['고마워!','이 프로젝트는 어떤거야?', '워커 없이 메인만 답해줘','메인 세션만 @back 확인해줘','Do not delegate. Review both APIs','프로젝트 파악해봐','응','진행해','다시','고마워, 이제 API도 수정해줘'];
 for(const line of direct)assert.equal(t.env.needsPlanner(t.s,line),false,line);
 for(const line of ['워커를 나눠서 @front @back 수정','도메인만 워커에게 맡겨'])assert.equal(t.env.needsPlanner(t.s,line),true,line);
 await t.say(direct[2]);await wait(20);
 assert.deepEqual(t.host.texts(),[direct[2]]);
 assert.equal(submits(t.host)[0].window,undefined)
});
test('current team instructions distinguish the first level and past holds',()=>{
 const {env,s}=setup({main:true});
 for(const [route,text] of require('../tests/team-intent.json')){
  assert.equal(env.needsPlanner(s,text),route!=='main',text);
  assert.equal(env.delegationIntent(text),route!=='main',text);
  if(route!=='main')assert.equal(env.holdTeamMerge(text),route==='hold',text)
 }
});
test('a request to split is claimed once and its turn stays with the window',async()=>{
 const t=setup({main:true});await t.start();
 const taken=[];t.env.sendCodex=async(s,a,b,work)=>{taken.push(work.id);t.env.claimQueued(s,work);s.messages.push({me:true,runId:work.id});s.run={id:work.id,phase:'completed'}};
 await t.say('나눠서 처리');await wait(20);
 assert.equal(taken.length,1);assert.equal(t.host.rows.get(taken[0]).state,'done');
 assert.equal(t.host.started.length,0);
 await t.say('다음도 나눠서 처리');await wait(20);
 assert.equal(taken.length,2);assert.equal(t.host.queue('s1').pause,null)
});

test('a pending team request is one transient question, not a second queued action',async()=>{
 const t=setup({main:true});await t.start();
 let release;
 t.env.sendCodex=async(s,a,b,work)=>{
  s.team={phase:'starting',requestId:work.id};
  await new Promise(r=>release=r);
  t.env.claimQueued(s,work);
  s.team.members=['worker'];s.messages.push({me:true,text:work.text})
 };
 await t.say('작업을 나눠서 진행');await wait(20);
 const claimed=()=>t.env.hq.claimed(t.s);
 assert.equal(claimed()?.text,'작업을 나눠서 진행');
 assert.deepEqual(t.rows(),[]);
 t.host.rows.set('next',{session:'s1',state:'waiting',id:'next',version:1,rank:2,body:{text:'다음 지시'}});
 t.host.bump('s1');await wait();
 assert.deepEqual(t.rows().map(x=>x.text),['다음 지시']);
 release();await wait(20);
 assert.ok(!claimed());assert.equal(t.s.messages.filter(m=>m.me&&m.text==='작업을 나눠서 진행').length,1);
 assert.ok(t.host.calls.some(([,a])=>a.action==='claimed'&&a.ok))
});
test('nothing to split goes back to the host, once',async()=>{
 const t=setup({main:true});await t.start();
 t.env.sendCodex=async(s,a,b,work)=>{work.direct=true};
 await t.say('단순 질문');await wait(20);
 assert.deepEqual(t.host.texts(),['단순 질문'])
});

test('a window that vanished while splitting leaves the decision to the user',async()=>{
 const t=setup({main:true});await t.start();t.env.sendCodex=()=>new Promise(()=>{});
 await t.say('워커로 나누는 중 종료');await wait(20);
 const later=setup({host:t.host,map:t.map,main:true});await later.start();await wait();
 assert.equal(later.rows()[0].text,'워커로 나누는 중 종료');assert.equal(later.status().go,true);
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
 await t.say('워커로 나눠서 처리 (수정 전)');await wait(60);
 assert.equal(edited(),true);assert.deepEqual(got.map(w=>[w.text,w.refs[0].browserImage,w.live.mode]),[['수정 후','new',4]]);
 const claims=t.host.calls.filter(([,a])=>a.action==='claim').map(([,a])=>a.version);
 assert.equal(new Set(claims).size,2,'the refused version is not asked for again '+claims);
 assert.equal([...t.host.rows.values()][0].state,'done')
});
test('progress questions pass pending work without taking instructions or changing their order',async()=>{
 const t=setup({main:true});await t.start();const answers=[];
 t.s.team={phase:'working',members:[]};t.env.askMain=(s,text)=>{answers.push(text);return Promise.resolve()};
 await t.say('오늘 마감도 포함해 줘');await t.say('필터도 수정해 줘');await t.say('어디까지 됐어?');await wait(70);
 assert.deepEqual(answers,['어디까지 됐어?']);assert.deepEqual(t.host.started,[]);
 assert.deepEqual(t.rows().map(x=>x.text),['오늘 마감도 포함해 줘','필터도 수정해 줘']);
 assert.equal(t.s.draft,'')
});
test('conversational requests, progress and fragments are distinguished without assigning extra people',()=>{
 const {env}=setup({main:true});
 assert.equal(env.routingPreamble('다섯으로 나눕니다.'),true);
 assert.equal(env.routingPreamble('금액을 둘로 나눠 표시해요.'),false);
 for(const text of ['몇 분 더 필요해?', '얼마나 더 걸릴 것 같아?', '어디까지 진행했어?', '지금 뭐 하고 있어','지금 뭐해?','진행 상황 알려 줘','어디까지 됐어?','누가 검토 중이야?','어떻게 되고 있어?','what is left?'])assert.equal(env.followIntent(text),'question',text);
 for(const text of ['오늘 마감도 추가해 줘, 어디까지 했어?', '지금 수정해 줄 수 있어?', '오늘 마감도 포함해 줘','추가하고 실행해','필터도 바꿔 줄래?','Could you include the last day?'])assert.equal(env.followIntent(text),'work',text);
 for(const text of ['오늘 마감도?', '필터는?', '내일까지', '내일도 가능해?', '필터도 가능해?'])assert.equal(env.followIntent(text),'clarify',text);
 for(const [text,n] of [['검토해 줘',0],['둘로 나눠',0],['두 명에게 검토시켜 줘',2],['워커 5명으로 진행',5],['워커 3명 쓰지 마',0],['워커 2명이 끝났어?',0]])assert.equal(env.requestedCrew(text),n,text);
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

test('a request for Git never joins the turn that runs',async()=>{
 const t=setup();await t.start();
 t.s.run={id:'r0',phase:'running'};t.s.messages=[{runId:'r0',streaming:true}];vm.runInContext("liveRuns.set('s1',{})",t.env);t.env.setSendWay(t.s,'Steer');
 const last=()=>t.host.calls.filter(([k,a])=>k==='queue'&&/^submit/.test(a.action)).at(-1)[1].request;
 await t.say('지금 끼어들기');await wait();assert.equal(last().way,'steer','what a message does here');
 // Neither into it nor in place of it, with the selection or after it was taken out.
 for(const [way,refs] of [['Steer',[]],['Interrupt',[{cite:'c1',type:'change',session:'s1',label:'@변경'}]]]){
  t.env.setSendWay(t.s,way);t.env.fix.ask(t.s,'커밋 요청','선택한 변경을 커밋해 줘.',refs);
  await t.env.submitLive(t.s);await wait();
  assert.deepEqual([last().text,last().way,last().target],['선택한 변경을 커밋해 줘.',undefined,undefined],way)
 }
 assert.equal(t.host.calls.some(([k])=>k==='steer'),false)
});
test('restores are offered only by a daemon that knows them',async()=>{
 for(const [restore,able] of [[undefined,false],[2,false],[1,true]]){
  const t=setup();t.host.restore=restore;await t.start();assert.equal(t.env.hq.restores(),able)
 }
});
test('the main of a team this window resumed is named to the host for as long as it goes on',async()=>{
 const t=setup();t.host.lead={};
 let beat=null;
 t.env.setInterval=(f,ms)=>{assert.deepEqual([beat,ms],[null,15000]);beat=f;return 1};t.env.clearInterval=()=>{beat=null};
 await t.start();
 const told=()=>t.host.calls.filter(([,a])=>a.action==='lead').map(([,a])=>[a.sessions,a.failed]);
 const windows=()=>new Set(t.host.calls.filter(([,a])=>a.action==='lead').map(([,a])=>a.window));
 // Clicked twice: it ends with the last one.
 const one=t.env.hq.lead(t.s),two=t.env.hq.lead(t.s);
 assert.equal(await one.busy(),undefined);t.host.lead={s1:'r'};assert.equal(await two.busy(),'r');
 two.over();two.over(false);beat();await wait();
 assert.deepEqual(told(),Array(3).fill([['s1'],[]]));
 // The end does not overtake a message that is still on its way.
 let go;t.host.gate={action:'lead',wait:new Promise(r=>go=r)};
 beat();await wait();one.over(false);await wait();
 assert.equal(told().length,4);
 go();delete t.host.gate;await wait();
 assert.deepEqual([told().slice(3),beat],[[[['s1'],[]],[[],['s1']]],null]);
 // Not heard: it is said again, and then nothing more.
 const warn=console.warn;console.warn=()=>{};
 const lost=t.env.hq.lead(t.s);t.host.down=true;await assert.rejects(()=>lost.busy());lost.over(false);await wait();
 console.warn=warn;t.host.down=false;beat();await wait();
 assert.deepEqual([told().at(-1),beat,windows().size],[[[],['s1']],null,1]);
 // Completed: nothing is left to the user.
 const done=t.env.hq.lead(t.s);await done.busy();done.over(true);await wait();
 assert.deepEqual([told().at(-1),beat],[[[],[]],null]);
 // That takes back what the same team left behind before, also when the host
 // hears of both late.
 const ends=()=>t.host.calls.filter(([,a])=>a.action==='lead').at(-1)[1];
 assert.deepEqual([ends().failed,ends().done],[[],['s1']]);
 const early=t.env.hq.lead(t.s);await early.busy();console.warn=()=>{};t.host.down=true;early.over(false);await wait();
 const late=t.env.hq.lead(t.s);late.over(true);await wait();
 console.warn=warn;t.host.down=false;beat();await wait();
 assert.deepEqual([ends().failed,ends().done,beat],[[],['s1'],null])
});
test('a daemon that holds no main for a window is not asked to',async()=>{
 const t=setup();t.env.setInterval=()=>assert.fail();await t.start();
 const lead=t.env.hq.lead(t.s);
 assert.equal(await lead.busy(),undefined);lead.over(false);await wait();
 assert.ok(!t.host.calls.some(([,a])=>a.action==='lead'))
});
test('a message accepted while its team ends does not stay behind it',async()=>{
 for(const [phase,runs,pause] of [['done',['다음 일'],null],['failed',[],'failed']]){
  const t=setup();await t.start();
  t.s.team={phase:'synthesis'};
  let go;t.host.gate={action:'submit',wait:new Promise(r=>go=r)};
  const changed=t.host.changed,late=[];t.host.changed=e=>late.push(e);
  const sent=t.say('다음 일');await wait();
  // The team is over before the window hears that the host holds it.
  t.s.team.phase=phase;t.env.hq.settle();await wait();
  t.host.changed=changed;go();delete t.host.gate;late.forEach(changed);
  await sent;await wait(30);
  assert.deepEqual([t.host.queue('s1').held,t.host.texts(),t.host.queue('s1').pause],[false,runs,pause]);
  assert.equal(t.host.calls.filter(([,a])=>a.action==='hold').length,1)
 }
});
test('the last results of the workers are with the host before the main may start',async()=>{
 const t=setup();t.host.lead={};t.env.setInterval=()=>1;t.env.clearInterval=()=>{};await t.start();
 t.s.team={phase:'synthesis'};await t.say('다음 일');await wait();
 let go;const way=new Promise(r=>go=r),{command}=t.host,seen=[];
 // The first of them is slow.
 t.host.command=async(k,a)=>{if(a.action==='context'&&!seen.length){seen.push('slow');await way}else if(a.action!=='list')seen.push(a.action);return command(k,a)};
 const lead=t.env.hq.lead(t.s);
 t.s.workerInbox=[{worker:'W1',reply:'첫째'}];t.env.hq.context(t.s);
 t.s.workerInbox.push({worker:'W2',reply:'둘째'});t.env.hq.context(t.s);
 t.s.team.phase='done';t.env.hq.settle();lead.over(true);await wait(20);
 assert.deepEqual(seen,['slow']);
 go();await wait(20);
 assert.deepEqual([seen.slice(0,2),seen.slice(2).sort()],[['slow','context'],['hold','lead']]);
 assert.match(t.host.queue('s1').context,/첫째[^]*둘째/);
 assert.deepEqual(t.host.texts(),['다음 일']);
 // The button that goes on with a held one waits for them as well.
 const u=setup();await u.start();u.s.team={phase:'synthesis'};await u.say('다음 일');await wait();
 let on;const slow=new Promise(r=>on=r),base=u.host.command,order=[];
 u.host.command=async(k,a)=>{order.push(a.action);if(a.action==='context')await slow;return base(k,a)};
 u.s.workerInbox=[{worker:'W1',reply:'첫째'}];u.env.hq.context(u.s);
 u.s.team.phase='interrupted';const next=u.act('next');await wait();
 assert.deepEqual(order,['context']);
 on();await next;assert.equal(order[1],'hold')
});
test('a request for Git goes as a new one and the draft before it comes back',async()=>{
 const t=setup();t.host.recover=true;await t.start();
 const ref={cite:'c1',type:'change',session:'s1',label:'@변경 · 커밋 요청'},mine={cite:'m1',type:'file',session:'s1',label:'@파일 · a'};
 // Behind a turn that runs, where a message could also join it.
 await t.say('먼저');t.s.draft='쓰던 글';t.s.refs=[mine];
 t.env.fix.ask(t.s,'커밋 요청','선택한 변경을 커밋해 줘.',[ref]);
 await t.env.submitLive(t.s);await wait();
 const last=t.host.calls.filter(([k,a])=>k==='queue'&&/submit|revise/.test(a.action)).at(-1)[1];
 assert.deepEqual([last.action,last.request.text,last.request.refs.map(r=>r.cite),last.request.way],['submitCited','선택한 변경을 커밋해 줘.',['c1'],undefined]);
 assert.equal(revisions(t.host).length,0);
 assert.deepEqual([t.s.draft,plain(t.s.refs),t.s.edit],['쓰던 글',[mine],undefined]);
 // It could not be stored: the request stays in the field, the draft below it.
 t.env.fix.ask(t.s,'푸시 요청','선택한 변경을 푸시해 줘.',[ref]);t.localStorage.full=true;
 await t.env.submitLive(t.s);
 assert.deepEqual([t.s.draft,t.s.edit.prior.draft],['선택한 변경을 푸시해 줘.','쓰던 글']);
 t.localStorage.full=false;
 // Without the daemon it is not run as something else.
 const off=setup();off.s.draft='쓰던 글';off.env.fix.ask(off.s,'커밋 요청','선택한 변경을 커밋해 줘.',[ref]);
 await off.env.submitLive(off.s);
 assert.deepEqual([off.s.draft,off.s.edit.ask,off.host.started.length],['선택한 변경을 커밋해 줘.',true,0]);assert.match(off.notes.at(-1),/실행 데몬/)
});

// A request of its own or a correction has the field, also while it is empty.
test('what comes back to a conversation never lands in the request that has its field',async()=>{
 const ref={cite:'c1',type:'change',session:'s1',label:'@변경 · 커밋 요청'};
 for(const open of [t=>t.env.fix.ask(t.s,'커밋 요청','선택한 변경을 커밋해 줘.',[ref]),t=>t.env.fix.edit(t.s,t.id)]){
  // The host hands back what was left of a request the conversation outran.
  const t=await broken();open(t);t.s.draft='';t.s.refs=[];
  t.host.draft='남은 작업';await t.env.fix.action('again',t.id);
  assert.deepEqual([t.s.draft,{...t.s.draftCopies}],['',{[t.id]:'남은 작업'}]);
  // Copies are compared with the draft, so not before it has the field again.
  const page=read('workspace'),at=page.indexOf('function draftCopiesButton');
  t.env.btn=go=>go;vm.runInContext(page.slice(at,page.indexOf('\n}',at)+2),t.env);
  assert.equal(t.env.draftCopiesButton(),'');t.env.fix.leave(t.s);assert.equal(t.env.draftCopiesButton(),'draftList');
  // A waiting message is not taken back for it either.
  const q=setup();await q.start();for(const x of ['실행','다음'])await q.say(x);
  q.s.messages.push({me:true,runId:q.host.started[0],text:'실행'});q.id=q.host.started[0];q.host.recover=true;q.env.hq.start();await wait();
  open(q);assert.ok(q.s.edit);q.s.draft='';q.s.refs=[];
  await q.act('restore',0);await wait();
  assert.deepEqual([q.s.draft,q.rows().map(x=>x.text)],['',['다음']]);assert.match(q.notes.at(-1),/초안을 먼저 비워/)
 }
});
