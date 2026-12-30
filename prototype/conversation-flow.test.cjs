'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {turnActivityStart,projectSessionRows,observeTool}=require('./session-sync.js');
const source=name=>fs.readFileSync(path.join(__dirname,name),'utf8');

test('main reads project members without planning, including long and named requests',()=>{
 const c={TextEncoder,state:{sessions:[]},agentOn:()=>true,projectFor:()=>({roots:['web','api','docs'].map(id=>({id,name:id}))})};
 vm.runInNewContext(source('team.js'),c);
 const s={parent:null,localId:'web'};
 for(const msg of ['프로젝트 파악해봐','@api와 @docs 설명해 줘','@web의 글자 크기를 수정해','웹 화면의 색상 수정','기존 코드 확인 후 '.repeat(50)+'실행법 알려줘','워커가 어떤 역할을 해?'])
  assert.equal(c.needsPlanner(s,msg),false,msg);
 for(const msg of ['@api의 응답을 변경해','백엔드와 프론트 기능을 함께 구현','워커 두 명에게 검토를 맡겨줘'])
  assert.equal(c.needsPlanner(s,msg),true,msg)
});

test('paired and local activity follows the reply, keeps active calls and clears on completion',()=>{
 const room={},local={},send=(...b)=>projectSessionRows(room,[],b.map(body=>({run:'r',body})))[0];
 const row=send({prompt:'프로젝트 파악해봐'},{delta:'구조를 살펴볼게요.'});
 const event=progress=>{
  observeTool(local,progress);
  send({progress});
  assert.equal(row.activityHint,local.activityHint);
  assert.equal(row.text,'구조를 살펴볼게요.')
 };
 event({id:'1',label:'명령',action:'폴더 구조 확인 중'});
 event({id:'2',label:'명령',action:'프로젝트 설정 확인 중'});
 event({id:'1',label:''});
 assert.equal(row.activityHint,'설정 파일에서 기술 스택 확인');
 event({id:'2',label:''});
 assert.equal(row.activityHint,'설정 파일에서 기술 스택 확인');
 send({delta:' 결과입니다.'});
 assert.equal(row.activityHint,'');
 send({progress:{id:'3',label:'파일 변경'}},{done:{result:{text:'최종'}}});
 assert.equal(row.text,'최종');assert.equal(row.activityHint,undefined);
 assert.equal(row.activeTools,undefined);assert.equal(room.rows.length,1)
});

test('real burst of short reads has the same purpose on a stream and a single sync page',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout']});
 const room={},prompt='프로젝트 파악해봐',local=turnActivityStart(prompt);
 const ours=[local.activityHint],theirs=[],paint=live=>ours.push(live.activityHint);
 const sync=items=>projectSessionRows(room,[],items.map(body=>({body,run:'r'})),row=>theirs.push(row.activityHint))[0];
 theirs.push(sync([{prompt}]).activityHint);
 const page=[];
 for(const [id,action] of [['a','폴더 구조 확인 중'],['b','파일 읽는 중'],['c','파일 읽는 중']]){
  for(const progress of [{id,label:'파일 읽기',action},{id,label:''}]){
   if(observeTool(local,progress,paint))paint(local);
   page.push({progress});
   if(id==='a'&&progress.label)t.mock.timers.tick(79)
  }
 }
 theirs.push(sync(page).activityHint);
 t.mock.timers.tick(1500);
 assert.deepEqual(ours,['프로젝트 구조와 주요 기능 파악 중','폴더와 주요 파일 구성 확인','주요 파일에서 기능과 구조 파악']);
 assert.deepEqual(theirs,ours);
 assert.equal(sync([{delta:'확인했어요.'}]).activityHint,'');
 assert.ok(!JSON.stringify(turnActivityStart('이메일 private@example.test 오류 원인 확인')).includes('private'))
});
test('queued read labels never replace an approval, a write, a reply or a settled turn',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout']});
 for(const last of [{approval:{id:'a'}},{progress:{label:'파일 변경',id:'3'}},{delta:'답변'},{done:{result:{text:'끝'}}}]){
  const events=[{prompt:'프로젝트 파악해봐'},{progress:{label:'검색',id:'1'}},{progress:{label:'',id:'1'}},
   {progress:{label:'파일 읽기',id:'2'}},{progress:{label:'',id:'2'}},last].map(body=>({body,run:'r'}));
  const [row]=projectSessionRows({},[],events,()=>assert.fail('late status after interruption'));
  if(last.progress)assert.equal(row.activityHint,'파일 변경 중');
  if(last.delta||last.done)assert.ok(!row.activityHint);
  t.mock.timers.tick(2000)
 }
});

