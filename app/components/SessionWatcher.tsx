'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Clock3, LoaderCircle, LogOut, RefreshCw } from 'lucide-react';
import type { SessionRole } from '@/lib/server/auth-session';
import LogoutConfirmModal from '@/app/components/LogoutConfirmModal';
import {
  PATIENT_LOCALE_CHANGE_EVENT,
  PATIENT_LOCALE_STORAGE_KEY,
} from '@/lib/i18n/patient-i18n';
import {
  isPatientLocale,
  translatePatientMessage,
  type PatientLocale,
} from '@/lib/i18n/patient-messages';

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

function logoutDestination(role: SessionRole | null, expired: boolean): string {
  if (role === 'admin') return '/admin';
  if (role === 'patient') return '/book';
  return expired ? '/login?reason=expired' : '/login';
}

function isAuthEntry(pathname: string): boolean {
  return pathname === '/login' || pathname === '/';
}

function isPortalHome(pathname: string, role: SessionRole): boolean {
  const normalizedPathname = pathname.replace(/\/+$/, '') || '/';
  if (role === 'admin') return normalizedPathname === '/admin';
  if (role === 'reception') return normalizedPathname === '/reception';
  return normalizedPathname === '/book' || normalizedPathname === '/portal';
}

function getHistoryStateRecord(state: unknown): Record<string, unknown> {
  return typeof state === 'object' && state !== null && !Array.isArray(state)
    ? state as Record<string, unknown>
    : {};
}

function formatCountdown(milliseconds: number, locale: PatientLocale): string {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const countdown = `${minutes}:${String(seconds).padStart(2, '0')}`;
  return locale === 'hi'
    ? countdown.replace(/\d/g, (digit) => '०१२३४५६७८९'[Number(digit)])
    : countdown;
}

async function signOutLocal(role: SessionRole): Promise<string | null> {
  let serverSignOutError: string | null = null;
  let client: typeof import('@/lib/supabase/client').supabase;
  try {
    client = role === 'patient'
      ? (await import('@/lib/supabase/patient-client')).patientSupabase
      : (await import('@/lib/supabase/client')).supabase;
    const { data: { session } } = await client.auth.getSession();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        ...(session?.access_token
          ? { headers: { Authorization: `Bearer ${session.access_token}` } }
          : {}),
        cache: 'no-store',
        signal: controller.signal,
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
    } catch (error: unknown) {
      serverSignOutError = error instanceof Error ? error.message : 'Server-side sign out failed.';
      console.error(serverSignOutError);
    } finally {
      window.clearTimeout(timeout);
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
  locale,
  loggingOut,
  onConfirmLogout,
  onCancelLogout,
}: {
  role: SessionRole;
  locale?: PatientLocale;
  loggingOut: boolean;
  onConfirmLogout: () => void;
  onCancelLogout: () => void;
}) {
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const confirmationOpenRef = useRef(false);
  const guardStateRef = useRef<Record<string, unknown> | null>(null);
  const guardUrlRef = useRef('');

  useLayoutEffect(() => {
    const currentState = getHistoryStateRecord(window.history.state);
    const currentGuardId = currentState.rootGuardEntryId;
    const guardUrl = window.location.href;
    const canReuseGuard = currentState.rootGuard === true
      && typeof currentGuardId === 'string'
      && currentState.rootGuardUrl === guardUrl
      && currentState.rootGuardBufferVersion === 2;
    const guardId = canReuseGuard
      ? currentGuardId
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    guardUrlRef.current = guardUrl;
    const guardState = {
      ...currentState,
      rootGuard: true,
      rootGuardEntryId: guardId,
      rootGuardUrl: guardUrl,
      rootGuardBufferVersion: 2,
      rootGuardEntryKind: 'active',
    };
    guardStateRef.current = guardState;
    if (!canReuseGuard) {
      window.history.pushState({
        ...guardState,
        rootGuardEntryKind: 'buffer',
      }, '', guardUrl);
      window.history.pushState(guardState, '', guardUrl);
    }

    const handleRootBack = (event: PopStateEvent) => {
      const state = getHistoryStateRecord(event.state);
      // Booking/history entries have their own popstate handling and must unwind first.
      if (role === 'patient' && typeof state.mediQueueView === 'string') return;

      event.stopImmediatePropagation();
      const nextGuardState = {
        ...state,
        ...(guardStateRef.current ?? {}),
        rootGuard: true,
        rootGuardEntryId: guardId,
        rootGuardUrl: guardUrlRef.current,
        rootGuardBufferVersion: 2,
        rootGuardEntryKind: 'active',
      };
      guardStateRef.current = nextGuardState;
      window.history.pushState(nextGuardState, '', guardUrlRef.current);
      const innerDialog = document.querySelector(
        '[role="dialog"][aria-modal="true"]:not([data-root-back-logout="true"])'
      );
      if (innerDialog) {
        confirmationOpenRef.current = false;
        setConfirmationOpen(false);
        onCancelLogout();
        window.dispatchEvent(new Event('mediqueue:back'));
        return;
      }
      if (!confirmationOpenRef.current) onCancelLogout();
      confirmationOpenRef.current = true;
      setConfirmationOpen(true);
    };

    window.addEventListener('popstate', handleRootBack, true);
    document.documentElement.dataset.rootBackGuardReady = 'true';
    let pendingOpenTimeout: number | null = null;
    if (document.documentElement.dataset.rootBackGuardPending === 'true') {
      delete document.documentElement.dataset.rootBackGuardPending;
      pendingOpenTimeout = window.setTimeout(() => {
        pendingOpenTimeout = null;
        if (document.documentElement.dataset.rootBackGuardReady === 'true') {
          confirmationOpenRef.current = true;
          setConfirmationOpen(true);
        }
      }, 0);
    }
    return () => {
      if (pendingOpenTimeout !== null) window.clearTimeout(pendingOpenTimeout);
      window.removeEventListener('popstate', handleRootBack, true);
      document.documentElement.dataset.rootBackGuardReady = 'inactive';
    };
  }, [onCancelLogout, role]);

  return (
    <LogoutConfirmModal
      open={confirmationOpen}
      onCancel={() => {
        confirmationOpenRef.current = false;
        setConfirmationOpen(false);
        onCancelLogout();
      }}
      onConfirm={onConfirmLogout}
      loading={loggingOut}
      rootBackGuard
      locale={locale}
    />
  );
}

