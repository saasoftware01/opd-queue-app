'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  LoaderCircle,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Ticket,
  UserRound,
} from 'lucide-react';

type QueueStatus = 'waiting' | 'in-consultation' | 'completed' | 'skipped' | 'cancelled' | 'expired';
type RequestedStatus = 'waiting' | 'in_progress' | 'completed' | 'skipped' | 'cancelled';
type LiveOpsAction =
  | 'force_token_status'
  | 'requeue_skipped_token'
  | 'release_stuck_cabin'
  | 'pause_opd'
  | 'resume_opd'
  | 'pause_online_bookings'
  | 'resume_online_bookings';

interface Clinic {
  id: string;
  name: string;
}

interface Doctor {
  id: string;
  clinic_id: string;
  name: string;
  room_number: string | null;
  opd_status: 'LIVE' | 'PAUSED' | null;
}

interface Shift {
  id: string;
  doctor_id: string;
  slot_name: string;
  start_time: string;
  end_time: string;
}

interface LiveTicket {
  id: string;
  token_number: number;
  token_code: string;
  patient_name: string;
  phone_number: string | null;
  status: QueueStatus;
  booking_payment_status: string | null;
  booking_fee_paid: number | null;
}

interface AuditEntry {
  id: string;
  admin: string;
  action: string;
  target_type: string;
  target_id: string;
  target_label: string;
  old_state: Record<string, unknown>;
  new_state: Record<string, unknown>;
  reason: string;
  created_at: string;
}

interface LiveSnapshot {
  doctor: Pick<Doctor, 'id' | 'name' | 'opd_status'>;
  tickets: LiveTicket[];
  summary: {
    waiting: number;
    inCabin: number;
    completed: number;
    skipped: number;
  };
  onlineBookingsPaused: boolean;
  audit: AuditEntry[];
}

interface PendingAction {
  action: LiveOpsAction;
  title: string;
  detail: string;
  targetId: string;
  requestedStatus?: RequestedStatus;
}

const requestedStatuses: { value: RequestedStatus; label: string }[] = [
  { value: 'waiting', label: 'Waiting' },
  { value: 'in_progress', label: 'In Cabin' },
  { value: 'completed', label: 'Completed' },
  { value: 'skipped', label: 'Skipped' },
  { value: 'cancelled', label: 'Cancelled' },
];

function clinicToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
}

