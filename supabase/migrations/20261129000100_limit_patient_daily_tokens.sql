alter table public.tickets
  add column if not exists booking_source text;

update public.tickets
set booking_source = case
  when patient_user_id is not null or booking_payment_id is not null then 'patient_online'
  else 'reception_walkin'
end
where booking_source is null;

alter table public.tickets
  alter column booking_source set default 'patient_online',
  alter column booking_source set not null;

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'tickets_booking_source_check'
      and conrelid = 'public.tickets'::regclass
  ) then
    alter table public.tickets
      add constraint tickets_booking_source_check
      check (booking_source in ('patient_online', 'clinic_qr_walkin', 'reception_walkin'));
  end if;
end
$$;

alter table public.clinic_booking_payments
  add column if not exists booking_source text;

update public.clinic_booking_payments
set booking_source = 'patient_online'
where booking_source is null;

alter table public.clinic_booking_payments
  alter column booking_source set default 'patient_online',
  alter column booking_source set not null;

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'clinic_booking_payments_booking_source_check'
      and conrelid = 'public.clinic_booking_payments'::regclass
  ) then
    alter table public.clinic_booking_payments
      add constraint clinic_booking_payments_booking_source_check
      check (booking_source in ('patient_online', 'clinic_qr_walkin'));
  end if;
end
$$;

create or replace function public.count_patient_daily_self_service_bookings(
  p_patient_user_id uuid,
  p_phone_number text,
  p_booking_date date,
  p_booking_payment_id uuid
)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  with input as (
    select nullif(
      pg_catalog.regexp_replace(coalesce(p_phone_number, ''), '[^0-9]', '', 'g'),
      ''
    ) as normalized_phone
  )
  select pg_catalog.count(*)::integer
  from public.tickets as ticket
  cross join input
  where ticket.booking_date = p_booking_date
    and ticket.booking_source in ('patient_online', 'clinic_qr_walkin')
    and (
      p_booking_payment_id is null
      or ticket.booking_payment_id is distinct from p_booking_payment_id
    )
    and (
      (
        p_patient_user_id is not null
        and ticket.patient_user_id = p_patient_user_id
      )
      or (
        input.normalized_phone is not null
        and ticket.phone_number is not null
        and pg_catalog.regexp_replace(ticket.phone_number, '[^0-9]', '', 'g')
          = input.normalized_phone
      )
    );
$$;

revoke all on function public.count_patient_daily_self_service_bookings(uuid, text, date, uuid)
  from public, anon, authenticated;
grant execute on function public.count_patient_daily_self_service_bookings(uuid, text, date, uuid)
  to service_role;

create or replace function public.prevent_duplicate_active_patient_booking()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing_token text;
  v_daily_booking_count integer;
  v_normalized_phone text;
  v_lock_key bigint;
  v_check_daily_limit boolean;
begin
  if new.booking_source = 'reception_walkin' then
    return new;
  end if;

  if new.booking_source not in ('patient_online', 'clinic_qr_walkin') then
    raise exception 'Unsupported token booking source';
  end if;

  v_normalized_phone := nullif(
    pg_catalog.regexp_replace(coalesce(new.phone_number, ''), '[^0-9]', '', 'g'),
    ''
  );
  if new.patient_user_id is null and v_normalized_phone is null then
    raise exception 'A patient account or mobile number is required for online booking';
  end if;
  if new.doctor_id is null or new.slot_id is null or new.booking_date is null then
    raise exception 'A doctor, OPD shift, and booking date are required for online booking';
  end if;

  if tg_op = 'UPDATE' then
    if old.booking_source is distinct from new.booking_source then
      raise exception 'A token booking source cannot be changed';
    end if;

    if old.status in ('waiting', 'in-consultation')
      and new.status in ('waiting', 'in-consultation')
      and new.doctor_id is not distinct from old.doctor_id
      and new.slot_id is not distinct from old.slot_id
      and new.booking_date is not distinct from old.booking_date
      and new.patient_user_id is not distinct from old.patient_user_id
      and new.phone_number is not distinct from old.phone_number then
      return new;
    end if;

    v_check_daily_limit :=
      new.booking_date is distinct from old.booking_date
      or new.patient_user_id is distinct from old.patient_user_id
      or new.phone_number is distinct from old.phone_number;
  else
    v_check_daily_limit := true;
  end if;

  for v_lock_key in
    select identity_locks.lock_key
    from (
      select pg_catalog.hashtextextended(
        'patient-user:' || new.patient_user_id::text || ':' || new.booking_date::text,
        0
      ) as lock_key
      where new.patient_user_id is not null
      union
      select pg_catalog.hashtextextended(
        'patient-phone:' || v_normalized_phone || ':' || new.booking_date::text,
        0
      ) as lock_key
      where v_normalized_phone is not null
    ) as identity_locks
    order by identity_locks.lock_key
  loop
    perform pg_catalog.pg_advisory_xact_lock(v_lock_key);
  end loop;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(new.doctor_id::text || ':' || new.booking_date::text, 0)
  );

  if new.status in ('waiting', 'in-consultation') then
    select ticket.token_code
    into v_existing_token
    from public.tickets as ticket
    where ticket.id is distinct from new.id
      and ticket.doctor_id = new.doctor_id
      and ticket.slot_id = new.slot_id
      and ticket.booking_date = new.booking_date
      and ticket.status in ('waiting', 'in-consultation')
      and (
        (
          new.patient_user_id is not null
          and ticket.patient_user_id = new.patient_user_id
        )
        or (
          v_normalized_phone is not null
          and ticket.phone_number is not null
          and pg_catalog.regexp_replace(ticket.phone_number, '[^0-9]', '', 'g')
            = v_normalized_phone
        )
      )
      and (
        new.booking_payment_id is null
        or ticket.booking_payment_id is distinct from new.booking_payment_id
      )
    limit 1;

    if found then
      raise exception using
        errcode = '23505',
        message = 'You already have an active token for this doctor''s shift.';
    end if;
  end if;

  if v_check_daily_limit then
    select pg_catalog.count(*)::integer
    into v_daily_booking_count
    from public.tickets as ticket
    where ticket.id is distinct from new.id
      and ticket.booking_date = new.booking_date
      and ticket.booking_source in ('patient_online', 'clinic_qr_walkin')
      and (
        (
          new.patient_user_id is not null
          and ticket.patient_user_id = new.patient_user_id
        )
        or (
          v_normalized_phone is not null
          and ticket.phone_number is not null
          and pg_catalog.regexp_replace(ticket.phone_number, '[^0-9]', '', 'g')
            = v_normalized_phone
        )
      );

    if v_daily_booking_count >= 2 then
      raise exception using
        errcode = '23514',
        message = 'Daily online booking limit reached (maximum 2 bookings per day). Please visit or call the clinic reception desk for additional bookings.';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.prevent_duplicate_active_patient_booking()
  from public, anon, authenticated;

