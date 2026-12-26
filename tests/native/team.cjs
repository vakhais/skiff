'use strict';
// node tests/native/build.cjs CREW, then node tests/native/team.cjs
// The main works in one repository, and its three workers in another one: the
// second goes on from the first, the third depends on nobody. The window plans
// the team (prototype/team-smoke.js) and is closed while the first works. The
// daemon dies between the first and the second. With --recover the daemon
// also dies during integration, the check, and after the merge before the
// result is saved, all without a window. The provider is a script.
const {fixture,sleep}=require('./fixture.cjs'),{wake,left}=require('./queue-roles.cjs');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
async function check(){
 const recover=process.argv.includes('--recover');
 const run=fixture(),fake=path.join(run.base,'registry.fake'),store=path.join(run.base,'worktrees'),here=name=>path.join(run.base,name);
 const calls=()=>fs.existsSync(path.join(fake,'calls'))?fs.readFileSync(path.join(fake,'calls'),'utf8').trim().split('\n').map(JSON.parse).filter(c=>c.prompt):[];
 const of=uid=>calls().filter(c=>c.session===uid),checks=()=>calls().filter(c=>c.prompt.startsWith('통합 결과를 검증'));
 const until=async(f,label)=>{for(let i=0;i<400;i++){if(f())return;await sleep(50)}throw Error(label+' '+JSON.stringify(calls().map(c=>c.prompt.slice(0,60))))};
 const gate=name=>fs.writeFileSync(path.join(fake,name),'');
 const raw=(dir,...args)=>cp.execFileSync('git',args,{cwd:dir,encoding:'utf8',stdio:'pipe',windowsHide:true}),git=(...args)=>raw(...args).trimEnd();
 const sql=(text,...args)=>{const db=new (require('node:sqlite').DatabaseSync)(here('host-test.db'),{readOnly:true,timeout:5000});try{return db.prepare(text).all(...args)}finally{db.close()}};
 const over=uid=>sql(`SELECT 1 FROM events WHERE session=? AND body LIKE '{"done":%'`,uid).length;
 // The planner answers with the numbers of repositories and of steps. The marks
 // are for the workers alone.
 let set;
 const plan=p=>{
  set=p;
  const rows=[1,2,3].map(n=>({task:`[write:${p}${n}.txt][until:${p}${n}] 작업 ${n}`,repo:2,isolated:true,dependsOn:n===2?[1]:[]}));
  fs.writeFileSync(path.join(fake,'say.json'),JSON.stringify({'Decide whether to delegate':JSON.stringify(rows).replace(/\[(until|write)/g,String.raw`\u005b$1`),
   '통합 결과를 검증':'[until:check]\nSKIFF_PASS','워커의 작업 결과입니다':'모두 합쳤습니다.'}))
 };
 try{
  fs.mkdirSync(fake);
  const [app,api]=['app','api'].map(name=>{
   const dir=here(name);fs.mkdirSync(dir);
   for(const file of ['README.md',name+'.txt'])fs.writeFileSync(path.join(dir,file),name+' '+file+'\n');
   for(const args of [['init','-q','-b','main'],['config','user.name','Sample'],['config','user.email','test@example.invalid'],['config','commit.gpgSign','false'],
    ['config','core.autocrlf','false'],['config','core.hooksPath',here('none')],['add','.'],['commit','-qm','sample']])git(dir,...args);
   return dir
  });
  run.register([app,api]);
  const base=[app,api].map(dir=>git(dir,'rev-parse','HEAD'));
  // Beside its own folder: those of the workers and the one of the integration.
  const trees=()=>git(api,'worktree','list','--porcelain').split('\n').filter(l=>l.startsWith('worktree ')).slice(1).map(l=>path.basename(l.slice(9))).sort();
  let crew=[],batch,rooms={},held=null;
  // What a conversation has on the disk now: its folder, or else its branch.
  const real=(who,file)=>{
   const folder=dir=>({live:true,names:fs.readdirSync(dir),text:fs.readFileSync(path.join(dir,file),'utf8'),changed:git(dir,'status','--porcelain').split('\n').filter(Boolean).map(l=>l.slice(3))});
   if(who==='main')return folder(app);
   const room=rooms[who==='two'?'one':who]||={root:of(crew[who==='three'?2:0])[0].root};
   if(fs.existsSync(path.join(room.root,'.git')))return {...folder(room.root),branch:room.branch=git(room.root,'symbolic-ref','--short','HEAD')};
   return {live:false,branch:room.branch,commit:git(api,'rev-parse',room.branch),names:git(api,'ls-tree','--name-only',room.branch).split('\n'),text:raw(api,'show',room.branch+':'+file)}
  };
  const panels=[];
  const look=p=>{
   const r=real(p.panel,p.path),name=[p.panel,p.kind,p.path].join(' '),sorted=list=>[...list].sort();
   panels.push(()=>{
    assert.deepEqual(sorted(p.names),sorted(r.names),'the files of '+name);
    assert.equal(p.text,r.text,'the text of '+name);
    assert.equal(p.cite.text,r.text,'what + refers to of '+name);
    const other=RegExp(p.panel==='main'?'^([bc]\\d|api)':'^(app|'+set+(p.panel==='three'?'[12])':'3)'));
    assert.ok(!p.names.some(n=>other.test(n)),'nothing of others for '+name+' '+p.names);
    if(p.panel==='main')return assert.deepEqual([p.kind,p.label,p.changes],['folder','main',undefined],name);
    assert.equal(p.branch,r.branch,'the branch of '+name);
    assert.ok(r.live||!p.editor,'an editor for something without a folder '+name);
    if(r.live)return assert.deepEqual([p.label,sorted(p.changes||[])],['독립 작업',sorted(r.changed)],'the changes of '+name);
    assert.deepEqual([p.kind,p.label,p.cite.commit],['kept','보존된 결과 · '+r.commit.slice(0,7),r.commit],name)
   })
  };
  const seen=()=>{const n=panels.length;panels.splice(0).forEach(f=>f());return n};
  // `beside` goes on while the window is open. If it fails, the window ends.
  const phase=async(label,{more={},beside=async()=>{},on=()=>{}}={})=>{
   let app;
   const side=Promise.resolve().then(beside).then(()=>null,e=>{app?.kill();return e});
   const window=await run.phase(label,{extra:{...(process.platform==='darwin'?{}:{SKIFF_TEST_BACKGROUND:'1'}),...more},timeout:90000,onApp:x=>app=x,progress:e=>{
    try{
     if(e.gate)gate(e.gate);
     if(e.crew){({crew,batch}=e);rooms={}}
     if(e.diag?.panel)look(e.diag);
     on(e)
    }catch(x){panels.push(()=>{throw x})}
   }}).then(()=>null,e=>e);
   const failed=await side;if(failed||window)throw failed||window;
   return seen()
  };
  // Two runs never share a folder at the same time.
  const alone=()=>{
   const spans=sql('SELECT run,min(seq) a,max(seq) b FROM events GROUP BY run'),all=calls().filter(c=>c.root).map(c=>({...spans.find(s=>s.run===c.run),root:c.root}));
   for(const [i,x] of all.entries())for(const y of all.slice(i+1))assert.ok(x.root!==y.root||x.b<y.a||y.b<x.a,'one writer at a time in '+path.basename(x.root))
  };
  let compared=0;

  plan('b');
  // The daemon of this window stops at the point where it would take the second.
  compared+=await phase('first',{more:{SKIFF_CRASH_AT:'next'}});
  const [one,two,three]=crew,ran=()=>[one,two,three].map(uid=>of(uid).length);
  assert.deepEqual([ran(),over(one),over(three)],[[1,0,1],0,0],'the first and the third work at once, the second waits');
  const both=[one,three,batch].sort();
  assert.deepEqual(trees(),both,'two worktrees for three workers');
  assert.equal(fs.readFileSync(path.join(store,two+'.home'),'utf8').trim(),one);
  gate('b3');await until(()=>over(three),'the third ended');gate('b1');
  await until(()=>fs.existsSync(here('checkpoint-next')),'the first ended');
  assert.deepEqual([ran(),over(one)],[[1,0,1],1]);
  await run.stopDaemon();
  assert.deepEqual([ran(),trees()],[[1,0,1],both],'the daemon died before the second');

  wake(run,recover?{SKIFF_CRASH_AT:'single-integrated'}:{});
  await until(()=>of(two).length&&run.daemonPid(),'the second goes on after the restart');
  const [first,next]=[one,two].map(uid=>of(uid)[0]);
  assert.equal(next.root,first.root);assert.notEqual(next.root,of(three)[0].root);assert.equal(path.basename(next.root),one);
  await until(()=>fs.existsSync(path.join(first.root,'b2.txt')),'the second writes');
  assert.deepEqual([git(first.root,'status','--porcelain').split('\n'),git(first.root,'rev-parse','HEAD')],[['?? b1.txt','?? b2.txt'],base[1]],'what the first left is there and not committed');
  assert.ok(next.prompt.includes('커밋되지 않은 상태')&&next.prompt.includes('선행 작업 결과'));
  assert.equal(git(api,'rev-parse','HEAD'),base[1]);
  const checking=async()=>{
   await until(()=>checks().length,'the check of the result');
   assert.equal(over(two),1);
   assert.deepEqual(trees(),both,'the worktrees stay until it is merged');
   assert.equal(git(api,'rev-parse','HEAD'),base[1]);
  };
  if(recover){
   compared+=await phase('before-recovery');
   const state=()=>sql('SELECT state FROM finales WHERE batch=?',batch)[0]?.state;
   const end=async where=>{
    assert.equal(state(),where);
    await run.stopDaemon();
    assert.deepEqual(ran(),[1,1,1],'never repeat a finished worker')
   };
   gate('b2');
   await until(()=>fs.existsSync(here('checkpoint-single-integrated')),'integrated');
   await end('integrating');wake(run);
   await checking();
   await end('checking');wake(run,{SKIFF_CRASH_AT:'single-landed'});
   await until(()=>checks().length===2,'interrupted check restarts');
   assert.notEqual(checks()[0].run,checks()[1].run);
   gate('check');
   await until(()=>fs.existsSync(here('checkpoint-single-landed')),'merged before recording');
   const landed=git(api,'rev-parse','HEAD');
   assert.notEqual(landed,base[1]);
   await end('merging');wake(run);
   await until(()=>['merged','held'].includes(state()),'recorded without a window');
   assert.equal(state(),'merged');
   assert.equal(git(api,'rev-parse','HEAD'),landed,'no second merge');
   compared+=await phase('after-recovery');
   console.log('Recovered integration, interrupted check and landed merge without a window')
  }else compared+=await phase('second',{beside:async()=>{await checking();gate('check')}});
  assert.deepEqual([ran(),checks().length,sql('SELECT state FROM finales').map(r=>r.state)],[[1,1,1],recover?2:1,['merged']],'everybody once and one integration');
  for(const [uid,files] of [[one,'b1.txt b2.txt'],[three,'b3.txt']])
   assert.deepEqual([git(api,'log','--format=%P','skiff/'+uid,'-1'),git(api,'diff','--name-only',base[1],'skiff/'+uid).split('\n').join(' ')],[base[1],files],'one commit for a worktree');
  assert.equal(git(api,'log','--no-merges','--format=%h').split('\n').length,3);
  const whole=(...more)=>assert.deepEqual([git(api,'ls-files').split('\n'),fs.readdirSync(api).filter(n=>n!=='.git').sort(),git(api,'status','--porcelain')],[['README.md','api.txt',...more],['README.md','api.txt',...more],''],'the branch and the folder have everything');
  whole('b1.txt','b2.txt','b3.txt');
  assert.deepEqual([trees(),fs.readdirSync(store).filter(n=>!n.endsWith('.home'))],[[],[]],'the worktrees are gone');
  assert.deepEqual([git(app,'rev-parse','HEAD'),git(app,'status','--porcelain')],[base[0],'']);
  alone();
  console.log('Isolated: two worktrees, the window closed and the daemon killed between two workers, each ran once, one integration');

  plan('c');const before=git(api,'rev-parse','HEAD');
  compared+=await phase('third',{on:e=>{
   if(e.held)held={states:e.held,head:git(api,'rev-parse','HEAD'),files:fs.readdirSync(api),root:of(crew[1])[0]?.root,status:git(of(crew[0])[0].root,'status','--porcelain').split('\n')}
  }});
  const [lead,later,other]=crew;
  assert.deepEqual([held.head,held.files.some(f=>/^c/.test(f)),held.states],[before,false,[]],'nothing is applied after the first');
  assert.deepEqual([held.root,held.status],[of(lead)[0].root,['?? c1.txt','?? c2.txt']],'the second in the folder of the first');
  assert.notEqual(of(other)[0].root,held.root);
  assert.deepEqual([lead,later,other].map(uid=>[of(uid).length,sql('SELECT state FROM applies WHERE session=?',uid).map(r=>r.state).join()]),[[1,'applied'],[1,''],[1,'applied']],'applied once for both');
  assert.equal(git(api,'log','--no-merges','--format=%h',before+'..HEAD').split('\n').length,2);
  whole('b1.txt','b2.txt','b3.txt','c1.txt','c2.txt','c3.txt');alone();
  // Two plans, two times three workers, one check and two summaries.
  assert.equal(calls().length,recover?12:11);
  console.log('Not isolated: the second worker in the folder of the first, applied once after it. '+compared+' file panels equal the disk')
 }finally{await run.cleanup()}
 assert.deepEqual(await left(run.id),[],'nothing keeps running')
}
check().catch(e=>{console.error(e);process.exitCode=1});
