-- Pedido de nota ao contador: nome da empresa e CNPJ no fim da mensagem.
-- Só muda algo se o texto foi editado no painel (Mais → Mensagens); o texto padrão já vem com isso.
-- Rode no SQL Editor do Supabase. Pode rodar mais de uma vez.
update public.message_templates
   set body = body || E'\n\nTSpa - Refúgio do Corpo e da Alma Ltda\nCNPJ: 68.725.471/0001-09',
       updated_at = now()
 where key in ('nota_contador', 'nota_mes')
   and body not like '%68.725.471/0001-09%';
