-- =====================================================================
-- Valor que caiu no banco
--   • No Financeiro, cada pagamento no cartão, link ou Pix da maquininha pode guardar quanto caiu
--     no banco. Preenchido, a taxa é a diferença; vazio, continua a conta automática.
--   • Rode depois de taxas-cartao.sql. Não muda nenhum lançamento já feito. Pode rodar mais de uma vez.
-- =====================================================================

begin;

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

-- Se o valor foi digitado antes de rodar este arquivo, passa a valer agora
update public.transactions t
   set fee = public.payment_fee(t.amount, t.payment_method, t.payment_detail, s.card_fees)
  from public.settings s
 where s.id = 1 and t.kind = 'entrada' and t.payment_detail ? 'received';

commit;
