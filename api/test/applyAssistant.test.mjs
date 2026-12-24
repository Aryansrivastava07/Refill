import assert from 'node:assert/strict';
import test from 'node:test';
import { answerApplicationQuestion } from '../dist/lib/applyAssistant.js';
import { encryptSecret } from '../dist/lib/crypto.js';
import { callLightweightFallback, redactContactPii } from '../dist/lib/lightweightLlm.js';
import { HttpError } from '../dist/middleware/errorHandler.js';

const sampleProfile = {
  fullName: 'Anika Rao',
  email: 'anika@example.com',
  phone: '+91 9876543210',
  location: 'Bengaluru, India',
  linkedinUrl: 'https://linkedin.com/in/anikarao',
  githubUrl: 'https://github.com/anikarao',
  portfolioUrl: 'https://anikarao.dev',
  experienceLevel: 'MID',
  yearsOfExperience: 3,
  targetRoles: ['Frontend Engineer', 'Full-Stack Engineer'],
  skills: ['React', 'TypeScript', 'Next.js', 'Node.js', 'PostgreSQL'],
  workModes: ['REMOTE', 'HYBRID'],
  rawResumeText: 'Built React & TypeScript design systems and Node.js payment dashboards.',
  parsedJson: { projects: ['Checkout Flow Redesign in React & TypeScript'] },
};

const { encrypted: dummyEncKey } = encryptSecret('AIzaSyDummyTestGeminiKey1234567890');

test('answerApplicationQuestion handles deterministic profile questions with zero AI calls', async () => {
  let calledAi = false;
  const linkedin = await answerApplicationQuestion(
    'user-1',
    { question: 'LinkedIn Profile URL?' },
    {
      loadProfileAndJob: async () => ({ geminiApiKeyEnc: dummyEncKey, profile: sampleProfile }),
      geminiExtract: async () => {
        calledAi = true;
        throw new Error('should not call Gemini');
      },
    },
  );
  assert.equal(calledAi, false);
  assert.equal(linkedin.provider, 'profile');
  assert.equal(linkedin.modelUsed, 'profile-direct');
  assert.equal(linkedin.answer, 'https://linkedin.com/in/anikarao');

  const exp = await answerApplicationQuestion(
    'user-1',
    { question: 'Total years of experience?', fieldType: 'number' },
    { loadProfileAndJob: async () => ({ geminiApiKeyEnc: dummyEncKey, profile: sampleProfile }) },
  );
  assert.equal(exp.answer, '3');
  assert.equal(exp.provider, 'profile');
});

test('answerApplicationQuestion uses Gemini first, and falls back to secondary lightweight free model when Gemini fails', async t => {
  const primary = await answerApplicationQuestion(
    'user-1',
    {
      question: 'Why do you want to join Razorpay?',
      maxLength: 140,
      jobContext: { company: 'Razorpay', role: 'Frontend Engineer' },
    },
    {
      loadProfileAndJob: async () => ({
        geminiApiKeyEnc: dummyEncKey,
        profile: sampleProfile,
        job: { company: 'Razorpay', role: 'Frontend Engineer', skills: ['React', 'TypeScript'], summary: 'Payments UI' },
      }),
      geminiExtract: async () => ({
        answer: 'I have 3 years of experience building React and TypeScript checkout interfaces and want to scale Razorpay merchant UX.',
        selectedOption: '',
        confidence: 'HIGH',
        usedEvidence: ['3 years experience', 'Checkout Flow Redesign'],
        missingFacts: [],
      }),
    },
  );
  assert.equal(primary.provider, 'gemini');
  assert.equal(primary.fallbackUsed, false);
  assert.ok(primary.answer.length <= 140);

  // Now simulate Gemini failing (e.g., quota exhausted / 429) -> fallback to Groq llama-3.1-8b-instant
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(String(url), /api\.groq\.com/);
    return Response.json({
      choices: [{
        message: {
          content: JSON.stringify({
            answer: 'With 3 years of React and TypeScript experience including my Checkout Flow Redesign project, I can ramp up fast at Razorpay.',
            selectedOption: 'Yes',
            confidence: 'HIGH',
            usedEvidence: ['React', 'TypeScript'],
            missingFacts: [],
          }),
        },
      }],
    });
  });

  const failedOver = await answerApplicationQuestion(
    'user-1',
    {
      question: 'Describe your relevant React & TypeScript experience for this role.',
      fieldType: 'select',
      options: ['Yes', 'No'],
      maxLength: 200,
    },
    {
      loadProfileAndJob: async () => ({ geminiApiKeyEnc: dummyEncKey, profile: sampleProfile }),
      geminiExtract: async () => {
        throw new HttpError(429, 'Gemini quota reached');
      },
      providersOverride: [{
        provider: 'groq',
        endpoint: 'https://api.groq.com/openai/v1/chat/completions',
        model: 'llama-3.1-8b-instant',
        apiKey: 'gsk_dummy',
      }],
    },
  );
  assert.equal(failedOver.provider, 'groq');
  assert.equal(failedOver.modelUsed, 'llama-3.1-8b-instant (groq)');
  assert.equal(failedOver.fallbackUsed, true);
  assert.equal(failedOver.selectedOption, 'Yes');
  assert.match(failedOver.primaryError || '', /quota/);
  assert.match(failedOver.answer, /React/);
});

test('callLightweightFallback scrubs contact PII on unauthenticated public fallback and degrades cleanly to resume-local', async t => {
  assert.equal(redactContactPii('Contact anika@example.com or +91 9876543210'), 'Contact [redacted-email] or [redacted-phone]');

  let interceptedBody = '';
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    interceptedBody = String((init && typeof init === 'object' && 'body' in init && init.body) || '');
    return Response.json({
      choices: [{
        message: {
          content: JSON.stringify({
            answer: 'I have 3 years of experience with React and TypeScript.',
            selectedOption: '',
            confidence: 'HIGH',
            usedEvidence: ['React'],
            missingFacts: [],
          }),
        },
      }],
    });
  });

  const secondary = await callLightweightFallback({
    systemPrompt: 'Answer concisely.',
    userPrompt: 'Candidate email anika@example.com phone +91 9876543210 built React apps.',
    schema: (await import('../dist/lib/applyAssistant.js')).answerQuestionOutputSchema,
    providers: [{
      provider: 'pollinations',
      endpoint: 'https://text.pollinations.ai/openai',
      model: 'openai-fast',
      unauthenticated: true,
    }],
  });
  assert.equal(secondary.provider, 'pollinations');
  assert.ok(!interceptedBody.includes('anika@example.com'));
  assert.ok(!interceptedBody.includes('9876543210'));

  // Simulate total LLM outage -> local resume synthesizer flags missing compensation/notice facts cleanly
  const offlineFallback = await answerApplicationQuestion(
    'user-1',
    { question: 'What is your notice period and expected CTC?' },
    {
      loadProfileAndJob: async () => ({ geminiApiKeyEnc: null, profile: sampleProfile }),
      fallbackLlm: async () => {
        throw new Error('Network unreachable');
      },
    },
  );
  assert.equal(offlineFallback.provider, 'local');
  assert.equal(offlineFallback.modelUsed, 'resume-local');
  assert.equal(offlineFallback.confidence, 'NEEDS_INPUT');
  assert.equal(offlineFallback.fallbackUsed, true);
  assert.ok(offlineFallback.missingFacts.length >= 2);
});
