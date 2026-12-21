drop policy if exists "Allow public read access on tickets" on public.tickets;
drop policy if exists "Allow public insert/update on tickets" on public.tickets;
drop policy if exists "Patients can read their own tickets" on public.tickets;
drop policy if exists "Clinic owners can read their tickets" on public.tickets;
drop policy if exists "Patients can update their own tickets" on public.tickets;
drop policy if exists "Clinic owners can update their tickets" on public.tickets;
drop policy if exists "Clinic owners can create their tickets" on public.tickets;

revoke all on table public.tickets from public, anon;
grant all on table public.tickets to service_role;

create policy "Patients can read their own tickets"
  on public.tickets
  for select
  to authenticated
  using (patient_user_id = (select auth.uid()));

create policy "Clinic owners can read their tickets"
  on public.tickets
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.clinics as clinic
      where clinic.owner_id = (select auth.uid())
        and (
          clinic.id::text = tickets.clinic_id::text
          or exists (
            select 1
            from public.doctors as doctor
            where doctor.id = tickets.doctor_id
              and doctor.clinic_id::text = clinic.id::text
          )
        )
    )
  );

create policy "Patients can update their own tickets"
  on public.tickets
  for update
  to authenticated
  using (
    patient_user_id = (select auth.uid())
    and status = 'completed'
    and rating is null
  )
  with check (
    patient_user_id = (select auth.uid())
    and status = 'completed'
    and rating between 1 and 5
  );

create policy "Clinic owners can update their tickets"
  on public.tickets
  for update
  to authenticated
  using (
    exists (
      select 1
      from public.clinics as clinic
      where clinic.owner_id = (select auth.uid())
        and (
          clinic.id::text = tickets.clinic_id::text
          or exists (
            select 1
            from public.doctors as doctor
            where doctor.id = tickets.doctor_id
              and doctor.clinic_id::text = clinic.id::text
          )
        )
    )
  )
  with check (
    exists (
      select 1
      from public.clinics as clinic
      where clinic.owner_id = (select auth.uid())
        and (
          clinic.id::text = tickets.clinic_id::text
          or exists (
            select 1
            from public.doctors as doctor
            where doctor.id = tickets.doctor_id
              and doctor.clinic_id::text = clinic.id::text
          )
        )
    )
  );

create policy "Clinic owners can create their tickets"
  on public.tickets
  for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.clinics as clinic
      where clinic.owner_id = (select auth.uid())
        and (
          clinic.id::text = tickets.clinic_id::text
          or exists (
            select 1
            from public.doctors as doctor
            where doctor.id = tickets.doctor_id
              and doctor.clinic_id::text = clinic.id::text
          )
        )
    )
  );

create or replace function public.restrict_patient_ticket_updates()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() is distinct from 'authenticated'
    or old.patient_user_id is distinct from auth.uid() then
    return new;
  end if;

  if exists (
    select 1
    from public.clinics as clinic
    where clinic.owner_id = auth.uid()
      and (
        clinic.id::text = old.clinic_id::text
        or exists (
          select 1
          from public.doctors as doctor
          where doctor.id = old.doctor_id
            and doctor.clinic_id::text = clinic.id::text
        )
      )
  ) then
    return new;
  end if;

  if (to_jsonb(new) - array['rating', 'rating_comment'])
    is distinct from (to_jsonb(old) - array['rating', 'rating_comment']) then
    raise exception 'Patients can only submit feedback for their own completed ticket';
  end if;

  return new;
end;
$$;

revoke all on function public.restrict_patient_ticket_updates()
  from public, anon, authenticated;

drop trigger if exists z_restrict_patient_ticket_updates on public.tickets;
create trigger z_restrict_patient_ticket_updates
before update on public.tickets
for each row execute function public.restrict_patient_ticket_updates();

create or replace view public.doctor_public_metrics
with (security_barrier = true)
as
select
  doctor.id as doctor_id,
  coalesce(queue_metrics.waiting_count, 0) as waiting_count,
  rating_metrics.average_rating
from public.doctors as doctor
left join (
  select
    ticket.doctor_id,
    count(*) filter (where ticket.status = 'waiting') as waiting_count
  from public.tickets as ticket
  where ticket.booking_date = (now() at time zone 'Asia/Kolkata')::date
  group by ticket.doctor_id
) as queue_metrics on queue_metrics.doctor_id = doctor.id
left join (
  select
    ticket.doctor_id,
    avg(ticket.rating)::numeric as average_rating
  from public.tickets as ticket
  where ticket.status = 'completed'
    and ticket.rating is not null
  group by ticket.doctor_id
) as rating_metrics on rating_metrics.doctor_id = doctor.id;

grant select on public.doctor_public_metrics to anon, authenticated;

notify pgrst, 'reload schema';
