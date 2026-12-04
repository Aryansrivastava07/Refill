import { z } from 'zod';
import { listing, jobsEnvelope, json, type Board } from './shared.js';
export function greenhouse(company: string): Board {
  return { key: 'greenhouse/' + company, source: 'GREENHOUSE', complete: true, async load() {
    const schema = z.object({ title: z.string(), absolute_url: z.string(), location: z.object({ name: z.string() }), content: z.string().optional() });
    const data = jobsEnvelope(schema).parse(await json('https://boards-api.greenhouse.io/v1/boards/' + encodeURIComponent(company) + '/jobs?content=true'));
    return data.jobs.map(j => listing.parse({ company, role: j.title, applyUrl: j.absolute_url, sourceUrl: j.absolute_url, location: j.location.name, description: j.content }));
  } };
}
export function lever(company: string): Board {
  return { key: 'lever/' + company, source: 'LEVER', complete: true, async load() {
    const schema = z.array(z.object({ text: z.string(), applyUrl: z.string(), hostedUrl: z.string(), categories: z.object({ location: z.string().optional() }), workplaceType: z.string().optional(), descriptionPlain: z.string().optional() }));
    const rows = schema.parse(await json('https://api.lever.co/v0/postings/' + encodeURIComponent(company) + '?mode=json'));
    return rows.map(j => listing.parse({ company, role: j.text, applyUrl: j.applyUrl, sourceUrl: j.hostedUrl, location: j.categories.location || '', remote: j.workplaceType === 'remote', description: j.descriptionPlain }));
  } };
}
export function ashby(company: string): Board {
  return { key: 'ashby/' + company, source: 'ASHBY', complete: true, async load() {
    const schema = z.object({ title: z.string(), jobUrl: z.string(), applyUrl: z.string(), location: z.string(), isListed: z.boolean().nullish(), isRemote: z.boolean().nullish(), descriptionPlain: z.string().optional() });
    const data = jobsEnvelope(schema).parse(await json('https://api.ashbyhq.com/posting-api/job-board/' + encodeURIComponent(company)));
    return data.jobs.filter(j => j.isListed !== false).map(j => listing.parse({ company, role: j.title, location: j.location, remote: j.isRemote ?? false, sourceUrl: j.jobUrl, applyUrl: j.applyUrl, description: j.descriptionPlain }));
  } };
}

