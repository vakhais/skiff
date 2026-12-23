'use strict';
// A fresh local registry, WebView profile and daemon. No main-profile state
// (or daemon credentials) belongs in a test log.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto');
const win=process.platform==='win32';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

function fixture({daemonOnlyFrom}={}){
 const id=randomUUID(),parent=fs.realpathSync.native(os.tmpdir());
 const base=path.join(parent,'skiff-restart-'+id);
 fs.mkdirSync(base,{mode:0o700});
 const bin=path.join(base,'bin');
 fs.mkdirSync(bin);
 const source=daemonOnlyFrom||path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug');
 const name=win?'skiff.exe':'skiff',daemon=win?'skiffd.exe':'skiffd';
 // The long-running test never holds locks on Cargo's build products.
 const files=[...(daemonOnlyFrom?[]:[name]),daemon,...(win?['WebView2Loader.dll']:[])];
 try{
  for(const f of files)fs.copyFileSync(path.join(source,f),path.join(bin,f))
 }catch(err){
  for(const f of files)fs.rmSync(path.join(bin,f),{force:true});
  fs.rmdirSync(bin);fs.rmdirSync(base);throw err
 }
 const env={...process.env,SKIFF_RESTART_TEST:id,SKIFF_DAEMON_TEST:'1',WEBVIEW2_USER_DATA_FOLDER:path.join(base,'webview')};
 const register=(folders=[])=>{
  const projects={};
  for(const dir of folders){
   const root=fs.realpathSync.native(dir);
   if(!root.startsWith(base+path.sep))throw Error('Only fixture roots can be registered');
   projects[randomUUID()]={path:path.toNamespacedPath(root),level:4};
  }
  fs.writeFileSync(path.join(base,'registry.json'),JSON.stringify({version:2,projects}),{flag:'wx'})
 };
 function daemonPid(){
  const file=path.join(base,'registry.daemon.json');
  if(!fs.existsSync(file))return;
  const {pid}=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Unexpected daemon pid');
  const exe=win?cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
   '[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); (Get-Process -Id '+pid+' -ErrorAction SilentlyContinue).Path;exit 0'],{encoding:'utf8',windowsHide:true}).trim():
   cp.spawnSync('ps',['-p',String(pid),'-o','comm='],{encoding:'utf8'}).stdout.trim();
  if(!exe)return;
  if(fs.realpathSync.native(exe)!==fs.realpathSync.native(path.join(bin,daemon)))throw Error('Daemon identity mismatch');
  return pid
 }
 async function stopDaemon(){
  const pid=daemonPid();if(!pid)return;
  process.kill(pid,'SIGKILL');
  for(let i=0;i<80;i++){
   try{process.kill(pid,0)}catch(e){if(e.code==='ESRCH')return;throw e}
   await sleep(100)
  }
  throw Error('Test daemon did not exit')
 }
 async function phase(label,{timeout=180000,extra={},progress=()=>{},onApp=()=>{},expectWindowClose=false}={}){
  const app=cp.spawn(path.join(bin,name),[],{env:{...env,...extra,SKIFF_TEST_PHASE:label},windowsHide:true,stdio:['ignore','pipe','pipe']});
  onApp(app);
  const timer=setTimeout(()=>app.kill(),timeout);
  const checks=[];
  let error='',crash='';
  const lines=require('node:readline').createInterface({input:app.stdout});
  lines.on('line',line=>{
   if(line.startsWith('CHECK ')){
    const event=JSON.parse(line.slice(6));
    const data=typeof event==='string'?JSON.parse(event):event;
    checks.push(data);if(!data.diag)console.log('CHECK',JSON.stringify(data));progress(data)
   }
   if(line.startsWith('SKIFF '))error=line.slice(6)
  });
  // Why it ended, when it did not say so itself.
  app.stderr.on('data',x=>{crash=(crash+x).slice(-1500)});
  try{
   // The daemon can outlive the app with a duplicate pipe handle on Windows.
   // Waiting for stdio close here would deadlock until daemon shutdown.
   const code=await new Promise((resolve,reject)=>{app.on('error',reject);app.on('exit',resolve)});
   await sleep(150);
   lines.close();app.stdout.destroy();app.stderr.destroy();
   // A real window close must exercise the normal save/exit listener, not the
   // smoke-result hook that exits the process directly.
   const passed=expectWindowClose?!error&&checks.at(-1)?.stage==='close-requested':error==='"passed"';
   if(code!==0||!passed)throw Error('Native '+label+' ('+code+') '+(error&&error!=='"passed"'?error.slice(-600):crash.slice(crash.indexOf('panicked'))));
   return checks
  }finally{clearTimeout(timer)}
 }
 async function cleanup(){
  await stopDaemon();
  if(path.dirname(base)!==parent||path.basename(base)!=='skiff-restart-'+id||fs.realpathSync.native(base)!==base)throw Error('Unexpected test path');
  // WebView2 can finish writing its profile after the window has exited.
  if(win)await sleep(2500);
  await fs.promises.rm(base,{recursive:true,force:true,maxRetries:12,retryDelay:300})
 }
 return {id,base,register,phase,stopDaemon,daemonPid,cleanup}
}
module.exports={fixture,sleep};
