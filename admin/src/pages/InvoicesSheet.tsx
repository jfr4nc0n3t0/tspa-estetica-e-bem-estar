import { useEffect, useMemo, useState } from "react";
import { startOfMonth, subMonths } from "date-fns";
import { CalendarCheck, Check, ExternalLink, MessageCircle, Send } from "lucide-react";
import { useConfirm } from "../components/Confirm";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/Toast";
import { Button, ErrorBox, Field, Input, Segmented, Spinner, cx } from "../components/ui";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { brl, cap, cpfDigits, fmt, formatAddress, formatCpf, hasFullAddress, isValidCpf, phone, toDateInput } from "../lib/format";
import { useLoad } from "../lib/hooks";
import { run, supabase } from "../lib/supabase";
import { APPOINTMENT_PAYMENT_LABEL, type Appointment, type ClientAddress, type InvoiceMonth } from "../lib/types";
import { accountantMessage, cpfRequestMessage, invoiceToClientMessage, monthInvoiceMessage, waLink } from "../lib/whatsapp";

export type InvoiceRow = Appointment & { clients: ({ name: string; whatsapp: string | null; cpf: string | null } & ClientAddress) | null };

type Tab = "pedir" | "pedidas" | "emitidas";

const SELECT =
  "*, clients(name, whatsapp, cpf, address_cep, address_street, address_number, address_complement, address_district, address_city, address_state)";

/** Atendimentos que entram em "Notas fiscais": concluídos e pagos, a partir da data escolhida */
function invoiceQuery(since: string) {
  return supabase.from("appointments").select(SELECT).eq("status", "concluido").eq("paid", true).gte("starts_at", `${since}T00:00:00`);
}

/** Quantos faltam pedir (para o bloco no Financeiro) */
export async function countInvoicesToRequest(since: string | null) {
  if (!since) return { count: 0, total: 0 };
  const rows = (await run(
    supabase
      .from("appointments")
      .select("price")
      .eq("status", "concluido")
      .eq("paid", true)
      .is("invoice_status", null)
      .gte("starts_at", `${since}T00:00:00`),
  )) as { price: number }[];
  return { count: rows.length, total: rows.reduce((s, r) => s + Number(r.price), 0) };
}

/** Um atendimento no pedido ao contador: nome completo, CPF, endereço com CEP, serviço e valor */
function invoiceLine(a: InvoiceRow) {
  const c = a.clients;
  const address = c ? formatAddress(c) : "";
  return [
    `Nome: ${c?.name ?? "Cliente"}`,
    `CPF: ${c?.cpf ? formatCpf(c.cpf) : "não informado"}`,
    `Endereço: ${address || "não informado"}`,
    `Serviço: ${a.service_name} (${fmt(a.starts_at, "dd/MM/yyyy")})`,
    `Valor: ${brl(a.price)}`,
  ].join("\n");
}

const monthOf = (a: { starts_at: string }) => `${a.starts_at.slice(0, 7)}-01`;
const monthName = (month: string) => fmt(`${month}T00:00:00`, "MMMM");
const monthLabel = (month: string) => cap(fmt(`${month}T00:00:00`, "MMMM 'de' yyyy"));

