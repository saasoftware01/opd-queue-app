alter table public.clinics
  add column if not exists location_latitude double precision,
  add column if not exists location_longitude double precision;

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'clinics_location_coordinates_check'
      and conrelid = 'public.clinics'::regclass
  ) then
    alter table public.clinics
      add constraint clinics_location_coordinates_check
      check (
        (location_latitude is null and location_longitude is null)
        or (
          location_latitude is not null
          and location_longitude is not null
          and location_latitude between -90 and 90
          and location_longitude between -180 and 180
        )
      );
  end if;
end
$$;
