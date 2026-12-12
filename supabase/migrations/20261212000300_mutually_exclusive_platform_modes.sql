update public.platform_settings
set enforce_referral_system = not is_globally_free
where enforce_referral_system is distinct from (not is_globally_free);

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'platform_settings_mode_exclusive_check'
      and conrelid = 'public.platform_settings'::regclass
  ) then
    alter table public.platform_settings
      add constraint platform_settings_mode_exclusive_check
      check (is_globally_free <> enforce_referral_system);
  end if;
end
$$;
