'use strict';
// Drive the real composer, routing, queue and host-client hand-off. Replace
// the transport, not the dispatcher. No CLI, subscription or network needed.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const {sessionHistory}=require('./session-sync.js');
const projectGroups=require('./project-groups.js');
const roots=['front','api'].map(id=>({id,name:id,level:4}));
function setup(provider,main,multi=false){
 const s={uid:crypto.randomUUID(),provider,agentModel:'test',localId:'front',parent:main?null:0,
  messages:[],draft:'표시한 화면을 확인해 줘.',refs:[],queue:[]};
 const image=()=>({browserImage:crypto.randomUUID(),session:s.uid,repo:s.localId,icon:'Image',label:'Lab · 마킹 1개'});
 const first=image();s.refs=[first];
 const sent=[],notices=[];
 const project={id:'app',roots:multi?roots:[roots[0]]};
 const peers=[
  {id:'offline',peer:'lost',browserAccess:true},
  {id:'child',peer:'mac',parent:'parent',directTools:true},
  {id:'denied',peer:'mac'},
  ...['blocked','limited','worktree','plan'].map(flag=>({id:flag,peer:'mac',[flag]:true,directTools:true})),
  {id:'parent',peer:'mac',start:42,browserAccess:true,browserGeneration:3},
  {id:'duplicate',peer:'mac',directTools:true}
 ].map(r=>({...r,scope:'p:mirror',target:'front'}));
 const model=projectGroups([project],[{peer:'other',scope:'p:other',directTools:true},...peers],
  Object.fromEntries(['mac','lost'].map(peer=>[JSON.stringify([peer,'p:mirror']),'local/app'])));
 const host={turn:async args=>{sent.push(args);return {text:args.workspace?'checked':'[]',changes:[]}}};
 const noop=()=>{};
 const env=vm.createContext({
  state:{sessions:[s]},desktop:{enabled:true},dialog:{},ui:{},crypto,TextEncoder,Date,
  planSessions:new Set(),pickedFiles:new Map(),permissionLevels:{4:{name:'auto'}},cur:()=>s,
  localRoot:()=>roots[0],projectFor:()=>project,now:()=>'',modeOf:()=>4,
  explorerModel:()=>model,remoteUI:{offline:peer=>peer==='lost'},
  agentOn:()=>true,reviewView:{chips:()=>"",attach:noop,beforeTeam:noop},nameOnFirstSend:noop,localHost:()=>host,toast:v=>notices.push(v),
  save:noop,render:noop,focusDraft:noop,update:noop,initRun:noop,beginRun:()=>{s.run={id:crypto.randomUUID()};return s.run.id},threadOf:()=>null,
  pendingItems:t=>t.queue,changeQueue:(t,op)=>{assert.equal(op,'next');t.queue.shift();return true},
  setTimeout,clearTimeout,document:{addEventListener:noop}
 });
 for(const file of ['session-sync','codex','places','links','scheduler','team','live-queue','steer','host-queue']){
  vm.runInContext(fs.readFileSync(path.join(__dirname,file+'.js'),'utf8'),env)
 }
 env.teamPaint=noop;
 env.trackHostTurn=async(t,pending,args)=>{const res=await host.turn(args);pending.text=res.text;pending.streaming=false};
 return {env,s,host,first,image,sent,notices}
}
(async()=>{
 for(const provider of ['codex','claude','antigravity']){
  for(const main of [false,true]){
   const {env,s,first,sent}=setup(provider,main,main);
   await env.submitLive(s);
   assert.equal(sent.length,1,s.team?.error);
   for(const request of sent){
    assert.equal(request.session,s.uid);
    assert.equal(request.provider,provider);
    assert.equal(request.browserRepo,s.localId);
    assert.deepEqual([...request.browserImages],[first.browserImage]);
    assert.ok(!request.prompt.includes(first.browserImage))
   }
   const routes=sent.at(-1).workspace.peerTools;
   if(main){
    assert.equal(routes.length,1);assert.equal(routes[0].session,'parent');
    assert.equal(routes[0].browserGeneration,3)
   }else assert.equal(routes,undefined);
   assert.equal(sent.at(-1).workspace.toolRole,main?'main':'worker');
   assert.equal(s.messages[0].refs[0].browserImage,first.browserImage);
   assert.equal(s.refs.length,0);assert.equal(s.draft,'');
   assert.ok(!JSON.stringify(sessionHistory(s.messages)).includes(first.browserImage))
  }
 }
 {
  const {env,s,first,sent,image}=setup('claude',true,true);
  const item={id:'1',requestId:'2',refs:[first],text:'대기열 메시지',live:env.queueScope(s)};
  const second=image();s.refs=[second];s.queue.push(item);
  await env.sendCodex(s,null,false,item);
  assert.equal(s.refs[0],second);assert.equal(s.draft,'표시한 화면을 확인해 줘.');
  assert.equal(s.queue.length,0);assert.equal(sent.length,1); // Main, no duplicate planner upload.
  for(const request of sent)assert.deepEqual([...request.browserImages],[first.browserImage])
 }
 {
  const {env,s,host,sent,image,first}=setup('codex',true,true);
  s.draft='워커 두 명에게 화면 검토를 맡겨줘';
  host.turn=async args=>{sent.push(args);s.refs=[image()];return {text:'[]'}};
  await env.sendCodex(s);
  assert.equal(sent.length,1);assert.equal(s.team.phase,'failed');
  assert.notEqual(s.refs[0].browserImage,first.browserImage);assert.equal(s.messages.length,0)
 }
 {
  const {env,s,first,sent}=setup('codex',false);
  await env.sendCodex(s,'새 워커 작업');
  assert.equal(s.refs[0],first);
  assert.equal(sent[0].browserImages,undefined);
  assert.equal(s.messages[0].refs.length,0)
 }
 {
  const {env,s,sent,notices}=setup('codex',false);
  s.refs[0].session='other';await env.sendCodex(s);
  assert.equal(sent.length,0);assert.equal(notices.length,1);assert.equal(s.refs.length,1)
 }
 console.log('Browser attachment routing checks passed')
})().catch(e=>{console.error(e);process.exitCode=1});
