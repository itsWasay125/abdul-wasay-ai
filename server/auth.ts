import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const OWNER_PASSWORD = process.env.OWNER_PASSWORD || 'wasay123';
const AUTH_SECRET =
  process.env.AUTH_SECRET ||
  crypto.createHash('sha256').update(`aw-ai-secret:${OWNER_PASSWORD}`).digest('hex');

const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

export function verifyOwnerPassword(candidate: string): boolean {
  const a = Buffer.from(candidate);
  const b = Buffer.from(OWNER_PASSWORD);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createOwnerToken(): string {
  const exp = Date.now() + TOKEN_TTL_MS;
  const payload = `owner.${exp}`;
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function isValidOwnerToken(token: string | null | undefined): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'owner') return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const payload = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(parts[2]);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim();
}

export function requireOwner(req: Request, res: Response, next: NextFunction): void {
  if (!isValidOwnerToken(extractBearerToken(req))) {
    res.status(401).json({ error: 'Owner sign-in required' });
    return;
  }
  next();
}
