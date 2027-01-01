import 'server-only';

import { sendNotification, setVapidDetails } from 'web-push';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getEstimatedWaitTime,
  getWaitingPatientsAhead,
  type WaitTimeToken,
} from '@/lib/waitTime';
import { createTicketTrackingCredential } from '@/lib/server/ticket-tracking-link';
import { isPatientLocale, translatePatientMessage, type PatientLocale } from '@/lib/i18n/patient-messages';

export type PatientPushEvent =
  | 'booked'
  | 'called'
  | 'completed'
  | 'cancelled'
  | 'skipped'
  | 'next-in-line'
  | 'six-away'
  | 'three-away';

type PushPurpose = 'transactional' | 'reminder' | 'urgent';
type PushUrgency = 'very-low' | 'low' | 'normal' | 'high';

interface NotificationAction {
  action: string;
  title: string;
}

interface PushPresentation {
  urgency: PushUrgency;
  tag: string;
  renotify: boolean;
  requireInteraction: boolean;
  silent: boolean;
  vibrate: number[];
  actions?: NotificationAction[];
}

interface PushPayload {
  title: string;
  body: string;
  lang: PatientLocale;
  purpose: PushPurpose;
  bookingId: string;
  tokenNumber: string;
  options: PushPresentation;
  data: { url: string };
}

interface QueueTicket extends WaitTimeToken {
  id: string;
  patient_user_id: string | null;
  doctor_id: string | null;
  slot_id: string | null;
  booking_date: string;
  notified_6_away: boolean;
  notified_3_away: boolean;
  notified_next: boolean;
}

interface QueueScope {
  doctorId: string;
  slotId: string;
  bookingDate: string;
}

interface PushSubscriptionRow {
  endpoint: string;
  subscription: Parameters<typeof sendNotification>[0];
  locale: PatientLocale;
}

const PURPOSE_PRESENTATION: Record<PushPurpose, Omit<PushPresentation, 'tag' | 'actions'>> = {
  transactional: {
    urgency: 'normal',
    renotify: true,
    requireInteraction: false,
    silent: false,
    vibrate: [],
  },
  reminder: {
    urgency: 'normal',
    renotify: true,
    requireInteraction: false,
    silent: false,
    vibrate: [],
  },
  urgent: {
    urgency: 'high',
    renotify: true,
    requireInteraction: false,
    silent: false,
    vibrate: [250, 100, 250],
  },
};

const DEDUPE_COLUMNS: Partial<Record<PatientPushEvent, string>> = {
  booked: 'notified_booked',
  completed: 'notified_completed',
  cancelled: 'notified_cancelled',
  skipped: 'notified_skipped',
  'next-in-line': 'notified_next',
  'six-away': 'notified_6_away',
  'three-away': 'notified_3_away',
};

function getVapidConfiguration() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;

  if (!publicKey || !privateKey || !subject) {
    throw new Error('Set NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT.');
  }
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(publicKey) || !/^[A-Za-z0-9_-]+={0,2}$/.test(privateKey)) {
    throw new Error('VAPID public and private keys must use URL-safe Base64 encoding.');
  }

  const publicBytes = Buffer.from(publicKey, 'base64url');
  const privateBytes = Buffer.from(privateKey, 'base64url');
  if (publicBytes.length !== 65 || publicBytes[0] !== 4) {
    throw new Error('NEXT_PUBLIC_VAPID_PUBLIC_KEY must be a URL-safe Base64 P-256 public key.');
  }
  if (privateBytes.length !== 32) {
    throw new Error('VAPID_PRIVATE_KEY must be the URL-safe Base64 private key from the same key pair.');
  }

  let validSubject = false;
  try {
    if (subject.startsWith('mailto:')) {
      validSubject = subject.length > 'mailto:'.length;
    } else {
      const subjectUrl = new URL(subject);
      validSubject = subjectUrl.protocol === 'https:' && subjectUrl.hostname !== 'localhost';
    }
  } catch {
    validSubject = false;
  }
  if (!validSubject) {
    throw new Error('VAPID_SUBJECT must be a valid mailto: address or https:// URL.');
  }

  try {
    setVapidDetails(subject, publicKey, privateKey);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown VAPID configuration error.';
    throw new Error(`Invalid VAPID configuration: ${message}`);
  }
}

function getHttpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return undefined;
  return typeof error.statusCode === 'number' ? error.statusCode : undefined;
}

function getRelatedRecord<T>(relation: T | T[] | null | undefined): T | undefined {
  return Array.isArray(relation) ? relation[0] : relation || undefined;
}