function statusText(status: string) {
  if (status === 'in-consultation' || status === 'in_progress') return 'In Cabin';
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function displayState(state: Record<string, unknown>) {
  const stateValue = state.status ?? state.opd_status ?? state.paused;
  if (typeof stateValue === 'boolean') return stateValue ? 'Paused' : 'Resumed';
  if (typeof stateValue === 'string') return statusText(stateValue);
  return '—';
}

async function readResponse(response: Response) {
  const payload: unknown = await response.json();
  if (!response.ok) {
    const message = typeof payload === 'object' && payload !== null && 'error' in payload
      && typeof payload.error === 'string'
      ? payload.error
      : 'Unable to complete the Live Ops request.';
    throw new Error(message);
  }
  return payload as Record<string, unknown>;
}

export default function LiveOpsPanel({ accessToken }: { accessToken: string }) {
  const [clinics, setClinics] = useState<Clinic[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [clinicId, setClinicId] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [shiftId, setShiftId] = useState('');
  const [visitDate, setVisitDate] = useState(clinicToday);
  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null);
  const [loadingDirectory, setLoadingDirectory] = useState(true);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [reason, setReason] = useState('');
  const [requestedStatus, setRequestedStatus] = useState<RequestedStatus>('waiting');
  const latestRequest = useRef(0);

  const clinicDoctors = useMemo(
    () => doctors.filter((doctor) => doctor.clinic_id === clinicId),
    [doctors, clinicId]
  );
  const doctorShifts = useMemo(
    () => shifts.filter((shift) => shift.doctor_id === doctorId),
    [shifts, doctorId]
  );
  const currentDoctor = clinicDoctors.find((doctor) => doctor.id === doctorId) || null;
  const currentShift = doctorShifts.find((shift) => shift.id === shiftId) || null;

  const loadSnapshotFor = useCallback(async (
    scope: { clinicId: string; doctorId: string; shiftId: string; visitDate: string },
    showLoading = true
  ) => {
    if (!scope.clinicId || !scope.doctorId || !scope.shiftId || !scope.visitDate) return;
    const requestId = ++latestRequest.current;
    if (showLoading) setLoadingSnapshot(true);
    try {
      const params = new URLSearchParams({
        clinic_id: scope.clinicId,
        doctor_id: scope.doctorId,
        slot_id: scope.shiftId,
        visit_date: scope.visitDate,
      });
      const result = await readResponse(await fetch(`/api/admin/live-ops?${params}`, {
        headers: { authorization: `Bearer ${accessToken}` },
        cache: 'no-store',
      }));
      if (requestId === latestRequest.current) setSnapshot(result as unknown as LiveSnapshot);
    } catch (loadError) {
      if (requestId === latestRequest.current) {
        setError(loadError instanceof Error ? loadError.message : 'Unable to load this live queue.');
      }
    } finally {
      if (requestId === latestRequest.current && showLoading) setLoadingSnapshot(false);
    }
  }, [accessToken]);

  const loadSnapshot = useCallback(
    (showLoading = true) => loadSnapshotFor({ clinicId, doctorId, shiftId, visitDate }, showLoading),
    [clinicId, doctorId, shiftId, visitDate, loadSnapshotFor]
  );

  useEffect(() => {
    let active = true;
    async function loadDirectory() {
      try {
        const result = await readResponse(await fetch('/api/admin/live-ops?view=directory', {
          headers: { authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
        }));
        if (!active) return;
        const directoryClinics = result.clinics as Clinic[];
        const directoryDoctors = result.doctors as Doctor[];
        const directoryShifts = result.shifts as Shift[];
        setClinics(directoryClinics);
        setDoctors(directoryDoctors);
        setShifts(directoryShifts);
        const firstClinic = directoryClinics[0];
        const firstDoctor = directoryDoctors.find((doctor) => doctor.clinic_id === firstClinic?.id);
        const firstShift = directoryShifts.find((shift) => shift.doctor_id === firstDoctor?.id);
        if (firstClinic) setClinicId(firstClinic.id);
        if (firstDoctor) setDoctorId(firstDoctor.id);
        if (firstShift) setShiftId(firstShift.id);
        if (firstClinic && firstDoctor && firstShift) {
          void loadSnapshotFor({
            clinicId: firstClinic.id,
            doctorId: firstDoctor.id,
            shiftId: firstShift.id,
            visitDate,
          });
        }
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Unable to load clinics and doctors.');
      } finally {
        if (active) setLoadingDirectory(false);
      }
    }
    void loadDirectory();
    return () => { active = false; };
  }, [accessToken, loadSnapshotFor, visitDate]);

  const hasSnapshot = Boolean(snapshot);
  useEffect(() => {
    if (!hasSnapshot) return;
    if (!clinicId || !doctorId || !shiftId || !visitDate) return;
    const refreshInterval = window.setInterval(() => void loadSnapshot(false), 10000);
    return () => window.clearInterval(refreshInterval);
  }, [clinicId, doctorId, shiftId, visitDate, hasSnapshot, loadSnapshot]);

  function openAction(action: PendingAction) {
    setError('');
    setMessage('');
    setReason('');
    setPendingAction(action);
  }

  function clearSnapshot() {
    latestRequest.current += 1;
    setSnapshot(null);
    setLoadingSnapshot(false);
  }

  async function submitAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingAction || !currentDoctor || !currentShift || reason.trim().length < 3) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      await readResponse(await fetch('/api/admin/live-ops', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          action: pendingAction.action,
          target_id: pendingAction.targetId,
          clinic_id: clinicId,
          doctor_id: doctorId,
          slot_id: shiftId,
          shift: currentShift.slot_name,
          visit_date: visitDate,
          requested_status: pendingAction.requestedStatus,
          reason: reason.trim(),
        }),
      }));
      setPendingAction(null);
      setMessage('The override was applied and recorded in the audit log.');
      await loadSnapshot();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to apply this override.');
    } finally {
      setSaving(false);
    }
  }

  function requestTokenStatus(ticket: LiveTicket, status: RequestedStatus) {
    openAction({
      action: 'force_token_status',
      targetId: ticket.id,
      requestedStatus: status,
      title: `Change Token ${ticket.token_code} to ${statusText(status)}`,
      detail: `${ticket.patient_name} · currently ${statusText(ticket.status)}`,
    });
  }

  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm font-semibold text-blue-700">Operational support</p>
        <h2 className="mt-1 text-2xl font-bold tracking-tight">Support / Live Ops</h2>
        <p className="mt-1 text-sm text-slate-500">Inspect a live shift queue and make reasoned, auditable corrections.</p>
      </div>

      <section className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-xs font-semibold text-slate-600">
          Clinic
          <select value={clinicId} onChange={(event) => {
            const nextClinicId = event.target.value;
            const nextDoctor = doctors.find((doctor) => doctor.clinic_id === nextClinicId);
            const nextShiftId = shifts.find((shift) => shift.doctor_id === nextDoctor?.id)?.id || '';
            setError('');
            setMessage('');
            clearSnapshot();
            setClinicId(nextClinicId);
            setDoctorId(nextDoctor?.id || '');
            setShiftId(nextShiftId);
            if (nextDoctor && nextShiftId) {
              void loadSnapshotFor({ clinicId: nextClinicId, doctorId: nextDoctor.id, shiftId: nextShiftId, visitDate });
            }
          }} disabled={loadingDirectory || !clinics.length}
            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-slate-800 outline-none focus:border-blue-400">
            {clinics.map((clinic) => <option key={clinic.id} value={clinic.id}>{clinic.name}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-600">
          Doctor
          <select value={doctorId} onChange={(event) => {
            const nextDoctorId = event.target.value;
            const nextShiftId = shifts.find((shift) => shift.doctor_id === nextDoctorId)?.id || '';
            setError('');
            setMessage('');
            clearSnapshot();
            setDoctorId(nextDoctorId);
            setShiftId(nextShiftId);
            if (nextShiftId) void loadSnapshotFor({ clinicId, doctorId: nextDoctorId, shiftId: nextShiftId, visitDate });
          }} disabled={!clinicDoctors.length}
            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-slate-800 outline-none focus:border-blue-400">
            {clinicDoctors.map((doctor) => <option key={doctor.id} value={doctor.id}>{doctor.name}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-600">
          Date
          <input type="date" value={visitDate} onChange={(event) => {
            setError('');
            setMessage('');
            clearSnapshot();
            setVisitDate(event.target.value);
            if (clinicId && doctorId && shiftId && event.target.value) {
              void loadSnapshotFor({ clinicId, doctorId, shiftId, visitDate: event.target.value });
            }
          }}
            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-slate-800 outline-none focus:border-blue-400" />
        </label>
        <label className="text-xs font-semibold text-slate-600">
          Shift
          <select value={shiftId} onChange={(event) => {
            setError('');
            setMessage('');
            clearSnapshot();
            setShiftId(event.target.value);
            if (clinicId && doctorId && event.target.value) {
              void loadSnapshotFor({ clinicId, doctorId, shiftId: event.target.value, visitDate });
            }
          }} disabled={!doctorShifts.length}
            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-slate-800 outline-none focus:border-blue-400">
            {doctorShifts.map((shift) => <option key={shift.id} value={shift.id}>{shift.slot_name}</option>)}
          </select>
        </label>
      </section>
      <div className="flex justify-end">
        <button type="button" onClick={() => void loadSnapshot()} disabled={!currentDoctor || !currentShift || loadingSnapshot}
          className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
          {loadingSnapshot ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Load live queue
        </button>
      </div>

      {error && <p role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}
      {message && <p role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{message}</p>}
      {loadingDirectory && <p role="status" className="flex items-center gap-2 text-sm text-slate-500"><LoaderCircle className="h-4 w-4 animate-spin" />Loading clinic directory…</p>}

      {!loadingDirectory && !clinics.length && (
        <p className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-500">No clinics are available to manage.</p>
      )}
      {!loadingDirectory && currentDoctor && !doctorShifts.length && (
        <p className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-500">No active shifts are configured for this doctor.</p>
      )}

      {currentDoctor && currentShift && visitDate && (
        <>
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="font-bold">{currentDoctor.name} · {currentShift.slot_name}</h3>
                <p className="mt-1 text-xs text-slate-500">{visitDate} · {currentDoctor.room_number || 'Room not set'}</p>
              </div>
              <button type="button" onClick={() => void loadSnapshot()} disabled={loadingSnapshot}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                <RefreshCw className={`h-3.5 w-3.5 ${loadingSnapshot ? 'animate-spin' : ''}`} />Refresh
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <SummaryCard label="Waiting" value={snapshot?.summary.waiting} icon={Clock3} />
              <SummaryCard label="In Cabin" value={snapshot?.summary.inCabin} icon={UserRound} />
              <SummaryCard label="Completed" value={snapshot?.summary.completed} icon={CheckCircle2} />
              <SummaryCard label="Skipped" value={snapshot?.summary.skipped} icon={Ticket} />
              <SummaryCard label="OPD Status" value={snapshot?.doctor.opd_status || currentDoctor.opd_status || 'Unknown'} />
              <SummaryCard label="Online Bookings Status" value={snapshot ? snapshot.onlineBookingsPaused ? 'Paused' : 'Open' : '—'} />
            </div>
            <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
              <button type="button" onClick={() => openAction({
                action: snapshot?.doctor.opd_status === 'PAUSED' ? 'resume_opd' : 'pause_opd',
                targetId: doctorId,
                title: snapshot?.doctor.opd_status === 'PAUSED' ? 'Resume OPD' : 'Pause OPD',
                detail: `${currentDoctor.name} · ${currentShift.slot_name}`,
              })} disabled={!snapshot}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50">
                {snapshot?.doctor.opd_status === 'PAUSED' ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                {snapshot?.doctor.opd_status === 'PAUSED' ? 'Resume OPD' : 'Pause OPD'}
              </button>
              <button type="button" onClick={() => openAction({
                action: snapshot?.onlineBookingsPaused ? 'resume_online_bookings' : 'pause_online_bookings',
                targetId: `${clinicId}:${doctorId}:${visitDate}:${currentShift.slot_name}`,
                title: snapshot?.onlineBookingsPaused ? 'Resume online bookings' : 'Pause online bookings',
                detail: `${currentDoctor.name} · ${currentShift.slot_name} · ${visitDate}`,
              })} disabled={!snapshot || !['Morning', 'Evening'].includes(currentShift.slot_name)}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50">
                {snapshot?.onlineBookingsPaused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                {snapshot?.onlineBookingsPaused ? 'Resume online bookings' : 'Pause online bookings'}
              </button>
              <p className="self-center text-xs text-slate-400">OPD pause is doctor-wide in the current reception data model.</p>
            </div>
          </section>

          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-100 px-5 py-4">
              <h3 className="font-bold">Live queue</h3>
              <p className="mt-1 text-xs text-slate-500">Patient and payment details are read-only. Queue refreshes every 10 seconds.</p>
            </div>
            {loadingSnapshot && !snapshot ? (
              <p className="flex items-center justify-center gap-2 p-8 text-sm text-slate-500"><LoaderCircle className="h-4 w-4 animate-spin" />Loading shift queue…</p>
            ) : !snapshot?.tickets.length ? (
              <p className="p-8 text-center text-sm text-slate-500">No tokens exist for this doctor, date, and shift.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[940px] text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <tr><th className="px-4 py-3">Token</th><th className="px-4 py-3">Patient</th><th className="px-4 py-3">Phone</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Booking payment</th><th className="px-4 py-3">Override</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {snapshot.tickets.map((ticket) => (
                      <tr key={ticket.id} className="align-top">
                        <td className="whitespace-nowrap px-4 py-3 font-semibold text-slate-800">{ticket.token_code || ticket.token_number}</td>
                        <td className="px-4 py-3 text-slate-700">{ticket.patient_name}</td>
                        <td className="whitespace-nowrap px-4 py-3 text-slate-600">{ticket.phone_number || '—'}</td>
                        <td className="px-4 py-3"><span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">{statusText(ticket.status)}</span></td>
                        <td className="px-4 py-3 text-slate-600">
                          {ticket.booking_payment_status || 'Not applicable'}
                          {ticket.booking_fee_paid !== null && <span className="ml-1 text-xs text-slate-400">₹{Number(ticket.booking_fee_paid).toFixed(2)}</span>}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <select aria-label={`New status for token ${ticket.token_code}`} value={requestedStatus}
                              onChange={(event) => setRequestedStatus(event.target.value as RequestedStatus)}
                              className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700">
                              {requestedStatuses.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                            </select>
                            <button type="button" onClick={() => requestTokenStatus(ticket, requestedStatus)}
                              className="rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700">Change</button>
                            {ticket.status === 'skipped' && <button type="button" onClick={() => openAction({
                              action: 'requeue_skipped_token', targetId: ticket.id,
                              title: `Re-queue Token ${ticket.token_code}`, detail: ticket.patient_name,
                            })} className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100">Re-queue</button>}
                            {ticket.status === 'in-consultation' && <button type="button" onClick={() => openAction({
                              action: 'release_stuck_cabin', targetId: ticket.id,
                              title: `Release Token ${ticket.token_code} from cabin`, detail: `${ticket.patient_name} will return to waiting.`,
                            })} className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100">Release cabin</button>}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-100 px-5 py-4">
              <h3 className="font-bold">Recent Live Ops audit</h3>
              <p className="mt-1 text-xs text-slate-500">Latest 50 overrides for this doctor and date.</p>
            </div>
            {!snapshot?.audit.length ? (
              <p className="p-6 text-center text-sm text-slate-500">No Live Ops overrides recorded for this selection.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <tr><th className="px-4 py-3">Timestamp</th><th className="px-4 py-3">Admin</th><th className="px-4 py-3">Action / target</th><th className="px-4 py-3">Old → new</th><th className="px-4 py-3">Reason</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {snapshot.audit.map((entry) => (
                      <tr key={entry.id} className="align-top">
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">{new Date(entry.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
                        <td className="px-4 py-3 text-xs text-slate-600">{entry.admin}</td>
                        <td className="px-4 py-3"><span className="font-semibold text-slate-700">{entry.action.replaceAll('_', ' ')}</span><span className="mt-0.5 block text-xs text-slate-400">{entry.target_label}</span></td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">{displayState(entry.old_state)} → {displayState(entry.new_state)}</td>
                        <td className="max-w-xs px-4 py-3 text-xs text-slate-600">{entry.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {pendingAction && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-4" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="live-ops-confirm-title" className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700"><ShieldAlert className="h-5 w-5" /></span>
              <div>
                <h3 id="live-ops-confirm-title" className="font-bold text-slate-900">{pendingAction.title}</h3>
                <p className="mt-1 text-sm text-slate-500">{pendingAction.detail}</p>
              </div>
            </div>
            <form onSubmit={(event) => void submitAction(event)} className="mt-5">
              <label htmlFor="live-ops-reason" className="block text-sm font-semibold text-slate-700">Reason for override <span className="text-rose-600">*</span></label>
              <textarea id="live-ops-reason" required minLength={3} maxLength={500} rows={3} value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Briefly describe the reported issue and resolution."
                className="mt-1.5 w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800 outline-none focus:border-blue-400" />
              <p className="mt-1 text-right text-xs text-slate-400">{reason.trim().length}/500 · required for audit</p>
              <div className="mt-5 flex justify-end gap-2">
                <button type="button" disabled={saving} onClick={() => setPendingAction(null)}
                  className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
                <button type="submit" disabled={saving || reason.trim().length < 3}
                  className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
                  {saving && <LoaderCircle className="h-4 w-4 animate-spin" />}Confirm override
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}

function SummaryCard({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value?: string | number | null;
  icon?: typeof Clock3;
}) {
  return (
    <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
        {label}{Icon && <Icon className="h-3.5 w-3.5 text-slate-400" />}
      </div>
      <p className="mt-1.5 text-lg font-bold text-slate-800">{value ?? '—'}</p>
    </div>
  );
}
