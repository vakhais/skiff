'use strict';
// node tests/native/build.cjs QUEUE, then node tests/native/queue.cjs [shots folder or ''] [older skiffd.exe]
// A real window and daemon in a temporary profile with sample repositories.
const {fixture,sleep}=require('./fixture.cjs');
const {extra:debug,shots}=require('./shots.cjs'),[pictures,older]=process.argv.slice(2);
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
async function check(){
 const run=fixture(),fake=path.join(run.base,'registry.fake');
 const calls=()=>fs.existsSync(path.join(fake,'calls'))?fs.readFileSync(path.join(fake,'calls'),'utf8').trim().split('\n').map(JSON.parse):[];
 const asked=()=>calls().filter(c=>c.prompt).map(c=>c.prompt);
 const until=async(f,label)=>{for(let i=0;i<300;i++){if(f())return;await sleep(50)}throw Error(label+' '+JSON.stringify(asked()))};
 const gate=name=>fs.writeFileSync(path.join(fake,name),'');
 // Shown as running is not yet handed over: a crash before that is an attempt
 // that never got out, and the host rightly repeats it. This is the record it
 // goes by after a restart, of the very run the provider was called for.
 const handed=prompt=>{
  const runs=calls().filter(c=>c.prompt===prompt);
  assert.ok(runs.length<2,'called once: '+prompt);
  if(!runs.length)return false;
  const db=new (require('node:sqlite').DatabaseSync)(path.join(run.base,'host-test.db'),{readOnly:true,timeout:5000});
  try{return db.prepare('SELECT sent FROM attempts WHERE run=? AND ended IS NULL').get(runs[0].run)?.sent===1}finally{db.close()}
 };
 try{
  fs.mkdirSync(fake);
  const dirs=['app','docs'].map(name=>{
   const dir=path.join(run.base,name);fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'README.md'),name+'\n');
   for(const args of [['init','-q'],['add','.'],['commit','-qm','sample']])
    cp.execFileSync('git',['-c','core.hooksPath='+path.join(run.base,'none'),'-c','user.name=Sample','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd:dir,stdio:'pipe',windowsHide:true});
   return dir
  });
  run.register(dirs);
  const extra=process.platform==='darwin'?{}:{SKIFF_TEST_BACKGROUND:'1'};
  const phase=label=>run.phase((pictures?'shots+':'')+label,{extra:{...extra,...(pictures?debug:{})},timeout:90000,progress:e=>{
   if(e.gate)gate(e.gate);
   if(e.capture&&pictures)shots(run.base,pictures,e.capture).catch(e=>console.log('no picture',String(e)))
  }});
  await phase('one');
  assert.ok(run.daemonPid(),'the daemon stays');
  assert.ok(!asked().includes('창 없이 하나'));
  gate('e');await until(()=>asked().includes('창 없이 둘'),'the daemon goes on alone');
  assert.deepEqual(asked().slice(-3),['창 닫기 전 [until:e]','창 없이 하나','창 없이 둘']);
  await phase('two');
  await until(()=>handed('데몬 종료 [until:never]'),'handed over before the crash');
  await run.stopDaemon();
  await phase('three');
  for(const cut of ['cut1','cut2']){
   let app,killed;
   await run.phase(cut,{extra,timeout:60000,onApp:x=>app=x,progress:e=>{if(e.cut){killed=run.stopDaemon();app.kill()}}}).catch(()=>{});
   assert.ok(killed,cut+' was cut off');await killed;await sleep(1500)
  }
  await phase('four');
  if(older){
   const bin=path.join(run.base,'bin','skiffd.exe'),now=path.join(run.base,'now.exe');
   // Windows frees the file a moment after the process has gone.
   const put=async from=>{for(let i=0;;i++)try{return fs.copyFileSync(from,bin)}catch(e){if(i>40)throw e;await sleep(200)}};
   await until(()=>handed('되돌리기 전 [until:never]'),'handed over before going back');
   await run.stopDaemon();fs.copyFileSync(bin,now);
   await put(older);await phase('older');await run.stopDaemon();
   await put(now);await phase('newer')
  }
  await phase('recover');
  // A start that fails is noted here too. It never reaches the provider.
  const all=asked().filter(p=>!p.includes('[down:')),once=new Set(all);
  assert.equal(all.length,once.size,'no message reached the provider twice: '+JSON.stringify(all));
  assert.deepEqual(calls().filter(c=>c.steer).map(c=>c.steer),['이것도 해줘']);
  for(const gone of ['셋','실패 뒤'])assert.ok(!once.has(gone),gone);
  console.log('Queue: '+all.length+' provider calls, each once. First message, order, edit, steer, interrupt, stop, failure, closed window, daemon crash and old queue passed'+(older?', and an older host in between':''))
 }finally{await run.cleanup()}
}
if(require.main===module)check().catch(e=>{console.error(e);process.exitCode=1});
