import { Router, type Request, type Response, type CookieOptions } from 'express';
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
const publicFields = { id: true, name: true, email: true, geminiKeyLast4: true } as const;
const cookie = 'refill_session';
const cookieOptions: CookieOptions = { httpOnly: true, secure: env.NODE_ENV === 'production', sameSite: env.SESSION_CROSS_SITE ? 'none' : 'lax', path: '/api' };
const lifetime = 7 * 86400000;
const credentials = z.object({ email: z.string().trim().email().max(254).toLowerCase(), password: z.string().min(1).max(256) });
const authLimit = rateLimit({ windowMs: 15 * 60_000, limit: 40, skipSuccessfulRequests: true, message: { error: 'Too many attempts. Try again later.' } });
function hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
function tokenHash(req: Request) {
  const token = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(cookie + '='))?.slice(cookie.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? hash(token) : null;
}
export const requireUser = handle(async (req, res, next) => {
  const key = tokenHash(req);
  const session = key && await prisma.session.findUnique({ where: { tokenHash: key }, include: { user: { select: publicFields } } });
  if (!session || session.expiresAt <= new Date()) throw new HttpError(401, 'Sign in to open your workspace.');
  res.locals.user = session.user;
  next();
});
export async function optionalGeminiKey(req: Request) {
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
  } catch (err) {
    console.warn('[auth:optionalGeminiKey]', err instanceof Error ? err.message : 'Unable to read session key');
  }
  return env.GEMINI_API_KEY.trim();
}
function newSession() {
  const token = randomBytes(32).toString('hex');
  return { token, record: { tokenHash: hash(token), expiresAt: new Date(Date.now() + lifetime) } };
}
function withCapabilities<T extends Record<string, unknown>>(user: T) {
  return { ...user, serverAi: Boolean(env.GEMINI_API_KEY.trim()) };
}
function sendSession(res: Response, token: string, user: Record<string, unknown>) {
  res.cookie(cookie, token, { ...cookieOptions, maxAge: lifetime }).json(withCapabilities(user));
}
export const auth = Router();
auth.post('/register', authLimit, handle(async (req, res) => {
  const { name, email, password } = credentials.extend({ name: z.string().trim().min(1).max(100), password: z.string().min(12).max(256) }).parse(req.body);
  const salt = randomBytes(16).toString('hex');
  const passwordHash = salt + ':' + ((await derive(password, salt, 64)) as Buffer).toString('hex');
  const session = newSession();
  try {
    const user = await prisma.user.create({ data: { name, email, passwordHash, sessions: { create: session.record } }, select: publicFields });
    sendSession(res.status(201), session.token, user);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new HttpError(409, 'Unable to create an account with that email. Try signing in.');
    throw err;
  }
}));
auth.post('/login', authLimit, handle(async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const user = await prisma.user.findUnique({ where: { email }, select: { ...publicFields, passwordHash: true } });
  const [salt, digest] = (user?.passwordHash || '0:').split(':');
  const derived = await derive(password, salt, 64) as Buffer;
  const expected = Buffer.from(digest || '', 'hex');
  if (!user || expected.length !== derived.length || !timingSafeEqual(expected, derived)) throw new HttpError(401, 'Email or password is incorrect.');
  const session = newSession();
  await prisma.$transaction([prisma.session.deleteMany({ where: { expiresAt: { lte: new Date() } } }), prisma.session.create({ data: { userId: user.id, ...session.record } })]);
  const { passwordHash: _, ...safeUser } = user;
  sendSession(res, session.token, safeUser);
}));
auth.get('/me', requireUser, (_req, res) => { res.json(withCapabilities(res.locals.user)); });
auth.post('/logout', handle(async (req, res) => {
  const key = tokenHash(req);
  if (key) await prisma.session.deleteMany({ where: { tokenHash: key } });
  res.clearCookie(cookie, cookieOptions).sendStatus(204);
}));
