-- Preço de adicional: quanto o serviço custa quando entra junto com outro
-- (ex.: Ritual dos Pés sozinho R$ 55, junto de qualquer outro R$ 35).
-- Rode no SQL Editor do Supabase. Pode rodar mais de uma vez.

alter table public.services
  add column if not exists addon_price numeric(10,2) check (addon_price is null or addon_price >= 0);

comment on column public.services.addon_price is
  'Preço quando o serviço é somado a outro no mesmo atendimento ou vale. Vazio: usa o preço normal.';

update public.services
   set addon_price = 35
 where public.name_key(name) = public.name_key('Ritual dos Pés')
   and addon_price is null;

notify pgrst, 'reload schema';

select name, price, addon_price from public.services where addon_price is not null;
