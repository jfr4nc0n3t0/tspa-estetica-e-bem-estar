import { useEffect, useMemo, useState, type ReactNode } from "react";
import { addMonths, endOfMonth, endOfYear, startOfMonth, startOfYear, subMonths } from "date-fns";
import { Link } from "wouter";
import { CalendarCheck, CalendarDays, Check, ChevronLeft, Download, ExternalLink, MessageCircle, Paperclip, Search, Send, Settings2, SlidersHorizontal } from "lucide-react";
import { useConfirm } from "../components/Confirm";
import { DataList, type DataColumn } from "../components/DataList";
import { InvoiceFileField } from "../components/InvoiceFileField";
import { Pagination } from "../components/Pagination";
import { MenuOption, MenuSection, Popover } from "../components/Popover";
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
import {
  APPOINTMENT_PAYMENT_LABEL,
  PAYMENT_LABEL,
  type Appointment,
  type AppointmentDeposit,
  type ClientAddress,
  type ClientPackage,
  type GiftCard,
  type InvoiceFile,
  type InvoiceMonth,
  type InvoiceStatus,
  type Settings,
} from "../lib/types";
import {
  accountantMessage,
  cpfRequestMessage,
  invoiceCancelMessage,
  invoiceGiftToClientMessage,
  invoicePaymentToClientMessage,
  invoiceToClientMessage,
  monthInvoiceMessage,
  waLink,
} from "../lib/whatsapp";

type ClientInfo = { name: string; whatsapp: string | null; cpf: string | null } & ClientAddress;
type DepositInfo = Pick<AppointmentDeposit, "id" | "amount" | "paid_at" | "invoice_status" | "invoice_number">;
export type InvoiceRow = Appointment & {
  clients: ClientInfo | null;
  gift_cards: { code: string } | null;
  invoice_files: InvoiceFile | null;
  appointment_deposits: DepositInfo | DepositInfo[] | null;
};
type GiftRow = GiftCard & { buyer: ClientInfo | null; invoice_files: InvoiceFile | null };
type PackageRow = ClientPackage & { clients: ClientInfo | null; invoice_files: InvoiceFile | null };
type DepositRow = AppointmentDeposit & {
  invoice_files: InvoiceFile | null;
  appointments: (Pick<Appointment, "id" | "client_id" | "service_name" | "starts_at" | "status" | "price" | "gift_amount" | "paid" | "paid_at"> & { clients: ClientInfo | null }) | null;
};

/** Tabela de onde vem cada item de nota */
type InvoiceTable = "appointments" | "gift_cards" | "client_packages" | "appointment_deposits";

/**
 * Um item de nota: um pagamento recebido. A nota segue o dinheiro: atendimento (o que a cliente
 * pagou além do vale e do sinal), sinal, venda de vale, crédito (pagou e ainda não agendou) ou pacote.
 */
export type InvoiceItem = {
  key: string;
  kind: "atendimento" | "sinal" | "vale" | "credito" | "pacote";
  table: InvoiceTable;
  id: string;
  clientId: string;
  clients: ClientInfo | null;
  title: string;
  date: string; // dia do pagamento ("2026-12-09T00:00:00")
  serviceDate: string | null; // dia do atendimento, quando é outro
  amount: number; // valor da nota
  price: number;
  giftAmount: number;
  giftCode: string | null;
  deposit: number; // sinal com nota própria, descontado do atendimento
  note: string | null; // linha extra ("restante R$ 245,00 a receber")
  method: string | null;
  invoice_status: InvoiceStatus | null;
  invoice_requested_at: string | null;
  invoice_number: string | null;
  invoice_url: string | null;
  invoice_issued_at: string | null;
  invoice_file: InvoiceFile | null;
};

type Tab = "pedir" | "pedidas" | "emitidas" | "todas";

const CLIENT_COLS = "name, whatsapp, cpf, address_cep, address_street, address_number, address_complement, address_district, address_city, address_state";
const FILE = `invoice_files(${INVOICE_FILE_COLS})`;
const SELECT = `*, clients(${CLIENT_COLS}), gift_cards(code), ${FILE}, appointment_deposits(id, amount, paid_at, invoice_status, invoice_number)`;
const GIFT_SELECT = `*, buyer:clients!gift_cards_buyer_id_fkey(${CLIENT_COLS}), ${FILE}`;
const PACKAGE_SELECT = `*, clients(${CLIENT_COLS}), ${FILE}`;
const DEPOSIT_SELECT = `*, ${FILE}, appointments(id, client_id, service_name, starts_at, status, price, gift_amount, paid, paid_at, clients(${CLIENT_COLS}))`;

const day = (d: string) => `${d.slice(0, 10)}T00:00:00`;

/** Atendimentos pagos (adiantado ou depois), pelo dia do pagamento. Sessão de pacote não tem nota (saiu na venda). */
function invoiceQuery(since: string) {
  return supabase.from("appointments").select(SELECT).eq("paid", true).neq("status", "cancelado").gte("paid_at", since);
}

/** O sinal tem nota própria? (uma nota por pagamento, ou já foi pedido/emitido) */
/**
 * O sinal tem nota própria? Sim se é uma nota por pagamento, se já foi pedido/emitido,
 * ou (uma nota ao quitar) se o mês do sinal acabou sem a cliente quitar naquele mês:
 * o sinal foi receita daquele mês e sai na nota dele.
 */
const depositSeparate = (
  d: Pick<DepositInfo, "invoice_status" | "paid_at"> | null | undefined,
  mode: Settings["deposit_invoice"],
  restPaidAt: string | null,
) => {
  if (!d) return false;
  if (mode === "separada" || d.invoice_status) return true;
  const month = d.paid_at.slice(0, 7);
  if (restPaidAt) return restPaidAt.slice(0, 7) !== month;
  return month < toDateInput(new Date()).slice(0, 7);
};

/** Atendimento: a nota é do que a cliente pagou além do vale (e do sinal, quando ele tem nota própria) */
function fromAppointment(a: InvoiceRow, mode: Settings["deposit_invoice"]): InvoiceItem {
  const price = Number(a.price);
  const giftAmount = a.gift_card_id ? Math.min(Number(a.gift_amount), price) : 0;
  const dep = Array.isArray(a.appointment_deposits) ? a.appointment_deposits[0] : a.appointment_deposits;
  const deposit = dep && depositSeparate(dep, mode, a.paid ? a.paid_at : null) ? Number(dep.amount) : 0;
  const diff = Math.max(0, price - giftAmount - deposit);
  const paidDay = a.paid_at ?? a.starts_at.slice(0, 10);
  return {
    key: a.id,
    kind: "atendimento",
    table: "appointments",
    id: a.id,
    clientId: a.client_id,
    clients: a.clients,
    title: a.service_name,
    date: day(paidDay),
    serviceDate: a.starts_at.slice(0, 10) !== paidDay ? a.starts_at : null,
    // Nota antiga de atendimento pago todo com vale (antes desta regra): mostra o preço
    amount: diff > 0 || !a.invoice_status ? diff : price,
    price,
    giftAmount: diff > 0 ? giftAmount : 0,
    giftCode: a.gift_cards?.code ?? null,
    deposit,
    note:
      deposit && dep
        ? `sinal de ${brl(deposit)} com nota à parte${dep.invoice_number ? ` (nº ${dep.invoice_number})` : ""}`
        : dep
          ? `inclui sinal de ${brl(dep.amount)} pago em ${fmt(`${dep.paid_at}T00:00:00`, "dd/MM")}`
          : null,
    method: a.payment_method ? APPOINTMENT_PAYMENT_LABEL[a.payment_method] : null,
    invoice_status: a.invoice_status,
    invoice_requested_at: a.invoice_requested_at,
    invoice_number: a.invoice_number,
    invoice_url: a.invoice_url,
    invoice_issued_at: a.invoice_issued_at,
    invoice_file: a.invoice_files,
  };
}

