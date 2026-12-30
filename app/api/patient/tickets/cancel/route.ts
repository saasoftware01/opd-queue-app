import { PATIENT_CANCELLATION_CUTOFF_MESSAGE } from '@/lib/opd-booking-limits';
import { authenticatePatientRequest, isPatientAuthFailure } from '@/lib/server/patient-auth';
import {
  sendPatientNextInLineNotification,
  sendPatientTicketPushNotification,
} from '@/lib/server/patient-push';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function POST(request: Request) {
  const auth = await authenticatePatientRequest(request);
  if (isPatientAuthFailure(auth)) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid cancellation request.' }, { status: 400 });
  }
  if (!isRecord(body) || typeof body.ticket_id !== 'string' || !uuidPattern.test(body.ticket_id)) {
    return Response.json({ error: 'A valid ticket ID is required.' }, { status: 400 });
  }

  const { data, error } = await auth.admin.rpc('cancel_patient_ticket', {
    p_ticket_id: body.ticket_id,
    p_patient_user_id: auth.user.id,
  });
  if (error) {
    console.error('Patient ticket cancellation failed:', error);
    if (error.code === 'PGRST202' || error.code === '42883') {
      return Response.json({
        error: 'Online cancellation is not installed in Supabase. Apply migration 20261129000100_limit_patient_daily_tokens.sql.',
      }, { status: 503 });
    }
    return Response.json({ error: 'Unable to cancel this token. Please contact the clinic reception.' }, { status: 500 });
  }

  if (!isRecord(data) || typeof data.result !== 'string') {
    console.error('Patient ticket cancellation returned an invalid response:', data);
    return Response.json({ error: 'The cancellation response was invalid.' }, { status: 500 });
  }

  switch (data.result) {
    case 'cancelled':
      if (typeof data.free_token_credited !== 'boolean') {
        console.error('Patient ticket cancellation returned no wallet credit status:', data);
        return Response.json({
          error: 'Paid cancellation wallet-credit support is not installed in Supabase. Apply migration 20261223000200_credit_paid_ticket_cancellations.sql.',
        }, { status: 503 });
      }
      try {
        await sendPatientTicketPushNotification(auth.admin, body.ticket_id, 'cancelled');
      } catch (error) {
        console.error('[push] Token was cancelled, but its push notification failed:', error);
      }
      try {
        await sendPatientNextInLineNotification(auth.admin, body.ticket_id);
      } catch (error) {
        console.error('[push] Next-in-line notification could not be sent after cancellation:', error);
      }
      return Response.json({
        result: 'cancelled',
        free_token_credited: data.free_token_credited,
      });
    case 'cutoff':
      return Response.json({ error: PATIENT_CANCELLATION_CUTOFF_MESSAGE }, { status: 409 });
    case 'not_found':
      return Response.json({ error: 'This token is not available for your account.' }, { status: 404 });
    case 'not_waiting':
      return Response.json({ error: 'Only waiting tokens can be cancelled online.' }, { status: 409 });
    case 'slot_unavailable':
      return Response.json({ error: 'Unable to verify the shift time. Please contact the clinic reception.' }, { status: 409 });
    default:
      console.error('Patient ticket cancellation returned an unknown result:', data.result);
      return Response.json({ error: 'Unable to cancel this token. Please contact the clinic reception.' }, { status: 500 });
  }
}
