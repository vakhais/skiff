'use strict';
// Only render replies. Markdown never receives the ability to create app actions,
// navigate the webview, or fetch a remote resource.
const renderReply=(()=>{
 const cache=new WeakMap();
 const md=markdownit({html:false,breaks:true,linkify:false,maxNesting:24});
 const rules=md.renderer.rules;
 // File references are text disclosures only. Neither the path nor the label
 // may become an href, an editor command, a fetch, or an app action.
 const validate=md.validateLink;
 md.validateLink=url=>validate(url)||/^file:\/{3}/i.test(url)||/^[a-z]:[\\/]/i.test(url);
 const fileName=raw=>{
  if(!raw||raw.length>2048||/^(?!file:|[a-z]:[\\/])[a-z][\w+.-]*:|^\/\/|[?<>]/i.test(raw))return;
  let path;
  try{path=decodeURIComponent(raw).replace(/\\/g,'/').replace(/^file:\/\/\//i,'/')}catch{return}
  if(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069<>]/.test(path))return;
  const found=/(?:^|\/)([^/:#?]+\.[a-z0-9][\w-]{0,15})(?:(?::|#L?)(\d{1,8})(?:[-:]L?(\d{1,8}))?)?$/i.exec(path);
  if(!found||!path.includes('/')&&!found[2])return;
  return found[1]+(found[2]?':'+found[2]+(found[3]?'–'+found[3]:''):'')
 };
 const file=(path,name)=>'<button class="mdPath" type="button" title="'+esc(path)+'" aria-expanded="false">'+ic('FileCode2',13)+
  '<span>'+esc(name)+'</span><span>'+esc(path)+'</span></button>';
 const inline=rules.code_inline;
 rules.code_inline=(tokens,i,...rest)=>{
  const value=tokens[i].content,name=fileName(value);
  return name?file(value,name):inline(tokens,i,...rest)
 };
 md.core.ruler.after('inline','compact_references',state=>{
  for(const line of state.tokens){
   const items=line.children;
   if(!items)continue;
   for(let i=0;i<items.length-2;i++){
    const t=items[i],label=items[i+1];
    if(t.type!=='link_open'||items[i+2].type!=='link_close'||!['text','code_inline'].includes(label.type))continue;
    const path=t.attrGet('href'),short=fileName(path);
    if(!short)continue;
    const shown=label.content.trim();
    t.type='file_ref';t.nesting=0;
    t.content=file(path,short);
    if(!shown||shown===short||shown===short.split(':')[0]||shown===path||fileName(shown))label.type='skip_ref';
    else t.content+=' ';
    items[i+2].type='skip_ref'
   }
  }
 });
 rules.file_ref=(tokens,i)=>tokens[i].content;
 rules.skip_ref=()=>'';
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
  const hint=progress!==null&&m.streaming&&!m.startupRetry?.waiting&&!m.open?.size&&!m.activity?.some(a=>a.kind&&!a.status)?progress||m.activityHint:'';
  const line=hint?'<div class="row turnActivity" role="status">'+ic('Activity',13)+'<span class="cut">'+esc(hint)+'</span></div>':'';
  if(m.streaming&&!m.streamed)return line?'<div data-stream>'+line+'</div>':'<span hidden data-stream></span>';
  const raw=String(m.text||'');
  if(m.error)return '<p>'+esc(raw)+'</p>';
  const old=cache.get(m);
  if(old&&old.raw===raw&&!m.streaming)return old.html;
  let content;
  try{if(raw.length<=(m.streaming?32000:256000))content=md.render(raw,{streaming:m.streaming})}catch{}
  const html='<div class="markdown"'+(m.streaming?' data-stream':'')+'>'+(content??'<p class="plainReply">'+esc(raw)+'</p>')+'</div>';
  if(line)return '<div data-stream>'+html.replace(' data-stream','')+line+'</div>';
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
