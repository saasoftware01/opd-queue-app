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

    if v_current_seconds >= v_start_seconds - 3600 then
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
