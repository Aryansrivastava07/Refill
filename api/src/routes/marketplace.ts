import { excludedFromDiscovery, catalogueMessage } from '../lib/cataloguePolicy.js';
import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { handle, HttpError } from '../middleware/errorHandler.js';
import { leadKey } from '../lib/leadKey.js';
import { matchAlerts } from '../lib/matchAlerts.js';
import { skillKey } from '../lib/matching.js';

export const marketplace = Router();
marketplace.use(express.json({ limit: '16kb' }));
const limit = rateLimit({ windowMs: 60000, limit: 30, keyGenerator: (_, res) => res.locals.user.id,
  message: { error: 'Please wait a minute before continuing.' } });
const short = z.string().trim().min(1).max(120);
const list = z.array(short).max(30).transform(items => [...new Set(items)]);
const https = z.string().trim().url().max(1000).refine(value => {
  if (!URL.canParse(value)) return false;
  const u = new URL(value);
  return u.protocol === 'https:' && !u.username && !u.password;
}, 'Use an HTTPS address.');
const admin = (id: string) => (process.env.RECRUITER_REVIEWER_IDS || '').split(',').map(s => s.trim()).includes(id);
const cardFields = { id: true, alias: true, headline: true, skills: true, summary: true, location: true, years: true } as const;
const listing = { id: true, role: true, company: true, location: true, applyUrl: true, skills: true, summary: true,
  compensation: true, deadline: true, linkStatus: true, createdAt: true } as const;
const open = () => ({ linkStatus: 'OPEN' as const, deadline: { gt: new Date() } });
async function employer(userId: string) {
  const account = await prisma.recruiter.findUnique({ where: { userId } });
  if (account?.status !== 'approved') throw new HttpError(403, 'Recruiter approval required.');
  return account;
}
function discoverable(userId: string, company: string) {
  return { visible: true, userId: { not: userId }, NOT: { blocked: { has: company.trim().toLowerCase() } } };
}

marketplace.get('/', handle(async (_, res) => {
  const userId = res.locals.user.id;
  const [card, recruiter, jobs, invitations, reviews] = await Promise.all([
    prisma.talentCard.findUnique({ where: { userId } }),
    prisma.recruiter.findUnique({ where: { userId } }),
    prisma.hiringOpening.findMany({
      where: { recruiter: { status: 'approved' }, job: open() }, take: 100,
      orderBy: { createdAt: 'desc' }, select: { job: { select: listing } },
    }),
    prisma.hiringInvitation.findMany({
      where: { card: { userId }, opening: { recruiter: { status: 'approved' } } },
      orderBy: { createdAt: 'desc' }, select: { id: true, status: true, message: true, contact: true,
        opening: { select: { recruiter: { select: { name: true, website: true } }, job: { select: listing } } } },
    }),
    admin(userId) ? prisma.recruiter.findMany({
      where: { userId: { not: userId }, status: { in: ['pending', 'approved'] } },
      orderBy: { createdAt: 'desc' }, include: { user: { select: { email: true } } },
    }) : null,
  ]);
  const openings = recruiter?.status === 'approved' ? await prisma.hiringOpening.findMany({
    where: { recruiterId: recruiter.id }, orderBy: { createdAt: 'desc' },
    select: { id: true, job: { select: listing }, invitations: {
      where: { card: discoverable(userId, recruiter.company) },
      select: { id: true, status: true, cardId: true, contact: true, card: { select: { alias: true } } },
    } },
  }) : [];
  res.json({ card, recruiter, jobs: jobs.map(o => o.job), openings, invitations, reviews });
}));

marketplace.put('/card', handle(async (req, res) => {
  const userId = res.locals.user.id;
  const input = z.object({
    visible: z.boolean(), alias: short, headline: short, location: short,
    summary: z.string().trim().max(900), years: z.number().int().min(0).max(80),
    skills: list, blocked: list.transform(items => items.map(s => s.toLowerCase())),
  }).strict().parse(req.body);
  await prisma.$transaction(async tx => {
    const card = await tx.talentCard.upsert({ where: { userId }, create: { userId, ...input }, update: input });
    if (!input.visible || input.blocked.length) {
      await tx.hiringInvitation.updateMany({
        where: { cardId: card.id, status: { in: ['pending','accepted'] },
          ...(input.visible ? { opening: { recruiter: { company: { in: input.blocked, mode: 'insensitive' as const } } } } : {}) },
        data: { contact: null, status: 'declined' },
      });
    }
  });
  res.sendStatus(204);
}));

marketplace.post('/recruiter', limit, handle(async (req, res) => {
  const userId = res.locals.user.id;
  const data = z.object({ company: short, name: short, website: https }).strict().parse(req.body);
  const result = await prisma.recruiter.createMany({ data: [{ userId, ...data }], skipDuplicates: true });
  if (!result.count) throw new HttpError(409, 'You already have a recruiter request.');
  res.sendStatus(204);
}));

