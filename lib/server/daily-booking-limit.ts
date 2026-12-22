import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_SELF_SERVICE_BOOKINGS_PER_DAY,
  MAX_SELF_SERVICE_BOOKINGS_PER_DAY,
  MIN_SELF_SERVICE_BOOKINGS_PER_DAY,
} from '@/lib/opd-booking-limits';

export async function getMaxSelfServiceBookingsPerDay(admin: SupabaseClient): Promise<number> {
  const { data, error } = await admin
    .from('platform_settings')
    .select('max_bookings_per_day')
    .order('id')
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error('Daily booking limit setting lookup failed:', error);
    throw new Error('Unable to load the daily self-service booking limit.');
  }
  if (!data || data.max_bookings_per_day === null || data.max_bookings_per_day === undefined) {
    return DEFAULT_SELF_SERVICE_BOOKINGS_PER_DAY;
  }
  if (
    typeof data.max_bookings_per_day !== 'number'
    || !Number.isInteger(data.max_bookings_per_day)
    || data.max_bookings_per_day < MIN_SELF_SERVICE_BOOKINGS_PER_DAY
    || data.max_bookings_per_day > MAX_SELF_SERVICE_BOOKINGS_PER_DAY
  ) {
    console.error('Daily booking limit setting is invalid:', data.max_bookings_per_day);
    throw new Error('The configured daily self-service booking limit is invalid.');
  }

  return data.max_bookings_per_day;
}
