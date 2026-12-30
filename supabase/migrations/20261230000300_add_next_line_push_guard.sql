alter table public.tickets
  add column if not exists next_alert_sent_at timestamptz;
