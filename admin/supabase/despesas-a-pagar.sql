-- Despesas a pagar: cada despesa tem a situação (paga ou a pagar) e o dia em que foi paga.
-- As despesas fixas entram todo mês como "a pagar"; o Resultado do mês continua contando tudo.
-- Rode no SQL Editor do Supabase. Pode rodar mais de uma vez.

alter table public.transactions add column if not exists paid boolean not null default true;
alter table public.transactions add column if not exists paid_at date;
alter table public.transactions drop constraint if exists transactions_paid_at;
alter table public.transactions
  add constraint transactions_paid_at check (paid or paid_at is null);
create index if not exists transactions_unpaid_idx on public.transactions (date) where not paid;

-- Primeira vez: as despesas fixas deste mês passam a "a pagar" (as antigas ficam como pagas)
do $$
begin
  if not exists (select 1 from public.transactions where not paid) then
    update public.transactions
       set paid = false, paid_at = null
     where kind = 'despesa'
       and recurring_id is not null
       and date >= date_trunc('month', (now() at time zone 'America/Sao_Paulo')::date)::date;
  end if;
end;
$$;

-- As despesas fixas agora entram como "a pagar"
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

revoke all on function public.generate_recurring_expenses() from public, anon;
grant execute on function public.generate_recurring_expenses() to authenticated;

notify pgrst, 'reload schema';
