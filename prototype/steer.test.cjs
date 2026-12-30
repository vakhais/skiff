'use strict';
// The real queue store and dispatcher with a faked host. No CLI is needed.
const {test}=require('node:test');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=f=>fs.readFileSync(path.join(__dirname,f+'.js'),'utf8');
const wait=()=>new Promise(r=>setTimeout(r,5));
function setup({provider='codex',refuse=false}={}){
 const s={uid:'s1',provider,localId:'front',parent:null,messages:[],draft:'',refs:[],queue:[]};
 const map=new Map(),commands=[],turns=[],notes=[],noop=()=>{};
 const localStorage={getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k),
  key:i=>[...map.keys()][i],get length(){return map.size}};
 const host={
  command:async(kind,args)=>{commands.push([kind,args]);if(kind==='steer'&&refuse)throw '실행이 종료됐습니다.';return {ok:true}},
  turn:(args,onEvent)=>new Promise((resolve,reject)=>turns.push({args,onEvent,resolve,reject}))
 };
 let shown;
 const env=vm.createContext({skiffMenus:{list:(anchor,items,options)=>{shown={items,options}}},state:{sessions:[s]},desktop:{enabled:true},dialog:{},ui:{},crypto,TextEncoder,Date,console,
  localStorage,navigator:{},storageKey:'t',writing:false,planSessions:new Set(),pickedFiles:new Map(),permissionLevels:{4:{name:'auto'}},
  cur:()=>s,localRoot:()=>({id:'front'}),projectFor:()=>null,now:()=>'10:00',modeOf:()=>4,explorerModel:()=>({forLocal:()=>null}),
  remoteUI:{offline:()=>false,current:()=>null,repaintTree:noop},agentOn:()=>true,reviewIds:new Set(),reviewView:{attach:noop,beforeTeam:noop},
  nameOnFirstSend:noop,localHost:()=>host,toast:v=>notes.push(v),save:noop,render:noop,focusDraft:noop,update:noop,showActivity:noop,
  refreshFileTree:noop,gitView:{refresh:noop},endApprovals:noop,initRun:noop,esc:x=>x,each:(l,f)=>l.map(f).join(''),ic:n=>'['+n+']',
  btn:(go,label,cls,tip,attr)=>'<'+go+'|'+label+'|'+cls+'|'+attr+'>',setTimeout,clearTimeout,document:{addEventListener:noop}});
 const data=read('data'),from=data.indexOf('const queuePrefix='),to=data.indexOf('function sharedSnapshot');
 vm.runInContext(data.slice(from,to)+'\nfunction exclusive(action){return action()}',env);
 for(const f of ['runs','session-sync','codex','places','links','scheduler','team','live-queue','steer','host-queue'])vm.runInContext(read(f),env);
 vm.runInContext('requestUsage=()=>{};teamPaint=()=>{}',env);
 const say=text=>{s.draft=text;return env.submitLive(s)};
 const queue=()=>[...vm.runInContext('pendingItems(state.sessions[0])',env)].map(q=>q.text);
 const rows=(m,row)=>vm.runInContext('steerRows',env)(m,row);
 // What the menu beside the send button offers, and the marked choice.
 const ways=()=>{
  if(!vm.runInContext('choosesWay(state.sessions[0])',env))return null;
  vm.runInContext("wayMenu({},sendWay(state.sessions[0]),steers(state.sessions[0]),state.sessions[0].refs.length,()=>{})",env);
  return {labels:[...shown.items].map(x=>x.label),disabled:[...shown.items].filter(x=>x.disabled).map(x=>x.label),now:shown.items[shown.options.selected]?.label}
 };
 return {env,rows,ways,s,say,queue,commands,turns,notes,done:(i,v={text:'ok',changes:[]})=>{turns[i].resolve(v);return wait()}}
}

test('the same mid-run instruction in two turns is addressed by its row and id',()=>{
 const t=setup(),m={steers:[{id:'first',text:'지시 A'},{id:'second',text:'지시 B'},{id:'old',status:'returned'}]};
 const rows=t.rows(m,78);
 assert.equal(rows.length,2);
 assert.match(rows[0][1],/data-steer-row="78" data-steer="first"/);
 assert.match(rows[1][1],/data-steer-row="78" data-steer="second"/);
 assert.match(t.rows(m,'peer-42')[0][1],/data-steer-row="peer-42" data-steer="first"/)
});
test('a message goes into the running turn and its outcome is shown once',async()=>{
 const t=setup();t.say('첫 요청');await wait();
 assert.equal(t.env.sendWay(t.s),'Queue','the agreed default');
 t.env.setSendWay(t.s,'Steer');assert.equal(t.env.sendWay(t.s),'Steer');
 await t.say('추가');
 const [kind,{id,run,text}]=t.commands[0];
 assert.deepEqual([kind,run,text],['steer',t.s.run.id,'추가']);
 assert.equal(t.s.draft,'');assert.deepEqual(t.queue(),[]);
 const reply=t.s.messages.at(-1);
 assert.match(t.rows(reply)[0][1],/전달 중/);
 t.turns[0].onEvent({steer:{id,text,status:'sent'}});
 t.turns[0].onEvent({steer:{id,status:'delivered'}});
 t.turns[0].onEvent({steer:{id,status:'returned'}});
 assert.equal(reply.steers.length,1);assert.match(t.rows(reply)[0][1],/실행 중 반영됨/);
 await t.done(0);
 assert.equal(t.turns.length,1);assert.deepEqual(t.queue(),[])
});

