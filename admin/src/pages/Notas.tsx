import { useEffect, useMemo, useState } from "react";
import { startOfMonth, subMonths } from "date-fns";
import { Link } from "wouter";
import { CalendarCheck, Check, ChevronLeft, ExternalLink, MessageCircle, Paperclip, Send, Settings2 } from "lucide-react";
import { useConfirm } from "../components/Confirm";
import { InvoiceFileField } from "../components/InvoiceFileField";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/Toast";
import { Button, ErrorBox, Field, Input, PageHeader, Segmented, Spinner, cx } from "../components/ui";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import {
  brPhoneDigits,
  brl,
  cap,
  cpfDigits,
  fmt,
  formatAddress,
  formatBrPhone,
  formatCpf,
  hasFullAddress,
  isValidBrPhone,
  isValidCpf,
  maskBrPhoneInput,
  phone,
  toDateInput,
} from "../lib/format";
import { useLoad } from "../lib/hooks";
import { INVOICE_FILE_COLS, deleteInvoiceFile, invoiceShareLink, type InvoiceFileOwner } from "../lib/invoiceFiles";
import type { NfseInfo } from "../lib/nfse";
import { run, supabase } from "../lib/supabase";
import { APPOINTMENT_PAYMENT_LABEL, PAYMENT_LABEL, type Appointment, type ClientAddress, type GiftCard, type InvoiceFile, type InvoiceMonth, type InvoiceStatus } from "../lib/types";
import { accountantMessage, cpfRequestMessage, invoiceGiftToClientMessage, invoiceToClientMessage, monthInvoiceMessage, waLink } from "../lib/whatsapp";

type ClientInfo = { name: string; whatsapp: string | null; cpf: string | null } & ClientAddress;
export type InvoiceRow = Appointment & { clients: ClientInfo | null; gift_cards: { code: string } | null; invoice_files: InvoiceFile | null };
type GiftRow = GiftCard & { buyer: ClientInfo | null; invoice_files: InvoiceFile | null };

/** Um item de nota: um atendimento (pelo que a cliente pagou além do vale) ou a venda de um vale */
export type InvoiceItem = {
  key: string;
  kind: "atendimento" | "vale";
  id: string;
  clientId: string;
  clients: ClientInfo | null;
  title: string;
  date: string; // "2026-12-09T10:00:00"
  amount: number; // valor da nota
  price: number;
  giftAmount: number;
  giftCode: string | null;
  method: string | null;
  invoice_status: InvoiceStatus | null;
  invoice_requested_at: string | null;
  invoice_number: string | null;
  invoice_url: string | null;
  invoice_issued_at: string | null;
  invoice_file: InvoiceFile | null;
};

type Tab = "pedir" | "pedidas" | "emitidas";

const CLIENT_COLS = "name, whatsapp, cpf, address_cep, address_street, address_number, address_complement, address_district, address_city, address_state";
const FILE = `invoice_files(${INVOICE_FILE_COLS})`;
const SELECT = `*, clients(${CLIENT_COLS}), gift_cards(code), ${FILE}`;
const GIFT_SELECT = `*, buyer:clients!gift_cards_buyer_id_fkey(${CLIENT_COLS}), ${FILE}`;

/** Atendimentos que entram em "Notas fiscais": concluídos e pagos, a partir da data escolhida */
function invoiceQuery(since: string) {
  return supabase.from("appointments").select(SELECT).eq("status", "concluido").eq("paid", true).gte("starts_at", `${since}T00:00:00`);
}

/** Atendimento: a nota é do que a cliente pagou além do vale (o vale já teve nota na venda) */
function fromAppointment(a: InvoiceRow): InvoiceItem {
  const price = Number(a.price);
  const giftAmount = a.gift_card_id ? Math.min(Number(a.gift_amount), price) : 0;
  const diff = price - giftAmount;
  return {
    key: a.id,
    kind: "atendimento",
    id: a.id,
    clientId: a.client_id,
    clients: a.clients,
    title: a.service_name,
    date: a.starts_at,
    // Nota antiga de atendimento pago todo com vale (antes desta regra): mostra o preço
    amount: diff > 0 || !a.invoice_status ? diff : price,
    price,
    giftAmount: diff > 0 ? giftAmount : 0,
    giftCode: a.gift_cards?.code ?? null,
    method: a.payment_method ? APPOINTMENT_PAYMENT_LABEL[a.payment_method] : null,
    invoice_status: a.invoice_status,
    invoice_requested_at: a.invoice_requested_at,
    invoice_number: a.invoice_number,
    invoice_url: a.invoice_url,
    invoice_issued_at: a.invoice_issued_at,
    invoice_file: a.invoice_files,
  };
}

