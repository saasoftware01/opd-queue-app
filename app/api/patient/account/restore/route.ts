import { authenticatePatientRequest, isPatientAuthFailure } from '@/lib/server/patient-auth';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function POST(request: Request) {
  const auth = await authenticatePatientRequest(request);
  if (isPatientAuthFailure(auth)) return auth.response;

  const { data, error } = await auth.admin.rpc('restore_patient_account', {
    p_patient_user_id: auth.user.id,
  });
  if (error) {
    console.error('Patient account restore check failed:', error);
    if (error.code === 'PGRST202' || error.code === '42883') {
      return Response.json({
        error: 'Patient account recovery is not installed in Supabase. Apply migration 20261129000200_patient_account_deletion_grace_period.sql.',
      }, { status: 503 });
    }
    return Response.json({ error: 'Unable to verify your account status.' }, { status: 500 });
  }

  if (!isRecord(data) || typeof data.result !== 'string') {
    console.error('Patient account restore returned an invalid response:', data);
    return Response.json({ error: 'The account recovery response was invalid.' }, { status: 500 });
  }

  if (data.result === 'restored') {
    return Response.json({ restored: true }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (data.result === 'active') {
    return Response.json({ restored: false }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (data.result === 'expired' || data.result === 'anonymized') {
    const { error: purgeError } = await auth.admin.rpc('purge_expired_deleted_patient', {
      p_patient_user_id: auth.user.id,
    });
    if (purgeError) {
      console.error('Expired patient account anonymization failed:', purgeError);
      return Response.json({ error: 'Your account recovery period has ended. Please register again.' }, { status: 503 });
    }
    return Response.json({
      error: 'The 30-day account recovery period has ended. Please register again to create a new account.',
    }, { status: 410 });
  }
  if (data.result === 'not_patient') {
    return Response.json({ error: 'Patient account not found.' }, { status: 403 });
  }

  console.error('Patient account restore returned an unknown result:', data.result);
  return Response.json({ error: 'Unable to verify your account status.' }, { status: 500 });
}
