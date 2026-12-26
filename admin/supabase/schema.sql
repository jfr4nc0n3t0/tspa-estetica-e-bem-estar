-- =====================================================================
-- TSpa · Painel administrativo — script único do banco de dados
--
-- Como usar: Supabase → SQL Editor → New query → cole TUDO → Run.
-- Pode rodar de novo sem perder dados (o script só cria o que falta e
-- atualiza funções e regras de acesso).
--
-- ANTES DE RODAR: troque o e-mail na última seção ("SEU E-MAIL AQUI")
-- pelo e-mail que você vai usar para entrar no painel.
-- =====================================================================

create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;   -- necessário para as regras de conflito de horário

-- ---------------------------------------------------------------------
-- 1. Quem pode usar o painel
-- ---------------------------------------------------------------------
create table if not exists public.admin_users (
  email text primary key
);

-- Retorna true só para o e-mail cadastrado em admin_users.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admin_users
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

-- ---------------------------------------------------------------------
-- 2. Ajustes (uma única linha)
-- ---------------------------------------------------------------------
create table if not exists public.settings (
  id smallint primary key default 1 check (id = 1),
  open_time time not null default '08:00',
  close_time time not null default '20:00',
  room2_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint settings_hours check (close_time > open_time)
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- 3. Serviços
-- ---------------------------------------------------------------------
create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 100),
  duration_min int not null check (duration_min between 10 and 480),
  price numeric(10,2) not null default 0 check (price >= 0),
  needs_professional boolean not null default true,
  active boolean not null default true,
  is_sample boolean not null default false,
  created_at timestamptz not null default now()
);

-- Preço de adicional: quanto custa quando entra junto com outro serviço
-- (ex.: Ritual dos Pés sozinho R$ 55, junto de qualquer outro R$ 35). Vazio: preço normal.
alter table public.services
  add column if not exists addon_price numeric(10,2) check (addon_price is null or addon_price >= 0);

-- Serviços do site (preço zerado: ajuste no painel, em Mais → Serviços).
insert into public.services (name, duration_min, needs_professional)
select v.name, v.duration_min, true
from (values
  ('Massagem Relaxante', 60),
  ('Drenagem Linfática', 60),
  ('Liberação Miofascial', 60),
  ('Hidratação Facial', 50),
  ('Limpeza de Pele', 60),
  ('Ritual dos Pés', 30),
  ('Head Spa Essencial', 30),
  ('Head Spa Imersão', 45),
  ('Head Spa Ritual', 60),
  ('Ritual Leveza', 90),
  ('Ritual Pele Renovada', 110),
  ('Ritual Desacelerar', 75),
  ('Ritual Conexão', 105),
  ('Ritual TSpa', 150)
) as v(name, duration_min)
where not exists (select 1 from public.services);

update public.services set addon_price = 35 where name = 'Ritual dos Pés' and addon_price is null;

-- ---------------------------------------------------------------------
-- 4. Clientes (a anamnese é dado de saúde: protegido pela LGPD)
-- ---------------------------------------------------------------------
create table if not exists public.clients (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 100),
  whatsapp text,
  birthday date,
  allergies text,
  pregnant boolean not null default false,
  massage_pressure text check (massage_pressure in ('leve', 'media', 'firme')),
  preferences text,
  notes text,
  is_sample boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists clients_name_idx on public.clients (lower(name));

-- ---------------------------------------------------------------------
-- 4b. Profissionais (hoje uma; o painel já aceita mais)
-- ---------------------------------------------------------------------
create table if not exists public.professionals (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 100),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Primeira profissional (troque o nome no painel, em Mais → Profissionais).
insert into public.professionals (name)
select 'Thauany Santos'
where not exists (select 1 from public.professionals);

-- ---------------------------------------------------------------------
-- 5. Agendamentos
--    Horários guardados no horário local do spa (Brasília), sem fuso.
-- ---------------------------------------------------------------------
create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete cascade,
  service_id uuid references public.services (id) on delete set null,
  service_name text not null,
  starts_at timestamp not null,
  ends_at timestamp not null,
  room smallint not null default 1 check (room in (1, 2)),
  needs_professional boolean not null default true,
  professional_id uuid references public.professionals (id) on delete restrict,
  price numeric(10,2) not null default 0 check (price >= 0),
  status text not null default 'agendado'
    check (status in ('agendado', 'confirmado', 'concluido', 'faltou', 'cancelado')),
  payment_method text check (payment_method in ('pix', 'credito', 'debito', 'dinheiro', 'pacote')),
  paid boolean not null default false,
  notes text,
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint appointments_time_order check (ends_at > starts_at),
  -- Regra 1: a mesma sala não pode ter dois atendimentos ao mesmo tempo.
  constraint appointments_room_overlap exclude using gist (
    room with =, tsrange(starts_at, ends_at) with &&
  ) where (status not in ('cancelado', 'faltou'))
);
-- Vários serviços no mesmo atendimento (ex.: Head Spa + Ritual dos Pés): ids na ordem escolhida.
-- service_id continua guardando o primeiro, e service_name junta os nomes ("Head Spa + Ritual dos Pés").
alter table public.appointments add column if not exists service_ids uuid[] not null default '{}';

-- Cada atendimento que precisa de profissional fica ligado a uma delas.
alter table public.appointments
  add column if not exists professional_id uuid references public.professionals (id) on delete restrict;
update public.appointments
set professional_id = (select id from public.professionals order by created_at limit 1)
where needs_professional and professional_id is null;

alter table public.appointments drop constraint if exists appointments_professional_required;
alter table public.appointments add constraint appointments_professional_required
  check (not needs_professional or professional_id is not null);

-- Regra 2: cada profissional faz um atendimento por vez (profissionais diferentes podem atender juntas).
alter table public.appointments drop constraint if exists appointments_professional_overlap;
alter table public.appointments add constraint appointments_professional_overlap exclude using gist (
  professional_id with =, tsrange(starts_at, ends_at) with &&
) where (professional_id is not null and status not in ('cancelado', 'faltou'));