drop trigger if exists prevent_duplicate_active_patient_booking_trigger on public.tickets;
create trigger prevent_duplicate_active_patient_booking_trigger
before insert or update on public.tickets
for each row execute function public.prevent_duplicate_active_patient_booking();

create or replace function public.enforce_ticket_booking_source()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment_source text;
begin
  if tg_op = 'UPDATE' and new.booking_source is distinct from old.booking_source then
    raise exception 'A token booking source cannot be changed';
  end if;

  if new.booking_payment_id is not null then
    select payment.booking_source
    into v_payment_source
    from public.clinic_booking_payments as payment
    where payment.id = new.booking_payment_id;

    if not found or v_payment_source is distinct from new.booking_source then
      raise exception 'The ticket booking source does not match its payment';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_ticket_booking_source()
  from public, anon, authenticated;

drop trigger if exists enforce_ticket_booking_source_trigger on public.tickets;
create trigger enforce_ticket_booking_source_trigger
before insert or update on public.tickets
for each row execute function public.enforce_ticket_booking_source();

drop function if exists public.book_patient_token_or_quote_fee(
  uuid, text, uuid, uuid, uuid, date, text, text, integer, text
);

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

  if v_settings.is_globally_free then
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

create or replace function public.cancel_patient_ticket(
  p_ticket_id uuid,
  p_patient_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ticket public.tickets%rowtype;
  v_slot_start time;
  v_clinic_now timestamp without time zone;
  v_current_seconds integer;
  v_start_seconds integer;
begin
  select ticket.*
  into v_ticket
  from public.tickets as ticket
  where ticket.id = p_ticket_id
    and ticket.patient_user_id = p_patient_user_id
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('result', 'not_found');
  end if;

  if v_ticket.status <> 'waiting' then
    return pg_catalog.jsonb_build_object('result', 'not_waiting');
  end if;

  v_clinic_now := pg_catalog.timezone('Asia/Kolkata', pg_catalog.now());
  if v_ticket.booking_date = v_clinic_now::date then
    select slot.start_time
    into v_slot_start
    from public.doctor_slots as slot
    where slot.id = v_ticket.slot_id
      and slot.doctor_id = v_ticket.doctor_id;

    if not found then
      return pg_catalog.jsonb_build_object('result', 'slot_unavailable');
    end if;

    v_current_seconds :=
      extract(hour from v_clinic_now)::integer * 3600
      + extract(minute from v_clinic_now)::integer * 60
      + floor(extract(second from v_clinic_now))::integer;
    v_start_seconds :=
      extract(hour from v_slot_start)::integer * 3600
      + extract(minute from v_slot_start)::integer * 60
      + floor(extract(second from v_slot_start))::integer;

    if v_current_seconds >= v_start_seconds - 1800 then
      return pg_catalog.jsonb_build_object('result', 'cutoff');
    end if;
  end if;

  update public.tickets
  set status = 'cancelled',
      notes = pg_catalog.concat_ws(
        E'\n',
        nullif(v_ticket.notes, ''),
        '[Cancelled by Patient Online]'
      )
  where id = v_ticket.id;

  return pg_catalog.jsonb_build_object('result', 'cancelled');
end;
$$;

revoke all on function public.cancel_patient_ticket(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.cancel_patient_ticket(uuid, uuid)
  to service_role;

notify pgrst, 'reload schema';
