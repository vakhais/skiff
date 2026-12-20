import {useState,useRef,useEffect} from 'react'
import type {FormEvent} from 'react'
import {ArrowRight, ChevronLeft, ChevronRight, Plus, Trash2, Pencil, X, Check, Clock3} from 'lucide-react'
import {stamp,states,count,labels,request} from './client'
import type {Page,Row,Overview,Listing,Task,Resource,State} from './client'

export function Dashboard({data:d,go}:{data:Overview,go:(page:Page)=>void}){
  const scale=Math.max(1,...d.week.map(v=>v.count))
  return <div className="overview">
    <section className="chart">
      <h2>최근 7일 완료 업무</h2>
      <div className="bars">
        {d.week.map(r=><div key={r.day} className="column">
          <div className="track"><div className="bar" style={{height:r.count/scale*100+'%'}}>
            <b>{count(r.count)}</b>
          </div></div>
          <time>{r.day}</time>
        </div>)}
      </div>
      <div className="legend">전체 {count(d.tasks)}건
        {states.map(key=><span key={key}><i className={key}/>{labels[key]} {count(d[key])}</span>)}
      </div>
    </section>
    <section className="due">
      <h2>마감이 가까운 업무<button onClick={()=>go('tasks')}>업무 보드 <ArrowRight/></button></h2>
      {d.upcoming.length?d.upcoming.map(t=><div className="line" key={t.id}>
        <time>{t.due}</time><span>{t.title}</span><span className="muted">{t.name||'미지정'}</span>
      </div>):<Empty/>}
    </section>
    <section className="events">
      <h2>최근 활동<button onClick={()=>go('members')}>회원 {count(d.members)}명 <ArrowRight/></button></h2>
      {d.activity.map(r=><div key={r.id} className="line">
        <Clock3/><span>{r.message}</span><time>{stamp(r.created_at)}</time>
      </div>)}
    </section>
  </div>
}
function Empty(){return <p className="empty">표시할 항목이 없습니다.</p>}

export type Edit={kind:'create'|'edit'|'delete',row?:Row,state?:State}
type EditorProps={page:Resource,edit:Edit,close:(updated?:boolean)=>void}
const nouns={members:'회원',posts:'게시글',tasks:'업무',logs:'로그'}
export function Editor({page,edit,close}:EditorProps){
  const modal=useRef<HTMLDialogElement>(null)
  const [error,setError]=useState(''),[busy,setBusy]=useState(false)
  const row=edit.row
  const deleting=edit.kind==='delete'
  const action=deleting?'삭제':row?'수정':'등록'
  const heading=nouns[page]+' '+action
  useEffect(()=>{modal.current?.showModal()},[])
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    if(busy)return
    setBusy(true);setError('')
    try{
      const path=page+(row?'/'+row.id:'')
      const data=Object.fromEntries(new FormData(e.currentTarget))
      await request(path,deleting?'DELETE':row?'PUT':'POST',deleting?undefined:data)
      close(true)
    }catch(e){setError((e as Error).message);setBusy(false)}
  }
  const member=row&&'email' in row?row:undefined
  const post=row&&'body' in row?row:undefined
  const title=row?('name' in row&&page==='members'?row.name:'title' in row?row.title:''):''
  return <dialog ref={modal} aria-labelledby="editor-title" onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <form onSubmit={submit}>
      <h2 id="editor-title">{heading}<button type="button" disabled={busy} aria-label="닫기" onClick={()=>close()}><X/></button></h2>
      {deleting?<p>‘{title}’ 항목을 삭제할까요?{page==='members'?' 담당 업무는 미지정 상태로 남습니다.':''}</p>:
       page==='members'?<>
        <label>이름<input name="name" defaultValue={member?.name} required maxLength={60} autoFocus/></label>
        <label>이메일<input name="email" type="email" defaultValue={member?.email} required maxLength={120}/></label>
        <label>팀<input name="team" defaultValue={member?.team} required maxLength={40}/></label>
       </>:<>
        <label>{page==='posts'?'제목':'업무명'}<input name="title" defaultValue={post?.title} maxLength={100} required autoFocus/></label>
        {page==='posts'?<label>내용<textarea name="body" defaultValue={post?.body} maxLength={4000} rows={7} required/></label>:
         <label>상태<select name="state" defaultValue={edit.state||'todo'}>{states.map(k=><option key={k} value={k}>{labels[k]}</option>)}</select></label>}
       </>}
      {error&&<p role="alert">{error}</p>}
      <footer>
        <button type="button" className="secondary" disabled={busy} onClick={()=>close()}>취소</button>
        <button className={'primary'+(deleting?' danger':'')} disabled={busy}>{busy?'저장 중…':action}</button>
      </footer>
    </form>
  </dialog>
}

