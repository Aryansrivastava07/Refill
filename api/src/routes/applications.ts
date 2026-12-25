import { prepareAnswers, resumeFit, resumeText } from '../lib/applicationPrep.js';
import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import { fileSchema } from '../lib/uploads.js';
import { greenhouseBoard, greenhouseFields } from '../lib/greenhouseApplication.js';
import { inspectForm, leverFormUrl, withForm } from '../lib/portalApplication.js';
import { generateOutreachDraftWithMeta, resolveKey } from '../lib/queue.js';
import { handle, HttpError } from '../middleware/errorHandler.js';

export const applications = Router();
const limit = rateLimit({ windowMs: 60000, limit: 12, keyGenerator: (_req, res) => res.locals.user.id });
const slotSchema = z.coerce.number().int().min(1).max(5);
applications.get(
  '/resumes',
  handle(async (req, res) => {
    const userId = res.locals.user.id;
    if (typeof req.query.job === 'string') {
      const { jobLead } = await getItem(userId, req.query.job);
      const resumes = await prisma.applicationResume.findMany({ where: { userId }, orderBy: { slot: 'asc' } });
      const ranked = [];
      for (const { slot, name, content } of resumes) {
        const text = await resumeText(content).catch(() => '');
        ranked.push({ slot, name, ...resumeFit(jobLead, text || name), filenameOnly: !text.trim() });
      }
      res.json(ranked.sort((a, b) => b.score - a.score));
      return;
    }
    res.json(
      await prisma.applicationResume.findMany({
        where: { userId: res.locals.user.id },
        select: { slot: true, name: true },
        orderBy: { slot: 'asc' },
      }),
    );
  }),
);
applications.put(
  '/resumes/:slot',
  express.json({ limit: '6mb' }),
  handle(async (req, res) => {
    const slot = slotSchema.parse(req.params.slot);
    const file = fileSchema.parse(req.body);
    const content = Buffer.from(file.base64, 'base64');
    if (
      content.length > 4194304 ||
      content.toString('ascii', 0, 5) !== '%PDF-' ||
      content.toString('base64') !== file.base64
    )
      throw new HttpError(422, 'Choose a PDF resume up to 4 MB.');
    const userId = res.locals.user.id;
    const data = { name: file.name, content };
    await prisma.applicationResume.upsert({
      where: { userId_slot: { userId, slot } },
      create: { userId, slot, ...data },
      update: data,
    });
    res.sendStatus(204);
  }),
);
applications.delete(
  '/resumes/:slot',
  handle(async (req, res) => {
    await prisma.applicationResume.deleteMany({
      where: { userId: res.locals.user.id, slot: slotSchema.parse(req.params.slot) },
    });
    res.sendStatus(204);
  }),
);

