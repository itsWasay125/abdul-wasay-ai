import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export type AuthRole = 'owner' | 'member';

const OWNER_PASSWORD = process.env.OWNER_PASSWORD || 'wasay123';
const MEMBER_PASSWORD = (process.env.MEMBER_PASSWORD || '').trim();
const AUTH_SECRET =
  process.env.AUTH_SECRET ||
  crypto.createHash('sha256').update(`aw-ai-secret:${OWNER_PASSWORD}`).digest('hex');

const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

function safeEqual(aStr: string, bStr: string): boolean {
  const a = Buffer.from(aStr);
  const b = Buffer.from(bStr);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyPassword(candidate: string): AuthRole | null {
  if (safeEqual(candidate, OWNER_PASSWORD)) return 'owner';
  if (MEMBER_PASSWORD && safeEqual(candidate, MEMBER_PASSWORD)) return 'member';
  return null;
}

export function createAuthToken(role: AuthRole): string {
  const exp = Date.now() + TOKEN_TTL_MS;
  const payload = `${role}.${exp}`;
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function getTokenRole(token: string | null | undefined): AuthRole | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || (parts[0] !== 'owner' && parts[0] !== 'member')) return null;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || Date.now() > exp) return null;
  const payload = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
  if (!safeEqual(parts[2], expected)) return null;
  return parts[0];
}

export function isValidOwnerToken(token: string | null | undefined): boolean {
  return getTokenRole(token) === 'owner';
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const role = getTokenRole(extractBearerToken(req));
  if (!role) {
    res.status(401).json({ error: 'Sign-in required' });
    return;
  }
  res.locals.role = role;
  next();
}

export function requireOwner(req: Request, res: Response, next: NextFunction): void {
  const role = getTokenRole(extractBearerToken(req));
  if (!role) {
    res.status(401).json({ error: 'Owner sign-in required' });
    return;
  }
  if (role !== 'owner') {
    res.status(403).json({ error: 'Owner access required' });
    return;
  }
  res.locals.role = role;
  next();
}
