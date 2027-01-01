'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { useRouter, useSearchParams } from 'next/navigation';
import type { User as SupabaseUser } from '@supabase/supabase-js';
import { patientSupabase } from '@/lib/supabase/patient-client';
import { establishAppSession } from '@/lib/auth-session-client';
import IndianCityField from '@/app/components/IndianCityField';
import LocationPicker, { type LocationSelection } from '@/app/components/LocationPicker';
import PrintableTokenSlip, { type PrintableReceiptDetails } from '@/app/components/PrintableTokenSlip';
import VerifiedPhoneEditor from '@/app/components/VerifiedPhoneEditor';
import PasswordInput from '@/app/components/PasswordInput';
import LogoutConfirmModal from '@/app/components/LogoutConfirmModal';
import CancelBookingModal from '@/app/book/components/CancelBookingModal';
import DeleteAccountModal from '@/app/book/components/DeleteAccountModal';
import ConfirmedTokenQueueSummary from '@/app/book/components/ConfirmedTokenQueueSummary';
import { PatientLanguageToggle, usePatientLocale } from '@/lib/i18n/patient-i18n';
import {
  formatPatientRoomLabel,
  translatePatientSpecialty,
  translatePatientScheduleText,
  translatePatientShiftName,
} from '@/lib/i18n/patient-messages';
import {
  isRazorpayOrderResponse,
  loadRazorpayCheckout,
} from '@/lib/razorpay-checkout';
import {
  getCanonicalIndianCity,
  matchesCanonicalIndianCity,
} from '@/lib/indian-cities';
import {
  formatCompactOpdSessions,
  formatDoctorSlotTiming,
  formatOpdSessions,
  getOpdSessions,
  getPreferredDoctorSlot,
  getDoctorSlotPhase,
  isPatientCancellationClosed,
  isDoctorSlotPastEnd,
  OpdSession,
} from '@/lib/opd-schedule';
import type { DoctorSlot } from '@/lib/types';
import { isValidPassword, PASSWORD_PATTERN, PASSWORD_REQUIREMENT } from '@/lib/password-policy';
import {
  isValidIndianMobileNumber,
  limitMobileIdentifierDigits,
  MOBILE_NUMBER_ERROR_MESSAGE,
  normalizeStoredMobileNumber,
  sanitizeMobileNumberInput,
} from '@/lib/mobile-number';
import { getClinicDateString, getClinicDateTimeParts } from '@/lib/clinic-day';
import { getBrowserLocation, type BrowserLocation } from '@/lib/browser-geolocation';
import {
  MAX_SELF_SERVICE_BOOKINGS_PER_DAY,
  MIN_SELF_SERVICE_BOOKINGS_PER_DAY,
} from '@/lib/opd-booking-limits';
import { 
  Search, 
  Stethoscope, 
  Building2, 
  Clock, 
  IndianRupee, 
  Ticket, 
  Bell,
  User, 
  Phone, 
  CheckCircle2, 
  XCircle, 
  AlertCircle, 
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  LoaderCircle,
  Printer,
  Users,
  Compass,
  Volume2,
  Star,
  Copy,
  Check,
  LogOut,
  Trash2,
  ChevronDown,
  History as HistoryIcon,
  UserRound,
  MapPin,
  CalendarDays,
  Settings,
} from 'lucide-react';

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isConfirmedTicket(value: unknown): value is ConfirmedTicket {
  return isObjectRecord(value)
    && typeof value.id === 'string'
    && typeof value.token_number === 'number'
    && typeof value.token_code === 'string'
    && typeof value.booking_date === 'string'
    && typeof value.slot_name === 'string'
    && typeof value.slot_start_time === 'string'
    && typeof value.slot_end_time === 'string'
    && typeof value.patient_name === 'string'
    && typeof value.phone === 'string'
    && typeof value.doctor_name === 'string'
    && typeof value.clinic_name === 'string'
    && typeof value.room_number === 'string'
    && typeof value.booking_amount === 'number'
    && typeof value.status === 'string';
}

interface DailyBookingQuotaStatus {
  max_bookings_per_day: number;
  remaining_bookings: number;
  limit_reached: boolean;
  error?: string;
}

function isDailyBookingQuotaStatus(value: unknown): value is DailyBookingQuotaStatus {
  if (!isObjectRecord(value)) return false;
  return typeof value.max_bookings_per_day === 'number'
    && Number.isInteger(value.max_bookings_per_day)
    && value.max_bookings_per_day >= MIN_SELF_SERVICE_BOOKINGS_PER_DAY
    && value.max_bookings_per_day <= MAX_SELF_SERVICE_BOOKINGS_PER_DAY
    && typeof value.remaining_bookings === 'number'
    && Number.isInteger(value.remaining_bookings)
    && value.remaining_bookings >= 0
    && value.remaining_bookings <= value.max_bookings_per_day
    && typeof value.limit_reached === 'boolean'
    && value.limit_reached === (value.remaining_bookings === 0)
    && (value.error === undefined || typeof value.error === 'string');
}

const PATIENT_GENDER_OPTIONS = ['female', 'male', 'other', 'prefer-not-to-say'] as const;

function getPatientProfileDetails(user: SupabaseUser | null) {
  const metadata = user?.user_metadata;
  const ageValue: unknown = metadata?.age;
  const ageNumber = typeof ageValue === 'number'
    ? ageValue
    : typeof ageValue === 'string' && ageValue.trim()
      ? Number(ageValue)
      : Number.NaN;
  const genderValue: unknown = metadata?.gender;
  const phoneValue: unknown = metadata?.phone;

  return {
    fullName: typeof metadata?.full_name === 'string' ? metadata.full_name : '',
    email: typeof user?.email === 'string' ? user.email : '',
    phone: normalizeStoredMobileNumber(
      typeof phoneValue === 'string'
        ? phoneValue
        : typeof user?.phone === 'string'
          ? user.phone
          : ''
    ),
    age: Number.isInteger(ageNumber) && ageNumber >= 0 && ageNumber <= 120
      ? String(ageNumber)
      : '',
    gender: typeof genderValue === 'string'
      && PATIENT_GENDER_OPTIONS.some((option) => option === genderValue)
      ? genderValue
      : '',
  };
}

function ScrollReveal({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const elementRef = useRef<HTMLDivElement>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;

    if (
      !('IntersectionObserver' in window)
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      element.classList.add('scroll-reveal-visible');
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setIsVisible(true);
        observer.unobserve(element);
      }
    }, { rootMargin: '0px 0px -24px 0px', threshold: 0.1 });

    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={elementRef}
      className={`scroll-reveal transition-all duration-300 ease-out motion-reduce:transition-none motion-reduce:translate-y-0 motion-reduce:opacity-100 ${
        isVisible ? 'scroll-reveal-visible translate-y-0 opacity-100' : 'translate-y-3 opacity-0'
      } ${className}`}
    >
      {children}
    </div>
  );
}

interface ClinicDirectoryRecord {
  id: string;
  name: string;
  city: string | null;
  address: string | null;
  location_latitude: number | null;
  location_longitude: number | null;
  is_listed?: boolean | null;
}

interface DepartmentDirectoryRecord {
  id: string;
  name: string;
}

interface DoctorDirectoryRecord {
  id: string;
  name: string | null;
  degree: string | null;
  designation: string | null;
  room_number: string | null;
  opd_shift: string | null;
  opd_timing: string | null;
  opd_sessions?: OpdSession[] | null;
  weekly_off_days?: string[] | null;
  opd_holiday_dates?: string[] | null;
  clinic_id: string | null;
  clinic_name: string | null;
  department_id: string | null;
  opd_status?: string | null;
  broadcast_message?: string | null;
  rating?: number | null;
  is_listed?: boolean | null;
}

interface PublicDoctorMetric {
  doctor_id: string | null;
  waiting_count: number;
  average_rating: number | null;
}

interface TrackedDoctorDetails {
  name?: string | null;
  room_number?: string | null;
  clinic_name?: string | null;
}

interface TrackedDoctorStatus {
  id: string;
  opd_status?: string | null;
  broadcast_message?: string | null;
}

function formatDoctorRating(rating: number): string {
  const clampedRating = Math.max(0, Math.min(5, rating));
  const roundedRating = Number(clampedRating.toFixed(1));
  return roundedRating === 5 ? '5' : roundedRating.toFixed(1);
}

const DOCTOR_CARD_STATUS_BANNER_CLASS =
  'mt-3 flex min-h-[40px] items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold leading-4 text-amber-800';

interface DoctorDirectoryItem {
  id: string;
  name: string;
  degree: string | null;
  designation: string | null;
  room_number: string;
  opd_shift: string;
  opd_timing: string;
  opd_sessions: OpdSession[];
  slots: DoctorSlot[];
  weekly_off_days: string[];
  opd_holiday_dates: string[];
  clinic_id: string;
  clinic_name: string;
  clinic_city: string;
  clinic_address: string;
  clinic_latitude: number | null;
  clinic_longitude: number | null;
  department_id: string | null;
  department_name: string;
  waiting_count?: number;
  opd_status?: string;
  broadcast_message?: string | null;
  rating: number;
  is_listed: boolean;
}

function isBookingSlotUnavailable(
  doctor: DoctorDirectoryItem,
  slot: DoctorSlot,
  bookingDate: string,
  currentTime: Date,
  onlineBookingPausedShifts: readonly string[] = []
) {
  const clinicClosed = doctor.opd_holiday_dates.includes(bookingDate)
    || doctor.weekly_off_days.includes(getWeekdayForClinicDate(bookingDate));
  return clinicClosed
    || isDoctorSlotPastEnd(slot, bookingDate, currentTime)
    || doctor.opd_status === 'PAUSED'
    || onlineBookingPausedShifts.includes(slot.slot_name);
}

interface ConfirmedTicket {
  id: string;
  patient_user_id?: string | null;
  token_number: number;
  token_code: string;
  booking_date: string;
  slot_name: string;
  slot_start_time: string;
  slot_end_time: string;
  patient_name: string;
  phone: string;
  doctor_name: string;
  clinic_name: string;
  room_number: string;
  booking_amount: number;
  status: string;
  created_at?: string;
  doctor_id?: string;
  slot_id?: string;
  priority?: string;
  rating?: number | null;
  rating_comment?: string | null;
}

interface SharedTrackingSnapshot {
  ticket: {
    id: string;
    doctor_id: string | null;
    token_number: number;
    token_code: string;
    booking_date: string;
    slot_name: string;
    slot_start_time: string;
    slot_end_time: string;
    patient_name: string;
    status: string;
    priority: string;
    created_at: string;
    doctor_name: string;
    room_number: string;
    clinic_name: string;
  };
  now_serving_token: string | null;
  patients_ahead: number;
  estimated_wait: string | null;
}

function isSharedTrackingSnapshot(value: unknown): value is SharedTrackingSnapshot {
  if (!isObjectRecord(value) || !isObjectRecord(value.ticket)) return false;
  const ticket = value.ticket;
  return typeof ticket.id === 'string'
    && (typeof ticket.doctor_id === 'string' || ticket.doctor_id === null)
    && typeof ticket.token_number === 'number'
    && typeof ticket.token_code === 'string'
    && typeof ticket.booking_date === 'string'
    && typeof ticket.slot_name === 'string'
    && typeof ticket.slot_start_time === 'string'
    && typeof ticket.slot_end_time === 'string'
    && typeof ticket.patient_name === 'string'
    && typeof ticket.status === 'string'
    && typeof ticket.priority === 'string'
    && typeof ticket.created_at === 'string'
    && typeof ticket.doctor_name === 'string'
    && typeof ticket.room_number === 'string'
    && typeof ticket.clinic_name === 'string'
    && (typeof value.now_serving_token === 'string' || value.now_serving_token === null)
    && typeof value.patients_ahead === 'number'
    && (typeof value.estimated_wait === 'string' || value.estimated_wait === null);
}

function getTerminalSharedTrackingSnapshot(value: unknown): SharedTrackingSnapshot | null {
  if (!isObjectRecord(value) || !isObjectRecord(value.ticket)) return null;
  const ticket = value.ticket;
  if (
    (ticket.status !== 'cancelled' && ticket.status !== 'expired')
    || typeof ticket.id !== 'string'
    || typeof ticket.token_code !== 'string'
    || typeof ticket.booking_date !== 'string'
    || typeof ticket.patient_name !== 'string'
  ) {
    return null;
  }

  const tokenNumber = typeof ticket.token_number === 'number' && Number.isFinite(ticket.token_number)
    ? ticket.token_number
    : Number.parseInt(ticket.token_code.match(/\d+$/)?.[0] || '0', 10);

  return {
    ticket: {
      id: ticket.id,
      doctor_id: typeof ticket.doctor_id === 'string' ? ticket.doctor_id : null,
      token_number: Number.isFinite(tokenNumber) ? tokenNumber : 0,
      token_code: ticket.token_code,
      booking_date: ticket.booking_date,
      slot_name: typeof ticket.slot_name === 'string' ? ticket.slot_name : 'OPD',
      slot_start_time: typeof ticket.slot_start_time === 'string' ? ticket.slot_start_time : '',
      slot_end_time: typeof ticket.slot_end_time === 'string' ? ticket.slot_end_time : '',
      patient_name: ticket.patient_name,
      status: ticket.status,
      priority: typeof ticket.priority === 'string' ? ticket.priority : 'normal',
      created_at: typeof ticket.created_at === 'string' ? ticket.created_at : '',
      doctor_name: typeof ticket.doctor_name === 'string' ? ticket.doctor_name : 'Doctor',
      room_number: typeof ticket.room_number === 'string' ? ticket.room_number : 'Room 1',
      clinic_name: typeof ticket.clinic_name === 'string' ? ticket.clinic_name : 'Care Clinic',
    },
    now_serving_token: typeof value.now_serving_token === 'string' ? value.now_serving_token : null,
    patients_ahead: typeof value.patients_ahead === 'number' && Number.isFinite(value.patients_ahead)
      ? value.patients_ahead
      : 0,
    estimated_wait: typeof value.estimated_wait === 'string' ? value.estimated_wait : null,
  };
}

function toSharedConfirmedTicket(snapshot: SharedTrackingSnapshot): ConfirmedTicket {
  return {
    id: snapshot.ticket.id,
    token_number: snapshot.ticket.token_number,
    token_code: snapshot.ticket.token_code,
    booking_date: snapshot.ticket.booking_date,
    slot_name: snapshot.ticket.slot_name,
    slot_start_time: snapshot.ticket.slot_start_time,
    slot_end_time: snapshot.ticket.slot_end_time,
    patient_name: snapshot.ticket.patient_name,
    phone: '',
    doctor_name: snapshot.ticket.doctor_name,
    clinic_name: snapshot.ticket.clinic_name,
    room_number: snapshot.ticket.room_number,
    booking_amount: 0,
    status: snapshot.ticket.status,
    priority: snapshot.ticket.priority,
    created_at: snapshot.ticket.created_at,
    doctor_id: snapshot.ticket.doctor_id || undefined,
  };
}

interface HistoryDoctorSlotDetails {
  slot_name: string;
  start_time: string;
  end_time: string;
}

interface PatientHistoryTicket {
  id: string;
  token_number: number;
  token_code: string;
  booking_date: string;
  patient_name: string;
  phone_number: string | null;
  status: string;
  created_at: string;
  doctor_id: string | null;
  booking_fee_paid: number | string | null;
  booking_payment_id: string | null;
  wallet_credit_used: boolean | null;
  invoice_no: string | null;
  cancellation_free_token_credited_at: string | null;
  doctors: TrackedDoctorDetails | TrackedDoctorDetails[] | null;
  doctor_slots: HistoryDoctorSlotDetails | HistoryDoctorSlotDetails[] | null;
}

interface PatientHistorySlipPreview {
  ticket: PatientHistoryTicket;
  status: 'loading' | 'ready' | 'error';
  receipt: PrintableReceiptDetails | null;
  message: string;
  printedAt: string;
}

function BookingHistoryDetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[minmax(5.5rem,0.8fr)_minmax(0,1.2fr)] gap-3 border-b border-slate-100 py-2.5 last:border-b-0">
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="break-words text-right text-xs font-semibold text-slate-900">{value || '—'}</dd>
    </div>
  );
}

interface PatientAccountProfile {
  referral_code: string | null;
  free_tokens_balance: number;
}

interface VerifiedBookingTicket {
  id: string;
  token_number: number;
  token_code: string;
  slot_id: string;
  booking_date: string;
  patient_name: string;
  phone_number: string | null;
  status: string;
  created_at: string;
  doctor_id: string | null;
  booking_fee_paid: number | string | null;
}

type PaymentReceiptState =
  | { ticketId: string; status: 'ready'; receipt: PrintableReceiptDetails }
  | { ticketId: string; status: 'error'; message: string };

function isPrintableReceiptDetails(value: unknown): value is PrintableReceiptDetails {
  if (!isObjectRecord(value)) return false;
  if (value.kind === 'free') return true;
  return value.kind === 'paid'
    && typeof value.invoice_no === 'string'
    && value.invoice_no.length > 0
    && typeof value.razorpay_payment_id === 'string'
    && value.razorpay_payment_id.length > 0
    && typeof value.amount_paid === 'number'
    && Number.isFinite(value.amount_paid)
    && value.amount_paid > 0
    && typeof value.paid_at === 'string'
    && !Number.isNaN(Date.parse(value.paid_at));
}

function hasOriginalPaymentEvidence(
  ticket: Pick<PatientHistoryTicket, 'booking_fee_paid' | 'booking_payment_id' | 'invoice_no'>,
  receipt?: PrintableReceiptDetails | null
) {
  return receipt?.kind === 'paid'
    || Boolean(
      ticket.invoice_no
      || ticket.booking_payment_id
      || Number(ticket.booking_fee_paid ?? 0) > 0
    );
}

function printWithDocumentTitle(isPaidReceipt: boolean) {
  const originalTitle = document.title;
  document.title = isPaidReceipt
    ? 'MediQueue — Payment Receipt'
    : 'MediQueue — Token Slip';
  window.addEventListener('afterprint', () => {
    document.title = originalTitle;
  }, { once: true });
  window.setTimeout(() => window.print(), 0);
}

function isVerifiedBookingTicket(value: unknown): value is VerifiedBookingTicket {
  if (!isObjectRecord(value)) return false;
  return typeof value.id === 'string'
    && typeof value.token_number === 'number'
    && typeof value.token_code === 'string'
    && typeof value.slot_id === 'string'
    && typeof value.booking_date === 'string'
    && typeof value.patient_name === 'string'
    && (typeof value.phone_number === 'string' || value.phone_number === null)
    && typeof value.status === 'string'
    && typeof value.created_at === 'string'
    && (typeof value.doctor_id === 'string' || value.doctor_id === null)
    && (
      typeof value.booking_fee_paid === 'number'
      || typeof value.booking_fee_paid === 'string'
      || value.booking_fee_paid === null
    );
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return fallback;
}

