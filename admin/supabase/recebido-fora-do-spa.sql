-- =====================================================================
-- Recebido fora do spa (ex.: caiu na conta pessoal)
--   • O atendimento fica quitado na Agenda, mas não entra no Financeiro, não aparece em
--     "Para fazer" e não gera nota fiscal.
--   • Os atendimentos que já existem não mudam.
-- Rode depois do pacote-com-outros-servicos.sql. Pode rodar mais de uma vez.
-- =====================================================================

begin;

alter table public.appointments drop constraint if exists appointments_payment_method_check;
alter table public.appointments add constraint appointments_payment_method_check
  check (payment_method in ('pix', 'credito', 'debito', 'dinheiro', 'pacote', 'vale', 'fora'));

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

commit;

notify pgrst, 'reload schema';
