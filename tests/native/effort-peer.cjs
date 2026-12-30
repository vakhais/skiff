'use strict';
// Invoked by team-repair-peer.cjs {windows|mac} --effort <provider> --live.
// The owner alone may start real agents. The other device drives its own UI.
const assert=require('node:assert/strict');
const {fixture}=require('./fixture.cjs'),{boot,clean}=require('./team-repair.cjs');
const {sample,checkTurn,worktrees,verifyEdit,checkText}=require('./effort-live.cjs');
// Let the peer act during an actual command, not a fixed delay after send.
// This script runs only in the disposable project and never touches a profile.
const fs=require('node:fs'),path=require('node:path');
const command={'check.cjs':[
 "const fs=require('node:fs');",
 "fs.writeFileSync('checking.txt',String(Date.now()),{flag:'wx'});",
 "setTimeout(()=>{fs.appendFileSync('checking.txt',' '+Date.now());console.log('ready')},14000);"
].join('\n')};
// Assert the contents and identity of the two *actual* integration inputs.
// Only the daemon's own executions have SKIFF_REPOS. Both must be detached
// from the two registered checkout directories.
function suite(x,grouped){
 return {'verify.cjs':[
  "const {readFileSync,statSync,appendFileSync}=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');",
  "const repos=JSON.parse(process.env.SKIFF_REPOS);",
  "assert.deepEqual(Object.keys(repos).sort(),['board','rules']);",
  "const read=(repo,file)=>readFileSync(path.join(repos[repo],file),'utf8').replace(/^\\uFEFF/,'').trim().split(/\\r?\\n/);",
  "const rows=read('board','inbox.txt'),allowed=read('rules','allowed.txt');",
  "assert.deepEqual(allowed,"+(grouped?"rows.length===2?['Cedar','Bay','Pine']:":'')+"['Cedar','Bay']);assert.deepEqual(rows,allowed.slice(0,rows.length));",
  "assert.equal(read('board','badge.txt')[0],String(rows.length));",
  "for(const p of Object.values(repos))assert.ok(statSync(path.join(p,'.git')).isFile());",
  "appendFileSync("+JSON.stringify(path.join(x.base,'verified.log'))+",rows.join(' ')+':'+allowed.join(' ')+'\\n');"
 ].join('\n')}
}
function verifyMulti(x,board,db){
 const [team,work]=db.prepare('SELECT proof FROM applies ORDER BY rowid').all().map(r=>JSON.parse(r.proof));
 const git=(...args)=>board.git('-C',path.join(x.base,'rules'),...args);
 const other=git('rev-parse','HEAD'),after=board.git('rev-parse','HEAD');
 assert.equal(team.lanes.length,2);
 assert.equal(team.lanes[1].commit,other);
 assert.deepEqual(team.suite,work.test.suite);
 assert.notEqual(team.test.id,work.test.integration.id);
 assert.equal(team.test.code,0);
 assert.equal(work.test.integration.status,'passed');
 assert.equal(work.test.integration.code,0);
 assert.deepEqual(work.test.integration.checks.map(c=>c.commit),[after,other]);
 assert.equal(git('show','HEAD:allowed.txt').replace(/^\uFEFF/,'').replaceAll('\r',''),'Cedar\nBay');
 assert.equal(git('status','--porcelain'),'');
 assert.equal(git('reflog','show','--format=%H','main').split('\n').filter(s=>s===other).length,1);
 assert.equal(fs.readFileSync(path.join(x.base,'verified.log'),'utf8'),'Cedar:Cedar Bay\nCedar Bay:Cedar Bay\n');
 console.log('RESULT two integration commands passed, corrected main and pinned sibling, no duplicate landing')
}
function verifyGroup(x,board,db,run){
 const rows=db.prepare('SELECT id,kind,state,proof,approved FROM applies ORDER BY rowid').all();
 assert.deepEqual(rows.map(r=>[r.kind,r.state]),[['team','applied'],['team','applied']]);
 const [initial,next]=rows.map(r=>JSON.parse(r.proof));
 const {plan:raw,result,state}=db.prepare('SELECT plan,result,state FROM finales WHERE id=?').get(run);
 const plan=JSON.parse(raw),end=JSON.parse(result);
 assert.equal(rows[1].id,run);
 assert.equal(plan.origin.followup.parent,rows[0].id);
 assert.equal(plan.origin.followup.tag,initial.followups.tag);
 assert.deepEqual(initial.followups.runs,[run]);
 assert.deepEqual(initial.followups.writes,initial.lanes.map(l=>l.project));
 assert.equal(state,'complete');
 assert.equal(plan.workers.length,2);
 assert.equal(end.applied.length,2);
 assert.equal(end.checks.length,2);
 assert.equal(end.test.status,'passed');
 assert.ok(!end.summaryError&&end.summary);
 assert.equal(end.test.id,next.test.id);
 assert.equal(initial.test.code,0);
 assert.equal(next.test.code,0);
 assert.notEqual(next.test.id,initial.test.id);
 assert.equal(next.test.command,initial.test.command);
 // close_team replaces the transient intent with the final landing. The
 // windows check the policy and no manual approval may be on the row.
 assert.ok(rows.every(r=>r.approved==null));
 const git=(...args)=>board.git('-C',path.join(x.base,'rules'),...args);
 for(const [i,repo] of [board.git,git].entries()){
  const before=initial.lanes[i].commit,after=next.lanes[i].commit;
  assert.equal(next.lanes[i].base,before);
  assert.equal(repo('rev-parse','HEAD'),after);
  assert.equal(repo('rev-parse','HEAD^'),before);
  assert.equal(repo('status','--porcelain'),'');
  assert.equal(repo('reflog','show','--format=%H','main').split('\n').filter(s=>s===after).length,1);
  assert.equal(repo('diff','--name-only',before,after),i?'allowed.txt':'badge.txt\ninbox.txt')
 }
 assert.ok(Object.values(checkText(board,'HEAD^','HEAD')).every(f=>f.original&&f.exact));
 assert.equal(git('show','HEAD:allowed.txt').replace(/^\uFEFF/,'').replaceAll('\r',''),'Cedar\nBay\nPine');
 assert.equal(fs.readFileSync(path.join(x.base,'verified.log'),'utf8'),'Cedar:Cedar Bay\nCedar Bay:Cedar Bay Pine\n');
 assert.equal(db.prepare("SELECT count(*) n FROM events WHERE run=? AND json_type(body,'$.done')='object'").get(plan.origin.report).n,1);
 assert.equal(db.prepare("SELECT count(*) n FROM events WHERE run=? AND json_type(body,'$.prompt')='text'").get(run).n,1);
 console.log('RESULT one queued instruction, two fresh commits, independent joint check, both fast-forwarded once')
}
async function checking(x,board,wait){
 for(const end=Date.now()+120000;Date.now()<end;){
  const dir=worktrees(x,board).find(at=>fs.existsSync(path.join(at,'checking.txt')));
  if(dir)return dir;
  await wait(new Promise(resolve=>setTimeout(resolve,600)))
 }
 throw Error('sample command did not start')
}
function verifyQuestion(x,board,checks,during){
 const db=new (require('node:sqlite').DatabaseSync)(path.join(x.base,'host-test.db'),{readOnly:true,timeout:4000});
 try{
  const rows=db.prepare("SELECT device,state,json_extract(body,'$.question') question,json_extract(body,'$.head') head FROM requests ORDER BY seq").all();
  assert.equal(rows.length,3,'goal, question, correction');
  const [goal,ask,edit]=rows;
  assert.notEqual(goal.device,ask.device);
  assert.equal(ask.device,edit.device);
  assert.deepEqual(rows.map(r=>!!r.question),[false,true,false],'only question was read-only');
  assert.ok(rows.every(r=>r.state==='done'),'finished once');
  const prompt=db.prepare("SELECT seq,json_extract(body,'$.side') side FROM events WHERE run=? AND json_type(body,'$.prompt')='text'");
  const [a,b]=checks.map(e=>prompt.get(e.run));
  assert.ok(a.side&&!b.side&&ask.head<a.seq&&a.seq<=edit.head&&edit.head<b.seq,'peer edit waited behind question');
  const calls=db.prepare('SELECT class,by FROM apply_calls').all();
  if(during==='choice'){
   assert.deepEqual(calls.map(e=>[e.class,e.by]),[['next',edit.device]],'peer explicitly ordered only the queued edit')
  }else{
   assert.equal(calls.length,0,'no manual decision to order a follow-up');
   const review=db.prepare("SELECT json_extract(body,'$.done.result.text') reply FROM events WHERE json_extract(body,'$.done.result.text') LIKE '%ORDER_NEXT%'").all();
   assert.equal(review.filter(r=>/ORDER_NEXT\s+SKIFF_PASS\s*$/.test(r.reply)).length,1,'one main review included the ordering')
  }
  if(during==='multi')verifyMulti(x,board,db);
  if(during==='group')return verifyGroup(x,board,db,checks[1].run);
 }finally{db.close()}
 verifyEdit(x,board);
 console.log('RESULT peer question read-only, correction after first merge, second merge verified on both devices')
}
function verifySteer(x,board,dir,provider,initial){
 const live=provider!=='antigravity';
 const read=file=>fs.readFileSync(path.join(dir,file),'utf8').trim();
 const [start,end]=read('checking.txt').split(' ').map(Number);
 assert.equal(read('route.txt'),'Bay','applied correction in original working tree');
 assert.equal(worktrees(x,board).filter(at=>fs.existsSync(path.join(at,'route.txt'))).length,1);
 const db=new (require('node:sqlite').DatabaseSync)(path.join(x.base,'host-test.db'),{readOnly:true,timeout:4000});
 try{
  const events=db.prepare("SELECT seq,run,at,json_extract(body,'$.steer.status') status,json_extract(body,'$.steer.id') id FROM events WHERE json_type(body,'$.steer')='object' ORDER BY seq").all();
  const rows=db.prepare('SELECT id,at,device FROM requests ORDER BY seq').all();
  assert.equal(rows.length,2,'one original and one peer input');
  assert.notEqual(rows[0].device,rows[1].device,'two different devices');
  assert.deepEqual(events.map(e=>e.status),live?['sent','delivered']:[],'delivery lifecycle');
  if(live){
   assert.ok(events.every(e=>e.run===initial&&e.id===rows[1].id),'same instruction and run');
   const done=db.prepare("SELECT seq FROM events WHERE run=? AND json_type(body,'$.done')='object'").get(initial);
   assert.ok(done&&events[1].seq<done.seq,'delivered before the end of the turn')
  }
  const at=live?events[0].at:rows[1].at;
  // Host time columns are integral seconds. The viewer cannot send until
  // the owner sees the start marker. Require even the end of that second
  // to precede completion of the command.
  assert.ok(Math.floor(start/1000)<=at&&(at+1)*1000<=end,'peer request arrived during the active command');
  console.log('RESULT',live?'sent, delivered before done':'queue only, no live delivery','during command, file=Bay')
 }finally{db.close()}
}

