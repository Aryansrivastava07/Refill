import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyJobFilters, matchesJobFilters, countActiveFilters } from '../src/JobFilters.tsx'

const matches = (years, job) => matchesJobFilters(
  { role: 'Engineer', company: 'Example', sourceType: 'MANUAL', ...job },
  { ...emptyJobFilters, years }
)

test('slider includes both boundaries and respects numeric requirements over inferred levels', () => {
  const job = { minYearsExp: 2, maxYearsExp: 4, experienceLevel: 'SENIOR' }
  assert.deepEqual([1, 2, 3, 4, 5].map(y => matches(y, job)), [false, true, true, true, false])
  assert.equal(matches(8, { experienceText: '3+ years' }), true)
  assert.equal(matches(20, { minYearsExp: 22 }), true)
  assert.equal(matches(0, { experienceLevel: 'FRESHER' }), true)
})

test('unknown experience is included only when the slider is unrestricted', () => {
  assert.equal(matches(-1, {}), true)
  assert.equal(matches(0, {}), false)
  assert.equal(countActiveFilters({ ...emptyJobFilters, years: 0 }), 1)
  assert.equal(countActiveFilters(emptyJobFilters), 0)
})
