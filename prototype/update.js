'use strict';
const appUpdate=(()=>{
 let current='',target='',busy='',message='',ready=false;
 const call=(action,version)=>sourceApi('desktop_update',{action,target:version||null});
 const auto=()=>localStorage.getItem('skiff-update-auto')!=='off';
 const enabled=()=>desktop.enabled&&!desktop.child;
 const badge=()=>target?'<span class="rdot" title="Skiff '+esc(target)+' 업데이트">↑</span>':'';
 function body(){
  const details=busy||message||(target?'새 버전 '+target+'을 설치할 수 있습니다.':'GitHub Releases에서 이 컴퓨터용 새 버전을 확인합니다.');
  return field('현재 버전','<b>Skiff '+esc(current||'…')+'</b>')+
   field('새 버전 자동 확인<small>시작 후와 6시간마다 확인합니다.</small>','<input type="checkbox" id="autoUpdate" aria-label="새 버전 자동 확인" '+(auto()?'checked':'')+'>')+
   '<p role="status">'+esc(details)+'</p>'+
   (target?'<p class="small">작업과 승인을 마치고 터미널과 분리 창을 닫아 주세요. 설치하면 Skiff와 데몬이 자동으로 다시 시작됩니다.</p>':'')+
   '<div class="row wrap">'+btn('upgrade:check','업데이트 확인','softBtn','',busy?'disabled':'')+
   (target?btn('upgrade:apply',(ready?'설치':'업데이트')+' 후 재시작 · '+esc(target),'primary act end','',busy?'disabled':''):'')+'</div>'
 }
 const view=()=>'<div id="updateInfo">'+body()+'</div>';
 function paint(){
  const tab=$('#updateInfo');
  if(tab)tab.innerHTML=body();
  const nav=$('.rail [data-go="settings"]');
  if(nav){nav.querySelector('.rdot')?.remove();nav.insertAdjacentHTML('beforeend',badge());nav.title=target?'설정 · 업데이트 '+target:'설정'}
 }
 async function action(op){
  if(!enabled()||busy)return;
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
  }catch(e){message=String(e)}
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
