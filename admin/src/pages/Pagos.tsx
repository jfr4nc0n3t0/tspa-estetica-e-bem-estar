import { useState } from "react";
import { differenceInCalendarDays, parseISO } from "date-fns";
import { Link, useLocation } from "wouter";
import { ChevronLeft, Plus } from "lucide-react";
import { Button, ErrorBox, PageHeader, Spinner } from "../components/ui";
import { brl, fmt, toDateInput } from "../lib/format";
import { useLoad } from "../lib/hooks";
import { run, supabase } from "../lib/supabase";
import type { GiftCardUsage, PackageUsage } from "../lib/types";
import { clientMessage, creditMessage, packageExpiringMessage, waLink } from "../lib/whatsapp";
import { PrepaySheet } from "./PrepaySheet";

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
  message: string;
};

const EXPIRING_DAYS = 30;

export async function loadPaidUnscheduled(): Promise<PaidItem[]> {
  const [packages, credits] = await Promise.all([
    run<PackageRow[]>(supabase.from("package_usage").select("*, clients(name, whatsapp)").eq("state", "ativo").gt("available", 0)),
    run<CreditRow[]>(
      supabase.from("gift_card_usage").select("*, clients:clients!gift_cards_buyer_id_fkey(name, whatsapp)").eq("kind", "credito").eq("state", "ativo").gt("balance", 0),
    ),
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
        message: p.expires_at ? packageExpiringMessage(name, p.service_name, p.available, p.expires_at) : clientMessage(name),
      };
    }),
    ...credits.map((g) => {
      const name = g.clients?.name ?? g.buyer_name;
      return {
        key: `c:${g.id}`,
        clientId: g.buyer_id,
        name,
        whatsapp: g.clients?.whatsapp ?? null,
        value: Number(g.balance),
        title: Number(g.used) + Number(g.reserved) > 0 ? `crédito · ${brl(Number(g.used) + Number(g.reserved))} já usado` : "crédito",
        paidAt: g.paid_at,
        expiresAt: g.expires_at,
        giftId: g.id,
        message: creditMessage(name, Number(g.balance), g.expires_at),
      };
    }),
  ];
  // O que vence primeiro no topo; depois, quem pagou há mais tempo
  return items.sort((a, b) => (a.expiresAt ?? "9999").localeCompare(b.expiresAt ?? "9999") || a.paidAt.localeCompare(b.paidAt));
}

/** Página Financeiro → Pagos, sem agendar */
export default function Pagos() {
  const [, navigate] = useLocation();
  const [receiving, setReceiving] = useState(false);
  const data = useLoad(loadPaidUnscheduled, []);
  const list = data.data ?? [];
  const total = list.reduce((s, i) => s + i.value, 0);
  const clients = new Set(list.map((i) => i.clientId)).size;
  const today = toDateInput(new Date());

  return (
    <div>
      <Link href="/financeiro" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft className="h-4 w-4" /> Financeiro
      </Link>
      <PageHeader
        title="Pagos, sem agendar"
        subtitle="Quem pagou e ainda não marcou o horário"
        action={
          <Button onClick={() => setReceiving(true)}>
            <Plus className="h-4 w-4" /> <span className="hidden sm:inline">Receber sem agendar</span>
            <span className="sm:hidden">Receber</span>
          </Button>
        }
      />

      {data.error ? (
        <ErrorBox message={data.error} onRetry={data.reload} />
      ) : !data.data ? (
        <Spinner />
      ) : list.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">Ninguém com pagamento esperando agendamento 🌿</p>
      ) : (
        <div className="max-w-2xl space-y-3">
          <p className="text-sm text-muted-foreground">
            {clients} {clients === 1 ? "cliente" : "clientes"} · {brl(total)} recebidos e ainda não usados
          </p>
          <ul className="divide-y divide-border/70 rounded-2xl border border-border/80 bg-card">
            {list.map((i) => {
              const daysLeft = i.expiresAt ? differenceInCalendarDays(parseISO(i.expiresAt), parseISO(today)) : null;
              const expiring = daysLeft !== null && daysLeft <= EXPIRING_DAYS;
              const since = differenceInCalendarDays(parseISO(today), parseISO(i.paidAt));
              return (
                <li key={i.key} className="px-4 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 truncate font-medium">{i.name}</p>
                    <span className="shrink-0 tabular-nums">{brl(i.value)}</span>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {i.title} · pago {since === 0 ? "hoje" : `${fmt(`${i.paidAt}T00:00:00`, "dd/MM")} (há ${since} dia${since > 1 ? "s" : ""})`}
                  </p>
                  {i.expiresAt && (
                    <p className={expiring ? "text-sm text-ochre" : "text-xs text-muted-foreground"}>
                      {expiring ? (daysLeft! <= 0 ? "vence hoje" : `vence em ${daysLeft} dia${daysLeft! > 1 ? "s" : ""}`) : `vale até ${fmt(`${i.expiresAt}T00:00:00`, "dd/MM/yy")}`}
                    </p>
                  )}
                  <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                    <button
                      type="button"
                      onClick={() => navigate(`/agenda?cliente=${i.clientId}${i.giftId ? `&vale=${i.giftId}` : ""}`)}
                      className="font-medium text-primary underline-offset-2 hover:underline"
                    >
                      Agendar
                    </button>
                    {i.whatsapp && (
                      <a href={waLink(i.whatsapp, i.message)} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-2 hover:underline">
                        {expiring ? "Lembrar no WhatsApp" : "WhatsApp"}
                      </a>
                    )}
                    <Link href={`/clientes?cliente=${i.clientId}`} className="text-muted-foreground underline-offset-2 hover:underline">
                      Ficha
                    </Link>
                  </p>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <PrepaySheet open={receiving} onClose={() => setReceiving(false)} onSaved={data.reload} client={null} />
    </div>
  );
}
