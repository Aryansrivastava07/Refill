import type { LinkStatus } from '@prisma/client';
import { env } from '../config/env.js';
import { prisma } from './prisma.js';
import { leadKey } from './leadKey.js';
import { greenhouse, lever, ashby } from '../scrapers/ats.js';
import { remotive, himalayas } from '../scrapers/remote.js';
import type { Board } from '../scrapers/shared.js';

export function boards() {
  return [
    ...(env.ENABLE_GREENHOUSE ? env.GREENHOUSE_SLUGS.map(greenhouse) : []),
    ...(env.ENABLE_LEVER ? env.LEVER_SLUGS.map(lever) : []),
    ...(env.ENABLE_ASHBY ? env.ASHBY_SLUGS.map(ashby) : []),
    ...(env.ENABLE_HIMALAYAS ? [himalayas] : []), ...(env.ENABLE_REMOTIVE ? [remotive] : []),
  ];
}
export async function refreshBoard(board: Board) {
  const now = new Date();
  const rows = await board.load();
  const unique = new Map(rows.map(j => [leadKey(j.company, j.role, j.applyUrl), j]));
  const data = [...unique].map(([dedupeKey, j]) => ({
    dedupeKey, scopeKey: 'global', boardKey: board.key, sourceType: board.source, company: j.company, role: j.role,
    compensation: j.compensation || null,
    applyUrl: j.applyUrl, sourceUrl: j.sourceUrl, location: j.location, skills: j.skills, deadline: j.deadline,
    workMode: j.remote || /\bremote\b/i.test(j.location) ? 'REMOTE' as const : /hybrid/i.test(j.location) ? 'HYBRID' as const : 'UNKNOWN' as const,
    rawSourceText: j.description.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 8000),
    eligibility: j.location || null, attribution: board.source === 'HIMALAYAS' ? 'Himalayas' : board.source === 'REMOTIVE' ? 'Remotive' : null,
    linkStatus: 'OPEN' as const, scrapedAt: now, lastVerifiedAt: now,
  }));
  let created = 0;
  for (let i = 0; i < data.length; i += 100) {
    const batch = data.slice(i, i + 100);
    const result = await prisma.$transaction([
      prisma.jobLead.createMany({ data: batch, skipDuplicates: true }),
      ...batch.map(row => prisma.jobLead.update({ where: { scopeKey_dedupeKey: { scopeKey: 'global', dedupeKey: row.dedupeKey } }, data: row, select: { id: true } })),
    ]);
    created += result[0].count;
  }
  if (board.complete) await prisma.jobLead.updateMany({ where: { boardKey: board.key, ownerId: null, scrapedAt: { lt: now } }, data: { linkStatus: 'EXPIRED', lastVerifiedAt: now } });
  return { processed: data.length, created };
}
// Verify only direct, known provider hosts. Never follow an arbitrary captured URL on the server.
export async function verifyLinks() {
  const due = await prisma.jobLead.findMany({ where: { linkStatus: { not: 'EXPIRED' }, OR: [
    { ownerId: { not: null }, applyUrl: { not: '' } }, { boardKey: 'himalayas', scrapedAt: { lt: new Date(Date.now() - 3600000) } },
  ] }, orderBy: { lastVerifiedAt: { sort: 'asc', nulls: 'first' } }, take: 60 });
  for (const j of due) {
    let status: LinkStatus = 'UNKNOWN';
    try {
      const url = new URL(j.boardKey === 'himalayas' ? j.sourceUrl || '' : j.applyUrl);
      if (url.protocol === 'https:' && !url.port && !url.username && !url.password &&
        ['boards.greenhouse.io','job-boards.greenhouse.io','jobs.lever.co','jobs.ashbyhq.com','himalayas.app'].includes(url.hostname)) {
        const him = j.boardKey === 'himalayas' && url.hostname === 'himalayas.app' && url.pathname.startsWith('/companies/');
        const response = await fetch(him ? 'https://himalayas.app/jobs/api' + url.pathname : url, { method: him ? 'GET' : 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(4000) });
        status = response.ok ? 'OPEN' : [404,410].includes(response.status) ? 'EXPIRED' : 'UNKNOWN';
        await response.body?.cancel();
      }
    } catch { /* Recheck transient failures later. */ }
    await prisma.jobLead.update({ where: { id: j.id }, data: { linkStatus: status, lastVerifiedAt: new Date() } });
  }
  await prisma.jobLead.updateMany({ where: { deadline: { lt: new Date() } }, data: { linkStatus: 'EXPIRED' } });
  await prisma.jobLead.updateMany({ where: { ownerId: null, linkStatus: 'OPEN', lastVerifiedAt: { lt: new Date(Date.now() - 2 * 86400000) } }, data: { linkStatus: 'UNKNOWN' } });
}
