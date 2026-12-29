'use strict';
// Private runner-to-runner rendezvous. Never print the invitation.
const fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict');
const {sleep}=require('./fixture.cjs');
const win=process.platform==='win32',here=win?'Windows':'Mac',other=win?'Mac':'Windows';
function exchangeAt(exchange){
assert.ok((win||process.platform==='darwin')&&/^\/private\/tmp\/skiff-compat\.[a-zA-Z0-9]+\/sync-[a-z0-9]+$/.test(exchange));
const ssh=(cmd,input)=>cp.execFileSync('ssh',['-o','BatchMode=yes','-o','ConnectTimeout=6','skiff-mac',cmd],
 {stdio:['pipe','pipe','pipe'],input,encoding:'utf8',windowsHide:true,timeout:15000});
if(!win){
 const dir=fs.lstatSync(exchange);
 assert.ok(dir.isDirectory()&&fs.realpathSync(exchange)===exchange&&dir.uid===process.getuid()&&(dir.mode&0o077)===0);
}
function publish(name,data){
 assert.match(name,/^[a-z0-9-]+$/);
 const f=exchange+'/'+here+'-'+name;
 if(win)ssh('umask 077; set -C; test ! -e '+f+' && cat > '+f+'.tmp && mv '+f+'.tmp '+f,JSON.stringify(data));
 else{fs.writeFileSync(f+'.tmp',JSON.stringify(data),{flag:'wx',mode:0o600});fs.renameSync(f+'.tmp',f)}
}
async function barrier(name,data,check=async()=>{},maxPolls=230){
 publish(name,data);
 const f=exchange+'/'+other+'-'+name,err=exchange+'/'+other+'-error';
 for(let n=0;n<maxPolls;n++){
  await check();
  const s=win?ssh('if test -f '+err+';then printf abort;elif test -f '+f+';then cat '+f+';fi'):
   fs.existsSync(err)?'abort':fs.existsSync(f)?fs.readFileSync(f,'utf8'):'';
  if(s==='abort')throw Error('other side stopped');
  if(s)return JSON.parse(s);
  await sleep(800)
 }
 throw Error('pair timeout')
}
return {here,other,publish,barrier}
}
module.exports={exchangeAt};
