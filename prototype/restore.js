'use strict';
// Taking back chosen changes of an answer (docs/41). The host decides what can
// be taken back and writes it. Here are the preview, the one decision about it
// and the line with its result. The same for this computer and a paired one:
// only `call` differs.
const restoreWhy=Object.fromEntries([
 ['shared','직접 편집 폴더의 변경은 작성자를 확인할 수 없어요.'],
 ['before mixed','누가 바꿨는지 확인할 수 없어요.'],
 ['expired','복구 사본이 만료됐어요.'],
 ['staged','스테이징한 파일이에요.'],
 ['overlap','그 뒤에 같은 줄이 바뀌었어요.'],
 ['ambiguous','되돌릴 위치를 하나로 정할 수 없어요.'],
 ['edited occupied changed','그 뒤에 파일이 바뀌었어요.'],
 ['running','실행이 끝나면 확인할 수 있어요.'],
 ['copy','안전 사본을 저장할 공간이 부족해요.'],
 ['binary encoding size special filter eol mode','이 파일 형식은 되돌릴 수 없어요.'],
 ['applying','반영이 진행 중이에요.'],
 ['busy','다른 프로그램이 파일을 사용 중이에요.'],
 ['locked','진행 중인 Git 작업이 있어요.'],
 ['level','이 프로젝트에 쓸 권한이 없어요.'],
 ['origin merge team','변경이 반영된 위치를 확인할 수 없어요.'],
 ['moved','대상 브랜치가 바뀌었어요.'],
 ['cut','중단돼 실행하지 않았어요.'],
 ['extra','선택하지 않은 커밋이 함께 있어요.'],
 ['joint','함께 반영할 작업을 기다리고 있어요.'],
 ['other','파일 복구 대상이 아니에요.'],
 ['many','변경된 파일이 너무 많아요.'],
 ['protected','표시 제한']
].flatMap(([codes,text])=>codes.split(' ').map(code=>[code,text])));
// A paired computer keeps some reasons to itself. `host` names it.
const restoreReason=(why,host='')=>restoreWhy[why]||(host?'실행 컴퓨터에서 확인하세요.':'지금은 되돌릴 수 없어요.');
// Why a commit, a push or a pull request of the main did not happen.
const gitWhy={...restoreWhy,review:'훅이 선택한 내용을 바꿨어요.',refused:'훅이나 Git이 거부했어요.',rejected:'훅이나 원격이 거부했어요.',timeout:'제한 시간 안에 끝나지 않았어요.',
 prepare:'작업 환경을 준비하지 못했어요.',fetch:'원격 브랜치에 다른 커밋이 있어요.',diverged:'원격 브랜치에 다른 커밋이 있어요.',auth:'원격 로그인을 확인하세요.',network:'원격에 연결할 수 없어요.',
 remote:'원격과 브랜치를 하나로 정할 수 없어요.',push:'커밋이 아직 원격에 없어요.',gh:'GitHub CLI를 찾을 수 없어요.',github:'GitHub 저장소가 아니에요.',absent:'원격에 반영되지 않았어요.',unknown:'원격 상태를 확인하지 못했어요.'};
// What a hook made of a commit is looked at where the commit is.
const gitReason=(why,host='')=>[gitWhy[why],(host?!gitWhy[why]||why==='review':!gitWhy[why])&&(host?'실행 컴퓨터에서 확인하세요.':'실행하지 않았어요.')].filter(Boolean).join(' ');

