import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { addMonths, addYears, differenceInCalendarDays, endOfMonth, endOfYear, getYear, setMonth as withMonth, startOfMonth, startOfYear } from "date-fns";
import { ArrowDownLeft, ArrowUpRight, ChevronLeft, ChevronRight, CreditCard, FileDown, FileText, Gift, Plus, Receipt, Repeat } from "lucide-react";
import { FeesSheet } from "../components/FeesSheet";
import { PaymentDetails } from "../components/PaymentDetails";
import { Popover } from "../components/Popover";
import { toNumber } from "../components/SaleForm";
import { GiftCardSheet } from "./GiftCardSheet";
import { GiftCardsSheet, loadGiftSummary } from "./GiftCardsSheet";
import { Sheet } from "../components/Sheet";
import { useConfirm } from "../components/Confirm";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, PageHeader, SectionTitle, Segmented, Select, Spinner, Switch, cx } from "../components/ui";
import { friendlyError } from "../lib/errors";
import { PAY_KINDS, bankAmount, feeAmount, fromKind, kindOf, missingFee, netAmount, paymentLabel, type PayKind, type PaymentDetail } from "../lib/fees";
import { brl, cap, fmt, toDateInput } from "../lib/format";
import { useAppData } from "../lib/appData";
import { useLoad } from "../lib/hooks";
import { countInvoicesToRequest } from "./Notas";
import { PrepaySheet } from "./PrepaySheet";
import { isPending } from "../lib/pending";
import { fetchAll, run, supabase } from "../lib/supabase";
import {
  ACTIVE_STATUSES,
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  amountDue,
  depositOf,
  stillToReceive,
  APPOINTMENT_PAYMENT_LABEL,
  PAYMENT_LABEL,
  type Appointment,
  type PaymentMethod,
  type RecurringExpense,
  type Transaction,
} from "../lib/types";

type View = "mes" | "ano";

const TODO_LIMIT = 5;
const TX_LIMIT = 8;

/** "Aluguel da sala" vira "aluguel da sala" (siglas como "DAS" ficam iguais) */
const lowerFirst = (text: string) => (/^[A-ZÀ-Ý][a-zà-ÿ]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text);

