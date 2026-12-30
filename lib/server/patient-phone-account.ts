import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';

export interface PatientPhoneAccountIdentity {
  userId: string;
  email: string | null;
  userMetadata: Record<string, unknown>;
  appMetadata: Record<string, unknown>;
}

export interface PatientPhoneAccount extends PatientPhoneAccountIdentity {
  accountStatus: 'active' | 'pending_deletion' | 'anonymized' | null;
  scheduledPurgeAt: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function findPatientPhoneAccount(
  admin: SupabaseClient,
  phoneDigits: string
): Promise<{ account: PatientPhoneAccount | null; ambiguous: boolean; error: Error | null }> {
  const { data, error } = await admin.rpc('find_whatsapp_auth_user_by_phone', {
    p_phone_digits: phoneDigits,
  });
  if (error) return { account: null, ambiguous: false, error };
  if (!Array.isArray(data) || data.length === 0) {
    return { account: null, ambiguous: false, error: null };
  }
  if (data.length !== 1 || !isRecord(data[0])) {
    return { account: null, ambiguous: true, error: null };
  }

  const row = data[0];
  if (typeof row.user_id !== 'string') return { account: null, ambiguous: false, error: null };
  const { data: patient, error: patientError } = await admin
    .from('patients')
    .select('id, account_status, scheduled_purge_at')
    .eq('id', row.user_id)
    .maybeSingle();
  if (patientError) return { account: null, ambiguous: false, error: patientError };

  const accountStatus = patient?.account_status;
  return {
    account: {
      userId: row.user_id,
      email: typeof row.user_email === 'string' ? row.user_email : null,
      userMetadata: isRecord(row.user_metadata) ? row.user_metadata : {},
      appMetadata: isRecord(row.app_metadata) ? row.app_metadata : {},
      accountStatus: accountStatus === 'active'
        || accountStatus === 'pending_deletion'
        || accountStatus === 'anonymized'
        ? accountStatus
        : null,
      scheduledPurgeAt: typeof patient?.scheduled_purge_at === 'string'
        ? patient.scheduled_purge_at
        : null,
    },
    ambiguous: false,
    error: null,
  };
}

export async function isPatientPhoneAccount(
  admin: SupabaseClient,
  account: PatientPhoneAccountIdentity
): Promise<boolean> {
  const role = account.appMetadata.role;
  if (typeof role === 'string' && role !== 'patient') return false;
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  if (adminEmail && account.email?.toLowerCase() === adminEmail) return false;

  const [
    { data: clinic, error: clinicError },
    { data: patient, error: patientError },
  ] = await Promise.all([
    admin
      .from('clinics')
      .select('id')
      .eq('owner_id', account.userId)
      .maybeSingle(),
    admin
      .from('patients')
      .select('id')
      .eq('id', account.userId)
      .maybeSingle(),
  ]);
  if (clinicError) throw clinicError;
  if (clinic) return false;
  if (patientError) throw patientError;
  return Boolean(patient);
}
