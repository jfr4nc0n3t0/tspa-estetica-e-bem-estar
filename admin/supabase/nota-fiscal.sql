-- CPF e endereço da cliente e notas fiscais dos atendimentos (pedido ao contador).
-- Rode no SQL Editor do Supabase. Pode rodar mais de uma vez.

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
alter table public.settings add column if not exists invoices_since date not null default ((now() at time zone 'America/Sao_Paulo')::date);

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

revoke all on public.client_list, public.client_overview from anon;
grant select on public.client_list, public.client_overview to authenticated, service_role;

notify pgrst, 'reload schema';
