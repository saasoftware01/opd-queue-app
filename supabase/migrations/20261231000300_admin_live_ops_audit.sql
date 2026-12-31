alter table public.admin_audit_logs
  add column if not exists admin_id uuid references auth.users(id) on delete restrict,
  add column if not exists target_type text,
  add column if not exists target_id text,
  add column if not exists old_state jsonb,
  add column if not exists new_state jsonb,
  add column if not exists reason text;

create index if not exists admin_audit_logs_live_ops_scope_idx
  on public.admin_audit_logs ((metadata ->> 'doctor_id'), (metadata ->> 'visit_date'), created_at desc);

create or replace function public.admin_apply_live_ops_override(
  p_admin_id uuid,
  p_action text,
  p_target_id text,
  p_clinic_id text,
  p_doctor_id uuid,
  p_slot_id uuid,
  p_visit_date date,
  p_shift text,
  p_requested_status text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text := p_action;
  v_target_type text;
  v_new_status public.ticket_status;
  v_old_status public.ticket_status;
  v_created_at timestamptz;
  v_old_completed_at timestamptz;
  v_old_called_at timestamptz;
  v_old_next_alert_sent_at timestamptz;
  v_new_completed_at timestamptz;
  v_new_called_at timestamptz;
  v_new_next_alert_sent_at timestamptz;
  v_old_state jsonb;
  v_new_state jsonb;
  v_result jsonb;
  v_opd_status text;
  v_broadcast_message text;
  v_new_broadcast_message text;
  v_paused boolean;
  v_old_paused_at timestamptz;
  v_new_paused_at timestamptz;
begin
  if p_admin_id is null
    or p_reason is null
    or pg_catalog.length(pg_catalog.btrim(p_reason)) < 3
    or pg_catalog.length(pg_catalog.btrim(p_reason)) > 500 then
    raise exception 'A valid admin and reason are required';
  end if;

  if not exists (
    select 1
    from public.doctor_slots as slot
    join public.doctors as doctor on doctor.id = slot.doctor_id
    where slot.id = p_slot_id
      and slot.doctor_id = p_doctor_id
      and slot.slot_name = p_shift
      and doctor.clinic_id::text = p_clinic_id
  ) then
    raise exception 'LIVE_OPS_CONFLICT: The shift no longer matches the selected clinic and doctor';
  end if;

  if p_action in ('force_token_status', 'requeue_skipped_token', 'release_stuck_cabin') then
    if p_slot_id is null or p_visit_date is null then
      raise exception 'A valid token shift and visit date are required';
    end if;

    select ticket.status, ticket.created_at, ticket.completed_at, ticket.called_at, ticket.next_alert_sent_at
      into v_old_status, v_created_at, v_old_completed_at, v_old_called_at, v_old_next_alert_sent_at
      from public.tickets as ticket
      where ticket.id = p_target_id::uuid
        and ticket.doctor_id = p_doctor_id
        and ticket.slot_id = p_slot_id
        and ticket.booking_date = p_visit_date
        and exists (
          select 1 from public.doctors as doctor
          where doctor.id = ticket.doctor_id
            and doctor.clinic_id::text = p_clinic_id
        )
      for update;

    if not found then
      raise exception 'LIVE_OPS_CONFLICT: The ticket is not in the selected shift queue';
    end if;

    if p_action = 'force_token_status' then
      v_new_status := case p_requested_status
        when 'waiting' then 'waiting'::public.ticket_status
        when 'in_progress' then 'in-consultation'::public.ticket_status
        when 'completed' then 'completed'::public.ticket_status
        when 'skipped' then 'skipped'::public.ticket_status
        when 'cancelled' then 'cancelled'::public.ticket_status
        else null
      end;
      if v_new_status is null then
        raise exception 'Unsupported token status';
      end if;
    elsif p_action = 'requeue_skipped_token' then
      if v_old_status is distinct from 'skipped' then
        raise exception 'LIVE_OPS_CONFLICT: Only skipped tokens can be re-queued';
      end if;
      v_new_status := 'waiting';
    elsif p_action = 'release_stuck_cabin' then
      if v_old_status is distinct from 'in-consultation' then
        raise exception 'LIVE_OPS_CONFLICT: Only an in-cabin token can be released';
      end if;
      v_new_status := 'waiting';
    else
      raise exception 'Unsupported token operation';
    end if;

    if v_old_status is not distinct from v_new_status then
      raise exception 'LIVE_OPS_CONFLICT: The token already has the requested status';
    end if;

    v_old_state := pg_catalog.jsonb_build_object(
      'status', v_old_status,
      'called_at', v_old_called_at,
      'completed_at', v_old_completed_at,
      'next_alert_sent_at', v_old_next_alert_sent_at
    );
    v_new_completed_at := case
      when v_new_status = 'completed' then greatest(pg_catalog.now(), v_created_at + interval '1 second')
      else null
    end;
    v_new_called_at := case
      when v_new_status = 'in-consultation' then pg_catalog.now()
      else v_old_called_at
    end;
    v_new_next_alert_sent_at := case
      when v_new_status = 'waiting' then null
      else v_old_next_alert_sent_at
    end;
    update public.tickets as ticket
      set status = v_new_status,
          completed_at = v_new_completed_at,
          called_at = v_new_called_at,
          next_alert_sent_at = v_new_next_alert_sent_at
      where ticket.id = p_target_id::uuid;
    v_new_state := pg_catalog.jsonb_build_object(
      'status', v_new_status,
      'called_at', v_new_called_at,
      'completed_at', v_new_completed_at,
      'next_alert_sent_at', v_new_next_alert_sent_at
    );
    v_target_type := 'token';
    v_result := pg_catalog.jsonb_build_object(
      'ticket_id', p_target_id,
      'new_status', v_new_status,
      'slot_id', p_slot_id,
      'booking_date', p_visit_date
    );
  elsif p_action in ('pause_opd', 'resume_opd') then
    select doctor.opd_status, doctor.broadcast_message
      into v_opd_status, v_broadcast_message
      from public.doctors as doctor
      where doctor.id = p_doctor_id
        and doctor.clinic_id::text = p_clinic_id
      for update;
    if not found then
      raise exception 'LIVE_OPS_CONFLICT: The doctor no longer matches the selected clinic';
    end if;
    if p_action = 'pause_opd' and v_opd_status = 'PAUSED'
      or p_action = 'resume_opd' and v_opd_status = 'LIVE' then
      raise exception 'LIVE_OPS_CONFLICT: OPD already has the requested state';
    end if;

    v_old_state := pg_catalog.jsonb_build_object(
      'opd_status', v_opd_status,
      'broadcast_message', v_broadcast_message
    );
    if p_action = 'pause_opd' then
      v_new_broadcast_message := coalesce(v_broadcast_message, 'Doctor is temporarily delayed.');
      update public.doctors
        set opd_status = 'PAUSED',
            broadcast_message = v_new_broadcast_message
        where id = p_doctor_id;
      v_new_state := pg_catalog.jsonb_build_object(
        'opd_status', 'PAUSED',
        'broadcast_message', v_new_broadcast_message
      );
    else
      update public.doctors
        set opd_status = 'LIVE',
            broadcast_message = null
        where id = p_doctor_id;
      v_new_state := pg_catalog.jsonb_build_object(
        'opd_status', 'LIVE',
        'broadcast_message', null
      );
    end if;
    v_target_type := 'doctor';
    v_result := pg_catalog.jsonb_build_object('doctor_id', p_doctor_id, 'opd_status', v_new_state ->> 'opd_status');
  elsif p_action in ('pause_online_bookings', 'resume_online_bookings') then
    if p_visit_date is null
      or p_shift not in ('Morning', 'Evening')
      or not exists (
        select 1
        from public.doctors as doctor
        join public.doctor_slots as slot
          on slot.doctor_id = doctor.id
          and slot.id = p_slot_id
        where doctor.id = p_doctor_id
          and doctor.clinic_id::text = p_clinic_id
          and slot.slot_name = p_shift
      ) then
      raise exception 'LIVE_OPS_CONFLICT: Online booking shift does not match the selected clinic and doctor';
    end if;
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(p_clinic_id || ':' || p_doctor_id::text || ':' || p_visit_date::text || ':' || p_shift, 0)
    );
    select pause.paused_at
      into v_old_paused_at
      from public.online_booking_pauses as pause
      where pause.clinic_id = p_clinic_id
        and pause.doctor_id = p_doctor_id
        and pause.visit_date = p_visit_date
        and pause.shift = p_shift;
    v_paused := found;
    if p_action = 'pause_online_bookings' and v_paused
      or p_action = 'resume_online_bookings' and not v_paused then
      raise exception 'LIVE_OPS_CONFLICT: Online bookings already have the requested state';
    end if;
    v_old_state := pg_catalog.jsonb_build_object('paused', v_paused, 'paused_at', v_old_paused_at);
    if p_action = 'pause_online_bookings' then
      v_new_paused_at := pg_catalog.now();
      insert into public.online_booking_pauses (clinic_id, doctor_id, visit_date, shift, paused_at)
      values (p_clinic_id, p_doctor_id, p_visit_date, p_shift, v_new_paused_at)
      on conflict (clinic_id, doctor_id, visit_date, shift)
      do update set paused_at = excluded.paused_at;
      v_paused := true;
    else
      delete from public.online_booking_pauses as pause
      where pause.clinic_id = p_clinic_id
        and pause.doctor_id = p_doctor_id
        and pause.visit_date = p_visit_date
        and pause.shift = p_shift;
      v_paused := false;
      v_new_paused_at := null;
    end if;
    v_new_state := pg_catalog.jsonb_build_object('paused', v_paused, 'paused_at', v_new_paused_at);
    v_target_type := 'online_booking_shift';
    v_result := pg_catalog.jsonb_build_object('paused', v_paused);
  else
    raise exception 'Unsupported Live Ops action';
  end if;

  insert into public.admin_audit_logs (
    admin_id,
    actor_id,
    action,
    entity_type,
    entity_id,
    target_type,
    target_id,
    old_state,
    new_state,
    reason,
    metadata
  ) values (
    p_admin_id,
    p_admin_id,
    v_action,
    v_target_type,
    case when v_target_type in ('token', 'doctor') then p_target_id::uuid else null end,
    v_target_type,
    p_target_id,
    v_old_state,
    v_new_state,
    pg_catalog.btrim(p_reason),
    pg_catalog.jsonb_build_object(
      'clinic_id', p_clinic_id,
      'doctor_id', p_doctor_id,
      'slot_id', p_slot_id,
      'shift', p_shift,
      'visit_date', p_visit_date
    )
  );

  return v_result;
end;
$$;

revoke all on function public.admin_apply_live_ops_override(uuid, text, text, text, uuid, uuid, date, text, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_apply_live_ops_override(uuid, text, text, text, uuid, uuid, date, text, text, text)
  to service_role;
