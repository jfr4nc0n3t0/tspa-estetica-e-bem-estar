-- =====================================================================
-- Taxas da maquininha e do link de pagamento
--   • Cada pagamento guarda como foi feito (maquininha ou link, bandeira, parcelas e quem paga
--     o acréscimo). A entrada do Financeiro guarda a taxa em reais, calculada na hora.
--   • Mudar as taxas não mexe no que já foi lançado (só com "recalcular", em Taxas do cartão).
--   • Pagamentos antigos no cartão ficam sem taxa até completar a bandeira e as parcelas.
--   • Não muda preços, notas fiscais nem o valor cobrado da cliente. Pode rodar mais de uma vez.
-- =====================================================================

begin;

-- Taxas em %. "_mes": acréscimo do parcelado, ao mês, descontado parcela a parcela
alter table public.settings add column if not exists card_fees jsonb not null default '{
  "pix_maquininha": 0.99,
  "debito_visa_master": 2.39, "debito_outros": 2.98,
  "credito_visa_vista": 4.99, "credito_visa_parcelado": 5.59,
  "credito_outros_vista": 3.99, "credito_outros_parcelado": 4.59,
  "credito_mes": 2.99,
  "link_vista": 3.79, "link_ate6": 1.54, "link_acima6": 1.60, "link_mes": 2.59
}'::jsonb;

-- Detalhe: {"via": "maquininha" | "link", "brand": "visa" | "master" | "outros", "installments": 6, "interest": "spa" | "cliente"}
alter table public.appointments         add column if not exists payment_detail jsonb;
alter table public.appointment_deposits add column if not exists payment_detail jsonb;
alter table public.client_packages      add column if not exists payment_detail jsonb;
alter table public.gift_cards           add column if not exists payment_detail jsonb;
alter table public.transactions         add column if not exists payment_detail jsonb;
-- Taxa em reais. Vazia = pagamento no cartão sem os dados para calcular
alter table public.transactions         add column if not exists fee numeric(10,2) check (fee >= 0);

-- Mesma conta de admin/src/lib/fees.ts (mudou uma, mude a outra)
create or replace function public.payment_fee(p_amount numeric, p_method text, p_detail jsonb, p_rates jsonb)
returns numeric
language plpgsql
immutable
set search_path = public
as $$
declare
  v_via text := p_detail ->> 'via';
  v_brand text := p_detail ->> 'brand';
  v_n int := coalesce((p_detail ->> 'installments')::int, 1);
  v_interest text := p_detail ->> 'interest';
  v_base numeric;
  v_month numeric := 0;
  v_received numeric := (p_detail ->> 'received')::numeric;
begin
  -- Valor que caiu no banco, digitado para este mesmo valor de pagamento: vale no lugar da conta
  if p_method in ('pix', 'debito', 'credito') and v_received > 0 and v_received <= p_amount
     and (p_detail ->> 'received_of')::numeric = p_amount then
    return round(p_amount - v_received, 2);
  end if;
  if p_method = 'pix' then
    v_base := case when v_via = 'maquininha' then (p_rates ->> 'pix_maquininha')::numeric else 0 end;
  elsif p_method = 'debito' then
    if v_brand is null then return null; end if;
    v_base := (p_rates ->> case when v_brand = 'outros' then 'debito_outros' else 'debito_visa_master' end)::numeric;
  elsif p_method = 'credito' then
    if v_n not between 1 and 18 or (v_n > 1 and v_interest is null) then return null; end if;
    if v_via = 'link' then
      v_base := (p_rates ->> case when v_n = 1 then 'link_vista' when v_n <= 6 then 'link_ate6' else 'link_acima6' end)::numeric;
      v_month := (p_rates ->> 'link_mes')::numeric / 100;
    else
      if v_brand is null then return null; end if;
      v_base := (p_rates ->> ('credito_' || case when v_brand = 'visa' then 'visa' else 'outros' end || case when v_n = 1 then '_vista' else '_parcelado' end))::numeric;
      v_month := (p_rates ->> 'credito_mes')::numeric / 100;
    end if;
    -- O spa assumiu o parcelado: traz cada parcela ao valor de hoje
    if v_n > 1 and v_interest = 'spa' and v_month > 0 then
      v_base := v_base + (1 - (1 - power(1 + v_month, -v_n)) / (v_n * v_month)) * 100;
    end if;
  else
    v_base := 0;
  end if;
  return round(p_amount * v_base / 100, 2);
end;
$$;

create or replace function public.set_transaction_fee()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.kind <> 'entrada' then
    new.payment_detail := null;
    new.fee := 0;
    return new;
  end if;
  -- Restaurando um backup: fica a taxa que veio nele
  if tg_op = 'INSERT' and new.fee is not null then
    return new;
  end if;
  -- Nada mudou no pagamento: a taxa do dia em que foi lançado continua
  if tg_op = 'UPDATE'
     and (new.kind, new.amount, new.payment_method, new.payment_detail)
         is not distinct from (old.kind, old.amount, old.payment_method, old.payment_detail) then
    return new;
  end if;
  new.fee := public.payment_fee(new.amount, new.payment_method, new.payment_detail,
                                (select s.card_fees from public.settings s where s.id = 1));
  return new;
