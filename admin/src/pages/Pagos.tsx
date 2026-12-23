import { addDays, differenceInCalendarDays, parseISO } from "date-fns";
import { Plus } from "lucide-react";
import { useSchedule } from "../components/ScheduleProvider";
import { Button, cx } from "../components/ui";
import { EXPIRING_DAYS } from "../lib/clients";
import { brl, fmt, toDateInput } from "../lib/format";
import { run, supabase } from "../lib/supabase";
import type { GiftCardUsage, PackageUsage, Service } from "../lib/types";
import { formatServiceCounts, giftRemainingIds } from "../lib/giftCards";
import { clientMessage, creditMessage, packageExpiringMessage, waLink } from "../lib/whatsapp";

type Contact = { name: string; whatsapp: string | null };
type PackageRow = PackageUsage & { clients: Contact | null };
type CreditRow = GiftCardUsage & { clients: Contact | null };

/** Quem pagou e ainda não usou: sessões pagas sem horário e crédito com saldo */
export type PaidItem = {
  key: string;
  clientId: string;
  name: string;
  whatsapp: string | null;
  value: number; // quanto ainda falta usar
  title: string;
  paidAt: string;
  expiresAt: string | null;
  giftId: string | null; // crédito: abre o agendamento já usando
  packageId: string | null; // sessões pagas: idem
  message: string;
};

export async function loadPaidUnscheduled(): Promise<PaidItem[]> {
  const [packages, credits, services] = await Promise.all([
    run<PackageRow[]>(supabase.from("package_usage").select("*, clients(name, whatsapp)").eq("state", "ativo").gt("available", 0)),
    run<CreditRow[]>(
      supabase.from("gift_card_usage").select("*, clients:clients!gift_cards_buyer_id_fkey(name, whatsapp)").eq("kind", "credito").eq("state", "ativo").gt("balance", 0),
    ),
    run<Service[]>(supabase.from("services").select("*")),
  ]);
  const items: PaidItem[] = [
    ...packages.map((p) => {
      const name = p.clients?.name ?? "Cliente";
      const usedNote = p.used + p.reserved > 0 ? ` · ${p.used + p.reserved} de ${p.sessions} usadas ou marcadas` : "";
      return {
        key: `p:${p.id}`,
        clientId: p.client_id,
        name,
        whatsapp: p.clients?.whatsapp ?? null,
        value: p.available * Number(p.unit_price),
        title: `${p.available}× ${p.service_name}${usedNote}`,
        paidAt: p.paid_at,
        expiresAt: p.expires_at,
        giftId: null,
        packageId: p.id,
        message: p.expires_at ? packageExpiringMessage(name, p.service_name, p.available, p.expires_at) : clientMessage(name),
      };
    }),
    ...credits
      // Crédito com serviços: some quando todos já foram agendados
      .filter((g) => (giftRemainingIds(g)?.length ?? 1) > 0)
      .map((g) => {
      const name = g.clients?.name ?? g.buyer_name;
      const left = giftRemainingIds(g);
      return {
        key: `c:${g.id}`,
        clientId: g.buyer_id,
        name,
        whatsapp: g.clients?.whatsapp ?? null,
        value: Number(g.balance),
        title: left
          ? formatServiceCounts(left, services)
          : Number(g.used) + Number(g.reserved) > 0
            ? `crédito · ${brl(Number(g.used) + Number(g.reserved))} já usado`
            : "crédito",
        paidAt: g.paid_at,
        expiresAt: g.expires_at,
        giftId: g.id,
        packageId: null,
        message: creditMessage(name, Number(g.balance), g.expires_at),
      };
    }),
  ];
  // O que vence primeiro no topo; depois, quem pagou há mais tempo
  return items.sort((a, b) => (a.expiresAt ?? "9999").localeCompare(b.expiresAt ?? "9999") || a.paidAt.localeCompare(b.paidAt));
}

/** Lista de quem pagou e ainda não agendou (Clientes → filtro "Pagou, falta agendar") */
export function PaidList({ items, onOpen, onReceive, onScheduled }: {
  items: PaidItem[];
  onOpen: (clientId: string) => void;
  onReceive: () => void;
  onScheduled: () => void;
}) {
  const schedule = useSchedule();
  const total = items.reduce((s, i) => s + i.value, 0);
  const clients = new Set(items.map((i) => i.clientId)).size;
  const today = toDateInput(new Date());

  return (
    <div className="space-y-3">
      {items.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">Ninguém com pagamento esperando agendamento 🌿</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {clients} {clients === 1 ? "cliente" : "clientes"} · {brl(total)} recebidos e ainda não usados
          </p>
          <ul className="divide-y divide-border/70 rounded-2xl border border-border/80 bg-card">
            {items.map((i) => {
              const daysLeft = i.expiresAt ? differenceInCalendarDays(parseISO(i.expiresAt), parseISO(today)) : null;
              const expiring = daysLeft !== null && daysLeft <= EXPIRING_DAYS;
              const since = differenceInCalendarDays(parseISO(today), parseISO(i.paidAt));
              return (
                <li key={i.key} className="px-4 py-3">
                  <button type="button" onClick={() => onOpen(i.clientId)} className="block w-full text-left">
                    <span className="flex items-start justify-between gap-3">
                      <span className="min-w-0 truncate font-medium">{i.name}</span>
                      <span className="shrink-0 tabular-nums">{brl(i.value)}</span>
                    </span>
                    <span className="block text-sm text-muted-foreground">
                      {i.title} · pago {since === 0 ? "hoje" : `há ${since} dia${since > 1 ? "s" : ""}`}
                    </span>
                    {i.expiresAt && (
                      <span className={cx("block", expiring ? "text-sm font-medium text-ochre" : "text-xs text-muted-foreground")}>
                        {expiring
                          ? daysLeft! <= 0
                            ? "vence hoje"
                            : `vence em ${daysLeft} dia${daysLeft! > 1 ? "s" : ""}`
                          : `vale até ${fmt(`${i.expiresAt}T00:00:00`, "dd/MM/yy")}`}
                      </span>
                    )}
                  </button>
                  <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                    <button
                      type="button"
                      onClick={() => schedule({ clientId: i.clientId, giftId: i.giftId ?? undefined, packageId: i.packageId ?? undefined }, onScheduled)}
                      className="font-medium text-primary underline-offset-2 hover:underline"
                    >
                      Agendar
                    </button>
                    {i.whatsapp && (
                      <a href={waLink(i.whatsapp, i.message)} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-2 hover:underline">
                        {expiring ? "Lembrar no WhatsApp" : "WhatsApp"}
                      </a>
                    )}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <Button variant="secondary" className="w-full sm:w-auto" onClick={onReceive}>
        <Plus className="h-4 w-4" /> Receber sem agendar
      </Button>
    </div>
  );
}

/** Quem vence nos próximos 30 dias (aviso na Agenda) */
export const expiringSoon = (items: PaidItem[]) => {
  const limit = toDateInput(addDays(new Date(), EXPIRING_DAYS));
  return items.filter((i) => i.expiresAt && i.expiresAt <= limit);
};
