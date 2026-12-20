import {test} from 'node:test'
import assert from 'node:assert/strict'
import {api,validate} from './app.mjs'

test('validation and state transitions',()=>{
  assert.deepEqual(validate('members',{name:'  회원 ',email:'Lab@example.invalid',team:'운영'}),['회원','lab@example.invalid','운영'])
  assert.throws(()=>validate('members',{name:'A',email:'broken'}))
  assert.throws(()=>validate('tasks',{title:'업무',state:'other'}))
  assert.throws(()=>validate('posts',{title:' ',body:'ok'}))
})
test('sessions expire on logout',async t=>{
  const app=api({query:async()=>({rows:[]})},{instance:'isolated',run:'test'})
  t.after(()=>app.close())
  const result=await app.inject({method:'POST',url:'/api/login',payload:{email:'demo@example.invalid'}})
  const headers={cookie:result.headers['set-cookie'].split(';')[0]}
  assert.equal((await app.inject({url:'/api/me',headers})).statusCode,200)
  await app.inject({method:'POST',url:'/api/logout',headers,payload:{}})
  assert.equal((await app.inject({url:'/api/me',headers})).statusCode,401)
})
