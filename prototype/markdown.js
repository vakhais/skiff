'use strict';
// Only render replies. Markdown never receives the ability to create app actions,
// navigate the webview, or fetch a remote resource.
const renderReply=(()=>{
 const cache=new WeakMap();
 const md=markdownit({html:false,breaks:true,linkify:false,maxNesting:24});
 const rules=md.renderer.rules;
 rules.image=(tokens,i)=>esc(tokens[i].content||'이미지');
 rules.link_open=(tokens,i,opts,env)=>{env.href=tokens[i].attrGet('href');return '<span class="mdLink">'};
 rules.link_close=(tokens,i,opts,env)=>{
  const href=env.href;
  return '</span>'+(href&&tokens[i-1].content!==href?' <span class="mdAddress">'+esc(href)+'</span>':'')
 };
 rules.table_open=()=>'<div class="mdTable" tabindex="0"><table>';
 rules.table_close=()=>'</table></div>';
 rules.fence=rules.code_block=(tokens,i,opts,env)=>{
  const token=tokens[i],raw=token.content;
  const lang=token.info.trim().split(/\s+/)[0].slice(0,32);
  let code=esc(raw);
  if(!env.streaming&&lang&&raw.length<=32000&&hljs.getLanguage(lang)){
   try{code=hljs.highlight(raw,{language:lang,ignoreIllegals:true}).value}catch{}
  }
  return '<div class="mdCode"><div class="row mdTools"><span class="cut">'+esc(lang)+'</span>'+
   btn('wrapCode',ic('AlignLeft',14),'flatIc end','코드 줄바꿈','aria-pressed="false"')+
   btn('copyCode',ic('Copy',14),'flatIc','코드 복사')+'</div><pre tabindex="0"><code>'+code+'</code></pre></div>'
 };
 return (m,progress)=>{
  // Keep a replaceable stream target without inventing an assistant message.
  if(m.streaming&&!m.streamed)return progress
   ? '<small data-stream role="status" class="muted">'+esc(progress)+'</small>'
   : '<span hidden data-stream></span>';
  const raw=String(m.text||'');
  if(m.error)return '<p>'+esc(raw)+'</p>';
  const old=cache.get(m);
  if(old&&old.raw===raw&&!m.streaming)return old.html;
  let content;
  try{if(raw.length<=(m.streaming?32000:256000))content=md.render(raw,{streaming:m.streaming})}catch{}
  const html='<div class="markdown"'+(m.streaming?' data-stream':'')+'>'+(content??'<p class="plainReply">'+esc(raw)+'</p>')+'</div>';
  if(!m.streaming)cache.set(m,{raw,html});
  return html
 }
})();
async function codeAction(button){
 const block=button.closest('.mdCode');
 if(!block)return;
 if(button.dataset.go==='wrapCode'){
  button.setAttribute('aria-pressed',String(block.classList.toggle('wrapped')));
  return
 }
 try{
  await navigator.clipboard.writeText(block.querySelector('code').textContent);
  toast('코드를 복사했어요.')
 }catch{toast('복사 권한을 확인해 주세요.')}
}
