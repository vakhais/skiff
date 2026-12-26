'use strict';
// The window of an older release with the daemon of today: the app was put
// back, or its daemon was replaced under an open window. The other way round
// is in queue.cjs. v0.4.2 is the release this was written for.
//   git clone <this repository> <clone> && git -C <clone> checkout v0.4.2
//   node tests/native/old-window.cjs --build <clone>     (CARGO_TARGET_DIR of its own)
//   node tests/native/build.cjs OLD_WINDOW
//   node tests/native/old-window.cjs <older skiff.exe>   (its skiffd.exe beside it)
// Only temporary profiles with sample repositories, the second as a paired
// computer over the Tailscale address of this one. The provider is a script
// of the daemon of today. The older daemon has none, so nothing is ever sent
// while it runs.
const {fixture,sleep}=require('./fixture.cjs');
const {plan,host}=require('./queue-roles.cjs');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {createHash,randomInt}=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..','..');
// The last three have no conversation at first. Two of them are one project.
const names=['keep','talk','wait','team','plan','rest','hand','asks','later','made','undo','both1','both2','auto'],spoken=names.slice(0,-3);
// What this profile has no rows of. Any other empty table fails the check.
const empty={
 'what a paired computer reads of references':['material_use','material_roots','material_reads'],
 'work that has to pass one check together':['apply_joints','apply_joint_parts'],
 'only while another change is applied':['apply_turns'],
 'pushes and publications by an agent':['effects'],
 'folders the daemon looks at again in its own time':['cleanups'],
 'v0.4.2 has these as well':['tool_connections','session_lifecycle','finales','follows']
};

// Only the smoke script of the older release is another one. Its GIT profile
// does nothing on Windows but take that script and leave the accounts alone.
function build(clone){
 fs.copyFileSync(path.join(root,'prototype/old-window-smoke.js'),path.join(clone,'prototype/git-smoke.js'));
 cp.execFileSync(process.execPath,['tests/native/build.cjs','GIT'],{cwd:clone,stdio:'inherit',windowsHide:true});
 const changed=cp.execFileSync('git',['status','--porcelain'],{cwd:clone,encoding:'utf8',windowsHide:true}).trim();
 assert.equal(changed,'M prototype/git-smoke.js','the app code is the released one')
}

// Paths at which two values differ. JSON inside a string counts by its content.
const parsed=v=>{
 if(typeof v==='string'&&/^[[{]/.test(v))try{v=JSON.parse(v)}catch{return v}
 return Array.isArray(v)?v.map(parsed):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,parsed(x)])):v
};
function changes(a,b,at='',out=[]){
 if(a&&b&&typeof a==='object'&&typeof b==='object'&&Array.isArray(a)===Array.isArray(b)){
  for(const k of new Set([...Object.keys(a),...Object.keys(b)]))changes(a[k],b[k],at?at+'/'+k:k,out)
 }else if(a!==b)out.push([at,a,b]);
 return out
}
const told=list=>list.map(([at,a,b])=>at+': '+JSON.stringify(a)?.slice(0,200)+' -> '+JSON.stringify(b)?.slice(0,200)).join('\n');
// Nothing else changed than what is named here.
const only=(list,allowed,label)=>{const wrong=list.filter(([at])=>!allowed.some(x=>x.test(at)));assert.equal(told(wrong),'',label)};

