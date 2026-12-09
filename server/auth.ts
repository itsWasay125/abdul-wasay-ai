import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export type AuthRole = 'owner' | 'member';

export interface AuthInfo {
  role: AuthRole;
  name: string;
}

const OWNER_PASSWORD = process.env.OWNER_PASSWORD || 'wasay123';
const MEMBER_PASSWORD = (process.env.MEMBER_PASSWORD || '').trim();
const AUTH_SECRET =
  process.env.AUTH_SECRET ||
  crypto.createHash('sha256').update(`aw-ai-secret:${OWNER_PASSWORD}`).digest('hex');
const ENC_KEY = crypto.createHash('sha256').update(`aw-ai-enc:${AUTH_SECRET}`).digest();
const ENC_PREFIX = 'enc:v1:';

const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  if (plaintext.startsWith(ENC_PREFIX)) return plaintext;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptSecret(stored: string | null | undefined): string {
  if (!stored) return '';
  if (!stored.startsWith(ENC_PREFIX)) return stored;
  try {
    const parts = stored.slice(ENC_PREFIX.length).split(':');
    if (parts.length !== 3) return '';
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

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

export function createAuthToken(role: AuthRole, rawName?: string): string {
  const exp = Date.now() + TOKEN_TTL_MS;
  const cleanName =
    role === 'owner'
      ? 'Abdul Wasay'
      : (rawName || '').trim().slice(0, 32) || 'Member';
  const encodedName = Buffer.from(cleanName, 'utf8').toString('base64url');
  const payload = `${role}.${exp}.${encodedName}`;
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function getTokenInfo(token: string | null | undefined): AuthInfo | null {
  if (!token) return null;
  const parts = token.split('.');
  // Support both new 4-part (role.exp.name.sig) and legacy 3-part (role.exp.sig) tokens
  if (parts.length !== 3 && parts.length !== 4) return null;
  const role = parts[0];
  if (role !== 'owner' && role !== 'member') return null;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || Date.now() > exp) return null;

  const sig = parts[parts.length - 1];
  const payload = parts.slice(0, -1).join('.');
  const expected = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
  if (!safeEqual(sig, expected)) return null;

  let name = role === 'owner' ? 'Abdul Wasay' : 'Member';
  if (parts.length === 4 && parts[2]) {
    try {
      const decoded = Buffer.from(parts[2], 'base64url').toString('utf8').trim();
      if (decoded) name = decoded.slice(0, 32);
    } catch {
      // keep default
    }
  }
  return { role, name };
}

export function getTokenRole(token: string | null | undefined): AuthRole | null {
  return getTokenInfo(token)?.role ?? null;
}

export function isValidOwnerToken(token: string | null | undefined): boolean {
  return getTokenRole(token) === 'owner';
}

export function createLifetimeInviteToken(inviteId: string): string {
  const payload = `room.${inviteId}`;
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url').slice(0, 16);
  return `${inviteId}.${sig}`;
}

export function isValidLifetimeInviteToken(token: string | null | undefined): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0].startsWith('inv_')) return false;
  const expected = crypto
    .createHmac('sha256', AUTH_SECRET)
    .update(`room.${parts[0]}`)
    .digest('base64url')
    .slice(0, 16);
  return safeEqual(parts[1], expected);
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const info = getTokenInfo(extractBearerToken(req));
  if (!info) {
    res.status(401).json({ error: 'Sign-in required' });
    return;
  }
  res.locals.role = info.role;
  res.locals.userName = info.name;
  next();
}

export function requireOwner(req: Request, res: Response, next: NextFunction): void {
  const info = getTokenInfo(extractBearerToken(req));
  if (!info) {
    res.status(401).json({ error: 'Owner sign-in required' });
    return;
  }
  if (info.role !== 'owner') {
    res.status(403).json({ error: 'Owner access required' });
    return;
  }
  res.locals.role = info.role;
  res.locals.userName = info.name;
  next();
}
