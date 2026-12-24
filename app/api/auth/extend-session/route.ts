import { cookies } from 'next/headers';
import {
  AUTH_SESSION_COOKIE,
  expiredSessionCookieOptions,
  extendAppSession,
  isSessionExpired,
  readSessionCookie,
  sessionCookieOptions,
  signAppSession,
  verifyAppSession,
} from '@/lib/server/auth-session';

const noStore = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  const session = verifyAppSession(readSessionCookie(request));
  if (!session || isSessionExpired(session)) {
    const cookieStore = await cookies();
    cookieStore.set(AUTH_SESSION_COOKIE, '', expiredSessionCookieOptions());
    return Response.json({ error: 'Your session has expired. Sign in again.' }, { status: 401, headers: noStore });
  }

  const extendedSession = extendAppSession(session);
  const extended = extendedSession.session_expires_at !== session.session_expires_at;
  if (extended) {
    try {
      const cookieStore = await cookies();
      cookieStore.set(
        AUTH_SESSION_COOKIE,
        signAppSession(extendedSession),
        sessionCookieOptions(extendedSession)
      );
    } catch (error) {
      console.error('Session extension failed:', error);
      return Response.json({ error: 'Unable to extend your session.' }, { status: 503, headers: noStore });
    }
  }

  return Response.json({
    extended,
    session_expires_at: extendedSession.session_expires_at,
    session_max_expires_at: extendedSession.session_max_expires_at,
  }, { headers: noStore });
}
