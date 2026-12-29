'use strict';
// node tests/native/build.cjs QUEUE, then node tests/native/flow.cjs
// One request over two repositories of another computer: five workers, their
// combined test, an instruction while it runs, the approval, the host's
// sudden end between both branches, the report, changes taken back and a file
// from before.
//   flow.cjs                                          the whole way
//   flow.cjs --branch revoke,limit,archive,restore    other ways on, all from one point
// queue-devices.cjs runs the first between two computers. The provider is a
// script: what it was asked is in `calls` of the host's profile.
const assert=require('node:assert/strict');
const {host,viewer,lines,sleep}=require('./queue-roles.cjs');
const {randomInt,randomUUID}=require('node:crypto');

const text={'a1.txt':'하나','a2.txt':'둘','b1.txt':'셋','b2.txt':'넷','b3.txt':'다섯'};
const tasks=Object.entries(text).map(([file,word])=>'[write:'+file+'] '+word);
const report='두 레포의 다섯 작업을 병합했습니다.\n확인 문구 7f3a는 원본에서만 찾습니다.\n남은 작업은 없습니다.';
// What the provider answers by itself. The tags of the tasks are written
// another way in the plan, or the one who plans would act on them.
const say={
 'Decide whether to delegate':JSON.stringify(tasks.map((task,i)=>({task,...(i?{}:{plan:'다섯으로 나눕니다.'}),repo:i<2?1:2,...(i===4?{dependsOn:[1]}:{})}))).replaceAll('[write','\\u005bwrite'),
 '현재 레포의 담당 작업과 변경 결과만 검증하세요':'SKIFF_PASS',
 '사용자의 질문에 먼저 답하고':report
};
const instruction='병합은 아직 하지 마. 결과만 보여 줘';
const verify='현재 레포의 담당 작업',answer=task=>'답변: '+task;
// What a prompt of the host brings along, on its last line.
const data=(prompt,open)=>{const line=prompt.split('\n').at(-1);return JSON.parse(line.slice(line.indexOf(open)))};
const state=async(home,id)=>(await home.read('SELECT state FROM requests WHERE id=?',id))[0]?.state;
const only=list=>{assert.equal(list.length,1,'one row '+JSON.stringify(list));return list[0]};
const until=async(f,label,seconds=60)=>{
 for(const end=Date.now()+seconds*1000;;await sleep(50)){const r=await f();if(r)return r;if(Date.now()>end)throw Error('never: '+label)}
};
// What the host has written down of the request, not what it says of it.
const team=async home=>{const r=only(await home.read('SELECT id,state,plan,result FROM finales'));return {...r,plan:JSON.parse(r.plan),result:JSON.parse(r.result||'{}')}};
const gate=async home=>{const r=only(await home.read('SELECT * FROM applies'));return {...r,proof:JSON.parse(r.proof||'null'),result:JSON.parse(r.result||'{}')}};
const kinds=async home=>{
 const out={plan:0,worker:0,check:0,summary:0,other:[]};
 for(const {prompt,run} of (await home.calls()).filter(c=>c.prompt)){
  if(prompt.startsWith('Decide whether to delegate'))out.plan++;
  else if(tasks.some(t=>prompt.startsWith(t)))out.worker++;
  else if(prompt.startsWith(verify))out.check++;
  else if(prompt.includes('사용자의 질문에 먼저 답하고'))out.summary++;
  else out.other.push({prompt,run})
 }
 return out
};
const count=async home=>(await home.calls()).filter(c=>c.prompt).length;
// What this project applies is approved first.
const policy=async home=>home.owner('apply',{action:'setPolicy',project:(await home.target('app')).root,policy:'approval',command:null,branch:'',version:0});
// What another look at the disk found changed. Every HEAD, its moves and every
// index have to be as they were.
const differs=(a,b)=>{
 const rest=({files,...v})=>v,each=(v,f)=>Object.fromEntries(Object.entries(v).map(([k,x])=>[k,f(x)]));
 assert.deepEqual(each(b,rest),each(a,rest),'the same folders, commits and indexes');
 return Object.keys(a).flatMap(k=>[...new Set(Object.keys({...a[k].files,...b[k].files}))].filter(f=>a[k].files[f]!==b[k].files[f]).map(f=>k+'/'+f))
};
const clean=(repos,label)=>{for(const r of repos)assert.deepEqual([r.status,r.index],['',r.tree],label)};
const heads=repos=>repos.map(r=>r.head);

