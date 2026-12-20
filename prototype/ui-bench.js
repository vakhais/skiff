// Isolated native WebView benchmark. No provider, filesystem or remote calls.
(async()=>{
 const emit=(key,value)=>window.__TAURI__.event.emit('smoke-'+key,value);
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 try{
  const rid=crypto.randomUUID();
  localRoots.push({name:'sample',id:rid,branch:'main',level:4,path:'sample'});
  const s={...newSession('Sample',0,null,cur().p,0,'sample'),uid:crypto.randomUUID(),provider:'codex',localId:rid};
  state.current=state.sessions.length;state.sessions.push(s);lay().tool=0;
  for(const [count,limit] of [[10,80],[250,80],[250,320]]){
   historyLimits.set(s.uid,limit);
   s.messages=Array.from({length:count},(_,i)=>({text:'테스트 변경 기록 '+i,me:false,time:'10:00',runId:'bench-'+i,outcome:'completed',
    workspaceChanges:{counts:[1,0,0],partial:false,rows:[{kind:'added',path:'sample/file-'+i+'.js'}]}}));
   s.messages.push({text:'확인',me:true,time:'10:01'});
   render();await wait(500);
   for(const action of [refreshInspector,render]){
    const times=[];
    let retained=0;
    for(let i=0;i<23;i++){
     if(action===render)s.messages.at(-1).text='확인 '+i;
     const editor=$('#draft');
     const start=performance.now();
     action();void document.body.offsetHeight;
     const elapsed=performance.now()-start;
     if(i>=3){times.push(elapsed);if(editor&&editor===$('#draft'))retained++}
     await wait(16)
    }
    times.sort((a,b)=>a-b);
    if(action===render&&(!$('#history').textContent.includes('확인 22')||$$('#history article').length!==Math.min(limit,count+1)))throw Error('history content');
    await emit('progress',{count,limit,action:action.name,retained,median:(times[9]+times[10])/2,p95:times[18],nodes:$$('#history *').length,width:innerWidth,height:innerHeight})
   }
   await wait(1700)
  }
  await emit('result','passed')
 }catch(e){await emit('result',String(e))}
})();
