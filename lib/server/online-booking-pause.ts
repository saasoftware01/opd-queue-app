import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';

interface OnlineBookingPauseScope {
  clinicId: string;
  doctorId: string;
  visitDate: string;
  shift: string;
}

export async function isOnlineBookingPaused(
  admin: SupabaseClient,
  scope: OnlineBookingPauseScope
): Promise<boolean> {
  if (scope.shift !== 'Morning' && scope.shift !== 'Evening') return false;

  const { data, error } = await admin
    .from('online_booking_pauses')
    .select('shift')
    .eq('clinic_id', scope.clinicId)
    .eq('doctor_id', scope.doctorId)
    .eq('visit_date', scope.visitDate)
    .eq('shift', scope.shift)
    .maybeSingle();

  if (error) {
    console.error('Online booking pause lookup failed:', error);
    throw new Error('Unable to verify whether online bookings are paused.');
  }

  return Boolean(data);
}
