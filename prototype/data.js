'use strict';
// All sessions and resources are local examples. No live credentials, providers or requests.
const $ = (q, el=document) => el.querySelector(q);
const $$ = (q, el=document) => Array.from(el.querySelectorAll(q));
const esc = v => String(v ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const each = (list, fn) => list.map(fn).join('');
const ic = (id, n=16, c='') => `<svg class="ic ${c}" width="${n}" height="${n}" viewBox="0 0 24 24" aria-hidden="true">${glyphs[id] || glyphs.Circle}</svg>`;
const btn = (go, html, cls='', title='', attrs='') => `<button type="button" data-go="${esc(go)}" class="${cls}" ${title?`title="${esc(title)}" aria-label="${esc(title)}"`:''} ${attrs}>${html}</button>`;
const ib = (go, ico, title, cls='', size=16) => btn(go,ic(ico,size),'icon '+cls,title);
const badge = (t,c='')=>`<span class="badge ${c}">${t}</span>`;
const dot = (c='good') => `<i class="dot ${c}"></i>`;
const selected = b => b?' selected':'';
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const now = ()=>new Date().toLocaleTimeString('ko-KR',{hour12:false,hour:'2-digit',minute:'2-digit'});
const hosts = ['Company PC','MacBook Pro','Home PC'];
const projects = ['Harbor','Skiff'];
const repos = [['harbor.api','harbor.front','harbor.db'],['skiff.app','skiff.core']];
const models = ['agy','Claude Code','Codex'];
const modes = ['대화','워커 흐름','브라우저 분할','변경 검토','워커 대화','대화 집중'];
const layoutIcons = ['PanelLeft','LayoutGrid','Columns2','GitBranch','MessageSquare','PanelRightClose'];
const toolNames = ['작업','Git','브라우저','터미널','DB','파일'];
const toolIcons = ['ListChecks','GitBranch','Globe','SquareTerminal','Database','Files'];
const themes = [
 ['바이올렛','dark','15151f 191a26 1e1e2f 101119 f0f0fa a9abc2 b79aff 8459ed ffffff 64dca2 ff8d9f f4c375 85caff'],
 ['그래파이트','dark','18191b 202124 26272a 141516 f1f2f4 b5b8be d2d6dd e3e6eb 202124 7cd8a0 ff9494 e4c17a 93caff'],
 ['오션','dark','0e1d2a 132635 193144 0c1822 e0effa a3bcd0 7cc4ff 58aff5 0a2135 73dcba ff9a99 f2c982 9cd8ff'],
 ['포레스트','dark','101e1c 182924 1b302b 0b1916 e6f5ed a7c1b6 73d7ac 67c69e 0a271c 80e8a9 ff9a91 f2ce8a 91cfef'],
 ['샌드','light','fcf8f0 f4efe5 ece6d9 f6f2e9 362f2a 64584b 883b22 a04424 ffffff 246c4e b03436 875310 225b8b'],
 ['페이퍼','light','ffffff f3f4f7 f5f6f8 f6f8fb 181c25 5d6677 4b66a8 375190 ffffff 1e7e57 c03d3d 8d5f11 2b5ca8'],
 ['오로라','dark','131f24 182429 1c2c31 101a1f e4f0ef a0b4b6 94e1cc 8edcc7 133d38 86dcc2 f6998a edc78b 9ac6ec']
];
// Append-only IDs preserve legacy JSON and saved theme indexes.
const slateId=themes.length;
const accents=[
 ['슬레이트','8294C4','A3B4DF','202739','11151E 0C0E15 0D1017 0A0D13 EDF0F7 8C96AA 8294C4 8294C4 0B0E14 72B394 DC7B7B D4B071 7B9DBB'],
 ['티타늄','C7CCD6','E4E7EE','262930','151618 0E0F10 101112 0D0E10 F1F2F4 8E929B C7CCD6 C7CCD6 101113 74B596 DC7E7E D4B274 8DA7C4'],
 ['더스크','A99AD1','C6BAE8','2B243D','181423 110E18 130F1B 0E0B15 F1EEF8 948BA9 A99AD1 A99AD1 120E1A 78BC9D E2828B DBB576 8CA8D8'],
 ['코퍼','CC9E7D','E1BAA0','322921','1A1612 13100D 15120E 100D0A F3EDE6 9A8E82 CC9E7D CC9E7D 14100C 7EB894 E07E77 E0B56E 8AA6BE'],
 ['차콜','99ACD2','BBCAEA','303236','202123 171819 202123 18191B EAEAEC A0A4AF 99ACD2 99ACD2 171819 83C6A0 EF928E E6B978 90B5D7'],
 ['뉴트럴','8294C4','A3B4DF','2B2B2D','181818 111112 111112 131314 ECECED A2A2A7 8294C4 8294C4 111112 6FBF94 E27D7D D9A956 7B9DBB']
];
const neutralId=slateId+4;
for(const [name,,,,colors] of accents)themes.push([name,'dark',colors]);
const surfacePalettes={
 5:{rail:'#ECEEF2',insp:'#F6F7F9',user:'#EEF1F7',comp:'#FFFFFF',compHead:'#F7F8FB',hover:'rgba(20,28,45,0.05)',elev:'rgba(20,28,45,0.038)',border:'#E1E4EC',borderSub:'#ECEEF4',borderStrong:'#CBD1DF',fg2:'#4C5566',fg3:'#5C6573',fg4:'#9AA3B4',sendBg:'#181D29',sendFg:'#FFFFFF',sendHover:'#2C3448',topLight:'rgba(255,255,255,0.92)',shadowComp:'0 8px 24px rgba(18,25,42,0.09), 0 1px 3px rgba(18,25,42,0.06)',synKw:'#435D9E',synVar:'#8C5C14',synStr:'#1C7551',synOp:'#6E788A',synFn:'#232A38',synDel:'#B03636'},
 [slateId]:{rail:'#080A0F',insp:'#0D1017',user:'#1C2230',comp:'#151A25',compHead:'#10141D',hover:'rgba(180,198,238,0.055)',elev:'rgba(180,198,238,0.048)',border:'#1D2330',borderSub:'#161B26',borderStrong:'#2C3447',fg2:'#A7B1C3',fg3:'#828B9E',fg4:'#4E576A',sendBg:'#E4E9F4',sendFg:'#0D1017',sendHover:'#FFFFFF',topLight:'rgba(255,255,255,0.055)',shadowComp:'0 12px 32px rgba(0,0,0,0.44)',synKw:'#98A9D9',synVar:'#D4B584',synStr:'#8AC4A6',synOp:'#7C879C',synFn:'#CDD6E6',synDel:'#DE9595'},
 [slateId+1]:{rail:'#09090A',insp:'#101113',user:'#222428',comp:'#1A1C20',compHead:'#141519',hover:'rgba(255,255,255,0.055)',elev:'rgba(255,255,255,0.042)',border:'#24262B',borderSub:'#1C1E22',borderStrong:'#363941',fg2:'#ACAFB8',fg3:'#8B9097',fg4:'#52565F',sendBg:'#ECEEF2',sendFg:'#101113',sendHover:'#FFFFFF',topLight:'rgba(255,255,255,0.06)',shadowComp:'0 12px 32px rgba(0,0,0,0.48)',synKw:'#B5BCC9',synVar:'#D6BA8A',synStr:'#8AC4A7',synOp:'#828791',synFn:'#DCE0E7',synDel:'#DF9999'},
 [slateId+2]:{rail:'#0B0910',insp:'#120F1A',user:'#262038',comp:'#1D182B',compHead:'#161221',hover:'rgba(196,182,240,0.065)',elev:'rgba(196,182,240,0.052)',border:'#29223A',borderSub:'#1F1A2D',borderStrong:'#3C3254',fg2:'#B3ABC7',fg3:'#9189A5',fg4:'#58506B',sendBg:'#BDB0E2',sendFg:'#120E1A',sendHover:'#D4CAF0',topLight:'rgba(225,212,255,0.065)',shadowComp:'0 12px 34px rgba(6,4,12,0.54)',synKw:'#B8A8E2',synVar:'#DDBB88',synStr:'#8EC9AE',synOp:'#8B82A3',synFn:'#DDD7ED',synDel:'#E39AA0'},
 [slateId+3]:{rail:'#0D0B09',insp:'#14110E',user:'#29221B',comp:'#201B16',compHead:'#181410',hover:'rgba(235,206,178,0.06)',elev:'rgba(235,206,178,0.05)',border:'#2E261F',borderSub:'#231D17',borderStrong:'#43372C',fg2:'#B9ADA1',fg3:'#988D81',fg4:'#5C5248',sendBg:'#D9AD8D',sendFg:'#14100C',sendHover:'#EAC6AB',topLight:'rgba(255,232,210,0.06)',shadowComp:'0 12px 34px rgba(8,5,3,0.55)',synKw:'#D9AC8C',synVar:'#DFC08A',synStr:'#93C4A3',synOp:'#8F8276',synFn:'#E5DCD2',synDel:'#E49993'},
 [neutralId]:{rail:'#171819',insp:'#1B1C1E',user:'#303134',comp:'#2A2B2E',compHead:'#2A2B2E',hover:'rgba(255,255,255,0.055)',elev:'rgba(255,255,255,0.045)',border:'#2E3033',borderSub:'#282A2C',borderStrong:'#424448',fg2:'#C4C7CF',fg3:'#A0A4AF',fg4:'#8E939D',sendBg:'#EAEAEC',sendFg:'#171819',sendHover:'#FFFFFF',topLight:'rgba(255,255,255,0.05)',shadowComp:'none'},
 [neutralId+1]:{rail:'#0C0C0D',insp:'#151516',user:'#262628',comp:'#1F1F20',compHead:'#1A1A1B',hover:'rgba(255,255,255,0.05)',elev:'rgba(255,255,255,0.045)',border:'#2A2A2C',borderSub:'#212123',borderStrong:'#3A3A3D',fg2:'#B4B4B8',fg3:'#A2A2A7',fg4:'#8C8C92',sendBg:'#ECECED',sendFg:'#111112',sendHover:'#FFFFFF',topLight:'rgba(255,255,255,0.055)',shadowComp:'0 12px 32px rgba(0,0,0,0.44)',synKw:'#98A9D9',synVar:'#D4B584',synStr:'#8AC4A6',synOp:'#8A8A90',synFn:'#DCDCDF',synDel:'#DE9595'}
};
const variables = ['base','surface','bar','code','fg','dim','tone','action','on','ok','err','warn','blue'];
const auroraId=themes.findIndex(t=>t[0]==='오로라');
const defaultTheme = {id:neutralId,accent:'',font:'기본',size:14,density:'보통',radius:5,opacity:100,blur:false,bg:false,scenery:false};
const defaultKeys = {search:'Ctrl+K',commands:'Ctrl+Shift+P',parent:'Alt+ArrowUp',term:'Ctrl+Backquote',mark:'Ctrl+Shift+M',inbox:'Ctrl+Shift+A',...Object.fromEntries(Array.from({length:9},(_,i)=>['slot'+i,'Ctrl+'+(i+1)]))};
const keyNames = {search:'통합 검색',commands:'명령 팔레트',parent:'상위 대화로 돌아가기',term:'터미널',mark:'브라우저 마킹',inbox:'확인할 대화',...Object.fromEntries(Array.from({length:9},(_,i)=>['slot'+i,'대화 '+(i+1)]))};
defaultKeys.expandTool='Ctrl+Shift+Enter';
keyNames.expandTool='도구 전체 화면 전환';
defaultKeys.nextAttention='Ctrl+Shift+U';
keyNames.nextAttention='다음 확인할 대화';
defaultKeys.new='Ctrl+N';
keyNames.new='새 대화';
defaultKeys.settings='Ctrl+,';
keyNames.settings='설정';
const displayKey = v => v?v.replace('Ctrl',mac?'⌘':'Ctrl').replace('Alt',mac?'⌥':'Alt').replace('ArrowUp','↑').replace('Backquote',String.fromCharCode(96)):'미지정';
const patches = [
 ['scripts/deploy.sh',18,['  PREV=$(current_tag)','- deploy latest','+ deploy "$TAG"','+ healthcheck --tries 3 || rollback "$PREV"']],
 ['src/api/deploy.rs',81,['- pub async fn deploy() -> Result<()> {','-     execute_deploy().await','+ pub async fn deploy(tag: &str) -> Result<()> {','+     execute_deploy(tag).await','  }']],
 ['tests/rollback.rs',42,['  let before = current_tag().await;','+ mock.delay(8).await;','+ run_deploy().await;','+ assert_eq!(current_tag().await, before);']],
 ['src/DeployRow.tsx',31,['- <Status value={state} />','+ <Status value={state} label={label} />','+ <Version tag={previousTag} />']],
 ['.github/workflows/deploy.yml',23,['  steps:','-   - run: ./deploy.sh','+   - run: ./deploy.sh "$TAG"','+     timeout-minutes: 5']],
 ['migrations/deploy.sql',8,['  CREATE TABLE deployments (','+   tag varchar(64) NOT NULL,','    id bigint PRIMARY KEY','  );']],
 ['src/search.ts',15,['- find(query)','+ find(query, scope)']],
 ['src/core.rs',62,['- let limit = 5;','+ let limit = 6;']]
];
const commits = [
 ['실패 시 이전 이미지 복구','Alex','15:20','a8f3e9d',0],['응답 지연 테스트 추가','Sam','14:37','1da8f79',2],['배포 버전 인자 추가','Riley','13:58','51fe8c3',1],['배포 시간 제한 설정','Alex','어제','a32d98a',4],['개발 이미지 태그 설정','Sam','어제','5da20e3',0],
 ['배포 상태 레이블 추가','Riley','13:40','c9a042d',3],['배포 이력에 태그 추가','Sam','13:10','e70dcf2',5],['세션 검색 범위 적용','Alex','12:20','1f9b12e',6],['동시 실행 수 조정','Riley','11:20','fb92a30',7]
];
const repoCommits = [[0,1,2,3,4],[5],[6],[7],[8]];
const codes = ['실행 중','완료','실행 중','실행 중','대기','완료','완료'];
const workerLogs = [
 ['배포 절차 확인','워커 4개에 작업 분배','개발 서버 검증 중'],
 ['$ ./deploy.sh v2.4.1','previous: v2.4.0','✓ tag saved','✓ container ready','✓ script committed'],
 ['$ cargo test rollback','running 3 tests','✓ tag_saved','✓ health_check','… restore_on_timeout'],
 ['$ pnpm test deploy','✓ DeployRow.tsx','✓ VersionLabel.tsx','→ preview :3000','checking layout…'],
 ['$ git diff main --stat','deploy.sh      +2  -1','rollback.rs    +3','2 files changed','waiting for W2']
];
const transcripts = [
 ['배포 후 헬스체크가 실패하면 이전 버전으로 자동 복구해줘.','배포 직전의 이미지 태그를 저장하고, 헬스체크가 세 번 실패하면 그 태그로 복구하도록 수정했어요.','운영은 건드리지 말고 개발 서버에서만 확인해줘.','개발 서버에서 응답 지연을 재현하고 있어요. W2가 복구된 태그까지 확인하면 결과를 공유할게요.'],
 ['배포 전에 이전 태그를 확인해줘.','배포할 버전을 명시적으로 전달하도록 바꿨어요.','어느 브랜치에 있어?','fix/deploy에 커밋하고 ‘API 배포 파이프라인 개선’ 대화에 변경 내용을 공유했어요.'],
 ['응답이 느린 경우도 테스트해줘.','응답을 8초 지연시켜 타임아웃을 재현했어요.','이전 버전으로 돌아갔는지 확인해줘.','복구 태그가 예상과 달라 재시도 중이에요.'],
 ['복구된 배포가 잘 보이게 해줘.','복구된 행과 성공한 행을 다른 문구로 표시했어요.','이전 태그도 보여줘.','이전 버전을 추가하고 모바일 너비에서 확인하고 있어요.'],
 ['배포 절차를 검토해줘.','시간 제한과 실패 처리부터 확인할게요.','테스트가 끝나면 알려줘.','W2의 검증 결과를 기다리고 있어요.'],
 ['결제 API 타임아웃 원인을 찾아줘.','외부 결제 승인 응답이 늦었어요. 재시도는 동일한 주문 키로 한 번만 허용했어요.','제한 시간은 얼마야?','승인 요청 타임아웃은 5초로 설정했어요.'],
 ['검색 범위를 세션 단위로 좁혀줘.','검색어를 유지한 채 범위를 바꿀 수 있게 했어요.','원격 조회 타임아웃은?','연결이 끊긴 호스트는 제외하고 검색 결과에 상태를 표시해요.']
];
const titles = ['API 배포 파이프라인 개선','배포 스크립트','롤백 테스트','상태 화면 수정','코드 리뷰','결제 오류 수정','통합 검색 개선'];
const branches = ['feat/deploy','fix/deploy','test/rollback','ui/health','feat/deploy','fix/payment','feat/search'];
const newSession = (name,model,parent,p,h,branch) => ({
 name,model,parent,p,h,branch,status:'대기',draft:'',refs:[],queue:[],messages:[],sendMode:'Queue'
});
const preset=(mode=0)=>({mode,tool:[0,0,2,1,0,0][mode],hidden:mode===1||mode===2,closed:false,reverse:false,vertical:false,ratio:[null,.54,.58,null,null,null][mode],tree:238,order:[1,2,3,5,4,0]});
const permissions = {'서버':{'dev-main':['Auto','Auto','Ask'],'prod-api':['Ask','Ask','Ask']},'DB':{'harbor-dev':['Auto','Ask','Ask'],'harbor-prod':['Ask','Deny','Deny']}};
permissions['서버']['skiff-dev']=['Auto','Auto','Ask'];
permissions.DB['skiff-local']=['Auto','Ask','Ask'];
const connections=[
 {'서버':['dev-main','prod-api'],DB:['harbor-dev','harbor-prod'],tables:[0,1,2]},
 {'서버':['skiff-dev'],DB:['skiff-local'],tables:[3,4]}
];
const actions = {'서버':['로그 조회','상태 조회','서비스 재시작'],'DB':['데이터 조회','데이터 수정','구조 변경']};
const bots = [['Harbor 메인 봇','오늘의 배포 현황','09:00','Loop'],['Atlas 리뷰','열린 PR 점검','10:30','GitPullRequest'],['화면 점검 리포트','화면 회귀 테스트','15:00','ScanEye'],['보안 점검','의존성 점검','18:00','ShieldCheck']];
const seed = ()=>({
 current:0, layouts:[preset(),preset()], saved:[], appearance:'Seamless',theme:{...defaultTheme},custom:[],keys:{...defaultKeys},
 sessions:titles.map((name,i)=>({...newSession(name,[0,1,2,0,2,1,2][i],i>0&&i<5?0:null,i===6?1:0,i===6?1:0,branches[i]),status:codes[i],
 messages:transcripts[i].map((text,j)=>({text,me:j%2===0,time:['15:20','15:21','15:23','15:24'][j],patch:j===1&&i!==5?(i===6?6:i):null,group:i===0&&j===1,error:i===2&&j===3,link:i===0&&j===3?2:null}))})),
 approvals:[{title:'운영 API 로그 조회',desc:'prod-api · 운영 · 최근 10분',sid:0,status:'대기',kind:'서버',target:'prod-api',op:0},
 {title:'결제 수정 최종 병합',desc:'harbor.api · fix/payment → main',sid:5,status:'대기'}],
 routines:[...bots.map(([b,name,time],i)=>({name,time,bot:i,enabled:true})),{name:'메신저 업무 수집',time:'08:30',bot:0,enabled:true},{name:'주간 리포트',time:'17:30',bot:-1,enabled:false}],
 perms:structuredClone(permissions),logs:[],memories:['운영 병합 전 테스트 결과 확인','결제 재시도에는 동일한 주문 키 사용'],history:[],folds:{}
});
const storageKey='skiff-demo-v1';
// A session owns its draft independently of the whole-workspace snapshot.
const draftKey=uid=>storageKey+'.draft.'+uid;
// Store each pending instruction independently. Stale workspace snapshots
// must never replace another tab's new entries or resurrect deleted ones.
const queuePrefix=storageKey+'.queue.';
const queueKey=s=>queuePrefix+s.uid+'/';
function pendingItems(s){
 const prefix=queueKey(s);
 if(localStorage.getItem(prefix)===null)return s.queue.slice();
 const rows=[];
 for(let k=0;k<localStorage.length;k++){
  const key=localStorage.key(k);
  if(key?.startsWith(prefix)&&key!==prefix){
   const entry=JSON.parse(localStorage.getItem(key));
   if(entry)rows.push(entry)
  }
 }
 return rows.sort((a,b)=>a.rank-b.rank||a.id.localeCompare(b.id))
}
function writeItem(s,item){
 const key=queueKey(s)+item.id,value=JSON.stringify(item);
 localStorage.setItem(key,value);
 if(localStorage.getItem(key)!==value)throw Error('queue write');
}
function changeQueue(s,action,item,edit){
 try{
  const prefix=queueKey(s);
  if(localStorage.getItem(prefix)===null){
   for(const old of s.queue)writeItem(s,old);
   localStorage.setItem(prefix,'1')
  }
  const rows=pendingItems(s),index=rows.findIndex(x=>x.id===item?.id);
  // 'insert' puts the item before the row at the index in edit.
  const after=action==='insert'&&rows[edit],before=after&&rows[edit-1];
  if(after){
   writeItem(s,{...item,id:crypto.randomUUID(),rank:before?(before.rank+after.rank)/2:after.rank-1024})
  }else if(action==='append'||action==='insert'){
   writeItem(s,{...item,id:crypto.randomUUID(),rank:Math.max(Date.now(),(rows.at(-1)?.rank||0)+1024)})
  }else{
   const current=rows[index];
   if(!current||current.text!==item.text||(action==='next'&&index!==0)){
    s.queue=rows;toast('다른 창에서 대기열이 변경됐어요. 다시 확인하세요.');return false
   }
   if(action==='delete'||action==='next')localStorage.removeItem(prefix+current.id);
   else if(action==='edit')writeItem(s,{...current,text:edit});
   else{
    const dir=action==='up'?-1:1,near=rows[index+dir],far=rows[index+dir*2];
    if(!near)return false;
    const rank=far?(near.rank+far.rank)/2:near.rank+dir*1024;
    writeItem(s,{...current,rank})
   }
  }
  s.queue=pendingItems(s);
  return true
 }catch{
  toast('대기열을 저장하지 못했어요. 저장 공간을 확인하세요.');return false
 }
}
function sharedSnapshot(){
 const raw=localStorage.getItem(storageKey);
 if(!raw)return null;
 const data=identify(JSON.parse(raw));
 for(const s of data.sessions){
  if(s.deleted)continue;
  s.queue=pendingItems(s);
  const saved=localStorage.getItem(draftKey(s.uid));
  if(saved!==null)s.draft=saved
 }
 return JSON.stringify(data)
}
function resetDrafts(){
 for(const key of Object.keys(localStorage))if(key.startsWith(queuePrefix))localStorage.removeItem(key);
 for(const s of state.sessions)localStorage.removeItem(draftKey(s.uid))
}
let state;
let previous='';
try { previous=sharedSnapshot()||'';state=JSON.parse(previous) } catch {}
if(!state?.sessions)state=seed();
function identify(data){
 data.sessions.forEach((s,i)=>{
  s.uid??='session-'+i;
  if(s.deleted){if(!s.toJSON)data.sessions[i]=deletedSlot(s.uid);return}
  if(!s.run){
   initRun(s);
   // Upgrade only the original fixture, never a worker merely occupying its slot.
   const sample=s.messages[3];
   if(s.uid==='session-2'&&sample?.error&&sample.text===transcripts[2][3]){
    s.dependsOn??=['session-1'];
    sample.diagnostic??={title:'태그 불일치',expected:'v2.4.0',actual:'v2.4.1',location:'restore_on_timeout · tests/rollback.rs:45'};
    if(s.messages.at(-1)===sample&&s.run.errorId&&s.status==='실행 중')s.run.phase='retrying'
   }
   if(s.uid==='session-4'&&s.messages[3]?.text===transcripts[4][3])s.dependsOn??=['session-2']
  }
  s.queue.forEach((m,j)=>{m.id??='legacy-'+j;m.rank??=j*1024})
 });
 for(const s of data.sessions)if(s.parentUid){
  // Worker scope is its own repository. The parent can execute in another one.
  const parent=data.sessions.findIndex(p=>p!==s&&p.uid===s.parentUid&&!p.parentUid&&p.parent===null);
  s.parent=parent<0?null:parent
 }
 data.approvals.forEach((r,i)=>r.uid??='request-'+i);
 return data
}
// Keep session indices stable for existing links and detached windows.
// Only the two-field tombstone can be written back to disk.
function deletedSlot(uid){
 const s={...newSession('',0,null,0,0,''),uid,deleted:true};
 initRun(s);
 return Object.defineProperty(s,'toJSON',{value:()=>({uid,deleted:true})})
}
identify(state);
if(previous)previous=JSON.stringify(state);
const writerId=crypto.randomUUID();
// Every writer shares the same lock, including debounced drafts. Actions
// that already own it commit synchronously before another window can enter.
let writing=false;
function exclusive(action){
 if(writing||!navigator.locks)return action();
 return navigator.locks.request(storageKey,()=>{
  writing=true;
  try{return action()}finally{writing=false}
 })
}
function readShared(){
 try{const value=sharedSnapshot();return value?identify(JSON.parse(value)):null}catch{return null}
}
function pullSessions(remote){
 if(!remote)return;
 for(const s of remote.sessions)if(!state.sessions.some(row=>row.uid===s.uid))state.sessions.push(s)
}
function newBranch(){return 'task/'+crypto.randomUUID().slice(0,8)}
function syncRequests(remote){
 if(!remote)return;
 pullSessions(remote);
 for(const r of remote.approvals){
  const existing=state.approvals.find(x=>x.uid===r.uid);
  if(!existing)state.approvals.push(r);
  else if(existing.status==='대기')Object.assign(existing,r)
 }
}
for(const key of ['expandTool','nextAttention','new'])state.keys[key]??=Object.values(state.keys).includes(defaultKeys[key])?'':defaultKeys[key];
// Keep pre-Aurora theme indices stable for saved presets and imported JSON.
state.theme.scenery??=state.theme.id===auroraId;
state.appearance??='Seamless';
for(const preset of state.custom)preset.values.scenery??=true;
for(const s of state.sessions)for(const m of s.messages)if(!m.me)m.model??=s.model;
// Refresh only the original demo reply in previously saved workspaces.
const sampleReply=state.sessions[1]?.messages[3];
if(sampleReply&&!sampleReply.me&&sampleReply.text==='fix/deploy에 커밋하고 변경 내용을 코디네이터에게 전달했어요.')sampleReply.text=transcripts[1][3];
for(const kind of ['서버','DB']){
 for(const [id,defaults] of Object.entries(permissions[kind]))state.perms[kind][id]??=[...defaults];
}
// Keep the last local snapshot separate from the latest persisted one.
// An untouched field in a stale tab must never overwrite a newer value.
let volatile=false;
function changedFields(base,local,remote,path=''){
 if(JSON.stringify(base)===JSON.stringify(local))return remote;
 if(JSON.stringify(base)===JSON.stringify(remote)||JSON.stringify(remote)===JSON.stringify(local))return local;
 if([base,local,remote].every(v=>v&&typeof v==='object')){
  if(Array.isArray(local)){
   if(path==='sessions'||path==='approvals'){
    const before=new Map(base.map(v=>[v.uid,v])),here=new Map(local.map(v=>[v.uid,v]));
    const result=remote.map(item=>{
     const old=before.get(item.uid),edit=here.get(item.uid);
     if(!edit||!old)return item;
     if(path==='approvals'&&item.status!=='대기'&&old.status==='대기')return item;
     return changedFields(old,edit,item,path+'.'+item.uid)
    });
    const added=local.filter(row=>!remote.some(v=>v.uid===row.uid)&&!before.has(row.uid));
    return path==='sessions'?result.concat(added):added.concat(result)
   }
   if(!['botThreads','layouts'].includes(path))return remote;
   // Session lists are append-only. Keep additions from either tab.
   const merged=base.map((v,i)=>changedFields(v,local[i],remote[i],path+'.'+i));
   if(local.length>base.length&&remote.length>base.length){
    toast('다른 탭에서도 대화를 만들었어요. 새로고침 후 두 대화를 확인하세요.')
   }
   return merged.concat(remote.slice(base.length),local.slice(base.length))
  }
  const result={...remote};
  // Never concatenate text from two writers into one sendable instruction.
  const conflict=path.startsWith('sessions.')&&local.draft!==base.draft&&remote.draft!==base.draft&&remote.draft!==local.draft;
  for(const k of new Set([...Object.keys(base),...Object.keys(local)])){
   if(k==='draft'&&conflict)continue;
   result[k]=changedFields(base[k],local[k],remote[k],path?path+'.'+k:k)
  }
  if(conflict&&local.draft){
   result.draftCopies={...result.draftCopies,[writerId]:local.draft};
   const session=state.sessions.find(s=>s.uid===local.uid);
   if(session)session.draftCopies=result.draftCopies;
   toast('다른 창의 초안과 달라 별도 사본을 저장했어요.');
   if(session===cur())refreshDraftCopies()
  }
  return result
 }
 if(path.endsWith('.draft')){
  if(base&&remote?.endsWith('\n\n'+base))return [remote.slice(0,-base.length-2),local].filter(Boolean).join('\n\n');
  toast('다른 탭의 초안과 충돌해 두 내용을 함께 저장했어요.');
  return [remote,local].filter(Boolean).join('\n\n')
 }
 return local
}
for(const key in state.keys)if(state.keys[key]==='Ctrl+Enter')state.keys[key]='';
// Coalesce synchronous updates waiting on the cross-window lock. Callers
// inside an existing transaction must still commit before releasing it.
let pendingSave;
function save(){
 if(writing||!navigator.locks)return commitState();
 return pendingSave??=exclusive(()=>{pendingSave=null;commitState()})
}
// Only reuse the previous snapshot if no window has changed any side channel.
let draftCache;
const draftMap=sessions=>new Map(sessions.filter(s=>!s.deleted).map(s=>[s.uid,s.draft]));
function unchangedSnapshot(){
 if(!previous||draftCache?.raw!==previous||localStorage.getItem(storageKey)!==previous)return false;
 for(const [uid,draft] of draftCache.drafts){
  if(localStorage.getItem(queueKey({uid}))!==null)return false;
  const saved=localStorage.getItem(draftKey(uid));
  if(saved!==null&&saved!==draft)return false
 }
 return true
}
function commitState(){
 if(typeof desktop!=='undefined'&&desktop.child&&!desktop.ready)return;
 try{
  identify(state);
  const next=JSON.stringify(state);if(next===previous)return;
  const latest=unchangedSnapshot()?previous:sharedSnapshot();
  let data=latest&&previous&&latest!==previous?JSON.stringify(changedFields(JSON.parse(previous),JSON.parse(next),identify(JSON.parse(latest)))):next;
  // A child has a different active tool. Never publish its private viewport.
  if(latest&&desktop.child){
   const shared=JSON.parse(latest),merged=JSON.parse(data);
   for(const key of ['layouts','projectViews','current'])merged[key]=shared[key];
   if(desktop.inner)merged.terminals=shared.terminals;
   data=JSON.stringify(merged)
  }
  if(data!==latest){
   const before=draftCache?.raw===previous?draftCache.drafts:draftMap(previous?JSON.parse(previous).sessions:[]);
   const saved=data===next?draftMap(state.sessions):draftMap(JSON.parse(data).sessions);
   for(const s of state.sessions){
    if(before.has(s.uid)&&before.get(s.uid)!==s.draft&&saved.has(s.uid)){
     localStorage.setItem(draftKey(s.uid),saved.get(s.uid))
    }
   }
   localStorage.setItem(storageKey,data)
  }
  draftCache={raw:next,drafts:draftMap(state.sessions)};
  previous=next;
  if(typeof remoteUI!=='undefined')remoteUI.changed();
  chatMemory.schedule()
 }
 catch {if(!volatile){volatile=true;toast('브라우저 저장 공간이 부족해 현재 창에서만 유지돼요.')}}
}
const cur=()=>state.sessions[state.current];
const lay=()=>state.layouts[cur().p];
const topId=(id=state.current)=>state.sessions[id].parent??id;
const children=(id=topId())=>state.sessions.map((s,i)=>s.parent===id&&(i===state.current||!unusedAssignment(s,state.sessions[id]))?i:-1).filter(i=>i>=0);
const treeIds=()=>[topId(),...children()];
const tag=i=>state.sessions[i].parent===null?'':'W'+(children(topId(i)).indexOf(i)+1);
const sessionTitle=i=>[tag(i),state.sessions[i].name].filter(Boolean).join(' · ');
// Local title extraction keeps the prototype offline and costs no model tokens.
const blankTitle='새 대화';
function promptTitle(text,refs=[]){
 const lines=text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
 const first=lines.find(line=>!/^(```|안녕(?:하세요)?[!. ]*$|hi[!. ]*$|hello[!. ]*$)/i.test(line))||lines[0]||'';
 const clean=first.replace(/^(?:#{1,6}\s+|[-*>]\s+|\d+[.)]\s+)/,'').replace(/[`*]/g,'')
   .replace(/^(?:안녕하세요[,. !]*|부탁인데\s+|혹시\s+|please\s+)/i,'')
   .replace(/\s+/g,' ').replace(/[.!?。！？]+$/,'').trim();
 const short=clean.replace(/(?:[을를])?\s+(?:좀\s+)?(수정|확인|점검|개선|정리|분석|검토|구현|추가|설명|생성|작성|비교|변경|조회|해결|테스트|배포|리뷰|적용)(?:을|를)?\s*(?:좀\s*)?(?:해\s*(?:줘|주세요|줄래|줄래요|줄 수 있어|주실래요)|부탁해|부탁드립니다)$/,' $1').trim();
 const title=short||clean||first||refs[0]?.label||'첨부 자료';
 const chars=Array.from(title);
 if(chars.length<=36)return title;
 const head=chars.slice(0,35).join(''),space=head.lastIndexOf(' ');
 return (space>=22?head.slice(0,space):head).trimEnd()+'…'
}
function nameOnFirstSend(conversation,text,refs){
 if(!conversation.awaitingTitle)return;
 conversation.name=promptTitle(text,refs);
 conversation.awaitingTitle=false
}
const unusedChat=t=>!t.deleted&&t.awaitingTitle&&!t.storedCount&&!t.messages.length&&!t.draft&&!t.refs?.length&&!t.queue?.length;
const statusColor=v=>({'실행 중':'good','대기':'gold','완료':'muted','중단':'red','실패':'red','승인 대기':'gold'}[v]||(/재시도|대기/.test(v)?'gold':'muted'));
const flag=v=>`<span class="flag ${statusColor(v)}">${dot(statusColor(v))}${esc(v)}</span>`;
const pending=()=>state.approvals.filter(a=>a.status==='대기').length;
const ui={repo:0,commit:0,file:0,table:0,db:'harbor-dev',server:'dev-main',modal:'',popup:'',detail:null,drawer:false,mobileTool:false,editing:null,mark:false,strokes:[],redo:[],width:0,pen:'pen',ink:'#f77c64',bot:0,settings:0,sub:0,filter:'',project:-1,session:-1,results:[],checked:[],hit:0,query:'',at:0,hover:0,searchType:'',dbClosed:false,record:'',zoom:false,expanded:false};