marketplace.patch('/review/:id', handle(async (req, res) => {
  const userId = res.locals.user.id;
  if (!admin(userId)) throw new HttpError(403, 'Reviewer access required.');
  const { status } = z.object({ status: z.enum(['approved', 'declined']) }).parse(req.body);
  const id = String(req.params.id);
  await prisma.$transaction(async tx => {
    const change = await tx.recruiter.updateMany({ where: {
      id, userId: { not: userId }, status: status === 'approved' ? 'pending' : { in: ['pending', 'approved'] },
    }, data: { status } });
    if (!change.count) throw new HttpError(409, 'Recruiter access has changed.');
    if (status === 'declined') await tx.jobLead.updateMany({ where: { opening: { recruiterId: id } },
      data: { linkStatus: 'EXPIRED', discoveryExcluded: true } });
  });
  res.sendStatus(204);
}));

marketplace.post('/openings', limit, handle(async (req, res) => {
  const recruiter = await employer(res.locals.user.id);
  const data = z.object({
    role: short, location: short, applyUrl: https, skills: list,
    compensation: z.string().trim().max(140), summary: z.string().trim().min(30).max(4000),
    deadline: z.coerce.date().refine(d => d.getTime() > Date.now(), 'Choose a future deadline.'),
  }).strict().parse(req.body);
  if (excludedFromDiscovery(data)) throw new HttpError(422, catalogueMessage);
  const dedupeKey = leadKey(recruiter.company, data.role, data.applyUrl);
  const scopeKey = 'employer:' + recruiter.id;
  if (await prisma.jobLead.findUnique({ where: { scopeKey_dedupeKey: { scopeKey, dedupeKey } }, select: { id: true } }))
    throw new HttpError(409, 'This listing already exists. Use a distinct application URL for a new opening.');
  await prisma.hiringOpening.create({ data: {
    recruiter: { connect: { id: recruiter.id, status: 'approved' } },
    job: { create: {
      ...data, company: recruiter.company, scopeKey, dedupeKey,
      sourceType: 'MANUAL', sourceChannel: 'marketplace', attribution: 'Employer listing',
      sourceUrl: data.applyUrl, postedAt: new Date(), rawSourceText: data.summary,
    } },
  } });
  void matchAlerts().catch(() => console.warn('Marketplace alerts deferred'));
  res.sendStatus(204);
}));

marketplace.delete('/openings/:id', handle(async (req, res) => {
  const recruiter = await employer(res.locals.user.id);
  const result = await prisma.jobLead.updateMany({
    where: { opening: { id: String(req.params.id), recruiterId: recruiter.id } },
    data: { linkStatus: 'EXPIRED', discoveryExcluded: true },
  });
  if (!result.count) throw new HttpError(404, 'Opening not found.');
  res.sendStatus(204);
}));

marketplace.get('/candidates', limit, handle(async (req, res) => {
  const recruiter = await employer(res.locals.user.id);
  const query = z.object({ opening: short, q: z.string().trim().max(100).default(''),
    location: z.string().trim().max(100).default(''), years: z.coerce.number().int().min(0).max(80).default(0) }).parse(req.query);
  const role = await prisma.hiringOpening.findFirst({
    where: { id: query.opening, recruiterId: recruiter.id, job: open() }, select: { job: { select: { skills: true } } },
  });
  if (!role) throw new HttpError(404, 'Choose one of your active openings.');
  const cards = await prisma.talentCard.findMany({
    where: { ...discoverable(recruiter.userId, recruiter.company), years: { gte: query.years },
      location: { contains: query.location, mode: 'insensitive' } },
    select: cardFields, orderBy: { updatedAt: 'desc' }, take: 500,
  });
  const skills = new Set(role.job.skills.map(skillKey));
  const terms = query.q.toLowerCase().split(/[\s,]+/).filter(Boolean);
  const matches = cards.filter(card => {
    const text = [card.headline, card.summary, ...card.skills].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  }).map(card => ({ ...card, overlap: card.skills.filter(s => skills.has(skillKey(s))) }));
  res.json(matches.sort((a, b) => b.overlap.length - a.overlap.length).slice(0, 40));
}));

marketplace.post('/invitations', limit, handle(async (req, res) => {
  const recruiter = await employer(res.locals.user.id);
  const data = z.object({ openingId: short, cardId: short, message: z.string().trim().min(10).max(1200) }).strict().parse(req.body);
  const [opening, card] = await Promise.all([
    prisma.hiringOpening.findFirst({ where: { id: data.openingId, recruiterId: recruiter.id, job: open() } }),
    prisma.talentCard.findFirst({ where: { id: data.cardId, ...discoverable(recruiter.userId, recruiter.company) } }),
  ]);
  if (!opening || !card) throw new HttpError(404, 'Opening or candidate unavailable.');
  const result = await prisma.hiringInvitation.createMany({ data: [data], skipDuplicates: true });
  if (!result.count) throw new HttpError(409, 'Already contacted for this opening.');
  res.sendStatus(204);
}));

marketplace.patch('/invitations/:id', handle(async (req, res) => {
  const { accept } = z.object({ accept: z.boolean() }).parse(req.body);
  const { id: userId, email } = res.locals.user;
  const result = await prisma.hiringInvitation.updateMany({
    where: { id: String(req.params.id), card: { userId, ...(accept ? { visible: true } : {}) },
      status: accept ? 'pending' : { in: ['pending','accepted'] },
      ...(accept ? { opening: { job: open(), recruiter: { status: 'approved' } } } : {}) },
    data: { status: accept ? 'accepted' : 'declined', contact: accept ? email : null },
  });
  if (!result.count) throw new HttpError(409, 'Check card visibility and invitation status.');
  res.sendStatus(204);
}));
