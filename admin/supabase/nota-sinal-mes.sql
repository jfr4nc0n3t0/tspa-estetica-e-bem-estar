-- Uma nota ao quitar: se o mês do sinal acabar sem a cliente quitar naquele mês,
-- o sinal sai na nota daquele mês e o atendimento fica só com o restante.
-- Pode rodar mais de uma vez.

-- Valor da nota do atendimento: preço − vale − sinal (o sinal sai fora quando tem nota própria)
create or replace function public.appointment_invoice_due(p_id uuid)
returns numeric
language sql
stable
set search_path = public
as $$
  select greatest(
    a.price - least(coalesce(a.gift_amount, 0), a.price)
      - coalesce((
          select d.amount from public.appointment_deposits d
           where d.appointment_id = a.id
             and (d.invoice_status is not null
                  or coalesce((select s.deposit_invoice from public.settings s where s.id = 1), 'separada') = 'separada'
                  -- Uma nota ao quitar: o sinal tem nota própria se a cliente não quitou no mesmo mês
                  or (case when a.paid and a.paid_at is not null
                           then date_trunc('month', a.paid_at) <> date_trunc('month', d.paid_at)
                           else date_trunc('month', d.paid_at) < date_trunc('month', (now() at time zone 'America/Sao_Paulo')::date)
                      end))
        ), 0),
    0)
  from public.appointments a
  where a.id = p_id;
$$;
grant execute on function public.appointment_invoice_due(uuid) to authenticated;
