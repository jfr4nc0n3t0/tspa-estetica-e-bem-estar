import { brl } from "./format";
import { run, supabase } from "./supabase";
import type { PaymentMethod, Transaction } from "./types";

/**
 * Taxas do PagBank (maquininha e link). O banco guarda a taxa em reais em cada entrada do Financeiro
 * (função payment_fee em admin/supabase/schema.sql). A conta daqui é a mesma, para mostrar antes de salvar:
 * mudou uma, mude a outra.
 */

export type CardBrand = "visa" | "master" | "outros";
/** Como o pagamento foi feito. Vazio no Pix direto e no dinheiro (sem taxa) */
export type PaymentDetail = {
  via?: "maquininha" | "link";
  brand?: CardBrand;
  installments?: number;
  /** Parcelado: quem paga o acréscimo */
  interest?: "spa" | "cliente";
  /** Quanto caiu no banco (extrato). Vale no lugar da conta, só enquanto o pagamento for de `received_of` */
  received?: number;
  received_of?: number;
};

/** Taxas em %. "_mes": acréscimo do parcelado, ao mês */
export type CardFees = {
  pix_maquininha: number;
  debito_visa_master: number;
  debito_outros: number;
  credito_visa_vista: number;
  credito_visa_parcelado: number;
  credito_outros_vista: number;
  credito_outros_parcelado: number;
  credito_mes: number;
  link_vista: number;
  link_ate6: number;
  link_acima6: number;
  link_mes: number;
};

export const DEFAULT_FEES: CardFees = {
  pix_maquininha: 0.99,
  debito_visa_master: 2.39,
  debito_outros: 2.98,
  credito_visa_vista: 4.99,
  credito_visa_parcelado: 5.59,
  credito_outros_vista: 3.99,
  credito_outros_parcelado: 4.59,
  credito_mes: 2.99,
  link_vista: 3.79,
  link_ate6: 1.54,
  link_acima6: 1.6,
  link_mes: 2.59,
};

export const MAX_INSTALLMENTS = 18;
export const BRAND_LABEL: Record<CardBrand, string> = { visa: "Visa", master: "Mastercard", outros: "Outras" };

/** As opções da tela: a forma de pagamento junto com por onde ela passou */
export type PayKind = "pix" | "pix_maquininha" | "credito" | "debito" | "link" | "dinheiro";
export type CashMethod = Exclude<PaymentMethod, "pacote">;
export const PAY_KINDS: { value: PayKind; label: string }[] = [
  { value: "pix", label: "Pix direto" },
  { value: "pix_maquininha", label: "Pix na maquininha" },
  { value: "credito", label: "Crédito" },
  { value: "debito", label: "Débito" },
  { value: "link", label: "Link de pagamento" },
  { value: "dinheiro", label: "Dinheiro" },
];

export function kindOf(method: CashMethod, detail: PaymentDetail | null | undefined): PayKind {
  if (method === "pix" && detail?.via === "maquininha") return "pix_maquininha";
  if (method === "credito" && detail?.via === "link") return "link";
  return method;
}

export function fromKind(kind: PayKind): { method: CashMethod; detail: PaymentDetail | null } {
  if (kind === "pix_maquininha") return { method: "pix", detail: { via: "maquininha" } };
  if (kind === "link") return { method: "credito", detail: { via: "link", installments: 1 } };
  if (kind === "credito") return { method: "credito", detail: { via: "maquininha", installments: 1 } };
  if (kind === "debito") return { method: "debito", detail: { via: "maquininha" } };
  return { method: kind, detail: null };
}

/** Acréscimo de n parcelas, em fração do total: traz cada parcela ao valor de hoje */
const installmentCost = (n: number, month: number) => (n > 1 && month > 0 ? 1 - (1 - (1 + month) ** -n) / (n * month) : 0);

/** Taxa em %, ou null quando falta a bandeira, as parcelas ou quem paga o acréscimo */
export function feePercent(method: PaymentMethod | null, detail: PaymentDetail | null | undefined, fees: CardFees): number | null {
  if (method === "pix") return detail?.via === "maquininha" ? fees.pix_maquininha : 0;
  if (method === "debito") {
    if (!detail?.brand) return null;
    return detail.brand === "outros" ? fees.debito_outros : fees.debito_visa_master;
  }
  if (method !== "credito") return 0;
  const n = detail?.installments ?? 1;
  if (n < 1 || n > MAX_INSTALLMENTS || (n > 1 && !detail?.interest)) return null;
  let base: number;
  let month: number;
  if (detail?.via === "link") {
    base = n === 1 ? fees.link_vista : n <= 6 ? fees.link_ate6 : fees.link_acima6;
    month = fees.link_mes / 100;
  } else {
    if (!detail?.brand) return null;
    if (detail.brand === "visa") base = n === 1 ? fees.credito_visa_vista : fees.credito_visa_parcelado;
    else base = n === 1 ? fees.credito_outros_vista : fees.credito_outros_parcelado;
    month = fees.credito_mes / 100;
  }
  if (detail?.interest === "spa") base += installmentCost(n, month) * 100;
  return base;
}

