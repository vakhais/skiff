// Included only by a test build. Navigation links only, never a submit action.
(()=>{
 const step='__STEP__',doc=document.scrollingElement;
 const rendered=el=>el.getBoundingClientRect().width>0&&el.getBoundingClientRect().height>0&&getComputedStyle(el).visibility==='visible';
 const signIn=Array.from(document.querySelectorAll('a[href]')).find(el=>
  rendered(el)&&/^(?:NAVER\s*)?(?:로그인|login|log in|sign in)$/i.test((el.innerText||el.getAttribute('aria-label')||'').trim().replace(/\s+/g,' '))&&
  /^https?:$/.test(el.protocol)&&!el.download&&!el.hasAttribute('download')&&!el.closest('form'));
 const login=Array.from(document.querySelectorAll('input[type=password]:not([disabled])')).some(rendered);
 if(step==='routeLogin'&&signIn&&!login){
  signIn.scrollIntoView({block:'center',behavior:'instant'});
  setTimeout(()=>signIn.click(),25)
 }
 if(step==='routeScroll'&&doc){
  const trace={points:[],done:false};
  window.__skiffMeasure=trace;
  const go=i=>{
   const at=performance.now(),y=scrollY;
   scrollBy({top:y+innerHeight+105>=doc.scrollHeight?-105:105,behavior:'instant'});
   requestAnimationFrame(()=>{
    trace.points.push([Math.round(performance.now()-at),Math.round(scrollY-y)]);
    if(i<7)setTimeout(()=>go(i+1),35);
    else if(i===7)setTimeout(()=>go(8),3200);
    else trace.done=true
   })
  };
  go(0)
 }
 const trace=window.__skiffMeasure;
 return {ready:document.readyState,visible:__VISIBLE__,width:innerWidth,height:innerHeight,
   css:document.styleSheets.length,images:Array.from(document.images).filter(x=>x.naturalWidth>0).length,
   overflow:!!doc&&doc.scrollHeight>innerHeight+110,login,link:!!signIn,
   site:location.hostname==='www.naver.com',fixture:!!document.querySelector('[data-fixture=paired]'),
   ipc:!!(window.__TAURI_INTERNALS__||window.__TAURI__),hidden:document.hidden,points:trace?.points?.length||0,
   trace:trace?.done&&Array.isArray(trace.points)?trace.points.slice(0,9).map(p=>p.slice(0,2).map(Number)):null}
})()
