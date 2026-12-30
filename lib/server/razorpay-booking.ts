import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DUPLICATE_ACTIVE_SHIFT_BOOKING_MESSAGE,
  getSelfServiceDailyLimitMessage,
  MAX_SELF_SERVICE_BOOKINGS_PER_DAY,
  MIN_SELF_SERVICE_BOOKINGS_PER_DAY,
} from '@/lib/opd-booking-limits';
import {
  getRazorpayConfiguration,
  razorpayRequest,
  verifyRazorpayPaymentSignature,
  type RazorpayPayment,
} from '@/lib/server/razorpay';
import {
  getPatientWhatsAppPhone,
  sendTokenBookedWhatsAppTemplate,
} from '@/lib/server/whatsapp-token-booked';
import { isOnlineBookingPaused } from '@/lib/server/online-booking-pause';
import { sendPatientTicketPushNotification } from '@/lib/server/patient-push';

export class BookingPaymentError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

interface BookingPaymentCompletion {
  orderId: string;
  paymentId: string;
  userId?: string;
  signature?: string;
}

export async function completeRazorpayBookingPayment(
  admin: SupabaseClient,
  completion: BookingPaymentCompletion
) {
  const config = getRazorpayConfiguration();
  if (!config) {
    throw new BookingPaymentError('Razorpay is not configured for this server.', 503);
  }

  let paymentQuery = admin
    .from('clinic_booking_payments')
    .select('*')
    .eq('razorpay_order_id', completion.orderId);
  if (completion.userId) paymentQuery = paymentQuery.eq('patient_user_id', completion.userId);

  const { data: bookingPayment, error: paymentRowError } = await paymentQuery.maybeSingle();
  if (paymentRowError) {
    console.error('Booking payment lookup failed:', paymentRowError);
    throw new BookingPaymentError('Unable to verify this booking payment.', 500);
  }
  if (!bookingPayment) {
    throw new BookingPaymentError('The booking payment could not be found.', 404);
  }
  if (
    completion.signature
    && !verifyRazorpayPaymentSignature(
      bookingPayment.razorpay_order_id,
      completion.paymentId,
      completion.signature,
      config.keySecret
    )
  ) {
    throw new BookingPaymentError('Razorpay payment verification failed.', 400);
  }
  if (bookingPayment.status !== 'created' && bookingPayment.status !== 'paid') {
    throw new BookingPaymentError('This booking payment is not payable.', 409);
  }
  if (bookingPayment.razorpay_payment_id && bookingPayment.razorpay_payment_id !== completion.paymentId) {
    throw new BookingPaymentError('A different payment is already linked to this booking.', 409);
  }

  const { data: existingTicket, error: existingTicketError } = await admin
    .from('tickets')
    .select('id')
    .eq('booking_payment_id', bookingPayment.id)
    .maybeSingle();
  if (existingTicketError) {
    console.error('Existing paid booking ticket lookup failed:', existingTicketError);
    throw new BookingPaymentError('Unable to verify this booking payment.', 500);
  }
  let onlineBookingsPaused = false;
  if (!existingTicket) {
    const { data: slot, error: slotError } = await admin
      .from('doctor_slots')
      .select('slot_name')
      .eq('id', bookingPayment.slot_id)
      .eq('doctor_id', bookingPayment.doctor_id)
      .maybeSingle();
    if (slotError) {
      console.error('Paid booking shift lookup failed:', slotError);
      throw new BookingPaymentError('Unable to verify the booking shift.', 503);
    }
    if (!slot) {
      throw new BookingPaymentError('The selected booking shift is no longer available.', 409);
    }
    try {
      onlineBookingsPaused = await isOnlineBookingPaused(admin, {
        clinicId: bookingPayment.clinic_id,
        doctorId: bookingPayment.doctor_id,
        visitDate: bookingPayment.booking_date,
        shift: slot.slot_name,
      });
    } catch (error) {
      console.error('Paid booking pause guard failed:', error);
      throw new BookingPaymentError('Unable to verify whether online bookings are paused. Please retry later.', 503);
    }
  }

  const { data: dailyBookingStatus, error: dailyBookingStatusError } = await admin.rpc(
    'count_patient_daily_self_service_bookings',
    {
      p_patient_user_id: bookingPayment.patient_user_id,
      p_phone_number: bookingPayment.phone_number,
      p_booking_date: bookingPayment.booking_date,
      p_booking_payment_id: bookingPayment.id,
    }
  );
  if (dailyBookingStatusError) {
    console.error('Daily token limit check failed before payment capture:', dailyBookingStatusError);
    throw new BookingPaymentError('Unable to verify today’s token limit. Please retry later.', 503);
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
    console.error('Daily token limit check returned an invalid status:', dailyBookingStatus);
    throw new BookingPaymentError('Unable to verify today’s token limit. Please retry later.', 500);
  }
  const maxBookingsPerDay = dailyBookingStatus.max_bookings_per_day;
  const dailyBookingLimitMessage = getSelfServiceDailyLimitMessage(maxBookingsPerDay);
  if (dailyBookingStatus.booking_count >= maxBookingsPerDay) {
    throw new BookingPaymentError(dailyBookingLimitMessage, 409);
  }

  let razorpayPayment: RazorpayPayment;
  try {
    razorpayPayment = await razorpayRequest<RazorpayPayment>(
      config,
      `/payments/${encodeURIComponent(completion.paymentId)}`
    );
  } catch (error) {
    console.error('Razorpay payment status check failed:', error);
    throw new BookingPaymentError('Unable to confirm the payment with Razorpay.', 502);
  }

  if (onlineBookingsPaused && razorpayPayment.status !== 'captured') {
    throw new BookingPaymentError(
      'Online bookings are paused for this shift. No new payment capture was started; contact the clinic if your bank shows a pending authorization.',
      409
    );
  }

  if (razorpayPayment.status === 'authorized') {
    try {
      razorpayPayment = await razorpayRequest<RazorpayPayment>(
        config,
        `/payments/${encodeURIComponent(completion.paymentId)}/capture`,
        {
          method: 'POST',
          body: JSON.stringify({
            amount: Math.round(Number(bookingPayment.booking_fee) * 100),
            currency: bookingPayment.currency,
          }),
        }
      );
    } catch (error) {
      console.error('Razorpay payment capture failed:', error);
      throw new BookingPaymentError('Unable to confirm the payment with Razorpay.', 502);
    }
  }

  const expectedAmount = Math.round(Number(bookingPayment.booking_fee) * 100);
  if (
    razorpayPayment.id !== completion.paymentId
    || razorpayPayment.order_id !== bookingPayment.razorpay_order_id
    || razorpayPayment.amount !== expectedAmount
    || razorpayPayment.currency !== bookingPayment.currency
    || razorpayPayment.status !== 'captured'
  ) {
    throw new BookingPaymentError('Razorpay has not captured the expected booking amount.', 409);
  }

  const { error: updateError } = await admin
    .from('clinic_booking_payments')
    .update({
      status: 'paid',
      razorpay_payment_id: completion.paymentId,
      paid_at: bookingPayment.paid_at || new Date().toISOString(),
    })
    .eq('id', bookingPayment.id)
    .in('status', ['created', 'paid']);

  if (updateError) {
    console.error('Booking payment status update failed:', updateError);
    throw new BookingPaymentError('Payment was confirmed, but the booking could not be finalized.', 500);
  }

  const ticketValues = {
    booking_payment_id: bookingPayment.id,
    booking_fee_paid: bookingPayment.booking_fee,
    clinic_id: bookingPayment.clinic_id,
    doctor_id: bookingPayment.doctor_id,
    department_id: bookingPayment.department_id,
    slot_id: bookingPayment.slot_id,
    booking_date: bookingPayment.booking_date,
    booking_source: bookingPayment.booking_source,
    patient_user_id: bookingPayment.patient_user_id,
    token_number: 0,
    token_code: '',
    patient_name: bookingPayment.patient_name,
    phone_number: bookingPayment.phone_number,
    patient_age: bookingPayment.patient_age,
    patient_gender: bookingPayment.patient_gender,
    priority: 'normal',
    status: 'waiting',
    notes: '[Online Self-Booked Token]',
  };
  const { data: insertedTicket, error: ticketError } = await admin
    .from('tickets')
    .upsert(ticketValues, { onConflict: 'booking_payment_id', ignoreDuplicates: true })
    .select('id, token_number, token_code, slot_id, booking_date, patient_name, phone_number, status, created_at, doctor_id, booking_fee_paid')
    .maybeSingle();

  if (ticketError) {
    console.error('Paid booking ticket creation failed:', ticketError);
    if (
      ticketError.code === '23514'
      && ticketError.message.toLowerCase().includes('daily online booking limit')
    ) {
      throw new BookingPaymentError(
        `Payment was confirmed, but the self-service booking limit prevented token creation. ${ticketError.message} Contact the clinic for payment assistance.`,
        409
      );
    }
    if (
      ticketError.code === '23505'
      && ticketError.message.includes('active token for this doctor')
    ) {
      throw new BookingPaymentError(
        `Payment was confirmed, but ${DUPLICATE_ACTIVE_SHIFT_BOOKING_MESSAGE} Contact the clinic for payment assistance.`,
        409
      );
    }
    throw new BookingPaymentError('Payment was confirmed, but the token could not be created.', 500);
  }

  const { data: ticket, error: ticketLookupError } = insertedTicket
    ? { data: insertedTicket, error: null }
    : await admin
      .from('tickets')
      .select('id, token_number, token_code, slot_id, booking_date, patient_name, phone_number, status, created_at, doctor_id, booking_fee_paid')
      .eq('booking_payment_id', bookingPayment.id)
      .single();

  if (ticketLookupError || !ticket) {
    console.error('Paid booking ticket lookup failed:', ticketLookupError);
    throw new BookingPaymentError('Payment was confirmed, but the token could not be loaded.', 500);
  }

  if (insertedTicket) {
    try {
      await sendPatientTicketPushNotification(admin, ticket.id, 'booked');
    } catch (error) {
      console.error('[push] Paid token was booked, but its push notification failed:', error);
    }

    try {
      const { data: accountData, error: accountError } = await admin.auth.admin.getUserById(
        bookingPayment.patient_user_id
      );
      if (accountError || !accountData.user) {
        console.error(
          'Paid token booker WhatsApp recipient lookup failed:',
          accountError ?? 'The booking account was not returned.'
        );
      } else {
        const notificationPhone = getPatientWhatsAppPhone(accountData.user);
        if (!notificationPhone) {
          throw new Error('The booking account does not have a valid mobile number for WhatsApp.');
        }
        await sendTokenBookedWhatsAppTemplate(
          notificationPhone,
          ticket.id,
          ticket.patient_name,
          ticket.token_code
        );
      }
    } catch (error) {
      console.error('Paid token was booked, but its WhatsApp notification failed:', error);
    }
  }

  return ticket;
}
