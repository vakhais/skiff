'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const source=fs.readFileSync(__dirname+'/live-queue.js','utf8');
const timers=[],sent=[];
const s={uid:'w',localId:'r',provider:'claude',model:'a',parentUid:'p',worktree:true,parent:0,h:0,mode:4,refs:[],queue:[]};
let busy=false,fail=false,slots=0;
const scope={
 state:{sessions:[{},s]},desktop:{enabled:true},navigator:{},dialog:{open:false},ui:{},planSessions:new Set(),
 usedSlots:()=>slots,pickedFiles:new Map(),mainReplies:new Map(),pendingItems:t=>t.queue,
 cur:()=>s,agentOn:t=>t.mode>=2,localRoot:()=>true,routingRoots:()=>[{id:'r',level:4}],modeOf:t=>t.mode,modelOf:t=>t.model,
 places:{folder:t=>t.uid,main:()=>null},teamBusy:()=>false,canAskMain:()=>false,choosesWay:()=>false,queueGoesOn:t=>t.run?.phase==='completed',projectBusy:()=>busy,running:t=>t.run?.phase==='running',
 crypto:{randomUUID},TextEncoder,setTimeout:fn=>timers.push(fn),exclusive:fn=>fn(),save(){},render(){},toast:assert.fail,
 remoteUI:{current:()=>false},focusDraft(){},closeModal(){scope.dialog.open=false},update(){},
 changeQueue(t,op,item){
  if(op==='append')t.queue.push({...item,id:randomUUID()});
  else{assert.equal(t.queue[0],item);t.queue.shift()}
  return true
 },
 async sendCodex(t,_,__,item){
  assert.ok(scope.claimQueued(t,item));
  sent.push(item.text);
  t.run={id:item.requestId,phase:fail?'failed':'completed'}
 }
};
// The host here does not know the queue command, so nothing changes.
vm.runInNewContext(source+'\n'+fs.readFileSync(__dirname+'/host-queue.js','utf8'),scope);
async function tick(){
 while(timers.length){timers.shift()();await new Promise(r=>setImmediate(r))}
}
async function enqueue(text){
 s.run={id:'running',phase:'running'};s.draft=text;
 await scope.submitLive(s);
 s.draft='separate';s.run.phase='completed'
}
(async()=>{
 await enqueue('one');await enqueue('two');
 busy=true;scope.afterLiveTurn(s);await tick();assert.equal(sent.length,0);
 busy=false;slots=6;scope.retryReadyQueues();await tick();assert.equal(sent.length,0);slots=0;
 scope.dialog.open=true;scope.ui.modal='edit';
 scope.retryReadyQueues();await tick();assert.equal(sent.length,0);
 s.queue[1].text='edited';s.queue.reverse();scope.closeModal();scope.retryReadyQueues();await tick();
 assert.deepEqual(sent,['edited','one']);assert.equal(s.draft,'separate');
 await enqueue('third');s.model='different';scope.afterLiveTurn(s);await tick();
 assert.equal(sent.length,2);assert.ok(scope.queueReason(s));
 s.model='a';await enqueue('fourth');fail=true;
 await scope.drainLiveQueue(s);fail=false;scope.retryReadyQueues();await tick();
 assert.equal(s.queue[0].text,'fourth');assert.deepEqual(sent,['edited','one','third']);
 await scope.drainLiveQueue(s);assert.equal(sent.at(-1),'fourth');
 s.mode=1;scope.pickedFiles.set(s.uid,{token:'private-file-token',files:['sample.md']});
 await enqueue('selected');
 assert.ok(!scope.queueReason(s));
 assert.ok(!JSON.stringify(s.queue).includes('private-file-token'));
 scope.pickedFiles.set(s.uid,{token:'another',files:['sample.md']});
 assert.ok(scope.queueReason(s));scope.afterLiveTurn(s);await tick();
 assert.equal(s.queue[0].text,'selected');
 s.draft='';await scope.restoreQueued(s,s.queue[0]);assert.equal(s.draft,'selected');
 s.mode=4;scope.exclusive=async fn=>{s.run.phase='completed';return fn()};
 await enqueue('completed during lock');await tick();
 assert.equal(sent.at(-1),'completed during lock');assert.equal(s.queue.length,0);
 scope.exclusive=fn=>fn();
 const ref={browserImage:randomUUID(),session:s.uid,repo:s.localId};
 s.refs=[ref];await enqueue('marked');
 assert.equal(s.refs.length,0);
 assert.equal(s.queue[0].refs[0].browserImage,ref.browserImage);
 const request=scope.imagePayload(s.queue[0].refs);
 assert.equal(request.browserRepo,s.localId);assert.equal(request.browserImages[0],ref.browserImage);
 assert.ok(scope.validTurnRefs(s,s.queue[0].refs));
 assert.ok(!scope.validTurnRefs(s,[{...ref,repo:'other'}]));
 assert.ok(!scope.validTurnRefs(s,[{...ref,session:'other'}]));
 assert.ok(!scope.validTurnRefs(s,Array(5).fill(ref)));
 const stale=JSON.parse(JSON.stringify(s.queue[0]));
 s.queue[0].refs[0].browserImage=randomUUID();
 assert.equal(scope.queuedHead(s,stale),false);
 s.draft='';await scope.restoreQueued(s,s.queue[0]);
 assert.equal(s.refs.length,1);assert.equal(s.draft,'marked');
 console.log('Live queue checks passed')
})().catch(e=>{console.error(e);process.exitCode=1});