/** Sinal: parte paga antes do atendimento */
function fromDeposit(d: DepositRow): InvoiceItem {
  const a = d.appointments;
  const amount = Number(d.amount);
  const rest = a ? Math.max(0, Number(a.price) - Math.min(Number(a.gift_amount), Number(a.price)) - amount) : 0;
  return {
    key: `sinal:${d.id}`,
    kind: "sinal",
    table: "appointment_deposits",
    id: d.id,
    clientId: a?.client_id ?? "",
    clients: a?.clients ?? null,
    title: `Sinal · ${a?.service_name ?? "Atendimento"}`,
    date: day(d.paid_at),
    serviceDate: a?.starts_at ?? null,
    amount,
    price: amount,
    giftAmount: 0,
    giftCode: null,
    deposit: 0,
    note:
      a?.status === "cancelado"
        ? "atendimento cancelado"
        : rest > 0
          ? a?.paid
            ? `restante de ${brl(rest)} já pago`
            : `restante de ${brl(rest)} a receber`
          : null,
    method: PAYMENT_LABEL[d.payment_method],
    invoice_status: d.invoice_status,
    invoice_requested_at: d.invoice_requested_at,
    invoice_number: d.invoice_number,
    invoice_url: d.invoice_url,
    invoice_issued_at: d.invoice_issued_at,
    invoice_file: d.invoice_files,
  };
}

/** Venda de vale (ou crédito da própria cliente): nota no nome de quem pagou, pelo valor pago */
function fromGift(g: GiftRow): InvoiceItem {
  const desc = g.description === "Valor livre" ? "valor livre" : g.description;
  const credit = g.kind === "credito";
  return {
    key: `vale:${g.id}`,
    kind: credit ? "credito" : "vale",
    table: "gift_cards",
    id: g.id,
    clientId: g.buyer_id,
    clients: g.buyer,
    title: credit ? (g.service_ids?.length ? `Serviços pagos antes · ${desc}` : "Crédito para usar em atendimentos") : `Vale-presente · ${desc}`,
    date: day(g.paid_at),
    serviceDate: null,
    amount: Number(g.amount),
    price: Number(g.amount),
    giftAmount: 0,
    giftCode: g.code,
    deposit: 0,
    note: null,
    method: PAYMENT_LABEL[g.payment_method],
    invoice_status: g.invoice_status,
    invoice_requested_at: g.invoice_requested_at,
    invoice_number: g.invoice_number,
    invoice_url: g.invoice_url,
    invoice_issued_at: g.invoice_issued_at,
    invoice_file: g.invoice_files,
  };
}

/** Pacote: uma nota na venda, pelo valor total (as sessões não geram nota) */
function fromPackage(p: PackageRow): InvoiceItem {
  return {
    key: `pacote:${p.id}`,
    kind: "pacote",
    table: "client_packages",
    id: p.id,
    clientId: p.client_id,
    clients: p.clients,
    title: `Pacote ${p.sessions}× ${p.service_name}`,
    date: day(p.paid_at),
    serviceDate: null,
    amount: Number(p.price),
    price: Number(p.price),
    giftAmount: 0,
    giftCode: null,
    deposit: 0,
    note: null,
    method: PAYMENT_LABEL[p.payment_method],
    invoice_status: p.invoice_status,
    invoice_requested_at: p.invoice_requested_at,
    invoice_number: p.invoice_number,
    invoice_url: p.invoice_url,
    invoice_issued_at: p.invoice_issued_at,
    invoice_file: p.invoice_files,
  };
}

/** Todos os pagamentos com nota a controlar, desde a data escolhida (e as emitidas até `to`) */
async function loadInvoiceItems(since: string, mode: Settings["deposit_invoice"], done?: { from: string; to: string }) {
  const [open_, issued, gifts, packages, deposits] = await Promise.all([
    fetchAll<InvoiceRow>(() => invoiceQuery(since).or("invoice_status.is.null,invoice_status.eq.pedida").order("paid_at")),
    done && done.from <= done.to
      ? fetchAll<InvoiceRow>(() => invoiceQuery(done.from).lte("paid_at", done.to).in("invoice_status", ["emitida", "mes"]).order("paid_at"))
      : Promise.resolve([] as InvoiceRow[]),
    fetchAll<GiftRow>(() => supabase.from("gift_cards").select(GIFT_SELECT).gte("paid_at", since).order("paid_at")),
    fetchAll<PackageRow>(() => supabase.from("client_packages").select(PACKAGE_SELECT).gte("paid_at", since).gt("price", 0).order("paid_at")),
    fetchAll<DepositRow>(() => supabase.from("appointment_deposits").select(DEPOSIT_SELECT).gte("paid_at", since).order("paid_at")),
  ]);
  const appts = [...open_, ...issued]
    // Sessão de pacote: a nota saiu na venda do pacote (mostra só notas antigas já pedidas)
    .filter((a) => !a.package_id || a.invoice_status)
    .map((a) => fromAppointment(a, mode))
    // Atendimento pago todo com vale (ou vale + sinal) não tem nota própria
    .filter((i) => i.invoice_status || i.amount > 0);
  const deps = deposits
    // Uma nota só ao quitar: o sinal entra no total do atendimento (a não ser que o atendimento tenha sido cancelado)
    .filter((d) => depositSeparate(d, mode, d.appointments?.paid ? d.appointments.paid_at : null) || d.appointments?.status === "cancelado")
    .map(fromDeposit);
  return [...appts, ...deps, ...gifts.map(fromGift), ...packages.map(fromPackage)].sort((x, y) => x.date.localeCompare(y.date));
}

/** Quantos faltam pedir (para o bloco no Financeiro) */
export async function countInvoicesToRequest(since: string | null, mode: Settings["deposit_invoice"] = "separada") {
  if (!since) return { count: 0, total: 0 };
  const items = (await loadInvoiceItems(since, mode)).filter((i) => !i.invoice_status);
  return { count: items.length, total: items.reduce((s, i) => s + i.amount, 0) };
}

