create sequence if not exists public.ticket_invoice_number_seq
  start with 1
  increment by 1
  minvalue 1
  cache 1;

alter table public.tickets
  add column if not exists invoice_no text;

create unique index if not exists tickets_invoice_no_key
  on public.tickets (invoice_no)
  where invoice_no is not null;

create or replace function public.assign_paid_ticket_invoice_number()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment public.clinic_booking_payments%rowtype;
begin
  if new.booking_payment_id is null then
    new.invoice_no := null;
    return new;
  end if;

  select payment.*
    into v_payment
    from public.clinic_booking_payments as payment
    where payment.id = new.booking_payment_id;

  if not found
    or v_payment.status is distinct from 'paid'
    or v_payment.razorpay_payment_id is null
    or v_payment.booking_fee <= 0
    or v_payment.booking_fee is distinct from new.booking_fee_paid then
    raise exception 'A verified Razorpay booking payment is required for an invoice';
  end if;

  new.invoice_no := 'MQ-' || pg_catalog.lpad(
    pg_catalog.nextval('public.ticket_invoice_number_seq'::regclass)::text,
    8,
    '0'
  );
  return new;
end;
$$;

revoke all on function public.assign_paid_ticket_invoice_number() from public, anon, authenticated;

drop trigger if exists assign_paid_ticket_invoice_number_before_insert on public.tickets;
create trigger assign_paid_ticket_invoice_number_before_insert
before insert on public.tickets
for each row execute function public.assign_paid_ticket_invoice_number();

notify pgrst, 'reload schema';
