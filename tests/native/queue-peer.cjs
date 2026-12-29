'use strict';
// node tests/native/build.cjs QUEUE, then node tests/native/queue-peer.cjs
// Two profiles on this machine, paired over its own Tailscale address.
//   queue-peer.cjs [folder for pictures]   the whole run
//   queue-peer.cjs --cuts [point,...]      the app killed at each point
//   queue-peer.cjs --unpair                unpaired while messages wait
//   queue-peer.cjs --limit [folder]        a plan that is used up at the host
//   queue-peer.cjs --models               three providers and a restart
const {host,viewer,scenario,modelScenario,cuts,unpaired,limited,points}=require('./queue-roles.cjs'),{randomInt}=require('node:crypto');
async function check([first,which]){
 process.env.SKIFF_TEST_PEER_PORT=String(randomInt(46000,47000));
 const home=host(),away=viewer(),options=process.env.SKIFF_QA_BACKGROUND?{background:true}:{};
 try{
  if(first==='--cuts')return await cuts(home,away,which?which.split(','):points,{options});
  if(first==='--unpair')return await unpaired(home,away,{options});
  if(first==='--models')return console.log('Paired models:',await modelScenario(home,away,{options,log:e=>e.stage&&console.log(e.stage)}));
  if(first==='--limit'){
   await limited(home,away,{options:{...options,pictures:which}});
   return console.log('Paired limit: reserved, called off, went on after the reset and handed over, each run once')
  }
  const {requests}=await scenario(home,away,{options:{...options,pictures:first}});
  console.log('Paired queue: '+requests+' provider calls, each once. First message, order, edit, offline, closed viewer and a conversation written offline passed')
 }finally{try{await away.stop()}finally{await home.stop()}}
}
if(require.main===module)check(process.argv.slice(2)).catch(e=>{console.error(e);process.exitCode=1});
