import { addDays, addMonths, addYears, format, getDay, isBefore, parseISO, startOfDay, startOfMonth, startOfYear } from "date-fns";
import { ptBR } from "date-fns/locale";
import { isPending, OPEN_STATUSES } from "./pending";
import { fetchAll, run, supabase } from "./supabase";
import {
  ACTIVE_STATUSES,
  amountDue,
  comboPrices,
  depositOf,
  packageCovered,
  stillToReceive,
  type Appointment,
  type LeadSource,
  type RecurringExpense,
  type Service,
  type Status,
} from "./types";

/**
 * Tela Análises: tudo é calculado aqui, a partir do que o painel já guarda.
 * Dinheiro segue o Financeiro (entradas pela data do pagamento; pacote conta uma vez, na venda).
 * Atendimentos contam só os concluídos, pela data do atendimento.
 * Valor médio por visita = preço das visitas concluídas (igual à ficha da cliente), não importa como foi pago.
 */

export type PeriodKind = "mes" | "ano" | "tudo";
export type Period = { kind: PeriodKind; start: Date; end: Date };

/** Imposto (6%) + maquininha (média entre Pix, débito e crédito, ~1,7%), sobre o que entra. */
export const FEES_RATE = 0.077;
/** Janela usada para o ticket médio e o custo de produtos por atendimento. */
const RECENT_DAYS = 90;

/** Despesas do mês × dinheiro que entrou. Mesmos números do Financeiro: cada valor conta só no mês em que entrou. */
export type MonthMoney = {
  /** Despesas do mês, pagas ou não (com as fixas previstas) */
  expenses: number;
  /** Parte de expenses que ainda não foi lançada: fixas de um mês futuro */
  projected: number;
  /** O que falta receber dos atendimentos do mês */
  toReceive: number;
  /** Parte dos atendimentos do mês que entrou no caixa em outro mês (pacote, vale, sinal ou adiantado) */
  paidElsewhere: number;
  /** Estimativa por visita, pelos últimos 90 dias: valor médio, produtos e o que sobra */
  visit: { ticket: number; productsPer: number; net: number };
};

type MoneyAppt = Appointment & {
  appointment_deposits: { amount: number; paid_at: string } | null;
  client_packages: { paid_at: string } | null;
  gift_cards: { paid_at: string } | null;
};

export async function loadMonthMoney(p: Period): Promise<MonthMoney> {
  const from = day(p.start);
  const to = day(p.end);
  const since = new Date();
  since.setDate(since.getDate() - RECENT_DAYS);
  // Lança as despesas fixas que faltam até o mês atual (igual ao Financeiro)
  await supabase.rpc("generate_recurring_expenses");
  const [expenseRows, fixedRows, appts, visits, productRows] = await Promise.all([
    fetchAll<{ amount: number }>(() => supabase.from("transactions").select("amount").eq("kind", "despesa").gte("date", from).lt("date", to).order("id")),
    run<RecurringExpense[]>(supabase.from("recurring_expenses").select("*").eq("active", true)),
    fetchAll<MoneyAppt>(() =>
      supabase
        .from("appointments")
        .select("*, appointment_deposits(amount, paid_at), client_packages(paid_at), gift_cards(paid_at)")
        .in("status", ACTIVE_STATUSES)
        .gte("starts_at", ts(p.start))
        .lt("starts_at", ts(p.end))
        .order("id"),
    ),
    fetchAll<{ price: number }>(() => supabase.from("appointments").select("price").eq("status", "concluido").gte("starts_at", ts(since)).order("id")),
    fetchAll<{ amount: number }>(() => supabase.from("transactions").select("amount").eq("kind", "despesa").eq("category", "Produtos").gte("date", day(since)).order("id")),
  ]);
  const sum = (rows: { amount: number }[]) => rows.reduce((s, x) => s + Number(x.amount), 0);
  const projected = sum((fixedRows ?? []).filter((x) => x.start_month <= from && (!x.generated_until || x.generated_until < from)));

  const elsewhere = (paidAt: string | null | undefined) => !!paidAt && (paidAt < from || paidAt >= to);
  const paidElsewhere = appts.reduce((s, a) => {
    const deposit = depositOf(a);
    return (
      s +
      (elsewhere(a.client_packages?.paid_at) ? packageCovered(a) : 0) +
      (elsewhere(a.gift_cards?.paid_at) ? Number(a.gift_amount ?? 0) : 0) +
      (elsewhere(a.appointment_deposits?.paid_at) ? deposit : 0) +
      // "Conta pessoal" não tem data de caixa: não entra aqui
      (a.paid && elsewhere(a.paid_at) ? amountDue({ ...a, deposit }) : 0)
    );
  }, 0);

  const ticket = visits.length ? visits.reduce((s, v) => s + Number(v.price), 0) / visits.length : 0;
  const productsPer = visits.length ? sum(productRows) / visits.length : 0;
  return {
    expenses: sum(expenseRows) + projected,
    projected,
    toReceive: appts.reduce((s, a) => s + stillToReceive(a), 0),
    paidElsewhere,
    visit: { ticket, productsPer, net: ticket * (1 - FEES_RATE) - productsPer },
  };
}