create index if not exists appointments_professional_idx on public.appointments (professional_id);

create index if not exists appointments_starts_idx on public.appointments (starts_at);
create index if not exists appointments_client_idx on public.appointments (client_id);

-- Regras 3 e 4: horário de funcionamento e Sala 2 desativada.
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

drop trigger if exists appointments_validate on public.appointments;
create trigger appointments_validate
  before insert or update on public.appointments
  for each row execute function public.validate_appointment();

-- ---------------------------------------------------------------------
-- 6. Financeiro (entradas e despesas)
-- ---------------------------------------------------------------------
create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('entrada', 'despesa')),
  category text not null,
  description text,
  amount numeric(10,2) not null check (amount >= 0),
  date date not null default current_date,
  payment_method text check (payment_method in ('pix', 'credito', 'debito', 'dinheiro', 'pacote')),
  appointment_id uuid unique references public.appointments (id) on delete cascade,
  is_sample boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists transactions_date_idx on public.transactions (date);

-- ---------------------------------------------------------------------
-- 6a. Pacotes de sessões (ex.: 5 sessões de Head Spa)
--     A venda entra no Financeiro UMA vez, na data do pagamento. As sessões usadas
--     depois não geram nova entrada. Concluído e Faltou consomem a sessão;
--     Agendado/Confirmado reservam; Cancelado devolve.
-- ---------------------------------------------------------------------
create table if not exists public.client_packages (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete cascade,
  service_id uuid references public.services (id) on delete set null,
  service_name text not null check (char_length(service_name) between 2 and 120),
  sessions smallint not null check (sessions between 1 and 100),
  price numeric(10,2) not null check (price >= 0),
  paid_at date not null default ((now() at time zone 'America/Sao_Paulo')::date),
  payment_method text not null check (payment_method in ('pix', 'credito', 'debito', 'dinheiro')),
  expires_at date,
  notes text,
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  constraint client_packages_expiry check (expires_at is null or expires_at >= paid_at)
);
create index if not exists client_packages_client_idx on public.client_packages (client_id);

alter table public.appointments add column if not exists package_id uuid references public.client_packages (id) on delete set null;
create index if not exists appointments_package_idx on public.appointments (package_id);
-- Quanto do atendimento sai do pacote. Vazio: o pacote cobre tudo (só o serviço dele).
-- Com outros serviços juntos, cobre a sessão e o resto é cobrado à parte.
alter table public.appointments add column if not exists package_amount numeric(10,2);
alter table public.appointments drop constraint if exists appointments_package_amount;
alter table public.appointments add constraint appointments_package_amount check (package_amount is null or package_amount >= 0);

-- A venda do pacote vira uma entrada no Financeiro (some se o pacote for excluído)
alter table public.transactions add column if not exists package_id uuid unique references public.client_packages (id) on delete cascade;

create or replace function public.sync_package_payment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  client_name text;
begin
  select name into client_name from public.clients where id = new.client_id;
  insert into public.transactions (kind, category, description, amount, date, payment_method, package_id, is_sample)
  values ('entrada', 'Pacotes',
          'Pacote ' || new.sessions || '× ' || new.service_name || ' · ' || coalesce(client_name, 'Cliente'),
          new.price, new.paid_at, new.payment_method, new.id, new.is_sample)
  on conflict (package_id) do update set
    description = excluded.description,
    amount = excluded.amount,
    date = excluded.date,
    payment_method = excluded.payment_method;
  return null;
end;
$$;

drop trigger if exists client_packages_payment on public.client_packages;
create trigger client_packages_payment
  after insert or update on public.client_packages
  for each row execute function public.sync_package_payment();

-- Excluiu o pacote: as sessões dele deixam de estar pagas (voltam para "A receber")
-- em vez de virarem entradas novas no Financeiro.
create or replace function public.release_package_sessions()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  update public.appointments
  set package_id = null, paid = false, payment_method = null
  where package_id = old.id;
  return old;
end;
$$;

drop trigger if exists client_packages_release on public.client_packages;
create trigger client_packages_release
  before delete on public.client_packages
  for each row execute function public.release_package_sessions();

-- Uso de cada pacote (a tela lê daqui)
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

-- Atendimento usando pacote: confere dona do pacote, validade e se ainda há sessão
create or replace function public.check_appointment_package()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  pk public.client_packages;
  taken int;
begin
  if new.package_id is null or new.status = 'cancelado' then
    return new;
  end if;
  -- Só confere quando o vínculo é novo ou o atendimento volta a ocupar sessão
  if tg_op = 'UPDATE' and new.package_id is not distinct from old.package_id and old.status <> 'cancelado' then
    return new;
  end if;

  select * into pk from public.client_packages where id = new.package_id;
  if pk.client_id <> new.client_id then
    raise exception 'Esse pacote é de outra cliente.' using errcode = 'P0001';
  end if;
  if pk.expires_at is not null and new.starts_at::date > pk.expires_at then
    raise exception 'O pacote vence em %. Escolha uma data até lá ou não use o pacote.', to_char(pk.expires_at, 'DD/MM/YYYY')
      using errcode = 'P0001';
  end if;
  select count(*) into taken from public.appointments
  where package_id = new.package_id and status <> 'cancelado' and id <> new.id;
  if taken >= pk.sessions then
    raise exception 'O pacote já não tem sessões disponíveis (% de %).', taken, pk.sessions using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists appointments_package on public.appointments;
create trigger appointments_package
  before insert or update on public.appointments
  for each row execute function public.check_appointment_package();