function formatAccountPurgeDate(value: string): string {
  return new Date(value).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

async function fetchSharedTrackingSnapshot(credential: string): Promise<SharedTrackingSnapshot> {
  const separator = credential.indexOf('.');
  if (separator <= 0) throw new Error('This shared tracking link is invalid.');
  const ticketId = credential.slice(0, separator);
  const signature = credential.slice(separator + 1);
  const query = new URLSearchParams({ ticket_id: ticketId, signature });
  const response = await fetch(`/api/public/tickets/track?${query.toString()}`, { cache: 'no-store' });
  const result: unknown = await response.json();
  if (!response.ok) {
    const message = isObjectRecord(result) && typeof result.error === 'string'
      ? result.error
      : 'Unable to load this shared token.';
    throw new Error(message);
  }
  const snapshot = isSharedTrackingSnapshot(result)
    ? result
    : getTerminalSharedTrackingSnapshot(result);
  if (!snapshot) {
    throw new Error('The shared token response was invalid.');
  }
  return snapshot;
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PATIENT_CALL_ALERTS_DISABLED_STORAGE_KEY = 'opd-queue-call-alerts-disabled';

function getPatientCallAlertsDisabledStorageKey(userId: string): string {
  return `${PATIENT_CALL_ALERTS_DISABLED_STORAGE_KEY}:${userId}`;
}

function urlBase64ToUint8Array(value: string): ArrayBuffer {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let index = 0; index < rawData.length; index += 1) {
    output[index] = rawData.charCodeAt(index);
  }
  return output.buffer;
}

function pushSubscriptionMatchesVapidKey(subscription: PushSubscription, publicKey: string): boolean {
  const subscribedKey = subscription.options.applicationServerKey;
  if (!subscribedKey) return false;

  const expectedKey = new Uint8Array(urlBase64ToUint8Array(publicKey));
  const actualKey = new Uint8Array(subscribedKey);
  return expectedKey.length === actualKey.length
    && expectedKey.every((value, index) => value === actualKey[index]);
}

function getDoctorClosureReason(
  doctor: Pick<DoctorDirectoryItem, 'weekly_off_days' | 'opd_holiday_dates'>,
  date = new Date()
): string | null {
  const dateString = getClinicDateString(date);
  if (doctor.opd_holiday_dates.includes(dateString)) return 'Holiday';

  const weekday = WEEKDAY_NAMES[getClinicDateTimeParts(date).weekday];
  return doctor.weekly_off_days.includes(weekday) ? `${weekday} off` : null;
}

function isWithinOpdSession(session: OpdSession, date: Date): boolean {
  const { hour, minute } = getClinicDateTimeParts(date);
  const currentMinutes = hour * 60 + minute;
  const [startHour, startMinute] = session.start_time.split(':').map(Number);
  const [endHour, endMinute] = session.end_time.split(':').map(Number);
  const startMinutes = startHour * 60 + startMinute;
  const endMinutes = endHour * 60 + endMinute;

  if (session.shift === 'Night' && endMinutes < startMinutes) {
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }

  return currentMinutes >= startMinutes && currentMinutes < endMinutes;
}

function isDoctorOpdActive(doctor: DoctorDirectoryItem, date: Date): boolean {
  return !getDoctorClosureReason(doctor, date)
    && doctor.opd_status !== 'PAUSED'
    && doctor.opd_sessions.some((session) => isWithinOpdSession(session, date));
}

function getWeekdayForClinicDate(dateValue: string): string {
  const [year, month, day] = dateValue.split('-').map(Number);
  return WEEKDAY_NAMES[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

function formatPatientScheduleText(locale: 'en' | 'hi', schedule: string): string {
  return translatePatientScheduleText(locale, schedule);
}

function formatRoomLabel(roomNumber: string | null | undefined, locale: 'en' | 'hi'): string {
  const room = roomNumber?.trim() || '1';
  return formatPatientRoomLabel(locale, room);
}

function formatPatientTicketStatus(
  status: string,
  translate: (message: string) => string
): string {
  const normalizedStatus = status.toLowerCase().replace(/[-_]/g, ' ');
  const message = normalizedStatus === 'in progress' || normalizedStatus === 'in consultation'
    ? 'In consultation'
    : normalizedStatus === 'your turn'
      ? 'Your turn'
      : normalizedStatus;
  return translate(message);
}

function translatePatientClosureReason(
  reason: string,
  translate: (message: string) => string
): string {
  if (reason === 'Holiday') return translate('Holiday');
  const weekdayOff = reason.match(/^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday) off$/);
  return weekdayOff
    ? `${translate(weekdayOff[1])} ${translate('off')}`
    : translate(reason);
}

function DoctorBookingDirectoryContent() {
  const { locale, t } = usePatientLocale();
  const patientLocaleRef = useRef(locale);
  patientLocaleRef.current = locale;
  const previousPatientLocaleRef = useRef(locale);
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlClinicId = searchParams?.get('clinic_id') || null;
  const urlDoctorId = searchParams?.get('doctor_id') || null;
  const bookingSource = ['clinic_qr_walkin', 'walkin_qr'].includes(searchParams?.get('booking_source') || '')
    ? 'clinic_qr_walkin'
    : 'patient_online';
  const isClinicQrBooking = bookingSource === 'clinic_qr_walkin';
  const urlTrackingCredential = searchParams?.get('ticket_id') || null;
  const credentialSeparator = urlTrackingCredential?.indexOf('.') ?? -1;
  const urlTicketId = urlTrackingCredential
    ? credentialSeparator >= 0
      ? urlTrackingCredential.slice(0, credentialSeparator)
      : urlTrackingCredential
    : null;
  const urlTicketSignature = credentialSeparator >= 0
    ? urlTrackingCredential?.slice(credentialSeparator + 1) || ''
    : null;
  // Tabs: 'DIRECTORY' or 'TRACKER'
  const [activeTab, setActiveTab] = useState<'DIRECTORY' | 'TRACKER'>(
    () => searchParams?.get('ticket_id') ? 'TRACKER' : 'DIRECTORY'
  );

  const [doctors, setDoctors] = useState<DoctorDirectoryItem[]>([]);
  const [onlineBookingPausedShifts, setOnlineBookingPausedShifts] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(true);
  const [directoryRefreshKey, setDirectoryRefreshKey] = useState(0);
  const [queueRefreshFailed, setQueueRefreshFailed] = useState(false);
  const [scheduleUpdateToast, setScheduleUpdateToast] = useState('');
  const scheduleSnapshotRef = useRef<Map<string, string> | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [locationSelection, setLocationSelection] = useState<LocationSelection>({
    city: null,
    coordinates: null,
  });
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const [canonicalSearchCity, setCanonicalSearchCity] = useState<{
    query: string;
    city: string | null;
  } | null>(null);
  const [scheduleTooltip, setScheduleTooltip] = useState<{
    id: string;
    text: string;
    left: number;
    top: number;
    above: boolean;
  } | null>(null);

  // Selected doctor for booking modal
  const [selectedDoctor, setSelectedDoctor] = useState<DoctorDirectoryItem | null>(null);
  const [detailsDoctor, setDetailsDoctor] = useState<DoctorDirectoryItem | null>(null);
  const [bookingModalPortalTarget, setBookingModalPortalTarget] = useState<HTMLDivElement | null>(null);
  
  // Form fields for new booking
  const [patientName, setPatientName] = useState('');
  const [patientEmail, setPatientEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [patientAge, setPatientAge] = useState('');
  const [patientGender, setPatientGender] = useState('');
  const bookingDate = getClinicDateString(currentTime);
  const [selectedSlotId, setSelectedSlotId] = useState('');
  const selectedBookingSlot = selectedDoctor?.slots.find(
    (slot) => slot.id === selectedSlotId && slot.is_active
  ) || null;
  const selectedDoctorPausedShifts = selectedDoctor
    ? onlineBookingPausedShifts[selectedDoctor.id] || []
    : [];
  const isSelectedBookingSlotOnlinePaused = Boolean(
    selectedBookingSlot && selectedDoctorPausedShifts.includes(selectedBookingSlot.slot_name)
  );
  const isSelectedBookingSlotPastEnd = Boolean(
    selectedBookingSlot
    && isDoctorSlotPastEnd(selectedBookingSlot, bookingDate, currentTime)
  );
  const noAvailableBookingSlots = Boolean(
    selectedDoctor
    && selectedDoctor.slots.length > 0
    && selectedDoctor.slots.every((slot) =>
      isBookingSlotUnavailable(
        selectedDoctor,
        slot,
        bookingDate,
        currentTime,
        onlineBookingPausedShifts[selectedDoctor.id] || []
      )
    )
  );
  const isSelectedBookingSlotUnavailable = !selectedBookingSlot
    || Boolean(selectedDoctor && isBookingSlotUnavailable(
      selectedDoctor,
      selectedBookingSlot,
      bookingDate,
      currentTime,
      selectedDoctorPausedShifts
    ));
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [qrLocationStatus, setQrLocationStatus] = useState<'idle' | 'checking' | 'verified' | 'unavailable'>('idle');
  const [qrLocationRetryCount, setQrLocationRetryCount] = useState(0);
  const qrLocationRef = useRef<{ location: BrowserLocation; fetchedAt: number } | null>(null);
  const qrLocationRequestRef = useRef<Promise<BrowserLocation> | null>(null);
  const getQrLocation = useCallback(() => {
    const cached = qrLocationRef.current;
    if (cached && Date.now() - cached.fetchedAt < 30_000) {
      return Promise.resolve(cached.location);
    }
    if (qrLocationRequestRef.current) return qrLocationRequestRef.current;

    const request = getBrowserLocation()
      .then((location) => {
        qrLocationRef.current = { location, fetchedAt: Date.now() };
        return location;
      })
      .finally(() => {
        qrLocationRequestRef.current = null;
      });
    qrLocationRequestRef.current = request;
    return request;
  }, []);

  // Patient authentication
  const [currentUser, setCurrentUser] = useState<SupabaseUser | null>(null);
  const [maxSelfServiceBookingsPerDay, setMaxSelfServiceBookingsPerDay] = useState<number | null>(null);
  const [remainingSelfServiceBookingsPerDay, setRemainingSelfServiceBookingsPerDay] = useState<number | null>(null);
  const [dailyBookingStatusLoading, setDailyBookingStatusLoading] = useState(false);
  const [dailyBookingStatusError, setDailyBookingStatusError] = useState(false);
  const isBookingView = Boolean(selectedDoctor && currentUser);
  const [authReady, setAuthReady] = useState(false);
  const authFlowInProgressRef = useRef(false);
  const [patientAccountProfile, setPatientAccountProfile] = useState<PatientAccountProfile | null>(null);
  const [patientAccountProfileLoading, setPatientAccountProfileLoading] = useState(false);
  const [patientAccountProfileError, setPatientAccountProfileError] = useState('');
  const [referralCopyMessage, setReferralCopyMessage] = useState('');
  const [referralSystemEnabled, setReferralSystemEnabled] = useState<boolean | null>(null);
  const [globalFreeModeEnabled, setGlobalFreeModeEnabled] = useState<boolean | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const [showPatientResetForm, setShowPatientResetForm] = useState(false);
  const [authIdentifier, setAuthIdentifier] = useState('');
  const [patientOtp, setPatientOtp] = useState('');
  const [patientOtpSent, setPatientOtpSent] = useState(false);
  const [patientOtpPurpose, setPatientOtpPurpose] = useState<'registration' | 'password_reset' | null>(null);
  const [patientOtpCooldownUntilByPhone, setPatientOtpCooldownUntilByPhone] = useState<Record<string, number>>({});
  const [patientOtpCooldownNow, setPatientOtpCooldownNow] = useState(() => Date.now());
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [rememberPatient, setRememberPatient] = useState(false);
  const [resetPhone, setResetPhone] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [patientReferralCode, setPatientReferralCode] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authNotice, setAuthNotice] = useState('');
  const [patientAccountToast, setPatientAccountToast] = useState('');
  const [patientOtpScheduledDeletionAt, setPatientOtpScheduledDeletionAt] = useState<string | null>(null);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [showPatientSettingsModal, setShowPatientSettingsModal] = useState(false);
  const [patientSettingsName, setPatientSettingsName] = useState('');
  const [patientSettingsEmail, setPatientSettingsEmail] = useState('');
  const [patientSettingsAge, setPatientSettingsAge] = useState('');
  const [patientSettingsGender, setPatientSettingsGender] = useState('');
  const [patientSettingsSaving, setPatientSettingsSaving] = useState(false);
  const [patientSettingsError, setPatientSettingsError] = useState('');
  const [patientSettingsMessage, setPatientSettingsMessage] = useState('');
  const [showPatientLogoutConfirmation, setShowPatientLogoutConfirmation] = useState(false);
  const [showPatientDeleteConfirmation, setShowPatientDeleteConfirmation] = useState(false);
  const [patientDeleteLoading, setPatientDeleteLoading] = useState(false);
  const [patientDeleteError, setPatientDeleteError] = useState('');
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const bookingProfileSourceDoctorRef = useRef<string | null>(null);
  const patientAccountProfileUserIdRef = useRef<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [historyTickets, setHistoryTickets] = useState<PatientHistoryTicket[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [selectedHistoryTicket, setSelectedHistoryTicket] = useState<PatientHistoryTicket | null>(null);
  const [historySlipPreview, setHistorySlipPreview] = useState<PatientHistorySlipPreview | null>(null);
  const [showHistorySlipPreview, setShowHistorySlipPreview] = useState(false);
  const [confirmedTicket, setConfirmedTicket] = useState<ConfirmedTicket | null>(null);
  const [paymentReceiptState, setPaymentReceiptState] = useState<PaymentReceiptState | null>(null);
  const [printGeneratedAt, setPrintGeneratedAt] = useState('');
  const [isSharedTicketViewer, setIsSharedTicketViewer] = useState(false);
  const [sharedTrackingCredential, setSharedTrackingCredential] = useState<string | null>(null);
  const [copyTrackingLinkLoading, setCopyTrackingLinkLoading] = useState(false);
  const [copyTrackingLinkMessage, setCopyTrackingLinkMessage] = useState('');
  const [trackedDoctor, setTrackedDoctor] = useState<TrackedDoctorStatus | null>(null);
  const [cancelLoading, setCancelLoading] = useState(false);
  const [showCancelBookingModal, setShowCancelBookingModal] = useState(false);
  const [cancelBookingError, setCancelBookingError] = useState('');
  const [cancelBookingSucceeded, setCancelBookingSucceeded] = useState(false);
  const [callAlertMessage, setCallAlertMessage] = useState('');
  const [callAlertLoading, setCallAlertLoading] = useState(false);
  const autoCallAlertPromptedUsersRef = useRef(new Set<string>());
  const [nowServingToken, setNowServingToken] = useState<string | null>(null);
  const [patientsAhead, setPatientsAhead] = useState<number>(0);
  const [liveEstimatedWait, setLiveEstimatedWait] = useState<string | null>(null);
  const [waitTimeUnavailable, setWaitTimeUnavailable] = useState(false);
  const [trackerTickets, setTrackerTickets] = useState<ConfirmedTicket[]>([]);
  const [expandedTrackerTicketId, setExpandedTrackerTicketId] = useState<string | null>(null);
  const [expandedConfirmedTicketId, setExpandedConfirmedTicketId] = useState<string | null>(null);
  const [patientsAheadByTicketId, setPatientsAheadByTicketId] = useState<Record<string, number>>({});
  const [trackerLoading, setTrackerLoading] = useState(() => urlTicketSignature !== null);
  const [trackerError, setTrackerError] = useState('');
  const trackerRequestRef = useRef(0);
  const linkedTrackingRequestRef = useRef(0);
  const dismissedTrackingCredentialRef = useRef<string | null>(null);
  const [patientRating, setPatientRating] = useState(0);
  const [patientFeedbackComment, setPatientFeedbackComment] = useState('');
  const [ratingSaving, setRatingSaving] = useState(false);
  const [ratingMessage, setRatingMessage] = useState('');
  const [feedbackToast, setFeedbackToast] = useState('');
  const receiptTicketId = confirmedTicket?.id ?? null;
  const receiptTicketAmount = confirmedTicket?.booking_amount ?? 0;
  const receiptTicketOwnerId = confirmedTicket?.patient_user_id ?? null;
  const receiptCurrentUserId = currentUser?.id ?? null;
  const isTrackingTicketView = Boolean(
    confirmedTicket
    || (
      urlTrackingCredential
      && dismissedTrackingCredentialRef.current !== urlTrackingCredential
    )
  );

  useEffect(() => {
    if (
      !receiptTicketId
      || receiptTicketAmount <= 0
      || isSharedTicketViewer
    ) {
      return;
    }

    const ticketId = receiptTicketId;
    let isActive = true;

    async function loadPaymentReceipt() {
      try {
        const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (!session) throw new Error('Your session has expired. Sign in again to print the payment receipt.');
        if (!receiptCurrentUserId || receiptCurrentUserId !== receiptTicketOwnerId) {
          throw new Error('Sign in with the booking account to print the payment receipt.');
        }

        const response = await fetch(
          `/api/patient/bookings/${encodeURIComponent(ticketId)}/receipt`,
          {
            headers: { authorization: `Bearer ${session.access_token}` },
            cache: 'no-store',
          }
        );
        const result: unknown = await response.json();
        if (!response.ok) {
          const message = isObjectRecord(result) && typeof result.error === 'string'
            ? result.error
            : 'Unable to load the payment receipt.';
          throw new Error(message);
        }
        if (!isObjectRecord(result) || !isPrintableReceiptDetails(result.receipt)) {
          throw new Error('The payment receipt response was invalid.');
        }
        if (isActive) {
          setPaymentReceiptState({
            ticketId,
            status: 'ready',
            receipt: result.receipt,
          });
        }
      } catch (error) {
        if (isActive) {
          setPaymentReceiptState({
            ticketId,
            status: 'error',
            message: error instanceof Error ? error.message : 'Unable to load the payment receipt.',
          });
        }
      }
    }

    void loadPaymentReceipt();
    return () => {
      isActive = false;
    };
  }, [
    receiptCurrentUserId,
    isSharedTicketViewer,
    receiptTicketAmount,
    receiptTicketId,
    receiptTicketOwnerId,
  ]);
  const [feedbackDismissedTicketIds, setFeedbackDismissedTicketIds] = useState<Record<string, true>>({});
  const feedbackToastTimeoutRef = useRef<number | null>(null);
  const [callAlertPreference, setCallAlertPreference] = useState<{ userId: string; enabled: boolean } | null>(null);

  const pushPortalHistoryView = (
    view: 'doctor-details' | 'booking' | 'tracker' | 'receipt' | 'history' | 'history-details' | 'history-slip',
    payload?: unknown
  ) => {
    const currentState = window.history.state && typeof window.history.state === 'object'
      ? window.history.state
      : {};
    window.history.pushState(
      { ...currentState, mediQueueView: view, mediQueuePayload: payload },
      '',
      window.location.href
    );
  };

  const closePortalHistoryView = (view: string, fallback: () => void) => {
    const state = window.history.state as { mediQueueView?: unknown } | null;
    if (state?.mediQueueView === view) window.history.back();
    else fallback();
  };

  const closePatientHistory = () => {
    const state = window.history.state as { mediQueueView?: unknown } | null;
    const backSteps = state?.mediQueueView === 'history-slip'
      ? 3
      : state?.mediQueueView === 'history-details'
        ? 2
        : state?.mediQueueView === 'history'
          ? 1
          : 0;
    if (backSteps > 0) {
      window.history.go(-backSteps);
      return;
    }
    setShowHistory(false);
    setSelectedHistoryTicket(null);
    setHistorySlipPreview(null);
    setShowHistorySlipPreview(false);
  };

  useEffect(() => {
    const handleBackDismiss = () => {
      const dialogs = Array.from(
        document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')
      ).filter((dialog) => dialog.dataset.rootBackLogout !== 'true');
      const topDialog = dialogs[dialogs.length - 1];
      const label = topDialog?.getAttribute('aria-labelledby');

      switch (label) {
        case 'patient-feedback-title':
          setFeedbackDismissedTicketIds((current) => confirmedTicket
            ? { ...current, [confirmedTicket.id]: true }
            : current);
          setRatingMessage('');
          break;
        case 'doctor-modal-title':
          setSelectedDoctor(null);
          setDetailsDoctor(null);
          setSelectedSlotId('');
          setErrorMsg('');
          bookingProfileSourceDoctorRef.current = null;
          break;
        case 'patient-history-slip-title':
          setShowHistorySlipPreview(false);
          break;
        case 'patient-auth-title':
          setShowAuthModal(false);
          setSelectedDoctor(null);
          break;
        case 'patient-settings-title':
          if (!patientSettingsSaving) setShowPatientSettingsModal(false);
          break;
        case 'cancel-booking-confirmation-title':
          setShowCancelBookingModal(false);
          break;
        case 'patient-delete-confirmation-title':
          setShowPatientDeleteConfirmation(false);
          setPatientDeleteError('');
          break;
        default:
          if (topDialog?.dataset.logoutConfirmation === 'true') {
            setShowPatientLogoutConfirmation(false);
            setAuthError('');
          }
      }
    };

    const handlePopState = (event: PopStateEvent) => {
      const state = isObjectRecord(event.state) ? event.state : {};
      const view = state.mediQueueView;
      const payload = state.mediQueuePayload;

      if (view === 'doctor-details') {
        setSelectedDoctor(null);
        setConfirmedTicket(null);
        setShowHistory(false);
        return;
      }
      if (view === 'booking') {
        setConfirmedTicket(null);
        setShowHistory(false);
        if (isObjectRecord(payload) && typeof payload.doctorId === 'string') {
          const doctor = doctors.find((item) => item.id === payload.doctorId);
          if (doctor) setSelectedDoctor(doctor);
        }
        return;
      }
      if (view === 'tracker') {
        setConfirmedTicket(null);
        setActiveTab('TRACKER');
        setShowHistory(false);
        return;
      }
      if (view === 'receipt') {
        setShowHistory(false);
        if (isObjectRecord(payload) && isConfirmedTicket(payload.ticket)) {
          setConfirmedTicket(payload.ticket);
        }
        return;
      }
      if (view === 'history') {
        setShowHistory(true);
        setSelectedHistoryTicket(null);
        setHistorySlipPreview(null);
        setShowHistorySlipPreview(false);
        return;
      }
      if (view === 'history-details') {
        setShowHistory(true);
        if (isObjectRecord(payload) && typeof payload.ticketId === 'string') {
          setSelectedHistoryTicket(historyTickets.find((ticket) => ticket.id === payload.ticketId) ?? null);
        }
        setShowHistorySlipPreview(false);
        return;
      }
      if (view === 'history-slip') {
        setShowHistory(true);
        if (isObjectRecord(payload) && typeof payload.ticketId === 'string') {
          setSelectedHistoryTicket(historyTickets.find((ticket) => ticket.id === payload.ticketId) ?? null);
        }
        setShowHistorySlipPreview(true);
        return;
      }

      setShowHistory(false);
      setSelectedHistoryTicket(null);
      setHistorySlipPreview(null);
      setShowHistorySlipPreview(false);
      setConfirmedTicket(null);
      setSelectedDoctor(null);
      setDetailsDoctor(null);
      setShowAuthModal(false);
    };

    window.addEventListener('mediqueue:back', handleBackDismiss);
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('mediqueue:back', handleBackDismiss);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [confirmedTicket, doctors, historyTickets, patientSettingsSaving]);

  useEffect(() => {
    if (!Object.values(patientOtpCooldownUntilByPhone).some((expiresAt) => expiresAt > patientOtpCooldownNow)) {
      return;
    }

    const timer = window.setTimeout(() => setPatientOtpCooldownNow(Date.now()), 1000);
    return () => window.clearTimeout(timer);
  }, [patientOtpCooldownUntilByPhone, patientOtpCooldownNow]);

  const rememberPatientOtpCooldown = (phoneNumber: string, seconds: number) => {
    const phoneDigits = phoneNumber.replace(/\D/g, '');
    if (!phoneDigits || !Number.isFinite(seconds) || seconds <= 0) return;

    setPatientOtpCooldownUntilByPhone((current) => ({
      ...current,
      [phoneDigits]: Date.now() + Math.ceil(seconds) * 1000,
    }));
    setPatientOtpCooldownNow(Date.now());
  };

  const getPatientOtpCooldownSeconds = (phoneNumber: string) => {
    const phoneDigits = phoneNumber.replace(/\D/g, '');
    const expiresAt = patientOtpCooldownUntilByPhone[phoneDigits] ?? 0;
    return Math.max(0, Math.ceil((expiresAt - patientOtpCooldownNow) / 1000));
  };

  const activePatientOtpPhone = patientOtpPurpose === 'password_reset' || showPatientResetForm
    ? resetPhone
    : phone;
  const activePatientOtpCooldownSeconds = getPatientOtpCooldownSeconds(activePatientOtpPhone);

  const patientLoginEmail = authIdentifier.trim();
  const patientPhoneDigits = authIdentifier.replace(/\D/g, '');
  const isPatientEmail = patientLoginEmail.includes('@');
  const isPatientPhoneInput =
    !isPatientEmail &&
    patientPhoneDigits.length > 0 &&
    /^\+?[\d\s()-]+$/.test(authIdentifier.trim());
  const patientPhoneLengthError =
    isPatientPhoneInput && !isValidIndianMobileNumber(patientPhoneDigits)
      ? MOBILE_NUMBER_ERROR_MESSAGE
      : '';
  const isPatientMobile =
    isValidIndianMobileNumber(patientPhoneDigits) &&
    /^\+?[\d\s()-]+$/.test(authIdentifier.trim());
  const fetchReferralSystemSetting = useCallback(async () => {
    const response = await fetch('/api/platform/referral-settings', { cache: 'no-store' });
    const result: unknown = await response.json();
    if (!response.ok) {
      const message = isObjectRecord(result) && typeof result.error === 'string'
        ? result.error
        : 'Unable to load referral settings.';
      throw new Error(message);
    }
    if (
      !isObjectRecord(result)
      || typeof result.enforce_referral_system !== 'boolean'
      || typeof result.is_globally_free !== 'boolean'
    ) {
      throw new Error('The referral settings response was invalid.');
    }
    return {
      referralProgramEnabled: result.enforce_referral_system,
      globalFreeModeEnabled: result.is_globally_free,
    };
  }, []);

  const fetchMaxSelfServiceBookingsPerDay = useCallback(async () => {
    const response = await fetch('/api/platform/booking-settings', { cache: 'no-store' });
    const result: unknown = await response.json();
    if (!response.ok) {
      const message = isObjectRecord(result) && typeof result.error === 'string'
        ? result.error
        : 'Unable to load the daily booking limit.';
      throw new Error(message);
    }
    if (
      !isObjectRecord(result)
      || typeof result.max_bookings_per_day !== 'number'
      || !Number.isInteger(result.max_bookings_per_day)
      || result.max_bookings_per_day < MIN_SELF_SERVICE_BOOKINGS_PER_DAY
      || result.max_bookings_per_day > MAX_SELF_SERVICE_BOOKINGS_PER_DAY
    ) {
      throw new Error('The daily booking limit response was invalid.');
    }
    return result.max_bookings_per_day;
  }, []);

  const fetchDailyBookingQuotaStatus = useCallback(async (
    accessToken: string,
    phoneNumber: string,
    bookingDate: string
  ) => {
    const response = await fetch('/api/patient/bookings/daily-limit', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ phone_number: phoneNumber, booking_date: bookingDate }),
    });
    const result: unknown = await response.json();
    if (!isDailyBookingQuotaStatus(result)) {
      throw new Error('The daily booking limit response was invalid.');
    }
    if (!response.ok && !(response.status === 409 && result.limit_reached)) {
      throw new Error(result.error || 'Unable to verify your daily online booking limit.');
    }
    return result;
  }, []);

  useEffect(() => {
    let isCurrentRequest = true;
    fetchMaxSelfServiceBookingsPerDay()
      .then((limit) => {
        if (isCurrentRequest) setMaxSelfServiceBookingsPerDay(limit);
      })
      .catch((error: unknown) => {
        console.error('Daily booking limit lookup failed:', error);
        if (isCurrentRequest) setMaxSelfServiceBookingsPerDay(null);
      });

    return () => {
      isCurrentRequest = false;
    };
  }, [fetchMaxSelfServiceBookingsPerDay]);

  useEffect(() => {
    let isCurrentRequest = true;
    const cleanPhone = sanitizeMobileNumberInput(phone);
    if (!isBookingView || !currentUser || !selectedDoctor || !isValidIndianMobileNumber(cleanPhone)) {
      return () => { isCurrentRequest = false; };
    }

    const timeout = window.setTimeout(() => {
      setDailyBookingStatusLoading(true);
      void (async () => {
        try {
          const { data: { session }, error } = await patientSupabase.auth.getSession();
          if (error) throw error;
          if (!session || session.user.id !== currentUser.id) {
            throw new Error('Your sign-in session has expired. Please sign in again.');
          }

          const status = await fetchDailyBookingQuotaStatus(
            session.access_token,
            cleanPhone,
            bookingDate
          );
          if (!isCurrentRequest) return;
          setMaxSelfServiceBookingsPerDay(status.max_bookings_per_day);
          setRemainingSelfServiceBookingsPerDay(status.remaining_bookings);
        } catch (error) {
          console.error('Daily booking allowance lookup failed:', error);
          if (isCurrentRequest) {
            setRemainingSelfServiceBookingsPerDay(null);
            setDailyBookingStatusError(true);
          }
        } finally {
          if (isCurrentRequest) setDailyBookingStatusLoading(false);
        }
      })();
    }, 250);

    return () => {
      isCurrentRequest = false;
      window.clearTimeout(timeout);
    };
  }, [bookingDate, currentUser, fetchDailyBookingQuotaStatus, isBookingView, phone, selectedDoctor]);

  const refreshReferralSystemSetting = useCallback(async () => {
    try {
      const settings = await fetchReferralSystemSetting();
      setReferralSystemEnabled(settings.referralProgramEnabled);
      setGlobalFreeModeEnabled(settings.globalFreeModeEnabled);
      if (!settings.referralProgramEnabled) setPatientReferralCode('');
      return settings;
    } catch (error) {
      setReferralSystemEnabled(null);
      setGlobalFreeModeEnabled(null);
      throw error;
    }
  }, [fetchReferralSystemSetting, setPatientReferralCode]);

  const applyAuthenticatedUser = useCallback((user: SupabaseUser | null) => {
    const userId = user?.id ?? null;
    const previousUserId = patientAccountProfileUserIdRef.current;
    const isDifferentUser = previousUserId !== userId;
    if (previousUserId && previousUserId !== userId) {
      try {
        window.localStorage.removeItem(getPatientCallAlertsDisabledStorageKey(previousUserId));
      } catch (error) {
        console.error('Could not clear the signed-out patient call alert opt-out preference:', error);
      }
    }

    setCurrentUser(user);
    patientAccountProfileUserIdRef.current = userId;
    if (isDifferentUser) {
      setPatientAccountProfile(null);
      setPatientAccountProfileLoading(Boolean(user));
      setPatientAccountProfileError('');
      setReferralCopyMessage('');
      setRemainingSelfServiceBookingsPerDay(null);
      setDailyBookingStatusLoading(false);
      setDailyBookingStatusError(false);
      trackerRequestRef.current += 1;
      setConfirmedTicket(null);
      setIsSharedTicketViewer(false);
      setSharedTrackingCredential(null);
      setTrackerTickets([]);
      setTrackerError('');
      setTrackerLoading(false);
      setHistoryTickets([]);
      setHistoryError('');
      setHistoryLoading(false);
      setShowHistory(false);
      setSelectedHistoryTicket(null);
      setHistorySlipPreview(null);
      setShowHistorySlipPreview(false);
      setActiveTab('DIRECTORY');
      setShowCancelBookingModal(false);
      setCancelBookingError('');
      setCancelBookingSucceeded(false);
      setTrackedDoctor(null);
    }
    const profileDetails = getPatientProfileDetails(user);
    setPatientName(profileDetails.fullName);
    setPatientEmail(profileDetails.email);
    setPhone(profileDetails.phone);
    setPatientAge(profileDetails.age);
    setPatientGender(profileDetails.gender);
    if (!user) {
      setCallAlertPreference(null);
      setActiveTab('DIRECTORY');
      setShowProfileMenu(false);
      setShowPatientSettingsModal(false);
      return;
    }

    if (isDifferentUser) setCallAlertPreference(null);
    setShowAuthModal(false);
  }, [
    setShowPatientSettingsModal,
    setShowAuthModal,
    setShowCancelBookingModal,
    setRemainingSelfServiceBookingsPerDay,
    setDailyBookingStatusLoading,
    setDailyBookingStatusError,
  ]);

  const fetchPatientAccountProfile = useCallback(async (userId: string) => {
    const { data, error } = await patientSupabase
      .from('patients')
      .select('referral_code, free_tokens_balance')
      .eq('id', userId)
      .maybeSingle();

    if (error) throw error;
    if (!data) return null;

    return {
      referral_code: typeof data.referral_code === 'string' ? data.referral_code : null,
      free_tokens_balance: typeof data.free_tokens_balance === 'number' ? data.free_tokens_balance : 0,
    };
  }, []);

  useEffect(() => {
    let isCurrentRequest = true;
    fetchReferralSystemSetting()
      .then((settings) => {
        if (!isCurrentRequest) return;
        setReferralSystemEnabled(settings.referralProgramEnabled);
        setGlobalFreeModeEnabled(settings.globalFreeModeEnabled);
        if (!settings.referralProgramEnabled) setPatientReferralCode('');
      })
      .catch((error: unknown) => {
        console.error('Referral program setting lookup failed:', error);
        if (isCurrentRequest) {
          setReferralSystemEnabled(null);
          setGlobalFreeModeEnabled(null);
        }
      });

    return () => {
      isCurrentRequest = false;
    };
  }, [fetchReferralSystemSetting]);

  useEffect(() => {
    if (!showProfileMenu && !showAuthModal) return;
    let isCurrentRequest = true;
    fetchReferralSystemSetting()
      .then((settings) => {
        if (!isCurrentRequest) return;
        setReferralSystemEnabled(settings.referralProgramEnabled);
        setGlobalFreeModeEnabled(settings.globalFreeModeEnabled);
        if (!settings.referralProgramEnabled) setPatientReferralCode('');
      })
      .catch((error: unknown) => {
        console.error('Refreshing referral program setting failed:', error);
        if (isCurrentRequest) {
          setReferralSystemEnabled(null);
          setGlobalFreeModeEnabled(null);
        }
      });

    return () => {
      isCurrentRequest = false;
    };
  }, [fetchReferralSystemSetting, showAuthModal, showProfileMenu]);

  useEffect(() => {
    const userId = currentUser?.id;
    if (!userId) return;

    let isCurrentRequest = true;

    fetchPatientAccountProfile(userId)
      .then((profile) => {
        if (!isCurrentRequest) return;
        setPatientAccountProfile(profile);
        if (!profile) setPatientAccountProfileError('Your patient profile is not available yet.');
      })
      .catch((error: unknown) => {
        console.error('Patient account profile lookup failed:', error);
        if (isCurrentRequest) {
          setPatientAccountProfileError('Could not load your free tokens or referral code.');
        }
      })
      .finally(() => {
        if (isCurrentRequest) setPatientAccountProfileLoading(false);
      });

    return () => {
      isCurrentRequest = false;
    };
  }, [currentUser?.id, fetchPatientAccountProfile]);

  const handleCopyReferralCode = async () => {
    const referralCode = patientAccountProfile?.referral_code;
    if (!referralCode) return;

    try {
      await navigator.clipboard.writeText(referralCode);
      setReferralCopyMessage('Referral code copied.');
    } catch (error: unknown) {
      console.error('Copying patient referral code failed:', error);
      setReferralCopyMessage('Could not copy the code. Please copy it manually.');
    }
  };

  const openPatientSettings = () => {
    if (!currentUser) return;
    const profileDetails = getPatientProfileDetails(currentUser);
    setPatientSettingsName(profileDetails.fullName);
    setPatientSettingsEmail(profileDetails.email);
    setPatientSettingsAge(profileDetails.age);
    setPatientSettingsGender(profileDetails.gender);
    setPatientSettingsError('');
    setPatientSettingsMessage('');
    setShowProfileMenu(false);
    setShowPatientSettingsModal(true);
  };

  const handleSavePatientSettings = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!currentUser) {
      setPatientSettingsError('Sign in again before saving your profile.');
      return;
    }

    setPatientSettingsError('');
    setPatientSettingsMessage('');
    const fullName = patientSettingsName.trim();
    const email = patientSettingsEmail.trim().toLowerCase();
    const ageInput = patientSettingsAge.trim();
    const gender = patientSettingsGender;
    const currentEmail = currentUser.email?.trim().toLowerCase() || '';

    if (!fullName) {
      setPatientSettingsError('Enter your full name.');
      return;
    }
    if (!email && currentEmail) {
      setPatientSettingsError('Your email cannot be blank. Restore your current email to keep it unchanged.');
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setPatientSettingsError('Enter a valid email address.');
      return;
    }
    if (ageInput) {
      const age = Number(ageInput);
      if (!Number.isInteger(age) || age < 0 || age > 120) {
        setPatientSettingsError('Enter an age from 0 to 120.');
        return;
      }
    }
    if (gender && !PATIENT_GENDER_OPTIONS.some((option) => option === gender)) {
      setPatientSettingsError('Select a valid gender option.');
      return;
    }

    const emailChanged = Boolean(email && email !== currentEmail);
    setPatientSettingsSaving(true);
    try {
      const { data, error } = await patientSupabase.auth.updateUser({
        ...(emailChanged ? { email } : {}),
        data: {
          full_name: fullName,
          age: ageInput ? Number(ageInput) : null,
          gender: gender || null,
        },
      });
      if (error) throw error;
      if (!data.user) throw new Error('Your profile could not be refreshed. Sign in again and retry.');

      applyAuthenticatedUser(data.user);
      setPatientSettingsName(fullName);
      setPatientSettingsAge(ageInput);
      setPatientSettingsGender(gender);
      setPatientSettingsMessage(
        emailChanged
          ? `Profile saved. Confirm the email change using the link sent to ${email}. Mobile updates require WhatsApp verification.`
          : 'Profile details saved. Mobile updates require WhatsApp verification.'
      );
    } catch (error: unknown) {
      console.error('Saving patient profile failed:', error);
      setPatientSettingsError(getErrorMessage(error, 'Unable to save your profile. Please try again.'));
    } finally {
      setPatientSettingsSaving(false);
    }
  };

  useEffect(() => {
    if (!referralCopyMessage) return;
    const timeout = window.setTimeout(() => setReferralCopyMessage(''), 2500);
    return () => window.clearTimeout(timeout);
  }, [referralCopyMessage]);

  useEffect(() => {
    if (!patientAccountToast) return;
    const timeout = window.setTimeout(() => setPatientAccountToast(''), 8000);
    return () => window.clearTimeout(timeout);
  }, [patientAccountToast]);

  useEffect(() => {
    if (!showProfileMenu) return;

    const closeProfileMenuOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !profileMenuRef.current?.contains(event.target)) {
        setShowProfileMenu(false);
      }
    };

    document.addEventListener('pointerdown', closeProfileMenuOnOutsideClick);
    return () => document.removeEventListener('pointerdown', closeProfileMenuOnOutsideClick);
  }, [showProfileMenu]);

  useEffect(() => {
    if (!scheduleTooltip) return;

    const closeOnOutsideClick = (event: PointerEvent) => {
      if (
        event.target instanceof Element
        && !event.target.closest('[data-schedule-tooltip-trigger]')
        && !event.target.closest('[data-schedule-tooltip]')
      ) {
        setScheduleTooltip(null);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setScheduleTooltip(null);
    };
    const closeOnViewportChange = () => setScheduleTooltip(null);

    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    window.addEventListener('resize', closeOnViewportChange);
    window.addEventListener('scroll', closeOnViewportChange, true);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('resize', closeOnViewportChange);
      window.removeEventListener('scroll', closeOnViewportChange, true);
    };
  }, [scheduleTooltip]);

  const toggleScheduleTooltip = (
    event: React.MouseEvent<HTMLButtonElement>,
    id: string,
    text: string
  ) => {
    if (scheduleTooltip?.id === id) {
      setScheduleTooltip(null);
      return;
    }

    const bounds = event.currentTarget.getBoundingClientRect();
    const width = Math.min(280, window.innerWidth - 24);
    const above = bounds.bottom + 72 > window.innerHeight;
    setScheduleTooltip({
      id,
      text,
      left: Math.max(12 + width / 2, Math.min(bounds.left + bounds.width / 2, window.innerWidth - 12 - width / 2)),
      top: above ? bounds.top - 8 : bounds.bottom + 8,
      above,
    });
  };

  useEffect(() => {
    let isMounted = true;
    let receivedAuthEvent = false;

    const applyVerifiedSession = async (
      session: Awaited<ReturnType<typeof patientSupabase.auth.getSession>>['data']['session']
    ) => {
      if (!session) {
        if (isMounted) {
          applyAuthenticatedUser(null);
          setAuthReady(true);
        }
        return;
      }

      try {
        const response = await fetch('/api/auth/session', { cache: 'no-store' });
        const result: unknown = response.ok ? await response.json() : null;
        if (!isObjectRecord(result) || result.role !== 'patient') {
          const { error } = await patientSupabase.auth.signOut({ scope: 'local' });
          if (error) console.error('Failed to clear an expired patient session:', error);
          if (isMounted) applyAuthenticatedUser(null);
        } else if (isMounted) {
          applyAuthenticatedUser(session.user);
        }
      } catch (error) {
        console.error('Failed to verify the patient session cookie:', error);
        if (isMounted) {
          applyAuthenticatedUser(null);
          setAuthError(getErrorMessage(error, 'Could not verify your sign-in session.'));
        }
      } finally {
        if (isMounted) setAuthReady(true);
      }
    };

    const { data: { subscription } } = patientSupabase.auth.onAuthStateChange((event, session) => {
      receivedAuthEvent = true;
      if (!isMounted) return;
      if (authFlowInProgressRef.current) return;
      if (event === 'SIGNED_OUT' || !session) {
        applyAuthenticatedUser(null);
        setAuthReady(true);
        return;
      }
      void applyVerifiedSession(session);
    });

    patientSupabase.auth.getSession().then(({ data: { session }, error }) => {
      if (error) throw error;
      if (!isMounted) return;
      if (!receivedAuthEvent) void applyVerifiedSession(session);
    }).catch((err: unknown) => {
      console.error('Failed to restore patient session:', err);
      if (!isMounted) return;
      setAuthError(getErrorMessage(err, 'Could not restore your sign-in session.'));
      setAuthReady(true);
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, [applyAuthenticatedUser]);

  const currentUserId = currentUser?.id ?? null;
  useEffect(() => {
    if (
      !authReady
      || !isClinicQrBooking
      || !currentUserId
      || !selectedDoctor?.id
    ) return;

    let isCurrentRequest = true;
    void getQrLocation()
      .then(() => {
        if (isCurrentRequest) setQrLocationStatus('verified');
      })
      .catch(() => {
        if (isCurrentRequest) setQrLocationStatus('unavailable');
      });

    return () => {
      isCurrentRequest = false;
    };
  }, [authReady, currentUserId, getQrLocation, isClinicQrBooking, qrLocationRetryCount, selectedDoctor?.id]);

  const requestPatientOtp = async (
    phoneNumber: string,
    purpose: 'registration' | 'password_reset',
    fallbackError: string,
    email?: string
  ): Promise<string | null> => {
    const response = await fetch('/api/auth/whatsapp/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phoneNumber,
        purpose,
        ...(purpose === 'registration' && email ? { email } : {}),
      }),
    });
    const result: unknown = await response.json();

    if (!response.ok) {
      if (
        isObjectRecord(result)
        && typeof result.retryAfterSeconds === 'number'
        && Number.isFinite(result.retryAfterSeconds)
      ) {
        const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterSeconds));
        rememberPatientOtpCooldown(phoneNumber, retryAfterSeconds);
      }

      const message = isObjectRecord(result) && typeof result.error === 'string'
        ? result.error
        : fallbackError;
      throw new Error(message);
    }

    const resendAfterSeconds = isObjectRecord(result)
      && typeof result.resendAfterSeconds === 'number'
      && Number.isFinite(result.resendAfterSeconds)
      ? Math.max(1, Math.ceil(result.resendAfterSeconds))
      : 60;
    rememberPatientOtpCooldown(phoneNumber, resendAfterSeconds);
    return isObjectRecord(result) && typeof result.scheduledDeletionAt === 'string'
      ? result.scheduledDeletionAt
      : null;
  };

  const handlePatientAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLoading(true);
    authFlowInProgressRef.current = true;
    setAuthError('');
    setAuthNotice('');

    let accessToken: string | null = null;
    try {
      if (authTab === 'login') {
        let sessionData: Awaited<ReturnType<typeof patientSupabase.auth.setSession>>['data'];
        if (isPatientEmail) {
          const { data, error } = await patientSupabase.auth.signInWithPassword({
            email: authIdentifier.trim(),
            password: authPassword,
          });
          if (error) throw error;
          if (!data.session) throw new Error('Unable to sign in. Please try again.');
          sessionData = data;
        } else if (isPatientMobile) {
          const response = await fetch('/api/auth/patient/password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: patientPhoneDigits, password: authPassword }),
          });
          const result: unknown = await response.json();
          if (!response.ok) {
            const message = isObjectRecord(result) && typeof result.error === 'string'
              ? result.error
              : 'Unable to sign in. Please check your mobile number and password.';
            throw new Error(message);
          }
          if (
            !isObjectRecord(result)
            || !isObjectRecord(result.session)
            || typeof result.session.access_token !== 'string'
            || typeof result.session.refresh_token !== 'string'
          ) {
            throw new Error('The sign-in response was invalid.');
          }
          const { data, error } = await patientSupabase.auth.setSession({
            access_token: result.session.access_token,
            refresh_token: result.session.refresh_token,
          });
          if (error) throw error;
          sessionData = data;
        } else {
          throw new Error(isPatientPhoneInput
            ? MOBILE_NUMBER_ERROR_MESSAGE
            : 'Enter a valid email address or 10-digit mobile number.');
        }

        if (!sessionData.user) throw new Error('Unable to sign in. Please try again.');
        if (!sessionData.session?.access_token) throw new Error('The sign-in session was invalid.');
        accessToken = sessionData.session.access_token;
        const appSession = await establishAppSession(accessToken, rememberPatient, true);
        if (appSession.role !== 'patient') throw new Error('This account is not authorized for patient access.');
        if (appSession.account_restored) setPatientAccountToast('Welcome back! Your account has been restored.');
        applyAuthenticatedUser(sessionData.user);
      } else {
        if (!isValidPassword(authPassword)) throw new Error(PASSWORD_REQUIREMENT);
        const cleanPhone = sanitizeMobileNumberInput(phone);
        if (!patientName.trim()) throw new Error('Please enter your full name.');
        if (!isValidIndianMobileNumber(cleanPhone)) {
          throw new Error(MOBILE_NUMBER_ERROR_MESSAGE);
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(authEmail.trim())) {
          throw new Error('Enter a valid email address.');
        }

        const { referralProgramEnabled } = await refreshReferralSystemSetting();
        const referralCode = referralProgramEnabled ? patientReferralCode.trim().toUpperCase() : '';

        if (!patientOtpSent) {
          const scheduledDeletionAt = await requestPatientOtp(
            cleanPhone,
            'registration',
            'Unable to send a verification code. Please try again.',
            authEmail.trim()
          );
          setPatientOtpScheduledDeletionAt(scheduledDeletionAt);
          setPatientOtpPurpose('registration');
          setPatientOtpSent(true);
          setAuthNotice(`A verification code was sent to +91 ${cleanPhone}.`);
          return;
        }
        if (patientOtpPurpose !== 'registration') {
          throw new Error('Restart registration to request a verification code.');
        }

        const verifyResponse = await fetch('/api/auth/whatsapp/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            purpose: 'registration',
            phoneNumber: cleanPhone,
            otpCode: patientOtp.trim(),
            email: authEmail.trim(),
            password: authPassword,
            fullName: patientName.trim(),
            referred_by: referralCode,
          }),
        });
        const verifyResult: unknown = await verifyResponse.json();
        if (!verifyResponse.ok) {
          const message = isObjectRecord(verifyResult) && typeof verifyResult.error === 'string'
            ? verifyResult.error
            : 'Unable to verify your mobile number.';
          throw new Error(message);
        }

        const accountWasRestored = isObjectRecord(verifyResult) && verifyResult.restored === true;
        if (accountWasRestored) {
          const loginResponse = await fetch('/api/auth/patient/password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phoneNumber: cleanPhone, password: authPassword }),
          });
          const loginResult: unknown = await loginResponse.json();
          if (!loginResponse.ok) {
            const message = isObjectRecord(loginResult) && typeof loginResult.error === 'string'
              ? loginResult.error
              : 'Your account was restored, but automatic sign-in failed. Please sign in with your mobile number.';
            throw new Error(message);
          }
          if (
            !isObjectRecord(loginResult)
            || !isObjectRecord(loginResult.session)
            || typeof loginResult.session.access_token !== 'string'
            || typeof loginResult.session.refresh_token !== 'string'
          ) {
            throw new Error('The restored account sign-in response was invalid.');
          }
          const { data, error } = await patientSupabase.auth.setSession({
            access_token: loginResult.session.access_token,
            refresh_token: loginResult.session.refresh_token,
          });
          if (error) throw error;
          if (!data.user) throw new Error('Unable to sign in to the restored account.');
          if (!data.session?.access_token) throw new Error('The restored account session was invalid.');
          accessToken = data.session.access_token;
          const appSession = await establishAppSession(accessToken);
          if (appSession.role !== 'patient') throw new Error('This account is not authorized for patient access.');
          applyAuthenticatedUser(data.user);
          setPatientAccountToast('Welcome back! Your account has been restored.');
        } else {
          const { data, error } = await patientSupabase.auth.signUp({
            email: authEmail.trim().toLowerCase(),
            password: authPassword,
            options: {
              data: {
                account_type: 'patient',
                full_name: patientName.trim(),
                phone: cleanPhone,
                referred_by: referralCode || null,
              },
            },
          });
          if (error) {
            const message = error.message.toLowerCase();
            if (message.includes('already registered') || message.includes('user already exists')) {
              throw new Error('This email is already registered. Please use another email address or sign in.');
            }
            throw error;
          }
          if (!data.user) throw new Error('Unable to create your account. Please try again.');
          if (data.user.identities?.length === 0) {
            throw new Error('This email is already registered. Please use another email address or sign in.');
          }

          if (!data.session) {
            setAuthPassword('');
            setPatientOtp('');
            setPatientOtpSent(false);
            setPatientOtpPurpose(null);
            setAuthNotice('Account created. Check your email to confirm your account, then sign in to continue.');
            return;
          }
          accessToken = data.session.access_token;
          const appSession = await establishAppSession(accessToken);
          if (appSession.role !== 'patient') throw new Error('This account is not authorized for patient access.');
          applyAuthenticatedUser(data.user);
        }
      }

      setAuthEmail('');
      setAuthIdentifier('');
      setAuthPassword('');
      setRememberPatient(false);
      setPatientReferralCode('');
      setPatientOtp('');
      setPatientOtpSent(false);
      setPatientOtpPurpose(null);
      setPatientOtpScheduledDeletionAt(null);
      setShowAuthModal(false);
    } catch (err: unknown) {
      if (accessToken) {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
        }).catch((logoutError: unknown) => {
          console.error('Server-side sign out after patient login failure failed:', logoutError);
        });
        const { error } = await patientSupabase.auth.signOut({ scope: 'local' });
        if (error) console.error('Failed to clear the rejected patient login session:', error);
      }
      setAuthError(getErrorMessage(err, 'Authentication failed. Please check your details.'));
    } finally {
      authFlowInProgressRef.current = false;
      setAuthLoading(false);
    }
  };

  const handlePatientFormSubmit = async (e: React.FormEvent) => {
    if (showPatientResetForm) {
      await handlePatientPasswordReset(e);
    } else {
      await handlePatientAuth(e);
    }
  };

  const handlePatientOtpResend = async () => {
    if (!patientOtpPurpose) return;

    const rawPhone = patientOtpPurpose === 'password_reset' ? resetPhone : phone;
    const cleanPhone = sanitizeMobileNumberInput(rawPhone);
    if (!isValidIndianMobileNumber(cleanPhone)) {
      setAuthError(MOBILE_NUMBER_ERROR_MESSAGE);
      return;
    }

    setAuthLoading(true);
    setAuthError('');
    setAuthNotice('');
    try {
      const scheduledDeletionAt = await requestPatientOtp(
        cleanPhone,
        patientOtpPurpose,
        patientOtpPurpose === 'registration'
          ? 'Unable to send a verification code. Please try again.'
          : 'Unable to send a password-reset code.',
        patientOtpPurpose === 'registration' ? authEmail.trim() : undefined
      );
      setPatientOtp('');
      setPatientOtpScheduledDeletionAt(scheduledDeletionAt);
      setAuthNotice(
        patientOtpPurpose === 'registration'
          ? `A verification code was sent to +91 ${cleanPhone}.`
          : 'If an account matches that mobile number, a WhatsApp reset code has been sent.'
      );
    } catch (err: unknown) {
      setAuthError(getErrorMessage(err, 'Unable to resend the verification code.'));
    } finally {
      setAuthLoading(false);
    }
  };

  const handlePatientPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError('');
    setAuthNotice('');

    try {
      const cleanPhone = sanitizeMobileNumberInput(resetPhone);
      if (!isValidIndianMobileNumber(cleanPhone)) {
        throw new Error(MOBILE_NUMBER_ERROR_MESSAGE);
      }

      if (!patientOtpSent) {
        await requestPatientOtp(cleanPhone, 'password_reset', 'Unable to send a password-reset code.');
        setPatientOtpPurpose('password_reset');
        setPatientOtpSent(true);
        setAuthNotice('If an account matches that mobile number, a WhatsApp reset code has been sent.');
        return;
      }

      if (patientOtpPurpose !== 'password_reset') {
        throw new Error('Request a new password-reset code.');
      }
      if (!/^\d{6}$/.test(patientOtp.trim())) {
        throw new Error('Enter the 6-digit verification code.');
      }
      if (!isValidPassword(resetPassword)) throw new Error(PASSWORD_REQUIREMENT);

      const response = await fetch('/api/auth/whatsapp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purpose: 'password_reset',
          phoneNumber: cleanPhone,
          otpCode: patientOtp.trim(),
          password: resetPassword,
        }),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const message = isObjectRecord(result) && typeof result.error === 'string'
          ? result.error
          : 'Unable to reset the password.';
        throw new Error(message);
      }

      setAuthIdentifier(cleanPhone);
      setAuthPassword('');
      setResetPassword('');
      setPatientOtp('');
      setPatientOtpSent(false);
      setPatientOtpPurpose(null);
      setShowPatientResetForm(false);
      setAuthNotice('Password reset successfully. Sign in with your new password.');
    } catch (err: unknown) {
      setAuthError(getErrorMessage(err, 'Unable to reset the password.'));
    } finally {
      setAuthLoading(false);
    }
  };

  const handlePatientLogout = () => {
    setShowProfileMenu(false);
    setAuthError('');
    setShowPatientLogoutConfirmation(true);
  };

  const handlePatientAccountDeletionRequest = () => {
    setShowProfileMenu(false);
    setShowPatientSettingsModal(false);
    setPatientDeleteError('');
    setShowPatientDeleteConfirmation(true);
  };

  const confirmPatientAccountDeletion = async () => {
    setPatientDeleteLoading(true);
    setPatientDeleteError('');
    try {
      const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session?.access_token) throw new Error('Sign in again before scheduling account deletion.');

      const response = await fetch('/api/patient/delete-account', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const message = isObjectRecord(result) && typeof result.error === 'string'
          ? result.error
          : 'Unable to schedule account deletion.';
        throw new Error(message);
      }
      if (
        !isObjectRecord(result)
        || typeof result.scheduled_purge_at !== 'string'
        || !Number.isFinite(Date.parse(result.scheduled_purge_at))
      ) {
        throw new Error('The account deletion response was invalid.');
      }

      const purgeDate = formatAccountPurgeDate(result.scheduled_purge_at);
      const logoutResponse = await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: 'no-store',
      });
      if (!logoutResponse.ok) {
        const logoutResult: unknown = await logoutResponse.json();
        console.error(
          'Server-side sign out after account deletion failed:',
          isObjectRecord(logoutResult) ? logoutResult.error : logoutResult
        );
      }
      const { error: signOutError } = await patientSupabase.auth.signOut({ scope: 'local' });
      if (signOutError) throw signOutError;

      applyAuthenticatedUser(null);
      setShowPatientDeleteConfirmation(false);
      setShowProfileMenu(false);
      setShowHistory(false);
      setConfirmedTicket(null);
      setPatientName('');
      setPhone('');
      setActiveTab('DIRECTORY');
      setPatientAccountToast(`Your account is scheduled for permanent deletion on ${purgeDate}. Sign in before then to restore it.`);
    } catch (error: unknown) {
      console.error('Patient account deletion request failed:', error);
      setPatientDeleteError(getErrorMessage(error, 'Unable to schedule account deletion.'));
    } finally {
      setPatientDeleteLoading(false);
    }
  };

  const confirmPatientLogout = async () => {
    setAuthLoading(true);
    setAuthError('');
    try {
      const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (session?.access_token) {
        const logoutResponse = await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: 'no-store',
        }).catch((error: unknown) => {
          console.error('Server-side patient sign out failed:', error);
          return null;
        });
        if (logoutResponse && !logoutResponse.ok) {
          const result: unknown = await logoutResponse.json();
          console.error(
            'Server-side patient sign out failed:',
            isObjectRecord(result) ? result.error : result
          );
        }
      } else {
        await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' }).catch((error: unknown) => {
          console.error('Server-side patient sign out failed:', error);
        });
      }
      const { error } = await patientSupabase.auth.signOut({ scope: 'local' });
      if (error) throw error;
      setShowPatientLogoutConfirmation(false);
      applyAuthenticatedUser(null);
      setConfirmedTicket(null);
      setActiveTab('DIRECTORY');
      setShowHistory(false);
      router.replace('/book');
    } catch (err: unknown) {
      console.error('Patient sign-out failed:', err);
      setAuthError(getErrorMessage(err, 'Could not sign out. Please try again.'));
    } finally {
      setAuthLoading(false);
    }
  };

  const handleOpenHistory = async () => {
    setShowProfileMenu(false);
    pushPortalHistoryView('history');
    setShowHistory(true);
    setSelectedHistoryTicket(null);
    setHistorySlipPreview(null);
    setShowHistorySlipPreview(false);
    setHistoryLoading(true);
    setHistoryError('');

    try {
      if (!currentUser) {
        setHistoryTickets([]);
        setHistoryError('Sign in to view your booking history.');
        return;
      }

      const { data: tickets, error } = await patientSupabase
        .from('tickets')
        .select(`
          id,
          token_number,
          token_code,
          booking_date,
          patient_name,
          phone_number,
          status,
          created_at,
          doctor_id,
          booking_fee_paid,
          booking_payment_id,
          wallet_credit_used,
          invoice_no,
          cancellation_free_token_credited_at,
          doctors (
            name,
            room_number,
            clinic_name
          ),
          doctor_slots (
            slot_name,
            start_time,
            end_time
          )
        `)
        .eq('patient_user_id', currentUser.id)
        .order('created_at', { ascending: false })
        .limit(25);

      if (patientAccountProfileUserIdRef.current !== currentUser?.id) return;
      if (error) throw error;

      const clinicDate = getClinicDateString();
      setHistoryTickets(
        ((tickets || []) as PatientHistoryTicket[])
          .map((ticket) =>
            ticket.booking_date < clinicDate && ['waiting', 'skipped'].includes(ticket.status)
              ? { ...ticket, status: 'expired' }
              : ticket
          )
          .sort((left, right) => right.booking_date.localeCompare(left.booking_date)
            || new Date(right.created_at).getTime() - new Date(left.created_at).getTime())
          .slice(0, 25)
      );
    } catch (error: unknown) {
      if (patientAccountProfileUserIdRef.current !== currentUser?.id) return;
      console.error('Patient history lookup failed:', error);
      setHistoryError(getErrorMessage(error, 'Could not load your booking history.'));
    } finally {
      if (patientAccountProfileUserIdRef.current === currentUser?.id) {
        setHistoryLoading(false);
      }
    }
  };

  const handleOpenHistoryDetails = async (ticket: PatientHistoryTicket) => {
    pushPortalHistoryView('history-details', { ticketId: ticket.id });
    setSelectedHistoryTicket(ticket);
    setShowHistorySlipPreview(false);
    setHistorySlipPreview({
      ticket,
      status: 'loading',
      receipt: null,
      message: '',
      printedAt: new Date().toISOString(),
    });

    try {
      const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session) throw new Error('Your session has expired. Sign in again to view this slip.');

      const response = await fetch(
        `/api/patient/bookings/${encodeURIComponent(ticket.id)}/receipt`,
        {
          headers: { authorization: `Bearer ${session.access_token}` },
          cache: 'no-store',
        }
      );
      const result: unknown = await response.json();
      const receipt = isObjectRecord(result) ? result.receipt : null;
      if (!response.ok) {
        const message = isObjectRecord(result) && typeof result.error === 'string'
          ? result.error
          : 'Unable to load this booking slip.';
        throw new Error(message);
      }
      if (!isPrintableReceiptDetails(receipt)) {
        throw new Error('The booking slip response was invalid.');
      }

      setHistorySlipPreview((current) => current?.ticket.id === ticket.id
        ? { ...current, status: 'ready', receipt, message: '' }
        : current);
    } catch (error) {
      setHistorySlipPreview((current) => current?.ticket.id === ticket.id
        ? {
            ...current,
            status: 'error',
            message: getErrorMessage(error, 'Unable to load this booking slip.'),
          }
        : current);
    }
  };
  
  // Confirmed slip / Active tracked ticket
  const callAlertTicketId = confirmedTicket?.id;
  const callAlertTicketStatus = confirmedTicket?.status;
  const callAlertsEnabled = Boolean(
    currentUser
    && callAlertPreference?.userId === currentUser.id
    && callAlertPreference.enabled
  );

  // Live queue tracking counters
  const showPatientFeedbackModal = Boolean(
    confirmedTicket
    && confirmedTicket.status === 'completed'
    && confirmedTicket.rating == null
    && currentUser?.id === confirmedTicket.patient_user_id
    && !isSharedTicketViewer
    && !feedbackDismissedTicketIds[confirmedTicket.id]
  );

  useEffect(() => () => {
    if (feedbackToastTimeoutRef.current !== null) {
      window.clearTimeout(feedbackToastTimeoutRef.current);
    }
  }, []);

  const enableCallAlerts = useCallback(async () => {
    setCallAlertMessage('');
    setCallAlertLoading(true);

    try {
      if (!currentUserId) throw new Error('Sign in to enable call alerts.');

      const vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      const supportsPush = 'serviceWorker' in navigator
        && 'PushManager' in window
        && 'Notification' in window;

      if (!vapidPublicKey) throw new Error('Background notifications need server push configuration.');
      if (!supportsPush) throw new Error('This browser does not support background notifications.');

      const permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
      if (permission !== 'granted') {
        setCallAlertPreference({ userId: currentUserId, enabled: false });
        if (permission === 'denied') {
          setCallAlertMessage('Enable notifications in your browser site settings.');
        }
        return;
      }

      const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session?.access_token) throw new Error('Sign in again to enable background notifications.');

      await navigator.serviceWorker.register('/sw.js');
      const registration = await navigator.serviceWorker.ready;
      const pushManager = registration.pushManager;
      let existingSubscription = await pushManager.getSubscription();
      if (existingSubscription && !pushSubscriptionMatchesVapidKey(existingSubscription, vapidPublicKey)) {
        const removeResponse = await fetch('/api/push/subscriptions', {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            endpoint: existingSubscription.endpoint,
          }),
        });
        const removeResult = await removeResponse.json() as { error?: string };
        if (!removeResponse.ok) {
          throw new Error(removeResult.error || 'Unable to replace the outdated browser alert subscription.');
        }

        const unsubscribed = await existingSubscription.unsubscribe();
        if (!unsubscribed) throw new Error('Unable to replace the outdated browser alert subscription.');
        existingSubscription = null;
      }

      if (!existingSubscription) {
        await pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
        });
      }

      const activeSubscription = await pushManager.getSubscription();
      if (!activeSubscription) throw new Error('Unable to create a browser push subscription.');
      const response = await fetch('/api/push/subscriptions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ subscription: activeSubscription.toJSON(), locale: patientLocaleRef.current }),
      });
      const result = await response.json() as { attached?: number; error?: string };
      if (!response.ok) throw new Error(result.error || 'Unable to enable background alerts.');

      try {
        window.localStorage.removeItem(getPatientCallAlertsDisabledStorageKey(currentUserId));
      } catch (error) {
        console.error('Could not clear the patient call alert opt-out preference:', error);
      }
      setCallAlertPreference({ userId: currentUserId, enabled: true });
    } catch (error: unknown) {
      console.error('Enabling patient call alerts failed:', error);
      if (currentUserId) setCallAlertPreference({ userId: currentUserId, enabled: false });
    } finally {
      setCallAlertLoading(false);
    }
  }, [currentUserId]);

  const disableCallAlerts = useCallback(async () => {
    setCallAlertMessage('');
    setCallAlertLoading(true);

    try {
      if (!currentUserId) throw new Error('Sign in to update call alerts.');

      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (!session?.access_token) throw new Error('Sign in again to disable call alerts.');

        const response = await fetch('/api/push/subscriptions', {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        });
        const result = await response.json() as { error?: string };
        if (!response.ok) throw new Error(result.error || 'Unable to disable call alerts.');

        const unsubscribed = await subscription.unsubscribe();
        if (!unsubscribed) throw new Error('Unable to disable browser call alerts.');
      }

      try {
        window.localStorage.setItem(getPatientCallAlertsDisabledStorageKey(currentUserId), 'true');
      } catch (error) {
        console.error('Could not save the patient call alert opt-out preference:', error);
      }
      setCallAlertPreference({ userId: currentUserId, enabled: false });
    } catch (error: unknown) {
      console.error('Disabling patient call alerts failed:', error);
    } finally {
      setCallAlertLoading(false);
    }
  }, [currentUserId]);

  useEffect(() => {
    if (!authReady) return;
    if (!currentUserId) {
      setCallAlertPreference(null);
      setCallAlertMessage('');
      return;
    }

    let isCurrent = true;
    let removeGestureListeners = () => {};
    const userId = currentUserId;
    setCallAlertPreference(null);
    setCallAlertMessage('');

    const applyPermission = async (permission: NotificationPermission) => {
      if (!isCurrent) return;
      if (permission === 'granted') {
        await enableCallAlerts();
      } else {
        setCallAlertPreference({ userId, enabled: false });
      }
    };

    const installGestureFallback = () => {
      let requestStarted = false;
      const removeListeners = () => {
        document.removeEventListener('pointerdown', requestOnGesture, true);
        document.removeEventListener('click', requestOnGesture, true);
      };
      const requestOnGesture = (event: Event) => {
        if (requestStarted) return;
        const target = event.target;
        if (target instanceof Element && target.closest('[aria-label="Call alerts"]')) {
          removeListeners();
          return;
        }

        requestStarted = true;
        removeListeners();
        void Notification.requestPermission()
          .then(applyPermission)
          .catch((error: unknown) => {
            console.error('Requesting patient notification permission failed:', error);
            if (isCurrent) setCallAlertPreference({ userId, enabled: false });
          });
      };

      document.addEventListener('pointerdown', requestOnGesture, true);
      document.addEventListener('click', requestOnGesture, true);
      removeGestureListeners = removeListeners;
    };

    const syncCallAlerts = async () => {
      try {
        if (window.localStorage.getItem(getPatientCallAlertsDisabledStorageKey(userId)) === 'true') {
          setCallAlertPreference({ userId, enabled: false });
          return;
        }
      } catch (error) {
        console.error('Could not read the patient call alert opt-out preference:', error);
      }

      if (!('Notification' in window)
        || !('serviceWorker' in navigator)
        || !('PushManager' in window)) {
        setCallAlertPreference({ userId, enabled: false });
        return;
      }

      let permission = Notification.permission;
      if (permission === 'default' && !autoCallAlertPromptedUsersRef.current.has(userId)) {
        autoCallAlertPromptedUsersRef.current.add(userId);
        try {
          permission = await Notification.requestPermission();
        } catch (error) {
          console.error('Automatically requesting patient notification permission failed:', error);
        }
      }

      if (!isCurrent) return;
      await applyPermission(permission);
      if (permission === 'default') installGestureFallback();
    };

    void syncCallAlerts().catch((error: unknown) => {
      console.error('Synchronizing patient call alerts failed:', error);
      if (isCurrent) setCallAlertPreference({ userId, enabled: false });
    });

    return () => {
      isCurrent = false;
      removeGestureListeners();
    };
  }, [authReady, currentUserId, enableCallAlerts]);

  useEffect(() => {
    const activeTicket = callAlertTicketId
      && ['waiting', 'in-consultation'].includes(callAlertTicketStatus || '')
      && confirmedTicket?.patient_user_id === currentUser?.id;

    if (!activeTicket || !currentUser || !callAlertsEnabled) {
      return;
    }

    const attachCallAlertsToActiveTicket = async () => {
      try {
        if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
        const registration = await navigator.serviceWorker.getRegistration();
        const subscription = await registration?.pushManager.getSubscription();
        if (!subscription) return;

        const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (!session?.access_token) throw new Error('Sign in again to attach call alerts to this token.');

        const response = await fetch('/api/push/subscriptions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            ticketId: callAlertTicketId,
            subscription: subscription.toJSON(),
            locale: patientLocaleRef.current,
          }),
        });
        const result = await response.json() as { error?: string };
        if (!response.ok) throw new Error(result.error || 'Unable to check call alert settings.');
      } catch (error: unknown) {
        console.error('Attaching patient call alerts to active ticket failed:', error);
      }
    };

    void attachCallAlertsToActiveTicket();
  }, [callAlertTicketId, callAlertTicketStatus, callAlertsEnabled, confirmedTicket?.patient_user_id, currentUser]);

  useEffect(() => {
    if (previousPatientLocaleRef.current === locale) return;
    previousPatientLocaleRef.current = locale;
    if (!currentUser || !callAlertsEnabled) return;

    let isCurrent = true;
    const updatePushLocale = async () => {
      try {
        const registration = await navigator.serviceWorker.getRegistration();
        const subscription = await registration?.pushManager.getSubscription();
        if (!subscription) return;

        const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (!session?.access_token) throw new Error('Sign in again to update notification language.');

        const response = await fetch('/api/push/subscriptions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            subscription: subscription.toJSON(),
            locale: patientLocaleRef.current,
          }),
        });
        const result = await response.json() as { error?: string };
        if (!response.ok) throw new Error(result.error || 'Unable to update notification language.');
      } catch (error: unknown) {
        if (isCurrent) console.error('Updating patient push language failed:', error);
      }
    };

    void updatePushLocale();
    return () => {
      isCurrent = false;
    };
  }, [callAlertsEnabled, currentUser, locale]);

  useEffect(() => {
    let clockTimeout: number;

    const refreshClock = () => {
      setCurrentTime(new Date());
      clockTimeout = window.setTimeout(
        refreshClock,
        60_000 - (Date.now() % 60_000) + 10
      );
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      window.clearTimeout(clockTimeout);
      refreshClock();
    };

    refreshClock();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearTimeout(clockTimeout);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (!scheduleUpdateToast) return;

    const timeout = window.setTimeout(() => setScheduleUpdateToast(''), 4000);
    return () => window.clearTimeout(timeout);
  }, [scheduleUpdateToast]);

  // 1. Fetch all doctors and their live queue metrics for today
  useEffect(() => {
    let isMounted = true;

    async function loadDirectory() {
      try {
        if (directoryRefreshKey === 0) setLoading(true);
        // Safe parallel queries using allSettled so one table never breaks the others
        const [docRes, clinicsRes, deptsRes, slotsRes, metricsRes, bookingPausesRes] = await Promise.allSettled([
          patientSupabase.from('doctors').select('*').order('created_at', { ascending: false }),
          patientSupabase.from('clinics').select('id, name, city, address, location_latitude, location_longitude'),
          patientSupabase.from('departments').select('id, name'),
          patientSupabase
            .from('doctor_slots')
            .select('id, doctor_id, slot_name, start_time, end_time, is_active')
            .eq('is_active', true),
          patientSupabase
            .from('doctor_public_metrics')
            .select('doctor_id, waiting_count, average_rating'),
          patientSupabase
            .from('online_booking_pauses')
            .select('doctor_id, shift')
            .eq('visit_date', bookingDate)
        ]);

        const docData: DoctorDirectoryRecord[] = docRes.status === 'fulfilled' && docRes.value.data ? docRes.value.data : [];
        const clinicsData: ClinicDirectoryRecord[] = clinicsRes.status === 'fulfilled' && clinicsRes.value.data ? clinicsRes.value.data : [];
        const deptsData: DepartmentDirectoryRecord[] = deptsRes.status === 'fulfilled' && deptsRes.value.data ? deptsRes.value.data : [];
        if (slotsRes.status === 'rejected') throw slotsRes.reason;
        if (slotsRes.value.error) throw slotsRes.value.error;
        if (metricsRes.status === 'rejected') {
          if (isMounted) setQueueRefreshFailed(true);
          throw metricsRes.reason;
        }
        if (metricsRes.value.error) {
          if (isMounted) setQueueRefreshFailed(true);
          throw metricsRes.value.error;
        }
        if (bookingPausesRes.status === 'rejected') throw bookingPausesRes.reason;
        if (bookingPausesRes.value.error) throw bookingPausesRes.value.error;
        const slotsData: DoctorSlot[] = slotsRes.value.data || [];
        const publicMetrics = (metricsRes.value.data || []) as PublicDoctorMetric[];
        const pausedShiftsByDoctor: Record<string, string[]> = {};
        (bookingPausesRes.value.data || []).forEach((pause) => {
          const shifts = pausedShiftsByDoctor[pause.doctor_id] || [];
          if (!shifts.includes(pause.shift)) shifts.push(pause.shift);
          pausedShiftsByDoctor[pause.doctor_id] = shifts;
        });

        if (!isMounted) return;
        setQueueRefreshFailed(false);

        if (docData.length === 0) {
          setDoctors([]);
          setOnlineBookingPausedShifts({});
          setLoading(false);
          return;
        }

        const clinicMap = new Map(clinicsData.map((clinic): [string, ClinicDirectoryRecord] => [clinic.id, clinic]));
        const deptMap = new Map(deptsData.map((department): [string, string] => [department.id, department.name]));
        const slotsByDoctor = new Map<string, DoctorSlot[]>();
        slotsData.forEach((slot) => {
          const doctorSlots = slotsByDoctor.get(slot.doctor_id) || [];
          doctorSlots.push(slot);
          slotsByDoctor.set(slot.doctor_id, doctorSlots);
        });
        const metricsByDoctor = new Map(
          publicMetrics
            .filter((metric): metric is PublicDoctorMetric & { doctor_id: string } => Boolean(metric.doctor_id))
            .map((metric) => [metric.doctor_id, metric])
        );

        const formatted: DoctorDirectoryItem[] = docData.map(doc => {
          const clinic = doc.clinic_id ? clinicMap.get(doc.clinic_id) : null;
          const deptName = doc.department_id ? deptMap.get(doc.department_id) : null;

          const metrics = metricsByDoctor.get(doc.id);

          return {
            id: doc.id,
            name: doc.name || 'Doctor',
            degree: doc.degree?.trim() || null,
            designation: doc.designation?.trim() || null,
            room_number: doc.room_number || 'Room 1',
            opd_shift: doc.opd_shift || 'Morning',
            opd_timing: doc.opd_timing || '10:00 AM - 01:30 PM',
            opd_sessions: getOpdSessions(doc.opd_sessions, doc.opd_shift, doc.opd_timing),
            slots: slotsByDoctor.get(doc.id) || [],
            weekly_off_days: doc.weekly_off_days || [],
            opd_holiday_dates: doc.opd_holiday_dates || [],
            clinic_id: doc.clinic_id || clinic?.id || '',
            clinic_name: clinic?.name || doc.clinic_name || 'Care Clinic',
            clinic_city: clinic?.city?.trim() || '',
            clinic_address: clinic?.address?.trim() || '',
            clinic_latitude: clinic?.location_latitude ?? null,
            clinic_longitude: clinic?.location_longitude ?? null,
            department_id: doc.department_id || null,
            department_name: deptName || 'General OPD',
            waiting_count: metrics?.waiting_count ?? 0,
            opd_status: doc.opd_status || 'ACTIVE',
            broadcast_message: doc.broadcast_message || null,
            rating: metrics?.average_rating ?? 3,
            is_listed: doc.is_listed !== false && clinic?.is_listed !== false,
          };
        });

        const nextScheduleSnapshot = new Map(
          formatted.map((doctor) => [
            doctor.id,
            JSON.stringify([
              doctor.opd_shift,
              doctor.opd_timing,
              doctor.opd_sessions,
              doctor.weekly_off_days,
              doctor.opd_holiday_dates,
            ]),
          ])
        );
        const previousScheduleSnapshot = scheduleSnapshotRef.current;
        const scheduleChanged = previousScheduleSnapshot
          && formatted.some((doctor) => {
            const previousSchedule = previousScheduleSnapshot.get(doctor.id);
            return previousSchedule !== undefined
              && previousSchedule !== nextScheduleSnapshot.get(doctor.id);
          });

        scheduleSnapshotRef.current = nextScheduleSnapshot;
        if (scheduleChanged) setScheduleUpdateToast('OPD schedule updated successfully.');

        setDoctors(formatted);
        setOnlineBookingPausedShifts(pausedShiftsByDoctor);

        if (urlDoctorId) {
          const matched = formatted.find(d => d.id === urlDoctorId);
          if (matched) {
            setDetailsDoctor(matched);
            setSelectedSlotId(getPreferredDoctorSlot(matched.slots)?.id || '');
          }
        }
      } catch (err: unknown) {
        console.error('Failed to load doctor directory:', err);
        if (isMounted) setDoctors([]);
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    loadDirectory();

    return () => {
      isMounted = false;
    };
  }, [urlDoctorId, urlClinicId, directoryRefreshKey, bookingDate]);

  useEffect(() => {
    let refreshTimeout: ReturnType<typeof setTimeout> | undefined;
    let metricRefreshTimeout: ReturnType<typeof setTimeout> | undefined;
    let isActive = true;
    let isRefreshingMetrics = false;

    async function refreshQueueMetrics() {
      if (isRefreshingMetrics) return;
      isRefreshingMetrics = true;

      try {
        const { data: metrics, error } = await patientSupabase
          .from('doctor_public_metrics')
          .select('doctor_id, waiting_count, average_rating');

        if (error) throw error;
        if (!isActive) return;
        setQueueRefreshFailed(false);

        const metricsByDoctor = new Map(
          ((metrics || []) as PublicDoctorMetric[])
            .filter((metric): metric is PublicDoctorMetric & { doctor_id: string } => Boolean(metric.doctor_id))
            .map((metric) => [metric.doctor_id, metric])
        );

        setDoctors((currentDoctors) => currentDoctors.map((doctor) => {
          const publicMetric = metricsByDoctor.get(doctor.id);
          return {
            ...doctor,
            waiting_count: publicMetric?.waiting_count ?? 0,
            rating: publicMetric?.average_rating ?? 3,
          };
        }));
      } catch (error: unknown) {
        console.error('Booking directory queue refresh failed:', error);
        if (isActive) setQueueRefreshFailed(true);
      } finally {
        isRefreshingMetrics = false;
      }
    }

    const scheduleMetricsRefresh = () => {
      if (metricRefreshTimeout) clearTimeout(metricRefreshTimeout);
      metricRefreshTimeout = setTimeout(() => {
        void refreshQueueMetrics();
      }, 150);
    };

    const channel = patientSupabase
      .channel('booking-directory-live-updates')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'doctors' }, () => {
        if (refreshTimeout) clearTimeout(refreshTimeout);
        refreshTimeout = setTimeout(() => setDirectoryRefreshKey((key) => key + 1), 200);
      })
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'online_booking_pauses',
        filter: `visit_date=eq.${bookingDate}`,
      }, (payload) => {
        const pause = payload.eventType === 'DELETE' ? payload.old : payload.new;
        if (typeof pause.doctor_id !== 'string' || typeof pause.shift !== 'string') return;

        setOnlineBookingPausedShifts((previous) => {
          const shifts = new Set(previous[pause.doctor_id] || []);
          if (payload.eventType === 'DELETE') shifts.delete(pause.shift);
          else shifts.add(pause.shift);
          const next = { ...previous };
          if (shifts.size > 0) next[pause.doctor_id] = [...shifts];
          else delete next[pause.doctor_id];
          return next;
        });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets' }, () => {
        scheduleMetricsRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'clinics' }, () => {
        if (refreshTimeout) clearTimeout(refreshTimeout);
        refreshTimeout = setTimeout(() => setDirectoryRefreshKey((key) => key + 1), 200);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'departments' }, () => {
        if (refreshTimeout) clearTimeout(refreshTimeout);
        refreshTimeout = setTimeout(() => setDirectoryRefreshKey((key) => key + 1), 200);
      })
      .subscribe((status, error) => {
        if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && error) {
          console.error('Booking directory realtime subscription failed:', error);
        }
      });

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshQueueMetrics();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    const metricsPoll = window.setInterval(() => {
      void refreshQueueMetrics();
    }, 5000);

    return () => {
      isActive = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.clearInterval(metricsPoll);
      if (refreshTimeout) clearTimeout(refreshTimeout);
      if (metricRefreshTimeout) clearTimeout(metricRefreshTimeout);
      void patientSupabase.removeChannel(channel);
    };
  }, [bookingDate]);

  // 2. Realtime Live Queue Tracker for the confirmed ticket
  const confirmedTicketId = confirmedTicket?.id;
  const confirmedTicketSlotId = confirmedTicket?.slot_id;
  const trackedDoctorId = confirmedTicket?.doctor_id;

  useEffect(() => {
    if (!trackedDoctorId || isSharedTicketViewer) return;

    let isActive = true;

    async function loadTrackedDoctor() {
      const { data, error } = await patientSupabase
        .from('doctors')
        .select('id, opd_status, broadcast_message')
        .eq('id', trackedDoctorId)
        .maybeSingle();

      if (error) {
        console.error('Doctor status sync error:', error);
        return;
      }

      if (isActive && data) setTrackedDoctor(data);
    }

    const channel = patientSupabase
      .channel(`tracked-doctor-${trackedDoctorId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'doctors', filter: `id=eq.${trackedDoctorId}` },
        () => {
          void loadTrackedDoctor();
        }
      )
      .subscribe();

    void loadTrackedDoctor();

    return () => {
      isActive = false;
      patientSupabase.removeChannel(channel);
    };
  }, [trackedDoctorId, isSharedTicketViewer]);

  useEffect(() => {
    if (!confirmedTicketId) return;

    const activeTicketId = confirmedTicketId;
    const activeUserId = currentUser?.id ?? null;
    let isActive = true;
    setLiveEstimatedWait(null);
    setWaitTimeUnavailable(false);

    async function syncLiveQueuePosition() {
      const requestIsCurrent = () => isActive && (
        sharedTrackingCredential !== null
        || (activeUserId !== null && patientAccountProfileUserIdRef.current === activeUserId)
      );
      if (!requestIsCurrent()) return;

      try {
        if (sharedTrackingCredential) {
          const snapshot = await fetchSharedTrackingSnapshot(sharedTrackingCredential);
          if (!requestIsCurrent()) return;
          setTrackerError('');
          setLiveEstimatedWait(snapshot.estimated_wait);
          setWaitTimeUnavailable(snapshot.estimated_wait === null);
          setConfirmedTicket((previous) => previous
            ? { ...previous, ...toSharedConfirmedTicket(snapshot) }
            : null);
          setNowServingToken(snapshot.now_serving_token);
          setPatientsAhead(snapshot.patients_ahead);
          return;
        }

        const { data: currentT, error: currentTicketError } = await patientSupabase
          .from('tickets')
          .select('status, token_number, token_code, booking_date, slot_id, doctor_id, priority, rating, called_at, created_at')
          .eq('id', activeTicketId)
          .single();

        if (!requestIsCurrent()) return;
        if (currentTicketError) throw currentTicketError;

        if (currentT) {
          const ticketDatePassed = currentT.booking_date < getClinicDateString();
          const displayStatus = ticketDatePassed && ['waiting', 'skipped'].includes(currentT.status)
            ? 'expired'
            : currentT.status;

          setConfirmedTicket((prev) => prev ? {
            ...prev,
            token_number: currentT.token_number,
            token_code: currentT.token_code,
            booking_date: currentT.booking_date,
            status: displayStatus,
            priority: currentT.priority,
            rating: currentT.rating,
          } : null);

          if (displayStatus === 'expired') {
            setNowServingToken(null);
            setPatientsAhead(0);
            setLiveEstimatedWait(null);
            setWaitTimeUnavailable(false);
            return;
          }

          if (!currentT.doctor_id || !currentT.slot_id) {
            setNowServingToken(null);
            setPatientsAhead(0);
            setLiveEstimatedWait(null);
            setWaitTimeUnavailable(true);
            return;
          }

          const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
          if (sessionError) throw sessionError;
          if (!session) throw new Error('Sign in to refresh the live queue.');
          const queueResponse = await fetch(
            `/api/patient/tickets/estimated-wait?ticket_id=${encodeURIComponent(activeTicketId)}`,
            {
              headers: { authorization: `Bearer ${session.access_token}` },
              cache: 'no-store',
            }
          );
          const queueResult: unknown = await queueResponse.json();
          if (!queueResponse.ok) {
            const message = isObjectRecord(queueResult) && typeof queueResult.error === 'string'
              ? queueResult.error
              : 'Unable to load the live queue.';
            throw new Error(message);
          }
          if (
            !isObjectRecord(queueResult)
            || (typeof queueResult.now_serving_token !== 'string' && queueResult.now_serving_token !== null)
            || typeof queueResult.patients_ahead !== 'number'
            || !Number.isFinite(queueResult.patients_ahead)
            || (typeof queueResult.estimated_wait !== 'string' && queueResult.estimated_wait !== null)
          ) {
            throw new Error('The live queue response was invalid.');
          }
          if (!requestIsCurrent()) return;
          setNowServingToken(queueResult.now_serving_token);
          setPatientsAhead(queueResult.patients_ahead);
          setLiveEstimatedWait(queueResult.estimated_wait);
          setWaitTimeUnavailable(queueResult.estimated_wait === null);
        }
      } catch (err) {
        console.error('Queue sync error:', err);
        if (requestIsCurrent()) setWaitTimeUnavailable(true);
        if (requestIsCurrent() && sharedTrackingCredential) {
          setTrackerError(getErrorMessage(err, 'Unable to refresh the shared token.'));
        }
      }
    }

    syncLiveQueuePosition();

    if (sharedTrackingCredential) {
      const refreshInterval = window.setInterval(() => {
        void syncLiveQueuePosition();
      }, 5000);
      return () => {
        isActive = false;
        window.clearInterval(refreshInterval);
      };
    }

    const channel = patientSupabase
      .channel(`live-ticket-${activeTicketId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tickets' },
        () => {
          syncLiveQueuePosition();
        }
      )
      .subscribe();
    const refreshInterval = window.setInterval(() => {
      void syncLiveQueuePosition();
    }, 60_000);

    return () => {
      isActive = false;
      window.clearInterval(refreshInterval);
      patientSupabase.removeChannel(channel);
    };
  }, [confirmedTicketId, sharedTrackingCredential, currentUser?.id]);

  useEffect(() => {
    if (!confirmedTicketId || !confirmedTicketSlotId || sharedTrackingCredential) return;

    let isActive = true;
    const refreshSlotTiming = async () => {
      try {
        const { data: slot, error } = await patientSupabase
          .from('doctor_slots')
          .select('slot_name, start_time, end_time')
          .eq('id', confirmedTicketSlotId)
          .maybeSingle();

        if (error) throw error;
        if (!slot) {
          console.error('Patient token shift timing lookup returned no slot.');
          return;
        }
        if (!isActive) return;

        setConfirmedTicket((previous) => previous?.id === confirmedTicketId
          ? {
            ...previous,
            slot_name: slot.slot_name,
            slot_start_time: slot.start_time,
            slot_end_time: slot.end_time,
          }
          : previous);
      } catch (error: unknown) {
        console.error('Patient token shift timing sync failed:', error);
      }
    };

    const refreshInterval = window.setInterval(() => {
      void refreshSlotTiming();
    }, 30_000);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void refreshSlotTiming();
    };

    void refreshSlotTiming();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      isActive = false;
      window.clearInterval(refreshInterval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [confirmedTicketId, confirmedTicketSlotId, sharedTrackingCredential]);

  useEffect(() => {
    const query = searchQuery.trim();
    if (!query) return;

    let isActive = true;
    void getCanonicalIndianCity(query)
      .then((city) => {
        if (isActive) setCanonicalSearchCity({ query, city });
      })
      .catch((error: unknown) => {
        console.error('Resolving an Indian city search failed:', error);
        if (isActive) setCanonicalSearchCity({ query, city: null });
      });

    return () => {
      isActive = false;
    };
  }, [searchQuery]);

  // 3. Filter doctors by Search Query or Clinic Parameter
  const filteredDoctors = useMemo(() => {
    let list = doctors.filter((doctor) => doctor.is_listed);
    if (urlClinicId) {
      list = list.filter(d => d.clinic_id === urlClinicId);
    }
    const selectedCity = locationSelection.city;
    if (selectedCity) {
      list = list.filter((doctor) => matchesCanonicalIndianCity(doctor.clinic_city, selectedCity));
    }
    const q = searchQuery.trim().toLocaleLowerCase('en-IN');
    if (q) {
      const city = canonicalSearchCity?.query === searchQuery.trim()
        ? canonicalSearchCity.city
        : null;
      if (city) {
        list = list.filter((doctor) => matchesCanonicalIndianCity(doctor.clinic_city, city));
      } else {
        list = list.filter(
          (d) =>
            d.name.toLocaleLowerCase('en-IN').includes(q) ||
            d.clinic_name.toLocaleLowerCase('en-IN').includes(q) ||
            d.department_name.toLocaleLowerCase('en-IN').includes(q) ||
            d.clinic_city.toLocaleLowerCase('en-IN').includes(q) ||
            d.clinic_address.toLocaleLowerCase('en-IN').includes(q)
        );
      }
    }

    if (!locationSelection.coordinates) return list;

    const { latitude, longitude } = locationSelection.coordinates;
    return list
      .map((doctor, index) => {
        if (
          typeof doctor.clinic_latitude !== 'number'
          || !Number.isFinite(doctor.clinic_latitude)
          || typeof doctor.clinic_longitude !== 'number'
          || !Number.isFinite(doctor.clinic_longitude)
        ) return { doctor, index, distance: Number.POSITIVE_INFINITY };
        const toRadians = (degrees: number) => degrees * Math.PI / 180;
        const latitudeDifference = toRadians(doctor.clinic_latitude - latitude);
        const longitudeDifference = toRadians(doctor.clinic_longitude - longitude);
        const haversine = Math.sin(latitudeDifference / 2) ** 2
          + Math.cos(toRadians(latitude))
          * Math.cos(toRadians(doctor.clinic_latitude))
          * Math.sin(longitudeDifference / 2) ** 2;
        const distance = 6_371_000 * 2 * Math.asin(Math.sqrt(Math.min(1, haversine)));
        return { doctor, index, distance };
      })
      .sort((first, second) => first.distance - second.distance || first.index - second.index)
      .map(({ doctor }) => doctor);
  }, [canonicalSearchCity, doctors, locationSelection, searchQuery, urlClinicId]);

  const openDoctorDetails = (doctor: DoctorDirectoryItem) => {
    pushPortalHistoryView('doctor-details', { doctorId: doctor.id });
    setDetailsDoctor(doctor);
    setSelectedDoctor(null);
    setSelectedSlotId(getPreferredDoctorSlot(doctor.slots)?.id || '');
    setErrorMsg('');
    bookingProfileSourceDoctorRef.current = null;
  };

  const closeDoctorModal = () => {
    const close = () => {
      setSelectedDoctor(null);
      setDetailsDoctor(null);
      setSelectedSlotId('');
      setErrorMsg('');
      bookingProfileSourceDoctorRef.current = null;
    };
    closePortalHistoryView('booking', () => closePortalHistoryView('doctor-details', close));
  };

  // 4. Quick Booking Submission
  const handleBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDoctor) return;
    if (!currentUser) {
      setShowAuthModal(true);
      return;
    }

    setSubmitting(true);
    setErrorMsg('');

    try {
      const selectedSlot = selectedDoctor.slots.find((slot) => slot.id === selectedSlotId && slot.is_active);
      if (!selectedSlot) {
        throw new Error('Select an available OPD slot before booking.');
      }
      if ((onlineBookingPausedShifts[selectedDoctor.id] || []).includes(selectedSlot.slot_name)) {
        throw new Error(`Online bookings are paused for the ${selectedSlot.slot_name} shift. Select another shift or contact the clinic.`);
      }
      const today = getClinicDateString();
      if (bookingDate < today) {
        throw new Error('Select today or a future date.');
      }
      const bookingWeekday = getWeekdayForClinicDate(bookingDate);
      if (
        selectedDoctor.opd_holiday_dates.includes(bookingDate)
        || selectedDoctor.weekly_off_days.includes(bookingWeekday)
      ) {
        throw new Error('Bookings are unavailable for this doctor on the selected date.');
      }
      if (isDoctorSlotPastEnd(selectedSlot, bookingDate, currentTime)) {
        throw new Error('The selected OPD slot has already ended.');
      }

      const cleanPhone = sanitizeMobileNumberInput(phone);
      if (!isValidIndianMobileNumber(cleanPhone)) {
        throw new Error(MOBILE_NUMBER_ERROR_MESSAGE);
      }
      const age = Number(patientAge);
      if (!Number.isInteger(age) || age < 0 || age > 120) {
        throw new Error('Please enter a valid patient age between 0 and 120.');
      }
      if (!patientGender) {
        throw new Error('Please select the patient gender.');
      }
      let qrLocation: BrowserLocation | null = null;
      let resolvedBookingSource = bookingSource;
      if (isClinicQrBooking) {
        setQrLocationStatus('checking');
        try {
          qrLocation = await getQrLocation();
          setQrLocationStatus('verified');
        } catch {
          resolvedBookingSource = 'patient_online';
          setQrLocationStatus('unavailable');
        }
      }

      const { data: currentSchedule, error: scheduleError } = await patientSupabase
        .from('doctors')
        .select('weekly_off_days, opd_holiday_dates')
        .eq('id', selectedDoctor.id)
        .single();

      if (scheduleError) throw scheduleError;

      const closureReason = getDoctorClosureReason({
        weekly_off_days: currentSchedule.weekly_off_days || [],
        opd_holiday_dates: currentSchedule.opd_holiday_dates || [],
      });
      if (closureReason) {
        throw new Error(`Bookings are unavailable for this doctor today (${closureReason}).`);
      }
      const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session) throw new Error('Your sign-in session has expired. Please sign in again.');

      let ticketData: VerifiedBookingTicket;
      const bookingResponse = await fetch('/api/payments/razorpay/order', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.access_token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          doctor_id: selectedDoctor.id,
          slot_id: selectedSlot.id,
          booking_date: bookingDate,
          booking_source: resolvedBookingSource,
          patient_name: patientName.trim(),
          phone_number: cleanPhone,
          patient_age: age,
          patient_gender: patientGender,
          ...(qrLocation && isClinicQrBooking ? {
            userLat: qrLocation.latitude,
            userLng: qrLocation.longitude,
          } : {}),
        }),
      });
      const bookingResult: unknown = await bookingResponse.json();
      if (!bookingResponse.ok) {
        const message = isObjectRecord(bookingResult) && typeof bookingResult.error === 'string'
          ? bookingResult.error
          : 'Unable to start the booking.';
        throw new Error(message);
      }

      if (isObjectRecord(bookingResult) && bookingResult.mode === 'free') {
        if (!isVerifiedBookingTicket(bookingResult.ticket)) {
          throw new Error('The free booking response was invalid.');
        }
        ticketData = bookingResult.ticket;
      } else if (isRazorpayOrderResponse(bookingResult)) {
        const order = bookingResult;
        const RazorpayCheckout = await loadRazorpayCheckout();

        ticketData = await new Promise<VerifiedBookingTicket>((resolve, reject) => {
          let completed = false;
          const fail = (error: Error) => {
            if (completed) return;
            completed = true;
            reject(error);
          };

          const checkout = new RazorpayCheckout({
            key: order.key_id,
            amount: order.amount,
            currency: order.currency,
            name: 'MediQueue',
            description: `OPD token booking - ${selectedDoctor.name}`,
            order_id: order.order_id,
            prefill: {
              name: patientName.trim(),
              contact: `+91${cleanPhone}`,
              ...(patientEmail.trim() ? { email: patientEmail.trim() } : {}),
            },
            handler: async (paymentResponse) => {
              if (completed) return;
              completed = true;
              try {
                const verifyResponse = await fetch('/api/payments/razorpay/verify', {
                  method: 'POST',
                  headers: {
                    authorization: `Bearer ${session.access_token}`,
                    'content-type': 'application/json',
                  },
                  body: JSON.stringify(paymentResponse),
                });
                const verifyResult = await verifyResponse.json();
                if (!verifyResponse.ok) throw new Error(verifyResult.error || 'Payment verification failed.');
                resolve(verifyResult.ticket as VerifiedBookingTicket);
              } catch (error) {
                reject(error instanceof Error ? error : new Error('Payment verification failed.'));
              }
            },
            modal: {
              ondismiss: () => fail(new Error('Payment was cancelled. No token was booked.')),
            },
          });

          checkout.on('payment.failed', (failure) => {
            fail(new Error(failure.error?.description || 'Payment failed. Please try again.'));
          });
          checkout.open();
        });
      } else {
        throw new Error('The booking response was invalid.');
      }

      if (patientAccountProfileUserIdRef.current !== currentUser.id) return;
      const receiptTicket: ConfirmedTicket = {
        id: ticketData.id,
        patient_user_id: currentUser.id,
        patient_name: ticketData.patient_name,
        phone: ticketData.phone_number || cleanPhone,
        doctor_name: selectedDoctor.name,
        clinic_name: selectedDoctor.clinic_name,
        room_number: selectedDoctor.room_number,
        booking_amount: Number(ticketData.booking_fee_paid ?? 0),
        status: ticketData.status,
        token_number: ticketData.token_number,
        token_code: ticketData.token_code,
        booking_date: ticketData.booking_date,
        slot_name: selectedSlot.slot_name,
        slot_start_time: selectedSlot.start_time,
        slot_end_time: selectedSlot.end_time,
        doctor_id: selectedDoctor.id,
        slot_id: selectedSlot.id,
      };
      pushPortalHistoryView('receipt', {
        ticket: receiptTicket,
        doctorId: selectedDoctor.id,
      });
      setConfirmedTicket(receiptTicket);
      setRemainingSelfServiceBookingsPerDay((remaining) =>
        remaining === null ? null : Math.max(0, remaining - 1)
      );
      setActiveTab('TRACKER');
      setIsSharedTicketViewer(false);
      setSharedTrackingCredential(null);
      setCopyTrackingLinkMessage('');
      setDetailsDoctor(null);
      bookingProfileSourceDoctorRef.current = null;

      void fetchPatientAccountProfile(currentUser.id)
        .then((profile) => {
          if (profile && patientAccountProfileUserIdRef.current === currentUser.id) {
            setPatientAccountProfile(profile);
          }
        })
        .catch((error: unknown) => {
          console.error('Refreshing patient account profile failed:', error);
        });

      setSelectedDoctor(null);
    } catch (err: unknown) {
      console.error('Booking submission failed:', err);
      setErrorMsg(getErrorMessage(err, 'Booking failed. Please try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  const loadPatientTrackerTickets = useCallback(async (showLoading = false) => {
    const requestId = trackerRequestRef.current + 1;
    trackerRequestRef.current = requestId;
    if (showLoading) setTrackerLoading(true);
    setTrackerError('');
    try {
      if (!currentUser) throw new Error('Sign in to track your bookings.');

      const { data: tickets, error: ticketErr } = await patientSupabase
        .from('tickets')
        .select(`
          id,
          patient_user_id,
          doctor_id,
          slot_id,
          token_number,
          token_code,
          booking_date,
          patient_name,
          phone_number,
          status,
          priority,
          rating,
          created_at,
          doctors (
            name,
            room_number,
            clinic_name
          ),
          doctor_slots (
            slot_name,
            start_time,
            end_time
          )
        `)
        .eq('patient_user_id', currentUser.id)
        .gte('booking_date', getClinicDateString())
        .in('status', ['waiting', 'in-consultation', 'completed', 'skipped', 'cancelled', 'expired'])
        .order('booking_date', { ascending: false })
        .order('created_at', { ascending: false });

      if (ticketErr) throw ticketErr;
      const patientTickets = tickets || [];
      const doctorIds = [...new Set(patientTickets
        .map((ticket) => ticket.doctor_id)
        .filter((doctorId): doctorId is string => Boolean(doctorId)))];
      let waitingQueue: {
        doctor_id: string | null;
        slot_id: string | null;
        booking_date: string;
        token_number: number;
        priority: string;
      }[] = [];

      if (doctorIds.length > 0) {
        const { data: queue, error: queueError } = await patientSupabase
          .from('tickets')
          .select('doctor_id, slot_id, booking_date, token_number, priority')
          .in('doctor_id', doctorIds)
          .eq('status', 'waiting')
          .gte('booking_date', getClinicDateString());

        if (queueError) throw queueError;
        waitingQueue = queue || [];
      }

      if (trackerRequestRef.current !== requestId) return;

      const nextPatientsAhead = Object.fromEntries(patientTickets.map((ticket) => [
        ticket.id,
        ticket.status === 'waiting' && ticket.doctor_id
          ? waitingQueue.filter((queuedTicket) =>
              queuedTicket.doctor_id === ticket.doctor_id
              && queuedTicket.slot_id === ticket.slot_id
              && queuedTicket.booking_date === ticket.booking_date
              && (queuedTicket.priority === 'emergency'
                ? ticket.priority !== 'emergency' || queuedTicket.token_number < ticket.token_number
                : ticket.priority !== 'emergency' && queuedTicket.token_number < ticket.token_number)
            ).length
          : 0,
      ]));
      setPatientsAheadByTicketId(nextPatientsAhead);
      setTrackerTickets(patientTickets.map((ticket) => {
        const docInfo = ticket.doctors as TrackedDoctorDetails | null;
        const slotInfo = Array.isArray(ticket.doctor_slots)
          ? ticket.doctor_slots[0]
          : ticket.doctor_slots;
        return {
          id: ticket.id,
          patient_user_id: ticket.patient_user_id,
          slot_id: ticket.slot_id || undefined,
          token_number: ticket.token_number,
          token_code: ticket.token_code,
          booking_date: ticket.booking_date,
          slot_name: slotInfo?.slot_name || 'OPD',
          slot_start_time: slotInfo?.start_time || '',
          slot_end_time: slotInfo?.end_time || '',
          patient_name: ticket.patient_name,
          phone: ticket.phone_number || '',
          doctor_name: docInfo?.name || 'Doctor',
          clinic_name: docInfo?.clinic_name || 'Care Clinic',
          room_number: docInfo?.room_number || 'Room 1',
          booking_amount: 0,
          status: ticket.status,
          priority: ticket.priority,
          created_at: ticket.created_at,
          doctor_id: ticket.doctor_id,
          rating: ticket.rating,
        };
      }));
    } catch (err: unknown) {
      if (trackerRequestRef.current !== requestId) return;
      console.error('Patient token lookup failed:', err);
      setTrackerError(getErrorMessage(err, 'Unable to load your tokens.'));
    } finally {
      if (trackerRequestRef.current === requestId) setTrackerLoading(false);
    }
  }, [currentUser]);

  useEffect(() => {
    if (!urlTrackingCredential) {
      dismissedTrackingCredentialRef.current = null;
      return;
    }
    if (
      !urlTicketId
      || dismissedTrackingCredentialRef.current === urlTrackingCredential
    ) return;
    const ticketId = urlTicketId;

    if (!authReady) return;
    let isActive = true;
    const requestId = ++linkedTrackingRequestRef.current;
    const isCurrentRequest = () => (
      isActive && linkedTrackingRequestRef.current === requestId
    );
    setActiveTab('TRACKER');

    async function loadLinkedTicket() {
      await Promise.resolve();
      if (!isCurrentRequest()) return;
      setTrackerError('');
      if (urlTicketSignature === null && !currentUser) {
        setShowAuthModal(true);
        setAuthNotice('Sign in with the account that booked this token to track it.');
        return;
      }

      setTrackerLoading(true);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ticketId)) {
        setTrackerError('This token tracking link is invalid.');
        setTrackerLoading(false);
        return;
      }

      try {
        if (urlTicketSignature !== null) {
          const credential = `${ticketId}.${urlTicketSignature}`;
          if (currentUser) {
            const { data: ownedTicket, error: ownerLookupError } = await patientSupabase
              .from('tickets')
              .select(`
                id,
                patient_user_id,
                doctor_id,
                slot_id,
                token_number,
                token_code,
                booking_date,
                patient_name,
                phone_number,
                status,
                priority,
                rating,
                created_at,
                booking_fee_paid,
                doctors (
                  name,
                  room_number,
                  clinic_name
                ),
                doctor_slots (
                  slot_name,
                  start_time,
                  end_time
                )
              `)
              .eq('id', ticketId)
              .eq('patient_user_id', currentUser.id)
              .maybeSingle();

            if (!isCurrentRequest()) return;
            if (ownerLookupError) throw ownerLookupError;
            if (ownedTicket) {
              const status = ownedTicket.booking_date < getClinicDateString()
                && ['waiting', 'skipped'].includes(ownedTicket.status)
                ? 'expired'
                : ownedTicket.status;
              const doctor = ownedTicket.doctors as TrackedDoctorDetails | null;
              const slot = Array.isArray(ownedTicket.doctor_slots)
                ? ownedTicket.doctor_slots[0]
                : ownedTicket.doctor_slots;
              setActiveTab('TRACKER');
              setIsSharedTicketViewer(false);
              setSharedTrackingCredential(null);
              setConfirmedTicket({
                id: ownedTicket.id,
                patient_user_id: ownedTicket.patient_user_id,
                token_number: ownedTicket.token_number,
                token_code: ownedTicket.token_code,
                booking_date: ownedTicket.booking_date,
                slot_name: slot?.slot_name || 'OPD',
                slot_start_time: slot?.start_time || '',
                slot_end_time: slot?.end_time || '',
                patient_name: ownedTicket.patient_name,
                phone: ownedTicket.phone_number || '',
                doctor_name: doctor?.name || 'Doctor',
                clinic_name: doctor?.clinic_name || 'Care Clinic',
                room_number: doctor?.room_number || 'Room 1',
                booking_amount: Number(ownedTicket.booking_fee_paid || 0),
                status,
                priority: ownedTicket.priority,
                created_at: ownedTicket.created_at,
                doctor_id: ownedTicket.doctor_id || undefined,
                slot_id: ownedTicket.slot_id || undefined,
                rating: ownedTicket.rating,
              });
              return;
            }
          }

          setShowAuthModal(false);
          setIsSharedTicketViewer(true);
          setSharedTrackingCredential(credential);
          setActiveTab('TRACKER');
          const snapshot = await fetchSharedTrackingSnapshot(credential);
          if (isCurrentRequest()) {
            setConfirmedTicket(toSharedConfirmedTicket(snapshot));
            setNowServingToken(snapshot.now_serving_token);
            setPatientsAhead(snapshot.patients_ahead);
          }
          return;
        }

        setIsSharedTicketViewer(false);
        setSharedTrackingCredential(null);
        const authenticatedUser = currentUser;
        if (!authenticatedUser) return;
        const { data: ticket, error } = await patientSupabase
          .from('tickets')
          .select(`
            id,
            patient_user_id,
            doctor_id,
            slot_id,
            token_number,
            token_code,
            booking_date,
            patient_name,
            phone_number,
            status,
            priority,
            rating,
            created_at,
            booking_fee_paid,
            doctors (
              name,
              room_number,
              clinic_name
            ),
            doctor_slots (
              slot_name,
              start_time,
              end_time
            )
          `)
          .eq('id', ticketId)
          .eq('patient_user_id', authenticatedUser.id)
          .maybeSingle();

        if (error) throw error;
        if (!ticket) {
          if (isCurrentRequest()) setTrackerError('This token could not be found for your account.');
          return;
        }

        const status = ticket.booking_date < getClinicDateString()
          && ['waiting', 'skipped'].includes(ticket.status)
          ? 'expired'
          : ticket.status;
        const doctor = ticket.doctors as TrackedDoctorDetails | null;
        const slot = Array.isArray(ticket.doctor_slots)
          ? ticket.doctor_slots[0]
          : ticket.doctor_slots;

        if (isCurrentRequest()) {
          setConfirmedTicket({
            id: ticket.id,
            patient_user_id: ticket.patient_user_id,
            token_number: ticket.token_number,
            token_code: ticket.token_code,
            booking_date: ticket.booking_date,
            slot_name: slot?.slot_name || 'OPD',
            slot_start_time: slot?.start_time || '',
            slot_end_time: slot?.end_time || '',
            patient_name: ticket.patient_name,
            phone: ticket.phone_number || '',
            doctor_name: doctor?.name || 'Doctor',
            clinic_name: doctor?.clinic_name || 'Care Clinic',
            room_number: doctor?.room_number || 'Room 1',
            booking_amount: Number(ticket.booking_fee_paid || 0),
            status,
            priority: ticket.priority,
            created_at: ticket.created_at,
            doctor_id: ticket.doctor_id || undefined,
            slot_id: ticket.slot_id || undefined,
            rating: ticket.rating,
          });
        }
      } catch (error: unknown) {
        console.error('WhatsApp token tracking link lookup failed:', error);
        if (isCurrentRequest()) {
          setTrackerError(getErrorMessage(error, 'Unable to load this token. Please try again.'));
        }
      } finally {
        if (isCurrentRequest()) setTrackerLoading(false);
      }
    }

    void loadLinkedTicket();
    return () => {
      isActive = false;
    };
  }, [urlTrackingCredential, urlTicketId, urlTicketSignature, authReady, currentUser]);

  useEffect(() => {
    if (activeTab !== 'TRACKER' || !currentUser) return;

    const channel = patientSupabase
      .channel(`patient-tracker-${currentUser.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets' }, () => {
        void loadPatientTrackerTickets();
      })
      .subscribe();

    return () => {
      trackerRequestRef.current += 1;
      void patientSupabase.removeChannel(channel);
    };
  }, [activeTab, currentUser, loadPatientTrackerTickets]);

  const handleOpenPatientTracker = () => {
    setConfirmedTicket(null);
    setIsSharedTicketViewer(false);
    setSharedTrackingCredential(null);
    setShowProfileMenu(false);
    setActiveTab('TRACKER');
    void loadPatientTrackerTickets(true);
  };

  const handleCopyTrackingLink = async () => {
    if (
      !confirmedTicket
      || !currentUser
      || confirmedTicket.patient_user_id !== currentUser.id
    ) {
      return;
    }

    setCopyTrackingLinkLoading(true);
    setCopyTrackingLinkMessage('');
    try {
      const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session) throw new Error('Your sign-in session has expired. Please sign in again.');

      const response = await fetch('/api/patient/tickets/tracking-link', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.access_token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ticket_id: confirmedTicket.id }),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const message = isObjectRecord(result) && typeof result.error === 'string'
          ? result.error
          : 'Unable to create the tracking link.';
        throw new Error(message);
      }
      if (!isObjectRecord(result) || typeof result.tracking_credential !== 'string') {
        throw new Error('The tracking-link response was invalid.');
      }

      const trackingUrl = new URL('/book', window.location.origin);
      trackingUrl.searchParams.set('ticket_id', result.tracking_credential);
      await navigator.clipboard.writeText(trackingUrl.toString());
      setCopyTrackingLinkMessage('Read-only tracking link copied. Anyone with the link can view this token.');
    } catch (error: unknown) {
      console.error('Copying patient tracking link failed:', error);
      setCopyTrackingLinkMessage(getErrorMessage(error, 'Unable to copy the tracking link.'));
    } finally {
      setCopyTrackingLinkLoading(false);
    }
  };

  const dismissPatientFeedback = () => {
    if (!confirmedTicket) return;
    setFeedbackDismissedTicketIds((current) => ({
      ...current,
      [confirmedTicket.id]: true,
    }));
    setRatingMessage('');
  };

  const handlePatientRating = async () => {
    if (
      !confirmedTicket
      || !currentUser
      || confirmedTicket.patient_user_id !== currentUser.id
      || isSharedTicketViewer
      || confirmedTicket.status !== 'completed'
      || confirmedTicket.rating != null
    ) return;
    if (patientRating < 1 || patientRating > 5) {
      setRatingMessage('Choose a star rating before submitting.');
      return;
    }

    setRatingSaving(true);
    setRatingMessage('');
    try {
      const submittedRating = patientRating;
      const submittedComment = patientFeedbackComment.trim();
      const { data, error } = await patientSupabase
        .from('tickets')
        .update({
          rating: submittedRating,
          rating_comment: submittedComment || null,
        })
        .eq('id', confirmedTicket.id)
        .eq('patient_user_id', currentUser.id)
        .eq('status', 'completed')
        .is('rating', null)
        .select('id')
        .maybeSingle();

      if (error) throw error;
      if (!data) throw new Error('This visit has already been rated or is not eligible for feedback.');

      setConfirmedTicket((current) => current
        ? {
            ...current,
            rating: submittedRating,
            rating_comment: submittedComment || null,
          }
        : null);
      setFeedbackDismissedTicketIds((current) => ({
        ...current,
        [confirmedTicket.id]: true,
      }));
      setPatientFeedbackComment('');
      setPatientRating(0);
      setFeedbackToast('Thank you for your feedback.');
      if (feedbackToastTimeoutRef.current !== null) {
        window.clearTimeout(feedbackToastTimeoutRef.current);
      }
      feedbackToastTimeoutRef.current = window.setTimeout(() => {
        setFeedbackToast('');
        feedbackToastTimeoutRef.current = null;
      }, 3000);
    } catch (error) {
      console.error('Failed to save patient rating:', error);
      setRatingMessage(getErrorMessage(error, 'Unable to save your feedback. Please try again.'));
    } finally {
      setRatingSaving(false);
    }
  };

  const reopenPatientFeedback = () => {
    if (!confirmedTicket) return;
    setFeedbackDismissedTicketIds((current) => {
      const next = { ...current };
      delete next[confirmedTicket.id];
      return next;
    });
    setRatingMessage('');
  };

  // 6. Cancel Ticket
  const handleCancelBooking = () => {
    if (
      !confirmedTicket
      || !currentUser
      || confirmedTicket.patient_user_id !== currentUser.id
      || isSharedTicketViewer
    ) return;

    setCancelBookingError('');
    setCancelBookingSucceeded(false);
    setShowCancelBookingModal(true);
  };

  const confirmCancelBooking = async () => {
    if (
      !confirmedTicket
      || !currentUser
      || confirmedTicket.patient_user_id !== currentUser.id
      || isSharedTicketViewer
    ) return;

    setCancelLoading(true);
    setCancelBookingError('');

    try {
      const { data: { session }, error: sessionError } = await patientSupabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session) throw new Error('Your sign-in session has expired. Please sign in again.');

      const response = await fetch('/api/patient/tickets/cancel', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.access_token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ticket_id: confirmedTicket.id }),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const message = isObjectRecord(result) && typeof result.error === 'string'
          ? result.error
          : 'Unable to cancel token. Please contact the clinic reception.';
        throw new Error(message);
      }
      if (
        !isObjectRecord(result)
        || result.result !== 'cancelled'
        || typeof result.free_token_credited !== 'boolean'
      ) {
        throw new Error('The cancellation response was invalid. Please refresh and try again.');
      }

      if (result.free_token_credited) {
        setPatientAccountProfile((profile) => profile
          ? { ...profile, free_tokens_balance: profile.free_tokens_balance + 1 }
          : profile);
      }
      setConfirmedTicket(null);
      setPatientName('');
      setPhone('');
      setCancelBookingSucceeded(true);
    } catch (err: unknown) {
      setCancelBookingError(getErrorMessage(err, 'Unable to cancel token. Please contact the counter.'));
    } finally {
      setCancelLoading(false);
    }
  };

  const hasReferralFreeToken = globalFreeModeEnabled === false
    && Boolean(currentUser)
    && !patientAccountProfileLoading
    && (patientAccountProfile?.free_tokens_balance ?? 0) > 0;
  const hasFreeToken = isClinicQrBooking || globalFreeModeEnabled === true || hasReferralFreeToken;
  const bookingFeeLabel = isClinicQrBooking
    ? globalFreeModeEnabled === true || hasReferralFreeToken
      ? 'Free token available'
      : 'Free within 200m'
    : globalFreeModeEnabled === true
      ? 'Free token'
      : globalFreeModeEnabled === false
        ? !currentUser
          ? 'Sign in for fee details'
          : patientAccountProfileLoading
            ? 'Checking free tokens'
            : patientAccountProfile
              ? hasFreeToken ? 'Free token available' : 'Platform fee'
              : 'Fee shown at booking'
        : 'Fee shown at booking';
  const patientCancellationClosed = Boolean(
    confirmedTicket
    && confirmedTicket.status === 'waiting'
    && isPatientCancellationClosed(
      { start_time: confirmedTicket.slot_start_time },
      confirmedTicket.booking_date,
      currentTime
    )
  );
  const confirmedTicketSlotPhase = confirmedTicket
    ? getDoctorSlotPhase({
      start_time: confirmedTicket.slot_start_time,
      end_time: confirmedTicket.slot_end_time,
    }, confirmedTicket.booking_date, currentTime)
    : null;
  const confirmedTicketWaitingBeforeShift = confirmedTicket?.status === 'waiting'
    && confirmedTicketSlotPhase === 'before';
  const confirmedTicketIsCurrentlyServing = [
    'in-consultation',
    'in_progress',
    'in-progress',
    'called',
  ].includes(confirmedTicket?.status?.toLowerCase() || '');
  const confirmedTicketOvertime = confirmedTicket?.status === 'waiting'
    && confirmedTicketSlotPhase === 'completed';
  const confirmedTicketIsNextInLine = confirmedTicket?.status === 'waiting'
    && patientsAhead === 0
    && (
      confirmedTicketOvertime
      || confirmedTicketSlotPhase === 'active'
      || confirmedTicketSlotPhase === null
    );
  const confirmedEstimatedWait = liveEstimatedWait;
  const printReceiptState = confirmedTicket
    && !isSharedTicketViewer
    && confirmedTicket.booking_amount > 0
    && confirmedTicket.patient_user_id === currentUser?.id
    && paymentReceiptState?.ticketId === confirmedTicket.id
    ? paymentReceiptState
    : null;
  const paymentReceiptRequired = Boolean(
    confirmedTicket
    && confirmedTicket.booking_amount > 0
    && !isSharedTicketViewer
  );
  const confirmedTicketShiftName = confirmedTicket?.slot_name.trim() ?? '';
  const confirmedTicketShiftLabel = confirmedTicketShiftName
    ? translatePatientShiftName(
      locale,
      confirmedTicketShiftName.toLowerCase().endsWith(' shift')
        ? confirmedTicketShiftName
        : `${confirmedTicketShiftName} Shift`
    )
    : '';
  const nowServingTokenLabel = nowServingToken?.trim();
  const modalDoctor = selectedDoctor ?? detailsDoctor;
  const historyDetailsTicket = selectedHistoryTicket;
  const historyDetailsDoctor = historyDetailsTicket
    ? Array.isArray(historyDetailsTicket.doctors)
      ? historyDetailsTicket.doctors[0]
      : historyDetailsTicket.doctors
    : null;
  const historyDetailsReceiptState = historyDetailsTicket
    && historySlipPreview?.ticket.id === historyDetailsTicket.id
    ? historySlipPreview
    : null;
  const historyDetailsReceipt = historyDetailsReceiptState?.status === 'ready'
    ? historyDetailsReceiptState.receipt
    : null;
  const historyDetailsIsPaid = Boolean(
    historyDetailsTicket
    && hasOriginalPaymentEvidence(historyDetailsTicket, historyDetailsReceipt)
  );
  const historyDetailsHasCancellationCredit = Boolean(
    historyDetailsTicket
    && historyDetailsIsPaid
    && historyDetailsTicket.status === 'cancelled'
    && historyDetailsTicket.cancellation_free_token_credited_at
  );
  const historyDetailsHasWalletCreditUsed = historyDetailsTicket?.wallet_credit_used === true;
  const historyDetailsHasWalletEvent = historyDetailsHasCancellationCredit
    || historyDetailsHasWalletCreditUsed;
  const historyDetailsStatusClass = historyDetailsTicket?.status === 'completed'
    ? 'bg-emerald-50 text-emerald-700'
    : historyDetailsTicket?.status === 'cancelled'
      ? 'bg-rose-50 text-rose-700'
      : historyDetailsTicket?.status === 'skipped'
        ? 'bg-amber-50 text-amber-700'
        : historyDetailsTicket?.status === 'expired'
          ? 'bg-slate-100 text-slate-600'
          : 'bg-blue-50 text-blue-700';
  const historyDetailsShortBookingId = historyDetailsTicket?.id.slice(0, 8).toUpperCase() ?? '';
  const handleBookNewToken = useCallback(() => {
    const url = new URL(window.location.href);
    const currentCredential = url.searchParams.get('ticket_id');
    if (currentCredential) {
      dismissedTrackingCredentialRef.current = currentCredential;
    }
    url.searchParams.delete('ticket_id');
    url.searchParams.delete('signature');
    const historyState = window.history.state && typeof window.history.state === 'object'
      ? { ...window.history.state }
      : {};
    delete historyState.mediQueueView;
    delete historyState.mediQueuePayload;
    window.history.replaceState(
      historyState,
      '',
      `${url.pathname}${url.search}${url.hash}`
    );
    linkedTrackingRequestRef.current += 1;
    trackerRequestRef.current += 1;
    setActiveTab('DIRECTORY');
    setConfirmedTicket(null);
    setIsSharedTicketViewer(false);
    setSharedTrackingCredential(null);
    setTrackerError('');
    setTrackerLoading(false);
    setNowServingToken(null);
    setPatientsAhead(0);
    setPatientsAheadByTicketId({});
    setLiveEstimatedWait(null);
    setWaitTimeUnavailable(false);
    setTrackedDoctor(null);
    setExpandedConfirmedTicketId(null);
    setShowAuthModal(false);
    setAuthNotice('');
  }, []);
  return (
    <div className="booking-motion-root min-h-screen scroll-smooth bg-slate-50 pb-16 text-slate-900">
      {confirmedTicket && (
        <PrintableTokenSlip
          bookingId={confirmedTicket.id}
          tokenCode={confirmedTicket.token_code}
          clinicName={confirmedTicket.clinic_name}
          doctorName={confirmedTicket.doctor_name}
          roomNumber={confirmedTicket.room_number}
          slotName={confirmedTicket.slot_name}
          startTime={confirmedTicket.slot_start_time}
          endTime={confirmedTicket.slot_end_time}
          visitDate={confirmedTicket.booking_date}
          patientName={confirmedTicket.patient_name}
          phone={confirmedTicket.phone}
          payment={printReceiptState?.status === 'ready' ? printReceiptState.receipt : null}
          isSharedView={isSharedTicketViewer}
          printedAt={printGeneratedAt}
          isPrintActive={!historySlipPreview}
          originalAmountPaid={confirmedTicket.booking_amount}
          isCancelled={confirmedTicket.status === 'cancelled'}
        />
      )}
      {scheduleUpdateToast && (
        <div
          className="fixed right-4 top-4 z-50 flex max-w-sm items-center gap-2 rounded-xl border border-emerald-200 bg-white px-4 py-3 text-sm font-semibold text-emerald-800 shadow-lg"
          role="status"
          aria-live="polite"
        >
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
          <span className="flex-1">{scheduleUpdateToast}</span>
          <button
            type="button"
            onClick={() => setScheduleUpdateToast('')}
            aria-label={t('Dismiss schedule update notification')}
            className="text-emerald-600 hover:text-emerald-800"
          >
            <XCircle className="h-4 w-4" />
          </button>
        </div>
      )}
      {patientAccountToast && (
        <div
          className="fixed right-4 top-20 z-50 flex max-w-sm items-center gap-2 rounded-xl border border-emerald-200 bg-white px-4 py-3 text-sm font-semibold text-emerald-800 shadow-lg"
          role="status"
          aria-live="polite"
        >
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
          <span className="flex-1">{t(patientAccountToast)}</span>
          <button
            type="button"
            onClick={() => setPatientAccountToast('')}
            aria-label={t('Dismiss account notification')}
            className="text-emerald-600 hover:text-emerald-800"
          >
            <XCircle className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Header Banner */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950 text-white shadow-sm backdrop-blur-md print:hidden">
        <div className="mx-auto max-w-5xl px-4 py-4 sm:px-6 sm:py-5">
          <div className="flex items-center justify-between gap-3 sm:gap-4">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-lg shadow-blue-500/25 sm:h-11 sm:w-11">
                <Stethoscope className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <h1 className="truncate text-sm font-black tracking-tight min-[420px]:text-base sm:text-xl">
                  <span className="min-[420px]:hidden">MediQueue</span>
                  <span className="hidden min-[420px]:inline">{t('MediQueue Patient Portal')}</span>
                </h1>
                <p className="hidden truncate text-[10px] text-slate-400 min-[420px]:block sm:text-xs">
                  {t('Quick token booking & real-time queue tracker')}
                </p>
              </div>
            </div>

            <div className="ml-auto flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={handleBookNewToken}
                aria-label={t('Book New Token')}
                className="min-h-10 shrink-0 whitespace-nowrap rounded-xl border border-transparent bg-blue-600 px-2 py-2 text-[10px] font-bold text-white shadow-lg shadow-blue-900/20 transition-all hover:bg-blue-500 hover:shadow-blue-900/30 cursor-pointer sm:min-h-11 sm:border-0 sm:px-4 sm:py-2.5 sm:text-xs"
              >
                <span className="min-[420px]:hidden">{t('Book')}</span>
                <span className="hidden min-[420px]:inline">{t('Book New Token')}</span>
              </button>

              {currentUser && (
                <div ref={profileMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    aria-label={t('Open profile menu')}
                    aria-expanded={showProfileMenu}
                    onClick={() => setShowProfileMenu((open) => !open)}
                    className="group flex min-h-10 min-w-0 items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-2 py-2 text-left shadow-lg shadow-black/10 transition-all hover:border-blue-400 hover:bg-slate-800 cursor-pointer sm:min-h-11 sm:gap-2 sm:px-2.5 sm:py-2.5"
                  >
                    <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-400 to-indigo-500 text-[8px] font-black text-white shadow-inner sm:h-4 sm:w-4 sm:text-[9px]">
                      {(String(currentUser.user_metadata?.full_name || currentUser.email || 'P').trim().charAt(0) || 'P').toUpperCase()}
                    </span>
                    <span className="hidden min-w-0 max-w-16 truncate text-[10px] font-bold text-white min-[420px]:block sm:max-w-32 sm:text-xs">
                      {String(currentUser.user_metadata?.full_name || currentUser.email || 'Patient')}
                    </span>
                    <ChevronDown className={`h-3 w-3 shrink-0 text-slate-400 transition-transform group-hover:text-white sm:h-3.5 sm:w-3.5 ${showProfileMenu ? 'rotate-180' : ''}`} />
                  </button>

                  {showProfileMenu && (
                    <div className="absolute right-0 top-[calc(100%+0.75rem)] z-40 max-h-[min(80vh,40rem)] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-3xl border border-slate-200 bg-white text-slate-900 shadow-2xl shadow-slate-950/20">
                  <div className="border-b border-slate-800 bg-slate-950 px-4 py-4 text-white">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-blue-600 text-base font-black text-white ring-1 ring-blue-400">
                          {(String(currentUser.user_metadata?.full_name || currentUser.email || 'P').trim().charAt(0) || 'P').toUpperCase()}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="whitespace-normal break-words text-sm font-black">{String(currentUser.user_metadata?.full_name || 'Patient')}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={openPatientSettings}
                        aria-label={t('Open patient settings')}
                        title={t('Patient Settings')}
                        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-700 text-slate-300 transition hover:border-blue-400 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                      >
                        <Settings className="h-4 w-4" />
                      </button>
                    </div>
                    <p className="mt-3 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">{t('Patient account')}</p>
                  </div>
                  <div className="space-y-1 p-2">
                    {globalFreeModeEnabled === false && (
                      <div className="space-y-3 rounded-2xl bg-blue-50 px-3 py-3">
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-xs font-bold text-slate-700">{t('Free Tokens Left')}</span>
                          <span className="rounded-full bg-white px-2.5 py-1 text-xs font-black text-blue-700 shadow-sm">
                            {patientAccountProfileLoading
                              ? t('Loading...')
                              : patientAccountProfile?.free_tokens_balance ?? '--'}
                          </span>
                        </div>
                      </div>
                    )}
                    {patientAccountProfileError && (
                      (globalFreeModeEnabled === false || referralSystemEnabled) && (
                        <p className="px-3 py-1 text-[10px] leading-4 text-rose-600" role="status">
                          {t(patientAccountProfileError)}
                        </p>
                      )
                    )}
                    {referralSystemEnabled && (
                      <div className="space-y-2 rounded-2xl bg-blue-50 px-3 py-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="min-w-0">
                            <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500">{t('Referral Code')}</span>
                            <span className="mt-1 block break-all font-mono text-sm font-black text-slate-800">
                              {patientAccountProfileLoading
                                ? t('Loading...')
                                : patientAccountProfile?.referral_code || '--'}
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopyReferralCode()}
                            disabled={!patientAccountProfile?.referral_code}
                            aria-label={t('Copy referral code')}
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-blue-200 bg-white px-3 py-2 text-xs font-bold text-blue-700 transition-colors hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {referralCopyMessage === 'Referral code copied.'
                              ? <Check className="h-3.5 w-3.5" />
                              : <Copy className="h-3.5 w-3.5" />}
                            {referralCopyMessage === 'Referral code copied.' ? t('Copied') : t('Copy')}
                          </button>
                        </div>
                        {referralCopyMessage && (
                          <p
                            className={`text-[10px] leading-4 ${
                              referralCopyMessage === 'Referral code copied.' ? 'text-emerald-700' : 'text-rose-600'
                            }`}
                            role="status"
                          >
                            {t(referralCopyMessage)}
                          </p>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleOpenPatientTracker()}
                      className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-xs font-bold text-slate-600 transition-colors hover:bg-blue-50 hover:text-blue-700 cursor-pointer"
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                        <Compass className="h-4 w-4" />
                      </span>
                      <span>{t('Track My Turn')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleOpenHistory}
                      className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-xs font-bold text-slate-600 transition-colors hover:bg-blue-50 hover:text-blue-700 cursor-pointer"
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
                        <HistoryIcon className="h-4 w-4" />
                      </span>
                      <span>{t('Booking History')}</span>
                    </button>
                    <div className="my-1 border-t border-slate-100" />
                    <div className="flex items-center justify-between gap-3 rounded-2xl px-3 py-3">
                      <span className="flex min-w-0 items-center gap-3">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                          <Bell className="h-4 w-4" />
                        </span>
                        <span className="block text-xs font-bold text-slate-700">{t('Call alerts')}</span>
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-label={t('Call alerts')}
                        aria-checked={callAlertsEnabled}
                        disabled={callAlertLoading || !currentUser || callAlertPreference?.userId !== currentUser.id}
                        onClick={() => void (callAlertsEnabled ? disableCallAlerts() : enableCallAlerts())}
                        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                          callAlertsEnabled ? 'bg-blue-600' : 'bg-slate-300'
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                            callAlertsEnabled ? 'left-[22px]' : 'left-0.5'
                          }`}
                        />
                      </button>
                    </div>
                    {callAlertMessage && (
                      <p className="px-3 pb-2 text-[10px] font-medium leading-4 text-slate-500" role="status">
                        {t(callAlertMessage)}
                      </p>
                    )}
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      onClick={handlePatientLogout}
                      disabled={authLoading}
                      className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-xs font-bold text-rose-600 transition-colors hover:bg-rose-50 disabled:opacity-50 cursor-pointer"
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
                        <LogOut className="h-4 w-4" />
                      </span>
                      <span>{t(authLoading ? 'Signing out...' : 'Log Out')}</span>
                    </button>
                  </div>
                    </div>
                  )}
                </div>
              )}

              {!currentUser && authReady && (
                <button
                  type="button"
                  onClick={() => {
                    setAuthTab('login');
                    setShowAuthModal(true);
                  }}
                  className="flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-blue-500/40 bg-blue-600 px-2 py-2.5 text-[10px] font-bold text-white transition-colors hover:bg-blue-700 cursor-pointer sm:min-h-11 sm:px-4 sm:text-xs"
                >
                  <UserRound className="h-3.5 w-3.5" />
                  {t('Sign In')}
                </button>
              )}
              <PatientLanguageToggle />
            </div>
        </div>
        </div>
      </header>

      {activeTab === 'DIRECTORY' && !isTrackingTicketView && (
        <div className="mx-auto mt-5 max-w-5xl px-4 sm:px-6">
          <div className="flex w-full flex-col items-stretch gap-3 sm:flex-row sm:items-center">
            <div className="relative min-w-0 flex-1">
              <div className="absolute inset-y-0 left-0 z-10 flex items-center pl-4 text-slate-400">
                <Search className="h-5 w-5" />
              </div>
              <label className="sr-only" htmlFor="doctor-directory-search">
                {t('Search doctors, clinics, specialties, cities, and addresses')}
              </label>
              <IndianCityField
                id="doctor-directory-search"
                required={false}
                value={searchQuery}
                onChange={setSearchQuery}
                placeholder={t('Search doctors, clinics, or cities...')}
                showNoMatches={false}
                clearable
                className="w-full min-w-0 rounded-2xl border border-slate-200 bg-white py-3.5 pl-12 pr-12 text-sm text-slate-900 shadow-sm transition-all placeholder-slate-400 focus:border-transparent focus:outline-hidden focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <LocationPicker
              knownLocations={doctors.map((doctor) => ({
                city: doctor.clinic_city,
                latitude: doctor.clinic_latitude,
                longitude: doctor.clinic_longitude,
              }))}
              isTrackingTicketView={isTrackingTicketView}
              onSelectionChange={setLocationSelection}
            />
          </div>
        </div>
      )}

      {/* Main Container */}
      <main className="max-w-5xl mx-auto px-4 sm:px-6 mt-8 sm:mt-10">
        
        {/* VIEW 1: ACTIVE / CONFIRMED TOKEN SLIP & LIVE TRACKER */}
        {confirmedTicket && (
          <>
          <div className="mb-10 max-w-md mx-auto bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in duration-200">
            
            {/* Dynamic Status Header */}
            <div className={`p-6 text-white text-center transition-all ${
              confirmedTicket.status === 'cancelled'
                ? 'bg-rose-600'
                : confirmedTicket.status === 'expired'
                ? 'bg-slate-600'
                : confirmedTicket.status === 'skipped'
                ? 'bg-amber-600'
                : confirmedTicket.status === 'completed'
                ? 'bg-emerald-600'
                : confirmedTicketIsCurrentlyServing
                ? 'bg-blue-600 animate-pulse'
                : confirmedTicketOvertime
                ? 'bg-amber-600'
                : confirmedTicketIsNextInLine
                ? 'bg-indigo-600'
                : 'bg-slate-900'
            }`}>
              {confirmedTicket.status === 'cancelled'
                ? <XCircle className="w-12 h-12 mx-auto mb-2 text-white/90" />
                : <CheckCircle2 className="w-12 h-12 mx-auto mb-2 text-white/90" />}
              <h2 className="text-xl font-black tracking-tight">
                {t(confirmedTicket.status === 'cancelled'
                  ? 'Token Cancelled'
                  : confirmedTicket.status === 'expired'
                  ? 'Token Expired'
                  : confirmedTicket.status === 'skipped'
                  ? 'Token Skipped'
                  : confirmedTicket.status === 'completed'
                  ? 'Consultation Completed'
                  : confirmedTicketIsCurrentlyServing
                  ? '🔔 It’s Your Turn! Please Enter Cabin'
                  : confirmedTicketWaitingBeforeShift
                  ? confirmedTicketShiftLabel
                    ? 'Queued for {shift}'
                    : 'Token Confirmed'
                  : confirmedTicketIsNextInLine
                  ? 'You Are Next in Line!'
                  : confirmedTicketOvertime
                  ? 'Overtime · Queue Active'
                  : 'Token Confirmed & Queued', {
                    shift: confirmedTicketShiftLabel || '',
                  })}
              </h2>
              <p className="text-xs text-white/80 mt-0.5">
                {t(confirmedTicket.status === 'cancelled'
                  ? 'This token has been cancelled and is no longer active.'
                  : confirmedTicket.status === 'expired'
                  ? 'This token was not served on its booking day. Please book a new token if you still need a consultation.'
                  : confirmedTicket.status === 'skipped'
                  ? 'Please visit the reception counter to reactivate your token.'
                  : confirmedTicket.status === 'completed'
                  ? 'Thank you for visiting! Wishing you a speedy recovery.'
                  : confirmedTicketIsCurrentlyServing
                  ? 'You are now in consultation. Please proceed to {room}.'
                  : confirmedTicketWaitingBeforeShift
                  ? 'The {shift} has not started yet.'
                  : confirmedTicketIsNextInLine
                  ? confirmedTicketOvertime
                    ? 'The scheduled shift has ended, and you are next in line. Please be ready to enter when called.'
                    : 'You are next in line. Please be ready to enter when called.'
                  : confirmedTicketOvertime
                  ? 'The scheduled shift has ended, but your token is still queued.'
                  : 'Your token is queued. Live updates are active; keep this screen open.', {
                    room: formatRoomLabel(confirmedTicket.room_number, locale),
                    shift: confirmedTicketShiftLabel || t('scheduled shift'),
                  })}
              </p>
              {isSharedTicketViewer && (
                <p className="mt-3 rounded-xl bg-white/15 px-3 py-2 text-xs font-semibold text-white">
                  {t('Read-only shared view. Signing in opens only your account; it won’t unlock this ticket.')}
                </p>
              )}
              {isSharedTicketViewer && trackerError && (
                <p role="status" className="mt-2 text-xs font-semibold text-white/90">
                  {t(trackerError)}
                </p>
              )}
              {trackedDoctor && trackedDoctor.id === confirmedTicket.doctor_id && trackedDoctor.opd_status === 'PAUSED' && (
                <div className="mt-4 flex min-h-12 items-start gap-2 rounded-xl bg-amber-500 p-3 text-left text-xs font-bold leading-4 text-white shadow-sm animate-pulse">
                  <Volume2 className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0 break-words">{t('Notice: {message}', {
                    message: trackedDoctor.broadcast_message || t('Doctor is temporarily delayed.'),
                  })}</span>
                </div>
              )}
            </div>

            <div className="p-6 sm:p-8 space-y-6">
              
              {/* Token Number Display */}
              <div className="text-center py-4 bg-slate-50 rounded-2xl border border-slate-200/60">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-widest block mb-1">
                  {t('Your Token Number')}
                </span>
                <span className="text-5xl font-black text-blue-600 tracking-tight font-mono">
                  {confirmedTicket.token_code}
                </span>
                <p className="mt-2 text-xs font-semibold text-slate-600">
                  {translatePatientShiftName(locale, confirmedTicket.slot_name)}
                  {confirmedTicket.slot_start_time && confirmedTicket.slot_end_time
                    ? ` · ${formatPatientScheduleText(locale, formatDoctorSlotTiming({
                      start_time: confirmedTicket.slot_start_time,
                      end_time: confirmedTicket.slot_end_time,
                    }))}`
                    : ''}
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  {new Date(`${confirmedTicket.booking_date}T12:00:00`).toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })}
                </p>
              </div>

              {/* LIVE QUEUE OR COMPLETED SUMMARY */}
              {['cancelled', 'expired', 'skipped', 'completed'].includes(confirmedTicket.status) ? null : (
                <ConfirmedTokenQueueSummary
                  nowServingTokenLabel={nowServingTokenLabel}
                  patientsAhead={patientsAhead}
                  isCurrentlyServing={confirmedTicketIsCurrentlyServing}
                  waitingBeforeShift={confirmedTicketWaitingBeforeShift}
                  estimatedWait={confirmedEstimatedWait}
                  waitTimeUnavailable={waitTimeUnavailable}
                  overtime={confirmedTicketOvertime}
                  slotStartTime={confirmedTicket.slot_start_time}
                  ticketId={confirmedTicket.id}
                  tooltipId={scheduleTooltip?.id ?? null}
                  onToggleTooltip={toggleScheduleTooltip}
                />
              )}

              <button
                type="button"
                aria-expanded={expandedConfirmedTicketId === confirmedTicket.id}
                aria-controls="confirmed-ticket-details"
                onClick={() => setExpandedConfirmedTicketId((currentId) =>
                  currentId === confirmedTicket.id ? null : confirmedTicket.id
                )}
                className="flex min-h-8 w-full items-center justify-center gap-1.5 py-1 text-xs font-bold text-slate-600 transition hover:text-blue-700 focus-visible:rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 cursor-pointer print:hidden"
              >
                {t(expandedConfirmedTicketId === confirmedTicket.id ? 'Show less' : 'Show more details')}
                <ChevronDown className={`h-4 w-4 transition-transform ${expandedConfirmedTicketId === confirmedTicket.id ? 'rotate-180' : ''}`} />
              </button>

              <div id="confirmed-ticket-details" hidden={expandedConfirmedTicketId !== confirmedTicket.id}>
                <div className="space-y-3 border-y border-slate-100 py-4 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-400">{t('Patient')}:</span>
                    <span className="font-bold text-slate-800">{confirmedTicket.patient_name}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-400">{t('Clinic')}:</span>
                    <span className="font-bold text-slate-800">{confirmedTicket.clinic_name}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-400">{t('Doctor')}:</span>
                    <span className="font-bold text-slate-800">{confirmedTicket.doctor_name} ({confirmedTicket.room_number})</span>
                  </div>
                  {!isSharedTicketViewer && (
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-400">{t('Registered Mobile')}:</span>
                      <span className="font-bold text-slate-800">+91 {confirmedTicket.phone}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-400">{t('Status')}:</span>
                    <span className={`text-xs font-black uppercase ${
                      confirmedTicket.status === 'expired'
                        ? 'text-slate-600'
                        : confirmedTicket.status === 'cancelled'
                        ? 'text-rose-600'
                        : confirmedTicket.status === 'skipped'
                        ? 'text-amber-600'
                        : confirmedTicket.status === 'completed'
                        ? 'text-emerald-600'
                        : confirmedTicket.status === 'in-consultation'
                        ? 'text-blue-600'
                        : 'text-amber-600'
                    }`}>
                      {t(confirmedTicket.status === 'cancelled'
                        ? 'Token Cancelled'
                        : confirmedTicket.status === 'expired'
                        ? 'Token Expired'
                        : confirmedTicket.status === 'skipped'
                        ? 'Token Skipped'
                        : confirmedTicket.status === 'completed'
                        ? 'Completed'
                        : confirmedTicket.status === 'in-consultation'
                        ? 'Consulting Now'
                        : 'In Waiting Line')}
                    </span>
                  </div>
                </div>

                <p className="mt-4 rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-center text-xs font-medium leading-relaxed text-blue-800">
                  {t('Doctor consultation fees, if applicable, are payable directly at the clinic/hospital.')}
                </p>
              </div>

              {/* Action Buttons */}
              <div className={`print:hidden ${confirmedTicket.status === 'waiting' ? 'grid grid-cols-2 gap-2.5' : 'space-y-2.5'}`}>
                {!isSharedTicketViewer
                  && currentUser?.id === confirmedTicket.patient_user_id
                  && (
                    <>
                      <button
                        type="button"
                        disabled={copyTrackingLinkLoading}
                        onClick={() => void handleCopyTrackingLink()}
                        className={`w-full px-2 py-3 rounded-xl border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 text-xs font-bold transition-colors cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50 print:hidden ${
                          confirmedTicket.status === 'waiting' ? 'col-span-2' : ''
                        }`}
                      >
                        <Copy className="w-4 h-4" />
                        <span>{t(copyTrackingLinkLoading ? 'Creating Link...' : 'Copy Read-Only Tracking Link')}</span>
                      </button>
                      {copyTrackingLinkMessage && (
                        <p
                          role="status"
                          className={`text-center text-xs font-semibold ${
                            copyTrackingLinkMessage.startsWith('Read-only')
                              ? 'text-emerald-700'
                              : 'text-rose-600'
                          } ${confirmedTicket.status === 'waiting' ? 'col-span-2' : ''}`}
                        >
                          {t(copyTrackingLinkMessage)}
                        </p>
                      )}
                    </>
                  )}
                <div className={`flex w-full items-center gap-2.5 ${confirmedTicket.status === 'waiting' ? 'col-span-2' : ''}`}>
                  <button
                    type="button"
                    disabled={paymentReceiptRequired && printReceiptState?.status !== 'ready'}
                    onClick={() => {
                      setPrintGeneratedAt(new Date().toISOString());
                      const hasPaidReceiptEvidence = confirmedTicket.booking_amount > 0
                        || (printReceiptState?.status === 'ready' && printReceiptState.receipt.kind === 'paid');
                      printWithDocumentTitle(hasPaidReceiptEvidence);
                    }}
                    className="flex h-11 min-w-0 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-slate-900 px-2 text-xs font-bold text-white transition-colors hover:bg-black cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Printer className="w-4 h-4 shrink-0" />
                    <span>
                      {paymentReceiptRequired && !printReceiptState
                        ? t('Loading receipt...')
                        : t('Print / Save Slip')}
                    </span>
                  </button>

                  {confirmedTicket.status === 'waiting'
                    && !isSharedTicketViewer
                    && currentUser?.id === confirmedTicket.patient_user_id
                    && !patientCancellationClosed && (
                      <button
                        type="button"
                        disabled={cancelLoading}
                        onClick={handleCancelBooking}
                        className="flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-rose-200 px-2 text-[10px] font-bold text-rose-600 transition-colors hover:bg-rose-50 cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-4 h-4 shrink-0" />
                        <span>{t(cancelLoading ? 'Cancelling Token...' : 'Cancel My Booking')}</span>
                      </button>
                    )}
                </div>
                {printReceiptState?.status === 'error' && (
                  <p role="alert" className="col-span-2 text-center text-xs font-semibold text-rose-700">
                    {t(printReceiptState.message)}
                  </p>
                )}

                {confirmedTicket.status === 'waiting'
                  && !isSharedTicketViewer
                  && currentUser?.id === confirmedTicket.patient_user_id
                  && patientCancellationClosed && (
                    <p className="col-span-2 rounded-xl bg-amber-50 px-3 py-2 text-center text-[11px] font-semibold text-amber-800">
                      {t('Need to cancel? Please call clinic reception.')}
                    </p>
                  )}

                {confirmedTicket.status === 'completed'
                  && confirmedTicket.rating == null
                  && !isSharedTicketViewer
                  && currentUser?.id === confirmedTicket.patient_user_id && (
                    <button
                      type="button"
                      onClick={reopenPatientFeedback}
                      className="w-full rounded-xl py-2 text-center text-xs font-bold text-amber-700 transition-colors hover:bg-amber-50"
                    >
                      {t('Rate Visit')}
                    </button>
                  )}

              </div>

            </div>
          </div>
          </>
        )}

        {showPatientFeedbackModal && confirmedTicket && (
          <div
            className="booking-modal-backdrop fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) dismissPatientFeedback();
            }}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="patient-feedback-title"
              aria-describedby="patient-feedback-description"
              onKeyDown={(event) => {
                if (event.key === 'Escape' && !ratingSaving) dismissPatientFeedback();
              }}
              className="booking-bottom-sheet relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl sm:p-8"
            >
              <button
                type="button"
                aria-label={t('Close feedback')}
                disabled={ratingSaving}
                onClick={dismissPatientFeedback}
                className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full text-2xl leading-none text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"
              >
                <span aria-hidden="true">×</span>
              </button>

              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-500">
                <Star className="h-6 w-6 fill-current" />
              </div>
              <h2 id="patient-feedback-title" className="text-center text-xl font-black text-slate-900">
                {t('How was your visit?')}
              </h2>
              <p id="patient-feedback-description" className="mt-2 text-center text-sm text-slate-600">
                {t('Rate your consultation with Dr.')} <span className="font-bold text-slate-800">{confirmedTicket.doctor_name.replace(/^(?:Dr\.?\s*)+/i, '')}</span>
              </p>

              <div className="mt-6 flex justify-center gap-2" role="radiogroup" aria-label={t('Rate your consultation')}>
                {[1, 2, 3, 4, 5].map((rating) => (
                  <button
                    key={rating}
                    type="button"
                    role="radio"
                    aria-label={`${rating} out of 5 stars`}
                    aria-checked={patientRating === rating}
                    disabled={ratingSaving}
                    onClick={() => {
                      setPatientRating(rating);
                      setRatingMessage('');
                    }}
                    className={`flex h-12 w-12 items-center justify-center rounded-xl border transition ${
                      patientRating >= rating
                        ? 'border-amber-300 bg-amber-100 text-amber-500'
                        : 'border-slate-200 bg-white text-slate-300 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-400'
                    } disabled:cursor-not-allowed disabled:opacity-60`}
                  >
                    <Star className="h-6 w-6 fill-current" />
                  </button>
                ))}
              </div>

              <label htmlFor="patient-feedback-comment" className="mt-6 block text-sm font-bold text-slate-700">
                {t('Comments (optional)')}
              </label>
              <textarea
                id="patient-feedback-comment"
                rows={4}
                maxLength={2000}
                value={patientFeedbackComment}
                onChange={(event) => setPatientFeedbackComment(event.target.value)}
                placeholder={t('Share any comments about your visit (optional)...')}
                disabled={ratingSaving}
                className="mt-2 w-full resize-y rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 disabled:opacity-60"
              />

              {ratingMessage && (
                <p role="alert" className="mt-3 text-center text-xs font-semibold text-rose-700">
                  {t(ratingMessage)}
                </p>
              )}

              <button
                type="button"
                disabled={ratingSaving || patientRating === 0}
                onClick={() => void handlePatientRating()}
                className="mt-5 w-full rounded-xl bg-blue-600 px-4 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t(ratingSaving ? 'Submitting...' : 'Submit Feedback')}
              </button>
              <button
                type="button"
                disabled={ratingSaving}
                onClick={dismissPatientFeedback}
                className="mt-2 w-full rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"
              >
                {t('Maybe Later')}
              </button>
            </section>
          </div>
        )}

        {feedbackToast && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-6 left-1/2 z-[110] flex -translate-x-1/2 items-center gap-2 rounded-full bg-emerald-700 px-5 py-3 text-sm font-semibold text-white shadow-xl"
          >
            <CheckCircle2 className="h-4 w-4" />
            {t(feedbackToast)}
          </div>
        )}

        {/* VIEW 2: TRACK MY TOKEN TAB */}
        {activeTab === 'TRACKER' && currentUser && !confirmedTicket && (
          <div className="mx-auto max-w-2xl">
            <div className="mb-5 flex items-center gap-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
                <Compass className="h-6 w-6" />
              </div>
              <div>
                <h2 className="text-lg font-black text-slate-900">{t('Track My Turn')}</h2>
                <p className="mt-1 text-xs text-slate-500">{t('Choose one of your bookings to view its live queue status.')}</p>
              </div>
            </div>

            {trackerError && (
              <div role="alert" className="mb-4 flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
                <span className="flex-1">{t(trackerError)}</span>
              </div>
            )}

            {trackerLoading ? (
              <div className="rounded-3xl border border-slate-200 bg-white px-6 py-12 text-center shadow-sm">
                <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
                <p className="text-sm font-bold text-slate-700">{t('Loading your bookings...')}</p>
              </div>
            ) : trackerTickets.length > 0 ? (
              <div className="space-y-3">
                {trackerTickets.map((ticket) => {
                  const isYourTurn = ticket.status === 'waiting'
                    && patientsAheadByTicketId[ticket.id] === 0;
                  const statusLabel = isYourTurn
                    ? t('Your turn')
                    : formatPatientTicketStatus(ticket.status, t);
                  const statusColor = isYourTurn
                    ? 'bg-emerald-50 text-emerald-700'
                    : ticket.status === 'waiting'
                      ? 'bg-amber-50 text-amber-700'
                      : ticket.status === 'cancelled'
                        ? 'bg-rose-50 text-rose-700'
                        : ticket.status === 'skipped'
                          ? 'bg-amber-50 text-amber-700'
                          : ticket.status === 'in-consultation'
                            ? 'bg-emerald-50 text-emerald-700'
                            : ticket.status === 'completed'
                              ? 'bg-blue-50 text-blue-700'
                              : 'bg-slate-100 text-slate-600';

                  return (
                    <article key={ticket.id} className="grid grid-cols-[3.25rem_minmax(0,1fr)] items-center gap-x-3 gap-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-blue-200 hover:shadow-md sm:grid-cols-[3.25rem_minmax(0,1fr)_auto] sm:gap-x-4 sm:p-5">
                      <div className="flex h-14 w-[3.25rem] shrink-0 flex-col items-center justify-center rounded-xl bg-slate-950 text-white">
                        <span className="text-[9px] font-bold uppercase tracking-wide text-slate-400">{t('Token')}</span>
                        <span className="text-sm font-black leading-5">{ticket.token_code}</span>
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <h3 className="min-w-0 truncate text-sm font-extrabold leading-5 text-slate-900">{ticket.doctor_name}</h3>
                          <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold leading-none ${statusColor}`}>{statusLabel}</span>
                        </div>
                        <div id={`tracker-ticket-details-${ticket.id}`} hidden={expandedTrackerTicketId !== ticket.id}>
                          <p className="truncate text-xs font-semibold leading-5 text-slate-700">
                            <span className="text-slate-400">{t('Patient')}</span> · {ticket.patient_name}
                          </p>
                          <p className="truncate text-xs leading-5 text-slate-500">
                            {ticket.clinic_name} · {formatRoomLabel(ticket.room_number, locale)}
                          </p>
                          <p className="text-[11px] leading-4 text-slate-400">
                            {translatePatientShiftName(locale, ticket.slot_name)} · {ticket.slot_start_time && ticket.slot_end_time
                              ? formatPatientScheduleText(locale, formatDoctorSlotTiming({
                                start_time: ticket.slot_start_time,
                                end_time: ticket.slot_end_time,
                              }))
                              : t('OPD slot')} · {ticket.booking_date}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-expanded={expandedTrackerTicketId === ticket.id}
                          aria-controls={`tracker-ticket-details-${ticket.id}`}
                          onClick={() => setExpandedTrackerTicketId((currentId) =>
                            currentId === ticket.id ? null : ticket.id
                          )}
                          className="inline-flex min-h-8 items-center gap-1 text-[11px] font-bold text-blue-700 hover:text-blue-900"
                        >
                          {t(expandedTrackerTicketId === ticket.id ? 'Show less' : 'Show more details')}
                          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expandedTrackerTicketId === ticket.id ? 'rotate-180' : ''}`} />
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          pushPortalHistoryView('tracker');
                          pushPortalHistoryView('receipt', { ticket });
                          setConfirmedTicket(ticket);
                          setIsSharedTicketViewer(false);
                          setSharedTrackingCredential(null);
                          setRatingMessage('');
                        }}
                        className="col-span-2 inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-blue-700 sm:col-span-1 sm:w-auto"
                      >
                        {t('Track this turn')}
                        <ArrowRight className="h-4 w-4" />
                      </button>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-3xl border border-slate-200 bg-white px-6 py-10 text-center shadow-sm">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-500">
                  <Ticket className="h-6 w-6" />
                </div>
                <h3 className="text-sm font-extrabold text-slate-900">{t('No bookings for today')}</h3>
                <p className="mx-auto mt-1 max-w-sm text-xs leading-5 text-slate-500">
                  {t('Bookings made while signed in will appear here. You can track each booking separately.')}
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab('DIRECTORY')}
                  className="mt-5 inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-blue-700"
                >
                  {t('Browse doctors')}
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        )}

        {activeTab === 'TRACKER'
          && !currentUser
          && !confirmedTicket
          && urlTicketSignature !== null
          && (
            <div className="mx-auto max-w-md rounded-3xl border border-slate-200 bg-white px-6 py-10 text-center shadow-sm">
              {trackerLoading || !trackerError ? (
                <>
                  <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
                  <p className="text-sm font-bold text-slate-700">{t('Loading shared token...')}</p>
                </>
              ) : (
                <>
                  <AlertCircle className="mx-auto mb-3 h-8 w-8 text-rose-500" />
                  <h2 className="text-sm font-extrabold text-slate-900">{t('Unable to open tracking link')}</h2>
                  <p role="alert" className="mt-2 text-xs leading-5 text-rose-700">
                    {t(trackerError || 'This shared tracking link is invalid or unavailable.')}
                  </p>
                </>
              )}
            </div>
          )}

        {/* VIEW 3: DOCTOR DIRECTORY LIST */}
        {activeTab === 'DIRECTORY' && !isTrackingTicketView && (
          <div>
            {queueRefreshFailed && (
              <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
                {t('Live doctor card data could not be refreshed. Retrying automatically.')}
              </p>
            )}

            {loading ? (
              <div className="py-20 text-center">
                <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
                <p className="text-xs font-bold text-slate-400">{t('Loading registered practitioners...')}</p>
              </div>
            ) : filteredDoctors.length === 0 ? (
              <div className="bg-white rounded-3xl p-12 text-center border border-slate-200 max-w-md mx-auto">
                <Stethoscope className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                <h3 className="text-sm font-bold text-slate-800">{t('No doctors found')}</h3>
                <p className="text-xs text-slate-400 mt-1">
                  {t('Try adjusting your search query or check back later.')}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredDoctors.map((doc) => (
                  <ScrollReveal key={doc.id} className="h-full">
                    <div
                      data-tactile
                      tabIndex={0}
                      aria-label={t('View details for {doctor}', { doctor: doc.name })}
                      onClick={() => openDoctorDetails(doc)}
                      onKeyDown={(event) => {
                        if (event.target !== event.currentTarget) return;
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          openDoctorDetails(doc);
                        }
                      }}
                      className="group relative flex h-full flex-col cursor-pointer overflow-hidden rounded-3xl border border-slate-200/90 bg-white shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                    >
                  <div className="flex flex-1 flex-col p-5">
                    <div>
                      <div className="flex min-h-12 items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-sm">
                            <Stethoscope className="h-6 w-6" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <h3
                              className="text-base font-black leading-5 tracking-tight text-slate-900"
                              title={doc.name}
                            >
                              <span className="line-clamp-2">{doc.name}</span>
                            </h3>
                            <p
                              className="mt-1 truncate text-[11px] font-medium leading-4 text-slate-500"
                              title={`${translatePatientSpecialty(locale, doc.department_name)} · ${doc.clinic_name} · ${formatRoomLabel(doc.room_number, locale)}`}
                            >
                              {translatePatientSpecialty(locale, doc.department_name)} · {doc.clinic_name} · {formatRoomLabel(doc.room_number, locale)}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1.5">
                          <span
                            aria-label={t(isDoctorOpdActive(doc, currentTime) ? 'OPD Active' : 'OPD Idle')}
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-extrabold leading-4 ${
                              isDoctorOpdActive(doc, currentTime)
                                ? 'border-emerald-100 bg-emerald-50 text-emerald-600'
                                : 'border-rose-100 bg-rose-50 text-rose-600'
                            }`}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${
                              isDoctorOpdActive(doc, currentTime) ? 'bg-emerald-500' : 'bg-rose-400'
                            }`} />
                            {t(isDoctorOpdActive(doc, currentTime) ? 'ACTIVE' : 'IDLE')}
                          </span>
                          <div
                            className="inline-flex items-center gap-1 text-[11px] font-semibold leading-4 text-amber-700"
                            aria-label={t('Doctor rating {rating} out of 5', { rating: formatDoctorRating(doc.rating) })}
                          >
                            <Star className="h-3 w-3 fill-current text-amber-400" />
                            <span>{formatDoctorRating(doc.rating)} / 5</span>
                          </div>
                        </div>
                      </div>

                      <div
                        className="mt-3 flex min-w-0 flex-wrap items-center gap-1.5"
                        title={formatPatientScheduleText(
                          locale,
                          doc.opd_sessions.length > 0
                            ? formatOpdSessions(doc.opd_sessions)
                            : `${doc.opd_timing} (${doc.opd_shift})`
                        )}
                      >
                        {doc.opd_sessions.length > 0
                          ? doc.opd_sessions.map((session, index) => (
                            <button
                              type="button"
                              data-schedule-tooltip-trigger
                              key={`${session.shift}-${session.start_time}-${session.end_time}-${index}`}
                              className="flex min-h-8 min-w-0 max-w-full flex-none items-center gap-1.5 rounded-full border border-blue-100 bg-gradient-to-br from-blue-50/80 to-slate-50 px-3 py-1.5 text-left text-[10px] font-semibold leading-4 text-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                              title={formatPatientScheduleText(locale, formatOpdSessions([session]))}
                              aria-label={t('{schedule}. Tap to see full schedule.', {
                                schedule: formatPatientScheduleText(locale, formatCompactOpdSessions([session])),
                              })}
                              aria-describedby={scheduleTooltip?.id === `schedule-tooltip-${doc.id}-${index}` ? scheduleTooltip.id : undefined}
                              onClick={(event) => {
                                event.stopPropagation();
                                toggleScheduleTooltip(
                                  event,
                                  `schedule-tooltip-${doc.id}-${index}`,
                                  formatPatientScheduleText(locale, formatOpdSessions([session]))
                                );
                              }}
                            >
                              <Clock className="h-3 w-3 shrink-0 text-blue-600" />
                              <span className="min-w-0 whitespace-normal break-words leading-4">
                                {formatPatientScheduleText(locale, formatCompactOpdSessions([session]))}
                              </span>
                            </button>
                          ))
                          : (
                            <button
                              type="button"
                              data-schedule-tooltip-trigger
                              className="flex min-h-8 min-w-0 max-w-full flex-none items-center gap-1.5 rounded-full border border-blue-100 bg-gradient-to-br from-blue-50/80 to-slate-50 px-3 py-1.5 text-left text-[10px] font-semibold leading-4 text-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                              title={formatPatientScheduleText(locale, `${doc.opd_timing} (${doc.opd_shift})`)}
                              aria-label={t('{schedule}. Tap to see full schedule.', {
                                schedule: formatPatientScheduleText(locale, `${doc.opd_timing} (${doc.opd_shift})`),
                              })}
                              aria-describedby={scheduleTooltip?.id === `schedule-tooltip-${doc.id}-legacy` ? scheduleTooltip.id : undefined}
                              onClick={(event) => {
                                event.stopPropagation();
                                toggleScheduleTooltip(
                                  event,
                                  `schedule-tooltip-${doc.id}-legacy`,
                                  formatPatientScheduleText(locale, `${doc.opd_timing} (${doc.opd_shift})`)
                                );
                              }}
                            >
                              <Clock className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                              <span className="min-w-0 whitespace-normal break-words leading-4">
                                {formatPatientScheduleText(locale, `${doc.opd_timing} (${doc.opd_shift})`)}
                              </span>
                            </button>
                          )}
                      </div>

                      {getDoctorClosureReason(doc) && (
                        <div className={DOCTOR_CARD_STATUS_BANNER_CLASS}>
                          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
                          <span className="min-w-0 break-words">
                            {t('Closed today: {reason}', {
                              reason: translatePatientClosureReason(getDoctorClosureReason(doc) || '', t),
                            })}
                          </span>
                        </div>
                      )}

                      {doc.opd_status === 'PAUSED' && (
                        <div className={DOCTOR_CARD_STATUS_BANNER_CLASS}>
                          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
                          <span className="min-w-0 break-words">{t('OPD Paused: {message}', {
                            message: doc.broadcast_message || t('Doctor is temporarily delayed.'),
                          })}</span>
                        </div>
                      )}
                    </div>

                    <div className="mt-auto flex min-w-0 items-center justify-between gap-2 border-t border-slate-100 pt-3">
                      {(doc.waiting_count ?? 0) > 0 ? (
                        <div
                          className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-slate-500"
                          aria-label={t(doc.waiting_count === 1 ? '{count} patient waiting' : '{count} patients waiting', {
                            count: doc.waiting_count ?? 0,
                          })}
                        >
                          <Users className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                          <span className="truncate">
                            {t('{count} waiting', { count: doc.waiting_count ?? 0 })}
                          </span>
                        </div>
                      ) : (
                        <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-slate-500">
                          <Users className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                          <span className="truncate">{t('No patients waiting yet')}</span>
                        </div>
                      )}

                      <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[10px] font-extrabold leading-4 ${
                        hasFreeToken
                          ? 'border-emerald-100 bg-emerald-50 text-emerald-700'
                          : 'border-blue-100 bg-blue-50 text-blue-700'
                      }`}>
                        {hasFreeToken
                          ? <Ticket className="h-3 w-3 shrink-0" />
                          : <IndianRupee className="h-3 w-3 shrink-0" />}
                        {hasFreeToken ? t('Free token') : t(bookingFeeLabel)}
                      </span>
                    </div>
                  </div>
                    </div>
                  </ScrollReveal>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {detailsDoctor && modalDoctor && (
        <div
          className="booking-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-3 backdrop-blur-md animate-in fade-in duration-200 sm:p-5"
          onClick={closeDoctorModal}
          onKeyDown={(event) => {
            if (event.key === 'Escape') closeDoctorModal();
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="doctor-modal-title"
            onClick={(event) => event.stopPropagation()}
            className="booking-bottom-sheet flex max-h-[min(48rem,92dvh)] w-full max-w-3xl flex-col overflow-hidden rounded-[1.75rem] border border-white/60 bg-white shadow-2xl shadow-slate-950/30"
          >
            <div className="relative shrink-0 overflow-hidden bg-gradient-to-br from-slate-950 via-blue-950 to-indigo-900 px-5 pb-5 pt-6 text-white sm:px-8 sm:pb-6">
              <div aria-hidden="true" className="pointer-events-none absolute -right-12 -top-20 h-56 w-56 rounded-full bg-blue-400/15 blur-3xl" />
              <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 left-1/3 h-48 w-48 rounded-full bg-indigo-400/20 blur-3xl" />
              <div className="relative flex items-start justify-between gap-4">
                <div className="flex min-w-0 items-center gap-3.5 sm:gap-4">
                  <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-white/15 bg-white/10 text-lg font-black text-white shadow-lg backdrop-blur-sm sm:h-16 sm:w-16 sm:text-xl">
                    {modalDoctor.name.trim().split(/\s+/).slice(0, 2).map((part) => part.charAt(0)).join('').toUpperCase() || 'D'}
                  </span>
                  <div className="min-w-0">
                    <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-blue-200">
                      {t(isBookingView ? 'Quick OPD booking' : 'Doctor details')}
                    </span>
                    <h2 id="doctor-modal-title" className="break-words text-xl font-black tracking-tight sm:text-2xl">
                      {isBookingView ? t('Book a token') : modalDoctor.name}
                    </h2>
                    {!isBookingView && (modalDoctor.degree || modalDoctor.designation) && (
                      <p className="mt-1 break-words text-xs font-semibold text-blue-100/80">
                        {[modalDoctor.degree, modalDoctor.designation].filter(Boolean).join(' · ')}
                      </p>
                    )}
                    <p className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-blue-100/80">
                      <Building2 className="h-3.5 w-3.5 shrink-0" />
                      <span className="whitespace-normal break-words">{modalDoctor.clinic_name || t('Clinic')} · {t('Room')} {modalDoctor.room_number}</span>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeDoctorModal}
                  aria-label={t('Close doctor modal')}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/10 text-xl font-bold text-white/75 transition-all duration-150 hover:bg-white/20 hover:text-white active:scale-[0.97]"
                >
                  &times;
                </button>
              </div>
              {!isBookingView && <div className="relative mt-5 flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[11px] font-bold text-white/90">
                  {translatePatientSpecialty(locale, detailsDoctor.department_name)}
                </span>
                <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-bold ${
                  detailsDoctor.opd_status === 'PAUSED'
                    ? 'border-amber-300/20 bg-amber-300/10 text-amber-100'
                    : getDoctorClosureReason(detailsDoctor)
                      ? 'border-amber-300/20 bg-amber-300/10 text-amber-100'
                      : isDoctorOpdActive(detailsDoctor, currentTime)
                        ? 'border-emerald-300/20 bg-emerald-300/10 text-emerald-100'
                        : 'border-white/15 bg-white/10 text-blue-100'
                }`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${
                    detailsDoctor.opd_status === 'PAUSED' || getDoctorClosureReason(detailsDoctor)
                      ? 'bg-amber-300'
                      : isDoctorOpdActive(detailsDoctor, currentTime)
                        ? 'bg-emerald-300'
                        : 'bg-blue-200'
                  }`} />
                  {detailsDoctor.opd_status === 'PAUSED'
                    ? t('OPD paused')
                    : getDoctorClosureReason(detailsDoctor)
                      ? t('Closed today')
                      : isDoctorOpdActive(detailsDoctor, currentTime)
                        ? t('OPD active now')
                        : t('Outside OPD hours')}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300/20 bg-amber-300/10 px-3 py-1.5 text-[11px] font-bold text-amber-100">
                  <Star className="h-3.5 w-3.5 fill-current" />
                  {formatDoctorRating(detailsDoctor.rating)} <span className="font-medium text-amber-100/70">/ 5 {t('rating')}</span>
                </span>
              </div>}
            </div>

            {isBookingView ? (
              <div
                ref={setBookingModalPortalTarget}
                className="min-h-0 flex-1 overflow-y-auto bg-slate-50/70 p-4 sm:p-7"
              />
            ) : (
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-slate-50/70 p-4 sm:space-y-5 sm:p-7">
              <div className="grid gap-4 sm:grid-cols-2">
                <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                  <div className="mb-3 flex items-center gap-2">
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                      <MapPin className="h-4 w-4" />
                    </span>
                    <div>
                      <h3 className="text-xs font-black text-slate-900">{t('Clinic location')}</h3>
                      <p className="text-[10px] font-medium text-slate-400">{t('Where to find the doctor')}</p>
                    </div>
                  </div>
                  {(detailsDoctor.clinic_address || detailsDoctor.clinic_city) ? (
                    <>
                      <p className="text-xs leading-5 text-slate-600">
                        {[detailsDoctor.clinic_address, detailsDoctor.clinic_city].filter(Boolean).join(', ')}
                      </p>
                      <a
                        href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([detailsDoctor.clinic_address, detailsDoctor.clinic_city].filter(Boolean).join(', '))}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-3 inline-flex items-center gap-1.5 text-xs font-bold text-blue-700 transition-colors hover:text-blue-900 hover:underline"
                      >
                        <MapPin className="h-3.5 w-3.5" />
                        {t('Open directions')}
                        <ArrowRight className="h-3 w-3" />
                      </a>
                    </>
                  ) : (
                    <p className="text-xs text-slate-400">{t('Clinic address not provided.')}</p>
                  )}
                </section>

                <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                  <div className="mb-3 flex items-center gap-2">
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                      <Clock className="h-4 w-4" />
                    </span>
                    <div>
                      <h3 className="text-xs font-black text-slate-900">{t('OPD timings')}</h3>
                      <p className="text-[10px] font-medium text-slate-400">{t('Consultation hours')}</p>
                    </div>
                  </div>
                  <div className="space-y-2">
                    {detailsDoctor.opd_sessions.length > 0 ? detailsDoctor.opd_sessions.map((session, index) => (
                      <ScrollReveal key={`${session.shift}-${session.start_time}-${session.end_time}-${index}`}>
                        <div className="flex items-center justify-between gap-3 rounded-xl bg-blue-50/70 px-3 py-2.5">
                          <span className="text-xs font-bold text-blue-800">
                            {translatePatientShiftName(locale, session.shift)}
                          </span>
                          <span className="text-right text-xs font-semibold text-slate-700">
                            {formatPatientScheduleText(locale, formatCompactOpdSessions([session]))}
                          </span>
                        </div>
                      </ScrollReveal>
                    )) : (
                      <p className="rounded-xl bg-blue-50/70 px-3 py-2.5 text-xs font-semibold text-slate-700">
                        {formatPatientScheduleText(
                          locale,
                          [detailsDoctor.opd_timing, detailsDoctor.opd_shift].filter(Boolean).join(' · ')
                        ) || t('Schedule not available')}
                      </p>
                    )}
                  </div>
                  <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
                    <p className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                      <CalendarDays className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span>
                        <strong className="font-bold text-slate-700">{t('Weekly off:')}</strong>{' '}
                        {detailsDoctor.weekly_off_days.length > 0
                          ? detailsDoctor.weekly_off_days.map((day) => t(day)).join(', ')
                          : t('Not specified')}
                      </span>
                    </p>
                    {detailsDoctor.opd_holiday_dates.length > 0 && (
                      <p className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                        <CalendarDays className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                        <span><strong className="font-bold text-slate-700">{t('Holiday dates:')}</strong> {detailsDoctor.opd_holiday_dates.join(', ')}</span>
                      </p>
                    )}
                  </div>
                </section>
              </div>

              <div className="flex items-center justify-between gap-4 rounded-2xl border border-blue-100 bg-gradient-to-r from-blue-50 to-indigo-50 px-4 py-4 sm:px-5">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-blue-600 shadow-sm">
                    <Users className="h-5 w-5" />
                  </span>
                  <div>
                    <p className="text-sm font-black text-slate-900">{t('Live queue')}</p>
                    <p className="text-xs text-slate-500">
                      {t((detailsDoctor.waiting_count ?? 0) > 0 ? 'Patients currently waiting' : 'No patients waiting right now')}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 text-right">
                  <span className="block text-2xl font-black leading-none text-blue-700">{detailsDoctor.waiting_count ?? 0}</span>
                  <span className="mt-1 block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {t((detailsDoctor.waiting_count ?? 0) === 1 ? 'patient' : 'patients')}
                  </span>
                </span>
              </div>

              {getDoctorClosureReason(detailsDoctor) && (
                <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-bold leading-5 text-amber-800">
                  <CalendarDays className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{t('Closed today: {reason}', {
                    reason: translatePatientClosureReason(getDoctorClosureReason(detailsDoctor) || '', t),
                  })}</span>
                </p>
              )}
              {detailsDoctor.opd_status === 'PAUSED' && (
                <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-bold leading-5 text-amber-800">
                  <Clock className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{t('OPD paused: {message}', {
                    message: detailsDoctor.broadcast_message || 'Doctor is temporarily delayed.',
                  })}</span>
                </p>
              )}
            </div>
            )}

            {!isBookingView && (
            <div className="flex shrink-0 gap-3 border-t border-slate-200 bg-white px-4 py-3 sm:px-7 sm:py-4">
                <button
                  type="button"
                  onClick={closeDoctorModal}
                  className="min-h-11 flex-1 rounded-xl border border-slate-200 px-4 py-3 text-xs font-bold text-slate-600 transition-all duration-150 hover:bg-slate-50 active:scale-[0.97]"
                >
                  {t('Close details')}
                </button>
                <button
                  type="button"
                  disabled={Boolean(getDoctorClosureReason(detailsDoctor))}
                  onClick={() => {
                    if (
                      currentUser
                      && bookingProfileSourceDoctorRef.current !== detailsDoctor.id
                    ) {
                      const profileDetails = getPatientProfileDetails(currentUser);
                      setPatientName(profileDetails.fullName);
                      setPatientEmail(profileDetails.email);
                      setPhone(profileDetails.phone);
                      setPatientAge(profileDetails.age);
                      setPatientGender(profileDetails.gender);
                      setRemainingSelfServiceBookingsPerDay(null);
                      setDailyBookingStatusError(false);
                      setDailyBookingStatusLoading(isValidIndianMobileNumber(profileDetails.phone));
                      bookingProfileSourceDoctorRef.current = detailsDoctor.id;
                    }
                    pushPortalHistoryView('booking', { doctorId: detailsDoctor.id });
                    setSelectedDoctor(detailsDoctor);
                    setQrLocationStatus('idle');
                    setErrorMsg('');
                    setAuthError('');
                    setAuthNotice('');
                    if (!currentUser) setShowAuthModal(true);
                  }}
                  className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-xs font-bold text-white shadow-lg shadow-blue-900/15 transition-all duration-150 hover:bg-blue-700 hover:shadow-xl active:scale-[0.97] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 disabled:shadow-none"
                >
                  {getDoctorClosureReason(detailsDoctor)
                    ? t('Closed Today')
                    : currentUser ? t('Book a token') : t('Sign in to book')}
                  {!getDoctorClosureReason(detailsDoctor) && <ArrowRight className="h-4 w-4" />}
                </button>
            </div>
            )}
          </section>
        </div>
      )}

      {showHistory && currentUser && (
        <div className="booking-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="booking-bottom-sheet flex max-h-[min(42rem,90vh)] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
            <div className="sticky top-0 z-20 flex shrink-0 items-start justify-between gap-4 border-b border-slate-100 bg-white px-5 py-4 sm:px-6">
              <div className="min-w-0 flex-1">
                {selectedHistoryTicket && (
                  <button
                    type="button"
                    onClick={() => closePortalHistoryView('history-details', () => {
                      setSelectedHistoryTicket(null);
                      setHistorySlipPreview(null);
                      setShowHistorySlipPreview(false);
                    })}
                    className="mb-2 inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-bold text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    {t('Back')}
                  </button>
                )}
                <span className="block text-[10px] font-extrabold uppercase tracking-[0.18em] text-blue-600">
                  {t('Patient profile')}
                </span>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-black text-slate-900">
                    {t(selectedHistoryTicket ? 'Booking Details' : 'Booking History')}
                  </h2>
                  {selectedHistoryTicket && (
                    <>
                      <span className="rounded-lg bg-blue-50 px-2 py-1 text-xs font-black text-blue-700">
                        {selectedHistoryTicket.token_code}
                      </span>
                      <span className={`rounded-full px-2.5 py-1 text-[10px] font-extrabold capitalize ${historyDetailsStatusClass}`}>
                        {formatPatientTicketStatus(selectedHistoryTicket.status, t)}
                      </span>
                    </>
                  )}
                </div>
                <p className="mt-1 truncate text-xs text-slate-500">
                  {selectedHistoryTicket
                    ? `${historyDetailsDoctor?.name || t('Doctor')} · ${historyDetailsDoctor?.clinic_name || t('Clinic')}`
                    : t('Your recent queue tokens and consultation status.')}
                </p>
              </div>
              <button
                type="button"
                onClick={closePatientHistory}
                className="flex h-8 w-8 items-center justify-center rounded-xl text-lg font-bold text-slate-400 transition-colors hover:bg-white hover:text-slate-700 cursor-pointer"
                aria-label={t('Close booking history')}
              >
                &times;
              </button>
            </div>

            <div
              aria-hidden={Boolean(selectedHistoryTicket)}
              className={`min-h-0 flex-1 overflow-y-auto p-5 sm:p-6 ${selectedHistoryTicket ? 'hidden' : ''}`}
            >
              {historyLoading ? (
                <div className="py-12 text-center">
                  <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
                  <p className="text-xs font-bold text-slate-400">{t('Loading your history...')}</p>
                </div>
              ) : historyError ? (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs font-semibold text-rose-700">
                  {t(historyError)}
                </div>
              ) : historyTickets.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 px-5 py-12 text-center">
                  <HistoryIcon className="mx-auto mb-3 h-9 w-9 text-slate-300" />
                  <h3 className="text-sm font-black text-slate-700">{t('No bookings yet')}</h3>
                  <p className="mt-1 text-xs text-slate-400">{t('Your completed and active tokens will appear here.')}</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {historyTickets.map((ticket) => {
                    const doctor = Array.isArray(ticket.doctors) ? ticket.doctors[0] : ticket.doctors;
                    const statusClass = ticket.status === 'completed'
                      ? 'bg-emerald-50 text-emerald-700'
                      : ticket.status === 'cancelled'
                        ? 'bg-rose-50 text-rose-700'
                        : ticket.status === 'skipped'
                          ? 'bg-amber-50 text-amber-700'
                          : ticket.status === 'expired'
                            ? 'bg-slate-100 text-slate-600'
                            : 'bg-blue-50 text-blue-700';

                    return (
                      <button
                        key={ticket.id}
                        type="button"
                        onClick={() => void handleOpenHistoryDetails(ticket)}
                        aria-label={t('Open details for token {token}, {doctor}, {date}', {
                          token: ticket.token_code,
                          doctor: doctor?.name || t('Doctor'),
                          date: ticket.booking_date,
                        })}
                        className="group flex w-full items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3 text-left transition-colors hover:border-blue-200 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                      >
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-xs font-black text-blue-700">
                          {ticket.token_code}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-black text-slate-800">
                            {doctor?.name || t('Doctor consultation')}
                          </span>
                          <span className="mt-0.5 block truncate text-[11px] text-slate-500">
                            {ticket.booking_date}
                          </span>
                        </span>
                        <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-extrabold capitalize ${statusClass}`}>
                          {formatPatientTicketStatus(ticket.status, t)}
                        </span>
                        <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-blue-600" />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {historyDetailsTicket && (
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-5">
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2">
                    <span className="text-xs font-medium text-slate-500">{t('Booking ID')}</span>
                    <span className="font-mono text-xs font-bold text-slate-800">
                      {historyDetailsShortBookingId}
                    </span>
                  </div>

                  <section className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                    <h3 className="text-xs font-extrabold uppercase tracking-[0.12em] text-slate-500">
                      {t('Payment Summary')}
                    </h3>
                    <dl className="mt-1">
                      <BookingHistoryDetailRow
                        label={t('Payment')}
                        value={t(historyDetailsReceipt?.kind === 'paid'
                          ? 'PAID'
                          : historyDetailsIsPaid
                            ? historyDetailsReceiptState?.status === 'loading'
                              ? 'Loading payment details'
                              : 'Payment details unavailable'
                            : 'FREE TOKEN')}
                      />
                      {historyDetailsIsPaid ? (
                        <>
                          <BookingHistoryDetailRow
                            label={t('Invoice No')}
                            value={historyDetailsReceipt?.kind === 'paid'
                              ? historyDetailsReceipt.invoice_no
                              : historyDetailsTicket.invoice_no || t('Unavailable')}
                          />
                          <BookingHistoryDetailRow
                            label={t('Payment ID')}
                            value={historyDetailsReceipt?.kind === 'paid'
                              ? historyDetailsReceipt.razorpay_payment_id
                              : historyDetailsReceiptState?.status === 'loading'
                                ? t('Loading payment details')
                                : t('Unavailable')}
                          />
                          <BookingHistoryDetailRow
                            label={t('Amount Paid')}
                            value={historyDetailsReceipt?.kind === 'paid'
                              ? `₹${historyDetailsReceipt.amount_paid.toLocaleString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}`
                              : Number(historyDetailsTicket.booking_fee_paid ?? 0) > 0
                                ? `₹${Number(historyDetailsTicket.booking_fee_paid).toLocaleString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}`
                                : historyDetailsReceiptState?.status === 'loading'
                                  ? t('Loading payment details')
                                  : t('Unavailable')}
                          />
                          {historyDetailsReceipt?.kind === 'paid' && (
                            <BookingHistoryDetailRow
                              label={t('Paid At')}
                              value={new Date(historyDetailsReceipt.paid_at).toLocaleString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
                                dateStyle: 'medium',
                                timeStyle: 'short',
                                timeZone: 'Asia/Kolkata',
                              })}
                            />
                          )}
                        </>
                      ) : (
                        <BookingHistoryDetailRow label={t('Amount Paid')} value="₹0" />
                      )}
                    </dl>
                  </section>

                  {historyDetailsHasWalletEvent && (
                    <section className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
                      <h3 className="text-xs font-extrabold uppercase tracking-[0.12em] text-emerald-800">
                        {t('Wallet / Transaction Note')}
                      </h3>
                      <div className="mt-1 space-y-1 text-xs leading-5 text-emerald-900">
                        {historyDetailsHasWalletCreditUsed && (
                          <p>{t('1 free wallet credit was used for this booking.')}</p>
                        )}
                        {historyDetailsHasCancellationCredit && (
                          <p>{t('1 free token was credited to your wallet. No cash refund was issued.')}</p>
                        )}
                      </div>
                    </section>
                  )}

                  {historyDetailsReceiptState?.status === 'error' && (
                    <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-800">
                      {t(historyDetailsReceiptState.message)}
                    </p>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      pushPortalHistoryView('history-slip', { ticketId: historyDetailsTicket.id });
                      setShowHistorySlipPreview(true);
                    }}
                    className="flex w-full items-center justify-center rounded-xl bg-slate-900 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-black"
                  >
                    {t(historyDetailsIsPaid ? 'View Receipt' : 'View Slip')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {showHistory && currentUser && showHistorySlipPreview && historySlipPreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="patient-history-slip-title"
          className="history-slip-preview fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4"
        >
          <div className="flex max-h-[min(56rem,94vh)] w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
            <header className="flex items-center justify-between gap-4 border-b border-slate-100 bg-slate-50 px-5 py-4 print:hidden">
              <div>
                <h2 id="patient-history-slip-title" className="text-base font-black text-slate-900">
                  {t(hasOriginalPaymentEvidence(historySlipPreview.ticket, historySlipPreview.receipt)
                    ? 'View Receipt'
                    : 'View Slip')}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {t('Token')} {historySlipPreview.ticket.token_code}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={historySlipPreview.status !== 'ready'}
                  onClick={() => {
                    if (historySlipPreview.status !== 'ready' || !historySlipPreview.receipt) return;
                    const printedAt = new Date().toISOString();
                    setHistorySlipPreview((current) => current
                      ? { ...current, printedAt }
                      : null);
                    printWithDocumentTitle(hasOriginalPaymentEvidence(
                      historySlipPreview.ticket,
                      historySlipPreview.receipt
                    ));
                  }}
                  className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-black disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t('Print / Save PDF')}
                </button>
                <button
                  type="button"
                  onClick={() => closePortalHistoryView('history-slip', () => setShowHistorySlipPreview(false))}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 transition-colors hover:bg-slate-100"
                >
                  {t('Close')}
                </button>
              </div>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto bg-slate-100 p-4 sm:p-6">
              {historySlipPreview.status === 'loading' ? (
                <div className="py-16 text-center">
                  <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
                  <p className="text-xs font-bold text-slate-500">{t('Loading booking slip...')}</p>
                </div>
              ) : historySlipPreview.status === 'error' ? (
                <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-700">
                  {t(historySlipPreview.message)}
                </p>
              ) : historySlipPreview.receipt ? (
                <PrintableTokenSlip
                  bookingId={historySlipPreview.ticket.id}
                  tokenCode={historySlipPreview.ticket.token_code}
                  clinicName={Array.isArray(historySlipPreview.ticket.doctors)
                    ? historySlipPreview.ticket.doctors[0]?.clinic_name || 'Clinic'
                    : historySlipPreview.ticket.doctors?.clinic_name || 'Clinic'}
                  doctorName={Array.isArray(historySlipPreview.ticket.doctors)
                    ? historySlipPreview.ticket.doctors[0]?.name || 'Doctor'
                    : historySlipPreview.ticket.doctors?.name || 'Doctor'}
                  roomNumber={Array.isArray(historySlipPreview.ticket.doctors)
                    ? historySlipPreview.ticket.doctors[0]?.room_number || ''
                    : historySlipPreview.ticket.doctors?.room_number || ''}
                  slotName={Array.isArray(historySlipPreview.ticket.doctor_slots)
                    ? historySlipPreview.ticket.doctor_slots[0]?.slot_name || 'OPD'
                    : historySlipPreview.ticket.doctor_slots?.slot_name || 'OPD'}
                  startTime={Array.isArray(historySlipPreview.ticket.doctor_slots)
                    ? historySlipPreview.ticket.doctor_slots[0]?.start_time || ''
                    : historySlipPreview.ticket.doctor_slots?.start_time || ''}
                  endTime={Array.isArray(historySlipPreview.ticket.doctor_slots)
                    ? historySlipPreview.ticket.doctor_slots[0]?.end_time || ''
                    : historySlipPreview.ticket.doctor_slots?.end_time || ''}
                  visitDate={historySlipPreview.ticket.booking_date}
                  patientName={historySlipPreview.ticket.patient_name}
                  phone={historySlipPreview.ticket.phone_number || ''}
                  payment={historySlipPreview.receipt}
                  isSharedView={false}
                  printedAt={historySlipPreview.printedAt}
                  originalAmountPaid={Number(historySlipPreview.ticket.booking_fee_paid ?? 0)}
                  originalInvoiceNo={historySlipPreview.ticket.invoice_no}
                  originalPaymentId={historySlipPreview.receipt.kind === 'paid'
                    ? historySlipPreview.receipt.razorpay_payment_id
                    : null}
                  originalPaidAt={historySlipPreview.receipt.kind === 'paid'
                    ? historySlipPreview.receipt.paid_at
                    : null}
                  isCancelled={historySlipPreview.ticket.status === 'cancelled'}
                  isPreview
                  isPrintActive
                  cancellationFreeTokenCredited={Boolean(
                    historySlipPreview.ticket.status === 'cancelled'
                    && historySlipPreview.ticket.cancellation_free_token_credited_at
                  )}
                />
              ) : null}
            </div>
          </div>
        </div>
      )}

      {selectedDoctor && currentUser && bookingModalPortalTarget && createPortal(
        <div className="flex min-h-full flex-col gap-4">
          <div className="grid gap-3 rounded-2xl border border-blue-100 bg-white p-3 shadow-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:p-4">
            <div className="min-w-0">
              <p className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-blue-600">{t('Doctor')}</p>
              <p className="mt-0.5 break-words text-sm font-black text-slate-900">{selectedDoctor.name}</p>
              <p className="mt-0.5 break-words text-xs text-slate-500">
                {selectedDoctor.clinic_name || t('Clinic')} · {formatRoomLabel(selectedDoctor.room_number, locale)}
              </p>
            </div>
            <div className="min-w-0 rounded-xl bg-blue-50 px-3 py-2 sm:min-w-36">
              <p className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-blue-600">{t('Selected shift')}</p>
              <p className="mt-0.5 break-words text-xs font-black text-blue-900">
                {selectedBookingSlot
                  ? translatePatientShiftName(locale, selectedBookingSlot.slot_name)
                  : t('Select a shift')}
              </p>
              <p className="text-[11px] leading-4 text-slate-600">
                {selectedBookingSlot
                  ? formatPatientScheduleText(locale, formatDoctorSlotTiming(selectedBookingSlot))
                  : t('Choose a shift below')}
              </p>
            </div>
          </div>

          {isClinicQrBooking && (
            <div
              role={qrLocationStatus === 'unavailable' ? 'alert' : 'status'}
              aria-live={qrLocationStatus === 'unavailable' ? 'assertive' : 'polite'}
              className={`rounded-xl border px-3 py-2.5 text-xs ${
                qrLocationStatus === 'unavailable'
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-blue-100 bg-blue-50 text-blue-900'
              }`}
            >
              {qrLocationStatus === 'idle' || qrLocationStatus === 'checking' ? (
                <p className="flex items-center gap-2 font-semibold">
                  <LoaderCircle className="h-4 w-4 shrink-0 animate-spin" />
                  {t('Verifying clinic location...')}
                </p>
              ) : qrLocationStatus === 'verified' ? (
                <p className="font-medium">
                  {t('Location detected. The server checks whether you are within 200m for a free walk-in token; otherwise standard online booking rules apply.')}
                </p>
              ) : (
                <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="font-semibold">
                      {t('Please turn on your GPS to claim a free walk-in token (within 200m of the clinic).')}
                    </p>
                    <p className="mt-1 text-amber-800">
                      {t('If location stays unavailable, standard online booking rules apply.')}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      qrLocationRef.current = null;
                      setQrLocationStatus('checking');
                      setQrLocationRetryCount((count) => count + 1);
                    }}
                    className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-100 disabled:cursor-wait disabled:opacity-60"
                  >
                    {t('Retry GPS')}
                  </button>
                </div>
              )}
            </div>
          )}

          {errorMsg && (
              <div className="mb-4 p-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-500 mt-0.5" />
                <span className="leading-relaxed flex-1">{t(errorMsg)}</span>
              </div>
            )}

          <form onSubmit={handleBooking} className="flex flex-1 flex-col">
              <div className="flex-1 space-y-4 pb-4">
              <ScrollReveal className="grid grid-cols-2 gap-3">
                <div>
                  <p className="mb-1 text-xs font-bold uppercase tracking-wider text-slate-700">
                    {t('Booking Date')}
                  </p>
                  <p className="rounded-xl border border-slate-300 bg-slate-100 px-3 py-2.5 text-sm font-semibold text-slate-700">
                    {t('Today ·')} {new Date(`${bookingDate}T12:00:00`).toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-IN')}
                  </p>
                </div>
                <div>
                  <label htmlFor="booking-slot" className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-700">
                    {t('OPD Slot *')}
                  </label>
                  <select
                    id="booking-slot"
                    required
                    value={selectedSlotId}
                    onChange={(event) => setSelectedSlotId(event.target.value)}
                    className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-600"
                  >
                    <option value="" disabled>{t('Select a slot')}</option>
                    {selectedDoctor.slots.map((slot) => {
                      const unavailable = isBookingSlotUnavailable(
                        selectedDoctor,
                        slot,
                        bookingDate,
                        currentTime,
                        selectedDoctorPausedShifts
                      );
                      return (
                        <option key={slot.id} value={slot.id} disabled={unavailable}>
                          {translatePatientShiftName(locale, slot.slot_name)} (
                          {formatPatientScheduleText(locale, formatDoctorSlotTiming(slot))})
                          {selectedDoctorPausedShifts.includes(slot.slot_name)
                            ? ` · ${t('Online bookings paused')}`
                            : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>
              </ScrollReveal>
              {selectedDoctor.slots.length === 0 && (
                <p className="text-xs font-semibold text-amber-700">
                  {t('No OPD slots are configured for this doctor yet.')}
                </p>
              )}
              {noAvailableBookingSlots && (
                <p role="status" className="text-xs font-semibold text-amber-700">
                  {selectedDoctor.opd_status === 'PAUSED'
                    ? t('OPD is temporarily paused. Please try booking again after the doctor resumes OPD.')
                    : t('No OPD slots are available for booking today.')}
                </p>
              )}
              {isSelectedBookingSlotPastEnd && (
                <p role="status" className="text-xs font-semibold text-amber-700">
                  {t('This OPD slot has ended. Select another available slot to continue.')}
                </p>
              )}
              {isSelectedBookingSlotOnlinePaused && (
                <p role="status" className="text-xs font-semibold text-blue-700">
                  {t('Online bookings are paused for this shift. Select another shift or contact the clinic.')}
                </p>
              )}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  {t('Patient Full Name *')}
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                    <User className="w-4 h-4" />
                  </div>
                  <input
                    type="text"
                    required
                    value={patientName}
                    onChange={(e) => setPatientName(e.target.value)}
                    placeholder={t('Enter patient full name')}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl pl-10 pr-4 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="booking-patient-email" className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-700">
                  {t('Email Address')}
                </label>
                <input
                  id="booking-patient-email"
                  type="email"
                  autoComplete="email"
                  value={patientEmail}
                  onChange={(event) => setPatientEmail(event.target.value)}
                  placeholder={t('Email address')}
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    {t('Patient Age *')}
                  </label>
                  <input
                    type="number"
                    required
                    min="0"
                    max="120"
                    value={patientAge}
                    onChange={(e) => setPatientAge(e.target.value)}
                    placeholder={t('Age')}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    {t('Gender *')}
                  </label>
                  <select
                    required
                    value={patientGender}
                    onChange={(e) => setPatientGender(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                  >
                    <option value="">{t('Select')}</option>
                    <option value="female">{t('Female')}</option>
                    <option value="male">{t('Male')}</option>
                    <option value="other">{t('Other')}</option>
                    <option value="prefer-not-to-say">{t('Prefer not to say')}</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  {t('10-Digit Mobile Number *')}
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                    <Phone className="w-4 h-4" />
                  </div>
                  <input
                    type="tel"
                    required
                    maxLength={10}
                    value={phone}
                    inputMode="numeric"
                    onChange={(e) => {
                      const nextPhone = sanitizeMobileNumberInput(e.target.value);
                      setPhone(nextPhone);
                      setRemainingSelfServiceBookingsPerDay(null);
                      setDailyBookingStatusError(false);
                      setDailyBookingStatusLoading(isValidIndianMobileNumber(nextPhone));
                    }}
                    placeholder={t('e.g. 9876543210')}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl pl-10 pr-4 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                  />
                </div>
                <span className="text-[10px] text-slate-400 block mt-1">
                  {t('This is the patient’s contact number. The WhatsApp tracking link will be sent to your signed-in account’s mobile number.')}
                </span>
              </div>
              <p className="pt-1 text-center text-[11px] text-slate-500">
                {maxSelfServiceBookingsPerDay === null
                  ? t('Loading your daily token allowance...')
                  : remainingSelfServiceBookingsPerDay !== null
                    ? t('Maximum {maximum} tokens per mobile number per day; {remaining} tokens remaining today.', {
                      maximum: maxSelfServiceBookingsPerDay,
                      remaining: remainingSelfServiceBookingsPerDay,
                    })
                    : dailyBookingStatusLoading
                      ? t('Maximum {maximum} tokens per mobile number per day; checking remaining tokens...', { maximum: maxSelfServiceBookingsPerDay })
                      : dailyBookingStatusError
                        ? t('Maximum {maximum} tokens per mobile number per day; unable to check remaining tokens right now.', { maximum: maxSelfServiceBookingsPerDay })
                        : t('Maximum {maximum} tokens per mobile number per day; enter a valid mobile number to check how many remain.', { maximum: maxSelfServiceBookingsPerDay })}
              </p>
            </div>

            <div className="sticky bottom-0 mt-auto flex shrink-0 gap-3 border-t border-slate-200 bg-white py-3">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDoctor(null);
                    setErrorMsg('');
                  }}
                  className="min-h-11 flex-1 rounded-xl border border-slate-200 px-4 py-3 text-xs font-bold text-slate-600 transition-all duration-150 hover:bg-white active:scale-[0.97]"
                >
                  &larr; {t('Back to details')}
                </button>

                <button
                  type="submit"
                  disabled={
                    submitting
                    || isSelectedBookingSlotUnavailable
                    || (isClinicQrBooking && (qrLocationStatus === 'idle' || qrLocationStatus === 'checking'))
                  }
                  className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 py-3 text-xs font-black text-white shadow-md transition-all duration-150 hover:bg-blue-700 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Ticket className="w-4 h-4" />
                  <span>
                    {submitting
                      ? isClinicQrBooking && qrLocationStatus === 'checking'
                        ? t('Verifying location...')
                        : t('Processing')
                      : t('Confirm Token')}
                  </span>
                </button>
              </div>
          </form>
        </div>,
        bookingModalPortalTarget
      )}

      {showAuthModal && (
        <div className="booking-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 animate-in fade-in duration-150">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="patient-auth-title"
            className="booking-bottom-sheet max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl sm:p-8"
          >
            <div className="flex items-center justify-between mb-6 pb-3 border-b border-slate-100">
              <div>
                <h3 id="patient-auth-title" className="text-lg font-black text-slate-900">
                  {t(showPatientResetForm
                    ? patientOtpSent ? 'Verify Password Reset' : 'Reset Patient Password'
                    : patientOtpSent && patientOtpPurpose === 'registration'
                      ? 'Verify Mobile Number'
                      : authTab === 'login'
                        ? 'Patient Login'
                        : 'Create Patient Account')}
                </h3>
                <p className="text-xs text-slate-500">
                  {t(showPatientResetForm
                    ? 'Reset your password using a code sent to your registered mobile number.'
                    : patientOtpSent && patientOtpPurpose === 'registration'
                      ? 'Enter the WhatsApp code sent to +91 {phone}.'
                      : 'Sign in with your registered email or mobile number and password.', {
                        phone: phone.replace(/\D/g, ''),
                      })}
                </p>
              </div>
              <button
                type="button"
                aria-label={t('Close patient sign-in')}
                onClick={() => {
                  setShowAuthModal(false);
                  setSelectedDoctor(null);
                  setAuthPassword('');
                  setRememberPatient(false);
                  setAuthError('');
                  setAuthNotice('');
                  setShowPatientResetForm(false);
                  setAuthIdentifier('');
                  setPatientOtp('');
                  setPatientOtpSent(false);
                  setPatientOtpScheduledDeletionAt(null);
                }}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <XCircle className="h-5 w-5" />
              </button>
            </div>

            {!showPatientResetForm && !patientOtpSent && <div className="grid grid-cols-2 gap-2 bg-slate-100 p-1 rounded-2xl mb-5">
              <button
                type="button"
                onClick={() => {
                  setAuthTab('login');
                  setShowPatientResetForm(false);
                  setPatientOtp('');
                  setPatientOtpSent(false);
                  setPatientOtpPurpose(null);
                  setPatientOtpScheduledDeletionAt(null);
                  setAuthError('');
                  setAuthNotice('');
                }}
                className={`py-2 text-xs font-bold rounded-xl transition-all cursor-pointer ${
                  authTab === 'login' ? 'bg-white text-blue-600 shadow-xs' : 'text-slate-500'
                }`}
              >
                {t('Existing User')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthTab('register');
                  setRememberPatient(false);
                  setShowPatientResetForm(false);
                  setPatientOtp('');
                  setPatientOtpSent(false);
                  setPatientOtpPurpose(null);
                  setPatientOtpScheduledDeletionAt(null);
                  setAuthError('');
                  setAuthNotice('');
                }}
                className={`py-2 text-xs font-bold rounded-xl transition-all cursor-pointer ${
                  authTab === 'register' ? 'bg-white text-blue-600 shadow-xs' : 'text-slate-500'
                }`}
              >
                {t('New Register')}
              </button>
            </div>}

            {authError && (
              <div role="alert" className="mb-4 p-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">
                {t(authError)}
              </div>
            )}
            {authNotice && (
              <div role="status" className="mb-4 p-3 rounded-2xl bg-blue-50 border border-blue-200 text-blue-700 text-xs font-semibold">
                {t(authNotice)}
              </div>
            )}

            <form onSubmit={handlePatientFormSubmit} className="space-y-4">
              {!showPatientResetForm && authTab === 'register' && (
                <>
                  <div>
                    <label htmlFor="patient-auth-name" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                      {t('Full Name *')}
                    </label>
                    <input
                      id="patient-auth-name"
                      type="text"
                      required
                      autoComplete="name"
                      value={patientName}
                      onChange={(e) => setPatientName(e.target.value)}
                      placeholder={t('Enter your full name')}
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                    />
                  </div>
                  <div>
                    <label htmlFor="patient-auth-phone" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                      {t('10-Digit Mobile Number *')}
                    </label>
                    <input
                      id="patient-auth-phone"
                      type="tel"
                      required
                      maxLength={10}
                      autoComplete="tel"
                      value={phone}
                      onChange={(e) => {
                        const nextPhone = sanitizeMobileNumberInput(e.target.value);
                        setPhone(nextPhone);
                        setPatientOtpScheduledDeletionAt(null);
                        if (nextPhone !== phone) {
                          setPatientOtp('');
                          setPatientOtpSent(false);
                          setPatientOtpPurpose(null);
                        }
                      }}
                      placeholder={t('e.g. 9876543210')}
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                    />
                    {patientOtpScheduledDeletionAt && (
                      <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900" role="status">
                        {t('An account with this number is scheduled for deletion on {date}. Verify via WhatsApp OTP to restore your account now. After verification, set a new password; your existing email remains linked.', {
                          date: formatAccountPurgeDate(patientOtpScheduledDeletionAt),
                        })}
                      </p>
                    )}
                  </div>
                  {referralSystemEnabled && !patientOtpScheduledDeletionAt && (
                    <div>
                      <label htmlFor="patient-referral-code" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                        {t('Referral Code (Optional)')}
                      </label>
                      <input
                        id="patient-referral-code"
                        type="text"
                        autoComplete="off"
                        maxLength={10}
                        value={patientReferralCode}
                        onChange={(e) => setPatientReferralCode(e.target.value.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10).toUpperCase())}
                        placeholder={t('Enter a referral code if you have one')}
                        className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                      />
                      <p className="mt-1 text-[10px] text-slate-500">{t('Leave blank if you do not have a referral code.')}</p>
                    </div>
                  )}
                </>
              )}

              {!showPatientResetForm && authTab === 'register' && !patientOtpScheduledDeletionAt && (
                <div>
                  <label htmlFor="patient-auth-email" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    {t('Email Address')} *
                  </label>
                  <input
                    id="patient-auth-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={authEmail}
                    onChange={(e) => {
                      setAuthEmail(e.target.value);
                      setAuthError('');
                      setAuthNotice('');
                      if (patientOtpSent && patientOtpPurpose === 'registration') {
                        setPatientOtpSent(false);
                        setPatientOtpPurpose(null);
                        setPatientOtp('');
                      }
                    }}
                    placeholder={t('Email address')}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                  />
                </div>
              )}

              {!showPatientResetForm && authTab === 'login' && !patientOtpSent && (
                <div>
                  <label htmlFor="patient-auth-identifier" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    {t('Email or Mobile Number')}
                  </label>
                  <input
                    id="patient-auth-identifier"
                    type="text"
                    required
                    autoComplete="username"
                    inputMode={isPatientEmail ? 'email' : 'tel'}
                    value={authIdentifier}
                    onChange={(e) => {
                      setAuthIdentifier(limitMobileIdentifierDigits(e.target.value));
                      setAuthError('');
                      setAuthNotice('');
                      setPatientOtpPurpose(null);
                      setResetPassword('');
                    }}
                    placeholder={t('Email or 10-digit mobile number')}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                  />
                  {patientPhoneLengthError && (
                    <p role="alert" className="mt-1.5 text-xs font-medium text-rose-600">
                      {t(patientPhoneLengthError)}
                    </p>
                  )}
                </div>
              )}

              {showPatientResetForm && (
                <div>
                  <label htmlFor="patient-reset-phone" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    {t('Registered Mobile Number *')}
                  </label>
                  <input
                    id="patient-reset-phone"
                    type="tel"
                    required
                    maxLength={10}
                    autoComplete="tel"
                    inputMode="numeric"
                    value={resetPhone}
                    disabled={patientOtpSent}
                    onChange={(e) => setResetPhone(sanitizeMobileNumberInput(e.target.value))}
                    placeholder={t('Enter your registered 10-digit mobile number')}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden disabled:opacity-60"
                  />
                </div>
              )}

              {patientOtpSent && patientOtpPurpose && (
                <div>
                  <label htmlFor="patient-auth-otp" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    {t('WhatsApp verification code')} *
                  </label>
                  <input
                    id="patient-auth-otp"
                    type="text"
                    required
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    maxLength={6}
                    value={patientOtp}
                    onChange={(e) => setPatientOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder={t('Enter 6-digit code')}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm tracking-[0.3em] text-slate-900 placeholder:tracking-normal focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setPatientOtpSent(false);
                      setPatientOtpPurpose(null);
                      setPatientOtp('');
                      setAuthError('');
                      setAuthNotice('');
                    }}
                    className="mt-2 text-xs font-semibold text-blue-600 hover:text-blue-700 hover:underline"
                  >
                    {t(patientOtpPurpose === 'registration' ? 'Change registration details' : 'Change mobile number')}
                  </button>
                  <button
                    type="button"
                    disabled={authLoading || activePatientOtpCooldownSeconds > 0}
                    onClick={() => void handlePatientOtpResend()}
                    className="ml-3 mt-2 text-xs font-semibold text-blue-600 hover:text-blue-700 hover:underline disabled:cursor-not-allowed disabled:text-slate-400 disabled:no-underline"
                  >
                    {authLoading
                      ? t('Sending...')
                      : activePatientOtpCooldownSeconds > 0
                        ? t('Resend code in {seconds}s', { seconds: activePatientOtpCooldownSeconds })
                        : t('Resend code')}
                  </button>
                </div>
              )}

              {!showPatientResetForm && (authTab === 'register' || authTab === 'login') && <div>
                <label htmlFor="patient-auth-password" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  {t('Password')} *
                </label>
                <PasswordInput
                  id="patient-auth-password"
                  required
                  autoComplete={authTab === 'login' ? 'current-password' : 'new-password'}
                  minLength={authTab === 'register' ? 8 : undefined}
                  pattern={authTab === 'register' ? PASSWORD_PATTERN : undefined}
                  title={authTab === 'register' ? PASSWORD_REQUIREMENT : undefined}
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder={t(authTab === 'register' ? 'Create a strong password' : 'Enter your password')}
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                />
                {authTab === 'register' && (
                  <p className="mt-1 text-[10px] leading-4 text-slate-500">{PASSWORD_REQUIREMENT}</p>
                )}
              </div>}

              {!showPatientResetForm && authTab === 'login' && !patientOtpSent && (
                <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
                  <input
                    type="checkbox"
                    checked={rememberPatient}
                    onChange={(event) => setRememberPatient(event.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  {t('Remember me')}
                </label>
              )}

              {showPatientResetForm && patientOtpSent && (
                <div>
                  <label htmlFor="patient-reset-new-password" className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    {t('New Password *')}
                  </label>
                  <PasswordInput
                    id="patient-reset-new-password"
                    required
                    autoComplete="new-password"
                    minLength={8}
                    pattern={PASSWORD_PATTERN}
                    title={PASSWORD_REQUIREMENT}
                    value={resetPassword}
                    onChange={(e) => setResetPassword(e.target.value)}
                    placeholder={t('Create a strong password')}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
                  />
                  <p className="mt-1 text-[10px] leading-4 text-slate-500">{PASSWORD_REQUIREMENT}</p>
                </div>
              )}

              {!patientOtpSent
                && (showPatientResetForm || authTab === 'register')
                && activePatientOtpCooldownSeconds > 0 && (
                  <p role="status" className="text-xs font-medium text-slate-500">
                    {t('You can request another code in {seconds}s.', { seconds: activePatientOtpCooldownSeconds })}
                  </p>
                )}

              {showPatientResetForm ? (
                <button
                  type="submit"
                  disabled={
                    authLoading
                    || (!patientOtpSent && activePatientOtpCooldownSeconds > 0)
                    || (patientOtpSent && (!patientOtp || !resetPassword))
                  }
                  className="w-full mt-2 py-3.5 rounded-xl shadow-md text-xs font-black text-white bg-blue-600 hover:bg-blue-700 active:scale-95 disabled:opacity-50 transition-all cursor-pointer"
                >
                  {t(authLoading
                    ? patientOtpSent ? 'Resetting password...' : 'Sending reset code...'
                    : patientOtpSent ? 'Reset Password' : 'Send Reset Code')}
                </button>
              ) : authTab === 'register' ? (
                <button
                  type="submit"
                  disabled={
                    authLoading
                    || (!patientOtpSent && activePatientOtpCooldownSeconds > 0)
                    || (patientOtpSent && !patientOtp)
                  }
                  className="w-full mt-2 py-3.5 rounded-xl shadow-md text-xs font-black text-white bg-blue-600 hover:bg-blue-700 active:scale-95 disabled:opacity-50 transition-all cursor-pointer"
                >
                  {t(authLoading
                    ? patientOtpSent
                      ? patientOtpScheduledDeletionAt ? 'Restoring account...' : 'Verifying and registering...'
                      : 'Sending verification code...'
                    : patientOtpSent
                      ? patientOtpScheduledDeletionAt ? 'Verify & Restore' : 'Verify & Register'
                      : 'Send Verification Code')}
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={authLoading || (!isPatientEmail && !isPatientMobile) || !authPassword}
                  className="w-full mt-2 py-3.5 rounded-xl shadow-md text-xs font-black text-white bg-blue-600 hover:bg-blue-700 active:scale-95 disabled:opacity-50 transition-all cursor-pointer"
                >
                  {t(authLoading ? 'Signing in...' : 'Login with Password')}
                </button>
              )}
              {showPatientResetForm ? (
                <button
                  type="button"
                  onClick={() => {
                    setShowPatientResetForm(false);
                    setPatientOtpSent(false);
                    setPatientOtpPurpose(null);
                    setPatientOtp('');
                    setResetPassword('');
                    setAuthError('');
                    setAuthNotice('');
                  }}
                  className="w-full rounded-xl py-2 text-xs font-bold text-blue-600 hover:bg-blue-50"
                >
                  {t('Back to patient login')}
                </button>
              ) : authTab === 'login' && !patientOtpSent && (
                <button
                  type="button"
                  onClick={() => {
                    setResetPhone(isPatientMobile ? patientPhoneDigits : '');
                    setResetPassword('');
                    setPatientOtp('');
                    setPatientOtpSent(false);
                    setPatientOtpPurpose(null);
                    setShowPatientResetForm(true);
                    setAuthError('');
                    setAuthNotice('');
                  }}
                  className="w-full rounded-xl py-2 text-xs font-bold text-blue-600 hover:bg-blue-50"
                >
                  {t('Forgot password?')}
                </button>
              )}
            </form>
          </div>
        </div>
      )}

      {scheduleTooltip && typeof document !== 'undefined' && createPortal(
        <div
          id={scheduleTooltip.id}
          data-schedule-tooltip
          role="tooltip"
          className="fixed z-[100] max-w-[calc(100vw-24px)] rounded-xl border border-blue-100 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-xl"
          style={{
            left: scheduleTooltip.left,
            top: scheduleTooltip.top,
            transform: scheduleTooltip.above ? 'translate(-50%, -100%)' : 'translateX(-50%)',
          }}
        >
          {t(scheduleTooltip.text)}
        </div>,
        document.body
      )}

      {showPatientSettingsModal && currentUser && typeof document !== 'undefined' && createPortal(
        <div
          className="booking-modal-backdrop fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !patientSettingsSaving) {
              setShowPatientSettingsModal(false);
            }
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="patient-settings-title"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !patientSettingsSaving) {
                setShowPatientSettingsModal(false);
              }
            }}
            className="booking-bottom-sheet flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl"
          >
            <header className="flex items-start justify-between gap-4 border-b border-slate-100 bg-slate-50/80 px-5 py-4 sm:px-6">
              <div>
                <span className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-blue-600">{t('Patient account')}</span>
                <h2 id="patient-settings-title" className="mt-1 text-lg font-black text-slate-900">{t('Patient Settings')}</h2>
                <p className="mt-0.5 text-xs text-slate-500">{t('Review and update your profile details.')}</p>
              </div>
              <button
                type="button"
                onClick={() => setShowPatientSettingsModal(false)}
                disabled={patientSettingsSaving}
                aria-label={t('Close Patient Settings')}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-400 transition hover:bg-slate-200 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <XCircle className="h-5 w-5" />
              </button>
            </header>

            <form onSubmit={(event) => void handleSavePatientSettings(event)} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 sm:p-6">
                <label className="block text-xs font-bold text-slate-700">
                  {t('Full Name')}
                  <input
                    type="text"
                    autoComplete="name"
                    maxLength={120}
                    required
                    value={patientSettingsName}
                    onChange={(event) => setPatientSettingsName(event.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                  />
                </label>

                <label className="block text-xs font-bold text-slate-700">
                  {t('Email Address')}
                  <input
                    type="email"
                    autoComplete="email"
                    value={patientSettingsEmail}
                    onChange={(event) => setPatientSettingsEmail(event.target.value)}
                    placeholder={t('Email address')}
                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                  />
                  <span className="mt-1 block text-[10px] font-medium leading-4 text-slate-500">
                    {t('Confirm the email change from the link sent to your new address.')}
                  </span>
                </label>

                <VerifiedPhoneEditor
                  key={currentUser.id}
                  audience="patient"
                  client={patientSupabase}
                  initialPhone={
                    typeof currentUser.user_metadata?.phone === 'string'
                      ? currentUser.user_metadata.phone
                      : currentUser.phone || ''
                  }
                  onVerified={(updatedPhone, user) => {
                    applyAuthenticatedUser(user);
                    setPhone(updatedPhone);
                    setRemainingSelfServiceBookingsPerDay(null);
                    setDailyBookingStatusError(false);
                    setDailyBookingStatusLoading(isValidIndianMobileNumber(updatedPhone));
                  }}
                />

                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-xs font-bold text-slate-700">
                    {t('Age')}
                    <input
                      type="number"
                      min="0"
                      max="120"
                      inputMode="numeric"
                      value={patientSettingsAge}
                      onChange={(event) => setPatientSettingsAge(event.target.value)}
                      className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                    />
                  </label>
                  <label className="block text-xs font-bold text-slate-700">
                    {t('Gender')}
                    <select
                      value={patientSettingsGender}
                      onChange={(event) => setPatientSettingsGender(event.target.value)}
                      className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                    >
                      <option value="">{t('Select')}</option>
                      <option value="female">{t('Female')}</option>
                      <option value="male">{t('Male')}</option>
                      <option value="other">{t('Other')}</option>
                      <option value="prefer-not-to-say">{t('Prefer not to say')}</option>
                    </select>
                  </label>
                </div>

                <section className="rounded-2xl border border-rose-200 bg-rose-50/70 p-4">
                  <div className="flex items-start gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-600">
                      <Trash2 className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-xs font-bold text-rose-900">{t('Delete account')}</h3>
                      <p className="mt-1 text-[10px] leading-4 text-rose-800">
                        {t('Schedule your account for deletion. You can restore it by signing in within 30 days.')}
                      </p>
                      <button
                        type="button"
                        onClick={handlePatientAccountDeletionRequest}
                        disabled={patientDeleteLoading}
                        className="mt-3 min-h-10 rounded-xl border border-rose-300 bg-white px-3.5 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {t('Delete account')}
                      </button>
                    </div>
                  </div>
                </section>

                {patientSettingsError && (
                  <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs font-semibold text-rose-700">
                    {t(patientSettingsError)}
                  </p>
                )}
                {patientSettingsMessage && (
                  <p role="status" aria-live="polite" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-xs font-semibold text-emerald-700">
                    {t(patientSettingsMessage)}
                  </p>
                )}
              </div>

              <footer className="flex shrink-0 gap-3 border-t border-slate-100 bg-white px-5 py-4 sm:px-6">
                <button
                  type="button"
                  onClick={() => setShowPatientSettingsModal(false)}
                  disabled={patientSettingsSaving}
                  className="min-h-11 flex-1 rounded-xl border border-slate-200 px-4 py-3 text-xs font-bold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t('Close')}
                </button>
                <button
                  type="submit"
                  disabled={patientSettingsSaving}
                  className="min-h-11 flex-1 rounded-xl bg-blue-600 px-4 py-3 text-xs font-black text-white shadow-md transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t(patientSettingsSaving ? 'Saving...' : 'Save Profile')}
                </button>
              </footer>
            </form>
          </section>
        </div>,
        document.body
      )}

      <CancelBookingModal
        open={showCancelBookingModal}
        succeeded={cancelBookingSucceeded}
        loading={cancelLoading}
        errorMessage={cancelBookingError}
        maxBookingsPerDay={maxSelfServiceBookingsPerDay}
        onClose={() => setShowCancelBookingModal(false)}
        onConfirm={() => void confirmCancelBooking()}
      />

      <DeleteAccountModal
        open={showPatientDeleteConfirmation}
        loading={patientDeleteLoading}
        errorMessage={patientDeleteError}
        onCancel={() => {
          setShowPatientDeleteConfirmation(false);
          setPatientDeleteError('');
        }}
        onConfirm={() => void confirmPatientAccountDeletion()}
      />

      <LogoutConfirmModal
        open={showPatientLogoutConfirmation}
        onCancel={() => {
          setShowPatientLogoutConfirmation(false);
          setAuthError('');
        }}
        onConfirm={() => confirmPatientLogout()}
        loading={authLoading}
        errorMessage={authError}
      />


    </div>
  );
}

export default function DoctorBookingDirectoryPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
      </div>
    }>
      <DoctorBookingDirectoryContent />
    </Suspense>
  );
}