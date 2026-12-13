import assert from 'node:assert/strict';
import test from 'node:test';
import { candidateSchema, extract } from '../dist/lib/gemini.js';
import { parseLlmJson } from '../dist/lib/llmJson.js';

const profile = {
  fullName: 'Sample Candidate', email: 'email withheld', phone: '', location: '',
  linkedinUrl: 'linkedin.com/in/sample', githubUrl: null, portfolioUrl: 'javascript:example',
  yearsOfExperience: null, experienceLevel: 'UNKNOWN', skills: ['SQL'], projects: [],
  workModes: [], targetRoles: [], rawResumeText: 'Project included ```sql SELECT 1```.',
};

test('a resume keeps valid details around incomplete contacts and embedded code fences', () => {
  const parsed = parseLlmJson(JSON.stringify(profile), candidateSchema);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.linkedinUrl, 'https://linkedin.com/in/sample');
  assert.deepEqual([parsed.data.email, parsed.data.githubUrl, parsed.data.portfolioUrl], ['', '', '']);
  assert.equal(parsed.data.rawResumeText, profile.rawResumeText);
});

test('invalid structured output is retried once with the field name and original input', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body));
    const data = requests.length === 1 ? { ...profile, experienceLevel: 'entry-ish' } : profile;
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(data) }] } }] });
  });
  const result = await extract('fixture', 'Parse resume', [{text: 'Sample Candidate, SQL'}], candidateSchema);
  assert.equal(result.fullName, profile.fullName);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].contents, requests[0].contents);
  assert.match(requests[1].systemInstruction.parts.at(-1).text, /experienceLevel/);
});
