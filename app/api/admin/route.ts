import { getClinicDateString, getClinicDayRange } from '@/lib/clinic-day';
import { getAdminAnalytics, AdminAnalyticsValidationError } from '@/lib/server/admin-analytics';
import { authenticateAdminRequest, isAdminAuthFailure } from '@/lib/server/admin-auth';
import { normalizeIndianMobile } from '@/lib/server/whatsapp-otp';

interface DirectoryUpdatePayload {
  entity?: unknown;
  id?: unknown;
  listed?: unknown;
}

export async function GET(request: Request) {
  const auth = await authenticateAdminRequest(request);
  if (isAdminAuthFailure(auth)) return auth.response;

  const url = new URL(request.url);
  const view = url.searchParams.get('view') || 'overview';

  try {
    if (view === 'analytics') {
      try {
        const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'json';
        const result = await getAdminAnalytics(auth.admin, url.searchParams, format);
        if (format === 'csv') {
          return new Response(result.csv || '', {
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': 'attachment; filename="mediqueue-booking-payment-analytics.csv"',
              'Cache-Control': 'no-store',
            },
          });
        }
        return Response.json(result.data, { headers: { 'Cache-Control': 'no-store' } });
      } catch (error) {
        if (error instanceof AdminAnalyticsValidationError) {
          return Response.json({ error: error.message }, { status: 400 });
        }
        throw error;
      }
    }

    if (view === 'overview') {
      const { start, end } = getClinicDayRange();
      const clinicDate = getClinicDateString();
      const [
        clinics,
        doctors,
        patients,
        lifetimeTokens,
        lifetimeExpiredTokens,
        lifetimeCancelledTokens,
        bookingsToday,
        waitingToday,
        completedToday,
        recentActivity,
      ] = await Promise.all([
        auth.admin.from('clinics').select('id', { count: 'exact', head: true }),
        auth.admin.from('doctors').select('id', { count: 'exact', head: true }),
        auth.admin.from('patients').select('id', { count: 'exact', head: true }),
        auth.admin.from('tickets').select('id', { count: 'exact', head: true }),
        auth.admin
          .from('tickets')
          .select('id', { count: 'exact', head: true })
          .or(`status.eq.expired,and(booking_date.lt.${clinicDate},status.in.(waiting,skipped))`),
        auth.admin.from('tickets').select('id', { count: 'exact', head: true }).eq('status', 'cancelled'),
        auth.admin.from('tickets').select('id', { count: 'exact', head: true }).gte('created_at', start).lt('created_at', end),
        auth.admin.from('tickets').select('id', { count: 'exact', head: true }).eq('status', 'waiting').gte('created_at', start).lt('created_at', end),
        auth.admin.from('tickets').select('id', { count: 'exact', head: true }).eq('status', 'completed').gte('created_at', start).lt('created_at', end),
        auth.admin
          .from('admin_audit_logs')
          .select('id, actor_id, action, entity_type, entity_id, metadata, created_at')
          .order('created_at', { ascending: false })
          .limit(8),
      ]);

      const failedQuery = [
        ['Clinic count', clinics.error],
        ['Doctor count', doctors.error],
        ['Patient count', patients.error],
        ['Lifetime token count', lifetimeTokens.error],
        ['Lifetime expired token count', lifetimeExpiredTokens.error],
        ['Lifetime cancelled token count', lifetimeCancelledTokens.error],
        ['Today booking count', bookingsToday.error],
        ['Today waiting count', waitingToday.error],
        ['Today completed count', completedToday.error],
        ['Recent admin activity', recentActivity.error],
      ].find(([, error]) => error);

      if (failedQuery) {
        console.error(`${failedQuery[0]} query failed:`, failedQuery[1]);
        return Response.json({ error: 'Unable to load the admin overview.' }, { status: 500 });
      }

      return Response.json({
        overview: {
          clinics: clinics.count || 0,
          doctors: doctors.count || 0,
          patients: patients.count || 0,
          lifetimeTokens: lifetimeTokens.count || 0,
          lifetimeExpiredTokens: lifetimeExpiredTokens.count || 0,
          lifetimeCancelledTokens: lifetimeCancelledTokens.count || 0,
          bookingsToday: bookingsToday.count || 0,
          waitingToday: waitingToday.count || 0,
          completedToday: completedToday.count || 0,
        },
        recentActivity: recentActivity.data || [],
      });
    }

    if (view === 'clinics') {
      const [clinics, doctors, departments, feeSettings] = await Promise.all([
        auth.admin
          .from('clinics')
          .select('id, owner_id, name, type, phone, city, address, booking_fee, is_listed, created_at')
          .order('name'),
        auth.admin
          .from('doctors')
          .select('id, name, clinic_id, department_id, room_number, opd_status, is_available, is_listed, created_at')
          .order('name'),
        auth.admin.from('departments').select('id, name'),
        auth.admin
          .from('clinic_fee_settings')
          .select('clinic_id, is_free, booking_fee, currency'),
      ]);

      const failedQuery = [
        ['Clinic list', clinics.error],
        ['Doctor list', doctors.error],
        ['Department list', departments.error],
        ['Clinic booking fee settings', feeSettings.error],
      ].find(([, error]) => error);

      if (failedQuery) {
        console.error(`${failedQuery[0]} query failed:`, failedQuery[1]);
        return Response.json({ error: 'Unable to load clinics, doctors, and booking fee settings.' }, { status: 500 });
      }

      const ownerIds = [...new Set(
        (clinics.data || [])
          .map((clinic) => clinic.owner_id)
          .filter((ownerId): ownerId is string => typeof ownerId === 'string')
      )];
      const ownerAccounts = await Promise.all(ownerIds.map(async (ownerId) => {
        const { data, error } = await auth.admin.auth.admin.getUserById(ownerId);
        return { ownerId, user: data.user, error };
      }));
      const failedOwnerLookup = ownerAccounts.find(({ error }) => error);
      if (failedOwnerLookup) {
        console.error('Clinic owner contact lookup failed:', failedOwnerLookup.error);
        return Response.json({ error: 'Unable to load clinic owner contact details.' }, { status: 500 });
      }

      const ownerAccountsById = new Map(
        ownerAccounts.flatMap(({ ownerId, user }) => user ? [[ownerId, user] as const] : [])
      );
      const departmentNames = new Map((departments.data || []).map((department) => [department.id, department.name]));
      const feeSettingsByClinic = new Map((feeSettings.data || []).map((setting) => [setting.clinic_id, setting]));
      const clinicRecords = (clinics.data || []).map((clinic) => {
        const owner = clinic.owner_id ? ownerAccountsById.get(clinic.owner_id) : null;
        return {
          ...clinic,
          owner_email: owner?.email || null,
          owner_phone: normalizeIndianMobile(owner?.user_metadata?.phone)?.mobile
            ?? normalizeIndianMobile(owner?.phone)?.mobile
            ?? null,
          ...(feeSettingsByClinic.get(clinic.id) || {
            is_free: Number(clinic.booking_fee) === 0,
            booking_fee: clinic.booking_fee ?? 0,
            currency: 'INR',
          }),
          doctors: (doctors.data || [])
            .filter((doctor) => doctor.clinic_id === clinic.id)
            .map((doctor) => ({
              ...doctor,
              department_name: doctor.department_id ? departmentNames.get(doctor.department_id) || null : null,
            })),
        };
      });

      return Response.json({ clinics: clinicRecords });
    }

    if (view === 'patients') {
      const { data: patients, error } = await auth.admin
        .from('patients')
        .select('id, full_name, phone, email, account_status')
        .order('full_name');

      if (error) {
        console.error('Patient account list query failed:', error);
        return Response.json({ error: 'Unable to load patient accounts.' }, { status: 500 });
      }

      const patientRecords = patients || [];
      const { data: registrationDates, error: registrationDatesError } = patientRecords.length
        ? await auth.admin.rpc('get_patient_registration_dates', {
          p_patient_ids: patientRecords.map((patient) => patient.id),
        })
        : { data: [], error: null };

      if (registrationDatesError) {
        console.error('Patient registration date lookup failed:', registrationDatesError);
        return Response.json({ error: 'Unable to load patient registration dates.' }, { status: 500 });
      }

      const registrationDatesByPatientId = new Map(
        (registrationDates || []).map((record: { patient_id: string; registered_at: string }) => [
          record.patient_id,
          record.registered_at,
        ])
      );
      return Response.json({
        patients: patientRecords.map((patient) => ({
          ...patient,
          registered_at: registrationDatesByPatientId.get(patient.id) || null,
        })),
      });
    }

    if (view === 'audit') {
      const { data, error } = await auth.admin
        .from('admin_audit_logs')
        .select('id, actor_id, action, entity_type, entity_id, metadata, created_at')
        .order('created_at', { ascending: false })
        .limit(100);

      if (error) {
        console.error('Admin audit log query failed:', error);
        return Response.json({ error: 'Unable to load the admin audit log.' }, { status: 500 });
      }

      return Response.json({ audit: data || [] });
    }

    return Response.json({ error: 'Unknown admin view.' }, { status: 400 });
  } catch (error) {
    console.error('Admin data request failed:', error);
    return Response.json({ error: 'An unexpected error occurred while loading admin data.' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const auth = await authenticateAdminRequest(request);
  if (isAdminAuthFailure(auth)) return auth.response;

  let body: DirectoryUpdatePayload;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }

  const { entity, id, listed } = body;
  if (
    (entity !== 'clinic' && entity !== 'doctor')
    || typeof id !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    || typeof listed !== 'boolean'
  ) {
    return Response.json({ error: 'A valid directory listing update is required.' }, { status: 400 });
  }

  try {
    const table = entity === 'clinic' ? 'clinics' : 'doctors';
    const { data, error } = await auth.admin
      .from(table)
      .update({ is_listed: listed })
      .eq('id', id)
      .select('id')
      .maybeSingle();

    if (error) {
      console.error('Directory visibility update failed:', error);
      return Response.json({ error: 'Unable to update directory visibility.' }, { status: 500 });
    }
    if (!data) {
      return Response.json({ error: 'The clinic or doctor could not be found.' }, { status: 404 });
    }

    const { error: auditError } = await auth.admin.from('admin_audit_logs').insert({
      actor_id: auth.user.id,
      action: 'directory_visibility_updated',
      entity_type: entity,
      entity_id: id,
      metadata: { listed },
    });

    if (auditError) {
      console.error('Directory visibility audit insert failed:', auditError);
      return Response.json({
        error: 'Directory visibility was updated, but the audit event could not be recorded.',
      }, { status: 500 });
    }

    return Response.json({ success: true, listed });
  } catch (error) {
    console.error('Admin directory update failed:', error);
    return Response.json({ error: 'An unexpected error occurred while updating directory visibility.' }, { status: 500 });
  }
}
