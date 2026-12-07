-- GM : base de relais pour la télécommande (à coller UNE FOIS dans Supabase → SQL Editor → Run).
-- Rien n'est lisible ni modifiable directement : la table est verrouillée, seules 4 fonctions
-- fermées y accèdent, et elles exigent un « salon » secret de 32 caractères minimum (celui de ton appairage).

create table if not exists public.gm_kv (
  room text not null check (char_length(room) between 32 and 64),
  path text not null check (path ~ '^(status|relay|(cmd|out)/[A-Za-z0-9_-]{1,40})$'),
  data jsonb not null check (pg_column_size(data) < 8192),
  ts   timestamptz not null default now(),
  primary key (room, path)
);
alter table public.gm_kv enable row level security;      -- aucune règle = accès direct refusé
revoke all on public.gm_kv from anon, authenticated;

-- lecture de tout le salon (statut du PC, du relais, ordres en attente, réponses)
create or replace function public.gm_get(p_room text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  if p_room is null or char_length(p_room) < 32 or char_length(p_room) > 64 then raise exception 'salon invalide'; end if;
  delete from gm_kv where room = p_room and ts < now() - interval '15 minutes' and path like any (array['cmd/%', 'out/%']);
  select coalesce(jsonb_object_agg(path, data), '{}'::jsonb) into r from gm_kv where room = p_room;
  return r;
end $$;

-- écriture / suppression d'une entrée ('out' ou 'cmd' seuls = tout vider)
create or replace function public.gm_set(p_room text, p_path text, p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_room is null or char_length(p_room) < 32 or char_length(p_room) > 64 then raise exception 'salon invalide'; end if;
  if p_path in ('out', 'cmd') then
    if p_data is null or p_data = 'null'::jsonb then delete from gm_kv where room = p_room and path like p_path || '/%'; return; end if;
    raise exception 'chemin invalide';
  end if;
  if p_path is null or p_path !~ '^(status|relay|(cmd|out)/[A-Za-z0-9_-]{1,40})$' then raise exception 'chemin invalide'; end if;
  if p_data is null or p_data = 'null'::jsonb then
    delete from gm_kv where room = p_room and path = p_path;
  else
    if pg_column_size(p_data) >= 8192 then raise exception 'message trop gros'; end if;
    insert into gm_kv (room, path, data, ts) values (p_room, p_path, p_data, now())
      on conflict (room, path) do update set data = excluded.data, ts = now();
  end if;
end $$;

-- dépôt d'un ordre du téléphone (renvoie son identifiant) ; 50 ordres en attente maximum
create or replace function public.gm_push(p_room text, p_data jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare v_id text;
begin
  if p_room is null or char_length(p_room) < 32 or char_length(p_room) > 64 then raise exception 'salon invalide'; end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' or pg_column_size(p_data) >= 8192 then raise exception 'message invalide'; end if;
  if (select count(*) from gm_kv where room = p_room and path like 'cmd/%') >= 50 then raise exception 'trop d''ordres en attente'; end if;
  v_id := replace(gen_random_uuid()::text, '-', '');
  insert into gm_kv (room, path, data) values (p_room, 'cmd/' || v_id, p_data);
  return v_id;
end $$;

revoke all on function public.gm_get(text), public.gm_set(text, text, jsonb), public.gm_push(text, jsonb) from public;
grant execute on function public.gm_get(text), public.gm_set(text, text, jsonb), public.gm_push(text, jsonb) to anon, authenticated;
