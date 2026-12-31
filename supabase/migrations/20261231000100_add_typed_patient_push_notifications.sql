alter table public.tickets
  add column if not exists notified_booked boolean not null default false,
  add column if not exists notified_completed boolean not null default false,
  add column if not exists notified_cancelled boolean not null default false,
  add column if not exists notified_skipped boolean not null default false,
  add column if not exists notified_6_away boolean not null default false,
  add column if not exists notified_3_away boolean not null default false,
  add column if not exists notified_next boolean not null default false;

update public.tickets
set notified_booked = true,
    notified_completed = status = 'completed',
    notified_cancelled = status = 'cancelled',
    notified_skipped = status = 'skipped',
    notified_next = next_alert_sent_at is not null;

with queue_positions as (
  select
    ticket.id,
    count(queue_ticket.id) filter (
      where queue_ticket.status = 'waiting'
        and (
          (queue_ticket.priority = 'emergency' and ticket.priority <> 'emergency')
          or (
            (queue_ticket.priority = 'emergency') = (ticket.priority = 'emergency')
            and (
              queue_ticket.token_number < ticket.token_number
              or (
                queue_ticket.token_number = ticket.token_number
                and queue_ticket.created_at < ticket.created_at
              )
            )
          )
        )
    ) as waiting_ahead,
    count(queue_ticket.id) filter (
      where queue_ticket.status = 'in-consultation'
    ) as currently_serving
  from public.tickets as ticket
  left join public.tickets as queue_ticket
    on queue_ticket.doctor_id = ticket.doctor_id
    and queue_ticket.slot_id = ticket.slot_id
    and queue_ticket.booking_date = ticket.booking_date
    and queue_ticket.status in ('waiting', 'in-consultation')
  where ticket.status = 'waiting'
  group by ticket.id
)
update public.tickets as ticket
set notified_6_away = position.waiting_ahead <= 6,
    notified_3_away = position.waiting_ahead <= 3,
    notified_next = ticket.notified_next
      or position.waiting_ahead + position.currently_serving <= 1
from queue_positions as position
where position.id = ticket.id;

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
    new.notified_next := true;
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
  new.notified_next := v_waiting_ahead + v_currently_serving <= 1;
  new.notified_skipped := false;
  new.next_alert_sent_at := null;
  return new;
end;
$$;

revoke all on function public.initialize_ticket_push_notification_flags()
  from public, anon, authenticated;

drop trigger if exists ticket_push_initialize_on_insert on public.tickets;
create trigger ticket_push_initialize_on_insert
before insert on public.tickets
for each row execute function public.initialize_ticket_push_notification_flags();

drop trigger if exists ticket_push_initialize_on_queue_entry on public.tickets;
create trigger ticket_push_initialize_on_queue_entry
before update of status, doctor_id, slot_id, booking_date, priority, token_number
on public.tickets
for each row
when (
  new.status = 'waiting'
  and (
    old.status is distinct from 'waiting'
    or old.doctor_id is distinct from new.doctor_id
    or old.slot_id is distinct from new.slot_id
    or old.booking_date is distinct from new.booking_date
    or old.priority is distinct from new.priority
    or old.token_number is distinct from new.token_number
  )
)
execute function public.initialize_ticket_push_notification_flags();

notify pgrst, 'reload schema';
