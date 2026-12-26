'use strict';
// node tests/native/build.cjs GIT, then node tests/native/git.cjs [shots folder or ''] [changes or hooks: only that part]
const {fixture,sleep}=require('./fixture.cjs'),{create}=require('../../lab/create.cjs');
const {extra:debug,shots}=require('./shots.cjs'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
function prepare(root){
 const dir=path.join(root,'lab.front');
 const git=(actor,...args)=>cp.execFileSync('git',['-c','core.hooksPath='+path.join(root,'.no-hooks'),'-c','user.name='+actor,'-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd:dir,encoding:'utf8',stdio:'pipe',windowsHide:true});
 function edit(file,text,actor,message){
  fs.writeFileSync(path.join(dir,file),text+'\n');
  if(actor){git(actor,'add','--',file);git(actor,'commit','-qm',message)}
 }
 edit('src/tasks.ts','export type Task = { ownerId: number, title: string }','김다연','업무에 담당자 정보 추가');
 git('Lab','switch','-qc','feature/my-tasks');
 edit('src/filters.ts','import type { Task } from "./tasks"\n\nexport function filterTasks(tasks: Task[], query: string) {\n  return tasks.filter(task => task.title.includes(query))\n}','김다연','검색 결과에서 다른 목록의 항목 제외');
 const filter='import type { Task } from "./tasks"\n\nexport function filterTasks(\n  tasks: Task[],\n  query: string,\n  mineOnly: boolean,\n  memberId: number\n) {\n  return tasks.filter(task =>\n    task.title.includes(query) &&\n    (!mineOnly || task.ownerId === memberId)\n  )\n}';
 edit('src/filters.ts',filter,'이진우','내 업무만 보기와 검색 조건 함께 적용');
 git('Lab','switch','-q','main');
 edit('src/labels.ts',"export const title = '업무 보드'",'서현','보드 제목을 공통 문구로 분리');
 git('Skiff Lab','merge','--no-ff','-qm','업무 보드에 담당자 필터 통합','feature/my-tasks');
 edit('src/filters.ts',filter.replace('includes(query)','includes(query.trim())'));
 git('Lab','add','--','src/filters.ts');
 edit('src/filters.ts',filter.replace('query: string','query: string = ""').replace('includes(query)','includes(query.trim())'));
 edit('src/filter.test.ts','// 담당자가 지정되지 않은 업무에 대한 테스트');
 edit('credentials.json','NEVER_RENDER')
}
async function check(){
 const run=fixture();
 try{
  // No CLI starts beside a scripted provider, not even for the usage.
  fs.mkdirSync(path.join(run.base,'registry.fake'));
  run.register();
  const root=create(path.join(run.base,'lab'));prepare(root);
  const uid='b6734c60-202b-4e30-b64b-aed070d24a00',db=path.join(root,'lab.db'),tree=path.join(run.base,'worktrees',uid);
  const git=(cwd,...args)=>cp.execFileSync('git',['-c','core.hooksPath='+path.join(root,'.no-hooks'),'-c','user.name=Lab','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd,stdio:'pipe',windowsHide:true});
  git(db,'worktree','add','-qb','skiff/'+uid,tree);
  fs.writeFileSync(path.join(tree,'worker.sql'),'SELECT 42 AS lab_marker;\n');
  // WKWebView suspends the external edit watcher in an invisible window.
  const extra=process.platform==='darwin'?{}:{SKIFF_TEST_BACKGROUND:'1'};
  await run.phase('git',{extra,timeout:110000,progress:e=>{
   if(e.waiting==='external file refresh')fs.writeFileSync(path.join(root,'lab.front','src','outside.ts'),'// external edit\n')
   if(e.ready==='active worker review'){
    git(tree,'add','--','worker.sql');git(tree,'commit','-qm','lab worker review');
    git(db,'worktree','remove',tree)
   }
  }});
  if(fs.existsSync(tree))throw Error('Review created a checkout');
  console.log('Git UI: graph, search, comparison, references, external edits, permissions, diff, reviews, worktrees and docking passed')
 }finally{await run.cleanup()}
}
// One answer that changed a file: one block back, again, and a request to
// commit the other one. The provider is a script, the repository a sample.
async function changes(pictures){
 const run=fixture(),fake=path.join(run.base,'registry.fake'),dir=path.join(run.base,'notes');
 const git=(...args)=>cp.execFileSync('git',['-c','user.name=Sample','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd:dir,encoding:'utf8',stdio:'pipe',windowsHide:true}).trim();
 const lines=(...at)=>'[write:list.txt]\n'+Array.from({length:30},(_,i)=>(at.includes(i+1)?'고친 줄 ':'줄 ')+(i+1)).join('\n');
 try{
  fs.mkdirSync(fake);fs.mkdirSync(dir);
  git('init','-q','-b','main');git('config','core.hooksPath',path.join(run.base,'none'));git('config','core.autocrlf','false');
  fs.writeFileSync(path.join(dir,'list.txt'),lines());git('add','.');git('commit','-qm','sample');
  run.register([dir]);
  const head=git('rev-parse','HEAD'),index=git('ls-files','-s'),seen=[];
  // Where the script was told to work: a folder of the conversation's own.
  const calls=()=>fs.readFileSync(path.join(fake,'calls'),'utf8').trim().split('\n').map(JSON.parse);
  const read=()=>fs.readFileSync(path.join(calls()[0].root,'list.txt'),'utf8');
  const extra={...(process.platform==='darwin'?{}:{SKIFF_TEST_BACKGROUND:'1'}),...(pictures?debug:{})};
  if(pictures)fs.mkdirSync(pictures,{recursive:true});
  await run.phase((pictures?'shots+':'')+'changes',{extra,timeout:pictures?300000:120000,progress:e=>{
   if(e.written)seen.push([e.written,read()]);
   if(e.capture)shots(run.base,pictures,e.capture,[[1366,820],[390,844]],'.liveComposer,.compFoot,.rvBar,.rvFiles header,.restoreRow,.restoreFile,.restoreFoot,.dialogContent,.recoverEdit,.refList,.ask').catch(e=>console.log('no picture',String(e)))
  }});
  assert.deepEqual(seen,[['restored',lines(3)],['again',lines(3,27)]]);
  assert.equal(calls().filter(c=>c.prompt).length,1,'nothing else was sent');
  // The folder of the user is where it was.
  assert.deepEqual([git('rev-parse','HEAD'),git('ls-files','-s'),git('status','--porcelain'),fs.readFileSync(path.join(dir,'list.txt'),'utf8')],[head,index,'',lines()]);
  console.log('Changes: review, one block back and again, and a draft that asks for a commit passed')
 }finally{await run.cleanup()}
}
// A hook of the user makes something else of a commit, and then the work
// changes the hook. The provider waits while this uses the tools of its turn,
// through the adapter a provider would start.
async function hooks(){
 const run=fixture(),fake=path.join(run.base,'registry.fake'),dir=path.join(run.base,'app'),far=path.join(run.base,'far.git'),out=path.join(run.base,'ran'),HOOK='.githooks/pre-commit';
 const git=(...args)=>cp.execFileSync('git',['-c','core.hooksPath='+path.join(run.base,'none'),...args],{cwd:dir,encoding:'utf8',stdio:'pipe',windowsHide:true}).trim();
 const remote=()=>git('--git-dir='+far,'rev-parse','main'),main=()=>git('rev-parse','main'),made=()=>git('cat-file','--batch-all-objects','--batch-check=%(objecttype)').split('\n').filter(t=>t==='commit').length;
 // Every hook leaves its name outside of the repository.
 const script=(name,...more)=>['#!/bin/sh','echo '+name+' >> "'+out.replaceAll('\\','/')+'"',...more,''].join('\n');
 const ran=()=>fs.existsSync(out)?fs.readFileSync(out,'utf8').trim().split('\n'):[];
 const calls=()=>fs.existsSync(path.join(fake,'calls'))?fs.readFileSync(path.join(fake,'calls'),'utf8').trim().split('\n').map(JSON.parse):[];
 const ask=(sql,...args)=>{
  const db=new (require('node:sqlite').DatabaseSync)(path.join(run.base,'host-test.db'),{readOnly:true,timeout:5000});
  try{return Object.values(db.prepare(sql).get(...args))[0]}finally{db.close()}
 };
 const accepted=()=>ask("SELECT count(*) FROM change_ops WHERE json_type(body,'$.accepted')='object'");
 const cards=id=>ask("SELECT count(*) FROM events WHERE run=? AND json_type(body,'$.approval')='object'",id);
 // What the decision about a commit asks the provider for.
 const next=(commit,gate)=>fs.writeFileSync(path.join(fake,'say.json'),JSON.stringify({['확인한 커밋('+commit.slice(0,12)+')']:'[tools] [until:'+gate+']'}));
 const followed=commit=>calls().filter(c=>c.prompt?.includes(commit.slice(0,12))).map(c=>c.prompt);
 const commits={};
 const altered=name=>async call=>{
  const wanted={do:'commit',selection:'s1',message:'목록 다듬기'},v=await call('git_action',wanted);
  assert.deepEqual([v.state,v.why,v.missing],['review','review',['list.txt']],JSON.stringify(v));
  // Again it is the same one, and what was wanted of it waits with it.
  assert.equal((await call('git_action',wanted)).commit,v.commit);
  assert.deepEqual(await call('git_action',{do:'push',commit:v.commit}),{state:'held',why:'review'});
  commits[name]=v.commit;next(v.commit,name+'Next')
 };
 const push=name=>async call=>assert.equal((await call('git_action',{do:'push',commit:commits[name]})).state,'done');
 // One line of the list, and with `hook` another hook, in one commit.
 const work=(n,hook)=>async(call,{root,id})=>{
  const file=path.join(root,'list.txt');
  if(hook)fs.writeFileSync(path.join(root,HOOK),script(hook));
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('line '+n+'\n','work '+n+'\n'));
  const paths=hook?[HOOK,'list.txt']:['list.txt'],all=await call('select_changes',{scope:'work',paths});
  assert.deepEqual(all.files.map(f=>f.path).sort(),paths);
  const v=await call('git_action',{do:'commit',selection:all.selection,message:'목록 '+n});
  assert.equal(v.state,'done',JSON.stringify(v));assert.equal(cards(id),hook?1:0,'questions about '+n)
 };
 const turns={own:altered('own'),ownNext:push('own'),cut:altered('cut'),cutNext:push('cut'),one:work(12,'one'),same:work(14),two:work(16,'two')};
 async function using({command,args,env},use){
  const p=cp.spawn(command,args,{env:{...process.env,...env},windowsHide:true,stdio:['pipe','pipe','ignore']}),waiting=new Map();let n=0;
  require('node:readline').createInterface({input:p.stdout}).on('line',l=>{const m=JSON.parse(l);waiting.get(m.id)?.(m);waiting.delete(m.id)});
  const gone=new Promise((_,no)=>{p.on('error',no);p.on('exit',code=>no(Error('the adapter ended '+code)))});gone.catch(()=>{});
  const send=(method,params)=>Promise.race([gone,new Promise(ok=>{waiting.set(++n,ok);p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:n,method,params})+'\n')})]);
  try{
   await send('initialize',{protocolVersion:'2025-06-18'});
   const names=(await send('tools/list')).result.tools.map(t=>t.name);
   assert.ok(['select_changes','git_action'].every(t=>names.includes(t)),'tools '+names);
   await use(async(name,given)=>{
    const {result}=await send('tools/call',{name,arguments:given}),text=result.content[0].text;
    if(result.isError)throw Error(name+' '+text);
    return JSON.parse(text)
   })
  }finally{p.stdin.end();p.kill()}
 }
 let app,failed,done=false;
 const fail=e=>{failed??=e;app?.kill()};
 const attend=async()=>{
  for(const known=new Set();!done;await sleep(80))for(const c of calls().filter(c=>c.tools&&!known.has(c.run))){
   known.add(c.run);
   const name=c.script.match(/\[until:(\w+)\]/)[1],{root}=calls().find(x=>x.run===c.run&&x.root);
   try{await using(c.tools,call=>turns[name](call,{root,id:c.run}))}catch(e){fail(e)}
   fs.writeFileSync(path.join(fake,name),'')
  }
 };
 const looks={};
 const phase=(label,more={})=>run.phase(label,{extra:process.platform==='darwin'?{}:{SKIFF_TEST_BACKGROUND:'1'},timeout:120000,onApp:x=>app=x,progress:e=>{try{
  if(e.look)(looks[e.look]||(()=>{throw Error('nobody looks at '+e.look)}))();more.progress?.(e)
 }catch(e){fail(e)}}}).catch(e=>{throw failed||e}).then(()=>{if(failed)throw failed});
 let attending;
 try{
  fs.mkdirSync(fake);fs.mkdirSync(path.join(dir,'.githooks'),{recursive:true});
  git('init','-q','-b','main');git('init','-q','--bare','-b','main',far);
  for(const [key,value] of [['core.autocrlf','false'],['user.name','Sample'],['user.email','test@example.invalid'],['commit.gpgSign','false']])git('config',key,value);
  // The provider writes its whole prompt, so the first line is always that.
  const lines=(...at)=>'[write:list.txt]\n'+Array.from({length:30},(_,i)=>(at.includes(i+1)?'Fix line ':'line ')+(i+1)).join('\n');
  fs.writeFileSync(path.join(dir,'list.txt'),lines());
  fs.writeFileSync(path.join(dir,HOOK),script('own','git diff --cached --name-only | while read -r f; do','printf %s "$(sed "s/^fix/Fix/" "$f")" > "$f.new" && cat "$f.new" > "$f" && rm "$f.new" && git add "$f"','done'),{mode:0o755});
  git('add','.');git('update-index','--chmod=+x',HOOK);git('commit','-qm','sample');
  // From here on the hook is the one Git finds.
  git('config','core.hooksPath','.githooks');git('remote','add','origin',far);git('push','-qu','origin','main');
  run.register([dir],5);
  const at=commit=>git('show',commit+':list.txt'),first=main();let count=made();
  Object.assign(looks,{
   review(){assert.deepEqual([ran(),made(),main(),remote()],[['own'],count+1,first,first])},
   pushed(){
    assert.deepEqual([ran(),made(),main(),remote(),at(commits.own)],[['own'],count+1,first,commits.own,lines(27)],'the same commit went on');
    assert.deepEqual(followed(commits.own),['확인한 커밋('+commits.own.slice(0,12)+')을 그대로 푸시해 줘. 커밋은 다시 하지 마.'])
   },
   landed(){assert.deepEqual([ran(),made(),main(),fs.readFileSync(path.join(dir,'list.txt'),'utf8')],[['own'],count+1,commits.own,lines(27)]);count++}
  });
  attending=attend();
  // The decision is kept, and what follows from it is cut.
  let killed;
  await phase('hooks-one',{progress:e=>{
   if(!e.cut)return;
   const pid=run.daemonPid(),before=accepted();
   killed=(async()=>{for(const start=Date.now();accepted()===before;await new Promise(setImmediate))if(Date.now()-start>20000)throw Error('no decision');app.kill();await run.stopDaemon(pid)})();killed.catch(fail)
  }}).catch(e=>{if(!killed||failed)throw e});
  await killed;await sleep(1500);
  console.log('stopped after the decision:',ask('SELECT state FROM change_ops WHERE id=(SELECT op FROM change_parts WHERE json_extract(result,\'$.commit\')=?)',commits.cut));
  Object.assign(looks,{
   again(){
    assert.deepEqual([ran(),made(),remote(),at(commits.cut),followed(commits.cut).length],[['own','own'],count+1,commits.cut,lines(15,27),1],'the same commit after the end');count++
   },
   one(){assert.deepEqual([ran(),made()],[['own','own'],count],'not before the answer')},
   two(){assert.deepEqual([ran(),made()],[['own','own','one','one'],count+2],'not before the answer')},
   end(){assert.deepEqual([ran(),made()],[['own','own','one','one','two'],count+3])}
  });
  await phase('hooks-two');
  assert.deepEqual([git('status','--porcelain'),remote()],['',commits.cut]);
  console.log('Hooks: a commit a hook changed went on as it is, once, also over the end of the daemon. A hook the work changed was asked about once for each content')
 }finally{done=true;await attending;await run.cleanup()}
}
module.exports={prepare};
if(require.main===module)(async([pictures,only])=>{
 if(!only)await check();
 if(only!=='hooks')await changes(pictures);
 if(only!=='changes')await hooks()
})(process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1});
