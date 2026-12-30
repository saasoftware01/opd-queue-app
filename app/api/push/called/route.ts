import { authenticatePushRequest, isClinicOwner, isPushAuthFailure } from '@/lib/server/push-auth';
import {
  sendPatientNextInLineNotification,
  sendPatientTicketPushNotification,
} from '@/lib/server/patient-push';

export async function POST(request: Request) {
  const auth = await authenticatePushRequest(request);
  if (isPushAuthFailure(auth)) return auth.response;

  let body: { ticketId?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  if (typeof body.ticketId !== 'string') {
    return Response.json({ error: 'A ticket ID is required.' }, { status: 400 });
  }

  const { data: ticket, error: ticketError } = await auth.admin
    .from('tickets')
    .select('id, doctor_id, status, called_at')
    .eq('id', body.ticketId)
    .maybeSingle();

  if (ticketError) {
    console.error('Called-ticket lookup failed:', ticketError);
    return Response.json({
      error: 'Unable to verify the called ticket.',
      details: ticketError.message,
      code: ticketError.code,
    }, { status: 500 });
  }
  if (!ticket || ticket.status !== 'in-consultation' || !ticket.called_at || !ticket.doctor_id) {
    return Response.json({ error: 'This ticket has not been called.' }, { status: 409 });
  }

  const calledAt = new Date(ticket.called_at);
  const ageMs = Date.now() - calledAt.getTime();
  if (!Number.isFinite(ageMs) || ageMs < -30_000 || ageMs > 5 * 60_000) {
    return Response.json({ error: 'The call event has expired.' }, { status: 409 });
  }

  try {
    if (!await isClinicOwner(auth.admin, auth.user.id, ticket.doctor_id)) {
      return Response.json({ error: 'Only the clinic owner can send this patient alert.' }, { status: 403 });
    }
  } catch (error) {
    console.error('Clinic ownership verification failed:', error);
    return Response.json({ error: 'Unable to verify clinic access.' }, { status: 500 });
  }

  const { error: dispatchError } = await auth.admin
    .from('patient_push_dispatches')
    .insert({ ticket_id: ticket.id, called_at: ticket.called_at });

  const duplicate = dispatchError?.code === '23505';
  if (dispatchError && !duplicate) {
    console.error('Push dispatch claim failed:', dispatchError);
  }

  let calledResult = { sent: 0, failed: dispatchError && !duplicate ? 1 : 0 };
  if (!dispatchError) {
    try {
      calledResult = await sendPatientTicketPushNotification(auth.admin, ticket.id, 'called');
    } catch (error) {
      console.error('[push] Called-token notification could not be sent:', error);
      calledResult.failed = 1;
    }
  }

  try {
    await sendPatientNextInLineNotification(auth.admin, ticket.id);
  } catch (error) {
    console.error('[push] Next-in-line notification could not be sent after call:', error);
  }

  return Response.json({ ...calledResult, ...(duplicate ? { duplicate: true } : {}) });
}
