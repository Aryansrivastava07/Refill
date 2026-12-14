import assert from 'node:assert/strict';
import test from 'node:test';

test('catalogue search ranks an eligible job after two full database batches', async () => {
  const base = { company: 'Example', location: 'Noida, India', role: 'Hardware Engineer',
    sourceType: 'MANUAL', workMode: 'ONSITE', experienceLevel: 'UNKNOWN', skills: ['React'],
    scrapedAt: new Date('2026-01-01'), summary: '', rawSourceText: '' };
  let offset = 0;
  globalThis.prisma = { $queryRaw: async () => {
    const size = offset < 1000 ? 500 : 1;
    return Array.from({ length: size }, () => {
      const id = String(++offset);
      return { ...base, id, applyUrl: 'https://example.org/jobs/' + id,
        role: offset === 1001 ? 'React Developer' : base.role };
    });
  } };
  try {
    const { naturalLanguageJobSearch } = await import('../dist/lib/nlSearch.js');
    const result = await naturalLanguageJobSearch({ query: 'React developer Noida' });
    assert.equal(result.openCheckedCount, 1001);
    assert.deepEqual(result.results.map(job => job.id), ['1001']);
  } finally {
    delete globalThis.prisma;
  }
});