// `at`: what is compared at the host while the window waits for the answer.
// Returns the messages the window handed over.
async function window(away,options,label,at={}){
 let work=Promise.resolve(),failed;const seen=[],sent=[];
 await away.phase(label,options,e=>{
  if(e.diag?.call==='queue submit')sent.push(e.diag);
  if(!e.flow)return;
  seen.push(e.flow);
  work=work.then(()=>at[e.flow](e)).then(()=>away.code('go'),async err=>{failed??=err;await away.code('no')})
 }).catch(e=>{throw failed||e}).finally(()=>work);
 assert.deepEqual(seen,Object.keys(at),'the window was there');
 return sent
}
// The owner allows the command of the combined test. Then it goes on up to
// that test, which waits before it looks at anything.
async function work(home){
 const {teams}=await home.owner('remote',{op:'teams'}),{id,ask}=only(teams);
 assert.equal((await team(home)).state,'asking');
 await sleep(1000);
 assert.deepEqual(await kinds(home),{plan:1,worker:0,check:0,summary:0,other:[]},'nothing starts before the owner allows it');
 assert.equal((await home.owner('remote',{op:'teamDecide',id,allow:true,scope:ask})).state,'multi');
 await until(()=>home.testing(),'the combined test',90);assert.equal((await team(home)).result.phase,'crosscheck');
 const now=await kinds(home);
 assert.deepEqual(now,{plan:1,worker:5,check:2,summary:0,other:[]});
 const asked=(await home.calls()).filter(c=>c.prompt).map(c=>c.prompt),first=[answer(tasks[0])];
 for(const task of tasks)assert.equal(asked.filter(p=>p.startsWith(task)).length,1,task+' once');
 // The last one needs the first: it came after it, with its result. Each
 // check has what was done in its own repository, and that result as well.
 assert.deepEqual(tasks.filter(t=>asked.some(p=>p.startsWith(t)&&p!==t)),[tasks[4]],'only the last one was given more than its task');
 assert.deepEqual(data(asked.find(p=>p.startsWith(tasks[4])),'['),first,'the last one had the result it needs');
 assert.deepEqual(asked.filter(p=>p.startsWith(verify)).map(p=>data(p,'{')).map(d=>[d.tasks.map(t=>t.task),d.tasks[0].reply,d.inputs]),
  [[tasks.slice(0,2),first[0],[]],[tasks.slice(2),answer(tasks[2]),first]],'each check had its own repository')
}
// The test ran for exactly what both integration branches hold.
async function tested(home){
 const run=only(await until(async()=>{const list=await home.joint();return list.length&&list},'the test began'));
 assert.deepEqual(run.wrong,[],'all five files');
 const {plan}=await team(home);
 for(const [i,name] of ['app','api'].entries())assert.equal(run.heads[name],await home.git(name,'-C','../worktrees/'+plan.lanes[i].batch,'rev-parse','HEAD'),'the commit of '+name);
 return run
}

