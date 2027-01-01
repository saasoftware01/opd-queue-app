'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Session } from '@supabase/supabase-js';
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Clock3,
  Copy,
  Trash2,
  IndianRupee,
  KeyRound,
  LayoutDashboard,
  LoaderCircle,
  LogOut,
  Mail,
  Search,
  ShieldCheck,
  Save,
  Stethoscope,
  Ticket,
  Users,
  XCircle,
  UserRound,
} from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import LiveOpsPanel from '@/app/admin/LiveOpsPanel';
import { establishAppSession } from '@/lib/auth-session-client';
import PasswordInput from '@/app/components/PasswordInput';
import SuccessToast from '@/app/components/SuccessToast';
import LogoutConfirmModal from '@/app/components/LogoutConfirmModal';
import {
  MAX_SELF_SERVICE_BOOKINGS_PER_DAY,
  MIN_SELF_SERVICE_BOOKINGS_PER_DAY,
} from '@/lib/opd-booking-limits';

type AdminView = 'overview' | 'clinics' | 'patients' | 'audit' | 'live-ops';
type DirectoryEntity = 'clinic' | 'doctor';
type AccountEntity = 'clinic' | 'patient';

interface AdminAuditRecord {
  id: string;
  actor_id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: { listed?: boolean; match_count?: number; is_free?: boolean; booking_fee?: number; currency?: string };
  created_at: string;
}

interface AdminDoctor {
  id: string;
  name: string;
  clinic_id: string;
  room_number: string | null;
  opd_status: string | null;
  is_available: boolean;
  is_listed: boolean;
  department_name: string | null;
}

interface AdminClinic {
  id: string;
  owner_email: string | null;
  owner_phone: string | null;
  name: string;
  type: string | null;
  phone: string | null;
  city: string | null;
  address: string | null;
  booking_fee: number | string | null;
  is_free: boolean;
  currency: string;
  is_listed: boolean;
  created_at: string;
  doctors: AdminDoctor[];
}

interface AdminPatient {
  id: string;
  full_name: string | null;
  phone: string | null;
  email: string | null;
  account_status: string;
  registered_at: string | null;
}

interface AccountToDelete {
  entity: AccountEntity;
  id: string;
  name: string;
}

interface AdminOverview {
  clinics: number;
  doctors: number;
  patients: number;
  lifetimeTokens: number;
  lifetimeExpiredTokens: number;
  lifetimeCancelledTokens: number;
  bookingsToday: number;
  waitingToday: number;
  completedToday: number;
}

const navigation: { id: AdminView; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'clinics', label: 'Clinics & fees', icon: Building2 },
  { id: 'patients', label: 'Patients', icon: Users },
  { id: 'live-ops', label: 'Support / Live Ops', icon: Activity },
  { id: 'audit', label: 'Audit log', icon: ClipboardList },
];

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Unknown date'
    : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
}

function statusLabel(status: string) {
  return status.replaceAll('-', ' ');
}

