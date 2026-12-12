import {
  authenticatePushRequest,
  isClinicOwner,
  isPushAuthFailure,
} from '@/lib/server/push-auth';
import { MAX_GEOFENCE_ACCURACY_METERS } from '@/lib/clinic-geofence';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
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

  const { doctor_id, latitude, longitude, accuracy } = body as {
    doctor_id?: unknown;
    latitude?: unknown;
    longitude?: unknown;
    accuracy?: unknown;
  };
  if (
    typeof doctor_id !== 'string'
    || !uuidPattern.test(doctor_id)
    || typeof latitude !== 'number'
    || !Number.isFinite(latitude)
    || latitude < -90
    || latitude > 90
    || typeof longitude !== 'number'
    || !Number.isFinite(longitude)
    || longitude < -180
    || longitude > 180
    || typeof accuracy !== 'number'
    || !Number.isFinite(accuracy)
    || accuracy <= 0
    || accuracy > MAX_GEOFENCE_ACCURACY_METERS
  ) {
    return Response.json({
      error: 'A valid clinic location with GPS accuracy of 100 metres or better is required.',
    }, { status: 400 });
  }

  try {
    if (!await isClinicOwner(auth.admin, auth.user.id, doctor_id)) {
      return Response.json({ error: 'Only the clinic owner can set the clinic location.' }, { status: 403 });
    }

    const { data: doctor, error: doctorError } = await auth.admin
      .from('doctors')
      .select('clinic_id')
      .eq('id', doctor_id)
      .maybeSingle();

    if (doctorError) {
      console.error('Clinic location doctor lookup failed:', doctorError);
      return Response.json({ error: 'Unable to verify this clinic.' }, { status: 500 });
    }
    if (!doctor?.clinic_id) {
      return Response.json({ error: 'This doctor is not associated with a clinic.' }, { status: 404 });
    }

    const { error: updateError } = await auth.admin
      .from('clinics')
      .update({ location_latitude: latitude, location_longitude: longitude })
      .eq('id', doctor.clinic_id);

    if (updateError) {
      console.error('Clinic location update failed:', updateError);
      return Response.json({ error: 'Unable to save the clinic location.' }, { status: 500 });
    }

    return Response.json({ success: true });
  } catch (error) {
    console.error('Clinic ownership verification failed:', error);
    return Response.json({ error: 'Unable to verify clinic access.' }, { status: 500 });
  }
}
