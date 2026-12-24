'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Clock3, LoaderCircle, LogOut, RefreshCw } from 'lucide-react';
import type { SessionRole } from '@/lib/server/auth-session';

interface SessionSnapshot {
  role: SessionRole;
  session_expires_at: string;
  session_max_expires_at: string;
}

function roleHome(role: SessionRole): string {
  if (role === 'admin') return '/admin';
  if (role === 'reception') return '/reception';
  return '/book';
}

function isAuthEntry(pathname: string): boolean {
  return pathname === '/login' || pathname === '/';
}

function isPortalHome(pathname: string, role: SessionRole): boolean {
  if (role === 'admin') return pathname === '/admin';
  if (role === 'reception') return pathname === '/reception';
  return pathname === '/book' || pathname === '/portal';
}

function getHistoryStateRecord(state: unknown): Record<string, unknown> {
  return typeof state === 'object' && state !== null && !Array.isArray(state)
    ? state as Record<string, unknown>
    : {};
}

function formatCountdown(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

async function signOutLocal(role: SessionRole): Promise<string | null> {
  let serverSignOutError: string | null = null;
  let client: typeof import('@/lib/supabase/client').supabase;
  try {
    client = role === 'patient'
      ? (await import('@/lib/supabase/patient-client')).patientSupabase
      : (await import('@/lib/supabase/client')).supabase;
    const { data: { session } } = await client.auth.getSession();
    if (session?.access_token) {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: 'no-store',
      }).catch((error: unknown) => {
        serverSignOutError = error instanceof Error ? error.message : 'Server-side sign out failed.';
        return null;
      });
      if (response && !response.ok) {
        const result: unknown = await response.json();
        serverSignOutError = typeof result === 'object'
          && result !== null
          && 'error' in result
          && typeof result.error === 'string'
          ? result.error
          : 'Server-side sign out failed.';
        console.error(serverSignOutError);
      }
    } else {
      await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' }).catch((error: unknown) => {
        serverSignOutError = error instanceof Error ? error.message : 'Server-side sign out failed.';
        console.error(serverSignOutError);
      });
    }
  } catch (error) {
    console.error('Unable to prepare local sign out:', error);
    return error instanceof Error ? error.message : 'Client sign out failed.';
  }

  const { error } = await client.auth.signOut({ scope: 'local' });
  if (error) {
    console.error('Client sign out failed:', error);
    return error.message;
  }
  return serverSignOutError;
}

function RootBackLogoutGuard({
  role,
  loggingOut,
  onConfirmLogout,
}: {
  role: SessionRole;
  loggingOut: boolean;
  onConfirmLogout: () => void;
}) {
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const guardStateRef = useRef<Record<string, unknown> | null>(null);

  useEffect(() => {
    const currentState = getHistoryStateRecord(window.history.state);
    const currentGuardId = currentState.rootGuardEntryId;
    const guardId = currentState.rootGuard === true
      && typeof currentGuardId === 'string'
      ? currentGuardId
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const guardState = {
      ...currentState,
      rootGuard: true,
      rootGuardEntryId: guardId,
    };
    guardStateRef.current = guardState;
    if (
      currentState.rootGuard !== true
      || typeof currentGuardId !== 'string'
    ) {
      window.history.pushState(guardState, '');
    }

    const handleRootBack = (event: PopStateEvent) => {
      const state = getHistoryStateRecord(event.state);
      if (state.rootGuard === true && state.rootGuardEntryId === guardId) {
        guardStateRef.current = state;
        return;
      }

      // Booking/history entries have their own popstate handling and must unwind first.
      if (role === 'patient' && typeof state.mediQueueView === 'string') return;

      const nextGuardState = guardStateRef.current ?? { ...state, rootGuard: true };
      guardStateRef.current = nextGuardState;
      window.history.pushState(nextGuardState, '');
      setConfirmationOpen(true);
    };

    window.addEventListener('popstate', handleRootBack);
    return () => window.removeEventListener('popstate', handleRootBack);
  }, [role]);

  if (!confirmationOpen) return null;

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="root-back-logout-title"
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
      >
        <div className="flex items-start gap-3">
          <LogOut className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" />
          <div>
            <h2 id="root-back-logout-title" className="font-bold text-slate-900">Log out?</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Do you want to log out? You will need to sign in again to access your session.
            </p>
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-3">
          <button
            type="button"
            onClick={() => setConfirmationOpen(false)}
            disabled={loggingOut}
            className="min-h-10 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirmLogout}
            disabled={loggingOut}
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {loggingOut && <LoaderCircle className="h-4 w-4 animate-spin" />}
            Log Out
          </button>
        </div>
      </section>
    </div>
  );
}

