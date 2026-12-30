import { getClinicDateString } from '@/lib/clinic-day';
import { getValidAppSession } from '@/lib/server/auth-session';
import {
  authenticatePushRequest,
  isClinicOwner,
  isPushAuthFailure,
} from '@/lib/server/push-auth';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isOnlineBookingShift(value: unknown): value is 'Morning' | 'Evening' {
  return value === 'Morning' || value === 'Evening';
}

export async function POST(request: Request) {
  if (!getValidAppSession(request, 'reception')) {
    return Response.json({ error: 'A valid reception session is required.' }, { status: 401 });
  }

  const auth = await authenticatePushRequest(request);
  if (isPushAuthFailure(auth)) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }

  const { doctor_id, visit_date, shift, paused } = body as {
    doctor_id?: unknown;
    visit_date?: unknown;
    shift?: unknown;
    paused?: unknown;
  };
  if (
    typeof doctor_id !== 'string'
    || !uuidPattern.test(doctor_id)
    || visit_date !== getClinicDateString()
    || !isOnlineBookingShift(shift)
    || typeof paused !== 'boolean'
  ) {
    return Response.json({ error: 'A valid doctor, active visit date, shift, and pause state are required.' }, { status: 400 });
  }

  try {
    if (!await isClinicOwner(auth.admin, auth.user.id, doctor_id)) {
      return Response.json({ error: 'Only the clinic owner can pause online bookings.' }, { status: 403 });
    }

    const { data: doctor, error: doctorError } = await auth.admin
      .from('doctors')
      .select('clinic_id')
      .eq('id', doctor_id)
      .maybeSingle();

    if (doctorError) {
      console.error('Online booking pause doctor lookup failed:', doctorError);
      return Response.json({ error: 'Unable to verify this doctor.' }, { status: 500 });
    }
    if (!doctor?.clinic_id) {
      return Response.json({ error: 'This doctor is not associated with a clinic.' }, { status: 404 });
    }

    if (paused) {
      const { error } = await auth.admin
        .from('online_booking_pauses')
        .upsert({
          clinic_id: doctor.clinic_id,
          doctor_id,
          visit_date,
          shift,
          paused_at: new Date().toISOString(),
        }, { onConflict: 'clinic_id,doctor_id,visit_date,shift' });

      if (error) {
        console.error('Online booking pause update failed:', error);
        return Response.json({ error: 'Unable to pause online bookings.' }, { status: 500 });
      }
    } else {
      const { error } = await auth.admin
        .from('online_booking_pauses')
        .delete()
        .eq('clinic_id', doctor.clinic_id)
        .eq('doctor_id', doctor_id)
        .eq('visit_date', visit_date)
        .eq('shift', shift);

      if (error) {
        console.error('Online booking resume failed:', error);
        return Response.json({ error: 'Unable to resume online bookings.' }, { status: 500 });
      }
    }

    return Response.json({ success: true, paused });
  } catch (error) {
    console.error('Online booking pause ownership verification failed:', error);
    return Response.json({ error: 'Unable to verify clinic access.' }, { status: 500 });
  }
}
