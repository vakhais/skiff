// Executed only in the daemon's isolated world on its own top-level page.
// Arguments are CDP values. No expression, selector or event name comes from
// the model. A ref is a handle to a particular node in the last observation.
(function(request, generation){
 const trim=(s,n=84)=>String(s||'').replace(/\s+/g,' ').trim().slice(0,n);
 const label=node=>trim(node.getAttribute('aria-label')||node.getAttribute('placeholder')||
  node.getAttribute('title')||node.labels?.[0]?.innerText||node.innerText||node.name);
 const sensitive=node=>node.isContentEditable||node.matches('input[type=password],input[type=file],input[type=hidden]')||
  /pass(word|code)?|secret|api.?key|token|one.time|credit.card|cc-|비밀번호|인증번호/i.test(
   [node.autocomplete,node.name,node.id,node.getAttribute('aria-label'),node.placeholder].join(' '));
 const kind=n=>n.matches('textarea,input')?n.type||'text':n.getAttribute('role')||n.localName;
 const visible=n=>{
  const r=n.getBoundingClientRect(),s=getComputedStyle(n);
  return r.width>0&&r.height>0&&s.visibility==='visible'&&s.opacity!=='0'&&
   r.right>0&&r.bottom>0&&r.x<innerWidth&&r.y<innerHeight&&
   !n.closest('[inert],[hidden],[aria-hidden=true]')&&!n.matches(':disabled,[aria-disabled=true]');
 };
 const onScreen=n=>{
  const r=n.getBoundingClientRect();
  const x=(Math.max(r.left,0)+Math.min(r.right,innerWidth))/2;
  const y=(Math.max(r.top,0)+Math.min(r.bottom,innerHeight))/2;
  return n.contains(document.elementFromPoint(x,y))
 };
 if(request.action==='viewport')return {width:innerWidth,height:innerHeight,scrollY:window.scrollY};
 if(request.action==='ready')return {ready:document.readyState!=='loading'&&!!document.body};
 if(request.action==='read'){
  if(!document.body)return {error:'changed'};
  const controls=[],refs=new Map();
  const prior=request.peer?globalThis.skiffRefs:null;
  const nodes=document.querySelectorAll('button,a[href],input,textarea,select,summary,[role=button],[role=tab],[role=link]');
  for(let i=0;i<nodes.length&&i<1500&&controls.length<40;i++){
   const n=nodes[i];
   const password=request.peer&&n.matches('input[type=password]')&&isSecureContext;
   if((sensitive(n)&&!password)||!visible(n)||!onScreen(n))continue;
   const ref='e'+generation+'n'+controls.length;
   const item={ref,role:kind(n),label:label(n)};
   if(request.peer){
    const {left,top,right,bottom}=n.getBoundingClientRect();
    item.box=[Math.max(0,left),Math.max(0,top),Math.min(right,innerWidth),Math.min(bottom,innerHeight)];
    if(password)item.private=true;
    item.editable=!n.readOnly&&(password||n.matches('input,textarea')&&['search','text','textarea','email','tel','url','number'].includes(n.type));
    item.canSubmit=n.matches('button,input[type=submit],input[type=button],[role=button]');
   }
   if(n.matches('button[type=submit],input[type=submit]')||n.form&&n.type==='submit')item.submit=true;
   if(n.matches('select'))item.options=Array.from(n.options).slice(0,12).map(o=>trim(o.text,40));
   // An opaque continuity id is not an input ref. The viewer may finish a
   // pointer gesture across a repaint only on this exact, unchanged node.
   const previous=prior&&globalThis.skiffPeerNodes?.get(n);
   const signature=request.peer?JSON.stringify({...item,ref:null}):null;
   if(request.peer){
    item.continuity=previous&&prior.has(previous.ref)&&previous.signature===signature&&
     previous.href===n.href&&previous.form===n.form&&previous.type===n.type&&previous.action===n.form?.action?
      previous.continuity:ref;
    (globalThis.skiffPeerNodes??=new WeakMap()).set(n,{ref,signature,href:n.href,form:n.form,
      action:n.form?.action,type:n.type,continuity:item.continuity})
   }
   refs.set(ref,{node:n,role:item.role,label:item.label,href:n.href,form:n.form,type:n.type,box:item.box,password});
   controls.push(item)
  }
  globalThis.skiffRefs=refs;
  // Live viewers need only targets, never the page's text or input values.
  if(request.peer)return {controls,protectedInput:
    [...document.querySelectorAll('input[type=password]')].some(n=>n.value.length>0)};
  // Never return values, storage, request headers, link destinations or
  // hidden frame documents.
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  const parts=[];
  let used=0;
  for(let i=0;i<3000&&used<1200&&walker.nextNode();i++){
   const n=walker.currentNode,t=trim(n.nodeValue,180),el=n.parentElement;
   if(!t||!el||el.closest('input,textarea,select,script,style,noscript,[contenteditable],button,a,[role=button],svg')||!visible(el))continue;
   const r=document.createRange();r.selectNodeContents(n);
   const rect=r.getBoundingClientRect();
   if(rect.width&&rect.height&&rect.bottom>0&&rect.top<innerHeight&&rect.right>0&&rect.x<innerWidth){
    parts.push(t);used+=t.length
   }
  }
  return {title:trim(document.title),text:parts.join(' ').slice(0,1200),controls,
   width:innerWidth,height:innerHeight,scrollY:Math.round(scrollY)}
 }
 if(request.action==='scroll'){
  window.scrollBy({top:request.delta,behavior:'instant'});return {ok:true}
 }
 const old=globalThis.skiffRefs?.get(request.ref),node=old?.node;
 if(!node||!node.isConnected||(sensitive(node)&&!(old.password&&request.action==='fill'&&node.matches('input[type=password]')))||kind(node)!==old.role||label(node)!==old.label||
    node.form!==old.form||node.type!==old.type||node.href!==old.href||!visible(node)||!onScreen(node))return {error:'changed'};
 // A pointer on a remote screenshot must still address the pictured control.
 if(old.box){
  const {left,top,right,bottom}=node.getBoundingClientRect();
  const box=[Math.max(0,left),Math.max(0,top),Math.min(right,innerWidth),Math.min(bottom,innerHeight)];
  if(box.some((v,i)=>Math.abs(v-old.box[i])>1))return {error:'changed'}
 }
 if(request.action==='click'||request.action==='submit'){
  const submit=request.action==='submit';
  if(!node.matches('a[href],button,summary,input[type=submit],input[type=button],input[type=checkbox],input[type=radio],[role=button],[role=tab],[role=link]'))return {error:'bad'};
  if(node.matches('a')){
   let dest;try{dest=new URL(node.href)}catch{return {error:'bad'}}
   if(dest.origin!==location.origin||dest.username||dest.password||!['http:','https:'].includes(dest.protocol))return {error:'outside'};
   if(node.hasAttribute('download')||node.target&&!['_self','_top'].includes(node.target))return {error:'bad'}
  }
  if(!submit&&node.form&&node.type==='submit')return {error:'submit'};
  if(submit&&!node.matches('button,input[type=submit],input[type=button],[role=button]'))return {error:'bad'};
  node.click()
 }else if(request.action==='fill'||request.action==='select'){
  if(request.action==='select'){
   if(node.localName!=='select'||node.multiple)return {error:'bad'};
   const option=Array.from(node.options).find(o=>o.text.trim()===request.value&&!o.disabled);
   if(!option)return {error:'bad'};
   node.selectedIndex=option.index
  }else{
   if(node.readOnly||!node.matches('input,textarea')||
      !old.password&&!['search','text','textarea','email','tel','url','number'].includes(node.type))return {error:'bad'};
   if(node.maxLength>=0&&request.value.length>node.maxLength)return {error:'bad'};
   node.focus({preventScroll:true});
   node.value=request.value
  }
  node.dispatchEvent(new Event('input',{bubbles:true}));
  node.dispatchEvent(new Event('change',{bubbles:true}))
 }else return {error:'bad'};
 return {ok:true}
})
