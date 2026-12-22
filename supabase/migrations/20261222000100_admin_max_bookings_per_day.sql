alter table public.platform_settings
  add column if not exists max_bookings_per_day integer not null default 2;

update public.platform_settings
set max_bookings_per_day = 2
where max_bookings_per_day is null;

alter table public.platform_settings
  alter column max_bookings_per_day set default 2,
  alter column max_bookings_per_day set not null;

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'platform_settings_max_bookings_per_day_check'
      and conrelid = 'public.platform_settings'::regclass
  ) then
    alter table public.platform_settings
      add constraint platform_settings_max_bookings_per_day_check
      check (max_bookings_per_day between 1 and 50);
  end if;
end
$$;

insert into public.platform_settings (id)
select gen_random_uuid()
where not exists (select 1 from public.platform_settings);

alter table public.platform_settings enable row level security;
revoke all on table public.platform_settings from public, anon, authenticated;
grant all on table public.platform_settings to service_role;

create or replace function public.get_max_self_service_bookings_per_day()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select settings.max_bookings_per_day
      from public.platform_settings as settings
      order by settings.id
      limit 1
    ),
    2
  )::integer;
$$;

revoke all on function public.get_max_self_service_bookings_per_day()
  from public, anon, authenticated;
grant execute on function public.get_max_self_service_bookings_per_day()
  to service_role;

drop function if exists public.count_patient_daily_self_service_bookings(uuid, text, date, uuid);

create function public.count_patient_daily_self_service_bookings(
  p_patient_user_id uuid,
  p_phone_number text,
  p_booking_date date,
  p_booking_payment_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with input as (
    select
      case
        when digits.value ~ '^[6-9][0-9]{9}$' then digits.value
        when digits.value ~ '^91[6-9][0-9]{9}$' then pg_catalog.right(digits.value, 10)
        else null
      end as normalized_phone
    from (
      select pg_catalog.regexp_replace(coalesce(p_phone_number, ''), '[^0-9]', '', 'g') as value
    ) as digits
  ), hashed_input as (
    select
      input.normalized_phone,
      case
        when input.normalized_phone is not null then pg_catalog.encode(
          extensions.digest(input.normalized_phone, 'sha256'),
          'hex'
        )
        else null
      end as phone_hash
    from input
  ), daily_count as (
    select pg_catalog.count(*)::integer as booking_count
    from public.tickets as ticket
    cross join hashed_input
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
          hashed_input.phone_hash is not null
          and ticket.phone_hash = hashed_input.phone_hash
        )
        or (
          hashed_input.normalized_phone is not null
          and ticket.phone_number is not null
          and pg_catalog.regexp_replace(ticket.phone_number, '[^0-9]', '', 'g')
            in (
              hashed_input.normalized_phone,
              '91' || hashed_input.normalized_phone
            )
        )
      )
  )
  select pg_catalog.jsonb_build_object(
    'booking_count',
    daily_count.booking_count,
    'max_bookings_per_day',
    public.get_max_self_service_bookings_per_day()
  )
  from daily_count;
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
  v_daily_booking_limit integer;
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
    v_daily_booking_limit := public.get_max_self_service_bookings_per_day();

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

    if v_daily_booking_count >= v_daily_booking_limit then
      raise exception using
        errcode = '23514',
        message = pg_catalog.format(
          'Daily online booking limit reached (maximum %s bookings per day). Please visit or call the clinic reception desk for additional bookings.',
          v_daily_booking_limit
        );
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.prevent_duplicate_active_patient_booking()
  from public, anon, authenticated;

create or replace function public.enforce_phone_hash_daily_booking_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_daily_count integer;
  v_daily_booking_limit integer;
begin
  if new.booking_source not in ('patient_online', 'clinic_qr_walkin')
    or new.phone_hash is null
    or new.booking_date is null then
    return new;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'patient-phone-hash:' || new.phone_hash || ':' || new.booking_date::text,
      0
    )
  );

  v_daily_booking_limit := public.get_max_self_service_bookings_per_day();

  select pg_catalog.count(*)::integer
  into v_daily_count
  from public.tickets as ticket
  where ticket.booking_date = new.booking_date
    and ticket.booking_source in ('patient_online', 'clinic_qr_walkin')
    and ticket.phone_hash = new.phone_hash;

  if v_daily_count >= v_daily_booking_limit then
    raise exception using
      errcode = '23514',
      message = pg_catalog.format(
        'Daily online booking limit reached (maximum %s bookings per day). Please visit or call the clinic reception desk for additional bookings.',
        v_daily_booking_limit
      );
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_phone_hash_daily_booking_limit()
  from public, anon, authenticated;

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
  v_daily_booking_limit integer;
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

  v_daily_booking_limit := public.get_max_self_service_bookings_per_day();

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

  if v_daily_booking_count >= v_daily_booking_limit then
    return pg_catalog.jsonb_build_object(
      'mode', 'daily_limit',
      'max_bookings_per_day', v_daily_booking_limit
    );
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
