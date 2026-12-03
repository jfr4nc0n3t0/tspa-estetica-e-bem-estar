-- Vale-presente com saldo + pedido de avaliação no Google.
-- Rode uma vez no SQL Editor do Supabase. Pode rodar de novo sem problema.
-- (O mesmo conteúdo está em schema.sql, seções 6c e 8c.)

-- ---------------------------------------------------------------------
-- Vale-presente
--   Quem compra fica cadastrada como cliente. O valor entra no Financeiro UMA vez,
--   na data do pagamento (categoria "Vale-presente"). O vale é um saldo em reais:
--   cada atendimento pago com ele desconta do saldo e não gera nova entrada.
--   Pode ser usado em mais de uma visita, até a validade (30 dias a partir da data do presente).
-- ---------------------------------------------------------------------
create or replace function public.new_gift_code()
returns text
language plpgsql
set search_path = public
as $$
declare
  c text;
begin
  loop
    c := 'TSPA-' || (1000 + floor(random() * 9000))::int::text;
    exit when not exists (select 1 from public.gift_cards where code = c);
  end loop;
  return c;
end;
$$;

create table if not exists public.gift_cards (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  buyer_id uuid not null references public.clients (id) on delete cascade,
  recipient_name text check (recipient_name is null or char_length(recipient_name) between 2 and 120),
  description text not null check (char_length(description) between 2 and 300),
  amount numeric(10,2) not null check (amount > 0),
  paid_at date not null default ((now() at time zone 'America/Sao_Paulo')::date),
  payment_method text not null check (payment_method in ('pix', 'credito', 'debito', 'dinheiro')),
  gift_date date not null default ((now() at time zone 'America/Sao_Paulo')::date),
  expires_at date not null,
  notes text,
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  constraint gift_cards_expiry check (expires_at >= gift_date)
);
alter table public.gift_cards alter column code set default public.new_gift_code();
create index if not exists gift_cards_buyer_idx on public.gift_cards (buyer_id);

-- Atendimento pago (todo ou em parte) com um vale
alter table public.appointments add column if not exists gift_card_id uuid references public.gift_cards (id) on delete set null;
alter table public.appointments add column if not exists gift_amount numeric(10,2) not null default 0 check (gift_amount >= 0);
create index if not exists appointments_gift_idx on public.appointments (gift_card_id);
alter table public.appointments drop constraint if exists appointments_payment_method_check;
alter table public.appointments add constraint appointments_payment_method_check
  check (payment_method in ('pix', 'credito', 'debito', 'dinheiro', 'pacote', 'vale'));

-- A venda do vale vira uma entrada no Financeiro (some se o vale for excluído)
alter table public.transactions add column if not exists gift_card_id uuid unique references public.gift_cards (id) on delete cascade;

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
  values ('entrada', 'Vale-presente',
          'Vale-presente · ' || new.description || ' · de ' || coalesce(buyer, 'Cliente')
            || coalesce(' para ' || new.recipient_name, ''),
          new.amount, new.paid_at, new.payment_method, new.id, new.is_sample)
  on conflict (gift_card_id) do update set
    description = excluded.description,
    amount = excluded.amount,
    date = excluded.date,
    payment_method = excluded.payment_method;
  return null;
end;
$$;

drop trigger if exists gift_cards_payment on public.gift_cards;
create trigger gift_cards_payment
  after insert or update on public.gift_cards
  for each row execute function public.sync_gift_payment();

-- Excluiu o vale: os atendimentos pagos com ele voltam para "A receber"
create or replace function public.release_gift_appointments()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  update public.appointments set gift_card_id = null, gift_amount = 0 where gift_card_id = old.id;
  return old;
end;
$$;

drop trigger if exists gift_cards_release on public.gift_cards;
create trigger gift_cards_release
  before delete on public.gift_cards
  for each row execute function public.release_gift_appointments();

-- Saldo de cada vale (a tela lê daqui). Concluído e Faltou usam o saldo;
-- Agendado/Confirmado reservam; Cancelado devolve.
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

-- Atendimento usando vale: confere validade e saldo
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
  return new;
end;
$$;

drop trigger if exists appointments_gift on public.appointments;
create trigger appointments_gift
  before insert or update on public.appointments
  for each row execute function public.check_appointment_gift();

-- Data do pagamento (agora também para o vale: se ele cobre tudo, o atendimento já está pago)
create or replace function public.fill_paid_at()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  -- Sessão de pacote: já paga na venda do pacote
  if new.package_id is not null then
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
  -- Tirou o vale (ou ele não cobre tudo): a diferença ainda precisa ser recebida
  if new.payment_method = 'vale' then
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

-- Entrada do atendimento: só o que foi pago fora do vale
create or replace function public.sync_appointment_payment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  client_name text;
  due numeric := new.price - coalesce(new.gift_amount, 0);
begin
  if new.paid and new.status <> 'cancelado' and new.package_id is null and due > 0 then
    select name into client_name from public.clients where id = new.client_id;
    insert into public.transactions
      (kind, category, description, amount, date, payment_method, appointment_id, is_sample)
    values
      ('entrada',
       case when new.payment_method = 'pacote' then 'Pacotes' else 'Atendimentos' end,
       new.service_name || ' · ' || coalesce(client_name, 'Cliente')
         || case when new.gift_card_id is not null then ' (parte no vale)' else '' end,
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

-- ---------------------------------------------------------------------
-- Avaliação no Google: quando pedimos e se a cliente avaliou (marcado à mão)
-- ---------------------------------------------------------------------
alter table public.clients add column if not exists review_asked_at date;
alter table public.clients add column if not exists reviewed_at date;

-- client_list usa c.*: recriada para trazer as colunas novas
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
    sum(a.price - a.gift_amount) filter (where a.status = 'concluido' and not a.paid) as to_receive,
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

-- ---------------------------------------------------------------------
-- Acesso: só a dona (painel). O Supabase de produção não dá permissão sozinho.
-- ---------------------------------------------------------------------
alter table public.gift_cards enable row level security;
drop policy if exists admin_all on public.gift_cards;
create policy admin_all on public.gift_cards for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

revoke all on public.gift_cards, public.gift_card_usage, public.client_list, public.client_overview from anon;
grant select, insert, update, delete on public.gift_cards to authenticated, service_role;
grant select on public.gift_card_usage, public.client_list, public.client_overview to authenticated, service_role;

-- Dados de exemplo: apagar também os vales de exemplo
create or replace function public.clear_sample_data()
returns void
language plpgsql
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Acesso negado';
  end if;
  delete from public.gift_cards where is_sample;
  delete from public.transactions where is_sample;
  delete from public.recurring_expenses where is_sample;
  delete from public.appointments where is_sample;
  delete from public.leads where is_sample;
  delete from public.clients where is_sample;
  delete from public.services where is_sample;
end;
$$;

notify pgrst, 'reload schema';
