'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase/client';
import { establishAppSession } from '@/lib/auth-session-client';
import { getErrorMessage } from '@/lib/error-message';
import {
  isValidIndianMobileNumber,
  MOBILE_NUMBER_ERROR_MESSAGE,
  sanitizeMobileNumberInput,
} from '@/lib/mobile-number';
import { isValidPassword, PASSWORD_PATTERN, PASSWORD_REQUIREMENT } from '@/lib/password-policy';
import {
  formatLegacyOpdTiming,
  OPD_SESSION_SHIFTS,
  OPD_SHIFTS,
  OPD_TIME_OPTIONS,
  type OpdSession,
  type OpdSessionShift,
} from '@/lib/opd-schedule';
import IndianCityField from '@/app/components/IndianCityField';
import PasswordInput from '@/app/components/PasswordInput';
import { getCanonicalIndianCity } from '@/lib/indian-cities';
import { Building2, Stethoscope, ArrowLeft, AlertCircle, ArrowRight } from 'lucide-react';
import SuccessToast from '@/app/components/SuccessToast';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export default function RegisterClinicPage() {
  const router = useRouter();

  const [clinicName, setClinicName] = useState('');
  const [clinicCity, setClinicCity] = useState('');
  const [clinicAddress, setClinicAddress] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [roomNumber, setRoomNumber] = useState('Room 1');
  const [orgType, setOrgType] = useState<'SOLO_CLINIC' | 'HOSPITAL'>('SOLO_CLINIC');
  const [consultationFee, setConsultationFee] = useState('500');
  const [opdSessions, setOpdSessions] = useState<OpdSession[]>([
    { shift: 'Morning', start_time: '10:00', end_time: '13:30' },
  ]);
  
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [ownerOtp, setOwnerOtp] = useState('');
  const [ownerOtpSent, setOwnerOtpSent] = useState(false);
  const [ownerOtpPhone, setOwnerOtpPhone] = useState('');
  const [ownerOtpCooldownSeconds, setOwnerOtpCooldownSeconds] = useState(0);
  const [phone, setPhone] = useState('');

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  useEffect(() => {
    if (ownerOtpCooldownSeconds <= 0) return;
    const timer = window.setTimeout(
      () => setOwnerOtpCooldownSeconds((seconds) => Math.max(0, seconds - 1)),
      1000
    );
    return () => window.clearTimeout(timer);
  }, [ownerOtpCooldownSeconds]);

  const requestOwnerOtp = async (mobile: string) => {
    const response = await fetch('/api/auth/whatsapp/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phoneNumber: mobile,
        purpose: 'registration',
        audience: 'clinic',
        email: email.trim(),
      }),
    });
    const result: unknown = await response.json();
    const resultRecord = isRecord(result) ? result : null;
    const resendAfterSeconds = typeof resultRecord?.resendAfterSeconds === 'number'
      ? Math.max(1, Math.ceil(resultRecord.resendAfterSeconds))
      : typeof resultRecord?.retryAfterSeconds === 'number'
        ? Math.max(1, Math.ceil(resultRecord.retryAfterSeconds))
        : 60;

    if (!response.ok) {
      setOwnerOtpCooldownSeconds(resendAfterSeconds);
      throw new Error(
        typeof resultRecord?.error === 'string'
          ? resultRecord.error
          : 'Unable to send a verification code. Please try again.'
      );
    }

    setOwnerOtpSent(true);
    setOwnerOtpPhone(mobile);
    setOwnerOtp('');
    setOwnerOtpCooldownSeconds(resendAfterSeconds);
    setSuccessMsg(`A WhatsApp verification code was sent to +91 ${mobile}.`);
  };

  const handleOwnerOtpResend = async () => {
    const mobile = sanitizeMobileNumberInput(ownerPhone);
    if (!isValidIndianMobileNumber(mobile)) {
      setErrorMsg(MOBILE_NUMBER_ERROR_MESSAGE);
      return;
    }

    setLoading(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      await requestOwnerOtp(mobile);
    } catch (error: unknown) {
      setErrorMsg(getErrorMessage(error, 'Unable to resend the verification code.'));
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setErrorMsg('Enter a valid email address.');
      return;
    }
    if (!isValidPassword(password)) {
      setErrorMsg(PASSWORD_REQUIREMENT);
      return;
    }

    let city: string | null;
    try {
      city = await getCanonicalIndianCity(clinicCity);
    } catch (error: unknown) {
      console.error('Loading Indian city data for clinic registration failed:', error);
      setErrorMsg('Unable to load Indian city suggestions. Please try again.');
      return;
    }
    if (!city) {
      setErrorMsg('Select a city from the Indian city suggestions.');
      return;
    }
    const ownerMobile = sanitizeMobileNumberInput(ownerPhone);
    if (!isValidIndianMobileNumber(ownerMobile)) {
      setErrorMsg(MOBILE_NUMBER_ERROR_MESSAGE);
      return;
    }
    const clinicMobile = sanitizeMobileNumberInput(phone);
    if (phone && !isValidIndianMobileNumber(clinicMobile)) {
      setErrorMsg(MOBILE_NUMBER_ERROR_MESSAGE);
      return;
    }
    if (opdSessions.length === 0) {
      setErrorMsg('Configure at least one OPD shift to register your clinic.');
      return;
    }
    if (opdSessions.some((session) => session.start_time >= session.end_time)) {
      setErrorMsg('Each OPD shift must end after it starts.');
      return;
    }
    setLoading(true);
    setErrorMsg('');
    setSuccessMsg('');
    setClinicCity(city);

    try {
      if (!ownerOtpSent) {
        await requestOwnerOtp(ownerMobile);
        return;
      }
      if (ownerOtpPhone !== ownerMobile) {
        throw new Error('Request a new verification code for the account owner mobile number.');
      }
      if (!/^\d{6}$/.test(ownerOtp.trim())) {
        throw new Error('Enter the 6-digit WhatsApp verification code.');
      }

      const verifyResponse = await fetch('/api/auth/whatsapp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purpose: 'registration',
          audience: 'clinic',
          phoneNumber: ownerMobile,
          otpCode: ownerOtp.trim(),
        }),
      });
      const verifyResult: unknown = await verifyResponse.json();
      const verifyRecord = isRecord(verifyResult) ? verifyResult : null;
      if (!verifyResponse.ok) {
        throw new Error(
          typeof verifyRecord?.error === 'string'
            ? verifyRecord.error
            : 'Unable to verify the account owner mobile number.'
        );
      }
      setOwnerOtpSent(false);
      setOwnerOtpPhone('');
      setOwnerOtp('');

      // 1. Attempt Sign Up
      const { data: authData, error: authError } = await supabase.auth.signUp({
        email: email.trim(),
        password: password,
        options: {
          data: {
            account_type: 'clinic_owner',
            phone: ownerMobile,
          },
        },
      });

      // Handle duplicate email error
      if (authError) {
        if (
          authError.message.toLowerCase().includes('already registered') ||
          authError.message.toLowerCase().includes('user already exists')
        ) {
          throw new Error('This email is already registered. Please log in or use a different email address.');
        }
        throw authError;
      }

      // Supabase returns an empty identities array if user exists with email confirmations on
      if (authData.user && authData.user.identities && authData.user.identities.length === 0) {
        throw new Error('This email is already registered. Please log in or use a different email address.');
      }

      if (!authData.user) {
        throw new Error('Failed to create account. Please try again.');
      }
      const userId = authData.user.id;

      // 2. Create the Clinic/Hospital record
      const { data: clinicData, error: clinicError } = await supabase
        .from('clinics')
        .insert([
          {
            owner_id: userId,
            name: clinicName.trim(),
            type: orgType,
            phone: clinicMobile || null,
            city,
            address: clinicAddress.trim(),
          },
        ])
        .select()
        .single();

      if (clinicError) throw clinicError;

      // 3. Create Default Department
      const { data: deptData, error: deptError } = await supabase
        .from('departments')
        .insert([
          {
            clinic_id: clinicData.id,
            name: orgType === 'HOSPITAL' ? 'General Medicine' : 'General OPD',
            code: 'GEN',
          },
        ])
        .select()
        .single();

      if (deptError) throw deptError;

      // 4. Create Initial Doctor Profile
      const formattedDocName = doctorName.trim().startsWith('Dr.') 
        ? doctorName.trim() 
        : `Dr. ${doctorName.trim()}`;
      const sortedOpdSessions = [...opdSessions].sort(
        (first, second) => OPD_SHIFTS.indexOf(first.shift) - OPD_SHIFTS.indexOf(second.shift)
      );

      const { data: docData, error: docError } = await supabase
        .from('doctors')
        .insert([
          {
            clinic_id: clinicData.id,
            department_id: deptData.id,
            name: formattedDocName,
            room_number: roomNumber.trim(),
            clinic_name: clinicName.trim(),
            consultation_fee: Number(consultationFee) || 500,
            opd_shift: sortedOpdSessions[0].shift,
            opd_timing: formatLegacyOpdTiming(sortedOpdSessions),
            opd_sessions: sortedOpdSessions,
          },
        ])
        .select()
        .single();

      if (docError) throw docError;

      if (!authData.session?.access_token) {
        throw new Error('Clinic account created. Verify your email and sign in to continue.');
      }
      const appSession = await establishAppSession(authData.session.access_token);
      if (appSession.role !== 'reception') {
        throw new Error('The new clinic account could not be verified as a receptionist account.');
      }

      setSuccessMsg('Registration successful! Redirecting to your workspace...');
      
      // 5. Intelligent Routing
      setTimeout(() => {
        if (orgType === 'SOLO_CLINIC') {
          router.replace(`/reception?doctor_id=${docData.id}`);
        } else {
          router.replace('/reception');
        }
      }, 1200);

    } catch (err: unknown) {
      console.error('Registration failed:', err);
      setErrorMsg(getErrorMessage(err, 'Failed to complete registration.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <Link 
          href="/login" 
          onClick={() => {
            setClinicName('');
            setDoctorName('');
            setEmail('');
            setPassword('');
            setErrorMsg('');
          }}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-slate-900 transition-colors mb-4"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Login</span>
        </Link>
        <div className="flex items-center gap-3 transition-all duration-200">
          <div className="w-12 h-12 rounded-2xl bg-blue-600 flex items-center justify-center text-white shadow-md transition-all">
            {orgType === 'SOLO_CLINIC' ? (
              <Stethoscope className="w-6 h-6 transition-transform duration-200" />
            ) : (
              <Building2 className="w-6 h-6 transition-transform duration-200" />
            )}
          </div>
          <div>
            <h2 className="text-2xl font-black text-slate-900 tracking-tight">
              {orgType === 'SOLO_CLINIC' ? 'Register Your Clinic' : 'Register Hospital'}
            </h2>
            <p className="text-xs text-slate-500">
              {orgType === 'SOLO_CLINIC'
                ? 'Instant single-doctor OPD token desk'
                : 'Multi-doctor OPD queue & triage system'}
            </p>
          </div>
        </div>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-xl">
        <div className="bg-white py-8 px-6 shadow-xl rounded-3xl border border-slate-200 sm:px-10">
          
          {errorMsg && (
            <div className="mb-6 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
                <span>{errorMsg}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {errorMsg.includes('already registered') && (
                  <Link 
                    href="/login" 
                    onClick={() => {
                      setClinicName('');
                      setDoctorName('');
                      setEmail('');
                      setPassword('');
                      setErrorMsg('');
                    }}
                    className="px-2.5 py-1 bg-white border border-rose-300 rounded-lg text-rose-700 font-bold hover:bg-rose-100 transition-colors"
                  >
                    Go to Login →
                  </Link>
                )}
                <button
                  type="button"
                  onClick={() => setErrorMsg('')}
                  className="p-1 text-rose-400 hover:text-rose-700 transition-colors cursor-pointer"
                  title="Dismiss"
                >
                  ✕
                </button>
              </div>
            </div>
          )}

          <SuccessToast message={successMsg} onDismiss={() => setSuccessMsg('')} />

          <form onSubmit={handleRegister} className="space-y-6">
            
            {/* Organization Type Selector */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase mb-2">
                Select Facility Type
              </label>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setOrgType('SOLO_CLINIC')}
                  className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                    orgType === 'SOLO_CLINIC'
                      ? 'border-blue-600 bg-blue-50/50 ring-2 ring-blue-500/20'
                      : 'border-slate-200 hover:border-slate-300 bg-slate-50'
                  }`}
                >
                  <div className="font-bold text-xs text-slate-900">Solo Practice / Clinic</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Single practitioner, instant queue</div>
                </button>

                <button
                  type="button"
                  onClick={() => setOrgType('HOSPITAL')}
                  className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                    orgType === 'HOSPITAL'
                      ? 'border-blue-600 bg-blue-50/50 ring-2 ring-blue-500/20'
                      : 'border-slate-200 hover:border-slate-300 bg-slate-50'
                  }`}
                >
                  <div className="font-bold text-xs text-slate-900">Hospital / Center</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Multi-department & doctors</div>
                </button>
              </div>
            </div>

            {/* Facility & Doctor Details */}
            <div className="space-y-4">
              <h3 className="text-xs font-black text-slate-400 uppercase tracking-wider pb-1 border-b">
                1. {orgType === 'HOSPITAL' ? 'Hospital Details' : 'Clinic Details'}
              </h3>
              
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase">
                  {orgType === 'HOSPITAL' ? 'Hospital Name *' : 'Clinic / Practice Name *'}
                </label>
                <input
                  type="text"
                  required
                  autoComplete="off"
                  value={clinicName}
                  onChange={(e) => setClinicName(e.target.value)}
                  placeholder={orgType === 'HOSPITAL' ? 'e.g. City Life Multispeciality Hospital' : 'e.g. City Dental & Health Clinic'}
                  className="mt-1 w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase">
                    City *
                  </label>
                  <IndianCityField
                    id="registration-city"
                    value={clinicCity}
                    onChange={setClinicCity}
                    className="mt-1 w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">Choose a city from the suggestions.</p>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase">
                    Clinic / Hospital Address *
                  </label>
                  <input
                    type="text"
                    required
                    autoComplete="street-address"
                    value={clinicAddress}
                    onChange={(e) => setClinicAddress(e.target.value)}
                    placeholder="Street, area, building"
                    className="mt-1 w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase">
                    {orgType === 'HOSPITAL' ? 'Lead / Senior Doctor Name *' : 'Doctor Name *'}
                  </label>
                  <input
                    type="text"
                    required
                    autoComplete="off"
                    value={doctorName}
                    onChange={(e) => setDoctorName(e.target.value)}
                    placeholder="e.g. Dr. Robert Chen"
                    className="mt-1 w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase">
                    Cabin / Room Label
                  </label>
                  <input
                    type="text"
                    value={roomNumber}
                    onChange={(e) => setRoomNumber(e.target.value)}
                    placeholder="e.g. Room 101 or Cabin A"
                    className="mt-1 w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase">
                    Fee (₹)
                  </label>
                  <input
                    type="number"
                    value={consultationFee}
                    onChange={(e) => setConsultationFee(e.target.value)}
                    className="mt-1 w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <section className="rounded-xl border border-slate-200 bg-slate-50 p-4 sm:col-span-2">
                  <div className="mb-3">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">OPD Schedule</h4>
                    <p className="mt-1 text-[11px] text-slate-500">Add Morning, Evening, or both shifts.</p>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {OPD_SESSION_SHIFTS.map((shift) => {
                      const isAdded = opdSessions.some((session) => session.shift === shift);
                      return (
                        <button
                          key={shift}
                          type="button"
                          disabled={isAdded}
                          onClick={() => {
                            const defaultTimes: Record<OpdSessionShift, [string, string]> = {
                              Morning: ['10:00', '13:30'],
                              Evening: ['17:00', '20:30'],
                            };
                            const [start_time, end_time] = defaultTimes[shift];
                            setOpdSessions((sessions) => [...sessions, { shift, start_time, end_time }]
                              .sort((first, second) => OPD_SHIFTS.indexOf(first.shift) - OPD_SHIFTS.indexOf(second.shift)));
                            setErrorMsg('');
                          }}
                          className="rounded-lg border border-blue-200 bg-white px-3 py-2 text-[11px] font-bold text-blue-700 shadow-sm transition hover:border-blue-300 hover:bg-blue-50 disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
                        >
                          {isAdded ? `${shift} added` : `+ Add ${shift}`}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-3 space-y-3">
                    {opdSessions.map((session, index) => (
                      <div key={session.shift} className="rounded-lg border border-slate-200 bg-white p-3">
                        <div className="mb-2 flex items-center justify-between">
                          <h5 className="text-xs font-bold text-slate-800">{session.shift} Shift</h5>
                          <button
                            type="button"
                            onClick={() => {
                              setOpdSessions((sessions) => sessions.filter((item) => item.shift !== session.shift));
                              setErrorMsg('');
                            }}
                            aria-label={`Remove ${session.shift} shift`}
                            className="text-[11px] font-semibold text-rose-600 hover:text-rose-700"
                          >
                            Remove
                          </button>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          {([
                            ['start_time', 'Start time'],
                            ['end_time', 'End time'],
                          ] as const).map(([field, label]) => (
                            <label key={field} className="text-[11px] font-semibold text-slate-600">
                              {label}
                              <select
                                required
                                value={session[field]}
                                onChange={(event) => {
                                  setOpdSessions((sessions) => sessions.map((item, itemIndex) =>
                                    itemIndex === index
                                      ? { ...item, [field]: event.target.value }
                                      : item
                                  ));
                                  setErrorMsg('');
                                }}
                                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-semibold text-slate-900 focus:border-blue-400 focus:bg-white"
                              >
                                {OPD_TIME_OPTIONS.map(({ value, label: timeLabel }) => (
                                  <option key={value} value={value}>{timeLabel}</option>
                                ))}
                              </select>
                            </label>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            </div>

            {/* Login Account Details */}
            <div className="space-y-4 pt-2">
              <h3 className="text-xs font-black text-slate-400 uppercase tracking-wider pb-1 border-b">
                2. Admin / Reception Login Credentials
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase">
                    Email Address *
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setOwnerOtpSent(false);
                      setOwnerOtpPhone('');
                      setOwnerOtp('');
                      setSuccessMsg('');
                      if (errorMsg) setErrorMsg('');
                    }}
                    placeholder="admin@clinic.com"
                    className="mt-1 w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase">
                    Password *
                  </label>
                  <PasswordInput
                    required
                    minLength={8}
                    pattern={PASSWORD_PATTERN}
                    title={PASSWORD_REQUIREMENT}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Create a strong password"
                    className="mt-1 w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  />
                  <p className="mt-1 text-[10px] leading-4 text-slate-500">{PASSWORD_REQUIREMENT}</p>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase">
                  Account Owner Mobile Number *
                </label>
                <input
                  type="tel"
                  required
                  maxLength={10}
                  inputMode="numeric"
                  autoComplete="tel-national"
                  value={ownerPhone}
                  onChange={(event) => {
                    setOwnerPhone(sanitizeMobileNumberInput(event.target.value));
                    setOwnerOtpSent(false);
                    setOwnerOtpPhone('');
                    setOwnerOtp('');
                    setSuccessMsg('');
                    if (errorMsg) setErrorMsg('');
                  }}
                  placeholder="10-digit mobile number"
                  className="mt-1 w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
                <p className="mt-1 text-[10px] leading-4 text-slate-500">
                  Used to verify your clinic account and reset its password.
                </p>
                {ownerOtpSent && (
                  <div className="mt-3 space-y-2">
                    <label htmlFor="clinic-owner-otp" className="block text-xs font-bold text-slate-700 uppercase">
                      WhatsApp Verification Code *
                    </label>
                    <input
                      id="clinic-owner-otp"
                      type="text"
                      required
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={ownerOtp}
                      onChange={(event) => setOwnerOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Enter 6-digit code"
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm tracking-[0.3em] text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                    />
                    <button
                      type="button"
                      onClick={() => void handleOwnerOtpResend()}
                      disabled={loading || ownerOtpCooldownSeconds > 0}
                      className="text-xs font-semibold text-blue-600 hover:text-blue-700 hover:underline disabled:cursor-not-allowed disabled:text-slate-400 disabled:no-underline"
                    >
                      {ownerOtpCooldownSeconds > 0
                        ? `Resend code in ${ownerOtpCooldownSeconds}s`
                        : 'Resend verification code'}
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase">
                  Reception Contact Phone (Optional)
                </label>
                <input
                  type="tel"
                  maxLength={10}
                  inputMode="numeric"
                  value={phone}
                  onChange={(e) => setPhone(sanitizeMobileNumberInput(e.target.value))}
                  placeholder="10-digit mobile number"
                  className="mt-1 w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 py-3.5 px-4 border border-transparent rounded-2xl shadow-md text-sm font-black text-white bg-blue-600 hover:bg-blue-700 focus:outline-hidden disabled:opacity-50 transition-all cursor-pointer"
            >
              <span>
                {loading
                  ? 'Please wait...'
                  : ownerOtpSent ? 'Verify & Launch Dashboard' : 'Verify Mobile & Continue'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="mt-6 text-center text-xs text-slate-500">
            Already registered?{' '}
            <Link 
              href="/login" 
              onClick={() => {
                setClinicName('');
                setDoctorName('');
                setEmail('');
                setPassword('');
                setErrorMsg('');
              }}
              className="font-bold text-blue-600 hover:underline"
            >
              Log in here
            </Link>
            <span className="mx-2 text-slate-300">|</span>
            <Link
              href="/terms-and-conditions"
              className="font-bold text-blue-600 hover:underline"
            >
              Terms &amp; Conditions
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}