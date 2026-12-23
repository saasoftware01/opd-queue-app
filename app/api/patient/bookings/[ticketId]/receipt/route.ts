import { authenticatePatientRequest, isPatientAuthFailure } from '@/lib/server/patient-auth';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function response(body: Record<string, unknown>, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ ticketId: string }> }
) {
  const auth = await authenticatePatientRequest(request);
  if (isPatientAuthFailure(auth)) return auth.response;

  const { ticketId } = await params;
  if (!uuidPattern.test(ticketId)) {
    return response({ error: 'A valid ticket ID is required.' }, 400);
  }

  const { data: ticket, error: ticketError } = await auth.admin
    .from('tickets')
    .select('booking_payment_id, booking_fee_paid, invoice_no')
    .eq('id', ticketId)
    .eq('patient_user_id', auth.user.id)
    .maybeSingle();

  if (ticketError) {
    console.error('Patient receipt ticket lookup failed:', ticketError);
    return response({ error: 'Unable to load the booking receipt.' }, 500);
  }
  if (!ticket) return response({ error: 'This token is not available for your account.' }, 404);
  const ticketAmount = Number(ticket.booking_fee_paid ?? 0);
  const hasOriginalPaymentEvidence = Boolean(ticket.invoice_no)
    || (Number.isFinite(ticketAmount) && ticketAmount > 0);
  if (!ticket.booking_payment_id) {
    if (!hasOriginalPaymentEvidence) {
      return response({ receipt: { kind: 'free' } });
    }
    return response({ error: 'Original payment details are unavailable for this token.' }, 409);
  }

  const { data: payment, error: paymentError } = await auth.admin
    .from('clinic_booking_payments')
    .select('patient_user_id, status, razorpay_payment_id, booking_fee, paid_at')
    .eq('id', ticket.booking_payment_id)
    .eq('patient_user_id', auth.user.id)
    .maybeSingle();

  if (paymentError) {
    console.error('Patient receipt payment lookup failed:', paymentError);
    return response({ error: 'Unable to load the booking receipt.' }, 500);
  }

  const paymentAmount = Number(payment?.booking_fee);
  if (
    !payment
    || payment.status !== 'paid'
    || typeof payment.razorpay_payment_id !== 'string'
    || !payment.razorpay_payment_id
    || typeof payment.paid_at !== 'string'
    || !Number.isFinite(ticketAmount)
    || !Number.isFinite(paymentAmount)
    || paymentAmount <= 0
    || (ticketAmount > 0 && paymentAmount !== ticketAmount)
  ) {
    return response({ error: 'Verified payment details are not available for this token.' }, 409);
  }
  if (typeof ticket.invoice_no !== 'string' || !ticket.invoice_no) {
    return response({ error: 'The invoice number is not available for this token yet.' }, 409);
  }

  return response({
    receipt: {
      kind: 'paid',
      invoice_no: ticket.invoice_no,
      razorpay_payment_id: payment.razorpay_payment_id,
      amount_paid: paymentAmount,
      paid_at: payment.paid_at,
    },
  });
}
