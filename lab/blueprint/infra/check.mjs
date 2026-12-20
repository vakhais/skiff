import assert from 'node:assert/strict'

export async function check(c){
  const origin='http://127.0.0.1:'+c.web
  let cookie=''
  async function call(route,method='GET',body,code=200){
    const response=await fetch(origin+'/api/'+route,{
      method,headers:{cookie,...(body?{'content-type':'application/json'}:{})},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)
    })
    assert.equal(response.status,code,method+' '+route)
    const next=response.headers.get('set-cookie')
    if(next)cookie=next.split(';')[0]
    return response.json()
  }
  assert.match(await (await fetch(origin)).text(),/Skiff Lab/)
  assert.equal((await call('health')).instance,c.id)
  await call('members','GET',null,401)
  await call('login','POST',{email:'demo@example.invalid'})
  assert.ok(cookie)
  const metrics=await call('dashboard')
  assert.equal(metrics.week.length,7)
  assert.ok(metrics.members>0&&metrics.tasks>0)
  const email='test-'+Date.now()+'@example.invalid'
  const payload={name:'통합 검사',team:'엔지니어링',email}
  const member=await call('members','POST',payload,201)
  try{
    assert.equal((await call('members?q='+encodeURIComponent(email))).items[0].id,member.id)
    await call('members','POST',payload,409)
    await call('members/'+member.id,'PUT',{...payload,name:'검증 완료'})
    const post=await call('posts','POST',{title:'통합 테스트',body:'저장 상태 확인'},201)
    try{
      await call('posts/'+post.id,'PUT',{title:'변경 후',body:'수정 완료'})
      assert.equal((await call('posts?q='+encodeURIComponent('변경 후'))).items[0].id,post.id)
    }finally{await call('posts/'+post.id,'DELETE')}
  }finally{await call('members/'+member.id,'DELETE')}
  const task=await call('tasks','POST',{title:'Lab smoke',state:'todo'},201)
  try{
    assert.equal((await call('tasks/'+task.id,'PATCH',{state:'done'})).state,'done')
  }finally{await call('tasks/'+task.id,'DELETE')}
  assert.ok((await call('logs')).items.length)
  await call('logout','POST',{})
  await call('dashboard','GET',null,401)
  console.log('Lab check passed · 웹, API, DB, 로그인, 회원, 게시판, 업무, 로그')
}