type ListProps={data:Listing,page:Resource,edit:(edit:Edit)=>void,
 change:(task:Task,state:State)=>void,jump:(n:number)=>void,reset:()=>void,query:string}
export function List({data,page,edit,change,jump,reset,query}:ListProps){
  const total=Math.ceil(data.total/data.size)
  const actions=(row:Row)=><div className="actions">
    <button aria-label={nouns[page]+' 수정'} title="수정" onClick={()=>edit({kind:'edit',row})}><Pencil/></button>
    <button aria-label={nouns[page]+' 삭제'} title="삭제" onClick={()=>edit({kind:'delete',row})}><Trash2/></button>
  </div>
  const headers=page==='members'?['이름','소속 팀','이메일','등록 시각','관리']:['시각','요청','경로','상태','응답 시간']
  return <>
    {!data.total?<div className="empty">{query?<>‘{query}’ 검색 결과가 없습니다. <button onClick={reset}>검색 초기화</button></>:<Empty/>}</div>:
     page==='tasks'?<div className="board">{data.lanes.map(l=><section key={l.state}>
      <h2><i className={l.state}/>{labels[l.state]} <small>{count(l.total)}</small>
        <button title="업무 추가" aria-label={labels[l.state]+' 업무 추가'} onClick={()=>edit({kind:'create',state:l.state})}><Plus/></button>
      </h2>
      {l.items.map(t=><article key={t.id}>
        <div className="task-title"><strong>{t.title}</strong><button aria-label={t.title+' 삭제'} onClick={()=>edit({kind:'delete',row:t})}><Trash2/></button></div>
        <small>#{t.id} · {t.name||'담당자 없음'} · {t.due}</small>
        <select aria-label={t.title+' 상태'} value={t.state} onChange={e=>change(t,e.target.value as State)}>
          {states.map(k=><option key={k} value={k}>{labels[k]}</option>)}
        </select>
      </article>)}
      {!l.items.length&&<Empty/>}
     </section>)}</div>:
     page==='posts'?<section className="posts">{data.items.map(row=>'body' in row&&<div key={row.id} className="post">
       <details><summary><b>{row.title}</b><span>{row.author} · {stamp(row.updated_at)}</span></summary><p>{row.body}</p></details>
       {actions(row)}
     </div>)}</section>:
     <div className="table-wrap"><table>
       <thead><tr>{headers.map(h=><th key={h} scope="col">{h}</th>)}</tr></thead>
       <tbody>{data.items.map(r=><tr key={r.id}>
        {'email' in r?<><td><strong>{r.name}</strong></td><td>{r.team}</td><td>{r.email}</td><td>{stamp(r.created_at)}</td><td>{actions(r)}</td></>:
         'route' in r?<><td>{stamp(r.created_at)}</td><td>{r.method}</td><td><code>{r.route}</code></td><td><span className={r.status>=400?'bad':'ok'}>{r.status<400&&<Check/>}{r.status}</span></td><td>{r.elapsed} ms</td></>:null}
       </tr>)}</tbody>
     </table></div>}
    {data.total>0&&<footer className="pagination">
      {page!=='tasks'&&<span>총 {count(data.total)}건</span>}
      <button disabled={data.page===1} aria-label="이전 페이지" onClick={()=>jump(data.page-1)}><ChevronLeft/></button>
      {data.page} / {count(total)}
      <button disabled={data.page>=total} aria-label="다음 페이지" onClick={()=>jump(data.page+1)}><ChevronRight/></button>
    </footer>}
  </>
}