async function getItem(userId: string, jobLeadId: string) {
  const item = await prisma.queueItem.findUnique({
    where: { userId_jobLeadId: { userId, jobLeadId } },
    include: { jobLead: true },
  });
  if (!item) throw new HttpError(404, 'Job not found.');
  if (item.status === 'APPLIED' || item.emailDispatch)
    throw new HttpError(409, 'Application already sent or awaiting confirmation.');
  if (item.jobLead.linkStatus === 'EXPIRED' || (item.jobLead.deadline && item.jobLead.deadline <= new Date()))
    throw new HttpError(410, 'This job has expired.');
  return item;
}
async function claim(id: string, draft?: { coldEmailSubject: string; coldEmailBody: string }) {
  const result = await prisma.queueItem.updateMany({
    where: { id, emailDispatch: null, status: { not: 'APPLIED' } },
    data: { emailDispatch: 'pending', ...draft },
  });
  if (!result.count) throw new HttpError(409, 'Submission already started.');
}
async function complete(
  id: string,
  receipt: { provider: string; recipient: string; reference?: string },
  confirmationImage?: Buffer<ArrayBuffer>,
) {
  await prisma.queueItem.update({
    where: { id },
    data: { status: 'APPLIED', appliedAt: new Date(), emailDispatch: 'sent', receipt, confirmationImage },
  });
}
async function sendGmail(
  to: string,
  subject: string,
  message: string,
  bytes: Buffer,
  token: string,
  rejected: () => Promise<void>,
) {
  const boundary = randomUUID();
  const encode = (value: Buffer) =>
    value
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') || '';
  const raw = [
    'To: ' + to,
    'Subject: =?UTF-8?B?' + Buffer.from(subject).toString('base64') + '?=',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="' + boundary + '"',
    '',
    '--' + boundary,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encode(Buffer.from(message)),
    '--' + boundary,
    'Content-Type: application/pdf',
    'Content-Disposition: attachment; filename="Resume.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    encode(bytes),
    '--' + boundary + '--',
    '',
  ].join('\r\n');
  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: Buffer.from(raw).toString('base64url') }),
  }).catch(() => {
    throw new HttpError(502, 'Delivery is uncertain. Check Gmail Sent before taking further action.');
  });
  if (!response.ok) {
    if (response.status >= 400 && response.status < 500) await rejected();
    throw new HttpError(
      502,
      'Gmail could not confirm sending. Check account authorization, sending limits and Sent mail.',
    );
  }
  const ack = (await response.json().catch(() => null)) as { id?: string } | null;
  return ack?.id;
}
const json = express.json({ limit: '64kb' });
applications.post(
  '/leads/:id/form',
  limit,
  handle(async (req, res) => {
    const userId = res.locals.user.id;
    const item = await getItem(userId, String(req.params.id));
    const url = leverFormUrl(item.jobLead.applyUrl);
    const board = greenhouseBoard(item.jobLead.applyUrl);
    if (!url && !board) throw new HttpError(422, 'Use the employer link for this job.');
    const profile = await prisma.candidateProfile.findUnique({
      where: { userId },
      select: {
        skills: true, yearsOfExperience: true,
        fullName: true,
        email: true,
        phone: true,
        location: true,
        linkedinUrl: true,
        githubUrl: true,
        portfolioUrl: true,
      },
    });
    const fields = board ? await greenhouseFields(board.endpoint) : await withForm(url!, inspectForm);
    const defaults = profile
      ? {
          ...prepareAnswers(fields, profile, item.jobLead),
          first_name: profile.fullName.split(' ')[0],
          last_name: profile.fullName.split(' ').slice(1).join(' '),
          name: profile.fullName,
          email: profile.email,
          phone: profile.phone,
          location: profile.location,
          'urls[LinkedIn]': profile.linkedinUrl,
          'urls[GitHub]': profile.githubUrl,
          'urls[Portfolio]': profile.portfolioUrl,
        }
      : {};
    res.json({ fields, defaults: { ...defaults, ...((item.formAnswers as Record<string, string>) || {}) } });
  }),
);
applications.post(
  '/leads/:id/submit',
  limit,
  json,
  handle(async (req, res) => {
    const input = z
      .discriminatedUnion('channel', [
        z.object({
          channel: z.literal('gmail'),
          slot: slotSchema,
          token: z
            .string()
            .regex(/^[\w.~+\/-]+$/)
            .max(4096),
          subject: z.string().trim().min(1).max(180),
          message: z.string().trim().min(1).max(16000),
        }),
        z.object({ channel: z.literal('board'), slot: slotSchema, answers: z.record(z.string().max(8000)) }),
      ])
      .parse(req.body);
    const userId = res.locals.user.id;
    const item = await getItem(userId, String(req.params.id));
    const resume = await prisma.applicationResume.findUnique({
      where: { userId_slot: { userId, slot: input.slot } },
    });
    if (!resume) throw new HttpError(422, 'Choose a saved PDF resume.');
    const bytes = Buffer.from(resume.content);
    if (input.channel === 'gmail') {
      const to = z
        .string()
        .email()
        .regex(/^[^\r\n]+$/)
        .parse(item.jobLead.recruiterEmail);
      await claim(item.id, { coldEmailSubject: input.subject, coldEmailBody: input.message });
      const reference = await sendGmail(to, input.subject, input.message, bytes, input.token, async () => {
        await prisma.queueItem.update({ where: { id: item.id }, data: { emailDispatch: null } });
      });
      await complete(item.id, { provider: 'Gmail', recipient: to, reference });
    } else {
      const board = greenhouseBoard(item.jobLead.applyUrl);
      if (board) {
        const fields = await greenhouseFields(board.endpoint);
        const values: Record<string, string> = {};
        for (const field of fields) {
          if (field.type === 'file') continue;
          const answer = input.answers[field.name]?.trim();
          if (field.required && !answer) throw new HttpError(422, 'Answer ' + field.label + '.');
          if (!answer) continue;
          if (field.options.length && !field.options.some((o) => o.value === answer))
            throw new HttpError(422, 'Choose an option for ' + field.label + '.');
          values[field.name] = answer;
        }
        await claim(item.id);
        const response = await fetch(board.endpoint, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
          headers: {
            Authorization: 'Basic ' + Buffer.from(board.key + ':').toString('base64'),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            ...values,
            resume_content: bytes.toString('base64'),
            resume_content_filename: 'Resume.pdf',
          }),
        });
        if (!response.ok) {
          if (response.status >= 400 && response.status < 500)
            await prisma.queueItem.update({ where: { id: item.id }, data: { emailDispatch: null } });
          throw new HttpError(
            502,
            'The employer did not confirm submission. Check the form or open the employer link.',
          );
        }
        await complete(item.id, { provider: 'Greenhouse', recipient: item.jobLead.company });
        res.json({ status: 'APPLIED' });
        return;
      }
      const url = leverFormUrl(item.jobLead.applyUrl);
      if (!url) throw new HttpError(422, 'Use the employer link for this job.');
      const proof = await withForm(url, async (page) => {
        const fields = await inspectForm(page);
        const form = page.locator('form#application-form');
        for (const field of fields) {
          const control = form.locator('[name=' + JSON.stringify(field.name) + ']');
          if (field.type === 'file') {
            await control.setInputFiles({ name: 'Resume.pdf', mimeType: 'application/pdf', buffer: bytes });
            continue;
          }
          const answer = input.answers[field.name]?.trim();
          if (!answer && field.required)
            throw new HttpError(422, 'Answer ' + field.label + ' before submitting.');
          if (!answer) continue;
          if (field.options.length) await control.selectOption(answer);
          else await control.fill(answer);
        }
        const submit = form.locator('button[type=submit], input[type=submit]');
        if (
          (await submit.count()) !== 1 ||
          !(await submit.isEnabled()) ||
          !(await form.evaluate((el) => (el as HTMLFormElement).checkValidity()))
        )
          throw new HttpError(422, 'The employer needs more information. Open the job link.');
        await prisma.queueItem.update({ where: { id: item.id }, data: { formAnswers: input.answers } });
        await claim(item.id);
        await submit.click();
        await page
          .getByText(/application (?:has been )?submitted|thank you for applying/i)
          .first()
          .waitFor({ timeout: 15000 })
          .catch(() => {
            throw new HttpError(
              502,
              'Employer confirmation is pending. Check your email before applying again.',
            );
          });
        return page.screenshot({ type: 'jpeg', quality: 55, timeout: 3000 }).catch(() => undefined);
      });
      await complete(
        item.id,
        { provider: 'Lever', recipient: item.jobLead.company },
        proof && Buffer.from(proof),
      );
    }
    res.json({ status: 'APPLIED' });
  }),
);
applications.patch(
  '/leads/:id/outcome',
  json,
  handle(async (req, res) => {
    const { outcome } = z.object({ outcome: z.enum(['Followed up', 'Replied', 'Interview', 'Offer', 'Not selected']).nullable() }).parse(req.body);
    const userId = res.locals.user.id;
    const jobLeadId = String(req.params.id);
    const item = await prisma.queueItem.findUnique({
      where: { userId_jobLeadId: { userId, jobLeadId } }, select: { id: true, status: true, outcome: true },
    });
    if (item?.status !== 'APPLIED') throw new HttpError(404, 'Applied job not found.');
    if (item.outcome !== outcome) await prisma.queueItem.update({
      where: { id: item.id, userId, status: 'APPLIED', outcome: item.outcome },
      data: { outcome, updates: { create: { stage: outcome || 'Submitted' } } },
    });
    res.sendStatus(204);
  }),
);