export default function AdminPage() {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [adminAuthorized, setAdminAuthorized] = useState(false);
  const [loadingSession, setLoadingSession] = useState(true);
  const [showAdminProfileMenu, setShowAdminProfileMenu] = useState(false);
  const [showLogoutConfirmation, setShowLogoutConfirmation] = useState(false);
  const [logoutLoading, setLogoutLoading] = useState(false);
  const adminProfileRef = useRef<HTMLDivElement>(null);
  const [loadingView, setLoadingView] = useState(false);
  const [activeView, setActiveView] = useState<AdminView>('overview');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [recentActivity, setRecentActivity] = useState<AdminAuditRecord[]>([]);
  const [clinics, setClinics] = useState<AdminClinic[]>([]);
  const [patients, setPatients] = useState<AdminPatient[]>([]);
  const [audit, setAudit] = useState<AdminAuditRecord[]>([]);
  const [clinicFilter, setClinicFilter] = useState('');
  const [patientFilter, setPatientFilter] = useState('');
  const [pendingUpdate, setPendingUpdate] = useState('');
  const [accountToDelete, setAccountToDelete] = useState<AccountToDelete | null>(null);
  const [deletingAccount, setDeletingAccount] = useState(false);

  useEffect(() => {
    if (!showAdminProfileMenu) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !adminProfileRef.current?.contains(event.target)) {
        setShowAdminProfileMenu(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowAdminProfileMenu(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showAdminProfileMenu]);

  async function loadView(view: AdminView, accessToken: string) {
    setLoadingView(true);
    setErrorMessage('');
    setSuccessMessage('');
    try {
      const params = new URLSearchParams({ view });
      const response = await fetch(`/api/admin?${params.toString()}`, {
        headers: { authorization: `Bearer ${accessToken}` },
        cache: 'no-store',
      });
      const result = await response.json();
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          setAdminAuthorized(false);
          setSession(null);
          setErrorMessage('');
          return;
        }
        throw new Error(result.error || 'Unable to load admin data.');
      }

      setAdminAuthorized(true);
      if (view === 'overview') {
        setOverview(result.overview);
        setRecentActivity(result.recentActivity || []);
      } else if (view === 'clinics') {
        setClinics(result.clinics || []);
      } else if (view === 'patients') {
        setPatients(result.patients || []);
      } else {
        setAudit(result.audit || []);
      }
      setActiveView(view);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to load admin data.');
    } finally {
      setLoadingView(false);
    }
  }

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      try {
        const statusResponse = await fetch('/api/auth/session', { cache: 'no-store' });
        if (!statusResponse.ok) return;
        const status: unknown = await statusResponse.json();
        if (
          typeof status !== 'object'
          || status === null
          || !('role' in status)
          || status.role !== 'admin'
        ) return;

        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        if (!active) return;
        if (data.session) {
          setSession(data.session);
          await loadView('overview', data.session.access_token);
        }
      } catch (error) {
        if (active) setErrorMessage(error instanceof Error ? error.message : 'Unable to restore your session.');
      } finally {
        if (active) setLoadingSession(false);
      }
    }
    void restoreSession();
    return () => { active = false; };
  }, []);

  const visibleClinics = useMemo(() => {
    const query = clinicFilter.trim().toLocaleLowerCase('en-IN');
    if (!query) return clinics;
    return clinics.filter((clinic) =>
      [clinic.name, clinic.city || '', clinic.address || '', clinic.type || '']
        .some((value) => value.toLocaleLowerCase('en-IN').includes(query))
      || clinic.doctors.some((doctor) => doctor.name.toLocaleLowerCase('en-IN').includes(query))
    );
  }, [clinics, clinicFilter]);

  const visiblePatients = useMemo(() => {
    const query = patientFilter.trim().toLocaleLowerCase('en-IN');
    if (!query) return patients;
    return patients.filter((patient) =>
      [patient.full_name || '', patient.phone || '', patient.email || '']
        .some((value) => value.toLocaleLowerCase('en-IN').includes(query))
    );
  }, [patients, patientFilter]);

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage('');
    setLoadingView(true);
    let accessToken: string | null = null;
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) throw error;
      if (!data.session) throw new Error('Sign-in did not create an active session.');
      accessToken = data.session.access_token;
      const appSession = await establishAppSession(accessToken);
      if (appSession.role !== 'admin') {
        throw new Error('This account is not authorized for admin access.');
      }
      setSession(data.session);
      await loadView('overview', data.session.access_token);
    } catch (error) {
      if (accessToken) {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
        }).catch((logoutError: unknown) => {
          console.error('Server-side sign out after admin login failure failed:', logoutError);
        });
      }
      const { error: signOutError } = await supabase.auth.signOut({ scope: 'local' });
      if (signOutError) console.error('Failed to clear the rejected admin login session:', signOutError);
      setErrorMessage(error instanceof Error ? error.message : 'Unable to sign in.');
    } finally {
      setLoadingView(false);
    }
  }

  function handleLogout() {
    setShowAdminProfileMenu(false);
    setShowLogoutConfirmation(true);
  }

  async function confirmLogout() {
    setLogoutLoading(true);
    const accessToken = session?.access_token;
    let logoutMessage = '';
    if (accessToken) {
      try {
        const response = await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
        });
        if (!response.ok) {
          const result: unknown = await response.json();
          logoutMessage = typeof result === 'object'
            && result !== null
            && 'error' in result
            && typeof result.error === 'string'
            ? result.error
            : 'Server-side sign out failed.';
        }
      } catch (error) {
        logoutMessage = error instanceof Error ? error.message : 'Server-side sign out failed.';
      }
    } else {
      await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' }).catch((error: unknown) => {
        logoutMessage = error instanceof Error ? error.message : 'Server-side sign out failed.';
      });
    }
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    setSession(null);
    setAdminAuthorized(false);
    setOverview(null);
    setClinics([]);
    setPatients([]);
    setAudit([]);
    setAccountToDelete(null);
    setErrorMessage(logoutMessage || error?.message || '');
    setSuccessMessage('');
    router.replace('/login');
  }

  async function updateDirectoryListing(entity: DirectoryEntity, id: string, listed: boolean) {
    if (!session) return;
    setPendingUpdate(`${entity}:${id}`);
    setErrorMessage('');
    setSuccessMessage('');
    try {
      const response = await fetch('/api/admin', {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${session.access_token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ entity, id, listed }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to update directory visibility.');
      await loadView('clinics', session.access_token);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to update directory visibility.');
    } finally {
      setPendingUpdate('');
    }
  }

  async function updateClinicBookingFee(id: string, isFree: boolean, bookingFee: number) {
    if (!session) return;
    setPendingUpdate(`fee:${id}`);
    setErrorMessage('');
    setSuccessMessage('');
    try {
      const response = await fetch('/api/admin/clinics/fees', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.access_token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          clinic_id: id,
          is_free: isFree,
          booking_fee: bookingFee,
          currency: 'INR',
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to update the clinic booking fee.');
      await loadView('clinics', session.access_token);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to update the clinic booking fee.');
    } finally {
      setPendingUpdate('');
    }
  }

  async function deleteAccount() {
    if (!session || !accountToDelete) return;
    const deletedAccount = accountToDelete;
    setDeletingAccount(true);
    setErrorMessage('');
    setSuccessMessage('');
    try {
      const response = await fetch('/api/admin/accounts', {
        method: 'DELETE',
        headers: {
          authorization: `Bearer ${session.access_token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ entity: deletedAccount.entity, id: deletedAccount.id }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to delete this account.');

      setAccountToDelete(null);
      await loadView(activeView, session.access_token);
      setSuccessMessage(
        deletedAccount.entity === 'clinic'
          ? `${deletedAccount.name} account, owner's login, and associated clinic data were permanently deleted.`
          : `Patient account for ${deletedAccount.name} and its associated bookings and payment records were permanently deleted.`
      );
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to delete this account.');
    } finally {
      setDeletingAccount(false);
    }
  }

  if (loadingSession) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-200">
        <LoaderCircle className="h-6 w-6 animate-spin" aria-label="Loading admin session" />
      </main>
    );
  }

  if (!session || !adminAuthorized) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10">
        <section className="w-full max-w-md rounded-3xl border border-slate-800 bg-slate-900 p-8 shadow-2xl">
          <div className="mb-7 flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-500/15 text-blue-300">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-blue-300">Platform administration</p>
          <h1 className="mt-2 text-3xl font-bold text-white">Admin sign in</h1>
          <p className="mt-3 text-sm leading-6 text-slate-400">
            Sign in with the Supabase account configured for admin access.
          </p>
          <form onSubmit={handleLogin} className="mt-7 space-y-4">
            <div>
              <label htmlFor="admin-email" className="mb-1.5 block text-sm font-medium text-slate-300">Email</label>
              <input
                id="admin-email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-white outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-400/20"
              />
            </div>
            <div>
              <label htmlFor="admin-password" className="mb-1.5 block text-sm font-medium text-slate-300">Password</label>
              <PasswordInput
                id="admin-password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-white outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-400/20"
                toggleClassName="absolute inset-y-0 right-0 inline-flex items-center px-3 text-slate-400 transition-colors hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>
            <button
              type="submit"
              disabled={loadingView}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-500 px-4 py-3 font-semibold text-white transition hover:bg-blue-400 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loadingView ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              Sign in securely
            </button>
          </form>
          <div className="mt-2">
            <Link
              href="/admin/forgot-password"
              className="flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-blue-300 transition hover:bg-slate-800"
            >
              <KeyRound className="h-4 w-4" />
              Forgot password?
            </Link>
            {errorMessage && <div className="mt-3"><ErrorBanner message={errorMessage} /></div>}
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-bold leading-tight">MediQueue Admin</h1>
              <p className="text-xs text-slate-500">Platform control center</p>
            </div>
          </div>
          <div className="relative" ref={adminProfileRef}>
            <button
              type="button"
              onClick={() => setShowAdminProfileMenu((open) => !open)}
              aria-expanded={showAdminProfileMenu}
              aria-controls="admin-profile-menu"
              className="group inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-blue-300 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 sm:gap-2.5 sm:px-3"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-600 text-white">
                <UserRound className="h-4 w-4" />
              </span>
              <span>Admin</span>
              <ChevronDown className={`h-4 w-4 text-slate-400 transition-transform group-hover:text-slate-600 ${showAdminProfileMenu ? 'rotate-180' : ''}`} />
            </button>
            {showAdminProfileMenu && (
              <div
                id="admin-profile-menu"
                className="absolute right-0 top-[calc(100%+0.75rem)] z-50 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-3xl border border-slate-200 bg-white text-slate-900 shadow-2xl shadow-slate-950/20"
              >
                <div className="border-b border-slate-800 bg-slate-950 px-4 py-4 text-white">
                  <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Admin account</p>
                  <div className="mt-2 flex min-w-0 items-center gap-2.5">
                    <Mail className="h-4 w-4 shrink-0 text-blue-300" />
                    <span className="min-w-0 break-all text-sm font-semibold">
                      {session.user.email || 'No email address'}
                    </span>
                  </div>
                </div>
                <div className="p-2">
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-xs font-bold text-rose-600 transition-colors hover:bg-rose-50"
                  >
                    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
                      <LogOut className="h-4 w-4" />
                    </span>
                    <span>Log Out</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-7xl gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[220px_minmax(0,1fr)] lg:px-8 lg:py-8">
        <aside>
          <nav aria-label="Admin sections" className="no-scrollbar flex min-w-0 gap-2 overflow-x-auto pb-2 lg:flex-col lg:overflow-visible">
            {navigation.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  if (id === 'live-ops') {
                    setErrorMessage('');
                    setActiveView(id);
                    return;
                  }
                  void loadView(id, session.access_token);
                }}
                className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-3 py-2 text-left text-xs font-semibold transition sm:text-sm lg:gap-3 lg:px-4 lg:py-3 ${
                  activeView === id
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-white text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
            <p className="hidden px-4 pt-4 text-xs leading-5 text-slate-400 lg:block">
              Admin access is verified on every request.
            </p>
          </nav>
        </aside>

        <section className="min-w-0">
          {errorMessage && <div className="mb-5"><ErrorBanner message={errorMessage} /></div>}
          <SuccessToast message={successMessage} onDismiss={() => setSuccessMessage('')} />
          {loadingView && (
            <div className="mb-5 flex items-center gap-2 text-sm text-slate-500" role="status">
              <LoaderCircle className="h-4 w-4 animate-spin" /> Loading admin data…
            </div>
          )}

          {activeView === 'overview' && (
            <div className="space-y-6">
              <div>
                <p className="text-sm font-semibold text-blue-700">Platform snapshot</p>
                <h2 className="mt-1 text-2xl font-bold tracking-tight">Overview</h2>
                <p className="mt-1 text-sm text-slate-500">Today’s activity across all registered clinics.</p>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
                <MetricCard label="Registered clinics" value={overview?.clinics} icon={Building2} />
                <MetricCard label="Doctors" value={overview?.doctors} icon={Stethoscope} />
                <MetricCard label="Registered patients" value={overview?.patients} icon={UserRound} />
                <MetricCard label="Bookings today" value={overview?.bookingsToday} icon={Users} />
                <MetricCard
                  label="Lifetime tokens booked"
                  value={overview?.lifetimeTokens}
                  icon={Ticket}
                  description="All recorded tickets, every status"
                />
                <MetricCard
                  label="Lifetime expired"
                  value={overview?.lifetimeExpiredTokens}
                  icon={Clock3}
                  description="Missed or unserviced past slots"
                  iconClassName="bg-amber-50 text-amber-600"
                />
                <MetricCard
                  label="Lifetime cancelled"
                  value={overview?.lifetimeCancelledTokens}
                  icon={XCircle}
                  description="Cancelled by patients or clinics"
                  iconClassName="bg-rose-50 text-rose-600"
                />
                <MetricCard label="Waiting today" value={overview?.waitingToday} icon={Clock3} />
                <MetricCard label="Completed today" value={overview?.completedToday} icon={CheckCircle2} />
              </div>
              <PlatformSettingsCard accessToken={session.access_token} />
              <MaxBookingsPerDayCard accessToken={session.access_token} />
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-bold">Recent admin activity</h3>
                    <p className="mt-1 text-sm text-slate-500">Latest admin actions across MediQueue.</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void loadView('audit', session.access_token)}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:text-blue-800"
                    >
                      View all in Audit log
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                    <Activity className="h-5 w-5 shrink-0 text-slate-400" />
                  </div>
                </div>
                <AuditRows records={recentActivity.slice(0, 5)} />
              </section>
            </div>
          )}

          {activeView === 'live-ops' && (
            <LiveOpsPanel accessToken={session.access_token} />
          )}

          {activeView === 'clinics' && (
            <div className="space-y-5">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
                <div>
                  <p className="text-sm font-semibold text-blue-700">Platform directory</p>
                  <h2 className="mt-1 text-2xl font-bold tracking-tight">Clinics & doctors</h2>
                  <p className="mt-1 text-sm text-slate-500">Set clinic-specific online booking fees and control public visibility.</p>
                </div>
                <label className="relative block w-full sm:max-w-xs">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={clinicFilter}
                    onChange={(event) => setClinicFilter(event.target.value)}
                    placeholder="Search clinics, cities, or doctors"
                    className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm outline-none focus:border-blue-400"
                  />
                </label>
              </div>
              {visibleClinics.length === 0 ? (
                <EmptyState message={clinics.length ? 'No clinics match your search.' : 'No clinics found.'} />
              ) : visibleClinics.map((clinic) => (
                <article key={clinic.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <div className="flex flex-col gap-4 border-b border-slate-100 p-5 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-lg font-bold">{clinic.name}</h3>
                        {clinic.type && <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">{clinic.type.replaceAll('_', ' ')}</span>}
                      </div>
                      <p className="mt-1 text-sm text-slate-500">
                        {[clinic.city, clinic.address].filter(Boolean).join(' · ') || 'No location provided'}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Owner email: {clinic.owner_email || 'Not available'}
                        {' · '}
                        Owner phone: {clinic.owner_phone ? `+91 ${clinic.owner_phone}` : 'Not available'}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Clinic contact: {clinic.phone || 'Not provided'}
                        {' · '}
                        {clinic.is_free ? 'Free booking' : `Booking fee ₹${Number(clinic.booking_fee).toLocaleString('en-IN')}`}
                      </p>
                      <p className="mt-1 text-xs text-slate-400">Added {formatDate(clinic.created_at)}</p>
                    </div>
                    <ListingButton
                      listed={clinic.is_listed}
                      disabled={pendingUpdate === `clinic:${clinic.id}`}
                      onClick={() => void updateDirectoryListing('clinic', clinic.id, !clinic.is_listed)}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setSuccessMessage('');
                        setAccountToDelete({ entity: 'clinic', id: clinic.id, name: clinic.name });
                      }}
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700 transition hover:border-rose-300 hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-500"
                    >
                      <Trash2 className="h-4 w-4" />
                      Delete account
                    </button>
                  </div>
                  <div className="px-5 py-4">
                    {clinic.is_listed === false && (
                      <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
                        This clinic and its doctors are hidden from public booking.
                      </p>
                    )}
                    <ClinicFeeEditor
                      key={`${clinic.id}:${clinic.is_free}:${clinic.booking_fee}`}
                      clinicId={clinic.id}
                      isFree={clinic.is_free}
                      bookingFee={Number(clinic.booking_fee) || 0}
                      disabled={pendingUpdate === `fee:${clinic.id}`}
                      onSave={(isFree, bookingFee) => void updateClinicBookingFee(clinic.id, isFree, bookingFee)}
                    />
                    {clinic.doctors.length === 0 ? (
                      <p className="py-2 text-sm text-slate-500">No doctors are linked to this clinic.</p>
                    ) : (
                      <ul className="divide-y divide-slate-100">
                        {clinic.doctors.map((doctor) => (
                          <li key={doctor.id} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                            <div>
                              <p className="font-semibold text-slate-800">{doctor.name}</p>
                              <p className="mt-0.5 text-xs capitalize text-slate-500">
                                {[doctor.department_name, doctor.room_number, doctor.opd_status ? statusLabel(doctor.opd_status) : null]
                                  .filter(Boolean).join(' · ') || (doctor.is_available ? 'Available' : 'Unavailable')}
                              </p>
                            </div>
                            <ListingButton
                              listed={doctor.is_listed}
                              disabled={pendingUpdate === `doctor:${doctor.id}`}
                              onClick={() => void updateDirectoryListing('doctor', doctor.id, !doctor.is_listed)}
                              label="Doctor"
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}

          {activeView === 'patients' && (
            <div className="space-y-5">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
                <div>
                  <p className="text-sm font-semibold text-blue-700">Account management</p>
                  <h2 className="mt-1 text-2xl font-bold tracking-tight">Patient accounts</h2>
                  <p className="mt-1 text-sm text-slate-500">Manage registered patient accounts and their associated records.</p>
                </div>
                <label className="relative block w-full sm:max-w-xs">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={patientFilter}
                    onChange={(event) => setPatientFilter(event.target.value)}
                    placeholder="Search patients by name, phone, or email"
                    className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm outline-none focus:border-blue-400"
                  />
                </label>
              </div>
              {visiblePatients.length === 0 ? (
                <EmptyState message={patients.length ? 'No patients match your search.' : 'No patient accounts found.'} />
              ) : (
                <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <ul className="divide-y divide-slate-100">
                    {visiblePatients.map((patient) => (
                      <li key={patient.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900">{patient.full_name || 'Unnamed patient'}</p>
                          <p className="mt-1 break-all text-sm text-slate-500">
                            {[patient.email, patient.phone].filter(Boolean).join(' · ') || 'No contact details'}
                          </p>
                          <p className="mt-1 text-xs capitalize text-slate-400">{statusLabel(patient.account_status)}</p>
                          <p className="mt-1 text-xs text-slate-400">
                            Registered {patient.registered_at ? formatDate(patient.registered_at) : 'date unavailable'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSuccessMessage('');
                            setAccountToDelete({
                              entity: 'patient',
                              id: patient.id,
                              name: patient.full_name || 'this patient',
                            });
                          }}
                          className="inline-flex shrink-0 items-center justify-center gap-2 self-start rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700 transition hover:border-rose-300 hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-500 sm:self-auto"
                        >
                          <Trash2 className="h-4 w-4" />
                          Delete account
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}

          {activeView === 'audit' && (
            <div className="space-y-5">
              <div>
                <p className="text-sm font-semibold text-blue-700">Accountability</p>
                <h2 className="mt-1 text-2xl font-bold tracking-tight">Admin audit log</h2>
                <p className="mt-1 text-sm text-slate-500">Showing the 100 most recent admin actions.</p>
              </div>
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <AuditRows records={audit} />
              </section>
            </div>
          )}
        </section>
      </div>
      {accountToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-account-title"
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
          >
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-rose-100 text-rose-700">
              <Trash2 className="h-5 w-5" />
            </div>
            <h2 id="delete-account-title" className="mt-4 text-lg font-bold text-slate-900">
              Delete {accountToDelete.entity === 'clinic' ? 'clinic' : 'patient'} account?
            </h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              {accountToDelete.entity === 'clinic'
                ? `This permanently deletes ${accountToDelete.name}, all clinics and records owned by this account, and the owner's login. The owner will need to register again.`
                : `This permanently deletes ${accountToDelete.name}'s account, bookings, and payment records. They will need to register again.`}
              {' '}This action cannot be undone.
            </p>
            {errorMessage && (
              <div className="mt-4">
                <ErrorBanner message={errorMessage} />
              </div>
            )}
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => {
                  setAccountToDelete(null);
                  setErrorMessage('');
                }}
                disabled={deletingAccount}
                className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void deleteAccount()}
                disabled={deletingAccount}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {deletingAccount && <LoaderCircle className="h-4 w-4 animate-spin" />}
                {deletingAccount ? 'Deleting…' : 'Confirm deletion'}
              </button>
            </div>
          </section>
        </div>
      )}
      <LogoutConfirmModal
        open={showLogoutConfirmation}
        onCancel={() => setShowLogoutConfirmation(false)}
        onConfirm={confirmLogout}
        loading={logoutLoading}
      />
    </main>
  );
}

interface PlatformSettingsData {
  is_globally_free: boolean;
  platform_fee: number;
  enforce_referral_system: boolean;
  max_bookings_per_day: number;
}

function isPlatformSettingsData(value: unknown): value is PlatformSettingsData {
  if (value === null || typeof value !== 'object') return false;
  const settings = value as Record<string, unknown>;
  return typeof settings.is_globally_free === 'boolean'
    && typeof settings.platform_fee === 'number'
    && Number.isFinite(settings.platform_fee)
    && typeof settings.enforce_referral_system === 'boolean'
    && typeof settings.max_bookings_per_day === 'number'
    && Number.isInteger(settings.max_bookings_per_day)
    && settings.max_bookings_per_day >= MIN_SELF_SERVICE_BOOKINGS_PER_DAY
    && settings.max_bookings_per_day <= MAX_SELF_SERVICE_BOOKINGS_PER_DAY;
}

function PlatformSettingsCard({ accessToken }: { accessToken: string }) {
  const [settings, setSettings] = useState<PlatformSettingsData | null>(null);
  const [platformFee, setPlatformFee] = useState('');
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    let active = true;

    async function loadSettings() {
      try {
        const response = await fetch('/api/admin/platform-settings', {
          headers: { authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Unable to load platform settings.');
        if (!isPlatformSettingsData(result.data)) throw new Error('The platform settings response is invalid.');
        if (active) {
          setSettings(result.data);
          setPlatformFee(String(result.data.platform_fee));
        }
      } catch (error) {
        if (active) setLoadError(error instanceof Error ? error.message : 'Unable to load platform settings.');
      } finally {
        if (active) setSettingsLoading(false);
      }
    }

    void loadSettings();
    return () => { active = false; };
  }, [accessToken, loadAttempt]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings) return;

    const fee = Number(platformFee);
    if (
      !platformFee.trim()
      || !Number.isFinite(fee)
      || fee < 0
      || fee > 99999999.99
      || Number(fee.toFixed(2)) !== fee
    ) {
      setToast({ type: 'error', message: 'Enter a valid platform fee with up to two decimal places.' });
      return;
    }
    setSaving(true);
    setToast(null);
    try {
      const response = await fetch('/api/admin/platform-settings', {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          is_globally_free: settings.is_globally_free,
          platform_fee: fee,
          enforce_referral_system: settings.enforce_referral_system,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to save platform settings.');
      if (!isPlatformSettingsData(result.data)) throw new Error('The saved platform settings response is invalid.');

      setSettings(result.data);
      setPlatformFee(String(result.data.platform_fee));
      setToast({ type: 'success', message: 'Platform settings saved successfully.' });
    } catch (error) {
      setToast({ type: 'error', message: error instanceof Error ? error.message : 'Unable to save platform settings.' });
    } finally {
      setSaving(false);
    }
  }

  const fee = Number(platformFee);
  const invalidFee = !platformFee.trim()
    || !Number.isFinite(fee)
    || fee < 0
    || fee > 99999999.99
    || Number(fee.toFixed(2)) !== fee;
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-5">
        <p className="text-sm font-semibold text-blue-700">Platform controls</p>
        <h3 className="mt-1 text-lg font-bold">Global pricing & referrals</h3>
        <p className="mt-1 text-sm text-slate-500">Choose one platform mode. Referral rewards are disabled while global free mode is active.</p>
      </div>

      {toast && (
        <div
          role={toast.type === 'error' ? 'alert' : 'status'}
          aria-live={toast.type === 'error' ? 'assertive' : 'polite'}
          className={`fixed right-4 top-4 z-50 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${
            toast.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {toast.message}
        </div>
      )}

      {settingsLoading ? (
        <p className="flex items-center gap-2 py-4 text-sm text-slate-500" role="status">
          <LoaderCircle className="h-4 w-4 animate-spin" /> Loading platform settings…
        </p>
      ) : loadError ? (
        <div>
          <ErrorBanner message={loadError} />
          <button
            type="button"
            onClick={() => {
              setLoadError('');
              setSettingsLoading(true);
              setLoadAttempt((attempt) => attempt + 1);
            }}
            className="mt-3 rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            Try again
          </button>
        </div>
      ) : settings ? (
        <form onSubmit={handleSave} className="space-y-4">
          <fieldset>
            <legend className="mb-2 text-sm font-semibold text-slate-800">Platform mode</legend>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-4 has-[:checked]:border-blue-400 has-[:checked]:bg-blue-50">
                <input
                  type="radio"
                  name="platform-mode"
                  value="global-free"
                  checked={settings.is_globally_free}
                  onChange={() => setSettings({
                    ...settings,
                    is_globally_free: true,
                    enforce_referral_system: false,
                  })}
                  disabled={saving}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600"
                />
                <span>
                  <span className="block text-sm font-semibold text-slate-800">Global Free Mode</span>
                  <span className="mt-1 block text-xs text-slate-500">Bookings are free across the platform. Referral codes and rewards are disabled.</span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-4 has-[:checked]:border-blue-400 has-[:checked]:bg-blue-50">
                <input
                  type="radio"
                  name="platform-mode"
                  value="referral-rewards"
                  checked={!settings.is_globally_free}
                  onChange={() => setSettings({
                    ...settings,
                    is_globally_free: false,
                    enforce_referral_system: true,
                  })}
                  disabled={saving}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600"
                />
                <span>
                  <span className="block text-sm font-semibold text-slate-800">Referral Rewards</span>
                  <span className="mt-1 block text-xs text-slate-500">Patients can share referral codes and use earned free tokens. The standard platform fee applies when they have no free tokens.</span>
                </span>
              </label>
            </div>
          </fieldset>

          <div>
            <label className="block">
              <span className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-800">Standard Platform Fee</span>
                <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-semibold text-slate-600">
                  Applies with Referral Rewards
                </span>
              </span>
              <span className="relative block w-full sm:max-w-xs">
                <IndianRupee className={`pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 ${
                  settings.is_globally_free ? 'text-slate-300' : 'text-slate-400'
                }`} />
                <input
                  type="number"
                  min="0"
                  max="99999999.99"
                  step="0.01"
                  required
                  value={platformFee}
                  onChange={(event) => setPlatformFee(event.target.value)}
                  disabled={saving || settings.is_globally_free}
                  aria-describedby="platform-fee-help"
                  className="w-full rounded-lg border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm outline-none focus:border-blue-400 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500 disabled:opacity-70"
                />
              </span>
              <span id="platform-fee-help" className="mt-1 block text-xs text-slate-500">
                Saved value is retained while Global Free Mode is active.
              </span>
            </label>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving || invalidFee}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-wait disabled:opacity-60"
            >
              {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {saving ? 'Saving…' : 'Save platform settings'}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

function MaxBookingsPerDayCard({ accessToken }: { accessToken: string }) {
  const [maxBookingsPerDay, setMaxBookingsPerDay] = useState('');
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let active = true;

    async function loadLimit() {
      try {
        const response = await fetch('/api/admin/platform-settings', {
          headers: { authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Unable to load the daily booking limit.');
        if (!isPlatformSettingsData(result.data)) throw new Error('The daily booking limit response was invalid.');
        if (active) setMaxBookingsPerDay(String(result.data.max_bookings_per_day));
      } catch (error) {
        if (active) setLoadError(error instanceof Error ? error.message : 'Unable to load the daily booking limit.');
      } finally {
        if (active) setSettingsLoading(false);
      }
    }

    void loadLimit();
    return () => { active = false; };
  }, [accessToken, loadAttempt]);

  useEffect(() => {
    if (!message) return;
    const timeout = window.setTimeout(() => setMessage(null), 4000);
    return () => window.clearTimeout(timeout);
  }, [message]);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const limit = Number(maxBookingsPerDay);
    if (
      !maxBookingsPerDay.trim()
      || !Number.isInteger(limit)
      || limit < MIN_SELF_SERVICE_BOOKINGS_PER_DAY
      || limit > MAX_SELF_SERVICE_BOOKINGS_PER_DAY
    ) {
      setMessage({ type: 'error', text: 'Max bookings per day must be a whole number between 1 and 50.' });
      return;
    }

    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch('/api/admin/platform-settings', {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ max_bookings_per_day: limit }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to save the daily booking limit.');
      if (!isPlatformSettingsData(result.data)) throw new Error('The saved daily booking limit response was invalid.');

      setMaxBookingsPerDay(String(result.data.max_bookings_per_day));
      setMessage({ type: 'success', text: 'Max bookings per day saved successfully.' });
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : 'Unable to save the daily booking limit.' });
    } finally {
      setSaving(false);
    }
  }

  const limit = Number(maxBookingsPerDay);
  const invalidLimit = !maxBookingsPerDay.trim()
    || !Number.isInteger(limit)
    || limit < MIN_SELF_SERVICE_BOOKINGS_PER_DAY
    || limit > MAX_SELF_SERVICE_BOOKINGS_PER_DAY;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4">
        <p className="text-sm font-semibold text-blue-700">Booking controls</p>
        <h3 className="mt-1 text-lg font-bold">Max Bookings / Day</h3>
        <p className="mt-1 text-sm text-slate-500">
          Applies per patient account and matching mobile number; allowed range is 1 to 50.
        </p>
      </div>
      {message && (
        <p
          role={message.type === 'error' ? 'alert' : 'status'}
          aria-live={message.type === 'error' ? 'assertive' : 'polite'}
          className={`mb-4 rounded-lg px-3 py-2 text-sm ${
            message.type === 'success'
              ? 'bg-emerald-50 text-emerald-800'
              : 'bg-rose-50 text-rose-800'
          }`}
        >
          {message.text}
        </p>
      )}
      {settingsLoading ? (
        <p className="flex items-center gap-2 py-2 text-sm text-slate-500" role="status">
          <LoaderCircle className="h-4 w-4 animate-spin" /> Loading booking limit…
        </p>
      ) : loadError ? (
        <div>
          <ErrorBanner message={loadError} />
          <button
            type="button"
            onClick={() => {
              setLoadError('');
              setSettingsLoading(true);
              setLoadAttempt((attempt) => attempt + 1);
            }}
            className="mt-3 rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            Try again
          </button>
        </div>
      ) : (
        <form onSubmit={handleSave} className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <label className="block">
            <span className="sr-only">Max Bookings / Day</span>
            <input
              type="number"
              min={MIN_SELF_SERVICE_BOOKINGS_PER_DAY}
              max={MAX_SELF_SERVICE_BOOKINGS_PER_DAY}
              step="1"
              required
              value={maxBookingsPerDay}
              onChange={(event) => setMaxBookingsPerDay(event.target.value)}
              disabled={saving}
              aria-label="Max Bookings / Day"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-blue-400 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500 disabled:opacity-70 sm:max-w-xs"
            />
          </label>
          <button
            type="submit"
            disabled={saving || invalidLimit}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-wait disabled:opacity-60"
          >
            {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {saving ? 'Saving…' : 'Save booking limit'}
          </button>
        </form>
      )}
    </section>
  );
}

function MetricCard({
  label,
  value,
  icon: Icon,
  description,
  iconClassName = 'bg-blue-50 text-blue-600',
}: {
  label: string;
  value: number | undefined;
  icon: typeof LayoutDashboard;
  description?: string;
  iconClassName?: string;
}) {
  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 text-xs font-medium text-slate-500 sm:text-sm">{label}</p>
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${iconClassName}`}><Icon className="h-4 w-4" /></span>
      </div>
      <p className="mt-3 text-2xl font-bold tracking-tight sm:mt-4 sm:text-3xl">{value === undefined ? '—' : value.toLocaleString('en-IN')}</p>
      {description && <p className="mt-1 text-xs text-slate-400">{description}</p>}
    </article>
  );
}

function ListingButton({
  listed,
  disabled,
  onClick,
  label = 'Clinic',
}: {
  listed: boolean;
  disabled: boolean;
  onClick: () => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold transition disabled:cursor-wait disabled:opacity-60 ${
        listed ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
      }`}
      aria-label={`${listed ? 'Hide' : 'Show'} ${label.toLowerCase()} in public booking`}
    >
      {disabled ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <ArrowUpRight className="h-3.5 w-3.5" />}
      {listed ? 'Listed' : 'Hidden'}
    </button>
  );
}

function ClinicFeeEditor({
  clinicId,
  isFree,
  bookingFee,
  disabled,
  onSave,
}: {
  clinicId: string;
  isFree: boolean;
  bookingFee: number;
  disabled: boolean;
  onSave: (isFree: boolean, bookingFee: number) => void;
}) {
  const [selectedFree, setSelectedFree] = useState(isFree);
  const [amount, setAmount] = useState(String(bookingFee || ''));

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsedAmount = selectedFree ? 0 : Number(amount);
    if (!selectedFree && (!Number.isFinite(parsedAmount) || parsedAmount <= 0)) return;
    onSave(selectedFree, parsedAmount);
  }

  return (
    <form onSubmit={handleSubmit} className="mb-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <p className="text-sm font-bold text-slate-800">Online booking fee</p>
          <div className="flex flex-wrap gap-4">
            <label className="inline-flex items-center gap-2 text-sm text-slate-700">
              <input
                type="radio"
                name={`fee-mode-${clinicId}`}
                checked={selectedFree}
                onChange={() => setSelectedFree(true)}
                disabled={disabled}
              />
              Free
            </label>
            <label className="inline-flex items-center gap-2 text-sm text-slate-700">
              <input
                type="radio"
                name={`fee-mode-${clinicId}`}
                checked={!selectedFree}
                onChange={() => setSelectedFree(false)}
                disabled={disabled}
              />
              Paid
            </label>
          </div>
        </div>
        {!selectedFree && (
          <label className="block w-full sm:max-w-48">
            <span className="mb-1 block text-xs font-semibold text-slate-500">Amount (INR)</span>
            <span className="relative block">
              <IndianRupee className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="number"
                min="1"
                max="99999999.99"
                step="0.01"
                required
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                disabled={disabled}
                className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-blue-400 disabled:opacity-60"
              />
            </span>
          </label>
        )}
        <button
          type="submit"
          disabled={disabled || (!selectedFree && (!Number.isFinite(Number(amount)) || Number(amount) < 1))}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-wait disabled:opacity-60"
        >
          {disabled ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Save fee
        </button>
      </div>
      <p className="mt-2 text-xs text-slate-500">This amount is shown to patients when they book online.</p>
    </form>
  );
}

function AuditRows({ records }: { records: AdminAuditRecord[] }) {
  const [copyFeedback, setCopyFeedback] = useState<{
    recordId: string;
    status: 'copied' | 'failed';
    entityId: string;
  } | null>(null);

  async function copyEntityId(recordId: string, entityId: string) {
    try {
      await navigator.clipboard.writeText(entityId);
      setCopyFeedback({ recordId, status: 'copied', entityId });
    } catch (error: unknown) {
      console.error('Copying admin audit entity ID failed:', error);
      setCopyFeedback({ recordId, status: 'failed', entityId });
    }
  }

  if (!records.length) return <EmptyState message="No admin actions have been recorded yet." />;
  return (
    <ul className="divide-y divide-slate-100">
      {records.map((record) => {
        const entityId = record.entity_id;
        const isUuid = Boolean(entityId && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(entityId));
        const category = record.action.includes('fee')
          ? 'fee'
          : record.entity_type.toLowerCase();
        const categoryStyles: Record<string, string> = {
          clinic: 'bg-blue-50 text-blue-700',
          patient: 'bg-violet-50 text-violet-700',
          fee: 'bg-amber-50 text-amber-700',
        };
        const description = record.metadata?.listed !== undefined
          ? `Public listing ${record.metadata.listed ? 'enabled' : 'disabled'}`
          : record.metadata?.match_count !== undefined
            ? `Matched ${record.metadata.match_count} token${record.metadata.match_count === 1 ? '' : 's'}`
            : record.metadata?.is_free !== undefined
              ? record.metadata.is_free
                ? 'Online booking set to free'
                : `Online booking fee set to ₹${Number(record.metadata.booking_fee || 0).toLocaleString('en-IN')}`
              : !isUuid && entityId
                ? entityId
                : 'Platform action';
        const currentCopyFeedback = copyFeedback?.recordId === record.id ? copyFeedback : null;

        return (
          <li
            key={record.id}
            className="flex flex-col gap-2 rounded-lg px-2 py-3 transition-colors hover:bg-slate-50 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                  categoryStyles[category] || 'bg-slate-100 text-slate-600'
                }`}>
                  {category}
                </span>
                <p className="text-sm font-semibold capitalize text-slate-800">
                  {record.action.replaceAll('_', ' ')}
                </p>
                {isUuid && entityId && (
                  <button
                    type="button"
                    title={`Copy full ID: ${entityId}`}
                    aria-label={`Copy full entity ID ${entityId}`}
                    onClick={() => void copyEntityId(record.id, entityId)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
                  >
                    <code>{`${entityId.slice(0, 6)}…${entityId.slice(-4)}`}</code>
                    <Copy className="h-3 w-3" />
                  </button>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-500">{description}</p>
              {currentCopyFeedback && (
                <p role="status" className={`mt-1 text-xs ${
                  currentCopyFeedback.status === 'copied' ? 'text-emerald-700' : 'text-rose-700'
                }`}>
                  {currentCopyFeedback.status === 'copied'
                    ? 'Full ID copied.'
                    : <>Could not copy ID. Copy it manually: <code className="break-all font-mono">{currentCopyFeedback.entityId}</code></>}
                </p>
              )}
            </div>
            <time className="shrink-0 text-xs text-slate-400">{formatDate(record.created_at)}</time>
          </li>
        );
      })}
    </ul>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{message}</span>
    </p>
  );
}

function EmptyState({ message }: { message: string }) {
  return <p className="px-4 py-8 text-center text-sm text-slate-500">{message}</p>;
}
