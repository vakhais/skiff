'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const planner=require('../tests/native/role-planner.cjs');
const models={claude:[{id:'haiku'},{id:'opus'}],antigravity:[{id:'neon'}],codex:[{id:'gpt-one'}]};
const roots=[{id:'app',name:'app',level:4},{id:'lib',name:'lib',level:4}];
const defaults={provider:'codex',model:'gpt-one'};
const role={provider:'claude',model:'opus',choice:{profile:1,include:[],exclude:[],stamp:'x'},preview:{name:'review',mcp:['Read'],skills:['format']}};
const data=x=>JSON.parse(JSON.stringify(x));
test('worker targets inherit independent fields and respect explicit intent',async()=>{
 const {resolveWorker:f}=planner({models,roots});
 assert.deepEqual(data(await f({},'',defaults,role)),{provider:'claude',model:'opus'});
 assert.deepEqual(data(await f({},'',defaults,{provider:'claude'})),{provider:'claude',model:'haiku'});
 assert.deepEqual(data(await f({},'',{provider:'claude',model:'haiku'},{model:'opus'})),{provider:'claude',model:'opus'});
 assert.deepEqual(data(await f({provider:'antigravity'},'AGY',defaults,role)),{provider:'antigravity',model:'neon'});
 assert.deepEqual(data(await f({provider:'claude'},'클로드',defaults,role)),{provider:'claude',model:'opus'});
 assert.deepEqual(data(await f({provider:'claude'},'클로드',{provider:'claude',model:'haiku'},{model:'opus'})),{provider:'claude',model:'opus'});
 assert.deepEqual(data(await f({provider:'codex'},'검토',defaults,role)),{provider:'claude',model:'opus'});
 assert.deepEqual(data(await f({provider:'codex'},'Codex로 검토',defaults,role)),defaults);
 assert.deepEqual(data(await f({model:'haiku'},'하이쿠',defaults,role)),{provider:'claude',model:'haiku'});
 assert.equal(await f({},'',defaults,{}),defaults);
 await assert.rejects(f({},'',defaults,{model:'haiku'}),/모델/);
 await assert.rejects(f({provider:'claude'},'검토',defaults,role),/요청에 없는/);
 await assert.rejects(f({model:'opus'},'검토',defaults,role),/요청|모델/)
});
test('data sent for resolution contains only repo and selection tokens',async()=>{
 const calls=[];
 const command=async(k,a)=>{
  assert.equal(k,'projectRoles');calls.push(data(a));
  if(a.op==='guide')return {brief:'Worker roles.',stamp:'v'};
  return {workers:[role,null]}
 };
 const {dispatchMain,turnWorkspace}=planner({models,roots,defaults,command,turn:async req=>{
  assert.match(req.prompt,/Worker roles\./);
  return {text:JSON.stringify([{repo:2,task:'private review',profile:1,include:['m1'],model:'haiku'},
                              {repo:1,task:'write code',profile:null}])}
 }});
 const s={provider:'codex',localId:'app',parent:null,uid:'owner',draft:'워커 둘, 리뷰는 하이쿠',messages:[]};
 await dispatchMain(s,s.draft);
 assert.equal(s.team.error,undefined);
 assert.deepEqual(calls,[{op:'guide',projects:['app','lib']},{op:'resolve',projects:['app','lib'],stamp:'v',
  workers:[{project:'lib',profile:1,include:['m1']},{project:'app',profile:null}]}]);
 const [a,b]=s.children;
 assert.equal(a.provider,'claude');assert.equal(a.agentModel,'haiku');
 assert.equal(a.roleProfile.source,'사용자 지정');assert.equal(b.roleProfile,undefined);
 assert.deepEqual(data(turnWorkspace(a).roleChoice),role.choice);
 assert.equal(turnWorkspace(b).roleChoice,undefined);
 assert.equal(turnWorkspace({...a,parent:null,roleProfile:a.roleProfile,localId:null}),null);
 assert.ok(!JSON.stringify(turnWorkspace(a)).includes('review'))
});
test('preparation follows checkout sharing and accepts only a boolean from the planner',async()=>{
 const command=async(k,a)=>a.op==='guide'?{brief:'needsEnvironment',stamp:'v'}:{workers:[null,null,null]};
 const tasks=[{repo:1,task:'edit',isolated:true},{repo:2,task:'docs',isolated:true,needsEnvironment:'true',prepare:'other'},
  {repo:1,task:'build',dependsOn:[1],isolated:true,needsEnvironment:true}];
 const {dispatchMain,turnWorkspace}=planner({models,roots,mode:4,defaults,command,turn:async()=>({text:JSON.stringify(tasks)})});
 const s={provider:'codex',localId:'app',parent:null,uid:'owner',draft:'분리해서 작업',messages:[]};
 await dispatchMain(s,s.draft);
 assert.equal(s.team.error,undefined);
 assert.ok(s.team.isolated);
 const work=s.children.map(t=>turnWorkspace({...t,worktree:true}));
 assert.deepEqual([...work].map(w=>w.needsEnvironment),[true,undefined,true]);
 assert.ok(work.every(w=>!('prepare' in w)));
 assert.equal(turnWorkspace(s.children[0]).needsEnvironment,undefined)
});
test('durable jobs keep the role of their own worker through sorting and leave integration and summary alone',()=>{
 const {multiPlan}=planner({models,roots,defaults});
 const main={uid:'lead',provider:'codex',roleProfile:role};
 const workers=roots.map((r,i)=>({uid:'worker-'+r.id,provider:defaults.provider,localId:r.id,assignment:'work '+r.name,
  roleProfile:{choice:{...role.choice,profile:i+1}},needsEnvironment:i===1,needs:i?[]:[1]}));
 const groups=roots.map((repo,i)=>({repo,level:4,batch:{id:'batch-'+repo.id},workers:[workers[i]]})).reverse();
 const p=multiPlan(main,{goal:'review'},workers,groups);
 assert.deepEqual(data(p.workers.map(j=>[j.turn.workspace.project,j.turn.workspace.roleChoice.profile])),[['lib',2],['app',1]]);
 assert.equal(p.workers[1].after[0],p.workers[0].turn.run);
 assert.deepEqual([...p.workers].map(j=>j.turn.workspace.needsEnvironment),[true,undefined]);
 assert.ok(p.lanes.every(l=>l.check.workspace.roleChoice===undefined&&l.check.workspace.needsEnvironment===undefined));
 assert.equal(p.summary.workspace,null)
});
test('a changed menu, malformed reply or invalid repo cannot start a partial team',async()=>{
 for(const which of ['stale','missing','wrong-repo']){
  const app=planner({models,roots,defaults,command:async(_,v)=>{
   if(v.op==='guide')return {brief:'Choose.',stamp:'v1'};
   if(which==='stale')throw Error('new menu');
   return {workers:[null]}
  },turn:async()=>({text:JSON.stringify([{task:'a',profile:1,repo:which==='wrong-repo'?3:1}])})});
  const s={provider:'codex',localId:'app',parent:null,uid:'owner',draft:'위임',messages:[]};
  await app.dispatchMain(s,s.draft);
  assert.ok(s.team.error);assert.equal(s.children,undefined)
 }
});
test('unconfigured and file-only projects keep existing behavior',async()=>{
 for(const mode of [0,1,2]){
  const calls=[];
  const app=planner({models,roots:[roots[0]],defaults,mode,command:async(_,v)=>{calls.push(v.op);return {brief:''}},
   turn:async()=>({text:'[{"task":"read"}]'})});
  const s={provider:'codex',localId:'app',parent:null,uid:'owner',draft:'위임',messages:[]};
  await app.dispatchMain(s,s.draft);
  assert.deepEqual(calls,mode<2?[]:['guide']);assert.equal(s.children[0].provider,'codex');
  assert.equal(s.children[0].roleProfile,undefined)
 }
});
test('role editor remains optional, scopes edits to one repo and preserves explicit empty lists',async()=>{
 const edit={editing:true,ids:['app','lib']},calls=[],mounted={};
 const ctx={localRoots:roots,desktop:{enabled:true},ic:()=>'',esc:s=>String(s).replaceAll('<','&lt;'),localHost:()=>({command:async(k,a)=>{
  calls.push([k,data(a)]);
  if(a.op==='list')return {projects:a.projects.map(project=>({project,version:'',shared:false,profiles:[],mcp:[{key:'read',name:'<name>'}],skills:[]}))};
  return {versions:{lib:'r1'}}
 }})};
 const scripts=['project-roles-editor','project-mcp'].map(f=>fs.readFileSync(__dirname+'/'+f+'.js','utf8')).join('\n');
 vm.runInNewContext(scripts+'\nglobalThis.api=projectAssignments;',ctx);
 const element={focus(){},options:[{}]},status={},body={querySelector:()=>element};
 const panel={open:false,dataset:{},querySelector:s=>s.includes('body')?body:status};
 mounted.querySelector=s=>s==='[data-roles]'?panel:null;mounted.contains=()=>true;
 assert.equal(ctx.api.group({...edit,editing:false}),'');
 assert.match(ctx.api.group(edit),/워커 역할/);
 ctx.api.mount(mounted,edit);assert.equal(calls.length,0);
 panel.open=true;await panel.ontoggle();
 const change=(key,value,checked)=>body.onchange({target:{dataset:{roleField:key},value,checked}});
 const act=roleAction=>body.onclick({target:{closest:()=>({dataset:{roleAction}})}});
 const type=(key,value)=>body.oninput({target:{dataset:{roleField:key},value}});
 change('repo','lib');act('add');type('name','검토');type('instruction',' <test> ');
 change('provider','claude');change('model','haiku');change('mcp','pick');change('skills','pick');
 assert.ok(body.innerHTML.includes('&lt;name>'));
 change('mcp0','',true);change('repo','app');assert.ok(!body.innerHTML.includes('검토'));
 change('repo','lib');assert.ok(body.innerHTML.includes('검토'));
 assert.equal(ctx.api.pending(edit),true);await ctx.api.save(edit);
 assert.deepEqual(calls.at(-1),['projectRoles',{op:'save',projects:[{project:'lib',version:'',shared:false,profiles:[
  {name:'검토',task:'',instruction:'<test>',provider:'claude',model:'haiku',mcp:['read'],skills:[]}
 ]}]}]);
 assert.equal(ctx.api.pending(edit),false);
 act('remove');await ctx.api.save(edit);
 assert.deepEqual(calls.at(-1)[1].projects,[{project:'lib',version:'r1',profiles:[],shared:false}])
});