applications.put(
  '/leads/:id/draft',
  json,
  handle(async (req, res) => {
    const draft = z
      .object({
        coldEmailSubject: z.string().trim().min(1).max(180),
        coldEmailBody: z.string().trim().min(1).max(16000),
      })
      .parse(req.body);
    const result = await prisma.queueItem.updateMany({
      where: {
        userId: res.locals.user.id,
        jobLeadId: String(req.params.id),
        emailDispatch: null,
        status: { not: 'APPLIED' },
      },
      data: draft,
    });
    if (!result.count)
      throw new HttpError(409, 'This application has changed. Reload the job before editing.');
    res.sendStatus(204);
  }),
);
applications.post(
  '/leads/:id/draft-ai',
  limit,
  json,
  handle(async (req, res) => {
    const userId = res.locals.user.id;
    const jobLeadId = String(req.params.id);
    const [item, user] = await Promise.all([
      prisma.queueItem.findUnique({
        where: { userId_jobLeadId: { userId, jobLeadId } },
        include: { jobLead: true },
      }),
      prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { name: true, geminiApiKeyEnc: true, profile: true },
      }),
    ]);
    if (!item) throw new HttpError(404, 'Job not found.');
    const { kind, subject, body, automatic } = z.object({
      automatic: z.boolean().optional(),
      kind: z.enum(['email', 'referral']).default('email'),
      subject: z.string().max(200).optional(),
      body: z.string().max(16000).optional(),
    }).parse(req.body ?? {});
    const email = kind === 'email';
    const generated = await generateOutreachDraftWithMeta({
      rewrite: {
        kind,
        subject: email ? subject ?? item.coldEmailSubject ?? '' : undefined,
        body: body ?? (email ? item.coldEmailBody : item.referralDmBody) ?? '',
      },
      geminiKey: resolveKey(user.geminiApiKeyEnc),
      candidateName: user.name,
      profile: user.profile,
      job: item.jobLead,
    });
    if (generated.provider === 'profile' && !automatic) {
      throw new HttpError(503, 'AI is unavailable. Your draft is unchanged. Check your AI settings or retry later.');
    }
    const updated = await prisma.queueItem.updateMany({
      where: {
        id: item.id, emailDispatch: null, status: { not: 'APPLIED' },
        ...(email ? { coldEmailSubject: item.coldEmailSubject, coldEmailBody: item.coldEmailBody }
          : { referralDmBody: item.referralDmBody }),
      },
      data: email ? {
        coldEmailSubject: generated.coldEmailSubject,
        coldEmailBody: generated.coldEmailBody,
      } : { referralDmBody: generated.referralDmBody },
    });
    if (!updated.count) throw new HttpError(409, 'This application changed. Reload before rewriting.');
    res.json(generated);
  }),
);

