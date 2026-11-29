create or replace function public.find_whatsapp_auth_user_by_phone(
  p_phone_digits text
)
returns table (
  user_id uuid,
  user_email text,
  auth_phone text,
  user_metadata jsonb,
  app_metadata jsonb
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_phone_digits !~ '^[6-9][0-9]{9}$' then
    return;
  end if;

  return query
  with account_phones as (
    select
      users.id,
      users.email::text as user_email,
      users.phone::text as auth_phone,
      users.raw_user_meta_data as user_metadata,
      users.raw_app_meta_data as app_metadata,
      users.created_at,
      case
        when phone_digits.metadata_digits ~ '^[6-9][0-9]{9}$' then phone_digits.metadata_digits
        when phone_digits.metadata_digits ~ '^91[6-9][0-9]{9}$' then pg_catalog.right(phone_digits.metadata_digits, 10)
        else null
      end as metadata_mobile,
      case
        when phone_digits.profile_digits ~ '^[6-9][0-9]{9}$' then phone_digits.profile_digits
        when phone_digits.profile_digits ~ '^91[6-9][0-9]{9}$' then pg_catalog.right(phone_digits.profile_digits, 10)
        else null
      end as profile_mobile,
      case
        when phone_digits.auth_digits ~ '^[6-9][0-9]{9}$' then phone_digits.auth_digits
        when phone_digits.auth_digits ~ '^91[6-9][0-9]{9}$' then pg_catalog.right(phone_digits.auth_digits, 10)
        else null
      end as auth_mobile
    from auth.users as users
    join public.patients as patient on patient.id = users.id
    cross join lateral (
      select
        pg_catalog.regexp_replace(coalesce(users.raw_user_meta_data ->> 'phone', ''), '[^0-9]', '', 'g') as metadata_digits,
        pg_catalog.regexp_replace(coalesce(patient.phone, ''), '[^0-9]', '', 'g') as profile_digits,
        pg_catalog.regexp_replace(coalesce(users.phone, ''), '[^0-9]', '', 'g') as auth_digits
    ) as phone_digits
  )
  select
    account_phones.id,
    account_phones.user_email,
    account_phones.auth_phone,
    account_phones.user_metadata,
    account_phones.app_metadata
  from account_phones
  where coalesce(
    account_phones.metadata_mobile,
    account_phones.profile_mobile,
    account_phones.auth_mobile
  ) = p_phone_digits
  order by case
    when account_phones.metadata_mobile = p_phone_digits then 0
    when account_phones.profile_mobile = p_phone_digits then 1
    else 2
  end, account_phones.created_at;
end;
$$;

revoke all on function public.find_whatsapp_auth_user_by_phone(text)
  from public, anon, authenticated;
grant execute on function public.find_whatsapp_auth_user_by_phone(text)
  to service_role;

notify pgrst, 'reload schema';
