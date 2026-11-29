create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_cron;

alter table public.patients
  add column if not exists full_name text,
  add column if not exists phone text,
  add column if not exists email text,
  add column if not exists account_status text not null default 'active',
  add column if not exists scheduled_purge_at timestamptz;

with contact_data as (
  select
    patient.id,
    auth_user.email,
    coalesce(
      nullif(auth_user.raw_user_meta_data ->> 'full_name', ''),
      'Patient'
    ) as full_name,
    case
      when normalized.digits ~ '^[6-9][0-9]{9}$' then normalized.digits
      when normalized.digits ~ '^91[6-9][0-9]{9}$' then pg_catalog.right(normalized.digits, 10)
      else null
    end as normalized_phone
  from public.patients as patient
  join auth.users as auth_user on auth_user.id = patient.id
  cross join lateral (
    select pg_catalog.regexp_replace(
      coalesce(nullif(auth_user.phone, ''), auth_user.raw_user_meta_data ->> 'phone', ''),
      '[^0-9]',
      '',
      'g'
    ) as digits
  ) as normalized
), ranked_contacts as (
  select
    contact_data.*,
    pg_catalog.count(*) over (partition by contact_data.normalized_phone) as phone_count
  from contact_data
  where contact_data.normalized_phone is not null
)
update public.patients as patient
set full_name = coalesce(patient.full_name, contact_data.full_name),
    email = coalesce(patient.email, contact_data.email),
    phone = coalesce(
      patient.phone,
      case when ranked_contacts.phone_count = 1 then ranked_contacts.normalized_phone end
    )
from contact_data
left join ranked_contacts on ranked_contacts.id = contact_data.id
where patient.id = contact_data.id;

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'patients_account_status_check'
      and conrelid = 'public.patients'::regclass
  ) then
    alter table public.patients
      add constraint patients_account_status_check
      check (account_status in ('active', 'pending_deletion', 'anonymized'));
  end if;
end
$$;

create unique index if not exists idx_active_patient_phone
  on public.patients (phone)
  where account_status in ('active', 'pending_deletion');

alter table public.tickets
  add column if not exists phone_hash text;

with normalized_tickets as (
  select
    ticket.id,
    case
      when digits.value ~ '^[6-9][0-9]{9}$' then digits.value
      when digits.value ~ '^91[6-9][0-9]{9}$' then pg_catalog.right(digits.value, 10)
      else null
    end as normalized_phone
  from public.tickets as ticket
  cross join lateral (
    select pg_catalog.regexp_replace(coalesce(ticket.phone_number, ''), '[^0-9]', '', 'g') as value
  ) as digits
  where ticket.phone_number is not null
    and ticket.phone_hash is null
)
update public.tickets as ticket
set phone_hash = pg_catalog.encode(
  extensions.digest(normalized_tickets.normalized_phone, 'sha256'),
  'hex'
)
from normalized_tickets
where ticket.id = normalized_tickets.id
  and normalized_tickets.normalized_phone is not null;

create index if not exists tickets_self_service_phone_hash_daily_idx
  on public.tickets (phone_hash, booking_date)
  where booking_source in ('patient_online', 'clinic_qr_walkin');

create or replace function public.sync_patient_profile_from_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_digits text;
  v_phone text;
begin
  if new.raw_user_meta_data ->> 'account_type' is distinct from 'patient' then
    return new;
  end if;

  if exists (
    select 1
    from public.patients as patient
    where patient.id = new.id
      and patient.account_status = 'anonymized'
  ) then
    return new;
  end if;

  v_digits := pg_catalog.regexp_replace(
    coalesce(new.phone, new.raw_user_meta_data ->> 'phone', ''),
    '[^0-9]',
    '',
    'g'
  );
  if v_digits ~ '^[6-9][0-9]{9}$' then
    v_phone := v_digits;
  elsif v_digits ~ '^91[6-9][0-9]{9}$' then
    v_phone := pg_catalog.right(v_digits, 10);
  end if;

  insert into public.patients (id, full_name, phone, email)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), 'Patient'),
    v_phone,
    new.email
  )
  on conflict (id) do update
  set full_name = excluded.full_name,
      phone = excluded.phone,
      email = excluded.email;

  return new;
end;
$$;

revoke all on function public.sync_patient_profile_from_auth_user()
  from public, anon, authenticated;

