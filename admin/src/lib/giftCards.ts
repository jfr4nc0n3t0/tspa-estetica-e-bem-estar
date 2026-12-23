import { nameKey } from "./format";
import type { GiftCardUsage, Service } from "./types";

/** Descrição do vale (e do crédito) que é só um valor, sem cuidados */
export const FREE_VALUE = "Valor livre";
export const CREDIT_VALUE = "Crédito";
export const giftIsValue = (g: Pick<GiftCardUsage, "description">) => g.description === FREE_VALUE || g.description === CREDIT_VALUE;

/**
 * Cuidados do vale, com repetição (2× Massagem = o id duas vezes): os guardados, ou
 * (vale antigo) os nomes da descrição que existem no cadastro ("2× Massagem + Head Spa").
 */
export function giftServiceIds(g: Pick<GiftCardUsage, "service_ids" | "description">, services: Service[]): string[] {
  if (g.service_ids?.length) return g.service_ids.filter((id) => services.some((s) => s.id === id));
  const ids: string[] = [];
  for (const part of g.description.split("+")) {
    const m = part.trim().match(/^(\d+)\s*×\s*(.+)$/);
    const qty = m ? Number(m[1]) : 1;
    const key = nameKey(m ? m[2] : part);
    if (!key) continue;
    const id = services.find((s) => nameKey(s.name) === key)?.id;
    if (!id) return [];
    for (let i = 0; i < qty; i++) ids.push(id);
  }
  return ids;
}

/** O que falta do vale: os cuidados menos os já feitos/agendados (contando a repetição). Vale de valor: null. */
export function giftRemainingIds(g: Pick<GiftCardUsage, "service_ids" | "used_service_ids">): string[] | null {
  if (!g.service_ids?.length) return null;
  const used = [...(g.used_service_ids ?? [])];
  const left: string[] = [];
  for (const id of g.service_ids) {
    const i = used.indexOf(id);
    if (i >= 0) used.splice(i, 1);
    else left.push(id);
  }
  return left;
}

/** "2× Massagem Relaxante + 3× Head Spa" a partir dos ids (com repetição) */
export function formatServiceCounts(ids: string[], services: Service[], sep = " + ") {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts.entries()]
    .map(([id, n]) => {
      const name = services.find((s) => s.id === id)?.name ?? "cuidado";
      return n > 1 ? `${n}× ${name}` : name;
    })
    .join(sep);
}

/** Vale em aberto que ainda tem cuidado sem atendimento (vale de valor: nenhum atendimento ainda) */
export function giftUnscheduled(g: GiftCardUsage) {
  if (g.state !== "ativo" || Number(g.balance) <= 0) return false;
  const left = giftRemainingIds(g);
  return left ? left.length > 0 : Number(g.sessions ?? 0) === 0;
}

/** Cliente que vai usar o vale: a presenteada, ou quem comprou para si (sem presenteada). Para distribuir: ninguém. */
export function giftUserId(g: GiftCardUsage) {
  if (g.shared) return null;
  return g.recipient_id ?? (g.recipient_name ? null : g.buyer_id);
}

/** O vale é desta cliente: ligado a ela, ou só com o nome digitado e o nome bate */
export function giftBelongsTo(g: GiftCardUsage, client: { id: string; name: string }) {
  if (g.shared) return false;
  if (giftUserId(g) === client.id) return true;
  return !g.recipient_id && Boolean(g.recipient_name) && nameKey(g.recipient_name) === nameKey(client.name);
}

/** Vale da cliente ainda sem agendamento e válido na data (o que vence primeiro) */
export function pendingGiftFor(gifts: GiftCardUsage[], client: { id: string; name: string }, date: string) {
  return gifts
    .filter((g) => giftUnscheduled(g) && g.expires_at >= date && giftBelongsTo(g, client))
    .sort((a, b) => a.expires_at.localeCompare(b.expires_at))[0];
}
