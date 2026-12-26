import { useState, type ReactNode } from "react";
import { CalendarPlus, Ellipsis } from "lucide-react";
import { useLocation } from "wouter";
import { useConfirm } from "../components/Confirm";
import { Popover } from "../components/Popover";
import { useSchedule } from "../components/ScheduleProvider";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/Toast";
import { Button, ErrorBox, cx } from "../components/ui";
import { useAppData } from "../lib/appData";
import { cap, brl, firstName, fmt, plural } from "../lib/format";
import { expiryNote, expiryText } from "../lib/clients";
import { paymentLabel } from "../lib/fees";
import { friendlyError } from "../lib/errors";
import { giftIsValue, giftServiceIds, giftUserId } from "../lib/giftCards";
import { useLoad } from "../lib/hooks";
import { run, supabase } from "../lib/supabase";
import { type GiftCardUsage, type Service, type Status } from "../lib/types";
import { giftCardMessage, waLink } from "../lib/whatsapp";
import { GiftCardSheet } from "./GiftCardSheet";

type Use = {
  id: string;
  starts_at: string;
  status: Status;
  service_id: string | null;
  service_ids: string[] | null;
  service_name: string;
  gift_amount: number;
  clients: { name: string } | null;
};

const isBooked = (u: Use) => u.status === "agendado" || u.status === "confirmado";
const careIds = (u: Use) => (u.service_ids?.length ? u.service_ids : u.service_id ? [u.service_id] : []);
const statusLabel = (u: Use) => `${isBooked(u) ? "Agendado" : u.status === "faltou" ? "Faltou" : "Feito"} em ${fmt(u.starts_at, "dd/MM")}`;

/** Cada cuidado do vale e os atendimentos em que ele já entrou */
function careRows(gift: GiftCardUsage, uses: Use[], services: Service[]) {
  const rows = new Map<string, { id: string; name: string; qty: number; uses: Use[] }>();
  for (const id of giftServiceIds(gift, services)) {
    const row = rows.get(id) ?? { id, name: services.find((s) => s.id === id)?.name ?? "Cuidado", qty: 0, uses: [] };
    row.qty++;
    rows.set(id, row);
  }
  for (const u of uses) {
    for (const id of careIds(u)) {
      const row = rows.get(id);
      if (row && row.uses.length < row.qty) row.uses.push(u);
    }
  }
  return [...rows.values()];
}

/** Vale-presente (ou crédito): quanto resta, o que falta agendar e o que fazer com ele. Editar abre outra janela. */
export function GiftDetailsSheet({ gift, onClose, onChanged }: { gift: GiftCardUsage | null; onClose: () => void; onChanged: () => void }) {
  return gift && <GiftDetails key={gift.id} initial={gift} onClose={onClose} onChanged={onChanged} />;
}

