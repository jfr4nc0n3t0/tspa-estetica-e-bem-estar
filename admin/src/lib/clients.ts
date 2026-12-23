import { differenceInCalendarDays, parseISO } from "date-fns";
import { fmt, formatAddress, plural } from "./format";
import type { Client, ClientAddress } from "./types";

/** Vencimento perto: a partir de quantos dias avisar */
export const EXPIRING_DAYS = 30;

/** "vence em 11 dias", só quando está perto */
export function expiryNote(expiresAt: string | null) {
  if (!expiresAt) return undefined;
  const days = differenceInCalendarDays(parseISO(expiresAt), new Date());
  if (days > EXPIRING_DAYS) return undefined;
  return days < 0 ? "vencido" : days === 0 ? "vence hoje" : `vence em ${plural(days, "dia", "dias")}`;
}

/** Validade por extenso (crédito sem validade fica com a data de 2099 no banco) */
export function expiryText(expiresAt: string | null) {
  if (!expiresAt || expiresAt.startsWith("2099")) return "sem validade";
  return expiryNote(expiresAt) ?? `vale até ${fmt(`${expiresAt}T00:00:00`, "dd/MM/yy")}`;
}

/** Aniversário hoje (quem nasceu em 29/02 comemora em 28/02 nos anos que não são bissextos). */
export function birthdayToday(birthday: string | null) {
  if (!birthday) return false;
  const now = new Date();
  const month = Number(birthday.slice(5, 7));
  let day = Number(birthday.slice(8, 10));
  const leap = new Date(now.getFullYear(), 1, 29).getMonth() === 1;
  if (month === 2 && day === 29 && !leap) day = 28;
  return month === now.getMonth() + 1 && day === now.getDate();
}

/** Aniversário no mês atual */
export function birthdayThisMonth(birthday: string | null) {
  return Boolean(birthday) && Number(birthday!.slice(5, 7)) === new Date().getMonth() + 1;
}

/** 0 → "hoje", 12 → "há 12 dias", 75 → "há 2 meses" */
export function daysAgo(days: number | null) {
  if (days === null) return "";
  if (days <= 0) return "hoje";
  if (days === 1) return "ontem";
  if (days < 30) return `há ${days} dias`;
  if (days < 365) {
    const m = Math.floor(days / 30);
    return m === 1 ? "há 1 mês" : `há ${m} meses`;
  }
  const y = Math.floor(days / 365);
  return y === 1 ? "há 1 ano" : `há ${y} anos`;
}

/** O que falta no cadastro para a nota sair no nome dela: ["CPF", "endereço"], ou só a parte que falta do endereço */
export function missingForInvoice(c: Pick<Client, "cpf"> & ClientAddress) {
  const missing = c.cpf ? [] : ["CPF"];
  if (!formatAddress(c)) return [...missing, "endereço"];
  if (!c.address_cep) missing.push("CEP");
  if (!c.address_street) missing.push("rua");
  if (!c.address_number) missing.push("número do endereço");
  if (!c.address_city) missing.push("cidade");
  if (!c.address_state) missing.push("estado");
  return missing;
}

/** ["CPF", "rua", "número"] → "CPF, rua e número" */
export function joinWords(words: string[]) {
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} e ${words[words.length - 1]}` : words[0] ?? "";
}
