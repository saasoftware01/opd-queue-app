alter table public.patient_push_devices
  add column if not exists preferred_locale text not null default 'en';

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'patient_push_devices_preferred_locale_check'
      and conrelid = 'public.patient_push_devices'::regclass
  ) then
    alter table public.patient_push_devices
      add constraint patient_push_devices_preferred_locale_check
      check (preferred_locale in ('en', 'hi'));
  end if;
end
$$;
