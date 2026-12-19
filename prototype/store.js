'use strict';
// Keeps the host's copy of the saved workspace (docs/19-remote.md, 2-1).
// The window still reads and writes localStorage synchronously; the main
// window sends each changed entry to the host about once a second, and on
// start sends whatever differs, which also moves an older workspace over the
// first time. localStorage itself is left as it is. Detached windows write
// the same storage; the main window sees those changes as storage events.
const hostStore=(()=>{
 const prefix='skiff-demo-v1';
 const mirrored=key=>key===prefix||key?.startsWith(prefix+'.');
 const dirty=new Set();
 let timer=0,flushing=Promise.resolve(),full=false;
 const main=()=>typeof desktop!=='undefined'&&desktop.enabled&&!desktop.child;
 const localKeys=()=>Object.keys(localStorage).filter(mirrored);
 function mark(key){
  if(key===null)full=true;else dirty.add(key);
  timer||=setTimeout(()=>{timer=0;flush()},1000)
 }
 async function send(){
  if(!main())return;
  let keys=[...dirty];dirty.clear();
  if(full){
   full=false;
   const {docs}=await localHost().command('docs',{since:0});
   const host=new Map(docs.filter(d=>mirrored(d.key)).map(d=>[d.key,d.value]));
   keys=[...new Set([...keys,...localKeys().filter(k=>host.get(k)!==localStorage.getItem(k)),...[...host.keys()].filter(k=>localStorage.getItem(k)===null)])]
  }
  for(let i=0;i<keys.length;i+=256){
   const entries=keys.slice(i,i+256).map(key=>({key,value:localStorage.getItem(key)}));
   await localHost().command('put',{entries})
  }
 }
 function flush(){
  return flushing=flushing.then(send).catch(()=>{full=true;timer||=setTimeout(()=>{timer=0;flush()},5000)})
 }
 const {setItem,removeItem,clear}=Storage.prototype;
 Storage.prototype.setItem=function(key,value){setItem.call(this,key,value);if(this===localStorage&&mirrored(String(key)))mark(String(key))};
 Storage.prototype.removeItem=function(key){removeItem.call(this,key);if(this===localStorage&&mirrored(String(key)))mark(String(key))};
 Storage.prototype.clear=function(){clear.call(this);if(this===localStorage)mark(null)};
 window.addEventListener('storage',e=>{if(e.storageArea===localStorage&&(e.key===null||mirrored(e.key)))mark(e.key)});
 // On start, bring the host up to date with this window.
 setTimeout(()=>mark(null),0);
 return {flush,mirrored}
})();