-- ---------------------------------------------------------------------
-- 6c. Vale-presente (saldo em reais)
--     Quem compra fica cadastrada como cliente. O valor entra no Financeiro UMA vez,
--     na data do pagamento (categoria "Vale-presente"). Cada atendimento pago com o vale
--     desconta do saldo e não gera nova entrada; pode ser usado em mais de uma visita até
--     a validade (30 dias a partir da data do presente). Concluído e Faltou usam o saldo;
--     Agendado/Confirmado reservam; Cancelado devolve.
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
-- Quem recebeu (cliente cadastrada): ligado sozinho no primeiro uso do vale
alter table public.gift_cards add column if not exists recipient_id uuid references public.clients (id) on delete set null;
create index if not exists gift_cards_recipient_idx on public.gift_cards (recipient_id);
-- Cuidados dados no vale (o agendamento já abre com eles)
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


-- Atendimento pago (todo ou em parte) com um vale
alter table public.appointments add column if not exists gift_card_id uuid references public.gift_cards (id) on delete set null;
alter table public.appointments add column if not exists gift_amount numeric(10,2) not null default 0 check (gift_amount >= 0);
create index if not exists appointments_gift_idx on public.appointments (gift_card_id);
alter table public.appointments drop constraint if exists appointments_payment_method_check;
alter table public.appointments add constraint appointments_payment_method_check
  check (payment_method in ('pix', 'credito', 'debito', 'dinheiro', 'pacote', 'vale', 'fora'));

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
  -- Primeiro uso por outra pessoa: o vale passa a aparecer também na ficha dela.
  -- Vale "para distribuir" não fica preso a ninguém (cada agendamento desconta, de quem for).
  update public.gift_cards
  set recipient_id = new.client_id,
      recipient_name = coalesce(recipient_name, (select name from public.clients where id = new.client_id))
  where id = new.gift_card_id and recipient_id is null and buyer_id <> new.client_id and not shared;
  return new;
end;
$$;

drop trigger if exists appointments_gift on public.appointments;
create trigger appointments_gift
  before insert or update on public.appointments
  for each row execute function public.check_appointment_gift();

-- Data em que o pagamento foi feito (pode ser antes do atendimento: quem paga adiantado).
-- A entrada no Financeiro usa essa data; remarcar o atendimento não muda o mês do dinheiro.
alter table public.appointments add column if not exists paid_at date;
-- Pagos antigos: mesma data da entrada que já existe (nenhum mês passado muda de valor)
update public.appointments a
set paid_at = coalesce((select t.date from public.transactions t where t.appointment_id = a.id), a.starts_at::date)
where a.paid and a.paid_at is null and a.payment_method is distinct from 'fora';

-- Preenche/limpa paid_at antes de salvar:
--   • não pago → sem data
--   • pago sem data → hoje, se o atendimento ainda vai acontecer (pagou adiantado);
--                     a data do atendimento, se já aconteceu (pagou na hora, registrou depois)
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
  -- Recebido fora do spa (conta pessoal): quitado só na agenda, sem data de caixa (não entra no Financeiro nem em Notas)
  if new.payment_method = 'fora' then
    if new.invoice_status is not null then
      raise exception 'Esse atendimento já tem nota pedida ou emitida. Volte a nota para “A pedir” em Notas fiscais antes de marcar como recebido fora do spa.'
        using errcode = 'P0001';
    end if;
    new.paid := true;
    new.paid_at := null;
    return new;
  end if;
  if not new.paid then
    new.paid_at := null;
  elsif new.paid_at is null then
    new.paid_at := least(today, new.starts_at::date);
  end if;
  return new;
end;
$$;

drop trigger if exists appointments_paid_at on public.appointments;
create trigger appointments_paid_at
  before insert or update on public.appointments
  for each row execute function public.fill_paid_at();

-- Agendamento pago → cria/atualiza a entrada (na data do pagamento). Desmarcou "pago" ou cancelou → remove.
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

drop trigger if exists appointments_payment on public.appointments;
create trigger appointments_payment
  after insert or update on public.appointments
  for each row execute function public.sync_appointment_payment();

-- ---------------------------------------------------------------------
-- 6b. Despesas fixas (ex.: aluguel): lançadas sozinhas todo mês
-- ---------------------------------------------------------------------
create table if not exists public.recurring_expenses (
  id uuid primary key default gen_random_uuid(),
  description text not null check (char_length(description) between 2 and 120),
  category text not null,
  amount numeric(10,2) not null check (amount >= 0),
  day_of_month smallint not null check (day_of_month between 1 and 31),
  payment_method text check (payment_method in ('pix', 'credito', 'debito', 'dinheiro', 'pacote')),
  active boolean not null default true,
  start_month date not null,          -- primeiro mês (dia 1)
  generated_until date,               -- último mês já lançado (dia 1)
  is_sample boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.transactions
  add column if not exists recurring_id uuid references public.recurring_expenses (id) on delete set null;
create index if not exists transactions_recurring_idx on public.transactions (recurring_id);

-- Despesa paga ou a pagar (as fixas entram todo mês como "a pagar")
alter table public.transactions add column if not exists paid boolean not null default true;
alter table public.transactions add column if not exists paid_at date;
alter table public.transactions drop constraint if exists transactions_paid_at;
alter table public.transactions
  add constraint transactions_paid_at check (paid or paid_at is null);
create index if not exists transactions_unpaid_idx on public.transactions (date) where not paid;

-- Lança as despesas fixas que faltam até o mês atual. O painel chama ao abrir o Financeiro.
-- Cada mês é lançado uma única vez: se você apagar o lançamento de um mês, ele não volta.
create or replace function public.generate_recurring_expenses()
returns integer
language plpgsql
set search_path = public
as $$
declare
  r public.recurring_expenses;
  current_month date := date_trunc('month', (now() at time zone 'America/Sao_Paulo')::date)::date;
  m date;
  last_day int;
  created int := 0;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado';
  end if;

  for r in select * from public.recurring_expenses where active for update loop
    m := coalesce((r.generated_until + interval '1 month')::date, r.start_month);
    if m < r.start_month then
      m := r.start_month;
    end if;
    while m <= current_month loop
      last_day := extract(day from (m + interval '1 month' - interval '1 day'))::int;
      insert into public.transactions
        (kind, category, description, amount, date, payment_method, recurring_id, is_sample, paid)
      values
        ('despesa', r.category, r.description, r.amount, m + (least(r.day_of_month, last_day) - 1),
         r.payment_method, r.id, r.is_sample, false);
      update public.recurring_expenses set generated_until = m where id = r.id;
      created := created + 1;
      m := (m + interval '1 month')::date;
    end loop;
  end loop;
  return created;
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Leads (funil)
-- ---------------------------------------------------------------------
create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 100),
  whatsapp text not null check (char_length(whatsapp) between 8 and 20),
  source text not null default 'outro'
    check (source in ('instagram', 'whatsapp', 'indicacao', 'google', 'site', 'outro')),
  interest text check (char_length(interest) <= 300),
  notes text,
  stage text not null default 'novo'
    check (stage in ('novo', 'em_contato', 'agendou', 'perdido')),
  consent boolean not null default false,
  consent_at timestamptz,
  client_id uuid references public.clients (id) on delete set null,
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists leads_stage_idx on public.leads (stage, created_at desc);

