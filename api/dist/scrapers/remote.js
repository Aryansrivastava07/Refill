import { z } from 'zod';
import { listing, jobsEnvelope, json } from './shared.js';
export const himalayas = { key: 'himalayas', source: 'HIMALAYAS', complete: false, async load() {
        const schema = z.object({ title: z.string(), companyName: z.string(), applicationLink: z.string(), guid: z.string(), locationRestrictions: z.array(z.string()).nullish(), categories: z.array(z.string()).optional(), expiryDate: z.number().nullish(), excerpt: z.string().optional() });
        const data = jobsEnvelope(schema).parse(await json('https://himalayas.app/jobs/api/search?country=IN&sort=recent&page=1'));
        return data.jobs.filter(j => !j.expiryDate || j.expiryDate * 1000 > Date.now()).filter(j => !j.locationRestrictions?.length || j.locationRestrictions.some(l => /^(India|IN|Worldwide)$/i.test(l))).map(j => listing.parse({
            company: j.companyName, role: j.title, applyUrl: j.applicationLink, sourceUrl: new URL(j.guid, 'https://himalayas.app').href,
            location: j.locationRestrictions?.join(', ') || 'Worldwide', remote: true, skills: j.categories, description: j.excerpt, deadline: j.expiryDate ? new Date(j.expiryDate * 1000) : null,
        }));
    } };
export const remotive = { key: 'remotive', source: 'REMOTIVE', complete: true, async load() {
        const schema = z.object({ title: z.string(), company_name: z.string(), url: z.string(), candidate_required_location: z.string(), salary: z.string().nullish(), tags: z.array(z.string()).optional(), description: z.string().optional() });
        const data = jobsEnvelope(schema).parse(await json('https://remotive.com/api/remote-jobs'));
        return data.jobs.filter(j => /\b(india|worldwide|anywhere)\b/i.test(j.candidate_required_location) && !/\b(except|excluding|outside)\b/i.test(j.candidate_required_location)).map(j => listing.parse({
            company: j.company_name, role: j.title, applyUrl: j.url, sourceUrl: j.url, location: j.candidate_required_location, remote: true, skills: j.tags, compensation: j.salary ? "Salary " + j.salary : null, description: j.description,
        }));
    } };
export const jobicyIndia = { key: 'jobicy-india', source: 'MANUAL', complete: false, async load() {
        const schema = z.object({ jobs: z.array(z.object({
                url: z.string(), jobTitle: z.string(), companyName: z.string(), jobGeo: z.string().optional(),
                jobLevel: z.string().optional(), jobExcerpt: z.string().optional(), jobDescription: z.string().optional(),
                annualSalaryMin: z.union([z.string(), z.number()]).nullish(), annualSalaryMax: z.union([z.string(), z.number()]).nullish(),
                salaryCurrency: z.string().nullish(),
            })) });
        const data = schema.parse(await json('https://jobicy.com/api/v2/remote-jobs?count=40&geo=india'));
        return data.jobs.map(j => listing.parse({
            company: j.companyName, role: j.jobTitle, applyUrl: j.url, sourceUrl: j.url,
            location: j.jobGeo || 'India (Remote)', remote: true,
            compensation: j.annualSalaryMin && j.annualSalaryMax ? `${j.salaryCurrency || 'USD'} ${j.annualSalaryMin}–${j.annualSalaryMax} / yr` : null,
            description: j.jobDescription || j.jobExcerpt || '',
            experienceText: j.jobLevel || null,
            attribution: 'Jobicy',
        }));
    } };
