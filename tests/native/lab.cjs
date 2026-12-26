'use strict';
// Without --live only the project registration & reload are exercised.
// --live runs in a fresh isolated registry. It never opens a user's Skiff Lab.
const {fixture,sleep}=require('./fixture.cjs'),{create}=require('../../lab/create.cjs');
const path=require('node:path'),fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict');
const live=process.argv.includes('--live'),names=['lab.infra','lab.db','lab.api','lab.front'];
if(live)process.env.SKIFF_REAL_PROVIDERS='1';
const exe=process.platform==='win32'?'node.exe':'node';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
async function runLab(){
 const run=fixture(),extra={SKIFF_CRASH_AT:'advance',SKIFF_TEST_BACKGROUND:'1',SKIFF_TEST_FAIL_START:'once'};
 let db;
 try{
  run.register();
  const lab=create(path.join(run.base,'lab')),manifest=path.join(lab,'skiff.project.json');
  const config=read(manifest);
  assert.equal(config.testCommand,'node verify.mjs');
  if(live){
   config.testCommand=JSON.stringify(['node',path.resolve(__dirname,'lab-contract.mjs')]);
   fs.writeFileSync(manifest,JSON.stringify(config))
  }
  const [registration]=await run.phase('import',{extra,timeout:40000});
  assert.deepEqual(registration.repos,names);
  const [verification]=await run.phase('verify',{extra,timeout:40000});
  assert.equal(verification.repos,4);
  if(!live){
   if(process.argv.includes('--services'))services(lab,false);
   return
  }
  // Simulate a previous approval for only the test-owned contract and these
  // four ephemeral IDs. Any change to the command, path or order must fail.
  const targets=registration.ids,projects=read(path.join(run.base,'registry.json')).projects;
  const repos=names.map(name=>path.join(lab,name));
  for(const [i,id] of targets.entries())assert.equal(projects[id]?.path,path.toNamespacedPath(repos[i]));
  const executable=process.env.PATH.split(path.delimiter).filter(d=>path.isAbsolute(d)).map(d=>path.join(d,exe)).find(f=>fs.existsSync(f));
  assert.equal(fs.realpathSync.native(executable),fs.realpathSync.native(process.execPath));
  const approval={targets,repos,command:config.testCommand,executable};
  fs.writeFileSync(path.join(run.base,'integration-'+targets[0]+'.json'),JSON.stringify(approval),{flag:'wx'});
  const [first]=await run.phase('start',{extra,timeout:95000});
  db=new (require('node:sqlite').DatabaseSync)(path.join(run.base,'host-test.db'),{readOnly:true});
  const row=()=>db.prepare('SELECT state,result FROM finales WHERE id=?').get(first.id);
  const snapshot=()=>JSON.parse(row().result);
  const git=(repo,...args)=>cp.execFileSync('git',args,{cwd:path.join(lab,repo),encoding:'utf8',windowsHide:true}).trim();
  const marker=path.join(run.base,'checkpoint-advance');
  let last;
  for(let i=0;i<2100&&!fs.existsSync(marker);i++){
   const r=row(),out=JSON.parse(r.result),stage=[r.state,out.phase,out.started?.length,out.checks?.length].join('/');
   if(last!==stage){console.log('Closed app',stage);last=stage}
   if(r.state!=='multi')throw Error('Held before crash: '+out.reason+' '+(out.test?.stderr||'').slice(-280));
   await sleep(300)
  }
  assert.ok(fs.existsSync(marker),'partial merge never started');
  const pid=Number(fs.readFileSync(marker,'utf8'));
  assert.ok(pid&&pid===run.daemonPid());
  const advanced=names.filter(n=>git(n,'rev-parse','HEAD')!==git(n,'rev-parse','lab-v1'));
  assert.deepEqual(advanced,['lab.infra']);
  await run.stopDaemon();
  console.log('Forced stop after first local fast-forward');
  const turns=()=>db.prepare("SELECT count(*) n FROM commands WHERE kind='turn' AND device='multi'").get().n;
  assert.equal(turns(),9);
  await run.phase('recover',{timeout:320000,extra:{SKIFF_TEST_BACKGROUND:'1'}});
  const out=snapshot();
  assert.equal(row().state,'complete');
  // What had passed before the first repository moved still counts.
  assert.equal(out.testRuns,1);assert.equal(out.test.code,0);assert.equal(out.recoveries,1);
  assert.equal(out.applied.length,4);assert.equal(turns(),10); // 5 workers, 4 checks, 1 final summary
  assert.ok(out.summary&&!out.summaryError,'No provider summary');
  const plan=JSON.parse(db.prepare('SELECT plan FROM finales WHERE id=?').get(first.id).plan);
  const unique=[...plan.workers.map(j=>j.turn.run),...plan.lanes.map(l=>l.check.run),plan.summary.run];
  assert.equal(new Set(unique).size,10);
  const terminal=db.prepare("SELECT count(*) n FROM events WHERE run=? AND json_type(body,'$.done.result') IS NOT NULL");
  for(const runId of unique)assert.equal(terminal.get(runId).n,1,'missing or duplicate result');
  console.log('Recovery: four repositories, one combined test, ten unique completed turns');
  assert.equal(new Set(out.started).size,5);
  const expected=['lab.infra/priority.json','lab.api/priority.mjs','lab.api/priority.test.mjs','lab.front/src/priority.ts','lab.db/002-priority.sql'].sort();
  const changed=[];
  for(const repo of names){
   assert.equal(git(repo,'status','--porcelain'),'');
   assert.equal(git(repo,'worktree','list','--porcelain').split('worktree ').length,2);
   for(const f of git(repo,'diff','--name-only','lab-v1','HEAD').split('\n')){
    const target=path.join(lab,repo,f);
    assert.ok(fs.lstatSync(target).isFile()&&fs.statSync(target).size<4096);
    changed.push(repo+'/'+f)
   }
  }
  assert.deepEqual(changed.sort(),expected);
  services(lab,true);
  console.log('Lab: mixed team, four merges, nine worktrees, one summary, recovery and service checks passed')
 }finally{db?.close();await run.cleanup()}
}
function services(lab,priority){
 const candidates=[process.env.npm_execpath,path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js'),
  path.resolve(path.dirname(process.execPath),'../lib/node_modules/npm/bin/npm-cli.js')];
 const npm=candidates.find(p=>p&&fs.existsSync(p));
 if(!npm)throw Error('Set npm_execpath to npm-cli.js before the Lab service check');
 const env={...process.env,LAB_DB:process.env.LAB_DB||'local',LAB_PORT:'5184',LAB_API_PORT:'4322',LAB_PG_PORT:'55444'};
 const labCmd=action=>cp.execFileSync(process.execPath,[npm,'run','lab:'+action],{windowsHide:true,cwd:lab,timeout:300000,env,stdio:'inherit'});
 try{
  labCmd('setup');labCmd('build');labCmd('start');labCmd('check');
  const sql=priority?'SELECT priority, count(*) FROM tasks GROUP BY priority':'SELECT count(*) FROM tasks';
  const result=cp.execFileSync(process.execPath,['lab.infra/lab.mjs','sql',sql],{cwd:lab,windowsHide:true,timeout:30000,env,encoding:'utf8'});
  assert.match(result,/96/);
  if(priority)assert.match(result,/normal/);
  console.log('SQL counts passed',priority?'with priority default':'');
  if(process.env.CHROME_PATH)cp.execFileSync(process.execPath,[path.resolve(__dirname,'../lab-browser.cjs'),lab],{env,stdio:'inherit',windowsHide:true,timeout:150000})
 }finally{
  if(fs.existsSync(path.join(lab,'.skiff-lab','config.json')))labCmd('stop')
 }
}
runLab().catch(e=>{console.error(e);process.exitCode=1});
