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

  const { data: ticket, error } = await auth.admin
    .from('tickets')
    .select('id, doctor_id, status')
    .eq('id', body.ticketId)
    .maybeSingle();

  if (error) {
    console.error('Completed-ticket lookup failed:', error);
    return Response.json({ error: 'Unable to verify the completed ticket.' }, { status: 500 });
  }
  if (!ticket || ticket.status !== 'completed' || !ticket.doctor_id) {
    return Response.json({ error: 'This ticket has not been completed.' }, { status: 409 });
  }

  try {
    if (!await isClinicOwner(auth.admin, auth.user.id, ticket.doctor_id)) {
      return Response.json({ error: 'Only the clinic owner can send this patient alert.' }, { status: 403 });
    }
  } catch (error) {
    console.error('Clinic ownership verification failed:', error);
    return Response.json({ error: 'Unable to verify clinic access.' }, { status: 500 });
  }

  let result = { sent: 0, failed: 0 };
  try {
    result = await sendPatientTicketPushNotification(auth.admin, ticket.id, 'completed');
  } catch (error) {
    console.error('[push] Completed-token notification could not be sent:', error);
    result.failed = 1;
  }

  try {
    await sendPatientNextInLineNotification(auth.admin, ticket.id);
  } catch (error) {
    console.error('[push] Next-in-line notification could not be sent after completion:', error);
  }

  return Response.json(result);
}
