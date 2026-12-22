import { createClient } from '@supabase/supabase-js';
import { getMaxSelfServiceBookingsPerDay } from '@/lib/server/daily-booking-limit';

export async function GET() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return Response.json(
      { error: 'Booking settings are not configured on the server.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  try {
    const maxBookingsPerDay = await getMaxSelfServiceBookingsPerDay(admin);
    return Response.json(
      { max_bookings_per_day: maxBookingsPerDay },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('Public booking settings lookup failed:', error);
    return Response.json(
      { error: 'Unable to load booking settings.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
