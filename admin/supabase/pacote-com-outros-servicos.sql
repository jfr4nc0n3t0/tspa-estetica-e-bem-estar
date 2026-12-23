-- =====================================================================
-- Pacote com outros serviços no mesmo atendimento
--   • A cliente pagou um cuidado antes (pacote ou "Receber sem agendar") e, no dia, faz
--     também outro: o pacote cobre a sessão dele e só o resto fica a receber.
--   • O resto entra no Financeiro e em Notas fiscais quando for pago.
--   • Os atendimentos que já existem não mudam.
-- Pode rodar mais de uma vez.
-- =====================================================================

begin;

-- Quanto do atendimento sai do pacote. Vazio: o pacote cobre tudo (só o serviço dele).
-- Com outros serviços juntos, cobre a sessão e o resto é cobrado à parte.
alter table public.appointments add column if not exists package_amount numeric(10,2);
alter table public.appointments drop constraint if exists appointments_package_amount;
alter table public.appointments add constraint appointments_package_amount check (package_amount is null or package_amount >= 0);

-- Pago/a receber antes de salvar
create or replace function public.fill_paid_at()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if new.package_id is null then
    new.package_amount := null;
  end if;
  -- Sessão de pacote: já paga na venda do pacote
  if new.package_id is not null and coalesce(new.package_amount, new.price) >= new.price then
    new.paid := true;
    new.payment_method := 'pacote';
    select paid_at into new.paid_at from public.client_packages where id = new.package_id;
    return new;
  end if;
  -- Vale cobre o atendimento todo: já pago na venda do vale
  if new.gift_card_id is not null and new.gift_amount >= new.price then
    new.paid := true;
    new.payment_method := 'vale';
    select paid_at into new.paid_at from public.gift_cards where id = new.gift_card_id;
    return new;
  end if;
  -- Tirou o vale (ou ele, ou o pacote, não cobre tudo): a diferença ainda precisa ser recebida
  if new.payment_method = 'vale' or (new.package_id is not null and new.payment_method = 'pacote') then
    new.payment_method := null;
    new.paid := false;
  end if;
  if not new.paid then
    new.paid_at := null;
  elsif new.paid_at is null then
    new.paid_at := least(today, new.starts_at::date);
  end if;
  return new;
end;
$$;

-- Restante do atendimento (o que entra no caixa quando marca "pago"): preço − vale − pacote − sinal
create or replace function public.sync_appointment_payment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  client_name text;
  deposit numeric := coalesce((select d.amount from public.appointment_deposits d where d.appointment_id = new.id), 0);
  from_package numeric := case when new.package_id is null then 0 else coalesce(new.package_amount, new.price) end;
  due numeric := new.price - coalesce(new.gift_amount, 0) - from_package - deposit;
begin
  if new.paid and new.status <> 'cancelado' and due > 0 then
    select name into client_name from public.clients where id = new.client_id;
    insert into public.transactions
      (kind, category, description, amount, date, payment_method, appointment_id, is_sample)
    values
      ('entrada',
       case when new.payment_method = 'pacote' then 'Pacotes' else 'Atendimentos' end,
       new.service_name || ' · ' || coalesce(client_name, 'Cliente')
         || case when new.gift_card_id is not null then ' (parte no vale)' else '' end
         || case when new.package_id is not null then ' (parte no pacote)' else '' end
         || case when deposit > 0 then ' (restante)' else '' end,
       due, coalesce(new.paid_at, new.starts_at::date), new.payment_method, new.id, new.is_sample)
    on conflict (appointment_id) do update set
      category = excluded.category,
      description = excluded.description,
      amount = excluded.amount,
      date = excluded.date,
      payment_method = excluded.payment_method;
  else
    delete from public.transactions where appointment_id = new.id;
  end if;
  return null;
end;
$$;

