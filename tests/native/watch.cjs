'use strict';
// Read-only process sampler for a running Skiff. See docs/20-lab-validation.md.
//   node tests/native/watch.cjs run --pid <Skiff PID> [--minutes 90] [--every 5] [--out <new folder>]
//   node tests/native/watch.cjs run --start <Skiff executable or .app> ...
//   node tests/native/watch.cjs mark <folder> idle|before|running|after|closed|end
//   node tests/native/watch.cjs report <folder>
// It signals no process except its own Windows query helper. Command lines,
// titles, paths and conversation data are never written.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {analyze,parse,groupOf,labels}=require('./report.cjs');
const MiB=1048576,win=process.platform==='win32',mac=process.platform==='darwin';
const phases=['idle','before','running','after','closed'];
const CLIs=['Codex','Claude Code','AGY'];
const HEADER='ms,id,parent,name,privateBytes,workingSet,cpuSeconds';
const round=v=>Math.round(v*100)/100;
const fmt=bytes=>round(bytes/MiB);
const sum=(items,fn)=>items.reduce((a,x)=>a+fn(x),0);
const max=(items,fn)=>items.reduce((a,x)=>Math.max(a,fn(x)),0);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// Decide which processes belong to one Skiff installation. Each list entry is
// {pid,ppid,pgid,born,name,exe,owner,...counters}; exe never leaves this scope.
function tracker({exe,self=0,fold=false}){
 const norm=f=>f&&(fold?f.toLowerCase():f);
 const cut=f=>f&&f.slice(0,Math.max(f.lastIndexOf('/'),f.lastIndexOf('\\'))+1);
 const app=norm(exe),folder=cut(app),seen=new Map();
 let webview='unmeasured';
 function step(list){
  const byPid=new Map(list.map(p=>[p.pid,p]));
  const isApp=p=>p.name==='skiff'&&norm(p.exe)===app;
  const isRoot=p=>isApp(p)||p.name==='skiffd'&&cut(norm(p.exe))===folder;
  // This tool may run in a Skiff terminal. Never count it or its helpers,
  // except the app that --start opened.
  const own=new Set([self]);
  for(let n=-1;n!==own.size;){n=own.size;for(const p of list)if(own.has(p.ppid)&&!isRoot(p))own.add(p.pid)}
  // A recycled PID is not evidence that the old process survived.
  for(const [pid,old] of seen)if(byPid.has(pid)&&byPid.get(pid).born!==old.born)seen.delete(pid);
  const add=p=>seen.set(p.pid,{born:p.born,name:p.name,parent:p.ppid});
  for(const p of list)if(isRoot(p)&&!seen.has(p.pid))add(p);
  for(let n=-1;n!==seen.size;){
   n=seen.size;
   for(const p of list){
    if(own.has(p.pid)||seen.has(p.pid))continue;
    const parent=seen.get(p.ppid),leader=p.pgid!==p.pid&&seen.get(p.pgid);
    // On macOS an orphan keeps the process group of the agent that started it.
    if(parent&&p.born>=parent.born||leader&&leader.name!=='skiff'&&p.born>=leader.born)add(p)
   }
  }
  // WebKit helpers are launchd children. macOS records the responsible app.
  const main=list.find(p=>isApp(p)&&seen.has(p.pid));
  if(main?.owner)for(const p of list){
   if(!p.name.startsWith('com.apple.webkit.')||p.owner!==main.owner||own.has(p.pid))continue;
   if(!seen.has(p.pid))add(p);
   // A Skiff started from a terminal shares its owner with that terminal.
   webview=main.owner===main.pid&&webview!=='shared'?'measured':'shared'
  }
  const rows=list.filter(p=>seen.has(p.pid)).map(p=>({...p,parent:seen.get(p.pid).parent}));
  if(rows.some(p=>p.name==='msedgewebview2'))webview='measured';
  return {rows,running:!!main}
 }
 return {step,get webview(){return webview}}
}
const csvRow=(ms,p)=>[ms,p.pid,p.parent,p.name,p.mem??'',p.working??'',p.cpu??''].map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',');