function getTrackingUrl(ticketId: string) {
  const credential = createTicketTrackingCredential(ticketId);
  return `/book?ticket_id=${encodeURIComponent(credential)}`;
}

function formatPatientCount(count: number, locale: PatientLocale) {
  const formattedCount = new Intl.NumberFormat(locale === 'hi' ? 'hi-IN' : 'en-IN', {
    maximumFractionDigits: 0,
  }).format(count);
  return locale === 'hi'
    ? `${formattedCount} पेशेंट`
    : `${formattedCount} patient${count === 1 ? '' : 's'}`;
}

function formatPatientWaitTime(wait: string, locale: PatientLocale): string {
  if (locale === 'en') return wait;
  return wait
    .replace(/\bNow serving\b/g, translatePatientMessage(locale, 'Now serving'))
    .replace(/\bhrs\b/g, 'घंटे')
    .replace(/\bhr\b/g, 'घंटा')
    .replace(/\bmin\b/g, 'मिनट')
    .replace(/\d+/g, (digits) => Number(digits).toLocaleString('hi-IN'));
}

function createPayload(
  event: PatientPushEvent,
  ticket: QueueTicket & { doctors?: { clinic_name?: string | null } | { clinic_name?: string | null }[] | null },
  details: { patientsAhead?: number; estimatedWait?: string | null } = {},
  locale: PatientLocale = 'en'
): PushPayload {
  const purpose: PushPurpose = ['six-away', 'three-away'].includes(event)
    ? 'reminder'
    : ['called', 'skipped', 'next-in-line'].includes(event)
      ? 'urgent'
      : 'transactional';
  const presentation = PURPOSE_PRESENTATION[purpose];
  const clinicName = getRelatedRecord(ticket.doctors)?.clinic_name?.trim()
    || translatePatientMessage(locale, 'your clinic');
  const tokenNumber = ticket.token_code || String(ticket.token_number);
  let title: string;
  let body: string;
  const values: Record<string, string | number> = {};
  let options: PushPresentation = {
    ...presentation,
    tag: `mediqueue-token-${ticket.id}`,
  };

  switch (event) {
    case 'booked': {
      const patientsAhead = details.patientsAhead ?? 0;
      title = 'Token Booking Confirmed';
      body = 'Your token {token} is confirmed at {clinic}. {patients} ahead; estimated wait: {wait}.';
      values['patients'] = formatPatientCount(patientsAhead, locale);
      values['wait'] = details.estimatedWait
        ? formatPatientWaitTime(details.estimatedWait, locale)
        : translatePatientMessage(locale, 'not available yet');
      break;
    }
    case 'called':
      title = 'Your Turn';
      body = 'Token {token} has been called at {clinic}. Please proceed to the consultation room.';
      options = { ...options, requireInteraction: true };
      break;
    case 'completed':
      title = 'Consultation Completed';
      body = 'Your consultation for token {token} is complete.';
      break;
    case 'cancelled':
      title = 'Booking Cancelled';
      body = 'Your booking for token {token} was cancelled by you.';
      break;
    case 'skipped':
      title = 'Token Skipped / Missed';
      body = 'Token {token} was skipped. Open your booking status or contact clinic reception.';
      options = {
        ...options,
        actions: [{ action: 'view-status', title: translatePatientMessage(locale, 'View status') }],
      };
      break;
    case 'next-in-line': {
      const patientsAhead = details.patientsAhead ?? 1;
      title = 'You Are Next in Line!';
      body = patientsAhead > 0
        ? patientsAhead === 1
          ? 'There is {patients} ahead of you. Please be ready when token {token} is called.'
          : 'There are {patients} ahead of you. Please be ready when token {token} is called.'
        : 'You are first in the queue. Please be ready when token {token} is called.';
      values['patients'] = formatPatientCount(patientsAhead, locale);
      break;
    }
    case 'six-away':
    case 'three-away': {
      const patientsAhead = details.patientsAhead ?? 0;
      title = '{count} {patientLabel} Ahead';
      body = 'There are {patients} ahead of token {token}. Please stay nearby.';
      values['count'] = new Intl.NumberFormat(locale === 'hi' ? 'hi-IN' : 'en-IN', {
        maximumFractionDigits: 0,
      }).format(patientsAhead);
      values['patients'] = formatPatientCount(patientsAhead, locale);
      break;
    }
  }

  return {
    title: translatePatientMessage(locale, title, {
      count: new Intl.NumberFormat(locale === 'hi' ? 'hi-IN' : 'en-IN', {
        maximumFractionDigits: 0,
      }).format(details.patientsAhead ?? 0),
      patientLabel: locale === 'hi'
        ? 'पेशेंट'
        : (details.patientsAhead ?? 0) === 1 ? 'Patient' : 'Patients',
    }),
    body: translatePatientMessage(locale, body, {
      token: tokenNumber,
      clinic: clinicName,
      count: new Intl.NumberFormat(locale === 'hi' ? 'hi-IN' : 'en-IN', {
        maximumFractionDigits: 0,
      }).format(details.patientsAhead ?? 0),
      patients: values['patients'] ?? formatPatientCount(details.patientsAhead ?? 0, locale),
      wait: values['wait'] ?? (
        details.estimatedWait
          ? formatPatientWaitTime(details.estimatedWait, locale)
          : translatePatientMessage(locale, 'not available yet')
      ),
      patientLabel: (details.patientsAhead ?? 0) === 1 ? 'Patient' : 'Patients',
    }),
    lang: locale,
    purpose,
    bookingId: ticket.id,
    tokenNumber,
    options,
    data: { url: getTrackingUrl(ticket.id) },
  };
}