function GiftDetails({ initial, onClose, onChanged }: { initial: GiftCardUsage; onClose: () => void; onChanged: () => void }) {
  const { services } = useAppData();
  const schedule = useSchedule();
  const toast = useToast();
  const confirm = useConfirm();
  const [, navigate] = useLocation();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const load = useLoad(async () => {
    const [gift, uses, buyer] = await Promise.all([
      run(supabase.from("gift_card_usage").select("*").eq("id", initial.id).single()) as Promise<GiftCardUsage>,
      run(
        supabase
          .from("appointments")
          .select("id, starts_at, status, service_id, service_ids, service_name, gift_amount, clients(name)")
          .eq("gift_card_id", initial.id)
          .neq("status", "cancelado")
          .order("starts_at"),
      ) as unknown as Promise<Use[]>,
      run(supabase.from("clients").select("whatsapp").eq("id", initial.buyer_id).single()) as Promise<{ whatsapp: string | null }>,
    ]);
    return { gift, uses, whatsapp: buyer.whatsapp };
  }, [initial.id]);

  const g = load.data?.gift ?? initial;
  const uses = load.data?.uses ?? null;
  const credit = g.kind === "credito";
  const amount = Number(g.amount);
  const used = Number(g.used);
  const reserved = Number(g.reserved);
  const balance = Number(g.balance);
  const active = g.state === "ativo";
  const kind = credit ? "crédito" : "vale";
  const forSelf = !credit && !g.shared && giftUserId(g) === g.buyer_id && Boolean(g.recipient_id);

  const cares = giftIsValue(g) ? [] : careRows(g, uses ?? [], services);
  // A lista de cuidados já conta tudo quando cada um é de uma vez só e da mesma pessoa
  const listed = new Set(cares.filter((c) => c.qty === 1).flatMap((c) => c.uses.map((u) => u.id)));
  const showUses = Boolean(uses?.length) && (g.shared || uses!.some((u) => !listed.has(u.id)));

  function refresh() {
    load.reload();
    onChanged();
  }

  async function remove() {
    const ok = await confirm({
      title: credit ? "Excluir crédito?" : "Excluir vale-presente?",
      message: (
        <>
          O valor sai do Financeiro.
          {used + reserved > 0 && ` Os atendimentos pagos com ele voltam para “A receber”.`} Não dá para desfazer.
        </>
      ),
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await run(supabase.from("gift_cards").delete().eq("id", g.id));
      toast(credit ? "Crédito excluído." : "Vale excluído.");
      onChanged();
      onClose();
    } catch (err) {
      toast(friendlyError(err), "error");
      setDeleting(false);
    }
  }

  const title = credit
    ? `Crédito de ${g.buyer_name}`
    : g.shared
      ? "Vale para várias pessoas"
      : g.recipient_name
        ? `Vale para ${g.recipient_name}`
        : "Vale-presente";

  const personLink = (id: string, name: string) => (
    <button type="button" onClick={() => { onClose(); navigate(`/clientes/${id}`); }} className="font-medium text-primary underline-offset-2 hover:underline">
      {name}
    </button>
  );

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title={title}
        actions={
          <Popover
            trigger={({ open, toggle }) => (
              <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={`Mais opções do ${kind}`} className="grid h-9 w-9 place-items-center rounded-full text-muted-foreground hover:bg-muted">
                <Ellipsis className="h-5 w-5" />
              </button>
            )}
          >
            {(close) => (
              <button type="button" disabled={deleting} onClick={() => { close(); remove(); }} className="w-full rounded-xl px-3 py-2.5 text-left text-sm text-danger hover:bg-danger/10">
                Excluir {kind}
              </button>
            )}
          </Popover>
        }
        footer={
          <div className="flex items-center justify-between gap-2">
            <Button variant="outline" className="px-4" onClick={() => setEditing(true)}>{g.state === "vencido" ? "Prorrogar ou editar" : "Editar"}</Button>
            {active && (
              <div className="flex gap-2">
                {!credit && (
                  <a
                    href={waLink(load.data?.whatsapp, giftCardMessage(g.buyer_name, g))}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`Abre o WhatsApp de ${firstName(g.buyer_name)} com o cartão do presente`}
                    className="inline-flex h-11 shrink-0 items-center rounded-full border border-input bg-card px-4 text-[0.95rem] font-medium hover:bg-muted"
                  >
                    Enviar cartão
                  </a>
                )}
                {balance > 0 && (
                  <Button className="px-4" onClick={() => schedule({ clientId: giftUserId(g) ?? undefined, giftId: g.id }, refresh)}>
                    <CalendarPlus className="hidden h-4 w-4 sm:block" aria-hidden="true" /> Agendar
                  </Button>
                )}
              </div>
            )}
          </div>
        }
      >
        <div className="space-y-6">
          <div className="rounded-2xl border border-border/80 bg-card px-4 py-3.5">
            <div className="flex items-start justify-between gap-3">
              <p>
                <span className={cx("block font-serif text-3xl leading-tight tabular-nums", !active && "text-muted-foreground")}>{brl(g.state === "usado" ? amount : balance)}</span>
                <span className="block text-sm text-muted-foreground">
                  {g.state === "usado" ? "usado por completo" : `${active ? "para usar" : "sem usar"}, de ${brl(amount)}`}
                </span>
              </p>
              <p className={cx("pt-1.5 text-right text-sm", active && expiryNote(g.expires_at) ? "font-medium text-ochre" : "text-muted-foreground")}>
                {g.state === "vencido" ? `Venceu em ${fmt(`${g.expires_at}T00:00:00`, "dd/MM/yy")}` : active && cap(expiryText(g.expires_at))}
              </p>
            </div>
            <div className="mt-3 flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <span className="bg-primary" style={{ width: `${Math.min(100, (used / amount) * 100)}%` }} />
              <span className="bg-primary/45" style={{ width: `${Math.min(100, (reserved / amount) * 100)}%` }} />
            </div>
            {g.state !== "usado" && (
              <p className="mt-2 text-sm text-muted-foreground">
                {used + reserved === 0
                  ? "Nada usado ainda"
                  : [used > 0 && `${brl(used)} já usados`, reserved > 0 && `${brl(reserved)} em horário marcado`].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>

          {load.error && <ErrorBox message={load.error} onRetry={load.reload} />}

          {!giftIsValue(g) && (
            <Block title="O que está incluído">
              {cares.length > 0 ? (
                <ul className="divide-y divide-border/70">
                  {cares.map((c) => (
                    <li key={c.id} className="flex items-baseline justify-between gap-4 py-2.5">
                      <span>{c.qty > 1 ? `${c.qty}× ${c.name}` : c.name}</span>
                      {uses && <CareStatus qty={c.qty} uses={c.uses} active={active} />}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-1">{g.description}</p>
              )}
            </Block>
          )}

          {showUses && (
            <Block title="Atendimentos com ele">
              <ul className="divide-y divide-border/70">
                {uses!.map((u) => (
                  <li key={u.id} className="flex items-baseline justify-between gap-4 py-2.5">
                    <span className="min-w-0">
                      <span className="block">{u.service_name}</span>
                      <span className="block text-sm text-muted-foreground">{[u.clients?.name, statusLabel(u)].filter(Boolean).join(" · ")}</span>
                    </span>
                    <span className="shrink-0 tabular-nums">{brl(u.gift_amount)}</span>
                  </li>
                ))}
              </ul>
            </Block>
          )}

          <Block title={credit ? "Pagamento" : "Compra"}>
            <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2 text-sm [&_dt]:text-muted-foreground">
              <dt>{credit ? "Cliente" : "Quem comprou"}</dt>
              <dd>{personLink(g.buyer_id, g.buyer_name)}</dd>
              {!credit && !g.shared && (
                <>
                  <dt>Quem ganhou</dt>
                  <dd>
                    {forSelf
                      ? "Comprou para ela mesma"
                      : g.recipient_id
                        ? personLink(g.recipient_id, g.recipient_name ?? "Ver ficha")
                        : g.recipient_name ?? "Ainda sem nome"}
                  </dd>
                </>
              )}
              <dt>Pago</dt>
              <dd>{brl(amount)}, {paymentLabel(g.payment_method, g.payment_detail)}, em {fmt(`${g.paid_at}T00:00:00`, "dd/MM/yy")}</dd>
              {active && expiryNote(g.expires_at) && (
                <>
                  <dt>Vale até</dt>
                  <dd>{fmt(`${g.expires_at}T00:00:00`, "dd/MM/yy")}</dd>
                </>
              )}
              <dt>Código</dt>
              <dd className="font-mono">{g.code}</dd>
              {g.notes && (
                <>
                  <dt>Observação</dt>
                  <dd className="whitespace-pre-line">{g.notes}</dd>
                </>
              )}
            </dl>
          </Block>
        </div>
      </Sheet>

      <GiftCardSheet open={editing} onClose={() => setEditing(false)} onSaved={refresh} gift={g} />
    </>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 font-medium">{title}</h3>
      {children}
    </section>
  );
}

/** "Feito em 10/12", "Agendado em 23/12" ou, quando é mais de um, quantos já foram */
function CareStatus({ qty, uses, active }: { qty: number; uses: Use[]; active: boolean }) {
  const booked = uses.filter(isBooked).length;
  const done = uses.length - booked;
  const left = qty - uses.length;
  const text =
    uses.length === 0
      ? active ? "Falta agendar" : "Não usou"
      : qty === 1
        ? statusLabel(uses[0])
        : [
            done > 0 && plural(done, "usado", "usados"),
            booked > 0 && plural(booked, "agendado", "agendados"),
            left > 0 && (active ? `${left === 1 ? "falta" : "faltam"} ${left}` : `${left} sem usar`),
          ].filter(Boolean).join(" · ");
  return <span className={cx("shrink-0 text-right text-sm", uses.length > 0 ? "text-primary" : "text-muted-foreground")}>{text}</span>;
}