function summarize(csv,marks,meta){
 const {summary:total,processes}=analyze(csv,'');
 const {times}=parse(csv.trim().split(/\r?\n/));
 const parents=new Map(processes.map(p=>[p.id,p]));
 const stamps=[...new Set([...(meta.stamps||[]),...times.keys()])].sort((a,b)=>a-b);
 const first=stamps[0],lastCpu=new Map();
 let previous=new Map();
 // CPU is a cumulative counter. Work done before attaching is not ours.
 const samples=stamps.map(ms=>{
  const mem=Object.fromEntries(labels.map(k=>[k,0])),cpu={...mem},count={...mem};
  let working=0;
  const live=(times.get(ms)||[]).map(v=>{
   const kind=groupOf(v.p.name,parents.get(v.p.parent)?.name);
   // exec keeps the PID and its CPU counter but changes the name.
   const same=previous.get(v.p.id);
   const before=lastCpu.get(v.p)??(ms===first?v.cpu:same<=v.cpu?same:0);
   lastCpu.set(v.p,v.cpu);
   mem[kind]+=v.bytes;cpu[kind]+=Math.max(0,v.cpu-before);count[kind]++;working+=v.working;
   return {p:v.p,kind,bytes:v.bytes,used:Math.max(0,v.cpu-before)}
  });
  previous=new Map(live.map(v=>[v.p.id,lastCpu.get(v.p)]));
  return {ms,mem,cpu,count,working,live,bytes:sum(live,v=>v.bytes),app:live.some(v=>v.kind==='Skiff')}
 });
 const end=samples.at(-1).ms;
 const steps=marks.filter(m=>phases.includes(m.phase)).sort((a,b)=>a.ms-b.ms);
 const segments=steps.map((m,i)=>({phase:m.phase,from:m.ms,to:steps[i+1]?.ms??end+1}));
 const inside=(s,g)=>s.ms>=g.from&&s.ms<g.to;
 const used=(list,k)=>round(sum(list,s=>k?s.cpu[k]:sum(labels,x=>s.cpu[x])));
 // Same rule as the settled value of older runs: the mean of the last 3 s.
 const tail=(list,pick)=>{const t=list.at(-1).ms,near=list.filter(s=>s.ms>=t-3000);return sum(near,pick)/near.length};
 const stat=(list,pick,k)=>({start:fmt(pick(list[0])),peak:fmt(max(list,pick)),end:fmt(tail(list,pick)),cpuSeconds:used(list,k)});
 const phaseList=phases.map(phase=>{
  const own=segments.filter(g=>g.phase===phase),list=samples.filter(s=>own.some(g=>inside(s,g)));
  if(!list.length)return {phase,measured:false};
  return {phase,measured:true,seconds:round(sum(own,g=>Math.min(g.to,end)-g.from)/1000),samples:list.length,...stat(list,s=>s.bytes),
   groups:Object.fromEntries(labels.map(k=>[k,{...stat(list,s=>s.mem[k],k),processesAtEnd:list.at(-1).count[k]}]))}
 });
 const [,before,running,after]=phaseList;
 const back=pick=>{
  const [b,r,a]=[before,running,after].map(pick);
  return {before:b.end,peak:r.peak,after:a.end,returned:round(r.peak-a.end),retained:round(a.end-b.end)}
 };
 const recovery=before.measured&&running.measured&&after.measured?
  {...back(p=>p),groups:Object.fromEntries(labels.map(k=>[k,back(p=>p.groups[k])])),
   agentsLeft:sum(CLIs,k=>after.groups[k].processesAtEnd)}:null;
 // Intervals without a window, e.g. closing the app while workers continue.
 const closed=[];
 let hadApp=false;
 for(const s of samples){
  if(s.app){hadApp=true;if(closed.at(-1)?.open)Object.assign(closed.at(-1),{to:s.ms,open:false});continue}
  if(!hadApp)continue;
  if(!closed.at(-1)?.open)closed.push({from:s.ms,to:s.ms,open:true,list:[]});
  closed.at(-1).to=s.ms;closed.at(-1).list.push(s)
 }
 const windowless=closed.map(c=>({fromSeconds:round(c.from/1000),seconds:round((c.to-c.from)/1000),reopened:!c.open,
  peak:fmt(max(c.list,s=>s.bytes)),cpuSeconds:used(c.list)}));
 const last=closed.at(-1);
 const leftovers=last?.open?samples.at(-1).live.map(({p,kind})=>({name:p.name,group:kind,id:p.id,memory:fmt(times.get(end).find(v=>v.p===p).bytes),
  cpuSeconds:round(sum(last.list,s=>sum(s.live.filter(v=>v.p===p),v=>v.used))),expected:['daemon','watcher'].includes(kind)})):null;
 const cpuTotal=k=>used(samples,k);
 total.breakdown.forEach(g=>{g.cpu=cpuTotal(g.name);if(g.name==='WebView2'){g.name='WebView';if(meta.webview==='unmeasured')g.measured=false}});
 return {version:1,platform:meta.platform,os:meta.os,metric:meta.metric,started:meta.started,every:meta.every,requestedSeconds:meta.seconds,
  samples:stamps.length,seconds:round((end-first)/1000),ended:meta.ended,maxGapSeconds:round(max(stamps.slice(1).map((t,i)=>t-stamps[i]),v=>v)/1000),
  webview:meta.webview,total,phases:phaseList,recovery,windowless,leftoverSeconds:leftovers?round((end-last.from)/1000):null,leftovers,
  processes:processes.map(p=>({...p,cpuSeconds:round(sum(samples,s=>sum(s.live.filter(v=>v.p.id===p.id&&v.p.first===p.first),v=>v.used)))}))}
}
const NONE='미측정';
const title=k=>({Skiff:'Skiff 창',WebView2:'WebView',daemon:'독립 데몬',watcher:'데몬 감시기',other:'셸, Node, Git 등'})[k]||k;
const phaseTitle={idle:'유휴',before:'작업 전',running:'작업 중',after:'완료 후',closed:'앱 종료 후'};
function markdown(r){
 const table=(head,rows)=>['| '+head.join(' | ')+' |','|'+head.map((_,i)=>i?'---:':'---').join('|')+'|',...rows.map(x=>'| '+x.join(' | ')+' |')].join('\n');
 const noWeb=r.webview==='unmeasured',value=(k,v)=>k==='WebView2'&&noWeb?NONE:v;
 const out=['# Skiff 프로세스 측정','',
  [r.platform+' '+r.os,'시작 '+r.started,round(r.seconds/60)+'분',r.every+'초 간격','표본 '+r.samples,'최대 간격 '+r.maxGapSeconds+'초','값이 빠진 행 '+r.total.incomplete].join(' · '),
  '','메모리 단위는 MiB, 지표는 '+r.metric+'이다. CPU는 측정 시작 후 누적한 초다.'];
 if(r.seconds<1800)out.push('','**30분 미만 측정이다.**');
 if(r.ended!=='complete'&&r.ended!=='mark')out.push('','**측정이 중간에 끝났다.** '+r.ended);
 if(r.maxGapSeconds>Math.max(3*r.every,r.every+5))out.push('','**표본이 끊긴 구간이 있다.** 절전이나 부하를 확인한다.');
 if(noWeb)out.push('','**WebView 프로세스를 구분하지 못했다.** 모든 합계에서 빠졌다.');
 if(r.webview==='shared')out.push('','**WebView 합계가 정확하지 않다.** 앱을 터미널에서 실행해 같은 터미널의 다른 WebKit 프로세스가 섞일 수 있다.');
 out.push('','## 전체 최고점','','전체 '+r.total.privateMiB+' · 작업 집합 '+r.total.workingSetMiB+' · 세 CLI가 각각 두 개 이상일 때 '+(r.total.sixCliMiB??NONE),'',
  table(['그룹','전체 최고 시점','그룹 최고','CPU 초','프로세스 수'],r.total.breakdown.map(g=>g.measured===false?[title(g.name),NONE,NONE,NONE,NONE]:[title(g.name),g.atPeakMiB,g.privateMiB,g.cpu,g.processes])));
 out.push('','## 구간','',table(['구간','초','시작','최고','끝','CPU 초','남은 CLI'],r.phases.map(p=>p.measured?
  [phaseTitle[p.phase],p.seconds,p.start,p.peak,p.end,p.cpuSeconds,sum(CLIs,k=>p.groups[k].processesAtEnd)]:[phaseTitle[p.phase],...Array(6).fill(NONE)])));
 out.push('','## 완료 후 회수','');
 out.push(r.recovery?table(['그룹','작업 전','최고','완료 후','회수','작업 전 대비'],[['전체',r.recovery],...labels.map(k=>[k,r.recovery.groups[k]])].map(([k,v])=>
  [title(k),...[v.before,v.peak,v.after,v.returned,v.retained].map(x=>value(k,x))])):NONE);
 out.push('','## 앱을 닫은 구간','');
 out.push(r.windowless.length?table(['시작(초)','길이(초)','최고','CPU 초','다시 열기'],r.windowless.map(w=>[w.fromSeconds,w.seconds,w.peak,w.cpuSeconds,w.reopened?'예':'아니요'])):NONE);
 out.push('','## 앱 종료 후 남은 프로세스','');
 if(!r.leftovers)out.push(NONE);
 else out.push('앱 종료 '+r.leftoverSeconds+'초 후. 데몬과 감시기는 앱을 닫아도 유지된다.','',r.leftovers.length?
  table(['프로세스','그룹','메모리','종료 후 CPU 초','판정'],r.leftovers.map(p=>[p.name,title(p.group),p.memory,p.cpuSeconds,p.expected?'정상':'확인 필요'])):'없음');
 return out.join('\n')+'\n'
}

