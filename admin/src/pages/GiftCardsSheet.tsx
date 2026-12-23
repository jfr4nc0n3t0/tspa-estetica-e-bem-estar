import { useEffect, useMemo, useState } from "react";
import { addDays, differenceInCalendarDays, parseISO } from "date-fns";
import { CalendarPlus, Plus, Search } from "lucide-react";
import { formatServiceCounts, giftRemainingIds, giftUnscheduled, giftUserId } from "../lib/giftCards";
import { useAppData } from "../lib/appData";
import { useSchedule } from "../components/ScheduleProvider";
import { Sheet } from "../components/Sheet";
import { Button, ErrorBox, Input, Spinner, cx } from "../components/ui";
import { brl, fmt, normalize, toDateInput } from "../lib/format";
import { useLoad } from "../lib/hooks";
import { run, supabase } from "../lib/supabase";
import type { GiftCardUsage } from "../lib/types";
import { GiftCardSheet } from "./GiftCardSheet";
import { GiftDetailsSheet } from "./GiftDetailsSheet";

type Tab = "ativo" | "vencido" | "usado";

/** O que ainda falta usar: o valor menos o que já foi atendido (o reservado ainda é saldo) */
const remaining = (g: GiftCardUsage) => Math.max(0, Number(g.amount) - Number(g.used));

/** Resumo para o bloco no Financeiro */
export async function loadGiftSummary() {
  const rows = (await run(supabase.from("gift_card_usage").select("amount, used, expires_at, state").eq("state", "ativo").eq("kind", "presente"))) as Pick<
    GiftCardUsage,
    "amount" | "used" | "expires_at" | "state"
  >[];
  const open = rows.filter((g) => Number(g.amount) - Number(g.used) > 0);
  const limit = toDateInput(addDays(new Date(), 7));
  return {
    count: open.length,
    balance: open.reduce((s, g) => s + Number(g.amount) - Number(g.used), 0),
    expiring: open.filter((g) => g.expires_at <= limit).length,
  };
}