export default function SessionWatcher() {
  const pathname = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<SessionSnapshot | null>(null);
  const [patientLocale, setPatientLocale] = useState<PatientLocale>('en');
  const [now, setNow] = useState(0);
  const [extending, setExtending] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const lastKnownRole = useRef<SessionRole | null>(null);
  const handlingExpiry = useRef(false);
  const handlingRootBackLogout = useRef(false);

  useEffect(() => {
    const restoreLocale = () => {
      try {
        const savedLocale = window.localStorage.getItem(PATIENT_LOCALE_STORAGE_KEY);
        setPatientLocale(isPatientLocale(savedLocale) ? savedLocale : 'en');
      } catch (error) {
        console.error('Could not restore the patient portal language preference:', error);
        setPatientLocale('en');
      }
    };
    const handleLocaleChange = (event: Event) => {
      const selectedLocale = (event as CustomEvent<unknown>).detail;
      if (isPatientLocale(selectedLocale)) setPatientLocale(selectedLocale);
      else restoreLocale();
    };

    restoreLocale();
    window.addEventListener('storage', restoreLocale);
    window.addEventListener(PATIENT_LOCALE_CHANGE_EVENT, handleLocaleChange);
    return () => {
      window.removeEventListener('storage', restoreLocale);
      window.removeEventListener(PATIENT_LOCALE_CHANGE_EVENT, handleLocaleChange);
    };
  }, []);

  const resetRootBackLogout = useCallback(() => {
    setLoggingOut(false);
  }, []);

  const checkSession = useCallback(async () => {
    const response = await fetch('/api/auth/session', { cache: 'no-store' });
    if (!response.ok) {
      const result: unknown = await response.json();
      const responseRole = typeof result === 'object'
        && result !== null
        && 'role' in result
        && (result.role === 'admin' || result.role === 'reception' || result.role === 'patient')
        ? result.role
        : null;
      const expiredRole = responseRole ?? lastKnownRole.current;
      setSession(null);
      if (expiredRole) {
        await signOutLocal(expiredRole);
        router.replace(logoutDestination(expiredRole, true));
      } else if (
        pathname === '/reception'
        || pathname.startsWith('/reception/')
      ) {
        router.replace('/login?reason=expired');
      }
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
    router.replace(logoutDestination(session?.role ?? lastKnownRole.current, true));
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

  useEffect(() => {
    const root = document.documentElement;
    const body = document.body;
    const originalRootOverflow = root.style.overflow;
    const originalRootOverscroll = root.style.overscrollBehavior;
    const originalBodyOverflow = body.style.overflow;
    const originalBodyOverscroll = body.style.overscrollBehavior;
    const originalBodyPaddingRight = body.style.paddingRight;
    let locked = false;

    const restoreScroll = () => {
      root.style.overflow = originalRootOverflow;
      root.style.overscrollBehavior = originalRootOverscroll;
      body.style.overflow = originalBodyOverflow;
      body.style.overscrollBehavior = originalBodyOverscroll;
      body.style.paddingRight = originalBodyPaddingRight;
      locked = false;
    };

    const syncScrollLock = () => {
      const hasVisibleModal = Array.from(document.querySelectorAll<HTMLElement>(
        '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'
      )).some((modal) => (
        !modal.hidden
        && modal.getAttribute('aria-hidden') !== 'true'
        && modal.getClientRects().length > 0
      ));

      if (hasVisibleModal === locked) return;
      if (!hasVisibleModal) {
        restoreScroll();
        return;
      }

      const scrollbarWidth = window.innerWidth - root.clientWidth;
      root.style.overflow = 'hidden';
      root.style.overscrollBehavior = 'none';
      body.style.overflow = 'hidden';
      body.style.overscrollBehavior = 'none';
      if (scrollbarWidth > 0) {
        const currentPadding = Number.parseFloat(window.getComputedStyle(body).paddingRight) || 0;
        body.style.paddingRight = `${currentPadding + scrollbarWidth}px`;
      }
      locked = true;
    };

    const observer = new MutationObserver(syncScrollLock);
    observer.observe(body, {
      attributes: true,
      attributeFilter: ['aria-hidden', 'aria-modal', 'class', 'hidden', 'role'],
      childList: true,
      subtree: true,
    });
    syncScrollLock();

    return () => {
      observer.disconnect();
      if (locked) restoreScroll();
    };
  }, []);

  const confirmRootBackLogout = useCallback(async (role: SessionRole) => {
    if (handlingRootBackLogout.current) return;
    handlingRootBackLogout.current = true;
    setLoggingOut(true);
    try {
      const logoutError = await signOutLocal(role);
      if (logoutError) console.error('Logout after browser Back failed:', logoutError);
    } catch (error: unknown) {
      console.error('Logout after browser Back failed:', error);
    } finally {
      const destination = logoutDestination(role, false);
      setSession(null);
      lastKnownRole.current = null;
      handlingRootBackLogout.current = false;
      setLoggingOut(false);
      try {
        router.replace(destination);
      } catch (error: unknown) {
        console.error('Client redirect after browser Back logout failed:', error);
        window.location.replace(destination);
      }
    }
  }, [router]);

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

  const normalizedPathname = pathname.replace(/\/+$/, '') || '/';
  const isReceptionRoute = normalizedPathname === '/reception'
    || normalizedPathname.startsWith('/reception/');
  const isAdminRoute = normalizedPathname === '/admin'
    || normalizedPathname.startsWith('/admin/');
  const rootHomeRole = session
    ? isPortalHome(pathname, session.role) ? session.role : null
    : isReceptionRoute ? 'reception' : isAdminRoute ? 'admin' : null;
  const showSessionWarning = Boolean(session && remainingMs <= 5 * 60 * 1000);
  if (!rootHomeRole && !showSessionWarning) return null;

  return (
    <>
      {rootHomeRole && (
        <RootBackLogoutGuard
          key={pathname}
          role={rootHomeRole}
          locale={rootHomeRole === 'patient' ? patientLocale : undefined}
          loggingOut={loggingOut}
          onConfirmLogout={() => void confirmRootBackLogout(rootHomeRole)}
          onCancelLogout={resetRootBackLogout}
        />
      )}
      {showSessionWarning && session && (
      <div className="fixed inset-x-0 bottom-4 z-[100] flex justify-center px-4" role="alertdialog" aria-modal="true" aria-labelledby="session-warning-title">
        <section className="w-full max-w-lg rounded-2xl border border-amber-200 bg-white p-4 shadow-2xl sm:p-5">
          <div className="flex items-start gap-3">
            <Clock3 className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="min-w-0 flex-1">
              <h2 id="session-warning-title" className="font-bold text-slate-900">
                {session.role === 'patient'
                  ? translatePatientMessage(patientLocale, 'Extend Session?')
                  : 'Extend Session?'}
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                {session.role === 'patient'
                  ? translatePatientMessage(patientLocale, 'Your session expires in {time}.', {
                    time: formatCountdown(remainingMs, patientLocale),
                  })
                  : <>Your session expires in <span className="font-semibold tabular-nums">{formatCountdown(remainingMs, 'en')}</span>.</>}
              </p>
              {maxReached && (
                <p className="mt-1 text-xs text-slate-500">
                  {session.role === 'patient'
                    ? translatePatientMessage(patientLocale, 'You will need to sign in again when the timer ends.')
                    : 'You will need to sign in again when the timer ends.'}
                </p>
              )}
              {errorMessage && (
                <p className="mt-2 text-xs font-medium text-rose-700" role="alert">
                  {session.role === 'patient'
                    ? translatePatientMessage(patientLocale, errorMessage)
                    : errorMessage}
                </p>
              )}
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
                {session.role === 'patient'
                  ? translatePatientMessage(patientLocale, 'Extend Session')
                  : 'Extend Session'}
              </button>
            )}
            <button
              type="button"
              onClick={() => void endSession()}
              disabled={loggingOut || extending}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {loggingOut ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
              {session.role === 'patient'
                ? translatePatientMessage(patientLocale, 'Log Out')
                : 'Log Out'}
            </button>
          </div>
        </section>
      </div>
      )}
    </>
  );
}
