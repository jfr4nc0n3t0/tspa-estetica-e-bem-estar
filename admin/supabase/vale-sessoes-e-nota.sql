-- Vale-presente com quantidade por cuidado e "para distribuir" (um código só, cada agendamento desconta),
-- nota fiscal da venda do vale (e só da diferença no atendimento pago com vale)
-- e atendimento que termina depois do fechamento.
-- Rode no SQL Editor do Supabase. Pode rodar mais de uma vez.

-- Cuidados do vale (caso o vale-servicos.sql ainda não tenha rodado)
alter table public.gift_cards add column if not exists service_ids uuid[];

-- Quantos cuidados o vale cobre (2× Massagem + 3× Head Spa = 5; service_ids repete o cuidado).
alter table public.gift_cards add column if not exists quantity int not null default 1;
alter table public.gift_cards drop constraint if exists gift_cards_quantity;
alter table public.gift_cards add constraint gift_cards_quantity check (quantity between 1 and 100);
-- Para distribuir: compra de cuidados para várias pessoas. Sem dono: cada agendamento desconta, de quem for.
alter table public.gift_cards add column if not exists shared boolean not null default false;
update public.gift_cards set quantity = cardinality(service_ids)
 where service_ids is not null and cardinality(service_ids) > 1 and quantity = 1;

-- Nota fiscal da venda do vale, no nome de quem comprou.
-- O atendimento pago com vale só pede nota da diferença (preço − vale).
alter table public.gift_cards add column if not exists invoice_status text;
alter table public.gift_cards drop constraint if exists gift_cards_invoice_status;
alter table public.gift_cards add constraint gift_cards_invoice_status check (invoice_status is null or invoice_status in ('pedida', 'emitida', 'mes'));
alter table public.gift_cards add column if not exists invoice_requested_at date;
alter table public.gift_cards add column if not exists invoice_number text check (invoice_number is null or char_length(invoice_number) <= 40);
alter table public.gift_cards add column if not exists invoice_url text check (invoice_url is null or char_length(invoice_url) <= 500);
alter table public.gift_cards add column if not exists invoice_issued_at date;
alter table public.gift_cards add column if not exists invoice_month date references public.invoice_months (month) on delete set null;

-- A view usa g.*: recriada com as colunas novas e as sessões de cada vale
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

-- Fechar o mês: atendimentos (pelo valor sem o vale) e vendas de vale escolhidos vão para a nota do mês
drop function if exists public.close_invoice_month(date, uuid[]);
create or replace function public.close_invoice_month(p_month date, p_ids uuid[], p_gift_ids uuid[] default '{}')
returns void
language plpgsql
set search_path = public
as $$
declare
  v_total numeric(12,2);
  v_count int;
  g_total numeric(12,2);
  g_count int;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado';
  end if;
  if extract(day from p_month) <> 1 then
    raise exception 'Mês inválido';
  end if;

  select coalesce(sum(price - gift_amount), 0), count(*) into v_total, v_count
  from public.appointments
  where id = any (p_ids)
    and status = 'concluido' and paid and invoice_status is null and price > gift_amount
    and starts_at >= p_month and starts_at < (p_month + interval '1 month');

  select coalesce(sum(amount), 0), count(*) into g_total, g_count
  from public.gift_cards
  where id = any (coalesce(p_gift_ids, '{}'))
    and invoice_status is null
    and paid_at >= p_month and paid_at < (p_month + interval '1 month');

  insert into public.invoice_months (month, total, appointments)
  values (p_month, v_total + g_total, v_count + g_count)
  on conflict (month) do update
    set total = public.invoice_months.total + excluded.total,
        appointments = public.invoice_months.appointments + excluded.appointments;

  update public.appointments
     set invoice_status = 'mes', invoice_month = p_month
   where id = any (p_ids)
     and status = 'concluido' and paid and invoice_status is null and price > gift_amount
     and starts_at >= p_month and starts_at < (p_month + interval '1 month');

  update public.gift_cards
     set invoice_status = 'mes', invoice_month = p_month
   where id = any (coalesce(p_gift_ids, '{}'))
     and invoice_status is null
     and paid_at >= p_month and paid_at < (p_month + interval '1 month');
end;
$$;

