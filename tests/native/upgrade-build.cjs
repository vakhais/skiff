'use strict';
// Run only in a staging directory prepared per docs/48-update-validation.md. Nothing
// built here may be published. No release key, installed bundle or user data.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const assert=require('node:assert/strict');
const win=process.platform==='win32',home=fs.realpathSync(__dirname);
assert.match(path.basename(home),/^skiff-compat[.-][a-zA-Z0-9]+$/);
assert.equal(path.resolve(process.env.CARGO_TARGET_DIR),path.join(home,'target'));
const bin=path.join(home,'target','release'),folder=win?'Skiff':'Skiff.app';
const run=(file,args,cwd=home)=>cp.execFileSync(file,args,{cwd,windowsHide:true,stdio:'inherit'});
const read=file=>fs.readFileSync(file,'utf8');
const file=(...parts)=>path.join(home,...parts);
const mkdir=dir=>fs.mkdirSync(dir,{recursive:true,mode:0o700});
const signer=file('sign','packaging','sign-update.cjs'),key=file('sign','test.pem');
const old='0.4.2',next='0.4.3';
for(const slot of ['old','current']){
 const src=file(slot),tauri=path.join(src,'src-tauri');
 assert.equal(fs.realpathSync(src),src);
 assert(!fs.existsSync(path.join(src,'.git')));
 if(slot==='current'){
  for(const name of ['tauri.conf.json','Cargo.toml','Cargo.lock']){
   const f=path.join(tauri,name),before=read(f).replaceAll('\r\n','\n');
   const pattern=name==='Cargo.lock'?/name = "skiff"\nversion = "0\.4\.[23]"/:name==='Cargo.toml'?/^version = "0\.4\.[23]"/m:/"version":\s*"0\.4\.[23]"/;
   assert.match(before,pattern);
   if(before.match(pattern)[0].includes(old))fs.writeFileSync(f,before.replace(pattern,s=>s.replace(old,next)))
  }
 }
 const version=slot==='old'?old:next;
 assert.equal(JSON.parse(read(path.join(tauri,'tauri.conf.json'))).version,version);
 // Both releases already have the same update smoke entry point.
 fs.copyFileSync(file('upgrade-window.js'),path.join(src,'prototype','update-smoke.js'));
 mkdir(path.dirname(signer));mkdir(file('sign','src-tauri'));
 fs.copyFileSync(path.join(src,'packaging','sign-update.cjs'),signer);
 if(!fs.existsSync(key))run(process.execPath,[signer,key,'--init']);
 Object.assign(process.env,{SKIFF_UPDATE_TEST:'1',SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:'isolated',
  SKIFF_TEST_PUBLIC:read(file('sign','src-tauri','update.pub')).trim()});
 run(process.execPath,['prototype/bundle.cjs','--smoke'],src);
 assert(read(path.join(src,'desktop-dist','index.html')).includes('upgrade-profile-marker'));
 const opts=['--locked','--offline','--release','--features','smoke','--manifest-path','src-tauri/Cargo.toml'];
 console.log('Building isolated',slot,version);
 run('cargo',['build',...opts,'--bin','skiffd'],src);
 if(win)run('cargo',['rustc',...opts,'--bin','skiff','--','-C','link-arg=-mwindows'],src);
 else run('cargo',['build',...opts,'--bin','skiff'],src);
 const dest=file('packages',slot,folder);
 mkdir(dest);
 if(win){
  for(const f of ['Skiff.exe','skiffd.exe','WebView2Loader.dll'])fs.copyFileSync(path.join(bin,f),path.join(dest,f));
  fs.copyFileSync(path.join(src,'desktop-guide.md'),path.join(dest,'desktop-guide.md'))
 }else{
  const contents=path.join(dest,'Contents'),icns=path.join(contents,'Resources','Skiff.icns');
  mkdir(path.join(contents,'MacOS'));mkdir(path.dirname(icns));
  for(const f of ['Skiff','skiffd'])fs.copyFileSync(path.join(bin,f.toLowerCase()),path.join(contents,'MacOS',f));
  const manifest=read(path.join(src,'desktop.ps1')).match(/<\?xml version="1\.0"[\s\S]*?<\/plist>/)[0].replaceAll('$version',version);
  fs.writeFileSync(path.join(contents,'Info.plist'),manifest);
  const icons=file('Skiff.iconset');mkdir(icons);
  for(const size of [16,32,128,256,512])for(const scale of [1,2]){
   const pixels=String(size*scale);
   cp.execFileSync('sips',['-z',pixels,pixels,path.join(tauri,'icons','mac.png'),'--out',path.join(icons,'icon_'+size+'x'+size+(scale===2?'@2x':'')+'.png')])
  }
  run('iconutil',['-c','icns',icons,'-o',icns]);
  run('codesign',['--force','--sign','-',dest]);
  run('codesign',['--verify','--deep','--strict',dest])
 }
}
const feed=file('packages','feed');mkdir(feed);
const name='Skiff-'+next+(win?'-windows-x64':'-macos-arm64')+'.zip',zip=path.join(feed,name),cwd=file('packages','current');
if(win)run(path.join(process.env.SystemRoot,'System32','tar.exe'),['-a','-cf',zip,folder],cwd);
else run('ditto',['-c','-k','--keepParent',folder,zip],cwd);
run(process.execPath,[signer,key,zip]);
fs.writeFileSync(path.join(feed,'releases.json'),JSON.stringify([{tag_name:'v'+next,assets:[{name},{name:name+'.sig'}]}]));
console.log('Signed isolated update',old,'to',next);