// One long-lived query helper on Windows. It exits when stdin closes and holds
// off automatic sleep like measure-team.ps1, without changing the power plan.
const HELPER=`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$api=Add-Type -PassThru -Name Awake -Namespace SkiffWatch -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
[void]$api::SetThreadExecutionState(2147483649)
while($null -ne [Console]::In.ReadLine()){
 foreach($p in Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,CreationDate,Name,ExecutablePath,PrivatePageCount,WorkingSetSize,KernelModeTime,UserModeTime FROM Win32_Process'){
  if(!$p.CreationDate){continue}
  [Console]::Out.WriteLine((@($p.ProcessId,$p.ParentProcessId,([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds(),$p.PrivatePageCount,$p.WorkingSetSize,($p.KernelModeTime+$p.UserModeTime),$p.Name,$p.ExecutablePath) -join [char]9))
 }
 [Console]::Out.WriteLine('.')
}`;
function windowsSource(){
 const child=cp.spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',HELPER],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 let rows=[],waiting=null,error='',failed=null;
 const fail=e=>{failed=e;waiting?.reject(e);waiting=null};
 child.stderr.on('data',d=>{error=(error+d).slice(-400)});
 child.stdin.on('error',()=>{});
 child.on('error',fail);
 child.on('exit',()=>fail(Error('Process query helper stopped '+error)));
 require('node:readline').createInterface({input:child.stdout}).on('line',line=>{
  if(line==='.'){waiting?.resolve(rows);waiting=null;rows=[];return}
  const [pid,ppid,born,mem,working,cpu,name,...exe]=line.split('\t');
  rows.push({pid:+pid,ppid:+ppid,born:+born,mem:+mem,working:+working,cpu:+cpu/1e7,name:name.toLowerCase().replace(/\.exe$/,''),exe:exe.join('\t')})
 });
 return {
  metric:'전용 바이트(PrivatePageCount)',
  list:()=>failed?Promise.reject(failed):new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>fail(Error('Process query timed out')),60000);
   waiting={resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}};
   child.stdin.write('\n')
  }),
  counters:async rows=>rows,
  close:()=>child.stdin.end()
 }
}
// ps has no physical footprint and cannot name the app behind a WebKit helper.
// Both come from libSystem via osascript, which every Mac has.
const JXA=`ObjC.import('Foundation');
ObjC.bindFunction('responsibility_get_pid_responsible_for_pid',['int',['int']]);
ObjC.bindFunction('proc_pid_rusage',['int',['int','int','void *']]);
function run(a){const kind=a.shift();return a.map(pid=>{
 if(kind==='owner')return pid+' '+$.responsibility_get_pid_responsible_for_pid(+pid);
 const d=$.NSMutableData.dataWithLength(96);
 return pid+' '+($.proc_pid_rusage(+pid,0,d.mutableBytes)===0?ObjC.unwrap(d.base64EncodedStringWithOptions(0)):'')
}).join('\\n')}`;
function parsePs(text){
 return text.split('\n').flatMap(line=>{
  const m=line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+([\d:.-]+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+?)\s*$/);
  // An exiting process briefly appears as "(name)" with its counters but no memory.
  if(!m||m[4].startsWith('Z')||/^\(.*\)$/.test(m[8]))return [];
  const [days,clock]=m[6].includes('-')?m[6].split('-'):[0,m[6]];
  const cpu=clock.split(':').reduce((a,v)=>a*60+ +v,0)+days*86400;
  return [{pid:+m[1],ppid:+m[2],pgid:+m[3],born:Date.parse(m[7]),working:+m[5]*1024,cpu:round(cpu),name:path.posix.basename(m[8]).toLowerCase(),exe:m[8]}]
 })
}
function macSource(exe){
 const env={...process.env,LC_ALL:'C'},owners=new Map();
 const run=(file,args)=>new Promise((resolve,reject)=>cp.execFile(file,args,{env,maxBuffer:1<<24,timeout:60000},(e,out)=>e?reject(e):resolve(out)));
 const ask=async(kind,pids)=>pids.length?new Map((await run('/usr/bin/osascript',['-l','JavaScript','-e',JXA,kind,...pids.map(String)])).trim().split('\n').map(l=>{const [k,v='']=l.split(' ');return [+k,v]})):new Map();
 const awake=cp.spawn('/usr/bin/caffeinate',['-i','-w',String(process.pid)],{stdio:'ignore'});
 awake.on('error',()=>{});awake.unref();
 return {
  metric:'물리 메모리 사용량(phys_footprint)',
  async list(){
   const list=parsePs(await run('/bin/ps',['-axo','pid=,ppid=,pgid=,stat=,rss=,time=,lstart=,comm=']));
   const wanted=list.filter(p=>p.name.startsWith('com.apple.webkit.')||p.name==='skiff'&&p.exe===exe());
   const id=p=>p.pid+' '+p.born,fresh=wanted.filter(p=>!owners.has(id(p)));
   const found=await ask('owner',fresh.map(p=>p.pid));
   for(const p of fresh)if(+found.get(p.pid)>0)owners.set(id(p),+found.get(p.pid));
   for(const p of wanted)p.owner=owners.get(id(p));
   return list
  },
  async counters(rows){
   const found=await ask('memory',rows.map(p=>p.pid));
   for(const p of rows){const raw=found.get(p.pid);if(raw)p.mem=Number(Buffer.from(raw,'base64').readBigUInt64LE(72))}
   return rows
  },
  close(){}
 }
}
function readMarks(dir,from){
 const file=path.join(dir,'marks.jsonl');
 return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(l=>{const {phase,at}=JSON.parse(l);return {phase,ms:Math.max(0,at-from)}}):[]
}
function mark(dir,phase){
 if(![...phases,'end'].includes(phase))throw Error('Phase must be one of '+[...phases,'end'].join(', '));
 if(!fs.existsSync(path.join(dir,'meta.json')))throw Error('Not a watch.cjs output folder');
 fs.appendFileSync(path.join(dir,'marks.jsonl'),JSON.stringify({phase,at:Date.now()})+'\n')
}
function report(dir){
 const meta=JSON.parse(fs.readFileSync(path.join(dir,'meta.json'),'utf8'));
 meta.stamps=fs.readFileSync(path.join(dir,'stamps.txt'),'utf8').trim().split('\n').map(Number);
 const result=summarize(fs.readFileSync(path.join(dir,'samples.csv'),'utf8'),readMarks(dir,Date.parse(meta.started)),meta);
 fs.writeFileSync(path.join(dir,'summary.json'),JSON.stringify(result,null,2)+'\n');
 fs.writeFileSync(path.join(dir,'summary.md'),markdown(result));
 return result
}
async function run({pid,start,out,seconds=5400,every=5,log=console.log,signal}){
 if(!win&&!mac)throw Error('Windows or macOS required');
 if(!!pid===!!start)throw Error('Use either --pid or --start');
 if(!(every>=0.5)||!(seconds>0))throw Error('Use --every 0.5 or more and a positive --minutes');
 let exe=null;
 const source=win?windowsSource():macSource(()=>exe);
 try{
  let list=await source.list();
  if(pid){
   const app=list.find(p=>p.pid===pid);
   if(app?.name!=='skiff')throw Error('PID '+pid+' is not a running Skiff app');
   exe=app.exe
  }else{
   const target=fs.realpathSync.native(start),bundle=mac&&target.endsWith('.app');
   exe=bundle?path.join(target,'Contents/MacOS',fs.readdirSync(path.join(target,'Contents/MacOS')).find(f=>f.toLowerCase()==='skiff')||'Skiff'):target;
   const same=f=>win?f?.toLowerCase()===exe.toLowerCase():f===exe;
   if(list.some(p=>same(p.exe)))throw Error('This Skiff is already running. Use --pid');
   const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^SKIFF_.*TEST$/.test(k)));
   // Launch Services makes the app responsible for its own WebKit helpers.
   const child=cp.spawn(bundle?'/usr/bin/open':exe,bundle?[target]:[],{detached:true,stdio:'ignore',env});
   await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)});
   child.unref();
   for(let i=0;!list.some(p=>same(p.exe));i++){
    if(i>60)throw Error('Skiff did not start');
    await sleep(500);list=await source.list()
   }
   exe=list.find(p=>same(p.exe)).exe
  }
  const dir=path.resolve(out||path.join(os.tmpdir(),'skiff-watch-'+randomUUID()));
  fs.mkdirSync(dir,{mode:0o700});
  const from=Date.now(),track=tracker({exe,self:process.pid,fold:win});
  const meta={version:1,platform:process.platform,os:os.release()+' '+process.arch,metric:source.metric,started:new Date(from).toISOString(),every,seconds,webview:'unmeasured',ended:'running'};
  const saveMeta=()=>fs.writeFileSync(path.join(dir,'meta.json'),JSON.stringify(meta,null,2)+'\n');
  const csv=path.join(dir,'samples.csv'),stamps=path.join(dir,'stamps.txt');
  saveMeta();fs.writeFileSync(csv,HEADER+'\n',{flag:'wx'});
  log('측정 폴더 '+dir);
  let marked=0,open=true,stop='';
  signal?.(()=>{stop='interrupted'});
  while(!stop){
   const begun=Date.now(),{rows,running}=track.step(await source.list());
   const ms=Date.now()-from;
   await source.counters(rows);
   if(rows.length)fs.appendFileSync(csv,rows.map(p=>csvRow(ms,p)).join('\n')+'\n');
   fs.appendFileSync(stamps,ms+'\n');
   if(meta.webview!==track.webview){meta.webview=track.webview;saveMeta()}
   if(open!==running){open=running;log(round(ms/1000)+'초 · 앱 '+(open?'다시 열림':'종료됨'))}
   const marks=readMarks(dir,from);
   for(const m of marks.slice(marked))log(round(m.ms/1000)+'초 · '+(phaseTitle[m.phase]||'측정 끝'));
   marked=marks.length;
   if(marks.some(m=>m.phase==='end'))stop='mark';
   else if(ms>=seconds*1000)stop='complete';
   const next=begun+every*1000;
   while(!stop&&Date.now()<next)await sleep(Math.min(250,Math.max(1,next-Date.now())))
  }
  meta.ended=stop;saveMeta();
  report(dir);
  log('요약 '+path.join(dir,'summary.md'));
  return dir
 }finally{source.close()}
}
module.exports={tracker,csvRow,summarize,markdown,parsePs,mark,report,run,HEADER};
if(require.main===module)(async()=>{
 const [command,...args]=process.argv.slice(2);
 const {values:v,positionals:rest}=require('node:util').parseArgs({args,allowPositionals:true,
  options:{pid:{type:'string'},start:{type:'string'},out:{type:'string'},minutes:{type:'string'},every:{type:'string'}}});
 if(command==='mark')return mark(rest[0],rest[1]);
 if(command==='report')return void report(rest[0]);
 if(command!=='run')throw Error('Use run, mark or report. See docs/20-lab-validation.md');
 await run({pid:v.pid&&Number(v.pid),start:v.start,out:v.out,seconds:v.minutes?Number(v.minutes)*60:undefined,every:v.every?Number(v.every):undefined,
  signal:stop=>{process.once('SIGINT',stop);process.once('SIGTERM',stop)}})
})().catch(e=>{console.error(e.message);process.exitCode=1});
