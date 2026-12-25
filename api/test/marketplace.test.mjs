import assert from 'node:assert/strict'
import test from 'node:test'
import express from 'express'
import { once } from 'node:events'
import { errorHandler } from '../dist/middleware/errorHandler.js'

const db = {}
globalThis.prisma = db
const { marketplace } = await import('../dist/routes/marketplace.js')
delete globalThis.prisma

test('candidate search and invitations are scoped to an approved recruiter and candidate consent', async t => {
  const app = express()
  const user = { id: 'rec', email: 'candidate@example.invalid' }
  app.use((_, res, next) => { res.locals.user = user; next() })
  app.use(marketplace)
  app.use(errorHandler)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  function call(path, method='GET', body) {
    return fetch('http://127.0.0.1:' + server.address().port + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
  }
  let status = 'pending'
  db.recruiter = { findUnique: async () => ({ id: 'r', userId: 'rec', company: 'Example', status }) }
  assert.equal((await call('/candidates?opening=job')).status, 403)
  assert.equal((await call('/recruiter', 'POST', { company:'Example', name:'Test', website:'https://example.org', status:'approved' })).status, 400)
  status = 'approved'
  db.hiringOpening = { findFirst: async ({where}) => {
    assert.equal(where.recruiterId, 'r')
    assert.equal(where.job.linkStatus, 'OPEN')
    return { job: { skills: ['React'] } }
  } }
  db.talentCard = { findMany: async ({where,select}) => {
    assert.equal(where.visible,true)
    assert.equal(where.NOT.blocked.has, 'example')
    assert.equal(where.userId.not, 'rec')
    assert.deepEqual(Object.keys(select).sort(), ['alias','headline','id','location','skills','summary','years'])
    return [{id:'x',skills:['Go']}, {id:'y',skills:['React.js']}]
  } }
  const result = await (await call('/candidates?opening=job')).json()
  assert.equal(result[0].id, 'y')
  assert.deepEqual(result[0].overlap, ['React.js'])
  user.id = 'cand'
  db.hiringInvitation = { updateMany: async ({where,data}) => {
    assert.equal(where.card.userId,'cand')
    if (data.status === 'accepted') {
      assert.equal(where.card.visible,true)
      assert.equal(where.opening.recruiter.status,'approved')
      assert.equal(data.contact,user.email)
    } else assert.equal(data.contact,null)
    return {count:1}
  } }
  assert.equal((await call('/invitations/i', 'PATCH', {accept:true})).status,204)
  assert.equal((await call('/invitations/i', 'PATCH', {accept:false})).status,204)
})
