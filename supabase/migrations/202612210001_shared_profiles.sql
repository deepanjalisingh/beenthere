-- Run once in the SAME Supabase project used by SUPABASE_URL, before deploying this change.
begin;
create table public.platform_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  role text not null check (role in ('seeker', 'mentor', 'admin')),
  approval_status text not null default 'PENDING' check (approval_status in ('PENDING', 'APPROVED', 'REJECTED')),
  profile jsonb not null default '{}'::jsonb,
  review_note text not null default '',
  created_at timestamptz not null default now()
);
alter table public.platform_profiles enable row level security;
-- All access goes through the server, which verifies the Auth user and role.
revoke all on public.platform_profiles from public, anon, authenticated;
grant select, insert, update, delete on public.platform_profiles to service_role;

create function public.beenthere_create_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  p jsonb := new.raw_user_meta_data -> 'beenthere_profile';
begin
  if p is not null and jsonb_typeof(p) = 'object' then
    insert into public.platform_profiles(user_id, email, role, profile)
    values (new.id, new.email,
      case when p ->> 'role' = 'mentor' then 'mentor' else 'seeker' end,
      jsonb_build_object(
        'name', left(coalesce(p ->> 'name', 'Member'), 200),
        'stageOrInterest', left(coalesce(p ->> 'stageOrInterest', ''), 200),
        'headline', left(coalesce(p ->> 'headline', ''), 200),
        'bio', left(coalesce(p ->> 'bio', ''), 4000),
        'universityOrCompany', left(coalesce(p ->> 'universityOrCompany', ''), 200),
        'location', left(coalesce(p ->> 'location', ''), 200),
        'topics', coalesce((select jsonb_agg(topic) from (
          select left(value #>> '{}', 200) as topic
          from jsonb_array_elements(case when jsonb_typeof(p -> 'topics') = 'array' then p -> 'topics' else '[]'::jsonb end)
          where jsonb_typeof(value) = 'string' limit 20
        ) safe_topics), '[]'::jsonb)
      ));
  end if;
  return new;
end;
$$;
revoke all on function public.beenthere_create_profile() from public, anon, authenticated;
create trigger beenthere_profile_on_signup after insert on auth.users
for each row execute function public.beenthere_create_profile();
-- Existing real Auth users can still sign in; roles are conservatively backfilled
-- as seeker. An administrator must reconcile any existing mentor/admin roles.
insert into public.platform_profiles(user_id, email, role, profile)
select id, email, 'seeker', jsonb_build_object('name', left(coalesce(raw_user_meta_data ->> 'full_name', raw_user_meta_data ->> 'name', 'Member'), 200))
from auth.users where email is not null
on conflict (user_id) do nothing;
commit;
