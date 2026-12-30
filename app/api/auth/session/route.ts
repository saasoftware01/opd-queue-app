import { cookies } from 'next/headers';
import { createClient } from '@supabase/supabase-js';
import { restorePatientAccount } from '@/lib/server/patient-account-restore';
import {
  AUTH_SESSION_COOKIE,
  createAppSession,
  expiredSessionCookieOptions,
  isSessionExpired,
  readSessionCookie,
  sessionCookieOptions,
  signAppSession,
  verifyAppSession,
  type SessionRole,
} from '@/lib/server/auth-session';

const noStore = { 'Cache-Control': 'no-store' };

function getSupabaseConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anonKey || !serviceRoleKey) return null;
  return { url, anonKey, serviceRoleKey };
}

export async function GET(request: Request) {
  const session = verifyAppSession(readSessionCookie(request));
  if (!session || isSessionExpired(session)) {
    if (session || readSessionCookie(request)) {
      const cookieStore = await cookies();
      cookieStore.set(AUTH_SESSION_COOKIE, '', expiredSessionCookieOptions());
    }
    return Response.json({
      error: 'Sign in is required.',
      ...(session && isSessionExpired(session) ? { role: session.role } : {}),
    }, { status: 401, headers: noStore });
  }

  return Response.json({
    role: session.role,
    session_expires_at: session.session_expires_at,
    session_max_expires_at: session.session_max_expires_at,
  }, { headers: noStore });
}

export async function POST(request: Request) {
  const config = getSupabaseConfig();
  if (!config) {
    return Response.json({ error: 'Session authentication is not configured.' }, { status: 503, headers: noStore });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid session request.' }, { status: 400, headers: noStore });
  }
  if (
    typeof body !== 'object'
    || body === null
    || !('access_token' in body)
    || typeof body.access_token !== 'string'
    || !body.access_token
    || ('remember_me' in body && typeof body.remember_me !== 'boolean')
    || ('check_account_recovery' in body && typeof body.check_account_recovery !== 'boolean')
  ) {
    return Response.json({ error: 'A valid access token is required.' }, { status: 400, headers: noStore });
  }

  const authClient = createClient(config.url, config.anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: { user }, error: userError } = await authClient.auth.getUser(body.access_token);
  if (userError || !user) {
    return Response.json({ error: 'Your sign-in session is invalid or expired.' }, { status: 401, headers: noStore });
  }

  const admin = createClient(config.url, config.serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  let role: SessionRole | null = null;
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  if (adminEmail && user.email?.trim().toLowerCase() === adminEmail) {
    role = 'admin';
  } else {
    const [
      { data: clinic, error: clinicError },
      { data: patient, error: patientError },
    ] = await Promise.all([
      admin
        .from('clinics')
        .select('id')
        .eq('owner_id', user.id)
        .limit(1)
        .maybeSingle(),
      admin
        .from('patients')
        .select('id, account_status')
        .eq('id', user.id)
        .maybeSingle(),
    ]);
    if (clinicError) {
      console.error('Session role clinic lookup failed:', clinicError);
      return Response.json({ error: 'Unable to verify this account role.' }, { status: 500, headers: noStore });
    }
    if (clinic) {
      role = 'reception';
    } else {
      if (patientError) {
        console.error('Session role patient lookup failed:', patientError);
        return Response.json({ error: 'Unable to verify this account role.' }, { status: 500, headers: noStore });
      }
      if (patient?.account_status === 'active' || patient?.account_status === 'pending_deletion') {
        role = 'patient';
      }
    }
  }

  if (!role) {
    return Response.json({ error: 'This account is not authorized to access MediQueue.' }, { status: 403, headers: noStore });
  }

  let accountRestored = false;
  if (role === 'patient' && 'check_account_recovery' in body && body.check_account_recovery === true) {
    const recovery = await restorePatientAccount(admin, user.id);
    if ('response' in recovery) return recovery.response;
    accountRestored = recovery.restored;
  }

  let session;
  try {
    session = createAppSession(
      user.id,
      role,
      role === 'patient' && 'remember_me' in body && body.remember_me === true
    );
    const cookieStore = await cookies();
    cookieStore.set(AUTH_SESSION_COOKIE, signAppSession(session), sessionCookieOptions(session));
  } catch (error) {
    console.error('Session cookie creation failed:', error);
    return Response.json({ error: 'Secure session cookies are not configured.' }, { status: 503, headers: noStore });
  }

  return Response.json({
    role: session.role,
    session_expires_at: session.session_expires_at,
    session_max_expires_at: session.session_max_expires_at,
    account_restored: accountRestored,
  }, { headers: noStore });
}
