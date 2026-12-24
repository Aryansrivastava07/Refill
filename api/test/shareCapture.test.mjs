import assert from 'node:assert/strict';
import test from 'node:test';

test('a new reel starts immediately, ignores duplicate shares and saves the verified job with the task', async t => {
  const url = 'https://www.instagram.com/reel/demo/';
  const direct = 'https://1.1.1.1/jobs/42';
  const payload = { url, text: 'See the original opening here. Use the application portal to find qualifications and other information. ' + direct };
  let task, saved, requestCount = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let done;
  const completed = new Promise(resolve => { done = resolve; });
  globalThis.prisma = {
    $transaction: async callback => callback(globalThis.prisma),
    $queryRaw: async () => [],
    user: {
      findUnique: async () => { throw Error('test without an API key'); },
      findUniqueOrThrow: async () => ({ name: 'Test', profile: null }),
    },
    ingestionTask: {
      findFirst: async () => task,
      create: async ({ data }) => (task = { id: 'task', ...data }),
      updateMany: async ({ data }) => { Object.assign(task, data); done(); return { count: 1 }; },
    },
    jobLead: {
      findMany: async () => [],
      upsert: async ({ create }) => { saved = create; return { id: 'lead' }; },
    },
    queueItem: { upsert: async () => ({}) },
  };
  t.after(() => { delete globalThis.prisma; });
  t.mock.method(globalThis, 'fetch', async target => {
    requestCount++;
    assert.equal(target, direct);
    await gate;
    return new Response('<script type="application/ld+json">' + JSON.stringify({
      '@type': 'JobPosting', title: 'Web Engineer', hiringOrganization: { name: 'Example' },
      description: 'Develop React applications.', validThrough: '2029-12-31',
    }) + '</script>');
  });
  const { enqueueReelExtractionTask } = await import('../dist/lib/capture.js');
  const first = await enqueueReelExtractionTask('user', payload);
  assert.equal(first.status, 'PROCESSING');
  const second = await enqueueReelExtractionTask('user', payload);
  assert.equal(second.id, first.id);
  release();
  await completed;
  assert.equal(requestCount, 1);
  assert.equal(task.status, 'COMPLETED');
  assert.equal(task.resultLeadId, 'lead');
  assert.equal(saved.sourceUrl, url);
  assert.equal(saved.applyUrl, direct);
  assert.equal(saved.company, 'Example');
  assert.equal(saved.deadline.toISOString(), '2029-12-31T18:29:59.999Z');
});
