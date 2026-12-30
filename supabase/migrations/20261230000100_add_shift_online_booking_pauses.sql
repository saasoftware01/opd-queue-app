create table if not exists public.online_booking_pauses (
  clinic_id text not null,
  doctor_id uuid not null references public.doctors(id) on delete cascade,
  visit_date date not null,
  shift text not null check (shift in ('Morning', 'Evening')),
  paused_at timestamptz not null default now(),
  primary key (clinic_id, doctor_id, visit_date, shift)
);

alter table public.online_booking_pauses enable row level security;
revoke all on table public.online_booking_pauses from public, anon, authenticated;
grant select on table public.online_booking_pauses to anon, authenticated;
grant all on table public.online_booking_pauses to service_role;

drop policy if exists "Public can read online booking pause status"
  on public.online_booking_pauses;
create policy "Public can read online booking pause status"
  on public.online_booking_pauses
  for select
  to anon, authenticated
  using (true);

do $$
begin
  if not exists (
    select 1
      from pg_publication
      where pubname = 'supabase_realtime'
  ) then
    raise exception 'Supabase Realtime publication does not exist';
  end if;

  if not exists (
    select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'online_booking_pauses'
  ) then
    alter publication supabase_realtime add table public.online_booking_pauses;
  end if;
end;
$$;
