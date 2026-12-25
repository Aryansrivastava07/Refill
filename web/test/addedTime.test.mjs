import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyJobFilters, matchesJobFilters, countActiveFilters } from '../src/JobFilters.tsx'

test('added time is an inclusive IST minute range independent of posting date', () => {
  const range = { ...emptyJobFilters, addedFrom: '2026-12-25T11:00', addedThrough: '2026-12-25T11:00' }
  const matches = (createdAt, filters = range) => matchesJobFilters({
    role: 'Engineer', company: 'Example', sourceType: 'MANUAL', createdAt, postedAt: '2026-01-01'
  }, filters)
  assert.equal(matches('2026-12-25T05:29:59Z'), false)
  assert.equal(matches('2026-12-25T05:30:00Z'), true)
  assert.equal(matches('2026-12-25T05:30:59.999Z'), true)
  assert.equal(matches('2026-12-25T05:31:00Z'), false)
  assert.equal(matches(undefined), false)
  assert.equal(matches(undefined, emptyJobFilters), true)
  assert.equal(matches('2026-12-24T21:00:00Z', { ...range, addedFrom: '' }), true)
  assert.equal(countActiveFilters(range), 1)
})

test('all freshness presets use a rolling window', () => {
  const now = Date.parse('2026-12-25T05:30:00Z')
  for (const hours of [1, 3, 6, 24, 168]) {
    const match = age => matchesJobFilters({ role: 'Dev', company: 'Example', sourceType: 'MANUAL',
      createdAt: new Date(now - age).toISOString() }, { ...emptyJobFilters, hours }, now)
    assert.equal(match(hours * 3600000), true)
    assert.equal(match(hours * 3600000 + 1), false)
    assert.equal(match(-1), false)
  }
})
