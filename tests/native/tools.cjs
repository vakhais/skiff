'use strict';
const {fixture}=require('./fixture.cjs'),{create}=require('../../lab/create.cjs');
const path=require('node:path'),net=require('node:net');
async function main(){
 const x=fixture();
 let handshakes=0;
 const listener=net.createServer(socket=>{handshakes++;socket.destroy()});
 try{
  const root=create(path.join(x.base,'lab'));x.register([path.join(root,'lab.front'),path.join(root,'lab.api')]);
  await new Promise((resolve,reject)=>listener.once('error',reject).listen(0,'127.0.0.1',resolve));
  const extra={SKIFF_TEST_BACKGROUND:'1'};
  await x.phase(String(listener.address().port),{extra,timeout:75000});
  if(handshakes!==1)throw Error('Expected a single explicit TCP check, got '+handshakes);
  await x.stopDaemon();
  await x.phase('restored',{extra,timeout:65000});
  if(handshakes!==1)throw Error('Unexpected probe after restart');
  console.log('Native host tools: four kinds, policy matrix, manual check, drafts, restart and deletion passed')
 }finally{listener.close();await x.cleanup()}
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
