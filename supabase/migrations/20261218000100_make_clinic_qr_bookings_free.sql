create or replace function public.book_patient_token_or_quote_fee(
  p_patient_user_id uuid,
  p_clinic_id text,
  p_doctor_id uuid,
  p_department_id uuid,
  p_slot_id uuid,
  p_booking_date date,
  p_patient_name text,
  p_phone_number text,
  p_patient_age integer,
  p_patient_gender text,
  p_booking_source text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings public.platform_settings%rowtype;
  v_balance integer;
  v_phone_suffix text;
  v_referral_code text;
  v_existing_token text;
  v_free_reason text;
  v_daily_booking_count integer;
  v_normalized_phone text;
  v_ticket public.tickets%rowtype;
begin
  if p_booking_source is null or p_booking_source not in ('patient_online', 'clinic_qr_walkin') then
    raise exception 'Unsupported self-service booking source';
  end if;

  if not exists (
    select 1
    from public.doctor_slots as slot
    where slot.id = p_slot_id
      and slot.doctor_id = p_doctor_id
      and slot.is_active
  ) then
    raise exception 'The selected OPD slot is not active for this doctor';
  end if;

  select settings.*
  into v_settings
  from public.platform_settings as settings
  order by settings.id
  limit 1
  for share;

  if not found then
    raise exception 'Platform settings are not configured';
  end if;

  select patient.free_tokens_balance
  into v_balance
  from public.patients as patient
  where patient.id = p_patient_user_id
  for update;

  if not found then
    v_phone_suffix := pg_catalog.right(
      '0000' || pg_catalog.regexp_replace(p_phone_number, '[^0-9]', '', 'g'),
      4
    );

    loop
      v_referral_code := v_phone_suffix || pg_catalog.upper(
        pg_catalog.substr(
          pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
          1,
          6
        )
      );

      insert into public.patients (id, referral_code)
      values (p_patient_user_id, v_referral_code)
      on conflict do nothing;

      exit when found;

      select patient.free_tokens_balance
      into v_balance
      from public.patients as patient
      where patient.id = p_patient_user_id
      for update;

      exit when found;
    end loop;

    select patient.free_tokens_balance
    into v_balance
    from public.patients as patient
    where patient.id = p_patient_user_id
    for update;
  end if;

  v_normalized_phone := nullif(
    pg_catalog.regexp_replace(coalesce(p_phone_number, ''), '[^0-9]', '', 'g'),
    ''
  );

  select ticket.token_code
  into v_existing_token
  from public.tickets as ticket
  where ticket.doctor_id = p_doctor_id
    and ticket.slot_id = p_slot_id
    and ticket.booking_date = p_booking_date
    and ticket.status in ('waiting', 'in-consultation')
    and (
      ticket.patient_user_id = p_patient_user_id
      or (
        v_normalized_phone is not null
        and ticket.phone_number is not null
        and pg_catalog.regexp_replace(ticket.phone_number, '[^0-9]', '', 'g')
          = v_normalized_phone
      )
    )
  limit 1;

  if found then
    return pg_catalog.jsonb_build_object(
      'mode', 'duplicate',
      'token_code', v_existing_token
    );
  end if;

  select pg_catalog.count(*)::integer
  into v_daily_booking_count
  from public.tickets as ticket
  where ticket.booking_date = p_booking_date
    and ticket.booking_source in ('patient_online', 'clinic_qr_walkin')
    and (
      ticket.patient_user_id = p_patient_user_id
      or (
        v_normalized_phone is not null
        and ticket.phone_number is not null
        and pg_catalog.regexp_replace(ticket.phone_number, '[^0-9]', '', 'g')
          = v_normalized_phone
      )
    );

  if v_daily_booking_count >= 2 then
    return pg_catalog.jsonb_build_object('mode', 'daily_limit');
  end if;

  if p_booking_source = 'clinic_qr_walkin' then
    v_free_reason := 'clinic_qr_walkin';
  elsif v_settings.is_globally_free then
    v_free_reason := 'global';
  elsif v_balance > 0 then
    update public.patients as patient
    set free_tokens_balance = patient.free_tokens_balance - 1
    where patient.id = p_patient_user_id
      and patient.free_tokens_balance > 0;
    v_free_reason := 'free_token';
  else
    return pg_catalog.jsonb_build_object(
      'mode', 'payment',
      'platform_fee', v_settings.platform_fee
    );
  end if;

  v_ticket := pg_catalog.jsonb_populate_record(
    null::public.tickets,
    pg_catalog.jsonb_build_object('clinic_id', p_clinic_id)
  );

  insert into public.tickets (
    clinic_id,
    doctor_id,
    department_id,
    slot_id,
    booking_date,
    booking_source,
    patient_user_id,
    token_number,
    token_code,
    patient_name,
    phone_number,
    patient_age,
    patient_gender,
    priority,
    status,
    notes,
    booking_fee_paid
  )
  values (
    v_ticket.clinic_id,
    p_doctor_id,
    p_department_id,
    p_slot_id,
    p_booking_date,
    p_booking_source,
    p_patient_user_id,
    0,
    '',
    p_patient_name,
    p_phone_number,
    p_patient_age,
    p_patient_gender,
    'normal',
    'waiting',
    '[Online Self-Booked Token]',
    0
  )
  returning * into v_ticket;

  return pg_catalog.jsonb_build_object(
    'mode', 'free',
    'free_reason', v_free_reason,
    'ticket', pg_catalog.to_jsonb(v_ticket)
  );
end;
$$;

revoke all on function public.book_patient_token_or_quote_fee(
  uuid, text, uuid, uuid, uuid, date, text, text, integer, text, text
) from public, anon, authenticated;
grant execute on function public.book_patient_token_or_quote_fee(
  uuid, text, uuid, uuid, uuid, date, text, text, integer, text, text
) to service_role;

notify pgrst, 'reload schema';
