import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { excludedFromDiscovery } from '../dist/lib/cataloguePolicy.js'

const cases = JSON.parse(readFileSync(new URL('../../worker/tests/catalogue_cases.json',import.meta.url),'utf8'))
test('technical roles and required minimum experience agree with worker fixtures', () => {
  for (const [role, expected, minYearsExp, experienceText, rawSourceText, experienceLevel] of cases) {
    const job = { role, minYearsExp, experienceText, rawSourceText, experienceLevel }
    assert.equal(excludedFromDiscovery(job), expected, JSON.stringify(job))
  }
})
