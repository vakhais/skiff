'use strict';
// Windows runner. Both computers have a smoke skiffd built at the same revision.
// SKIFF_QA_MAC_ROOT must name the isolated test checkout. Pairing material is
// exchanged once over the SSH pipe, never in arguments or in a test log.
// For --view, build with node tests/native/team-repair.cjs ui on the viewer.
// --together requires that build on both computers and uses scripted agents.
// --first opens one blank chat on both. Add --live for a single real dispatch.
// --effort <provider> --live uses the EFFORT build and two explicit live flags.
// Add --during team (one repo), multi (one writer in two) or group (both
// repositories edited in one request) for a peer question and queued correction, or --during
// steer for an instruction sent while a command is running.
// --during overview uses four Lab repos and compares the same first question
// in both WebViews. --during overview-sonnet explicitly selects Claude Sonnet.
const {run,box,boot,clean}=require('./team-repair.cjs');
const cp=require('node:child_process'),readline=require('node:readline'),assert=require('node:assert/strict');
const {randomInt}=require('node:crypto');
async function observe({token,session},publish){
 const together=process.argv.includes('--together'),view=together||process.argv.includes('--view');
 const x=view?require('./fixture.cjs').fixture():box();let client;
 try{
  x.register([]);({client}=await boot(x));
  const remote=args=>client.cmd('remote',args);
  await remote({op:'join',token,name:'Sample',device:'Viewer'});
  if(view){
   const resume=process.argv.includes('--resume');
   const checks=await x.phase(resume?'repair-rejoined':together?'repair-observer':'repair-peer',{timeout:together||resume?240000:700000,extra:{SKIFF_TEST_BACKGROUND:'1'},
    progress:data=>{if(data.phase)publish(data)}});
   assert.ok(checks.some(c=>c.phase==='working'&&c.done>0&&c.done<(together?2:5)),'an intermediate worker count');
   assert.ok(checks.some(c=>c.phase==='repairing'),'main correction on the peer');
   if(resume)publish({phase:'verified',done:5});
   return
  }
  const [id]=Object.keys((await remote({op:'status'})).peers);
  let since,last;
  const start=Date.now();
  while(Date.now()-start<660000){
   const data=await remote({op:'rpc',id,request:{op:'list',since}});
   if(data.unchanged)continue;
   since=data.revision;
   const main=data.rooms.find(r=>r.id===session);
   assert.ok(main&&!main.finaleId);
   const workers=data.rooms.filter(r=>r.parent===session&&r.crewId===main.crewId);
   assert.equal(workers.length,5);
   const phase=main.crewPhase,done=workers.filter(w=>w.status==='완료').length;
   if(last!==phase+'/'+done){publish({phase,done});last=phase+'/'+done}
   if(['done','interrupted'].includes(phase))return;
  }
  throw Error('peer did not see the end');
 }finally{await clean(x,client)}
}
async function role(program,send){
 const input=readline.createInterface({input:process.stdin});
 try{
  const iter=input[Symbol.asyncIterator]();
  const poll=async()=>{
   const msg=await iter.next();
   if(msg.done)throw Error('peer ended');
   const data=JSON.parse(msg.value);
   if(data.abort)throw Error('paired check aborted');
   return data
  };
  if(process.argv.includes('--effort'))return await require('./effort-peer.cjs')(program,send,poll,process.argv[process.argv.indexOf('--effort')+1]);
  if(process.argv.includes('--first'))return await require('./team-first.cjs')(program,send,poll,process.argv.includes('--live'));
  if(program==='observe')return await observe(await poll(),send);
  const together=process.argv.includes('--together');
  await run(process.argv.includes('--resume')?'resume':together?'ui':'suite',{live:process.argv.includes('--live'),peer:{link:async (token,session)=>{
   send({token,session});const first=await poll();if(together)assert.equal(first.phase,'approval')
  },poll,close:async()=>{}}});
 }finally{input.close()}
}
// A matching transcript doesn't prove that both views showed the same work.
// Ignore timing (different machine clocks), retain every transition, including
// clears. A fast start/stop may be coalesced without losing the task itself.
function compareOverview(host,viewer){
 const transitions=m=>m.actions.map(([,action])=>action);
 const categories=m=>new Set(transitions(m).filter(Boolean).map(a=>a.replace(/ · .*$/,'').replace(/ 중$/,'')));
 const a=categories(host),b=categories(viewer);
 for(const m of [host,viewer]){
  assert.ok(!m.worker&&m.clear&&m.clock&&m.mark&&m.chars>0,'direct turn with provider, timer and settled state');
  assert.ok(m.firstText!=null&&m.done>=m.firstText,'answer timing');
  assert.equal(m.actions[0]?.[1],'프로젝트 구조와 주요 기능 파악 중','visible purpose before first tool');
  assert.ok(m.actions[0][0]<500&&m.actions[0][0]<m.firstText,'no initial blank');
  assert.ok(m.actions.every(([,hint])=>!hint.includes('응답 대기 중')),'no synthetic wait')
 }
 return {
  sameTransitions:JSON.stringify(transitions(host))===JSON.stringify(transitions(viewer)),
  ownerOnly:[...a].filter(x=>!b.has(x)),viewerOnly:[...b].filter(x=>!a.has(x)),
  bothStreamed:host.stream&&viewer.stream
 }
}
async function main(){
 const root=process.env.SKIFF_QA_MAC_ROOT,owner=process.argv[2];
 assert.match(root||'',/^\/[A-Za-z0-9_.\/-]+$/);
 assert.ok(['windows','mac'].includes(owner));
 const port=randomInt(37000,47000),live=process.argv.includes('--live'),view=process.argv.includes('--view');
 const together=process.argv.includes('--together');
 assert.ok(!together||!live,'--together is a scripted UI test');
 const resume=process.argv.includes('--resume');
 assert.ok(!resume||view&&!together&&!live,'--resume needs a scripted owner and --view');
 const first=process.argv.includes('--first');
 if(first)assert.ok(owner==='windows'&&!together&&!resume&&!view,'--first requires a Windows main with two CREW WebViews');
 const flags=[...(live?['--live']:[]),...(together?['--together']:view?['--view']:[]),...(resume?['--resume']:[]),...(first?['--first']:[])];
 const effort=process.argv.includes('--effort');
 if(effort){
  const provider=process.argv[process.argv.indexOf('--effort')+1];
  assert.ok(live&&!first&&!view&&!together&&!resume&&['codex','claude','antigravity'].includes(provider));
  assert.ok(process.env.SKIFF_REAL_PROVIDERS==='1'&&process.env.SKIFF_EFFORT_LIVE==='1','Enable both live flags first');
  flags.push('--effort',provider);
  if(process.argv.includes('--during')){
   const scenario=process.argv[process.argv.indexOf('--during')+1];
   assert.ok(['steer','team','choice','multi','group','overview'].includes(scenario)||(scenario==='overview-sonnet'&&provider==='claude'),'unknown live interaction');
   flags.push('--during',scenario)
  }
 }
 const remote=role=>{
  const command=(effort?'SKIFF_REAL_PROVIDERS=1 SKIFF_EFFORT_LIVE=1 ':'')+'SKIFF_TEST_PEER_PORT='+port+' node tests/native/team-repair-peer.cjs --role '+[role,...flags].join(' ');
  const prefix='cd '+root+' || exit 1; ';
  if(!effort&&(!live||role!=='host'))return prefix+'export PATH=/opt/homebrew/bin:$HOME/.local/bin:$HOME/.cargo/bin:$PATH; '+command;
  // AGY needs the signed-in keychain. The EFFORT test needs a native
  // WebView at both ends. Pass acknowledgements over a private FIFO.
  return prefix+'set -eu; umask 077; dir=$(mktemp -d /private/tmp/skiff-check.XXXXXXXX); mkfifo "$dir/in"; '+
   'exec 3<&0; cat <&3 >"$dir/in" & pump=$!; trap \'kill "$pump" 2>/dev/null || true; rm -f "$dir/in"; rmdir "$dir"\' EXIT; '+
   'sh mac-gui.sh "'+command+' < $dir/in"'
 };
 const start=(role,onMac)=>{
  const opts={stdio:['pipe','pipe','inherit'],windowsHide:true,env:{...process.env,SKIFF_TEST_PEER_PORT:String(port)}};
  const sub=onMac?cp.spawn('ssh',['-T','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','ServerAliveInterval=15',process.env.SKIFF_QA_MAC||'skiff-mac',remote(role)],opts):
   cp.spawn(process.execPath,[__filename,'--role',role,...flags],opts);
  sub.stdin.on('error',()=>{});
  return {sub,wait:new Promise(resolve=>sub.on('exit',resolve))}
 };
 const host=start('host',owner==='mac'),peer=start('observe',owner!=='mac');
 const overview=effort&&flags.some(flag=>flag==='overview'||flag==='overview-sonnet');
 for(const [from,to] of [[host,peer],[peer,host]]){
  const rl=readline.createInterface({input:from.sub.stdout});
  rl.on('line',s=>{
   if(overview&&s.startsWith('RESULT metrics '))from.metrics=JSON.parse(s.slice('RESULT metrics '.length));
   if(s.startsWith('@'))to.sub.stdin.write(s.slice(1)+'\n');
    else if(s.startsWith('RESULT')||s.startsWith('peer ')||s.startsWith('CHECK {"stage":'))console.log((first||effort)&&from===peer?(owner==='mac'?'windows':'mac'):owner,s);
  });
  // SSH may keep its stdin open on a redirected FIFO. End the waiting
  // companion explicitly when one of the two native checks fails.
  if(effort)from.sub.once('close',code=>to.sub.stdin.end(code===0?undefined:'{"abort":true}\n'));
  else rl.on('close',()=>to.sub.stdin.end());
 }
 assert.deepEqual(await Promise.all([host.wait,peer.wait]),[0,0]);
 if(overview){
  const comparison=compareOverview(host.metrics,peer.metrics);
  console.log('RESULT progress comparison',JSON.stringify(comparison));
  assert.ok(comparison.sameTransitions,'progress changed differently on the two devices')
 }
}
(process.argv[2]==='--role'?role(process.argv[3],obj=>console.log('@'+JSON.stringify(obj))):main())
 .catch(e=>{
  if(process.argv.includes('--role')&&process.argv.includes('--effort')){
   const stage=e.message?.match(/^Native (effort-[a-z-]+) /)?.[1];
   const reason=stage?.endsWith('-group')?e.message.match(/signal [^)]+\) "([A-Za-z ,0-9:-]{3,96})/)?.[1]:null;
   console.log('RESULT failed',e.code||e.name,stage||'paired check',reason||e.stack?.match(/effort-peer\.cjs:\d+/)?.[0]||'')
  }
  console.error(e);process.exitCode=1
 })