test('omit headcounts by default, keep issue and phase priority',()=>{
 const c={esc:x=>x,each:(l,f)=>l.map(f).join(''),group:(_,title)=>title,turnTime:()=> '9초'};
 vm.runInNewContext(source('team.js'),c);
 const item={name:'설명',repo:'api',hint:'테스트 실행 중',status:'실행 중'};
 const line=(options,label='')=>c.workerLine('crew',[item],label,'',{active:true,startedAt:1,...options});
 assert.match(line({}),/9초.*api · 테스트 실행 중/);
 assert.doesNotMatch(line({}),/워커|명 완료/);
 assert.match(line({requested:1}),/워커 1명 중/);
 assert.doesNotMatch(line({offline:true}),/테스트 실행|9초/);
 assert.doesNotMatch(line({limited:true}),/테스트 실행/);
 assert.match(line({},'결과 종합 중'),/결과 종합 중/);
 item.status='승인 대기';assert.match(line({}),/승인 대기/);
 assert.doesNotMatch(line({}),/테스트 실행/)
});

test('synthesis uses matching full replies, fits escaped UTF8, never mutates the inbox',()=>{
 const sessions=[8533,6793].map((n,i)=>({uid:'w'+i,messages:[{runId:'r'+i,text:'가'.repeat(n-1)+'끝'},{runId:'new',text:'unrelated'}]}));
 const c={TextEncoder,state:{sessions}};
 vm.runInNewContext(source('team.js'),c);
 const team={members:['w0','w1'],goal:'요약',batches:[]};
 const reports=sessions.map((t,i)=>({runId:'r'+i,reply:'짧은 발췌'}));
 const full=JSON.parse(c.summaryData(team,reports));
 assert.deepEqual(full.reports.map(r=>r.reply.length),[8533,6793]);
 sessions[0].messages[0].text='시작'+'한🧪\n'.repeat(30000)+'끝';
 const clipped=c.summaryData(team,reports);
 assert.ok(Buffer.byteLength(clipped)<=60000);
 assert.match(JSON.parse(clipped).reports[0].reply,/^시작[^]*중간 생략[^]*끝$/);
 assert.ok(!clipped.includes('unrelated'));
 assert.equal(reports[0].reply,'짧은 발췌')
});

// Run the actual bridge loop with an SDK event stream, no CLI or user profile.
async function bridge(messages){
 const out=[];
 const c={query:()=> (async function*(){yield* messages})(),setTimeout,clearTimeout,
  process:{stdout:{write:x=>out.push(JSON.parse(x))},exit:()=>{}}};
 const script=source('../src-tauri/src/claude-bridge.mjs').replace(/^import .*$/gm,'').split('const usageCall=')[0];
 vm.runInNewContext(script,c);
 await c.start({mode:'agent',prompt:'test'});
 return out
}
test('Claude waits for the final reply after background agents, never waits for a shell',async()=>{
 const started={type:'system',subtype:'task_started',task_type:'local_agent',task_id:'a',run_id:'2',is_backgrounded:true};
 const partial={type:'result',subtype:'success',result:'waiting'};
 const complete={...partial,result:'final'};
 const report={type:'system',subtype:'task_notification',task_id:'a',run_id:'2'};
 const out=await bridge([started,{...report,run_id:'1'},partial,report,complete]);
 assert.deepEqual(out.filter(e=>e.msg?.type==='result').map(e=>e.msg.result),['final']);
 assert.deepEqual(out.filter(e=>e.msg?.type==='agent_wait').map(e=>e.msg.active),[true,false]);
 const incomplete=await bridge([started,partial]);
 assert.ok(incomplete.some(e=>e.error));assert.ok(!incomplete.some(e=>e.msg?.type==='result'));
 for(const task of [{...started,task_type:'local_bash'},{...started,is_backgrounded:false}]){
  const events=await bridge([task,complete]);assert.ok(events.some(e=>e.msg?.result==='final'))
 }
});
