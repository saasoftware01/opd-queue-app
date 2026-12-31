'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { 
  Stethoscope, 
  ArrowLeft, 
  User, 
  Phone, 
  Clock, 
  CheckCircle2, 
  SkipForward, 
  AlertCircle, 
  RefreshCw,
  ChevronRight,
  UserCheck,
  Send
} from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { Ticket, Doctor, DoctorSlot, Department } from '@/lib/types';
import { getClinicDateString, getClinicDayRange } from '@/lib/clinic-day';
import { formatDoctorSlotTiming, getPreferredDoctorSlot } from '@/lib/opd-schedule';
import { getErrorMessage } from '@/lib/error-message';
import { readPushNotificationResponse } from '@/lib/push-notification-response';
import SuccessToast from '@/app/components/SuccessToast';
import { getEstimatedWaitTime, type WaitTimeToken } from '@/lib/waitTime';

interface DoctorWithSlots extends Doctor {
  slots: DoctorSlot[];
}

export default function DoctorDashboardPage() {
  const [doctors, setDoctors] = useState<DoctorWithSlots[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>('');
  const [selectedSlotId, setSelectedSlotId] = useState<string>('');
  const currentDoctor = useMemo(
    () => doctors.find((doctor) => doctor.id === selectedDoctorId) || null,
    [doctors, selectedDoctorId]
  );
  const currentSlot = useMemo(
    () => currentDoctor?.slots.find((slot) => slot.id === selectedSlotId) || null,
    [currentDoctor, selectedSlotId]
  );

  const [queueTickets, setQueueTickets] = useState<Ticket[]>([]);
  const [completedWaitTokens, setCompletedWaitTokens] = useState<WaitTimeToken[]>([]);
  const [currentPatient, setCurrentPatient] = useState<Ticket | null>(null);
  const [waitTimeNow, setWaitTimeNow] = useState<Date | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [successMsg, setSuccessMsg] = useState<string>('');
  const [queueRealtimePaused, setQueueRealtimePaused] = useState(false);

  const [showTransferModal, setShowTransferModal] = useState<boolean>(false);
  const [targetDeptId, setTargetDeptId] = useState<string>('');

  useEffect(() => {
    const refreshWaitTime = () => setWaitTimeNow(new Date());
    refreshWaitTime();
    const interval = window.setInterval(refreshWaitTime, 60_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    async function initData() {
      try {
        const [docRes, deptRes, slotsRes] = await Promise.all([
          supabase.from('doctors').select('*, departments(*)').order('name'),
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
        const doctorRecords = (docRes.data || []).map((doctor) => ({
          ...doctor,
          slots: slotsByDoctor.get(doctor.id) || [],
        })) as DoctorWithSlots[];
        setDoctors(doctorRecords);
        setDepartments(deptRes.data || []);

        if (doctorRecords.length > 0) {
          setSelectedDoctorId(doctorRecords[0].id);
          setSelectedSlotId(getPreferredDoctorSlot(doctorRecords[0].slots)?.id || '');
        }
      } catch (err: unknown) {
        console.error('Error loading doctor data:', err);
        setErrorMsg(getErrorMessage(err, 'Failed to load doctors'));
      } finally {
        setLoading(false);
      }
    }

    initData();
  }, []);

  useEffect(() => {
    if (!currentDoctor || !currentSlot) return;
    void fetchQueue(currentDoctor.id, currentSlot.id);
  }, [currentDoctor, currentSlot]);

  async function fetchQueue(docId: string, slotId: string, showLoading = true) {
    try {
      if (showLoading) setLoading(true);
      const bookingDate = getClinicDateString();
      const [
        { data, error },
        { data: completedTokens, error: completedError },
      ] = await Promise.all([
        supabase
          .from('tickets')
          .select('*, departments(*), doctors(*)')
          .eq('doctor_id', docId)
          .eq('slot_id', slotId)
          .eq('booking_date', bookingDate)
          .in('status', ['waiting', 'in-consultation'])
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
      if (completedError) throw completedError;

      const tickets = data || [];
      setCompletedWaitTokens(completedTokens || []);
      
      const active = tickets.find(t => t.status === 'in-consultation');
      setCurrentPatient(active || null);

      const waiting = tickets.filter(t => t.status === 'waiting');
      waiting.sort((a, b) => {
        if (a.priority === 'emergency' && b.priority !== 'emergency') return -1;
        if (a.priority !== 'emergency' && b.priority === 'emergency') return 1;
        const numberDifference = a.token_number - b.token_number;
        if (numberDifference !== 0) return numberDifference;
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      });

      setQueueTickets(waiting);
    } catch (err: unknown) {
      console.error('Error fetching queue:', err);
    } finally {
      if (showLoading) setLoading(false);
    }
  }

  useEffect(() => {
    if (!currentDoctor || !currentSlot) return;

    let isActive = true;
    let fallbackRefreshInterval: number | undefined;
    let isRefreshingFallback = false;
    const doctorId = currentDoctor.id;
    const slotId = currentSlot.id;
    const refreshQueueFallback = async () => {
      if (!isActive || isRefreshingFallback) return;
      isRefreshingFallback = true;
      try {
        await fetchQueue(doctorId, slotId, false);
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
      .channel(`doctor-queue-changes-${doctorId}-${slotId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'tickets',
          filter: `slot_id=eq.${slotId}`,
        },
        () => {
          if (isActive) {
            void fetchQueue(doctorId, slotId);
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

  useEffect(() => {
    if (!currentDoctor || !currentSlot) return;

    let timeout: number;
    const scheduleNextDayRefresh = () => {
      const { end } = getClinicDayRange();
      timeout = window.setTimeout(() => {
        void fetchQueue(currentDoctor.id, currentSlot.id);
        scheduleNextDayRefresh();
      }, new Date(end).getTime() - Date.now() + 100);
    };

    scheduleNextDayRefresh();
    return () => window.clearTimeout(timeout);
  }, [currentDoctor, currentSlot]);

  const handleCallNext = async () => {
    if (!currentDoctor || !currentSlot) {
      setErrorMsg('Select a doctor shift before calling the next token.');
      return;
    }
    if (currentPatient) {
      setErrorMsg('Please complete or finish the current patient consultation first.');
      return;
    }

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
        setErrorMsg('No waiting patients in the queue.');
        return;
      }
      setCurrentPatient(nextTicket as Ticket);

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
      if (currentSlot) fetchQueue(currentDoctor.id, currentSlot.id);
    } catch (err: unknown) {
      setErrorMsg(getErrorMessage(err, 'Failed to call next patient'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleCompleteCurrent = async () => {
    if (!currentPatient || !currentDoctor) return;

    setActionLoading(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const { error } = await supabase
        .from('tickets')
        .update({
          status: 'completed',
          completed_at: new Date().toISOString()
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

      setSuccessMsg(`Completed consultation for ${currentPatient.token_code}`);
      setCurrentPatient(null);
      if (currentSlot) fetchQueue(currentDoctor.id, currentSlot.id);
    } catch (err: unknown) {
      setErrorMsg(getErrorMessage(err, 'Failed to complete consultation'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleSkipCurrent = async () => {
    if (!currentPatient || !currentDoctor) return;

    setActionLoading(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const { error } = await supabase
        .from('tickets')
        .update({
          status: 'skipped'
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

      setSuccessMsg(`Skipped token ${currentPatient.token_code}`);
      setCurrentPatient(null);
      if (currentSlot) fetchQueue(currentDoctor.id, currentSlot.id);
    } catch (err: unknown) {
      setErrorMsg(getErrorMessage(err, 'Failed to skip patient'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleTransfer = async () => {
    if (!currentPatient || !targetDeptId || !currentDoctor) return;

    setActionLoading(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const { error } = await supabase
        .from('tickets')
        .update({
          department_id: targetDeptId,
          status: 'waiting',
          doctor_id: null,
          called_at: null
        })
        .eq('id', currentPatient.id);

      if (error) throw error;

      if (currentSlot) {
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
              body: JSON.stringify({
                doctorId: currentDoctor.id,
                slotId: currentSlot.id,
                bookingDate: getClinicDateString(),
              }),
            });
            await readPushNotificationResponse(response);
          } catch (pushError: unknown) {
            console.error('Queue progress push notifications failed after transfer:', pushError);
          }
        })();
      }

      setSuccessMsg(`Successfully transferred ${currentPatient.token_code} to new department.`);
      setShowTransferModal(false);
      setTargetDeptId('');
      setCurrentPatient(null);
      if (currentSlot) fetchQueue(currentDoctor.id, currentSlot.id);
    } catch (err: unknown) {
      setErrorMsg(getErrorMessage(err, 'Failed to transfer patient'));
    } finally {
      setActionLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-between">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20 shadow-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 min-h-20 py-3 flex flex-col gap-3 sm:h-20 sm:flex-row sm:items-center sm:justify-between sm:py-0">
          <div className="flex min-w-0 items-center space-x-4">
            <Link 
              href="/" 
              className="p-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 transition-colors flex items-center gap-2 text-sm font-semibold"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Home</span>
            </Link>
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 bg-emerald-600 rounded-xl flex items-center justify-center text-white shadow-md">
                <Stethoscope className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg font-bold text-slate-900">Doctor Consultation Room</h1>
                <p className="text-xs text-slate-500 font-medium">Manage OPD queue & patient flow</p>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between space-x-3 sm:justify-end">
            <label className="text-xs font-bold text-slate-600 uppercase tracking-wider hidden sm:block">
              Select Doctor:
            </label>
            <select
              value={selectedDoctorId}
              onChange={(event) => {
                const doctor = doctors.find((item) => item.id === event.target.value);
                setSelectedDoctorId(event.target.value);
                setSelectedSlotId(doctor ? getPreferredDoctorSlot(doctor.slots)?.id || '' : '');
                if (!doctor?.slots.length) {
                  setQueueTickets([]);
                  setCompletedWaitTokens([]);
                  setCurrentPatient(null);
                }
              }}
              className="bg-slate-50 border border-slate-300 text-slate-900 text-sm font-semibold rounded-xl px-4 py-2.5 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-hidden shadow-2xs"
            >
              {doctors.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {doc.name} ({doc.room_number})
                </option>
              ))}
            </select>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full flex-grow">
        {errorMsg && (
          <div className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-medium flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-5 h-5 flex-shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button onClick={() => setErrorMsg('')} className="text-red-500 hover:text-red-700 font-bold">&times;</button>
          </div>
        )}

        {queueRealtimePaused && (
          <div className="mb-6 p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm font-medium" role="status">
            Live updates are interrupted. The queue is refreshing automatically while we reconnect.
          </div>
        )}

        <SuccessToast message={successMsg} onDismiss={() => setSuccessMsg('')} />

        {currentDoctor && currentDoctor.slots.length > 0 && (
          <div
            role="group"
            aria-label={`${currentDoctor.name} OPD shifts`}
            className="mb-6 flex max-w-full min-w-0 gap-2 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1 shadow-sm"
          >
            {currentDoctor.slots.map((slot) => (
              <button
                key={slot.id}
                type="button"
                aria-pressed={selectedSlotId === slot.id}
                onClick={() => setSelectedSlotId(slot.id)}
                className={`flex shrink-0 items-center gap-2 rounded-lg px-4 py-2.5 text-left text-sm transition-colors ${
                  selectedSlotId === slot.id
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span className="font-bold">{slot.slot_name}</span>
                <span className={selectedSlotId === slot.id ? 'text-emerald-100' : 'text-slate-500'}>
                  {formatDoctorSlotTiming(slot)}
                </span>
              </button>
            ))}
          </div>
        )}

        {currentDoctor && !currentSlot && (
          <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-800">
            Configure at least one active OPD shift for {currentDoctor.name} before managing tokens.
          </div>
        )}

        {currentDoctor && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            
            {/* Left Column: Now Serving */}
            <div className="lg:col-span-2 space-y-8">
              <div className="bg-gradient-to-r from-emerald-600 to-teal-700 rounded-2xl p-6 text-white shadow-lg flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                  <span className="bg-emerald-500/30 border border-emerald-400/40 text-emerald-100 text-xs font-bold px-3 py-1 rounded-full uppercase tracking-wider">
                    {currentDoctor.room_number}
                  </span>
                  <h2 className="text-2xl font-black mt-2">{currentDoctor.name}</h2>
                  <p className="text-emerald-100 text-sm mt-0.5">Ready for patient consultations</p>
                </div>
                <button
                  onClick={() => currentDoctor && currentSlot && fetchQueue(currentDoctor.id, currentSlot.id)}
                  className="bg-white/10 hover:bg-white/20 border border-white/20 text-white px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 transition-colors"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Refresh Queue</span>
                </button>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-8 shadow-xs">
                <div className="flex items-center justify-between mb-6 pb-4 border-b border-slate-100">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                      <UserCheck className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-bold text-slate-900">Current Consultation</h3>
                      <p className="text-xs text-slate-500">Patient currently inside the room</p>
                    </div>
                  </div>
                  {currentPatient && (
                    <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 animate-pulse">
                      In Progress
                    </span>
                  )}
                </div>

                {currentPatient ? (
                  <div className="space-y-6">
                    <div className="bg-slate-50 rounded-2xl p-6 border border-slate-200 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
                      <div className="space-y-2">
                        <div className="flex items-center space-x-3">
                          <span className="text-3xl font-black text-emerald-600 font-mono tracking-tight">
                            {currentPatient.token_code}
                          </span>
                        </div>
                        <h4 className="text-xl font-bold text-slate-900">{currentPatient.patient_name}</h4>
                        {currentPatient.phone_number && (
                          <p className="text-sm text-slate-600 flex items-center gap-1.5">
                            <Phone className="w-4 h-4 text-slate-400" />
                            <span>{currentPatient.phone_number}</span>
                          </p>
                        )}
                        {currentPatient.notes && (
                          <p className="text-xs text-slate-500 bg-white p-3 rounded-xl border border-slate-200 mt-2">
                            <span className="font-bold">Notes:</span> {currentPatient.notes}
                          </p>
                        )}
                      </div>

                                            <div className="flex flex-col sm:flex-row gap-3 w-full md:w-auto">
                        <button
                          onClick={handleCompleteCurrent}
                          disabled={actionLoading}
                          className="flex-1 md:flex-none bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-4 py-2.5 rounded-xl text-sm flex items-center justify-center gap-2 shadow-xs transition-colors disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>Complete Consultation</span>
                        </button>
                        <button
                          onClick={() => setShowTransferModal(true)}
                          disabled={actionLoading}
                          className="flex-1 md:flex-none bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 font-semibold px-4 py-2.5 rounded-xl text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                        >
                          <Send className="w-4 h-4" />
                          <span>Transfer</span>
                        </button>
                        <button
                          onClick={handleSkipCurrent}
                          disabled={actionLoading}
                          className="flex-1 md:flex-none bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold px-4 py-2.5 rounded-xl text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                        >
                          <SkipForward className="w-4 h-4" />
                          <span>Skip</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-12 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                    <User className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                    <h4 className="text-base font-bold text-slate-700">No Patient in Consultation</h4>
                    <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1 mb-5">
                      Ready to consult next patient? Click the call next button below or pick from the waiting queue.
                    </p>
                    <button
                      onClick={handleCallNext}
                      disabled={actionLoading || queueTickets.length === 0}
                      className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-6 py-3 rounded-xl text-sm shadow-md transition-all inline-flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <UserCheck className="w-4 h-4" />
                      <span>Call Next Patient</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Right Column: Waiting Queue */}
            <div className="space-y-6">
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs">
                <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-100">
                  <div className="flex items-center space-x-2">
                    <Clock className="w-5 h-5 text-emerald-600" />
                    <h3 className="text-base font-bold text-slate-900">Waiting Patients</h3>
                  </div>
                  <span className="bg-emerald-100 text-emerald-800 text-xs font-bold px-2.5 py-0.5 rounded-full">
                    {queueTickets.length} Waiting
                  </span>
                </div>

                {loading ? (
                  <div className="text-center py-8 text-slate-400 text-sm">Loading queue...</div>
                ) : queueTickets.length === 0 ? (
                  <div className="text-center py-8 text-slate-400 text-sm">
                    No waiting patients in this department.
                  </div>
                ) : (
                  <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1">
                    {queueTickets.map((t, index) => (
                      <div
                        key={t.id}
                        className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-white hover:border-emerald-300 transition-all flex items-center justify-between gap-3 shadow-2xs"
                      >
                        <div className="flex items-center space-x-3">
                          <span className="w-7 h-7 rounded-full bg-slate-200 text-slate-700 text-xs font-bold flex items-center justify-center shrink-0">
                            {index + 1}
                          </span>
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-sm text-slate-900">
                                {t.token_code}
                              </span>
                            </div>
                            <p className="text-xs text-slate-600 font-medium truncate max-w-[140px]">
                              {t.patient_name}
                            </p>
                            <p className="text-[10px] font-semibold text-slate-500">
                              Est. wait: {waitTimeNow
                                ? getEstimatedWaitTime({
                                  ticket: t,
                                  queueTokens: [...queueTickets, ...(currentPatient ? [currentPatient] : []), ...completedWaitTokens],
                                  now: waitTimeNow,
                                }) ?? '—'
                                : 'Updating...'}
                            </p>
                          </div>
                        </div>

                        {!currentPatient && index === 0 && (
                          <button
                            onClick={handleCallNext}
                            disabled={actionLoading}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white p-2 rounded-lg text-xs font-semibold shrink-0 transition-colors"
                            title="Call Patient"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

          </div>
        )}

        {/* Transfer Modal */}
        {showTransferModal && currentPatient && (
          <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200">
              <h3 className="text-lg font-bold text-slate-900 mb-2">Transfer Patient</h3>
              <p className="text-xs text-slate-500 mb-4">
                Transfer Token <span className="font-bold text-emerald-600">{currentPatient.token_code}</span> ({currentPatient.patient_name}) to another department queue.
              </p>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                    Select Target Department
                  </label>
                  <select
                    value={targetDeptId}
                    onChange={(e) => setTargetDeptId(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 text-slate-900 text-sm rounded-xl p-2.5 focus:ring-2 focus:ring-emerald-500 outline-hidden"
                  >
                    <option value="">-- Choose Department --</option>
                    {departments
                      .filter(d => d.id !== currentDoctor?.department_id)
                      .map((dept) => (
                        <option key={dept.id} value={dept.id}>
                          {dept.name} ({dept.code})
                        </option>
                      ))}
                  </select>
                </div>

                <div className="flex items-center justify-end gap-3 pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      setShowTransferModal(false);
                      setTargetDeptId('');
                    }}
                    className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleTransfer}
                    disabled={!targetDeptId || actionLoading}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-xs transition-colors disabled:opacity-50"
                  >
                    Confirm Transfer
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Footer */}
      <footer className="bg-white border-t border-slate-200 py-4">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 text-center text-xs text-slate-500 font-medium">
          MediQueue OPD Consultation &bull; Doctor Portal
          <span className="mx-2 text-slate-300">|</span>
          <Link
            href="/terms-and-conditions"
            className="text-blue-600 hover:text-blue-700 hover:underline"
          >
            Terms &amp; Conditions
          </Link>
        </div>
      </footer>
    </div>
  );
}