async function getTicket(
  admin: SupabaseClient,
  ticketId: string,
  event: PatientPushEvent
) {
  const { data: ticket, error } = await admin
    .from('tickets')
    .select(`
      id,
      patient_user_id,
      doctor_id,
      slot_id,
      booking_date,
      token_number,
      token_code,
      priority,
      status,
      created_at,
      doctors ( clinic_name )
    `)
    .eq('id', ticketId)
    .maybeSingle();

  if (error) throw new Error(`Could not load ticket for ${event} push: ${error.message}`);
  if (!ticket) throw new Error(`Ticket for ${event} push was not found.`);
  return ticket as QueueTicket & {
    doctors?: { clinic_name?: string | null } | { clinic_name?: string | null }[] | null;
  };
}

async function getBookingQueueDetails(
  admin: SupabaseClient,
  ticket: QueueTicket
): Promise<{ patientsAhead: number; estimatedWait: string | null }> {
  if (!ticket.doctor_id || !ticket.slot_id) {
    return { patientsAhead: 0, estimatedWait: null };
  }

  const scopeQuery = (status: string[]) => admin
    .from('tickets')
    .select('status, token_number, priority, called_at, completed_at, created_at, token_code')
    .eq('doctor_id', ticket.doctor_id)
    .eq('slot_id', ticket.slot_id)
    .eq('booking_date', ticket.booking_date)
    .in('status', status);

  const [
    { data: activeTickets, error: activeError },
    { data: completedTickets, error: completedError },
  ] = await Promise.all([
    scopeQuery(['waiting', 'in-consultation']),
    admin
      .from('tickets')
      .select('status, token_number, priority, called_at, completed_at, created_at')
      .eq('doctor_id', ticket.doctor_id)
      .eq('slot_id', ticket.slot_id)
      .eq('booking_date', ticket.booking_date)
      .eq('status', 'completed')
      .not('called_at', 'is', null)
      .not('completed_at', 'is', null)
      .order('completed_at', { ascending: false, nullsFirst: false })
      .limit(10),
  ]);

  if (activeError) {
    throw new Error(`Could not load the active queue for booking push: ${activeError.message}`);
  }
  if (completedError) {
    throw new Error(`Could not load completed visit times for booking push: ${completedError.message}`);
  }

  const queueTokens: WaitTimeToken[] = [
    ...(activeTickets || []),
    ...(completedTickets || []),
  ];
  return {
    patientsAhead: getWaitingPatientsAhead(ticket, queueTokens),
    estimatedWait: getEstimatedWaitTime({
      ticket,
      queueTokens,
      now: new Date(),
    }),
  };
}

async function removeExpiredSubscription(
  admin: SupabaseClient,
  ticketId: string,
  userId: string | null,
  endpoint: string
) {
  const legacyDeletion = admin
    .from('patient_push_subscriptions')
    .delete()
    .eq('ticket_id', ticketId)
    .eq('endpoint', endpoint);
  const deviceDeletion = userId
    ? admin.from('patient_push_devices').delete().eq('user_id', userId).eq('endpoint', endpoint)
    : Promise.resolve({ error: null });
  const [legacyResult, deviceResult] = await Promise.all([legacyDeletion, deviceDeletion]);
  if (legacyResult.error) console.error('[push] Expired ticket subscription cleanup failed:', legacyResult.error.message);
  if (deviceResult.error) console.error('[push] Expired device subscription cleanup failed:', deviceResult.error.message);
}