const cents = (value: number) => Math.round(value * 100);

/** Valor que caiu no banco, se foi digitado para este valor de pagamento */
export function bankAmount(amount: number, detail: PaymentDetail | null | undefined): number | null {
  const { received, received_of } = detail ?? {};
  if (received == null || received_of == null || cents(received_of) !== cents(amount)) return null;
  return received > 0 && cents(received) <= cents(amount) ? received : null;
}

export function feeOf(amount: number, method: PaymentMethod | null, detail: PaymentDetail | null | undefined, fees: CardFees): number | null {
  const received = method === "pix" || method === "debito" || method === "credito" ? bankAmount(amount, detail) : null;
  if (received !== null) return (cents(amount) - cents(received)) / 100;
  const percent = feePercent(method, detail, fees);
  return percent === null ? null : Math.round(amount * percent + 1e-7) / 100;
}

/**
 * Crédito em n parcelas: o que a cliente paga e o que o TSpa recebe. Quando é ela quem paga o acréscimo,
 * ele entra nas parcelas (mesma taxa ao mês). O PagBank não publica essa tabela: é uma simulação.
 */
export function quote(amount: number, detail: PaymentDetail, fees: CardFees) {
  const n = detail.installments ?? 1;
  const month = (detail.via === "link" ? fees.link_mes : fees.credito_mes) / 100;
  const byClient = n > 1 && detail.interest === "cliente";
  const installment = Math.round((amount / (byClient ? 1 - installmentCost(n, month) : 1) / n) * 100) / 100;
  return {
    installment,
    total: byClient ? Math.round(installment * n * 100) / 100 : amount,
    receives: amount - (feeOf(amount, "credito", detail, fees) ?? 0),
  };
}

/** "Crédito Visa 6x", "Link à vista", "Pix na maquininha" */
export function paymentLabel(method: PaymentMethod, detail: PaymentDetail | null | undefined): string {
  if (method === "pacote") return "Pacote";
  const kind = kindOf(method, detail);
  if (kind === "pix") return "Pix";
  if (kind === "dinheiro" || kind === "pix_maquininha") return PAY_KINDS.find((k) => k.value === kind)!.label;
  const brand = detail?.brand ? (detail.brand === "outros" ? " outra bandeira" : ` ${BRAND_LABEL[detail.brand]}`) : "";
  if (kind === "debito") return `Débito${brand}`;
  const n = detail?.installments ?? 1;
  const name = kind === "link" ? "Link" : `Crédito${brand}`;
  return n > 1 ? `${name} ${n}x` : detail ? `${name} à vista` : name;
}

/* ---------- Entradas do Financeiro ---------- */

export const feeAmount = (t: Transaction) => (t.kind === "entrada" ? Number(t.fee ?? 0) : 0);
/** O que sobra da entrada depois da taxa (despesa: o próprio valor) */
export const netAmount = (t: Transaction) => Number(t.amount) - feeAmount(t);
/** Pagamento no cartão sem os dados para calcular a taxa (undefined: o banco ainda não tem a coluna) */
export const missingFee = (t: Transaction) => t.kind === "entrada" && t.fee === null;

export async function saveFees(fees: CardFees, recalculateFrom: string | null) {
  await run(supabase.from("settings").update({ card_fees: fees }).eq("id", 1));
  if (recalculateFrom) await run(supabase.rpc("recalculate_fees", { p_from: recalculateFrom }));
}

/** "Taxa de R$ 61,08 (15,27%). Você recebe R$ 338,92." */
export function feeSummary(amount: number, method: PaymentMethod, detail: PaymentDetail | null, fees: CardFees): string | null {
  const fee = feeOf(amount, method, detail, fees);
  const fromBank = bankAmount(amount, detail) !== null && fee !== null;
  const percent = fromBank ? (fee / amount) * 100 : feePercent(method, detail, fees);
  if (percent === null || fee === null || percent === 0) return null;
  const text = percent.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return amount > 0 ? `Taxa de ${brl(fee)} (${text}%). ${fromBank ? "Recebido" : "Você recebe"} ${brl(amount - fee)}.` : `Taxa de ${text}%.`;
}
