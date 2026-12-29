'use strict';
// Build: node tests/native/build.cjs EFFORT
// Run only by request. Both flags are required. Uses real CLI subscriptions,
// an empty Skiff profile, one temporary Git repo, and no existing project.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {fixture}=require('./fixture.cjs');
function sample(x,extra={},multi=false){
 const dir=path.join(x.base,'board'),log=path.join(x.base,'registry.effort');
 const raw=(...args)=>cp.execFileSync('git',args,{cwd:dir,encoding:'utf8',windowsHide:true,stdio:'pipe'});
 const git=(...args)=>raw(...args).trim();
 const read=()=>fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
 fs.mkdirSync(dir);git('init','-q','-b','main');
 git('config','user.name','Fixture');git('config','user.email','sample@example.invalid');
 git('config','commit.gpgsign','false');git('config','core.hooksPath',path.join(x.base,'none'));
 git('config','core.autocrlf','false');
 for(const file of ['inbox.txt','badge.txt'])fs.writeFileSync(path.join(dir,file),'empty\n');
 for(const [file,contents] of Object.entries(extra))fs.writeFileSync(path.join(dir,file),contents,{flag:'wx'});
 git('add','.');git('commit','-qm','board');
 const roots=[dir];
 if(multi){
  const other=path.join(x.base,'rules');
  fs.mkdirSync(other);
  const run=(...args)=>git('-C',other,...args);
  run('init','-q','-b','main');
  run('config','user.name','Fixture');run('config','user.email','sample@example.invalid');
  run('config','commit.gpgsign','false');run('config','core.hooksPath',path.join(x.base,'none'));
  run('config','core.autocrlf','false');
  fs.writeFileSync(path.join(other,'allowed.txt'),'empty\n');
  run('add','allowed.txt');run('commit','-qm','rules');
  roots.push(other)
 }
 x.register(roots,4);
 fs.writeFileSync(log,'',{flag:'wx',mode:0o600});
 return {dir,git,raw,read}
}
function checkTurn(turn,e,provider){
 assert.equal(turn.provider,provider);
 assert.equal(turn.project,!['question','review'].includes(e.stage),e.stage+' project access');
 assert.equal(turn.resume,e.resume??(e.stage==='resume'),e.stage+' resume');
 assert.equal(turn.model,e.model,e.stage+' selected model');
 assert.equal(turn.effort,e.effort,e.stage+' selected effort');
 assert.equal(turn.wire.model,e.model,e.stage+' transmitted model');
 assert.equal(turn.wire.effort??null,e.effort,e.stage+' transmitted effort');
 if(provider==='codex'&&turn.project){
  assert.equal(turn.wire.settings?.model,e.model);
  assert.equal(turn.wire.settings?.reasoning_effort??null,e.effort)
 }
}
function worktrees(x,{git}){
 return git('worktree','list','--porcelain','-z').split('\0').filter(row=>row.startsWith('worktree ')).map(row=>{
  const at=fs.realpathSync.native(row.slice(9));
  assert.ok(at.startsWith(x.base+path.sep),'sample worktree only');
  return at
 })
}
// git(...).trim() would conceal a new byte-order mark, trailing spaces
// or a second blank line. Compare the blobs without rewriting either.
function checkText(board,before,after){
 const results={};
 for(const [name,start,end] of [['inbox.txt','Cedar','Cedar\nBay'],['badge.txt','1','2']]){
  const old=board.raw('show',before+':'+name),now=board.raw('show',after+':'+name);
  const bom=old.startsWith('\ufeff')?'\ufeff':'',ending=old.match(/\r?\n$/)?.[0]||'';
  const wanted=bom+end.replaceAll('\n',ending||'\n')+ending;
  results[name]={original:old===bom+start+ending,exact:now===wanted,
   bomChanged:old.startsWith('\ufeff')!==now.startsWith('\ufeff'),crlf:now.includes('\r\n')}
 }
 return results
}
function verifyEdit(x,board){
 const {git}=board;
 const db=new (require('node:sqlite').DatabaseSync)(path.join(x.base,'host-test.db'),{readOnly:true,timeout:4000});
 try{
  const rows=db.prepare('SELECT kind,state,proof,result FROM applies ORDER BY rowid').all();
  assert.deepEqual(rows.map(r=>[r.kind,r.state]),[['team','applied'],['work','applied']]);
  const [team,work]=rows.map(r=>JSON.parse(r.proof)),result=JSON.parse(rows[1].result);
  const before=git('rev-parse','HEAD^'),after=git('rev-parse','HEAD');
  assert.equal(team.lanes[0].commit,before);
  const files=checkText(board,before,after);
  assert.ok(Object.values(files).every(f=>f.original&&f.exact),JSON.stringify(files));
  assert.deepEqual(work.runs,team.followups.runs);
  assert.equal(work.runs.length,1);
  assert.equal(work.test.followup,team.followups.tag);
  assert.equal(work.test.commit,after);
  assert.equal(work.lanes[0].status,'reviewed');
  assert.equal(result.intent.policy,'auto');
  assert.equal(result.applied.before,before);
  assert.equal(result.applied.after,after);
  assert.ok(!result.left&&!result.manual);
  const calls=board.read(),sent=id=>calls.filter(c=>c.run===id);
  assert.equal(sent(work.test.review).length,1,'one private review');
  assert.notEqual(work.test.review,work.runs[0]);
  const [check]=sent(work.test.review),[edit]=sent(work.runs[0]);
  checkTurn(check,{stage:'review',model:edit.model,effort:edit.effort,resume:false},edit.provider);
  assert.equal(git('diff','--name-only',before,after),'badge.txt\ninbox.txt');
  assert.equal(git('branch','--show-current'),'main');
  assert.equal(git('status','--porcelain'),'');
  assert.equal(git('reflog','show','--format=%H','main').split('\n').filter(s=>s===after).length,1);
  console.log('RESULT verified original and follow-up commits on clean main, one independent main review')
 }finally{db.close()}
}
async function run(provider,kind='chat'){
 assert.ok(process.env.SKIFF_REAL_PROVIDERS==='1'&&process.env.SKIFF_EFFORT_LIVE==='1','Set SKIFF_REAL_PROVIDERS and SKIFF_EFFORT_LIVE to 1 to spend a live turn');
 assert.ok(['codex','claude','antigravity'].includes(provider),'choose one provider');
 assert.ok(['chat','team','full','alternate'].includes(kind),'unknown scenario');
 const x=fixture();
 let current;
 const events=[];
 try{
  const {read}=current=sample(x);
  await x.phase('effort-'+provider+'-'+kind,{timeout:850000,extra:{SKIFF_TEST_BACKGROUND:'1',SKIFF_INVENTORY_LIVE:'1'},progress:event=>events.push(event)});
  const calls=read();
  for(const e of events.filter(v=>v.diag)){
   const sent=calls.filter(v=>v.run===e.run);
   assert.equal(sent.length,1,e.stage+' must be sent once');
   checkTurn(sent[0],e,provider)
  }
  assert.equal(events.filter(v=>v.diag).length,kind==='full'?4:2,'expected checks');
  if(kind==='team'||kind==='full'){
   verifyEdit(x,current)
  }
  console.log(provider,kind,'live checks passed')
 }finally{
  try{
   if(current)for(const {run,provider,project,resume,wire} of current.read()){
    const stage=events.find(e=>e.diag&&e.run===run)?.stage||'support';
    console.log('WIRE',JSON.stringify({provider,stage,project,resume,model:wire.model,effort:wire.effort}))
   }
  }finally{await x.cleanup()}
 }
}
module.exports={sample,checkTurn,verifyEdit,worktrees,checkText};
if(require.main===module)run(...process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1});
