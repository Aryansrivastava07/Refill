import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
export const healthRouter = Router();
/**
 * Lightweight health check for Render wake-up pings and GitHub Actions pre-flight.
 * Reports service uptime and database reachability without leaking secrets.
 */
healthRouter.get('/', async (_req, res) => {
    let database = 'disconnected';
    try {
        await prisma.$queryRaw `SELECT 1`;
        database = 'connected';
    }
    catch {
        database = 'disconnected';
    }
    res.status(200).json({
        ok: true,
        service: 'refill-api',
        version: '2.0.0',
        database,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
    });
});
