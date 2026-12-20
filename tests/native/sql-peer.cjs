'use strict';
// Run only inside remote-test.cjs' disposable two-device host. SQL fixtures and
// passwords stay on their respective machines. Neither WebView receives a login.
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {connect}=require('./host-client.cjs');
async function seed(base,pid,source){
 assert.match(path.basename(base),/^skiff-restart-[0-9a-f-]+$/);
 const {caPem,profiles}=JSON.parse(fs.readFileSync(source,'utf8'));
 assert.deepEqual(profiles.map(p=>p.driver),['postgres','mysql','mariadb']);
 const registry=JSON.parse(fs.readFileSync(path.join(base,'registry.json'),'utf8'));
 const repos=Object.keys(registry.projects||registry);
 assert.equal(repos.length,1);
 const client=await connect(base,pid,{toolsErrors:true}),added=[];
 const tools=(op,args)=>client.cmd('tools',{op,owner:client.owner,...args});
 async function cleanup(){
  try{
   const failures=[];
   for(const row of added){
    try{
     const ack=await tools('remove',row);assert.ok(!ack.warning)
    }catch{failures.push(row.id)}
   }
   assert.equal(failures.length,0,'Failed to clean up peer QA profiles')
  }finally{client.socket.close()}
 }
 try{
  for(const [i,p] of [...profiles,profiles[0]].entries()){
   const {driver,address,port,database,login,password}=p;
   assert.ok(database==='skiff_test'&&login==='reader'&&/^[a-f0-9]{12}$/.test(p.marker));
   const id=randomUUID();
   const profile={name:i<3?'QA '+driver:'Private SQL',driver,address,port,database,login,caPem,tls:true,
    environment:'development',repos,enabled:true,peerUser:i<3,overrides:{query:'ask'}};
   const saved=await tools('save',{id,revision:0,profile,dbPassword:password});
   added.push({id,revision:saved.revision})
  }
  return cleanup
 }catch(e){await cleanup();throw e}
}
module.exports={seed};
