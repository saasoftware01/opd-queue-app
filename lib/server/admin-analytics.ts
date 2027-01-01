import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

const IST_TIME_ZONE = 'Asia/Kolkata';
const PAGE_SIZE = 1000;

export class AdminAnalyticsValidationError extends Error {}

type AnalyticsPeriod = 'today' | 'month' | 'year' | 'custom';
type BookingChannel = 'online' | 'walk_in' | 'quick_token';
type BookingType = BookingChannel | 'online_paid' | 'online_free';
type PaymentStatus = 'paid' | 'credited' | 'refunded' | 'pending';
type TimestampColumn = 'created_at' | 'cancellation_free_token_credited_at';

interface DateRange {
  start: string;
  end: string;
}

interface TicketRow {
  id: string;
  clinic_id: string | null;
  booking_source: string | null;
  booking_channel: string | null;
  booking_payment_id: string | null;
  booking_fee_paid: number | string | null;
  wallet_credit_used: boolean | null;
  patient_name: string | null;
  phone_number: string | null;
  token_code: string | null;
  invoice_no: string | null;
  notes: string | null;
  created_at: string;
  cancellation_free_token_credited_at: string | null;
}

interface BookingPaymentRow {
  id: string;
  razorpay_order_id: string;
  razorpay_payment_id: string | null;
  patient_user_id: string;
  clinic_id: string;
  booking_source: string | null;
  patient_name: string | null;
  phone_number: string | null;
  booking_fee: number | string;
  status: string;
  paid_at: string | null;
  created_at: string;
}

interface ClinicRow {
  id: string;
  name: string;
}

interface Filters {
  period: AnalyticsPeriod;
  selectedRange: DateRange;
  clinicId: string;
  paymentStatus: 'all' | PaymentStatus;
  bookingType: 'all' | BookingType;
  search: string;
  minAmount: number | null;
  maxAmount: number | null;
}

interface LedgerEntry {
  id: string;
  patientName: string;
  phone: string;
  clinic: string;
  bookingType: BookingType;
  amountPaid: number;
  paymentMethod: string;
  paymentStatus: PaymentStatus | 'free';
  reference: string;
  timestamp: string;
  category: 'Booking fee' | 'Free online token';
  sourceMethodMismatch: boolean;
  ticketId: string | null;
  invoiceNo: string | null;
  bookingPaymentId: string | null;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  searchText: string;
}

const TICKET_COLUMNS = [
  'id',
  'clinic_id',
  'booking_source',
  'booking_channel',
  'booking_payment_id',
  'booking_fee_paid',
  'wallet_credit_used',
  'patient_name',
  'phone_number',
  'token_code',
  'invoice_no',
  'notes',
  'created_at',
  'cancellation_free_token_credited_at',
].join(',');

const PAYMENT_COLUMNS = [
  'id',
  'razorpay_order_id',
  'razorpay_payment_id',
  'patient_user_id',
  'clinic_id',
  'booking_source',
  'patient_name',
  'phone_number',
  'booking_fee',
  'status',
  'paid_at',
  'created_at',
].join(',');

