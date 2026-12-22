'use strict';
// node tests/native/watch.test.cjs          synthetic samples only
// node tests/native/watch.test.cjs --live   also samples a fake tree this test starts (about 30 s)
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {tracker,csvRow,summarize,markdown,parsePs,mark,report,run,HEADER}=require('./watch.cjs');
const MiB=1048576;
const group=(list,name)=>list.find(x=>x.name===name);

function ownership(){
 const p=(pid,ppid,name,more={})=>({pid,ppid,pgid:pid,born:10,name,exe:'/other/'+name,...more});
 const own='/apps/a/',app=p(10,1,'skiff',{exe:own+'Skiff',owner:10});
 const daemon=p(20,1,'skiffd',{exe:own+'skiffd'}); // left over from an earlier window
 const base=[app,daemon,p(21,20,'skiffd',{exe:own+'skiffd'}),p(30,20,'codex'),
  p(11,1,'com.apple.webkit.webcontent',{owner:10}),p(12,1,'com.apple.webkit.webcontent',{owner:99}),
  p(40,1,'skiff',{exe:'/apps/b/Skiff',owner:40}),p(41,40,'claude'),p(42,1,'skiffd',{exe:'/apps/b/skiffd'}),
  p(50,20,'node'),p(51,50,'powershell')];
 const track=tracker({exe:own+'Skiff',self:50});
 const ids=r=>r.rows.map(x=>x.pid);
 assert.deepEqual(ids(track.step(base)),[10,20,21,30,11],'another installation, browser or this tool was counted');
 assert.equal(track.webview,'measured');
 // Parent already gone: found by process group on macOS and by old PID on Windows.
 const orphan=[p(31,1,'node',{pgid:30,born:12}),p(32,30,'git',{born:12}),p(33,1,'node',{pgid:10,born:12})];
 const closed=track.step([daemon,...orphan]);
 assert.deepEqual(ids(closed),[20,31,32]);
 assert.equal(closed.running,false);
 assert.equal(closed.rows[1].parent,1);
 // A recycled PID and its children are not ours. A reopened window is.
 const reopened=track.step([daemon,p(30,1,'browser',{born:90}),p(34,30,'browser',{born:91}),p(60,1,'skiff',{exe:own+'Skiff',owner:7})]);
 assert.deepEqual(ids(reopened),[20,60]);
 assert.equal(reopened.running,true);
 assert.equal(track.webview,'measured');
 const shared=tracker({exe:own+'Skiff'});
 shared.step([{...app,owner:7},p(11,1,'com.apple.webkit.gpu',{owner:7})]);
 assert.equal(shared.webview,'shared');
 const hidden=tracker({exe:own+'Skiff'});
 hidden.step([{...app,owner:undefined},p(11,1,'com.apple.webkit.gpu')]);
 assert.equal(hidden.webview,'unmeasured');
 // --start makes the app a child of this tool. Its other children stay out.
 const started=tracker({exe:own+'Skiff',self:50});
 assert.deepEqual(ids(started.step([p(50,1,'node'),{...app,ppid:50},p(51,50,'powershell'),p(20,10,'skiffd',{exe:own+'skiffd'})])),[10,20]);
 const windows=tracker({exe:'C:\\A\\Skiff.exe',fold:true});
 assert.equal(windows.step([p(5,1,'skiff',{exe:'c:\\a\\skiff.exe'}),p(6,1,'skiffd',{exe:'C:\\a\\SKIFFD.exe'})]).rows.length,2)
}