test('instructions the turn did not take run next, in order and ahead of the queue',async()=>{
 const t=setup();t.say('첫 요청');await wait();
 t.env.setSendWay(t.s,'Queue');await t.say('나중');
 t.env.setSendWay(t.s,'Steer');await t.say('하나');await t.say('둘');
 const ids=t.commands.map(c=>c[1].id);
 for(const id of [...ids,...ids])t.turns[0].onEvent({steer:{id,status:'returned'}});
 assert.deepEqual(t.queue(),['하나','둘','나중']);
 assert.equal(t.rows(t.s.messages.at(-1)).length,0);
 await t.done(0);
 assert.equal(t.turns[1].args.prompt,'하나');assert.equal(t.turns[1].args.run,ids[0]);
 await t.done(1);await t.done(2);
 assert.equal(t.turns[3].args.prompt,'나중')
});

test('a refusal, or a run cut off without an outcome, keeps the text in the queue',async()=>{
 const a=setup({refuse:true});a.env.state.sendWay='Steer';a.say('첫 요청');await wait();await a.say('추가');await wait();
 assert.deepEqual(a.queue(),['추가']);
 const b=setup();b.env.state.sendWay='Steer';b.say('첫 요청');await wait();await b.say('추가');
 b.turns[0].reject('host_interrupted');await wait();
 assert.deepEqual(b.queue(),['추가']);assert.equal(b.turns.length,1,'an interrupted host never resumes by itself')
});

test('stop and send runs the message first; an ordinary stop holds the queue',async()=>{
 const t=setup();t.say('첫 요청');await wait();
 t.env.setSendWay(t.s,'Queue');await t.say('나중');
 t.env.setSendWay(t.s,'Interrupt');assert.equal(t.env.sendWay(t.s),'Interrupt');
 await t.say('먼저');
 assert.deepEqual(t.commands.map(c=>c[0]),['cancel']);assert.deepEqual(t.queue(),['먼저','나중']);
 t.turns[0].reject('stopped');await wait();
 assert.equal(t.turns[1].args.prompt,'먼저');
 assert.equal(t.env.sendWay(t.s),'Queue','chosen for one run only');
 // The same again while the running turn itself came from the queue.
 t.env.setSendWay(t.s,'Interrupt');await t.say('다시');
 t.turns[1].reject('stopped');await wait();
 assert.equal(t.turns[2].args.prompt,'다시');
 t.turns[2].reject('stopped');await wait();
 assert.equal(t.turns.length,3);assert.deepEqual(t.queue(),['나중'])
});

test('an instruction from a paired device is shown here but never queued here',async()=>{
 const t=setup();t.say('첫 요청');await wait();
 const reply=t.s.messages.at(-1);
 t.turns[0].onEvent({steer:{id:'far',text:'원격 추가',status:'sent',remote:true}});
 assert.match(t.rows(reply)[0][1],/원격 추가/);
 t.turns[0].onEvent({steer:{id:'far',status:'returned'}});
 assert.deepEqual(t.queue(),[]);
 t.turns[0].onEvent({steer:{id:'cut',text:'끊김',status:'sent',remote:true}});
 await t.done(0);
 assert.deepEqual(t.queue(),[]);assert.equal(t.turns.length,1)
});

test('a message another device was just ahead of waits behind that turn',async()=>{
 const t=setup();t.say('첫 요청');await wait();await t.done(0);
 const before=t.s.run,rows=t.s.messages.length;
 t.say('겹친 요청');await wait();
 t.turns[1].reject('같은 세션의 실행이 진행 중입니다.');await wait();
 assert.deepEqual(t.queue(),['겹친 요청']);
 assert.equal(t.s.messages.length,rows,'no failed turn is left behind');
 assert.equal(t.s.run,before);assert.equal(t.turns.length,2,'not sent again by itself');
 // The other device's turn arrives and ends.
 t.env.beginRun(t.s,'codex');t.s.run.phase='completed';t.env.afterLiveTurn(t.s);await wait();
 assert.equal(t.turns[2].args.prompt,'겹친 요청');
 assert.notEqual(t.turns[2].args.run,t.turns[1].args.run);
 t.turns[2].reject('이 폴더에서 다른 에이전트가 실행 중입니다.');await wait();
 assert.deepEqual(t.queue(),[]);assert.equal(t.s.run.phase,'failed','any other refusal is shown')
});

test('only what the provider can do is offered',async()=>{
 const t=setup({provider:'antigravity'});
 t.env.state.sendWay='Steer';
 assert.equal(t.ways(),null,'nothing is running');
 t.say('첫 요청');await wait();
 assert.equal(t.env.sendWay(t.s),'Queue');
 assert.deepEqual(t.ways(),{labels:['대기열','중단 후 실행'],disabled:[],now:'대기열'});
 const c=setup({provider:'claude'});c.env.state.sendWay='Steer';c.say('첫 요청');await wait();
 c.s.refs=[{browserImage:'x',session:'s1',repo:'front'}];
 assert.equal(c.env.sendWay(c.s),'Queue','screens cannot be added to a running turn');
 assert.deepEqual(c.ways(),{labels:['바로 반영','대기열','중단 후 실행'],disabled:['바로 반영'],now:'대기열'})
});
test('an instruction that came back and cannot be stored leaves the field to who has it',async()=>{
 for(const [draft,edit,left,copies] of [['',null,'지시 A',{}],['쓰던 글',null,'쓰던 글',{x1:'지시 A'}],['',{ask:true},'',{x1:'지시 A'}]]){
  const t=setup();t.say('첫 요청');await wait();
  t.env.changeQueue=()=>false;t.s.draft=draft;if(edit)t.s.edit=edit;
  await t.env.requeueSteer(t.s,{steers:[]},{id:'x1',text:'지시 A'});
  assert.deepEqual([t.s.draft,{...t.s.draftCopies}],[left,copies])
 }
});
