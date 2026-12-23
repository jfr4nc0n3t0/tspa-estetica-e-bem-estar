import { useCallback, useEffect, useRef, useState } from "react";
import { subDays } from "date-fns";
import { AlertTriangle, Cake, CalendarPlus, Check, Eye, Gift, MessageCircle, Package, Paperclip, Plus, Search, SlidersHorizontal, Star, Wallet } from "lucide-react";
import { useLocation, useSearch } from "wouter";
import { DataList, type DataColumn } from "../components/DataList";
import { Pagination } from "../components/Pagination";
import { MenuOption, MenuSection, Popover } from "../components/Popover";
import { useSchedule } from "../components/ScheduleProvider";
import { Sheet } from "../components/Sheet";
import { useConfirm } from "../components/Confirm";
import { useToast } from "../components/Toast";
import { Badge, Button, Empty, ErrorBox, Field, Input, PageHeader, Segmented, Select, Spinner, Switch, Textarea, cx } from "../components/ui";
import { useClientDuplicate } from "../lib/clientDuplicate";
import { friendlyError } from "../lib/errors";
import { brl, brlRound, cpfDigits, fmt, formatCep, formatCpf, isValidCpf, maskCpf, nameKey, normalize, phone, phoneKey, plural, toDateInput } from "../lib/format";
import { useLoad } from "../lib/hooks";
import { INVOICE_FILE_COLS, openInvoiceFile } from "../lib/invoiceFiles";
import { run, supabase } from "../lib/supabase";
import { GIFT_STATE_LABEL, PACKAGE_STATE_LABEL, PAYMENT_LABEL, PRESSURE_LABEL, STATUS_LABEL, type Appointment, type ClientOverview, type ClientRow, type GiftCardUsage, type InvoiceFile, type PackageUsage, type Pressure } from "../lib/types";
import { birthdayMessage, birthdayMonthMessage, clientMessage, giftCardMessage, reviewMessage, waLink } from "../lib/whatsapp";
import { GiftCardSheet } from "./GiftCardSheet";
import { giftUnscheduled, giftUserId } from "../lib/giftCards";
import { PackageSheet } from "./PackageSheet";
import { PrepaySheet } from "./PrepaySheet";
import { PaidList, loadPaidUnscheduled } from "./Pagos";

/** Regras dos filtros (as mesmas da view client_overview no banco) */
const LOYAL_VISITS = 3;
const LAPSED_DAYS = 60;
const NEW_DAYS = 30;
const DEFAULT_PAGE_SIZE = 20;

type Filter = "todas" | "recorrentes" | "sumidas" | "novas" | "nunca" | "repetidas" | "pagou";
type Sort = "nome" | "recentes" | "visitas" | "valor" | "sumidas";

const SORT_LABEL: Record<Sort, string> = {
  nome: "Nome (A–Z)",
  recentes: "Visita mais recente",
  visitas: "Mais visitas",
  valor: "Maior valor gasto",
  sumidas: "Há mais tempo sem vir",
};

/** Aniversário hoje (quem nasceu em 29/02 comemora em 28/02 nos anos que não são bissextos). */
function birthdayToday(birthday: string | null) {
  if (!birthday) return false;
  const now = new Date();
  const month = Number(birthday.slice(5, 7));
  let day = Number(birthday.slice(8, 10));
  const leap = new Date(now.getFullYear(), 1, 29).getMonth() === 1;
  if (month === 2 && day === 29 && !leap) day = 28;
  return month === now.getMonth() + 1 && day === now.getDate();
}

function birthdayThisMonth(birthday: string | null) {
  return Boolean(birthday) && Number(birthday!.slice(5, 7)) === new Date().getMonth() + 1;
}

/** 0 → "hoje", 12 → "há 12 dias", 75 → "há 2 meses" */
function daysAgo(days: number | null) {
  if (days === null) return "";
  if (days <= 0) return "hoje";
  if (days === 1) return "ontem";
  if (days < 30) return `há ${days} dias`;
  if (days < 365) {
    const m = Math.floor(days / 30);
    return m === 1 ? "há 1 mês" : `há ${m} meses`;
  }
  const y = Math.floor(days / 365);
  return y === 1 ? "há 1 ano" : `há ${y} anos`;
}

const isLapsed = (c: ClientRow) => c.days_since_last !== null && c.days_since_last > LAPSED_DAYS && !c.next_visit;
const isNew = (c: ClientRow) => Date.parse(c.created_at) >= subDays(new Date(), NEW_DAYS).getTime();

/** Monta a consulta paginada da lista conforme busca, filtro e ordem. */
function listQuery(filter: Filter, sort: Sort, search: string) {
  let q = supabase.from("client_list").select("*", { count: "exact" });

  switch (filter) {
    case "recorrentes": q = q.gte("visits", LOYAL_VISITS); break;
    case "sumidas": q = q.gt("days_since_last", LAPSED_DAYS).is("next_visit", null); break;
    case "novas": q = q.gte("created_at", subDays(new Date(), NEW_DAYS).toISOString()); break;
    case "nunca": q = q.eq("visits", 0); break;
    case "repetidas": q = q.eq("has_duplicate", true); break;
  }

  // Busca sem acento por nome, ou por parte do WhatsApp
  const term = normalize(search).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (term) {
    const parts = [`name_key.ilike.*${term.split(" ").join("*")}*`];
    const digits = term.replace(/\D/g, "");
    if (digits.length >= 3) parts.push(`whatsapp.ilike.*${digits}*`);
    q = q.or(parts.join(","));
  }

  switch (sort) {
    case "recentes": q = q.order("last_visit", { ascending: false, nullsFirst: false }); break;
    case "visitas": q = q.order("visits", { ascending: false }).order("total_spent", { ascending: false }); break;
    case "valor": q = q.order("total_spent", { ascending: false }); break;
    case "sumidas": q = q.order("days_since_last", { ascending: false, nullsFirst: false }); break;
  }
  if (filter === "repetidas") q = q.order("whatsapp", { nullsFirst: false });
  return q.order("name_key").order("id");
}