-- Último contato com o lead (WhatsApp ou mudança de etapa): mede se ele está quente ou esfriando.
alter table public.leads add column if not exists last_contact_at timestamptz;

-- Envios repetidos do formulário: quantas vezes a pessoa enviou e quando foi o último
alter table public.leads add column if not exists submissions integer not null default 1;
alter table public.leads add column if not exists last_submission_at timestamptz;
update public.leads set last_submission_at = created_at where last_submission_at is null;
alter table public.leads alter column last_submission_at set default now();

-- Telefone "comparável": só dígitos e sem o 55 do Brasil (8399999… = 558399999…)
create or replace function public.phone_key(phone text)
returns text
language sql
immutable
as $$
  select case
    when length(d) >= 12 and left(d, 2) = '55' then substr(d, 3)
    else d
  end
  from (select regexp_replace(coalesce(phone, ''), '\D', '', 'g') as d) x;
$$;

-- Recebe o formulário do site (tspa.com.br/agendar). Única porta de entrada do visitante:
-- ele não lê nada, só envia. Junta envios repetidos do mesmo WhatsApp.
--   'novo'       → lead novo
--   'cliente'    → lead novo, já ligado à cliente cadastrada com esse WhatsApp
--   'atualizado' → já havia lead em aberto com esse número: junta os interesses e anota
--   'ignorado'   → o mesmo número enviou há menos de 10 minutos
create or replace function public.submit_lead(
  p_name text,
  p_whatsapp text,
  p_interest text default null,
  p_source text default 'site'
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_digits text := regexp_replace(coalesce(p_whatsapp, ''), '\D', '', 'g');
  v_key text := public.phone_key(p_whatsapp);
  v_interest text := nullif(btrim(coalesce(p_interest, '')), '');
  v_source text := case when p_source in ('instagram', 'whatsapp', 'indicacao', 'google', 'site', 'outro') then p_source else 'site' end;
  v_open public.leads;
  v_client uuid;
  v_when text := to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM "às" HH24:MI');
  v_merged text;
begin
  if char_length(v_name) not between 2 and 100
     or char_length(v_digits) not between 10 and 13
     or char_length(coalesce(v_interest, '')) > 300 then
    raise exception 'Dados inválidos' using errcode = '22023';
  end if;

  -- Proteção geral: no máximo 30 envios por hora (robôs que chamem a API direto)
  if (select count(*) from public.leads where last_submission_at > now() - interval '1 hour') >= 30 then
    raise exception 'Muitos envios' using errcode = 'P0001';
  end if;

  select * into v_open
  from public.leads
  where public.phone_key(whatsapp) = v_key and stage in ('novo', 'em_contato')
  order by created_at desc
  limit 1;

  if found then
    if v_open.last_submission_at > now() - interval '10 minutes' then
      return 'ignorado';
    end if;
    -- Junta os interesses sem repetir
    select string_agg(item, ', ' order by first_pos)
    into v_merged
    from (
      select btrim(item) as item, min(pos) as first_pos
      from unnest(string_to_array(concat_ws(', ', v_open.interest, v_interest), ',')) with ordinality as t(item, pos)
      where btrim(item) <> ''
      group by btrim(item)
    ) u;
    update public.leads
    set interest = left(v_merged, 300),
        notes = concat_ws(E'\n', notes, 'Enviou o formulário de novo em ' || v_when || '.'),
        submissions = submissions + 1,
        last_submission_at = now()
    where id = v_open.id;
    return 'atualizado';
  end if;

  select id into v_client from public.clients where public.phone_key(whatsapp) = v_key limit 1;

  insert into public.leads
    (name, whatsapp, interest, source, consent, consent_at, client_id, notes, last_submission_at)
  values
    (v_name, v_digits, v_interest, v_source, true, now(), v_client,
     case when v_client is not null then 'Já é cliente.' end, now());

  return case when v_client is not null then 'cliente' else 'novo' end;
end;
$$;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists leads_touch on public.leads;
create trigger leads_touch
  before update on public.leads
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 8. Resumo por cliente (visitas, total gasto, última e próxima visita)
-- ---------------------------------------------------------------------
create or replace view public.client_stats
with (security_invoker = true) as
select
  c.id as client_id,
  count(a.id) filter (where a.status = 'concluido') as visits,
  coalesce(sum(a.price) filter (where a.status = 'concluido'), 0) as total_spent,
  max(a.starts_at) filter (where a.status = 'concluido') as last_visit,
  min(a.starts_at) filter (
    where a.status in ('agendado', 'confirmado')
      and a.starts_at >= (now() at time zone 'America/Sao_Paulo')
  ) as next_visit
from public.clients c
left join public.appointments a on a.client_id = c.id
group by c.id;

-- ---------------------------------------------------------------------
-- 8b. Clientes sem cadastro repetido
--     Bloqueia uma cliente nova (ou edição) com o mesmo WhatsApp ou o mesmo
--     nome de outra. O nome é comparado sem acentos, maiúsculas e espaços extras
--     ("Ana  Lúcia" = "ana lucia"); o WhatsApp, sem o 55 do Brasil.
-- ---------------------------------------------------------------------
create or replace function public.name_key(name text)
returns text
language sql
immutable
as $$
  select btrim(regexp_replace(
    translate(lower(coalesce(name, '')), 'áàâãäåéèêëíìîïóòôõöúùûüçñý', 'aaaaaaeeeeiiiiooooouuuucny'),
    '\s+', ' ', 'g'));
$$;

create index if not exists clients_name_key_idx on public.clients (public.name_key(name));
create index if not exists clients_phone_key_idx on public.clients (public.phone_key(whatsapp));

create or replace function public.check_client_duplicate()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_other text;
begin
  new.name := btrim(regexp_replace(new.name, '\s+', ' ', 'g'));
  new.whatsapp := nullif(regexp_replace(coalesce(new.whatsapp, ''), '\D', '', 'g'), '');

  if new.whatsapp is not null
     and (tg_op = 'INSERT' or public.phone_key(new.whatsapp) is distinct from public.phone_key(old.whatsapp)) then
    select name into v_other
    from public.clients
    where public.phone_key(whatsapp) = public.phone_key(new.whatsapp) and id <> new.id
    limit 1;
    if found then
      raise exception 'Já existe uma cliente com esse WhatsApp: %.', v_other using errcode = 'P0001';
    end if;
  end if;

  if tg_op = 'INSERT' or public.name_key(new.name) <> public.name_key(old.name) then
    select name into v_other
    from public.clients
    where public.name_key(name) = public.name_key(new.name) and id <> new.id
    limit 1;
    if found then
      raise exception 'Já existe uma cliente chamada %. Se for outra pessoa, inclua o sobrenome.', v_other
        using errcode = 'P0001';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists clients_no_duplicate on public.clients;
create trigger clients_no_duplicate
  before insert or update on public.clients
  for each row execute function public.check_client_duplicate();

-- Trava definitiva no banco. Só é criada quando não há repetidas antigas;
-- se houver, o painel mostra o filtro "Repetidas" para você resolver e rodar o script de novo.
do $$
begin
  if not exists (
    select 1 from public.clients where whatsapp is not null
    group by public.phone_key(whatsapp) having count(*) > 1
  ) then
    create unique index if not exists clients_phone_unique
      on public.clients (public.phone_key(whatsapp)) where whatsapp is not null;
  else
    raise notice 'Há clientes com o mesmo WhatsApp. Resolva pelo filtro "Repetidas" do painel e rode o script de novo.';
  end if;

  if not exists (
    select 1 from public.clients group by public.name_key(name) having count(*) > 1
  ) then
    create unique index if not exists clients_name_unique on public.clients (public.name_key(name));
  else
    raise notice 'Há clientes com o mesmo nome. Resolva pelo filtro "Repetidas" do painel e rode o script de novo.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 8c. Lista de clientes com indicadores (a tela busca aos poucos, com filtros)
--     visitas, total gasto, ticket médio, a receber, faltas, primeira/última/próxima visita
-- ---------------------------------------------------------------------
-- Avaliação no Google: quando pedimos e se a cliente avaliou (marcado à mão)
alter table public.clients add column if not exists review_asked_at date;
alter table public.clients add column if not exists reviewed_at date;

-- Nota fiscal: CPF da cliente, etapa da nota no atendimento, contador
-- CPF: só os 11 números (o painel mostra com pontos e traço)
alter table public.clients add column if not exists cpf text;
alter table public.clients drop constraint if exists clients_cpf_format;
alter table public.clients add constraint clients_cpf_format check (cpf is null or cpf ~ '^[0-9]{11}$');

-- Endereço (opcional): vai no pedido de nota ao contador
alter table public.clients add column if not exists address_cep text check (address_cep is null or address_cep ~ '^[0-9]{8}$');
alter table public.clients add column if not exists address_street text check (address_street is null or char_length(address_street) <= 150);
alter table public.clients add column if not exists address_number text check (address_number is null or char_length(address_number) <= 20);
alter table public.clients add column if not exists address_complement text check (address_complement is null or char_length(address_complement) <= 80);
alter table public.clients add column if not exists address_district text check (address_district is null or char_length(address_district) <= 80);
alter table public.clients add column if not exists address_city text check (address_city is null or char_length(address_city) <= 80);
alter table public.clients add column if not exists address_state text check (address_state is null or address_state ~ '^[A-Z]{2}$');

-- Nota fiscal de cada atendimento: vazio = a pedir; pedida (enviada ao contador); emitida (com número)
alter table public.appointments add column if not exists invoice_status text;
alter table public.appointments drop constraint if exists appointments_invoice_status;
alter table public.appointments add constraint appointments_invoice_status check (invoice_status is null or invoice_status in ('pedida', 'emitida'));
alter table public.appointments add column if not exists invoice_requested_at date;
alter table public.appointments add column if not exists invoice_number text check (invoice_number is null or char_length(invoice_number) <= 40);
alter table public.appointments add column if not exists invoice_url text check (invoice_url is null or char_length(invoice_url) <= 500);
alter table public.appointments add column if not exists invoice_issued_at date;
create index if not exists appointments_invoice_idx on public.appointments (invoice_status, starts_at) where status = 'concluido' and paid;

-- WhatsApp do contador e a partir de quando o painel acompanha as notas
-- (atendimentos antes dessa data não entram em "A pedir")
alter table public.settings add column if not exists accountant_whatsapp text;
-- Pedido das notas: escolher a conversa na hora (ex.: grupo com o contador) em vez do número
alter table public.settings add column if not exists accountant_pick_chat boolean not null default false;
alter table public.settings add column if not exists invoices_since date not null default ((now() at time zone 'America/Sao_Paulo')::date);

-- ---------------------------------------------------------------------
-- 8d. Notificações no celular (resumo do dia e lembrete antes do atendimento)
--     O envio é feito pela função push-agenda (veja admin/NOTIFICACOES.md).
-- ---------------------------------------------------------------------
alter table public.settings add column if not exists notify_daily_time time not null default '07:30';
alter table public.settings add column if not exists notify_before_min smallint not null default 30;
alter table public.settings drop constraint if exists settings_notify_before;
alter table public.settings add constraint settings_notify_before check (notify_before_min between 5 and 240);

-- Meta de atendimentos por mês: valor inicial (as metas de cada mês ficam em monthly_goals)
alter table public.settings add column if not exists monthly_goal smallint not null default 45;
alter table public.settings drop constraint if exists settings_monthly_goal;
alter table public.settings add constraint settings_monthly_goal check (monthly_goal between 1 and 999);

-- Meta de cada mês. Vale do mês em que foi definida em diante, até outra meta;
-- mudar a meta de um mês não mexe nos anteriores.
create table if not exists public.monthly_goals (
  month date primary key check (extract(day from month) = 1),
  goal smallint not null check (goal between 1 and 999),
  updated_at timestamptz not null default now()
);
alter table public.monthly_goals enable row level security;
drop policy if exists admin_all on public.monthly_goals;
create policy admin_all on public.monthly_goals for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.monthly_goals from anon;
grant select, insert, update, delete on public.monthly_goals to authenticated, service_role;

-- Ponto de partida: a meta que já estava salva vale para todos os meses até hoje
insert into public.monthly_goals (month, goal)
select date '2020-01-01', monthly_goal from public.settings
where id = 1 and not exists (select 1 from public.monthly_goals);

-- Mês atual ou futuro: vale dele em diante. Mês passado: corrige só ele.
create or replace function public.set_monthly_goal(p_month date, p_goal int)
returns void
language plpgsql
set search_path = public
as $$
declare
  m date := date_trunc('month', p_month)::date;
  next_m date := (date_trunc('month', p_month) + interval '1 month')::date;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado';
  end if;
  if p_goal is null or p_goal not between 1 and 999 then
    raise exception 'Digite uma meta entre 1 e 999 atendimentos.' using errcode = 'P0001';
  end if;
  -- Corrigindo um mês que já passou: o seguinte guarda a meta que tinha
  if m < date_trunc('month', now() at time zone 'America/Sao_Paulo')::date then
    insert into public.monthly_goals (month, goal)
    select next_m, coalesce(
      (select g.goal from public.monthly_goals g where g.month <= m order by g.month desc limit 1),
      (select s.monthly_goal from public.settings s where s.id = 1))
    on conflict (month) do nothing;
  end if;
  insert into public.monthly_goals (month, goal) values (m, p_goal)
  on conflict (month) do update set goal = excluded.goal, updated_at = now();
end;
$$;
revoke all on function public.set_monthly_goal(date, int) from public, anon;
grant execute on function public.set_monthly_goal(date, int) to authenticated;

-- Aparelhos que recebem as notificações (um por celular/navegador ativado)
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  endpoint text not null unique check (endpoint like 'https://%'),
  p256dh text not null,
  auth text not null,
  device text,
  created_at timestamptz not null default now(),
  last_success_at timestamptz
);