async function getTicketSubscriptions(
  admin: SupabaseClient,
  ticketId: string,
  userId: string | null
): Promise<PushSubscriptionRow[]> {
  const deviceRows: PushSubscriptionRow[] = [];
  if (userId) {
    const { data, error } = await admin
      .from('patient_push_devices')
      .select('endpoint, subscription, preferred_locale')
      .eq('user_id', userId);
    if (error) throw new Error(`Could not load patient push devices: ${error.message}`);
    deviceRows.push(...(data || []).map((row) => ({
      endpoint: row.endpoint,
      subscription: row.subscription,
      locale: isPatientLocale(row.preferred_locale) ? row.preferred_locale : 'en',
    })));
  }

  const { data: legacyRows, error: legacyError } = await admin
    .from('patient_push_subscriptions')
    .select('endpoint, subscription')
    .eq('ticket_id', ticketId);
  if (legacyError) throw new Error(`Could not load patient ticket subscriptions: ${legacyError.message}`);

  const subscriptions = new Map<string, PushSubscriptionRow>();
  for (const row of deviceRows) {
    subscriptions.set(row.endpoint, row);
  }
  for (const row of legacyRows || []) {
    const current = subscriptions.get(row.endpoint);
    subscriptions.set(row.endpoint, {
      endpoint: row.endpoint,
      subscription: row.subscription,
      locale: current?.locale || 'en',
    });
  }
  return [...subscriptions.values()];
}

async function claimEventNotification(
  admin: SupabaseClient,
  ticketId: string,
  event: PatientPushEvent
) {
  const column = DEDUPE_COLUMNS[event];
  if (!column) return true;

  const updates: Record<string, boolean | string> = { [column]: true };
  if (event === 'next-in-line') {
    updates.next_alert_sent_at = new Date().toISOString();
  }

  let claimQuery = admin
    .from('tickets')
    .update(updates)
    .eq('id', ticketId)
    .eq(column, false);
  if (['six-away', 'three-away', 'next-in-line'].includes(event)) {
    claimQuery = claimQuery.eq('status', 'waiting');
  }

  const { data, error } = await claimQuery.select('id').maybeSingle();
  if (error) throw new Error(`Could not claim ${event} notification: ${error.message}`);
  return Boolean(data);
}

async function sendToSubscriptions(
  admin: SupabaseClient,
  ticketId: string,
  userId: string | null,
  createLocalizedPayload: (locale: PatientLocale) => PushPayload,
  subscriptions: PushSubscriptionRow[]
) {
  if (!subscriptions.length) return { sent: 0, failed: 0 };

  getVapidConfiguration();
  const results = await Promise.all(subscriptions.map(async (row) => {
    const payload = createLocalizedPayload(row.locale);
    try {
      await sendNotification(row.subscription, JSON.stringify(payload), {
        TTL: 60,
        urgency: payload.options.urgency,
        timeout: 5000,
      });
      return 'sent';
    } catch (error) {
      const status = getHttpStatus(error);
      if (status === 404 || status === 410) {
        await removeExpiredSubscription(admin, ticketId, userId, row.endpoint);
        return 'expired';
      }

      console.error(
        `[push] ${payload.purpose} delivery failed (HTTP ${status ?? 'unknown'}):`,
        error instanceof Error ? error.message : 'Unknown delivery error.'
      );
      return 'failed';
    }
  }));

  return {
    sent: results.filter((result) => result === 'sent').length,
    failed: results.filter((result) => result === 'failed').length,
  };
}

export async function sendPatientTicketPushNotification(
  admin: SupabaseClient,
  ticketId: string,
  event: PatientPushEvent,
  details: { patientsAhead?: number } = {}
) {
  const ticket = await getTicket(admin, ticketId, event);
  const subscriptions = await getTicketSubscriptions(admin, ticket.id, ticket.patient_user_id);
  if (!subscriptions.length) return { sent: 0, failed: 0 };

  const bookingDetails = event === 'booked'
    ? await getBookingQueueDetails(admin, ticket)
    : null;
  const detailsForPayload = {
    ...bookingDetails,
    ...details,
  };

  if (event !== 'called') {
    const claimed = await claimEventNotification(admin, ticket.id, event);
    if (!claimed) return { sent: 0, failed: 0, duplicate: true };
  }

  return sendToSubscriptions(
    admin,
    ticket.id,
    ticket.patient_user_id,
    (locale) => createPayload(event, ticket, detailsForPayload, locale),
    subscriptions
  );
}

