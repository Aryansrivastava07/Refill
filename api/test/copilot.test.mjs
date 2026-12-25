import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import { once } from 'node:events'
import { assess, cachedReport, adviceSchema } from '../dist/lib/copilot.js'
import { errorHandler } from '../dist/middleware/errorHandler.js'

const job = { role: 'Backend Developer', company: 'Example', location: 'Bengaluru, India',
  skills: ['Python', 'PostgreSQL', 'Docker'], experienceLevel: 'JUNIOR', workMode: 'REMOTE',
  linkStatus: 'OPEN', deadline: null, rawSourceText: '', queueItems: [] }
const profile = { skills: ['Python'], targetRoles: ['Backend Developer'], experienceLevel: 'JUNIOR',
  yearsOfExperience: 2, rawResumeText: 'Created a Postgres database with PostgreSQL', projects: [] }

test('profile evidence counts and gaps are not stated as qualifications', () => {
  const r = assess(job, profile, false)
  assert.deepEqual(r.matched, ['Python','PostgreSQL'])
  assert.deepEqual(r.gaps, ['Docker'])
  assert.doesNotMatch(r.advice.letter, /Docker/)
  assert.ok(adviceSchema.safeParse(r.advice).success)
  assert.equal(assess({ ...job, deadline: new Date(0) }, profile, false).verdict,'Closed')
  assert.equal(assess(job,profile,true).verdict,'Already applied')
  assert.equal(assess(job,{...profile, targetRoles:[]},false).score,null)
  assert.equal(assess({...job,minYearsExp:9},profile,false).verdict,'Skip')
})

test('concurrent drafts share one call and failures can be retried',async () => {
  let calls = 0
  const run = async () => ++calls
  assert.deepEqual(await Promise.all([cachedReport('a',run),cachedReport('a',run)]),[1,1])
  assert.equal(await cachedReport('b',run),2)
  await assert.rejects(cachedReport('c', async () => { throw Error('offline') }))
  assert.equal(await cachedReport('c',run),3)
})

const db = {
  jobLead: { findFirst: async ({where,include}) => {
    assert.deepEqual(where.OR, [{ownerId:'member'},{ownerId:null,scopeKey:'global'}])
    assert.deepEqual(include.queueItems.where,{userId:'member'})
    return where.id==='visible' ? job : null
  }},
  user: { findUniqueOrThrow: async () => ({profile,geminiApiKeyEnc:null}) }
}
globalThis.prisma = db
const {career} = await import('../dist/routes/career.js')
delete globalThis.prisma

test('review checks visibility, scopes application status and sends no resume or key', async t => {
  const app = express()
  app.use((req,res,next)=>{ res.locals.user={id:'member'}; next() })
  app.use(career)
  app.use(errorHandler)
  const server = app.listen(0,'127.0.0.1')
  t.after(()=>server.close())
  await once(server,'listening')
  const post = id => fetch('http://127.0.0.1:'+server.address().port+'/copilot/'+id,
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'review'})})
  assert.equal((await post('private')).status,404)
  const r=await post('visible')
  assert.equal(r.status,200)
  assert.match(r.headers.get('cache-control'),/no-store/)
  assert.doesNotMatch(await r.text(),/Created a Postgres database|geminiApiKeyEnc/)
})

test('draft generation and grounded research use separate payloads and cache identical drafts', async t => {
  const {env} = await import('../dist/config/env.js')
  const oldKey = env.GEMINI_API_KEY
  const oldGroq = env.GROQ_API_KEY
  const original = globalThis.fetch
  env.GEMINI_API_KEY = 'fixture-key'
  env.GROQ_API_KEY = 'fixture-key'
  t.after(() => { globalThis.fetch=original; env.GEMINI_API_KEY=oldKey; env.GROQ_API_KEY=oldGroq })
  const requests = []
  const advice = assess(job,profile,false).advice
  globalThis.fetch = async (url, opts) => {
    if (String(url).startsWith('http://127.0.0.1:')) return original(url,opts)
    const payload = JSON.parse(opts.body)
    requests.push(payload)
    if (payload.messages) return Response.json({choices:[{message:{content:JSON.stringify(advice)}}]})
    return Response.json({candidates:[{finishReason:'STOP',
      content:{parts:[{text:payload.tools ? 'Example company brief' : JSON.stringify(advice)}]},
      groundingMetadata:{groundingChunks:[{web:{title:'Example',uri:'https://example.org'}},{web:{uri:'javascript:void(0)'}}]}
    }]})
  }
  const app = express()
  app.use((req,res,next)=>{res.locals.user={id:'member'};next()})
  app.use(career)
  app.use(errorHandler)
  const server = app.listen(0,'127.0.0.1')
  t.after(()=>server.close())
  await once(server,'listening')
  const post = async action => {
    const r = await fetch('http://127.0.0.1:'+server.address().port+'/copilot/visible',
      {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action})})
    assert.equal(r.status,200)
    return r.json()
  }
  assert.equal((await post('draft')).letter,advice.letter)
  await post('draft')
  assert.equal(requests.length,1)
  assert.equal((await post('groq')).questions.length,3)
  assert.equal((await post('research')).sources.length,1)
  assert.deepEqual(JSON.parse(requests[2].contents[0].parts[0].text),{company:job.company,role:job.role})
  assert.doesNotMatch(JSON.stringify(requests),/Created a Postgres database/)
})
