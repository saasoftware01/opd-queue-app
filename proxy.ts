import { NextRequest, NextResponse } from 'next/server';
import {
  AUTH_SESSION_COOKIE,
  isSessionExpired,
  verifyAppSession,
  type SessionRole,
} from '@/lib/server/auth-session';

function roleHome(role: SessionRole): string {
  if (role === 'admin') return '/admin';
  if (role === 'reception') return '/reception';
  return '/book';
}

function isApiPath(pathname: string): boolean {
  return pathname.startsWith('/api/');
}

function requiredApiRole(pathname: string): SessionRole | 'any' | null {
  if (pathname === '/api/payments/razorpay/webhook') return null;
  if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) return 'admin';
  if (pathname.startsWith('/api/patient/') || pathname.startsWith('/api/payments/razorpay/')) return 'patient';
  if (pathname.startsWith('/api/reception/')) return 'reception';
  if (pathname.startsWith('/api/push/')) return 'any';
  return null;
}

function noStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'no-store, max-age=0');
  response.headers.set('Pragma', 'no-cache');
  return response;
}

function clearSessionCookie(response: NextResponse): NextResponse {
  response.cookies.set(AUTH_SESSION_COOKIE, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: new Date(0),
    maxAge: 0,
  });
  return response;
}

function expiredRedirect(
  request: NextRequest,
  apiRequest: boolean,
  role: SessionRole | null
): NextResponse {
  if (apiRequest) {
    return noStore(clearSessionCookie(NextResponse.json(
      { error: 'Your session has expired. Sign in again.' },
      { status: 401 }
    )));
  }

  const destinationPath = role === 'patient' ? '/book' : '/login?reason=expired';
  const destination = new URL(destinationPath, request.url);
  return noStore(clearSessionCookie(NextResponse.redirect(destination, 307)));
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isRootOrLogin = pathname === '/' || pathname === '/login';
  const isAdmin = pathname === '/admin' || pathname.startsWith('/admin/');
  const isReception = pathname === '/reception' || pathname.startsWith('/reception/');
  const apiRole = requiredApiRole(pathname);
  const isSessionCreation = pathname === '/api/auth/session' && request.method === 'POST';
  const cookieValue = request.cookies.get(AUTH_SESSION_COOKIE)?.value;
  const session = verifyAppSession(cookieValue);
  const invalidCookie = Boolean(cookieValue && (!session || isSessionExpired(session)));

  if (invalidCookie && !isSessionCreation) {
    if (isAdmin && !apiRole) {
      return noStore(clearSessionCookie(NextResponse.next()));
    }
    if (isReception || apiRole || isAdmin) {
      return expiredRedirect(request, isApiPath(pathname), session?.role ?? null);
    }
  }

  if (isReception) {
    if (!session) {
      if (cookieValue) return expiredRedirect(request, false, null);
      return noStore(NextResponse.redirect(new URL('/login', request.url), 307));
    }
    if (session.role !== 'reception') {
      return noStore(NextResponse.redirect(new URL(roleHome(session.role), request.url), 307));
    }
    return noStore(NextResponse.next());
  }

  if (isAdmin && session) {
    if (session.role !== 'admin') {
      return noStore(NextResponse.redirect(new URL(roleHome(session.role), request.url), 307));
    }
    return noStore(NextResponse.next());
  }

  if (apiRole) {
    if (!session) {
      return noStore(NextResponse.json({ error: 'Sign in is required.' }, { status: 401 }));
    }
    if (apiRole !== 'any' && session.role !== apiRole) {
      return noStore(NextResponse.json({ error: 'This account is not authorized for this route.' }, { status: 403 }));
    }
    return noStore(NextResponse.next());
  }

  if ((isRootOrLogin || pathname === '/book') && session) return noStore(NextResponse.next());
  const response = NextResponse.next();
  return invalidCookie && !isSessionCreation ? clearSessionCookie(response) : response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)'],
};