applications.post(
  '/history/clear',
  handle(async (_req, res) => {
    await prisma.queueItem.updateMany({
      where: { userId: res.locals.user.id, status: 'APPLIED' },
      data: { historyHidden: true },
    });
    res.sendStatus(204);
  }),
);
applications.get(
  '/referral-history',
  handle(async (_req, res) => {
    res.json(
      await prisma.referralRequest.findMany({
        where: { userId: res.locals.user.id },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }),
);
applications.post(
  '/leads/:id/referral',
  limit,
  json,
  handle(async (req, res) => {
    const userId = res.locals.user.id;
    const jobLeadId = String(req.params.id);
    const input = z
      .object({
        slot: slotSchema,
        token: z.string().min(1).max(4096),
        recipient: z.string().trim().email().toLowerCase(),
        message: z.string().trim().min(1).max(16000),
      })
      .parse(req.body);
    const item = await prisma.queueItem.findUnique({
      where: { userId_jobLeadId: { userId, jobLeadId } },
      include: { jobLead: true },
    });
    if (!item) throw new HttpError(404, 'Job not found.');
    const resume = await prisma.applicationResume.findUnique({
      where: { userId_slot: { userId, slot: input.slot } },
    });
    if (!resume) throw new HttpError(422, 'Choose a saved resume.');
    const data = {
      userId,
      jobLeadId,
      company: item.jobLead.company,
      role: item.jobLead.role,
      recipient: input.recipient,
      message: input.message,
    };
    const result = await prisma.referralRequest.createMany({ data, skipDuplicates: true });
    if (!result.count)
      throw new HttpError(409, 'A referral request to this person for this job already exists.');
    const where = { userId_jobLeadId_recipient: { userId, jobLeadId, recipient: input.recipient } };
    await sendGmail(
      input.recipient,
      'Referral request for ' + item.jobLead.role,
      input.message,
      Buffer.from(resume.content),
      input.token,
      async () => {
        await prisma.referralRequest.delete({ where });
      },
    );
    await prisma.referralRequest.update({ where, data: { status: 'sent' } });
    res.sendStatus(204);
  }),
);

applications.get(
  '/leads/:id/proof',
  handle(async (req, res) => {
    const row = await prisma.queueItem.findUnique({
      where: { userId_jobLeadId: { userId: res.locals.user.id, jobLeadId: String(req.params.id) } },
      select: { confirmationImage: true },
    });
    if (!row?.confirmationImage) throw new HttpError(404, 'No screenshot is available for this application.');
    res.json({ image: 'data:image/jpeg;base64,' + Buffer.from(row.confirmationImage).toString('base64') });
  }),
);
applications.patch(
  '/resumes/:slot',
  json,
  handle(async (req, res) => {
    const slot = slotSchema.parse(req.params.slot);
    const { name } = z.object({ name: z.string().trim().min(1).max(160) }).parse(req.body);
    const result = await prisma.applicationResume.updateMany({
      where: { userId: res.locals.user.id, slot },
      data: { name },
    });
    if (!result.count) throw new HttpError(404, 'Resume not found.');
    res.sendStatus(204);
  }),
);
