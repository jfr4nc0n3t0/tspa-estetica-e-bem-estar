-- =====================================================================
-- Nota pelo pagamento: sinal, pacotes, crédito e nota de atendimento cancelado
--   • A nota segue o dinheiro: entra em "A pedir" no dia em que a cliente pagou
--     (sinal, restante, adiantado, pacote ou crédito) e conta no mês do pagamento.
--   • Sinal: parte paga antes do atendimento, com nota própria (ou uma nota só ao quitar).
--   • Pacote: uma nota na venda, pelo valor total; as sessões não geram nota.
--   • Crédito: a cliente pagou um valor e ainda não agendou (vale no nome dela).
-- Pode rodar mais de uma vez.
-- =====================================================================

-- Como tratar o sinal na nota: separada (uma nota por pagamento) ou quitar (uma nota no total)
alter table public.settings add column if not exists deposit_invoice text not null default 'separada';
alter table public.settings drop constraint if exists settings_deposit_invoice;
alter table public.settings add constraint settings_deposit_invoice check (deposit_invoice in ('separada', 'quitar'));

-- ---------------------------------------------------------------------
-- Sinal do atendimento (um por atendimento)
-- ---------------------------------------------------------------------
create table if not exists public.appointment_deposits (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null unique references public.appointments (id) on delete cascade,
  amount numeric(10,2) not null check (amount > 0),
  payment_method text not null check (payment_method in ('pix', 'credito', 'debito', 'dinheiro')),
  paid_at date not null default ((now() at time zone 'America/Sao_Paulo')::date),
  invoice_status text check (invoice_status is null or invoice_status in ('pedida', 'emitida', 'mes')),
  invoice_requested_at date,
  invoice_number text check (invoice_number is null or char_length(invoice_number) <= 40),
  invoice_url text check (invoice_url is null or char_length(invoice_url) <= 500),
  invoice_issued_at date,
  invoice_month date references public.invoice_months (month) on delete set null,
  invoice_file_id uuid references public.invoice_files (id) on delete set null,
  is_sample boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists appointment_deposits_paid_idx on public.appointment_deposits (paid_at);

alter table public.appointment_deposits enable row level security;
drop policy if exists admin_all on public.appointment_deposits;
create policy admin_all on public.appointment_deposits for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.appointment_deposits from anon;
grant select, insert, update, delete on public.appointment_deposits to authenticated, service_role;

-- O sinal entra no Financeiro no dia em que foi pago (fica mesmo se o atendimento for cancelado)
alter table public.transactions add column if not exists deposit_id uuid unique references public.appointment_deposits (id) on delete cascade;

create or replace function public.sync_deposit_payment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_service text;
  v_client text;
begin
  if tg_op <> 'DELETE' then
    select a.service_name, c.name into v_service, v_client
      from public.appointments a left join public.clients c on c.id = a.client_id
     where a.id = new.appointment_id;
    insert into public.transactions (kind, category, description, amount, date, payment_method, deposit_id, is_sample)
    values ('entrada', 'Atendimentos', 'Sinal · ' || coalesce(v_service, 'Atendimento') || ' · ' || coalesce(v_client, 'Cliente'),
            new.amount, new.paid_at, new.payment_method, new.id, new.is_sample)
    on conflict (deposit_id) do update set
      description = excluded.description,
      amount = excluded.amount,
      date = excluded.date,
      payment_method = excluded.payment_method;
  end if;
  -- O restante do atendimento muda junto (preço − vale − sinal)
  update public.appointments set price = price
   where id = case when tg_op = 'DELETE' then old.appointment_id else new.appointment_id end;
  return null;
end;
$$;

drop trigger if exists appointment_deposits_payment on public.appointment_deposits;
create trigger appointment_deposits_payment
  after insert or update or delete on public.appointment_deposits
  for each row execute function public.sync_deposit_payment();

-- Restante do atendimento (o que entra no caixa quando marca "pago"): preço − vale − sinal
create or replace function public.sync_appointment_payment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  client_name text;
  deposit numeric := coalesce((select d.amount from public.appointment_deposits d where d.appointment_id = new.id), 0);
  due numeric := new.price - coalesce(new.gift_amount, 0) - deposit;
begin
  if new.paid and new.status <> 'cancelado' and new.package_id is null and due > 0 then
    select name into client_name from public.clients where id = new.client_id;
    insert into public.transactions
      (kind, category, description, amount, date, payment_method, appointment_id, is_sample)
    values
      ('entrada',
       case when new.payment_method = 'pacote' then 'Pacotes' else 'Atendimentos' end,
       new.service_name || ' · ' || coalesce(client_name, 'Cliente')
         || case when new.gift_card_id is not null then ' (parte no vale)' else '' end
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

-- Valor da nota do atendimento: preço − vale − sinal (o sinal sai fora quando tem nota própria)
create or replace function public.appointment_invoice_due(p_id uuid)
returns numeric
language sql
stable
set search_path = public
as $$
  select greatest(
    a.price - least(coalesce(a.gift_amount, 0), a.price)
      - coalesce((
          select d.amount from public.appointment_deposits d
           where d.appointment_id = a.id
             and (d.invoice_status is not null
                  or coalesce((select s.deposit_invoice from public.settings s where s.id = 1), 'separada') = 'separada'
                  -- Uma nota ao quitar: o sinal tem nota própria se a cliente não quitou no mesmo mês
                  or (case when a.paid and a.paid_at is not null
                           then date_trunc('month', a.paid_at) <> date_trunc('month', d.paid_at)
                           else date_trunc('month', d.paid_at) < date_trunc('month', (now() at time zone 'America/Sao_Paulo')::date)
                      end))
        ), 0),
    0)
  from public.appointments a
  where a.id = p_id;
$$;
grant execute on function public.appointment_invoice_due(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Pacote: nota na venda, pelo valor total
-- ---------------------------------------------------------------------
alter table public.client_packages add column if not exists invoice_status text;
alter table public.client_packages drop constraint if exists client_packages_invoice_status;
alter table public.client_packages add constraint client_packages_invoice_status check (invoice_status is null or invoice_status in ('pedida', 'emitida', 'mes'));
alter table public.client_packages add column if not exists invoice_requested_at date;
alter table public.client_packages add column if not exists invoice_number text check (invoice_number is null or char_length(invoice_number) <= 40);
alter table public.client_packages add column if not exists invoice_url text check (invoice_url is null or char_length(invoice_url) <= 500);
alter table public.client_packages add column if not exists invoice_issued_at date;
alter table public.client_packages add column if not exists invoice_month date references public.invoice_months (month) on delete set null;
alter table public.client_packages add column if not exists invoice_file_id uuid references public.invoice_files (id) on delete set null;

-- package_usage usa p.*: recriada para trazer as colunas novas
drop view if exists public.package_usage;
create view public.package_usage
with (security_invoker = true) as
select
  p.*,
  coalesce(u.used, 0)::int as used,
  coalesce(u.reserved, 0)::int as reserved,
  greatest(p.sessions - coalesce(u.used, 0) - coalesce(u.reserved, 0), 0)::int as available,
  (case
     when coalesce(u.used, 0) >= p.sessions then 'concluido'
     when p.expires_at is not null and p.expires_at < (now() at time zone 'America/Sao_Paulo')::date then 'vencido'
     else 'ativo'
   end) as state,
  round(p.price / p.sessions, 2)::numeric(10,2) as unit_price
from public.client_packages p
left join lateral (
  select
    count(*) filter (where a.status in ('concluido', 'faltou')) as used,
    count(*) filter (where a.status in ('agendado', 'confirmado')) as reserved
  from public.appointments a
  where a.package_id = p.id
) u on true;
grant select on public.package_usage to authenticated, service_role;
revoke all on public.package_usage from anon;

-- ---------------------------------------------------------------------
-- Crédito: a cliente pagou um valor e ainda não agendou (vale no nome dela)
-- ---------------------------------------------------------------------
alter table public.gift_cards add column if not exists kind text not null default 'presente';
alter table public.gift_cards drop constraint if exists gift_cards_kind;
alter table public.gift_cards add constraint gift_cards_kind check (kind in ('presente', 'credito'));

create or replace function public.sync_gift_payment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  buyer text;
begin
  select name into buyer from public.clients where id = new.buyer_id;
  insert into public.transactions (kind, category, description, amount, date, payment_method, gift_card_id, is_sample)
  values ('entrada',
          case when new.kind = 'credito' then 'Atendimentos' else 'Vale-presente' end,
          case when new.kind = 'credito'
               then 'Crédito · ' || coalesce(buyer, 'Cliente')
               else 'Vale-presente · ' || new.description || ' · de ' || coalesce(buyer, 'Cliente')
                      || coalesce(' para ' || new.recipient_name, '') end,
          new.amount, new.paid_at, new.payment_method, new.id, new.is_sample)
  on conflict (gift_card_id) do update set
    category = excluded.category,
    description = excluded.description,
    amount = excluded.amount,
    date = excluded.date,
    payment_method = excluded.payment_method;
  return null;
end;
$$;

-- gift_card_usage usa g.*: recriada para trazer a coluna kind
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

-- ---------------------------------------------------------------------
-- Atendimento cancelado com nota já emitida: pedir o cancelamento ou manter (virou crédito)
-- ---------------------------------------------------------------------
alter table public.appointments add column if not exists invoice_cancel text;
alter table public.appointments drop constraint if exists appointments_invoice_cancel;
alter table public.appointments add constraint appointments_invoice_cancel check (invoice_cancel is null or invoice_cancel in ('pedido', 'mantida'));

-- ---------------------------------------------------------------------
-- Nota do mês pelo mês do pagamento (atendimentos, sinais, pacotes e vales)
-- ---------------------------------------------------------------------
drop function if exists public.close_invoice_month(date, uuid[]);
drop function if exists public.close_invoice_month(date, uuid[], uuid[]);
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
    and a.paid and a.status <> 'cancelado' and a.package_id is null and a.invoice_status is null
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

create or replace function public.reopen_invoice_month(p_month date)
returns void
language plpgsql
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Acesso negado';
  end if;
  update public.appointments set invoice_status = null, invoice_month = null where invoice_month = p_month and invoice_status = 'mes';
  update public.gift_cards set invoice_status = null, invoice_month = null where invoice_month = p_month and invoice_status = 'mes';
  update public.client_packages set invoice_status = null, invoice_month = null where invoice_month = p_month and invoice_status = 'mes';
  update public.appointment_deposits set invoice_status = null, invoice_month = null where invoice_month = p_month and invoice_status = 'mes';
  delete from public.invoice_months where month = p_month;
end;
$$;

revoke all on function public.close_invoice_month(date, uuid[], uuid[], uuid[], uuid[]) from public;
revoke all on function public.reopen_invoice_month(date) from public;
grant execute on function public.close_invoice_month(date, uuid[], uuid[], uuid[], uuid[]) to authenticated;
grant execute on function public.reopen_invoice_month(date) to authenticated;
