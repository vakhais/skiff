'use strict';
const cp=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'..','..');
function build(kind){
 if(!['CHAIN','LAB','SOAK','CONVERSATION','SESSION_RESUME','GIT','REMOTE','TOOLS','BROWSER','PEER_BROWSER','ROUTE','QUEUE','CREW','OLD_WINDOW','BOT','EFFORT'].includes(kind))throw Error('Unknown smoke profile');
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^SKIFF_.*TEST$/.test(k)));
 const run=(exe,args,options={})=>cp.execFileSync(exe,args,{cwd:root,stdio:'inherit',env,windowsHide:true,...options});
 try{
  run(process.execPath,['prototype/bundle.cjs','--smoke'],{env:{...env,SKIFF_RESTART_TEST:'1',...(kind==='REMOTE'?{SKIFF_DAEMON_TEST:'1'}:{}),['SKIFF_'+kind+'_TEST']:'1'}});
  run('cargo',['build','--locked','--offline','--manifest-path','src-tauri/Cargo.toml','--features','smoke'])
 }finally{run(process.execPath,['prototype/bundle.cjs'])}
}
module.exports={build};
if(require.main===module)build(process.argv[2]);
