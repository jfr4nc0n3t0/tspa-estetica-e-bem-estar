-- Uma nota por pagamento: sem a regra de "virar o mês".
-- Com "uma nota ao quitar", o sinal só tem nota própria se já foi pedido/emitido (ou se o
-- atendimento for cancelado); senão entra na nota do atendimento quando a cliente quitar.
-- Quem não tem CPF tem a nota pedida na hora, no nome da TSpa (não há mais nota do mês).
-- Rode no SQL Editor do Supabase. Pode rodar mais de uma vez.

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
                  or coalesce((select s.deposit_invoice from public.settings s where s.id = 1), 'separada') = 'separada')
        ), 0),
    0)
  from public.appointments a
  where a.id = p_id;
$$;
grant execute on function public.appointment_invoice_due(uuid) to authenticated;
