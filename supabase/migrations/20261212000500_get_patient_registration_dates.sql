create or replace function public.get_patient_registration_dates(p_patient_ids uuid[])
returns table (patient_id uuid, registered_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select patient.id, auth_user.created_at
  from public.patients as patient
  join auth.users as auth_user on auth_user.id = patient.id
  where patient.id = any(coalesce(p_patient_ids, array[]::uuid[]));
$$;

revoke all on function public.get_patient_registration_dates(uuid[])
  from public, anon, authenticated;
grant execute on function public.get_patient_registration_dates(uuid[])
  to service_role;
