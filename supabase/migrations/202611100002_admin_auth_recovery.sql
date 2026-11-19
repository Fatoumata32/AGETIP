create or replace function public.create_user_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.user_profiles (id, display_name, role)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'display_name', ''),
    case
      when lower(coalesce(new.email, '')) = 'fatoumata@agetip.sn' then 'admin'
      else 'reader'
    end
  );
  return new;
end;
$$;

update public.user_profiles as profile
set role = 'admin'
from auth.users as auth_user
where profile.id = auth_user.id
  and lower(coalesce(auth_user.email, '')) = 'fatoumata@agetip.sn';
