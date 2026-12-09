import { brl, firstName, fmt } from "./format";
import { message } from "./messages";

/** Link wa.me. Aceita números com ou sem 55, com ou sem máscara. Sem número, o WhatsApp pede para escolher a conversa (grupo ou contato). */
export function waLink(phoneNumber: string | null | undefined, message: string) {
  const digits = (phoneNumber ?? "").replace(/\D/g, "");
  if (!digits) return `https://wa.me/?text=${encodeURIComponent(message)}`;
  const full = digits.length <= 11 ? `55${digits}` : digits;
  return `https://wa.me/${full}?text=${encodeURIComponent(message)}`;
}

export function confirmationMessage(clientName: string, serviceName: string, startsAt: string) {
  return message("agenda_confirmacao", {
    nome: firstName(clientName),
    servico: serviceName,
    dia: fmt(startsAt, "EEEE, dd/MM"),
    hora: fmt(startsAt, "HH:mm"),
  });
}

/** Depois do atendimento: "Como você se sentiu?" */
export function afterVisitMessage(clientName: string, serviceName: string) {
  return message("agenda_pos_atendimento", { nome: firstName(clientName), servico: serviceName });
}

/** Lead novo recebe o primeiro contato; quem já está em contato recebe o texto de retomar a conversa. */
export function leadMessage(name: string, interest: string | null, followUp = false) {
  return message(followUp ? "lead_retomar" : "lead_primeiro_contato", { nome: firstName(name), interesse: interest });
}

export function clientMessage(name: string) {
  return message("cliente_conversa", { nome: firstName(name) });
}

export function birthdayMessage(name: string) {
  return message("cliente_aniversario", { nome: firstName(name) });
}

/** Aniversário neste mês, mas não hoje: "está chegando" ou "foi dia..." */
export function birthdayMonthMessage(name: string, birthday: string) {
  const day = Number(birthday.slice(8, 10));
  const date = `${String(day).padStart(2, "0")}/${birthday.slice(5, 7)}`;
  const upcoming = day > new Date().getDate();
  return message(upcoming ? "cliente_aniversario_chegando" : "cliente_aniversario_passou", { nome: firstName(name), data: date });
}

/** Cliente que não vem há mais de 60 dias (Análises) */
export function missYouMessage(name: string) {
  return message("cliente_saudade", { nome: firstName(name) });
}

/** Pacote com sessões sobrando perto da validade (Análises) */
export function packageExpiringMessage(name: string, serviceName: string, sessions: number, expiresAt: string) {
  return message("cliente_pacote_vencendo", {
    nome: firstName(name),
    servico: serviceName,
    sessoes: sessions === 1 ? "1 sessão" : `${sessions} sessões`,
    data: `${expiresAt.slice(8, 10)}/${expiresAt.slice(5, 7)}`,
  });
}

/** Depois do atendimento: pedir avaliação no Google */
export function creditMessage(name: string, balance: number, expiresAt: string | null) {
  return message("cliente_credito", { nome: firstName(name), saldo: brl(balance), data: expiresAt ? fmt(`${expiresAt}T00:00:00`, "dd/MM/yyyy") : null });
}

export function reviewMessage(name: string) {
  return message("agenda_avaliacao_google", { nome: firstName(name) });
}

const dayMonth = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** Cartão do vale-presente, para quem comprou repassar */
export function giftCardMessage(buyerName: string, g: { description: string; recipient_name: string | null; amount: number; code: string; expires_at: string }) {
  return message("vale_presente_cartao", {
    nome: firstName(buyerName),
    presente: g.description,
    para: g.recipient_name,
    valor: brl(g.amount),
    codigo: g.code,
    validade: dayMonth(g.expires_at),
  });
}

/** Vale com saldo perto de vencer (Análises): lembra quem comprou */
export function giftExpiringMessage(buyerName: string, recipient: string | null, balance: number, expiresAt: string) {
  return message("vale_presente_vencendo", { nome: firstName(buyerName), para: recipient, saldo: brl(balance), validade: dayMonth(expiresAt) });
}

// ----- Nota fiscal -----

export function cpfRequestMessage(name: string) {
  return message("nota_pedir_cpf", { nome: firstName(name) });
}

export function accountantMessage(items: { line: string; amount: number }[]) {
  return message("nota_contador", {
    quantidade: String(items.length),
    lista: items.map((it, i) => `${i + 1}. ${it.line}`).join("\n\n"),
    total: brl(items.reduce((sum, it) => sum + it.amount, 0)),
  });
}

export function invoiceToClientMessage(name: string, startsAt: string, url: string | null) {
  return message("nota_enviar_cliente", { nome: firstName(name), data: fmt(startsAt, "dd/MM"), link: url });
}

export function invoicePaymentToClientMessage(name: string, paidAt: string, url: string | null) {
  return message("nota_enviar_pagamento", { nome: firstName(name), data: fmt(paidAt, "dd/MM"), link: url });
}

/** Atendimento cancelado com nota: pedir ao contador o cancelamento */
export function invoiceCancelMessage(name: string, service: string, date: string, number: string | null, amount: string) {
  return `Olá! O atendimento de ${name} (${service}, ${fmt(date, "dd/MM/yyyy")}) foi cancelado. Pode cancelar a nota fiscal${number ? ` nº ${number}` : ""} de ${amount}? Obrigada!`;
}

export function invoiceGiftToClientMessage(name: string, paidAt: string, url: string | null) {
  return message("nota_enviar_vale", { nome: firstName(name), data: fmt(paidAt, "dd/MM"), link: url });
}

/** Nota do mês: serviços agrupados (mesmo serviço e valor) com quantidade e total */
export function monthInvoiceMessage(monthStart: string, company: string, items: { service: string; price: number }[]) {
  const groups = new Map<string, { service: string; price: number; qty: number }>();
  for (const it of items) {
    const key = `${it.service}|${it.price}`;
    const g = groups.get(key) ?? { service: it.service, price: it.price, qty: 0 };
    g.qty += 1;
    groups.set(key, g);
  }
  const lines = [...groups.values()]
    .sort((a, b) => b.qty * b.price - a.qty * a.price)
    .map((g) => (g.qty > 1 ? `• ${g.service}: ${g.qty} × ${brl(g.price)} = ${brl(g.qty * g.price)}` : `• ${g.service}: ${brl(g.price)}`));
  return message("nota_mes", {
    mes: fmt(`${monthStart}T00:00:00`, "MMMM/yyyy"),
    empresa: company,
    servicos: lines.join("\n"),
    total: brl(items.reduce((s, it) => s + it.price, 0)),
    quantidade: String(items.length),
  });
}
