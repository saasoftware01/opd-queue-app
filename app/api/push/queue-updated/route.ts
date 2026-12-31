import { authenticatePushRequest, isClinicOwner, isPushAuthFailure } from '@/lib/server/push-auth';
import { sendPatientQueueProgressNotifications } from '@/lib/server/patient-push';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clinicDatePattern = /^\d{4}-\d{2}-\d{2}$/;

export async function POST(request: Request) {
  const auth = await authenticatePushRequest(request);
  if (isPushAuthFailure(auth)) return auth.response;

  let body: {
    ticketId?: unknown;
    doctorId?: unknown;
    slotId?: unknown;
    bookingDate?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }

  let doctorId: string;
  let slotId: string;
  let bookingDate: string;

  if (body.ticketId !== undefined) {
    if (typeof body.ticketId !== 'string' || !uuidPattern.test(body.ticketId)) {
      return Response.json({ error: 'A valid ticket ID is required.' }, { status: 400 });
    }

    const { data: ticket, error } = await auth.admin
      .from('tickets')
      .select('doctor_id, slot_id, booking_date, status')
      .eq('id', body.ticketId)
      .maybeSingle();

    if (error) {
      console.error('Reactivated-ticket queue lookup failed:', error);
      return Response.json({ error: 'Unable to load the reactivated token queue.' }, { status: 500 });
    }
    if (!ticket || ticket.status !== 'waiting') {
      return Response.json({ error: 'This token is not waiting in the queue.' }, { status: 409 });
    }
    if (!ticket.doctor_id || !ticket.slot_id || !ticket.booking_date) {
      return Response.json({ error: 'This token is missing its queue assignment.' }, { status: 409 });
    }

    doctorId = ticket.doctor_id;
    slotId = ticket.slot_id;
    bookingDate = ticket.booking_date;
  } else {
    if (
      typeof body.doctorId !== 'string'
      || !uuidPattern.test(body.doctorId)
      || typeof body.slotId !== 'string'
      || !uuidPattern.test(body.slotId)
      || typeof body.bookingDate !== 'string'
      || !clinicDatePattern.test(body.bookingDate)
    ) {
      return Response.json({ error: 'A valid doctor, shift, and booking date are required.' }, { status: 400 });
    }

    doctorId = body.doctorId;
    slotId = body.slotId;
    bookingDate = body.bookingDate;
  }

  try {
    if (!await isClinicOwner(auth.admin, auth.user.id, doctorId)) {
      return Response.json({ error: 'Only the clinic owner can update queue alerts.' }, { status: 403 });
    }
  } catch (error) {
    console.error('Queue alert ownership verification failed:', error);
    return Response.json({ error: 'Unable to verify clinic access.' }, { status: 500 });
  }

  const { data: slot, error: slotError } = await auth.admin
    .from('doctor_slots')
    .select('id')
    .eq('id', slotId)
    .eq('doctor_id', doctorId)
    .maybeSingle();

  if (slotError) {
    console.error('Queue alert shift lookup failed:', slotError);
    return Response.json({ error: 'Unable to verify this shift.' }, { status: 500 });
  }
  if (!slot) return Response.json({ error: 'This shift is not available for the selected doctor.' }, { status: 404 });

  try {
    const result = await sendPatientQueueProgressNotifications(auth.admin, {
      doctorId,
      slotId,
      bookingDate,
    });
    return Response.json(result);
  } catch (error) {
    console.error('[push] Queue progress notifications failed:', error);
    return Response.json({ error: 'Unable to process queue alerts.' }, { status: 500 });
  }
}
