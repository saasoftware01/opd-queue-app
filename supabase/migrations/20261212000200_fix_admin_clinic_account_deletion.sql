create or replace function public.admin_delete_account(
  p_account_type text,
  p_account_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id uuid;
  v_clinic_ids text[];
  v_doctor_ids uuid[];
  v_department_ids uuid[];
begin
  if p_account_type = 'patient' then
    if p_account_id = p_actor_id then
      return pg_catalog.jsonb_build_object('result', 'cannot_delete_admin_account');
    end if;

    perform 1
    from public.patients as patient
    where patient.id = p_account_id
    for update;

    if not found then
      return pg_catalog.jsonb_build_object('result', 'not_found');
    end if;

    delete from public.tickets as ticket
    where ticket.patient_user_id = p_account_id
      or ticket.booking_payment_id in (
        select payment.id
        from public.clinic_booking_payments as payment
        where payment.patient_user_id = p_account_id
      );

    delete from public.clinic_booking_payments as payment
    where payment.patient_user_id = p_account_id;

    delete from auth.users as auth_user
    where auth_user.id = p_account_id;

    if not found then
      raise exception 'Patient auth account was not deleted';
    end if;
  elsif p_account_type = 'clinic' then
    select clinic.owner_id
    into v_owner_id
    from public.clinics as clinic
    where clinic.id = p_account_id
    for update;

    if not found then
      return pg_catalog.jsonb_build_object('result', 'not_found');
    end if;

    if v_owner_id is null then
      raise exception 'Clinic account does not have an owner';
    end if;

    if v_owner_id = p_actor_id then
      return pg_catalog.jsonb_build_object('result', 'cannot_delete_admin_account');
    end if;

    select pg_catalog.array_agg(clinic.id::text)
    into v_clinic_ids
    from public.clinics as clinic
    where clinic.owner_id = v_owner_id;

    select
      pg_catalog.array_agg(distinct doctor.id),
      pg_catalog.array_agg(distinct doctor.department_id)
    into v_doctor_ids, v_department_ids
    from public.doctors as doctor
    where doctor.clinic_id::text = any(v_clinic_ids);

    delete from public.tickets as ticket
    where ticket.patient_user_id = v_owner_id
      or ticket.clinic_id::text = any(v_clinic_ids)
      or ticket.doctor_id = any(v_doctor_ids)
      or ticket.department_id = any(v_department_ids)
      or ticket.booking_payment_id in (
        select payment.id
        from public.clinic_booking_payments as payment
        where payment.patient_user_id = v_owner_id
          or payment.clinic_id = any(v_clinic_ids)
      );

    delete from public.clinic_booking_payments as payment
    where payment.patient_user_id = v_owner_id
      or payment.clinic_id = any(v_clinic_ids);

    delete from public.clinic_fee_settings as fee_setting
    where fee_setting.clinic_id = any(v_clinic_ids);

    delete from public.doctors as doctor
    where doctor.id = any(v_doctor_ids);

    delete from public.departments as department
    where department.id = any(v_department_ids)
      and not exists (
        select 1
        from public.doctors as doctor
        where doctor.department_id = department.id
      );

    delete from public.clinics as clinic
    where clinic.owner_id = v_owner_id;

    delete from auth.users as auth_user
    where auth_user.id = v_owner_id;
  else
    return pg_catalog.jsonb_build_object('result', 'not_found');
  end if;

  insert into public.admin_audit_logs (
    actor_id,
    action,
    entity_type,
    entity_id
  )
  values (
    p_actor_id,
    'account_deleted',
    p_account_type,
    p_account_id
  );

  return pg_catalog.jsonb_build_object('result', 'deleted');
end;
$$;

revoke all on function public.admin_delete_account(text, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.admin_delete_account(text, uuid, uuid)
  to service_role;

notify pgrst, 'reload schema';