/** Um item no pedido ao contador: nome completo, CPF, endereço com CEP, serviço e valor */
function invoiceLine(a: InvoiceItem) {
  const c = a.clients;
  const address = c ? formatAddress(c) : "";
  const when = `pago em ${fmt(a.date, "dd/MM/yyyy")}${a.serviceDate ? `; atendimento em ${fmt(a.serviceDate, "dd/MM/yyyy")}` : ""}`;
  const parts = [
    a.giftAmount > 0 && `${brl(a.giftAmount)} pagos com vale-presente`,
    a.deposit > 0 && `${brl(a.deposit)} de sinal com nota à parte`,
  ].filter(Boolean);
  return [
    `Nome: ${c?.name ?? "Cliente"}`,
    `CPF: ${c?.cpf ? formatCpf(c.cpf) : "não informado"}`,
    `Endereço: ${address || "não informado"}`,
    `Serviço: ${a.title} (${when})`,
    `Valor: ${brl(a.amount)}${parts.length ? ` (atendimento de ${brl(a.price)}; ${parts.join("; ")})` : ""}`,
  ].join("\n");
}

const KIND_LABEL: Record<InvoiceItem["kind"], [string, string]> = {
  atendimento: ["atendimento", "atendimentos"],
  sinal: ["sinal", "sinais"],
  vale: ["vale", "vales"],
  credito: ["crédito", "créditos"],
  pacote: ["pacote", "pacotes"],
};