function parseTicketRows(value: unknown): TicketRow[] {
  if (!Array.isArray(value)) throw new Error('Admin analytics returned an invalid ticket response.');
  return value.map((row): TicketRow => {
    if (typeof row !== 'object' || row === null) {
      throw new Error('Admin analytics returned an invalid ticket record.');
    }
    const record = row as Record<string, unknown>;
    const stringFields = [
      'id',
      'booking_source',
      'booking_channel',
      'booking_payment_id',
      'patient_name',
      'phone_number',
      'token_code',
      'invoice_no',
      'notes',
      'created_at',
      'cancellation_free_token_credited_at',
      'clinic_id',
    ] as const;
    for (const field of stringFields) {
      const fieldValue = record[field];
      if (fieldValue !== null && fieldValue !== undefined && typeof fieldValue !== 'string') {
        throw new Error(`Admin analytics returned an invalid ticket ${field}.`);
      }
    }
    const bookingFeePaid = record.booking_fee_paid;
    const walletCreditUsed = record.wallet_credit_used;
    if (
      typeof record.id !== 'string'
      || typeof record.created_at !== 'string'
      || (bookingFeePaid !== null && bookingFeePaid !== undefined
        && typeof bookingFeePaid !== 'string' && typeof bookingFeePaid !== 'number')
      || (walletCreditUsed !== null && walletCreditUsed !== undefined && typeof walletCreditUsed !== 'boolean')
    ) {
      throw new Error('Admin analytics returned an incomplete ticket record.');
    }
    return {
      id: record.id,
      clinic_id: (record.clinic_id as string | null | undefined) ?? null,
      booking_source: (record.booking_source as string | null | undefined) ?? null,
      booking_channel: (record.booking_channel as string | null | undefined) ?? null,
      booking_payment_id: (record.booking_payment_id as string | null | undefined) ?? null,
      booking_fee_paid: (bookingFeePaid as number | string | null | undefined) ?? null,
      wallet_credit_used: (walletCreditUsed as boolean | null | undefined) ?? null,
      patient_name: (record.patient_name as string | null | undefined) ?? null,
      phone_number: (record.phone_number as string | null | undefined) ?? null,
      token_code: (record.token_code as string | null | undefined) ?? null,
      invoice_no: (record.invoice_no as string | null | undefined) ?? null,
      notes: (record.notes as string | null | undefined) ?? null,
      created_at: record.created_at,
      cancellation_free_token_credited_at:
        (record.cancellation_free_token_credited_at as string | null | undefined) ?? null,
    };
  });
}

function parsePaymentRows(value: unknown): BookingPaymentRow[] {
  if (!Array.isArray(value)) throw new Error('Admin analytics returned an invalid payment response.');
  return value.map((row): BookingPaymentRow => {
    if (typeof row !== 'object' || row === null) {
      throw new Error('Admin analytics returned an invalid payment record.');
    }
    const record = row as Record<string, unknown>;
    if (
      typeof record.id !== 'string'
      || typeof record.razorpay_order_id !== 'string'
      || typeof record.patient_user_id !== 'string'
      || typeof record.clinic_id !== 'string'
      || typeof record.status !== 'string'
      || typeof record.created_at !== 'string'
      || (record.booking_fee !== null && typeof record.booking_fee !== 'string' && typeof record.booking_fee !== 'number')
      || (record.razorpay_payment_id !== null && record.razorpay_payment_id !== undefined
        && typeof record.razorpay_payment_id !== 'string')
      || (record.booking_source !== null && record.booking_source !== undefined
        && typeof record.booking_source !== 'string')
      || (record.patient_name !== null && record.patient_name !== undefined && typeof record.patient_name !== 'string')
      || (record.phone_number !== null && record.phone_number !== undefined && typeof record.phone_number !== 'string')
      || (record.paid_at !== null && record.paid_at !== undefined && typeof record.paid_at !== 'string')
    ) {
      throw new Error('Admin analytics returned an incomplete payment record.');
    }
    return {
      id: record.id,
      razorpay_order_id: record.razorpay_order_id,
      razorpay_payment_id: (record.razorpay_payment_id as string | null | undefined) ?? null,
      patient_user_id: record.patient_user_id,
      clinic_id: record.clinic_id,
      booking_source: (record.booking_source as string | null | undefined) ?? null,
      patient_name: (record.patient_name as string | null | undefined) ?? null,
      phone_number: (record.phone_number as string | null | undefined) ?? null,
      booking_fee: record.booking_fee as number | string,
      status: record.status,
      paid_at: (record.paid_at as string | null | undefined) ?? null,
      created_at: record.created_at,
    };
  });
}

