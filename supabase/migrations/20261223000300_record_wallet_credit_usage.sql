alter table public.tickets
  add column if not exists wallet_credit_used boolean;

comment on column public.tickets.wallet_credit_used is
  'True when a patient wallet token was consumed; false for new non-wallet free bookings; null for paid or pre-migration bookings.';

do $$
begin
  if pg_catalog.to_regprocedure(
    'public.book_patient_token_or_quote_fee_before_wallet_tracking(uuid, text, uuid, uuid, uuid, date, text, text, integer, text, text)'
  ) is null then
    if pg_catalog.to_regprocedure(
      'public.book_patient_token_or_quote_fee(uuid, text, uuid, uuid, uuid, date, text, text, integer, text, text)'
    ) is null then
      raise exception 'The patient booking fee policy function is not installed';
    end if;

    execute 'alter function public.book_patient_token_or_quote_fee(uuid, text, uuid, uuid, uuid, date, text, text, integer, text, text) rename to book_patient_token_or_quote_fee_before_wallet_tracking';
  end if;
end;
$$;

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
  v_result jsonb;
  v_free_reason text;
  v_ticket_id uuid;
  v_wallet_credit_used boolean;
begin
  v_result := public.book_patient_token_or_quote_fee_before_wallet_tracking(
    p_patient_user_id,
    p_clinic_id,
    p_doctor_id,
    p_department_id,
    p_slot_id,
    p_booking_date,
    p_patient_name,
    p_phone_number,
    p_patient_age,
    p_patient_gender,
    p_booking_source
  );

  if v_result ->> 'mode' is distinct from 'free' then
    return v_result;
  end if;

  v_free_reason := v_result ->> 'free_reason';
  if v_free_reason is null
    or v_free_reason not in ('free_token', 'global', 'clinic_qr_walkin') then
    raise exception 'The free booking reason is missing or invalid';
  end if;

  v_ticket_id := nullif(v_result #>> '{ticket,id}', '')::uuid;
  if v_ticket_id is null then
    raise exception 'The free booking response did not contain a ticket ID';
  end if;

  v_wallet_credit_used := v_free_reason = 'free_token';
  update public.tickets as ticket
  set wallet_credit_used = v_wallet_credit_used
  where ticket.id = v_ticket_id
    and ticket.patient_user_id = p_patient_user_id;

  if not found then
    raise exception 'The free booking ticket could not be marked with its wallet source';
  end if;

  return pg_catalog.jsonb_set(
    v_result,
    '{ticket,wallet_credit_used}',
    pg_catalog.to_jsonb(v_wallet_credit_used),
    true
  );
end;
$$;

revoke all on function public.book_patient_token_or_quote_fee_before_wallet_tracking(
  uuid, text, uuid, uuid, uuid, date, text, text, integer, text, text
) from public, anon, authenticated, service_role;

revoke all on function public.book_patient_token_or_quote_fee(
  uuid, text, uuid, uuid, uuid, date, text, text, integer, text, text
) from public, anon, authenticated;
grant execute on function public.book_patient_token_or_quote_fee(
  uuid, text, uuid, uuid, uuid, date, text, text, integer, text, text
) to service_role;

notify pgrst, 'reload schema';