/** "3 atendimentos, 1 sinal e 1 vale" */
function countLabel(list: InvoiceItem[]) {
  const parts = (Object.keys(KIND_LABEL) as InvoiceItem["kind"][])
    .map((k) => {
      const n = list.filter((i) => i.kind === k).length;
      return n ? `${n} ${KIND_LABEL[k][n > 1 ? 1 : 0]}` : "";
    })
    .filter(Boolean);
  if (!parts.length) return "nenhum item";
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} e ${parts[parts.length - 1]}`;
}

/** Marca os itens de uma vez (cada um na sua tabela) */
async function updateItems(items: InvoiceItem[], patch: Record<string, string | null>) {
  const tables: InvoiceTable[] = ["appointments", "appointment_deposits", "gift_cards", "client_packages"];
  for (const t of tables) {
    const ids = items.filter((i) => i.table === t).map((i) => i.id);
    if (ids.length) await run(supabase.from(t).update(patch).in("id", ids));
  }
}

const monthOf = (a: { date: string }) => `${a.date.slice(0, 7)}-01`;
const monthName = (month: string) => fmt(`${month}T00:00:00`, "MMMM");
const monthLabel = (month: string) => cap(fmt(`${month}T00:00:00`, "MMMM 'de' yyyy"));

/** Período da lista e dos totais */
type PeriodKey = "mes" | "passado" | "3meses" | "ano" | "tudo" | "datas";
type KindFilter = "todos" | "atendimento" | "vale" | "pacote" | "mes";
type ExtraFilter = "todas" | "semcpf" | "comarquivo" | "semarquivo";
/** Em que pé está a nota de um item */
type Situation = "emitida" | "pedida" | "sem";

const PERIODS: [PeriodKey, string][] = [
  ["mes", "Este mês"],
  ["passado", "Mês passado"],
  ["3meses", "Últimos 3 meses"],
  ["ano", "Este ano"],
  ["tudo", "Tudo"],
];
const KINDS: [KindFilter, string][] = [
  ["todos", "Todos"],
  ["atendimento", "Atendimentos e sinais"],
  ["vale", "Vales e créditos"],
  ["pacote", "Pacotes"],
  ["mes", "Nota do mês"],
];
const EXTRAS: [ExtraFilter, string][] = [
  ["todas", "Todas"],
  ["semcpf", "Sem CPF"],
  ["comarquivo", "Com arquivo"],
  ["semarquivo", "Emitidas sem arquivo"],
];

function periodRange(p: PeriodKey, custom: { from: string; to: string }, since: string) {
  const now = new Date();
  const end = toDateInput(endOfMonth(now));
  switch (p) {
    case "mes":
      return { from: toDateInput(startOfMonth(now)), to: end };
    case "passado": {
      const prev = subMonths(startOfMonth(now), 1);
      return { from: toDateInput(prev), to: toDateInput(endOfMonth(prev)) };
    }
    case "3meses":
      return { from: toDateInput(subMonths(startOfMonth(now), 2)), to: end };
    case "ano":
      return { from: toDateInput(startOfYear(now)), to: toDateInput(endOfYear(now)) };
    case "tudo":
      return { from: since, to: end };
    case "datas":
      return custom.from <= custom.to ? custom : { from: custom.to, to: custom.from };
  }
}

/** Busca sem acento e sem diferença de maiúsculas */
const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Lê tudo, de 1000 em 1000 (limite de linhas por consulta) */
async function fetchAll<T>(make: () => { range: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }> }): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; ; i += 1000) {
    const chunk = await run<T[]>(make().range(i, i + 999));
    out.push(...chunk);
    if (chunk.length < 1000) return out;
  }
}

/** Página Financeiro → Notas fiscais: pedir ao contador, registrar a nota e enviar à cliente */
export default function Notas() {
  const toast = useToast();
  const { settings, refreshSettings } = useAppData();
  const since = settings.invoices_since ?? toDateInput(new Date());
  const [tab, setTab] = useState<Tab>("pedir");
  const [period, setPeriod] = useState<PeriodKey>("3meses");
  const [custom, setCustom] = useState(() => periodRange("3meses", { from: "", to: "" }, since));
  const [kind, setKind] = useState<KindFilter>("todos");
  const [extra, setExtra] = useState<ExtraFilter>("todas");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [issuing, setIssuing] = useState<InvoiceItem | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const [issuingMonth, setIssuingMonth] = useState<InvoiceMonth | null>(null);
  const [typingCpf, setTypingCpf] = useState<string | null>(null);
  const [cpf, setCpf] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const currentMonth = toDateInput(startOfMonth(new Date()));
  const range = periodRange(period, custom, since);
  // Antes de "Notas desde" não há nota a controlar
  const from = range.from > since ? range.from : since;
  const to = range.to;

  const mode = settings.deposit_invoice ?? "separada";
  const data = useLoad(async () => {
    // Sem nota e pedidas: todas (pedir e fechar o mês). Emitidas e nota do mês: só as do período.
    const [rows, months, cancelled] = await Promise.all([
      loadInvoiceItems(since, mode, { from, to }),
      run<InvoiceMonth[]>(supabase.from("invoice_months").select(`*, invoice_file:${FILE}`).order("month", { ascending: false }).limit(240)),
      // Cancelado depois de a nota ser pedida ou emitida: pedir o cancelamento ou manter como crédito
      run<InvoiceRow[]>(
        supabase.from("appointments").select(SELECT).eq("status", "cancelado").not("invoice_status", "is", null).is("invoice_cancel", null).order("starts_at"),
      ),
    ]);
    return { rows, months, cancelled: cancelled.map((a) => ({ row: a, item: fromAppointment(a, mode) })) };
  }, [since, from, to, mode]);

  const rows = useMemo(() => data.data?.rows ?? [], [data.data]);
  const months = useMemo(() => data.data?.months ?? [], [data.data]);
  const monthByKey = useMemo(() => new Map(months.map((m) => [m.month, m])), [months]);
  const closed = new Set(months.map((m) => m.month));

  /** Emitida, pedida ou sem nota (quem está na nota do mês segue a nota do mês) */
  const situation = (a: InvoiceItem): Situation =>
    a.invoice_status === "emitida"
      ? "emitida"
      : a.invoice_status === "mes"
        ? monthByKey.get(monthOf(a))?.status === "emitida" ? "emitida" : "pedida"
        : a.invoice_status === "pedida"
          ? "pedida"
          : "sem";
  const fileOf = (a: InvoiceItem) => (a.invoice_status === "mes" ? monthByKey.get(monthOf(a))?.invoice_file ?? null : a.invoice_file);
  const numberOf = (a: InvoiceItem) => (a.invoice_status === "mes" ? monthByKey.get(monthOf(a))?.invoice_number ?? null : a.invoice_number);

  // Meses que já passaram e ainda não foram fechados (o mais antigo primeiro), fora dos filtros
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

  // Filtros mudaram: volta para a primeira página
  useEffect(() => setPage(1), [tab, period, custom, kind, extra, search, pageSize]);

  const q = plain(search.trim());
  const filtered = useMemo(() => {
    return rows.filter((a) => {
      const day = a.date.slice(0, 10);
      if (day < from || day > to) return false;
      if (kind === "mes" ? a.invoice_status !== "mes" : kind !== "todos" && KIND_GROUP[a.kind] !== kind) return false;
      if (extra === "semcpf" && a.clients?.cpf) return false;
      if (extra === "comarquivo" && !fileOf(a)) return false;
      if (extra === "semarquivo" && (situation(a) !== "emitida" || fileOf(a))) return false;
      if (q && !plain(a.clients?.name ?? "").includes(q) && !(numberOf(a) ?? "").includes(q)) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, monthByKey, from, to, kind, extra, q]);

  /** Notas do mês no período e nos filtros (aparecem como cartão em Pedidas, Emitidas e Todas) */
  const monthCards = months.filter((m) => {
    const last = toDateInput(endOfMonth(new Date(`${m.month}T00:00:00`)));
    if (last < from || m.month > to) return false;
    if (kind !== "todos" && kind !== "mes") return false;
    if (extra === "semcpf") return false;
    if (extra === "comarquivo" && !m.invoice_file) return false;
    if (extra === "semarquivo" && (m.status !== "emitida" || m.invoice_file)) return false;
    if (q && !(m.invoice_number ?? "").includes(q) && !plain(`nota do mes ${monthName(m.month)}`).includes(q)) return false;
    return true;
  });

  // A pedir: mês atual e quem ficou fora de um mês já fechado
  const toRequest = filtered.filter((a) => !a.invoice_status && (monthOf(a) >= currentMonth || closed.has(monthOf(a))));
  const requested = filtered.filter((a) => a.invoice_status === "pedida").reverse();
  const issued = filtered.filter((a) => a.invoice_status === "emitida").reverse();
  const everything = [...filtered].reverse();
  const monthsRequested = monthCards.filter((m) => m.status === "pedida");
  const monthsIssued = monthCards.filter((m) => m.status === "emitida");

  const totals = useMemo(() => {
    const t = { total: 0, count: 0, emitida: 0, emitidaCount: 0, pedida: 0, pedidaCount: 0, sem: 0, semCount: 0 };
    for (const a of filtered) {
      const s = situation(a);
      t.total += a.amount;
      t.count++;
      t[s === "emitida" ? "emitida" : s === "pedida" ? "pedida" : "sem"] += a.amount;
      t[s === "emitida" ? "emitidaCount" : s === "pedida" ? "pedidaCount" : "semCount"]++;
    }
    return t;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, monthByKey]);

  /** Mês a mês do período */
  const byMonth = useMemo(() => {
    const map = new Map<string, { month: string; total: number; emitida: number; pedida: number; sem: number }>();
    for (const a of filtered) {
      const m = monthOf(a);
      const row = map.get(m) ?? { month: m, total: 0, emitida: 0, pedida: 0, sem: 0 };
      row.total += a.amount;
      row[situation(a)] += a.amount;
      map.set(m, row);
    }
    return [...map.values()].sort((a, b) => b.month.localeCompare(a.month));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, monthByKey]);

  const listRows = tab === "pedir" ? toRequest : tab === "pedidas" ? requested : tab === "emitidas" ? issued : everything;
  const listMonths = tab === "pedidas" ? monthsRequested : tab === "emitidas" ? monthsIssued : tab === "todas" ? monthCards : [];
  const pages = Math.max(1, Math.ceil(listRows.length / pageSize));
  const current = Math.min(page, pages);
  const pageRows = listRows.slice((current - 1) * pageSize, current * pageSize);

  const chosen = rows.filter((a) => !a.invoice_status && selected.has(a.key) && toRequest.includes(a));
  // Para o contador: o número dele ou, se preferir, escolher a conversa na hora (grupo)
  const accountant = settings.accountant_pick_chat ? null : settings.accountant_whatsapp;
  const accountantReady = settings.accountant_pick_chat || !!settings.accountant_whatsapp;
  const message = accountantMessage(chosen.map((a) => ({ line: invoiceLine(a), amount: a.amount })));
  const customized = kind !== "todos" || extra !== "todas";

  function toggle(id: string) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function choosePeriod(p: PeriodKey) {
    if (p === "datas") setCustom(range);
    setPeriod(p);
  }


  function download() {
    const items = [...filtered].reverse();
    if (!items.length) return toast("Nada para baixar neste filtro.");
    downloadInvoicesCsv(items, { situation, fileOf, numberOf, monthByKey }, `notas-fiscais_${from}_a_${to}.csv`);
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

  function openItem(a: InvoiceItem) {
    if (a.invoice_status === "mes") {
      const m = monthByKey.get(monthOf(a));
      if (m) setIssuingMonth(m);
    } else setIssuing(a);
  }

  const sendDisabled = !accountantReady || chosen.length === 0 || busy;

  const showSend = tab === "pedir" && toRequest.length > 0;
  const sendButton =
    sendDisabled ? (
      <Button className="w-full px-5" disabled>
        <Send className="h-4 w-4" />
        {!accountantReady ? "Falta o WhatsApp do contador" : "Escolha os atendimentos"}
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

  const closeBanners = toClose.map((c) => (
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
  ));

  const pagination = listRows.length > pageSize || pageSize !== 20 ? (
    <Pagination
      page={current}
      pageSize={pageSize}
      total={listRows.length}
      onPageChange={setPage}
      onPageSizeChange={setPageSize}
      itemLabel={listRows.length === 1 ? "item" : "itens"}
    />
  ) : null;

  const empty = {
    pedir: "Nenhuma nota para pedir neste período. Tudo em dia 🌿",
    pedidas: "Nenhuma nota esperando o contador neste período.",
    emitidas: "Nenhuma nota emitida neste período.",
    todas: "Nada neste período.",
  }[tab];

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

      {/* Filtros */}
      <div className="space-y-2.5">
        <div className="flex items-start gap-2">
          <div className="no-scrollbar -mx-4 flex min-w-0 flex-1 gap-1.5 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:px-0" role="radiogroup" aria-label="Período">
            {[...PERIODS, ["datas", "Escolher datas"] as [PeriodKey, string]].map(([p, label]) => (
              <FilterChip key={p} on={period === p} onClick={() => choosePeriod(p)}>
                {p === "datas" && <CalendarDays className="h-3.5 w-3.5" />}
                {label}
              </FilterChip>
            ))}
          </div>
          <Button variant="outline" size="sm" className="hidden shrink-0 md:inline-flex" onClick={download}>
            <Download className="h-4 w-4" /> Baixar planilha
          </Button>
        </div>
        {period === "datas" && <DateRange value={custom} onChange={setCustom} className="md:max-w-md" />}
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" placeholder="Cliente ou nº da nota" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-10" aria-label="Buscar cliente ou número da nota" />
          </div>
          <Popover
            className="w-64"
            trigger={({ open, toggle }) => (
              <button
                type="button"
                onClick={toggle}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label="Filtrar"
                title="Filtrar"
                className={cx(
                  "relative grid h-11 w-11 shrink-0 place-items-center rounded-xl border transition-colors",
                  customized || open ? "border-primary bg-primary/10 text-primary" : "border-input bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                <SlidersHorizontal className="h-[18px] w-[18px]" />
                {customized && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-primary" aria-hidden="true" />}
              </button>
            )}
          >
            {(close) => (
              <div role="menu">
                <MenuSection title="Tipo">
                  {KINDS.map(([v, label]) => (
                    <MenuOption key={v} selected={kind === v} onSelect={() => { setKind(v); close(); }}>
                      {kind === v && <Check className="mr-1.5 inline h-3.5 w-3.5" />}
                      {label}
                    </MenuOption>
                  ))}
                </MenuSection>
                <div className="mx-2 my-1.5 border-t border-border" />
                <MenuSection title="Situação">
                  {EXTRAS.map(([v, label]) => (
                    <MenuOption key={v} selected={extra === v} onSelect={() => { setExtra(v); close(); }}>
                      {extra === v && <Check className="mr-1.5 inline h-3.5 w-3.5" />}
                      {label}
                    </MenuOption>
                  ))}
                </MenuSection>
              </div>
            )}
          </Popover>
        </div>
        {customized && (
          <p className="text-sm text-muted-foreground">
            Mostrando{" "}
            <strong className="font-medium text-foreground">
              {[kind !== "todos" && KINDS.find(([v]) => v === kind)?.[1], extra !== "todas" && EXTRAS.find(([v]) => v === extra)?.[1]].filter(Boolean).join(" · ")}
            </strong>
            <button type="button" onClick={() => { setKind("todos"); setExtra("todas"); }} className="ml-2 font-medium text-primary underline-offset-2 hover:underline">
              Limpar
            </button>
          </p>
        )}
      </div>

      {data.error ? (
        <ErrorBox message={data.error} onRetry={data.reload} />
      ) : !data.data ? (
        <Spinner />
      ) : (
        <>
          <Totals {...totals} from={from} to={to} />

          <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-6">
            <section className={cx("min-w-0 space-y-4 transition-opacity", data.loading && "opacity-60")}>
              {data.data.cancelled.length > 0 && (
                <CancelledInvoices list={data.data.cancelled} accountant={accountant} accountantReady={accountantReady} onDone={data.reload} />
              )}
              {closeBanners.length > 0 && <div className="space-y-3 lg:hidden">{closeBanners}</div>}
              <div>
                <div>
                  <Segmented
                    value={tab}
                    onChange={setTab}
                    options={[
                      { value: "pedir", label: <TabLabel label="A pedir" count={toRequest.length} /> },
                      { value: "pedidas", label: <TabLabel label="Pedidas" count={requested.length + monthsRequested.length} /> },
                      { value: "emitidas", label: <TabLabel label="Emitidas" count={issued.length + monthsIssued.length} /> },
                      { value: "todas", label: "Todas" },
                    ]}
                  />
                </div>
              </div>
              {showSend && (
                <div className="hidden items-center justify-between gap-3 md:flex">
                  <p className="text-sm text-muted-foreground">
                    {chosen.length} de {toRequest.length} marcada{toRequest.length > 1 ? "s" : ""} · {brl(chosen.reduce((t, a) => t + a.amount, 0))}
                  </p>
                  <div className="shrink-0">{sendButton}</div>
                </div>
              )}

              {tab === "pedidas" && listRows.length + listMonths.length > 0 && (
                <p className="text-sm text-muted-foreground">Quando o contador mandar a nota, toque nela para registrar o número.</p>
              )}
              {current === 1 && <MonthList months={listMonths} onOpen={setIssuingMonth} />}

              {listRows.length + listMonths.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>
              ) : tab === "pedir" ? (
                <div className="overflow-hidden rounded-2xl border border-border/80">
                  <ul className="divide-y divide-border/70">
                  {pageRows.map((a) => {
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
                              <KindTag kind={a.kind} />
                            </span>
                            <span className="block text-sm text-muted-foreground">
                              {a.title} · {a.serviceDate ? "pago " : ""}{fmt(a.date, "dd/MM")}
                              {a.method && ` · ${a.method}`}
                            </span>
                            <ItemDetails item={a} />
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
                  {pagination && <div className="border-t border-border/70">{pagination}</div>}
                </div>
              ) : listRows.length > 0 ? (
                <DataList
                  rows={pageRows}
                  rowKey={(a) => a.key}
                  columns={itemColumns(situation, numberOf, fileOf)}
                  mobile={(a) => <ItemRow item={a} situation={situation(a)} number={numberOf(a)} file={fileOf(a)} />}
                  onRowClick={openItem}
                  footer={pagination}
                />
              ) : null}

              {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
            </section>

            <aside className="space-y-4 lg:sticky lg:top-6">
              {closeBanners.length > 0 && <div className="hidden space-y-3 lg:block">{closeBanners}</div>}
              <MonthTable rows={byMonth} />
              <AccountantCard since={since} accountant={accountant} pickChat={settings.accountant_pick_chat} company={settings.month_invoice_name} onEdit={() => setSettingsOpen(true)} />
              <Button variant="outline" className="w-full md:hidden" onClick={download}>
                <Download className="h-4 w-4" /> Baixar planilha do período
              </Button>
            </aside>
          </div>
        </>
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
        accountant={settings.accountant_whatsapp}
        pickChat={settings.accountant_pick_chat}
        depositMode={mode}
        company={settings.month_invoice_name}
        onSaved={refreshSettings}
      />

      <CloseMonthSheet
        month={closing}
        rows={closingRows}
        company={settings.month_invoice_name}
        accountant={accountant}
        accountantReady={accountantReady}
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

function TabLabel({ label, count }: { label: string; count: number }) {
  return (
    <span className="whitespace-nowrap">
      {label}
      {count > 0 && <span className="ml-1 text-xs tabular-nums opacity-70">{count}</span>}
    </span>
  );
}

function FilterChip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={cx(
        "inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-sm transition-colors",
        on ? "border-primary bg-primary font-medium text-primary-foreground" : "border-border bg-card text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function DateRange({ value, onChange, className }: { value: { from: string; to: string }; onChange: (v: { from: string; to: string }) => void; className?: string }) {
  return (
    <div className={cx("grid grid-cols-2 gap-2", className)}>
      <Field label="De">
        <Input type="date" value={value.from} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} />
      </Field>
      <Field label="Até">
        <Input type="date" value={value.to} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} />
      </Field>
    </div>
  );
}

/** Totais do período: faturado, com nota, pedidas e sem nota */
function Totals({
  total,
  count,
  emitida,
  emitidaCount,
  pedida,
  pedidaCount,
  sem,
  semCount,
  from,
  to,
}: {
  total: number;
  count: number;
  emitida: number;
  emitidaCount: number;
  pedida: number;
  pedidaCount: number;
  sem: number;
  semCount: number;
  from: string;
  to: string;
}) {
  const pct = (v: number) => (total > 0 ? `${(v / total) * 100}%` : "0%");
  const n = (v: number, one: string, many: string) => `${v} ${v === 1 ? one : many}`;
  const cards = [
    { label: "Faturado", value: total, hint: n(count, "item", "itens"), dot: null },
    { label: "Com nota", value: emitida, hint: n(emitidaCount, "item", "itens"), dot: "bg-primary" },
    { label: "Pedidas", value: pedida, hint: pedidaCount ? `${pedidaCount} esperando o contador` : "nenhuma", dot: "bg-ochre" },
    { label: "Sem nota", value: sem, hint: semCount ? n(semCount, "a pedir", "a pedir") : "tudo pedido", dot: "bg-sand" },
  ];
  return (
    <div className="mt-4">
      <p className="mb-2 text-xs text-muted-foreground">
        {fmt(`${from}T00:00:00`, "dd/MM/yyyy")} a {fmt(`${to}T00:00:00`, "dd/MM/yyyy")}
      </p>
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className="rounded-2xl border border-border/80 bg-card px-3.5 py-3">
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {c.dot && <i className={cx("inline-block h-2 w-2 rounded-full", c.dot)} />}
              {c.label}
            </p>
            <p className="mt-0.5 whitespace-nowrap font-serif text-2xl tabular-nums">{brl(c.value)}</p>
            <p className="text-xs text-muted-foreground">{c.hint}</p>
          </div>
        ))}
      </div>
      <div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <i className="block bg-primary" style={{ width: pct(emitida) }} />
        <i className="block bg-ochre" style={{ width: pct(pedida) }} />
        <i className="block bg-sand" style={{ width: pct(sem) }} />
      </div>
    </div>
  );
}

/** Mês a mês do período: total, com nota, pedidas e sem nota */
function MonthTable({ rows }: { rows: { month: string; total: number; emitida: number; pedida: number; sem: number }[] }) {
  if (!rows.length) return null;
  const sum = (k: "total" | "emitida" | "pedida" | "sem") => rows.reduce((s, r) => s + r[k], 0);
  const cell = "px-1.5 py-2 text-right tabular-nums";
  const money = (v: number) => (v ? Math.round(v).toLocaleString("pt-BR") : "—");
  return (
    <div>
      <p className="mb-2 text-sm"><span className="font-medium">Mês a mês</span> <span className="text-muted-foreground">· em R$</span></p>
      <div className="overflow-hidden rounded-2xl border border-border/80 bg-card">
        <table className="w-full whitespace-nowrap text-xs">
          <thead className="text-[0.65rem] uppercase tracking-[0.1em] text-muted-foreground">
            <tr>
              <th className="py-2 pl-3.5 pr-1.5 text-left font-medium">Mês</th>
              <th className={cx(cell, "font-medium")}>Total</th>
              <th className={cx(cell, "font-medium")}>C/ nota</th>
              <th className={cx(cell, "font-medium")}>Pedidas</th>
              <th className={cx(cell, "pr-3.5 font-medium")}>S/ nota</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/70 border-t border-border/70">
            {rows.map((r) => (
              <tr key={r.month}>
                <td className="whitespace-nowrap py-2 pl-3.5 pr-1.5">{cap(fmt(`${r.month}T00:00:00`, "MMM/yy"))}</td>
                <td className={cell}>{money(r.total)}</td>
                <td className={cell}>{money(r.emitida)}</td>
                <td className={cell}>{money(r.pedida)}</td>
                <td className={cx(cell, "pr-3.5", r.sem > 0 && "font-medium text-ochre")}>{money(r.sem)}</td>
              </tr>
            ))}
            {rows.length > 1 && (
              <tr className="font-semibold">
                <td className="py-2 pl-3.5 pr-1.5">Total</td>
                <td className={cell}>{money(sum("total"))}</td>
                <td className={cell}>{money(sum("emitida"))}</td>
                <td className={cell}>{money(sum("pedida"))}</td>
                <td className={cx(cell, "pr-3.5")}>{money(sum("sem"))}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const SITUATION_PILL: Record<Situation | "mes", { label: string; className: string }> = {
  emitida: { label: "Emitida", className: "bg-primary/15 text-primary" },
  pedida: { label: "Pedida", className: "bg-ochre/15 text-ochre" },
  sem: { label: "Sem nota", className: "bg-muted text-muted-foreground" },
  mes: { label: "Nota do mês", className: "bg-taupe/15 text-taupe" },
};

/** Selo e detalhe da nota: "Emitida · nº 31 · 09/12" */
function NoteStatus({ item, situation, number, file }: { item: InvoiceItem; situation: Situation; number: string | null; file: InvoiceFile | null }) {
  const pill = SITUATION_PILL[item.invoice_status === "mes" ? "mes" : situation];
  const detail =
    item.invoice_status === "mes"
      ? situation === "emitida"
        ? number ? `nº ${number}` : ""
        : "pedida"
      : situation === "emitida"
        ? [number && `nº ${number}`, item.invoice_issued_at && fmt(`${item.invoice_issued_at}T00:00:00`, "dd/MM")].filter(Boolean).join(" · ")
        : situation === "pedida"
          ? item.invoice_requested_at ? `pedida ${fmt(`${item.invoice_requested_at}T00:00:00`, "dd/MM")}` : ""
          : !item.clients?.cpf ? "sem CPF" : "";
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs">
      <span className={cx("shrink-0 rounded-full px-2 py-0.5 font-medium", pill.className)}>{pill.label}</span>
      {file && <Paperclip className="h-3 w-3 shrink-0 text-primary" aria-label="Com arquivo" />}
      {detail && <span className="truncate text-muted-foreground">{detail}</span>}
    </span>
  );
}

function itemColumns(
  situation: (a: InvoiceItem) => Situation,
  numberOf: (a: InvoiceItem) => string | null,
  fileOf: (a: InvoiceItem) => InvoiceFile | null,
): DataColumn<InvoiceItem>[] {
  return [
    { key: "data", header: "Data", width: "4.5rem", cell: (a) => <span className="tabular-nums">{fmt(a.date, "dd/MM/yy")}</span> },
    {
      key: "cliente",
      header: "Cliente · serviço",
      width: "minmax(0,1fr)",
      cell: (a) => (
        <>
          <span className="block truncate font-medium">
            {a.clients?.name ?? "Cliente"}
            <KindTag kind={a.kind} />
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {a.title}
            {a.serviceDate && ` · atendimento ${fmt(a.serviceDate, "dd/MM")}`}
          </span>
        </>
      ),
    },
    { key: "valor", header: <span className="block text-right">Valor</span>, width: "6.5rem", cell: (a) => <span className="block text-right tabular-nums">{brl(a.amount)}</span> },
    { key: "nota", header: "Nota", width: "minmax(11rem,0.8fr)", cell: (a) => <NoteStatus item={a} situation={situation(a)} number={numberOf(a)} file={fileOf(a)} /> },
  ];
}

/** Linha no celular */
function ItemRow({ item: a, situation, number, file }: { item: InvoiceItem; situation: Situation; number: string | null; file: InvoiceFile | null }) {
  return (
    <span className="flex items-start gap-3">
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          {a.clients?.name ?? "Cliente"}
          <KindTag kind={a.kind} />
        </span>
        <span className="block truncate text-sm text-muted-foreground">
          {a.title} · {a.serviceDate ? "pago " : ""}{fmt(a.date, "dd/MM")}
        </span>
        {a.serviceDate && <span className="block text-xs text-muted-foreground">atendimento em {fmt(a.serviceDate, "dd/MM/yy")}</span>}
        <span className="mt-1 block">
          <NoteStatus item={a} situation={situation} number={number} file={file} />
        </span>
      </span>
      <span className="shrink-0 tabular-nums">{brl(a.amount)}</span>
    </span>
  );
}

/** Planilha (CSV com ; e vírgula decimal, abre direto no Excel e no Google Planilhas) */
function downloadInvoicesCsv(
  items: InvoiceItem[],
  { situation, fileOf, numberOf, monthByKey }: {
    situation: (a: InvoiceItem) => Situation;
    fileOf: (a: InvoiceItem) => InvoiceFile | null;
    numberOf: (a: InvoiceItem) => string | null;
    monthByKey: Map<string, InvoiceMonth>;
  },
  filename: string,
) {
  const day = (d: string | null | undefined) => (d ? fmt(`${d.slice(0, 10)}T00:00:00`, "dd/MM/yyyy") : "");
  const cell = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const head = ["Pago em", "Tipo", "Cliente", "CPF", "Serviço", "Valor", "Situação", "Nº da nota", "Emitida em", "Pedida em", "Arquivo"];
  const lines = items.map((a) => {
    const s = situation(a);
    const month = a.invoice_status === "mes" ? monthByKey.get(monthOf(a)) : undefined;
    return [
      day(a.date),
      a.invoice_status === "mes" ? "Nota do mês" : cap(KIND_LABEL[a.kind][0]),
      a.clients?.name ?? "",
      a.clients?.cpf ? formatCpf(a.clients.cpf) : "",
      a.title,
      a.amount.toFixed(2).replace(".", ","),
      s === "emitida" ? "Emitida" : s === "pedida" ? "Pedida" : "Sem nota",
      numberOf(a) ?? "",
      day(month ? month.issued_at : a.invoice_issued_at),
      day(month ? month.requested_at : a.invoice_requested_at),
      fileOf(a) ? "sim" : "",
    ].map(cell).join(";");
  });
  const blob = new Blob([`﻿${[head.join(";"), ...lines].join("\r\n")}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  accountantReady,
  onClose,
  onClosed,
}: {
  month: string | null;
  rows: InvoiceItem[];
  company: string;
  accountant: string | null;
  accountantReady: boolean;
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
          p_ids: chosen.filter((a) => a.table === "appointments").map((a) => a.id),
          p_gift_ids: chosen.filter((a) => a.table === "gift_cards").map((a) => a.id),
          p_package_ids: chosen.filter((a) => a.table === "client_packages").map((a) => a.id),
          p_deposit_ids: chosen.filter((a) => a.table === "appointment_deposits").map((a) => a.id),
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
        !accountantReady || !chosen.length ? (
          <Button className="w-full" disabled>
            <Send className="h-4 w-4" /> {!accountantReady ? "Falta o WhatsApp do contador" : "Escolha os atendimentos"}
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
                        <KindTag kind={a.kind} />
                      </span>
                      <span className="block text-sm text-muted-foreground">
                        {a.title} · {a.serviceDate ? "pago " : ""}{fmt(a.date, "dd/MM")}
                      </span>
                      <ItemDetails item={a} />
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

/** Atendimento cancelado com nota pedida ou emitida: pedir o cancelamento ao contador ou manter (o valor vira crédito) */
function CancelledInvoices({
  list,
  accountant,
  accountantReady,
  onDone,
}: {
  list: { row: InvoiceRow; item: InvoiceItem }[];
  accountant: string | null;
  accountantReady: boolean;
  onDone: () => Promise<void>;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);

  async function mark(row: InvoiceRow, value: "pedido" | "mantida") {
    setBusy(row.id);
    try {
      await run(supabase.from("appointments").update({ invoice_cancel: value }).eq("id", row.id));
      await onDone();
    } catch (err) {
      toast(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  async function keep({ row, item }: { row: InvoiceRow; item: InvoiceItem }) {
    const name = row.clients?.name ?? "a cliente";
    const ok = await confirm({
      title: "Manter a nota?",
      message: `O valor de ${brl(item.amount)} vira crédito de ${name} para usar em outro atendimento, com a mesma nota${row.invoice_number ? ` (nº ${row.invoice_number})` : ""}.`,
      confirmLabel: "Manter como crédito",
      tone: "default",
    });
    if (!ok) return;
    setBusy(row.id);
    try {
      const today = toDateInput(new Date());
      const method = row.payment_method && ["pix", "credito", "debito", "dinheiro"].includes(row.payment_method) ? row.payment_method : "pix";
      await run(
        supabase.from("gift_cards").insert({
          kind: "credito",
          buyer_id: row.client_id,
          recipient_id: row.client_id,
          recipient_name: row.clients?.name ?? null,
          description: "Crédito",
          amount: item.amount,
          paid_at: row.paid_at ?? today,
          payment_method: method,
          gift_date: today,
          expires_at: toDateInput(addMonths(new Date(), 12)),
          notes: `Atendimento cancelado: ${row.service_name} de ${fmt(row.starts_at, "dd/MM/yyyy")}`,
          invoice_status: row.invoice_status,
          invoice_month: row.invoice_month,
          invoice_requested_at: row.invoice_requested_at,
          invoice_number: row.invoice_number,
          invoice_url: row.invoice_url,
          invoice_issued_at: row.invoice_issued_at,
          invoice_file_id: row.invoice_file_id,
        }),
      );
      await run(supabase.from("appointments").update({ invoice_cancel: "mantida", invoice_file_id: null }).eq("id", row.id));
      toast(`${brl(item.amount)} de crédito para ${name.split(" ")[0]}.`);
      await onDone();
    } catch (err) {
      toast(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      {list.map(({ row, item }) => {
        const msg = invoiceCancelMessage(row.clients?.name ?? "Cliente", row.service_name, row.starts_at, row.invoice_number, brl(item.amount));
        const link = "font-medium text-primary underline-offset-2 hover:underline disabled:opacity-50";
        return (
          <div key={row.id} className="rounded-2xl border border-ochre/40 bg-ochre/10 px-4 py-3.5 text-sm" role="alert">
            <p className="font-medium">Atendimento cancelado com nota {row.invoice_status === "pedida" ? "pedida" : "emitida"}</p>
            <p className="mt-0.5 text-muted-foreground">
              {row.clients?.name ?? "Cliente"} · {row.service_name} ({fmt(row.starts_at, "dd/MM")})
              {row.invoice_number ? ` · nota nº ${row.invoice_number}` : ""} de {brl(item.amount)}. Peça ao contador o cancelamento da nota ou
              mantenha o valor como crédito da cliente.
            </p>
            <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              {accountantReady ? (
                <a href={waLink(accountant, msg)} target="_blank" rel="noopener noreferrer" onClick={() => mark(row, "pedido")} className={link}>
                  Pedir cancelamento
                </a>
              ) : (
                <button type="button" className={link} disabled={busy === row.id} onClick={() => mark(row, "pedido")}>
                  Já pedi o cancelamento
                </button>
              )}
              <button type="button" className={link} disabled={busy === row.id} onClick={() => keep({ row, item })}>
                Manter (virou crédito)
              </button>
            </p>
          </div>
        );
      })}
    </div>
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

  const owner: InvoiceFileOwner | null = row ? { table: row.table, id: row.id } : null;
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
                    : row!.kind === "atendimento"
                      ? invoiceToClientMessage(row!.clients!.name, row!.serviceDate ?? row!.date, clientLink)
                      : invoicePaymentToClientMessage(row!.clients!.name, row!.date, clientLink),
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
              itemLabel={ITEM_LABEL[row.kind]}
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
function AccountantCard({
  since,
  accountant,
  pickChat,
  company,
  onEdit,
}: {
  since: string;
  accountant: string | null;
  pickChat: boolean;
  company: string;
  onEdit: () => void;
}) {
  if (!accountant && !pickChat) {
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
        {pickChat ? "Conversa escolhida na hora" : phone(accountant ?? "")} · desde {fmt(`${since}T00:00:00`, "dd/MM/yyyy")}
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
  pickChat,
  depositMode,
  company,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  since: string;
  accountant: string | null;
  pickChat: boolean;
  depositMode: Settings["deposit_invoice"];
  company: string;
  onSaved: () => Promise<void>;
}) {
  const toast = useToast();
  const [pick, setPick] = useState(pickChat);
  const [deposit, setDeposit] = useState(depositMode);
  const [whats, setWhats] = useState("");
  const [from, setFrom] = useState(since);
  const [name, setName] = useState(company);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPick(pickChat);
    setDeposit(depositMode);
    setWhats(formatBrPhone(accountant ?? ""));
    setFrom(since);
    setName(company);
    setError(null);
  }, [open, accountant, pickChat, depositMode, since, company]);

  async function save() {
    if (!pick && whats && !isValidBrPhone(whats)) return setError("Confira o WhatsApp: DDD + celular, como (83) 99999-0000.");
    if (!from) return setError("Escolha a data.");
    if (name.trim().length < 2) return setError("Digite o nome que vai na nota do mês.");
    setSaving(true);
    setError(null);
    try {
      await run(
        supabase
          .from("settings")
          .update({ deposit_invoice: deposit, accountant_pick_chat: pick, accountant_whatsapp: whats && isValidBrPhone(whats) ? brPhoneDigits(whats) : null, invoices_since: from, month_invoice_name: name.trim() })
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
        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground/80">Enviar o pedido das notas</p>
          <Segmented
            value={pick ? "escolher" : "numero"}
            onChange={(v) => setPick(v === "escolher")}
            options={[
              { value: "numero", label: "Para o contador" },
              { value: "escolher", label: "Escolher na hora" },
            ]}
          />
          <p className="mt-1.5 text-sm text-muted-foreground">
            {pick
              ? "O WhatsApp abre com a mensagem pronta e você escolhe a conversa, por exemplo o grupo com o contador."
              : "O WhatsApp abre direto na conversa com o contador."}
          </p>
        </div>
        {!pick && (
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
        )}
        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground/80">Quando tem sinal</p>
          <div className="space-y-2" role="radiogroup" aria-label="Quando tem sinal">
            {(
              [
                ["separada", "Uma nota por pagamento", "Sinal e restante saem em notas separadas, cada uma no mês em que foi paga."],
                ["quitar", "Uma nota quando quitar", "O sinal espera; a nota sai pelo valor total quando a cliente pagar o restante."],
              ] as const
            ).map(([v, title, hint]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={deposit === v}
                onClick={() => setDeposit(v)}
                className={cx(
                  "block w-full rounded-xl border px-3.5 py-2.5 text-left text-sm transition-colors",
                  deposit === v ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border bg-card hover:bg-muted/50",
                )}
              >
                <span className="block font-medium">{title}</span>
                <span className="block text-xs text-muted-foreground">{hint}</span>
              </button>
            ))}
          </div>
        </div>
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

const KIND_GROUP: Record<InvoiceItem["kind"], Exclude<KindFilter, "todos" | "mes">> = {
  atendimento: "atendimento",
  sinal: "atendimento",
  vale: "vale",
  credito: "vale",
  pacote: "pacote",
};

const ITEM_LABEL: Record<InvoiceItem["kind"], string> = {
  atendimento: "deste atendimento",
  sinal: "deste sinal",
  vale: "desta venda de vale",
  credito: "deste crédito",
  pacote: "deste pacote",
};

const KIND_TAG: Partial<Record<InvoiceItem["kind"], { label: string; className: string }>> = {
  sinal: { label: "sinal", className: "bg-primary/15 text-primary" },
  vale: { label: "vale", className: "bg-ochre/15 text-ochre" },
  credito: { label: "crédito", className: "bg-ochre/15 text-ochre" },
  pacote: { label: "pacote", className: "bg-taupe/15 text-taupe" },
};

function KindTag({ kind }: { kind: InvoiceItem["kind"] }) {
  const tag = KIND_TAG[kind];
  if (!tag) return null;
  return <span className={cx("ml-1.5 inline-block rounded-full px-1.5 py-px align-[1px] text-[0.68rem] font-medium", tag.className)}>{tag.label}</span>;
}

/** Linhas extras do item: dia do atendimento, vale usado, sinal */
function ItemDetails({ item: a }: { item: InvoiceItem }) {
  return (
    <>
      {a.serviceDate && (
        <span className="block text-xs text-muted-foreground">
          {a.kind === "atendimento" ? "pago adiantado · " : ""}atendimento em {fmt(a.serviceDate, "dd/MM/yy")}
        </span>
      )}
      {a.giftAmount > 0 && (
        <span className="block text-xs text-muted-foreground">
          {brl(a.price)} − {brl(a.giftAmount)} do vale{a.giftCode ? ` ${a.giftCode}` : ""}
        </span>
      )}
      {a.note && <span className="block text-xs text-muted-foreground">{a.note}</span>}
    </>
  );
}