async function flow(home,away,{options={},log=()=>{}}={}){
 const step=(n,what)=>{log('step '+n);console.log('Step '+n+': '+what)};
 const phase=(label,at)=>window(away,options,label,at);

 const token=await home.start({SKIFF_CRASH_AT:'advance'});
 await home.say(say);await home.offline('answer');await away.start(token);
 const before=await home.repos();clean(before,'as registered');
 const sent=await phase('flow-first-catalog');
 assert.deepEqual([sent.map(s=>s.result),new Set(sent.map(s=>s.id)).size],[['offline','ok'],1],'sent again under the same id');
 assert.ok(!await home.has('registry.offline'),'the answer to the first message was lost');
 assert.equal(await home.sessions(),1);
 const {id}=only(await home.read('SELECT id FROM requests'));
 assert.equal(only(await home.read("SELECT count(*) n FROM events WHERE run=? AND json_type(body,'$.prompt') IS NOT NULL",id)).n,1,'one message');
 step(1,'the answer was lost, one conversation, one request, one plan');

 await work(home);
 const made=await home.repos();
 assert.deepEqual([heads(made),made.map(r=>r.moves)],[heads(before),[1,1]]);clean(made,'the originals');
 const {plan}=await team(home),own=plan.workers.map(w=>w.batch??w.turn.session);
 assert.equal(new Set(own).size,5);assert.ok(own.every(w=>made.some(r=>r.trees.includes(w))),'a folder for each worker');
 step(2,'nothing before the owner allowed it, then five workers in five folders');

 await home.file('joint.begin');
 const run=await tested(home);
 await phase('flow-held-catalog',{
  async edited(){
   const now=await team(home);
   assert.deepEqual([now.state,now.result.phase,now.result.test??null],['multi','crosscheck',null],'the test still runs');
   assert.deepEqual(heads(await home.repos()),heads(before));
   assert.ok(await home.testing());
   await policy(home);await home.file('joint.go')
  },
  async asks(){
   const {state,result}=await team(home),a=await gate(home);
   assert.deepEqual([state,result.phase,result.applied],['held','crosscheck',[]]);
   assert.deepEqual([result.test.status,result.test.code,result.testRuns],['passed',0,1]);
   assert.deepEqual(a.proof.lanes.map(l=>l.commit),[run.heads.app,run.heads.api],'what was checked');
   assert.ok(!a.approved&&!a.result.intent&&a.state!=='applying','refused approvals leave nothing');
   assert.deepEqual(heads(await home.repos()),heads(before));
   assert.deepEqual(only(await home.read('SELECT goal,class FROM apply_calls')),{goal:2,class:'next'})
  }
 });
 step(3,'the test ran once, for the commits of both branches, exit code 0');
 step(4,'told to wait while it ran, both branches as before');

 await until(()=>home.has('checkpoint-advance'),'the first branch moved');
 const intent=(await gate(home)).result.intent;
 assert.equal(intent.policy,'approval');
 step(5,'the edited instruction was asked about, old approvals refused, one approval recorded');

 await home.kill();
 const cut=await home.repos(),row=await gate(home);
 assert.deepEqual([heads(cut),cut.map(r=>r.moves)],[[run.heads.app,before[1].head],[2,1]],'between both branches');
 assert.deepEqual([row.state,row.result.intent],['applying',intent],'it is still known to be under way');
 step(6,'ended after the first branch, the second as before');

 const asked=await count(home);
 await home.restart();
 await until(async()=>(await team(home)).state==='complete','completed',90);
 const after=await home.repos(),done=await team(home),applied=await gate(home);
 assert.deepEqual([heads(after),after.map(r=>r.moves)],[[run.heads.app,run.heads.api],[2,2]],'each branch moved once');
 clean(after,'after the restart');
 assert.deepEqual(after.map(r=>r.files),[['README.md','a1.txt','a2.txt','list.txt','verify.cjs'],['README.md','b1.txt','b2.txt','b3.txt']]);
 for(const [file,word] of Object.entries(text))assert.ok((await home.text(file[0]==='a'?'app':'api',file)).includes(word),file);
 assert.equal((await home.joint()).length,1,'the test did not run again');
 assert.deepEqual([done.result.testRuns,done.result.applied.length,applied.state,Object.keys(applied.result.applied).length],[1,2,'applied',2]);
 assert.equal(await count(home),asked+1,'only the summary');
 const told=data((await home.calls()).at(-1).prompt,'{');
 assert.deepEqual([told.reports.map(r=>[r.repo,r.results.length,r.results[0]]),told.status,told.code,told.merged],[[['app',2,answer(tasks[0])],['api',3,answer(tasks[2])]],'passed',0,['app','api']],'what it was made from');
 assert.ok(own.every(w=>!after.some(r=>r.trees.includes(w))),'the folders of the workers are gone');
 step(7,'the second branch followed after the restart, the test ran once in all');

 let calls;const same=async()=>assert.equal(await count(home),calls,'searching asks no provider');
 await phase('flow-result-catalog',{read:async()=>{calls=await count(home)},attached:same});
 const follow=(await home.calls()).at(-1);
 assert.equal(await count(home),calls+1);
 // The passage is the material, once, with nothing of its surroundings.
 const [head,...rest]=follow.prompt.split('\n\n'),material=JSON.parse(head.slice(head.indexOf('[{')));
 assert.ok(head.startsWith('Material the user attached')&&rest.at(-1)==='이 보고를 설명해 줘');
 assert.deepEqual(material.map(({ref,...m})=>m),[{type:'message',by:'agent',text:report}]);
 step(8,'found, read and attached, the provider got exactly that passage');

 await restored(home,away,phase,step);
 await reversed(home,plan);

 // Its folder is gone, and a file of the same name is there meanwhile.
 const worker=plan.workers[0].turn,trees=(await home.repos()).map(r=>r.trees);
 await home.write('app','a1.txt','나중에 고친 내용\n');
 const {host:owner}=await home.owner('editor',{action:'probe'});
 const look=seen=>home.owner('editor',{action:'look',target:{host:owner,project:worker.workspace.project,session:worker.session,place:{worker:worker.session},path:'a1.txt'},seen});
 const got=await look({run:worker.run});
 assert.deepEqual([got.state,got.kept?.from,got.kept?.text.trim()],['tidied','run',tasks[0]]);
 assert.ok(!(await look(null)).kept,'nothing is passed off as it');
 assert.deepEqual((await home.repos()).map(r=>r.trees),trees);
 step(10,'a file of a worker that was tidied up, as it was then');

 // Everything that was asked, by what the host and the provider wrote down.
 const all=await kinds(home),runs=(await home.calls()).filter(c=>c.prompt).map(c=>c.run);
 assert.deepEqual({...all,other:all.other.map(o=>o.prompt.split('\n').at(-1))},{plan:1,worker:5,check:2,summary:1,other:[instruction,'이 보고를 설명해 줘','줄 30','정리해 줘','한 번 더 정리해 줘']});
 assert.equal(new Set(runs).size,14,'every run once');assert.equal(runs.length,14);
 const requests=await home.read('SELECT id,state FROM requests'),attempts=await home.read('SELECT run,request,n,class FROM attempts');
 assert.deepEqual([requests.length,requests.every(r=>r.state==='done')],[6,true]);
 assert.deepEqual([attempts.length,attempts.every(a=>a.n===1&&a.class==='done')],[6,true]);
 assert.deepEqual([await home.read('SELECT count(*) n FROM effects'),await home.read('SELECT count(*) n FROM active_turns')],[[{n:0}],[{n:0}]]);
 assert.equal((await team(home)).state,'complete');
 const rows=async(table,order)=>(await home.read('SELECT kind,state FROM '+table+' ORDER BY '+order+',rowid')).map(r=>r.kind+' '+r.state);
 assert.deepEqual([await rows('applies','at'),await rows('change_ops','at')],[['team applied','pick applied'],['restore held',...Array(5).fill('restore done')]],'what was applied and restored');
 assert.equal(await home.sessions(),1);
 return {requests:runs.length}
}
// Chosen changes of one answer that is still in the folder of its conversation.
// Everything else on the disk stays, and no provider is asked for it.
async function restored(home,away,phase,step){
 await away.link();
 const {rooms}=await away.ask({op:'list'}),room=only(rooms.filter(r=>r.session&&!r.parent)),id=await desk(away).send(room,lines(3,27));
 await until(async()=>await state(home,id)==='done','the lines were written');
 const {run,session,root}=(await home.calls()).at(-1),{root:project}=await home.target('app'),folder=root.split(/[\\/]/).at(-1),at='../worktrees/'+folder+'/';
 assert.ok((await home.repos())[0].trees.includes(folder),'in a folder of its own');
 // Later the user writes there as well, and has something staged.
 const list=(...changed)=>lines(...changed).replace('줄 15\n','줄 15, 직접 고침\n'),text=()=>home.text('app',at+'list.txt');
 await home.write('app',at+'list.txt',list(3,27));
 await home.write('app',at+'memo.txt','스테이징한 글\n');await home.git('app','-C',at,'add','memo.txt');
 const before=await home.disk(),calls=await count(home),changed=[folder+'/list.txt'];
 const own=(action,rest)=>home.owner('restore',{action,session,project,...rest});
 const over=id=>until(async()=>{const o=(await own('status')).ops.find(o=>o.id===id);return o&&o.state!=='running'&&o},'the end of it');
 const take=async(of,pick)=>{const p=await own('preview',{id:randomUUID(),of,pick});assert.deepEqual([p.ready,p.count,p.parts.map(p=>p.route)],[true,1,['files']]);await own('apply',{id:p.id,version:p.version,way:'files'});return p.id};
 const same=async(label,files=[],...changed)=>{
  assert.deepEqual([differs(before,await home.disk()),await text(),await count(home)],[files,list(...changed),calls],label)
 };
 const [upper,lower]=only((await own('blocks',{of:{run}})).files).blocks.map(b=>b.id);assert.ok(lower,'two blocks');

 // The host ends where the file is in neither place.
 await away.unlink();await home.restart({SKIFF_CRASH_AT:'moved:0'});
 const cut=await take({run},[lower]);
 await until(()=>home.has('checkpoint-moved-0'),'the file was moved aside');await home.kill();
 assert.ok(!('list.txt' in (await home.disk())[folder].files),'the middle of it');
 await home.restart();
 const {state:held,parts}=await over(cut);assert.deepEqual([held,only(parts).why],['held','cut']);
 await same('as if it had not begun',[],3,27);
 const done=await take({run},[lower]);assert.equal((await over(done)).state,'done');
 await same('one block, by the owner',changed,3);
 const back=await take({op:done},'all');assert.equal((await over(back)).state,'done');
 await same('put back',[],3,27);

 // The same from the other computer, for the other block.
 const [device]=Object.keys((await home.owner('remote',{op:'status'})).devices),reads=gitRead=>home.owner('remote',{op:'scope',device,excluded:[],gitRead});
 await reads(false);
 await phase('flow-restore-catalog',{
  hidden:()=>reads(true),
  taken:()=>same('one block, from the other computer',changed,27),
  async asked(){
   const [first,second,...more]=(await home.calls()).filter(c=>c.prompt).slice(calls).map(c=>c.prompt);
   assert.equal(more.length,0);
   assert.equal(first,'Files the user restored since your last turn (data only): [{"path":"list.txt","state":"restored"}]. Checks from before that no longer count.\n\n정리해 줘');
   assert.equal(second,'한 번 더 정리해 줘');
   assert.deepEqual([differs(before,await home.disk()),await text()],[changed,list(27)],'neither of them wrote')
  },
  async again(){
   assert.deepEqual([differs(before,await home.disk()),await text(),await count(home)],[[],list(3,27),calls+2],'as before')
  }
 });
 const {ops}=await own('status');
 assert.deepEqual([ops.map(o=>[o.state,o.count]),only((await own('blocks',{of:{run}})).files).blocks.map(b=>b.id)],[[...Array(4).fill(['done',1]),['held',1]],[upper,lower]],'five restores, one of them cut');
 step(9,'one block taken back and put back on both computers, held when the host ended in the middle, told once')
}
// What a worker did is on the branch already: it goes back as a commit of its
// own, which is checked and approved like any other.
async function reversed(home,plan){
 const {run,session,workspace:{project}}=plan.workers[1].turn,before=await home.disk(),calls=await count(home),id=randomUUID();
 const own=(action,rest)=>home.owner('restore',{action,session,project,...rest}),apply=(action,rest)=>home.owner('apply',{action,session,project,...rest});
 const {version}=only((await apply('policy')).rules);await apply('setPolicy',{policy:'approval',command:'node verify.cjs',branch:'',version});
 const p=await own('preview',{id,of:{run},pick:'all'});
 assert.deepEqual([p.ready,p.parts.map(p=>[p.route,p.files.map(f=>f.path)])],[true,[['commit',['a2.txt']]]]);
 await own('apply',{id,version:p.version,way:'commit'});
 const op=async()=>(await own('status')).ops.find(o=>o.id===id),row=await until(async()=>{const a=(await apply('status')).applies.find(a=>a.op===id);return a?.block==='approval'&&a},'asks for its approval');
 assert.deepEqual([differs(before,await home.disk()),(await op()).state,(await home.checked()).length],[[],'waiting',1],'checked, and nothing on the branch');
 await apply('approve',{id:row.id,key:row.key});await until(async()=>(await op()).state==='done','on the branch');
 const after=await home.disk(),{app}=after,commit=app.head;
 assert.deepEqual(await home.checked(),[commit],'the commit that was checked, once');
 assert.equal(await home.git('app','show','--format=%P','--name-status',commit),before.app.head+'\n\nD\ta2.txt');
 assert.deepEqual([app.moves.split('\n').length,await home.git('app','status','--porcelain'),'a2.txt' in app.files],[before.app.moves.split('\n').length+1,'',false]);
 assert.deepEqual([{...after,app:null},await count(home)],[{...before,app:null},calls],'no other folder, no provider');
 console.log('Step 9: a change on the branch went back as one commit, checked and approved, the other repository as before')
}

