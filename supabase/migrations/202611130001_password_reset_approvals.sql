create table public.password_reset_requests (
  id uuid primary key default gen_random_uuid(),
  email text not null check (
    email = lower(btrim(email))
    and email ~ '^[^@[:space:]]+@agetip[.]sn$'
  ),
  requested_at timestamptz not null default now(),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users (id) on delete set null,
  check (
    (status = 'pending' and reviewed_at is null and reviewed_by is null)
    or (status <> 'pending' and reviewed_at is not null and reviewed_by is not null)
  )
);

create unique index password_reset_requests_one_pending_per_email
  on public.password_reset_requests (email)
  where status = 'pending';

create or replace function public.limit_password_reset_requests_per_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.email, 0));

  if exists (
    select 1
    from public.password_reset_requests as request
    where request.email = new.email
      and request.requested_at > now() - interval '15 minutes'
  ) then
    raise exception 'A recent password reset request already exists for this address.'
      using errcode = '23505', constraint = 'password_reset_requests_recent_request_per_email';
  end if;

  if (
    select count(*)
    from public.password_reset_requests as request
    where request.email = new.email
      and request.requested_at > now() - interval '24 hours'
  ) >= 5 then
    raise exception 'Too many password reset requests for this address.'
      using errcode = '23505', constraint = 'password_reset_requests_daily_limit_per_email';
  end if;

  return new;
end;
$$;

revoke all on function public.limit_password_reset_requests_per_email() from public, anon, authenticated;

create trigger limit_password_reset_requests_per_email
  before insert on public.password_reset_requests
  for each row execute function public.limit_password_reset_requests_per_email();

alter table public.password_reset_requests enable row level security;

grant insert on public.password_reset_requests to anon, authenticated;
grant select, update on public.password_reset_requests to authenticated;

create policy "AGETIP accounts can request password recovery"
  on public.password_reset_requests for insert to anon, authenticated
  with check (
    status = 'pending'
    and reviewed_at is null
    and reviewed_by is null
  );

create policy "Admins can read password recovery requests"
  on public.password_reset_requests for select to authenticated
  using ((select public.has_role(array['admin'])));

create policy "Admins can review password recovery requests"
  on public.password_reset_requests for update to authenticated
  using (
    status = 'pending'
    and (select public.has_role(array['admin']))
  )
  with check (
    status in ('approved', 'rejected')
    and reviewed_at is not null
    and reviewed_by = (select auth.uid())
    and (select public.has_role(array['admin']))
  );
