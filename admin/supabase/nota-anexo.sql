-- Anexar o arquivo da nota fiscal (PDF ou foto) e mandar para a cliente por um link curto.
-- Rode no SQL Editor do Supabase. Pode rodar mais de uma vez.

-- Arquivo da nota fiscal (PDF ou foto) guardado na pasta privada "notas"
create table if not exists public.invoice_files (
  id uuid primary key default gen_random_uuid(),
  path text not null unique check (char_length(path) between 3 and 300),
  name text not null check (char_length(name) between 1 and 200),
  size int not null check (size between 1 and 10485760),
  mime text not null check (mime in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic')),
  created_at timestamptz not null default now()
);
alter table public.appointments add column if not exists invoice_file_id uuid references public.invoice_files (id) on delete set null;
alter table public.gift_cards add column if not exists invoice_file_id uuid references public.invoice_files (id) on delete set null;
alter table public.invoice_months add column if not exists invoice_file_id uuid references public.invoice_files (id) on delete set null;

drop view if exists public.gift_card_usage;
create view public.gift_card_usage
with (security_invoker = true) as
select
  g.*,
  b.name as buyer_name,
  coalesce(u.used, 0)::numeric(10,2) as used,
  coalesce(u.reserved, 0)::numeric(10,2) as reserved,
  greatest(g.amount - coalesce(u.used, 0) - coalesce(u.reserved, 0), 0)::numeric(10,2) as balance,
  coalesce(u.sessions, 0)::int as sessions,
  coalesce(us.used_service_ids, '{}') as used_service_ids,
  coalesce(ub.used_by, '{}') as used_by,
  (case
     when coalesce(u.used, 0) >= g.amount then 'usado'
     when g.expires_at < (now() at time zone 'America/Sao_Paulo')::date then 'vencido'
     else 'ativo'
   end) as state
from public.gift_cards g
join public.clients b on b.id = g.buyer_id
left join lateral (
  select
    sum(a.gift_amount) filter (where a.status in ('concluido', 'faltou')) as used,
    sum(a.gift_amount) filter (where a.status in ('agendado', 'confirmado')) as reserved,
    count(*) filter (where a.status <> 'cancelado') as sessions
  from public.appointments a
  where a.gift_card_id = g.id
) u on true
left join lateral (
  -- Cuidados já feitos/agendados com o vale e quem usou
  select
    array_agg(x.sid) as used_service_ids
  from public.appointments a
  cross join lateral unnest(a.service_ids) as x(sid)
  where a.gift_card_id = g.id and a.status <> 'cancelado'
) us on true
left join lateral (
  select array_agg(distinct c.name order by c.name) as used_by
  from public.appointments a
  join public.clients c on c.id = a.client_id
  where a.gift_card_id = g.id and a.status <> 'cancelado'
) ub on true;

grant select on public.gift_card_usage to authenticated, service_role;
revoke all on public.gift_card_usage from anon;

-- Link curto para a cliente abrir a nota (tspa.com.br/nota/CODIGO): vale 30 dias
create table if not exists public.invoice_links (
  code text primary key check (code ~ '^[A-Za-z0-9]{12}$'),
  file_id uuid not null references public.invoice_files (id) on delete cascade,
  url text not null check (char_length(url) <= 2000 and url ~ '^https?://'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists invoice_links_file_idx on public.invoice_links (file_id, expires_at desc);

-- O site abre a nota só com o código exato e dentro da validade (não lista nada)
create or replace function public.invoice_link(p_code text)
returns table (url text, name text, mime text)
language sql
stable
security definer
set search_path = public
as $$
  select l.url, f.name, f.mime
  from public.invoice_links l
  join public.invoice_files f on f.id = l.file_id
  where l.code = p_code and l.expires_at > now()
$$;

alter table public.invoice_files enable row level security;
alter table public.invoice_links enable row level security;
drop policy if exists admin_all on public.invoice_files;
create policy admin_all on public.invoice_files for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists admin_all on public.invoice_links;
create policy admin_all on public.invoice_links for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.invoice_files, public.invoice_links from anon;
grant select, insert, update, delete on public.invoice_files, public.invoice_links to authenticated, service_role;
revoke all on function public.invoice_link(text) from public;
grant execute on function public.invoice_link(text) to anon, authenticated, service_role;

-- Pasta privada "notas" (até 10 MB por arquivo): só o painel lê e grava
do $$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'Storage ainda não está pronto: rode este bloco de novo depois.';
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('notas', 'notas', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'])
  on conflict (id) do update
    set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
  drop policy if exists notas_admin on storage.objects;
  create policy notas_admin on storage.objects for all to authenticated
    using (bucket_id = 'notas' and public.is_admin())
    with check (bucket_id = 'notas' and public.is_admin());
end;
$$;

notify pgrst, 'reload schema';
