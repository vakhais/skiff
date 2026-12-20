export type Member={id:number,name:string,email:string,team:string,created_at:string}
export type Post={id:number,title:string,body:string,author:string,updated_at:string}
export type Task={id:number,title:string,state:State,name?:string,due:string}
export type Log={id:number,method:string,route:string,status:number,elapsed:string,created_at:string}
export type User=Pick<Member,'name'|'email'|'team'>
export type State='todo'|'doing'|'done'
export type Row=Member|Post|Task|Log
export type Resource='members'|'tasks'|'posts'|'logs'
export type Page=Resource|'dashboard'|'settings'
export type Lane={state:State,items:Task[],total:number}
export type Listing={items:Row[],lanes:Lane[],page:number,size:number,total:number}
export type Overview={
  tasks:number,done:number,todo:number,doing:number,members:number,
  week:{day:string,count:number}[],upcoming:Task[],
  activity:{id:number,message:string,created_at:string}[]
}
export const labels={todo:'대기',doing:'진행 중',done:'완료'}
export const states=Object.keys(labels) as State[]
export const count=(n:number)=>n.toLocaleString('ko-KR')
export const stamp=(time:string)=>new Intl.DateTimeFormat('ko-KR',{
  month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false
}).format(new Date(time))

export async function request<T>(path:string,method='GET',body?:object,signal?:AbortSignal):Promise<T>{
  const res=await fetch('/api/'+path,{method,signal,
    headers:body?{'content-type':'application/json'}:undefined,
    body:body?JSON.stringify(body):undefined})
  if(res.status===401)window.dispatchEvent(new Event('signed-out'))
  if(!res.ok){
    const error=await res.json().catch(()=>null)
    throw Error(error?.message||'연결 상태를 확인하고 다시 시도하세요.')
  }
  return res.json()
}