export function GiftCardsSheet({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const [tab, setTab] = useState<Tab>("ativo");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<GiftCardUsage | "new" | null>(null);
  const schedule = useSchedule();

  const data = useLoad(
    async () => (open ? ((await run(supabase.from("gift_card_usage").select("*").eq("kind", "presente").order("expires_at").limit(500))) as GiftCardUsage[]) : null),
    [open],
  );

  useEffect(() => {
    if (!open) return;
    setTab("ativo");
    setQuery("");
  }, [open]);

  const all = useMemo(() => data.data ?? [], [data.data]);
  const byTab = {
    ativo: all.filter((g) => g.state === "ativo"),
    vencido: all.filter((g) => g.state === "vencido"),
    usado: all.filter((g) => g.state === "usado"),
  };
  const openBalance = byTab.ativo.reduce((s, g) => s + remaining(g), 0);

  const list = useMemo(() => {
    const q = normalize(query.trim());
    const base = tab === "ativo" ? byTab.ativo : tab === "vencido" ? [...byTab.vencido].reverse() : [...byTab.usado].reverse();
    if (!q) return base;
    return base.filter((g) => [g.code, g.buyer_name, g.recipient_name ?? "", g.description].some((t) => normalize(t).includes(q)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, tab, query]);

  const reload = () => {
    data.reload();
    onChanged();
  };

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title="Vales-presente"
        footer={
          <Button className="w-full" onClick={() => setSelected("new")}>
            <Plus className="h-4 w-4" /> Vender vale-presente
          </Button>
        }
      >
        {data.error ? (
          <ErrorBox message={data.error} onRetry={data.reload} />
        ) : !data.data ? (
          <Spinner />
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-2xl border border-border/80 bg-card px-3.5 py-3">
                <p className="text-xs text-muted-foreground">Saldo para usar</p>
                <p className="font-serif text-2xl tabular-nums">{brl(openBalance)}</p>
              </div>
              <div className="rounded-2xl border border-border/80 bg-card px-3.5 py-3">
                <p className="text-xs text-muted-foreground">Vales em aberto</p>
                <p className="font-serif text-2xl tabular-nums">{byTab.ativo.length}</p>
              </div>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar por código ou nome"
                aria-label="Buscar vale"
                className="pl-10"
              />
            </div>

            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Situação">
              {(
                [
                  { value: "ativo", label: "Em aberto", count: byTab.ativo.length },
                  { value: "vencido", label: "Vencidos", count: byTab.vencido.length },
                  { value: "usado", label: "Usados", count: 0 },
                ] as const
              ).map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={tab === o.value}
                  onClick={() => setTab(o.value)}
                  className={cx(
                    "h-8 rounded-full border px-3 text-sm",
                    tab === o.value ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card hover:bg-muted",
                  )}
                >
                  {o.label}
                  {o.count > 0 && ` · ${o.count}`}
                </button>
              ))}
            </div>

            {list.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {query.trim() ? "Nenhum vale encontrado." : tab === "ativo" ? "Nenhum vale com saldo." : tab === "vencido" ? "Nenhum vale vencido." : "Nenhum vale usado ainda."}
              </p>
            ) : (
              <ul className="space-y-2">
                {list.map((g) => (
                  <li key={g.id}>
                    <GiftItem
                      g={g}
                      onOpen={() => setSelected(g)}
                      onSchedule={
                        giftUnscheduled(g) && giftUserId(g)
                          ? () => schedule({ clientId: giftUserId(g) ?? undefined, giftId: g.id }, reload)
                          : undefined
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
            {tab === "vencido" && list.length > 0 && (
              <p className="text-xs text-muted-foreground">Para prorrogar, abra o vale e mude a validade.</p>
            )}
          </div>
        )}
      </Sheet>

      <GiftCardSheet open={selected === "new"} onClose={() => setSelected(null)} onSaved={reload} gift={null} />
      <GiftDetailsSheet gift={selected === "new" ? null : selected} onClose={() => setSelected(null)} onChanged={reload} />
    </>
  );
}

function GiftItem({ g, onOpen, onSchedule }: { g: GiftCardUsage; onOpen: () => void; onSchedule?: () => void }) {
  const { services } = useAppData();
  const missing = giftRemainingIds(g);
  const left = remaining(g);
  const used = Number(g.used);
  const reserved = Number(g.reserved);
  const amount = Number(g.amount);
  const days = differenceInCalendarDays(parseISO(g.expires_at), new Date());
  const badge =
    g.state === "usado"
      ? { text: "usado", cls: "bg-muted text-muted-foreground" }
      : g.state === "vencido"
        ? { text: `venceu ${fmt(`${g.expires_at}T00:00:00`, "dd/MM")}`, cls: "bg-muted text-muted-foreground" }
        : days <= 7
          ? { text: days <= 0 ? "vence hoje" : `vence em ${days} dia${days > 1 ? "s" : ""}`, cls: "bg-ochre/15 text-ochre" }
          : { text: "em aberto", cls: "bg-primary/10 text-primary" };
  const detail =
    g.state === "usado"
      ? `usou ${brl(used)}`
      : g.state === "vencido"
        ? left > 0
          ? "sobrou sem usar"
          : "vencido"
        : [
            missing && missing.length > 0 && Number(g.quantity) > 1 && (used > 0 || reserved > 0) ? `faltam ${formatServiceCounts(missing, services, ", ")}` : null,
            g.shared && g.used_by?.length ? `usado por ${g.used_by.map((n) => n.split(" ")[0]).join(", ")}` : null,
            used > 0 ? `usou ${brl(used)} de ${brl(amount)}` : "nada usado ainda",
            reserved > 0 ? `${brl(reserved)} reservado` : null,
            `vale até ${fmt(`${g.expires_at}T00:00:00`, "dd/MM")}`,
          ]
            .filter(Boolean)
            .join(" · ");

  return (
    <div className="rounded-2xl border border-border/80 bg-card hover:bg-muted/40">
      <button type="button" onClick={onOpen} className="w-full px-3.5 pb-3 pt-3 text-left">
        <span className="flex items-center justify-between gap-2">
          <span className="font-mono text-xs tracking-wide text-taupe">{g.code}</span>
          <span className={cx("rounded-full px-2 py-0.5 text-[0.7rem] font-medium", badge.cls)}>{badge.text}</span>
        </span>
        <span className="mt-1 flex items-start justify-between gap-3">
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">
              {g.buyer_name}
              {g.recipient_name && g.recipient_name !== g.buyer_name
                ? ` → ${g.recipient_name}`
                : g.shared
                  ? " → para várias pessoas"
                  : ""}
            </span>
            <span className="block truncate text-xs text-muted-foreground">{g.description === "Valor livre" ? "Um valor" : g.description}</span>
          </span>
          <span className={cx("shrink-0 font-serif text-xl tabular-nums", g.state !== "ativo" && "text-muted-foreground")}>
            {brl(g.state === "usado" ? amount : left)}
          </span>
        </span>
        {g.state === "ativo" && (
          <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <span className="block h-full bg-primary" style={{ width: `${amount > 0 ? Math.min(100, (used / amount) * 100) : 0}%` }} />
          </span>
        )}
        <span className="mt-1.5 block text-xs text-muted-foreground">{detail}</span>
      </button>
      {onSchedule && (
        <div className="-mt-1 flex justify-end px-3.5 pb-3">
          <button type="button" onClick={onSchedule} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary/10 px-3 text-xs font-medium text-primary hover:bg-primary/15">
            <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" /> Agendar
          </button>
        </div>
      )}
    </div>
  );
}
