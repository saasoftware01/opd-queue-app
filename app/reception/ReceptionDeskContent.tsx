'use client';

import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useSearchParams, useRouter, usePathname } from 'next/navigation';
import { supabase } from '@/lib/supabase/client';
import QRCode from 'qrcode';
import { createPortal } from 'react-dom';

import { 
  Users, 
  Printer, 
  AlertCircle, 
  Info,
  CheckCircle2, 
  X,
  Clock,
  LoaderCircle,
  UserCheck,
  SkipForward,
  PauseCircle,
  PlayCircle,
  Stethoscope,
  Volume2,
  Building2,
  IndianRupee,
  LogOut,
  Phone,
  UserRound,
  Cake,
  VenusAndMars,
  FileText,
  Download,
  QrCode,
  Search,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  MapPin,
  Pencil,
  Settings,
  Tv,
} from 'lucide-react';
import { Department, Doctor, DoctorSlot } from '@/lib/types';
import SuccessToast from '@/app/components/SuccessToast';
import LogoutConfirmModal from '@/app/components/LogoutConfirmModal';
import { getClinicDateRange, getClinicDateString, getClinicDayRange } from '@/lib/clinic-day';
import { CLINIC_GEOFENCE_RADIUS_METERS } from '@/lib/clinic-geofence';
import {
  formatLegacyOpdTiming,
  getOpdSessions,
  OPD_SESSION_SHIFTS,
  OPD_TIME_OPTIONS,
  OPD_SHIFTS,
  getPreferredDoctorSlot,
  isDoctorSlotPastEnd,
  formatDoctorSlotTiming,
  OpdSessionShift,
  OpdSession,
} from '@/lib/opd-schedule';
import { getErrorMessage } from '@/lib/error-message';
import { getBrowserLocation } from '@/lib/browser-geolocation';
import { MAX_GEOFENCE_ACCURACY_METERS } from '@/lib/clinic-geofence';
import {
  isValidIndianMobileNumber,
  MOBILE_NUMBER_ERROR_MESSAGE,
  sanitizeMobileNumberInput,
} from '@/lib/mobile-number';
import { readPushNotificationResponse } from '@/lib/push-notification-response';
import IndianCityField from '@/app/components/IndianCityField';
import VerifiedPhoneEditor from '@/app/components/VerifiedPhoneEditor';
import { getCanonicalIndianCity } from '@/lib/indian-cities';
import { getEstimatedWaitTime, getWaitTimePace, type WaitTimeToken } from '@/lib/waitTime';

interface ExtendedDoctor extends Doctor {
  slots: DoctorSlot[];
  clinic_id?: string | null;
  clinic_name?: string;
  consultation_fee?: number;
  opd_timing?: string;
  opd_shift?: string;
  opd_sessions?: OpdSession[] | null;
  weekly_off_days?: string[] | null;
  opd_holiday_dates?: string[] | null;
  broadcast_message?: string | null;
  opd_status?: 'LIVE' | 'PAUSED';
}

interface ClinicLocation {
  id: string;
  name: string;
  city: string | null;
  address: string | null;
  location_latitude: number | null;
  location_longitude: number | null;
}

interface QueueTicket {
  id: string;
  token_number: number;
  token_code: string;
  slot_id: string | null;
  booking_date: string;
  patient_name: string;
  phone_number: string | null;
  patient_age?: number;
  patient_gender?: string;
  department_id: string;
  doctor_id: string | null;
  status: 'waiting' | 'in-consultation' | 'completed' | 'skipped' | 'cancelled' | 'expired';
  priority: 'emergency' | 'senior' | 'normal';
  notes?: string;
  created_at: string;
  called_at?: string;
  completed_at?: string | null;
  paid_amount?: number | null;
  payment_mode?: 'CASH' | 'UPI' | 'CARD' | 'OTHER' | 'NONE' | null;
  rating?: number | null;
  departments?: {
    name: string;
    code: string;
  };
  doctors?: {
    name: string;
    room_number: string;
  } | null;
  doctor_slots?: Pick<DoctorSlot, 'slot_name' | 'start_time' | 'end_time'> | null;
}

const HISTORY_PAGE_SIZE = 10;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
type HistoryShiftFilter = 'all' | 'morning' | 'evening';

function getHistoryTicketShift(ticket: QueueTicket): Exclude<HistoryShiftFilter, 'all'> | null {
  const slotName = ticket.doctor_slots?.slot_name.trim().toLowerCase();
  if (slotName === 'morning' || slotName === 'evening') return slotName;

  const tokenPrefix = ticket.token_code.slice(0, 2).toUpperCase();
  if (tokenPrefix === 'M-') return 'morning';
  if (tokenPrefix === 'E-') return 'evening';
  return null;
}

