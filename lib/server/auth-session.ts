import 'server-only';

import { createHmac, timingSafeEqual } from 'node:crypto';

export const AUTH_SESSION_COOKIE = 'mediqueue_session';
export const AUTH_SESSION_COOKIE_PATH = '/';

export type SessionRole = 'admin' | 'reception' | 'patient';

export interface AppSession {
  sub: string;
  role: SessionRole;
  issued_at: string;
  session_expires_at: string;
  session_max_expires_at: string;
  remember_me: boolean;
}

const hour = 60 * 60 * 1000;
const day = 24 * hour;

function getSessionSecret(): string {
  const secret = process.env.AUTH_SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('AUTH_SESSION_SECRET must be configured with at least 32 characters.');
  }
  return secret;
}

function isSessionRole(value: unknown): value is SessionRole {
  return value === 'admin' || value === 'reception' || value === 'patient';
}

function sign(value: string): Buffer {
  return createHmac('sha256', getSessionSecret()).update(value).digest();
}

export function createAppSession(
  userId: string,
  role: SessionRole,
  rememberMe = false,
  now = Date.now()
): AppSession {
  const maxDuration = role === 'admin'
    ? 4 * hour
    : role === 'reception'
      ? 10 * hour
      : 14 * day;
  const initialDuration = role === 'admin'
    ? hour
    : role === 'reception'
      ? 4 * hour
      : rememberMe ? 14 * day : 2 * hour;

  return {
    sub: userId,
    role,
    issued_at: new Date(now).toISOString(),
    session_expires_at: new Date(now + initialDuration).toISOString(),
    session_max_expires_at: new Date(now + maxDuration).toISOString(),
    remember_me: role === 'patient' && rememberMe,
  };
}

export function signAppSession(session: AppSession): string {
  const payload = Buffer.from(JSON.stringify(session)).toString('base64url');
  const signature = sign(payload).toString('base64url');
  return `${payload}.${signature}`;
}

export function verifyAppSession(value: string | undefined): AppSession | null {
  if (!value) return null;
  const separator = value.indexOf('.');
  if (separator < 1 || separator !== value.lastIndexOf('.')) return null;

  const payload = value.slice(0, separator);
  const signature = value.slice(separator + 1);
  let suppliedSignature: Buffer;
  let session: unknown;
  try {
    suppliedSignature = Buffer.from(signature, 'base64url');
    const expectedSignature = sign(payload);
    if (
      suppliedSignature.length !== expectedSignature.length
      || !timingSafeEqual(suppliedSignature, expectedSignature)
    ) {
      return null;
    }
    session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (
    typeof session !== 'object'
    || session === null
    || !('sub' in session)
    || typeof session.sub !== 'string'
    || !session.sub
    || !('role' in session)
    || !isSessionRole(session.role)
    || !('issued_at' in session)
    || typeof session.issued_at !== 'string'
    || !('session_expires_at' in session)
    || typeof session.session_expires_at !== 'string'
    || !Number.isFinite(Date.parse(session.session_expires_at))
    || !('session_max_expires_at' in session)
    || typeof session.session_max_expires_at !== 'string'
    || !Number.isFinite(Date.parse(session.session_max_expires_at))
    || Date.parse(session.session_expires_at) > Date.parse(session.session_max_expires_at)
    || !('remember_me' in session)
    || typeof session.remember_me !== 'boolean'
  ) {
    return null;
  }

  return session as AppSession;
}

export function readSessionCookie(request: Request): string | undefined {
  const cookies = request.headers.get('cookie');
  if (!cookies) return undefined;
  const prefix = `${AUTH_SESSION_COOKIE}=`;
  const entry = cookies.split(';').map((cookie) => cookie.trim()).find((cookie) => cookie.startsWith(prefix));
  return entry?.slice(prefix.length);
}

export function isSessionExpired(session: AppSession, now = Date.now()): boolean {
  return Date.parse(session.session_expires_at) <= now;
}

export function getValidAppSession(
  request: Request,
  role?: SessionRole | 'any'
): AppSession | null {
  const session = verifyAppSession(readSessionCookie(request));
  if (!session || isSessionExpired(session) || (role && role !== 'any' && session.role !== role)) {
    return null;
  }
  return session;
}

export function extendAppSession(session: AppSession): AppSession {
  const increment = session.role === 'admin'
    ? hour
    : session.role === 'reception'
      ? 2 * hour
      : hour;
  const maxExpiresAt = Date.parse(session.session_max_expires_at);
  const nextExpiresAt = Math.min(Date.parse(session.session_expires_at) + increment, maxExpiresAt);

  return {
    ...session,
    session_expires_at: new Date(nextExpiresAt).toISOString(),
  };
}

export function sessionCookieOptions(session: AppSession) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: AUTH_SESSION_COOKIE_PATH,
    expires: new Date(session.session_max_expires_at),
    maxAge: Math.max(0, Math.floor((Date.parse(session.session_max_expires_at) - Date.now()) / 1000)),
  };
}

export function expiredSessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: AUTH_SESSION_COOKIE_PATH,
    expires: new Date(0),
    maxAge: 0,
  };
}
