import 'server-only';

import { sendNotification, setVapidDetails } from 'web-push';
import type { SupabaseClient } from '@supabase/supabase-js';

export type PatientPushEvent =
  | 'booked'
  | 'called'
  | 'completed'
  | 'cancelled'
  | 'skipped'
  | 'next-in-line';

interface PushSubscriptionRow {
  endpoint: string;
  subscription: Parameters<typeof sendNotification>[0];
}

interface PushPayload {
  title: string;
  body: string;
  tokenNumber?: string;
  url: string;
}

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

function getPushPayload(event: PatientPushEvent, tokenNumber: string): PushPayload {
  const messages: Record<PatientPushEvent, Omit<PushPayload, 'tokenNumber' | 'url'>> = {
    booked: {
      title: 'Token booked',
      body: `Your token ${tokenNumber} is confirmed.`,
    },
    called: {
      title: 'It’s your turn',
      body: `Token ${tokenNumber} has been called. Please proceed to the consultation room.`,
    },
    completed: {
      title: 'Visit completed',
      body: `Your consultation for token ${tokenNumber} is complete.`,
    },
    cancelled: {
      title: 'Token cancelled',
      body: `Your token ${tokenNumber} has been cancelled.`,
    },
    skipped: {
      title: 'Token Skipped',
      body: `Token ${tokenNumber} was skipped. Please contact clinic reception when you arrive.`,
    },
    'next-in-line': {
      title: 'You Are Next in Line!',
      body: `Token ${tokenNumber} — please be ready to enter the cabin when called.`,
    },
  };

  return {
    ...messages[event],
    tokenNumber,
    url: '/book',
  };
}

function getHttpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return undefined;
  return typeof error.statusCode === 'number' ? error.statusCode : undefined;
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
      .select('endpoint, subscription')
      .eq('user_id', userId);
    if (error) throw new Error(`Could not load patient push devices: ${error.message}`);
    deviceRows.push(...(data || []));
  }

  const { data: legacyRows, error: legacyError } = await admin
    .from('patient_push_subscriptions')
    .select('endpoint, subscription')
    .eq('ticket_id', ticketId);
  if (legacyError) throw new Error(`Could not load patient ticket subscriptions: ${legacyError.message}`);

  const subscriptions = new Map<string, PushSubscriptionRow>();
  for (const row of [...deviceRows, ...(legacyRows || [])]) {
    subscriptions.set(row.endpoint, row);
  }
  return [...subscriptions.values()];
}

async function sendToSubscriptions(
  admin: SupabaseClient,
  ticketId: string,
  userId: string | null,
  tokenNumber: string,
  event: PatientPushEvent,
  subscriptions: PushSubscriptionRow[]
) {
  if (!subscriptions.length) return { sent: 0, failed: 0 };

  getVapidConfiguration();
  const payload = JSON.stringify(getPushPayload(event, tokenNumber));
  const results = await Promise.all(subscriptions.map(async (row) => {
    try {
      await sendNotification(row.subscription, payload, { TTL: 60, urgency: 'high', timeout: 5000 });
      return 'sent';
    } catch (error) {
      const status = getHttpStatus(error);
      if (status === 404 || status === 410) {
        await removeExpiredSubscription(admin, ticketId, userId, row.endpoint);
        return 'expired';
      }

      console.error(
        `[push] ${event} delivery failed (HTTP ${status ?? 'unknown'}):`,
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
  event: PatientPushEvent
) {
  const { data: ticket, error } = await admin
    .from('tickets')
    .select('id, patient_user_id, token_code')
    .eq('id', ticketId)
    .maybeSingle();

  if (error) throw new Error(`Could not load ticket for ${event} push: ${error.message}`);
  if (!ticket) throw new Error(`Ticket for ${event} push was not found.`);

  const subscriptions = await getTicketSubscriptions(admin, ticket.id, ticket.patient_user_id);
  return sendToSubscriptions(
    admin,
    ticket.id,
    ticket.patient_user_id,
    ticket.token_code,
    event,
    subscriptions
  );
}

export async function sendPatientNextInLineNotification(
  admin: SupabaseClient,
  changedTicketId: string
) {
  const { data: changedTicket, error: changedTicketError } = await admin
    .from('tickets')
    .select('clinic_id, doctor_id, slot_id, booking_date')
    .eq('id', changedTicketId)
    .maybeSingle();

  if (changedTicketError) throw new Error(`Could not load queue scope for next-in-line push: ${changedTicketError.message}`);
  if (!changedTicket?.clinic_id || !changedTicket.doctor_id || !changedTicket.slot_id || !changedTicket.booking_date) {
    return { sent: 0, failed: 0, skipped: 'queue-scope-unavailable' as const };
  }

  const { data: waitingTickets, error: waitingError } = await admin
    .from('tickets')
    .select('id, patient_user_id, token_number, token_code, priority, created_at, next_alert_sent_at')
    .eq('clinic_id', changedTicket.clinic_id)
    .eq('doctor_id', changedTicket.doctor_id)
    .eq('slot_id', changedTicket.slot_id)
    .eq('booking_date', changedTicket.booking_date)
    .eq('status', 'waiting');

  if (waitingError) throw new Error(`Could not load the waiting queue for next-in-line push: ${waitingError.message}`);

  const firstWaitingTicket = (waitingTickets || [])
    .sort((first, second) =>
      Number(second.priority === 'emergency') - Number(first.priority === 'emergency')
      || first.token_number - second.token_number
      || first.created_at.localeCompare(second.created_at)
    )[0];

  if (!firstWaitingTicket) return { sent: 0, failed: 0 };

  const subscriptions = await getTicketSubscriptions(
    admin,
    firstWaitingTicket.id,
    firstWaitingTicket.patient_user_id
  );
  if (!subscriptions.length) return { sent: 0, failed: 0 };
  getVapidConfiguration();

  const { data: claim, error: claimError } = await admin
    .from('tickets')
    .update({ next_alert_sent_at: new Date().toISOString() })
    .eq('id', firstWaitingTicket.id)
    .eq('status', 'waiting')
    .is('next_alert_sent_at', null)
    .select('id')
    .maybeSingle();

  if (claimError) throw new Error(`Could not claim next-in-line notification: ${claimError.message}`);
  if (!claim) return { sent: 0, failed: 0, duplicate: true };

  return sendToSubscriptions(
    admin,
    firstWaitingTicket.id,
    firstWaitingTicket.patient_user_id,
    firstWaitingTicket.token_code,
    'next-in-line',
    subscriptions
  );
}

export async function sendPatientPushTestNotification(admin: SupabaseClient, userId: string) {
  const { data: subscriptions, error } = await admin
    .from('patient_push_devices')
    .select('endpoint, subscription')
    .eq('user_id', userId);

  if (error) throw new Error(`Could not load push devices for test: ${error.message}`);

  const testPayload: PushPayload = {
    title: 'Push notification test',
    body: 'Your browser is receiving push notifications.',
    url: '/book',
  };
  if (!subscriptions?.length) return { sent: 0, failed: 0 };

  getVapidConfiguration();
  const results = await Promise.all(subscriptions.map(async (row) => {
    try {
      await sendNotification(row.subscription, JSON.stringify(testPayload), {
        TTL: 60,
        urgency: 'high',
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
