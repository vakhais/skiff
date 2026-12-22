// Run with a local SDK and a built desktop app (for its macOS bundle metadata).
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const win=process.platform==='win32',root=path.resolve(__dirname,'..'),id=crypto.randomUUID();
const base=path.join(os.tmpdir(),'skiff-restart-'+id),src=path.join(base,'src'),feed=path.join(base,'feed');
const bin=path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug');
const env={...process.env,SKIFF_UPDATE_TEST:'1',SKIFF_DAEMON_TEST:'1',SKIFF_TEST_BACKGROUND:'1',SKIFF_RESTART_TEST:id,WEBVIEW2_USER_DATA_FOLDER:path.join(base,'profile'),SKIFF_UPDATE_FIXTURE:feed};
const run=(exe,args,cwd=src)=>cp.execFileSync(exe,args,{cwd,env,stdio:'inherit',windowsHide:true});
const read=p=>JSON.parse(fs.readFileSync(p));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const endpoint=path.join(base,'registry.daemon.json');
async function main(){
 fs.mkdirSync(feed,{recursive:true});
 console.log('Isolated update test',id);
 for(const p of ['prototype','src-tauri/src','src-tauri/icons','src-tauri/capabilities','src-tauri/build.rs','src-tauri/Cargo.lock','src-tauri/Cargo.toml','src-tauri/tauri.conf.json','src-tauri/tauri.macos.conf.json','packaging/sign-update.cjs','desktop-guide.md']){
  fs.cpSync(path.join(root,p),path.join(src,p),{recursive:true})
 }
 const key=path.join(base,'test.pem');
 run(process.execPath,['packaging/sign-update.cjs',key,'--init']);
 env.SKIFF_TEST_PUBLIC=fs.readFileSync(path.join(src,'src-tauri/update.pub'),'utf8').trim();
 run(process.execPath,['prototype/bundle.cjs','--smoke']);
 const current=read(path.join(src,'src-tauri/tauri.conf.json')).version;
 const next=current.replace(/\d+$/,x=>String(Number(x)+1));
 const name='Skiff-'+next+(win?'-windows-x64':'-macos-arm64')+'.zip';
 const folder=win?'Skiff':'Skiff.app';
 for(const slot of ['before','after']){
  if(slot==='after'){
   for(const p of ['Cargo.toml','Cargo.lock','tauri.conf.json']){
    const f=path.join(src,'src-tauri',p);
    const raw=fs.readFileSync(f,'utf8');
    const needle=p==='Cargo.lock'?'name = "skiff"\nversion = "'+current+'"':'"'+current+'"';
    if(!raw.includes(needle))throw Error(p);
    fs.writeFileSync(f,raw.replace(needle,needle.replace(current,next)))
   }
  }
  run('cargo',['build','--locked','--offline','--manifest-path','src-tauri/Cargo.toml','--features','smoke']);
  const dest=path.join(base,slot,folder);
  fs.mkdirSync(dest,{recursive:true});
  if(win){
   for(const f of ['Skiff.exe','skiffd.exe','WebView2Loader.dll'])fs.copyFileSync(path.join(bin,f),path.join(dest,f));
   fs.copyFileSync(path.join(src,'desktop-guide.md'),path.join(dest,'desktop-guide.md'))
  }else{
   run('ditto',[path.join(root,'out/Skiff.app'),dest]);
   for(const f of ['Skiff','skiffd'])fs.copyFileSync(path.join(bin,f.toLowerCase()),path.join(dest,'Contents/MacOS',f));
   for(const k of ['CFBundleVersion','CFBundleShortVersionString'])run('plutil',['-replace',k,'-string',slot==='before'?current:next,path.join(dest,'Contents/Info.plist')]);
   run('codesign',['--force','--sign','-',dest])
  }
 }
 const zip=path.join(feed,name);
 if(win)run(path.join(process.env.SystemRoot,'System32','tar.exe'),['-a','-cf',zip,folder],path.join(base,'after'));
 else run('ditto',['-c','-k','--keepParent',folder,zip],path.join(base,'after'));
 run(process.execPath,['packaging/sign-update.cjs',key,zip]);
 fs.renameSync(zip+'.sig',zip+'.valid');
 fs.writeFileSync(zip+'.sig','invalid');
 fs.writeFileSync(path.join(feed,'releases.json'),JSON.stringify([{tag_name:'v'+next,assets:[{name},{name:name+'.sig'}]}]));
 const exe=path.join(base,'before',folder,win?'Skiff.exe':'Contents/MacOS/Skiff');
 const app=cp.spawn(exe,[],{env,stdio:'inherit',windowsHide:true,cwd:base});
 const verified=path.join(base,'registry.verified');
 try{
  for(let i=0;i<60&&!fs.existsSync(endpoint);i++)await delay(200);
  const daemon=read(endpoint).pid;
  for(let i=0;i<250&&!fs.existsSync(verified);i++)await delay(200);
  const after=read(verified);
  if(!fs.existsSync(path.join(feed,'contended')))throw Error('Missing concurrent shutdown probe');
  const records=fs.readFileSync(path.join(base,'update.jsonl'),'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  for(const event of ['invalid_signature','blocked_approval','lock_busy','helper_started','restart_ack']){
   if(!records.some(r=>r.event===event))throw Error('Missing event '+event)
  }
  if(!records.some(r=>r.event==='lock_acquired'&&r.retry>0))throw Error('Missing retry count');
  console.log('Verified automatic retry and diagnostics',records.map(r=>r.event+':'+r.retry).join(','));
  if(after.pid===app.pid||after.version!==next||daemon===read(endpoint).pid)throw Error('Missing restart');
  await delay(1800);
  if(fs.readdirSync(path.join(base,'before')).length!==1)throw Error('Incomplete cleanup');
  console.log('Verified',current,'->',next,'app',app.pid,after.pid,'daemon',daemon,read(endpoint).pid)
 } finally {
  if(app.exitCode===null)app.kill();
  if(fs.existsSync(endpoint)){
   const pid=read(endpoint).pid;
   const actual=win?cp.execFileSync('powershell.exe',['-NoProfile','-Command','(Get-Process -Id '+Number(pid)+').Path'],{encoding:'utf8',windowsHide:true}):cp.execFileSync('ps',['-p',String(pid),'-o','comm='],{encoding:'utf8'});
   if(actual.toLowerCase().includes(id)&&actual.trim().toLowerCase().endsWith(win?'skiffd.exe':'skiffd'))process.kill(pid)
  }
 }
}
main().then(async()=>{
 await delay(1200);
 if(path.dirname(base)===os.tmpdir()&&path.basename(base)==='skiff-restart-'+id)
  fs.rmSync(base,{recursive:true,force:true,maxRetries:4,retryDelay:300});
}).catch(e=>{console.error(e);process.exitCode=1});