async function check(old){
 process.env.SKIFF_TEST_PEER_PORT=String(randomInt(46000,47000));
 const run=fixture(),home=host(),fake=path.join(run.base,'registry.fake'),bin=n=>path.join(run.base,'bin',n);
 const calls=()=>fs.existsSync(path.join(fake,'calls'))?fs.readFileSync(path.join(fake,'calls'),'utf8').trim().split('\n').map(JSON.parse):[];
 const asked=()=>calls().filter(c=>c.prompt);
 const gate=name=>fs.writeFileSync(path.join(fake,name),''),limit=plan(run.base);
 const table=(db,name)=>db.prepare('SELECT * FROM "'+name+'"').all();
 // Everything the daemon keeps, by the primary key of each row.
 const kept=()=>{
  const db=new DatabaseSync(path.join(run.base,'host-test.db'),{readOnly:true,timeout:5000});
  try{
   return Object.fromEntries(table(db,'sqlite_master').filter(t=>t.type==='table'&&!t.name.startsWith('sqlite_')).map(({name})=>{
    const key=db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk').all(name).map(c=>c.name);
    const list=table(db,name),by=Object.fromEntries(list.map(r=>[key.length?key.map(k=>r[k]).join(' '):JSON.stringify(r),parsed({...r})]));
    assert.equal(Object.keys(by).length,list.length,'each row of '+name+' has a name of its own');
    return [name,by]
   }))
  }finally{db.close()}
 };
 // The files beside it: the projects, where each conversation works with its
 // folder, what was there before a run, and the checks. By the conversation
 // where a record names one, and stored contents by that of their folder.
 const inside=dir=>fs.existsSync(dir)?fs.readdirSync(dir,{withFileTypes:true}).flatMap(f=>f.isDirectory()?inside(path.join(dir,f.name)):[path.join(dir,f.name)]):[];
 const files=()=>{
  const read=['registry.json','environments.json',...['workspaces','worktrees','recovery','checks','snapshots','reviews'].flatMap(dir=>inside(path.join(run.base,dir)).map(f=>path.relative(run.base,f)))].map(f=>{
   const data=fs.readFileSync(path.join(run.base,f));
   return [f.split(path.sep),f.endsWith('.json')?parsed(data.toString()):createHash('sha256').update(data).digest('hex')]
  });
  const owner=Object.fromEntries(read.filter(([,v])=>v.session).map(([at,v])=>[at[1],v.session]));
  return Object.fromEntries(read.map(([[dir,...rest],v])=>[rest.length?[dir,owner[rest[0]]||'',...rest].join('/'):dir,v]))
 };
 // Windows frees the file a moment after the process has gone.
 const put=async(from,to)=>{for(let i=0;;i++)try{return fs.copyFileSync(from,to)}catch(e){if(i>40)throw e;await sleep(200)}};
 const now=path.join(run.base,'now.exe'),daemon=path.join(run.base,'now-daemon.exe');
 const window=which=>put(which==='old'?old:now,bin('skiff.exe'));
 const same=(a,b)=>fs.readFileSync(a).equals(fs.readFileSync(b));
 const phase=async(label,{cut}={})=>{
  const got=[];let app,killed=false,answered=Promise.resolve();
  const done=run.phase(label,{extra:{SKIFF_TEST_BACKGROUND:'1'},timeout:300000,onApp:x=>app=x,progress:e=>{
   if(e.gate)gate(e.gate);
   if(e.home)home.gate(e.home);
   if(e.limit)limit(e.limit);
   if(e.diag)got.push(e.diag);
   if(e.cut){killed=true;app.kill()}
   if(e.swap)answered=swap();
   if(e.asked)answered=reached(e.asked)
  }});
  if(!cut)await done;
  else{await done.catch(e=>{if(!killed)throw e});assert.ok(killed,label+' was cut off');await sleep(1500)}
  await answered;
  return Object.assign({},...got.filter(g=>!g.state),{first:got.find(g=>g.state),last:got.findLast(g=>g.state)})
 };
 const answer=text=>fs.writeFileSync(path.join(run.base,'catalog.test'),text);
 // Shown as running is not yet with the provider.
 const reached=async text=>{
  for(let i=0;i<300&&!asked().some(c=>c.prompt===text);i++)await sleep(50);
  answer('asked')
 };
 // An update puts the new file in place first. The window starts whatever is
 // there as soon as it misses its daemon.
 const swap=async()=>{
  const pid=run.daemonPid();assert.ok(pid,'the older daemon runs');
  fs.renameSync(bin('skiffd.exe'),path.join(run.base,'gone-daemon.exe'));fs.copyFileSync(daemon,bin('skiffd.exe'));
  process.kill(pid,'SIGKILL');
  for(let i=0;i<100;i++){try{process.kill(pid,0)}catch{break}await sleep(50)}
  answer('swapped')
 };
 try{
  fs.mkdirSync(fake);
  const dirs=names.map(name=>{
   const dir=path.join(run.base,name);fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'README.md'),name+'\n');fs.writeFileSync(path.join(dir,'check.js'),'');
   for(const args of [['init','-q'],['add','.'],['commit','-qm','sample']])
    cp.execFileSync('git',['-c','core.hooksPath='+path.join(run.base,'none'),'-c','user.name=Sample','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',...args],{cwd:dir,stdio:'pipe',windowsHide:true});
   return dir
  });
  run.register(dirs);
  // As the version of today registers a project.
  const list=path.join(run.base,'registry.json'),registry=JSON.parse(fs.readFileSync(list,'utf8'));
  // The windows list them by id: always in the same order here.
  const ids=Object.keys(registry.projects).sort(),place=p=>names.indexOf(path.basename(p.path));
  const rows=Object.values(registry.projects).sort((a,b)=>place(a)-place(b));
  registry.projects=Object.fromEntries(ids.map((id,i)=>[id,{...rows[i],apply:'auto'}]));
  fs.writeFileSync(list,JSON.stringify(registry));
  gate('hand.claude');
  fs.writeFileSync(path.join(fake,'say.json'),JSON.stringify({'Decide whether to delegate':JSON.stringify([{task:'화면 정리'},{task:'API 연결'}])}));
  fs.copyFileSync(bin('skiff.exe'),now);fs.copyFileSync(bin('skiffd.exe'),daemon);
  assert.ok(!same(old,now),'two versions');

  // 1. A full profile, the older window over it, and today's window again.
  const filled=await phase('fill'),before=kept(),stored=files();
  await window('old');
  const older=await phase('old'),after=kept();
  assert.ok(same(bin('skiffd.exe'),daemon)&&run.daemonPid(),'it is the daemon of today');
  assert.deepEqual(older.looked,filled.looked,'the older window shows as many messages');
  const uid=Object.fromEntries(spoken.map(n=>[n,filled.last.state.sessions.find(s=>s.localId===Object.entries(registry.projects).find(([,p])=>path.basename(p.path)===n)[0]&&s.parent==null).uid]));
  // Nothing is compared where there is nothing.
  assert.deepEqual(Object.keys(before).filter(t=>!Object.keys(before[t]).length&&!Object.values(empty).flat().includes(t)),[],'the profile has rows of every table');
  const noted=id=>Object.keys(stored).some(f=>f.startsWith('workspaces/'+id+'/')),placed=Object.entries(filled.places).filter(([,p])=>p.kind==='own'||p.location!=='auto');
  assert.ok(placed.length>12&&placed.every(([id])=>noted(id)),'a record of where each conversation works');
  assert.ok(Object.keys(stored).some(f=>f.startsWith('recovery/')),'records of what was changed');
  // The conversation a place in the list stands for.
  const by=({state:s})=>({...s,order:s.sessions.map(x=>x.uid),sessions:Object.fromEntries(s.sessions.map(x=>[x.uid,x])),current:s.sessions[s.current]?.uid,
   projectViews:Object.fromEntries(Object.entries(s.projectViews).map(([k,v])=>[k,{...v,session:s.sessions[v.session]?.uid}]))});
  // Reading it changes nothing but what is open.
  only(changes(by(filled.last),by(older.first)),[/^folds\//],'read by the older window');
  const session=(name,...keys)=>new RegExp('^sessions/'+uid[name]+'/('+keys.join('|')+')(/|$)');
  const spoke=['run','status','storedCount','storedTime'];
  const own=[/^folds\//,session('talk','name','draft',...spoke),session('plan',...spoke),session('asks','messages',...spoke)];
  // It knows the name of a project, and saves the rest as it was.
  const named=/^repoGroups\/1\/(name|registeredAt)$/;
  only(changes(by(filled.last),by(older.last)),[...own,session('wait','queue'),named],'written by the older window');
  const settled={fill:parsed(filled.last.keys),old:parsed(older.last.keys)};
  only(changes(settled.fill,settled.old),[new RegExp('\\.draft\\.'+uid.talk+'$'),new RegExp('\\.queue\\.'+uid.wait+'/'),/^skiff\.view\.read\./],'other keys of the older window');
  // What the daemon keeps: rows are added, and only the approved run went on.
  const {run:approved,command}=Object.values(before.active_turns).find(r=>r.session===uid.asks);
  const {seq}=Object.values(before.requests).find(r=>r.id===approved);
  const {id:ticket}=Object.values(before.approval_flow).find(r=>JSON.stringify(r).includes(approved));
  only(changes(before,after).filter(([,a])=>a!==undefined),[
   /^docs\//,/^meta\/(test-now|doc)/,
   new RegExp('^active_turns/'+approved),new RegExp('^commands/'+command+'/result$'),new RegExp('^(approvals|approval_flow)/'+ticket),new RegExp('^requests/'+seq+'/'),new RegExp('^(attempts|request_plans)/'+approved),new RegExp('^request_queues/'+uid.asks+'/version$'),
   // What it thinks of a folder it may remove one day is found out anew each
   // time, whatever a window does. The folders are compared below.
   /^cleanups\//
  ],'what the daemon keeps');
  // v0.4.2 writes the list without the default. The daemon has noted it. The
  // rest is of the conversations something was said in, and nothing is gone.
  const talked=[uid.talk,uid.plan,uid.asks].join('|'),disk=files();
  assert.deepEqual(Object.keys(stored).filter(f=>!(f in disk)),[],'no file is gone');
  only(changes(stored,disk),[/^registry\.json\/projects\/[^/]+\/apply$/,new RegExp('^workspaces/('+talked+')/'),new RegExp('^recovery/'+uid.asks+'/'),
   ...Object.keys(disk).filter(f=>!(f in stored)&&new RegExp('^(recovery/('+talked+')/|reviews//|worktrees//.*/old\\.txt$)').test(f)).map(f=>({test:at=>at===f}))],'files');
  // The user's own folder is as it was.
  const wrote=path.join(filled.places[uid.talk].path,'old.txt');
  assert.ok(fs.existsSync(wrote)&&!fs.existsSync(path.join(run.base,'talk','old.txt')),'changed in the folder of its conversation');
  const rules=Object.values(after.apply_rules).filter(r=>r.branch==='');
  assert.deepEqual(rules.map(r=>r.project).sort(),Object.keys(registry.projects).sort(),'how each project is applied is still known');
  assert.deepEqual(rules.filter(r=>r.policy!=='auto').map(r=>[r.policy,r.command]).sort(),[['approval','node check.js'],['manual','node check.js']]);

  await window('new');
  const back=await phase('back');
  only(changes(by(older.last),by(back.first)),[/^folds\//,session('wait','queue')],'read by today’s window');
  only(changes(by(filled.last),by(back.first)),[...own,named],'over both windows');
  only(changes(filled.places,back.places),[],'where each conversation works');

  // 2. The daemon goes on while the older window is open.
  await phase('late');
  await window('old');await phase('old-late');await phase('old-again');
  await window('new');const beside=await phase('after');
  assert.ok(fs.existsSync(path.join(run.base,'auto','auto.txt')),'the daemon applied what passed its check');

  // 3. Messages the daemon had taken when today's window vanished.
  await phase('cut',{cut:true});
  await window('old');await phase('old-cut');
  await window('new');const twice=await phase('after-cut-catalog');

  // 4. The daemon is replaced while the older window is open.
  await run.stopDaemon();await window('old');await put(path.join(path.dirname(old),'skiffd.exe'),bin('skiffd.exe'));
  const sent=asked().length;
  await phase('old-swap-catalog');
  assert.equal(asked().length,sent+2,'only the two messages');
  assert.ok(same(bin('skiffd.exe'),daemon)&&run.daemonPid(),'the daemon of today is the one that runs');
  await window('new');await phase('end');

  // 5. Messages for a paired computer that has them, and whose answers got
  // lost. The older window sends whatever is marked as sent once more.
  answer(await home.start());
  const away=await phase('pair-catalog'),key=away.rooms;
  assert.deepEqual(away.lists,{[key.lost]:[['원격 잃은 답',true]],[key.waits]:[['원격 뒤에',true]],['later:'+key.never]:[['원격 못 간 말',true]],['later:'+key.taken]:[['원격 취소한 말',true]]},'what is still open here');
  await window('old');const there=await phase('old-pair');
  assert.deepEqual(Object.keys(there.lists).sort(),['later:'+key.never,'later:'+key.taken].sort(),'it leaves alone what was taken back');
  await window('new');await phase('pair-after');
  assert.deepEqual(home.asked().sort(),['원격 하나','원격 둘 [until:pair]','원격 셋','원격 넷 [until:pair2]','원격 잃은 답','원격 뒤에','원격 이전 창의 말'].sort(),'each once at the other computer');
  assert.deepEqual(home.read("SELECT state,count(*) AS n FROM requests GROUP BY state ORDER BY state"),[{state:'cancelled',n:2},{state:'done',n:6}],'both are cancelled there, so the one that never arrived cannot come late');

  // Each request reached the provider once.
  const all=asked(),seen=all.map(c=>c.session+' '+c.prompt);
  assert.equal(new Set(seen).size,seen.length,'nothing was sent twice: '+JSON.stringify(seen.filter((x,i)=>seen.indexOf(x)!==i)));
  assert.equal(new Set(all.map(c=>c.run)).size,all.length,'a run of its own for each');
  const last=text=>all.filter(c=>c.prompt.split('\n').at(-1).endsWith(text)).length;
  for(const text of ['첫 질문','둘째 질문','쓰던 글','이전 창에서 이어갈 대화','이전 창에서 보냄','기다림 하나','기다림 둘','이전 창의 다음','한도 뒤에 물음','넘긴 뒤','먼저 [until:late]','뒤에 하나 [until:late2]',
   '이전 창에서 또','앞에 도는 일 [until:cut2]','접수 뒤 실행 [until:cut]','접수 뒤 대기','고친 뒤','멈출 일 [until:never]','멈출 일 둘 [until:never]','창에 남은 말','바뀐 데몬에게','데몬에 남는 말',
   '[write:one.txt] 반영할 변경','[write:two.txt] 확인할 변경','먼저 물음','반영 뒤에 할 일','변경 확인','[write:README.md] 되돌릴 글','[write:old.txt] 이전 창의 변경','[write:auto.txt] 이전 창의 새 대화',
   '멈출 앞일 [until:cut3]','앞의 긴 일 [until:cut4]','앞의 다른 일 [until:cut5]','고친 대기','지울 대기','먼저 시작될 말','고친 다음 말'])assert.equal(last(text),1,text);
  for(const text of ['고치기 전','고칠 대기'])assert.equal(last(text),0,'the text of before the edit');
  assert.equal(all.length,50,'all calls: '+JSON.stringify(all.map(c=>c.prompt.slice(0,40))));
  assert.deepEqual(calls().filter(c=>c.decision).map(c=>c.decision),['accept','accept'],'two approvals, each once');
  console.log('Old window: '+all.length+' provider calls, each once. Shown questions of a resumed request '+beside.asked+', of accepted messages '+['talk','later','hand','rest','undo'].map(n=>twice[n]).join(', ')+'. Paired computer: '+home.asked().length+' calls, each once')
 }finally{await home.stop();await run.cleanup()}
}
if(require.main===module){
 const [first,clone]=process.argv.slice(2);
 if(!first||first==='--build'&&!clone)throw Error('old-window.cjs <older skiff.exe> | --build <clone of the release>');
 if(first==='--build')build(path.resolve(clone));
 else check(path.resolve(first)).catch(e=>{console.error(e);process.exitCode=1})
}
