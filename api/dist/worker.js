import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { env } from './config/env.js';
import { prisma } from './lib/prisma.js';
// The API handles Telegram polling. This process handles local scheduling.
const api = 'http://127.0.0.1:' + env.PORT + '/api';
async function nightlyCrawl() {
    const day = 86400000;
    const at = (17 * 60 + 30) * 60000; // 23:00 IST
    for (;;) {
        await delay(day - (Date.now() - at) % day);
        const child = spawn('python', ['-m', 'worker.cli', 'crawl', '--profile', 'full'], {
            cwd: new URL('../../', import.meta.url), stdio: 'inherit',
        });
        await new Promise(resolve => {
            child.once('error', error => console.error('Could not start crawl', error.message));
            child.once('close', code => {
                if (code !== 0)
                    console.error('Nightly crawl failed', code);
                resolve();
            });
        });
    }
}
async function scheduleDigests() {
    const job = 'morning-digest';
    const period = 60 * 60 * 1000;
    for (;;) {
        try {
            const now = Date.now();
            const since = new Date(Math.floor(now / period) * period);
            const ran = await prisma.cronRun.findFirst({ where: { jobType: 'MORNING_DIGEST', startedAt: { gte: since } }, select: { id: true } });
            if (!ran) {
                const result = await fetch(api + '/cron/' + job, { method: 'POST', headers: { 'X-Cron-Secret': env.CRON_SECRET }, signal: AbortSignal.timeout(10800000) });
                console.info(job, 'HTTP', result.status);
                await result.body?.cancel();
            }
        }
        catch {
            console.error('Could not check the local schedule for', job);
        }
        await delay(period - Date.now() % period);
    }
}
await Promise.all([nightlyCrawl(), scheduleDigests()]);
