alter table public.doctors
  add column if not exists degree text;

alter table public.doctors
  add column if not exists designation text;
