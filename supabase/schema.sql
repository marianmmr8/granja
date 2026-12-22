create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_username_length'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_username_length
      check (char_length(username) between 2 and 24);
  end if;
end;
$$;

create table if not exists public.game_saves (
  user_id uuid primary key references auth.users(id) on delete cascade,
  save_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'game_saves_save_data_object'
      and conrelid = 'public.game_saves'::regclass
  ) then
    alter table public.game_saves
      add constraint game_saves_save_data_object
      check (jsonb_typeof(save_data) = 'object');
  end if;
end;
$$;

alter table public.profiles enable row level security;
alter table public.game_saves enable row level security;

revoke all on table public.profiles from anon;
revoke all on table public.game_saves from anon;
grant select, insert, update on table public.profiles to authenticated;
grant select, insert, update on table public.game_saves to authenticated;

drop policy if exists "Users can read own profile" on public.profiles;
create policy "Users can read own profile"
on public.profiles for select
to authenticated
using ((select auth.uid()) = id);

drop policy if exists "Users can insert own profile" on public.profiles;
create policy "Users can insert own profile"
on public.profiles for insert
to authenticated
with check ((select auth.uid()) = id);

drop policy if exists "Users can update own profile" on public.profiles;
create policy "Users can update own profile"
on public.profiles for update
to authenticated
using ((select auth.uid()) = id)
with check ((select auth.uid()) = id);

drop policy if exists "Users can read own save" on public.game_saves;
create policy "Users can read own save"
on public.game_saves for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert own save" on public.game_saves;
create policy "Users can insert own save"
on public.game_saves for insert
to authenticated
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update own save" on public.game_saves;
create policy "Users can update own save"
on public.game_saves for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke all on function public.set_updated_at() from public, anon, authenticated;

drop trigger if exists set_profiles_updated_at on public.profiles;
create trigger set_profiles_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists set_game_saves_updated_at on public.game_saves;
create trigger set_game_saves_updated_at
before update on public.game_saves
for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  raw_name text;
<<<<<<< HEAD
  clean_name text;
begin
  raw_name := coalesce(
    nullif(btrim(new.raw_user_meta_data->>'username'), ''),
    nullif(btrim(new.raw_user_meta_data->>'full_name'), ''),
    nullif(btrim(new.raw_user_meta_data->>'name'), ''),
    nullif(btrim(split_part(coalesce(new.email, ''), '@', 1)), ''),
    'Granjero'
  );
  clean_name := left(raw_name, 24);
  if char_length(clean_name) < 2 then
    clean_name := 'Granjero';
  end if;

  insert into public.profiles (id, username)
  values (new.id, clean_name)
=======
  safe_name text;
begin
  raw_name := trim(coalesce(
    nullif(new.raw_user_meta_data->>'username', ''),
    nullif(new.raw_user_meta_data->>'full_name', ''),
    nullif(new.raw_user_meta_data->>'name', ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'granjero'
  ));
  safe_name := left(raw_name, 24);
  if char_length(safe_name) < 2 then
    safe_name := rpad(coalesce(nullif(safe_name, ''), 'g'), 2, '1');
  end if;

  insert into public.profiles (id, username)
  values (new.id, safe_name)
>>>>>>> bf3f46996588b5aa161452f499471aa51feb7b05
  on conflict (id) do update
  set username = excluded.username;
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();
