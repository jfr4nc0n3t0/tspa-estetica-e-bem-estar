-- Pedido das notas: escolher a conversa na hora (ex.: grupo com o contador) em vez do número dele
alter table public.settings add column if not exists accountant_pick_chat boolean not null default false;
