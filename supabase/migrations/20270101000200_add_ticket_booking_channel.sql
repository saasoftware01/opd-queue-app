alter table public.tickets
  add column if not exists booking_channel text;

update public.tickets
set booking_channel = case
  when booking_source = 'patient_online' then 'online'
  when booking_source = 'reception_walkin'
    and coalesce(notes, '') ilike '%[COUNTER] Walk-in patient%' then 'quick_token'
  else 'walk_in'
end
where booking_channel is null;

alter table public.tickets
  alter column booking_channel set not null;

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'tickets_booking_channel_check'
      and conrelid = 'public.tickets'::regclass
  ) then
    alter table public.tickets
      add constraint tickets_booking_channel_check
      check (booking_channel in ('online', 'walk_in', 'quick_token'));
  end if;
end
$$;

create or replace function public.set_ticket_booking_channel()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.booking_source = 'patient_online' then
    new.booking_channel := 'online';
  elsif new.booking_source = 'reception_walkin'
    and coalesce(new.notes, '') ilike '%[COUNTER] Walk-in patient%' then
    new.booking_channel := 'quick_token';
  elsif new.booking_source in ('clinic_qr_walkin', 'reception_walkin') then
    new.booking_channel := 'walk_in';
  elsif new.booking_source = 'online' then
    new.booking_channel := 'online';
  elsif new.booking_source = 'quick_token' then
    new.booking_channel := 'quick_token';
  else
    new.booking_channel := 'walk_in';
  end if;

  return new;
end;
$$;

revoke all on function public.set_ticket_booking_channel() from public, anon, authenticated;

drop trigger if exists set_ticket_booking_channel_trigger on public.tickets;
create trigger set_ticket_booking_channel_trigger
before insert or update of booking_source on public.tickets
for each row execute function public.set_ticket_booking_channel();

notify pgrst, 'reload schema';