-- O que já foi enviado (para não repetir). Só a função de envio lê e escreve.
create table if not exists public.push_log (
  kind text not null check (kind in ('resumo', 'lembrete')),
  ref text not null,
  sent_at timestamptz not null default now(),
  primary key (kind, ref)
);
delete from public.push_log where sent_at < now() - interval '30 days';

-- ---------------------------------------------------------------------
-- 8e. Mensagens editáveis (Mais → Mensagens)
--     Guarda só os textos que a dona mudou; sem linha = texto original (fica no código).
--     As mensagens "site_..." são lidas pelo site, pela função site_messages().
-- ---------------------------------------------------------------------
create table if not exists public.message_templates (
  key text primary key check (key ~ '^[a-z][a-z_]{2,40}$'),
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  updated_at timestamptz not null default now()
);

create or replace function public.site_messages()
returns table (key text, body text)
language sql
stable
security definer
set search_path = public
as $$
  select m.key, m.body from public.message_templates m where m.key like 'site\_%';
$$;

-- ---------------------------------------------------------------------
-- 8d. Nota do mês (fechamento: o que ficou sem nota individual vai numa nota só, no nome da empresa)
-- ---------------------------------------------------------------------
-- Um registro por mês fechado (o número da nota fica aqui)
create table if not exists public.invoice_months (
  month date primary key check (extract(day from month) = 1),
  status text not null default 'pedida' check (status in ('pedida', 'emitida')),
  requested_at date not null default ((now() at time zone 'America/Sao_Paulo')::date),
  invoice_number text check (invoice_number is null or char_length(invoice_number) <= 40),
  invoice_url text check (invoice_url is null or char_length(invoice_url) <= 500),
  issued_at date,
  total numeric(12,2) not null default 0,
  appointments int not null default 0,
  created_at timestamptz not null default now()
);

