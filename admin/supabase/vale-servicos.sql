-- Vale-presente guarda quais cuidados foram dados (para o agendamento já abrir com eles).
-- Rode no SQL Editor do Supabase. Pode rodar mais de uma vez.

alter table public.gift_cards add column if not exists service_ids uuid[];

-- A view usa g.*: recriada para trazer a coluna nova
drop view if exists public.gift_card_usage;
create view public.gift_card_usage
with (security_invoker = true) as
select
  g.*,
  b.name as buyer_name,
  coalesce(u.used, 0)::numeric(10,2) as used,
  coalesce(u.reserved, 0)::numeric(10,2) as reserved,
  greatest(g.amount - coalesce(u.used, 0) - coalesce(u.reserved, 0), 0)::numeric(10,2) as balance,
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
    sum(a.gift_amount) filter (where a.status in ('agendado', 'confirmado')) as reserved
  from public.appointments a
  where a.gift_card_id = g.id
) u on true;

grant select on public.gift_card_usage to authenticated, service_role;
revoke all on public.gift_card_usage from anon;

notify pgrst, 'reload schema';