-- Desfazer o fechamento: atendimentos e vales voltam a ficar sem nota
create or replace function public.reopen_invoice_month(p_month date)
returns void
language plpgsql
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Acesso negado';
  end if;
  update public.appointments
     set invoice_status = null, invoice_month = null
   where invoice_month = p_month and invoice_status = 'mes';
  update public.gift_cards
     set invoice_status = null, invoice_month = null
   where invoice_month = p_month and invoice_status = 'mes';
  delete from public.invoice_months where month = p_month;
end;
$$;



revoke all on function public.close_invoice_month(date, uuid[], uuid[]) from public;
revoke all on function public.reopen_invoice_month(date) from public;
grant execute on function public.close_invoice_month(date, uuid[], uuid[]) to authenticated;
grant execute on function public.reopen_invoice_month(date) to authenticated;

-- Vale para distribuir não fica preso à primeira pessoa que usar
create or replace function public.check_appointment_gift()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  g public.gift_cards;
  taken numeric;
begin
  if new.gift_card_id is null then
    new.gift_amount := 0;
    return new;
  end if;
  if new.gift_amount <= 0 then
    raise exception 'Informe quanto do vale usar neste atendimento.' using errcode = 'P0001';
  end if;
  if new.gift_amount > new.price then
    new.gift_amount := new.price;
  end if;
  if new.status = 'cancelado' then
    return new;
  end if;
  -- Só confere quando o vínculo/valor muda ou o atendimento volta a ocupar saldo
  if tg_op = 'UPDATE'
     and new.gift_card_id is not distinct from old.gift_card_id
     and new.gift_amount <= old.gift_amount
     and old.status <> 'cancelado' then
    return new;
  end if;

  select * into g from public.gift_cards where id = new.gift_card_id;
  if new.starts_at::date > g.expires_at then
    raise exception 'O vale % vence em %. Escolha uma data até lá ou não use o vale.', g.code, to_char(g.expires_at, 'DD/MM/YYYY')
      using errcode = 'P0001';
  end if;
  select coalesce(sum(gift_amount), 0) into taken from public.appointments
  where gift_card_id = new.gift_card_id and status <> 'cancelado' and id <> new.id;
  if taken + new.gift_amount > g.amount then
    raise exception 'O vale % só tem R$ % de saldo.', g.code, replace(to_char(g.amount - taken, 'FM999990.00'), '.', ',')
      using errcode = 'P0001';
  end if;
  -- Primeiro uso por outra pessoa: o vale passa a aparecer também na ficha dela.
  -- Vale "para distribuir" não fica preso a ninguém (cada agendamento desconta, de quem for).
  update public.gift_cards
  set recipient_id = new.client_id,
      recipient_name = coalesce(recipient_name, (select name from public.clients where id = new.client_id))
  where id = new.gift_card_id and recipient_id is null and buyer_id <> new.client_id and not shared;
  return new;
end;
$$;

-- Horário: o atendimento começa dentro do funcionamento e pode terminar depois do fechamento
create or replace function public.validate_appointment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  s public.settings;
begin
  new.updated_at := now();

  if new.status in ('cancelado', 'faltou') then
    return new;
  end if;

  -- Só valida quando o horário/sala muda (assim, mudar o status de um
  -- atendimento antigo continua funcionando mesmo se os ajustes mudaram).
  if tg_op = 'UPDATE'
     and new.starts_at = old.starts_at
     and new.ends_at = old.ends_at
     and new.room = old.room
     and new.professional_id is not distinct from old.professional_id
     and old.status not in ('cancelado', 'faltou') then
    return new;
  end if;

  select * into s from public.settings where id = 1;

  if new.professional_id is not null
     and not exists (select 1 from public.professionals where id = new.professional_id and active) then
    raise exception 'Essa profissional está desativada. Ative em Mais → Profissionais ou escolha outra.'
      using errcode = 'P0001';
  end if;

  if new.room = 2 and not s.room2_enabled then
    raise exception 'A Sala 2 está desativada. Ative em Mais → Ajustes para usá-la.'
      using errcode = 'P0001';
  end if;

  -- Começa dentro do horário de funcionamento; pode terminar depois do fechamento (mesmo dia)
  if new.ends_at::date <> new.starts_at::date
     or new.starts_at::time < s.open_time
     or new.starts_at::time >= s.close_time then
    raise exception 'Fora do horário de funcionamento (% às %).',
      to_char(s.open_time, 'HH24:MI'), to_char(s.close_time, 'HH24:MI')
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

notify pgrst, 'reload schema';