function getIstDate(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: 'year' | 'month' | 'day') => parts.find((value) => value.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function isValidDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function addCalendarDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function istDayStart(value: string): string {
  return new Date(`${value}T00:00:00+05:30`).toISOString();
}

function periodRange(period: Exclude<AnalyticsPeriod, 'custom'>, today: string, now: Date): DateRange {
  const monthStart = `${today.slice(0, 7)}-01`;
  const yearStart = `${today.slice(0, 4)}-01-01`;
  return {
    start: istDayStart(period === 'today' ? today : period === 'month' ? monthStart : yearStart),
    end: now.toISOString(),
  };
}

function parseFilters(params: URLSearchParams, now: Date): Filters {
  const rawPeriod = params.get('period') || 'today';
  if (!['today', 'month', 'year', 'custom'].includes(rawPeriod)) {
    throw new AdminAnalyticsValidationError('Choose a valid analytics period.');
  }
  const period = rawPeriod as AnalyticsPeriod;
  const today = getIstDate(now);
  let selectedRange: DateRange;

  if (period === 'custom') {
    const from = params.get('from') || '';
    const to = params.get('to') || '';
    if (!isValidDateString(from) || !isValidDateString(to) || from > to || to > today) {
      throw new AdminAnalyticsValidationError('Choose a valid custom date range ending today or earlier.');
    }
    const days = Math.floor(
      (new Date(`${to}T00:00:00.000Z`).getTime() - new Date(`${from}T00:00:00.000Z`).getTime())
      / 86_400_000
    ) + 1;
    if (days > 366) throw new AdminAnalyticsValidationError('Custom date ranges cannot exceed 366 days.');
    selectedRange = {
      start: istDayStart(from),
      end: to === today ? now.toISOString() : istDayStart(addCalendarDays(to, 1)),
    };
  } else {
    selectedRange = periodRange(period, today, now);
  }

  const rawPaymentStatus = params.get('paymentStatus') || 'all';
  if (!['all', 'paid', 'credited', 'refunded', 'pending'].includes(rawPaymentStatus)) {
    throw new AdminAnalyticsValidationError('Choose a valid payment status.');
  }
  const rawBookingType = params.get('bookingType') || 'all';
  if (!['all', 'online', 'online_paid', 'online_free', 'walk_in', 'quick_token'].includes(rawBookingType)) {
    throw new AdminAnalyticsValidationError('Choose a valid booking type.');
  }

  const minAmount = parseAmount(params.get('minAmount'), 'minimum');
  const maxAmount = parseAmount(params.get('maxAmount'), 'maximum');
  if (minAmount !== null && maxAmount !== null && minAmount > maxAmount) {
    throw new AdminAnalyticsValidationError('Minimum collected amount cannot exceed maximum amount.');
  }

  return {
    period,
    selectedRange,
    clinicId: params.get('clinicId') || '',
    paymentStatus: rawPaymentStatus as Filters['paymentStatus'],
    bookingType: rawBookingType as Filters['bookingType'],
    search: (params.get('search') || '').trim().toLocaleLowerCase('en-IN').slice(0, 120),
    minAmount,
    maxAmount,
  };
}

function parseAmount(value: string | null, label: string): number | null {
  if (value === null || value.trim() === '') return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 999999999) {
    throw new AdminAnalyticsValidationError(`Enter a valid ${label} collected amount.`);
  }
  return amount;
}