export default function Clientes() {
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [filter, setFilter] = useState<Filter>("todas");
  const [sort, setSort] = useState<Sort>("nome");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [selected, setSelected] = useState<ClientRow | "new" | null>(null);

  const [rows, setRows] = useState<ClientRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const listTop = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  // Mudou busca, filtro, ordem ou tamanho da página: volta para a página 1
  useEffect(() => setPage(1), [debounced, filter, sort, pageSize]);

  const overview = useLoad(async () => (await run(supabase.from("client_overview").select("*").single())) as ClientOverview, []);
  // Quem pagou e ainda não agendou (filtro "Pagou, falta agendar")
  const paid = useLoad(loadPaidUnscheduled, []);
  const paidClients = new Set((paid.data ?? []).map((i) => i.clientId)).size;
  const [prepaying, setPrepaying] = useState(false);

  const birthdays = useLoad(
    async () => (await run(supabase.from("client_list").select("*").eq("birthday_month", new Date().getMonth() + 1).order("name_key"))) as ClientRow[],
    [],
  );

  const fetchPage = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const from = (page - 1) * pageSize;
      const { data, count, error: err } = await listQuery(filter, sort, debounced).range(from, from + pageSize - 1);
      if (err) throw err;
      if (id !== requestId.current) return;
      const totalCount = count ?? 0;
      // A página ficou vazia (ex.: excluiu a última cliente dela): volta uma
      if ((data ?? []).length === 0 && page > 1 && totalCount > 0) {
        setPage(Math.ceil(totalCount / pageSize));
        return;
      }
      setRows((data ?? []) as ClientRow[]);
      setTotal(totalCount);
    } catch (err) {
      if (id === requestId.current) setError(friendlyError(err));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [filter, sort, debounced, page, pageSize]);

  useEffect(() => {
    fetchPage();
  }, [fetchPage]);

  function goToPage(p: number) {
    setPage(p);
    listTop.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /** Depois de salvar/excluir: recarrega a página atual, o resumo e os aniversários. */
  function reloadAll() {
    fetchPage();
    overview.reload();
    birthdays.reload();
    paid.reload();
  }

  async function openById(id: string) {
    try {
      const row = (await run(supabase.from("client_list").select("*").eq("id", id).single())) as ClientRow;
      setSelected(row);
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  /** Atualiza os números da ficha aberta (sem reabrir se ela já foi fechada) */
  async function refreshSelected(id: string) {
    const row = (await run(supabase.from("client_list").select("*").eq("id", id).single())) as ClientRow;
    setSelected((current) => (current && current !== "new" && current.id === id ? row : current));
  }

  // Vindo de outra tela (?cliente=ID, ex.: atalho no vale-presente): abre a ficha dela
  const urlSearch = useSearch();
  const [, goTo] = useLocation();
  useEffect(() => {
    const params = new URLSearchParams(urlSearch);
    // Vindo do Financeiro (?filtro=pagou): mostra quem pagou e falta agendar
    if (params.get("filtro") === "pagou") {
      setFilter("pagou");
      goTo("/clientes", { replace: true });
      return;
    }
    const id = params.get("cliente");
    if (!id) return;
    openById(id);
    goTo("/clientes", { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlSearch]);

  function clearView() {
    setFilter("todas");
    setSort("nome");
  }

  // Busca também vales-presente, pelo código (TSPA-4821 ou só 4821) ou pelo nome de quem recebeu
  const [giftHits, setGiftHits] = useState<GiftCardUsage[]>([]);
  useEffect(() => {
    const term = debounced.replace(/[,()*%\\]/g, " ").replace(/\s+/g, " ").trim();
    if (term.length < 3) {
      setGiftHits([]);
      return;
    }
    let cancelled = false;
    run(
      supabase
        .from("gift_card_usage")
        .select("*")
        .or(`code.ilike.*${term}*,recipient_name.ilike.*${term.split(" ").join("*")}*`)
        .order("expires_at", { ascending: false })
        .limit(5),
    )
      .then((r) => !cancelled && setGiftHits((r ?? []) as GiftCardUsage[]))
      .catch(() => !cancelled && setGiftHits([]));
    return () => {
      cancelled = true;
    };
  }, [debounced]);

  const ov = overview.data;
  // Aniversário hoje: fica no topo da página 1 (sem busca e sem filtro)
  const pinned = filter === "todas" && !debounced && page === 1 ? (birthdays.data ?? []).filter((c) => birthdayToday(c.birthday)) : [];
  const pinnedIds = new Set(pinned.map((c) => c.id));
  const visibleRows = rows ? [...pinned, ...rows.filter((c) => !pinnedIds.has(c.id))] : null;

  const filterOptions: { value: Filter; label: string; count?: number; tone?: "danger" }[] = [
    { value: "todas", label: "Todas", count: ov?.total },
    { value: "recorrentes", label: "Recorrentes", count: ov?.loyal },
    { value: "sumidas", label: "Sumidas", count: ov?.lapsed },
    { value: "novas", label: "Novas", count: ov?.recent },
    { value: "nunca", label: "Nunca vieram", count: ov?.never },
    { value: "pagou", label: "Pagou, falta agendar", count: paid.data ? paidClients : undefined },
    ...(ov?.duplicates || filter === "repetidas" ? [{ value: "repetidas" as const, label: "Repetidas", count: ov?.duplicates, tone: "danger" as const }] : []),
  ];
  const customized = filter !== "todas" || sort !== "nome";
  const filterLabel = filterOptions.find((f) => f.value === filter)?.label ?? "Todas";

  const subtitle = ov
    ? [plural(ov.total, "cadastrada", "cadastradas"), ov.total ? `${ov.active} ativas` : "", ov.lapsed ? `${ov.lapsed} sumidas` : ""].filter(Boolean).join(" · ")
    : undefined;

  const columns: DataColumn<ClientRow>[] = [
    { key: "avatar", header: "", width: "2.5rem", cell: (c) => <Avatar name={c.name} /> },
    {
      key: "cliente",
      header: "Cliente",
      width: "minmax(0,1fr)",
      cell: (c) => (
        <>
          <p className="truncate font-medium">{c.name}</p>
          <p className="truncate text-sm text-muted-foreground">{c.whatsapp ? phone(c.whatsapp) : "Sem WhatsApp"}</p>
          <ClientBadges client={c} />
        </>
      ),
    },
    { key: "visitas", header: "Visitas", width: "5rem", cell: (c) => <span className="tabular-nums">{c.visits}</span> },
    {
      key: "ultima",
      header: "Última visita",
      width: "8rem",
      cell: (c) =>
        c.last_visit ? (
          <>
            <span className="block tabular-nums">{fmt(c.last_visit, "dd/MM/yy")}</span>
            <span className={cx("block text-xs", isLapsed(c) ? "text-ochre" : "text-muted-foreground")}>{daysAgo(c.days_since_last)}</span>
          </>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    { key: "total", header: "Total gasto", width: "7rem", cell: (c) => <span className="font-medium tabular-nums">{brl(c.total_spent)}</span> },
  ];

  return (
    <>
      <PageHeader
        title="Clientes"
        subtitle={subtitle}
        action={
          <Button onClick={() => setSelected("new")} aria-label="Nova cliente">
            <Plus className="h-4 w-4" /> <span className="hidden sm:inline">Nova cliente</span>
          </Button>
        }
      />

      <div ref={listTop} className="flex scroll-mt-4 gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" placeholder="Buscar por nome, WhatsApp ou vale" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-10" aria-label="Buscar cliente" />
        </div>
        <Popover
          className="w-64"
          trigger={({ open, toggle }) => (
            <button
              type="button"
              onClick={toggle}
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label="Filtrar e ordenar"
              title="Filtrar e ordenar"
              className={cx(
                "relative grid h-11 w-11 place-items-center rounded-xl border transition-colors",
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
              <MenuSection title="Mostrar">
                {filterOptions.map((f) => (
                  <MenuOption key={f.value} selected={filter === f.value} tone={f.tone} hint={f.value === "pagou" && f.count ? <span className="font-semibold text-ochre">{f.count}</span> : f.count} onSelect={() => { setFilter(f.value); close(); }}>
                    {filter === f.value && <Check className="mr-1.5 inline h-3.5 w-3.5" />}
                    {f.label}
                  </MenuOption>
                ))}
              </MenuSection>
              <div className="mx-2 my-1.5 border-t border-border" />
              <MenuSection title="Ordenar por">
                {(Object.keys(SORT_LABEL) as Sort[]).map((s) => (
                  <MenuOption key={s} selected={sort === s} onSelect={() => { setSort(s); close(); }}>
                    {sort === s && <Check className="mr-1.5 inline h-3.5 w-3.5" />}
                    {SORT_LABEL[s]}
                  </MenuOption>
                ))}
              </MenuSection>
            </div>
          )}
        </Popover>
      </div>

      {customized && (
        <p className="mt-2 text-sm text-muted-foreground">
          Mostrando <strong className="font-medium text-foreground">{filterLabel}</strong>
          {sort !== "nome" && ` · ${SORT_LABEL[sort].toLowerCase()}`}
          <button type="button" onClick={clearView} className="ml-2 font-medium text-primary underline-offset-2 hover:underline">
            Limpar
          </button>
        </p>
      )}
      {FILTER_HINT[filter] && <p className="mt-1 text-sm text-muted-foreground">{FILTER_HINT[filter]}</p>}

      {giftHits.length > 0 && (
        <div className="mt-4 space-y-2">
          <p className="text-xs font-medium uppercase tracking-[0.18em] text-muted-foreground">Vales-presente</p>
          {giftHits.map((g) => (
            <GiftHit key={g.id} gift={g} onOpen={() => openById(g.recipient_id ?? g.buyer_id)} />
          ))}
        </div>
      )}

      <div className="mt-4">
        {filter === "pagou" ? (
          paid.error ? (
            <ErrorBox message={paid.error} onRetry={paid.reload} />
          ) : !paid.data ? (
            <Spinner />
          ) : (
            <PaidList
              items={paid.data.filter((i) => !debounced.trim() || normalize(i.name).includes(normalize(debounced.trim())) || (i.whatsapp ?? "").includes(debounced.replace(/\D/g, "") || "-"))}
              onOpen={openById}
              onReceive={() => setPrepaying(true)}
              onScheduled={reloadAll}
            />
          )
        ) : error ? (
          <ErrorBox message={error} onRetry={reloadAll} />
        ) : loading && !rows ? (
          <Spinner />
        ) : (!visibleRows || visibleRows.length === 0) && giftHits.length > 0 ? null : !visibleRows || visibleRows.length === 0 ? (
          <Empty title={search ? "Ninguém encontrado" : filter !== "todas" ? "Ninguém neste filtro" : "Nenhuma cliente ainda"}>
            {search
              ? "Confira a grafia ou busque pelo WhatsApp."
              : filter !== "todas"
                ? "Escolha outro filtro para ver mais clientes."
                : "Cadastre aqui ou direto pela Agenda, ao criar um agendamento."}
          </Empty>
        ) : (
          <DataList
            rows={visibleRows}
            rowKey={(c) => c.id}
            columns={columns}
            mobile={(c) => <MobileRow client={c} />}
            onRowClick={(c) => setSelected(c)}
            trailing={(c) => <BirthdayAction client={c} />}
            rowClassName={(c) => pinnedIds.has(c.id) && "bg-primary/[0.06]"}
            busy={loading}
            footer={
              <Pagination
                page={page}
                pageSize={pageSize}
                total={total}
                onPageChange={goToPage}
                onPageSizeChange={setPageSize}
                itemLabel={total === 1 ? "cliente" : "clientes"}
              />
            }
          />
        )}
      </div>

      <PrepaySheet open={prepaying} onClose={() => setPrepaying(false)} onSaved={reloadAll} client={null} />
      <ClientSheet
        client={selected === "new" ? null : selected}
        open={selected !== null}
        onClose={() => setSelected(null)}
        onSaved={reloadAll}
        onOpenOther={openById}
        onRefresh={refreshSelected}
      />
    </>
  );
}

const FILTER_HINT: Partial<Record<Filter, string>> = {
  sumidas: `Vieram antes, mas estão há mais de ${LAPSED_DAYS} dias sem vir e sem horário marcado. Bom momento para mandar uma mensagem.`,
  repetidas: "Mesmo WhatsApp ou mesmo nome. Abra cada uma, confira e exclua a que sobrou (os agendamentos dela são excluídos juntos).",
};

function Avatar({ name }: { name: string }) {
  return (
    <span className="grid h-10 w-10 place-items-center rounded-full bg-nude font-serif text-lg text-taupe dark:bg-muted dark:text-foreground" aria-hidden="true">
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

function ClientBadges({ client: c }: { client: ClientRow }) {
  const today = birthdayToday(c.birthday);
  const month = !today && birthdayThisMonth(c.birthday);
  return (
    <div className="mt-1 flex flex-wrap gap-1 empty:hidden">
      {today && <Badge className="bg-primary text-primary-foreground"><Cake className="h-3 w-3" /> Aniversário hoje</Badge>}
      {month && <Badge className="bg-primary/10 text-primary"><Cake className="h-3 w-3" /> Aniversário {fmt(c.birthday!, "dd/MM")}</Badge>}
      {c.next_visit && <Badge className="bg-primary/10 text-primary">Próxima {fmt(c.next_visit, "dd/MM")}</Badge>}
      {isLapsed(c) && <Badge className="bg-ochre/15 text-ochre">Sumida</Badge>}
      {!c.visits && !c.next_visit && isNew(c) && <Badge className="bg-dusk/15 text-dusk">Nova</Badge>}
      {c.no_shows > 0 && <Badge>{plural(c.no_shows, "falta", "faltas")}</Badge>}
      {c.has_duplicate && <Badge className="bg-danger/10 text-danger">Repetida</Badge>}
    </div>
  );
}

function MobileRow({ client: c }: { client: ClientRow }) {
  return (
    <div className="grid grid-cols-[2.5rem_minmax(0,1fr)_4.5rem] items-center gap-3">
      <Avatar name={c.name} />
      <div className="min-w-0">
        <p className="truncate font-medium">{c.name}</p>
        <p className="truncate text-sm text-muted-foreground">
          {c.visits ? `${plural(c.visits, "visita", "visitas")} · ${daysAgo(c.days_since_last)}` : "Sem visitas concluídas"}
        </p>
        <ClientBadges client={c} />
      </div>
      <p className="font-medium tabular-nums">{brlRound(c.total_spent)}</p>
    </div>
  );
}

/** Aniversário no mês: atalho para mandar mensagem no WhatsApp */
function BirthdayAction({ client: c }: { client: ClientRow }) {
  const today = birthdayToday(c.birthday);
  if (!(today || birthdayThisMonth(c.birthday)) || !c.whatsapp) return null;
  return (
    <a
      href={waLink(c.whatsapp, today ? birthdayMessage(c.name) : birthdayMonthMessage(c.name, c.birthday!))}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Enviar mensagem de aniversário para ${c.name}`}
      title="Enviar mensagem de aniversário"
      className={cx(
        "grid h-9 w-9 place-items-center rounded-full",
        today ? "bg-primary text-primary-foreground hover:bg-primary/90" : "text-primary hover:bg-primary/10",
      )}
    >
      <Gift className="h-4 w-4" />
    </a>
  );
}

/** Atendimento no histórico da cliente (com o número da nota do mês, se entrou nela) */
type HistoryRow = Appointment & { invoice_months?: { invoice_number: string | null } | null; invoice_files?: InvoiceFile | null };

const EMPTY_ADDRESS = {
  address_cep: "",
  address_street: "",
  address_number: "",
  address_complement: "",
  address_district: "",
  address_city: "",
  address_state: "",
};

function ClientSheet({
  client,
  open,
  onClose,
  onSaved,
  onOpenOther,
  onRefresh,
}: {
  client: ClientRow | null;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  onOpenOther: (id: string) => void;
  onRefresh: (id: string) => Promise<void>;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const schedule = useSchedule();
  const [tab, setTab] = useState<"dados" | "anamnese" | "pacotes" | "historico">("dados");
  const [form, setForm] = useState({
    name: "",
    whatsapp: "",
    birthday: "",
    cpf: "",
    ...EMPTY_ADDRESS,
    allergies: "",
    pregnant: false,
    massage_pressure: "" as Pressure | "",
    preferences: "",
    notes: "",
  });
  const [history, setHistory] = useState<HistoryRow[] | null>(null);
  const [packages, setPackages] = useState<PackageUsage[] | null>(null);
  const [editingPackage, setEditingPackage] = useState<PackageUsage | "new" | null>(null);
  const [gifts, setGifts] = useState<GiftCardUsage[] | null>(null);
  /** Vale que ela vai usar e ainda não agendou (o que vence primeiro) */
  const pendingGift = client ? (gifts ?? []).filter((g) => giftUnscheduled(g) && giftUserId(g) === client.id).sort((a, b) => a.expires_at.localeCompare(b.expires_at))[0] : undefined;
  const [editingGift, setEditingGift] = useState<GiftCardUsage | "new" | null>(null);
  const [prepaying, setPrepaying] = useState(false);
  const [review, setReview] = useState<{ asked: string | null; done: string | null }>({ asked: null, done: null });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCpf, setShowCpf] = useState(false);
  const [cepStatus, setCepStatus] = useState<"idle" | "loading" | "notfound">("idle");
  const lastCep = useRef("");

  useEffect(() => {
    if (!open) return;
    setTab("dados");
    setShowCpf(false);
    setCepStatus("idle");
    lastCep.current = client?.address_cep ?? "";
    setError(null);
    setHistory(null);
    setPackages(null);
    setGifts(null);
    setReview({ asked: client?.review_asked_at ?? null, done: client?.reviewed_at ?? null });
    setForm({
      name: client?.name ?? "",
      whatsapp: client?.whatsapp ?? "",
      birthday: client?.birthday ?? "",
      cpf: client?.cpf ?? "",
      address_cep: client?.address_cep ?? "",
      address_street: client?.address_street ?? "",
      address_number: client?.address_number ?? "",
      address_complement: client?.address_complement ?? "",
      address_district: client?.address_district ?? "",
      address_city: client?.address_city ?? "",
      address_state: client?.address_state ?? "",
      allergies: client?.allergies ?? "",
      pregnant: client?.pregnant ?? false,
      massage_pressure: client?.massage_pressure ?? "",
      preferences: client?.preferences ?? "",
      notes: client?.notes ?? "",
    });
    if (client) {
      loadHistory(client.id)
        .catch((err) => setError(friendlyError(err)));
      loadPackages(client.id)
        .catch((err) => setError(friendlyError(err)));
      loadGifts(client.id)
        .catch((err) => setError(friendlyError(err)));
    }
    // Pela cliente, e não pelos dados dela: atualizar os números não apaga o que está sendo digitado
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, client?.id]);

  const duplicate = useClientDuplicate(form.name, form.whatsapp, client?.id ?? null, open);
  // Nome/WhatsApp mudaram? (editar outros campos de uma repetida antiga continua liberado)
  const identityChanged = !client || nameKey(form.name) !== nameKey(client.name) || phoneKey(form.whatsapp) !== phoneKey(client.whatsapp);

  function loadHistory(clientId: string) {
    return run(supabase.from("appointments").select(`*, invoice_months(invoice_number), invoice_files(${INVOICE_FILE_COLS})`).eq("client_id", clientId).order("starts_at", { ascending: false }))
      .then((rows) => setHistory(rows as HistoryRow[]));
  }

  /** Agenda por cima da ficha; ao salvar, atualiza a ficha sem sair dela */
  function scheduleClient(clientId: string, giftId?: string) {
    schedule({ clientId, giftId }, () => {
      Promise.all([onRefresh(clientId), loadHistory(clientId), loadPackages(clientId), loadGifts(clientId)]).catch((err) => setError(friendlyError(err)));
      onSaved();
    });
  }

  function loadPackages(clientId: string) {
    return run(supabase.from("package_usage").select("*").eq("client_id", clientId).order("created_at", { ascending: false }))
      .then((rows) => setPackages(rows as PackageUsage[]));
  }

  /** Vales que comprou, que recebeu e os que usou em algum atendimento (vale de várias pessoas) */
  async function loadGifts(clientId: string) {
    const usedIn = (await run(
      supabase.from("appointments").select("gift_card_id").eq("client_id", clientId).not("gift_card_id", "is", null),
    )) as { gift_card_id: string }[];
    const ids = [...new Set(usedIn.map((a) => a.gift_card_id))];
    const rows = await run(
      supabase
        .from("gift_card_usage")
        .select("*")
        .or([`buyer_id.eq.${clientId}`, `recipient_id.eq.${clientId}`, ...(ids.length ? [`id.in.(${ids.join(",")})`] : [])].join(","))
        .order("created_at", { ascending: false }),
    );
    setGifts(rows as GiftCardUsage[]);
  }

  /** Avaliação no Google: registra que pedimos (ao abrir o WhatsApp) ou que ela avaliou */
  async function markReview(field: "review_asked_at" | "reviewed_at", value: string | null) {
    if (!client) return;
    const prev = review;
    setReview((r) => (field === "review_asked_at" ? { ...r, asked: value } : { ...r, done: value }));
    try {
      await run(supabase.from("clients").update({ [field]: value }).eq("id", client.id));
      onSaved();
    } catch (err) {
      setReview(prev);
      setError(friendlyError(err));
    }
  }

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));

  /** CEP com 8 números: busca rua, bairro, cidade e UF (ViaCEP) e preenche */
  async function lookupCep(value: string) {
    const cep = value.replace(/\D/g, "");
    if (cep.length !== 8 || cep === lastCep.current) return;
    lastCep.current = cep;
    setCepStatus("loading");
    try {
      const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
      const data = (await res.json()) as { erro?: boolean; logradouro?: string; bairro?: string; localidade?: string; uf?: string };
      if (!res.ok || data.erro) return setCepStatus("notfound");
      setForm((f) => ({
        ...f,
        address_street: data.logradouro || f.address_street,
        address_district: data.bairro || f.address_district,
        address_city: data.localidade || f.address_city,
        address_state: data.uf || f.address_state,
      }));
      setCepStatus("idle");
    } catch {
      setCepStatus("idle"); // sem internet ou serviço fora: preenche à mão
    }
  }

  async function save() {
    if (form.name.trim().length < 2) {
      setTab("dados");
      return setError("Digite o nome da cliente.");
    }
    if (duplicate && identityChanged) {
      setTab("dados");
      return setError(duplicate.by === "whatsapp" ? `Já existe uma cliente com esse WhatsApp: ${duplicate.name}.` : `Já existe uma cliente chamada ${duplicate.name}. Se for outra pessoa, inclua o sobrenome.`);
    }
    if (form.cpf && !isValidCpf(form.cpf)) {
      setTab("dados");
      setShowCpf(true);
      return setError("O CPF não confere. Veja se algum número foi digitado errado.");
    }
    const cep = form.address_cep.replace(/\D/g, "");
    if (cep && cep.length !== 8) {
      setTab("dados");
      return setError("O CEP precisa ter 8 números.");
    }
    const uf = form.address_state.trim().toUpperCase();
    if (uf && !/^[A-Z]{2}$/.test(uf)) {
      setTab("dados");
      return setError("Estado (UF) com 2 letras, ex.: PB.");
    }
    setSaving(true);
    setError(null);
    const payload = {
      name: form.name.trim(),
      whatsapp: form.whatsapp.replace(/\D/g, "") || null,
      birthday: form.birthday || null,
      cpf: cpfDigits(form.cpf) || null,
      address_cep: cep || null,
      address_street: form.address_street.trim() || null,
      address_number: form.address_number.trim() || null,
      address_complement: form.address_complement.trim() || null,
      address_district: form.address_district.trim() || null,
      address_city: form.address_city.trim() || null,
      address_state: uf || null,
      allergies: form.allergies.trim() || null,
      pregnant: form.pregnant,
      massage_pressure: form.massage_pressure || null,
      preferences: form.preferences.trim() || null,
      notes: form.notes.trim() || null,
    };
    try {
      if (client) await run(supabase.from("clients").update(payload).eq("id", client.id));
      else await run(supabase.from("clients").insert(payload));
      toast("Cliente salva.");
      onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!client) return;
    const ok = await confirm({
      title: "Excluir cliente?",
      message: (
        <>
          <strong className="text-foreground">{client.name}</strong> será excluída junto com o histórico de agendamentos e as entradas ligadas a eles. Não dá para desfazer.
        </>
      ),
    });
    if (!ok) return;
    setSaving(true);
    try {
      await run(supabase.from("clients").delete().eq("id", client.id));
      toast("Cliente excluída.");
      onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  const stats = client
    ? [
        { label: "visitas", value: String(client.visits) },
        { label: "total gasto", value: brl(client.total_spent) },
        { label: "ticket médio", value: client.visits ? brl(client.avg_ticket) : "—" },
        { label: "última visita", value: client.last_visit ? fmt(client.last_visit, "dd/MM/yy") : "—", hint: daysAgo(client.days_since_last) },
        { label: "cliente desde", value: client.first_visit ? fmt(client.first_visit, "MMM/yy") : "—" },
        client.to_receive > 0
          ? { label: "a receber", value: brl(client.to_receive), danger: true }
          : { label: "faltas", value: String(client.no_shows), danger: client.no_shows > 0 },
      ]
    : [];

  return (
    <>
    <Sheet
      open={open}
      onClose={onClose}
      title={client ? client.name : "Nova cliente"}
      footer={
        <div className="flex items-center gap-2">
          {client && <Button variant="danger" onClick={remove} disabled={saving}>Excluir</Button>}
          <Button className="ml-auto min-w-28" onClick={save} loading={saving}>Salvar</Button>
        </div>
      }
    >
      {client && (
        <div className="mb-5">
          <div className="grid grid-cols-3 gap-2 text-center">
            {stats.map((s) => (
              <div key={s.label} className="rounded-xl bg-muted/70 px-2 py-2.5">
                <p className={cx("whitespace-nowrap text-[0.95rem] font-semibold tabular-nums sm:text-lg", "danger" in s && s.danger && "text-danger")}>{s.value}</p>
                <p className="text-xs text-muted-foreground">{s.label}</p>
                {"hint" in s && s.hint && <p className="text-[0.7rem] text-muted-foreground">{s.hint}</p>}
              </div>
            ))}
          </div>
          {client.next_visit && (
            <p className="mt-2 text-center text-sm text-primary">Próximo horário: {fmt(client.next_visit, "dd/MM 'às' HH:mm")}</p>
          )}
          {pendingGift && (
            <div className="mt-3 rounded-2xl border border-primary/30 bg-primary/10 p-3.5">
              <p className="flex items-start gap-2 text-sm">
                <Gift className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block font-medium">{pendingGift.buyer_id === client.id ? "Tem um vale-presente" : "Ganhou um vale-presente"}</span>
                  <span className="block text-xs text-muted-foreground">
                    {pendingGift.buyer_id === client.id ? "" : `de ${pendingGift.buyer_name} · `}
                    <span className="font-mono">{pendingGift.code}</span> · vale até {fmt(`${pendingGift.expires_at}T00:00:00`, "dd/MM")}
                  </span>
                </span>
              </p>
              <p className="mt-2 flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0">{pendingGift.description === "Valor livre" ? "Um valor" : pendingGift.description}</span>
                <span className="shrink-0 font-semibold tabular-nums">{brl(pendingGift.balance)}</span>
              </p>
              <p className="text-xs text-muted-foreground">ainda não agendou</p>
              <Button size="sm" className="mt-2.5 h-10 w-full" onClick={() => scheduleClient(client.id, pendingGift.id)}>
                <CalendarPlus className="h-4 w-4" /> Agendar o presente
              </Button>
            </div>
          )}
          {birthdayToday(client.birthday) && client.whatsapp && (
            <a
              href={waLink(client.whatsapp, birthdayMessage(client.name))}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 flex h-11 items-center justify-center gap-2 rounded-full bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              <Gift className="h-4 w-4" /> Aniversário hoje: enviar parabéns
            </a>
          )}
          <div className="mt-3 flex gap-2">
            {client.whatsapp && (
              <a href={waLink(client.whatsapp, clientMessage(client.name))} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-full border border-input text-sm font-medium hover:bg-muted">
                <MessageCircle className="h-4 w-4" /> WhatsApp
              </a>
            )}
            <Button variant="secondary" size="sm" className="h-10 flex-1" onClick={() => scheduleClient(client.id)}>
              <CalendarPlus className="h-4 w-4" /> Agendar
            </Button>
          </div>
          {(client.visits > 0 || review.asked || review.done) && (
            <ReviewRow
              whatsapp={client.whatsapp}
              name={client.name}
              asked={review.asked}
              done={review.done}
              onAsked={() => markReview("review_asked_at", toDateInput(new Date()))}
              onDone={(v) => markReview("reviewed_at", v ? toDateInput(new Date()) : null)}
            />
          )}
        </div>
      )}

      <Segmented
        value={tab}
        onChange={setTab}
        className="mb-5"
        options={[
          { value: "dados", label: "Dados" },
          { value: "anamnese", label: "Anamnese" },
          ...(client ? [{ value: "pacotes" as const, label: "Compras" }, { value: "historico" as const, label: "Histórico" }] : []),
        ]}
      />

      {tab === "dados" && (
        <div className="space-y-4">
          <Field label="Nome" hint="Nome completo: é o que vai na nota fiscal.">
            <Input value={form.name} onChange={(e) => set("name", e.target.value)} autoComplete="name" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="WhatsApp" hint={form.whatsapp && phone(form.whatsapp)}>
              <Input inputMode="tel" value={form.whatsapp} onChange={(e) => set("whatsapp", e.target.value)} placeholder="83 99999-0000" />
            </Field>
            <Field label="Aniversário">
              <Input type="date" value={form.birthday} onChange={(e) => set("birthday", e.target.value)} />
            </Field>
          </div>
          <Field
            label="CPF (para nota fiscal)"
            hint={
              form.cpf.length > 0 && form.cpf.length < 11 ? (
                <span className="text-ochre">Faltam números.</span>
              ) : form.cpf.length === 11 && !isValidCpf(form.cpf) ? (
                <span className="text-ochre">O CPF não confere. Veja se algum número foi digitado errado.</span>
              ) : undefined
            }
          >
            {client?.cpf && !showCpf && form.cpf === client.cpf ? (
              // Já salvo: aparece com parte escondida (LGPD); tocar mostra para conferir ou corrigir
              <button
                type="button"
                onClick={() => setShowCpf(true)}
                aria-label="Mostrar o CPF"
                className="flex h-11 w-full items-center justify-between rounded-xl border border-input bg-card px-3.5 text-left tabular-nums"
              >
                {maskCpf(client.cpf)}
                <Eye className="h-4 w-4 text-muted-foreground" />
              </button>
            ) : (
              <Input
                inputMode="numeric"
                autoComplete="off"
                value={formatCpf(form.cpf)}
                onChange={(e) => set("cpf", cpfDigits(e.target.value))}
                placeholder="000.000.000-00"
                className="tabular-nums"
              />
            )}
          </Field>
          <fieldset className="space-y-3 rounded-xl border border-border/80 px-3.5 pb-3.5 pt-2">
            <legend className="px-1 text-sm font-medium text-foreground/80">
              Endereço <span className="font-normal text-muted-foreground">· opcional, para a nota</span>
            </legend>
            <Field
              label="CEP"
              hint={
                cepStatus === "loading" ? "Buscando o endereço…" : cepStatus === "notfound" ? <span className="text-ochre">CEP não encontrado. Confira ou preencha à mão.</span> : "Com o CEP, rua, bairro e cidade vêm sozinhos."
              }
            >
              <Input
                inputMode="numeric"
                autoComplete="postal-code"
                value={formatCep(form.address_cep)}
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, "").slice(0, 8);
                  set("address_cep", v);
                  if (cepStatus === "notfound") setCepStatus("idle");
                  lookupCep(v);
                }}
                placeholder="00000-000"
                className="max-w-[10rem] tabular-nums"
              />
            </Field>
            <Field label="Rua">
              <Input autoComplete="address-line1" value={form.address_street} onChange={(e) => set("address_street", e.target.value)} maxLength={150} />
            </Field>
            <div className="grid grid-cols-[6rem_1fr] gap-3">
              <Field label="Número">
                <Input value={form.address_number} onChange={(e) => set("address_number", e.target.value)} maxLength={20} />
              </Field>
              <Field label="Complemento">
                <Input value={form.address_complement} onChange={(e) => set("address_complement", e.target.value)} maxLength={80} placeholder="Apto, bloco…" />
              </Field>
            </div>
            <Field label="Bairro">
              <Input value={form.address_district} onChange={(e) => set("address_district", e.target.value)} maxLength={80} />
            </Field>
            <div className="grid grid-cols-[1fr_4.5rem] gap-3">
              <Field label="Cidade">
                <Input value={form.address_city} onChange={(e) => set("address_city", e.target.value)} maxLength={80} />
              </Field>
              <Field label="UF">
                <Input value={form.address_state} onChange={(e) => set("address_state", e.target.value.toUpperCase().slice(0, 2))} maxLength={2} placeholder="PB" />
              </Field>
            </div>
          </fieldset>
          {duplicate && (
            <div className="flex items-start gap-2.5 rounded-xl bg-ochre/10 px-3.5 py-3 text-sm text-foreground" role="status">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ochre" />
              <p>
                {duplicate.by === "whatsapp" ? "Esse WhatsApp já é de " : "Já existe uma cliente chamada "}
                <strong>{duplicate.name}</strong>
                {duplicate.whatsapp && duplicate.by === "nome" ? ` (${phone(duplicate.whatsapp)})` : ""}.{" "}
                <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => onOpenOther(duplicate.id)}>
                  Abrir cadastro dela
                </button>
              </p>
            </div>
          )}
          <Field label="Observações gerais">
            <Textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} />
          </Field>
        </div>
      )}

      {tab === "anamnese" && (
        <div className="space-y-4">
          <p className="rounded-xl bg-muted/70 px-3.5 py-3 text-xs text-muted-foreground">
            Dados de saúde são sensíveis (LGPD). Registre só o necessário para um atendimento seguro.
          </p>
          <Field label="Alergias">
            <Input value={form.allergies} onChange={(e) => set("allergies", e.target.value)} placeholder="Ex.: lavanda, látex" />
          </Field>
          <div className="rounded-xl bg-muted/60 px-4 py-3">
            <Switch checked={form.pregnant} onChange={(v) => set("pregnant", v)} label="Gestante" />
          </div>
          <Field label="Pressão da massagem">
            <Select value={form.massage_pressure} onChange={(e) => set("massage_pressure", e.target.value as Pressure | "")}>
              <option value="">Não informado</option>
              {(Object.keys(PRESSURE_LABEL) as Pressure[]).map((p) => <option key={p} value={p}>{PRESSURE_LABEL[p]}</option>)}
            </Select>
          </Field>
          <Field label="Preferências e cuidados">
            <Textarea value={form.preferences} onChange={(e) => set("preferences", e.target.value)} placeholder="Ex.: prefere óleo sem perfume, dor lombar" />
          </Field>
        </div>
      )}

      {tab === "pacotes" && client && (
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => setPrepaying(true)}
            className="mb-3 flex w-full items-center gap-3 rounded-2xl border border-dashed border-input px-4 py-3 text-left text-sm hover:bg-muted/50"
          >
            <Wallet className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            <span className="flex-1">
              <span className="font-medium">Receber sem agendar</span>
              <span className="block text-xs text-muted-foreground">Ela pagou um serviço ou um valor e marca o horário depois</span>
            </span>
          </button>
          {(gifts ?? []).some((g) => g.kind === "credito") && (
            <>
              <p className="text-sm font-medium">Créditos</p>
              {gifts!
                .filter((g) => g.kind === "credito")
                .map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setEditingGift(g)}
                    className="flex w-full items-center justify-between gap-3 rounded-2xl border border-border/80 px-4 py-3 text-left text-sm hover:bg-muted/50"
                  >
                    <span className="min-w-0">
                      <span className="block font-medium">{g.service_ids?.length ? g.description : `Crédito de ${brl(g.amount)}`}</span>
                      <span className="block text-xs text-muted-foreground">
                        pago {fmt(`${g.paid_at}T00:00:00`, "dd/MM/yy")} · {g.state === "ativo" ? `vale até ${fmt(`${g.expires_at}T00:00:00`, "dd/MM/yy")}` : GIFT_STATE_LABEL[g.state].toLowerCase()}
                      </span>
                    </span>
                    <span className="shrink-0 text-right tabular-nums">
                      {brl(g.balance)}
                      <span className="block text-xs text-muted-foreground">para usar</span>
                    </span>
                  </button>
                ))}
              <div className="!mt-5" />
            </>
          )}
          <p className="text-sm font-medium">Pacotes</p>
          {packages === null ? (
            <Spinner />
          ) : packages.length === 0 ? (
            <div className="flex flex-col items-center py-6 text-center">
              <span className="grid h-11 w-11 place-items-center rounded-full bg-muted text-muted-foreground"><Package className="h-5 w-5" /></span>
              <p className="mt-2 text-sm text-muted-foreground">Nenhum pacote ainda.</p>
            </div>
          ) : (
            packages.map((p) => <PackageCard key={p.id} pkg={p} onOpen={() => setEditingPackage(p)} />)
          )}
          <Button size="sm" onClick={() => setEditingPackage("new")} className="mt-1">
            <Plus className="h-4 w-4" /> Vender pacote
          </Button>

          {(gifts ?? []).some((g) => g.kind !== "credito" && (g.recipient_id === client.id || (g.buyer_id !== client.id && g.recipient_id !== client.id))) && (
            <>
              <p className="!mt-7 text-sm font-medium">Vales que recebeu ou usou</p>
              {gifts!
                .filter((g) => g.buyer_id !== client.id && g.kind !== "credito")
                .map((g) => <GiftCardItem key={g.id} gift={g} buyer={null} onOpen={() => setEditingGift(g)} />)}
            </>
          )}

          <p className="!mt-7 text-sm font-medium">Vales-presente comprados</p>
          {gifts === null ? (
            <Spinner />
          ) : !gifts.some((g) => g.buyer_id === client.id && g.kind !== "credito") ? (
            <div className="flex flex-col items-center py-6 text-center">
              <span className="grid h-11 w-11 place-items-center rounded-full bg-muted text-muted-foreground"><Gift className="h-5 w-5" /></span>
              <p className="mt-2 text-sm text-muted-foreground">Nenhum vale-presente ainda.</p>
            </div>
          ) : (
            gifts.filter((g) => g.buyer_id === client.id && g.kind !== "credito").map((g) => <GiftCardItem key={g.id} gift={g} buyer={client} onOpen={() => setEditingGift(g)} />)
          )}
          <Button size="sm" onClick={() => setEditingGift("new")} className="mt-1">
            <Plus className="h-4 w-4" /> Vender vale-presente
          </Button>
        </div>
      )}

      {tab === "historico" && (
        history === null ? (
          <Spinner />
        ) : history.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nenhum agendamento ainda.</p>
        ) : (
          <>
          {history.some((a) => a.invoice_status === "mes") && (
            <p className="mb-3 rounded-xl bg-ochre/10 px-3.5 py-3 text-sm">
              Atendimentos marcados “Na nota do mês” já entraram na nota da empresa. Se ela pedir nota individual de algum deles, combine com o contador antes.
            </p>
          )}
          <ul className="divide-y divide-border/70 rounded-2xl border border-border/80">
            {history.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">{a.service_name}</p>
                  <p className="text-sm text-muted-foreground">{fmt(a.starts_at, "dd/MM/yyyy 'às' HH:mm")}</p>
                </div>
                <div className="text-right">
                  <p className="tabular-nums">{brl(a.price)}</p>
                  <p className={cx("text-xs", a.status === "concluido" ? "text-primary" : "text-muted-foreground")}>
                    {STATUS_LABEL[a.status]}{a.paid ? " · pago" : ""}
                  </p>
                  {a.invoice_status && (
                    <p className="text-xs text-muted-foreground">
                      {a.invoice_status === "mes"
                        ? `Na nota do mês de ${fmt(a.starts_at, "MMMM")}${a.invoice_months?.invoice_number ? ` · nº ${a.invoice_months.invoice_number}` : ""}`
                        : a.invoice_status === "emitida"
                          ? `Nota${a.invoice_number ? ` nº ${a.invoice_number}` : " emitida"}`
                          : "Nota pedida"}
                    </p>
                  )}
                  {a.invoice_files && (
                    <button
                      type="button"
                      onClick={() => openInvoiceFile(a.invoice_files!).catch((err) => toast(friendlyError(err)))}
                      className="inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-2 hover:underline"
                    >
                      <Paperclip className="h-3 w-3" /> Abrir a nota
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          </>
        )
      )}

      {error && <p className="mt-4 rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
    </Sheet>

      {client && (
        <PackageSheet
          open={editingPackage !== null}
          onClose={() => setEditingPackage(null)}
          onSaved={() => {
            loadPackages(client.id).catch((err) => setError(friendlyError(err)));
            onSaved();
          }}
          clientId={client.id}
          clientName={client.name}
          pkg={editingPackage === "new" ? null : editingPackage}
        />
      )}
      {client && (
        <PrepaySheet
          open={prepaying}
          onClose={() => setPrepaying(false)}
          onSaved={() => {
            loadPackages(client.id).catch((err) => setError(friendlyError(err)));
            loadGifts(client.id).catch((err) => setError(friendlyError(err)));
            onSaved();
          }}
          client={{ id: client.id, name: client.name }}
        />
      )}
      {client && (
        <GiftCardSheet
          open={editingGift !== null}
          onClose={() => setEditingGift(null)}
          onSaved={() => {
            loadGifts(client.id).catch((err) => setError(friendlyError(err)));
            onSaved();
          }}
          buyerId={editingGift && editingGift !== "new" ? editingGift.buyer_id : client.id}
          buyerName={editingGift && editingGift !== "new" ? editingGift.buyer_name : client.name}
          gift={editingGift === "new" ? null : editingGift}
        />
      )}
    </>
  );
}

/** Pacote na ficha da cliente: sessões usadas, agendadas e disponíveis */
function PackageCard({ pkg: p, onOpen }: { pkg: PackageUsage; onOpen: () => void }) {
  const usedPct = Math.min(100, (p.used / p.sessions) * 100);
  const reservedPct = Math.min(100 - usedPct, (p.reserved / p.sessions) * 100);
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cx("w-full rounded-2xl border border-border/80 px-4 py-3 text-left transition-colors hover:bg-muted/50", p.state !== "ativo" && "opacity-75")}
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className="font-medium">{p.sessions} {p.sessions === 1 ? "sessão" : "sessões"} · {p.service_name}</span>
        <Badge
          className={
            p.state === "ativo" ? "bg-primary/10 text-primary" : p.state === "vencido" ? "bg-ochre/15 text-ochre" : "bg-muted text-muted-foreground"
          }
        >
          {PACKAGE_STATE_LABEL[p.state]}
        </Badge>
      </span>
      <span className="my-2 flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span className={p.state === "ativo" ? "bg-primary" : "bg-muted-foreground"} style={{ width: `${usedPct}%` }} />
        <span className="bg-primary/40" style={{ width: `${reservedPct}%` }} />
      </span>
      <span className="block text-sm text-muted-foreground">
        {plural(p.used, "usada", "usadas")}
        {p.reserved > 0 && ` · ${plural(p.reserved, "agendada", "agendadas")}`}
        {" · "}
        <strong className="font-medium text-foreground">{plural(p.available, "disponível", "disponíveis")}</strong>
      </span>
      <span className="mt-1 block text-xs text-muted-foreground">
        {brl(p.price)} · pago em {fmt(`${p.paid_at}T00:00:00`, "dd/MM/yy")} ({PAYMENT_LABEL[p.payment_method]})
        {p.expires_at ? ` · vale até ${fmt(`${p.expires_at}T00:00:00`, "dd/MM/yy")}` : " · sem validade"}
      </span>
    </button>
  );
}

/** Avaliação no Google na ficha: pedir pelo WhatsApp e marcar à mão quando ela avaliou (o Google não avisa o painel) */
function ReviewRow({ whatsapp, name, asked, done, onAsked, onDone }: {
  whatsapp: string | null;
  name: string;
  asked: string | null;
  done: string | null;
  onAsked: () => void;
  onDone: (done: boolean) => void;
}) {
  const day = (d: string) => fmt(`${d}T00:00:00`, "dd/MM");
  return (
    <div className="mt-3 rounded-2xl border border-border/80 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Star className={cx("h-4 w-4 shrink-0", done ? "fill-primary text-primary" : "text-muted-foreground")} aria-hidden="true" />
        <p className="min-w-0 flex-1 text-sm">
          <span className="font-medium">Avaliação no Google</span>
          <span className="block text-xs text-muted-foreground">
            {done ? `Avaliou em ${day(done)}` : asked ? `Pedimos em ${day(asked)} · aguardando` : "Ainda não pedimos"}
          </span>
        </p>
        {done ? (
          <button type="button" onClick={() => onDone(false)} className="text-xs text-muted-foreground underline-offset-2 hover:underline">
            Desfazer
          </button>
        ) : (
          <div className={cx("flex gap-1.5", asked ? "w-full pl-6 sm:w-auto sm:pl-0" : "shrink-0")}>
            {whatsapp && (
              <a
                href={waLink(whatsapp, reviewMessage(name))}
                target="_blank"
                rel="noopener noreferrer"
                onClick={onAsked}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              >
                {asked ? "Pedir de novo" : "Pedir"}
              </a>
            )}
            <button
              type="button"
              onClick={() => onDone(true)}
              className="inline-flex h-8 items-center gap-1 rounded-full border border-primary/50 px-3 text-xs font-medium text-primary hover:bg-primary/10"
            >
              <Check className="h-3.5 w-3.5" /> Avaliou
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Vale-presente na ficha de quem comprou: saldo, para quem e cartão para enviar */
function GiftCardItem({ gift: g, buyer, onOpen }: { gift: GiftCardUsage; buyer: ClientRow | null; onOpen: () => void }) {
  const day = (d: string) => fmt(`${d}T00:00:00`, "dd/MM/yy");
  const open = g.state === "ativo";
  return (
    <div className={cx("overflow-hidden rounded-2xl border", open ? "border-forest bg-forest text-white" : "border-border/80 opacity-80")}>
      <button type="button" onClick={onOpen} className="block w-full px-4 pb-2 pt-3 text-left">
        <span className="flex items-center justify-between gap-2">
          <span className={cx("text-[0.68rem] font-medium uppercase tracking-[0.18em]", open ? "text-[#C9C1B4]" : "text-muted-foreground")}>
            Vale-presente · <span className="font-mono tracking-wider">{g.code}</span>
          </span>
          {!open && (
            <Badge className={g.state === "vencido" ? "bg-ochre/15 text-ochre" : "bg-muted text-muted-foreground"}>{GIFT_STATE_LABEL[g.state]}</Badge>
          )}
        </span>
        <span className="mt-1 block font-serif text-xl leading-tight">{g.description}</span>
        <span className={cx("mt-0.5 block text-sm", open ? "text-white/75" : "text-muted-foreground")}>
          {!buyer ? `Presente de ${g.buyer_name}` : g.shared ? "Para distribuir" : g.recipient_name ? `Para ${g.recipient_name}` : "Para quem: ainda não informado"}
        </span>
        <span className={cx("mt-2.5 flex items-baseline justify-between gap-2 text-xs", open ? "text-[#C9C1B4]" : "text-muted-foreground")}>
          <span>Vale até {day(g.expires_at)}</span>
          <span>
            Saldo <strong className={cx("text-sm font-semibold", open && "text-white")}>{brl(g.balance)}</strong> de {brl(g.amount)}
          </span>
        </span>
        <span className={cx("mt-1 block text-[0.7rem]", open ? "text-white/60" : "text-muted-foreground")}>
          Pago em {day(g.paid_at)} ({PAYMENT_LABEL[g.payment_method]})
          {Number(g.reserved) > 0 && ` · ${brl(g.reserved)} em horário marcado`}
        </span>
      </button>
      {open && buyer?.whatsapp && (
        <a
          href={waLink(buyer.whatsapp, giftCardMessage(buyer.name, g))}
          target="_blank"
          rel="noopener noreferrer"
          className="flex h-10 items-center justify-center gap-2 border-t border-white/15 text-sm font-medium text-[#C9C1B4] hover:bg-white/5"
        >
          <MessageCircle className="h-4 w-4" /> Enviar cartão para {buyer.name.split(" ")[0]}
        </a>
      )}
    </div>
  );
}

/** Vale encontrado na busca: saldo na hora; tocar abre a ficha de quem recebeu (ou de quem comprou) */
function GiftHit({ gift: g, onOpen }: { gift: GiftCardUsage; onOpen: () => void }) {
  const open = g.state === "ativo";
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-3 rounded-2xl border border-border/80 bg-card px-4 py-3 text-left transition-colors hover:bg-muted/50"
    >
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary/10 text-primary"><Gift className="h-4 w-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">
          {g.shared ? "Para distribuir" : g.recipient_name ?? "Sem nome"} · {g.description}
        </span>
        <span className="block text-xs text-muted-foreground">
          <span className="font-mono">{g.code}</span> · presente de {g.buyer_name.split(" ")[0]} · vale até {fmt(`${g.expires_at}T00:00:00`, "dd/MM/yy")}
        </span>
      </span>
      <span className="shrink-0 text-right">
        <span className="block text-sm font-semibold tabular-nums">{brl(g.balance)}</span>
        {open ? (
          <span className="block text-[0.7rem] text-muted-foreground">de saldo</span>
        ) : (
          <Badge className={g.state === "vencido" ? "bg-ochre/15 text-ochre" : "bg-muted text-muted-foreground"}>{GIFT_STATE_LABEL[g.state]}</Badge>
        )}
      </span>
    </button>
  );
}