const EPOCH = new Date(2020, 0, 1);

export function periodOf(kind: PeriodKind, anchor: Date): Period {
  if (kind === "mes") {
    const start = startOfMonth(anchor);
    return { kind, start, end: addMonths(start, 1) };
  }
  if (kind === "ano") {
    const start = startOfYear(anchor);
    return { kind, start, end: addYears(start, 1) };
  }
  return { kind, start: EPOCH, end: addYears(startOfYear(new Date()), 1) };
}

export function shiftPeriod(p: Period, delta: number): Period {
  if (p.kind === "tudo") return p;
  return periodOf(p.kind, p.kind === "mes" ? addMonths(p.start, delta) : addYears(p.start, delta));
}

/**
 * Com o que comparar. Mês (ou ano) em andamento compara até o mesmo dia do anterior: 1 a 23/12 com 1 a 23/11.
 * Período encerrado compara com o anterior inteiro; futuro não compara.
 */
export function comparisonOf(p: Period, now = new Date()): { period: Period; label: string } | null {
  if (p.kind === "tudo" || isBefore(now, p.start)) return null;
  const prev = shiftPeriod(p, -1);
  if (!isBefore(now, p.end)) return { period: prev, label: p.kind === "mes" ? format(prev.start, "MMMM", { locale: ptBR }) : periodLabel(prev) };
  const last = p.kind === "mes" ? addMonths(startOfDay(now), -1) : addYears(startOfDay(now), -1);
  const end = addDays(last, 1);
  return { period: { ...prev, end }, label: p.kind === "mes" ? `o mês anterior até ${format(last, "dd/MM")}` : `o ano anterior até ${format(last, "dd/MM/yyyy")}` };
}

