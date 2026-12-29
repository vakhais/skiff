'use strict';
// The paired queue between two real computers, Windows and macOS. Started on
// Windows. Both need the same sources and `node tests/native/build.cjs QUEUE`.
//   SKIFF_QA_MAC_ROOT=<checkout on the Mac> node tests/native/queue-devices.cjs <windows|mac> [runs] [flow|models]
// The first argument is the computer with the window. The other one runs the
// work. `flow` is the way through two repositories (flow.cjs) instead.
// SKIFF_QA_MAC is the SSH name of the Mac (default skiff-mac, see
// docs/18-macos.md), SKIFF_QA_LOG a folder for the steps of every run,
// SKIFF_QA_BACKGROUND=1 keeps the window of the Mac hidden and its clock on.
const cp=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const readline=require('node:readline'),{randomInt}=require('node:crypto');
const {host,viewer,scenario,modelScenario,sleep}=require('./queue-roles.cjs'),{flow}=require('./flow.cjs');
const roles={host,viewer};

// On the Mac, in the session of the signed-in user: a window needs one. It
// reads commands from a file and answers on its output.
async function agent(role,dir,repos){
 const file=path.join(dir,'in'),say=x=>process.stdout.write('@'+JSON.stringify(x)+'\n');
 let me,at=0,rest='',heard=Date.now(),left=false;
 const run=async({id,op,args})=>{
  try{
   if(op==='ping')return;
   me??=roles[role]({repos:+repos});
   const value=await me[op](...args,...(op==='phase'?[event=>say({id,event})]:[]));
   say({id,value:(op==='stop'?await me.left():value)??null});
   if(op==='stop')left=true
  }catch(e){say({id,error:String(e?.message||e)})}
 };
 say({ready:true});
 while(!left&&Date.now()-heard<45000){
  const size=fs.existsSync(file)?fs.statSync(file).size:0;
  if(size>at){
   const part=Buffer.alloc(size-at),fd=fs.openSync(file);
   fs.readSync(fd,part,0,part.length,at);fs.closeSync(fd);at=size;heard=Date.now();
   const lines=(rest+part.toString('utf8')).split('\n');rest=lines.pop();
   for(const line of lines)run(JSON.parse(line))
  }
  await sleep(20)
 }
 // The other computer is gone. Nothing of this test stays behind.
 if(!left)await me?.stop().catch(()=>{});
 process.exit(0)
}
const later=ms=>new Promise(resolve=>setTimeout(resolve,ms).unref());
const quote=x=>"'"+String(x).replaceAll("'","'\\''")+"'";
async function far(role,port,repos){
 const mac=process.env.SKIFF_QA_MAC||'skiff-mac',root=process.env.SKIFF_QA_MAC_ROOT;
 if(!root)throw Error('SKIFF_QA_MAC_ROOT is the checkout on the Mac');
 const flags=['-o','BatchMode=yes','-o','ConnectTimeout=8','-o','ServerAliveInterval=5',mac];
 const dir=cp.execFileSync('ssh',[...flags,'umask 077; mktemp -d /private/tmp/skiff-queue.XXXXXX'],{encoding:'utf8',windowsHide:true}).trim();
 if(!/^\/private\/tmp\/skiff-queue\.\w+$/.test(dir))throw Error('Unexpected folder');
 const job='SKIFF_TEST_PEER_PORT='+port+' node tests/native/queue-devices.cjs --agent '+role+' '+dir+' '+repos;
 const out=cp.spawn('ssh',[...flags,'cd '+quote(root)+' && : > '+dir+'/in && sh mac-gui.sh '+quote(job)],{windowsHide:true,stdio:['ignore','pipe','inherit']});
 const send=cp.spawn('ssh',[...flags,'cat >> '+dir+'/in'],{windowsHide:true,stdio:['pipe','ignore','inherit']});
 const open=new Map();let next=0,ready;
 const started=new Promise((resolve,reject)=>{ready=resolve;out.on('exit',()=>reject(Error('The Mac side did not start')));setTimeout(()=>reject(Error('The Mac did not answer')),40000).unref()});
 const lost=()=>{for(const w of open.values())w.reject(Error('The connection to the Mac ended'));open.clear()};
 out.on('exit',lost);send.stdin.on('error',lost);
 readline.createInterface({input:out.stdout}).on('line',line=>{
  if(line[0]!=='@')return;
  const m=JSON.parse(line.slice(1));
  if(m.ready)return ready();
  const w=open.get(m.id);
  if(!w)return;
  if('event' in m)return w.event?.(m.event);
  open.delete(m.id);'error' in m?w.reject(Error(m.error)):w.resolve(m.value)
 });
 const write=x=>send.stdin.write(JSON.stringify(x)+'\n');
 const ping=setInterval(()=>write({op:'ping'}),5000);
 const close=async()=>{
  clearInterval(ping);send.stdin.end();
  await Promise.race([new Promise(r=>out.exitCode===null?out.on('exit',r):r()),later(8000)]);
  cp.execFileSync('ssh',[...flags,'rm -f '+dir+'/in && rmdir '+dir],{windowsHide:true})
 };
 try{await started}catch(e){await close();throw e}
 const call=op=>(...args)=>new Promise((resolve,reject)=>{
  const id=++next,event=typeof args.at(-1)==='function'?args.pop():null;
  open.set(id,{resolve,reject,event});write({id,op,args})
 });
 const me=Object.fromEntries(['start','gate','offline','asked','sessions','alive','phase','stopDaemon','code',
  'kill','restart','target','owner','calls','say','file','has','testing','joint','read','repos','git','text','write','disk','checked','link','unlink','ask'].map(op=>[op,call(op)]));
 return {...me,async stop(){
  try{return await Promise.race([call('stop')(),later(30000).then(()=>{throw Error('The Mac did not clean up')})])}
  finally{await close()}
 }}
}
async function check([window,runs='1',which]){
 if(!['windows','mac'].includes(window)||which&&!['flow','models'].includes(which))throw Error('windows or mac, runs, flow or models');
 const repos=which==='flow'?2:1;
 const logs=process.env.SKIFF_QA_LOG||fs.mkdtempSync(path.join(os.tmpdir(),'skiff-queue-devices-'));
 fs.mkdirSync(logs,{recursive:true});
 let passed=0;
 for(let run=1;run<=+runs;run++){
  const begun=Date.now(),lines=[],port=randomInt(46000,47000);
  const log=(...what)=>lines.push(((Date.now()-begun)/1000).toFixed(2).padStart(7)+' '+what.map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' '));
  process.env.SKIFF_TEST_PEER_PORT=String(port);
  let home,away,result;
  try{
   // One after the other: what is there is cleaned up when the next one fails.
   home=window==='mac'?host({repos}):await far('host',port,repos);
   away=window==='mac'?await far('viewer',port,repos):viewer();
   result=await (which==='flow'?flow:which==='models'?modelScenario:scenario)(home,away,{log,options:process.env.SKIFF_QA_BACKGROUND?{background:true}:{}});
  }catch(e){log('FAILED',String(e?.message||e));result={failed:String(e?.message||e).slice(0,300)}}
  finally{
   for(const x of [away,home].filter(Boolean))try{
    // Only the local role is still callable here. A remote stop returns
    // its own process list before closing the SSH transport.
    const left=await x.stop()??await x.left();
    if(!Array.isArray(left)||left.length)throw Error('unexpected processes: '+left)
   }catch(e){log('cleanup',String(e));result={...result,failed:result?.failed||String(e)}}
  }
  if(!result?.failed)passed++
  const file=path.join(logs,window+'-'+String(run).padStart(2,'0')+'.log');fs.writeFileSync(file,lines.join('\n')+'\n');
  // Every run is reported. A failed one is not tried again.
  console.log('RUN '+run+' window on '+window+' '+((Date.now()-begun)/1000).toFixed(1)+' s '+JSON.stringify(result))
 }
 console.log('PASSED '+passed+' of '+runs+'. Steps in '+logs);
 if(passed!==+runs)process.exitCode=1
}
const [first,...rest]=process.argv.slice(2);
if(first==='--agent')agent(...rest);
else check([first,...rest]).catch(e=>{console.error(e);process.exitCode=1});
