-- Vale-presente na ficha de quem recebeu.
-- Rode uma vez no SQL Editor do Supabase (depois do vale-presente-e-avaliacao.sql). Pode rodar de novo sem problema.
-- (O mesmo conteúdo está em schema.sql, seção 6c.)

-- Quem recebeu (cliente cadastrada): ligado sozinho no primeiro uso do vale
alter table public.gift_cards add column if not exists recipient_id uuid references public.clients (id) on delete set null;
create index if not exists gift_cards_recipient_idx on public.gift_cards (recipient_id);

-- Vales já usados por outra pessoa: liga agora
update public.gift_cards g
set recipient_id = a.client_id
from (
  select distinct on (gift_card_id) gift_card_id, client_id
  from public.appointments
  where gift_card_id is not null and status <> 'cancelado'
  order by gift_card_id, starts_at
) a
where a.gift_card_id = g.id and g.recipient_id is null and g.buyer_id <> a.client_id;
update public.gift_cards g
set recipient_name = c.name
from public.clients c
where c.id = g.recipient_id and g.recipient_name is null;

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
  -- Primeiro uso por outra pessoa: o vale passa a aparecer também na ficha dela
  update public.gift_cards
  set recipient_id = new.client_id,
      recipient_name = coalesce(recipient_name, (select name from public.clients where id = new.client_id))
  where id = new.gift_card_id and recipient_id is null and buyer_id <> new.client_id;
  return new;
end;
$$;

notify pgrst, 'reload schema';
