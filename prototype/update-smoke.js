(async()=>{
 const emit=(name,v)=>window.__TAURI__.event.emit(name,v);
 const wait=async fn=>{for(let i=0;i<240;i++){if(fn())return;await new Promise(r=>setTimeout(r,100))}throw Error('timeout '+$('#updateInfo')?.innerText)};
 try{
  const version=await sourceApi('desktop_update',{action:'version'});
  settings(5);
  await wait(()=>$('#updateInfo')?.textContent.includes('Skiff '+version));
  if(localStorage.getItem('update-before')){
   if(localStorage.getItem('update-before')===version)throw Error('unchanged version');
   await appUpdate.action('check');
   if(!$('#updateInfo')?.textContent.includes('최신 버전'))throw Error('repeated update');
   await sourceApi('desktop_update',{action:'verified'});
   return emit('smoke-result','passed')
  }
  localStorage.setItem('update-before',version);
  await wait(()=>$('#updateInfo [data-go="upgrade:apply"]'));
  await emit('smoke-progress','new release badge '+version);
  const install=()=>$('#updateInfo [data-go="upgrade:apply"]').click();
  install();
  await wait(()=>$('#updateInfo').textContent.includes('서명을 확인할 수 없어'));
  await emit('smoke-progress','bad signature rejected');
  await sourceApi('desktop_update',{action:'testRetry'});
  await appUpdate.action('check');
  install();
  await wait(()=>$('#updateInfo').textContent.includes('답을 기다리는 승인'));
  await emit('smoke-progress','pending approval blocked');
  await sourceApi('desktop_update',{action:'testIdle'});
  install();
  await new Promise(r=>setTimeout(r,25000));
  throw Error($('#updateInfo')?.innerText||'not restarted')
 }catch(e){await emit('smoke-result',String(e))}
})();