export function periodLabel(p: Period) {
  if (p.kind === "mes") {
    const s = format(p.start, "MMMM 'de' yyyy", { locale: ptBR });
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  if (p.kind === "ano") return format(p.start, "yyyy");
  return "Desde o início";
}

const day = (d: Date) => format(d, "yyyy-MM-dd");
const ts = (d: Date) => format(d, "yyyy-MM-dd'T'00:00:00");

type ApptRow = {
  id: string;
  client_id: string;
  starts_at: string;
  ends_at: string;
  status: Status;
  price: number;
  service_ids: string[] | null;
  service_name: string;
};

type TxRow = {
  amount: number;
  fee?: number | null;
  appointments: ApptRef | null;
  /** Sinal: entra no caixa separado do atendimento, mas é do mesmo serviço e da mesma cliente */
  appointment_deposits: { appointments: ApptRef | null } | null;
  client_packages: { client_id: string; service_name: string } | null;
  gift_cards: { buyer_id: string; kind: "presente" | "credito"; service_ids: string[] | null } | null;
};

type ApptRef = { client_id: string; service_ids: string[] | null; service_name: string };

type ClientRow = {
  id: string;
  name: string;
  whatsapp: string | null;
  first_visit: string | null;
  last_visit: string | null;
  days_since_last: number | null;
  next_visit: string | null;
  total_spent: number;
  visits: number;
  review_asked_at: string | null;
  reviewed_at: string | null;
};

type LeadRow = { source: LeadSource; stage: string; client_id: string | null };

type PackageRow = {
  id: string;
  client_id: string;
  service_name: string;
  paid_at: string;
  expires_at: string | null;
  available: number;
  state: "ativo" | "concluido" | "vencido";
};

type GiftRow = {
  id: string;
  code: string;
  buyer_id: string;
  recipient_name: string | null;
  description: string;
  amount: number;
  used: number;
  balance: number;
  paid_at: string;
  expires_at: string;
  state: "ativo" | "usado" | "vencido";
};

export type Ranked = { key: string; label: string; detail?: string; count: number; amount: number };

export type Analytics = {
  concluded: number;
  revenue: number;
  /** Taxas da maquininha e do link, já dentro de revenue */
  fees: number;
  ticket: number;
  /** Horários que já passaram e têm desfecho (concluído, faltou ou cancelado); os sem status ficam de fora */
  settled: number;
  missed: number;
  cancelled: number;
  /** Já passaram e continuam agendados/confirmados: falta dizer o que aconteceu */
  noStatus: number;
  /** Ainda vão acontecer */
  scheduled: number;
  services: Ranked[];
  /** Entradas do período sem serviço (produtos e lançamentos avulsos) */
  otherIncome: number;
  clientsByVisits: Ranked[];
  clientsBySpend: Ranked[];
  /** Clientes atendidas no período: quantas já vieram mais de uma vez (contando o período) e quantas são novas */
  loyalty: { seen: number; cameBack: number; novas: number };
  /** [dia da semana 0=dom..6=sáb][turno 0=manhã,1=tarde,2=noite] = atendimentos concluídos */
  heat: number[][];
  leads: { source: LeadSource; total: number; converted: number }[];
  packagesSold: number;
  giftsSold: { count: number; amount: number };
};

export type Opportunities = {
  lapsed: (ClientRow & { days: number })[];
  sessionsToUse: number;
  expiring: (PackageRow & { client: ClientRow | undefined })[];
  /** Vales-presente: vendidos e ainda com saldo (o dinheiro já entrou) */
  giftsOpen: { count: number; balance: number };
  giftsExpiring: (GiftRow & { buyer: ClientRow | undefined })[];
  /** Avaliação no Google */
  reviews: { done: number; waiting: number; toAsk: ClientRow[] };
};

export type Kpis = Pick<Analytics, "concluded" | "revenue" | "fees" | "ticket" | "settled" | "missed" | "cancelled" | "noStatus" | "scheduled">;

/** Nomes dos serviços de um atendimento (vários serviços = um por item), com o peso de cada um no valor. */
function servicesOf(serviceIds: string[] | null, fallback: string, catalog: Map<string, Service>) {
  const found = (serviceIds ?? []).map((id) => catalog.get(id)).filter((s): s is Service => !!s);
  if (!found.length) return [{ name: fallback || "Sem serviço", weight: 1 }];
  const prices = comboPrices(found);
  const total = prices.reduce((s, p) => s + p, 0);
  return found.map((s, i) => ({ name: s.name, weight: total > 0 ? prices[i] / total : 1 / found.length }));
}

/** Atendimento de uma entrada: o pagamento dele ou o sinal */
const apptOf = (t: TxRow) => t.appointments ?? t.appointment_deposits?.appointments ?? null;

function rank(map: Map<string, Ranked>, by: "count" | "amount") {
  return Array.from(map.values()).sort((a, b) => b[by] - a[by] || b.amount - a.amount || a.label.localeCompare(b.label));
}

async function fetchPeriod(p: Period) {
  const [appts, txs] = await Promise.all([
    fetchAll<ApptRow>(() =>
      supabase
        .from("appointments")
        .select("id, client_id, starts_at, ends_at, status, price, service_ids, service_name")
        .gte("starts_at", ts(p.start))
        .lt("starts_at", ts(p.end))
        .order("id"),
    ),
    fetchAll<TxRow>(() =>
      supabase
        .from("transactions")
        .select(
          // "*": a taxa (fee) vem junto quando o banco já tem a coluna
          "*, appointments(client_id, service_ids, service_name), appointment_deposits(appointments(client_id, service_ids, service_name)), client_packages(client_id, service_name), gift_cards(buyer_id, kind, service_ids)",
        )
        .eq("kind", "entrada")
        .gte("date", day(p.start))
        .lt("date", day(p.end))
        .order("id"),
    ),
  ]);
  return { appts, txs };
}

function kpisOf(appts: ApptRow[], txs: TxRow[]): Kpis {
  const visits = appts.filter((a) => a.status === "concluido");
  const revenue = txs.reduce((s, t) => s + Number(t.amount), 0);
  const fees = txs.reduce((s, t) => s + Number(t.fee ?? 0), 0);
  const ticket = visits.length ? visits.reduce((s, a) => s + Number(a.price), 0) / visits.length : 0;
  const now = format(new Date(), "yyyy-MM-dd'T'HH:mm:ss");
  const past = appts.filter((a) => a.starts_at <= now);
  const missed = past.filter((a) => a.status === "faltou").length;
  const cancelled = past.filter((a) => a.status === "cancelado").length;
  const noStatus = appts.filter((a) => isPending(a, now)).length;
  const scheduled = appts.filter((a) => OPEN_STATUSES.includes(a.status)).length - noStatus;
  return { concluded: visits.length, revenue, fees, ticket, settled: visits.length + missed + cancelled, missed, cancelled, noStatus, scheduled };
}

export async function loadAnalytics(p: Period, services: Service[]) {
  const catalog = new Map(services.map((s) => [s.id, s]));
  const compare = comparisonOf(p);
  const [current, before, money, clients, leads, packages, gifts] = await Promise.all([
    fetchPeriod(p),
    compare ? fetchPeriod(compare.period) : Promise.resolve(null),
    p.kind === "mes" ? loadMonthMoney(p) : Promise.resolve(null),
    fetchAll<ClientRow>(() =>
      supabase
        .from("client_list")
        .select("id, name, whatsapp, first_visit, last_visit, days_since_last, next_visit, total_spent, visits, review_asked_at, reviewed_at")
        .order("id"),
    ),
    fetchAll<LeadRow>(() =>
      supabase.from("leads").select("source, stage, client_id").gte("created_at", p.start.toISOString()).lt("created_at", p.end.toISOString()).order("id"),
    ),
    fetchAll<PackageRow>(() =>
      supabase.from("package_usage").select("id, client_id, service_name, paid_at, expires_at, available, state").order("id"),
    ),
    fetchAll<GiftRow>(() =>
      supabase.from("gift_card_usage").select("id, code, buyer_id, recipient_name, description, amount, used, balance, paid_at, expires_at, state").eq("kind", "presente").order("id"),
    ),
  ]);
  const clientById = new Map(clients.map((c) => [c.id, c]));
  const { appts, txs } = current;
  const concludedAppts = appts.filter((a) => a.status === "concluido");

  // Serviços: quantidade (atendimentos concluídos) e faturamento (pagamentos do período)
  const svc = new Map<string, Ranked>();
  const svcEntry = (name: string) => {
    let r = svc.get(name);
    if (!r) svc.set(name, (r = { key: name, label: name, count: 0, amount: 0 }));
    return r;
  };
  for (const a of concludedAppts) for (const s of servicesOf(a.service_ids, a.service_name, catalog)) svcEntry(s.name).count += 1;
  let otherIncome = 0;
  for (const t of txs) {
    const appt = apptOf(t);
    if (t.client_packages) svcEntry(t.client_packages.service_name || "Pacote").amount += Number(t.amount);
    else if (t.gift_cards?.kind === "presente") svcEntry("Vale-presente").amount += Number(t.amount);
    else if (t.gift_cards || appt) {
      // Crédito ("receber sem agendar") e sinal contam nos serviços que a cliente pagou
      const paid = appt ? servicesOf(appt.service_ids, appt.service_name, catalog) : servicesOf(t.gift_cards!.service_ids, "Crédito da cliente", catalog);
      for (const s of paid) svcEntry(s.name).amount += Number(t.amount) * s.weight;
    } else otherIncome += Number(t.amount);
  }

  // Clientes: visitas (concluídos) e gasto (pagamentos do período, pacotes incluídos)
  const cli = new Map<string, Ranked & { services: Map<string, number> }>();
  const cliEntry = (id: string) => {
    let r = cli.get(id);
    if (!r) cli.set(id, (r = { key: id, label: clientById.get(id)?.name ?? "Cliente", count: 0, amount: 0, services: new Map() }));
    return r;
  };
  for (const a of concludedAppts) {
    const r = cliEntry(a.client_id);
    r.count += 1;
    for (const s of servicesOf(a.service_ids, a.service_name, catalog)) r.services.set(s.name, (r.services.get(s.name) ?? 0) + 1);
  }
  for (const t of txs) {
    const id = t.client_packages?.client_id ?? t.gift_cards?.buyer_id ?? apptOf(t)?.client_id;
    if (id) cliEntry(id).amount += Number(t.amount);
  }
  const withDetail = Array.from(cli.values()).map(({ services: used, ...r }) => {
    const fav = Array.from(used.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
    return { ...r, detail: fav };
  });
  const cliMap = new Map(withDetail.map((r) => [r.key, r]));

  // Clientes que voltam: já tinham vindo antes do período, ou vieram mais de uma vez dentro dele
  const visitsInPeriod = new Map<string, number>();
  for (const a of concludedAppts) visitsInPeriod.set(a.client_id, (visitsInPeriod.get(a.client_id) ?? 0) + 1);
  const startKey = ts(p.start);
  const loyalty = { seen: visitsInPeriod.size, cameBack: 0, novas: 0 };
  visitsInPeriod.forEach((n, id) => {
    const isNew = (clientById.get(id)?.first_visit ?? "") >= startKey;
    if (isNew) loyalty.novas += 1;
    if (!isNew || n > 1) loyalty.cameBack += 1;
  });

  // Dias e horários: manhã (< 12h), tarde (12h–18h), noite (18h+)
  const heat = Array.from({ length: 7 }, () => [0, 0, 0]);
  for (const a of concludedAppts) {
    const d = parseISO(a.starts_at);
    const hour = d.getHours();
    heat[getDay(d)][hour < 12 ? 0 : hour < 18 ? 1 : 2] += 1;
  }

  // Origem dos leads do período
  const bySource = new Map<LeadSource, { source: LeadSource; total: number; converted: number }>();
  for (const l of leads) {
    const r = bySource.get(l.source) ?? { source: l.source, total: 0, converted: 0 };
    r.total += 1;
    if (l.client_id || l.stage === "agendou") r.converted += 1;
    bySource.set(l.source, r);
  }

  const startDay = day(p.start);
  const endDay = day(p.end);

  const analytics: Analytics = {
    ...kpisOf(appts, txs),
    services: rank(svc, "count"),
    otherIncome,
    clientsByVisits: rank(cliMap, "count"),
    clientsBySpend: rank(cliMap, "amount").filter((r) => r.amount > 0),
    loyalty,
    heat,
    leads: Array.from(bySource.values()).sort((a, b) => b.total - a.total),
    packagesSold: packages.filter((x) => x.paid_at >= startDay && x.paid_at < endDay).length,
    giftsSold: gifts
      .filter((g) => g.paid_at >= startDay && g.paid_at < endDay)
      .reduce((acc, g) => ({ count: acc.count + 1, amount: acc.amount + Number(g.amount) }), { count: 0, amount: 0 }),
  };

  // Sem nada no período anterior (antes do painel existir), não há com o que comparar
  const previous =
    compare && before && before.appts.length + before.txs.length > 0
      ? { label: compare.label, kpis: kpisOf(before.appts, before.txs) }
      : null;

  // Oportunidades (sempre de agora, não dependem do período)
  const today = day(new Date());
  const in30 = day(addMonths(new Date(), 1));
  const in7 = day(addDays(new Date(), 7));
  // Em aberto = ainda não atendido (o que só está agendado continua "a atender")
  const toServe = (g: GiftRow) => Number(g.amount) - Number(g.used);
  const openGifts = gifts.filter((g) => g.state === "ativo" && toServe(g) > 0);
  const opportunities: Opportunities = {
    lapsed: clients
      .filter((c) => (c.days_since_last ?? 0) > 60 && !c.next_visit && Number(c.total_spent) > 0)
      .sort((a, b) => Number(b.total_spent) - Number(a.total_spent))
      .map((c) => ({ ...c, days: c.days_since_last ?? 0 })),
    sessionsToUse: packages.filter((x) => x.state === "ativo").reduce((s, x) => s + Math.max(0, x.available), 0),
    expiring: packages
      .filter((x) => x.state === "ativo" && x.available > 0 && x.expires_at && x.expires_at >= today && x.expires_at <= in30)
      .sort((a, b) => (a.expires_at ?? "").localeCompare(b.expires_at ?? ""))
      .map((x) => ({ ...x, client: clientById.get(x.client_id) })),
    giftsOpen: { count: openGifts.length, balance: openGifts.reduce((s, g) => s + toServe(g), 0) },
    // Lembrete só para o saldo que ainda não tem horário marcado
    giftsExpiring: openGifts
      .filter((g) => Number(g.balance) > 0 && g.expires_at >= today && g.expires_at <= in7)
      .sort((a, b) => a.expires_at.localeCompare(b.expires_at))
      .map((g) => ({ ...g, buyer: clientById.get(g.buyer_id) })),
    // Todas que já vieram, sem filtro (regra do Google: não pedir só para as mais satisfeitas)
    reviews: {
      done: clients.filter((c) => c.reviewed_at).length,
      waiting: clients.filter((c) => c.review_asked_at && !c.reviewed_at).length,
      toAsk: clients
        .filter((c) => c.visits > 0 && !c.review_asked_at && !c.reviewed_at)
        .sort((a, b) => (b.last_visit ?? "").localeCompare(a.last_visit ?? "")),
    },
  };

  return { analytics, previous, opportunities, money };
}

/** Feriados nacionais de data fixa (mês-dia) */
const HOLIDAYS = ["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "11-20", "12-25"];

/** Dias de atendimento (segunda a sábado, sem feriado nacional) que ainda restam no mês, contando hoje. */
export function workdaysLeft(p: Period) {
  const now = new Date();
  if (p.kind !== "mes" || isBefore(p.end, now) || isBefore(now, p.start)) return null;
  let n = 0;
  for (let d = new Date(now.getFullYear(), now.getMonth(), now.getDate()); isBefore(d, p.end); d.setDate(d.getDate() + 1)) {
    if (d.getDay() !== 0 && !HOLIDAYS.includes(format(d, "MM-dd"))) n += 1;
  }
  return n;
}
