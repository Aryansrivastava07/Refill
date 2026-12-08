import { PrismaClient } from '@prisma/client';
import { env } from '../config/env.js';

if (!env.DATABASE_URL?.trim()) {
  throw new Error('Set DATABASE_URL to the pooled Neon connection string in the root .env or API environment.');
}

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    datasourceUrl: env.DATABASE_URL,
  });

if (env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
