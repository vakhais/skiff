'use strict';
// node tests/native/report.cjs <measure-team.ps1 output directory>
// Read only measurements, never require CLI traces, file paths or chat bodies.
const fs=require('node:fs'),path=require('node:path');
const MiB=1048576;
const round=v=>Math.round(v*100)/100;
const fmt=bytes=>round(bytes/MiB);
const labels=['Skiff','WebView2','daemon','watcher','Codex','Claude Code','AGY','other'];
// watch.cjs shares these groups so its peaks stay comparable with older runs.
function groupOf(raw,parent){
 const name=raw.toLowerCase(),from=parent?.toLowerCase();
 if(name.startsWith('com.apple.webkit.'))return 'WebView2';
 // Agents start skiffd again as a stdio tool bridge. It is not the host.
 if(name==='skiffd')return from==='skiffd'?'watcher':!from||from==='skiff'?'daemon':'other';
 return ({skiff:'Skiff',msedgewebview2:'WebView2',codex:'Codex',claude:'Claude Code',agy:'AGY'})[name]||'other'
}
function parse(lines){
 if(lines.shift()?.replaceAll('"','')!=='ms,id,parent,name,privateBytes,workingSet,cpuSeconds')throw Error('Unexpected sample columns');
 const processes=new Map(),times=new Map(),instances=[];
 let incomplete=0;
 for(const line of lines){
  // PowerShell Export-Csv on Windows. Process names may include spaces.
  const cells=[...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(m=>(m[1]??m[2]).replaceAll('""','"'));
  if(cells.length!==7)throw Error('Truncated process sample');
  const [ms,id,parent,name,m,w,c]=cells;
  // A child can exit between the PID snapshot and the counter query.
  // Count these rows, keep its last known CPU, never synthesize memory.
  if(!m||!w||!c||!name)incomplete++;
  if(!name)continue;
  const t=+ms,bytes=+m,working=+w,cpu=c?Number(c.replace(',','.')):(processes.get(id)?.cpu||0);
  if(!id||!name||![t,bytes,working,cpu].every(Number.isFinite))throw Error('Invalid process sample');
  let p=processes.get(id);
  if(p&&(p.name!==name||p.parent!==parent||cpu+0.02<p.cpu))p=null;
  if(!p){
   p={id,parent,name,first:t,last:t,m:0,w:0,cpu:0};processes.set(id,p);instances.push(p)
  }
  p.last=t;p.m=Math.max(bytes,p.m);p.w=Math.max(working,p.w);p.cpu=Math.max(p.cpu,cpu);
  if(!times.has(t))times.set(t,[]);
  times.get(t).push({p,bytes,working,cpu})
 }
 return {processes,times,instances,incomplete}
}
function analyze(csv,log){
 const lines=csv.replace(/^\uFEFF/,'').trim().split(/\r?\n/);
 // A follow-up uses a second process and newly restored worktrees.
 // Report the original run separately for pre/post comparisons.
 if(/^PROFILE /m.test(log)&&/"stage":"follow"/.test(log)){
  const appPids=new Set();
  const split=lines.findIndex(line=>{
   const m=line.match(/^"\d+","(\d+)","\d+","skiff",/);
   if(m)appPids.add(m[1]);
   return appPids.size===2
  });
  if(split>0){
   const firstMs=lines[split].split(',')[0];
   const first=lines.findIndex(line=>line.startsWith(firstMs+','));
   const run=analyze(lines.slice(0,first).join('\n'),log);
   const follow=analyze([lines[0],...lines.slice(first)].join('\n'),'');
   run.summary.followMiB=follow.summary.privateMiB;
   return run
  }
 }
 const {processes,times,instances,incomplete}=parse(lines);
 const hasRunner=new Set(instances.filter(p=>p.name==='skiff').map(p=>p.parent));
 for(const p of instances){
  // Exclude the node test runner's conhost and executable identity checks.
  // Include launcher children whose short-lived parent escaped sampling.
  const parent=processes.get(p.parent);
  p.excluded=!parent&&['conhost','powershell','pwsh'].includes(p.name.toLowerCase())&&
   hasRunner.has(p.parent);
  p.group=groupOf(p.name,parent?.name)
 }
 const included=instances.filter(p=>!p.excluded);
 const sum=(items,fn)=>items.reduce((a,x)=>a+fn(x),0);
 const max=(items,fn)=>items.reduce((a,x)=>Math.max(a,fn(x)),0);
 const peak=items=>items.reduce((a,x)=>!a||x.bytes>a.bytes?x:a,null);
 const samples=[...times].map(([ms,list])=>{
  list=list.filter(v=>!v.p.excluded);
  const named=key=>list.filter(v=>v.p.group===key);
  const byGroup=Object.fromEntries(labels.map(key=>[key,sum(named(key),v=>v.bytes)]));
  return {ms,byGroup,bytes:sum(list,v=>v.bytes),working:sum(list,v=>v.working),
   cpu:sum(list,v=>v.cpu),count:list.length,six:['Codex','AGY','Claude Code'].every(k=>named(k).length>=2)}
 }).filter(s=>s.count);
 const high=peak(samples),sameTime=peak(samples.filter(s=>s.six));
 if(!high)throw Error('No application processes sampled');
 const breakdown=labels.map(name=>{
  const rows=included.filter(p=>p.group===name);
  return {name,processes:rows.length,privateMiB:fmt(max(samples,s=>s.byGroup[name])),atPeakMiB:fmt(high.byGroup[name]),cpu:round(sum(rows,p=>p.cpu))}
 });
 const stages=[...log.matchAll(/^CHECK (.*)$/gm)].map(m=>JSON.parse(m[1])).filter(m=>m.stage);
 const profile=log.match(/^PROFILE (.*)$/m);
 const detail=profile?JSON.parse(profile[1]):null;
 const first=included.find(p=>p.name==='skiff')?.first;
 const summary={samples:samples.length,incomplete,peakMs:high.ms,privateMiB:fmt(high.bytes),workingSetMiB:fmt(max(samples,s=>s.working)),
  sixCliMiB:sameTime?fmt(sameTime.bytes):null,breakdown};
 if(detail)summary.team=detail;
 if(stages.some(x=>x.stage==='idle-start')&&first!=null){
  const start=stages.find(m=>m.stage==='idle-start').ms,end=stages.find(m=>m.stage==='idle-end')?.ms;
  if(!end)throw Error('No idle-end marker');
  const idle=samples.filter(s=>s.ms>=first+start+3500&&s.ms<first+end-1000);
  if(idle.length>1){
   const a=idle[0],b=idle.at(-1);
   // A transient child at only one boundary must not lower the CPU delta.
   const own=t=>times.get(t).filter(x=>!x.p.excluded);
   const cpu=sum(own(b.ms),x=>Math.max(0,x.cpu-(own(a.ms).find(v=>v.p===x.p)?.cpu||0)));
   summary.idle={seconds:round((end-start)/1000),measuredSeconds:round((b.ms-a.ms)/1000),cpuSeconds:round(cpu),
    privateStart:fmt(a.bytes),privateEnd:fmt(b.bytes),privatePeak:fmt(max(idle,s=>s.bytes))};
  }
  // Stage markers are relative to document load. Use windows of samples
  // inside each load/settle cycle, not point estimates across app restarts.
  const second=included.filter(x=>x.name==='skiff')[1]?.first||Infinity;
  const peaks=stages.filter(x=>x.stage==='expanded');
  const settles=stages.filter(x=>x.stage==='cycle');
  const settled=stages.find(s=>s.stage==='settled');
  if(settled){
   const tail=samples.filter(s=>s.ms>first+settled.ms-3000&&s.ms<first+settled.ms&&s.ms<second);
   if(tail.length)summary.after30sMiB=fmt(sum(tail,s=>s.bytes)/tail.length)
  }
  summary.cycles=peaks.map((e,i)=>{
   const start=first+(i?settles[i-1].ms:end),stop=first+settles[i].ms;
   const range=samples.filter(x=>x.ms>=start&&x.ms<Math.min(second,stop));
   const late=range.filter(x=>x.ms>stop-1600);
   return {cycle:e.cycle,privatePeak:fmt(max(range,s=>s.bytes)),settled:late.length?fmt(sum(late,s=>s.bytes)/late.length):null,
    p50:round(e.p50),p95:round(e.p95),nodes:e.nodes,restingNodes:settles[i].nodes}
  })
 }
 return {summary,processes:included.map(({name,group,id,parent,first,last,m,w,cpu})=>({
  name,group,id,parent,first,last,privateMiB:fmt(m),workingSetMiB:fmt(w),cpuSeconds:round(cpu)
 }))}
}
module.exports={analyze,parse,groupOf,labels};
if(require.main===module){
 const read=name=>fs.readFileSync(path.join(process.argv[2],name),'utf8');
 const {summary,processes}=analyze(read('samples.csv'),read('result.log'));
 console.log(JSON.stringify(process.argv.includes('--detail')?{summary,processes}:summary,null,2))
}
