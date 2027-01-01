import { authenticateAdminRequest, isAdminAuthFailure } from '@/lib/server/admin-auth';
import {
  sendPatientNextInLineNotification,
  sendPatientQueueProgressNotifications,
  sendPatientTicketPushNotification,
} from '@/lib/server/patient-push';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const validRequestedStatuses = ['waiting', 'in_progress', 'completed', 'skipped', 'cancelled'];
const validActions = [
  'force_token_status',
  'requeue_skipped_token',
  'release_stuck_cabin',
  'pause_opd',
  'resume_opd',
  'pause_online_bookings',
  'resume_online_bookings',
];

function validDate(value: string): boolean {
  if (!datePattern.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function errorResponse(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(request: Request) {
  const auth = await authenticateAdminRequest(request);
  if (isAdminAuthFailure(auth)) return auth.response;

  const url = new URL(request.url);
  if (url.searchParams.get('view') === 'directory') {
    try {
      const [clinics, doctors, shifts] = await Promise.all([
        auth.admin.from('clinics').select('id, name').order('name'),
        auth.admin.from('doctors').select('id, clinic_id, name, room_number, opd_status').order('name'),
        auth.admin.from('doctor_slots')
          .select('id, doctor_id, slot_name, start_time, end_time')
          .eq('is_active', true)
          .order('start_time'),
      ]);
      const failed = [
        ['Clinic', clinics.error],
        ['Doctor', doctors.error],
        ['Shift', shifts.error],
      ].find(([, error]) => error);
      if (failed) {
        console.error(`Live Ops ${failed[0]} directory lookup failed:`, failed[1]);
        return errorResponse('Unable to load the clinic and doctor directory.', 500);
      }
      return Response.json({
        clinics: clinics.data || [],
        doctors: doctors.data || [],
        shifts: shifts.data || [],
      }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
      console.error('Live Ops directory request failed:', error);
      return errorResponse('Unable to load the clinic and doctor directory.', 500);
    }
  }

  const clinicId = url.searchParams.get('clinic_id') || '';
  const doctorId = url.searchParams.get('doctor_id') || '';
  const slotId = url.searchParams.get('slot_id') || '';
  const visitDate = url.searchParams.get('visit_date') || '';
  if (!clinicId || !uuidPattern.test(doctorId) || !uuidPattern.test(slotId) || !validDate(visitDate)) {
    return errorResponse('A clinic, doctor, shift, and valid visit date are required.', 400);
  }

  try {
    const { data: doctor, error: doctorError } = await auth.admin
      .from('doctors')
      .select('id, clinic_id, name, opd_status')
      .eq('id', doctorId)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    if (doctorError) {
      console.error('Live Ops doctor lookup failed:', doctorError);
      return errorResponse('Unable to verify the selected doctor.', 500);
    }
    if (!doctor) return errorResponse('The doctor does not belong to the selected clinic.', 404);

    const { data: shift, error: shiftError } = await auth.admin
      .from('doctor_slots')
      .select('id, slot_name')
      .eq('id', slotId)
      .eq('doctor_id', doctorId)
      .eq('is_active', true)
      .maybeSingle();
    if (shiftError) {
      console.error('Live Ops shift lookup failed:', shiftError);
      return errorResponse('Unable to verify the selected shift.', 500);
    }
    if (!shift) return errorResponse('The shift does not belong to the selected doctor.', 404);

    const [tickets, pause, audit] = await Promise.all([
      auth.admin.from('tickets')
        .select('id, token_number, token_code, patient_name, phone_number, status, booking_payment_id, booking_fee_paid')
        .eq('doctor_id', doctorId)
        .eq('slot_id', slotId)
        .eq('booking_date', visitDate)
        .order('token_number', { ascending: true }),
      auth.admin.from('online_booking_pauses')
        .select('shift')
        .eq('clinic_id', clinicId)
        .eq('doctor_id', doctorId)
        .eq('visit_date', visitDate)
        .eq('shift', shift.slot_name)
        .maybeSingle(),
      auth.admin.from('admin_audit_logs')
        .select('id, admin_id, action, target_type, target_id, old_state, new_state, reason, metadata, created_at')
        .filter('metadata->>doctor_id', 'eq', doctorId)
        .filter('metadata->>visit_date', 'eq', visitDate)
        .order('created_at', { ascending: false })
        .limit(50),
    ]);
    const failed = [
      ['Live ticket queue', tickets.error],
      ['Online booking pause state', pause.error],
      ['Live Ops audit log', audit.error],
    ].find(([, error]) => error);
    if (failed) {
      console.error(`${failed[0]} lookup failed:`, failed[1]);
      return errorResponse('Unable to load the live queue, controls, or audit log.', 500);
    }

    const ticketRows = tickets.data || [];
    const paymentIds = [...new Set(ticketRows.map((ticket) => ticket.booking_payment_id).filter(
      (paymentId): paymentId is string => typeof paymentId === 'string'
    ))];
    const paymentStatuses = new Map<string, string>();
    if (paymentIds.length) {
      const { data: payments, error: paymentError } = await auth.admin
        .from('clinic_booking_payments')
        .select('id, status')
        .in('id', paymentIds);
      if (paymentError) {
        console.error('Live Ops booking payment status lookup failed:', paymentError);
        return errorResponse('Unable to load read-only booking payment statuses.', 500);
      }
      (payments || []).forEach((payment) => paymentStatuses.set(payment.id, payment.status));
    }

    const auditRows = audit.data || [];
    const adminIds = [...new Set(auditRows.map((entry) => entry.admin_id).filter(
      (adminId): adminId is string => typeof adminId === 'string'
    ))];
    const auditTicketIds = [...new Set(auditRows
      .filter((entry) => entry.target_type === 'token')
      .map((entry) => entry.target_id)
      .filter((targetId): targetId is string => typeof targetId === 'string' && uuidPattern.test(targetId)))];
    const [admins, auditTickets] = await Promise.all([
      Promise.all(adminIds.map(async (adminId) => {
        const { data, error } = await auth.admin.auth.admin.getUserById(adminId);
        if (error) throw error;
        return [adminId, data.user?.email || adminId] as const;
      })),
      auditTicketIds.length
        ? auth.admin.from('tickets').select('id, token_code, token_number').in('id', auditTicketIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (auditTickets.error) {
      console.error('Live Ops audit token label lookup failed:', auditTickets.error);
      return errorResponse('Unable to load audit log token labels.', 500);
    }
    const adminLabels = new Map(admins);
    const ticketLabels = new Map([
      ...ticketRows.map((ticket) => [ticket.id, ticket.token_code || String(ticket.token_number)] as const),
      ...(auditTickets.data || []).map((ticket) => [ticket.id, ticket.token_code || String(ticket.token_number)] as const),
    ]);

    const summary = {
      waiting: ticketRows.filter((ticket) => ticket.status === 'waiting').length,
      inCabin: ticketRows.filter((ticket) => ticket.status === 'in-consultation').length,
      completed: ticketRows.filter((ticket) => ticket.status === 'completed').length,
      skipped: ticketRows.filter((ticket) => ticket.status === 'skipped').length,
    };
    return Response.json({
      doctor,
      summary,
      tickets: ticketRows.map((ticket) => ({
        ...ticket,
        booking_payment_status: ticket.booking_payment_id ? paymentStatuses.get(ticket.booking_payment_id) || 'Unknown' : null,
      })),
      onlineBookingsPaused: Boolean(pause.data),
      audit: auditRows.map((entry) => ({
        ...entry,
        admin: adminLabels.get(entry.admin_id) || 'Unknown admin',
        target_id: entry.target_id || '',
        target_label: entry.target_type === 'token'
          ? `Token ${ticketLabels.get(entry.target_id) || entry.target_id} · ${entry.metadata?.shift || 'shift'}`
          : entry.target_type === 'doctor'
            ? `${doctor.name} · OPD · ${entry.metadata?.shift || shift.slot_name} shift`
            : `${entry.metadata?.shift || shift.slot_name} shift`,
        old_state: entry.old_state || {},
        new_state: entry.new_state || {},
        reason: entry.reason || '',
      })),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Live Ops queue request failed:', error);
    return errorResponse('An unexpected error occurred while loading Live Ops data.', 500);
  }
}

export async function POST(request: Request) {
  const auth = await authenticateAdminRequest(request);
  if (isAdminAuthFailure(auth)) return auth.response;

  let body: Record<string, unknown>;
  try {
    const payload: unknown = await request.json();
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      return errorResponse('Invalid request body.', 400);
    }
    body = payload as Record<string, unknown>;
  } catch {
    return errorResponse('Invalid request body.', 400);
  }

  const {
    action, target_id: targetId, clinic_id: clinicId, doctor_id: doctorId,
    slot_id: slotId, shift, visit_date: visitDate, requested_status: requestedStatus, reason,
  } = body;
  if (
    typeof action !== 'string' || !validActions.includes(action)
    || typeof clinicId !== 'string' || !clinicId
    || typeof doctorId !== 'string' || !uuidPattern.test(doctorId)
    || typeof slotId !== 'string' || !uuidPattern.test(slotId)
    || typeof shift !== 'string' || !shift
    || typeof visitDate !== 'string' || !validDate(visitDate)
    || typeof targetId !== 'string' || !targetId
    || typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 500
    || (action === 'force_token_status' && (typeof requestedStatus !== 'string' || !validRequestedStatuses.includes(requestedStatus)))
  ) {
    return errorResponse('A valid action, scope, target, and reason (3–500 characters) are required.', 400);
  }
  if (action === 'force_token_status' && !uuidPattern.test(targetId)) {
    return errorResponse('A valid ticket ID is required.', 400);
  }
  if (
    ['requeue_skipped_token', 'release_stuck_cabin'].includes(action)
    && !uuidPattern.test(targetId)
  ) {
    return errorResponse('A valid ticket ID is required.', 400);
  }
  if (['pause_opd', 'resume_opd'].includes(action) && targetId !== doctorId) {
    return errorResponse('The OPD target does not match the selected doctor.', 400);
  }
  if (
    ['pause_online_bookings', 'resume_online_bookings'].includes(action)
    && targetId !== `${clinicId}:${doctorId}:${visitDate}:${shift}`
  ) {
    return errorResponse('The online-booking target does not match the selected shift.', 400);
  }

  try {
    const { data: result, error } = await auth.admin.rpc('admin_apply_live_ops_override', {
      p_admin_id: auth.user.id,
      p_action: action,
      p_target_id: targetId,
      p_clinic_id: clinicId,
      p_doctor_id: doctorId,
      p_slot_id: slotId,
      p_visit_date: visitDate,
      p_shift: shift,
      p_requested_status: typeof requestedStatus === 'string' ? requestedStatus : null,
      p_reason: reason.trim(),
    });
    if (error) {
      console.error('Live Ops override failed:', error);
      const conflict = error.message.includes('LIVE_OPS_CONFLICT');
      return errorResponse(
        conflict ? 'The selected item changed or no longer matches this operation. Refresh and try again.' : 'Unable to apply the Live Ops override.',
        conflict ? 409 : 500
      );
    }

    const responseData = result as { ticket_id?: string; new_status?: string; slot_id?: string; booking_date?: string } | null;
    const ticketId = responseData?.ticket_id;
    const newStatus = responseData?.new_status;
    const resultSlotId = responseData?.slot_id;
    const resultBookingDate = responseData?.booking_date;
    if (ticketId && newStatus) {
      const notify = async (label: string, send: () => Promise<unknown>) => {
        try {
          await send();
        } catch (notificationError) {
          console.error(`Live Ops ${label} notification failed after audited override:`, notificationError);
        }
      };
      if (newStatus === 'in-consultation') {
        await notify('called-token', () => sendPatientTicketPushNotification(auth.admin, ticketId, 'called'));
        await notify('next-in-line', () => sendPatientNextInLineNotification(auth.admin, ticketId));
      } else if (newStatus === 'completed' || newStatus === 'skipped') {
        await notify('token-status', () => sendPatientTicketPushNotification(auth.admin, ticketId, newStatus));
        await notify('next-in-line', () => sendPatientNextInLineNotification(auth.admin, ticketId));
      } else if (newStatus === 'waiting' && resultSlotId && resultBookingDate) {
        await notify('queue-progress', () => sendPatientQueueProgressNotifications(auth.admin, {
          doctorId,
          slotId: resultSlotId,
          bookingDate: resultBookingDate,
        }));
      } else if (newStatus === 'cancelled') {
        await notify('cancelled-token', () => sendPatientTicketPushNotification(auth.admin, ticketId, 'cancelled'));
      }
    }

    return Response.json({ success: true, result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Live Ops override request failed:', error);
    return errorResponse('An unexpected error occurred while applying the override.', 500);
  }
}