export default function SessionWatcher() {
  const pathname = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<SessionSnapshot | null>(null);
  const [now, setNow] = useState(0);
  const [extending, setExtending] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const hadSession = useRef(false);
  const lastKnownRole = useRef<SessionRole | null>(null);
  const handlingExpiry = useRef(false);
  const handlingRootBackLogout = useRef(false);

  const checkSession = useCallback(async () => {
    const response = await fetch('/api/auth/session', { cache: 'no-store' });
    if (!response.ok) {
      setSession(null);
      if (hadSession.current) {
        if (lastKnownRole.current) await signOutLocal(lastKnownRole.current);
        router.replace('/login?reason=expired');
      } else if (pathname === '/reception' || pathname.startsWith('/reception/')) {
        router.replace('/login');
      }
      hadSession.current = false;
      lastKnownRole.current = null;
      return null;
    }

    const result: unknown = await response.json();
    if (
      typeof result !== 'object'
      || result === null
      || !('role' in result)
      || (result.role !== 'admin' && result.role !== 'reception' && result.role !== 'patient')
      || !('session_expires_at' in result)
      || typeof result.session_expires_at !== 'string'
      || !('session_max_expires_at' in result)
      || typeof result.session_max_expires_at !== 'string'
    ) {
      throw new Error('The session status response was invalid.');
    }

    const nextSession: SessionSnapshot = {
      role: result.role,
      session_expires_at: result.session_expires_at,
      session_max_expires_at: result.session_max_expires_at,
    };
    hadSession.current = true;
    lastKnownRole.current = nextSession.role;
    setSession(nextSession);

    if (isAuthEntry(pathname) && !(pathname === '/' && window.location.search.includes('type=recovery'))) {
      router.replace(roleHome(nextSession.role));
    } else if (
      (pathname === '/admin' || pathname.startsWith('/admin/')) && nextSession.role !== 'admin'
    ) {
      router.replace(roleHome(nextSession.role));
    } else if (
      (pathname === '/reception' || pathname.startsWith('/reception/')) && nextSession.role !== 'reception'
    ) {
      router.replace(roleHome(nextSession.role));
    }
    return nextSession;
  }, [pathname, router]);

  const endSession = useCallback(async () => {
    if (handlingExpiry.current) return;
    handlingExpiry.current = true;
    setLoggingOut(true);
    if (session) await signOutLocal(session.role);
    else {
      await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' }).catch((error: unknown) => {
        console.error('Server-side sign out failed:', error);
      });
    }
    setSession(null);
    router.replace('/login?reason=expired');
  }, [router, session]);

  useEffect(() => {
    const refresh = () => {
      void checkSession().catch((error: unknown) => {
        console.error('Session status check failed:', error);
      });
    };
    refresh();
    const handlePageShow = () => refresh();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('pageshow', handlePageShow);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('pageshow', handlePageShow);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [checkSession]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const confirmRootBackLogout = useCallback(async () => {
    if (!session || handlingRootBackLogout.current) return;
    handlingRootBackLogout.current = true;
    setLoggingOut(true);
    try {
      const logoutError = await signOutLocal(session.role);
      if (logoutError) console.error('Logout after browser Back failed:', logoutError);
      setSession(null);
      hadSession.current = false;
      lastKnownRole.current = null;
      router.replace('/login');
    } finally {
      handlingRootBackLogout.current = false;
      setLoggingOut(false);
    }
  }, [router, session]);

  const remainingMs = session ? Date.parse(session.session_expires_at) - now : Number.POSITIVE_INFINITY;
  const maxReached = session
    ? Date.parse(session.session_expires_at) >= Date.parse(session.session_max_expires_at)
    : false;

  useEffect(() => {
    if (remainingMs > 0 || !session || handlingExpiry.current) return;
    void checkSession().then((latestSession) => {
      if (!latestSession || Date.parse(latestSession.session_expires_at) <= Date.now()) {
        void endSession();
      }
    }).catch((error: unknown) => {
      console.error('Session expiry check failed:', error);
      void endSession();
    });
  }, [checkSession, endSession, remainingMs, session]);

  async function extendSession() {
    setExtending(true);
    setErrorMessage('');
    try {
      const response = await fetch('/api/auth/extend-session', {
        method: 'POST',
        cache: 'no-store',
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const message = typeof result === 'object'
          && result !== null
          && 'error' in result
          && typeof result.error === 'string'
          ? result.error
          : 'Unable to extend your session.';
        if (response.status === 401) {
          await endSession();
          return;
        }
        throw new Error(message);
      }
      if (
        typeof result !== 'object'
        || result === null
        || !('session_expires_at' in result)
        || typeof result.session_expires_at !== 'string'
        || !('session_max_expires_at' in result)
        || typeof result.session_max_expires_at !== 'string'
      ) {
        throw new Error('The session extension response was invalid.');
      }
      const sessionExpiresAt = result.session_expires_at;
      const sessionMaxExpiresAt = result.session_max_expires_at;
      setSession((current) => current ? {
        ...current,
        session_expires_at: sessionExpiresAt,
        session_max_expires_at: sessionMaxExpiresAt,
      } : current);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to extend your session.');
    } finally {
      setExtending(false);
    }
  }

  const rootHomeRole = session && isPortalHome(pathname, session.role) ? session.role : null;
  const showSessionWarning = Boolean(session && remainingMs <= 5 * 60 * 1000);
  if (!rootHomeRole && !showSessionWarning) return null;

  return (
    <>
      {rootHomeRole && (
        <RootBackLogoutGuard
          key={pathname}
          role={rootHomeRole}
          loggingOut={loggingOut}
          onConfirmLogout={() => void confirmRootBackLogout()}
        />
      )}
      {showSessionWarning && session && (
      <div className="fixed inset-x-0 bottom-4 z-[100] flex justify-center px-4" role="alertdialog" aria-modal="true" aria-labelledby="session-warning-title">
        <section className="w-full max-w-lg rounded-2xl border border-amber-200 bg-white p-4 shadow-2xl sm:p-5">
          <div className="flex items-start gap-3">
            <Clock3 className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="min-w-0 flex-1">
              <h2 id="session-warning-title" className="font-bold text-slate-900">Extend Session?</h2>
              <p className="mt-1 text-sm text-slate-600">
                Your session expires in <span className="font-semibold tabular-nums">{formatCountdown(remainingMs)}</span>.
              </p>
              {maxReached && (
                <p className="mt-1 text-xs text-slate-500">You will need to sign in again when the timer ends.</p>
              )}
              {errorMessage && <p className="mt-2 text-xs font-medium text-rose-700" role="alert">{errorMessage}</p>}
            </div>
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            {!maxReached && (
              <button
                type="button"
                onClick={() => void extendSession()}
                disabled={extending || loggingOut}
                className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {extending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                Extend Session
              </button>
            )}
            <button
              type="button"
              onClick={() => void endSession()}
              disabled={loggingOut || extending}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {loggingOut ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
              Log Out
            </button>
          </div>
        </section>
      </div>
      )}
    </>
  );
}
