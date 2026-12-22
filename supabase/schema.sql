-- ==========================================
-- OPD QUEUE MANAGEMENT SYSTEM - DATABASE SCHEMA
-- ==========================================

-- 1. Enable UUID extension
create extension if not exists "uuid-ossp";

-- 2. Departments table
create table if not exists public.departments (
  id uuid default uuid_generate_v4() primary key,
  name text not null,
  code text not null unique, -- e.g., 'GEN', 'CARD', 'PEDS'
  description text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

-- 3. Doctors table
create table if not exists public.doctors (
  id uuid default uuid_generate_v4() primary key,
  name text not null,
  degree text,
  designation text,
  department_id uuid references public.departments(id) on delete cascade not null,
  room_number text not null, -- e.g., 'Room 101'
  opd_sessions jsonb not null default '[]'::jsonb,
  weekly_off_days text[] not null default '{}',
  opd_holiday_dates date[] not null default '{}',
  is_available boolean default true not null,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.doctors
  add column if not exists degree text;

alter table public.doctors
  add column if not exists designation text;

alter table public.doctors
  add column if not exists opd_sessions jsonb not null default '[]'::jsonb;

alter table public.doctors
  add column if not exists weekly_off_days text[] not null default '{}';

alter table public.doctors
  add column if not exists opd_holiday_dates date[] not null default '{}';

create table if not exists public.doctor_slots (
  id uuid default gen_random_uuid() primary key,
  doctor_id uuid references public.doctors(id) on delete cascade not null,
  slot_name text not null,
  start_time time not null,
  end_time time not null,
  is_active boolean not null default true,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  constraint doctor_slots_doctor_name_key unique (doctor_id, slot_name),
  constraint doctor_slots_distinct_times_check check (start_time <> end_time)
);

-- 4. Ticket Status enum & Tickets / Queue table
create type public.ticket_status as enum ('waiting', 'in-consultation', 'completed', 'skipped', 'cancelled', 'expired');
create type public.priority_type as enum ('normal', 'emergency', 'senior');

create table if not exists public.tickets (
  id uuid default uuid_generate_v4() primary key,
  token_number integer not null default 0,
  token_code text not null default '', -- e.g., 'M-001'
  slot_id uuid references public.doctor_slots(id) on delete set null,
  booking_date date not null default ((now() at time zone 'Asia/Kolkata')::date),
  patient_name text not null,
  phone_number text,
  patient_age integer check (patient_age is null or patient_age between 0 and 120),
  patient_gender text,
  paid_amount numeric(10, 2) check (paid_amount is null or paid_amount >= 0),
  payment_mode text check (payment_mode is null or payment_mode in ('CASH', 'UPI', 'CARD', 'OTHER', 'NONE')),
  rating integer check (rating is null or rating between 1 and 5),
  department_id uuid references public.departments(id) on delete cascade not null,
  doctor_id uuid references public.doctors(id) on delete set null,
  status ticket_status default 'waiting' not null,
  priority priority_type default 'normal' not null,
  notes text,
  called_at timestamp with time zone,
  completed_at timestamp with time zone,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  constraint tickets_completion_after_booking_check
    check (completed_at is null or completed_at > created_at),
  constraint tickets_doctor_slot_booking_token_key
    unique (doctor_id, slot_id, booking_date, token_number)
);

alter table public.tickets
  add column if not exists patient_age integer
  check (patient_age is null or patient_age between 0 and 120);

alter table public.tickets
  add column if not exists patient_gender text;

alter table public.tickets
  add column if not exists paid_amount numeric(10, 2)
  check (paid_amount is null or paid_amount >= 0);

alter table public.tickets
  add column if not exists payment_mode text
  check (payment_mode is null or payment_mode in ('CASH', 'UPI', 'CARD', 'OTHER', 'NONE'));

alter table public.tickets
  add column if not exists rating integer
  check (rating is null or rating between 1 and 5);

update public.tickets
set completed_at = created_at + interval '1 second'
where completed_at is not null
  and completed_at <= created_at;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'tickets_completion_after_booking_check'
      and conrelid = 'public.tickets'::regclass
  ) then
    alter table public.tickets
      add constraint tickets_completion_after_booking_check
      check (completed_at is null or completed_at > created_at);
  end if;
end $$;

create or replace function public.ensure_ticket_completion_after_booking()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.completed_at is not null and new.completed_at <= new.created_at then
    new.completed_at := new.created_at + interval '1 second';
  end if;

  return new;
end;
$$;

revoke all on function public.ensure_ticket_completion_after_booking() from public, anon, authenticated;

drop trigger if exists ensure_ticket_completion_after_booking_trigger on public.tickets;
create trigger ensure_ticket_completion_after_booking_trigger
before insert or update on public.tickets
for each row execute function public.ensure_ticket_completion_after_booking();

-- 5. Enable Row Level Security (RLS)
alter table public.departments enable row level security;
alter table public.doctors enable row level security;
alter table public.doctor_slots enable row level security;
alter table public.tickets enable row level security;

-- 6. Create policies for public catalog access.
create policy "Allow public read access on departments" on public.departments for select using (true);
create policy "Allow public insert/update on departments" on public.departments for all using (true);

create policy "Allow public read access on doctors" on public.doctors for select using (true);
create policy "Allow public insert/update on doctors" on public.doctors for all using (true);

create policy "Allow public read access on doctor slots" on public.doctor_slots for select using (true);

-- Ticket access policies are installed by a migration after ownership columns exist.

-- 7. Enable Supabase Realtime for live updates on queue screens
do $$
begin
  alter publication supabase_realtime add table public.tickets;
exception
  when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.doctors;
exception
  when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.departments;
exception
  when duplicate_object then null;
end $$;

-- 8. Seed Sample Data (Departments & Doctors)
insert into public.departments (name, code, description) values
  ('General Medicine', 'GEN', 'Primary care and general consultations'),
  ('Cardiology', 'CARD', 'Heart and cardiovascular care'),
  ('Pediatrics', 'PEDS', 'Child healthcare and immunizations'),
  ('Orthopedics', 'ORTH', 'Bone, joint, and muscle care')
on conflict (code) do nothing;

-- Seed Sample Doctors (Linking to departments)
do $$
declare
  gen_id uuid;
  card_id uuid;
  peds_id uuid;
  orth_id uuid;
begin
  select id into gen_id from public.departments where code = 'GEN';
  select id into card_id from public.departments where code = 'CARD';
  select id into peds_id from public.departments where code = 'PEDS';
  select id into orth_id from public.departments where code = 'ORTH';

  insert into public.doctors (name, department_id, room_number, is_available) values
    ('Dr. Robert Chen', gen_id, 'Room 101', true),
    ('Dr. Sarah Jenkins', gen_id, 'Room 102', true),
    ('Dr. Michael Patel', card_id, 'Room 201', true),
    ('Dr. Emily Watson', peds_id, 'Room 301', true),
    ('Dr. James Wilson', orth_id, 'Room 401', true)
  on conflict do nothing;
end $$;

-- Platform and clinic-level online booking settings
create table if not exists public.platform_settings (
  id uuid primary key default gen_random_uuid(),
  is_globally_free boolean not null default true,
  platform_fee numeric(10, 2) not null default 5.00,
  enforce_referral_system boolean not null default false,
  max_bookings_per_day integer not null default 2,
  updated_at timestamptz not null default now(),
  constraint platform_settings_max_bookings_per_day_check
    check (max_bookings_per_day between 1 and 50)
);

insert into public.platform_settings (id)
select gen_random_uuid()
where not exists (select 1 from public.platform_settings);

alter table public.platform_settings enable row level security;
revoke all on table public.platform_settings from public, anon, authenticated;
grant all on table public.platform_settings to service_role;

create table if not exists public.clinic_fee_settings (
  id uuid primary key default gen_random_uuid(),
  clinic_id text not null unique,
  clinic_name text not null,
  is_free boolean not null default true,
  booking_fee numeric(10, 2) not null default 0.00,
  currency text not null default 'INR',
  updated_at timestamptz not null default timezone('utc'::text, now()),
  constraint clinic_fee_settings_amount_check
    check (
      (is_free and booking_fee = 0)
      or (not is_free and booking_fee > 0)
    ),
  constraint clinic_fee_settings_currency_check
    check (currency ~ '^[A-Z]{3}$')
);

alter table public.clinic_fee_settings enable row level security;

drop policy if exists "Allow public read access on clinic fee settings"
  on public.clinic_fee_settings;
create policy "Allow public read access on clinic fee settings"
  on public.clinic_fee_settings for select using (true);

grant select on public.clinic_fee_settings to anon, authenticated;