-- Atendimento na nota do mês: invoice_status = 'mes' e invoice_month = o mês
alter table public.appointments add column if not exists invoice_month date references public.invoice_months (month) on delete set null;
alter table public.appointments drop constraint if exists appointments_invoice_status;
alter table public.appointments add constraint appointments_invoice_status check (invoice_status is null or invoice_status in ('pedida', 'emitida', 'mes'));

-- Nome que vai na nota do mês
alter table public.settings add column if not exists month_invoice_name text not null default 'Thauany (TSpa)' check (char_length(month_invoice_name) between 2 and 120);

alter table public.gift_cards add column if not exists invoice_month date references public.invoice_months (month) on delete set null;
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

-- gift_card_usage usa g.*: recriada para trazer as colunas da nota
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


-- Acesso: só o painel
alter table public.invoice_months enable row level security;
drop policy if exists admin_all on public.invoice_months;
create policy admin_all on public.invoice_months for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.invoice_months from anon;
grant select, insert, update, delete on public.invoice_months to authenticated, service_role;
revoke all on function public.close_invoice_month(date, uuid[], uuid[]) from public;
revoke all on function public.reopen_invoice_month(date) from public;
grant execute on function public.close_invoice_month(date, uuid[], uuid[]) to authenticated;
grant execute on function public.reopen_invoice_month(date) to authenticated;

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

