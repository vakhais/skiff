'use strict';
// node tests/native/build.cjs GIT, then node tests/native/editor.cjs [pictures folder]
// A real window and daemon in a temporary profile. The editor is a script that
// writes down what it was started with and ends at once, as the launcher of a
// real one does. Nothing of this computer is opened.
const {fixture,sleep}=require('./fixture.cjs'),{extra:debug,connect}=require('./shots.cjs'),pictures=process.argv[2];
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
async function check(){
 const run=fixture(),at=name=>path.join(run.base,name),file='작업 목록 #1.md';
 const lines=name=>fs.existsSync(at(name))?fs.readFileSync(at(name),'utf8').trim().split('\n').map(JSON.parse):[];
 const until=async(f,label)=>{for(let i=0;i<100;i++){if(f())return;await sleep(50)}throw Error(label)};
 try{
  const app=at('app');fs.mkdirSync(app);
  const git=(cwd,...args)=>cp.execFileSync('git',['-c','core.hooksPath='+at('none'),'-c','user.name=Sample','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd,encoding:'utf8',stdio:'pipe',windowsHide:true});
  fs.writeFileSync(path.join(app,file),'하나\n둘\n셋\n');
  git(app,'init','-q');git(app,'add','.');git(app,'commit','-qm','sample');
  run.register([app]);
  fs.writeFileSync(at('stub.cjs'),"require('node:fs').appendFileSync(process.argv[2],JSON.stringify(process.argv.slice(3))+'\\n')\n");
  const install=(...list)=>fs.writeFileSync(at('editors.json'),JSON.stringify(list.map(([id,name,out])=>({id,name,exe:process.execPath,args:[at('stub.cjs'),at(out)]}))));
  install(['code','Sample','started']);
  const extra={SKIFF_TEST_EDITORS:at('editors.json'),SKIFF_TEST_REVEAL:at('revealed'),...(process.platform==='darwin'?{}:{SKIFF_TEST_BACKGROUND:'1'})};
  // The answer comes from the scripted provider of the smoke build.
  fs.mkdirSync(at('registry.fake'));
  const phase=label=>run.phase('editor-'+label,{extra,timeout:90000});
  // What the last tidying decided, as the host wrote it down.
  const decided=()=>{
   const db=new (require('node:sqlite').DatabaseSync)(at('host-test.db'),{readOnly:true,timeout:5000});
   try{return db.prepare('SELECT state,why FROM cleanups').all().map(r=>[r.state,r.why])}finally{db.close()}
  };
  await phase('open');
  const [folder,...others]=fs.readdirSync(at('worktrees'));
  assert.deepEqual(others,[]);
  const tree=path.join(at('worktrees'),folder),abs=path.join(tree,file),record=path.join(at('editors'),folder+'.json');
  // Started one after the other, but either may be written first.
  await until(()=>lines('started').length===2,'both starts');
  assert.deepEqual(lines('started').sort((a,b)=>a.length-b.length),[[abs],['--goto',abs+':3:1']]);
  assert.deepEqual(lines('revealed'),[process.platform==='win32'?['/select,"'+abs+'"']:['-R',abs]]);
  // Both ended long ago. The folder counts as open all the same.
  assert.equal(JSON.parse(fs.readFileSync(record,'utf8')).uses.length,2);
  await run.stopDaemon();
  // Nothing but the editor keeps the folder from here on.
  git(tree,'add','made.txt');git(tree,'commit','-qm','made');
  git(app,'merge','-q','--ff-only',git(tree,'rev-parse','HEAD').trim());
  await phase('held');
  assert.ok(fs.existsSync(abs)&&fs.existsSync(record));
  assert.deepEqual(decided(),[['kept','편집기에서 사용 중']]);
  await phase('done');
  assert.ok(!fs.existsSync(tree)&&!fs.existsSync(record));
  assert.deepEqual(decided(),[['removed',null]]);
  assert.equal(lines('started').length,2,'nothing else was started');
  install(['code','First','first'],['cursor','Second','second']);
  let view;
  // As narrow as a phone from the first one on, in a dark and in a light theme.
  const picture=async name=>{
   if(!view){view=await connect(run.base);await view.size(390,800)}
   for(const theme of [5,11]){
    await view.evaluate(`state.theme.id=${theme};paint()`);await sleep(300);
    fs.writeFileSync(path.join(pictures,name+'-'+theme+'.png'),await view.picture())
   }
   await view.evaluate(`window.captured=${JSON.stringify(name)}`)
  };
  await run.phase('editor-use'+(pictures?'+pictures':''),{extra:{...extra,...(pictures?debug:{})},timeout:90000,progress:e=>{if(e.capture)picture(e.capture).catch(e=>console.log('no picture',String(e)))}});
  view?.close();
  const [used,...rest]=fs.readdirSync(at('worktrees')),own=path.join(at('worktrees'),used);
  assert.deepEqual(rest,[]);
  await until(()=>lines('second').length===1&&lines('first').length===3,'all four starts');
  assert.deepEqual(lines('second'),[[own]]);
  assert.deepEqual(lines('first'),[[own],[path.join(own,file)],[path.join(own,file)]]);
  console.log('Editor: exact arguments, reveal, use kept over the end of the editor and a daemon crash, tidying and release, a choice of two, the version of then passed')
 }finally{await run.cleanup()}
}
if(require.main===module)check().catch(e=>{console.error(e);process.exitCode=1});