/** Venda de vale: nota no nome de quem comprou, pelo valor pago */
function fromGift(g: GiftRow): InvoiceItem {
  const desc = g.description === "Valor livre" ? "valor livre" : g.description;
  return {
    key: `vale:${g.id}`,
    kind: "vale",
    id: g.id,
    clientId: g.buyer_id,
    clients: g.buyer,
    title: `Vale-presente · ${desc}`,
    date: `${g.paid_at}T00:00:00`,
    amount: Number(g.amount),
    price: Number(g.amount),
    giftAmount: 0,
    giftCode: g.code,
    method: PAYMENT_LABEL[g.payment_method],
    invoice_status: g.invoice_status,
    invoice_requested_at: g.invoice_requested_at,
    invoice_number: g.invoice_number,
    invoice_url: g.invoice_url,
    invoice_issued_at: g.invoice_issued_at,
    invoice_file: g.invoice_files,
  };
}

/** Quantos faltam pedir (para o bloco no Financeiro) */
export async function countInvoicesToRequest(since: string | null) {
  if (!since) return { count: 0, total: 0 };
  const [appts, gifts] = (await Promise.all([
    run(
      supabase
        .from("appointments")
        .select("price, gift_amount, gift_card_id")
        .eq("status", "concluido")
        .eq("paid", true)
        .is("invoice_status", null)
        .gte("starts_at", `${since}T00:00:00`),
    ),
    run(supabase.from("gift_cards").select("amount").is("invoice_status", null).gte("paid_at", since)),
  ])) as [{ price: number; gift_amount: number; gift_card_id: string | null }[], { amount: number }[]];
  const amounts = [
    ...appts.map((a) => Number(a.price) - (a.gift_card_id ? Number(a.gift_amount) : 0)).filter((v) => v > 0),
    ...gifts.map((g) => Number(g.amount)),
  ];
  return { count: amounts.length, total: amounts.reduce((s, v) => s + v, 0) };
}

/** Um item no pedido ao contador: nome completo, CPF, endereço com CEP, serviço e valor */
function invoiceLine(a: InvoiceItem) {
  const c = a.clients;
  const address = c ? formatAddress(c) : "";
  return [
    `Nome: ${c?.name ?? "Cliente"}`,
    `CPF: ${c?.cpf ? formatCpf(c.cpf) : "não informado"}`,
    `Endereço: ${address || "não informado"}`,
    `Serviço: ${a.title} (${a.kind === "vale" ? "pago em " : ""}${fmt(a.date, "dd/MM/yyyy")})`,
    `Valor: ${brl(a.amount)}${a.giftAmount > 0 ? ` (atendimento de ${brl(a.price)}; ${brl(a.giftAmount)} pagos com vale-presente)` : ""}`,
  ].join("\n");
}

/** "3 atendimentos e 1 vale" */
function countLabel(list: InvoiceItem[]) {
  const a = list.filter((i) => i.kind === "atendimento").length;
  const v = list.length - a;
  const parts = [a ? `${a} atendimento${a > 1 ? "s" : ""}` : "", v ? `${v} vale${v > 1 ? "s" : ""}` : ""].filter(Boolean);
  return parts.join(" e ") || "nenhum item";
}

/** Marca atendimentos e vendas de vale de uma vez (cada um na sua tabela) */
async function updateItems(items: InvoiceItem[], patch: Record<string, string | null>) {
  const appts = items.filter((i) => i.kind === "atendimento").map((i) => i.id);
  const gifts = items.filter((i) => i.kind === "vale").map((i) => i.id);
  if (appts.length) await run(supabase.from("appointments").update(patch).in("id", appts));
  if (gifts.length) await run(supabase.from("gift_cards").update(patch).in("id", gifts));
}

const monthOf = (a: { date: string }) => `${a.date.slice(0, 7)}-01`;
const monthName = (month: string) => fmt(`${month}T00:00:00`, "MMMM");
const monthLabel = (month: string) => cap(fmt(`${month}T00:00:00`, "MMMM 'de' yyyy"));