function numbers(){
 const names={3:'skiff',4:'skiffd',5:'skiffd',6:'msedgewebview2',7:'codex',8:'claude',9:'agy',10:'node',11:'skiffd'};
 const parents={3:1,4:3,5:4,6:3,7:4,8:4,9:4,10:7,11:7};
 const at=(ms,values)=>Object.entries(values).map(([id,[mem,cpu]])=>csvRow(ms,{pid:+id,parent:parents[id],name:names[id],mem:mem===null?null:mem*MiB,working:2*(mem||0)*MiB,cpu}));
 const base={3:[10,100],4:[4,50],5:[1,0],6:[200,40]};
 const csv=[HEADER,
  ...at(0,base),
  ...at(5000,{...base,3:[10,101]}),
  ...at(10000,{...base,3:[10,102],6:[220,43],7:[60,2],8:[300,5],10:[30,1],11:[2,0]}),
  ...at(15000,{...base,3:[12,103],6:[260,45],7:[90,4],8:[280,7],9:[100,1],10:[null,2]}),
  ...at(20000,{...base,3:[11,103],6:[230,46]}),
  ...at(25000,{...base,3:[10,103],6:[210,46],9:[40,2]}),
  ...at(30000,{4:[4,51],5:[1,0],9:[40,3]}),
  ...at(35000,{4:[3,51],5:[1,0],9:[40,5]})].join('\n');
 const marks=[{phase:'before',ms:4000},{phase:'running',ms:9000},{phase:'after',ms:19000},{phase:'closed',ms:29000}];
 const meta={platform:'win32',os:'test',metric:'bytes',started:'2026-01-01T00:00:00.000Z',every:5,seconds:1800,webview:'measured',ended:'mark'};
 const r=summarize(csv,marks,meta);
 // Groups and peaks. The highest total and each group's own high differ.
 assert.equal(r.total.privateMiB,747);
 assert.equal(r.total.workingSetMiB,1494);
 assert.equal(r.total.incomplete,1);
 assert.deepEqual(['Skiff','WebView','daemon','watcher','Codex','Claude Code','AGY','other'].map(n=>group(r.total.breakdown,n).privateMiB),[12,260,4,1,90,300,100,32]);
 assert.equal(group(r.total.breakdown,'Claude Code').atPeakMiB,280);
 // CPU before attaching is excluded. A process first seen later counts fully.
 assert.equal(group(r.total.breakdown,'Skiff').cpu,3);
 assert.equal(group(r.total.breakdown,'WebView').cpu,6);
 assert.equal(group(r.total.breakdown,'Claude Code').cpu,7);
 const [idle,before,running,after,closed]=r.phases;
 assert.deepEqual(idle,{phase:'idle',measured:false});
 assert.equal(before.end,215);assert.equal(before.cpuSeconds,1);
 assert.equal(running.peak,747);assert.equal(running.seconds,10);
 assert.equal(running.groups.Codex.cpuSeconds,4);
 assert.equal(after.end,265);
 assert.equal(closed.peak,45);assert.equal(closed.end,44);
 // Recovery and an agent that did not exit after completion.
 assert.deepEqual([r.recovery.before,r.recovery.peak,r.recovery.after,r.recovery.returned,r.recovery.retained],[215,747,265,482,50]);
 assert.deepEqual(r.recovery.groups['Claude Code'],{before:0,peak:300,after:0,returned:300,retained:0});
 assert.equal(r.recovery.agentsLeft,1);
 assert.equal(r.leftoverSeconds,5);
 assert.deepEqual(r.leftovers.map(p=>[p.name,p.expected,p.memory,p.cpuSeconds]),[['skiffd',true,3,1],['skiffd',true,1,0],['agy',false,40,3]]);
 const text=markdown(r);
 assert.match(text,/30분 미만/);
 assert.match(text,/\| agy \| AGY \| 40 \| 3 \| 확인 필요 \|/);
 assert.match(text,/\| 유휴 \| 미측정/);
 // Every process gone, a window that came back, and no marks.
 const gone=summarize(csv.split('\n').filter(l=>!/^"(30|35)000"/.test(l)).join('\n'),[],{...meta,stamps:[0,5000,10000,15000,20000,25000,30000,60000]});
 assert.deepEqual(gone.leftovers,[]);assert.equal(gone.recovery,null);
 assert.equal(gone.maxGapSeconds,30);assert.match(markdown(gone),/표본이 끊긴/);
 const again=summarize(csv+'\n'+at(40000,{3:[10,0],4:[3,51]}).join('\n'),marks,{...meta,webview:'unmeasured'});
 assert.equal(again.leftovers,null);
 assert.deepEqual(again.windowless,[{fromSeconds:30,seconds:10,reopened:true,peak:45,cpuSeconds:4}]);
 const exec=summarize([HEADER,...at(0,{4:[4,1]}),csvRow(5000,{pid:70,parent:4,name:'zsh',mem:1,working:1,cpu:2}),csvRow(10000,{pid:70,parent:4,name:'node',mem:1,working:1,cpu:5})].join('\n'),[],meta);
 assert.equal(group(exec.total.breakdown,'other').cpu,5);
 assert.match(markdown(again),/\| WebView \| 미측정 \| 미측정/)
}

function macList(){
 const line=(time,stat='S')=>'  812     1   812 '+stat+'   2048 '+time+' Tue Dec 22 10:11:12 2026     /Apps/My App/Skiff.app/Contents/MacOS/Skiff';
 const [p]=parsePs(line('1:02.50'));
 assert.deepEqual([p.pid,p.ppid,p.working,p.cpu,p.name,p.exe],[812,1,2097152,62.5,'skiff','/Apps/My App/Skiff.app/Contents/MacOS/Skiff']);
 assert.equal(parsePs(line('2-01:00:00'))[0].cpu,176400);
 assert.deepEqual(parsePs(line('0:00.00','Z')+'\nbroken\n'+line('0:01.00').replace(/\/Apps.*/,'(node)')),[])
}

