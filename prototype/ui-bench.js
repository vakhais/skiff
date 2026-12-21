// Isolated native WebView benchmark. Only the disposable test profile is used.
(async()=>{
 const emit=(key,value)=>window.__TAURI__.event.emit('smoke-'+key,value);
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 try{
  const rid=crypto.randomUUID();
  localRoots.push({name:'sample',id:rid,branch:'main',level:4,path:'sample'});
  // These lists are replaced between rounds. Do not persist a previous
  // round as an immutable prefix of the next one.
  const s={...newSession('Sample',0,null,cur().p,0,'sample'),uid:crypto.randomUUID(),provider:'codex',localId:rid,batchRunning:true};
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
  // Rotate through more conversations than the cache holds, then through
  // exactly five. Exercise real SQLite reads and the same openSession path
  // as keyboard navigation. Exclude the initial round in both directions.
  const first=state.sessions.length;
  const groups=Array.from({length:8},(_,i)=>{
   const uid=crypto.randomUUID(),messages=Array.from({length:64},(_,j)=>({
    me:!(j%2),time:'10:02',text:'대화 '+i+' / '+j+' · '+('작업 기록 '+j+' ').repeat(20)
   }));
   state.sessions.push({...newSession('Sample '+i,0,null,s.p,0,'sample'),uid,provider:'codex',localId:rid,
    storedCount:messages.length,storedTime:'10:02'});
   return {session:uid,from:0,messages,turns:[]}
  });
  await localHost().command('transcript',{op:'store',groups});
  for(const count of [8,5]){
   const times=[];
   for(let j=0;j<count+20;j++){
    const i=first+j%count,t=state.sessions[i];
    if(j>=count&&!!chatMemory.retained(t)!==(count===5))throw Error('unexpected conversation cache hit or miss');
    const start=performance.now();
    openSession(i);await chatMemory.ensure(t);void document.body.offsetHeight;
    if(j>=count)times.push(performance.now()-start);
    const inner=$('#history>.historyInner');
    if(inner.dataset.session!==t.uid||!inner.querySelector('[data-row="63"]')||chatMemory.retained(t)!==chatMemory.PAGE)
     throw Error('missing conversation page');
    await wait(32)
   }
   times.sort((a,b)=>a-b);
   await emit('progress',{action:count===8?'uncached':'cached',count,median:(times[9]+times[10])/2,p95:times[18]})
  }
  await emit('result','passed')
 }catch(e){await emit('result',String(e))}
})();