// Applying a restore again takes the restore itself back, and so on.
const restoreAgain=(op,ops)=>!!op.of?.op&&!restoreAgain(ops.find(x=>x.id===op.of.op)||{},ops);
// Whether what it did is still so, as far as Skiff did something about it.
const restoreStands=(op,ops)=>['done','partial'].includes(op.state)&&!ops.some(x=>x.of?.op===op.id&&x.state==='done'&&restoreStands(x,ops));
// The answer something was taken from, also over several restores.
const restoreSource=(of,ops)=>of?.op?restoreSource(ops.find(x=>x.id===of.op)?.of,ops):of?.run;
// Beside the change summary of the answer it was taken from.
function restoreLeft(ops,run){
 const mine=ops.filter(op=>op.kind==='restore'&&op.of?.run===run&&restoreStands(op,ops));
 return !mine.length?'':mine.some(op=>op.state==='partial')?'일부 복구됨':mine.reduce((n,op)=>n+op.count,0)+'곳 복구됨'
}
// Below the last row of the answer that was the last one when it was accepted,
// each once. `runs`: the run of every row that is loaded, `began` when each did,
// `older`: there are more before them.
function restorePlaces(ops,runs,own=true,began=[],older=true){
 const at=new Map();
 // A team plans and sums up in runs that have no row of their own. It stands
 // before the first answer that began later, unless an older page has it.
 const between=op=>{
  const next=began.findIndex(t=>t>op.at*1000),end=next<0?runs.length:runs[next]?runs.indexOf(runs[next]):next;
  return own&&(!older||began.slice(0,end).some(Boolean))?end-1:-1
 };
 for(const op of [...ops].reverse()){
  // One the agent prepared waits for the user, wherever its conversation is.
  // A worker in the same folder is another one.
  let i=op.after||op.state!=='preview'?runs.lastIndexOf(op.after||op.of?.run):own?runs.length-1:-1;
  if(i<0&&op.after&&op.after!==restoreSource(op.of,ops))i=between(op);
  if(i>=0)at.set(i,[...(at.get(i)||[]),op])
 }
 return at
}
// What the main did about chosen changes. Known from the remote or from the user
// is not the same as having done it.
function gitText(op,host=''){
 const p=op.parts[0]||{},name={commit:'커밋',push:'푸시',pr:'PR'}[op.kind]||'작업',id=p.commit?.slice(0,7),there=p.state==='already'||op.seen==='remote';
 const did=op.kind==='commit'?p.state==='already'?'이미 커밋됨':'커밋 완료':op.kind==='push'?there?'원격에 반영됨':'푸시 완료':!there?'PR 생성 완료':p.url?'열린 PR 있음':'원격에 반영됨';
 const word={done:did,held:op.why==='review'?'커밋 확인 필요':name+' 보류',unknown:name+' 결과 확인 필요'}[op.state]||name+' 중';
 return [word,id,p.label&&op.kind!=='commit'&&p.label,op.state==='done'&&(op.kind==='commit'?p.state!=='already'&&'파일 '+p.files+'개':op.kind==='push'&&!there&&op.count&&'커밋 '+op.count+'개'),
  (op.seen==='user'||op.accepted)&&op.state==='done'&&'직접 확인함',p.land==='done'&&'로컬 반영됨',p.url&&'#'+p.url.split('/').pop(),op.state==='held'&&gitReason(op.why,host)].filter(Boolean).join(' · ')
}
function restoreText(op,{host='',again=false}={}){
 if(op.kind!=='restore')return gitText(op,host);
 if(op.state==='preview')return op.ready!==false?'되돌리기 '+op.count+'곳 준비됨':op.why?'되돌리기 보류 · '+restoreReason(op.why,host):'이미 복구됨';
 const verb=again?'다시 적용':'복구';
 const word={done:verb+' 완료',already:again?'이미 적용됨':'이미 복구됨',held:'보류',unknown:'확인 필요',skipped:'실행 안 함',ready:op.state==='prepared'?'후보 준비됨':'반영 대기'};
 const why=['held','partial'].includes(op.state)?restoreReason(op.why,host):op.state==='unknown'&&host?restoreReason('',host):'';
 return [...op.parts.map(p=>(op.parts.length>1?p.name+' ':'')+(word[p.state]||verb+' 중')),op.state==='done'&&op.count+'곳',
  op.parts.some(p=>p.kept)&&'밀려난 파일 보관됨',op.parts.some(p=>p.remote&&['done','ready'].includes(p.state))&&'원격 미반영',why].filter(Boolean).join(' · ')
}
// `host` names the computer when it is another one: files that were kept and
// what became of a cut write are looked at there. `tail` names the conversation.
function restoreRow(op,{host='',again=false,stands=true,tail=''}={}){
 const at=(name,label)=>btn('restore:'+name+':'+op.id+tail,label,'softBtn');
 const git=op.kind!=='restore',what=git?{commit:'커밋',push:'푸시',pr:'PR'}[op.kind]||'작업':again?'다시 적용':'복구';
 return '<div class="traceRow restoreRow" data-key="restore-'+esc(op.id)+'" role="group" aria-label="'+what+' 결과"><span class="grow'+(['held','partial','unknown'].includes(op.state)||op.state==='preview'&&op.ready===false&&op.why?' gold':'')+'">'+
  esc(restoreText(op,{host,again}))+'</span>'+
  (git?(op.parts.some(p=>p.tree)?at('compare','변경 보기'):'')+(!host&&op.parts.some(p=>p.pass)?at('proceed','이대로 진행'):'')+(op.parts.some(p=>p.url)?at('link','주소 복사'):'')+(op.parts.some(p=>p.land==='open')?at('land','반영'):'')+'</div>':
  (op.state==='preview'?at('review','되돌리기 검토'):'')+
  (!host&&(op.state==='unknown'||op.parts.some(p=>p.kept))?at('check','결과 확인'):'')+
  (['waiting','prepared'].includes(op.state)&&op.parts.some(p=>p.apply)?at('land','반영'):'')+
  (op.again&&stands?at('again',again?'다시 되돌리기':'다시 적용'):'')+'</div>')
}
// Requests to the main about chosen changes. The host makes the text of the
// change from the selection, not from these words.
const restoreAsks={commit:['커밋 요청','선택한 변경을 커밋해 줘.'],push:['푸시 요청','선택한 변경을 푸시해 줘.'],pr:['PR 요청','선택한 변경으로 PR을 만들어 줘.']};

