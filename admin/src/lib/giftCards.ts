import { nameKey } from "./format";
import type { GiftCardUsage, Service } from "./types";

/** Cuidados do vale: os guardados, ou (vale antigo) os nomes da descrição que existem no cadastro */
export function giftServiceIds(g: Pick<GiftCardUsage, "service_ids" | "description">, services: Service[]): string[] {
  if (g.service_ids?.length) return g.service_ids.filter((id) => services.some((s) => s.id === id));
  const parts = g.description.split("+").map((p) => nameKey(p)).filter(Boolean);
  const ids = parts.map((p) => services.find((s) => nameKey(s.name) === p)?.id);
  return ids.every((id): id is string => Boolean(id)) ? ids : [];
}

/** Vale em aberto que ainda não tem nenhum atendimento (nem agendado) */
export const giftUnscheduled = (g: GiftCardUsage) => g.state === "ativo" && Number(g.used) === 0 && Number(g.reserved) === 0;

/** Cliente que vai usar o vale: a presenteada, ou quem comprou para si (sem presenteada) */
export function giftUserId(g: GiftCardUsage) {
  return g.recipient_id ?? (g.recipient_name ? null : g.buyer_id);
}

/** O vale é desta cliente: ligado a ela, ou só com o nome digitado e o nome bate */
export function giftBelongsTo(g: GiftCardUsage, client: { id: string; name: string }) {
  if (giftUserId(g) === client.id) return true;
  return !g.recipient_id && Boolean(g.recipient_name) && nameKey(g.recipient_name) === nameKey(client.name);
}

/** Vale da cliente ainda sem agendamento e válido na data (o que vence primeiro) */
export function pendingGiftFor(gifts: GiftCardUsage[], client: { id: string; name: string }, date: string) {
  return gifts
    .filter((g) => giftUnscheduled(g) && g.expires_at >= date && giftBelongsTo(g, client))
    .sort((a, b) => a.expires_at.localeCompare(b.expires_at))[0];
}
