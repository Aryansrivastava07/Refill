import assert from 'node:assert/strict';
import test from 'node:test';
import { eligibleQueueItems, minimumMatch, morningSelection } from '../dist/lib/morningQueue.js';

test('morning selection keeps six curated matches and every capture in rank order', () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({
    id: i, jobLead: { ownerId: [0, 3, 10].includes(i) ? 'candidate' : null },
  }));
  assert.deepEqual(morningSelection(rows).map(row => row.id), [0, 1, 2, 3, 4, 5, 6, 7, 10]);
  assert.equal(rows.length, 11);
});

test('eligibleQueueItems requires minimumMatch for curated leads while always allowing user-saved leads', () => {
  const where = eligibleQueueItems('user-1', new Date());
  assert.deepEqual(where.OR, [
    { matchScore: { gte: minimumMatch } },
    { jobLead: { ownerId: 'user-1' } },
  ]);
});