drop trigger if exists sync_patient_profile_from_auth_user_trigger on auth.users;
create trigger sync_patient_profile_from_auth_user_trigger
after insert or update of email, phone, raw_user_meta_data on auth.users
for each row execute function public.sync_patient_profile_from_auth_user();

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
  )
  select pg_catalog.count(*)::integer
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
    );
$$;

revoke all on function public.count_patient_daily_self_service_bookings(uuid, text, date, uuid)
  from public, anon, authenticated;
grant execute on function public.count_patient_daily_self_service_bookings(uuid, text, date, uuid)
  to service_role;

create or replace function public.hash_ticket_phone_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_digits text;
  v_phone text;
begin
  if tg_op = 'UPDATE' then
    if new.phone_number is null and old.phone_number is not null then
      return new;
    end if;
  end if;

  if new.phone_number is null then
    new.phone_hash := null;
    return new;
  end if;

  v_digits := pg_catalog.regexp_replace(new.phone_number, '[^0-9]', '', 'g');
  if v_digits ~ '^[6-9][0-9]{9}$' then
    v_phone := v_digits;
  elsif v_digits ~ '^91[6-9][0-9]{9}$' then
    v_phone := pg_catalog.right(v_digits, 10);
  end if;

  new.phone_hash := case
    when v_phone is not null then pg_catalog.encode(extensions.digest(v_phone, 'sha256'), 'hex')
    else null
  end;

  return new;
end;
$$;

revoke all on function public.hash_ticket_phone_before_insert()
  from public, anon, authenticated;

drop trigger if exists a_hash_ticket_phone_before_insert on public.tickets;
create trigger a_hash_ticket_phone_before_insert
before insert or update of phone_number on public.tickets
for each row execute function public.hash_ticket_phone_before_insert();

create or replace function public.enforce_active_patient_account_before_booking()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account_status text;
begin
  if new.booking_source not in ('patient_online', 'clinic_qr_walkin')
    or new.patient_user_id is null then
    return new;
  end if;

  select patient.account_status
  into v_account_status
  from public.patients as patient
  where patient.id = new.patient_user_id
  for update;

  if not found or v_account_status is distinct from 'active' then
    raise exception 'Sign in to restore your patient account before booking';
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_active_patient_account_before_booking()
  from public, anon, authenticated;

drop trigger if exists b_enforce_active_patient_account_before_booking on public.tickets;
create trigger b_enforce_active_patient_account_before_booking
before insert on public.tickets
for each row execute function public.enforce_active_patient_account_before_booking();

create or replace function public.enforce_phone_hash_daily_booking_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_daily_count integer;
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

  select pg_catalog.count(*)::integer
  into v_daily_count
  from public.tickets as ticket
  where ticket.booking_date = new.booking_date
    and ticket.booking_source in ('patient_online', 'clinic_qr_walkin')
    and ticket.phone_hash = new.phone_hash;

  if v_daily_count >= 2 then
    raise exception using
      errcode = '23514',
      message = 'Daily online booking limit reached (maximum 2 bookings per day). Please visit or call the clinic reception desk for additional bookings.';
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_phone_hash_daily_booking_limit()
  from public, anon, authenticated;

drop trigger if exists c_enforce_phone_hash_daily_booking_limit on public.tickets;
create trigger c_enforce_phone_hash_daily_booking_limit
before insert on public.tickets
for each row execute function public.enforce_phone_hash_daily_booking_limit();