export default function Financeiro() {
  const [view, setView] = useState<View>("mes");
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [editing, setEditing] = useState<Transaction | "new" | "new-recurring" | null>(null);
  const [editingRecurring, setEditingRecurring] = useState<RecurringExpense | null>(null);
  const [receiving, setReceiving] = useState<Appointment | null>(null);
  const [sellingGift, setSellingGift] = useState(false);
  const [giftsOpen, setGiftsOpen] = useState(false);
  const [paying, setPaying] = useState<Transaction | null>(null);
  const [feesOpen, setFeesOpen] = useState(false);
  const [missingOpen, setMissingOpen] = useState(false);
  const [reporting, setReporting] = useState(false);
  const toast = useToast();
  const { settings } = useAppData();
  const [, navigate] = useLocation();

  // Período na tela: o mês escolhido ou o ano inteiro dele
  const from = toDateInput(view === "mes" ? month : startOfYear(month));
  const to = toDateInput(view === "mes" ? endOfMonth(month) : endOfYear(month));
  const monthFrom = toDateInput(month);
  const monthTo = toDateInput(endOfMonth(month));

  const tx = useLoad(
    // Antes de carregar, lança as despesas fixas que faltam até o mês atual
    async () => (await supabase.rpc("generate_recurring_expenses"), fetchAll<Transaction>(() => supabase.from("transactions").select("*, appointments(starts_at, price)").gte("date", from).lte("date", to).order("date", { ascending: false }).order("created_at", { ascending: false }).order("id"))),
    [from, to],
  );
  const recurring = useLoad(
    () => run(supabase.from("recurring_expenses").select("*").order("day_of_month").order("description")) as Promise<RecurringExpense[]>,
    [],
  );
  const pending = useLoad(
    async () =>
      ((await run(
        supabase.from("appointments").select("*, clients(name, whatsapp), appointment_deposits(amount)").eq("status", "concluido").eq("paid", false).order("starts_at"),
      )) as Appointment[]).map((a) => ({ ...a, deposit: depositOf(a) })),
    [],
  );

  // O que falta receber dos atendimentos do período (pelo dia do atendimento, igual à Agenda)
  const toReceive = useLoad(
    async () => ({
      from,
      to,
      items: (await run(
        supabase
          .from("appointments")
          .select("*, appointment_deposits(amount)")
          .eq("paid", false)
          .in("status", ACTIVE_STATUSES)
          .gte("starts_at", `${from}T00:00:00`)
          .lte("starts_at", `${to}T23:59:59`),
      )) as Appointment[],
    }),
    [from, to],
  );

  // Todas as despesas a pagar, de qualquer mês (depois do tx, que lança as fixas do mês)
  const unpaid = useLoad(
    async () => (tx.data ? ((await run(supabase.from("transactions").select("*").eq("kind", "despesa").eq("paid", false).order("date").order("created_at"))) as Transaction[]) : null),
    [tx.data],
  );
  const gifts = useLoad(loadGiftSummary, []);
  const [prepaying, setPrepaying] = useState(false);
  const invoices = useLoad(() => countInvoicesToRequest(settings.invoices_since, settings.deposit_invoice), [settings.invoices_since, settings.deposit_invoice]);

  const list = tx.data ?? [];
  const income = list.filter((t) => t.kind === "entrada");
  const expenses = list.filter((t) => t.kind === "despesa");
  // O que entra é o que sobra depois da taxa da maquininha ou do link
  const grossIn = income.reduce((s, t) => s + Number(t.amount), 0);
  const fees = income.reduce((s, t) => s + feeAmount(t), 0);
  const totalIn = grossIn - fees;
  const missingFees = income.filter(missingFee);
  const totalOut = expenses.reduce((s, t) => s + Number(t.amount), 0);
  const fromAppointments = income.filter((t) => t.appointment_id);
  // Pelo preço do atendimento: com sinal ou vale, a entrada é só uma parte dele
  const ticket = fromAppointments.length ? fromAppointments.reduce((s, t) => s + Number(t.appointments?.price ?? t.amount), 0) / fromAppointments.length : 0;
  const paidOut = expenses.filter((t) => t.paid).reduce((s, t) => s + Number(t.amount), 0);
  const pendingList = pending.data ?? [];
  // Só vale para o período na tela (ao trocar de mês, não mostra o valor do anterior)
  const due = useMemo(() => {
    const d = toReceive.data;
    if (!d || d.from !== from || d.to !== to) return null;
    const sum = (rows: Appointment[]) => rows.reduce((s, a) => s + stillToReceive(a), 0);
    const done = sum(d.items.filter((a) => a.status === "concluido"));
    const noStatus = sum(d.items.filter((a) => isPending(a)));
    const total = sum(d.items);
    return { total, done, noStatus, scheduled: total - done - noStatus };
  }, [toReceive.data, from, to]);
  const periodOver = to < toDateInput(new Date());

  const byCategory = useMemo(() => {
    const map = new Map<string, { kind: Transaction["kind"]; total: number }>();
    for (const t of list) {
      const key = `${t.kind}:${t.category}`;
      const cur = map.get(key) ?? { kind: t.kind, total: 0 };
      cur.total += netAmount(t);
      map.set(key, cur);
    }
    return [...map.entries()]
      .map(([key, v]) => ({ category: key.split(":")[1], ...v }))
      .sort((a, b) => (a.kind === b.kind ? b.total - a.total : a.kind === "entrada" ? -1 : 1));
  }, [list]);
  const maxCategory = Math.max(1, ...byCategory.map((c) => c.total));

  const reloadAll = async () => {
    await tx.reload();
    unpaid.reload();
    pending.reload();
    toReceive.reload();
    recurring.reload();
    invoices.reload();
    gifts.reload();
  };

  // Meses futuros: despesas fixas que ainda vão ser lançadas (só aviso, não entram nos totais)
  const recurringList = recurring.data ?? [];
  const projected =
    view === "mes"
      ? recurringList.filter((r) => r.active && r.start_month <= monthFrom && (!r.generated_until || r.generated_until < monthFrom))
      : [];
  const projectedTotal = projected.reduce((s, r) => s + Number(r.amount), 0);

  const activeRecurring = recurringList.filter((r) => r.active);
  const result = totalIn - totalOut;

  // Lançamentos com filtro; as previstas são despesas
  const [txFilter, setTxFilter] = useState<"todos" | Transaction["kind"]>("todos");
  const [showAllTx, setShowAllTx] = useState(false);
  const [showAllTodos, setShowAllTodos] = useState(false);
  const [fixasOpen, setFixasOpen] = useState(false);
  useEffect(() => setShowAllTx(false), [from, txFilter]);
  const shownTx = txFilter === "todos" ? list : list.filter((t) => t.kind === txFilter);
  const shownProjected = txFilter === "entrada" ? [] : projected;

  function openMonth(index: number) {
    setMonth(startOfMonth(withMonth(month, index)));
    setView("mes");
  }

  async function downloadReport() {
    if (!due) return;
    setReporting(true);
    try {
      // Só carrega o gerador de PDF quando precisa
      const { shareReport } = await import("../lib/report");
      await shareReport({ view, period: month, transactions: list, due: due.total, projected: projectedTotal });
    } catch (err) {
      toast(friendlyError(err), "error");
    } finally {
      setReporting(false);
    }
  }

  const shift = (direction: 1 | -1) => setMonth(view === "mes" ? addMonths(month, direction) : startOfMonth(addYears(month, direction)));
  const today = toDateInput(new Date());

  const unpaidList = unpaid.data ?? [];

  // Para fazer: contas (a mais atrasada primeiro), clientes que não pagaram e notas a pedir
  type Todo = { key: string; tone: "pagar" | "receber" | "nota"; title: string; sub: ReactNode; open: () => void; act: () => void; actLabel: string };
  const todos: Todo[] = [
    ...unpaidList.map((t): Todo => ({
      key: `pagar-${t.id}`,
      tone: "pagar",
      title: `Pagar ${lowerFirst(t.description || t.category)}`,
      sub: (
        <>
          <span className="tabular-nums">{brl(t.amount)}</span>
          <DueBadge date={t.date} today={today} />
        </>
      ),
      open: () => setEditing(t),
      act: () => setPaying(t),
      actLabel: "Paguei",
    })),
    ...pendingList.map((a): Todo => ({
      key: `receber-${a.id}`,
      tone: "receber",
      title: `Receber de ${a.clients?.name ?? "cliente"}`,
      sub: (
        <span className="truncate">
          <span className="tabular-nums">{brl(amountDue(a))}</span> · {a.service_name} em {fmt(a.starts_at, "dd/MM")}
        </span>
      ),
      open: () => setReceiving(a),
      act: () => setReceiving(a),
      actLabel: "Recebi",
    })),
    ...(invoices.data && invoices.data.count > 0
      ? [
          {
            key: "notas",
            tone: "nota" as const,
            title: `Pedir ${invoices.data.count} nota${invoices.data.count > 1 ? "s" : ""} fiscal${invoices.data.count > 1 ? "s" : ""}`.replace("fiscals", "fiscais"),
            sub: <span className="tabular-nums">{brl(invoices.data.total)} ao contador</span>,
            open: () => navigate("/financeiro/notas"),
            act: () => navigate("/financeiro/notas"),
            actLabel: "Abrir",
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="Financeiro"
        subtitle="Entradas, despesas e o que falta receber"
        action={
          <div className="flex gap-2">
            <Button variant="outline" onClick={downloadReport} loading={reporting} disabled={!tx.data || !due} aria-label="Gerar relatório em PDF">
              {!reporting && <FileDown className="h-4 w-4" />} <span className="hidden sm:inline">Relatório</span>
            </Button>
            <Popover
              className="w-64"
              trigger={({ open, toggle }) => (
                <Button onClick={toggle} aria-label="Novo lançamento" aria-haspopup="menu" aria-expanded={open}>
                  <Plus className="h-4 w-4" /> <span className="hidden sm:inline">Lançamento</span>
                </Button>
              )}
            >
              {(close) => (
                <div role="menu" className="p-1">
                  {[
                    { label: "Entrada ou despesa", hint: "Lançamento avulso", run: () => setEditing("new") },
                    { label: "Despesa fixa", hint: "Lançada sozinha todo mês", run: () => setEditing("new-recurring") },
                    { label: "Receber sem agendar", hint: "A cliente pagou e marca depois", run: () => setPrepaying(true) },
                    { label: "Vale-presente", hint: "Vender e ligar a quem comprou", run: () => setSellingGift(true) },
                  ].map((o) => (
                    <button
                      key={o.label}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        close();
                        o.run();
                      }}
                      className="block w-full rounded-lg px-3 py-2.5 text-left hover:bg-muted"
                    >
                      <span className="block text-sm font-medium">{o.label}</span>
                      <span className="block text-xs text-muted-foreground">{o.hint}</span>
                    </button>
                  ))}
                </div>
              )}
            </Popover>
          </div>
        }
      />

      <Segmented
        value={view}
        onChange={setView}
        className="mb-4 md:max-w-[14rem]"
        options={[
          { value: "mes", label: "Mês" },
          { value: "ano", label: "Ano" },
        ]}
      />

      <div className="flex items-center justify-between rounded-full bg-muted p-1">
        <button type="button" onClick={() => shift(-1)} aria-label={view === "mes" ? "Mês anterior" : "Ano anterior"} className="grid h-9 w-9 place-items-center rounded-full hover:bg-card">
          <ChevronLeft className="h-5 w-5" />
        </button>
        <span className="font-medium">{view === "mes" ? cap(fmt(month, "MMMM 'de' yyyy")) : getYear(month)}</span>
        <button type="button" onClick={() => shift(1)} aria-label={view === "mes" ? "Próximo mês" : "Próximo ano"} className="grid h-9 w-9 place-items-center rounded-full hover:bg-card">
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      {tx.error ? (
        <div className="mt-4"><ErrorBox message={tx.error} onRetry={tx.reload} /></div>
      ) : tx.loading && !tx.data ? (
        <Spinner />
      ) : (
        <>
          {/* Recebido, taxas e a receber × despesas */}
          <div className="mt-4 grid gap-3 md:grid-cols-2 md:items-start">
            <Card className="p-4 sm:p-5">
              <p className="text-sm text-muted-foreground">Recebido {view === "mes" ? "no mês" : "no ano"}{fees > 0 && ", sem as taxas"}</p>
              <p className="mt-0.5 text-[2rem] font-semibold leading-tight tabular-nums sm:text-4xl">{brl(totalIn)}</p>
              {!!due && due.total > 0 && (
                <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  <div className="bg-chart-in" style={{ width: `${(totalIn / (totalIn + due.total)) * 100}%` }} />
                  <div className="flex-1 bg-ochre" />
                </div>
              )}
              {/* Demonstrativo: pagamentos − taxas + a receber = total previsto */}
              {(fees > 0 || (!!due && due.total > 0)) && (
                <dl className="mt-3 space-y-2 text-sm">
                  {fees > 0 && (
                    <>
                      <div className="flex items-baseline justify-between gap-3">
                        <dt className="flex items-center gap-1.5"><span className="h-2 w-2 shrink-0 rounded-full bg-chart-in" aria-hidden="true" /> Pagamentos recebidos</dt>
                        <dd className="font-medium tabular-nums">{brl(grossIn)}</dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3">
                        <dt className="pl-3.5">Taxas do cartão</dt>
                        <dd className="font-medium tabular-nums text-danger">{brl(-fees)}</dd>
                      </div>
                    </>
                  )}
                  {!!due && due.total > 0 && (
                    <>
                      <div className="flex items-baseline justify-between gap-3">
                        <dt className="flex items-center gap-1.5"><span className="h-2 w-2 shrink-0 rounded-full bg-ochre" aria-hidden="true" /> A receber</dt>
                        <dd className="font-medium tabular-nums">{brl(due.total)}</dd>
                      </div>
                      {[
                        { label: "Atendimentos concluídos, sem pagamento", value: due.done },
                        { label: "Atendimentos passados, sem status", value: due.noStatus },
                        { label: view === "mes" ? "Agendados até o fim do mês" : "Agendados até o fim do ano", value: due.scheduled },
                      ]
                        .filter((r) => r.value > 0)
                        .map((r) => (
                          <div key={r.label} className="!mt-1 flex items-baseline justify-between gap-3 pl-3.5 text-xs text-muted-foreground">
                            <dt>{r.label}</dt>
                            <dd className="tabular-nums">{brl(r.value)}</dd>
                          </div>
                        ))}
                      <div className="!mt-3 border-t border-border/70 pt-3">
                        <div className="flex items-baseline justify-between gap-3">
                          <dt className="font-medium">Total previsto</dt>
                          <dd className="font-semibold tabular-nums">{brl(totalIn + due.total)}</dd>
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">Os valores a receber ainda podem ter taxas.</p>
                      </div>
                    </>
                  )}
                </dl>
              )}
              {toReceive.error ? (
                <p className="mt-3 text-sm text-danger">
                  Não foi possível calcular os valores a receber.{" "}
                  <button type="button" onClick={toReceive.reload} className="font-medium underline">Tentar de novo</button>
                </p>
              ) : !due ? (
                <p className="mt-3 text-sm text-muted-foreground">Calculando os valores a receber…</p>
              ) : due.total <= 0 && (
                <p className="mt-3 text-sm text-muted-foreground">Nenhum valor a receber dos atendimentos {view === "mes" ? "deste mês" : "deste ano"}.</p>
              )}
              {missingFees.length > 0 && (
                <p className="mt-3 rounded-xl bg-ochre/10 px-3 py-2 text-sm">
                  {missingFees.length === 1 ? "1 pagamento no cartão ainda está sem a taxa descontada." : `${missingFees.length} pagamentos no cartão ainda estão sem a taxa descontada.`}{" "}
                  <button type="button" onClick={() => setMissingOpen(true)} className="font-medium text-primary underline-offset-2 hover:underline">Completar</button>
                </p>
              )}
              {view === "ano" && fromAppointments.length > 0 && (
                <p className="mt-3 border-t border-border/70 pt-3 text-xs text-muted-foreground">
                  Ticket médio {brl(ticket)} em {fromAppointments.length} atendimento{fromAppointments.length > 1 ? "s" : ""} pagos.
                </p>
              )}
            </Card>

            <Card className="p-4 text-sm sm:p-5">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-muted-foreground">Despesas {view === "mes" ? "do mês" : "do ano"}</p>
                <p className="text-base font-medium tabular-nums">{brl(totalOut)}</p>
              </div>
              {paidOut < totalOut && <p className="mt-0.5 text-xs text-muted-foreground">{paidOut > 0 ? `${brl(totalOut - paidOut)} ainda a pagar` : "Nenhuma paga até agora"}</p>}
              <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-border/70 pt-3">
                <p className="text-muted-foreground">{!periodOver ? "Resultado parcial" : view === "mes" ? "Resultado do mês" : "Resultado do ano"}</p>
                <p className={cx("text-base font-medium tabular-nums", result >= 0 ? "text-primary" : "text-danger")}>{brl(result)}</p>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Recebido{fees > 0 && ", sem as taxas,"} menos todas as despesas {view === "mes" ? "do mês" : "do ano"}{paidOut < totalOut ? ", pagas ou não" : ""}
              </p>
              {projected.length > 0 && (
                <p className="mt-3 flex items-center gap-1.5 border-t border-border/70 pt-3 text-xs text-muted-foreground">
                  <Repeat className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  Ainda entram {brl(projectedTotal)} em despesas fixas quando o mês chegar.
                </p>
              )}
            </Card>
          </div>

          {view === "ano" && <YearOverview year={getYear(month)} transactions={list} onMonth={openMonth} />}

          {/* Para fazer: contas, clientes que não pagaram e notas a pedir, numa lista só */}
          {view === "mes" && todos.length > 0 && (
            <>
              <SectionTitle action={<span className="text-sm text-muted-foreground">{todos.length}</span>}>Para fazer</SectionTitle>
              <Card className="divide-y divide-border/70">
                {(showAllTodos ? todos : todos.slice(0, TODO_LIMIT)).map((t) => (
                  <div key={t.key} className="flex items-center gap-3 px-4 py-3">
                    <button type="button" onClick={t.open} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                      <span
                        className={cx(
                          "grid h-8 w-8 shrink-0 place-items-center rounded-xl",
                          t.tone === "pagar" && "bg-danger/10 text-danger",
                          t.tone === "receber" && "bg-primary/10 text-primary",
                          t.tone === "nota" && "bg-ochre/15 text-ochre",
                        )}
                        aria-hidden="true"
                      >
                        {t.tone === "pagar" ? <ArrowUpRight className="h-4 w-4" /> : t.tone === "receber" ? <ArrowDownLeft className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{t.title}</span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">{t.sub}</span>
                      </span>
                    </button>
                    <Button size="sm" variant="secondary" onClick={t.act}>
                      {t.actLabel}
                    </Button>
                  </div>
                ))}
                {todos.length > TODO_LIMIT && (
                  <button type="button" onClick={() => setShowAllTodos((v) => !v)} className="block w-full px-4 py-3 text-center text-sm font-medium text-primary hover:bg-muted/50">
                    {showAllTodos ? "Mostrar menos" : `Ver mais ${todos.length - TODO_LIMIT}`}
                  </button>
                )}
              </Card>
            </>
          )}

          {/* Por categoria: fica na visão do ano, junto do mês a mês */}
          {view === "ano" && (
            <>
              <SectionTitle>Por categoria no ano</SectionTitle>
              {byCategory.length === 0 ? (
                <Card className="px-4 py-4 text-sm text-muted-foreground">Sem lançamentos neste ano.</Card>
              ) : (
                <Card className="space-y-3 p-4">
                  {byCategory.map((c) => (
                    <div key={`${c.kind}-${c.category}`}>
                      <div className="mb-1 flex justify-between text-sm">
                        <span>
                          {c.category} <span className="text-xs text-muted-foreground">· {c.kind === "entrada" ? "entrada" : "despesa"}</span>
                        </span>
                        <span className="tabular-nums">{brl(c.total)}</span>
                      </div>
                      <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                        <div
                          className={cx("h-full rounded-full", c.kind === "entrada" ? "bg-chart-in" : "bg-chart-out")}
                          style={{ width: `${(c.total / maxCategory) * 100}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </Card>
              )}
            </>
          )}

          {/* Lançamentos do mês: os mais recentes, com filtro */}
          {view === "mes" && (
            <>
              <SectionTitle>Lançamentos</SectionTitle>
              {list.length === 0 && projected.length === 0 ? (
                <Empty title="Nada por aqui ainda" action={<Button variant="outline" onClick={() => setEditing("new")}>Adicionar lançamento</Button>}>
                  Agendamentos marcados como pagos entram sozinhos. Despesas você adiciona aqui.
                </Empty>
              ) : (
                <>
                  <Segmented
                    value={txFilter}
                    onChange={setTxFilter}
                    className="mb-3 md:max-w-sm"
                    options={[
                      { value: "todos", label: "Todos" },
                      { value: "entrada", label: "Entradas" },
                      { value: "despesa", label: "Despesas" },
                    ]}
                  />
                  {shownTx.length === 0 && shownProjected.length === 0 ? (
                    <Card className="px-4 py-4 text-sm text-muted-foreground">
                      {txFilter === "entrada" ? "Nenhuma entrada neste mês." : "Nenhuma despesa neste mês."}
                    </Card>
                  ) : (
                    <Card className="divide-y divide-border/70">
                      {shownProjected.map((r) => (
                        <button key={`prevista-${r.id}`} type="button" onClick={() => setEditingRecurring(r)} className="flex w-full items-center gap-3 bg-muted/30 px-4 py-3 text-left text-muted-foreground hover:bg-muted/50">
                          <div className="w-10 shrink-0 text-center">
                            <p className="text-base font-semibold leading-none tabular-nums">{String(r.day_of_month).padStart(2, "0")}</p>
                            <p className="text-[0.65rem] uppercase">{fmt(month, "MMM")}</p>
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium">{r.description}</p>
                            <p className="flex items-center gap-1.5 truncate text-xs">
                              {r.category} <Badge className="border border-dashed border-border bg-transparent">prevista</Badge>
                            </p>
                          </div>
                          <span className="font-semibold tabular-nums">− {brl(r.amount)}</span>
                        </button>
                      ))}
                      {(showAllTx ? shownTx : shownTx.slice(0, TX_LIMIT)).map((t) => (
                        <button key={t.id} type="button" onClick={() => setEditing(t)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/50">
                          <div className="w-10 shrink-0 text-center">
                            <p className="text-base font-semibold leading-none tabular-nums">{fmt(t.date, "dd")}</p>
                            <p className="text-[0.65rem] uppercase text-muted-foreground">{fmt(t.date, "MMM")}</p>
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium">{t.description || t.category}</p>
                            <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                              {t.category}
                              {t.payment_method && ` · ${t.kind === "entrada" ? paymentLabel(t.payment_method, t.payment_detail) : PAYMENT_LABEL[t.payment_method]}`}
                              {t.recurring_id && <Repeat className="h-3 w-3 shrink-0" aria-label="fixa" />}
                            </p>
                          </div>
                          <span className="shrink-0 text-right">
                            <span className={cx("block font-semibold tabular-nums", t.kind === "entrada" ? "text-primary" : "text-taupe")}>
                              {t.kind === "entrada" ? "+" : "−"} {brl(netAmount(t))}
                            </span>
                            {feeAmount(t) > 0 && <span className="block text-xs tabular-nums text-muted-foreground">de {brl(t.amount)}</span>}
                            {missingFee(t) && <span className="block text-xs text-ochre">sem a taxa</span>}
                          </span>
                        </button>
                      ))}
                      {shownTx.length > TX_LIMIT && (
                        <button type="button" onClick={() => setShowAllTx((v) => !v)} className="block w-full px-4 py-3 text-center text-sm font-medium text-primary hover:bg-muted/50">
                          {showAllTx ? "Mostrar menos" : `Ver todos os ${shownTx.length}`}
                        </button>
                      )}
                    </Card>
                  )}
                </>
              )}

              {/* Atalhos do que não é do mês: notas, vales e despesas fixas */}
              <Card className="mt-6 divide-y divide-border/70">
                <Link href="/financeiro/notas" className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-muted/50">
                  <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">Notas fiscais</span>
                    <span className="block text-sm text-muted-foreground">
                      {invoices.data && invoices.data.count > 0 ? `${invoices.data.count} para pedir` : "Em dia"}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </Link>
                <button type="button" onClick={() => setGiftsOpen(true)} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-muted/50">
                  <Gift className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">Vales-presente</span>
                    <span className="block text-sm text-muted-foreground">
                      {gifts.data && gifts.data.count > 0
                        ? `${gifts.data.count} com saldo · ${brl(gifts.data.balance)}${gifts.data.expiring ? ` · ${gifts.data.expiring} vence${gifts.data.expiring > 1 ? "m" : ""} em 7 dias` : ""}`
                        : "Nenhum com saldo"}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </button>
                <button type="button" onClick={() => setFixasOpen(true)} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-muted/50">
                  <Repeat className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">Despesas fixas</span>
                    <span className="block text-sm text-muted-foreground">
                      {activeRecurring.length > 0 ? `${activeRecurring.length} por mês · ${brl(activeRecurring.reduce((s, r) => s + Number(r.amount), 0))}` : "Aluguel, internet, contador…"}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </button>
                <button type="button" onClick={() => setFeesOpen(true)} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-muted/50">
                  <CreditCard className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">Taxas do cartão</span>
                    <span className="block text-sm text-muted-foreground">Maquininha e link de pagamento</span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </button>
              </Card>
            </>
          )}
        </>
      )}

      <FeesSheet open={feesOpen} onClose={() => setFeesOpen(false)} onSaved={reloadAll} />
      <MissingFeesSheet
        open={missingOpen && editing === null}
        items={missingFees}
        onClose={() => setMissingOpen(false)}
        onOpen={setEditing}
      />
      <PaySheet transaction={paying} today={today} onClose={() => setPaying(null)} onSaved={reloadAll} />
      <ReceiveSheet appointment={receiving} onClose={() => setReceiving(null)} onSaved={reloadAll} />
      <GiftCardSheet open={sellingGift} onClose={() => setSellingGift(false)} onSaved={reloadAll} gift={null} />
      <PrepaySheet open={prepaying} onClose={() => setPrepaying(false)} onSaved={reloadAll} client={null} />
      <GiftCardsSheet open={giftsOpen} onClose={() => setGiftsOpen(false)} onChanged={reloadAll} />
      <RecurringListSheet
        open={fixasOpen}
        items={recurringList}
        onClose={() => setFixasOpen(false)}
        onOpen={setEditingRecurring}
        onNew={() => setEditing("new-recurring")}
      />
      <RecurringSheet item={editingRecurring} onClose={() => setEditingRecurring(null)} onSaved={reloadAll} />
      <TransactionSheet
        transaction={editing === "new" || editing === "new-recurring" ? null : editing}
        defaultRecurring={editing === "new-recurring"}
        open={editing !== null}
        defaultDate={today >= monthFrom && today <= monthTo ? today : monthFrom}
        onClose={() => setEditing(null)}
        onSaved={reloadAll}
      />
    </>
  );
}

/* ---------- Visão anual: gráfico mês a mês + tabela ---------- */

const compactNumber = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const plainNumber = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
/** Valor sem "R$" e sem centavos, para caber na tabela do celular: 2.984 */
const reais = (v: number) => plainNumber.format(Math.round(v));

/** Topo "redondo" para o eixo: 1, 2, 2.5, 5 ou 10 × potência de 10. */
function niceMax(value: number) {
  if (value <= 0) return 100;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * power >= value) ?? 10;
  return step * power;
}

function YearOverview({ year, transactions, onMonth }: { year: number; transactions: Transaction[]; onMonth: (index: number) => void }) {
  const [active, setActive] = useState<number | null>(null);
  const now = new Date();

  const months = useMemo(
    () =>
      Array.from({ length: 12 }, (_, i) => {
        const prefix = `${year}-${String(i + 1).padStart(2, "0")}`;
        const inMonth = transactions.filter((t) => t.date.startsWith(prefix));
        const entradas = inMonth.filter((t) => t.kind === "entrada").reduce((s, t) => s + netAmount(t), 0);
        const despesas = inMonth.filter((t) => t.kind === "despesa").reduce((s, t) => s + Number(t.amount), 0);
        return { i, date: new Date(year, i, 1), entradas, despesas, resultado: entradas - despesas, count: inMonth.length };
      }),
    [transactions, year],
  );
  const top = niceMax(Math.max(...months.map((m) => Math.max(m.entradas, m.despesas))));
  const ticks = [top, top / 2, 0];
  const pct = (v: number) => `${(v / top) * 100}%`;
  const current = (i: number) => year === now.getFullYear() && i === now.getMonth();
  const best = months.reduce((b, m) => (m.resultado > b.resultado ? m : b), months[0]);
  const sel = active !== null ? months[active] : null;

  return (
    <>
      <SectionTitle>Mês a mês</SectionTitle>
      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex gap-4">
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-chart-in" /> Entradas</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-chart-out" /> Despesas</span>
          </div>
          {best.resultado > 0 && <span>Melhor mês: {cap(fmt(best.date, "MMMM"))} ({brl(best.resultado)})</span>}
        </div>

        {/* Detalhe do mês tocado / com o mouse em cima */}
        <div className="mb-6 min-h-[2.75rem] rounded-xl bg-muted/60 px-3 py-2 text-xs">
          {sel ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="font-semibold text-foreground">{cap(fmt(sel.date, "MMMM"))}</span>
              <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-[2px] bg-chart-in" /> {brl(sel.entradas)}</span>
              <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-[2px] bg-chart-out" /> {brl(sel.despesas)}</span>
              <span className={sel.resultado >= 0 ? "text-primary" : "text-danger"}>Resultado {brl(sel.resultado)}</span>
              <button type="button" className="ml-auto font-medium text-primary" onClick={() => onMonth(sel.i)}>
                Ver mês →
              </button>
            </div>
          ) : (
            <span className="leading-7 text-muted-foreground">Toque num mês para ver os valores.</span>
          )}
        </div>

        <div className="flex gap-2" onMouseLeave={() => setActive(null)}>
          {/* Eixo de valores */}
          <div className="relative h-44 w-9 shrink-0 text-right text-[0.65rem] tabular-nums text-muted-foreground">
            <span className="absolute -top-5 right-0">R$</span>
            {ticks.map((t, k) => (
              <span key={t} className="absolute right-0 -translate-y-1/2 whitespace-nowrap" style={{ top: `${(k / (ticks.length - 1)) * 100}%` }}>
                {t === 0 ? "0" : compactNumber.format(t)}
              </span>
            ))}
          </div>
          <div className="min-w-0 flex-1">
            <div className="relative h-44">
              {ticks.map((t, k) => (
                <div key={t} className={cx("absolute inset-x-0 border-t", t === 0 ? "border-border" : "border-dashed border-border/60")} style={{ top: `${(k / (ticks.length - 1)) * 100}%` }} />
              ))}
              <div className="absolute inset-0 flex">
                {months.map((m) => (
                  <button
                    key={m.i}
                    type="button"
                    onMouseEnter={() => setActive(m.i)}
                    onFocus={() => setActive(m.i)}
                    onClick={() => setActive(active === m.i ? null : m.i)}
                    className={cx("flex h-full flex-1 items-end justify-center gap-[2px] rounded-md px-[1px]", active === m.i && "bg-muted/70")}
                    aria-label={`${cap(fmt(m.date, "MMMM"))}: entradas ${brl(m.entradas)}, despesas ${brl(m.despesas)}`}
                  >
                    {m.entradas > 0 && <span className="w-[40%] max-w-[14px] rounded-t-[4px] bg-chart-in" style={{ height: pct(m.entradas) }} />}
                    {m.despesas > 0 && <span className="w-[40%] max-w-[14px] rounded-t-[4px] bg-chart-out" style={{ height: pct(m.despesas) }} />}
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-1.5 flex">
              {months.map((m) => (
                <span key={m.i} className={cx("flex-1 text-center text-[0.65rem] uppercase", current(m.i) ? "font-semibold text-foreground" : "text-muted-foreground")}>
                  <span className="sm:hidden">{fmt(m.date, "MMMMM")}</span>
                  <span className="hidden sm:inline">{fmt(m.date, "MMM")}</span>
                </span>
              ))}
            </div>
          </div>
        </div>
      </Card>

      {/* Tabela: os mesmos números, para ler com precisão */}
      <Card className="mt-3 overflow-hidden">
        <table className="w-full text-[13px] sm:text-sm">
          <thead className="bg-muted/50 text-[0.7rem] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Mês</th>
              <th className="px-2 py-2 text-right font-medium">Entradas</th>
              <th className="px-2 py-2 text-right font-medium">Despesas</th>
              <th className="px-3 py-2 text-right font-medium">Resultado</th>
            </tr>
            <tr>
              <th colSpan={4} className="px-3 pb-2 text-left text-[0.65rem] font-normal normal-case tracking-normal">Valores em reais, sem centavos</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/70">
            {months.map((m) => (
              <tr
                key={m.i}
                onClick={() => onMonth(m.i)}
                className={cx("cursor-pointer tabular-nums hover:bg-muted/50", m.count === 0 && "text-muted-foreground/70", current(m.i) && "font-medium")}
              >
                <td className="px-3 py-2">{cap(fmt(m.date, "MMM"))}</td>
                <td className="px-2 py-2 text-right">{m.entradas ? reais(m.entradas) : "—"}</td>
                <td className="px-2 py-2 text-right">{m.despesas ? reais(m.despesas) : "—"}</td>
                <td className={cx("px-3 py-2 text-right", m.count > 0 && (m.resultado >= 0 ? "text-primary" : "text-danger"))}>
                  {m.count ? reais(m.resultado) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-border bg-muted/40 font-semibold tabular-nums">
            <tr>
              <td className="px-3 py-2">Total</td>
              <td className="px-2 py-2 text-right">{reais(months.reduce((s, m) => s + m.entradas, 0))}</td>
              <td className="px-2 py-2 text-right">{reais(months.reduce((s, m) => s + m.despesas, 0))}</td>
              <td className="px-3 py-2 text-right">{reais(months.reduce((s, m) => s + m.resultado, 0))}</td>
            </tr>
          </tfoot>
        </table>
      </Card>
    </>
  );
}

function TransactionSheet({ transaction, open, defaultDate, defaultRecurring = false, onClose, onSaved }: {
  transaction: Transaction | null;
  open: boolean;
  defaultRecurring?: boolean;
  defaultDate: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [kind, setKind] = useState<Transaction["kind"]>("despesa");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(defaultDate);
  const [category, setCategory] = useState<string>(EXPENSE_CATEGORIES[0]);
  const [description, setDescription] = useState("");
  const [payment, setPayment] = useState<PaymentMethod | "">("");
  /** Entrada: maquininha ou link, bandeira e parcelas (para descontar a taxa) */
  const [detail, setDetail] = useState<PaymentDetail | null>(null);
  /** Entrada: quanto caiu no banco, se quiser informar (vale no lugar da taxa calculada) */
  const [received, setReceived] = useState("");
  const [repeat, setRepeat] = useState(false);
  const [paid, setPaid] = useState(true);
  /** Dia do pagamento; vazio = a data (ou hoje, se ela ainda não chegou) */
  const [paidAt, setPaidAt] = useState("");
  const todayInput = toDateInput(new Date());
  const defaultPaidAt = date <= todayInput ? date : todayInput;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fromAgenda = Boolean(transaction?.appointment_id);
  const day = Number(date.slice(8, 10));

  useEffect(() => {
    if (!open) return;
    setError(null);
    setKind(transaction?.kind ?? "despesa");
    setAmount(transaction ? String(transaction.amount) : "");
    setDate(transaction?.date ?? defaultDate);
    setCategory(transaction?.category ?? EXPENSE_CATEGORIES[0]);
    setDescription(transaction?.description ?? "");
    setPayment(transaction?.payment_method ?? "");
    setDetail(transaction?.payment_detail ?? null);
    const inBank = transaction ? bankAmount(Number(transaction.amount), transaction.payment_detail) : null;
    setReceived(inBank === null ? "" : inBank.toFixed(2).replace(".", ","));
    setRepeat(!transaction && defaultRecurring);
    // Avulsa nova já entra paga; a fixa entra a pagar (como as dos próximos meses)
    setPaid(transaction ? transaction.paid : !defaultRecurring);
    setPaidAt(transaction?.paid_at ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, transaction?.id]);

  const categories: readonly string[] = kind === "despesa" ? EXPENSE_CATEGORIES : INCOME_CATEGORIES;

  const entryAmount = fromAgenda ? Number(transaction?.amount ?? 0) : toNumber(amount);
  const fullDetail = withBankAmount(payment, detail, received, entryAmount);
  /** Mensagem quando o valor que caiu no banco não faz sentido para este pagamento */
  const receivedError =
    kind === "entrada" && hasFee(payment, detail) && received.trim() && bankAmount(entryAmount, fullDetail) === null
      ? `O valor que caiu no banco precisa ser maior que zero e no máximo ${brl(Number.isNaN(entryAmount) ? 0 : entryAmount)}.`
      : null;

  function changeKind(next: Transaction["kind"]) {
    setKind(next);
    setCategory(next === "despesa" ? EXPENSE_CATEGORIES[0] : INCOME_CATEGORIES[0]);
    setDetail(null);
    setReceived("");
  }

  /** De onde veio a entrada (atendimento, sinal, pacote ou vale): a forma de pagamento também muda lá, senão voltaria na próxima edição */
  async function savePaymentAtSource() {
    if (!transaction) return;
    const source = transaction.appointment_id
      ? { table: "appointments", id: transaction.appointment_id }
      : transaction.deposit_id
        ? { table: "appointment_deposits", id: transaction.deposit_id }
        : transaction.package_id
          ? { table: "client_packages", id: transaction.package_id }
          : transaction.gift_card_id
            ? { table: "gift_cards", id: transaction.gift_card_id }
            : null;
    if (source && payment) await run(supabase.from(source.table).update({ payment_method: payment, payment_detail: fullDetail }).eq("id", source.id));
  }

  async function savePayment() {
    if (receivedError) return setError(receivedError);
    setSaving(true);
    setError(null);
    try {
      await savePaymentAtSource();
      toast("Pagamento atualizado.");
      onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    const value = toNumber(amount);
    if (!value || value <= 0) return setError("Digite um valor maior que zero.");
    if (receivedError) return setError(receivedError);
    setSaving(true);
    setError(null);
    const isPaid = kind === "entrada" || paid;
    const payload = {
      kind,
      amount: value,
      date,
      category,
      description: description.trim() || null,
      payment_method: payment || null,
      paid: isPaid,
      paid_at: kind === "despesa" && isPaid ? paidAt || defaultPaidAt : null,
      ...(kind === "entrada" ? { payment_detail: fullDetail } : {}),
    };
    let createdRecurring: string | null = null;
    try {
      if (transaction) {
        if (kind === "entrada") await savePaymentAtSource();
        await run(supabase.from("transactions").update(payload).eq("id", transaction.id));
      } else if (repeat && kind === "despesa") {
        // Cria a despesa fixa e já lança este mês; os próximos o banco lança sozinho
        const firstMonth = `${date.slice(0, 7)}-01`;
        const created = (await run(
          supabase
            .from("recurring_expenses")
            .insert({
              description: description.trim() || category,
              category,
              amount: value,
              day_of_month: day,
              payment_method: payment || null,
              start_month: firstMonth,
              generated_until: firstMonth,
            })
            .select("id")
            .single(),
        )) as { id: string };
        createdRecurring = created.id;
        await run(supabase.from("transactions").insert({ ...payload, description: description.trim() || category, recurring_id: created.id }));
      } else {
        await run(supabase.from("transactions").insert(payload));
      }
      toast(createdRecurring ? "Despesa fixa criada. Ela será lançada todo mês." : "Lançamento salvo.");
      onSaved();
      onClose();
    } catch (err) {
      if (createdRecurring) await supabase.from("recurring_expenses").delete().eq("id", createdRecurring);
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!transaction) return;
    const ok = await confirm({
      title: "Excluir lançamento?",
      message: transaction.recurring_id
        ? "Sai só o lançamento deste mês. A despesa fixa continua nos próximos meses (para parar, edite em Despesas fixas)."
        : `${transaction.description || transaction.category} · ${brl(transaction.amount)}. Não dá para desfazer.`,
    });
    if (!ok) return;
    setSaving(true);
    try {
      await run(supabase.from("transactions").delete().eq("id", transaction.id));
      toast("Lançamento excluído.");
      onSaved();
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
      title={transaction ? "Lançamento" : repeat ? "Nova despesa fixa" : "Novo lançamento"}
      footer={
        fromAgenda ? (
          <Button className="w-full" onClick={savePayment} loading={saving}>Salvar pagamento</Button>
        ) : (
          <div className="flex gap-2">
            {transaction && <Button variant="danger" onClick={remove} disabled={saving}>Excluir</Button>}
            <Button className="ml-auto min-w-28" onClick={save} loading={saving}>Salvar</Button>
          </div>
        )
      }
    >
      {fromAgenda ? (
        <div className="space-y-3 text-sm">
          <p className="text-lg font-medium">{transaction?.description}</p>
          <p className="text-muted-foreground">
            {brl(transaction?.amount)} · {transaction && fmt(transaction.date, "dd/MM/yyyy")}
            {transaction && feeAmount(transaction) > 0 && ` · ${brl(netAmount(transaction))} depois da taxa`}
          </p>
          <IncomePayment payment={payment} detail={fullDetail} amount={entryAmount} received={received} onReceived={(text) => { setReceived(text); setError(null); }} onChange={(m, d) => { setPayment(m); setDetail(d); }} />
          <p className="rounded-xl bg-muted px-3.5 py-3">
            Esta entrada foi criada pelo agendamento marcado como pago. Para mudar o valor ou removê-la, edite o agendamento na Agenda.
          </p>
          {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
        </div>
      ) : (
        <div className="space-y-4">
          <Segmented value={kind} onChange={changeKind} options={[{ value: "despesa", label: "Despesa" }, { value: "entrada", label: "Entrada" }]} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Valor (R$)">
              <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" autoFocus />
            </Field>
            <Field label={kind === "despesa" && !paid ? "Vencimento" : "Data"}>
              <Input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
            </Field>
          </div>
          <Field label="Categoria">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              {categories.map((c) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Descrição">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={kind === "despesa" ? "Ex.: óleos essenciais" : "Ex.: venda de vale-presente"} />
          </Field>
          {kind === "entrada" ? (
            <IncomePayment payment={payment} detail={fullDetail} amount={entryAmount} received={received} onReceived={(text) => { setReceived(text); setError(null); }} onChange={(m, d) => { setPayment(m); setDetail(d); }} optional />
          ) : (
            <Field label="Forma de pagamento">
              <Select value={payment} onChange={(e) => setPayment(e.target.value as PaymentMethod | "")}>
                <option value="">—</option>
                {(Object.keys(PAYMENT_LABEL) as PaymentMethod[]).map((p) => <option key={p} value={p}>{PAYMENT_LABEL[p]}</option>)}
              </Select>
            </Field>
          )}
          {!transaction && kind === "despesa" && (
            <div className="rounded-xl bg-muted/60 px-4 py-3">
              <Switch
                checked={repeat}
                onChange={(next) => {
                  setRepeat(next);
                  setPaid(!next);
                }}
                label="Repetir todo mês"
                description={
                  repeat
                    ? `Despesa fixa: lançada sozinha todo dia ${day}${day > 28 ? " (ou no último dia do mês)" : ""} a partir deste mês.`
                    : "Para aluguel, internet, contador e outras despesas que se repetem."
                }
              />
            </div>
          )}
          {kind === "despesa" && (
            <div className="space-y-3 rounded-xl bg-muted/60 px-4 py-3">
              <Switch
                checked={paid}
                onChange={setPaid}
                label="Pago"
                description={paid ? "Já saiu do caixa." : "Desligado: fica em “Para fazer” até você marcar."}
              />
              {paid && (
                <Field label="Pago em">
                  <Input type="date" value={paidAt || defaultPaidAt} max={todayInput} onChange={(e) => e.target.value && setPaidAt(e.target.value)} />
                </Field>
              )}
            </div>
          )}
          {transaction?.recurring_id && (
            <p className="flex gap-2 rounded-xl bg-muted px-3.5 py-3 text-sm text-muted-foreground">
              <Repeat className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              Despesa fixa. Mudanças aqui valem só para este mês; para mudar os próximos, edite em Despesas fixas.
            </p>
          )}
          {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
        </div>
      )}
    </Sheet>
  );
}

/** Junta ao detalhe o valor que caiu no banco (vazio: tira o que havia) */
function withBankAmount(payment: PaymentMethod | "", detail: PaymentDetail | null, text: string, amount: number): PaymentDetail | null {
  const rest = detail && { ...detail };
  delete rest?.received;
  delete rest?.received_of;
  return hasFee(payment, detail) && text.trim() ? { via: "maquininha", ...rest, received: toNumber(text), received_of: amount } : rest;
}

/** Cartão, link e Pix da maquininha */
const hasFee = (payment: PaymentMethod | "", detail: PaymentDetail | null) => payment === "credito" || payment === "debito" || (payment === "pix" && detail?.via === "maquininha");

/** Forma de pagamento de uma entrada, com o que falta para descontar a taxa */
function IncomePayment({ payment, detail, amount, received, onReceived, onChange, optional }: {
  payment: PaymentMethod | "";
  detail: PaymentDetail | null;
  amount: number;
  received: string;
  onReceived: (text: string) => void;
  onChange: (method: PaymentMethod | "", detail: PaymentDetail | null) => void;
  optional?: boolean;
}) {
  const cash = payment === "" || payment === "pacote" ? null : payment;
  return (
    <div className="space-y-3">
      <Field label="Forma de pagamento">
        <Select
          value={cash ? kindOf(cash, detail) : payment}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "" || v === "pacote") return onChange(v, null);
            const next = fromKind(v as PayKind);
            onChange(next.method, next.detail);
          }}
        >
          {(optional || payment === "") && <option value="">—</option>}
          {PAY_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          {payment === "pacote" && <option value="pacote">{PAYMENT_LABEL.pacote}</option>}
        </Select>
      </Field>
      {cash && <PaymentDetails method={cash} detail={detail} onChange={(d) => onChange(cash, d)} amount={amount} />}
      {hasFee(payment, detail) && (
        <Field label="Valor que caiu no banco (R$)" hint="Opcional. Se preencher, vale no lugar da taxa calculada.">
          <Input inputMode="decimal" value={received} onChange={(e) => onReceived(e.target.value)} placeholder="Como está no extrato" className="tabular-nums" />
        </Field>
      )}
    </div>
  );
}

/** Pagamentos no cartão sem bandeira ou parcelas: tocar abre para completar */
function MissingFeesSheet({ open, items, onClose, onOpen }: { open: boolean; items: Transaction[]; onClose: () => void; onOpen: (t: Transaction) => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Completar taxas">
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Tudo certo: todos os pagamentos no cartão já têm a taxa descontada.</p>
      ) : (
        <>
          <p className="mb-3 text-sm text-muted-foreground">Falta a bandeira ou as parcelas. Enquanto isso, o valor conta inteiro.</p>
          <Card className="divide-y divide-border/70">
            {items.map((t) => (
              <button key={t.id} type="button" onClick={() => onOpen(t)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/50">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{t.description || t.category}</p>
                  <p className="text-xs text-muted-foreground">
                    {fmt(t.date, "dd/MM/yyyy")}
                    {t.payment_method && ` · ${paymentLabel(t.payment_method, t.payment_detail)}`}
                  </p>
                </div>
                <span className="tabular-nums">{brl(t.amount)}</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </Card>
        </>
      )}
    </Sheet>
  );
}

/** Edita uma despesa fixa: vale para os próximos meses (os já lançados não mudam). */
function RecurringSheet({ item, onClose, onSaved }: { item: RecurringExpense | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [form, setForm] = useState({ description: "", category: EXPENSE_CATEGORIES[0] as string, amount: "", day: "5", payment: "" as PaymentMethod | "", active: true });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!item) return;
    setError(null);
    setForm({
      description: item.description,
      category: item.category,
      amount: String(item.amount),
      day: String(item.day_of_month),
      payment: item.payment_method ?? "",
      active: item.active,
    });
  }, [item]);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));

  async function save() {
    if (!item) return;
    const value = Number(form.amount.replace(",", "."));
    const day = Number(form.day);
    if (form.description.trim().length < 2) return setError("Digite a descrição.");
    if (!value || value <= 0) return setError("Digite um valor maior que zero.");
    if (!day || day < 1 || day > 31) return setError("Dia entre 1 e 31.");
    setSaving(true);
    setError(null);
    const payload: Partial<RecurringExpense> = {
      description: form.description.trim(),
      category: form.category,
      amount: value,
      day_of_month: day,
      payment_method: form.payment || null,
      active: form.active,
    };
    // Ao reativar, não lança os meses em que ficou pausada: recomeça a partir deste mês
    if (!item.active && form.active) {
      const lastMonth = toDateInput(startOfMonth(addMonths(new Date(), -1)));
      if (!item.generated_until || item.generated_until < lastMonth) payload.generated_until = lastMonth;
    }
    try {
      await run(supabase.from("recurring_expenses").update(payload).eq("id", item.id));
      toast("Despesa fixa salva.");
      onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  async function stop() {
    if (!item) return;
    const ok = await confirm({
      title: "Parar de repetir?",
      message: `“${item.description}” deixa de ser lançada nos próximos meses. Os meses já lançados continuam no Financeiro.`,
      confirmLabel: "Parar de repetir",
    });
    if (!ok) return;
    setSaving(true);
    try {
      await run(supabase.from("recurring_expenses").delete().eq("id", item.id));
      toast("Despesa fixa encerrada.");
      onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open={item !== null}
      onClose={onClose}
      title="Despesa fixa"
      footer={
        <div className="flex gap-2">
          <Button variant="danger" onClick={stop} disabled={saving}>Parar de repetir</Button>
          <Button className="ml-auto min-w-28" onClick={save} loading={saving}>Salvar</Button>
        </div>
      }
    >
      <div className="space-y-4">
        <p className="rounded-xl bg-muted px-3.5 py-3 text-sm text-muted-foreground">
          Mudanças valem para os próximos meses. Os lançamentos que já entraram não mudam (edite cada um na lista, se precisar).
        </p>
        <Field label="Descrição">
          <Input value={form.description} onChange={(e) => set("description", e.target.value)} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Valor (R$)">
            <Input inputMode="decimal" value={form.amount} onChange={(e) => set("amount", e.target.value)} />
          </Field>
          <Field label="Todo dia" hint="Se o mês for mais curto, usa o último dia.">
            <Input inputMode="numeric" value={form.day} onChange={(e) => set("day", e.target.value.replace(/\D/g, "").slice(0, 2))} />
          </Field>
        </div>
        <Field label="Categoria">
          <Select value={form.category} onChange={(e) => set("category", e.target.value)}>
            {EXPENSE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
          </Select>
        </Field>
        <Field label="Forma de pagamento">
          <Select value={form.payment} onChange={(e) => set("payment", e.target.value as PaymentMethod | "")}>
            <option value="">—</option>
            {(Object.keys(PAYMENT_LABEL) as PaymentMethod[]).map((p) => <option key={p} value={p}>{PAYMENT_LABEL[p]}</option>)}
          </Select>
        </Field>
        <div className="rounded-xl bg-muted/60 px-4 py-3">
          <Switch
            checked={form.active}
            onChange={(v) => set("active", v)}
            label="Lançar todo mês"
            description={form.active ? "Ativa." : "Pausada: não lança nos próximos meses até você reativar."}
          />
        </div>
        {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
      </div>
    </Sheet>
  );
}

function ReceiveSheet({ appointment, onClose, onSaved }: { appointment: Appointment | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [payment, setPayment] = useState<PaymentMethod | "fora">("pix");
  const [detail, setDetail] = useState<PaymentDetail | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPayment(appointment?.payment_method && appointment.payment_method !== "vale" ? appointment.payment_method : "pix");
    setDetail(appointment?.payment_detail ?? null);
    setError(null);
  }, [appointment]);

  async function confirm() {
    if (!appointment) return;
    setSaving(true);
    try {
      await run(supabase.from("appointments").update({ paid: true, payment_method: payment, payment_detail: payment === "fora" ? null : detail }).eq("id", appointment.id));
      toast(payment === "fora" ? "Quitado na agenda. Não entrou no Financeiro." : "Pagamento registrado.");
      onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open={appointment !== null}
      onClose={onClose}
      title="Registrar pagamento"
      footer={<Button className="w-full" onClick={confirm} loading={saving}>Confirmar {appointment && brl(amountDue(appointment))}</Button>}
    >
      {appointment && (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {appointment.clients?.name} · {appointment.service_name} · {fmt(appointment.starts_at, "dd/MM")}
          </p>
          <Field label="Forma de pagamento">
            <Select
              value={payment === "fora" || payment === "pacote" ? payment : kindOf(payment, detail)}
              onChange={(e) => {
                const v = e.target.value;
                const next = v === "fora" || v === "pacote" ? { method: v as "fora" | "pacote", detail: null } : fromKind(v as PayKind);
                setPayment(next.method);
                setDetail(next.detail);
              }}
            >
              {PAY_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
              {payment === "pacote" && <option value="pacote">{PAYMENT_LABEL.pacote}</option>}
              <option value="fora">{APPOINTMENT_PAYMENT_LABEL.fora}</option>
            </Select>
          </Field>
          {payment !== "fora" && payment !== "pacote" && <PaymentDetails method={payment} detail={detail} onChange={setDetail} amount={amountDue(appointment)} />}
          {payment === "fora" && (
            <p className="text-sm text-muted-foreground" role="status">
              Sai do “Para fazer” e fica quitado só na agenda: não entra no Financeiro nem em Notas fiscais.
            </p>
          )}
          {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
        </div>
      )}
    </Sheet>
  );
}

/** Situação do vencimento: atrasada, hoje, em poucos dias ou só a data */
function DueBadge({ date, today }: { date: string; today: string }) {
  const days = differenceInCalendarDays(new Date(`${date}T00:00:00`), new Date(`${today}T00:00:00`));
  if (days < 0) return <Badge className="bg-danger/10 text-danger">venceu há {-days} dia{days < -1 ? "s" : ""}</Badge>;
  if (days === 0) return <Badge className="bg-ochre/15 text-ochre">vence hoje</Badge>;
  if (days <= 7) return <Badge className="bg-ochre/15 text-ochre">vence em {days} dia{days > 1 ? "s" : ""}</Badge>;
  return <Badge>vence {fmt(`${date}T00:00:00`, "dd/MM")}</Badge>;
}

/** Marca uma despesa como paga: o dia (hoje já vem marcado) e a forma */
function PaySheet({ transaction, today, onClose, onSaved }: { transaction: Transaction | null; today: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [paidAt, setPaidAt] = useState(today);
  const [payment, setPayment] = useState<PaymentMethod>("pix");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!transaction) return;
    setPaidAt(today);
    setPayment(transaction.payment_method ?? "pix");
    setError(null);
  }, [transaction, today]);

  async function confirm() {
    if (!transaction) return;
    setSaving(true);
    try {
      await run(supabase.from("transactions").update({ paid: true, paid_at: paidAt, payment_method: payment }).eq("id", transaction.id));
      toast("Despesa marcada como paga.");
      onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open={transaction !== null}
      onClose={onClose}
      title={transaction ? `Pagar ${transaction.description || transaction.category}` : "Pagar"}
      footer={<Button className="w-full" onClick={confirm} loading={saving}>Marcar como pago</Button>}
    >
      {transaction && (
        <div className="space-y-4">
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Receipt className="h-4 w-4 shrink-0" aria-hidden="true" />
            {brl(transaction.amount)} · vence {fmt(`${transaction.date}T00:00:00`, "dd/MM")}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Pago em">
              <Input type="date" value={paidAt} max={today} onChange={(e) => e.target.value && setPaidAt(e.target.value)} />
            </Field>
            <Field label="Forma">
              <Select value={payment} onChange={(e) => setPayment(e.target.value as PaymentMethod)}>
                {(Object.keys(PAYMENT_LABEL) as PaymentMethod[]).map((p) => <option key={p} value={p}>{PAYMENT_LABEL[p]}</option>)}
              </Select>
            </Field>
          </div>
          {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
        </div>
      )}
    </Sheet>
  );
}

/** Lista das despesas fixas: tocar abre para editar; o botão cadastra uma nova */
function RecurringListSheet({ open, items, onClose, onOpen, onNew }: {
  open: boolean;
  items: RecurringExpense[];
  onClose: () => void;
  onOpen: (item: RecurringExpense) => void;
  onNew: () => void;
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Despesas fixas"
      footer={
        <Button className="w-full" onClick={onNew}>
          <Plus className="h-4 w-4" /> Nova despesa fixa
        </Button>
      }
    >
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aluguel, internet, contador… Cadastre uma vez e ela é lançada sozinha todo mês.</p>
      ) : (
        <Card className="divide-y divide-border/70">
          {items.map((r) => (
            <button key={r.id} type="button" onClick={() => onOpen(r)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/50">
              <Repeat className={cx("h-4 w-4 shrink-0", r.active ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className={cx("truncate font-medium", !r.active && "text-muted-foreground")}>{r.description}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {r.category} · todo dia {r.day_of_month}
                  {r.payment_method && ` · ${PAYMENT_LABEL[r.payment_method]}`}
                </p>
              </div>
              {!r.active && <Badge>pausada</Badge>}
              <span className="tabular-nums">{brl(r.amount)}</span>
            </button>
          ))}
        </Card>
      )}
    </Sheet>
  );
}