/** Página Financeiro → Notas fiscais: pedir ao contador, registrar a nota e enviar à cliente */
export default function Notas() {
  const toast = useToast();
  const { settings, refreshSettings } = useAppData();
  const since = settings.invoices_since ?? toDateInput(new Date());
  const [tab, setTab] = useState<Tab>("pedir");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [issuing, setIssuing] = useState<InvoiceItem | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const [issuingMonth, setIssuingMonth] = useState<InvoiceMonth | null>(null);
  const [summaryMonth, setSummaryMonth] = useState<"atual" | "anterior">("atual");
  const [typingCpf, setTypingCpf] = useState<string | null>(null);
  const [cpf, setCpf] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const currentMonth = toDateInput(startOfMonth(new Date()));
  const previousMonth = toDateInput(subMonths(startOfMonth(new Date()), 1));

  const data = useLoad(async () => {
    // Sem nota e pedidas: todas. Emitidas e nota do mês: do mês passado para cá (resumo e lista).
    const recent = since > previousMonth ? since : previousMonth;
    const [open_, done, gifts, months] = await Promise.all([
      run(invoiceQuery(since).or("invoice_status.is.null,invoice_status.eq.pedida").order("starts_at")),
      run(invoiceQuery(recent).in("invoice_status", ["emitida", "mes"]).order("starts_at", { ascending: false }).limit(400)),
      run(supabase.from("gift_cards").select(GIFT_SELECT).gte("paid_at", since).order("paid_at").limit(500)),
      run(supabase.from("invoice_months").select(`*, invoice_file:${FILE}`).order("month", { ascending: false }).limit(24)),
    ]);
    const giftItems = (gifts as GiftRow[])
      .map(fromGift)
      .filter((i) => !i.invoice_status || i.invoice_status === "pedida" || i.date >= `${recent}T00:00:00`);
    const rows = [
      // Atendimento pago todo com vale não tem nota (saiu na venda do vale)
      ...(open_ as InvoiceRow[]).map(fromAppointment).filter((i) => i.invoice_status || i.amount > 0),
      ...(done as InvoiceRow[]).map(fromAppointment),
      ...giftItems,
    ].sort((x, y) => x.date.localeCompare(y.date));
    return { rows, months: months as InvoiceMonth[] };
  }, [since]);

  const rows = useMemo(() => data.data?.rows ?? [], [data.data]);
  const months = data.data?.months ?? [];
  const closed = new Set(months.map((m) => m.month));
  // A pedir: mês atual e quem ficou fora de um mês já fechado
  const toRequest = rows.filter((a) => !a.invoice_status && (monthOf(a) >= currentMonth || closed.has(monthOf(a))));
  const requested = rows.filter((a) => a.invoice_status === "pedida");
  const issued = rows.filter((a) => a.invoice_status === "emitida").reverse();
  const monthsRequested = months.filter((m) => m.status === "pedida");
  const monthsIssued = months.filter((m) => m.status === "emitida");

  // Meses que já passaram e ainda não foram fechados (o mais antigo primeiro)
  const toClose = useMemo(() => {
    const map = new Map<string, InvoiceItem[]>();
    for (const a of rows) {
      const m = monthOf(a);
      if (a.invoice_status || m >= currentMonth || closed.has(m)) continue;
      map.set(m, [...(map.get(m) ?? []), a]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, list]) => ({ month, rows: list }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, months, currentMonth]);
  const closingRows = toClose.find((c) => c.month === closing)?.rows ?? [];

  // Ao carregar: já marca quem tem CPF
  useEffect(() => {
    if (!data.data) return;
    setSelected(new Set(data.data.rows.filter((a) => !a.invoice_status && a.clients?.cpf).map((a) => a.key)));
  }, [data.data]);


  // Resumo do mês (pelo dia do atendimento): individuais, nota do mês e sem nota
  const summary = useMemo(() => {
    const m = summaryMonth === "atual" ? currentMonth : previousMonth;
    const inMonth = rows.filter((a) => monthOf(a) === m);
    const sum = (list: InvoiceItem[]) => list.reduce((s, a) => s + a.amount, 0);
    const individuais = sum(inMonth.filter((a) => a.invoice_status === "emitida" || a.invoice_status === "pedida"));
    const mes = sum(inMonth.filter((a) => a.invoice_status === "mes"));
    const pedir = sum(inMonth.filter((a) => !a.invoice_status));
    return { month: m, individuais, mes, pedir, total: individuais + mes + pedir };
  }, [rows, summaryMonth, currentMonth, previousMonth]);

  const chosen = toRequest.filter((a) => selected.has(a.key));
  const accountant = settings.accountant_whatsapp;
  const message = accountantMessage(chosen.map((a) => ({ line: invoiceLine(a), amount: a.amount })));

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
    const n = chosen.length;
    if (!n) return;
    setBusy(true);
    try {
      await updateItems(chosen, { invoice_status: "pedida", invoice_requested_at: toDateInput(new Date()) });
      toast(`${n} nota${n > 1 ? "s" : ""} em “Pedidas”.`);
      await data.reload();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveCpf(a: InvoiceItem) {
    if (!isValidCpf(cpf)) return setError("O CPF não confere. Veja se algum número foi digitado errado.");
    setBusy(true);
    setError(null);
    try {
      await run(supabase.from("clients").update({ cpf }).eq("id", a.clientId));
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

  const showSend = tab === "pedir" && toRequest.length > 0;
  const sendButton =
    sendDisabled ? (
      <Button className="w-full px-5" disabled>
        <Send className="h-4 w-4" />
        {!accountant ? "Falta o WhatsApp do contador" : "Escolha os atendimentos"}
      </Button>
    ) : (
      <a
        href={waLink(accountant, message)}
        target="_blank"
        rel="noopener noreferrer"
        onClick={markRequested}
        className="flex h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
      >
        <Send className="h-4 w-4" /> Enviar {chosen.length} ao contador
      </a>
    );

  return (
    <div className={cx(showSend && "pb-16 md:pb-0")}>
      <Link href="/financeiro" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft className="h-4 w-4" /> Financeiro
      </Link>
      <PageHeader
        title="Notas fiscais"
        subtitle="Pedir ao contador, registrar e enviar à cliente"
        action={
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Ajustes das notas"
            title="Ajustes das notas"
            className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-input bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Settings2 className="h-[18px] w-[18px]" />
          </button>
        }
      />

      {data.error ? (
        <ErrorBox message={data.error} onRetry={data.reload} />
      ) : !data.data ? (
        <Spinner />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-6">
          {/* Lado direito no computador; no celular vem antes da lista */}
          <aside className="space-y-4 lg:sticky lg:top-6 lg:col-start-2 lg:row-start-1">
            {toClose.map((c) => (
              <div key={c.month} className="rounded-2xl bg-forest px-4 py-3.5 text-white">
                <p className="text-[0.68rem] uppercase tracking-[0.2em] text-[#C9C1B4]">Fechamento</p>
                <p className="mt-1 text-sm leading-snug">
                  <strong className="font-medium">{monthLabel(c.month)}</strong> tem {countLabel(c.rows)} sem nota
                  individual, somando <strong className="font-medium">{brl(c.rows.reduce((s, a) => s + a.amount, 0))}</strong>.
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
            <AccountantCard since={since} accountant={accountant} company={settings.month_invoice_name} onEdit={() => setSettingsOpen(true)} />
          </aside>

          <section className="min-w-0 space-y-4 lg:col-start-1 lg:row-start-1">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <Segmented
                  value={tab}
                  onChange={setTab}
                  options={[
                    { value: "pedir", label: `A pedir${toRequest.length ? ` · ${toRequest.length}` : ""}` },
                    { value: "pedidas", label: `Pedidas${requested.length + monthsRequested.length ? ` · ${requested.length + monthsRequested.length}` : ""}` },
                    { value: "emitidas", label: "Emitidas" },
                  ]}
                />
              </div>
              {showSend && <div className="hidden shrink-0 md:block">{sendButton}</div>}
            </div>
            {tab === "pedir" &&
              (toRequest.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma nota para pedir. Tudo em dia 🌿</p>
              ) : (
                <ul className="divide-y divide-border/70 rounded-2xl border border-border/80">
                  {toRequest.map((a) => {
                    const on = selected.has(a.key);
                    const noCpf = !a.clients?.cpf;
                    const noAddress = a.clients ? !hasFullAddress(a.clients) : true;
                    return (
                      <li key={a.key} className="px-3.5 py-3">
                        <div className="flex items-start gap-3">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={on}
                            aria-label={`Incluir ${a.clients?.name ?? "cliente"}`}
                            onClick={() => toggle(a.key)}
                            className={cx(
                              "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border-[1.5px]",
                              on ? "border-primary bg-primary text-primary-foreground" : "border-sand bg-card",
                            )}
                          >
                            {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                          </button>
                          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => toggle(a.key)}>
                            <span className="block truncate font-medium">
                              {a.clients?.name ?? "Cliente"}
                              {a.kind === "vale" && <ValeTag />}
                            </span>
                            <span className="block text-sm text-muted-foreground">
                              {a.title} · {fmt(a.date, "dd/MM")}
                              {a.method && ` · ${a.method}`}
                            </span>
                            {a.giftAmount > 0 && (
                              <span className="block text-xs text-muted-foreground">
                                {brl(a.price)} − {brl(a.giftAmount)} do vale{a.giftCode ? ` ${a.giftCode}` : ""}
                              </span>
                            )}
                          </button>
                          <span className="shrink-0 tabular-nums">{brl(a.amount)}</span>
                        </div>
                        {noAddress && (
                          <p className="ml-8 mt-1 text-xs text-muted-foreground">
                            {a.clients && formatAddress(a.clients) ? "Endereço incompleto" : "Sem endereço"} · complete na ficha da cliente
                          </p>
                        )}
                        {noCpf && (
                          <div className="ml-8 mt-2">
                            {typingCpf === a.key ? (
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
                                    setTypingCpf(a.key);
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
          </section>
        </div>
      )}

      {/* Celular: enviar ao contador fica fixo acima da barra de baixo */}
      {showSend && (
        <div className="fixed inset-x-0 bottom-[calc(4.6rem+env(safe-area-inset-bottom))] z-30 px-4 md:hidden">
          <div className="mx-auto max-w-lg rounded-full shadow-lg shadow-forest/25">{sendButton}</div>
        </div>
      )}

      <InvoiceSettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        since={since}
        accountant={accountant}
        company={settings.month_invoice_name}
        onSaved={refreshSettings}
      />

      <CloseMonthSheet
        month={closing}
        rows={closingRows}
        company={settings.month_invoice_name}
        accountant={accountant}
        onClose={() => setClosing(null)}
        onClosed={data.reload}
      />
      <MonthIssueSheet
        month={issuingMonth}
        onClose={() => setIssuingMonth(null)}
        onSaved={data.reload}
      />
      <InvoiceIssueSheet
        row={issuing}
        onClose={() => setIssuing(null)}
        onSaved={data.reload}
      />
    </div>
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
                {m.invoice_file && <Paperclip className="mr-1 inline h-3.5 w-3.5 align-[-2px]" aria-label="Com arquivo" />}
                {m.appointments} {m.appointments === 1 ? "item" : "itens"}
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
  rows: InvoiceItem[];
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
    setSelected(new Set(rows.map((a) => a.key)));
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  const chosen = rows.filter((a) => selected.has(a.key));
  const total = chosen.reduce((s, a) => s + a.amount, 0);
  const message = month ? monthInvoiceMessage(month, company, chosen.map((a) => ({ service: a.title, price: a.amount }))) : "";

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
      await run(
        supabase.rpc("close_invoice_month", {
          p_month: month,
          p_ids: chosen.filter((a) => a.kind === "atendimento").map((a) => a.id),
          p_gift_ids: chosen.filter((a) => a.kind === "vale").map((a) => a.id),
        }),
      );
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
              const on = selected.has(a.key);
              return (
                <li key={a.key}>
                  <button type="button" onClick={() => toggle(a.key)} role="checkbox" aria-checked={on} className="flex w-full items-start gap-3 px-3.5 py-3 text-left">
                    <span
                      className={cx(
                        "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border-[1.5px]",
                        on ? "border-primary bg-primary text-primary-foreground" : "border-sand bg-card",
                      )}
                    >
                      {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {a.clients?.name ?? "Cliente"}
                        {a.kind === "vale" && <ValeTag />}
                      </span>
                      <span className="block text-sm text-muted-foreground">
                        {a.title} · {fmt(a.date, "dd/MM")}
                      </span>
                      {a.giftAmount > 0 && (
                        <span className="block text-xs text-muted-foreground">
                          {brl(a.price)} − {brl(a.giftAmount)} do vale
                        </span>
                      )}
                      {!on && <span className="block text-xs text-ochre">Fica de fora: espera a nota individual</span>}
                    </span>
                    <span className="shrink-0 tabular-nums">{brl(a.amount)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex items-baseline justify-between border-t border-dashed border-border pt-3 text-sm">
            <span>{countLabel(chosen)}</span>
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
  const [file, setFile] = useState<InvoiceFile | null>(null);
  // O que foi lido do PDF anexado agora (null: não deu para ler)
  const [read, setRead] = useState<{ info: NfseInfo | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!month) return;
    setNumber(month.invoice_number ?? "");
    setUrl(month.invoice_url ?? "");
    setFile(month.invoice_file ?? null);
    setRead(null);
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
          .update({ status: "emitida", invoice_number: number.trim(), invoice_url: cleanUrl || null, issued_at: read?.info?.issuedAt ?? month.issued_at ?? toDateInput(new Date()) })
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
      message: `Os ${month.appointments} itens de ${monthName(month.month)} voltam a ficar sem nota e o mês aparece de novo para fechar.`,
      confirmLabel: "Desfazer",
      tone: "default",
    });
    if (!ok) return;
    setSaving(true);
    try {
      await run(supabase.rpc("reopen_invoice_month", { p_month: month.month }));
      if (file) await deleteInvoiceFile(file).catch(() => undefined);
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
            {month.appointments} {month.appointments === 1 ? "item" : "itens"} · {brl(month.total)} · no nome de {settings.month_invoice_name}
          </p>
          <Field label="Número da nota">
            <Input value={number} onChange={(e) => setNumber(e.target.value)} inputMode="numeric" maxLength={40} placeholder="Ex.: 1302" />
          </Field>
          <InvoiceFileField
            owner={{ table: "invoice_months", month: month.month }}
            file={file}
            onChange={(f, info) => {
              setFile(f);
              setRead(f && info !== undefined ? { info } : null);
              if (info?.number && !number.trim()) setNumber(info.number);
              void onSaved();
            }}
          />
          {read && <NfseCheck info={read.info} number={number} onUseNumber={setNumber} expectedAmount={Number(month.total)} itemLabel="desta nota do mês" />}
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

function InvoiceList({ rows, onOpen }: { rows: InvoiceItem[]; onOpen: (a: InvoiceItem) => void }) {
  return (
    <ul className="divide-y divide-border/70 rounded-2xl border border-border/80">
      {rows.map((a) => (
        <li key={a.key}>
          <button type="button" onClick={() => onOpen(a)} className="flex w-full items-center gap-3 px-3.5 py-3 text-left hover:bg-muted/50">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">
                {a.clients?.name ?? "Cliente"}
                {a.kind === "vale" && <ValeTag />}
              </span>
              <span className="block truncate text-sm text-muted-foreground">
                {a.title} · {fmt(a.date, "dd/MM")}
              </span>
              <span className={cx("block text-xs", a.invoice_file ? "text-primary" : "text-muted-foreground")}>
                {a.invoice_file && <Paperclip className="mr-1 inline h-3 w-3 align-[-1px]" aria-label="Com arquivo" />}
                {a.invoice_status === "emitida"
                  ? `Nota${a.invoice_number ? ` nº ${a.invoice_number}` : ""}${a.invoice_issued_at ? ` · ${fmt(`${a.invoice_issued_at}T00:00:00`, "dd/MM")}` : ""}`
                  : a.invoice_requested_at
                    ? `Pedida em ${fmt(`${a.invoice_requested_at}T00:00:00`, "dd/MM")}`
                    : "Pedida"}
              </span>
            </span>
            <span className="shrink-0 tabular-nums">{brl(a.amount)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Registrar a nota que o contador mandou (ou corrigir uma emitida) */
function InvoiceIssueSheet({ row, onClose, onSaved }: { row: InvoiceItem | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [number, setNumber] = useState("");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<InvoiceFile | null>(null);
  // Link curto para a cliente: preparado antes do toque (o iPhone bloqueia abrir o WhatsApp depois de esperar)
  const [shareLink, setShareLink] = useState<string | null>(null);
  // O que foi lido do PDF anexado agora (null: não deu para ler)
  const [read, setRead] = useState<{ info: NfseInfo | null } | null>(null);
  const [linkError, setLinkError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!row) return;
    setNumber(row.invoice_number ?? "");
    setUrl(row.invoice_url ?? "");
    setFile(row.invoice_file);
    setRead(null);
    setError(null);
  }, [row]);

  const whatsapp = row?.clients?.whatsapp;
  useEffect(() => {
    setShareLink(null);
    setLinkError(false);
    if (!file || !whatsapp) return;
    let alive = true;
    invoiceShareLink(file)
      .then((link) => alive && setShareLink(link))
      .catch(() => alive && setLinkError(true));
    return () => {
      alive = false;
    };
  }, [file, whatsapp]);

  const owner: InvoiceFileOwner | null = row ? (row.kind === "vale" ? { table: "gift_cards", id: row.id } : { table: "appointments", id: row.id }) : null;
  const cleanUrl = url.trim();
  const validUrl = !cleanUrl || /^https?:\/\/\S+$/i.test(cleanUrl);
  // Com arquivo, a cliente recebe o link curto; sem arquivo, o link colado (se houver)
  const clientLink = file ? shareLink : cleanUrl || null;
  const linkPending = Boolean(file) && !shareLink && !linkError;
  const ready = number.trim().length > 0 && validUrl && !linkPending;

  async function save(patch: Record<string, string | null>, message: string) {
    if (!row) return;
    setSaving(true);
    setError(null);
    try {
      await updateItems([row], patch);
      toast(message);
      await onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  const issuePatch = (): Record<string, string | null> => ({
    invoice_status: "emitida",
    invoice_number: number.trim(),
    invoice_url: cleanUrl || null,
    invoice_issued_at: read?.info?.issuedAt ?? row?.invoice_issued_at ?? toDateInput(new Date()),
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
                href={waLink(
                  whatsapp,
                  row!.kind === "vale"
                    ? invoiceGiftToClientMessage(row!.clients!.name, row!.date, clientLink)
                    : invoiceToClientMessage(row!.clients!.name, row!.date, clientLink),
                )}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => save(issuePatch(), `Nota registrada e enviada para ${firstName}.`)}
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                <MessageCircle className="h-4 w-4" /> Salvar e enviar
              </a>
            ) : (
              <Button className="flex-1" onClick={check} loading={linkPending && number.trim().length > 0}>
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
              {row.title} · {fmt(row.date, "dd/MM/yyyy")} · {brl(row.amount)}
              {row.giftAmount > 0 && ` (${brl(row.price)} − ${brl(row.giftAmount)} do vale)`}
            </p>
            <p className="text-muted-foreground">{row.clients?.cpf ? `CPF ${formatCpf(row.clients.cpf)}` : "Sem CPF no cadastro"}</p>
            {row.clients && formatAddress(row.clients) && <p className="text-muted-foreground">{formatAddress(row.clients)}</p>}
          </div>
          <Field label="Número da nota">
            <Input value={number} onChange={(e) => setNumber(e.target.value)} inputMode="numeric" maxLength={40} placeholder="Ex.: 1291" />
          </Field>
          {owner && (
            <InvoiceFileField
              owner={owner}
              file={file}
              onChange={(f, info) => {
                setFile(f);
                setRead(f && info !== undefined ? { info } : null);
                if (info?.number && !number.trim()) setNumber(info.number);
                void onSaved();
              }}
            />
          )}
          {read && (
            <NfseCheck
              info={read.info}
              number={number}
              onUseNumber={setNumber}
              expectedDoc={row.clients?.cpf ?? null}
              expectedName={row.clients?.name ?? null}
              expectedAmount={row.amount}
              itemLabel={row.kind === "vale" ? "desta venda de vale" : "deste atendimento"}
            />
          )}
          {file && whatsapp && (
            <p className="-mt-2 text-xs text-muted-foreground">
              {linkError
                ? "Não consegui preparar o link para a cliente. Feche e abra de novo, ou mande o arquivo pelo WhatsApp (Baixar)."
                : "“Salvar e enviar” manda um link que abre só esta nota e vale 30 dias. Para mandar o próprio arquivo, use “Baixar” e anexe no WhatsApp."}
            </p>
          )}
          <Field
            label="Link do PDF (opcional)"
            hint={
              !validUrl ? (
                <span className="text-ochre">O link precisa começar com https://</span>
              ) : file ? (
                "Com o arquivo anexado, a cliente recebe o link do arquivo."
              ) : (
                "Cole o link que o contador mandou. Ele vai junto na mensagem para a cliente."
              )
            }
          >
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
            onClick={async () => {
              // O arquivo era desta nota: sai junto
              if (file) {
                const ok = await confirm({
                  title: "Voltar para “A pedir”?",
                  message: "O número da nota e o arquivo anexado são apagados. Os links enviados para a cliente param de abrir.",
                  confirmLabel: "Voltar",
                });
                if (!ok) return;
                await deleteInvoiceFile(file).catch(() => undefined);
              }
              await save(
                { invoice_status: null, invoice_requested_at: null, invoice_number: null, invoice_url: null, invoice_issued_at: null, invoice_file_id: null },
                "Voltou para “A pedir”.",
              );
            }}
          >
            Voltar para “A pedir”
          </button>
        </div>
      )}
    </Sheet>
  );
}

/** "102.487.754-05" ou "68.725.471/0001-09" */
function formatDoc(digits: string) {
  if (digits.length === 14) return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
  return formatCpf(digits);
}

/** Resultado da leitura do PDF: o que foi lido e o que não bate com o item */
function NfseCheck({
  info,
  number,
  onUseNumber,
  expectedDoc = null,
  expectedName = null,
  expectedAmount,
  itemLabel,
}: {
  info: NfseInfo | null;
  number: string;
  onUseNumber: (n: string) => void;
  expectedDoc?: string | null;
  expectedName?: string | null;
  expectedAmount: number;
  itemLabel: string;
}) {
  if (!info) {
    return <p className="-mt-2 rounded-xl bg-muted/70 px-3.5 py-2.5 text-sm text-muted-foreground">Não consegui ler este PDF. Digite o número da nota.</p>;
  }
  const typed = number.trim().replace(/^0+/, "");
  const otherNumber = info.number && typed && typed !== info.number;
  const docDigits = expectedDoc ? cpfDigits(expectedDoc) : null;
  const otherPerson = info.takerDoc && docDigits && info.takerDoc !== docDigits;
  const otherAmount = info.amount !== null && Math.abs(info.amount - expectedAmount) > 0.009;
  const read = [
    info.number && `nº ${info.number}`,
    info.issuedAt && `emitida em ${fmt(`${info.issuedAt}T00:00:00`, "dd/MM/yyyy")}`,
    info.amount !== null && brl(info.amount),
  ].filter(Boolean);
  const warn = "rounded-xl border border-ochre/30 bg-ochre/15 px-3.5 py-2.5 text-sm text-foreground";

  return (
    <div className="-mt-2 space-y-2" aria-live="polite">
      {read.length > 0 && (
        <p className="flex items-start gap-1.5 text-sm text-primary">
          <Check className="mt-0.5 h-4 w-4 shrink-0" /> Lido do PDF: {read.join(" · ")}
        </p>
      )}
      {otherNumber && (
        <div className={warn}>
          O PDF é da nota nº {info.number}, mas o número digitado é {number.trim()}.{" "}
          <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => onUseNumber(info.number!)}>
            Usar {info.number}
          </button>
        </div>
      )}
      {otherPerson && (
        <p className={warn}>
          A nota está no nome de {info.takerName ?? "outra pessoa"} ({formatDoc(info.takerDoc!)}), não de {expectedName ?? "quem está aqui"}. Confira se é o PDF certo.
        </p>
      )}
      {otherAmount && (
        <p className={warn}>
          O valor da nota é {brl(info.amount!)} e o {itemLabel} é {brl(expectedAmount)}. Confira se é o PDF certo.
        </p>
      )}
    </div>
  );
}

/** Contador, data de início e nome da nota do mês (no computador fica ao lado; sem contador, aparece também no celular) */
function AccountantCard({ since, accountant, company, onEdit }: { since: string; accountant: string | null; company: string; onEdit: () => void }) {
  if (!accountant) {
    return (
      <div className="rounded-2xl border border-ochre/40 bg-ochre/10 px-4 py-3.5 text-sm">
        <p className="font-medium">Falta o WhatsApp do contador</p>
        <p className="mt-0.5 text-muted-foreground">Sem ele não dá para enviar o pedido das notas.</p>
        <button type="button" onClick={onEdit} className="mt-2 font-medium text-primary underline-offset-2 hover:underline">
          Colocar agora
        </button>
      </div>
    );
  }
  return (
    <div className="hidden rounded-2xl border border-border/80 bg-card px-4 py-3.5 text-sm lg:block">
      <p className="font-medium">Contador</p>
      <p className="mt-0.5 text-muted-foreground">
        {phone(accountant)} · desde {fmt(`${since}T00:00:00`, "dd/MM/yyyy")}
      </p>
      <p className="text-muted-foreground">Nota do mês em nome de {company}</p>
      <button type="button" onClick={onEdit} className="mt-2 font-medium text-primary underline-offset-2 hover:underline">
        Alterar ajustes
      </button>
    </div>
  );
}

/** Ajustes das notas: WhatsApp do contador, a partir de quando acompanhar e o nome da nota do mês */
function InvoiceSettingsSheet({
  open,
  onClose,
  since,
  accountant,
  company,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  since: string;
  accountant: string | null;
  company: string;
  onSaved: () => Promise<void>;
}) {
  const toast = useToast();
  const [whats, setWhats] = useState("");
  const [from, setFrom] = useState(since);
  const [name, setName] = useState(company);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setWhats(formatBrPhone(accountant ?? ""));
    setFrom(since);
    setName(company);
    setError(null);
  }, [open, accountant, since, company]);

  async function save() {
    if (whats && !isValidBrPhone(whats)) return setError("Confira o WhatsApp: DDD + celular, como (83) 99999-0000.");
    if (!from) return setError("Escolha a data.");
    if (name.trim().length < 2) return setError("Digite o nome que vai na nota do mês.");
    setSaving(true);
    setError(null);
    try {
      await run(
        supabase
          .from("settings")
          .update({ accountant_whatsapp: whats ? brPhoneDigits(whats) : null, invoices_since: from, month_invoice_name: name.trim() })
          .eq("id", 1),
      );
      await onSaved();
      toast("Ajustes das notas salvos.");
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Ajustes das notas"
      footer={
        <Button className="w-full" onClick={save} loading={saving}>
          Salvar ajustes
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label="WhatsApp do contador" hint="O pedido das notas vai para este número.">
          <Input
            type="tel"
            inputMode="tel"
            autoComplete="off"
            value={whats}
            onChange={(e) => setWhats(maskBrPhoneInput(e.target.value, whats))}
            placeholder="(83) 99999-0000"
            maxLength={20}
          />
        </Field>
        <Field label="Acompanhar desde" hint="Atendimentos antes dessa data não entram em “A pedir” (as notas antigas já foram pedidas do jeito de antes).">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Nome na nota do mês" hint="Em nome de quem sai a nota com os atendimentos sem nota individual.">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </Field>
        {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
      </div>
    </Sheet>
  );
}

function ValeTag() {
  return <span className="ml-1.5 inline-block rounded-full bg-ochre/15 px-1.5 py-px align-[1px] text-[0.68rem] font-medium text-ochre">vale</span>;
}