end;
$$;

-- O que já existe: Pix e dinheiro sem taxa; cartão fica vazio, para completar
update public.transactions set fee = 0
 where fee is null and (kind = 'despesa' or payment_method is null or payment_method not in ('credito', 'debito'));

drop trigger if exists transactions_fee on public.transactions;
create trigger transactions_fee
  before insert or update on public.transactions
  for each row execute function public.set_transaction_fee();

-- Taxas corrigidas: refaz a conta das entradas a partir de uma data
create or replace function public.recalculate_fees(p_from date)
returns void
language plpgsql
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Acesso negado';
  end if;
  update public.transactions t
     set fee = public.payment_fee(t.amount, t.payment_method, t.payment_detail, s.card_fees)
    from public.settings s
   where s.id = 1 and t.kind = 'entrada' and t.date >= p_from;
end;
$$;
revoke all on function public.recalculate_fees(date) from public, anon;
grant execute on function public.recalculate_fees(date) to authenticated;

-- As entradas criadas por atendimento, sinal, vale e pacote levam o detalhe do pagamento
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
  if new.paid and new.status <> 'cancelado' and due > 0 and new.payment_method is distinct from 'fora' then
    select name into client_name from public.clients where id = new.client_id;
    insert into public.transactions
      (kind, category, description, amount, date, payment_method, payment_detail, appointment_id, is_sample)
    values
      ('entrada',
       case when new.payment_method = 'pacote' then 'Pacotes' else 'Atendimentos' end,
       new.service_name || ' · ' || coalesce(client_name, 'Cliente')
         || case when new.gift_card_id is not null then ' (parte no vale)' else '' end
         || case when new.package_id is not null then ' (parte no pacote)' else '' end
         || case when deposit > 0 then ' (restante)' else '' end,
       due, coalesce(new.paid_at, new.starts_at::date), new.payment_method, new.payment_detail, new.id, new.is_sample)
    on conflict (appointment_id) do update set
      category = excluded.category,
      description = excluded.description,
      amount = excluded.amount,
      date = excluded.date,
      payment_method = excluded.payment_method,
      payment_detail = excluded.payment_detail;
  else
    delete from public.transactions where appointment_id = new.id;
  end if;
  return null;
end;
$$;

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
    insert into public.transactions (kind, category, description, amount, date, payment_method, payment_detail, deposit_id, is_sample)
    values ('entrada', 'Atendimentos', 'Sinal · ' || coalesce(v_service, 'Atendimento') || ' · ' || coalesce(v_client, 'Cliente'),
            new.amount, new.paid_at, new.payment_method, new.payment_detail, new.id, new.is_sample)
    on conflict (deposit_id) do update set
      description = excluded.description,
      amount = excluded.amount,
      date = excluded.date,
      payment_method = excluded.payment_method,
      payment_detail = excluded.payment_detail;
  end if;
  -- O restante do atendimento muda junto (preço − vale − sinal)
  update public.appointments set price = price
   where id = case when tg_op = 'DELETE' then old.appointment_id else new.appointment_id end;
  return null;
end;
$$;

create or replace function public.sync_gift_payment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  buyer text;
begin
  select name into buyer from public.clients where id = new.buyer_id;
  insert into public.transactions (kind, category, description, amount, date, payment_method, payment_detail, gift_card_id, is_sample)
  values ('entrada',
          case when new.kind = 'credito' then 'Atendimentos' else 'Vale-presente' end,
          case when new.kind = 'credito'
               then 'Crédito · ' || coalesce(buyer, 'Cliente')
               else 'Vale-presente · ' || new.description || ' · de ' || coalesce(buyer, 'Cliente')
                      || coalesce(' para ' || new.recipient_name, '') end,
          new.amount, new.paid_at, new.payment_method, new.payment_detail, new.id, new.is_sample)
  on conflict (gift_card_id) do update set
    category = excluded.category,
    description = excluded.description,
    amount = excluded.amount,
    date = excluded.date,
    payment_method = excluded.payment_method,
    payment_detail = excluded.payment_detail;
  return null;
end;
$$;

create or replace function public.sync_package_payment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  client_name text;
begin
  select name into client_name from public.clients where id = new.client_id;
  insert into public.transactions (kind, category, description, amount, date, payment_method, payment_detail, package_id, is_sample)
  values ('entrada', 'Pacotes',
          'Pacote ' || new.sessions || '× ' || new.service_name || ' · ' || coalesce(client_name, 'Cliente'),
          new.price, new.paid_at, new.payment_method, new.payment_detail, new.id, new.is_sample)
  on conflict (package_id) do update set
    description = excluded.description,
    amount = excluded.amount,
    date = excluded.date,
    payment_method = excluded.payment_method,
    payment_detail = excluded.payment_detail;
  return null;
end;
$$;

-- As duas visões usam "*": recriadas para trazer a coluna nova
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

commit;

notify pgrst, 'reload schema';
