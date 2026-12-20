import {useEffect,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {PanelsTopLeft, UsersRound, Columns3, MessagesSquare, ListTree, Settings2, Search, RefreshCw, Plus, LogOut, ArrowRight} from 'lucide-react'
import {Dashboard,List,Editor} from './MainViews'
import type {Edit} from './MainViews'
import {request} from './client'
import type {Listing,Overview,User,Page,Task,State} from './client'
import './style.css'

const pages={
  dashboard:['대시보드',PanelsTopLeft], tasks:['업무 보드',Columns3], members:['회원 관리',UsersRound],
  posts:['게시판',MessagesSquare], logs:['시스템 로그',ListTree], settings:['환경설정',Settings2]
} as const
const names=Object.keys(pages) as Page[]
const hints={members:'이름, 이메일, 팀 검색',posts:'제목, 내용 검색',tasks:'업무명 검색',logs:'경로, 메서드, 상태 코드 검색'}
const actions={members:'회원 등록',tasks:'업무 추가',posts:'글쓰기'}
const brand=<div className="brand"><img src="/lab.svg" alt="" width={28} height={28}/>Skiff Lab</div>

function App(){
  const [user,setUser]=useState<User|null>()
  const [page,setPage]=useState<Page>('dashboard'),[query,setQuery]=useState(''),[number,jump]=useState(1)
  const [data,setData]=useState<Listing|Overview>(),[error,fail]=useState(''),[refresh,update]=useState(0)
  const [editing,edit]=useState<Edit>(),[loading,setLoading]=useState(false)
  const [dark,setDark]=useState(localStorage.theme==='dark'),[compact,setCompact]=useState(localStorage.density==='compact')
  const reload=()=>update(n=>n+1)
  function go(page:Page){
    setData(undefined);jump(1);setQuery('');edit(undefined);fail('');setPage(page);reload()
  }
  useEffect(()=>{
    const reset=()=>{setUser(null);go('dashboard')}
    window.addEventListener('signed-out',reset)
    request<User>('me').then(setUser,()=>setUser(null))
    return ()=>window.removeEventListener('signed-out',reset)
  },[])
  useEffect(()=>{
    document.documentElement.dataset.theme=localStorage.theme=dark?'dark':'light'
    document.documentElement.dataset.density=localStorage.density=compact?'compact':'regular'
  },[dark,compact])
  useEffect(()=>{
    if(!user||page==='settings'){setLoading(false);return}
    const ctrl=new AbortController()
    setLoading(true)
    const timer=setTimeout(async()=>{
      try{
        const result=await request<Listing|Overview>(page+'?'+new URLSearchParams({q:query,page:String(number)}),'GET',undefined,ctrl.signal)
        if(ctrl.signal.aborted)return
        if('total' in result&&number>1&&result.total<=(number-1)*result.size){jump(number-1);return}
        setData(result);fail('')
      }catch(e){if(!ctrl.signal.aborted)fail((e as Error).message)}
      finally{if(!ctrl.signal.aborted)setLoading(false)}
    },query?180:0)
    return ()=>{clearTimeout(timer);ctrl.abort()}
  },[user,page,number,query,refresh])
  async function login(){
    setLoading(true)
    try{
      setUser(await request<User>('login','POST',{email:'demo@example.invalid'}));fail('')
    }catch(e){fail((e as Error).message)}
    finally{setLoading(false)}
  }
  async function logout(){
    try{await request('logout','POST',{});setUser(null);go('dashboard')}
    catch(e){fail((e as Error).message)}
  }
  async function change(task:Task,state:State){
    try{await request('tasks/'+task.id,'PATCH',{state});reload()}catch(e){fail((e as Error).message)}
  }
  function search(value:string){setQuery(value);jump(1)}
  if(user===undefined)return <main className="welcome">불러오는 중…</main>
  if(!user)return <main className="welcome"><section>
    {brand}
    <h1>테스트 계정 로그인</h1>
    <p>이 컴퓨터의 샘플 데이터로 업무를 관리하고 변경 내역을 확인할 수 있어요.</p>
    <p className="identity"><span>한</span><span><b>한지우</b><small>demo@example.invalid</small></span></p>
    {error&&<p role="alert">{error}</p>}
    <button className="primary" disabled={loading} onClick={login}>테스트 계정으로 로그인<ArrowRight/></button>
  </section></main>
  return <div className="shell">
    <aside>{brand}
      <nav aria-label="기본 메뉴">{names.map(key=>{
        const [title,Icon]=pages[key]
        return <button key={key} aria-current={page===key?'page':undefined} onClick={()=>go(key)}><Icon/>{title}</button>
      })}</nav>
      <div className="identity"><span>{user.name[0]}</span><span><b>{user.name}</b><small>{user.team}</small></span>
        <button aria-label="로그아웃" title="로그아웃" onClick={logout}><LogOut/></button>
      </div>
    </aside>
    <main>
      <header>
        <h1>{pages[page][0]}</h1>
        {page!=='settings'&&<button disabled={loading} onClick={reload} title="새로고침" aria-label="새로고침"><RefreshCw className={loading?'busy':''}/></button>}
        {page==='dashboard'&&<time>{new Date().toLocaleDateString('ko-KR',{month:'long',day:'numeric',weekday:'long'})}</time>}
        {page!=='dashboard'&&page!=='settings'&&<div className="filters">
          <label><Search/><input type="search" placeholder={hints[page]} aria-label={hints[page]} value={query} onChange={e=>search(e.target.value)}/></label>
          {page!=='logs'&&<button className="primary" onClick={()=>edit({kind:'create'})}><Plus/>{actions[page]}</button>}
        </div>}
      </header>
      {error&&<p role="alert">{error} <button onClick={reload}>다시 시도</button></p>}
      {page==='settings'?<div className="settings">
        <label>화면 테마<select value={dark?'dark':'light'} onChange={e=>setDark(e.target.value==='dark')}><option value="light">밝게</option><option value="dark">어둡게</option></select></label>
        <label>표의 행 간격<select value={compact?'compact':'regular'} onChange={e=>setCompact(e.target.value==='compact')}><option value="regular">기본</option><option value="compact">좁게</option></select></label>
        <label>테스트 계정<span>{user.email}</span></label>
        <button className="secondary" onClick={logout}>로그아웃</button>
      </div>:<>
        <div aria-busy={loading}>
          {!data&&loading&&<p role="status">불러오는 중…</p>}
          {data&&('week' in data?<Dashboard data={data} go={go}/>:page!=='dashboard'&&
            <List data={data} page={page} edit={edit} change={change} jump={jump} query={query} reset={()=>search('')}/>)}
        </div>
        {editing&&page!=='dashboard'&&<Editor edit={editing} page={page} close={changed=>{
          edit(undefined)
          if(changed){if(editing.kind==='create')search('');reload()}
        }}/>}
      </>}
    </main>
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