function overviewSample(x){
 const lab=require('../../lab/create.cjs').create(path.join(x.base,'sample'));
 const folders=['infra','db','api','front'].map(n=>path.join(lab,'lab.'+n));
 x.register(folders,4);
 const log=path.join(x.base,'registry.effort');
 fs.writeFileSync(log,'',{flag:'wx',mode:0o600});
 return {folders,read:()=>fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))}
}
function verifyOverview(x,board,run){
 const db=new (require('node:sqlite').DatabaseSync)(path.join(x.base,'host-test.db'),{readOnly:true,timeout:4000});
 try{
  const evidence=db.prepare(`SELECT (SELECT count(*) FROM requests) requests,
   (SELECT count(*) FROM finales) teams,
   count(*) FILTER(WHERE json_type(body,'$.prompt')='text') prompts,
   count(*) FILTER(WHERE json_type(body,'$.worker')='object') workers,
   count(*) FILTER(WHERE json_type(body,'$.done')='object') done FROM events`).get();
  const actions=db.prepare("SELECT json_extract(body,'$.progress.action') action FROM events WHERE run=? AND json_type(body,'$.progress.action')='text' ORDER BY seq").all(run);
  console.log('RESULT evidence',JSON.stringify({...evidence,actions:actions.map(a=>a.action)}));
  assert.equal(evidence.requests,1);
  assert.equal(evidence.teams,0);
  assert.equal(evidence.workers,0);
  assert.equal(evidence.prompts,1);
  assert.equal(evidence.done,1);
  for(const folder of board.folders)assert.equal(require('node:child_process').execFileSync('git',['-C',folder,'status','--porcelain'],{windowsHide:true,encoding:'utf8'}),'')
 }finally{db.close()}
}
module.exports=async function paired(role,send,poll,provider){
 assert.ok(process.env.SKIFF_REAL_PROVIDERS==='1'&&process.env.SKIFF_EFFORT_LIVE==='1'&&process.argv.includes('--live'));
 assert.ok(['codex','claude','antigravity'].includes(provider));
 const during=process.argv.includes('--during')?process.argv[process.argv.indexOf('--during')+1]:'';
 assert.ok(['','team','choice','steer','multi','group','overview'].includes(during)||(during==='overview-sonnet'&&provider==='claude'));
 const overview=during.startsWith('overview');
 const multi=['multi','group'].includes(during);
 const isTeam=['team','choice'].includes(during)||multi;
 const owner=role==='host',x=fixture(),extra={SKIFF_TEST_BACKGROUND:'1',SKIFF_INVENTORY_LIVE:'1',SKIFF_REAL_PROVIDERS:owner?'1':'0'};
 let app,client,run,dir,board;
 try{
  if(!owner)x.register([]);
  else board=overview?overviewSample(x):sample(x,during==='steer'?command:multi?suite(x,during==='group'):{},multi);
  ({client}=await boot(x,extra));
  const remote=args=>client.cmd('remote',args);
  const start=async name=>remote({op:'alias',name});
  const ready=Promise.withResolvers(),first=Promise.withResolvers(),final=Promise.withResolvers();
  const checks=[];
  if(!owner){
   const {token}=await poll();
   await remote({op:'join',token,name:'Sample',device:'Viewer'});
  }
  run=x.phase('effort-'+provider+(owner?'-owner':'-viewer')+(during?'-'+during:''),{
   extra,timeout:590000,onApp:p=>app=p,progress:e=>{
    if(e.ready)ready.resolve(e.ready);
    if(overview&&e.stage==='picker')console.log('RESULT selection',JSON.stringify(e));
    if(overview&&e.metrics)console.log('RESULT metrics',JSON.stringify(e.metrics));
    if(e.synced){
     if(owner&&e.stage==='first')first.resolve();
     if(!owner&&e.stage==='resume')send({follow:true})
    }
    if(e.run&&e.diag)checks.push(e);
    if(e.opened)send({opened:e.opened});
    if(e.final)final.resolve(e.final)
   }
  });
  const wait=p=>Promise.race([p,run.then(()=>{throw Error('session closed before comparison')})]);
  if(owner){
   const id=await wait(ready.promise),{token}=await remote({op:'invite'});
   send({token});
   assert.equal((await wait(poll())).opened,id);
   await start('Ready');
   if(during==='steer'){
    dir=await checking(x,board,wait);
    send({checking:true})
   }else if(!during){
    await wait(first.promise);
    send({first:true});
    assert.ok((await wait(poll())).follow);
    await start('Follow')
   }
   const [local,peer]=await Promise.all([wait(final.promise),wait(poll())]);
   assert.equal(local.session,id);
   assert.deepEqual(local,peer.final,'same session, questions and rendered replies');
   const calls=board.read();
   if(overview)verifyOverview(x,board,checks[0].run);
   const stages=overview?['overview']:isTeam?['question','correction']:during==='steer'?
    provider==='antigravity'?['initial','queued']:['initial']:['first','resume','reset'];
   assert.deepEqual(checks.map(e=>e.stage),stages);
   if(!isTeam)assert.equal(calls.length,stages.length,'one provider request per prompt, none for a steer');
   for(const e of checks){
    // The queued ID now identifies the durable team, not a direct chat.
    if(during==='group'&&e.stage==='correction')continue;
    const sent=calls.filter(c=>c.run===e.run);
    assert.equal(sent.length,1,'one call for '+e.stage);
    checkTurn(sent[0],e,provider)
   }
   if(isTeam)verifyQuestion(x,board,checks,during);
   if(during==='steer')verifySteer(x,board,dir,provider,checks[0].run);
   console.log('RESULT',provider,during||'chat','same session and transcript',calls.length,'calls',JSON.stringify(checks.map(e=>[e.model,e.effort])));
   await start('Compared');
  }else{
   if(during==='steer'){
    assert.ok((await wait(poll())).checking);
    await start('Checking')
   }else if(!during){
    assert.ok((await wait(poll())).first);
    await start('First')
   }
   await Promise.race([run,poll().then(()=>{throw Error('unexpected message')})]);
   send({final:await final.promise});
  }
  await run;
 }catch(e){
  if(owner&&overview&&board)try{
   const db=new (require('node:sqlite').DatabaseSync)(path.join(x.base,'host-test.db'),{readOnly:true,timeout:4000});
   try{
    const done=db.prepare("SELECT json_extract(body,'$.done') done FROM events WHERE json_type(body,'$.done')='object'").all();
    const reasons=done.map(row=>JSON.parse(row.done).error).map(error=>/사용 한도/.test(error)?'limit':error?'error':'done');
    console.log('RESULT overview failure',board.read().length,JSON.stringify(reasons))
   }finally{db.close()}
  }catch{}
  // Capture a category, never the lines in a patch, before the disposable
  // worktrees are removed. The ordinary whitespace check stays enabled.
  if(owner&&isTeam&&board)try{
   const db=new (require('node:sqlite').DatabaseSync)(path.join(x.base,'host-test.db'),{readOnly:true,timeout:4000});
   try{
    const a=db.prepare("SELECT state,json_type(proof,'$.order') IS NOT NULL AS receipt,json_extract(result,'$.kind') AS block FROM applies WHERE kind='team'").get();
    const check=db.prepare("SELECT count(*) runs,sum(instr(body,'ORDER_NEXT')>0) AS later,sum(instr(body,'ORDER_ASK')>0) AS ask FROM events WHERE json_type(body,'$.done')='object'").get();
    const states=db.prepare("SELECT kind,state,json_type(proof,'$.followups') IS NOT NULL AS tagged,json_extract(result,'$.kind') AS block,json_extract(proof,'$.lanes[0].status') AS test,CASE WHEN json_extract(proof,'$.lanes[0].status')='unverified' THEN json_extract(proof,'$.lanes[0].reason') END AS review FROM applies").all();
    console.log('RESULT order check',JSON.stringify({a,check,states}));
    if(during==='group'&&states.length===2&&states.every(r=>r.state==='applied')){
     const last=db.prepare('SELECT id,state FROM finales ORDER BY rowid DESC LIMIT 1').get();
     if(last?.state==='complete')try{verifyGroup(x,board,db,last.id)}
     catch(err){console.log('RESULT joint error',err.name,err.stack?.match(/effort-peer\.cjs:\d+/)?.[0])}
    }
    const row=db.prepare("SELECT json_extract(proof,'$.lanes[0].commit') AS id,json_extract(proof,'$.lanes[0].base') AS base FROM applies WHERE kind='work'").get();
    if([row?.id,row?.base].every(v=>/^[0-9a-f]{40,64}$/.test(v))){
     const paths=board.git('diff','--name-only',row.base,row.id);
     console.log('RESULT candidate check',JSON.stringify({files:checkText(board,row.base,row.id),paths:paths==='badge.txt\ninbox.txt'}))
    }
   }finally{db.close()}
   const base=board.git('rev-list','--max-parents=0','HEAD');
   for(const at of worktrees(x,board)){
    try{board.git('-C',at,'diff','--check',base,'HEAD')}catch(err){
     const reason=String(err.stdout||'');
     const stats={exit:err.status,trailing:/trailing whitespace/.test(reason),
      blank:/blank line at EOF/.test(reason),crlf:/\r\n/.test(reason)};
     console.log('RESULT sample diff check',JSON.stringify(stats))
    }
   }
  }catch{console.log('RESULT sample worktree no longer present')}
  throw e
 }finally{
  if(app?.pid&&app.exitCode===null&&app.signalCode===null)await x.stopWindow(app.pid);
  await run?.catch(()=>{});
  await clean(x,client);
  console.log('RESULT no fixture processes')
 }
};
