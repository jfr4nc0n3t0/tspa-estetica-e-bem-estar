-- =====================================================================
-- Meta por mês: cada mês guarda a sua
--   • Antes havia uma meta só: ao mudar, os meses que já passaram mudavam junto.
--   • A meta que está salva hoje fica valendo para todos os meses até agora.
--   • Não mexe em atendimentos nem pagamentos. Pode rodar mais de uma vez.
-- =====================================================================

begin;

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

commit;

notify pgrst, 'reload schema';