create or replace function public.request_patient_account_deletion(p_patient_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_patient public.patients%rowtype;
  v_scheduled_purge_at timestamptz;
begin
  select patient.*
  into v_patient
  from public.patients as patient
  where patient.id = p_patient_user_id
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('result', 'not_patient');
  end if;

  if v_patient.account_status = 'anonymized' then
    return pg_catalog.jsonb_build_object('result', 'anonymized');
  end if;

  if v_patient.account_status = 'pending_deletion'
    and v_patient.scheduled_purge_at > pg_catalog.now() then
    return pg_catalog.jsonb_build_object(
      'result', 'pending_deletion',
      'scheduled_purge_at', v_patient.scheduled_purge_at
    );
  end if;

  if v_patient.account_status = 'pending_deletion' then
    return pg_catalog.jsonb_build_object('result', 'expired');
  end if;

  if exists (
    select 1
    from public.tickets as ticket
    where ticket.patient_user_id = p_patient_user_id
      and ticket.status in ('waiting', 'in-consultation')
  ) then
    return pg_catalog.jsonb_build_object('result', 'active_tickets');
  end if;

  v_scheduled_purge_at := pg_catalog.now() + interval '30 days';

  update public.patients
  set account_status = 'pending_deletion',
      scheduled_purge_at = v_scheduled_purge_at
  where id = p_patient_user_id;

  return pg_catalog.jsonb_build_object(
    'result', 'pending_deletion',
    'scheduled_purge_at', v_scheduled_purge_at
  );
end;
$$;

revoke all on function public.request_patient_account_deletion(uuid)
  from public, anon, authenticated;
grant execute on function public.request_patient_account_deletion(uuid)
  to service_role;

create or replace function public.restore_patient_account(p_patient_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_scheduled_purge_at timestamptz;
begin
  select patient.account_status, patient.scheduled_purge_at
  into v_status, v_scheduled_purge_at
  from public.patients as patient
  where patient.id = p_patient_user_id
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('result', 'not_patient');
  end if;

  if v_status = 'active' then
    return pg_catalog.jsonb_build_object('result', 'active');
  end if;

  if v_status = 'anonymized' then
    return pg_catalog.jsonb_build_object('result', 'anonymized');
  end if;

  if v_scheduled_purge_at is null or v_scheduled_purge_at <= pg_catalog.now() then
    return pg_catalog.jsonb_build_object('result', 'expired');
  end if;

  update public.patients
  set account_status = 'active',
      scheduled_purge_at = null
  where id = p_patient_user_id;

  return pg_catalog.jsonb_build_object('result', 'restored');
end;
$$;

revoke all on function public.restore_patient_account(uuid)
  from public, anon, authenticated;
grant execute on function public.restore_patient_account(uuid)
  to service_role;

create or replace function public.purge_expired_deleted_patient(p_patient_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_patient public.patients%rowtype;
begin
  select patient.*
  into v_patient
  from public.patients as patient
  where patient.id = p_patient_user_id
    and patient.account_status = 'pending_deletion'
    and patient.scheduled_purge_at <= pg_catalog.now()
  for update;

  if not found then
    return false;
  end if;

  update auth.users
  set email = 'deleted+' || p_patient_user_id::text || '@anonymized.invalid',
      phone = null,
      raw_user_meta_data = pg_catalog.jsonb_build_object(
        'account_type', 'patient',
        'full_name', 'Deleted User'
      )
  where id = p_patient_user_id;

  update auth.identities
  set identity_data = coalesce(identity_data, '{}'::jsonb)
    - 'email'
    - 'phone'
    - 'full_name'
    - 'name'
  where user_id = p_patient_user_id;

  update public.tickets
  set patient_name = 'Deleted User',
      phone_number = null
  where patient_user_id = p_patient_user_id;

  update public.patients
  set full_name = 'Deleted User',
      phone = null,
      email = null,
      account_status = 'anonymized',
      scheduled_purge_at = null,
      referral_code = null,
      referred_by = null,
      free_tokens_balance = 0
  where id = p_patient_user_id;

  return true;
end;
$$;

revoke all on function public.purge_expired_deleted_patient(uuid)
  from public, anon, authenticated;
grant execute on function public.purge_expired_deleted_patient(uuid)
  to service_role;

create or replace function public.purge_expired_deleted_patients()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_patient_id uuid;
  v_purged_count integer := 0;
begin
  for v_patient_id in
    select patient.id
    from public.patients as patient
    where patient.account_status = 'pending_deletion'
      and patient.scheduled_purge_at <= pg_catalog.now()
    order by patient.scheduled_purge_at
  loop
    if public.purge_expired_deleted_patient(v_patient_id) then
      v_purged_count := v_purged_count + 1;
    end if;
  end loop;

  return v_purged_count;
end;
$$;

revoke all on function public.purge_expired_deleted_patients()
  from public, anon, authenticated;
grant execute on function public.purge_expired_deleted_patients()
  to service_role;

do $$
declare
  v_job_id bigint;
begin
  for v_job_id in
    select job.jobid
    from cron.job as job
    where job.jobname = 'purge-expired-deleted-patients'
  loop
    perform cron.unschedule(v_job_id);
  end loop;

  perform cron.schedule(
    'purge-expired-deleted-patients',
    '17 * * * *',
    'select public.purge_expired_deleted_patients();'
  );
end
$$;

notify pgrst, 'reload schema';
