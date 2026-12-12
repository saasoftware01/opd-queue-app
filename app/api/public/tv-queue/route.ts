import { createClient } from '@supabase/supabase-js';
import { getClinicDateString } from '@/lib/clinic-day';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function response(body: Record<string, unknown>, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const doctorId = url.searchParams.get('doctor_id') || '';
  const slotId = url.searchParams.get('slot_id') || '';

  if (!uuidPattern.test(doctorId) || !uuidPattern.test(slotId)) {
    return response({ error: 'Select a valid doctor and shift.' }, 400);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return response({ error: 'TV queue display is not configured on the server.' }, 503);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const [{ data: doctor, error: doctorError }, { data: slot, error: slotError }] = await Promise.all([
    admin
      .from('doctors')
      .select('id, name, room_number, clinic_name')
      .eq('id', doctorId)
      .maybeSingle(),
    admin
      .from('doctor_slots')
      .select('id, doctor_id, slot_name')
      .eq('id', slotId)
      .eq('doctor_id', doctorId)
      .eq('is_active', true)
      .maybeSingle(),
  ]);

  if (doctorError || slotError) {
    console.error('TV queue display setup lookup failed:', doctorError || slotError);
    return response({ error: 'Unable to load this TV queue.' }, 500);
  }
  if (!doctor || !slot) {
    return response({ error: 'This doctor shift is unavailable.' }, 404);
  }

  const { data: tickets, error: ticketsError } = await admin
    .from('tickets')
    .select('token_number, token_code, status, priority')
    .eq('doctor_id', doctorId)
    .eq('slot_id', slotId)
    .eq('booking_date', getClinicDateString())
    .in('status', ['waiting', 'in-consultation']);

  if (ticketsError) {
    console.error('TV queue display lookup failed:', ticketsError);
    return response({ error: 'Unable to load the live queue.' }, 500);
  }

  const currentTicket = (tickets || []).find((ticket) => ticket.status === 'in-consultation');
  const waitingTickets = (tickets || [])
    .filter((ticket) => ticket.status === 'waiting')
    .sort((a, b) => {
      if (a.priority === 'emergency' && b.priority !== 'emergency') return -1;
      if (a.priority !== 'emergency' && b.priority === 'emergency') return 1;
      return a.token_number - b.token_number;
    });

  return response({
    clinicName: doctor.clinic_name || 'OPD Queue',
    doctorName: doctor.name,
    roomNumber: doctor.room_number,
    clinicDate: getClinicDateString(),
    shiftName: slot.slot_name,
    currentToken: currentTicket?.token_code || null,
    waitingCount: waitingTickets.length,
    waitingTokens: waitingTickets.slice(0, 5).map((ticket) => ticket.token_code),
  });
}