function mergeRanges(ranges: DateRange[]): DateRange[] {
  const sorted = [...ranges].sort((left, right) => left.start.localeCompare(right.start));
  const merged: DateRange[] = [];
  for (const range of sorted) {
    const previous = merged[merged.length - 1];
    if (previous && previous.end >= range.start) {
      previous.end = previous.end > range.end ? previous.end : range.end;
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

async function fetchTickets(
  admin: SupabaseClient,
  range: DateRange,
  column: TimestampColumn
): Promise<TicketRow[]> {
  const rows: TicketRow[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    let query = admin.from('tickets').select(TICKET_COLUMNS);
    query = query
      .gte(column, range.start)
      .lt(column, range.end)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    const { data, error } = await query;
    if (error) throw new Error(`Admin analytics ${column} ticket query failed: ${error.message}`);
    rows.push(...parseTicketRows(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

async function fetchPayments(
  admin: SupabaseClient,
  range: DateRange,
  column: 'created_at' | 'paid_at'
): Promise<BookingPaymentRow[]> {
  const rows: BookingPaymentRow[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    let query = admin.from('clinic_booking_payments').select(PAYMENT_COLUMNS);
    query = query
      .gte(column, range.start)
      .lt(column, range.end)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    const { data, error } = await query;
    if (error) throw new Error(`Admin analytics ${column} payment query failed: ${error.message}`);
    rows.push(...parsePaymentRows(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

function bookingType(ticket: TicketRow): BookingChannel {
  if (ticket.booking_source === 'patient_online' || ticket.booking_source === 'online') return 'online';
  if (ticket.booking_source === 'quick_token') return 'quick_token';
  if (
    ticket.booking_source === 'reception_walkin'
    && (ticket.notes || '').toLocaleLowerCase('en-IN').includes('[counter] walk-in patient')
  ) {
    return 'quick_token';
  }
  if (ticket.booking_source === 'clinic_qr_walkin' || ticket.booking_source === 'reception_walkin') return 'walk_in';
  if (ticket.booking_channel === 'online' || ticket.booking_channel === 'walk_in' || ticket.booking_channel === 'quick_token') {
    return ticket.booking_channel;
  }
  return 'walk_in';
}

function paymentBookingChannel(payment: BookingPaymentRow, ticket?: TicketRow): BookingChannel {
  if (payment.booking_source === 'patient_online' || payment.booking_source === 'online') return 'online';
  if (payment.booking_source === 'clinic_qr_walkin') return 'walk_in';
  if (payment.booking_source === 'quick_token') return 'quick_token';
  return ticket ? bookingType(ticket) : 'walk_in';
}

function rawPaymentStatus(status: string): PaymentStatus {
  const normalized = status.trim().toLowerCase().replaceAll('-', '_');
  if (['refunded', 'refund', 'partially_refunded'].includes(normalized)) return 'refunded';
  if (['credited', 'wallet_credited', 'refunded_credited'].includes(normalized)) return 'credited';
  if (['paid', 'captured', 'success', 'completed'].includes(normalized)) return 'paid';
  return 'pending';
}

function isCapturedPayment(payment: BookingPaymentRow): boolean {
  return rawPaymentStatus(payment.status) === 'paid'
    && typeof payment.razorpay_payment_id === 'string'
    && payment.razorpay_payment_id.trim().length > 0;
}

function isCapturedOnlineBookingPayment(payment: BookingPaymentRow, ticket?: TicketRow): boolean {
  return isCapturedPayment(payment)
    && amount(payment.booking_fee) > 0
    && paymentBookingChannel(payment, ticket) === 'online';
}

function isOnlineFreeTicket(ticket: TicketRow, payment?: BookingPaymentRow): boolean {
  return bookingType(ticket) === 'online'
    && ticket.booking_fee_paid !== null
    && Number(ticket.booking_fee_paid) === 0
    && ticket.wallet_credit_used === false
    && !ticket.booking_payment_id
    && !payment
    && !ticket.cancellation_free_token_credited_at;
}

function ticketBookingType(ticket: TicketRow, payment?: BookingPaymentRow): BookingType {
  const channel = bookingType(ticket);
  if (channel !== 'online') return channel;
  if (payment && isCapturedOnlineBookingPayment(payment, ticket)) return 'online_paid';
  if (isOnlineFreeTicket(ticket, payment)) return 'online_free';
  return 'online';
}

function paymentBookingType(payment: BookingPaymentRow, ticket?: TicketRow): BookingType {
  const channel = paymentBookingChannel(payment, ticket);
  if (channel !== 'online') return channel;
  if (isCapturedOnlineBookingPayment(payment, ticket)) return 'online_paid';
  if (ticket && isOnlineFreeTicket(ticket, payment)) return 'online_free';
  return 'online';
}

function classifiedPaymentStatus(payment: BookingPaymentRow, ticket: TicketRow | undefined): PaymentStatus {
  const status = rawPaymentStatus(payment.status);
  if (status === 'paid' && !isCapturedPayment(payment)) return 'pending';
  if (status === 'paid' && ticket?.cancellation_free_token_credited_at) return 'credited';
  return status;
}

function paymentMatchesStatus(status: PaymentStatus, filter: Filters['paymentStatus']): boolean {
  return filter === 'all' || status === filter;
}

function eventInRange(timestamp: string | null | undefined, range: DateRange): boolean {
  if (!timestamp) return false;
  const value = new Date(timestamp).getTime();
  return Number.isFinite(value)
    && value >= new Date(range.start).getTime()
    && value < new Date(range.end).getTime();
}

function amount(value: number | string | null | undefined): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function sumMoney<T>(rows: T[], getAmount: (row: T) => number): number {
  return rows.reduce((total, row) => total + Math.round(getAmount(row) * 100), 0) / 100;
}

function bookingTypeMatches(type: BookingType, filter: Filters['bookingType']): boolean {
  return filter === 'all'
    || (filter === 'online' && ['online', 'online_paid', 'online_free'].includes(type))
    || type === filter;
}

function ticketMatchesFilters(ticket: TicketRow, filters: Filters, payment?: BookingPaymentRow): boolean {
  return (!filters.clinicId || ticket.clinic_id === filters.clinicId)
    && bookingTypeMatches(ticketBookingType(ticket, payment), filters.bookingType);
}

function paymentMatchesFilters(payment: BookingPaymentRow, filters: Filters, ticket?: TicketRow): boolean {
  return (!filters.clinicId || payment.clinic_id === filters.clinicId)
    && bookingTypeMatches(paymentBookingType(payment, ticket), filters.bookingType);
}

function normalizedPhone(phone: string | null): string {
  return (phone || '').replace(/\D/g, '');
}

function maskPhone(phone: string | null): string {
  const digits = normalizedPhone(phone);
  return digits ? `••••••${digits.slice(-4)}` : 'Not provided';
}

function formatPaymentMethod(mode: string | null): string {
  if (!mode) return 'Razorpay';
  const normalized = mode.toUpperCase();
  return normalized === 'UPI' ? 'UPI' : normalized === 'CARD' ? 'Card'
    : normalized === 'CASH' ? 'Cash' : normalized === 'OTHER' ? 'Other' : normalized;
}

function makeSearchText(entry: LedgerEntry, rawPhone: string | null): string {
  return [
    entry.patientName,
    rawPhone || '',
    entry.phone,
    entry.clinic,
    entry.bookingType,
    entry.paymentMethod,
    entry.paymentStatus,
    entry.reference,
    entry.category,
  ].join(' ').toLocaleLowerCase('en-IN');
}

function matchesLedgerFilters(entry: LedgerEntry, filters: Filters): boolean {
  return (!filters.search || entry.searchText.includes(filters.search))
    && (filters.minAmount === null || entry.amountPaid >= filters.minAmount)
    && (filters.maxAmount === null || entry.amountPaid <= filters.maxAmount);
}

function unique<T extends { id: string }>(rows: T[]): T[] {
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

export async function getAdminAnalytics(
  admin: SupabaseClient,
  params: URLSearchParams,
  format: 'json' | 'csv'
): Promise<{ data: Record<string, unknown>; csv: string | null }> {
  const now = new Date();
  const filters = parseFilters(params, now);
  const queryRanges = mergeRanges([filters.selectedRange]);
  const [ticketGroups, paymentGroups, clinicResult] = await Promise.all([
    Promise.all(queryRanges.map((range) => Promise.all([
      fetchTickets(admin, range, 'created_at'),
      fetchTickets(admin, range, 'cancellation_free_token_credited_at'),
    ]))),
    Promise.all(queryRanges.map((range) => Promise.all([
      fetchPayments(admin, range, 'created_at'),
      fetchPayments(admin, range, 'paid_at'),
    ]))),
    admin.from('clinics').select('id, name').order('name'),
  ]);
  if (clinicResult.error) throw new Error(`Admin analytics clinic query failed: ${clinicResult.error.message}`);

  let tickets = unique(ticketGroups.flatMap(([created, credited]) => [
    ...created,
    ...credited,
  ]));
  let payments = unique(paymentGroups.flatMap(([created, paid]) => [...created, ...paid]));
  const paymentIds = payments.map((payment) => payment.id);
  for (let offset = 0; offset < paymentIds.length; offset += 250) {
    const chunk = paymentIds.slice(offset, offset + 250);
    const { data, error } = await admin.from('tickets').select(TICKET_COLUMNS).in('booking_payment_id', chunk);
    if (error) throw new Error(`Admin analytics payment ticket lookup failed: ${error.message}`);
    tickets = unique([...tickets, ...parseTicketRows(data || [])]);
  }
  const knownPaymentIds = new Set(payments.map((payment) => payment.id));
  const linkedPaymentIds = [...new Set(
    tickets
      .map((ticket) => ticket.booking_payment_id)
      .filter((id): id is string => id !== null && !knownPaymentIds.has(id))
  )];
  for (let offset = 0; offset < linkedPaymentIds.length; offset += 250) {
    const chunk = linkedPaymentIds.slice(offset, offset + 250);
    const { data, error } = await admin.from('clinic_booking_payments').select(PAYMENT_COLUMNS).in('id', chunk);
    if (error) throw new Error(`Admin analytics linked payment lookup failed: ${error.message}`);
    payments = unique([...payments, ...parsePaymentRows(data || [])]);
  }

  const clinics = (clinicResult.data || []) as ClinicRow[];
  const clinicNames = new Map(clinics.map((clinic) => [clinic.id, clinic.name]));
  const paymentsById = new Map(payments.map((payment) => [payment.id, payment]));
  const ticketsByPaymentId = new Map(
    tickets.flatMap((ticket) => ticket.booking_payment_id ? [[ticket.booking_payment_id, ticket] as const] : [])
  );
  const filteredPayments = payments.filter((payment) =>
    paymentMatchesFilters(payment, filters, ticketsByPaymentId.get(payment.id))
  );
  const selectedTickets = tickets.filter((ticket) =>
    eventInRange(ticket.created_at, filters.selectedRange)
    && ticketMatchesFilters(
      ticket,
      filters,
      ticket.booking_payment_id ? paymentsById.get(ticket.booking_payment_id) : undefined
    )
  );
  const ledger: LedgerEntry[] = [];

  for (const payment of filteredPayments) {
    const timestamp = payment.paid_at || payment.created_at;
    if (!eventInRange(timestamp, filters.selectedRange)) continue;
    const relatedTicket = ticketsByPaymentId.get(payment.id);
    const status = classifiedPaymentStatus(payment, relatedTicket);
    if (!paymentMatchesStatus(status, filters.paymentStatus)) continue;
    const paidAmount = isCapturedPayment(payment)
      ? amount(payment.booking_fee)
      : 0;
    const type = paymentBookingType(payment, relatedTicket);
    const paymentMethod = formatPaymentMethod(null);
    const entry: LedgerEntry = {
      id: `booking-${payment.id}`,
      patientName: payment.patient_name || 'Unknown patient',
      phone: maskPhone(payment.phone_number),
      clinic: clinicNames.get(payment.clinic_id) || 'Unknown clinic',
      bookingType: type,
      amountPaid: paidAmount,
      paymentMethod,
      paymentStatus: status,
      reference: relatedTicket?.invoice_no || relatedTicket?.token_code || relatedTicket?.id || payment.razorpay_order_id,
      timestamp,
      category: 'Booking fee',
      sourceMethodMismatch: type === 'online' && paymentMethod.toLowerCase() !== 'razorpay',
      ticketId: relatedTicket?.id || null,
      invoiceNo: relatedTicket?.invoice_no || null,
      bookingPaymentId: payment.id,
      razorpayOrderId: payment.razorpay_order_id,
      razorpayPaymentId: payment.razorpay_payment_id,
      searchText: '',
    };
    entry.searchText = makeSearchText(entry, payment.phone_number);
    ledger.push(entry);
  }

  if (filters.paymentStatus === 'all') {
    for (const ticket of selectedTickets) {
      const payment = ticket.booking_payment_id ? paymentsById.get(ticket.booking_payment_id) : undefined;
      if (ticketBookingType(ticket, payment) !== 'online_free') continue;
      const entry: LedgerEntry = {
        id: `free-${ticket.id}`,
        patientName: ticket.patient_name || 'Unknown patient',
        phone: maskPhone(ticket.phone_number),
        clinic: ticket.clinic_id ? clinicNames.get(ticket.clinic_id) || 'Unknown clinic' : 'Unknown clinic',
        bookingType: 'online_free',
        amountPaid: 0,
        paymentMethod: 'No charge',
        paymentStatus: 'free',
        reference: ticket.invoice_no || ticket.token_code || ticket.id,
        timestamp: ticket.created_at,
        category: 'Free online token',
        sourceMethodMismatch: false,
        ticketId: ticket.id,
        invoiceNo: ticket.invoice_no,
        bookingPaymentId: null,
        razorpayOrderId: null,
        razorpayPaymentId: null,
        searchText: '',
      };
      entry.searchText = makeSearchText(entry, ticket.phone_number);
      ledger.push(entry);
    }
  }

  const visibleLedger = ledger
    .filter((entry) => matchesLedgerFilters(entry, filters))
    .sort((left, right) => new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime());

  function paymentRowsInRange(range: DateRange) {
    return filteredPayments.filter((payment) =>
      eventInRange(payment.paid_at || payment.created_at, range)
      && paymentMatchesStatus(
        classifiedPaymentStatus(payment, ticketsByPaymentId.get(payment.id)),
        filters.paymentStatus
      )
    );
  }

  const selectedPaymentRows = paymentRowsInRange(filters.selectedRange);
  const walletCreditTickets = tickets.filter((ticket) =>
    eventInRange(ticket.cancellation_free_token_credited_at, filters.selectedRange)
    && ticketMatchesFilters(
      ticket,
      filters,
      ticket.booking_payment_id ? paymentsById.get(ticket.booking_payment_id) : undefined
    )
  );
  const selectedRefundedAmount = filteredPayments
    .filter((payment) =>
      eventInRange(payment.paid_at || payment.created_at, filters.selectedRange)
      && rawPaymentStatus(payment.status) === 'refunded'
      && paymentMatchesStatus('refunded', filters.paymentStatus)
    )
    .reduce((total, payment) => total + Math.round(amount(payment.booking_fee) * 100), 0) / 100;

  const breakdown = clinics
    .filter((clinic) => !filters.clinicId || clinic.id === filters.clinicId)
    .map((clinic) => {
      const clinicTickets = selectedTickets.filter((ticket) => ticket.clinic_id === clinic.id);
      const onlineFreeBookings = clinicTickets.filter((ticket) => {
        const payment = ticket.booking_payment_id ? paymentsById.get(ticket.booking_payment_id) : undefined;
        return ticketBookingType(ticket, payment) === 'online_free';
      }).length;
      const addWalkInBookings = clinicTickets.filter((ticket) => bookingType(ticket) === 'walk_in').length;
      const quickTokenBookings = clinicTickets.filter((ticket) => bookingType(ticket) === 'quick_token').length;
      const clinicPayments = selectedPaymentRows.filter((payment) => payment.clinic_id === clinic.id);
      const clinicCapturedOnlinePayments = clinicPayments.filter((payment) =>
        isCapturedOnlineBookingPayment(payment, ticketsByPaymentId.get(payment.id))
      );
      const onlinePaidAmount = sumMoney(clinicCapturedOnlinePayments, (payment) => amount(payment.booking_fee));
      const refundedAmount = filteredPayments
        .filter((payment) =>
          payment.clinic_id === clinic.id
          && eventInRange(payment.paid_at || payment.created_at, filters.selectedRange)
          && rawPaymentStatus(payment.status) === 'refunded'
          && paymentMatchesStatus('refunded', filters.paymentStatus)
        )
        .reduce((total, payment) => total + Math.round(amount(payment.booking_fee) * 100), 0) / 100;
      const walletCredits = walletCreditTickets.filter((ticket) => ticket.clinic_id === clinic.id).length;
      return {
        clinicId: clinic.id,
        clinicName: clinic.name,
        onlinePaidBookings: clinicCapturedOnlinePayments.length,
        onlineFreeBookings,
        addWalkInBookings,
        quickTokenBookings,
        offlineTotal: addWalkInBookings + quickTokenBookings,
        totalTokens: clinicTickets.length,
        collectedAmount: onlinePaidAmount,
        refundedAmount,
        walletCreditAdjustments: walletCredits,
      };
    });

  const selectedCapturedPayments = selectedPaymentRows.filter((payment) =>
    isCapturedOnlineBookingPayment(payment, ticketsByPaymentId.get(payment.id))
  );
  const onlineFreeBookings = selectedTickets.filter((ticket) => {
    const payment = ticket.booking_payment_id ? paymentsById.get(ticket.booking_payment_id) : undefined;
    return ticketBookingType(ticket, payment) === 'online_free';
  }).length;
  const selectedCollectedAmount = sumMoney(
    selectedCapturedPayments,
    (payment) => amount(payment.booking_fee)
  );
  const onlinePaidPatients = new Set(
    selectedCapturedPayments.map((payment) =>
      payment.patient_user_id || normalizedPhone(payment.phone_number) || payment.id
    )
  ).size;
  const addWalkInBookings = selectedTickets.filter((ticket) => bookingType(ticket) === 'walk_in').length;
  const quickTokenBookings = selectedTickets.filter((ticket) => bookingType(ticket) === 'quick_token').length;
  const offlineBookings = addWalkInBookings + quickTokenBookings;
  const onlineNonRazorpayRows = ledger.filter((entry) => entry.sourceMethodMismatch).length;

  const response = {
    filters: {
      period: filters.period,
      clinicId: filters.clinicId,
      paymentStatus: filters.paymentStatus,
      bookingType: filters.bookingType,
      from: params.get('from'),
      to: params.get('to'),
    },
    clinics: clinics.map(({ id, name }) => ({ id, name })),
    breakdown,
    ledger: visibleLedger.slice(0, 200).map((entry) => ({
      id: entry.id,
      patientName: entry.patientName,
      phone: entry.phone,
      clinic: entry.clinic,
      bookingType: entry.bookingType,
      amountPaid: entry.amountPaid,
      paymentMethod: entry.paymentMethod,
      paymentStatus: entry.paymentStatus,
      reference: entry.reference,
      timestamp: entry.timestamp,
      category: entry.category,
      sourceMethodMismatch: entry.sourceMethodMismatch,
      ticketId: entry.ticketId,
      invoiceNo: entry.invoiceNo,
      bookingPaymentId: entry.bookingPaymentId,
      razorpayOrderId: entry.razorpayOrderId,
      razorpayPaymentId: entry.razorpayPaymentId,
    })),
    ledgerTotal: visibleLedger.length,
    selectedSummary: {
      collectedAmount: selectedCollectedAmount,
      onlinePaidPatients,
      onlinePaidBookings: selectedCapturedPayments.length,
      onlineFreeBookings,
      onlineBookings: selectedTickets.filter((ticket) => bookingType(ticket) === 'online').length,
      addWalkInBookings,
      quickTokenBookings,
      offlineBookings,
      refundedAmount: selectedRefundedAmount,
      walletCreditAdjustments: walletCreditTickets.length,
      totalTokens: selectedTickets.length,
    },
    onlineNonRazorpayRows,
  };

  if (format !== 'csv') return { data: response, csv: null };
  const rows = [
    [
      'Clinic',
      'Online Paid bookings',
      'Online Free bookings',
      'Add Walk-in',
      'Quick Token booking',
      'Offline total',
      'Total tokens',
      'Collected amount (INR)',
      'Refunded amount (INR)',
      'Wallet-credit adjustments (tokens)',
    ],
    ...breakdown.map((row) => [
      row.clinicName,
      row.onlinePaidBookings,
      row.onlineFreeBookings,
      row.addWalkInBookings,
      row.quickTokenBookings,
      row.offlineTotal,
      row.totalTokens,
      row.collectedAmount.toFixed(2),
      row.refundedAmount.toFixed(2),
      row.walletCreditAdjustments,
    ]),
  ];
  const csv = rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
  return { data: response, csv };
}

function csvCell(value: string | number): string {
  const text = String(value);
  const safeText = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}
