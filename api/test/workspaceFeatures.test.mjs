import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareAnswers, resumeFit } from '../dist/lib/applicationPrep.js'
import { duplicateIndex } from '../dist/lib/opportunities.js'
import { referralPriority } from '../dist/lib/referralFinder.js'

test('resume ranking rewards skill matches and does not invent work eligibility', () => {
  const job = { role: 'Backend Developer', company: 'Example', skills: ['Python', 'Django'] }
  assert.ok(resumeFit(job, 'Python Django').score > resumeFit(job, 'Frontend React').score)
  const fields = ['Years of experience', 'Relevant skills', 'Years of experience in Python', 'Are you authorized to work?', 'Why this role?']
    .map((label,i) => ({ label, name: String(i), type: 'input_text' }))
  const result = prepareAnswers(fields, { skills: ['Python'], yearsOfExperience: 0 }, job)
  assert.equal(result[0], '0')
  assert.equal(result[1], 'Python')
  assert.equal(result[2], undefined)
  assert.equal(result[3], undefined)
  assert.match(result[4], /Example/)
  assert.doesNotMatch(result[4], /Django/)
})

test('duplicates flag prior applications across sources while preserving distinct roles', () => {
  const job = { id: 'a', role: 'Developer', company: 'Acme Inc', location: 'Bengaluru', sourceType: 'LEVER', applyUrl: 'https://jobs.example/a?utm_medium=social' }
  const detect = duplicateIndex([{ jobLead: job, status: 'APPLIED' }])
  assert.equal(detect('a', job), undefined)
  assert.equal(detect('b', { ...job, role: 'Dev', sourceType: 'INSTAGRAM_REEL', applyUrl: 'https://jobs.example/a' }).applied, true)
  assert.deepEqual(detect('c', { ...job, company: 'Acme', location: 'Bangalore', sourceType: 'TELEGRAM_POST', applyUrl: '' }).sources, ['LEVER'])
  assert.equal(detect('d', { ...job, role: 'Data analyst', applyUrl: '' }), undefined)
})

test('referral signals distinguish volunteers, school mentions and related roles', () => {
  const rank = headline => referralPriority(headline, 'Backend Developer', 'IIT Bombay').points
  assert.ok(rank('Happy to refer') > rank('IIT Bombay'))
  assert.ok(rank('IIT Bombay') > rank('Backend Developer'))
  assert.ok(rank('Backend Developer') > rank('Recruiter'))
  assert.equal(rank('Not offering referrals'), 0)
})