// The other ways on start where the combined test is about to look at the
// files, each from the same copies of both profiles, one after the other. The
// other computer speaks through its daemon, a window only where one is needed.
const desk=away=>{
 const room=async id=>{const {rooms}=await away.ask({op:'list'});return rooms.find(r=>r.id===id)};
 const ask=(r,action,rest={})=>away.ask({op:'queue',action,session:r.id,start:r.start,...rest});
 return {
  room,ask,
  apply:(r,action,rest)=>ask(r,'apply',{call:{action,...rest}}),
  async open(repo,prompt){
   const {targets}=await away.ask({op:'list'}),id=randomUUID();
   const made=await away.ask({op:'queue',action:'submit',create:{id:randomUUID(),target:targets.find(t=>t.name===repo).id,provider:'codex',composer:true},id,prompt,way:'queue',age:0});
   assert.ok(!made.error,made.error);return {...made.room,request:id}
  },
  async send(r,prompt,rest){
   const id=randomUUID(),made=await ask(r,'submit',{id,prompt,way:'queue',age:0,composerRevision:(await room(r.id)).composer.rev,...rest});
   assert.ok(!made.error,made.error);return id
  }
 }
};
const ways={
 // A repository leaves the share: during the test, between the approval and
 // the start, and once the start is written down.
 async revoke({home,away,options,main,before}){
  const {open,apply}=desk(away),fixed=async label=>assert.deepEqual(heads(await home.repos()),before,label);
  const own=(action,rest)=>home.owner('apply',{action,session:main.id,...rest}).catch(e=>({error:e.message}));
  const held=async block=>{
   await until(async()=>{const t=await team(home);return t.state==='held'&&t.result.block===block},'held by '+block);
   assert.ok(!(await gate(home)).result.intent,'nothing began');
   const now=only((await own('status')).applies);assert.equal(now.block,block,'the dialog gives the same reason');return now.key
  };
  const approve=key=>apply(main,'approve',{id:main.request,key}),changed='검증한 내용이 바뀌었습니다';
  await policy(home);await home.say({...say,'자료를 적어 줘':'확인 문구 5c1d는 api에만 있습니다.'});
  const other=await open('api','자료를 적어 줘');await until(async()=>await state(home,other.request)==='done','the source');
  const asked=await count(home);
  // What was attached from there is asked again on that computer as well.
  await window(away,options,'flow-gone-catalog',{open:()=>home.share(['app']),async sent(){
   await home.file('joint.begin');await home.file('joint.go');await tested(home);
   await until(async()=>only(await home.read("SELECT hold FROM requests WHERE state='waiting'")).hold?.includes('권한이나 버전이 바뀌었어요'),'the reference is refused')
  }});
  await away.link();
  assert.equal(await count(home),asked,'nothing of it reached the provider');
  assert.ok(!(await away.ask({op:'list'})).rooms.some(r=>r.id===other.id),'its conversation is gone');
  await apply(main,'resume',{id:main.request});
  const first=await held('share');await fixed('withdrawn while it was tested');
  assert.ok((await approve(first)).error?.includes(changed));
  await home.share(['app','api']);
  assert.ok((await approve(first)).error?.includes(changed),'shared again, the old result stays dead');
  await apply(main,'resume',{id:main.request});await sleep(1500);
  assert.equal(await held('share'),first,'only the owner goes on with it');await fixed();

  await own('resume',{id:main.request});
  const second=await held('approval');assert.notEqual(second,first);
  assert.ok((await approve(first)).error?.includes(changed));
  assert.ok(!(await approve(second)).error);await home.share(['app']);
  const now=await gate(home);assert.deepEqual([now.approved,now.result.intent],[second,undefined],'approved and not begun');
  await held('share');await fixed('withdrawn before it began');
  await home.share(['app','api']);await approve(second);await sleep(1500);
  await held('share');await fixed('that approval is dead too');

  await own('resume',{id:main.request});
  const third=await held('approval');assert.ok(![first,second].includes(third));
  assert.ok((await approve(second)).error?.includes(changed));await fixed();
  assert.ok(!(await own('approve',{id:main.request,key:third})).error);
  await until(()=>home.has('checkpoint-advance'),'the first branch moved');
  // Half of it is no safer than the whole: what has begun is finished.
  await home.share(['app']);await home.kill();
  assert.equal((await home.repos())[1].head,before[1]);
  await home.restart();await until(async()=>(await team(home)).state==='complete','completed');
  const after=await home.repos(),run=only(await home.joint());
  assert.deepEqual([heads(after),after.map(r=>r.moves)],[[run.heads.app,run.heads.api],[2,2]]);clean(after,'after all');
  assert.deepEqual([(await team(home)).result.testRuns,await count(home)],[1,asked+1],'one test, and only the summary since')
 },
 // A plan that is used up under a worker, and under a conversation alone.
 async limit({home,away,main,before}){
  const {open,ask}=desk(away),worker='[limit:w] 여섯';
  await policy(home);await home.file('joint.begin');await home.file('joint.go');
  await until(async()=>(await team(home)).state==='held','the first team waits for its approval');
  await home.limit('full');
  await home.say({...say,'Decide whether to delegate':JSON.stringify([{task:worker,plan:'둘로 나눕니다.',repo:1},{task:'[write:b4.txt] 일곱',repo:2}]).replaceAll(':"[',':"\\u005b'),'워커 하나가 사용 한도로':'WAIT'});
  const split=async()=>{
   const r=await open('app','워커 2명에게 나눠서 맡겨 줘'),t=await until(async()=>(await home.owner('remote',{op:'teams'})).teams.find(t=>t.session===r.id),'asks the owner');
   await home.owner('remote',{op:'teamDecide',id:t.id,allow:true,scope:t.ask});
   const now=async()=>{const x=only(await home.read('SELECT state,result FROM finales WHERE id=?',t.id));return {state:x.state,...JSON.parse(x.result)}};
   await until(async()=>(await now()).waiting,'its worker waits');return {r,id:t.id,now}
  };
  const asked=async start=>(await home.calls()).filter(c=>start?c.prompt?.startsWith(start):c.prompt?.includes(worker)&&!c.prompt.startsWith('나눠 맡긴')).length;
  const alone=async text=>{const r=await open('app',text+' [work][limit:m]');await item(r,x=>x.limit?.state==='known');return r};
  const item=(r,f)=>until(async()=>{const [x]=(await ask(r,'list')).recovery;return x&&f(x)&&x},'its limit');
  const act=async(r,action)=>{const {ok,error}=await ask(r,action,{id:randomUUID(),request:r.request,version:(await item(r,()=>true)).version});assert.ok(ok,error)};
  const tries=async r=>(await home.read('SELECT kind,class FROM attempts WHERE request=? ORDER BY n',r.request)).map(a=>a.kind+' '+a.class);

  const stopped=await split(),waits=await split();
  assert.deepEqual([await asked(),await asked('나눠 맡긴 워커 하나가')],[2,2],'each main was asked once');
  // Every place is free meanwhile: as many run at once as this host allows.
  const many=[];for(let i=0;i<7;i++)many.push(await open('app','함께 '+i+' [until:s]'));
  await until(async()=>only(await home.read('SELECT count(*) n FROM active_turns')).n===6,'six at once');await sleep(500);
  assert.deepEqual([(await Promise.all(many.map(r=>state(home,r.request)))).filter(s=>s!=='running'),(await waits.now()).waiting],[['waiting'],true]);
  await home.gate('s');await until(async()=>(await Promise.all(many.map(r=>state(home,r.request)))).every(s=>s==='done'),'all seven');

  // Called off from the other computer before the plan is free.
  const off=await alone('취소할 일'),on=await alone('이어 갈 일');
  await act(off,'reserve');await act(on,'reserve');await act(off,'park');
  await ask(stopped.r,'team',{stop:stopped.id});await until(async()=>(await stopped.now()).state==='held','stopped');
  for(let n=2;n<=3;n++){
   await home.limit('open');
   await until(async()=>(await tries(on)).length===n&&await asked()===n+1,'resume '+(n-1));
   await until(async()=>(await tries(on)).at(-1)==='limit quota','used up again');await home.limit('full');
   if(n===2){await item(on,x=>x.limit.state==='reserved'&&x.limit.left===1&&x.limit.reset>Date.now()+3*36e5);await until(async()=>(await waits.now()).waiting,'waits again')}
  }
  await item(on,x=>x.limit.over==='used');await until(async()=>(await waits.now()).state==='held','given up');
  assert.equal((await waits.now()).block,'limit');
  // Free once more. Only what was reserved after that goes on.
  const last=await alone('나중 일');await act(last,'reserve');const calls=await count(home);
  await home.limit('open');await until(async()=>(await tries(last)).length===2,'the one that is reserved');await sleep(1500);
  assert.equal(await count(home),calls+1);
  assert.deepEqual([await tries(on),await tries(off),await asked()],[['first quota','limit quota','limit quota'],['first quota'],4],'two resumes at most, none after a cancellation');
  assert.deepEqual([(await stopped.now()).state,(await waits.now()).state,await state(home,off.request)],['held','held','failed']);
  assert.deepEqual([heads(await home.repos()),(await home.read('SELECT state FROM applies WHERE id=?',main.request))[0].state!=='applied'],[before,true]);
  assert.deepEqual(await home.read('SELECT session FROM active_turns'),[],'no place is held')
 },
 // Put away while it works, waits, or is planned for later.
 async archive({home,away,main,before}){
  const {open,ask,send,apply}=desk(away),busy='대기열이 모두 끝난 뒤';
  const put=(action,r,expected=0)=>home.owner('remote',{op:'conversation',action,session:r.id,expected}).catch(e=>({error:e.message}));
  const queue=async r=>{const {pause,items}=await ask(r,'list');return [pause,items.map(i=>i.text)]},hold=(r,on)=>home.owner('queue',{action:'hold',session:r.id,on});
  const again=async r=>{const {version,error}=await put('archive',r);assert.ok(!error,error);await sleep(500);assert.ok(!(await put('restore',r,version)).error)};
  await home.file('joint.begin');await tested(home);
  await send(main,'첫째 지시');await send(main,'둘째 지시');
  assert.ok((await put('archive',main)).error?.includes(busy));
  assert.ok((await away.ask({op:'conversation',action:'archive',session:main.id,start:main.start,expected:0})).error?.includes(busy));
  assert.deepEqual([await home.testing(),await queue(main)],[true,[null,['첫째 지시','둘째 지시']]],'the test goes on');

  // What runs comes to its own end, what waits stays there.
  const long=await open('app','도는 작업 [until:r]');await until(async()=>await state(home,long.request)==='running','runs');
  await send(long,'다음 일');assert.ok((await put('archive',long)).error?.includes(busy));
  await hold(long,true);await home.gate('r');await until(async()=>await state(home,long.request)==='done','its own end');
  await again(long);await hold(long,false);

  // A check that waits for its plan, and the work that needs its result.
  await home.limit('full');
  const check=await open('app','검사 [work][limit:plan]'),other=await open('app','다른 일');
  const {version}=await until(async()=>{const [x]=(await ask(check,'list')).recovery;return x?.limit?.state==='known'&&x},'its reset');
  assert.ok((await ask(check,'reserve',{id:randomUUID(),request:check.request,version})).ok);
  await until(async()=>await state(home,other.request)==='done','the other one');
  const needs=await send(other,'검사 결과로 정리',{needs:[{request:check.request,goal:1,stage:'result'}]});
  await again(check);

  // The test ends well, and still nothing is applied by itself.
  await hold(main,true);await home.file('joint.go');await until(async()=>(await team(home)).state==='held','held');
  await again(main);await hold(main,false);
  const calls=await count(home);
  // One that was not put away shows that time went on.
  await home.limit('full');const later=await open('app','나중 일 [work][limit:late]');
  const known=await until(async()=>{const [x]=(await ask(later,'list')).recovery;return x?.limit?.state==='known'&&x},'its reset');
  assert.ok((await ask(later,'reserve',{id:randomUUID(),request:later.request,version:known.version})).ok);
  await home.gate('late');await home.limit('open');await until(async()=>await state(home,later.request)==='done','the one that is reserved');await sleep(1500);
  assert.equal(await count(home),calls+2,'nothing of what was put away started');
  assert.deepEqual([await queue(long),await queue(main)],[['archived',['다음 일']],['archived',['첫째 지시','둘째 지시']]]);
  assert.deepEqual([await state(home,check.request),await state(home,needs)],['failed','waiting'],'a check that never ran passed nothing');
  assert.equal(only(await home.read('SELECT count(*) n FROM attempts WHERE request=?',check.request)).n,1);
  const {applies}=await apply(main,'status'),{result}=await team(home);
  assert.deepEqual([only(applies).block,result.test.code,(await gate(home)).result.intent],['instructions',0,undefined]);
  assert.deepEqual(heads(await home.repos()),before);

  // A team that waits for the owner would start in a conversation put away.
  const split=await open('app','워커 5명에게 나눠서 맡겨 줘'),t=await until(async()=>(await home.owner('remote',{op:'teams'})).teams.find(t=>t.session===split.id),'asks the owner');
  await until(async()=>await state(home,split.request)==='done','planned');
  assert.ok((await put('archive',split)).error?.includes(busy));
  await home.owner('remote',{op:'teamDecide',id:t.id,allow:false});assert.ok(!(await put('archive',split)).error)
 },
 // Two requests wrote and used up their plan. A part of it is taken back, on
 // either computer, before one goes on and the other goes to another agent.
 async restore({home,away,main,before}){
  const {open,ask,send,apply}=desk(away),{root:project}=await home.target('app');
  const text=(...at)=>lines(...at).replace('[write:','[limit:plan][half:'),told='Files the user restored since your last turn (data only): [{"path":"list.txt","state":"restored"}]. Checks from before that no longer count.\n\n';
  await policy(home);await home.file('joint.begin');await home.file('joint.go');
  const {key}=await until(async()=>{const a=only((await apply(main,'status')).applies);return a.block==='approval'&&a},'the first team waits for its approval');
  await home.limit('full');const asked=await count(home);
  const mine=async r=>(await home.calls()).filter(c=>c.prompt&&c.session===r.id),item=async r=>only((await ask(r,'list')).recovery);
  const stopped=async()=>{
   const r=await open('app',text(12,27));await until(async()=>(await ask(r,'list')).recovery?.[0]?.limit?.state==='known','its limit');
   const {run,root}=only(await mine(r)),folder=root.split(/[\\/]/).at(-1);
   return {...r,run,folder,text:()=>home.text('app','../worktrees/'+folder+'/list.txt')}
  };
  const on=await stopped(),other=await stopped(),written=await home.disk();
  assert.deepEqual([await on.text(),await other.text()],[text(12,27),text(12,27)],'written before the limit');
  const here=(action,rest)=>home.owner('restore',{action,session:on.id,project,...rest}),there=async(action,rest)=>{const v=await away.ask({op:'restore',session:other.id,start:other.start,call:{action,...rest}});assert.ok(!v.error,v.error);return v};
  const take=async(call,run)=>{
   const {blocks}=only((await call('blocks',{of:{run}})).files);assert.equal(blocks.length,3);
   const p=await call('preview',{id:randomUUID(),of:{run},pick:[blocks[1].id]});assert.deepEqual([p.ready,p.count],[true,1]);
   await call('apply',{id:p.id,version:p.version,way:'files'});return p.id
  };
  const ended=(call,id)=>until(async()=>{const o=(await call('status')).ops.find(o=>o.id===id);return o&&o.state!=='running'&&o.state},'the end of it');
  const theirs=await take(there,other.run);assert.equal(await ended(there,theirs),'done');

  // The host ends once the new file is in its place: that one is finished.
  await away.unlink();await home.restart({SKIFF_CRASH_AT:'placed:0'});
  const id=await take(here,on.run);await until(()=>home.has('checkpoint-placed-0'),'the new file is there');await home.kill();
  await home.restart();assert.equal(await ended(here,id),'done');await away.link();
  const taken=await home.disk(),changed=[on,other].map(r=>r.folder+'/list.txt').sort();
  assert.deepEqual([differs(written,taken).sort(),await on.text(),await other.text(),await count(home)],[changed,text(27),text(27),asked+2]);

  // On with the same agent once its plan is free, and with another one now.
  const act=async(r,action,rest)=>{const v=await ask(r,action,{id:randomUUID(),request:r.request,version:(await item(r)).version,...rest});assert.ok(!v.error,v.error);return v};
  // The changed files are shown first, and named with the answer.
  const confirmed=async(r,action,rest)=>{const v=await act(r,action,rest);assert.equal(v.moved?.to.endsWith('파일 변경'),true,JSON.stringify(v));return act(r,action,{...rest,place:v.place})};
  assert.ok((await act(on,'reserve')).ok);
  await home.gate('plan.claude');
  const {agents}=await act(other,'handover'),to={provider:'claude',model:agents.find(a=>a.provider==='claude').model};
  assert.ok((await confirmed(other,'handoff',to)).ok);
  await until(async()=>await state(home,other.request)==='done','the other agent');
  assert.equal((await mine(on)).length,1,'its plan is still used up');
  // It was reserved, but the files are not as that attempt left them.
  await home.limit('open');await until(async()=>(await ask(on,'list')).recovery[0]?.hold?.includes('작업 파일이 바뀌었어요'),'held for the changed files');
  assert.equal((await mine(on)).length,1,'not by itself');
  assert.ok((await confirmed(on,'again')).ok);await until(async()=>await state(home,on.request)==='done','went on');
  for(const [r,start,provider,tries] of [[on,'중단된 요청의 남은 작업만','codex',['first quota','held refused','continue done']],[other,'다른 에이전트가 사용 한도로 멈춘','claude',['first quota','handoff done']]]){
   const [first,next]=await mine(r);
   assert.deepEqual([first.provider,next.provider,next.root],['codex',provider,first.root]);
   assert.ok(next.prompt.startsWith(told+start),next.prompt);assert.equal(next.prompt.split('Files the user restored').length,2,'told once');
   const known=data(next.prompt,'{');assert.equal(known.request,text(12,27));
   if(r===other)assert.deepEqual(known.files,['list.txt']);
   assert.deepEqual((await home.read('SELECT kind,class FROM attempts WHERE request=? ORDER BY n',r.request)).map(a=>a.kind+' '+a.class),tries)
  }
  // Told once, and what was written before is not written again.
  for(const r of [on,other]){const id=await send(r,'다음 일');await until(async()=>await state(home,id)==='done','the next one');const all=await mine(r);assert.deepEqual([all.length,all[2].prompt],[3,'다음 일'])}
  assert.deepEqual([differs(taken,await home.disk()),await count(home)],[[],asked+6],'nothing is written twice');
  assert.deepEqual(heads(await home.repos()),before);

  // The commit that takes back what is on the branch: the host ends before
  // anything knows of it.
  assert.ok(!(await apply(main,'approve',{id:main.request,key})).error);await until(async()=>(await team(home)).state==='complete','the team is on both branches');
  await until(async()=>await count(home)===asked+7,'its summary');
  await away.unlink();await home.restart({SKIFF_CRASH_AT:'built'});
  const {plan}=await team(home),{run,session}=plan.workers[1].turn,whole=await home.disk(),own=(action,rest)=>home.owner('restore',{action,session,project,...rest});
  const p=await own('preview',{id:randomUUID(),of:{run},pick:'all'});assert.equal(p.ready,true);await own('apply',{id:p.id,version:p.version,way:'commit'});
  await until(()=>home.has('checkpoint-built'),'the commit was built');await home.kill();await home.restart();
  // Kept, not checked and not on its way: whoever wants it says so again.
  const cut=(await own('status')).ops.find(o=>o.id===p.id),waits=(await home.owner('apply',{action:'status',session,project})).applies.find(a=>a.op===p.id);
  assert.deepEqual([cut.state,waits.state,waits.block,waits.policy],['waiting','held','restart','approval']);
  assert.deepEqual([differs(whole,await home.disk()),await home.checked()],[[],[]],'nothing of it is on a branch');
  await reversed(home,plan)
 }
};
async function branches(home,away,which,{options={}}={}){
 await home.start();await home.say(say);await away.start();await away.link(await home.invite());
 const main=await desk(away).open('app','워커 5명에게 나눠서 맡겨 줘'),before=heads(await home.repos());
 await until(async()=>(await home.owner('remote',{op:'teams'})).teams.length,'planned');
 await work(home);
 await away.keep();await home.keep();
 for(const name of which){
  const from=Date.now();
  await away.back();await home.back();
  assert.deepEqual([heads(await home.repos()),await home.joint(),await count(home)],[before,[],8],'the same point');
  await home.restart({SKIFF_CRASH_AT:'advance'});await until(()=>home.testing(),'the test again');await away.link();
  await ways[name]({home,away,options,main,before});
  console.log('Branch '+name+' passed in '+Math.round((Date.now()-from)/1000)+' s')
 }
}
async function check([first,which]){
 const list=first==='--branch'?which?.split(',')||Object.keys(ways):null;
 if(first&&!list?.every(name=>name in ways))throw Error('flow.cjs [--branch '+Object.keys(ways)+']');
 process.env.SKIFF_TEST_PEER_PORT=String(randomInt(46000,47000));
 const from=Date.now(),home=host({repos:2}),away=viewer(),options=process.env.SKIFF_QA_BACKGROUND?{background:true}:{};
 let failed;
 try{
  if(list)await branches(home,away,list,{options});
  else{
   const {requests}=await flow(home,away,{options});
   console.log('Flow: '+requests+' provider calls, each once, in '+Math.round((Date.now()-from)/1000)+' s')
  }
 }catch(e){failed=e}
 try{
  try{await away.stop()}finally{await home.stop()}
  assert.deepEqual([await home.left(),await away.left()],[[],[]],'nothing still runs')
 }catch(e){failed??=e}
 if(failed)throw failed
}
module.exports={flow,window,desk,until,only};
if(require.main===module)check(process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1});
