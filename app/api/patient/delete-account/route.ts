import { authenticatePatientRequest, isPatientAuthFailure } from '@/lib/server/patient-auth';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function POST(request: Request) {
  const auth = await authenticatePatientRequest(request);
  if (isPatientAuthFailure(auth)) return auth.response;

  const { data, error } = await auth.admin.rpc('request_patient_account_deletion', {
    p_patient_user_id: auth.user.id,
  });
  if (error) {
    console.error('Patient account deletion request failed:', error);
    if (error.code === 'PGRST202' || error.code === '42883') {
      return Response.json({
        error: 'Patient account deletion is not installed in Supabase. Apply migration 20261129000200_patient_account_deletion_grace_period.sql.',
      }, { status: 503 });
    }
    return Response.json({ error: 'Unable to schedule account deletion. Please try again.' }, { status: 500 });
  }

  if (!isRecord(data) || typeof data.result !== 'string') {
    console.error('Patient account deletion returned an invalid response:', data);
    return Response.json({ error: 'The account deletion response was invalid.' }, { status: 500 });
  }

  if (
    data.result === 'pending_deletion'
    && typeof data.scheduled_purge_at === 'string'
    && Number.isFinite(Date.parse(data.scheduled_purge_at))
  ) {
    return Response.json({
      result: 'pending_deletion',
      scheduled_purge_at: data.scheduled_purge_at,
    }, { headers: { 'Cache-Control': 'no-store' } });
  }

  if (data.result === 'active_tickets') {
    return Response.json({
      error: 'Your account cannot be scheduled for deletion while you have a waiting or in-consultation token. Please complete or cancel your active token first.',
    }, { status: 409 });
  }
  if (data.result === 'expired') {
    return Response.json({
      error: 'The 30-day account recovery period has ended. Please register again to create a new account.',
    }, { status: 410 });
  }
  if (data.result === 'anonymized') {
    return Response.json({
      error: 'This account has already been anonymized. Please register again to create a new account.',
    }, { status: 410 });
  }
  if (data.result === 'not_patient') {
    return Response.json({ error: 'Patient account not found.' }, { status: 404 });
  }

  console.error('Patient account deletion returned an unknown result:', data.result);
  return Response.json({ error: 'Unable to schedule account deletion.' }, { status: 500 });
}
