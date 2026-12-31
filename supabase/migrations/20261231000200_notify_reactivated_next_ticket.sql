create or replace function public.initialize_ticket_push_notification_flags()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_waiting_ahead bigint := 0;
  v_currently_serving bigint := 0;
begin
  if new.status <> 'waiting' then
    return new;
  end if;

  if new.doctor_id is null or new.slot_id is null then
    new.notified_6_away := true;
    new.notified_3_away := true;
    if tg_op = 'UPDATE' then
      new.notified_next := old.status is not distinct from 'waiting';
    else
      new.notified_next := true;
    end if;
    new.next_alert_sent_at := null;
    return new;
  end if;

  select
    count(*) filter (
      where queued.status = 'waiting'
        and (
          (queued.priority = 'emergency' and new.priority <> 'emergency')
          or (
            (queued.priority = 'emergency') = (new.priority = 'emergency')
            and (
              queued.token_number < new.token_number
              or (
                queued.token_number = new.token_number
                and queued.created_at < new.created_at
              )
            )
          )
        )
    ),
    count(*) filter (where queued.status = 'in-consultation')
  into v_waiting_ahead, v_currently_serving
  from public.tickets as queued
  where queued.doctor_id = new.doctor_id
    and queued.slot_id = new.slot_id
    and queued.booking_date = new.booking_date
    and queued.status in ('waiting', 'in-consultation');

  new.notified_6_away := v_waiting_ahead <= 6;
  new.notified_3_away := v_waiting_ahead <= 3;
  if tg_op = 'UPDATE' then
    new.notified_next := old.status is not distinct from 'waiting'
      and v_waiting_ahead + v_currently_serving <= 1;
  else
    new.notified_next := v_waiting_ahead + v_currently_serving <= 1;
  end if;
  new.notified_skipped := false;
  new.next_alert_sent_at := null;
  return new;
end;
$$;

notify pgrst, 'reload schema';
