import { rank } from '../../api/src/lib/matching'

﻿export interface Job {
  id: string
  company: string
  role: string
  source: string
  location: string
  mode: string
  level: string
  matchReason: string
  score: number
  skills: string[]
  reason: string
  portal: string
  excerpt?: string
}

const samples: Omit<Job, 'score' | 'matchReason'>[] = [
  { id: 'linear', company: 'Linear', role: 'Frontend Engineer', source: 'Ashby', location: 'India', mode: 'Remote', level: 'Mid-level', skills: ['React', 'TypeScript', 'UI systems'], reason: 'Your component library work and React experience align with this product engineering role.', portal: 'https://linear.app/careers' },
  { id: 'razorpay', company: 'Razorpay', role: 'Product Engineer', source: 'Instagram Reel', location: 'Bengaluru', mode: 'Hybrid', level: 'Mid-level', skills: ['TypeScript', 'APIs'], reason: 'Your payment dashboard project matches the team’s merchant tooling work.', excerpt: 'Hiring product engineers in Bengaluru! Hybrid team, 2+ years building web apps. Apply through our careers page.', portal: 'https://razorpay.com/jobs/' },
  { id: 'postman', company: 'Postman', role: 'UI Engineer', source: 'Greenhouse', location: 'Bengaluru', mode: 'Hybrid', level: 'Mid-level', skills: ['React', 'Accessibility'], reason: 'Your accessible component library is relevant to the developer tools team.', portal: 'https://www.postman.com/company/careers/' },
  { id: 'browserstack', company: 'BrowserStack', role: 'Software Engineer', source: 'Himalayas', location: 'India', mode: 'Remote', level: 'Mid-level', skills: ['Testing', 'TypeScript'], reason: 'Your browser testing experience fits the quality engineering team.', portal: 'https://www.browserstack.com/careers' },
  { id: 'cred', company: 'CRED', role: 'Creative Developer', source: 'Instagram Reel', location: 'Bengaluru', mode: 'On-site', level: 'Associate', skills: ['CSS', 'React'], reason: 'Your interactive dashboard work shows the UI craft this role calls for.', excerpt: 'Looking for creative developers who love polished interactions. Bengaluru office, 1–3 years of frontend experience.', portal: 'https://careers.cred.club/' },
  { id: 'atlassian', company: 'Atlassian', role: 'Frontend Developer', source: 'Lever', location: 'India', mode: 'Remote', level: 'Associate', skills: ['JavaScript', 'Design systems'], reason: 'Your reusable UI components support the collaboration tools focus of this role.', portal: 'https://www.atlassian.com/company/careers' },
]

export const profile = {
  name: 'Anika Rao', email: 'anika@example.com', location: 'Bengaluru, India',
  experience: '3 years', roles: ['Frontend Engineer', 'Product Engineer'],
  skills: ['React', 'TypeScript', 'CSS', 'Accessibility', 'Testing', 'Design systems'],
  projects: ['Built an accessible React component library shared across three product teams.', 'Shipped a merchant payments dashboard with browser-level regression tests.'],
}

export const jobs: Job[] = samples.map(job => {
  const match = rank({ ...job, experienceLevel: 'UNKNOWN', experienceText: job.id === 'razorpay' ? '2+ years' : job.level === 'Associate' ? '1–3 years' : '2–5 years' },
    { skills: profile.skills, targetRoles: profile.roles, yearsOfExperience: 3, experienceLevel: 'MID' })
  return { ...job, score: match.matchScore, matchReason: match.matchReason }
}).sort((a,b) => b.score - a.score)

export function drafts(job: Job) {
  const subject = `Interest in the ${job.role} role at ${job.company}`
  const body = `Hi ${job.company} team,\n\nI’m Anika, a frontend engineer based in Bengaluru. ${job.reason.replace('Your ', 'My ').replace('your ', 'my ')} I’d love to discuss how I could contribute as a ${job.role}. Would you be open to a short conversation?\n\nThanks,\nAnika Rao`
  const referral = `Hi! I’m interested in the ${job.role} opening at ${job.company}. I have three years of frontend experience and have built accessible UI components and a payments dashboard. Would you be open to sharing more about the team or referring me?`
  const query = new URLSearchParams({ view: 'cm', to: `hiring+${job.id}@example.com`, su: subject, body })
  return { subject, body, referral, gmail: 'https://mail.google.com/mail/?' + query.toString() }
}

export type Status = 'Queued' | 'Picked' | 'Applied' | 'Skipped' | 'Snoozed' | 'Deleted'
type Entry = { status: Status, until?: number }
export type Entries = Record<string, Entry>
export function readEntries(): Entries {
  try {
    const saved = JSON.parse(localStorage.getItem('refill.demo.queue.v1') || localStorage.getItem('referfill.demo.queue.v1') || localStorage.getItem('clipqueue.demo.queue.v1') || '{}')
    return Object.fromEntries(jobs.flatMap(({ id }) => {
      const entry = saved?.[id]
      if (!entry || !['Queued', 'Picked', 'Applied', 'Skipped', 'Snoozed', 'Deleted'].includes(entry.status)) return []
      if (entry.status === 'Snoozed' && !Number.isFinite(entry.until)) return []
      return [[id, entry]]
    }))
  } catch { return {} }
}
export function statusOf(entries: Entries, id: string, now: number): Status {
  const entry = entries[id]
  if (!entry || (entry.status === 'Snoozed' && (entry.until || 0) <= now)) return 'Queued'
  return entry.status
}
