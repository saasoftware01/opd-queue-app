import { getClinicDateString } from '@/lib/clinic-day';
import { authenticatePatientRequest, isPatientAuthFailure } from '@/lib/server/patient-auth';
import {
  getEstimatedWaitTime,
  getWaitingPatientsAhead,
  type WaitTimeToken,
} from '@/lib/waitTime';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function response(body: Record<string, unknown>, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function GET(request: Request) {
  const auth = await authenticatePatientRequest(request);
  if (isPatientAuthFailure(auth)) return auth.response;

  const ticketId = new URL(request.url).searchParams.get('ticket_id') || '';
  if (!uuidPattern.test(ticketId)) return response({ error: 'A valid ticket ID is required.' }, 400);

  const { data: ticket, error: ticketError } = await auth.admin
    .from('tickets')
    .select('id, doctor_id, slot_id, token_number, token_code, booking_date, priority, status, called_at, created_at')
    .eq('id', ticketId)
    .eq('patient_user_id', auth.user.id)
    .maybeSingle();

  if (ticketError) {
    console.error('Patient wait-time ticket lookup failed:', ticketError);
    return response({ error: 'Unable to load the live queue.' }, 500);
  }
  if (!ticket) return response({ error: 'This token is not available for your account.' }, 404);

  const status = ticket.booking_date < getClinicDateString()
    && ['waiting', 'skipped'].includes(ticket.status)
    ? 'expired'
    : ticket.status;

  let queueTokens: WaitTimeToken[] = [];
  if (ticket.doctor_id && ticket.slot_id) {
    const [
      { data: activeTokens, error: queueError },
      { data: completedTokens, error: completedError },
    ] = await Promise.all([
      auth.admin
        .from('tickets')
        .select('status, token_number, priority, called_at, completed_at, created_at, token_code')
        .eq('doctor_id', ticket.doctor_id)
        .eq('slot_id', ticket.slot_id)
        .eq('booking_date', ticket.booking_date)
        .in('status', ['waiting', 'in-consultation']),
      auth.admin
        .from('tickets')
        .select('status, token_number, priority, called_at, completed_at, created_at')
        .eq('doctor_id', ticket.doctor_id)
        .eq('slot_id', ticket.slot_id)
        .eq('booking_date', ticket.booking_date)
        .eq('status', 'completed')
        .not('called_at', 'is', null)
        .not('completed_at', 'is', null)
        .order('completed_at', { ascending: false, nullsFirst: false }),
    ]);

    if (queueError || completedError) {
      console.error('Patient wait-time queue lookup failed:', queueError || completedError);
      return response({ error: 'Unable to load the live queue.' }, 500);
    }
    queueTokens = [...(activeTokens || []), ...(completedTokens || [])];
  }

  const currentPatient = queueTokens.find((token) => token.status === 'in-consultation');
  const waitingPatientsAhead = getWaitingPatientsAhead(
    { ...ticket, status },
    queueTokens
  );
  const estimatedWait = ticket.doctor_id && ticket.slot_id
    ? getEstimatedWaitTime({
      ticket: { ...ticket, status },
      queueTokens,
      now: new Date(),
    })
    : null;

  return response({
    now_serving_token: currentPatient?.token_code || null,
    patients_ahead: waitingPatientsAhead,
    estimated_wait: estimatedWait,
  });
}
