import { OAuth2Client } from 'google-auth-library';
import { Router } from 'express';
import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import rateLimit from 'express-rate-limit';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { decryptSecret } from '../lib/crypto.js';
import { env } from '../config/env.js';
import { HttpError, handle } from '../middleware/errorHandler.js';
const derive = promisify(scrypt);
const publicFields = { id: true, name: true, email: true, geminiKeyLast4: true };
const cookie = 'refill_session';
const cookieOptions = { httpOnly: true, secure: env.NODE_ENV === 'production', sameSite: env.SESSION_CROSS_SITE ? 'none' : 'lax', path: '/api' };
const lifetime = 7 * 86400000;
const credentials = z.object({ email: z.string().trim().email().max(254).toLowerCase(), password: z.string().min(1).max(256) });
const authLimit = rateLimit({ windowMs: 15 * 60_000, limit: 40, skipSuccessfulRequests: true, message: { error: 'Too many attempts. Try again later.' } });
function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function tokenHash(req) {
    const token = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(cookie + '='))?.slice(cookie.length + 1);
    return token && /^[a-f0-9]{64}$/.test(token) ? hash(token) : null;
}
export const requireUser = handle(async (req, res, next) => {
    const key = tokenHash(req);
    const session = key && await prisma.session.findUnique({ where: { tokenHash: key }, include: { user: { select: publicFields } } });
    if (!session || session.expiresAt <= new Date())
        throw new HttpError(401, 'Sign in to open your workspace.');
    res.locals.user = session.user;
    res.locals.sessionHash = session.tokenHash;
    next();
});
export async function optionalGeminiKey(req) {
    try {
        const key = tokenHash(req);
        if (key) {
            const session = await prisma.session.findUnique({
                where: { tokenHash: key },
                select: { expiresAt: true, user: { select: { geminiApiKeyEnc: true } } },
            });
            if (session && session.expiresAt > new Date() && session.user.geminiApiKeyEnc) {
                return decryptSecret(session.user.geminiApiKeyEnc);
            }
        }
    }
    catch (err) {
        console.warn('[auth:optionalGeminiKey]', err instanceof Error ? err.message : 'Unable to read session key');
    }
    return env.GEMINI_API_KEY.trim();
}
function newSession() {
    const token = randomBytes(32).toString('hex');
    return { token, record: { tokenHash: hash(token), expiresAt: new Date(Date.now() + lifetime) } };
}
function withCapabilities(user) {
    return { ...user, serverAi: Boolean(env.GEMINI_API_KEY.trim()) };
}
function sendSession(res, token, user) {
    res.cookie(cookie, token, { ...cookieOptions, maxAge: lifetime }).json(withCapabilities(user));
}
export const auth = Router();
auth.post('/register', authLimit, handle(async (req, res) => {
    const { name, email, password } = credentials.extend({ name: z.string().trim().min(1).max(100), password: z.string().min(12).max(256) }).parse(req.body);
    const salt = randomBytes(16).toString('hex');
    const passwordHash = salt + ':' + (await derive(password, salt, 64)).toString('hex');
    const session = newSession();
    try {
        const user = await prisma.user.create({ data: { name, email, passwordHash, sessions: { create: session.record } }, select: publicFields });
        sendSession(res.status(201), session.token, user);
    }
    catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
            throw new HttpError(409, 'Unable to create an account with that email. Try signing in.');
        throw err;
    }
}));
auth.post('/login', authLimit, handle(async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email }, select: { ...publicFields, passwordHash: true } });
    const [salt, digest] = (user?.passwordHash || '0:').split(':');
    const derived = await derive(password, salt, 64);
    const expected = Buffer.from(digest || '', 'hex');
    if (!user || expected.length !== derived.length || !timingSafeEqual(expected, derived))
        throw new HttpError(401, 'Email or password is incorrect.');
    const session = newSession();
    await prisma.$transaction([prisma.session.deleteMany({ where: { expiresAt: { lte: new Date() } } }), prisma.session.create({ data: { userId: user.id, ...session.record } })]);
    const { passwordHash: _, ...safeUser } = user;
    sendSession(res, session.token, safeUser);
}));
auth.post('/google', authLimit, handle(async (req, res) => {
    const { credential, password } = z.object({ credential: z.string().min(1).max(8000), password: z.string().max(256).optional() }).parse(req.body);
    const audience = process.env.GOOGLE_CLIENT_ID;
    if (!audience)
        throw new HttpError(503, 'Configure Google sign-in on the API.');
    const ticket = await new OAuth2Client(audience).verifyIdToken({ idToken: credential, audience }).catch(() => { throw new HttpError(401, 'Google sign-in expired. Choose your account again.'); });
    const identity = ticket.getPayload();
    if (!identity?.sub || !identity.email_verified || !identity.email)
        throw new HttpError(401, 'Choose a verified Google account.');
    const googleSubject = identity.sub;
    let user = await prisma.user.findUnique({ where: { googleSubject }, select: publicFields });
    if (!user) {
        const email = identity.email.toLowerCase();
        const existing = await prisma.user.findUnique({ where: { email }, select: { id: true, passwordHash: true, googleSubject: true } });
        if (!password)
            throw new HttpError(409, 'Enter your Refill password to link an existing account, or choose a backup password of at least 12 characters for a new account.');
        if (existing) {
            const [salt, digest] = existing.passwordHash.split(':');
            const expected = Buffer.from(digest, 'hex');
            const actual = await derive(password, salt, 64);
            if (existing.googleSubject || expected.length !== actual.length || !timingSafeEqual(actual, expected))
                throw new HttpError(403, 'Unable to link this account.');
            user = await prisma.user.update({ where: { id: existing.id, AND: { googleSubject: null } }, data: { googleSubject }, select: publicFields });
        }
        else {
            if (password.length < 12)
                throw new HttpError(422, 'Use a backup password of at least 12 characters.');
            const salt = randomBytes(16).toString('hex');
            const passwordHash = salt + ':' + (await derive(password, salt, 64)).toString('hex');
            user = await prisma.user.create({ data: { name: (identity.name || email).slice(0, 100), email, googleSubject, passwordHash }, select: publicFields });
        }
    }
    const session = newSession();
    await prisma.session.create({ data: { userId: user.id, ...session.record } });
    sendSession(res, session.token, user);
}));
auth.get('/me', requireUser, (_req, res) => { res.json(withCapabilities(res.locals.user)); });
auth.post('/logout', handle(async (req, res) => {
    const key = tokenHash(req);
    if (key)
        await prisma.session.deleteMany({ where: { tokenHash: key } });
    res.clearCookie(cookie, cookieOptions).sendStatus(204);
}));
auth.get('/export', requireUser, handle(async (_req, res) => {
    const userId = res.locals.user.id;
    const [profile, jobs, resumes, tasks, preferences, referrals, messages] = await prisma.$transaction([
        prisma.candidateProfile.findUnique({ where: { userId } }),
        prisma.queueItem.findMany({ where: { userId }, include: { jobLead: true } }),
        prisma.applicationResume.findMany({ where: { userId } }),
        prisma.ingestionTask.findMany({ where: { userId } }),
        prisma.user.findUnique({ where: { id: userId }, select: { digestEnabled: true, digestTimeIst: true, telegramUsername: true } }),
        prisma.referralRequest.findMany({ where: { userId } }),
        prisma.workspaceMessage.findMany({ where: { userId }, select: { prompt: true, reply: true, createdAt: true } }),
    ]);
    res.json({ messages, referrals, account: res.locals.user, preferences, profile, jobs, tasks, resumes: resumes.map(r => ({ name: r.name, slot: r.slot, base64: Buffer.from(r.content).toString('base64') })) });
}));
auth.delete('/account', authLimit, requireUser, handle(async (req, res) => {
    const { password } = z.object({ password: z.string().min(1).max(256) }).parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: res.locals.user.id }, select: { passwordHash: true } });
    const [salt, hash] = user.passwordHash.split(':');
    const derived = await derive(password, salt, 64);
    if (!timingSafeEqual(derived, Buffer.from(hash, 'hex')))
        throw new HttpError(403, 'Check your password.');
    await prisma.user.delete({ where: { id: res.locals.user.id } });
    res.clearCookie(cookie, cookieOptions).sendStatus(204);
}));