-- ---------------------------------------------------------------------
-- 9. Segurança: Row Level Security (RLS)
--    • Painel: só o e-mail de admin_users lê e escreve.
--    • Formulário público (anon): só pode INSERIR lead, nunca ler.
-- ---------------------------------------------------------------------
alter table public.admin_users  enable row level security;
alter table public.settings     enable row level security;
alter table public.services     enable row level security;
alter table public.professionals enable row level security;
alter table public.clients      enable row level security;
alter table public.appointments enable row level security;
alter table public.transactions enable row level security;
alter table public.leads        enable row level security;
alter table public.recurring_expenses enable row level security;
alter table public.client_packages enable row level security;
alter table public.gift_cards   enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.message_templates enable row level security;
alter table public.push_log   enable row level security;   -- sem política: só a função de envio (service role) acessa

do $$
declare
  t text;
begin
  foreach t in array array['settings', 'services', 'professionals', 'clients', 'appointments', 'transactions', 'recurring_expenses', 'leads', 'push_subscriptions', 'client_packages', 'gift_cards', 'message_templates'] loop
    execute format('drop policy if exists admin_all on public.%I', t);
    execute format(
      'create policy admin_all on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())',
      t);
  end loop;
end;
$$;

-- O visitante não grava direto na tabela: só pela função submit_lead (que junta repetidos)
drop policy if exists public_insert_lead on public.leads;

-- Permissões: o visitante anônimo não acessa nada além de inserir lead.
revoke all on all tables in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;

grant select, insert, update, delete on all tables in schema public to authenticated;
-- Chave de serviço (usada só pela função de notificações, no servidor): acesso às tabelas.
-- Projetos novos do Supabase não dão essa permissão sozinhos para tabelas criadas pelo SQL Editor.
grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
revoke all on public.admin_users from authenticated;
revoke all on public.push_log from authenticated;
revoke all on function public.submit_lead(text, text, text, text) from public;
grant execute on function public.submit_lead(text, text, text, text) to anon, authenticated;
revoke all on function public.site_messages() from public;
grant execute on function public.site_messages() to anon, authenticated;

grant execute on function public.is_admin() to authenticated;

-- ---------------------------------------------------------------------
-- 10. Dados de exemplo (botões em Mais → Ajustes)
--     Tudo marcado com is_sample = true, para apagar sem tocar no resto.
-- ---------------------------------------------------------------------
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