const restores=(()=>{
 const known=new Map(),asking=new Map(),lost=new Map(),stamps=new Map(),mine=new Set();
 let open=null;
 // Whether the host has done it is not known then. The rest of that message is for the log.
 const words=e=>/^remote_offline:/.test(e?.message??e)?'연결이 끊겨 결과를 받지 못했어요.':String(e?.message??e);
 // A worker in the folder of its main has its records there.
 function local(s){
  const o=places.main(s)||s;
  return {key:o.uid,s,call:a=>localHost().command('restore',{session:o.uid,project:s.localId,...a}),applies:()=>applyDialog.local(o)}
 }
 const paired=r=>({key:r.key,room:r,host:r.host,call:a=>remoteUI.restoreCall(r,a),applies:()=>remoteUI.applies(r)});
 // `s` as the review has it: a conversation here, or one with its `peer`.
 const of=s=>s.peer?paired(s.peer):local(s);
 // The conversation that has the records of this one.
 const keyOf=s=>s.peer?s.peer.key:(places.main(s)||s).uid;
 const able=s=>s.peer?remoteUI.reviewable(s.peer)&&remoteUI.restores(s.peer.peer):hostQueue.restores()&&!!s.provider&&!!s.localId;
 const list=key=>known.get(key)?.ops||[];
 // A read that failed is not repeated with every redraw.
 const waits=key=>asking.has(key)||Date.now()-(lost.get(key)||0)<5000;

 async function load(to){
  const job=asking.get(to.key);
  if(job){job.more=true;return}
  const now={more:false};asking.set(to.key,now);
  try{
   do{
    now.more=false;
    const {ops,followups=[]}=await to.call({action:'status'});
    put(to,ops,followups)
   }while(now.more);
   lost.delete(to.key);return true
  }catch(e){
   lost.set(to.key,Date.now());
   // It may not be read here any more.
   if(to.room&&!String(e?.message??e).startsWith('remote_offline:'))known.delete(to.key);
   console.info('restore',String(e?.message??e))
  }finally{asking.delete(to.key)}
 }
 function put(to,ops,followups=known.get(to.key)?.followups||[]){
  const old=known.get(to.key)||{ops:[],followups:[]},next={ops,followups};
  const same=JSON.stringify(next)===JSON.stringify(old);
  known.set(to.key,next);
  if(same)return;
  // The row is out of sight behind a review, so its own window says it as well.
  for(const op of ops)if(mine.has(op.id)&&!['preview','running'].includes(op.state)){mine.delete(op.id);toast(restoreText(op,{host:to.host,again:restoreAgain(op,ops)}))}
  if(to.room){remoteUI.restored(to.key);reviewView.refreshPeer(to.key)}
  else{
   const s=cur();
   if(s?.provider&&keyOf(s)===to.key)hostQueue.redraw(s);
   reviewView.refresh(to.s.localId)
  }
 }
 const one=(to,op)=>put(to,[op,...list(to.key).filter(x=>x.id!==op.id)]);
 // The host said that something about this conversation changed.
 function event(uid){
  const s=state.sessions.find(s=>s.uid===uid&&!s.deleted);
  if(s&&able(s)&&(known.has(uid)||asking.has(uid)||lost.has(uid)))load(local(s))
 }
 // Paired conversations hear of it with what they read anyway.
 function sync(r){
  const {key,changes}=r;
  if(changes===undefined||stamps.get(key)===changes||!able({peer:r})||waits(key))return;
  return load(paired(r)).then(ok=>{if(ok)stamps.set(key,changes);else stamps.delete(key)})
 }

 const row=(op,ops,more)=>['restore-'+op.id,restoreRow(op,{again:restoreAgain(op,ops),stands:restoreStands(op,ops),...more})];
 // Rows by the place they follow. Read once for each pass over the transcript.
 function rows(s,runs,began,older){
  if(!able(s))return new Map();
  const key=keyOf(s);
  if(!s.peer&&!known.has(key)&&!waits(key))load(local(s));
  const ops=list(key),more=s.peer?{host:s.peer.host}:{tail:':'+s.uid};
  return new Map([...restorePlaces(ops,runs,!!s.peer||key===s.uid,began,older)].map(([i,all])=>[i,all.map(op=>row(op,ops,more))]))
 }
 // In the change summary of an answer that is over. `record`: the host has one
 // of it, which says what changed.
 function head(s,run,record){
  if(!record||!run||String(run).startsWith('message-')||!able(s))return '';
  const key=keyOf(s),left=restoreLeft(list(key),run);
  const state=known.get(key)?.followups.find(item=>item.run===run)?.state;
  const label={checking:'메인 검증 중',applying:'반영 중',applied:'자동 반영 완료',held:'반영 보류',ready:'반영 대기',left:'반영 후 변경 있음'}[state];
  const note=[label,left].filter(Boolean).join(' · ');
  return (note?'<span class="fg3">'+esc(note)+'</span>':'')+btn('review:run:'+run+(s.peer?'':':'+s.uid),'변경 검토','flatBtn')
 }

 const shown=o=>open===o&&dialog.open&&ui.modal==='restore';
 // `pick`: ids of blocks, all of them, or nothing for a preview that is there
 // already. `more`: what to do once it is accepted, and where to ask instead.
 async function show(to,of,pick,more={}){
  const ops=list(to.key),run=restoreSource(of,ops),fix=()=>reviewView.act('fixRun:'+run+(to.room?'':':'+to.key));
  const o=open={to,of,pick,id:more.id||crypto.randomUUID(),again:!!of?.op&&!restoreAgain(ops.find(x=>x.id===of.op)||{},ops),...(run?{fix}:{}),...more};
  frame(o,'<p class="small" role="status">변경 내용을 읽는 중…</p>');
  return look(o)
 }
 async function look(o,note=''){
  try{
   // A paired computer does not say what else "all" would be. What cannot be
   // done is named as well, or the rest would look like all of it.
   if(o.pick==='all'&&o.to.room){
    const all=await o.to.call({action:'blocks',of:o.of}),off=all.files.filter(f=>!f.blocks.length),why=[...new Set(off.map(f=>restoreReason(f.why,o.to.host)))].join(' ');
    const ids=[...new Set(all.files.flatMap(f=>f.blocks).map(b=>b.id))];
    if(!ids.length)throw Error(all.why||!off.length?restoreReason(all.why,o.to.host):why);
    if(off.length)note='파일 '+off.length+'개 제외 · '+why;
    o.pick=ids
   }
   const view=await o.to.call({action:'preview',id:o.id,...(o.pick?{of:o.of,pick:o.pick}:{})});
   if(!shown(o))return;
   o.view=view;o.note=note;draw(o)
  }catch(e){if(shown(o))frame(o,'<p class="small gold" role="alert">'+esc(words(e))+'</p>')}
 }
 // The close button has the focus each time, so Enter never decides.
 function frame(o,body){
  modal('restore',o.again?'다시 적용':'선택 되돌리기',body,true);
  dialog.querySelector('[data-go="close"]')?.focus({preventScroll:true})
 }
 const gone=o=>o.again?'이미 적용됨':'이미 복구됨';
 // The name Skiff gave the branch of its own folder says nothing (places.js).
 const own=p=>p.branch?.startsWith('skiff/')?['독립 작업',p.target].filter(Boolean).join(' · '):p.branch;
 const rowsOf=text=>reviewRows({text},false,true);
 const lines=text=>text?'<div class="rvCode">'+reviewCode(rowsOf(text).rows,false)+'</div>':'';
 // The diffs of a file with their labels, and the side that is the file of now.
 // Held: what was chosen, of which neither side is, and what is there instead.
 const texts=(o,f)=>[['',f.text,'a'],[o.again?'다시 적용할 내용':'되돌릴 내용',f.sides?.undo],['그 뒤에 바뀐 내용',f.sides?.since,'b']].filter(([,text])=>text);
 const filesOf=(p,files,diffs)=>files.map(f=>({project:p.project,route:p.route,path:f.path,closed:f.why==='protected',diffs:diffs(f)}));
 function fileHtml(o,f){
  const off=f.blocks.filter(b=>b.state==='already').length,why=new Map();
  for(const b of f.blocks)if(b.why)why.set(b.why,(why.get(b.why)||0)+1);
  const notes=off?[(off<f.blocks.length?off+'곳 ':'')+gone(o)]:[];
  if(f.why)notes.push(restoreReason(f.why,o.to.host));
  else for(const [code,n] of why)notes.push((f.blocks.length>1?n+'곳 · ':'')+restoreReason(code,o.to.host));
  // What this does to the file, not what the answer did.
  const does=off===f.blocks.length||f.why||why.size?'':{added:'파일 삭제',deleted:'파일 복원'}[f.kind];
  return '<article class="restoreFile"><header class="row"><span class="rvName cut">'+reviewView.pathHtml(f.path)+'</span>'+(does?'<small>'+does+'</small>':'')+'</header>'+
   (notes.length?'<p class="small'+(f.why||why.size?' gold':'')+'">'+esc(notes.join(' · '))+'</p>':'')+
   each(texts(o,f),([label,text])=>(label?'<p class="small">'+label+'</p>':'')+lines(text))+'</article>'
 }
 // The file at `el` in one of the two dialogs, for editors.js: the diff `el` is
 // in, or for a name the one that has the file of now.
 function file(el){
  const o=open,article=el.closest('.restoreFile'),code=el.closest('.rvCode');
  if(!o?.files||!article||ui.modal!==(o.op?'restoreCheck':'restore'))return null;
  const f=o.files[$$('.restoreFile',dialog).indexOf(article)];
  if(!f||f.closed)return null;
  const [,text,now]=(code?f.diffs[$$('.rvCode',article).indexOf(code)]:f.diffs.find(d=>d[2])||f.diffs[0])||[];
  return {project:f.project,path:f.path,peer:!!o.to.room,worker:o.to.s&&f.route==='files'&&f.project===o.to.s.localId?places.tree(o.to.s):'',patch:text?rowsOf(text):null,now:now||'a'}
 }
 const held=v=>v.parts.some(p=>p.why||p.files.some(f=>f.why||f.blocks.some(b=>b.why)));
 function draw(o){
  const v=o.view,files=v.parts.every(p=>p.route==='files'),commits=v.parts.every(p=>p.route==='commit'),n=v.count;
  o.files=v.parts.flatMap(p=>filesOf(p,p.files,f=>texts(o,f)));
  frame(o,(o.note?'<p class="small gold" role="status">'+esc(o.note)+'</p>':'')+each(v.parts,p=>'<section class="repoEntry restorePart" aria-label="'+esc(p.name)+'"><div class="row"><b class="cut">'+esc(p.name)+'</b><small class="fg3 cut" title="'+esc(p.branch||'')+'">'+
    esc([o.to.host,p.route==='commit'?p.target:own(p)].filter(Boolean).join(' · '))+'</small></div>'+
    (p.why?'<p class="small gold">'+esc(restoreReason(p.why,o.to.host))+'</p>':'')+(p.remote?'<p class="small">원격에 있는 변경은 그대로 남아요.</p>':'')+each(p.files,f=>fileHtml(o,f))+'</section>')+
   (v.parts.length?'':'<p class="fg3">되돌릴 변경이 없습니다.</p>')+
   '<div class="row wrap restoreFoot"><span class="grow"></span>'+
   (!v.ready?(v.independent?.length?btn('restore:some','가능한 '+v.independent.length+'곳만 선택','softBtn'):'')+(o.fix&&held(v)?btn('restore:fix','수정 요청','softBtn'):''):
    !n?'':files?btn('restore:go:files','선택 '+n+'곳 '+(o.again?'다시 적용':'되돌리기'),'primary act'):
    (commits?btn('restore:go:prepare','후보만 준비','softBtn'):'')+btn('restore:go:commit',o.again?'커밋으로 다시 적용':'복구 커밋으로 로컬 반영','primary act'))+'</div>')
 }
 async function decide(o,way){
  if(!o?.view?.ready||o.busy||!shown(o))return;
  const buttons=[...dialog.querySelectorAll('[data-go^="restore:"]')],enable=on=>{for(const b of buttons)b.disabled=!on};
  o.busy=true;enable(false);
  try{
   // The id makes it one restore, also when an answer is lost and it is sent again.
   const op=await o.to.call({action:'apply',id:o.id,version:o.view.version,way});
   if(op.state==='preview'){
    // Somebody works there. It still holds once that is over.
    if(shown(o)){o.note=restoreReason(op.why||'running',o.to.host);draw(o)}
   }else if(op.state==='stale'){
    const note=restoreReason(op.why||'changed',o.to.host);
    if(!o.pick){if(shown(o))closeModal();toast(note);return void load(o.to)}
    o.id=crypto.randomUUID();
    if(shown(o))await look(o,note)
   }else{
    mine.add(op.id);
    if(shown(o))closeModal();
    o.done?.();one(o.to,op);load(o.to)
   }
  }catch(e){toast(words(e))}finally{o.busy=false;enable(true)}
 }

 // What a restore left that only the user can judge: files that were not
 // known when it stopped, and those somebody had changed in between.
 async function check(to,op){
  const here=recoverHere();
  if(op.state==='unknown'){op=await to.call({action:'check',id:op.id});one(to,op)}
  const left=op.parts.filter(p=>p.state==='unknown'||p.kept);
  if(!left.length)return toast(restoreText(op,{again:restoreAgain(op,list(to.key))}));
  // Every file nobody can explain, with the one that was moved aside for it.
  // Without the folder there is nothing to show, but an answer all the same.
  const kept=new Map(),lost=new Map();
  for(const p of left)kept.set(p.n,(await to.call({action:'kept',id:op.id,n:p.n}).catch(e=>{
   if(p.state!=='unknown')throw e;
   lost.set(p.n,words(e));return {files:[]}
  })).files);
  if(!here())return;
  open={to,op,files:left.flatMap(p=>filesOf(p,kept.get(p.n),f=>f.text?[['',f.text,'b']]:[]))};
  modal('restoreCheck','복구 결과 확인',each(left,p=>'<section class="repoEntry restorePart" aria-label="'+esc(p.name)+'"><div class="row"><b class="cut">'+esc(p.name)+'</b><small class="gold">'+(p.state==='unknown'?'확인 필요':'밀려난 파일 보관됨')+'</small></div>'+
   (p.why?'<p class="small">'+esc(restoreReason(p.why))+'</p>':'')+(lost.has(p.n)?'<p class="small gold" role="alert">'+esc(lost.get(p.n))+'</p>':'')+
   each(kept.get(p.n),f=>'<article class="restoreFile"><header class="row"><span class="rvName cut">'+reviewView.pathHtml(f.path)+'</span><small>'+(f.old===false?'현재 파일':'보관된 파일 → 현재 파일')+'</small></header>'+(lines(f.text)||(f.old===false?'':'<p class="small">내용 차이가 없습니다.</p>'))+'</article>')+
   '<div class="row">'+btn('restore:settle:'+p.n,'확인함','softBtn end',left.length>1?p.name+' 확인함':'')+'</div></section>'),true);
  dialog.querySelector('[data-go="close"]')?.focus({preventScroll:true})
 }
 async function settle(n){
  const o=open;
  if(!o?.op||o.busy||ui.modal!=='restoreCheck')return;
  o.busy=true;
  try{
   const op=await o.to.call({action:'resolve',id:o.op.id,n:+n});
   one(o.to,op);
   if(open!==o||ui.modal!=='restoreCheck')return;
   closeModal();
   if(op.parts.some(p=>p.state==='unknown'||p.kept))await check(o.to,op)
  }finally{o.busy=false}
 }

 // A draft for the main with the selection in it. Nothing is written before it
 // is sent, and what was in the field comes back afterwards (recovery.js).
 async function request(s,groups,want){
  const [name,text]=restoreAsks[want],room=s.peer;
  try{
   if(room?!remoteUI.free(room):!recovery.free(s))return;
   const refs=await pickedRefs.make(room?pickedRefs.to(room):{key:s.uid,s},groups.map(source=>({kind:'change',source:{...source,want}})));
   if(room)remoteUI.ask(room,name,text,refs);
   else if(state.sessions.includes(s)&&!s.deleted)recovery.ask(s,name,text,refs)
  }catch(e){toast(words(e))}
 }

 // `uid` is the conversation the row was drawn for, nothing for a paired one.
 async function action(op,id,uid){
  if(op==='go')return decide(open,id);
  if(op==='some'){if(open?.view&&shown(open)){Object.assign(open,{id:crypto.randomUUID(),pick:open.view.independent});return look(open)}return}
  if(op==='fix'){const {fix}=open||{};closeModal();return fix?.()}
  try{
   if(op==='settle')return await settle(id);
   const s=uid?state.sessions.find(t=>t.uid===uid):remoteUI.current()&&{peer:remoteUI.current()},to=s&&of(s),it=to&&list(to.key).find(x=>x.id===id);
   if(!it)return;
   if(op==='review')return await show(to,it.of,null,{id});
   if(op==='again')return await show(to,{op:id},'all');
   if(op==='link'){await navigator.clipboard.writeText(it.parts.find(p=>p.url).url);return toast('PR 주소를 복사했어요.')}
   if(op==='compare'){const p=it.parts.find(p=>p.tree);return gitView.between(p.project,{from:p.tree,to:p.commit},'훅이 바꾼 내용')}
   // The very commit that is on screen: the host refuses any other.
   if(op==='proceed'){const p=it.parts.find(p=>p.pass);if(p)one(to,await to.call({action:'proceed',id,commit:p.commit}));return}
   if(op==='land')return await applyDialog.show(to.applies());
   if(op==='check')return await check(to,it)
  }catch(e){toast(words(e))}
 }
 return {of,able,rows,head,event,sync,show,request,file,action}
})();
if(typeof module!=='undefined'&&module.exports)module.exports={restoreReason,gitReason,restoreLeft,restorePlaces,restoreText,restoreRow,restores};