function formatCurrency(amount: number): string {
  return `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function ReceptionDeskPage() {
  const searchParams = useSearchParams();
  const urlDoctorId = searchParams.get('doctor_id');
  const router = useRouter();
  const pathname = usePathname();

  const [departments, setDepartments] = useState<Department[]>([]);
  const [doctors, setDoctors] = useState<ExtendedDoctor[]>([]);
  const [clinics, setClinics] = useState<ClinicLocation[]>([]);
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>('');
  const [selectedSlotId, setSelectedSlotId] = useState<string>('');
  const currentDoctor = useMemo(
    () => doctors.find((doctor) => doctor.id === selectedDoctorId) || null,
    [doctors, selectedDoctorId]
  );
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const currentSlot = useMemo(
    () => currentDoctor?.slots.find((slot) => slot.id === selectedSlotId) || null,
    [currentDoctor, selectedSlotId]
  );
  const currentVisitDate = getClinicDateString(currentTime);
  const currentOnlineBookingShift = currentSlot?.slot_name === 'Morning' || currentSlot?.slot_name === 'Evening'
    ? currentSlot.slot_name
    : null;
  const [onlineBookingPauseByScope, setOnlineBookingPauseByScope] = useState<Record<string, boolean>>({});
  const [onlineBookingPauseLoadErrors, setOnlineBookingPauseLoadErrors] = useState<Record<string, string>>({});
  const [onlineBookingPauseUpdating, setOnlineBookingPauseUpdating] = useState(false);
  const currentOnlineBookingPauseKey = currentDoctor?.clinic_id && currentOnlineBookingShift
    ? `${currentDoctor.clinic_id}:${currentDoctor.id}:${currentVisitDate}:${currentOnlineBookingShift}`
    : null;
  const onlineBookingsPaused = currentOnlineBookingPauseKey
    ? onlineBookingPauseByScope[currentOnlineBookingPauseKey] ?? null
    : null;
  const onlineBookingPauseLoadError = currentOnlineBookingPauseKey
    ? onlineBookingPauseLoadErrors[currentOnlineBookingPauseKey] || ''
    : '';
  const onlineBookingPauseLoading = Boolean(
    currentOnlineBookingPauseKey
    && onlineBookingsPaused === null
    && !onlineBookingPauseLoadError
  );
  const currentSlotHasEnded = Boolean(
    currentSlot && isDoctorSlotPastEnd(currentSlot, currentVisitDate, currentTime)
  );
  const currentClinic = useMemo(
    () => clinics.find((clinic) => clinic.id === currentDoctor?.clinic_id) || null,
    [clinics, currentDoctor]
  );

  const [queueTickets, setQueueTickets] = useState<QueueTicket[]>([]);
  const [waitTimeQueueTickets, setWaitTimeQueueTickets] = useState<QueueTicket[]>([]);
  const [completedWaitTimeTokens, setCompletedWaitTimeTokens] = useState<WaitTimeToken[]>([]);
  const [skippedTickets, setSkippedTickets] = useState<QueueTicket[]>([]);
  const [currentPatient, setCurrentPatient] = useState<QueueTicket | null>(null);
  const [previousDayConsultation, setPreviousDayConsultation] = useState<QueueTicket | null>(null);
  const [activeReceptionSection, setActiveReceptionSection] = useState<'queue' | 'history'>('queue');
  const [todayCompletedCount, setTodayCompletedCount] = useState<number>(0);
  const [todayCollection, setTodayCollection] = useState<number>(0);
  const [queuePaceTooltipOpen, setQueuePaceTooltipOpen] = useState(false);
  const waitTimeTokens = useMemo<WaitTimeToken[]>(() => [
    ...waitTimeQueueTickets.filter((ticket) => ticket.status !== 'completed'),
    ...completedWaitTimeTokens,
  ], [completedWaitTimeTokens, waitTimeQueueTickets]);
  const waitTimePace = useMemo(() => getWaitTimePace(waitTimeTokens), [waitTimeTokens]);
  const [historyTickets, setHistoryTickets] = useState<QueueTicket[]>([]);
  const [historyStartDate, setHistoryStartDate] = useState(getClinicDateString());
  const [historyEndDate, setHistoryEndDate] = useState(getClinicDateString());
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatus, setHistoryStatus] = useState<'all' | QueueTicket['status']>('all');
  const [historyPaymentMode, setHistoryPaymentMode] = useState<'all' | 'unrecorded' | 'CASH' | 'UPI' | 'CARD' | 'OTHER' | 'NONE'>('all');
  const [historyShiftFilter, setHistoryShiftFilter] = useState<HistoryShiftFilter>('all');
  const [historyPage, setHistoryPage] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyPdfLoading, setHistoryPdfLoading] = useState(false);
  const [historyExportError, setHistoryExportError] = useState('');
  const [historyEditTicket, setHistoryEditTicket] = useState<QueueTicket | null>(null);
  const [historyEditPatientName, setHistoryEditPatientName] = useState('');
  const [historyEditPatientAge, setHistoryEditPatientAge] = useState('');
  const [historyEditPaidAmount, setHistoryEditPaidAmount] = useState('');
  const [historyEditError, setHistoryEditError] = useState('');
  const [historyEditSaving, setHistoryEditSaving] = useState(false);
  const [showCompleteModal, setShowCompleteModal] = useState(false);
  const [completionPaidAmount, setCompletionPaidAmount] = useState('');
  const [completionPaymentMode, setCompletionPaymentMode] = useState<'CASH' | 'UPI' | 'CARD' | 'OTHER' | 'NONE'>('CASH');
  const [completionError, setCompletionError] = useState('');

  const [newOpdSessions, setNewOpdSessions] = useState<OpdSession[]>([]);
  const [newWeeklyOffDays, setNewWeeklyOffDays] = useState<string[]>([]);
  const [newHolidayDates, setNewHolidayDates] = useState<string[]>([]);
  const [newHolidayDate, setNewHolidayDate] = useState('');
  const [showLogoutModal, setShowLogoutModal] = useState<boolean>(false);
  const [showDoctorProfile, setShowDoctorProfile] = useState(false);
  const [onlineBookingPauseIntent, setOnlineBookingPauseIntent] = useState<'pause' | 'resume' | null>(null);
  const [showDoctorEdit, setShowDoctorEdit] = useState(false);
  const [clinicName, setClinicName] = useState('');
  const [clinicCity, setClinicCity] = useState('');
  const [clinicAddress, setClinicAddress] = useState('');
  const [doctorEditName, setDoctorEditName] = useState('');
  const [doctorEditDegree, setDoctorEditDegree] = useState('');
  const [doctorEditDesignation, setDoctorEditDesignation] = useState('');
  const [doctorEditRoom, setDoctorEditRoom] = useState('');
  const [doctorEditFee, setDoctorEditFee] = useState('');
  const [doctorAccountPhone, setDoctorAccountPhone] = useState('');
  const [doctorEditError, setDoctorEditError] = useState('');
  const [showQuickTokenModal, setShowQuickTokenModal] = useState<boolean>(false);
  const [ticketToReactivate, setTicketToReactivate] = useState<QueueTicket | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [successMsg, setSuccessMsg] = useState<string>('');
  const [queueRealtimePaused, setQueueRealtimePaused] = useState(false);
  const [showClinicQrModal, setShowClinicQrModal] = useState(false);
  const [showClinicSettingsModal, setShowClinicSettingsModal] = useState(false);
  const [clinicQrDataUrl, setClinicQrDataUrl] = useState('');
  const [clinicQrError, setClinicQrError] = useState('');
  const [clinicLocationSaving, setClinicLocationSaving] = useState(false);
  const [confirmClinicLocationUpdate, setConfirmClinicLocationUpdate] = useState(false);
  const [clinicLocationError, setClinicLocationError] = useState('');
  const [clinicLocationMessage, setClinicLocationMessage] = useState('');
  const callChimeAudioContextRef = useRef<AudioContext | null>(null);
  const doctorProfileRef = useRef<HTMLDivElement>(null);
  const doctorProfileButtonRef = useRef<HTMLButtonElement>(null);
  const doctorProfileMenuRef = useRef<HTMLDivElement>(null);
  const [doctorProfilePosition, setDoctorProfilePosition] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);

  const updateDoctorProfilePosition = useCallback(() => {
    const button = doctorProfileButtonRef.current;
    if (!button) return;

    const rect = button.getBoundingClientRect();
    const width = Math.min(288, window.innerWidth - 32);
    const left = Math.max(16, Math.min(rect.right - width, window.innerWidth - width - 16));
    const top = rect.bottom + 12;

    setDoctorProfilePosition({
      top,
      left,
      width,
      maxHeight: Math.max(0, window.innerHeight - top - 16),
    });
  }, []);

  useEffect(() => {
    if (!showDoctorProfile) return;

    const closeDoctorProfileOnOutsideClick = (event: PointerEvent) => {
      if (
        event.target instanceof Node
        && !doctorProfileRef.current?.contains(event.target)
        && !doctorProfileMenuRef.current?.contains(event.target)
      ) {
        setShowDoctorProfile(false);
      }
    };

    window.addEventListener('resize', updateDoctorProfilePosition);
    window.addEventListener('scroll', updateDoctorProfilePosition, true);
    document.addEventListener('pointerdown', closeDoctorProfileOnOutsideClick);
    return () => {
      window.removeEventListener('resize', updateDoctorProfilePosition);
      window.removeEventListener('scroll', updateDoctorProfilePosition, true);
      document.removeEventListener('pointerdown', closeDoctorProfileOnOutsideClick);
    };
  }, [showDoctorProfile, updateDoctorProfilePosition]);

  useLayoutEffect(() => {
    if (showDoctorProfile) updateDoctorProfilePosition();
  }, [showDoctorProfile, updateDoctorProfilePosition]);

  const clinicBookingUrl = useMemo(() => {
    if (!currentDoctor?.clinic_id || typeof window === 'undefined') return '';
    const url = new URL('/book', window.location.origin);
    url.searchParams.set('clinic_id', currentDoctor.clinic_id);
    url.searchParams.set('doctor_id', currentDoctor.id);
    url.searchParams.set('booking_source', 'clinic_qr_walkin');
    return url.toString();
  }, [currentDoctor]);
  const hasClinicLocation = typeof currentClinic?.location_latitude === 'number'
    && typeof currentClinic?.location_longitude === 'number';

  const setClinicLocationFromDevice = async () => {
    if (!currentDoctor?.id || !currentClinic) return;
    setConfirmClinicLocationUpdate(false);
    setClinicLocationSaving(true);
    setClinicLocationError('');
    setClinicLocationMessage('');

    try {
      const location = await getBrowserLocation();
      if (location.accuracy > MAX_GEOFENCE_ACCURACY_METERS) {
        throw new Error('GPS accuracy is too low. Move near a window or outdoors and try again.');
      }

      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session?.access_token) throw new Error('Your staff session has expired. Sign in again.');

      const response = await fetch('/api/reception/clinic-location', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.access_token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          doctor_id: currentDoctor.id,
          latitude: location.latitude,
          longitude: location.longitude,
          accuracy: location.accuracy,
        }),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const message = typeof result === 'object' && result !== null && 'error' in result
          && typeof result.error === 'string'
          ? result.error
          : 'Unable to save the clinic location.';
        throw new Error(message);
      }

      setClinics((previousClinics) => previousClinics.map((clinic) =>
        clinic.id === currentClinic.id
          ? {
            ...clinic,
            location_latitude: location.latitude,
            location_longitude: location.longitude,
          }
          : clinic
      ));
      setClinicLocationMessage('Clinic location saved. The device must be physically at the clinic when setting this location.');
    } catch (error: unknown) {
      setClinicLocationError(getErrorMessage(error, 'Unable to set the clinic location.'));
    } finally {
      setClinicLocationSaving(false);
    }
  };

  useEffect(() => {
    if (!showClinicQrModal || !clinicBookingUrl) return;
    let active = true;
    void QRCode.toDataURL(clinicBookingUrl, {
      width: 320,
      margin: 2,
      errorCorrectionLevel: 'H',
      color: { dark: '#0f172a', light: '#ffffff' },
    }).then((dataUrl) => {
      if (active) setClinicQrDataUrl(dataUrl);
    }).catch((error: unknown) => {
      console.error('Unable to generate clinic booking QR code:', error);
      if (active) {
        setClinicQrDataUrl('');
        setClinicQrError('Unable to generate the QR code. Please try again.');
      }
    });

    return () => {
      active = false;
    };
  }, [showClinicQrModal, clinicBookingUrl]);

  const downloadClinicQr = () => {
    if (!clinicQrDataUrl) return;
    const link = document.createElement('a');
    link.href = clinicQrDataUrl;
    link.download = `${currentDoctor?.clinic_name || 'clinic'}-booking-qr.png`;
    link.click();
  };

  const prepareCallChime = () => {
    if (!window.AudioContext) return null;

    try {
      const audioContext = callChimeAudioContextRef.current || new window.AudioContext();
      callChimeAudioContextRef.current = audioContext;
      const ready = audioContext.resume().then(
        () => true,
        (error: unknown) => {
          console.error('Unable to enable the reception call chime:', error);
          return false;
        }
      );
      return { audioContext, ready };
    } catch (error: unknown) {
      console.error('Unable to initialize the reception call chime:', error);
      return null;
    }
  };

  const playReceptionCallChime = (audioContext: AudioContext) => {
    if (audioContext.state !== 'running') return;

    [880, 1175, 880].forEach((frequency, index) => {
      const startTime = audioContext.currentTime + index * 0.22;
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.exponentialRampToValueAtTime(0.35, startTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.18);
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.start(startTime);
      oscillator.stop(startTime + 0.19);
    });
  };

  useEffect(() => {
    if (!errorMsg) return;

    const timeout = window.setTimeout(() => setErrorMsg(''), 5000);
    return () => window.clearTimeout(timeout);
  }, [errorMsg]);

  useEffect(() => () => {
    void callChimeAudioContextRef.current?.close();
    callChimeAudioContextRef.current = null;
  }, []);

    // Emergency Broadcast State
    const isOpdPaused = currentDoctor?.opd_status === 'PAUSED';
  // Broadcast Pause Modal State
  const [showPauseModal, setShowPauseModal] = useState<boolean>(false);
  const [broadcastInput, setBroadcastInput] = useState<string>('');

  // Walk-in Registration Modal States
  const [showWalkinModal, setShowWalkinModal] = useState<boolean>(false);
  const [walkinErrorMsg, setWalkinErrorMsg] = useState('');
  const [returningPatientMatch, setReturningPatientMatch] = useState<
    Pick<QueueTicket, 'patient_name' | 'patient_age' | 'patient_gender'> | null
  >(null);
  const [returningPatientLookupLoading, setReturningPatientLookupLoading] = useState(false);
  const [returningPatientLookupError, setReturningPatientLookupError] = useState('');
  const [patientName, setPatientName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [patientAge, setPatientAge] = useState('');
  const [patientGender, setPatientGender] = useState('');
  const [paymentMode, setPaymentMode] = useState<'CASH' | 'UPI'>('CASH');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    const phoneDigits = phoneNumber.replace(/\D/g, '');
    if (!showWalkinModal || phoneDigits.length !== 10 || !currentDoctor) return;

    let isCurrentRequest = true;
    const timeout = window.setTimeout(() => {
      const lookupReturningPatient = async () => {
        setReturningPatientLookupLoading(true);
        setReturningPatientLookupError('');

        try {
          const ticketsQuery = supabase
            .from('tickets')
            .select('patient_name, patient_age, patient_gender, created_at, doctors!inner(clinic_id)')
            .eq('phone_number', phoneDigits);
          const scopedTicketsQuery = currentDoctor.clinic_id
            ? ticketsQuery.eq('doctors.clinic_id', currentDoctor.clinic_id)
            : ticketsQuery.eq('doctor_id', currentDoctor.id);
          const { data, error } = await scopedTicketsQuery
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

          if (error) throw error;
          if (isCurrentRequest) {
            setReturningPatientMatch(data
              ? {
                  patient_name: data.patient_name,
                  patient_age: data.patient_age ?? undefined,
                  patient_gender: data.patient_gender ?? undefined,
                }
              : null);
          }
        } catch (error: unknown) {
          console.error('Returning patient lookup failed:', error);
          if (isCurrentRequest) {
            setReturningPatientMatch(null);
            setReturningPatientLookupError('Could not check clinic records. You can enter the details manually.');
          }
        } finally {
          if (isCurrentRequest) setReturningPatientLookupLoading(false);
        }
      };

      void lookupReturningPatient();
    }, 300);

    return () => {
      isCurrentRequest = false;
      window.clearTimeout(timeout);
    };
  }, [currentDoctor, phoneNumber, showWalkinModal]);

  // Print Slip State
  const [selectedTicketForPrint, setSelectedTicketForPrint] = useState<QueueTicket | null>(null);

  useEffect(() => {
    const handleBackDismiss = () => {
      const dialogs = Array.from(
        document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')
      ).filter((dialog) => dialog.dataset.rootBackLogout !== 'true');
      const topDialog = dialogs[dialogs.length - 1];
      const label = topDialog?.getAttribute('aria-labelledby');

      switch (label) {
        case 'edit-history-title':
          setHistoryEditTicket(null);
          break;
        case 'complete-consultation-title':
          setShowCompleteModal(false);
          break;
        case 'walkin-registration-title':
          setShowWalkinModal(false);
          break;
        case 'clinic-settings-title':
          setShowClinicSettingsModal(false);
          break;
        case 'clinic-qr-title':
          setShowClinicQrModal(false);
          break;
        case 'reactivate-ticket-title':
          setTicketToReactivate(null);
          break;
        case 'edit-doctor-title':
          setShowDoctorEdit(false);
          setDoctorEditError('');
          break;
        case 'quick-token-confirmation-title':
          setShowQuickTokenModal(false);
          break;
        case 'pause-opd-title':
          setShowPauseModal(false);
          break;
        case 'pause-online-bookings-title':
          setOnlineBookingPauseIntent(null);
          break;
        case 'token-slip-title':
          setSelectedTicketForPrint(null);
          break;
        default:
          if (topDialog?.dataset.logoutConfirmation === 'true') {
            setShowLogoutModal(false);
          }
      }
    };

    window.addEventListener('mediqueue:back', handleBackDismiss);
    return () => window.removeEventListener('mediqueue:back', handleBackDismiss);
  }, []);

  // Determine if operating in Solo Clinic mode (1 doctor or URL-pinned doctor)
  const isSoloClinicMode = !!urlDoctorId || doctors.length === 1;

  // 1. Initial Load of Doctors and Departments
  useEffect(() => {
    async function loadInitialData() {
      try {
        setLoading(true);
        const { data: { session }, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (!session) {
          router.replace('/login?reason=expired');
          return;
        }

        const { data: clinics, error: clinicsError } = await supabase
          .from('clinics')
          .select('id, name, city, address, location_latitude, location_longitude')
          .eq('owner_id', session.user.id);

        if (clinicsError) throw clinicsError;
        const clinicIds = (clinics || []).map((clinic) => clinic.id);
        if (clinicIds.length === 0) {
          throw new Error('This account is not associated with a clinic. Sign in with a clinic owner account.');
        }

        const [docRes, deptRes, slotsRes] = await Promise.all([
          supabase.from('doctors').select('*, departments(*)').in('clinic_id', clinicIds).order('name'),
          supabase.from('departments').select('*').order('name'),
          supabase
            .from('doctor_slots')
            .select('id, doctor_id, slot_name, start_time, end_time, is_active')
            .eq('is_active', true)
        ]);

        if (docRes.error) throw docRes.error;
        if (deptRes.error) throw deptRes.error;
        if (slotsRes.error) throw slotsRes.error;

        const slotsByDoctor = new Map<string, DoctorSlot[]>();
        (slotsRes.data || []).forEach((slot) => {
          const currentSlots = slotsByDoctor.get(slot.doctor_id) || [];
          currentSlots.push(slot);
          slotsByDoctor.set(slot.doctor_id, currentSlots);
        });
        const docs = (docRes.data || []).map((doctor) => ({
          ...doctor,
          slots: slotsByDoctor.get(doctor.id) || [],
        })) as ExtendedDoctor[];
        setClinics((clinics || []) as ClinicLocation[]);
        setDoctors(docs);
        setDepartments(deptRes.data || []);

        if (docs.length > 0) {
          const targetDocId = urlDoctorId && docs.some(d => d.id === urlDoctorId) 
            ? urlDoctorId 
            : docs[0].id;
          
          setSelectedDoctorId(targetDocId);
          const targetDoctor = docs.find((doctor) => doctor.id === targetDocId);
          setSelectedSlotId(targetDoctor ? getPreferredDoctorSlot(targetDoctor.slots)?.id || '' : '');
          if (!targetDoctor?.slots.length) {
            setQueueTickets([]);
            setWaitTimeQueueTickets([]);
            setCompletedWaitTimeTokens([]);
            setSkippedTickets([]);
            setCurrentPatient(null);
            setPreviousDayConsultation(null);
          }
        }
      } catch (err: unknown) {
        console.error('Initialization error:', err);
        setErrorMsg(getErrorMessage(err, 'Failed to load doctors and departments'));
      } finally {
        setLoading(false);
      }
    }

    loadInitialData();
  }, [router, urlDoctorId]);

  // 2. Doctor selection change handler
  useEffect(() => {
    if (!currentDoctor || !currentSlot) return;
    void fetchDoctorQueue(currentDoctor.id, currentSlot.id);
  }, [currentDoctor, currentSlot]);

  useEffect(() => {
    if (!currentDoctor?.clinic_id || !currentSlot || !currentOnlineBookingShift || !currentOnlineBookingPauseKey) {
      return;
    }

    let isActive = true;
    const scopeKey = currentOnlineBookingPauseKey;

    const loadPauseState = async () => {
      const { data, error } = await supabase
        .from('online_booking_pauses')
        .select('shift')
        .eq('clinic_id', currentDoctor.clinic_id)
        .eq('doctor_id', currentDoctor.id)
        .eq('visit_date', currentVisitDate)
        .eq('shift', currentOnlineBookingShift)
        .maybeSingle();

      if (error) throw error;
      if (!isActive) return;
      setOnlineBookingPauseByScope((previous) => ({
        ...previous,
        [scopeKey]: Boolean(data),
      }));
      setOnlineBookingPauseLoadErrors((previous) => {
        const next = { ...previous };
        delete next[scopeKey];
        return next;
      });
    };

    void loadPauseState().catch((error: unknown) => {
      console.error('Online booking pause state could not be loaded:', error);
      if (!isActive) return;
      setOnlineBookingPauseLoadErrors((previous) => ({
        ...previous,
        [scopeKey]: 'Unable to verify online booking status.',
      }));
    });

    const channel = supabase
      .channel(`online-booking-pause-${currentDoctor.id}-${currentVisitDate}-${currentOnlineBookingShift}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'online_booking_pauses',
        filter: `doctor_id=eq.${currentDoctor.id}`,
      }, (payload) => {
        const pause = payload.eventType === 'DELETE' ? payload.old : payload.new;
        if (
          pause.clinic_id !== currentDoctor.clinic_id
          || pause.visit_date !== currentVisitDate
          || pause.shift !== currentOnlineBookingShift
        ) return;
        setOnlineBookingPauseByScope((previous) => ({
          ...previous,
          [scopeKey]: payload.eventType !== 'DELETE',
        }));
        setOnlineBookingPauseLoadErrors((previous) => {
          const next = { ...previous };
          delete next[scopeKey];
          return next;
        });
      })
      .subscribe();

    return () => {
      isActive = false;
      supabase.removeChannel(channel);
    };
  }, [currentDoctor, currentSlot, currentVisitDate, currentOnlineBookingShift, currentOnlineBookingPauseKey]);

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

  // 3. Realtime Queue Synchronization
  useEffect(() => {
    if (!currentDoctor || !currentSlot) return;

    let isActive = true;
    let fallbackRefreshInterval: number | undefined;
    let isRefreshingFallback = false;
    const departmentId = currentDoctor.department_id;
    const doctorId = currentDoctor.id;
    const slotId = currentSlot.id;
    const refreshQueueFallback = async () => {
      if (!isActive || isRefreshingFallback) return;
      isRefreshingFallback = true;
      try {
        await fetchDoctorQueue(doctorId, slotId);
      } finally {
        isRefreshingFallback = false;
      }
    };
    const startFallbackRefresh = () => {
      setQueueRealtimePaused(true);
      if (fallbackRefreshInterval !== undefined) return;
      void refreshQueueFallback();
      fallbackRefreshInterval = window.setInterval(() => {
        if (document.visibilityState === 'visible') void refreshQueueFallback();
      }, 5000);
    };
    const stopFallbackRefresh = () => {
      if (fallbackRefreshInterval !== undefined) {
        window.clearInterval(fallbackRefreshInterval);
        fallbackRefreshInterval = undefined;
      }
      setQueueRealtimePaused(false);
    };
    const channel = supabase
      .channel(`reception-queue-sync-${departmentId}-${doctorId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'tickets',
          filter: `doctor_id=eq.${doctorId}`,
        },
        () => {
          if (isActive) {
            void fetchDoctorQueue(doctorId, slotId);
          }
        }
      )
      .subscribe((status) => {
        if (!isActive) return;
        if (status === 'SUBSCRIBED') stopFallbackRefresh();
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          startFallbackRefresh();
        }
      });

    return () => {
      isActive = false;
      if (fallbackRefreshInterval !== undefined) window.clearInterval(fallbackRefreshInterval);
      supabase.removeChannel(channel);
    };
  }, [currentDoctor, currentSlot]);

  // Fetch queue items matching the active department/doctor
  async function fetchDoctorQueue(docId: string, slotId: string) {
    try {
      const bookingDate = getClinicDateString();
      const { start: todayStart, end: todayEnd } = getClinicDateRange(bookingDate, bookingDate);

      const [
        { data, error },
        { data: completedWaitTokens, error: completedWaitError },
      ] = await Promise.all([
        supabase
          .from('tickets')
          .select('*, departments(name, code), doctor_slots(slot_name, start_time, end_time)')
          .eq('doctor_id', docId)
          .eq('slot_id', slotId)
          .eq('booking_date', bookingDate)
          .order('token_number', { ascending: true }),
        supabase
          .from('tickets')
          .select('status, token_number, priority, called_at, completed_at, created_at')
          .eq('doctor_id', docId)
          .eq('slot_id', slotId)
          .eq('booking_date', bookingDate)
          .eq('status', 'completed')
          .not('called_at', 'is', null)
          .not('completed_at', 'is', null)
          .order('completed_at', { ascending: false, nullsFirst: false }),
      ]);

      if (error) throw error;
      if (completedWaitError) throw completedWaitError;

      const tickets: QueueTicket[] = (data as QueueTicket[]) || [];
      setWaitTimeQueueTickets(tickets);
      setCompletedWaitTimeTokens(completedWaitTokens || []);

      const { data: previousActive, error: previousActiveError } = await supabase
        .from('tickets')
        .select('*, departments(name, code), doctor_slots(slot_name, start_time, end_time)')
        .eq('doctor_id', docId)
        .eq('slot_id', slotId)
        .eq('status', 'in-consultation')
        .lt('booking_date', bookingDate)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (previousActiveError) throw previousActiveError;

      const todayCompletedTickets: Pick<QueueTicket, 'paid_amount'>[] = [];
      const summaryBatchSize = 500;
      let summaryOffset = 0;
      let hasMoreSummaryTickets = true;
      while (hasMoreSummaryTickets) {
        const { data: completedBatch, error: completedSummaryError } = await supabase
          .from('tickets')
          .select('paid_amount')
          .eq('doctor_id', docId)
          .eq('status', 'completed')
          .gte('created_at', todayStart)
          .lt('created_at', todayEnd)
          .order('created_at', { ascending: true })
          .range(summaryOffset, summaryOffset + summaryBatchSize - 1);

        if (completedSummaryError) throw completedSummaryError;

        const batch = (completedBatch || []) as Pick<QueueTicket, 'paid_amount'>[];
        todayCompletedTickets.push(...batch);
        hasMoreSummaryTickets = batch.length === summaryBatchSize;
        summaryOffset += summaryBatchSize;
      }

      // Find if this doctor is already consulting a patient
      const active = tickets.find((t) => t.status === 'in-consultation' && t.doctor_id === docId);
      setPreviousDayConsultation((previousActive as QueueTicket | null) || null);
      setCurrentPatient((previousActive as QueueTicket | null) || active || null);

      setTodayCompletedCount(todayCompletedTickets.length);
      setTodayCollection(todayCompletedTickets.reduce((total, ticket) => total + (ticket.paid_amount ?? 0), 0));

      // Sort the waiting queue by token number only.
      const waiting = tickets.filter((t) => t.status === 'waiting');
      const skipped = tickets.filter((t) => t.status === 'skipped' && t.doctor_id === docId);

      waiting.sort((a, b) => {
        if (a.priority === 'emergency' && b.priority !== 'emergency') return -1;
        if (a.priority !== 'emergency' && b.priority === 'emergency') return 1;
        const numberDifference = a.token_number - b.token_number;
        if (numberDifference !== 0) return numberDifference;
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      });

      setQueueTickets(waiting);
      setSkippedTickets(skipped);
    } catch (err: unknown) {
      console.error('Queue load error:', err);
      setErrorMsg(getErrorMessage(err, 'Failed to refresh the queue for the new clinic day.'));
    }
  }

  useEffect(() => {
    if (!currentDoctor || !currentSlot) return;

    let timeout: number;
    const scheduleNextDayRefresh = () => {
      const { end } = getClinicDayRange();
      timeout = window.setTimeout(() => {
        void fetchDoctorQueue(currentDoctor.id, currentSlot.id);
        scheduleNextDayRefresh();
      }, new Date(end).getTime() - Date.now() + 100);
    };

    scheduleNextDayRefresh();
    return () => window.clearTimeout(timeout);
  }, [currentDoctor, currentSlot]);

  const historyDoctorId = currentDoctor?.id;
  const historyDepartmentId = currentDoctor?.department_id;
  const isHistoryRangeInvalid = historyStartDate > historyEndDate;

  const applyHistoryPreset = (preset: 'today' | 'this-month' | 'previous-month' | 'this-year') => {
    const now = new Date();
    const today = getClinicDateString(now);
    const [year, month] = today.split('-').map(Number);
    let startDate = today;
    let endDate = today;

    if (preset === 'this-month') {
      startDate = getClinicDateString(new Date(Date.UTC(year, month - 1, 1)));
    } else if (preset === 'previous-month') {
      startDate = getClinicDateString(new Date(Date.UTC(year, month - 2, 1)));
      endDate = getClinicDateString(new Date(Date.UTC(year, month - 1, 0)));
    } else if (preset === 'this-year') {
      startDate = getClinicDateString(new Date(Date.UTC(year, 0, 1)));
    }

    setHistoryStartDate(startDate);
    setHistoryEndDate(endDate);
    setHistoryPage(0);
  };

  useEffect(() => {
    if (!historyDoctorId || !historyDepartmentId || isHistoryRangeInvalid) return;

    let isActive = true;
    const { start, end } = getClinicDateRange(historyStartDate, historyEndDate);

    const loadHistory = async () => {
      setHistoryLoading(true);
      setHistoryError('');

      try {
        const allHistory: QueueTicket[] = [];
        const batchSize = 500;
        let from = 0;
        let hasMore = true;

        while (hasMore) {
          const { data, error } = await supabase
            .from('tickets')
            .select('*, departments(name, code), doctors(name, room_number), doctor_slots(slot_name, start_time, end_time)')
            .eq('department_id', historyDepartmentId)
            .eq('doctor_id', historyDoctorId)
            .gte('created_at', start)
            .lt('created_at', end)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, from + batchSize - 1);

          if (error) throw error;

          const batch = (data as QueueTicket[] | null) || [];
          allHistory.push(...batch);
          hasMore = batch.length === batchSize;
          from += batchSize;
        }

        if (isActive) setHistoryTickets(allHistory);
      } catch (error: unknown) {
        if (isActive) {
          setHistoryError(error instanceof Error ? error.message : 'Unable to load consultation history.');
        }
      } finally {
        if (isActive) setHistoryLoading(false);
      }
    };

    void loadHistory();

    const channel = supabase
      .channel(`consultation-history-${historyDoctorId}-${historyStartDate}-${historyEndDate}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'tickets',
          filter: `department_id=eq.${historyDepartmentId}`,
        },
        () => {
          void loadHistory();
        }
      )
      .subscribe();

    return () => {
      isActive = false;
      supabase.removeChannel(channel);
    };
  }, [historyDepartmentId, historyDoctorId, historyEndDate, historyStartDate, isHistoryRangeInvalid]);

  // ACTION 1: Single-Tap Call Next
  const handleCallNext = async () => {
    if (!currentDoctor || !currentSlot) {
      setErrorMsg('Select a doctor shift before calling the next token.');
      return;
    }
    if (currentPatient) {
      setErrorMsg('Please complete or hold the current patient consultation first.');
      return;
    }

    const callChime = prepareCallChime();
    setActionLoading(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const { data, error: callError } = await supabase.rpc('call_next_ticket', {
        p_doctor_id: currentDoctor.id,
        p_slot_id: currentSlot.id,
        p_booking_date: getClinicDateString(),
      });
      if (callError) throw callError;
      const nextTicket = Array.isArray(data) ? data[0] : data;

      if (!nextTicket) {
        setErrorMsg('No waiting patients in queue.');
        return;
      }
      setCurrentPatient(nextTicket as QueueTicket);

      if (callChime && await callChime.ready) {
        playReceptionCallChime(callChime.audioContext);
      }

      setSuccessMsg(`Called Token ${nextTicket.token_code} (${nextTicket.patient_name})`);
      void (async () => {
        try {
          const { data: { session }, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          if (!session?.access_token) throw new Error('Your staff session has expired.');

          const pushResponse = await fetch('/api/push/called', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${session.access_token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ticketId: nextTicket.id }),
          });
          await readPushNotificationResponse(pushResponse);
        } catch (pushError: unknown) {
          console.error('Patient call push notification failed:', pushError);
        }
      })();
      if (currentSlot) fetchDoctorQueue(currentDoctor.id, currentSlot.id);
    } catch (err: unknown) {
      setErrorMsg(getErrorMessage(err, 'Failed to call next patient'));
    } finally {
      setActionLoading(false);
    }
  };

  const openCompletionModal = () => {
    if (!currentPatient) return;

    const priorPaymentMode = currentPatient.payment_mode
      || (currentPatient.notes?.toUpperCase().includes('[UPI]') ? 'UPI' : 'CASH');
    setCompletionPaidAmount(String(currentPatient.paid_amount ?? currentDoctor?.consultation_fee ?? 500));
    setCompletionPaymentMode(priorPaymentMode);
    setCompletionError('');
    setErrorMsg('');
    setShowCompleteModal(true);
  };

  // ACTION 2: Complete Consultation
  const handleCompleteCurrent = async () => {
    if (!currentPatient || !currentDoctor) return;

    const paidAmount = Number(completionPaidAmount);
    if (!Number.isFinite(paidAmount) || paidAmount < 0) {
      setCompletionError('Enter a valid amount paid, or enter 0 if no payment was collected.');
      return;
    }
    if (completionPaymentMode === 'NONE' && paidAmount > 0) {
      setCompletionError('Choose a payment method for the amount collected.');
      return;
    }

    setActionLoading(true);
    setCompletionError('');
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const { error } = await supabase
        .from('tickets')
        .update({
          status: 'completed',
          completed_at: new Date().toISOString(),
          paid_amount: paidAmount,
          payment_mode: paidAmount === 0 ? 'NONE' : completionPaymentMode,
        })
        .eq('id', currentPatient.id);

      if (error) throw error;

      void (async () => {
        try {
          const { data: { session }, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          if (!session?.access_token) throw new Error('Your staff session has expired.');
          const response = await fetch('/api/push/completed', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${session.access_token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ticketId: currentPatient.id }),
          });
          await readPushNotificationResponse(response);
        } catch (pushError: unknown) {
          console.error('Patient completion push notification failed:', pushError);
        }
      })();

      const recordedAmount = `₹${paidAmount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
      setSuccessMsg(`Consultation complete · ${currentPatient.token_code} · ${recordedAmount} recorded`);
      setShowCompleteModal(false);
      setCurrentPatient(null);
      setPreviousDayConsultation(null);
      if (currentSlot) fetchDoctorQueue(currentDoctor.id, currentSlot.id);
    } catch (err: unknown) {
      setCompletionError(getErrorMessage(err, 'Failed to complete consultation'));
    } finally {
      setActionLoading(false);
    }
  };

  const openHistoryEdit = (ticket: QueueTicket) => {
    setHistoryEditTicket(ticket);
    setHistoryEditPatientName(ticket.patient_name);
    setHistoryEditPatientAge(ticket.patient_age?.toString() ?? '');
    setHistoryEditPaidAmount(ticket.paid_amount?.toString() ?? '');
    setHistoryEditError('');
  };

  const handleUpdateHistoryTicket = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!historyEditTicket || !currentDoctor) return;
    const canEditHistoryAmount = historyEditTicket.status === 'completed';

    const patientName = historyEditPatientName.trim();
    if (!patientName) {
      setHistoryEditError('Patient name is required.');
      return;
    }

    const ageInput = historyEditPatientAge.trim();
    const patientAge = ageInput ? Number(ageInput) : null;
    if (patientAge !== null && (!Number.isInteger(patientAge) || patientAge < 0 || patientAge > 120)) {
      setHistoryEditError('Enter a valid patient age between 0 and 120, or leave it blank.');
      return;
    }

    let paidAmount: number | null = null;
    let paymentMode: QueueTicket['payment_mode'] = null;
    if (canEditHistoryAmount) {
      const amountInput = historyEditPaidAmount.trim();
      if (amountInput && !/^\d+(?:\.\d{1,2})?$/.test(amountInput)) {
        setHistoryEditError('Enter a valid amount paid with up to two decimal places.');
        return;
      }
      paidAmount = amountInput ? Number(amountInput) : null;
      if (paidAmount !== null && (!Number.isFinite(paidAmount) || paidAmount < 0 || paidAmount > 99999999.99)) {
        setHistoryEditError('Enter a valid amount paid between ₹0 and ₹99,999,999.99.');
        return;
      }

      paymentMode = paidAmount === null
        ? null
        : paidAmount === 0
          ? 'NONE'
          : historyEditTicket.payment_mode && historyEditTicket.payment_mode !== 'NONE'
            ? historyEditTicket.payment_mode
            : historyEditTicket.notes?.toUpperCase().includes('[UPI]')
              ? 'UPI'
              : 'CASH';
    }

    setHistoryEditSaving(true);
    setHistoryEditError('');
    try {
      const { error } = await supabase
        .from('tickets')
        .update({
          patient_name: patientName,
          patient_age: patientAge,
          ...(canEditHistoryAmount ? { paid_amount: paidAmount, payment_mode: paymentMode } : {}),
        })
        .eq('id', historyEditTicket.id)
        .eq('doctor_id', currentDoctor.id)
        .eq('department_id', currentDoctor.department_id)
        .select('id')
        .single();

      if (error) throw error;

      setHistoryTickets((tickets) => tickets.map((ticket) => (
        ticket.id === historyEditTicket.id
          ? {
              ...ticket,
              patient_name: patientName,
              patient_age: patientAge ?? undefined,
              ...(canEditHistoryAmount ? { paid_amount: paidAmount, payment_mode: paymentMode } : {}),
            }
          : ticket
      )));
      setHistoryEditTicket(null);
      setSuccessMsg(`History updated for token ${historyEditTicket.token_code}.`);
    } catch (error: unknown) {
      setHistoryEditError(getErrorMessage(error, 'Failed to update patient history.'));
    } finally {
      setHistoryEditSaving(false);
    }
  };

  // ACTION 3: Skip / Put on Hold
  const handleSkipOrHold = async () => {
    if (!currentPatient || !currentDoctor) return;

    setActionLoading(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const { error } = await supabase
        .from('tickets')
        .update({
          status: 'skipped',
        })
        .eq('id', currentPatient.id);

      if (error) throw error;

      void (async () => {
        try {
          const { data: { session }, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          if (!session?.access_token) throw new Error('Your staff session has expired.');
          const response = await fetch('/api/push/skipped', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${session.access_token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ticketId: currentPatient.id }),
          });
          await readPushNotificationResponse(response);
        } catch (pushError: unknown) {
          console.error('Skipped-token push notification failed:', pushError);
        }
      })();

      setSuccessMsg(`Put Token ${currentPatient.token_code} on hold / skipped`);
      setCurrentPatient(null);
      setPreviousDayConsultation(null);
      if (currentSlot) fetchDoctorQueue(currentDoctor.id, currentSlot.id);
    } catch (err: unknown) {
      setErrorMsg(getErrorMessage(err, 'Failed to hold ticket'));
    } finally {
      setActionLoading(false);
    }
  };

  // ACTION 4: Show reactivation confirmation
  const handleReactivate = (ticket: QueueTicket) => {
    setTicketToReactivate(ticket);
  };

  // ACTION 5: Reactivate a skipped patient
  const confirmReactivate = async () => {
    if (!ticketToReactivate || !currentDoctor) return;

    const ticket = ticketToReactivate;
    setTicketToReactivate(null);

    setActionLoading(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const { error } = await supabase
        .from('tickets')
        .update({
          status: 'waiting',
          doctor_id: currentDoctor.id,
          next_alert_sent_at: null,
        })
        .eq('id', ticket.id);

      if (error) throw error;

      void (async () => {
        try {
          const { data: { session }, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) throw sessionError;
          if (!session?.access_token) throw new Error('Your staff session has expired.');
          const response = await fetch('/api/push/queue-updated', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${session.access_token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ticketId: ticket.id }),
          });
          await readPushNotificationResponse(response);
        } catch (pushError: unknown) {
          console.error('Queue progress push notifications failed after reactivation:', pushError);
        }
      })();

      setSuccessMsg(`Token ${ticket.token_code} has been reactivated and added to the waiting queue.`);
      if (currentSlot) await fetchDoctorQueue(currentDoctor.id, currentSlot.id);
    } catch (err: unknown) {
      setErrorMsg(getErrorMessage(err, 'Failed to reactivate patient'));
    } finally {
      setActionLoading(false);
    }
  };

  // ACTION 4: Add Walk-in (Counter Offline Registration)
  const handleAddWalkin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patientName.trim() || !currentDoctor) return;
    if (!currentSlot) {
      setWalkinErrorMsg('Select an OPD shift before creating a walk-in token.');
      return;
    }
    if (isDoctorSlotPastEnd(currentSlot, getClinicDateString(), new Date())) {
      setWalkinErrorMsg('This OPD shift has ended. Select an available shift to create a token.');
      return;
    }
    const normalizedPhoneNumber = sanitizeMobileNumberInput(phoneNumber);
    if (!isValidIndianMobileNumber(normalizedPhoneNumber)) {
      setWalkinErrorMsg(MOBILE_NUMBER_ERROR_MESSAGE);
      return;
    }
    const ageInput = patientAge.trim();
    const age = ageInput ? Number(ageInput) : null;
    if (age !== null && (!Number.isInteger(age) || age < 0 || age > 120)) {
      setWalkinErrorMsg('Please enter a valid patient age between 0 and 120.');
      return;
    }

    setActionLoading(true);
    setWalkinErrorMsg('');
    setSuccessMsg('');

    try {
      // Save note cleanly or store null if receptionist left it blank
      const trimmedNote = notes.trim();
      const finalNotes = trimmedNote ? `[${paymentMode}] ${trimmedNote}` : null;

      const { data: newTicket, error: insertError } = await supabase
        .from('tickets')
        .insert([
          {
            patient_name: patientName.trim(),
            phone_number: normalizedPhoneNumber,
            booking_source: 'reception_walkin',
            patient_age: age,
            patient_gender: patientGender || null,
            department_id: currentDoctor.department_id,
            doctor_id: currentDoctor.id,
            slot_id: currentSlot.id,
            booking_date: getClinicDateString(),
            status: 'waiting',
            priority: 'normal',
            notes: finalNotes,
          },
        ])
        .select('*, departments(name, code), doctor_slots(slot_name, start_time, end_time)')
        .single();

      if (insertError) throw insertError;

      setSuccessMsg(`Token ${newTicket.token_code} issued to ${patientName}`);
      setSelectedTicketForPrint(newTicket as QueueTicket);
      setShowWalkinModal(false);

      // Reset form
      setPatientName('');
      setPhoneNumber('');
      setPatientAge('');
      setPatientGender('');
      setReturningPatientMatch(null);
      setReturningPatientLookupError('');
      setNotes('');
      setPaymentMode('CASH');

      if (currentSlot) fetchDoctorQueue(currentDoctor.id, currentSlot.id);
    } catch (err: unknown) {
      setWalkinErrorMsg(getErrorMessage(err, 'Failed to create walk-in token'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleQuickWalkin = async () => {
    if (!currentDoctor || actionLoading) return;
    if (!currentSlot) {
      setErrorMsg('Select an OPD shift before creating a quick token.');
      return;
    }
    if (isDoctorSlotPastEnd(currentSlot, getClinicDateString(), new Date())) {
      setErrorMsg('This OPD shift has ended. Select an available shift to create a token.');
      return;
    }

    setActionLoading(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const { data: newTicket, error: insertError } = await supabase
        .from('tickets')
        .insert([{
          patient_name: 'Walk-in Patient',
          phone_number: null,
          booking_source: 'reception_walkin',
          patient_age: null,
          patient_gender: null,
          department_id: currentDoctor.department_id,
          doctor_id: currentDoctor.id,
          slot_id: currentSlot.id,
          booking_date: getClinicDateString(),
          status: 'waiting',
          priority: 'normal',
          notes: '[COUNTER] Walk-in patient',
        }])
        .select('*, departments(name, code), doctor_slots(slot_name, start_time, end_time)')
        .single();

      if (insertError) throw insertError;

      setSuccessMsg(`Quick token ${newTicket.token_code} generated.`);
      setSelectedTicketForPrint(newTicket as QueueTicket);
      if (currentSlot) void fetchDoctorQueue(currentDoctor.id, currentSlot.id);
    } catch (err: unknown) {
      setErrorMsg(getErrorMessage(err, 'Failed to generate quick walk-in token'));
    } finally {
      setActionLoading(false);
    }
  };

    // Trigger Pause Button: If live, open modal. If paused, instantly resume.
  const handleTogglePauseClick = async () => {
    if (!currentDoctor) return;
    setShowDoctorProfile(false);
    if (isOpdPaused) {
      // INSTANT RESUME: Clear message and set to LIVE
      await executePauseResume('LIVE', null);
    } else {
      // OPEN MODAL TO PAUSE WITH MESSAGE
      setBroadcastInput(currentDoctor.broadcast_message || 'Doctor is temporarily delayed.');
      setShowPauseModal(true);
    }
  };

  // Execute Database Save for Pause/Resume
  const executePauseResume = async (status: 'LIVE' | 'PAUSED', message: string | null) => {
    if (!currentDoctor) return;
    setActionLoading(true);
    try {
      const { error } = await supabase
        .from('doctors')
        .update({
          opd_status: status,
          broadcast_message: message,
        })
        .eq('id', currentDoctor.id);

      if (error) throw error;

      setDoctors(prev => prev.map(doctor =>
        doctor.id === currentDoctor.id
          ? { ...doctor, opd_status: status, broadcast_message: message }
          : doctor
      ));
      setShowPauseModal(false);

      if (status === 'PAUSED') {
        setErrorMsg('OPD paused! Custom broadcast notice active on patient screens.');
      } else {
        setSuccessMsg('OPD resumed. Queue operations active.');
      }
    } catch (err: unknown) {
      setErrorMsg(getErrorMessage(err, 'Failed to update OPD status'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleToggleOnlineBookings = () => {
    if (
      !currentDoctor
      || !currentSlot
      || !currentOnlineBookingShift
      || !currentOnlineBookingPauseKey
      || onlineBookingsPaused === null
    ) return;

    setShowDoctorProfile(false);
    setOnlineBookingPauseIntent(onlineBookingsPaused ? 'resume' : 'pause');
  };

  const confirmOnlineBookingPauseToggle = async () => {
    if (
      !currentDoctor
      || !currentOnlineBookingShift
      || !currentOnlineBookingPauseKey
      || !onlineBookingPauseIntent
    ) return;

    const scopeKey = currentOnlineBookingPauseKey;
    const shouldPause = onlineBookingPauseIntent === 'pause';
    const actionLabel = shouldPause ? 'Pause' : 'Resume';
    setOnlineBookingPauseUpdating(true);
    try {
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!session?.access_token) throw new Error('Your staff session has expired. Sign in again.');

      const response = await fetch('/api/reception/online-booking-pause', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.access_token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          doctor_id: currentDoctor.id,
          visit_date: currentVisitDate,
          shift: currentOnlineBookingShift,
          paused: shouldPause,
        }),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        const message = typeof result === 'object' && result !== null && 'error' in result
          && typeof result.error === 'string'
          ? result.error
          : `Unable to ${actionLabel.toLowerCase()} online bookings.`;
        throw new Error(message);
      }

      setOnlineBookingPauseByScope((previous) => ({
        ...previous,
        [scopeKey]: shouldPause,
      }));
      setOnlineBookingPauseLoadErrors((previous) => {
        const next = { ...previous };
        delete next[scopeKey];
        return next;
      });
      setSuccessMsg(shouldPause
        ? `Online bookings paused for the ${currentOnlineBookingShift} shift.`
        : `Online bookings resumed for the ${currentOnlineBookingShift} shift.`);
      setOnlineBookingPauseIntent(null);
    } catch (error: unknown) {
      const message = getErrorMessage(error, 'Unable to update online booking status.');
      setOnlineBookingPauseLoadErrors((previous) => ({
        ...previous,
        [scopeKey]: message,
      }));
      setErrorMsg(message);
    } finally {
      setOnlineBookingPauseUpdating(false);
    }
  };

  useEffect(() => {
    if (!onlineBookingPauseIntent || onlineBookingPauseUpdating) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOnlineBookingPauseIntent(null);
    };

    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [onlineBookingPauseIntent, onlineBookingPauseUpdating]);

  const openDoctorEdit = async () => {
    if (!currentDoctor) return;
    setDoctorEditName(currentDoctor.name || '');
    setDoctorEditDegree(currentDoctor.degree || '');
    setDoctorEditDesignation(currentDoctor.designation || '');
    setDoctorEditRoom(currentDoctor.room_number || '');
    setDoctorEditFee(String(currentDoctor.consultation_fee ?? 500));
    setClinicName(currentClinic?.name || '');
    setClinicCity(currentClinic?.city || '');
    setClinicAddress(currentClinic?.address || '');
    setDoctorEditError('');
    setNewOpdSessions(getOpdSessions(currentDoctor.opd_sessions, currentDoctor.opd_shift, currentDoctor.opd_timing));
    setNewWeeklyOffDays(currentDoctor.weekly_off_days || []);
    setNewHolidayDates(currentDoctor.opd_holiday_dates || []);
    setNewHolidayDate('');
    setShowDoctorProfile(false);
    setShowClinicSettingsModal(false);

    const { data: { session }, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) {
      setDoctorAccountPhone('');
      setDoctorEditError(getErrorMessage(sessionError, 'Could not load the clinic account mobile number.'));
    } else if (!session) {
      setDoctorAccountPhone('');
      setShowDoctorEdit(false);
      router.replace('/login');
      return;
    } else {
      const metadataPhone = session.user.user_metadata?.phone;
      const accountPhone = typeof metadataPhone === 'string'
        ? metadataPhone
        : session.user.phone || '';
      setDoctorAccountPhone(accountPhone.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, ''));
    }
    setShowDoctorEdit(true);
  };

  const handleUpdateDoctorProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentDoctor) return;

    const name = doctorEditName.trim();
    const degree = doctorEditDegree.trim();
    const designation = doctorEditDesignation.trim();
    const roomNumber = doctorEditRoom.trim();
    const fee = Number(doctorEditFee);
    const clinicNameValue = clinicName.trim();
    if (!name) {
      setDoctorEditError('Doctor name is required.');
      return;
    }
    if (!roomNumber) {
      setDoctorEditError('Room number is required.');
      return;
    }
    if (currentClinic && !clinicNameValue) {
      setDoctorEditError('Clinic name is required.');
      return;
    }
    let city: string | null = null;
    if (currentClinic) {
      try {
        city = await getCanonicalIndianCity(clinicCity);
      } catch (error: unknown) {
        console.error('Loading Indian city data for clinic profile update failed:', error);
        setDoctorEditError('Unable to load Indian city suggestions. Please try again.');
        return;
      }
    }
    const address = clinicAddress.trim();
    if (currentClinic && !city) {
      setDoctorEditError('Select a clinic city from the Indian city suggestions.');
      return;
    }
    if (currentClinic && !address) {
      setDoctorEditError('Clinic street address is required.');
      return;
    }
    if (!Number.isFinite(fee) || fee < 0) {
      setDoctorEditError('Enter a valid consultation fee.');
      return;
    }
    if (newOpdSessions.length === 0) {
      setDoctorEditError('Add at least one consultation session.');
      return;
    }
    const invalidSession = newOpdSessions.find((session) =>
      !session.start_time ||
      !session.end_time ||
      session.start_time === session.end_time ||
      (session.start_time > session.end_time && session.shift !== 'Night')
    );
    if (invalidSession) {
      setDoctorEditError(`${invalidSession.shift} OPD end time must be later than its start time. Check that the selected AM/PM values are correct.`);
      return;
    }

    setActionLoading(true);
    setDoctorEditError('');
    const firstSession = newOpdSessions[0];
    const legacyTiming = formatLegacyOpdTiming(newOpdSessions);
    try {
      const { error } = await supabase
        .from('doctors')
        .update({
          name,
          degree: degree || null,
          designation: designation || null,
          room_number: roomNumber,
          consultation_fee: fee,
          opd_timing: legacyTiming,
          opd_shift: firstSession.shift,
          opd_sessions: newOpdSessions,
          weekly_off_days: newWeeklyOffDays,
          opd_holiday_dates: newHolidayDates,
        })
        .eq('id', currentDoctor.id);
      if (error) throw error;

      const { data: updatedSlots, error: slotsError } = await supabase
        .from('doctor_slots')
        .select('id, doctor_id, slot_name, start_time, end_time, is_active')
        .eq('doctor_id', currentDoctor.id)
        .eq('is_active', true);
      if (slotsError) throw slotsError;

      setDoctors((previousDoctors) => previousDoctors.map((doctor) =>
        doctor.id === currentDoctor.id
          ? {
              ...doctor,
              name,
              degree: degree || null,
              designation: designation || null,
              room_number: roomNumber,
              consultation_fee: fee,
              opd_timing: legacyTiming,
              opd_shift: firstSession.shift,
              opd_sessions: newOpdSessions,
              slots: updatedSlots || [],
              weekly_off_days: newWeeklyOffDays,
              opd_holiday_dates: newHolidayDates,
            }
          : doctor
      ));

      if (currentClinic && city) {
        try {
          const { error: clinicError } = await supabase
            .from('clinics')
            .update({ name: clinicNameValue, city, address })
            .eq('id', currentClinic.id);
          if (clinicError) throw clinicError;
        } catch (clinicError: unknown) {
          setDoctorEditError(
            `Doctor profile was saved, but clinic details could not be updated: ${getErrorMessage(clinicError, 'Unknown error')}`
          );
          return;
        }

        setClinics((previousClinics) => previousClinics.map((clinic) =>
          clinic.id === currentClinic.id
            ? { ...clinic, name: clinicNameValue, city, address }
            : clinic
        ));

        const { error: doctorClinicNameError } = await supabase
          .from('doctors')
          .update({ clinic_name: clinicNameValue })
          .eq('clinic_id', currentClinic.id);
        if (doctorClinicNameError) {
          setDoctorEditError(
            `Clinic details were saved, but doctor clinic names could not be synchronized: ${getErrorMessage(doctorClinicNameError, 'Unknown error')}`
          );
          return;
        }

        setDoctors((previousDoctors) => previousDoctors.map((doctor) =>
          doctor.clinic_id === currentClinic.id || doctor.id === currentDoctor.id
            ? { ...doctor, clinic_name: clinicNameValue }
            : doctor
        ));
      }

      setShowDoctorEdit(false);
      setSuccessMsg('Doctor profile, clinic details, and OPD schedule updated successfully.');
    } catch (error: unknown) {
      setDoctorEditError(getErrorMessage(error, 'Failed to update doctor profile.'));
    } finally {
      setActionLoading(false);
    }
  };

  // ACTION 7: Show sign-out confirmation
  const handleLogout = async () => {
    setShowDoctorProfile(false);
    setShowLogoutModal(true);
  };

  // ACTION 8: Sign out and redirect to login
  const confirmLogout = async () => {
    setShowLogoutModal(false);
    try {
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) console.error('Unable to read the reception session during sign out:', sessionError);
      if (session?.access_token) {
        const logoutResponse = await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: 'no-store',
        }).catch((error: unknown) => {
          console.error('Server-side reception sign out failed:', error);
          return null;
        });
        if (logoutResponse && !logoutResponse.ok) {
          const result: unknown = await logoutResponse.json();
          console.error(
            typeof result === 'object'
            && result !== null
            && 'error' in result
            && typeof result.error === 'string'
              ? result.error
              : 'Server-side sign out failed.'
          );
        }
      } else {
        await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' }).catch((error: unknown) => {
          console.error('Server-side reception sign out failed:', error);
        });
      }
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) throw error;
      router.replace('/login');
    } catch (err) {
      console.error('Logout error:', err);
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (error) console.error('Failed to clear the local reception session:', error);
      router.replace('/login');
    }
  };

  const consultationFee = currentDoctor?.consultation_fee ?? 500;

  const filteredHistoryTickets = useMemo(() => {
    const query = historySearch.trim().toLowerCase();

    return historyTickets.filter((ticket) => {
      if (historyStatus !== 'all' && ticket.status !== historyStatus) return false;
      if (historyPaymentMode === 'unrecorded' && (ticket.paid_amount != null || ticket.payment_mode != null)) return false;
      if (historyPaymentMode !== 'all' && historyPaymentMode !== 'unrecorded' && ticket.payment_mode !== historyPaymentMode) return false;
      if (!query) return true;

      return [
        ticket.token_code,
        ticket.patient_name,
        ticket.phone_number,
        ticket.patient_age?.toString(),
        ticket.patient_gender,
        ticket.status,
        ticket.notes,
      ].some((value) => value?.toLowerCase().includes(query));
    });
  }, [historyPaymentMode, historySearch, historyStatus, historyTickets]);

  const historyShiftCounts = useMemo(() => {
    const counts = { all: historyTickets.length, morning: 0, evening: 0 };
    for (const ticket of historyTickets) {
      const shift = getHistoryTicketShift(ticket);
      if (shift) counts[shift] += 1;
    }
    return counts;
  }, [historyTickets]);
  const shiftFilteredHistoryTickets = useMemo(
    () => filteredHistoryTickets.filter((ticket) =>
      historyShiftFilter === 'all' || getHistoryTicketShift(ticket) === historyShiftFilter
    ),
    [filteredHistoryTickets, historyShiftFilter]
  );
  const historyPageCount = Math.max(1, Math.ceil(shiftFilteredHistoryTickets.length / HISTORY_PAGE_SIZE));
  const visibleHistoryTickets = shiftFilteredHistoryTickets.slice(
    historyPage * HISTORY_PAGE_SIZE,
    (historyPage + 1) * HISTORY_PAGE_SIZE
  );
  const completedHistoryTickets = historyTickets.filter((ticket) => ticket.status === 'completed');
  const completedHistoryPaidTotal = completedHistoryTickets.reduce((total, ticket) => total + (ticket.paid_amount ?? 0), 0);

  const getHistoryExportData = () => {
    const columns = [
      'Token',
      'Patient Name',
      'Phone',
      'Age',
      'Gender',
      'Status',
      'Doctor',
      'Room',
      'Notes',
      'Amount Paid',
      'Payment Mode',
      'Booking time',
      'Completed time',
    ];
    const rows = filteredHistoryTickets.map((ticket) => [
      ticket.token_code,
      ticket.patient_name,
      ticket.phone_number || '',
      ticket.patient_age ?? '',
      ticket.patient_gender || '',
      ticket.status,
      ticket.doctors?.name || currentDoctor?.name || '',
      ticket.doctors?.room_number || currentDoctor?.room_number || '',
      ticket.notes || '',
      ticket.paid_amount ?? '',
      ticket.payment_mode || 'Not recorded',
      new Date(ticket.created_at).toLocaleString(),
      ticket.completed_at ? new Date(ticket.completed_at).toLocaleString() : '',
    ]);
    return { columns, rows };
  };

  const handleDownloadHistory = () => {
    const { columns, rows } = getHistoryExportData();
    const escapeCsv = (value: string | number) => `"${String(value).replaceAll('"', '""')}"`;
    const csv = [columns, ...rows].map((row) => row.map(escapeCsv).join(',')).join('\r\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `token-history-${historyStartDate}-to-${historyEndDate}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const handleDownloadHistoryPdf = async () => {
    setHistoryPdfLoading(true);
    setHistoryExportError('');

    try {
      const [{ jsPDF }, { default: autoTable }] = await Promise.all([
        import('jspdf'),
        import('jspdf-autotable'),
      ]);
      const { columns, rows } = getHistoryExportData();
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const leftMargin = 10;
      const dateRange = `${new Date(`${historyStartDate}T00:00:00`).toLocaleDateString()} - ${new Date(`${historyEndDate}T00:00:00`).toLocaleDateString()}`;

      pdf.setFontSize(16);
      pdf.text('Token History', leftMargin, 14);
      pdf.setFontSize(9);
      pdf.text(`Doctor: ${currentDoctor?.name || 'This doctor'}`, leftMargin, 21);
      pdf.text(`Date range: ${dateRange}`, leftMargin, 26);
      autoTable(pdf, {
        head: [columns],
        body: rows.map((row) => row.map(String)),
        startY: 31,
        margin: { left: leftMargin, right: leftMargin },
        styles: { fontSize: 6, cellPadding: 1.5, overflow: 'linebreak' },
        headStyles: { fillColor: [30, 64, 175] },
        theme: 'striped',
      });
      pdf.save(`token-history-${historyStartDate}-to-${historyEndDate}.pdf`);
    } catch (error: unknown) {
      console.error('Token history PDF export failed:', error);
      setHistoryExportError('Unable to generate the PDF. Please try again.');
    } finally {
      setHistoryPdfLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col justify-between">
      {/* Top Header */}
      <header className="bg-blue-50 border-b border-slate-200 sticky top-0 z-30 shadow-xs">
        <div className="max-w-7xl mx-auto px-4 py-3 sm:px-6 lg:px-8 min-h-20 flex flex-col gap-3 lg:h-20 lg:flex-row lg:items-center lg:justify-between lg:py-0">
          <div className="flex min-w-0 items-center space-x-3">
            
            <div className="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center text-white shadow-md">
              {isSoloClinicMode ? <Building2 className="w-5 h-5" /> : <Users className="w-5 h-5" />}
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-lg font-black text-slate-900 tracking-tight">
                {currentDoctor?.clinic_name 
                  ? currentDoctor.clinic_name 
                  : isSoloClinicMode 
                  ? `${currentDoctor?.name || 'Clinic'} Reception`
                  : 'Reception Triage & Queue Desk'}
              </h1>
              <p className="text-xs text-slate-500 font-medium">
                {isSoloClinicMode ? 'Private Clinic Counter Desk' : 'Synchronized Walk-ins & Line Controller'}
              </p>
            </div>
          </div>

          <div className="no-scrollbar ml-auto flex w-full min-w-0 flex-nowrap items-center justify-end gap-1.5 overflow-x-auto overscroll-x-contain touch-pan-x pb-1 sm:gap-2 lg:w-auto lg:flex-wrap lg:gap-3 lg:overflow-visible lg:pb-0">
            {/* Show Dropdown only if in Multi-Doctor Hospital mode */}
            {!isSoloClinicMode && (
              <div className="flex shrink-0 items-center space-x-2 rounded-xl border border-slate-300 bg-slate-50 p-1.5">
                <Stethoscope className="w-4 h-4 text-slate-500 ml-1.5" />
                <select
                  value={selectedDoctorId}
                  onChange={(e) => {
                    const newId = e.target.value;
                    const doctor = doctors.find((item) => item.id === newId);
                    setSelectedDoctorId(newId);
                    setSelectedSlotId(doctor ? getPreferredDoctorSlot(doctor.slots)?.id || '' : '');
                    if (!doctor?.slots.length) {
                      setQueueTickets([]);
                      setWaitTimeQueueTickets([]);
                      setCompletedWaitTimeTokens([]);
                      setSkippedTickets([]);
                      setCurrentPatient(null);
                      setPreviousDayConsultation(null);
                    }
                    router.push(`${pathname}?doctor_id=${newId}`);
                  }}
                  className="shrink-0 whitespace-nowrap bg-transparent text-xs font-bold text-slate-900 rounded-lg pr-2 py-1 focus:outline-hidden"
                >
                  {doctors.map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.name} ({doc.room_number})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Quick Add Walk-in Button */}
            <button
              onClick={() => {
                setWalkinErrorMsg('');
                setReturningPatientMatch(null);
                setReturningPatientLookupError('');
                setReturningPatientLookupLoading(false);
                setShowWalkinModal(true);
              }}
              disabled={!currentDoctor || !currentSlot || currentSlotHasEnded}
              title={currentSlotHasEnded ? 'This OPD shift has ended' : undefined}
              className="flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-blue-600 px-2.5 py-2 text-[10px] font-bold text-white shadow-sm transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:gap-1.5 sm:px-2.5 sm:py-2.5 sm:text-xs lg:gap-2 lg:px-4"
            >
              <UserRound className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
              <span className="whitespace-nowrap">+ Add Walk-In</span>
            </button>

            {/* Zero-typing walk-in token */}
            <button
              onClick={() => setShowQuickTokenModal(true)}
              disabled={actionLoading || !currentDoctor || !currentSlot || currentSlotHasEnded}
              title={currentSlotHasEnded ? 'This OPD shift has ended' : 'Generate a token without entering patient details'}
              className="flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-blue-600 px-2.5 py-2 text-[10px] font-bold text-white shadow-sm transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:gap-1.5 sm:px-2.5 sm:py-2.5 sm:text-xs lg:gap-2 lg:px-4"
            >
              <Printer className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
              <span className="whitespace-nowrap">Quick Token</span>
            </button>

            {/* Doctor Profile */}
            <div ref={doctorProfileRef} className="relative w-max shrink-0">
              <button
                ref={doctorProfileButtonRef}
                onClick={() => {
                  if (showDoctorProfile) {
                    setShowDoctorProfile(false);
                  } else {
                    updateDoctorProfilePosition();
                    setShowDoctorProfile(true);
                  }
                }}
                disabled={!currentDoctor}
                className="group flex w-max shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-blue-600 px-2.5 py-2 text-[10px] font-bold text-white shadow-sm transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 sm:gap-1.5 sm:px-2.5 sm:py-2.5 sm:text-xs lg:gap-2 lg:px-4"
                title="Open doctor profile"
                aria-expanded={showDoctorProfile}
                aria-controls="doctor-profile-menu"
              >
                <UserRound className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
                <span className="whitespace-nowrap">{currentDoctor?.name || 'Doctor'}</span>
                <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-blue-100 transition-transform group-hover:text-white sm:h-4 sm:w-4 ${showDoctorProfile ? 'rotate-180' : ''}`} />
              </button>

              {showDoctorProfile && currentDoctor && doctorProfilePosition && typeof document !== 'undefined' && createPortal(
                <div
                  id="doctor-profile-menu"
                  ref={doctorProfileMenuRef}
                  className="fixed z-50 overflow-y-auto overscroll-contain rounded-3xl border border-slate-200 bg-white text-slate-900 shadow-2xl shadow-slate-950/20"
                  style={{
                    top: doctorProfilePosition.top,
                    left: doctorProfilePosition.left,
                    width: doctorProfilePosition.width,
                    maxHeight: doctorProfilePosition.maxHeight,
                  }}
                >
                  <div className="border-b border-blue-100 bg-blue-50 px-4 py-4 text-slate-900">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-sm">
                          <UserRound className="h-5 w-5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-base font-black leading-tight">{currentDoctor.name}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setClinicLocationError('');
                          setClinicLocationMessage('');
                          setConfirmClinicLocationUpdate(false);
                          setShowDoctorProfile(false);
                          setShowClinicSettingsModal(true);
                        }}
                        aria-label="Open clinic settings"
                        title="Clinic Settings"
                        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-blue-200 text-blue-700 transition hover:border-blue-400 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                      >
                        <Settings className="h-4 w-4" />
                      </button>
                    </div>
                    <p className="mt-3 text-[10px] font-bold uppercase tracking-[0.16em] text-blue-600">Doctor profile</p>
                  </div>
                  <div className="space-y-1 p-2">
                    <button
                      type="button"
                      onClick={() => void handleTogglePauseClick()}
                      className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-xs font-bold text-slate-600 transition-colors hover:bg-amber-50 hover:text-amber-700"
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                        {isOpdPaused ? <PlayCircle className="h-4 w-4" /> : <PauseCircle className="h-4 w-4" />}
                      </span>
                      <span>{isOpdPaused ? 'Resume OPD' : 'Pause OPD'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleOnlineBookings()}
                      disabled={!currentOnlineBookingShift || onlineBookingPauseLoading || onlineBookingPauseUpdating || onlineBookingsPaused === null}
                      title={currentOnlineBookingShift
                        ? `Pause or resume online bookings for the ${currentOnlineBookingShift} shift`
                        : 'Select the Morning or Evening shift to manage online bookings'}
                      className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-xs font-bold text-slate-600 transition-colors hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                        {onlineBookingsPaused
                          ? <PlayCircle className="h-4 w-4" />
                          : <PauseCircle className="h-4 w-4" />}
                      </span>
                      <span>{onlineBookingsPaused ? 'Resume Online Bookings' : 'Pause Online Bookings'}</span>
                    </button>
                    {onlineBookingPauseLoadError && (
                      <p role="status" className="px-3 text-[11px] font-semibold text-rose-600">
                        {onlineBookingPauseLoadError}
                      </p>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setClinicQrDataUrl('');
                        setClinicQrError('');
                        setShowDoctorProfile(false);
                        setShowClinicQrModal(true);
                      }}
                      disabled={!clinicBookingUrl}
                      className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-xs font-bold text-slate-600 transition-colors hover:bg-violet-50 hover:text-violet-700 disabled:opacity-50"
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
                        <QrCode className="h-4 w-4" />
                      </span>
                      <span>Booking QR</span>
                    </button>
                    {currentSlot ? (
                      <Link
                        href={`/tv?doctor_id=${currentDoctor.id}&slot_id=${currentSlot.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setShowDoctorProfile(false)}
                        className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-xs font-bold text-slate-600 transition-colors hover:bg-cyan-50 hover:text-cyan-700"
                      >
                        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-cyan-50 text-cyan-600">
                          <Tv className="h-4 w-4" />
                        </span>
                        <span>TV Display</span>
                      </Link>
                    ) : (
                      <button
                        type="button"
                        disabled
                        title="Select a doctor shift to open the TV display"
                        className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-xs font-bold text-slate-600 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-cyan-50 text-cyan-600">
                          <Tv className="h-4 w-4" />
                        </span>
                        <span>TV Display</span>
                      </button>
                    )}
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-xs font-bold text-rose-600 transition-colors hover:bg-rose-50"
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
                        <LogOut className="h-4 w-4" />
                      </span>
                      <span>Log Out</span>
                    </button>
                  </div>
                </div>,
                document.body
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Emergency Notice Banner if Paused */}
      {isOpdPaused && (
        <div className="bg-amber-500 text-white px-4 py-3 text-center text-xs font-black tracking-wide flex items-center justify-center gap-2 shadow-inner">
          <Volume2 className="w-4 h-4 animate-bounce" />
          <span>BROADCAST ACTIVE: Doctor is temporarily delayed. Notice shown on waiting screens.</span>
        </div>
      )}

      {/* Main Control Panel */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 w-full flex-grow space-y-6">

        {/* Alerts */}
        {errorMsg && (
          <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-semibold flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button onClick={() => setErrorMsg('')} className="text-red-500 hover:text-red-700 font-bold">&times;</button>
          </div>
        )}

        {queueRealtimePaused && (
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm font-semibold" role="status">
            Live updates are interrupted. The queue is refreshing automatically while we reconnect.
          </div>
        )}

        {currentSlotHasEnded && currentSlot && (
          <div className="p-4 rounded-xl border border-amber-200 bg-amber-50 text-sm font-semibold text-amber-800" role="status">
            {currentSlot.slot_name} shift hours have ended. Existing waiting tokens remain in this queue and can still be served; new tokens are disabled.
          </div>
        )}

        <SuccessToast message={successMsg} onDismiss={() => setSuccessMsg('')} />

        {currentDoctor && (
          <div className="mb-6 flex min-w-0 items-center">
            {currentDoctor.slots.length > 0 ? (
              <div
                role="group"
                aria-label={`${currentDoctor.name} OPD shifts`}
                className="grid w-full min-w-0 grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-sm sm:flex sm:w-fit sm:max-w-full sm:flex-wrap sm:gap-2"
              >
                {currentDoctor.slots.map((slot) => (
                  <button
                    key={slot.id}
                    type="button"
                    aria-pressed={currentSlot?.id === slot.id}
                    onClick={() => setSelectedSlotId(slot.id)}
                    className={`flex min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-2 py-2.5 text-center text-xs transition-colors sm:flex-row sm:gap-2 sm:px-4 sm:text-sm ${
                      currentSlot?.id === slot.id
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className="font-bold">{slot.slot_name}</span>
                    <span className={`whitespace-nowrap text-[10px] sm:text-xs ${currentSlot?.id === slot.id ? 'text-blue-100' : 'text-slate-500'}`}>
                      {formatDoctorSlotTiming(slot)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-sm font-semibold text-amber-700">
                Configure at least one OPD shift in the doctor profile.
              </p>
            )}
          </div>
        )}

        {previousDayConsultation && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-800">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
            <span>
              Token {previousDayConsultation.token_code} from a previous clinic day is still marked in consultation.
              Complete or hold it before calling another patient.
            </span>
          </div>
        )}

        {/* TOP ROW: Large Action Controller & Active Room */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          {/* Active Cabin Consultation Card */}
          <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-col justify-between">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <div className="flex min-w-0 items-center space-x-3">
                  <div className="min-w-0">
                    <h2 className="truncate text-lg font-bold text-slate-900">{currentDoctor?.name || 'Doctor'}</h2>
                    <p className="text-xs text-slate-500">Currently in consultation</p>
                  </div>
                </div>

                <div className="ml-auto flex shrink-0 items-center gap-2">
                  <span className="shrink-0 rounded-lg bg-emerald-100 px-3 py-1 text-xs font-black text-emerald-800">
                    Room {currentDoctor ? currentDoctor.room_number : '1'}
                  </span>
                  {currentPatient ? (
                    <span className="shrink-0 rounded-full bg-emerald-100 px-3 py-1 text-xs font-black text-emerald-800 animate-pulse">
                      In Cabin
                    </span>
                  ) : (
                    <span className="shrink-0 rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-500">
                      Ready
                    </span>
                  )}
                </div>
              </div>

              {currentPatient ? (
                (() => {
                  const rawNotes = (currentPatient.notes || '').trim();

                  // Thorough clean: remove payment indicators, system tags, and any leftover brackets
                  const cleanNote = rawNotes
                    .replace(/\[\s*(UPI|CASH)\s*\]?/gi, '')
                    .replace(/\[?\s*(Counter Walk-In|Online Self-Booked Token)\s*\]?/gi, '')
                    .replace(/[\[\]]/g, '')
                    .trim();

                  return (
                    <div className="py-4 space-y-3">
                      <span className="text-5xl font-black text-emerald-600 font-mono tracking-tight">
                        {currentPatient.token_code}
                      </span>

                      {/* Patient Name & Metadata */}
                      <div>
                        <h3 className="flex items-center gap-2 text-2xl font-black text-slate-900 tracking-tight">
                          <UserRound className="h-5 w-5 text-slate-400" />
                          {currentPatient.patient_name}
                        </h3>

                        {/* Patient details */}
                        <div className="mt-2 grid grid-cols-1 gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
                          <span className="flex items-center gap-1.5">
                            <Phone className="w-3.5 h-3.5 text-slate-400" />
                            <span className="font-semibold text-slate-900">
                              {currentPatient.phone_number || 'No phone recorded'}
                            </span>
                          </span>

                          <span className="flex items-center gap-1.5 font-semibold text-slate-900">
                            <Cake className="w-3.5 h-3.5 text-slate-400" />
                            {currentPatient.patient_age ?? '—'}
                          </span>

                          <span className="flex items-center gap-1.5 font-semibold capitalize text-slate-900">
                            <VenusAndMars className="w-3.5 h-3.5 text-slate-400" />
                            {currentPatient.patient_gender?.replaceAll('-', ' ') || '—'}
                          </span>

                          <span className="flex items-center gap-1.5">
                            <Clock className="w-3.5 h-3.5 text-slate-400" />
                            <span className="font-semibold text-slate-900">
                              {currentPatient.called_at
                                ? new Date(currentPatient.called_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                                : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </span>
                        </div>

                        {/* Note Row: Completely hidden when no notes exist */}
                        {cleanNote.length > 0 && (
                          <div className="flex items-center gap-1.5 text-xs mt-1.5">
                            <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="text-slate-500 font-medium">Note:</span>
                            <span className="font-semibold text-slate-900">
                              {cleanNote}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()
              ) : (
                <div className="py-12 text-center text-slate-400">
                  <p className="text-base font-bold text-slate-700">No Patient Inside Cabin</p>
                  <p className="text-xs text-slate-400 mt-1">Tap below to call the next patient from the waiting queue.</p>
                </div>
              )}
            </div>

            {/* OVERSIZED SINGLE-TAP DESK ACTIONS */}
            <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
              <button
                onClick={handleCallNext}
                disabled={actionLoading || !currentSlot || queueTickets.length === 0 || !!currentPatient}
                className="flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-6 py-4 text-base font-black text-white shadow-md transition-all hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <UserCheck className="h-5 w-5" />
                <span>Call Next ➔</span>
              </button>

              <button
                onClick={openCompletionModal}
                disabled={actionLoading || !currentPatient}
                className="py-4 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm shadow-sm flex items-center justify-center gap-2 transition-all disabled:opacity-40 cursor-pointer"
              >
                <CheckCircle2 className="w-5 h-5" />
                <span>Complete</span>
              </button>

              <button
                onClick={handleSkipOrHold}
                disabled={actionLoading || !currentPatient}
                className="py-4 px-4 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-sm flex items-center justify-center gap-2 transition-all disabled:opacity-40 cursor-pointer"
              >
                <SkipForward className="w-5 h-5" />
                <span>Skip / Hold</span>
              </button>
            </div>
          </div>

          {/* Quick Stats: Adapts for Clinic vs Hospital */}
          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-col justify-between">
            <div>
              <h3 className="text-base font-bold text-slate-900 mb-4 pb-2 border-b border-slate-100">
                {isSoloClinicMode ? 'Clinic Today' : 'Department Overview'}
              </h3>
              <div className="space-y-4">
                <div className="flex justify-between items-center">
                  <span className="text-xs text-slate-500 font-medium">
                    Waiting Outside ({currentSlot?.slot_name || 'selected shift'}):
                  </span>
                  <span className="text-2xl font-black text-blue-600 font-mono">{queueTickets.length}</span>
                </div>
                <div className="flex justify-between items-center">
                  <button
                    type="button"
                    className="group relative inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left text-xs font-medium text-slate-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                    aria-describedby="queue-time-pace-tooltip"
                    aria-label="Est. Queue Time information"
                    onClick={() => setQueuePaceTooltipOpen(true)}
                    onBlur={() => setQueuePaceTooltipOpen(false)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        setQueuePaceTooltipOpen(false);
                        event.currentTarget.blur();
                      }
                    }}
                  >
                    <span>Est. Queue Time:</span>
                    <Info aria-hidden="true" className="h-3.5 w-3.5 text-slate-400" />
                    <span
                      id="queue-time-pace-tooltip"
                      role="tooltip"
                      className={`absolute left-0 top-full z-20 mt-1 w-max max-w-[calc(100vw-2rem)] rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium leading-relaxed text-slate-700 opacity-0 shadow-md transition-opacity ${
                        queuePaceTooltipOpen
                          ? 'visible opacity-100'
                          : 'invisible group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100'
                      }`}
                    >
                      {waitTimePace.averageMinutes === null
                        ? '(est. 5–10 min/patient)'
                        : `(avg. ${Math.round(waitTimePace.averageMinutes)} min/patient)`}
                    </span>
                  </button>
                  <span className="text-right text-sm font-bold text-slate-800">
                    {getEstimatedWaitTime({
                      ticket: queueTickets[queueTickets.length - 1]
                        || (currentPatient?.booking_date === getClinicDateString(currentTime)
                          ? currentPatient
                          : { status: '' }),
                      queueTokens: waitTimeTokens,
                      now: currentTime,
                    }) ?? '—'}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-xs text-slate-500 font-medium">Patients Seen Today:</span>
                  <span className="text-sm font-bold text-emerald-700 font-mono">
                    {todayCompletedCount} consulted
                  </span>
                </div>
                {isSoloClinicMode && (
                  <div className="flex justify-between items-center pt-2 border-t border-slate-100">
                    <span className="text-xs text-slate-500 font-medium">Collections:</span>
                    <span className="text-sm font-black text-slate-900 font-mono">
                      ₹{todayCollection.toLocaleString('en-IN')}
                    </span>
                  </div>
                )}
                <div className="flex justify-between items-center">
                  <span className="text-xs text-slate-500 font-medium">Status:</span>
                  <span className="flex flex-wrap items-center gap-2">
                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold leading-4 whitespace-nowrap ${isOpdPaused ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                      {isOpdPaused ? 'Paused' : 'Active Live'}
                    </span>
                    {onlineBookingsPaused && (
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold leading-4 whitespace-nowrap bg-blue-100 text-blue-800">
                        Bookings Paused
                      </span>
                    )}
                  </span>
                </div>
              </div>
            </div>

            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 mt-6">
              <p className="text-xs text-slate-500 leading-relaxed">
                Call the next patient when the cabin is ready.
                Mark each visit as completed after consultation.
              </p>
            </div>
          </div>

        </div>

        <div className="flex justify-center">
          <div className="inline-flex w-full max-w-lg rounded-2xl border border-slate-200 bg-slate-100 p-1.5 shadow-inner" role="tablist" aria-label="Reception sections">
            <button
              type="button"
              role="tab"
              aria-selected={activeReceptionSection === 'queue'}
              onClick={() => setActiveReceptionSection('queue')}
              className={`flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-all ${
                activeReceptionSection === 'queue'
                  ? 'bg-white text-blue-700 shadow-md ring-1 ring-blue-100'
                  : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
              }`}
            >
              <Users className="h-4 w-4" />
              <span>Waiting Queue</span>
              <span className={`rounded-full px-2 py-0.5 text-xs ${
                activeReceptionSection === 'queue'
                  ? 'bg-blue-100 text-blue-700'
                  : 'bg-slate-200 text-slate-600'
              }`}>
                {queueTickets.length + skippedTickets.length}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeReceptionSection === 'history'}
              onClick={() => setActiveReceptionSection('history')}
              className={`flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-all ${
                activeReceptionSection === 'history'
                  ? 'bg-white text-blue-700 shadow-md ring-1 ring-blue-100'
                  : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
              }`}
            >
              <FileText className="h-4 w-4" />
              History
            </button>
          </div>
        </div>

        {/* BOTTOM ROW: Synchronized Waiting List */}
        {activeReceptionSection === 'queue' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/50 flex justify-between items-center">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Waiting Queue ({queueTickets.length})
                {skippedTickets.length > 0 && ` · ${skippedTickets.length} on hold`}
                {previousDayConsultation && ' · 1 from previous day'}
              </h3>
              <p className="text-xs text-slate-500">Sorted by Token Number</p>
            </div>
            <span className="text-xs font-bold text-slate-400 uppercase tracking-widest">
              Live Sync Active
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="px-6 py-3.5 text-left text-xs font-bold text-slate-500 uppercase">Pos</th>
                  <th className="px-6 py-3.5 text-left text-xs font-bold text-slate-500 uppercase">Est. wait</th>
                  <th className="px-6 py-3.5 text-left text-xs font-bold text-slate-500 uppercase">Token</th>
                  <th className="px-6 py-3.5 text-left text-xs font-bold text-slate-500 uppercase">Patient Name</th>
                  <th className="px-6 py-3.5 text-left text-xs font-bold text-slate-500 uppercase">Age</th>
                  <th className="px-6 py-3.5 text-left text-xs font-bold text-slate-500 uppercase">Gender</th>
                  <th className="px-6 py-3.5 text-left text-xs font-bold text-slate-500 uppercase">Notes / Tag</th>
                  <th className="px-6 py-3.5 text-left text-xs font-bold text-slate-500 uppercase">Action</th>
                  <th className="px-6 py-3.5 text-left text-xs font-bold text-slate-500 uppercase">Booking time</th>
                  <th className="px-6 py-3.5 text-right text-xs font-bold text-slate-500 uppercase">Slip</th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={10} className="py-12 text-center text-slate-400 text-sm">
                      Loading synchronized queue...
                    </td>
                  </tr>
                ) : queueTickets.length === 0 && skippedTickets.length === 0 && !previousDayConsultation ? (
                  <tr>
                    <td colSpan={10} className="py-12 text-center text-slate-400 text-sm">
                      No patients waiting in queue. Click <span className="font-bold text-blue-600">&quot;+ Add Walk-In&quot;</span> to register an offline patient.
                    </td>
                  </tr>
                ) : (
                  [...(previousDayConsultation ? [previousDayConsultation] : []), ...queueTickets, ...skippedTickets].map((t) => {
                    const isSkipped = t.status === 'skipped';
                    const isPreviousDayConsultation = t.id === previousDayConsultation?.id;
                    const waitingPosition = queueTickets.findIndex((ticket) => ticket.id === t.id);

                    return (
                    <tr key={t.id} className={`hover:bg-slate-50/80 transition-colors ${isPreviousDayConsultation ? 'bg-rose-50/60' : isSkipped ? 'bg-amber-50/40' : ''}`}>
                      <td className="px-6 py-4 text-xs font-bold text-slate-400">{isSkipped || isPreviousDayConsultation ? '—' : waitingPosition + 1}</td>
                      <td className="px-6 py-4 whitespace-nowrap text-xs font-semibold text-slate-600">
                        {isSkipped || isPreviousDayConsultation
                          ? '—'
                          : getEstimatedWaitTime({
                            ticket: t,
                            queueTokens: waitTimeTokens,
                            now: currentTime,
                          }) ?? '—'}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span className="px-3 py-1 bg-slate-100 text-slate-900 font-mono font-black text-sm rounded-lg border border-slate-200">
                          {t.token_code}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        <div className="text-sm font-bold text-slate-900">{t.patient_name}</div>
                        <div className="text-xs text-slate-500">{t.phone_number || 'Offline / No Phone'}</div>
                      </td>
                      <td className="px-6 py-4 text-sm font-semibold text-slate-700">
                        {t.patient_age ?? '—'}
                      </td>
                      <td className="px-6 py-4 text-sm font-semibold capitalize text-slate-700">
                        {t.patient_gender?.replaceAll('-', ' ') || '—'}
                      </td>
                      <td className="px-6 py-4 text-xs max-w-xs">
                        {(() => {
                          const raw = (t.notes || '').trim();
                          const isUpi = raw.toUpperCase().includes('UPI');
                          const isCash = raw.toUpperCase().includes('CASH');
                          const clean = raw
                            .replace(/\[\s*(UPI|CASH)\s*\]?/gi, '')
                            .replace(/\[?\s*(Counter Walk-In|Online Self-Booked Token)\s*\]?/gi, '')
                            .replace(/[\[\]]/g, '')
                            .trim();

                          return (
                            <div className="flex items-center gap-2 truncate">
                              {(isCash || isUpi) && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200 shrink-0">
                                  {isUpi ? 'UPI' : 'Cash'}
                                </span>
                              )}
                              <span className="text-slate-700 font-medium truncate">
                                {clean || (isCash || isUpi ? '' : '—')}
                              </span>
                            </div>
                          );
                        })()}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        {isPreviousDayConsultation ? (
                          <div className="space-y-2">
                            <span className="block text-xs font-bold text-rose-700">In consultation · Previous day</span>
                            <div className="flex items-center gap-2">
                              <button
                                onClick={openCompletionModal}
                                disabled={actionLoading}
                                className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm disabled:opacity-50 cursor-pointer"
                              >
                                Complete
                              </button>
                              <button
                                onClick={handleSkipOrHold}
                                disabled={actionLoading}
                                className="px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 text-xs font-bold hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
                              >
                                Hold / Expire
                              </button>
                            </div>
                          </div>
                        ) : isSkipped ? (
                          <button
                            onClick={() => handleReactivate(t)}
                            disabled={actionLoading}
                            className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm disabled:opacity-50 cursor-pointer"
                          >
                            Reactivate
                          </button>
                        ) : (
                          <span className={`text-xs font-semibold ${isPreviousDayConsultation ? 'text-rose-700' : 'text-emerald-700'}`}>
                            {isPreviousDayConsultation ? 'In consultation · Previous day' : 'Waiting'}
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-xs text-slate-600">
                        {new Date(t.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-right">
                        <button
                          onClick={() => setSelectedTicketForPrint(t)}
                          className="text-slate-400 hover:text-blue-600 p-2 rounded-lg hover:bg-blue-50 transition-colors cursor-pointer"
                          title="Print Token Slip"
                        >
                          <Printer className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
        )}

        {/* TICKET OUTCOME HISTORY */}
        {activeReceptionSection === 'history' && (
        <section className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden" aria-labelledby="history-title">
          <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/50 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 id="history-title" className="text-base font-bold text-slate-900">Token History</h3>
              <p className="text-xs text-slate-500">
                Tokens issued to {currentDoctor?.name || 'this doctor'} · {new Date(`${historyStartDate}T00:00:00`).toLocaleDateString()} – {new Date(`${historyEndDate}T00:00:00`).toLocaleDateString()}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
              <button
                type="button"
                onClick={handleDownloadHistory}
                disabled={historyLoading || isHistoryRangeInvalid || filteredHistoryTickets.length === 0}
                className="flex items-center gap-2 rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Download className="h-4 w-4" />
                Download CSV
              </button>
              <button
                type="button"
                onClick={() => void handleDownloadHistoryPdf()}
                disabled={historyLoading || historyPdfLoading || isHistoryRangeInvalid || filteredHistoryTickets.length === 0}
                className="flex items-center gap-2 rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FileText className="h-4 w-4" />
                {historyPdfLoading ? 'Generating PDF...' : 'Download PDF'}
              </button>
            </div>
          </div>

          {historyExportError && (
            <p role="alert" className="border-b border-rose-100 bg-rose-50 px-6 py-3 text-xs font-semibold text-rose-700">
              {historyExportError}
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 border-b border-slate-200 p-4 sm:grid-cols-2">
            <div className="rounded-2xl border border-blue-100 bg-blue-50/70 px-4 py-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-blue-700">Completed visits</p>
              <p className="mt-1 text-2xl font-black tracking-tight text-slate-900">
                {historyLoading ? '—' : completedHistoryTickets.length}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">For the selected doctor and date range</p>
            </div>
            <div className="rounded-2xl border border-emerald-100 bg-emerald-50/70 px-4 py-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Paid total</p>
              <p className="mt-1 text-2xl font-black tracking-tight text-slate-900">
                {historyLoading ? '—' : formatCurrency(completedHistoryPaidTotal)}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">Collected for completed visits</p>
            </div>
          </div>

          <div className="space-y-3 border-b border-slate-200 p-4">
            <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
              <div className="grid grid-cols-2 gap-3 sm:max-w-md sm:flex-1">
                <label className="block">
                  <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">From</span>
                  <input
                    type="date"
                    value={historyStartDate}
                    max={historyEndDate < getClinicDateString() ? historyEndDate : getClinicDateString()}
                    onChange={(event) => {
                      if (event.target.value) setHistoryStartDate(event.target.value);
                      setHistoryPage(0);
                    }}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 focus:border-blue-500 focus:outline-hidden focus:ring-2 focus:ring-blue-100"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">To</span>
                  <input
                    type="date"
                    value={historyEndDate}
                    min={historyStartDate}
                    max={getClinicDateString()}
                    onChange={(event) => {
                      if (event.target.value) setHistoryEndDate(event.target.value);
                      setHistoryPage(0);
                    }}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 focus:border-blue-500 focus:outline-hidden focus:ring-2 focus:ring-blue-100"
                  />
                </label>
              </div>

              <div className="flex flex-wrap gap-2" role="group" aria-label="History date presets">
                {([
                  ['today', 'Today'],
                  ['this-month', 'This month'],
                  ['previous-month', 'Previous month'],
                  ['this-year', 'This year'],
                ] as const).map(([preset, label]) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => applyHistoryPreset(preset)}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-[11px] font-bold text-slate-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {isHistoryRangeInvalid && (
              <p className="text-xs font-semibold text-rose-600">The start date must be on or before the end date.</p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 border-b border-slate-200 p-4 sm:grid-cols-2 xl:grid-cols-4">

            <label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Search</span>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={historySearch}
                  onChange={(event) => {
                    setHistorySearch(event.target.value);
                    setHistoryPage(0);
                  }}
                  placeholder="Name, phone, or token"
                  className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs text-slate-800 focus:border-blue-500 focus:outline-hidden focus:ring-2 focus:ring-blue-100"
                />
              </div>
            </label>

            <label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Outcome</span>
              <select
                value={historyStatus}
                onChange={(event) => {
                  setHistoryStatus(event.target.value as typeof historyStatus);
                  setHistoryPage(0);
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 focus:border-blue-500 focus:outline-hidden focus:ring-2 focus:ring-blue-100"
              >
                <option value="all">All outcomes</option>
                <option value="completed">Completed</option>
                <option value="waiting">Waiting</option>
                <option value="in-consultation">In consultation</option>
                <option value="skipped">Skipped / on hold</option>
                <option value="expired">Expired</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </label>


            <label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Payment</span>
              <select
                value={historyPaymentMode}
                onChange={(event) => {
                  setHistoryPaymentMode(event.target.value as typeof historyPaymentMode);
                  setHistoryPage(0);
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 focus:border-blue-500 focus:outline-hidden focus:ring-2 focus:ring-blue-100"
              >
                <option value="all">All payment types</option>
                <option value="CASH">Cash</option>
                <option value="UPI">UPI</option>
                <option value="CARD">Card</option>
                <option value="OTHER">Other</option>
                <option value="NONE">Not paid</option>
                <option value="unrecorded">Not recorded</option>
              </select>
            </label>
          </div>

          {historyError && (
            <div className="m-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
              {historyError}
            </div>
          )}

          <div className="flex flex-col gap-3 border-b border-slate-200 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <h4 className="text-sm font-bold text-slate-800">Queue List</h4>
            <div className="inline-flex w-fit rounded-xl border border-slate-200 bg-slate-100 p-1" role="group" aria-label="Filter queue list by shift">
              {([
                ['all', 'All'],
                ['morning', 'Morning'],
                ['evening', 'Evening'],
              ] as const).map(([shift, label]) => (
                <button
                  key={shift}
                  type="button"
                  aria-pressed={historyShiftFilter === shift}
                  onClick={() => {
                    setHistoryShiftFilter(shift);
                    setHistoryPage(0);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                    historyShiftFilter === shift
                      ? 'bg-white text-blue-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label} ({historyShiftCounts[shift]})
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50">
                <tr>
                  <th className="px-4 py-3 text-left text-[10px] font-bold uppercase text-slate-500">Token</th>
                  <th className="px-4 py-3 text-left text-[10px] font-bold uppercase text-slate-500">Patient</th>
                  <th className="px-4 py-3 text-left text-[10px] font-bold uppercase text-slate-500">Age / Gender</th>
                  <th className="px-4 py-3 text-left text-[10px] font-bold uppercase text-slate-500">Status</th>
                  <th className="px-4 py-3 text-left text-[10px] font-bold uppercase text-slate-500">Doctor / Room</th>
                  <th className="px-4 py-3 text-left text-[10px] font-bold uppercase text-slate-500">Notes</th>
                  <th className="px-4 py-3 text-right text-[10px] font-bold uppercase text-slate-500">Amount Paid</th>
                  <th className="px-4 py-3 text-left text-[10px] font-bold uppercase text-slate-500">Method</th>
                  <th className="px-4 py-3 text-left text-[10px] font-bold uppercase text-slate-500">Booking time</th>
                  <th className="px-4 py-3 text-left text-[10px] font-bold uppercase text-slate-500">Completed time</th>
                  <th className="px-4 py-3 text-right text-[10px] font-bold uppercase text-slate-500">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {isHistoryRangeInvalid ? (
                  <tr><td colSpan={11} className="py-10 text-center text-xs text-rose-600">Choose a valid date range to view token outcomes.</td></tr>
                ) : historyLoading ? (
                  <tr><td colSpan={11} className="py-10 text-center text-xs font-semibold text-slate-400">Loading token history...</td></tr>
                ) : shiftFilteredHistoryTickets.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="py-10 text-center text-xs text-slate-400">
                      {historyShiftFilter !== 'all' && historyShiftCounts[historyShiftFilter] === 0
                        ? `No ${historyShiftFilter === 'morning' ? 'Morning' : 'Evening'} tokens recorded for ${historyStartDate === historyEndDate ? 'this date' : 'this date range'}.`
                        : 'No token outcomes match this date and filter.'}
                    </td>
                  </tr>
                ) : visibleHistoryTickets.map((ticket) => {
                  const cleanNotes = (ticket.notes || '')
                    .replace(/\[\s*(UPI|CASH)\s*\]?/gi, '')
                    .replace(/\[?\s*(Counter Walk-In|Online Self-Booked Token)\s*\]?/gi, '')
                    .replace(/[\[\]]/g, '')
                    .trim();

                  return (
                    <tr key={ticket.id} className="hover:bg-slate-50/80">
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-black text-slate-900">{ticket.token_code}</td>
                      <td className="px-4 py-3">
                        <div className="text-xs font-bold text-slate-900">{ticket.patient_name}</div>
                        <div className="text-[10px] text-slate-500">{ticket.phone_number || 'No phone recorded'}</div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                        {ticket.patient_age ?? '—'} / <span className="capitalize">{ticket.patient_gender?.replaceAll('-', ' ') || '—'}</span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <span className={`rounded-full px-2.5 py-1 text-[10px] font-extrabold capitalize ${
                          ticket.status === 'completed'
                            ? 'bg-emerald-50 text-emerald-700'
                            : ticket.status === 'expired'
                              ? 'bg-slate-100 text-slate-600'
                              : ticket.status === 'cancelled'
                                ? 'bg-rose-50 text-rose-700'
                                : ticket.status === 'skipped'
                                  ? 'bg-amber-50 text-amber-700'
                                    : ticket.status === 'in-consultation'
                                      ? 'bg-blue-50 text-blue-700'
                                      : 'bg-indigo-50 text-indigo-700'
                        }`}>
                          {ticket.status.replaceAll('-', ' ')}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                        {ticket.doctors?.name || currentDoctor?.name || '—'}<div className="text-[10px] text-slate-400">{ticket.doctors?.room_number || currentDoctor?.room_number || '—'}</div>
                      </td>
                      <td className="max-w-xs px-4 py-3 text-xs text-slate-600">{cleanNotes || '—'}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-xs font-bold text-slate-900">
                        {ticket.paid_amount == null ? 'Not recorded' : formatCurrency(ticket.paid_amount)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                        {ticket.payment_mode === 'NONE' ? 'Not paid' : ticket.payment_mode || 'Not recorded'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                        {new Date(ticket.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                        {ticket.completed_at ? new Date(ticket.completed_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => openHistoryEdit(ticket)}
                          aria-label={`Edit history for token ${ticket.token_code}`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 px-2.5 py-1.5 text-[11px] font-bold text-blue-700 hover:bg-blue-50"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-col gap-2 border-t border-slate-200 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[11px] text-slate-500">
              Showing {shiftFilteredHistoryTickets.length === 0 ? 0 : historyPage * HISTORY_PAGE_SIZE + 1}–{Math.min((historyPage + 1) * HISTORY_PAGE_SIZE, shiftFilteredHistoryTickets.length)} of {shiftFilteredHistoryTickets.length} tokens
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                aria-label="Previous history page"
                disabled={historyPage === 0 || historyLoading}
                onClick={() => setHistoryPage((page) => Math.max(0, page - 1))}
                className="rounded-lg border border-slate-300 p-2 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-16 text-center text-xs font-semibold text-slate-600">{historyPage + 1} / {historyPageCount}</span>
              <button
                type="button"
                aria-label="Next history page"
                disabled={historyPage + 1 >= historyPageCount || historyLoading}
                onClick={() => setHistoryPage((page) => Math.min(historyPageCount - 1, page + 1))}
                className="rounded-lg border border-slate-300 p-2 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </section>
        )}

      </main>

      {historyEditTicket && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-history-title"
        >
          <form
            onSubmit={(event) => void handleUpdateHistoryTicket(event)}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="mb-5 border-b border-slate-100 pb-4">
              <span className="text-[10px] font-bold uppercase tracking-widest text-blue-600">Token {historyEditTicket.token_code}</span>
              <h3 id="edit-history-title" className="mt-1 text-lg font-black text-slate-900">Edit patient history</h3>
            </div>

            <div className="space-y-4">
              <label className="block">
                <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-700">Patient name</span>
                <input
                  type="text"
                  required
                  value={historyEditPatientName}
                  onChange={(event) => setHistoryEditPatientName(event.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                />
              </label>

              <label className="block">
                <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-700">Age</span>
                <input
                  type="number"
                  min="0"
                  max="120"
                  step="1"
                  value={historyEditPatientAge}
                  onChange={(event) => setHistoryEditPatientAge(event.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                />
                <span className="mt-1 block text-[11px] text-slate-400">Leave blank if the age is not known.</span>
              </label>

              <label className="block">
                <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-700">Amount paid (₹)</span>
                <input
                  type="number"
                  min="0"
                  max="99999999.99"
                  step="0.01"
                  value={historyEditPaidAmount}
                  onChange={(event) => setHistoryEditPaidAmount(event.target.value)}
                  disabled={historyEditTicket.status !== 'completed'}
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
                />
                <span className="mt-1 block text-[11px] text-slate-400">
                  {historyEditTicket.status === 'completed'
                    ? 'Leave blank if unrecorded, or enter 0 if no payment was collected.'
                    : 'Amount can only be edited for completed patients.'}
                </span>
              </label>
            </div>

            {historyEditError && (
              <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
                {historyEditError}
              </p>
            )}

            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                disabled={historyEditSaving}
                onClick={() => {
                  setHistoryEditTicket(null);
                  setHistoryEditError('');
                }}
                className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={historyEditSaving}
                className="rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
              >
                {historyEditSaving ? 'Saving...' : 'Save changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {showCompleteModal && currentPatient && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="complete-consultation-title"
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void handleCompleteCurrent();
            }}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="mb-5 border-b border-slate-100 pb-4">
              <span className="text-[10px] font-bold uppercase tracking-widest text-blue-600">Complete consultation</span>
              <h3 id="complete-consultation-title" className="mt-1 text-lg font-black text-slate-900">
                Record payment
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                {currentPatient.token_code} · {currentPatient.patient_name}
              </p>
            </div>

            <div className="space-y-4">
              <label className="block">
                <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-700">Amount collected (₹)</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={completionPaidAmount}
                  onChange={(event) => {
                    setCompletionPaidAmount(event.target.value);
                    if (Number(event.target.value) === 0) setCompletionPaymentMode('NONE');
                    else if (completionPaymentMode === 'NONE') setCompletionPaymentMode('CASH');
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-3 text-sm font-semibold text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                />
                <span className="mt-1 block text-[11px] text-slate-400">
                  Consultation fee: {formatCurrency(consultationFee)}. Enter the actual amount received, or 0 if none was collected.
                </span>
              </label>

              <label className="block">
                <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-700">Payment method</span>
                <select
                  value={completionPaymentMode}
                  onChange={(event) => {
                    const mode = event.target.value as typeof completionPaymentMode;
                    setCompletionPaymentMode(mode);
                    if (mode === 'NONE') setCompletionPaidAmount('0');
                    else if (Number(completionPaidAmount) === 0) setCompletionPaidAmount(String(consultationFee));
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-3 text-sm font-semibold text-slate-900 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                >
                  <option value="CASH">Cash</option>
                  <option value="UPI">UPI / QR</option>
                  <option value="CARD">Card</option>
                  <option value="OTHER">Other</option>
                  <option value="NONE">No payment collected</option>
                </select>
              </label>

              {completionError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
                  {completionError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => setShowCompleteModal(false)}
                  className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
                >
                  {actionLoading ? 'Saving...' : 'Save & Complete'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: + Add Walk-in (Counter Offline Registration) */}
      {showWalkinModal && (
        <div
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center z-50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="walkin-registration-title"
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200">
            <div className="flex justify-between items-center mb-4 pb-3 border-b border-slate-100">
              <div>
                <h3 id="walkin-registration-title" className="text-lg font-black text-slate-900">Counter Walk-In Registration</h3>
                <p className="text-xs text-slate-500">
                  {currentSlot
                    ? `Assigning ${currentSlot.slot_name} Shift token for ${currentDoctor?.name || 'this doctor'}`
                    : 'Select an OPD shift before creating a token.'}
                </p>
              </div>
              <button 
                onClick={() => {
                  setShowWalkinModal(false);
                  setWalkinErrorMsg('');
                  setReturningPatientMatch(null);
                  setReturningPatientLookupError('');
                  setReturningPatientLookupLoading(false);
                }}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {walkinErrorMsg && (
              <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{walkinErrorMsg}</span>
              </div>
            )}
            {currentSlotHasEnded && (
              <p role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-800">
                The selected OPD shift has ended. Select an available shift to create a token.
              </p>
            )}

            <form onSubmit={handleAddWalkin} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Patient Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={patientName}
                  onChange={(e) => setPatientName(e.target.value)}
                  placeholder="e.g. Ramesh Kumar"
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Mobile Number *
                </label>
                <input
                  type="tel"
                  required
                  value={phoneNumber}
                  inputMode="numeric"
                  maxLength={10}
                  onChange={(e) => {
                    setPhoneNumber(sanitizeMobileNumberInput(e.target.value));
                    setReturningPatientMatch(null);
                    setReturningPatientLookupError('');
                    setReturningPatientLookupLoading(false);
                  }}
                  placeholder="10-digit mobile number"
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
                {returningPatientLookupLoading && (
                  <p role="status" className="mt-1 text-[11px] text-slate-500">
                    Checking this clinic&apos;s records...
                  </p>
                )}
                {returningPatientMatch && (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-blue-100 bg-blue-50/70 px-3 py-2">
                    <p className="min-w-0 flex-1 truncate text-xs text-blue-900">
                      Found: <span className="font-semibold">{returningPatientMatch.patient_name}</span>
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setPatientName(returningPatientMatch.patient_name);
                        if (returningPatientMatch.patient_age !== null && returningPatientMatch.patient_age !== undefined) {
                          setPatientAge(String(returningPatientMatch.patient_age));
                        }
                        const matchedGender = returningPatientMatch.patient_gender?.toLowerCase();
                        if (matchedGender === 'male' || matchedGender === 'female' || matchedGender === 'other') {
                          setPatientGender(matchedGender);
                        }
                        setReturningPatientMatch(null);
                        setWalkinErrorMsg('');
                      }}
                      className="shrink-0 whitespace-nowrap text-[11px] font-semibold text-blue-700 underline decoration-blue-300 underline-offset-2 hover:text-blue-900"
                    >
                      Fill details -&gt;
                    </button>
                  </div>
                )}
                {returningPatientLookupError && (
                  <p role="status" className="mt-1 text-[11px] font-medium text-amber-700">
                    {returningPatientLookupError}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Patient Age (Optional)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="120"
                    step="1"
                    value={patientAge}
                    onChange={(e) => setPatientAge(e.target.value)}
                    placeholder="Age"
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  />
                </div>
                <fieldset>
                  <legend className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-700">
                    Gender (Optional)
                  </legend>
                  <div className="grid grid-cols-3 gap-1" role="group" aria-label="Optional patient gender">
                    {([
                      ['male', 'Male'],
                      ['female', 'Female'],
                      ['other', 'Other'],
                    ] as const).map(([gender, label]) => (
                      <button
                        key={gender}
                        type="button"
                        aria-pressed={patientGender === gender}
                        onClick={() => setPatientGender((current) => current === gender ? '' : gender)}
                        className={`rounded-lg border px-1.5 py-2.5 text-[11px] font-bold transition-colors ${
                          patientGender === gender
                            ? 'border-blue-600 bg-blue-50 text-blue-700'
                            : 'border-slate-300 bg-slate-50 text-slate-600 hover:bg-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </fieldset>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                    Payment Mode
                  </label>
                  <select
                    value={paymentMode}
                    onChange={(e) => {
                      if (e.target.value === 'CASH' || e.target.value === 'UPI') {
                        setPaymentMode(e.target.value);
                      }
                    }}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="CASH">Cash (₹{consultationFee})</option>
                    <option value="UPI">UPI / QR (₹{consultationFee})</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Reception Notes (Optional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g. Needs prescription reprint"
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowWalkinModal(false);
                    setWalkinErrorMsg('');
                    setReturningPatientMatch(null);
                    setReturningPatientLookupError('');
                    setReturningPatientLookupLoading(false);
                  }}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={actionLoading || currentSlotHasEnded}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-md disabled:opacity-50 cursor-pointer"
                >
                  {actionLoading ? 'Assigning...' : 'Assign Token'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Printable Token Slip */}
      {selectedTicketForPrint && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center z-50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="token-slip-title"
        >
          <div className="bg-white rounded-2xl max-w-xs w-full p-6 shadow-2xl border border-slate-200 text-center">
            <h4 id="token-slip-title" className="text-xs uppercase font-extrabold text-slate-400 tracking-widest">
              {currentDoctor?.clinic_name || 'OPD Token Slip'}
            </h4>
            <div className="my-4 p-4 bg-slate-50 rounded-xl border border-dashed border-slate-300">
              <span className="text-4xl font-black font-mono text-blue-600">
                {selectedTicketForPrint.token_code}
              </span>
              <p className="text-sm font-bold text-slate-800 mt-2">
                {selectedTicketForPrint.patient_name}
              </p>
              <p className="text-xs text-slate-500">
                {currentDoctor?.name} ({currentDoctor?.room_number})
              </p>
              {selectedTicketForPrint.doctor_slots && (
                <p className="mt-1 text-xs font-semibold text-slate-600">
                  {selectedTicketForPrint.doctor_slots.slot_name} · {formatDoctorSlotTiming(selectedTicketForPrint.doctor_slots)}
                </p>
              )}
              <p className="mt-1 text-[11px] text-slate-500">
                {selectedTicketForPrint.booking_date}
              </p>
              <div className="mt-3 text-[11px] text-slate-400 flex items-center justify-center gap-1">
                <Clock className="w-3 h-3" />
                <span>{new Date(selectedTicketForPrint.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </div>
            </div>

            <div className="flex gap-2">
              <button
                onClick={() => setSelectedTicketForPrint(null)}
                className="flex-1 py-2 text-xs font-bold text-slate-600 border border-slate-300 rounded-xl hover:bg-slate-50 cursor-pointer"
              >
                Close
              </button>
              <button
                onClick={() => window.print()}
                className="flex-1 py-2 text-xs font-bold text-white bg-blue-600 rounded-xl hover:bg-blue-700 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {showClinicSettingsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
          <div
            className="max-h-[90dvh] w-full max-w-sm overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:p-6"
            role="dialog"
            aria-modal="true"
            aria-labelledby="clinic-settings-title"
          >
            <div className="mb-5 flex items-start justify-between gap-4">
              <div>
                <h3 id="clinic-settings-title" className="text-lg font-black text-slate-900">
                  Clinic Settings
                </h3>
                <p className="mt-1 text-xs text-slate-500">Manage location verification for patient QR bookings.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setConfirmClinicLocationUpdate(false);
                  setShowClinicSettingsModal(false);
                }}
                className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                aria-label="Close clinic settings"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <section className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h4 className="text-sm font-bold text-slate-900">QR booking location</h4>
                  <p className="mt-1 text-xs leading-5 text-slate-600">
                    Set this while physically at the clinic. Patients must share their location to book from its QR.
                  </p>
                </div>
                <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold ${
                  hasClinicLocation
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-amber-50 text-amber-800'
                }`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${
                    hasClinicLocation ? 'bg-emerald-500' : 'bg-amber-500'
                  }`} />
                  {hasClinicLocation ? 'Location set' : 'Not set'}
                </span>
              </div>
              <p className="mt-2 text-[11px] text-slate-500">
                QR bookings are verified within approximately {CLINIC_GEOFENCE_RADIUS_METERS} m of this point.
              </p>
              {hasClinicLocation && currentClinic && (
                <a
                  href={`https://www.google.com/maps?q=${currentClinic.location_latitude},${currentClinic.location_longitude}`}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex text-xs font-semibold text-blue-700 underline decoration-blue-200 underline-offset-2 hover:text-blue-800"
                >
                  View on map
                </a>
              )}
              {clinicLocationError && (
                <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{clinicLocationError}</p>
              )}
              {clinicLocationMessage && (
                <p role="status" className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700">{clinicLocationMessage}</p>
              )}
              {confirmClinicLocationUpdate ? (
                <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <p className="text-xs font-bold text-amber-900">Replace the saved clinic location?</p>
                  <p className="mt-1 text-[11px] leading-5 text-amber-800">
                    Continue only if this device is physically at the clinic. This will replace the current QR verification point.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmClinicLocationUpdate(false)}
                      disabled={clinicLocationSaving}
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void setClinicLocationFromDevice()}
                      disabled={clinicLocationSaving}
                      className="flex-1 rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-60"
                    >
                      {clinicLocationSaving ? 'Reading location...' : 'Confirm update'}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setClinicLocationError('');
                    setClinicLocationMessage('');
                    if (hasClinicLocation) setConfirmClinicLocationUpdate(true);
                    else void setClinicLocationFromDevice();
                  }}
                  disabled={clinicLocationSaving || !currentClinic}
                  className="mt-4 w-full rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {clinicLocationSaving
                    ? 'Reading device location...'
                    : hasClinicLocation
                      ? 'Update clinic location'
                      : 'Set clinic location'}
                </button>
              )}
            </section>

            <button
              type="button"
              onClick={() => void openDoctorEdit()}
              className="mt-4 flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-3 text-left transition hover:border-blue-200 hover:bg-blue-50/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-600">
                <UserRound className="h-4 w-4" />
              </span>
              <span className="flex-1 text-sm font-semibold text-slate-800">Edit doctor profile</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
            </button>
          </div>
        </div>
      )}

      {showClinicQrModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
          <div
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-2xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="clinic-qr-title"
          >
            <div className="mb-4 flex items-start justify-between gap-4 text-left">
              <div>
                <h3 id="clinic-qr-title" className="text-lg font-black text-slate-900">
                  Patient Booking QR
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  Clinic location can be updated in Clinic Settings.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowClinicQrModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="Close booking QR dialog"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {clinicQrError ? (
              <p role="alert" className="rounded-xl bg-rose-50 p-4 text-sm font-semibold text-rose-700">
                {clinicQrError}
              </p>
            ) : clinicQrDataUrl ? (
              <>
                <div className="mx-auto w-fit rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
                  <Image
                    src={clinicQrDataUrl}
                    alt={`Booking QR code for ${currentDoctor?.clinic_name || 'the clinic'}`}
                    width={256}
                    height={256}
                    unoptimized
                    className="h-64 w-64"
                  />
                </div>
                <div className="mt-5 flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowClinicQrModal(false)}
                    className="flex-1 rounded-xl border border-slate-300 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    onClick={downloadClinicQr}
                    className="flex-1 rounded-xl bg-violet-600 py-2.5 text-xs font-bold text-white shadow-md hover:bg-violet-700"
                  >
                    Download QR
                  </button>
                </div>
              </>
            ) : (
              <div className="flex h-64 items-center justify-center text-sm font-semibold text-slate-400">
                Creating QR code...
              </div>
            )}
          </div>
        </div>
      )}

      {ticketToReactivate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
          <div
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reactivate-ticket-title"
          >
            <div className="mb-5 flex items-start justify-between gap-4">
              <div>
                <h3 id="reactivate-ticket-title" className="text-lg font-black text-slate-900">
                  Reactivate patient?
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  Token {ticketToReactivate.token_code} will be moved back to the waiting queue.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTicketToReactivate(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="Close reactivation dialog"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setTicketToReactivate(null)}
                disabled={actionLoading}
                className="rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmReactivate()}
                disabled={actionLoading}
                className="rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-md hover:bg-blue-700 disabled:opacity-50"
              >
                {actionLoading ? 'Reactivating...' : 'Reactivate'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Edit Doctor Profile and OPD Schedule */}
      {showDoctorEdit && currentDoctor && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <form
            onSubmit={handleUpdateDoctorProfile}
            className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-3xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-doctor-title"
          >
            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-blue-100 bg-gradient-to-br from-blue-50 via-white to-indigo-50 px-5 py-5 sm:px-7">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-blue-600 text-lg font-black text-white shadow-lg shadow-blue-900/15">
                  {(currentDoctor.name?.trim().charAt(0) || 'D').toUpperCase()}
                </span>
                <div className="min-w-0">
                  <p className="mb-0.5 text-[10px] font-bold uppercase tracking-[0.16em] text-blue-600">Doctor profile</p>
                  <h3 id="edit-doctor-title" className="truncate text-lg font-black text-slate-900">Edit doctor profile</h3>
                  <p className="mt-0.5 truncate text-xs text-slate-500">{currentDoctor.clinic_name || 'Clinic'} · Room {currentDoctor.room_number}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowDoctorEdit(false);
                  setDoctorEditError('');
                }}
                aria-label="Close doctor profile editor"
                className="rounded-xl p-2 text-slate-400 transition-colors hover:bg-white hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5 sm:px-7">
              {doctorEditError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-700"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
                  <span>{doctorEditError}</span>
                </div>
              )}

              <section className="rounded-2xl border border-slate-200 p-4 sm:p-5">
                <div className="mb-4 flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600"><UserRound className="h-4 w-4" /></span>
                  <div>
                    <h4 className="text-sm font-extrabold text-slate-900">Doctor details</h4>
                    <p className="text-xs text-slate-500">Update the information shown to patients.</p>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-xs font-bold text-slate-700">Doctor name
                    <input required value={doctorEditName} onChange={(event) => setDoctorEditName(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100" />
                  </label>
                  <label className="block text-xs font-bold text-slate-700">Room number
                    <input required value={doctorEditRoom} onChange={(event) => setDoctorEditRoom(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100" />
                  </label>
                  <label className="block text-xs font-bold text-slate-700">Degree
                    <input maxLength={120} value={doctorEditDegree} onChange={(event) => setDoctorEditDegree(event.target.value)} placeholder="e.g. MBBS, MD" className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100" />
                  </label>
                  <label className="block text-xs font-bold text-slate-700">Designation
                    <input maxLength={120} value={doctorEditDesignation} onChange={(event) => setDoctorEditDesignation(event.target.value)} placeholder="e.g. Consultant Cardiologist" className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100" />
                  </label>
                  <label className="block text-xs font-bold text-slate-700 sm:col-span-2">Consultation fee
                    <span className="relative mt-1.5 block">
                      <IndianRupee className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input required type="number" min="0" step="1" value={doctorEditFee} onChange={(event) => setDoctorEditFee(event.target.value)} className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3 pl-9 pr-3.5 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100" />
                    </span>
                  </label>
                </div>
              </section>

              <section className="rounded-2xl border border-slate-200 p-4 sm:p-5">
                <div className="mb-4">
                  <h4 className="text-sm font-extrabold text-slate-900">Clinic account mobile</h4>
                  <p className="text-xs text-slate-500">
                    Update the mobile used by doctors and reception for sign-in and password recovery.
                  </p>
                </div>
                <VerifiedPhoneEditor
                  audience="clinic"
                  client={supabase}
                  initialPhone={doctorAccountPhone}
                  onVerified={(updatedPhone) => setDoctorAccountPhone(updatedPhone)}
                />
              </section>

              {currentClinic && (
                <section className="rounded-2xl border border-slate-200 p-4 sm:p-5">
                  <div className="mb-4 flex items-center gap-3">
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-50 text-rose-600"><MapPin className="h-4 w-4" /></span>
                    <div>
                      <h4 className="text-sm font-extrabold text-slate-900">Clinic details</h4>
                      <p className="text-xs text-slate-500">Update the clinic information shown to patients.</p>
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs font-bold text-slate-700 sm:col-span-2">Clinic name
                      <input
                        required
                        autoComplete="organization"
                        value={clinicName}
                        onChange={(event) => setClinicName(event.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                      />
                    </label>
                    <label className="block text-xs font-bold text-slate-700">City
                      <IndianCityField
                        id="doctor-profile-clinic-city"
                        value={clinicCity}
                        onChange={setClinicCity}
                        className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                      />
                    </label>
                    <label className="block text-xs font-bold text-slate-700">Street address
                      <input
                        required
                        autoComplete="street-address"
                        value={clinicAddress}
                        onChange={(event) => setClinicAddress(event.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                      />
                    </label>
                  </div>
                </section>
              )}

              <section className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 sm:p-5">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-50 text-violet-600"><Clock className="h-4 w-4" /></span>
                    <div>
                      <h4 className="text-sm font-extrabold text-slate-900">OPD schedule</h4>
                      <p className="text-xs text-slate-500">Set consultation hours for each session.</p>
                    </div>
                  </div>
                  <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-slate-500 shadow-sm">{newOpdSessions.length} {newOpdSessions.length === 1 ? 'session' : 'sessions'}</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {OPD_SESSION_SHIFTS.map((shift) => {
                    const isAdded = newOpdSessions.some((session) => session.shift === shift);
                    return (
                      <button
                        key={shift}
                        type="button"
                        disabled={isAdded}
                        onClick={() => {
                          setDoctorEditError('');
                          const defaultTimes: Record<OpdSessionShift, [string, string]> = {
                            Morning: ['09:00', '12:00'],
                            Evening: ['17:00', '20:30'],
                          };
                          const [start_time, end_time] = defaultTimes[shift];
                          setNewOpdSessions((sessions) => [...sessions, { shift, start_time, end_time }]
                            .sort((first, second) => OPD_SHIFTS.indexOf(first.shift) - OPD_SHIFTS.indexOf(second.shift)));
                        }}
                        className="rounded-xl border border-blue-200 bg-white px-3 py-2.5 text-xs font-bold text-blue-700 shadow-sm transition hover:border-blue-300 hover:bg-blue-50 disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
                      >
                        {isAdded ? `${shift} added` : `+ Add ${shift}`}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-3 space-y-3">
                  {newOpdSessions.map((session, index) => (
                    <div key={session.shift} className="rounded-xl border border-white bg-white p-3.5 shadow-sm">
                      <div className="mb-2 flex items-center justify-between">
                        <h5 className="text-xs font-bold text-slate-800">{session.shift} OPD</h5>
                        <button
                          type="button"
                          onClick={() => {
                            setDoctorEditError('');
                            setNewOpdSessions((sessions) => sessions.filter((item) => item.shift !== session.shift));
                          }}
                          aria-label={`Remove ${session.shift} session`}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <label className="text-[11px] font-semibold text-slate-600">
                          Start time
                          <select
                            required
                            value={session.start_time}
                            onChange={(event) => {
                              setDoctorEditError('');
                              setNewOpdSessions((sessions) => sessions.map((item, itemIndex) =>
                                itemIndex === index ? { ...item, start_time: event.target.value } : item
                              ));
                            }}
                            className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-900 outline-none focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                          >
                            {OPD_TIME_OPTIONS.map(({ value, label }) => (
                              <option key={value} value={value}>{label}</option>
                            ))}
                          </select>
                        </label>
                        <label className="text-[11px] font-semibold text-slate-600">
                          End time
                          <select
                            required
                            value={session.end_time}
                            onChange={(event) => {
                              setDoctorEditError('');
                              setNewOpdSessions((sessions) => sessions.map((item, itemIndex) =>
                                itemIndex === index ? { ...item, end_time: event.target.value } : item
                              ));
                            }}
                            className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-900 outline-none focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                          >
                            {OPD_TIME_OPTIONS.map(({ value, label }) => (
                              <option key={value} value={value}>{label}</option>
                            ))}
                          </select>
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <div className="grid gap-4 sm:grid-cols-2">
                <section className="rounded-2xl border border-slate-200 p-4">
                  <h4 className="text-sm font-extrabold text-slate-900">Weekly off days</h4>
                  <p className="mb-3 mt-1 text-xs text-slate-500">Choose days when the clinic is closed each week.</p>
                  <label htmlFor="weekly-off-day" className="sr-only">Add a weekly off day</label>
                  <select
                    id="weekly-off-day"
                    value=""
                    onChange={(event) => {
                      setDoctorEditError('');
                      const selectedDay = event.target.value;
                      if (selectedDay && !newWeeklyOffDays.includes(selectedDay)) {
                        setNewWeeklyOffDays((days) => [...days, selectedDay].sort(
                          (firstDay, secondDay) => WEEKDAYS.indexOf(firstDay) - WEEKDAYS.indexOf(secondDay)
                        ));
                      }
                    }}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-900 outline-none focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                  >
                    <option value="">Select a day to add</option>
                    {WEEKDAYS.filter((day) => !newWeeklyOffDays.includes(day)).map((day) => (
                      <option key={day} value={day}>{day}</option>
                    ))}
                  </select>
                  {newWeeklyOffDays.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {newWeeklyOffDays.map((day) => (
                        <button
                          key={day}
                          type="button"
                          onClick={() => {
                            setDoctorEditError('');
                            setNewWeeklyOffDays((days) => days.filter((offDay) => offDay !== day));
                          }}
                          aria-label={`Remove ${day} as a weekly off day`}
                          className="rounded-lg border border-blue-100 bg-blue-50 px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                        >
                          {day} ×
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-1 text-[11px] text-slate-400">No weekly off days selected.</p>
                  )}
                </section>

                <section className="rounded-2xl border border-slate-200 p-4">
                  <h4 className="text-sm font-extrabold text-slate-900">Holiday dates</h4>
                  <p className="mb-3 mt-1 text-xs text-slate-500">Add one-time dates when the clinic will be closed.</p>
                  <div className="flex gap-2">
                    <input
                      id="opd-holiday-date"
                      type="date"
                      aria-label="Holiday date"
                      min={getClinicDateString()}
                      value={newHolidayDate}
                      onChange={(event) => setNewHolidayDate(event.target.value)}
                      className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-900 outline-none focus:border-blue-400 focus:bg-white focus:ring-4 focus:ring-blue-100"
                    />
                    <button
                      type="button"
                      disabled={
                        !newHolidayDate ||
                        newHolidayDate < getClinicDateString() ||
                        newHolidayDates.includes(newHolidayDate)
                      }
                      onClick={() => {
                        if (
                          !newHolidayDate ||
                          newHolidayDate < getClinicDateString() ||
                          newHolidayDates.includes(newHolidayDate)
                        ) return;
                        setDoctorEditError('');
                        setNewHolidayDates((dates) => [...dates, newHolidayDate].sort());
                        setNewHolidayDate('');
                      }}
                      className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2.5 text-xs font-bold text-blue-700 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Add date
                    </button>
                  </div>
                  {newHolidayDates.length > 0 ? (
                    <div className="mt-2 flex max-h-24 flex-wrap gap-2 overflow-y-auto">
                      {newHolidayDates.map((holidayDate) => (
                        <button
                          key={holidayDate}
                          type="button"
                          onClick={() => {
                            setDoctorEditError('');
                            setNewHolidayDates((dates) => dates.filter((date) => date !== holidayDate));
                          }}
                          aria-label={`Remove holiday on ${new Date(`${holidayDate}T00:00:00`).toLocaleDateString()}`}
                          className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100"
                        >
                          {new Date(`${holidayDate}T00:00:00`).toLocaleDateString()} ×
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-1 text-[11px] text-slate-400">No additional holidays scheduled.</p>
                  )}
                </section>
              </div>
            </div>

            <div className="flex shrink-0 justify-end gap-2 border-t border-slate-200 bg-white px-5 py-4 sm:px-7">
              <button
                type="button"
                onClick={() => {
                  setShowDoctorEdit(false);
                  setDoctorEditError('');
                }}
                className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-600 transition hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={actionLoading}
                className="inline-flex min-w-32 items-center justify-center rounded-xl bg-blue-600 px-5 py-2.5 text-xs font-bold text-white shadow-md shadow-blue-900/15 transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {actionLoading ? 'Saving...' : 'Save changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Custom Broadcast Message when Pausing OPD */}
      {showPauseModal && (
        <div
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center z-50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pause-opd-title"
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200">
            <div className="flex justify-between items-center mb-4 pb-3 border-b border-slate-100">
              <div>
                <h3 id="pause-opd-title" className="text-lg font-black text-slate-900">Pause OPD & Broadcast Notice</h3>
                <p className="text-xs text-slate-500">This message will show on patient booking & tracking screens.</p>
              </div>
              <button
                onClick={() => setShowPauseModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Quick Presets
                </label>
                <div className="flex flex-wrap gap-1.5 mb-3">
                  {['Doctor delayed by 15 mins', 'In Surgery / Procedure', 'Lunch Break', 'Emergency Case inside Cabin'].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setBroadcastInput(preset)}
                      className="px-2.5 py-1 bg-slate-100 hover:bg-blue-50 hover:text-blue-600 rounded-lg text-[11px] font-semibold text-slate-700 border border-slate-200 transition-colors cursor-pointer"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Custom Broadcast Message *
                </label>
                <textarea
                  rows={3}
                  value={broadcastInput}
                  onChange={(e) => setBroadcastInput(e.target.value)}
                  placeholder="Enter reason for delay..."
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl p-3 text-sm text-slate-900 focus:ring-2 focus:ring-amber-500 focus:outline-hidden"
                />
              </div>
              <div className="flex items-center justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setShowPauseModal(false)}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={actionLoading || !broadcastInput.trim()}
                  onClick={() => executePauseResume('PAUSED', broadcastInput.trim())}
                  className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-md disabled:opacity-50 cursor-pointer"
                >
                  {actionLoading ? 'Pausing...' : 'Confirm & Pause OPD'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {onlineBookingPauseIntent && currentOnlineBookingShift && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          onClick={(event) => {
            if (event.target === event.currentTarget && !onlineBookingPauseUpdating) {
              setOnlineBookingPauseIntent(null);
            }
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="pause-online-bookings-title"
            aria-busy={onlineBookingPauseUpdating}
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="flex flex-col items-center text-center">
              <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${
                onlineBookingPauseIntent === 'pause'
                  ? 'bg-amber-50 text-amber-600'
                  : 'bg-emerald-50 text-emerald-600'
              }`}>
                {onlineBookingPauseIntent === 'pause'
                  ? <PauseCircle className="h-5 w-5" />
                  : <PlayCircle className="h-5 w-5" />}
              </div>
              <div className="mt-4">
                <h2 id="pause-online-bookings-title" className="text-base font-bold text-slate-900">
                  {onlineBookingPauseIntent === 'pause'
                    ? 'Pause online bookings?'
                    : 'Resume online bookings?'}
                </h2>
                <p className="mt-2 text-xs leading-5 text-slate-500">
                  {onlineBookingPauseIntent === 'pause'
                    ? `New online bookings for the ${currentOnlineBookingShift} shift today will be paused. Existing patients and counter walk-ins will not be affected.`
                    : `Patients will be able to book new online tokens for the ${currentOnlineBookingShift} shift again.`}
                </p>
              </div>
            </div>
            {onlineBookingPauseLoadError && (
              <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                {onlineBookingPauseLoadError}
              </p>
            )}
            <div className="mt-6 flex justify-center gap-3">
              <button
                type="button"
                onClick={() => setOnlineBookingPauseIntent(null)}
                disabled={onlineBookingPauseUpdating}
                className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmOnlineBookingPauseToggle()}
                disabled={onlineBookingPauseUpdating}
                className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold text-white shadow-md disabled:cursor-not-allowed disabled:opacity-50 ${
                  onlineBookingPauseIntent === 'pause'
                    ? 'bg-blue-600 hover:bg-blue-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {onlineBookingPauseUpdating && <LoaderCircle className="h-4 w-4 animate-spin" />}
                {onlineBookingPauseUpdating
                  ? onlineBookingPauseIntent === 'pause' ? 'Pausing...' : 'Resuming...'
                  : onlineBookingPauseIntent === 'pause' ? 'Yes, Pause' : 'Yes, Resume'}
              </button>
            </div>
          </section>
        </div>
      )}
      <LogoutConfirmModal
        open={showLogoutModal}
        onCancel={() => setShowLogoutModal(false)}
        onConfirm={confirmLogout}
      />
      {showQuickTokenModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="quick-token-confirmation-title"
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="flex flex-col items-center text-center">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                <Printer className="h-5 w-5" />
              </div>
              <div className="mt-4">
                <h3 id="quick-token-confirmation-title" className="text-base font-bold text-slate-900">
                  Generate a quick token?
                </h3>
                <p className="mt-2 text-xs leading-5 text-slate-500">
                  This will immediately create a token for a walk-in patient without entering patient details.
                </p>
                  {currentSlotHasEnded && (
                    <p role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-800">
                      The selected OPD shift has ended. Select an available shift to create a token.
                    </p>
                  )}
              </div>
            </div>
            <div className="mt-6 flex justify-center gap-3">
              <button
                type="button"
                onClick={() => setShowQuickTokenModal(false)}
                disabled={actionLoading}
                className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowQuickTokenModal(false);
                  void handleQuickWalkin();
                }}
                disabled={actionLoading || currentSlotHasEnded}
                className="cursor-pointer rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-md hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Yes, Generate Token
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}