import { getClinicDateString } from '@/lib/clinic-day';
import {
  getSelfServiceDailyLimitMessage,
  MAX_SELF_SERVICE_BOOKINGS_PER_DAY,
  MIN_SELF_SERVICE_BOOKINGS_PER_DAY,
} from '@/lib/opd-booking-limits';
import { authenticatePatientRequest, isPatientAuthFailure } from '@/lib/server/patient-auth';

function response(body: Record<string, unknown>, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  const auth = await authenticatePatientRequest(request);
  if (isPatientAuthFailure(auth)) return auth.response;

  let requestBody: unknown;
  try {
    requestBody = await request.json();
  } catch {
    return response({ error: 'Invalid request body.' }, 400);
  }
  if (requestBody === null || typeof requestBody !== 'object' || Array.isArray(requestBody)) {
    return response({ error: 'Invalid request body.' }, 400);
  }

  const { phone_number, booking_date } = requestBody as {
    phone_number?: unknown;
    booking_date?: unknown;
  };
  const phoneNumber = typeof phone_number === 'string' ? phone_number.replace(/\D/g, '') : '';
  if (!/^[6-9]\d{9}$/.test(phoneNumber) || booking_date !== getClinicDateString()) {
    return response({ error: 'A valid mobile number and today’s booking date are required.' }, 400);
  }

  const { data: patientProfile, error: patientProfileError } = await auth.admin
    .from('patients')
    .select('account_status')
    .eq('id', auth.user.id)
    .maybeSingle();
  if (patientProfileError) {
    console.error('Daily booking limit patient lookup failed:', patientProfileError);
    return response({ error: 'Unable to verify your account status.' }, 500);
  }
  if (!patientProfile) return response({ error: 'Patient account not found.' }, 403);
  if (patientProfile.account_status !== 'active') {
    return response({ error: 'Restore your patient account before booking.' }, 409);
  }

  try {
    const { data: dailyBookingStatus, error: dailyBookingStatusError } = await auth.admin.rpc(
      'count_patient_daily_self_service_bookings',
      {
        p_patient_user_id: auth.user.id,
        p_phone_number: phoneNumber,
        p_booking_date: booking_date,
        p_booking_payment_id: null,
      }
    );

    if (dailyBookingStatusError) {
      console.error('Daily booking status lookup failed:', dailyBookingStatusError);
      return response({ error: 'Unable to verify today’s token limit.' }, 500);
    }
    if (
      dailyBookingStatus === null
      || typeof dailyBookingStatus !== 'object'
      || Array.isArray(dailyBookingStatus)
      || typeof dailyBookingStatus.booking_count !== 'number'
      || !Number.isInteger(dailyBookingStatus.booking_count)
      || typeof dailyBookingStatus.max_bookings_per_day !== 'number'
      || !Number.isInteger(dailyBookingStatus.max_bookings_per_day)
      || dailyBookingStatus.max_bookings_per_day < MIN_SELF_SERVICE_BOOKINGS_PER_DAY
      || dailyBookingStatus.max_bookings_per_day > MAX_SELF_SERVICE_BOOKINGS_PER_DAY
    ) {
      console.error('Daily booking status lookup returned an invalid response:', dailyBookingStatus);
      return response({ error: 'Unable to verify today’s token limit.' }, 500);
    }

    const maxBookingsPerDay = dailyBookingStatus.max_bookings_per_day;
    const limitReached = dailyBookingStatus.booking_count >= maxBookingsPerDay;
    return response({
      max_bookings_per_day: maxBookingsPerDay,
      remaining_bookings: Math.max(0, maxBookingsPerDay - dailyBookingStatus.booking_count),
      limit_reached: limitReached,
      ...(limitReached ? { error: getSelfServiceDailyLimitMessage(maxBookingsPerDay) } : {}),
    }, limitReached ? 409 : 200);
  } catch (error) {
    console.error('Daily booking limit lookup failed:', error);
    return response({ error: 'Unable to verify today’s token limit.' }, 500);
  }
}
