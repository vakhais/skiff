'use strict';
const appUpdate=(()=>{
 let current='',target='',busy='',message='',ready=false;
 const call=(action,version)=>sourceApi('desktop_update',{action,target:version||null});
 const auto=()=>localStorage.getItem('skiff-update-auto')!=='off';
 const enabled=()=>desktop.enabled&&!desktop.child;
 const badge=()=>target?'<span class="rdot" title="Skiff '+esc(target)+' 업데이트">↑</span>':'';
 function state(){
  const op=target&&(ready||!message)?'apply':'check';
  const title=busy||message||(target?'새 버전이 있어요':'Skiff 업데이트');
  const label=busy?'처리 중…':op==='apply'?'설치 후 재시작':message&&target?'다시 확인':'업데이트 확인';
  return {op,title,label}
 }
 function view(){
  const {op,title,label}=state();
  return '<div id="updateInfo"><div class="row wrap updateMain"><div class="grow">'+
   '<b id="updateStatus" role="status" aria-atomic="true">'+esc(title)+'</b>'+
   '<small id="updateVersion">Skiff '+esc(current||'…')+(target?' → '+esc(target):'')+'</small></div>'+
   '<button type="button" id="updateAction" class="primary act" data-go="upgrade:'+op+'" aria-disabled="'+!!busy+'" aria-describedby="updateVersion updateHint">'+ic('Download',14)+'<span>'+esc(label)+'</span></button></div>'+
   '<p class="small" id="updateHint"'+(target?'':' hidden')+'>작업과 승인을 마치고 터미널과 분리 창을 닫아 주세요. 설치가 끝나면 Skiff와 데몬이 다시 시작됩니다.</p>'+
   field('<span>새 버전 자동 확인<small>앱 시작 시와 이후 6시간마다 확인합니다.</small></span>','<input type="checkbox" role="switch" id="autoUpdate" aria-label="새 버전 자동 확인" '+(auto()?'checked':'')+'>')+'</div>'
 }
 function paint(){
  const tab=$('#updateInfo');
  if(tab){
   // Keep the same focusable control through check, prepare, install and retry.
   const {op,title,label}=state(),button=$('#updateAction',tab);
   $('#updateStatus',tab).textContent=title;
   $('#updateVersion',tab).textContent='Skiff '+(current||'…')+(target?' → '+target:'');
   $('#updateHint',tab).hidden=!target;
   button.dataset.go='upgrade:'+op;
   button.setAttribute('aria-disabled',String(!!busy));
   $('span',button).textContent=label
  }
  const nav=$('.rail [data-go="settings"]');
  if(nav){nav.querySelector('.rdot')?.remove();nav.insertAdjacentHTML('beforeend',badge());nav.title=target?'설정 · 업데이트 '+target:'설정'}
 }
 async function action(op){
  if(!enabled()||busy)return;
  message='';
  try{
   if(op==='check'){
    busy='새 버전 확인 중…';paint();
    const found=await call('check');
    if(found!==target)ready=false;
    target=found||'';
    message=target?'':'현재 최신 버전입니다.';
    if(target&&!$('#updateInfo'))toast('Skiff '+target+' 업데이트가 있어요. 설정 → 업데이트에서 설치하세요.')
   }else if(op==='apply'&&target){
    if(!ready){
     busy='다운로드 및 서명 확인 중…';paint();await call('prepare',target);ready=true
    }
    busy='저장 후 다시 시작하는 중…';paint();
    let phase='save';
    const trace=code=>call(code).catch(()=>{});
    try{
     await trace(phase);
     rememberProject();await save();if(volatile)throw Error("저장 공간을 확보한 뒤 업데이트하세요.");
     phase='sync';await trace(phase);
     await Promise.all([hostStore.flush(),remoteUI.flushPending()]);
    }catch(e){await trace(phase+'_failed');throw e}
    await call('install',target)
   }
  }catch(e){
   const reason=e?.message||String(e);
   message=op==='check'?reason+' 연결 상태를 확인하고 다시 시도하세요.':
    ready?'설치 보류 · '+reason+' 원인을 해결한 뒤 다시 설치하세요.':
    reason+' 새 버전을 다시 확인하세요. 문제가 계속되면 설치를 중단하고 업데이트 로그를 확인하세요.'
  }
  finally{busy='';paint()}
 }
 async function start(){
  if(!enabled())return;
  current=await call('version');paint();
  document.addEventListener('change',e=>{
   if(e.target.id!=='autoUpdate')return;
   localStorage.setItem('skiff-update-auto',e.target.checked?'on':'off');
   if(e.target.checked)action('check')
  });
  const check=()=>{if(auto()&&!ready)action('check')};
  setTimeout(check,5000);setInterval(check,6*3600000)
 }
 return {start,action,view,badge}
})();