export async function sendPatientQueueProgressNotifications(
  admin: SupabaseClient,
  scope: QueueScope
) {
  const { data: queue, error } = await admin
    .from('tickets')
    .select(`
      id,
      patient_user_id,
      doctor_id,
      slot_id,
      booking_date,
      token_number,
      token_code,
      priority,
      status,
      created_at,
      notified_6_away,
      notified_3_away,
      notified_next
    `)
    .eq('doctor_id', scope.doctorId)
    .eq('slot_id', scope.slotId)
    .eq('booking_date', scope.bookingDate)
    .in('status', ['waiting', 'in-consultation']);

  if (error) throw new Error(`Could not load the queue for push reminders: ${error.message}`);

  const queueTickets = (queue || []) as QueueTicket[];
  const waitingTickets = queueTickets.filter((ticket) => ticket.status === 'waiting');
  const hasCurrentPatient = queueTickets.some((ticket) => ticket.status === 'in-consultation');
  const result = { sent: 0, failed: 0 };

  for (const ticket of waitingTickets) {
    const patientsAhead = getWaitingPatientsAhead(ticket, queueTickets);
    const events: PatientPushEvent[] = [];
    if (patientsAhead <= 6 && !ticket.notified_6_away) events.push('six-away');
    if (patientsAhead <= 3 && !ticket.notified_3_away) events.push('three-away');
    if (patientsAhead === 0 && !ticket.notified_next) {
      events.push('next-in-line');
    }

    for (const event of events) {
      try {
        const delivery = await sendPatientTicketPushNotification(admin, ticket.id, event, {
          patientsAhead: event === 'next-in-line'
            ? patientsAhead + Number(hasCurrentPatient)
            : patientsAhead,
        });
        result.sent += delivery.sent;
        result.failed += delivery.failed;
      } catch (error) {
        console.error(`[push] Queue ${event} notification could not be sent:`, error);
        result.failed += 1;
      }
    }
  }

  return result;
}

export async function sendPatientNextInLineNotification(
  admin: SupabaseClient,
  changedTicketId: string
) {
  const { data: ticket, error } = await admin
    .from('tickets')
    .select('doctor_id, slot_id, booking_date')
    .eq('id', changedTicketId)
    .maybeSingle();

  if (error) throw new Error(`Could not load queue scope for patient push: ${error.message}`);
  if (!ticket?.doctor_id || !ticket.slot_id || !ticket.booking_date) {
    return { sent: 0, failed: 0, skipped: 'queue-scope-unavailable' as const };
  }

  return sendPatientQueueProgressNotifications(admin, {
    doctorId: ticket.doctor_id,
    slotId: ticket.slot_id,
    bookingDate: ticket.booking_date,
  });
}

export async function sendPatientPushTestNotification(admin: SupabaseClient, userId: string) {
  const { data: subscriptions, error } = await admin
    .from('patient_push_devices')
    .select('endpoint, subscription, preferred_locale')
    .eq('user_id', userId);

  if (error) throw new Error(`Could not load push devices for test: ${error.message}`);

  if (!subscriptions?.length) return { sent: 0, failed: 0 };

  getVapidConfiguration();
  const results = await Promise.all(subscriptions.map(async (row) => {
    const locale = isPatientLocale(row.preferred_locale) ? row.preferred_locale : 'en';
    const testPayload: PushPayload = {
      title: translatePatientMessage(locale, 'Push notification test'),
      body: translatePatientMessage(locale, 'Your browser is receiving push notifications.'),
      lang: locale,
      purpose: 'transactional',
      bookingId: `test-${userId}`,
      tokenNumber: '',
      options: {
        ...PURPOSE_PRESENTATION.transactional,
        tag: `mediqueue-test-${userId}`,
      },
      data: { url: '/book' },
    };
    try {
      await sendNotification(row.subscription, JSON.stringify(testPayload), {
        TTL: 60,
        urgency: testPayload.options.urgency,
        timeout: 5000,
      });
      return 'sent';
    } catch (error) {
      const status = getHttpStatus(error);
      if (status === 404 || status === 410) {
        const { error: deleteError } = await admin
          .from('patient_push_devices')
          .delete()
          .eq('user_id', userId)
          .eq('endpoint', row.endpoint);
        if (deleteError) console.error('[push] Expired test subscription cleanup failed:', deleteError.message);
        return 'expired';
      }

      console.error(
        `[push] Test delivery failed (HTTP ${status ?? 'unknown'}):`,
        error instanceof Error ? error.message : 'Unknown delivery error.'
      );
      return 'failed';
    }
  }));

  return {
    sent: results.filter((result) => result === 'sent').length,
    failed: results.filter((result) => result === 'failed').length,
  };
}