-- Valor da nota do atendimento: preço − vale − pacote − sinal
create or replace function public.appointment_invoice_due(p_id uuid)
returns numeric
language sql
stable
set search_path = public
as $$
  select greatest(
    a.price - least(coalesce(a.gift_amount, 0), a.price)
      - case when a.package_id is null then 0 else coalesce(a.package_amount, a.price) end
      - coalesce((
          select d.amount from public.appointment_deposits d
           where d.appointment_id = a.id
             and (d.invoice_status is not null
                  or coalesce((select s.deposit_invoice from public.settings s where s.id = 1), 'separada') = 'separada')
        ), 0),
    0)
  from public.appointments a
  where a.id = p_id;
$$;

-- Nota do mês: inclui o restante dos atendimentos com pacote
create or replace function public.close_invoice_month(
  p_month date,
  p_ids uuid[],
  p_gift_ids uuid[] default '{}',
  p_package_ids uuid[] default '{}',
  p_deposit_ids uuid[] default '{}'
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_end date := (p_month + interval '1 month')::date;
  a_ids uuid[];
  a_total numeric(12,2);
  g_total numeric(12,2);
  g_count int;
  p_total numeric(12,2);
  p_count int;
  d_total numeric(12,2);
  d_count int;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado';
  end if;
  if extract(day from p_month) <> 1 then
    raise exception 'Mês inválido';
  end if;

  select coalesce(array_agg(a.id), '{}'), coalesce(sum(public.appointment_invoice_due(a.id)), 0)
    into a_ids, a_total
  from public.appointments a
  where a.id = any (coalesce(p_ids, '{}'))
    and a.paid and a.status <> 'cancelado' and a.invoice_status is null
    and a.paid_at >= p_month and a.paid_at < v_end
    and public.appointment_invoice_due(a.id) > 0;

  select coalesce(sum(amount), 0), count(*) into g_total, g_count
  from public.gift_cards
  where id = any (coalesce(p_gift_ids, '{}')) and invoice_status is null and paid_at >= p_month and paid_at < v_end;

  select coalesce(sum(price), 0), count(*) into p_total, p_count
  from public.client_packages
  where id = any (coalesce(p_package_ids, '{}')) and invoice_status is null and price > 0 and paid_at >= p_month and paid_at < v_end;

  select coalesce(sum(amount), 0), count(*) into d_total, d_count
  from public.appointment_deposits
  where id = any (coalesce(p_deposit_ids, '{}')) and invoice_status is null and paid_at >= p_month and paid_at < v_end;

  insert into public.invoice_months (month, total, appointments)
  values (p_month, a_total + g_total + p_total + d_total, cardinality(a_ids) + g_count + p_count + d_count)
  on conflict (month) do update
    set total = public.invoice_months.total + excluded.total,
        appointments = public.invoice_months.appointments + excluded.appointments;

  update public.appointments set invoice_status = 'mes', invoice_month = p_month where id = any (a_ids);
  update public.gift_cards set invoice_status = 'mes', invoice_month = p_month
   where id = any (coalesce(p_gift_ids, '{}')) and invoice_status is null and paid_at >= p_month and paid_at < v_end;
  update public.client_packages set invoice_status = 'mes', invoice_month = p_month
   where id = any (coalesce(p_package_ids, '{}')) and invoice_status is null and price > 0 and paid_at >= p_month and paid_at < v_end;
  update public.appointment_deposits set invoice_status = 'mes', invoice_month = p_month
   where id = any (coalesce(p_deposit_ids, '{}')) and invoice_status is null and paid_at >= p_month and paid_at < v_end;
end;
$$;

-- "A receber" da cliente: sem a parte do pacote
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
    sum(a.price - a.gift_amount - coalesce(a.package_amount, 0)) filter (where a.status = 'concluido' and not a.paid) as to_receive,
    count(*) filter (where a.status = 'faltou') as no_shows,
    min(a.starts_at) filter (where a.status = 'concluido') as first_visit,
    max(a.starts_at) filter (where a.status = 'concluido') as last_visit,
    min(a.starts_at) filter (
      where a.status in ('agendado', 'confirmado')
        and a.starts_at >= (now() at time zone 'America/Sao_Paulo')
    ) as next_visit
  from public.appointments a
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
