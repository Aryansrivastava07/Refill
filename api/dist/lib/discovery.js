import { env } from '../config/env.js';
import { classifyJobRegion, selectIndiaPreferredMix } from './indiaPreference.js';
import { prisma } from './prisma.js';
import { leadKey } from './leadKey.js';
import { greenhouse, lever, ashby } from '../scrapers/ats.js';
import { createIndeedIndiaBoard, createNaukriBoard, createTimesJobsBoard, internshalaBoard, unstopBoard, } from '../scrapers/indiaBoards.js';
import { remotive, himalayas, jobicyIndia } from '../scrapers/remote.js';
export function indiaBoards() {
    const queries = env.INDIA_JOB_QUERIES;
    return [
        ...(env.ENABLE_NAUKRI ? [createNaukriBoard(queries)] : []),
        ...(env.ENABLE_INDEED ? [createIndeedIndiaBoard(queries)] : []),
        ...(env.ENABLE_UNSTOP ? [unstopBoard] : []),
        ...(env.ENABLE_INTERNSHALA ? [internshalaBoard] : []),
        ...(env.ENABLE_TIMESJOBS ? [createTimesJobsBoard(queries)] : []),
        ...(env.ENABLE_JOBICY ? [jobicyIndia] : []),
    ];
}
export function boards() {
    return [
        ...indiaBoards(),
        ...(env.ENABLE_GREENHOUSE ? env.GREENHOUSE_SLUGS.map(greenhouse) : []),
        ...(env.ENABLE_LEVER ? env.LEVER_SLUGS.map(lever) : []),
        ...(env.ENABLE_ASHBY ? env.ASHBY_SLUGS.map(ashby) : []),
        ...(env.ENABLE_HIMALAYAS ? [himalayas] : []),
        ...(env.ENABLE_REMOTIVE ? [remotive] : []),
    ];
}
function defaultAttribution(board, row) {
    if (row.attribution)
        return row.attribution;
    if (board.source === 'HIMALAYAS')
        return 'Himalayas';
    if (board.source === 'REMOTIVE')
        return 'Remotive';
    return null;
}
export async function refreshBoard(board) {
    const now = new Date();
    const rows = await board.load();
    const classified = rows.map(j => ({
        row: j,
        region: classifyJobRegion({
            location: j.location,
            eligibility: j.location,
            applyUrl: j.applyUrl,
            sourceUrl: j.sourceUrl,
            attribution: defaultAttribution(board, j),
            boardKey: board.key,
            role: j.role,
            rawSourceText: j.description,
            compensation: j.compensation ?? null,
        }),
    }));
    const eligible = classified.filter(c => c.region !== 'FOREIGN');
    const hasIndiaRows = eligible.some(c => c.region === 'INDIA');
    const balanced = selectIndiaPreferredMix(eligible, c => c.region, {
        limit: hasIndiaRows ? eligible.length : 12,
        targetIndiaRatio: env.INDIA_PREFERENCE_RATIO,
        allowGlobalFallbackWhenEmpty: true,
    }).map(c => c.row);
    const unique = new Map(balanced.map(j => [leadKey(j.company, j.role, j.applyUrl), j]));
    const data = [...unique].map(([dedupeKey, j]) => ({
        dedupeKey,
        scopeKey: 'global',
        boardKey: board.key,
        sourceType: board.source,
        company: j.company,
        role: j.role,
        compensation: j.compensation || null,
        applyUrl: j.applyUrl,
        sourceUrl: j.sourceUrl,
        location: j.location,
        skills: j.skills,
        deadline: j.deadline,
        experienceText: j.experienceText ?? null,
        experienceLevel: j.experienceLevel ?? 'UNKNOWN',
        workMode: j.workMode ?? (j.remote || /\bremote\b/i.test(j.location) ? 'REMOTE' : /hybrid/i.test(j.location) ? 'HYBRID' : 'UNKNOWN'),
        rawSourceText: j.description.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 8000),
        eligibility: j.location || null,
        attribution: defaultAttribution(board, j),
        linkStatus: 'OPEN',
        scrapedAt: now,
        lastVerifiedAt: now,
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
    if (board.complete) {
        await prisma.jobLead.updateMany({ where: { boardKey: board.key, ownerId: null, scrapedAt: { lt: now } }, data: { linkStatus: 'EXPIRED', lastVerifiedAt: now } });
    }
    return { processed: data.length, created };
}
// Background board scraping now runs exclusively in the Python worker CLI (`worker/cli.py`).
// Keep GET /api/discovery strictly read-only with zero side-effect scraping calls.
// Verify only direct, known provider hosts. Never follow an arbitrary captured URL on the server.
export async function verifyLinks() {
    const due = await prisma.jobLead.findMany({ where: { linkStatus: { not: 'EXPIRED' }, OR: [
                { ownerId: { not: null }, applyUrl: { not: '' } }, { boardKey: 'himalayas', scrapedAt: { lt: new Date(Date.now() - 3600000) } },
            ] }, orderBy: { lastVerifiedAt: { sort: 'asc', nulls: 'first' } }, take: 60 });
    for (const j of due) {
        let status = 'UNKNOWN';
        try {
            const url = new URL(j.boardKey === 'himalayas' ? j.sourceUrl || '' : j.applyUrl);
            if (url.protocol === 'https:' && !url.port && !url.username && !url.password &&
                ['boards.greenhouse.io', 'job-boards.greenhouse.io', 'jobs.lever.co', 'jobs.ashbyhq.com', 'himalayas.app'].includes(url.hostname)) {
                const him = j.boardKey === 'himalayas' && url.hostname === 'himalayas.app' && url.pathname.startsWith('/companies/');
                const response = await fetch(him ? 'https://himalayas.app/jobs/api' + url.pathname : url, { method: him ? 'GET' : 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(4000) });
                status = response.ok ? 'OPEN' : [404, 410].includes(response.status) ? 'EXPIRED' : 'UNKNOWN';
                await response.body?.cancel();
            }
        }
        catch { /* Recheck transient failures later. */ }
        await prisma.jobLead.update({ where: { id: j.id }, data: { linkStatus: status, lastVerifiedAt: new Date() } });
    }
    await prisma.jobLead.updateMany({ where: { linkStatus: { not: 'EXPIRED' }, deadline: { lte: new Date() } }, data: { linkStatus: 'EXPIRED' } });
    // Expire un-updated scraped India aggregator listings after 14 days to keep feed fresh.
    await prisma.jobLead.updateMany({
        where: {
            ownerId: null,
            boardKey: { in: ['naukri', 'indeed-india', 'unstop', 'internshala', 'timesjobs', 'jobicy-india'] },
            scrapedAt: { lt: new Date(Date.now() - 14 * 86400000) },
        },
        data: { linkStatus: 'EXPIRED' },
    });
    await prisma.jobLead.updateMany({ where: { ownerId: null, linkStatus: 'OPEN', lastVerifiedAt: { lt: new Date(Date.now() - 2 * 86400000) } }, data: { linkStatus: 'UNKNOWN' } });
}
