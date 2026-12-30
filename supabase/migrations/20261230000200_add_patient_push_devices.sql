create table if not exists public.patient_push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null,
  subscription jsonb not null,
  created_at timestamptz not null default now(),
  unique (user_id, endpoint)
);

alter table public.patient_push_devices enable row level security;
revoke all on table public.patient_push_devices from public, anon, authenticated;
grant all on table public.patient_push_devices to service_role;

revoke all on table public.patient_push_subscriptions from public, anon, authenticated;
grant all on table public.patient_push_subscriptions to service_role;

insert into public.patient_push_devices (user_id, endpoint, subscription, created_at)
select distinct on (user_id, endpoint)
  user_id,
  endpoint,
  subscription,
  created_at
from public.patient_push_subscriptions
order by user_id, endpoint, created_at desc
on conflict (user_id, endpoint) do update
set subscription = excluded.subscription,
    created_at = excluded.created_at;
