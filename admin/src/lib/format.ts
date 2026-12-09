import { format, parseISO } from "date-fns";
import { ptBR } from "date-fns/locale";

const brlFormatter = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export function brl(value: number | string | null | undefined) {
  return brlFormatter.format(Number(value ?? 0));
}

export function fmt(date: Date | string, pattern: string) {
  const d = typeof date === "string" ? parseISO(date) : date;
  return format(d, pattern, { locale: ptBR });
}

/** "2026-11-26T10:00:00" (horário local, sem fuso), como o banco guarda. */
export function toLocalTimestamp(date: Date) {
  return format(date, "yyyy-MM-dd'T'HH:mm:ss");
}

export function toDateInput(date: Date) {
  return format(date, "yyyy-MM-dd");
}

/** "08:00:00" → minutos desde 00:00 */
export function timeToMinutes(time: string) {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

export function minutesToTime(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Minutos desde 00:00 de um timestamp local */
export function minutesOfDay(timestamp: string) {
  const d = parseISO(timestamp);
  return d.getHours() * 60 + d.getMinutes();
}

export function firstName(name: string) {
  return name.trim().split(/\s+/)[0] ?? name;
}

export function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Formata "83999990001" como "(83) 99999-0001" */
export function phone(value: string | null | undefined) {
  if (!value) return "";
  let d = value.replace(/\D/g, "");
  if (d.length > 11 && d.startsWith("55")) d = d.slice(2);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return value;
}

/** Para busca: sem acentos e em minúsculas */
export function normalize(text: string) {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

export function durationBetween(start: string, end: string) {
  return Math.round((Date.parse(end) - Date.parse(start)) / 60000);
}

/** Só a primeira letra maiúscula: "quinta-feira, 26 de novembro" → "Quinta-feira, 26 de novembro" */
export function cap(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const brlRoundFormatter = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });

/** Valor sem centavos, para indicadores compactos: "R$ 2.360" */
export function brlRound(value: number | string | null | undefined) {
  return brlRoundFormatter.format(Math.round(Number(value ?? 0)));
}

/** Telefone comparável: só dígitos, sem o 55 do Brasil (igual a phone_key no banco) */
export function phoneKey(value: string | null | undefined) {
  const d = (value ?? "").replace(/\D/g, "");
  return d.length >= 12 && d.startsWith("55") ? d.slice(2) : d;
}

/** Nome comparável: sem acentos, minúsculo e sem espaços extras (igual a name_key no banco) */
export function nameKey(value: string | null | undefined) {
  return normalize(value ?? "").replace(/\s+/g, " ").trim();
}

// ----- CPF -----

export function cpfDigits(value: string | null | undefined) {
  return (value ?? "").replace(/\D/g, "").slice(0, 11);
}

/** Confere os dois dígitos verificadores (pega erro de digitação) */
export function isValidCpf(value: string | null | undefined) {
  const d = cpfDigits(value);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const check = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return check(9) === Number(d[9]) && check(10) === Number(d[10]);
}

/** "12345678900" → "123.456.789-00" (também formata enquanto digita) */
export function formatCpf(value: string | null | undefined) {
  const d = cpfDigits(value);
  return d
    .replace(/^(\d{3})(\d)/, "$1.$2")
    .replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3")
    .replace(/\.(\d{3})(\d{1,2})$/, ".$1-$2");
}

/** Parte escondida, para listas: "•••.456.789-••" */
export function maskCpf(value: string | null | undefined) {
  const d = cpfDigits(value);
  if (d.length !== 11) return formatCpf(d);
  return `•••.${d.slice(3, 6)}.${d.slice(6, 9)}-••`;
}

// ----- Endereço -----

/** "58038000" → "58038-000" (também formata enquanto digita) */
export function formatCep(value: string | null | undefined) {
  const d = (value ?? "").replace(/\D/g, "").slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

type AddressParts = {
  address_cep?: string | null;
  address_street?: string | null;
  address_number?: string | null;
  address_complement?: string | null;
  address_district?: string | null;
  address_city?: string | null;
  address_state?: string | null;
};

/** "Rua das Flores, 120, apto 2 · Manaíra · João Pessoa/PB · CEP 58038-000" (vazio se não tiver nada) */
export function formatAddress(a: AddressParts) {
  const street = [a.address_street, a.address_number, a.address_complement].filter(Boolean).join(", ");
  const city = [a.address_city, a.address_state].filter(Boolean).join("/");
  const cep = a.address_cep ? `CEP ${formatCep(a.address_cep)}` : "";
  return [street, a.address_district, city, cep].filter(Boolean).join(" · ");
}

export function hasFullAddress(a: AddressParts) {
  return Boolean(a.address_cep && a.address_street && a.address_number && a.address_city && a.address_state);
}

/* ---------- Telefone brasileiro: máscara e validação (igual a shared/phone.ts do site) ---------- */

/** Só os números: tira o +55 do país e o 0 da frente (máximo 11 números: DDD + celular) */
export function brPhoneDigits(value: string) {
  let d = value.replace(/\D/g, "").replace(/^0+/, "");
  if (d.length >= 12 && d.startsWith("55")) d = d.slice(2).replace(/^0+/, "");
  return d.slice(0, 11);
}

/** Máscara enquanto digita: "(83) 99999-0000" */
export function formatBrPhone(value: string) {
  const d = brPhoneDigits(value);
  if (!d) return "";
  if (d.length <= 2) return `(${d}`;
  const rest = d.slice(2);
  if (rest.length <= 5) return `(${d.slice(0, 2)}) ${rest}`;
  return `(${d.slice(0, 2)}) ${rest.slice(0, 5)}-${rest.slice(5)}`;
}

/** onChange do campo: aplica a máscara; apagar um símbolo da máscara apaga o número antes dele */
export function maskBrPhoneInput(next: string, prev: string) {
  let d = brPhoneDigits(next);
  if (next.length < prev.length && d === brPhoneDigits(prev)) d = d.slice(0, -1);
  return formatBrPhone(d);
}

/** Celular brasileiro (é pelo WhatsApp): DDD (11 a 99) + 9 + 8 números */
export function isValidBrPhone(value: string) {
  const d = brPhoneDigits(value);
  return /^[1-9][1-9]9\d{8}$/.test(d);
}