// Node under the names of the real programs. Each one exits on its own timer.
async function live(){
 const win=process.platform==='win32',ext=win?'.exe':'';
 const base=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'skiff-watch-test-'));
 const script=path.join(base,'tree.cjs'),bin=n=>path.join(base,n+ext);
 let app;
 try{
  for(const n of ['skiff','skiffd','codex','claude','agy',...(win?['msedgewebview2']:[])])fs[win?'copyFileSync':'symlinkSync'](fs.realpathSync.native(process.execPath),bin(n));
  fs.writeFileSync(script,`
const cp=require('node:child_process'),path=require('node:path');
const [role,ms,mb]=process.argv.slice(2),keep=Buffer.alloc((+mb||1)*1048576,1);
const start=(name,ms,mb)=>cp.spawn(path.join(__dirname,name+${JSON.stringify(ext)}),[__filename,name,String(ms),String(mb)],{stdio:'ignore',detached:name==='skiffd',windowsHide:true}).unref();
setTimeout(()=>process.exit(keep.length?0:1),+ms);
if(role==='skiff'){start('skiffd',27000,5);${win?"start('msedgewebview2',20000,40);":"cp.spawn('/usr/bin/osascript',['-l','JavaScript',path.join(__dirname,'web.js')],{stdio:'ignore'}).unref();"}}
if(role==='skiffd')setTimeout(()=>{start('codex',7000,60);start('claude',7000,120);start('agy',19000,30)},7000);
if(role==='codex'){const end=Date.now()+1500;while(Date.now()<end);}
`);
  if(!win)fs.writeFileSync(path.join(base,'web.js'),"ObjC.import('WebKit');function run(){const v=$.WKWebView.alloc.initWithFrameConfiguration($.NSMakeRect(0,0,300,200),$.WKWebViewConfiguration.alloc.init);v.loadHTMLStringBaseURL('<p>x</p>',$());$.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(18))}");
  app=cp.spawn(bin('skiff'),[script,'skiff','20000','20'],{stdio:'ignore',windowsHide:true});
  await new Promise((resolve,reject)=>{app.once('spawn',resolve);app.once('error',reject)});
  await assert.rejects(run({pid:process.pid,seconds:1,log(){}}),/not a running Skiff/);
  const out=path.join(base,'out');
  const marks=[[0,'before'],[5000,'running'],[14500,'after'],[18000,'closed'],[24000,'end']];
  const done=run({pid:app.pid,out,seconds:60,every:0.5});
  while(!fs.existsSync(path.join(out,'meta.json')))await new Promise(r=>setTimeout(r,50));
  const timers=marks.map(([ms,phase])=>setTimeout(()=>mark(out,phase),ms));
  await done.finally(()=>timers.forEach(clearTimeout));
  const r=JSON.parse(fs.readFileSync(path.join(out,'summary.json'),'utf8'));
  for(const f of fs.readdirSync(out)){
   const text=fs.readFileSync(path.join(out,f),'utf8');
   assert.ok(!text.includes(path.basename(base))&&!text.includes('tree.cjs'),'path or command line in '+f)
  }
  console.log(markdown(r));
  assert.equal(r.ended,'mark');
  const peak=n=>group(r.total.breakdown,n).privateMiB;
  assert.ok(peak('Claude Code')>120&&peak('Codex')>60&&peak('AGY')>30&&peak('daemon')>5);
  assert.ok(group(r.total.breakdown,'Codex').cpu>=1);
  assert.ok(peak('WebView')>0);
  assert.equal(r.webview,win?'measured':r.webview);
  assert.ok(r.recovery.groups['Claude Code'].returned>120);
  assert.equal(r.recovery.agentsLeft,1);
  assert.deepEqual(r.leftovers.filter(p=>!p.expected&&p.group!=='other'&&p.group!=='WebView2').map(p=>p.name),['agy']);
  assert.ok(r.leftovers.some(p=>p.expected))
 }finally{
  // The tree ends by timer. Only then is its folder removable on Windows.
  await new Promise(r=>setTimeout(r,win?7000:5000));
  await fs.promises.rm(base,{recursive:true,force:true,maxRetries:20,retryDelay:500})
 }
}
(async()=>{
 ownership();numbers();macList();
 console.log('Watch grouping, peaks, recovery and leftover checks passed');
 if(process.argv.includes('--live')){await live();console.log('Watch self-check passed on a fake process tree')}
})().catch(e=>{console.error(e);process.exitCode=1});