export function InvoicesSheet({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const { settings, refreshSettings } = useAppData();
  const since = settings.invoices_since ?? toDateInput(new Date());
  const [tab, setTab] = useState<Tab>("pedir");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [issuing, setIssuing] = useState<InvoiceRow | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const [issuingMonth, setIssuingMonth] = useState<InvoiceMonth | null>(null);
  const [summaryMonth, setSummaryMonth] = useState<"atual" | "anterior">("atual");
  const [typingCpf, setTypingCpf] = useState<string | null>(null);
  const [cpf, setCpf] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentMonth = toDateInput(startOfMonth(new Date()));
  const previousMonth = toDateInput(subMonths(startOfMonth(new Date()), 1));

  const data = useLoad(async () => {
    if (!open) return null;
    // Sem nota e pedidas: todas. Emitidas e nota do mês: do mês passado para cá (resumo e lista).
    const recent = since > previousMonth ? since : previousMonth;
    const [open_, done, months] = await Promise.all([
      run(invoiceQuery(since).or("invoice_status.is.null,invoice_status.eq.pedida").order("starts_at")),
      run(invoiceQuery(recent).in("invoice_status", ["emitida", "mes"]).order("starts_at", { ascending: false }).limit(400)),
      run(supabase.from("invoice_months").select("*").order("month", { ascending: false }).limit(24)),
    ]);
    return { rows: [...(open_ as InvoiceRow[]), ...(done as InvoiceRow[])], months: months as InvoiceMonth[] };
  }, [open, since]);

  const rows = useMemo(() => data.data?.rows ?? [], [data.data]);
  const months = data.data?.months ?? [];
  const closed = new Set(months.map((m) => m.month));
  // A pedir: mês atual e quem ficou fora de um mês já fechado
  const toRequest = rows.filter((a) => !a.invoice_status && (monthOf(a) >= currentMonth || closed.has(monthOf(a))));
  const requested = rows.filter((a) => a.invoice_status === "pedida");
  const issued = rows.filter((a) => a.invoice_status === "emitida");
  const monthsRequested = months.filter((m) => m.status === "pedida");
  const monthsIssued = months.filter((m) => m.status === "emitida");

  // Meses que já passaram e ainda não foram fechados (o mais antigo primeiro)
  const toClose = useMemo(() => {
    const map = new Map<string, InvoiceRow[]>();
    for (const a of rows) {
      const m = monthOf(a);
      if (a.invoice_status || m >= currentMonth || closed.has(m)) continue;
      map.set(m, [...(map.get(m) ?? []), a]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, list]) => ({ month, rows: list }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, months, currentMonth]);
  const closingRows = toClose.find((c) => c.month === closing)?.rows ?? [];

  // Ao abrir: já marca quem tem CPF
  useEffect(() => {
    if (!open || !data.data) return;
    setSelected(new Set(data.data.rows.filter((a) => !a.invoice_status && a.clients?.cpf).map((a) => a.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, data.data]);

  useEffect(() => {
    if (!open) return;
    setTab("pedir");
    setError(null);
    setTypingCpf(null);
    setSummaryMonth("atual");
  }, [open]);

  // Resumo do mês (pelo dia do atendimento): individuais, nota do mês e sem nota
  const summary = useMemo(() => {
    const m = summaryMonth === "atual" ? currentMonth : previousMonth;
    const inMonth = rows.filter((a) => monthOf(a) === m);
    const sum = (list: InvoiceRow[]) => list.reduce((s, a) => s + Number(a.price), 0);
    const individuais = sum(inMonth.filter((a) => a.invoice_status === "emitida" || a.invoice_status === "pedida"));
    const mes = sum(inMonth.filter((a) => a.invoice_status === "mes"));
    const pedir = sum(inMonth.filter((a) => !a.invoice_status));
    return { month: m, individuais, mes, pedir, total: individuais + mes + pedir };
  }, [rows, summaryMonth, currentMonth, previousMonth]);

  const chosen = toRequest.filter((a) => selected.has(a.id));
  const accountant = settings.accountant_whatsapp;
  const message = accountantMessage(chosen.map((a) => ({ line: invoiceLine(a), amount: Number(a.price) })));

  function toggle(id: string) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** O link do WhatsApp abre pelo próprio toque; aqui só marca como pedidas */
  async function markRequested() {
    const ids = chosen.map((a) => a.id);
    if (!ids.length) return;
    setBusy(true);
    try {
      await run(supabase.from("appointments").update({ invoice_status: "pedida", invoice_requested_at: toDateInput(new Date()) }).in("id", ids));
      toast(`${ids.length} nota${ids.length > 1 ? "s" : ""} em “Pedidas”.`);
      await data.reload();
      onChanged();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveCpf(a: InvoiceRow) {
    if (!isValidCpf(cpf)) return setError("O CPF não confere. Veja se algum número foi digitado errado.");
    setBusy(true);
    setError(null);
    try {
      await run(supabase.from("clients").update({ cpf }).eq("id", a.client_id));
      setTypingCpf(null);
      setCpf("");
      await data.reload();
      toast("CPF salvo na ficha da cliente.");
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  const sendDisabled = !accountant || chosen.length === 0 || busy;

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title="Notas fiscais"
        footer={
          tab === "pedir" && toRequest.length > 0 ? (
            sendDisabled ? (
              <Button className="w-full" disabled>
                <Send className="h-4 w-4" />
                {!accountant ? "Falta o WhatsApp do contador" : "Escolha os atendimentos"}
              </Button>
            ) : (
              <a
                href={waLink(accountant, message)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={markRequested}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                <Send className="h-4 w-4" /> Enviar {chosen.length} ao contador
              </a>
            )
          ) : undefined
        }
      >
        {data.error ? (
          <ErrorBox message={data.error} onRetry={data.reload} />
        ) : !data.data ? (
          <Spinner />
        ) : (
          <div className="space-y-4">
            {toClose.map((c) => (
              <div key={c.month} className="rounded-2xl bg-forest px-4 py-3.5 text-white">
                <p className="text-[0.68rem] uppercase tracking-[0.2em] text-[#C9C1B4]">Fechamento</p>
                <p className="mt-1 text-sm leading-snug">
                  <strong className="font-medium">{monthLabel(c.month)}</strong> tem {c.rows.length} atendimento{c.rows.length > 1 ? "s" : ""} sem nota
                  individual, somando <strong className="font-medium">{brl(c.rows.reduce((s, a) => s + Number(a.price), 0))}</strong>.
                </p>
                <button
                  type="button"
                  onClick={() => setClosing(c.month)}
                  className="mt-2.5 inline-flex h-9 items-center gap-1.5 rounded-full bg-[#C9C1B4] px-3.5 text-sm font-medium text-forest hover:bg-[#d6cfc4]"
                >
                  <CalendarCheck className="h-4 w-4" /> Fechar {monthName(c.month)}
                </button>
              </div>
            ))}

            <MonthSummary {...summary} which={summaryMonth} onWhich={setSummaryMonth} previousMonth={previousMonth} currentMonth={currentMonth} />

            <Segmented
              value={tab}
              onChange={setTab}
              options={[
                { value: "pedir", label: `A pedir${toRequest.length ? ` · ${toRequest.length}` : ""}` },
                { value: "pedidas", label: `Pedidas${requested.length + monthsRequested.length ? ` · ${requested.length + monthsRequested.length}` : ""}` },
                { value: "emitidas", label: "Emitidas" },
              ]}
            />

            {tab === "pedir" &&
              (toRequest.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma nota para pedir. Tudo em dia 🌿</p>
              ) : (
                <ul className="divide-y divide-border/70 rounded-2xl border border-border/80">
                  {toRequest.map((a) => {
                    const on = selected.has(a.id);
                    const noCpf = !a.clients?.cpf;
                    const noAddress = a.clients ? !hasFullAddress(a.clients) : true;
                    return (
                      <li key={a.id} className="px-3.5 py-3">
                        <div className="flex items-start gap-3">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={on}
                            aria-label={`Incluir ${a.clients?.name ?? "cliente"}`}
                            onClick={() => toggle(a.id)}
                            className={cx(
                              "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border-[1.5px]",
                              on ? "border-primary bg-primary text-primary-foreground" : "border-sand bg-card",
                            )}
                          >
                            {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                          </button>
                          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => toggle(a.id)}>
                            <span className="block truncate font-medium">{a.clients?.name ?? "Cliente"}</span>
                            <span className="block text-sm text-muted-foreground">
                              {a.service_name} · {fmt(a.starts_at, "dd/MM")}
                              {a.payment_method && ` · ${APPOINTMENT_PAYMENT_LABEL[a.payment_method]}`}
                            </span>
                          </button>
                          <span className="shrink-0 tabular-nums">{brl(a.price)}</span>
                        </div>
                        {noAddress && (
                          <p className="ml-8 mt-1 text-xs text-muted-foreground">
                            {a.clients && formatAddress(a.clients) ? "Endereço incompleto" : "Sem endereço"} · complete na ficha da cliente
                          </p>
                        )}
                        {noCpf && (
                          <div className="ml-8 mt-2">
                            {typingCpf === a.id ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <Input
                                  autoFocus
                                  inputMode="numeric"
                                  autoComplete="off"
                                  value={formatCpf(cpf)}
                                  onChange={(e) => setCpf(cpfDigits(e.target.value))}
                                  placeholder="000.000.000-00"
                                  aria-label={`CPF de ${a.clients?.name ?? "cliente"}`}
                                  className="h-9 min-w-0 flex-1 basis-36 tabular-nums"
                                />
                                <Button size="sm" onClick={() => saveCpf(a)} loading={busy} disabled={cpf.length !== 11}>
                                  Salvar
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => setTypingCpf(null)}>
                                  Cancelar
                                </Button>
                              </div>
                            ) : (
                              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                                <span className="text-ochre">Sem CPF</span>
                                <button
                                  type="button"
                                  className="font-medium text-primary hover:underline"
                                  onClick={() => {
                                    setTypingCpf(a.id);
                                    setCpf("");
                                    setError(null);
                                  }}
                                >
                                  Digitar
                                </button>
                                {a.clients?.whatsapp && (
                                  <a
                                    href={waLink(a.clients.whatsapp, cpfRequestMessage(a.clients.name))}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                                  >
                                    <MessageCircle className="h-3.5 w-3.5" /> Pedir no WhatsApp
                                  </a>
                                )}
                              </p>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ))}

            {tab === "pedidas" &&
              (requested.length + monthsRequested.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma nota esperando o contador.</p>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">Quando o contador mandar a nota, toque nela para registrar o número.</p>
                  <MonthList months={monthsRequested} onOpen={setIssuingMonth} />
                  {requested.length > 0 && <InvoiceList rows={requested} onOpen={setIssuing} />}
                </>
              ))}

            {tab === "emitidas" &&
              (issued.length + monthsIssued.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma nota emitida nos últimos meses.</p>
              ) : (
                <>
                  <MonthList months={monthsIssued} onOpen={setIssuingMonth} />
                  {issued.length > 0 && <InvoiceList rows={issued} onOpen={setIssuing} />}
                </>
              ))}

            {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}

            <InvoiceSettings since={since} accountant={accountant} company={settings.month_invoice_name} onSaved={refreshSettings} />
          </div>
        )}
      </Sheet>

      <CloseMonthSheet
        month={closing}
        rows={closingRows}
        company={settings.month_invoice_name}
        accountant={accountant}
        onClose={() => setClosing(null)}
        onClosed={async () => {
          await data.reload();
          onChanged();
        }}
      />
      <MonthIssueSheet
        month={issuingMonth}
        onClose={() => setIssuingMonth(null)}
        onSaved={async () => {
          await data.reload();
          onChanged();
        }}
      />
      <InvoiceIssueSheet
        row={issuing}
        onClose={() => setIssuing(null)}
        onSaved={async () => {
          await data.reload();
          onChanged();
        }}
      />
    </>
  );
}

function MonthSummary({
  individuais,
  mes,
  pedir,
  total,
  which,
  onWhich,
  previousMonth,
  currentMonth,
}: {
  individuais: number;
  mes: number;
  pedir: number;
  total: number;
  which: "atual" | "anterior";
  onWhich: (v: "atual" | "anterior") => void;
  previousMonth: string;
  currentMonth: string;
}) {
  const pct = (v: number) => (total > 0 ? `${(v / total) * 100}%` : "0%");
  return (
    <div className="rounded-2xl border border-border/80 bg-card px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-1 rounded-full bg-muted p-0.5 text-sm">
          {(["anterior", "atual"] as const).map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => onWhich(w)}
              aria-pressed={which === w}
              className={cx("rounded-full px-2.5 py-1", which === w ? "bg-card font-medium shadow-sm" : "text-muted-foreground")}
            >
              {cap(monthName(w === "atual" ? currentMonth : previousMonth))}
            </button>
          ))}
        </div>
        <span className="whitespace-nowrap text-sm font-medium tabular-nums">{brl(total)}</span>
      </div>
      <div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <i className="block bg-primary" style={{ width: pct(individuais) }} />
        <i className="block bg-marfim" style={{ width: pct(mes) }} />
        <i className="block bg-taupe" style={{ width: pct(pedir) }} />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-primary" />individuais {brl(individuais)}</span>
        <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-marfim" />nota do mês {brl(mes)}</span>
        <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-taupe" />sem nota {brl(pedir)}</span>
      </div>
    </div>
  );
}

function MonthList({ months, onOpen }: { months: InvoiceMonth[]; onOpen: (m: InvoiceMonth) => void }) {
  if (!months.length) return null;
  return (
    <ul className="space-y-2">
      {months.map((m) => (
        <li key={m.month}>
          <button
            type="button"
            onClick={() => onOpen(m)}
            className="flex w-full items-center gap-3 rounded-2xl border border-primary/25 bg-primary/[0.07] px-3.5 py-3 text-left hover:bg-primary/10"
          >
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Nota do mês · {monthName(m.month)}</span>
              <span className="block text-sm text-muted-foreground">
                {m.appointments} atendimento{m.appointments === 1 ? "" : "s"}
                {m.status === "emitida"
                  ? `${m.invoice_number ? ` · nº ${m.invoice_number}` : ""}${m.issued_at ? ` · ${fmt(`${m.issued_at}T00:00:00`, "dd/MM")}` : ""}`
                  : ` · pedida em ${fmt(`${m.requested_at}T00:00:00`, "dd/MM")}`}
              </span>
            </span>
            <span className="shrink-0 tabular-nums">{brl(m.total)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Fechar o mês: conferir quem entra e mandar ao contador */
function CloseMonthSheet({
  month,
  rows,
  company,
  accountant,
  onClose,
  onClosed,
}: {
  month: string | null;
  rows: InvoiceRow[];
  company: string;
  accountant: string | null;
  onClose: () => void;
  onClosed: () => Promise<void>;
}) {
  const toast = useToast();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!month) return;
    setSelected(new Set(rows.map((a) => a.id)));
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  const chosen = rows.filter((a) => selected.has(a.id));
  const total = chosen.reduce((s, a) => s + Number(a.price), 0);
  const message = month ? monthInvoiceMessage(month, company, chosen.map((a) => ({ service: a.service_name, price: Number(a.price) }))) : "";

  function toggle(id: string) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function closeMonth() {
    if (!month || !chosen.length) return;
    setBusy(true);
    setError(null);
    try {
      await run(supabase.rpc("close_invoice_month", { p_month: month, p_ids: chosen.map((a) => a.id) }));
      toast(`${cap(monthName(month))} fechado. A nota do mês está em “Pedidas”.`);
      await onClosed();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={month !== null}
      onClose={onClose}
      title={month ? `Fechar ${monthName(month)}` : "Fechar o mês"}
      footer={
        !accountant || !chosen.length ? (
          <Button className="w-full" disabled>
            <Send className="h-4 w-4" /> {!accountant ? "Falta o WhatsApp do contador" : "Escolha os atendimentos"}
          </Button>
        ) : (
          <a
            href={waLink(accountant, message)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={closeMonth}
            aria-disabled={busy}
            className={cx(
              "flex h-11 w-full items-center justify-center gap-2 rounded-full bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/90",
              busy && "pointer-events-none opacity-60",
            )}
          >
            <Send className="h-4 w-4" /> Enviar ao contador
          </a>
        )
      }
    >
      {month && (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Nota única no nome de <strong className="font-medium text-foreground">{company}</strong>, com os serviços e os valores. Desmarque quem ainda vai mandar o
            CPF: fica em “A pedir” para a nota individual.
          </p>
          <ul className="divide-y divide-border/70 rounded-2xl border border-border/80">
            {rows.map((a) => {
              const on = selected.has(a.id);
              return (
                <li key={a.id}>
                  <button type="button" onClick={() => toggle(a.id)} role="checkbox" aria-checked={on} className="flex w-full items-start gap-3 px-3.5 py-3 text-left">
                    <span
                      className={cx(
                        "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border-[1.5px]",
                        on ? "border-primary bg-primary text-primary-foreground" : "border-sand bg-card",
                      )}
                    >
                      {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{a.clients?.name ?? "Cliente"}</span>
                      <span className="block text-sm text-muted-foreground">
                        {a.service_name} · {fmt(a.starts_at, "dd/MM")}
                      </span>
                      {!on && <span className="block text-xs text-ochre">Fica de fora: espera a nota individual</span>}
                    </span>
                    <span className="shrink-0 tabular-nums">{brl(a.price)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex items-baseline justify-between border-t border-dashed border-border pt-3 text-sm">
            <span>
              {chosen.length} atendimento{chosen.length === 1 ? "" : "s"}
            </span>
            <span className="font-semibold tabular-nums">{brl(total)}</span>
          </div>
          {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
        </div>
      )}
    </Sheet>
  );
}

/** Registrar a nota do mês (número uma vez só) ou desfazer o fechamento */
function MonthIssueSheet({ month, onClose, onSaved }: { month: InvoiceMonth | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const confirm = useConfirm();
  const { settings } = useAppData();
  const [number, setNumber] = useState("");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!month) return;
    setNumber(month.invoice_number ?? "");
    setUrl(month.invoice_url ?? "");
    setError(null);
  }, [month]);

  const cleanUrl = url.trim();
  const validUrl = !cleanUrl || /^https?:\/\/\S+$/i.test(cleanUrl);

  async function save() {
    if (!month) return;
    if (!number.trim()) return setError("Digite o número da nota.");
    if (!validUrl) return setError("O link precisa começar com https://");
    setSaving(true);
    setError(null);
    try {
      await run(
        supabase
          .from("invoice_months")
          .update({ status: "emitida", invoice_number: number.trim(), invoice_url: cleanUrl || null, issued_at: month.issued_at ?? toDateInput(new Date()) })
          .eq("month", month.month),
      );
      toast("Nota do mês registrada.");
      await onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  async function reopen() {
    if (!month) return;
    const ok = await confirm({
      title: "Desfazer o fechamento?",
      message: `Os ${month.appointments} atendimentos de ${monthName(month.month)} voltam a ficar sem nota e o mês aparece de novo para fechar.`,
      confirmLabel: "Desfazer",
      tone: "default",
    });
    if (!ok) return;
    setSaving(true);
    try {
      await run(supabase.rpc("reopen_invoice_month", { p_month: month.month }));
      toast("Fechamento desfeito.");
      await onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open={month !== null}
      onClose={onClose}
      title={month ? `Nota do mês · ${monthName(month.month)}` : "Nota do mês"}
      footer={
        <Button className="w-full" onClick={save} loading={saving}>
          Salvar
        </Button>
      }
    >
      {month && (
        <div className="space-y-4">
          <p className="rounded-xl bg-muted/70 px-3.5 py-3 text-sm text-muted-foreground">
            {month.appointments} atendimento{month.appointments === 1 ? "" : "s"} · {brl(month.total)} · no nome de {settings.month_invoice_name}
          </p>
          <Field label="Número da nota">
            <Input value={number} onChange={(e) => setNumber(e.target.value)} inputMode="numeric" maxLength={40} placeholder="Ex.: 1302" />
          </Field>
          <Field label="Link do PDF (opcional)" hint={!validUrl ? <span className="text-ochre">O link precisa começar com https://</span> : undefined}>
            <Input value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" maxLength={500} placeholder="https://…" />
          </Field>
          {month.invoice_url && validUrl && (
            <a href={month.invoice_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
              <ExternalLink className="h-4 w-4" /> Abrir a nota
            </a>
          )}
          {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
          <button type="button" className="block text-sm text-muted-foreground underline-offset-2 hover:underline" onClick={reopen}>
            Desfazer o fechamento
          </button>
        </div>
      )}
    </Sheet>
  );
}

function InvoiceList({ rows, onOpen }: { rows: InvoiceRow[]; onOpen: (a: InvoiceRow) => void }) {
  return (
    <ul className="divide-y divide-border/70 rounded-2xl border border-border/80">
      {rows.map((a) => (
        <li key={a.id}>
          <button type="button" onClick={() => onOpen(a)} className="flex w-full items-center gap-3 px-3.5 py-3 text-left hover:bg-muted/50">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{a.clients?.name ?? "Cliente"}</span>
              <span className="block truncate text-sm text-muted-foreground">
                {a.service_name} · {fmt(a.starts_at, "dd/MM")}
              </span>
              <span className="block text-xs text-muted-foreground">
                {a.invoice_status === "emitida"
                  ? `Nota${a.invoice_number ? ` nº ${a.invoice_number}` : ""}${a.invoice_issued_at ? ` · ${fmt(`${a.invoice_issued_at}T00:00:00`, "dd/MM")}` : ""}`
                  : a.invoice_requested_at
                    ? `Pedida em ${fmt(`${a.invoice_requested_at}T00:00:00`, "dd/MM")}`
                    : "Pedida"}
              </span>
            </span>
            <span className="shrink-0 tabular-nums">{brl(a.price)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Registrar a nota que o contador mandou (ou corrigir uma emitida) */
function InvoiceIssueSheet({ row, onClose, onSaved }: { row: InvoiceRow | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [number, setNumber] = useState("");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!row) return;
    setNumber(row.invoice_number ?? "");
    setUrl(row.invoice_url ?? "");
    setError(null);
  }, [row]);

  const cleanUrl = url.trim();
  const validUrl = !cleanUrl || /^https?:\/\/\S+$/i.test(cleanUrl);
  const ready = number.trim().length > 0 && validUrl;

  async function save(patch: Partial<Appointment>, message: string) {
    if (!row) return;
    setSaving(true);
    setError(null);
    try {
      await run(supabase.from("appointments").update(patch).eq("id", row.id));
      toast(message);
      await onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  const issuePatch = (): Partial<Appointment> => ({
    invoice_status: "emitida",
    invoice_number: number.trim(),
    invoice_url: cleanUrl || null,
    invoice_issued_at: row?.invoice_issued_at ?? toDateInput(new Date()),
  });

  function check() {
    if (!number.trim()) {
      setError("Digite o número da nota.");
      return false;
    }
    if (!validUrl) {
      setError("O link precisa começar com https://");
      return false;
    }
    return true;
  }

  const whatsapp = row?.clients?.whatsapp;
  const firstName = row?.clients?.name.split(" ")[0] ?? "a cliente";

  return (
    <Sheet
      open={row !== null}
      onClose={onClose}
      title={row?.invoice_status === "emitida" ? "Nota emitida" : "Registrar nota"}
      footer={
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" className="flex-1" onClick={() => check() && save(issuePatch(), "Nota registrada.")} loading={saving}>
            Só salvar
          </Button>
          {whatsapp &&
            (ready ? (
              <a
                href={waLink(whatsapp, invoiceToClientMessage(row!.clients!.name, row!.starts_at, cleanUrl || null))}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => save(issuePatch(), `Nota registrada e enviada para ${firstName}.`)}
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                <MessageCircle className="h-4 w-4" /> Salvar e enviar
              </a>
            ) : (
              <Button className="flex-1" onClick={check}>
                <MessageCircle className="h-4 w-4" /> Salvar e enviar
              </Button>
            ))}
        </div>
      }
    >
      {row && (
        <div className="space-y-4">
          <div className="rounded-xl bg-muted/70 px-3.5 py-3 text-sm">
            <p className="font-medium">{row.clients?.name}</p>
            <p className="text-muted-foreground">
              {row.service_name} · {fmt(row.starts_at, "dd/MM/yyyy")} · {brl(row.price)}
            </p>
            <p className="text-muted-foreground">{row.clients?.cpf ? `CPF ${formatCpf(row.clients.cpf)}` : "Sem CPF no cadastro"}</p>
            {row.clients && formatAddress(row.clients) && <p className="text-muted-foreground">{formatAddress(row.clients)}</p>}
          </div>
          <Field label="Número da nota">
            <Input value={number} onChange={(e) => setNumber(e.target.value)} inputMode="numeric" maxLength={40} placeholder="Ex.: 1291" />
          </Field>
          <Field label="Link do PDF (opcional)" hint={!validUrl ? <span className="text-ochre">O link precisa começar com https://</span> : "Cole o link que o contador mandou. Ele vai junto na mensagem para a cliente."}>
            <Input value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" maxLength={500} placeholder="https://…" />
          </Field>
          {row.invoice_url && validUrl && (
            <a href={row.invoice_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
              <ExternalLink className="h-4 w-4" /> Abrir a nota
            </a>
          )}
          {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
          <button
            type="button"
            className="text-sm text-muted-foreground underline-offset-2 hover:underline"
            onClick={() =>
              save({ invoice_status: null, invoice_requested_at: null, invoice_number: null, invoice_url: null, invoice_issued_at: null }, "Voltou para “A pedir”.")
            }
          >
            Voltar para “A pedir”
          </button>
        </div>
      )}
    </Sheet>
  );
}

/** WhatsApp do contador e a partir de quando acompanhar */
function InvoiceSettings({ since, accountant, company, onSaved }: { since: string; accountant: string | null; company: string; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [openBox, setOpenBox] = useState(!accountant);
  const [whats, setWhats] = useState(accountant ?? "");
  const [from, setFrom] = useState(since);
  const [name, setName] = useState(company);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setWhats(accountant ?? "");
    setFrom(since);
    setName(company);
  }, [accountant, since, company]);

  async function save() {
    const digits = whats.replace(/\D/g, "");
    if (digits && (digits.length < 10 || digits.length > 13)) return setError("WhatsApp inválido. Use DDD + número.");
    if (!from) return setError("Escolha a data.");
    if (name.trim().length < 2) return setError("Digite o nome que vai na nota do mês.");
    setSaving(true);
    setError(null);
    try {
      await run(supabase.from("settings").update({ accountant_whatsapp: digits || null, invoices_since: from, month_invoice_name: name.trim() }).eq("id", 1));
      await onSaved();
      toast("Ajustes das notas salvos.");
      if (digits) setOpenBox(false);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  if (!openBox) {
    return (
      <p className="text-center text-xs text-muted-foreground">
        Contador: {accountant ? phone(accountant) : "—"} · desde {fmt(`${since}T00:00:00`, "dd/MM/yyyy")} · nota do mês: {company} ·{" "}
        <button type="button" className="font-medium text-primary hover:underline" onClick={() => setOpenBox(true)}>
          Alterar
        </button>
      </p>
    );
  }

  return (
    <div className="space-y-3 rounded-2xl bg-muted/60 px-4 py-3.5">
      <p className="text-sm font-medium">Ajustes das notas</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="WhatsApp do contador" hint={whats && phone(whats)}>
          <Input inputMode="tel" value={whats} onChange={(e) => setWhats(e.target.value)} placeholder="83 99999-0000" />
        </Field>
        <Field label="Acompanhar desde">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">Atendimentos antes dessa data não entram em “A pedir” (as notas antigas já foram pedidas do jeito de antes).</p>
      <Field label="Nome na nota do mês" hint="Em nome de quem sai a nota com os atendimentos sem nota individual.">
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
      </Field>
      {error && <p className="text-sm text-danger">{error}</p>}
      <Button size="sm" onClick={save} loading={saving}>
        Salvar ajustes
      </Button>
    </div>
  );
}
