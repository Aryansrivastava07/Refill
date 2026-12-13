import express, { Router } from 'express';
import { captureLead, captureSchema, userKey } from '../lib/capture.js';
import { wakeSnoozed } from '../lib/queue.js';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { encryptSecret } from '../lib/crypto.js';
import { candidateSchema, editableProfileSchema, extract } from '../lib/gemini.js';
import { fileSchema, resumePart } from '../lib/uploads.js';
import { handle, HttpError } from '../middleware/errorHandler.js';
import { requireUser } from './auth.js';

import { integrations } from './integrations.js';
export const workspace = Router();
workspace.use(requireUser);
workspace.use('/integrations', integrations);
const body = express.json({ limit: '6mb' });
const aiLimit = rateLimit({ windowMs: 60000, limit: 10, keyGenerator: (_req, res) => res.locals.user.id, message: { error: 'Please wait a minute before parsing another item.' } });
const keyResponse = { geminiKeyLast4: true } as const;
workspace.put('/key', express.json({ limit: '2kb' }), handle(async (req, res) => {
  const { key } = z.object({
    key: z.string().trim().min(16).max(1024).regex(/^[\w.-]+$/, 'Paste the Gemini API key from Google AI Studio without quotes or spaces.'),
  }).parse(req.body);
  const { encrypted, last4 } = encryptSecret(key);
  res.json(await prisma.user.update({ where: { id: res.locals.user.id }, data: { geminiApiKeyEnc: encrypted, geminiKeyLast4: last4 }, select: keyResponse }));
}));
workspace.delete('/key', handle(async (_req, res) => {
  res.json(await prisma.user.update({ where: { id: res.locals.user.id }, data: { geminiApiKeyEnc: null, geminiKeyLast4: null }, select: keyResponse }));
}));
workspace.get('/profile', handle(async (_req, res) => {
  res.json(await prisma.candidateProfile.findUnique({ where: { userId: res.locals.user.id }, select: { parsedJson: true, resumeFileName: true } }));
}));
const profileSelection = { parsedJson: true, resumeFileName: true } as const;
workspace.put('/profile', body, handle(async (req, res) => {
  const edited = editableProfileSchema.parse(req.body);
  const { projects: _, ...fields } = edited;
  const userId = res.locals.user.id;
  const existing = await prisma.candidateProfile.findUnique({ where: { userId }, select: { rawResumeText: true } });
  const data = { ...fields, parsedJson: { ...edited, rawResumeText: existing?.rawResumeText ?? '' } };
  res.json(await prisma.candidateProfile.upsert({ where: { userId }, create: { userId, ...data }, update: data, select: profileSelection }));
}));

const resumeInput = z.union([z.object({ text: z.string().min(1).max(100000).refine(s => !!s.trim()) }).strict(), z.object({ file: fileSchema }).strict()]);
function saveResume(userId: string, input: z.infer<typeof resumeInput>) {
  const data = 'file' in input
    ? { name: input.file.name, content: Buffer.from(input.file.base64, 'base64') }
    : { name: 'resume.txt', content: Buffer.from(input.text, 'utf8') };
  return prisma.savedResume.upsert({ where: { userId }, create: { userId, ...data }, update: data, select: { name: true } });
}
workspace.get('/resume', handle(async (_req, res) => {
  res.json(await prisma.savedResume.findUnique({ where: { userId: res.locals.user.id }, select: { name: true } }));
}));
workspace.get('/resume/download', handle(async (_req, res) => {
  const resume = await prisma.savedResume.findUnique({ where: { userId: res.locals.user.id } });
  if (!resume) throw new HttpError(404, 'Save a resume first.');
  res.attachment(resume.name.replace(/[\\/\x00-\x1f\x7f]/g, '_')).send(Buffer.from(resume.content));
}));
workspace.put('/resume', body, handle(async (req, res) => {
  const input = resumeInput.parse(req.body);
  if ('file' in input) await resumePart(input.file);
  res.json(await saveResume(res.locals.user.id, input));
}));
workspace.post('/profile', aiLimit, body, handle(async (req, res) => {
  const input = resumeInput.parse(req.body);
  const userId = res.locals.user.id;
  const key = await userKey(userId);
  const part = 'file' in input ? await resumePart(input.file) : { text: input.text };
  const parsed = await extract(key, 'Parse this candidate resume. Transcribe its readable text into rawResumeText. For unrelated content leave all fields empty.', [part], candidateSchema);
  if (!(parsed.fullName || parsed.skills.length || parsed.projects.length || parsed.email)) throw new HttpError(422, 'No candidate details were found in this resume.');
  const { projects: _, ...fields } = parsed;
  const data = { ...fields, parsedJson: parsed, rawResumeText: 'text' in part ? part.text : parsed.rawResumeText, resumeFileName: 'file' in input ? input.file.name : null };
  const [profile] = await prisma.$transaction([
    prisma.candidateProfile.upsert({ where: { userId }, create: { userId, ...data }, update: data, select: profileSelection }),
    saveResume(userId, input),
  ]);
  res.json(profile);
}));
workspace.get('/leads', handle(async (_req, res) => {
  await wakeSnoozed(res.locals.user.id);
  res.json(await prisma.queueItem.findMany({ where: { userId: res.locals.user.id }, select: { status: true, matchScore: true, matchReason: true, coldEmailSubject: true, coldEmailBody: true, referralDmBody: true, jobLead: { select: {
    id: true, company: true, role: true, location: true, sourceType: true, sourceUrl: true, applyUrl: true, skills: true,
    linkStatus: true, attribution: true, eligibility: true, deadline: true, recruiterEmail: true, workMode: true, experienceLevel: true,
  } } }, orderBy: [{ matchScore: 'desc' }, { createdAt: 'desc' }] }));
}));
workspace.post('/leads', aiLimit, body, handle(async (req, res) => {
  res.json({ id: await captureLead(res.locals.user.id, captureSchema.parse(req.body)) });
}));
workspace.patch('/leads/:id', express.json({ limit: '1kb' }), handle(async (req, res) => {
  const { status } = z.object({ status: z.enum(['APPLIED','QUEUED','SNOOZED','SKIPPED']) }).parse(req.body);
  const result = await prisma.queueItem.updateMany({ where: { userId: res.locals.user.id, jobLeadId: String(req.params.id) }, data: {
    status, appliedAt: status === 'APPLIED' ? new Date() : null, snoozedUntil: status === 'SNOOZED' ? new Date(Date.now() + 86400000) : null,
  } });
  if (!result.count) throw new HttpError(404, 'Lead not found.');
  res.sendStatus(204);
}));
