-- Nota do mês: no fechamento, os atendimentos sem nota individual vão para uma nota só,
-- no nome da empresa, com os serviços e os valores.
-- Rode no SQL Editor do Supabase depois do nota-fiscal.sql. Pode rodar mais de uma vez.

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

-- Fechar o mês: põe os atendimentos escolhidos na nota do mês (tudo de uma vez)
create or replace function public.close_invoice_month(p_month date, p_ids uuid[])
returns void
language plpgsql
set search_path = public
as $$
declare
  v_total numeric(12,2);
  v_count int;
begin
  if not public.is_admin() then
    raise exception 'Acesso negado';
  end if;
  if extract(day from p_month) <> 1 then
    raise exception 'Mês inválido';
  end if;

  select coalesce(sum(price), 0), count(*) into v_total, v_count
  from public.appointments
  where id = any (p_ids)
    and status = 'concluido' and paid and invoice_status is null
    and starts_at >= p_month and starts_at < (p_month + interval '1 month');

  insert into public.invoice_months (month, total, appointments)
  values (p_month, v_total, v_count)
  on conflict (month) do update
    set total = public.invoice_months.total + excluded.total,
        appointments = public.invoice_months.appointments + excluded.appointments;

  update public.appointments
     set invoice_status = 'mes', invoice_month = p_month
   where id = any (p_ids)
     and status = 'concluido' and paid and invoice_status is null
     and starts_at >= p_month and starts_at < (p_month + interval '1 month');
end;
$$;

-- Desfazer o fechamento: os atendimentos voltam a ficar sem nota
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
revoke all on function public.close_invoice_month(date, uuid[]) from public;
revoke all on function public.reopen_invoice_month(date) from public;
grant execute on function public.close_invoice_month(date, uuid[]) to authenticated;
grant execute on function public.reopen_invoice_month(date) to authenticated;

notify pgrst, 'reload schema';