create or replace function public.load_sample_data()
returns void
language plpgsql
set search_path = public
as $$
declare
  today date := (now() at time zone 'America/Sao_Paulo')::date;
  s public.settings;
  c uuid[];
  sv uuid[];
  sv_name text[] := array['Massagem Relaxante (exemplo)', 'Head Spa Ritual (exemplo)', 'Limpeza de Pele (exemplo)', 'Ofurô (exemplo)'];
  sv_dur int[] := array[60, 60, 60, 60];
  sv_price numeric[] := array[180, 220, 160, 90];
  sv_prof boolean[] := array[true, true, true, false];
  r record;
  new_id uuid;
  prof uuid;
  i int;
  start_ts timestamp;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado';
  end if;

  perform public.clear_sample_data();
  select * into s from public.settings where id = 1;
  select id into prof from public.professionals where active order by created_at limit 1;

  for i in 1..4 loop
    insert into public.services (name, duration_min, price, needs_professional, is_sample)
    values (sv_name[i], sv_dur[i], sv_price[i], sv_prof[i], true)
    returning id into new_id;
    sv := sv || new_id;
  end loop;

  for r in
    select * from (values
      ('Ana Beatriz Lima (exemplo)',  '83999990001', date '1990-03-14', 'Nenhuma',         false, 'media', 'Prefere óleo sem perfume.'),
      ('Carla Mendes (exemplo)',      '83999990002', date '1985-07-02', 'Lavanda',         false, 'firme', 'Gosta de música baixa.'),
      ('Juliana Rocha (exemplo)',     '83999990003', date '1994-11-28', null,              true,  'leve',  'Gestante de 5 meses.'),
      ('Fernanda Alves (exemplo)',    '83999990004', null,              'Látex',           false, 'media', null),
      ('Patrícia Souza (exemplo)',    '83999990005', date '1979-01-09', null,              false, 'firme', 'Tensão nos ombros.'),
      ('Marina Costa (exemplo)',      '83999990006', null,              null,              false, 'leve',  null)
    ) as t(name, whatsapp, birthday, allergies, pregnant, pressure, preferences)
  loop
    insert into public.clients (name, whatsapp, birthday, allergies, pregnant, massage_pressure, preferences, is_sample)
    values (r.name, r.whatsapp, r.birthday, r.allergies, r.pregnant, r.pressure, r.preferences, true)
    returning id into new_id;
    c := c || new_id;
  end loop;

  -- day: dias a partir de hoje · minute: minutos após a abertura · svc/cli: posição nas listas acima
  for r in
    select * from (values
      (-6,  60, 1, 1, 1, 'concluido',  true,  'pix'),
      (-5, 120, 1, 2, 2, 'concluido',  true,  'credito'),
      (-4,  60, 1, 3, 3, 'faltou',     false, null),
      (-3, 180, 1, 1, 4, 'concluido',  true,  'dinheiro'),
      (-2,  60, 1, 2, 5, 'concluido',  false, null),
      (-1, 240, 1, 3, 6, 'concluido',  true,  'debito'),
      ( 0,  60, 1, 1, 2, 'confirmado', false, null),
      ( 0,  60, 2, 4, 5, 'confirmado', false, null),
      ( 0, 180, 1, 2, 1, 'agendado',   false, null),
      ( 0, 300, 1, 3, 4, 'agendado',   false, null),
      ( 1, 120, 1, 1, 3, 'agendado',   false, null),
      ( 2,  60, 1, 2, 6, 'confirmado', false, null),
      ( 3, 240, 1, 1, 2, 'agendado',   false, null),
      ( 5, 120, 1, 3, 5, 'agendado',   false, null)
    ) as t(day, minute, room, svc, cli, status, paid, method)
  loop
    begin
      start_ts := (today + r.day) + s.open_time + make_interval(mins => r.minute);
      insert into public.appointments
        (client_id, service_id, service_name, starts_at, ends_at, room, needs_professional, professional_id,
         price, status, payment_method, paid, is_sample)
      values
        (c[r.cli], sv[r.svc], replace(sv_name[r.svc], ' (exemplo)', ''), start_ts,
         start_ts + make_interval(mins => sv_dur[r.svc]), r.room, sv_prof[r.svc],
         case when sv_prof[r.svc] then prof end,
         sv_price[r.svc], r.status, r.method, r.paid, true);
    exception when others then
      null; -- ignora o que não couber (ex.: Sala 2 desativada ou horário fora do expediente)
    end;
  end loop;

  insert into public.recurring_expenses (description, category, amount, day_of_month, payment_method, start_month, generated_until, is_sample)
  values ('Aluguel da sala (exemplo)', 'Aluguel', 1200, 5, 'pix', date_trunc('month', today)::date, date_trunc('month', today)::date, true)
  returning id into new_id;
  insert into public.transactions (kind, category, description, amount, date, payment_method, recurring_id, is_sample)
  values ('despesa', 'Aluguel', 'Aluguel da sala (exemplo)', 1200, date_trunc('month', today)::date + 4, 'pix', new_id, true);

  insert into public.transactions (kind, category, description, amount, date, payment_method, is_sample)
  values
    ('despesa', 'Produtos',      'Óleos e máscaras (exemplo)',   340, today - 3, 'credito', true),
    ('despesa', 'Energia/Água',  'Conta de energia (exemplo)',   210, today - 8, 'pix', true),
    ('despesa', 'Marketing',     'Impulsionamento (exemplo)',    150, today - 2, 'credito', true),
    ('despesa', 'Lavanderia',    'Toalhas e lençóis (exemplo)',   90, today - 1, 'dinheiro', true),
    ('entrada', 'Produtos',      'Venda de óleo (exemplo)',       60, today - 2, 'pix', true);

  insert into public.leads (name, whatsapp, source, interest, notes, stage, consent, consent_at, is_sample, created_at, last_contact_at)
  values
    ('Renata Dias (exemplo)',    '83999990101', 'instagram', 'Head Spa Ritual',         null,                  'novo',       true, now(), true, now() - interval '2 hours',  null),
    ('Luana Freitas (exemplo)',  '83999990102', 'site',      'Massagem Relaxante',      null,                  'novo',       true, now(), true, now() - interval '8 days',   null),
    ('Bianca Torres (exemplo)',  '83999990103', 'indicacao', 'Ritual TSpa de presente', 'Indicada pela Ana.',  'em_contato', true, now(), true, now() - interval '5 days',   now() - interval '3 days'),
    ('Sofia Nunes (exemplo)',    '83999990104', 'google',    'Drenagem Linfática',      'Pediu valores.',      'em_contato', true, now(), true, now() - interval '12 days',  now() - interval '9 days'),
    ('Helena Prado (exemplo)',   '83999990105', 'instagram', 'Limpeza de Pele',         null,                  'agendou',    true, now(), true, now() - interval '6 days',   now() - interval '5 days'),
    ('Tatiane Melo (exemplo)',   '83999990106', 'whatsapp',  'Head Spa Essencial',      'Achou longe.',        'perdido',    true, now(), true, now() - interval '9 days',   now() - interval '8 days');
  update public.leads set last_submission_at = created_at where is_sample;
end;
$$;

revoke all on function public.load_sample_data() from public, anon;
revoke all on function public.clear_sample_data() from public, anon;
revoke all on function public.generate_recurring_expenses() from public, anon;
grant execute on function public.generate_recurring_expenses() to authenticated;
grant execute on function public.load_sample_data() to authenticated;
grant execute on function public.clear_sample_data() to authenticated;

-- =====================================================================
-- Nota pelo pagamento: sinal, pacotes, crédito e nota de atendimento cancelado
--   • A nota segue o dinheiro: entra em "A pedir" no dia em que a cliente pagou
--     (sinal, restante, adiantado, pacote ou crédito) e conta no mês do pagamento.
--   • Sinal: parte paga antes do atendimento, com nota própria (ou uma nota só ao quitar).
--   • Pacote: uma nota na venda, pelo valor total; as sessões não geram nota.
--   • Crédito: a cliente pagou um valor e ainda não agendou (vale no nome dela).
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

-- Clientes com visitas, gasto e "a receber" (sem o que já veio de vale, pacote ou sinal)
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
  if new.paid and new.status <> 'cancelado' and due > 0 and new.payment_method is distinct from 'fora' then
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

-- Valor da nota do atendimento: preço − vale − pacote − sinal (o sinal sai fora quando tem nota própria)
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

-- =====================================================================
-- Taxas da maquininha e do link de pagamento
--   • Cada pagamento guarda como foi feito (maquininha ou link, bandeira, parcelas e quem paga
--     o acréscimo). A entrada do Financeiro guarda a taxa em reais, calculada na hora.
--   • Mudar as taxas não mexe no que já foi lançado (só com "recalcular", em Taxas do cartão).
--   • Pagamentos antigos no cartão ficam sem taxa até completar a bandeira e as parcelas.
--   • Não muda preços, notas fiscais nem o valor cobrado da cliente. Pode rodar mais de uma vez.
-- =====================================================================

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

-- ---------------------------------------------------------------------
-- 11. SEU E-MAIL AQUI — troque pelo e-mail que você vai usar no login
-- ---------------------------------------------------------------------
insert into public.admin_users (email)
values ('tsparefugio@gmail.com')
on conflict (email) do nothing;
