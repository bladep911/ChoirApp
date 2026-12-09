-- Canzoniere del Coro - schema Supabase
-- Eseguire nel SQL Editor del progetto Supabase.

-- ========== Profili e ruoli ==========
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  nome text,
  ruolo text not null default 'membro' check (ruolo in ('membro','admin')),
  approvato boolean not null default false,
  created_at timestamptz not null default now()
);

-- Crea il profilo (non approvato) alla registrazione
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, nome)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'nome', ''));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Helper per le policy
create function public.is_approved() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select approvato from profiles where id = auth.uid()), false)
$$;
create function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select approvato and ruolo = 'admin' from profiles where id = auth.uid()), false)
$$;

-- ========== Catalogo ==========
create table public.songs (
  id bigint generated always as identity primary key,
  num int,
  titolo text not null,
  autore text default '',
  altro_titolo text default '',
  chordpro text not null default '',
  youtube text default '',
  deleted boolean not null default false,        -- soft delete, per la sync incrementale
  updated_at timestamptz not null default now()
);
create table public.tags (
  id bigint generated always as identity primary key,
  tipo text not null check (tipo in ('liturgico','tematico')),
  nome text not null,
  ordine int default 0,
  unique (tipo, nome)
);
create table public.song_tags (
  song_id bigint references public.songs(id) on delete cascade,
  tag_id bigint references public.tags(id) on delete cascade,
  primary key (song_id, tag_id)
);
-- Audio (voci, basi) e spartiti (PDF) per canto
create table public.song_assets (
  id bigint generated always as identity primary key,
  song_id bigint not null references public.songs(id) on delete cascade,
  tipo text not null check (tipo in ('audio','spartito')),
  etichetta text not null,                        -- es. 'Bassi', 'Tenori', 'Base', 'Spartito polifonico'
  path text not null,                             -- percorso nel bucket 'song-assets'
  ordine int default 0,
  created_at timestamptz not null default now()
);

create function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger songs_touch before update on public.songs
  for each row execute function public.touch_updated_at();

create index songs_updated_idx on public.songs (updated_at);
create index assets_song_idx on public.song_assets (song_id);

-- ========== Eventi (scalette condivise, gestite dagli admin) ==========
create table public.events (
  id bigint generated always as identity primary key,
  nome text not null,
  data date,
  note text default '',
  created_by uuid references auth.users(id) default auth.uid(),
  updated_at timestamptz not null default now()
);
create table public.event_songs (
  event_id bigint references public.events(id) on delete cascade,
  song_id bigint references public.songs(id) on delete cascade,
  posizione int not null,
  nota text default '',                           -- es. 'tono +2', 'solo tenori'
  primary key (event_id, posizione)
);
create trigger events_touch before update on public.events
  for each row execute function public.touch_updated_at();

-- ========== Permessi di base per il ruolo authenticated (RLS controlla l'accesso per riga) ==========
grant usage on schema public to authenticated;
grant select, update, delete on public.profiles to authenticated;
grant select, insert, update, delete on public.songs, public.tags, public.song_tags, public.song_assets, public.events, public.event_songs to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ========== Row Level Security ==========
alter table public.profiles    enable row level security;
alter table public.songs       enable row level security;
alter table public.tags        enable row level security;
alter table public.song_tags   enable row level security;
alter table public.song_assets enable row level security;
alter table public.events      enable row level security;
alter table public.event_songs enable row level security;

-- Profili: ognuno vede il proprio, gli admin vedono e gestiscono tutti
create policy profiles_self_read on public.profiles for select using (id = auth.uid() or public.is_admin());
create policy profiles_admin_update on public.profiles for update using (public.is_admin()) with check (public.is_admin());
create policy profiles_admin_delete on public.profiles for delete using (public.is_admin());

-- Contenuti: lettura per approvati, scrittura solo admin
do $$
declare t text;
begin
  foreach t in array array['songs','tags','song_tags','song_assets','events','event_songs'] loop
    execute format('create policy %I_read on public.%I for select using (public.is_approved())', t, t);
    execute format('create policy %I_admin_write on public.%I for all using (public.is_admin()) with check (public.is_admin())', t, t);
  end loop;
end $$;

-- ========== Storage: bucket privato per audio e PDF ==========
insert into storage.buckets (id, name, public) values ('song-assets', 'song-assets', false)
on conflict (id) do nothing;

create policy "assets_read_approved" on storage.objects for select
  using (bucket_id = 'song-assets' and public.is_approved());
create policy "assets_admin_insert" on storage.objects for insert
  with check (bucket_id = 'song-assets' and public.is_admin());
create policy "assets_admin_update" on storage.objects for update
  using (bucket_id = 'song-assets' and public.is_admin());
create policy "assets_admin_delete" on storage.objects for delete
  using (bucket_id = 'song-assets' and public.is_admin());

-- ========== Primo amministratore ==========
-- 1. Registrati dall'app con la tua email.
-- 2. Esegui (sostituendo l'email) — crea o aggiorna il profilo anche se registrato prima dello schema:
--   insert into public.profiles (id, email, nome, ruolo, approvato)
--   select id, email, coalesce(raw_user_meta_data->>'nome', ''), 'admin', true
--   from auth.users
--   where lower(email) = lower('tua@email.it')
--   on conflict (id) do update set approvato = true, ruolo = 'admin';
