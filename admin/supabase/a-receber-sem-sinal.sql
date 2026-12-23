-- =====================================================================
-- "A receber" da cliente: descontar o sinal
--   • Antes, um atendimento de R$ 200 com R$ 60 de sinal aparecia como R$ 200 a receber
--     na lista e na ficha da cliente. Agora aparece R$ 140.
--   • Não muda nenhum atendimento nem pagamento: só o cálculo mostrado.
-- Rode depois do pacote-com-outros-servicos.sql. Pode rodar mais de uma vez.
-- =====================================================================

begin;

drop view if exists public.client_overview;
drop view if exists public.client_list;

create view public.client_list
with (security_invoker = true) as
select
  c.*,
  public.name_key(c.name) as name_key,
  extract(month from c.birthday)::int as birthday_month,
  coalesce(s.visits, 0)::int as visits,
  coalesce(s.total_spent, 0)::numeric(12,2) as total_spent,
  (case when s.visits > 0 then round(s.total_spent / s.visits, 2) else 0 end)::numeric(12,2) as avg_ticket,
  coalesce(s.to_receive, 0)::numeric(12,2) as to_receive,
  coalesce(s.no_shows, 0)::int as no_shows,
  s.first_visit,
  s.last_visit,
  s.next_visit,
  ((now() at time zone 'America/Sao_Paulo')::date - s.last_visit::date) as days_since_last,
  (
    (c.whatsapp is not null and exists (
      select 1 from public.clients o
      where o.id <> c.id and public.phone_key(o.whatsapp) = public.phone_key(c.whatsapp)
    ))
    or exists (
      select 1 from public.clients o
      where o.id <> c.id and public.name_key(o.name) = public.name_key(c.name)
    )
  ) as has_duplicate
from public.clients c
left join lateral (
  select
    count(*) filter (where a.status = 'concluido') as visits,
    sum(a.price) filter (where a.status = 'concluido') as total_spent,
    sum(greatest(0, a.price - a.gift_amount - coalesce(a.package_amount, 0) - coalesce(d.amount, 0))) filter (where a.status = 'concluido' and not a.paid) as to_receive,
    count(*) filter (where a.status = 'faltou') as no_shows,
    min(a.starts_at) filter (where a.status = 'concluido') as first_visit,
    max(a.starts_at) filter (where a.status = 'concluido') as last_visit,
    min(a.starts_at) filter (
      where a.status in ('agendado', 'confirmado')
        and a.starts_at >= (now() at time zone 'America/Sao_Paulo')
    ) as next_visit
  from public.appointments a
  left join public.appointment_deposits d on d.appointment_id = a.id
  where a.client_id = c.id
) s on true;

-- Resumo do topo da tela e contagem de cada filtro.
-- Regras (iguais às do painel): recorrente = 3+ visitas · sumida = 60+ dias sem vir e sem horário marcado
-- · nova = cadastrada nos últimos 30 dias · ativa = veio nos últimos 60 dias ou tem horário marcado.
create view public.client_overview
with (security_invoker = true) as
select
  count(*)::int as total,
  count(*) filter (
    where (created_at at time zone 'America/Sao_Paulo') >= date_trunc('month', now() at time zone 'America/Sao_Paulo')
  )::int as new_this_month,
  count(*) filter (where days_since_last <= 60 or next_visit is not null)::int as active,
  count(*) filter (where visits >= 3)::int as loyal,
  count(*) filter (where days_since_last > 60 and next_visit is null)::int as lapsed,
  count(*) filter (where created_at >= now() - interval '30 days')::int as recent,
  count(*) filter (where visits = 0)::int as never,
  count(*) filter (where birthday_month = extract(month from now() at time zone 'America/Sao_Paulo'))::int as birthdays,
  count(*) filter (where has_duplicate)::int as duplicates,
  coalesce(sum(total_spent), 0)::numeric(12,2) as revenue,
  coalesce(sum(to_receive), 0)::numeric(12,2) as to_receive,
  (case when sum(visits) > 0 then round(sum(total_spent) / sum(visits), 2) else 0 end)::numeric(12,2) as avg_ticket
from public.client_list;

revoke all on public.client_list, public.client_overview from anon;
grant select on public.client_list, public.client_overview to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
