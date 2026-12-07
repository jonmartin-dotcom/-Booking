-- Give profiles to users who signed up before the schema existed.
-- The oldest user becomes admin if there is no admin yet. Safe to run more than once.
insert into public.profiles (id, email, full_name, role)
select u.id, coalesce(u.email, ''), coalesce(u.raw_user_meta_data ->> 'full_name', split_part(u.email, '@', 1)), 'pending'
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id);

update public.profiles set role = 'admin'
where id = (select id from auth.users order by created_at limit 1)
  and not exists (select 1 from public.profiles where role = 'admin');
