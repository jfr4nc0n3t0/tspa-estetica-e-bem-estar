import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { subDays } from "date-fns";
import { ArrowUpDown, Cake, CalendarPlus, Check, Gift, MessageCircle, Plus, Search } from "lucide-react";
import { useLocation, useRoute, useSearch } from "wouter";
import { DataList, type DataColumn } from "../components/DataList";
import { Pagination } from "../components/Pagination";
import { MenuOption, MenuSection, Popover } from "../components/Popover";
import { useSchedule } from "../components/ScheduleProvider";
import { Badge, Button, Empty, ErrorBox, Input, PageHeader, Spinner, cx } from "../components/ui";
import { birthdayThisMonth, birthdayToday, daysAgo, expiryNote } from "../lib/clients";
import { friendlyError } from "../lib/errors";
import { brl, brlRound, cap, fmt, normalize, phone, plural, toDateInput } from "../lib/format";
import { useLoad } from "../lib/hooks";
import { run, supabase } from "../lib/supabase";
import { GIFT_STATE_LABEL, type ClientOverview, type ClientRow, type GiftCardUsage } from "../lib/types";
import { birthdayMessage, birthdayMonthMessage, clientMessage, waLink } from "../lib/whatsapp";
import { pendingGiftFor } from "../lib/giftCards";
import { PrepaySheet } from "./PrepaySheet";
import { PaidList, loadPaidUnscheduled, type PaidItem } from "./Pagos";
import { ClientFormSheet } from "./ClientFormSheet";
import { ClientPage } from "./ClientPage";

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
  const [creating, setCreating] = useState(false);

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
  // Vales e créditos em aberto (coluna Situação)
  const openGifts = useLoad(async () => (await run(supabase.from("gift_card_usage").select("*").eq("state", "ativo").gt("balance", 0))) as GiftCardUsage[], []);
  const schedule = useSchedule();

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
    openGifts.reload();
  }

  // Vindo de outra tela (?cliente=ID, ex.: atalho no vale-presente): abre a ficha dela
  const urlSearch = useSearch();
  const [, goTo] = useLocation();
  // A ficha (/clientes/ID) abre no lugar da lista, que continua guardada: ao voltar, busca, filtro e rolagem estão iguais
  const [, params] = useRoute("/clientes/:id");
  const openId = params?.id;
  const listScroll = useRef(0);
  const fromList = useRef(false);

  function openById(id: string) {
    if (!openId) {
      listScroll.current = window.scrollY;
      fromList.current = true;
    }
    goTo(`/clientes/${id}`, { replace: Boolean(openId) });
  }

  useLayoutEffect(() => {
    window.scrollTo(0, openId ? 0 : listScroll.current);
    if (!openId) fromList.current = false;
  }, [openId]);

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
    goTo(`/clientes/${id}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlSearch]);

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

  const filterOptions = (
    [
      { value: "todas", label: "Todas", count: ov?.total },
      { value: "pagou", label: "Pagou, falta agendar", count: paid.data ? paidClients : undefined },
      { value: "sumidas", label: "Sumidas", count: ov?.lapsed },
      { value: "recorrentes", label: "Recorrentes", count: ov?.loyal },
      { value: "novas", label: "Novas", count: ov?.recent },
      { value: "nunca", label: "Nunca vieram", count: ov?.never },
      { value: "repetidas", label: "Repetidas", count: ov?.duplicates },
    ] as { value: Filter; label: string; count?: number }[]
  )
    // Filtro sem ninguém não ocupa espaço
    .filter((f) => f.value === "todas" || f.value === filter || Boolean(f.count));

  const situationOf = (c: ClientRow) => clientSituation(c, openGifts.data, paid.data);
  // Para comparar cadastros repetidos ou conferir uma busca por número, o WhatsApp aparece na linha
  const showPhone = filter === "repetidas" || debounced.replace(/\D/g, "").length >= 3;

  const subtitle = ov
    ? [plural(ov.total, "cadastrada", "cadastradas"), ov.total ? `${ov.active} ativas` : "", ov.lapsed ? `${ov.lapsed} sumidas` : ""].filter(Boolean).join(" · ")
    : undefined;

  const columns: DataColumn<ClientRow>[] = [
    {
      key: "cliente",
      header: "Cliente",
      width: "minmax(0,1.5fr)",
      cell: (c) => (
        <div className="flex items-center gap-3">
          <Avatar name={c.name} />
          <div className="min-w-0">
            <p className="truncate font-medium">{c.name}</p>
            <p className="truncate text-sm text-muted-foreground">{clientSummary(c, showPhone)}</p>
          </div>
        </div>
      ),
    },
    { key: "situacao", header: "Situação", width: "minmax(0,1.2fr)", cell: (c) => <SituationCell situation={situationOf(c)} /> },
    {
      key: "ultima",
      header: "Última visita",
      width: "minmax(0,1fr)",
      cell: (c) =>
        c.last_visit ? (
          <>
            <span className="block">{cap(daysAgo(c.days_since_last))}</span>
            <span className="block text-sm tabular-nums text-muted-foreground">{fmt(c.last_visit, "dd/MM/yy")}</span>
          </>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      key: "proxima",
      header: "Próxima",
      width: "minmax(0,1fr)",
      cell: (c) =>
        c.next_visit ? (
          <>
            <span className="block font-medium tabular-nums text-primary">{fmt(c.next_visit, "dd/MM")}</span>
            <span className="block text-sm tabular-nums text-muted-foreground">{fmt(c.next_visit, "HH:mm")}</span>
          </>
        ) : (
          <span className="text-sm text-muted-foreground">Sem horário</span>
        ),
    },
  ];

  if (openId) {
    return (
      <ClientPage
        key={openId}
        id={openId}
        initial={visibleRows?.find((c) => c.id === openId)}
        openGifts={openGifts.data}
        paid={paid.data}
        // Veio da lista: volta no histórico, para o botão "voltar" do celular não reabrir a ficha
        onBack={() => (fromList.current ? window.history.back() : goTo("/clientes"))}
        onChanged={reloadAll}
        onDeleted={() => {
          reloadAll();
          goTo("/clientes", { replace: true });
        }}
        onOpenOther={openById}
      />
    );
  }

  return (
    <>
      <PageHeader
        title="Clientes"
        subtitle={subtitle}
        action={
          <Button onClick={() => setCreating(true)} aria-label="Nova cliente">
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
              aria-label={`Ordenar: ${SORT_LABEL[sort]}`}
              className={cx(
                "flex h-11 min-w-11 items-center justify-center gap-2 rounded-xl border px-3 text-sm transition-colors",
                sort !== "nome" || open ? "border-primary bg-primary/10 text-primary" : "border-input bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              <ArrowUpDown className="h-4 w-4" />
              <span className="hidden whitespace-nowrap md:inline">{SORT_LABEL[sort]}</span>
            </button>
          )}
        >
          {(close) => (
            <div role="menu">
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

      <div role="group" aria-label="Filtrar clientes" className="no-scrollbar -mx-4 mt-3 flex gap-2 overflow-x-auto px-4 md:mx-0 md:flex-wrap md:px-0">
        {filterOptions.map((f) => (
          <button
            key={f.value}
            type="button"
            aria-pressed={filter === f.value}
            onClick={() => setFilter(f.value)}
            className={cx(
              "flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-4 text-sm transition-colors",
              filter === f.value ? "border-primary bg-primary font-medium text-primary-foreground" : "border-input text-foreground/80 hover:bg-muted/60",
            )}
          >
            {f.label}
            {f.count !== undefined && <span className="tabular-nums opacity-70">{f.count}</span>}
          </button>
        ))}
      </div>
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
            mobile={(c) => <MobileRow client={c} situation={situationOf(c)} showPhone={showPhone} />}
            onRowClick={(c) => openById(c.id)}
            tableFrom="lg"
            trailingClassName="w-[6.25rem]"
            trailing={(c) => {
              const situation = situationOf(c);
              return (
                <RowActions
                  client={c}
                  birthday={situation?.birthday ?? false}
                  onSchedule={() => schedule({ clientId: c.id, giftId: situation?.giftId, packageId: situation?.packageId }, reloadAll)}
                />
              );
            }}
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
      <ClientFormSheet
        client={null}
        section={creating ? "cadastro" : null}
        onClose={() => setCreating(false)}
        onSaved={(id) => {
          reloadAll();
          openById(id);
        }}
        onOpenOther={(id) => {
          setCreating(false);
          openById(id);
        }}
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

type Situation = { label: string; detail?: string; tone: "primary" | "ochre" | "danger" | "muted"; giftId?: string; packageId?: string; birthday?: boolean };

/** O aviso mais importante da cliente (um só). null: vales e pacotes ainda carregando */
function clientSituation(c: ClientRow, gifts: GiftCardUsage[] | null | undefined, paid: PaidItem[] | null | undefined): Situation | null {
  if (birthdayToday(c.birthday)) return { label: "Aniversário hoje", tone: "primary", birthday: true };
  if (Number(c.to_receive) > 0) return { label: "A receber", detail: brl(c.to_receive), tone: "danger" };

  const today = toDateInput(new Date());
  const gift = pendingGiftFor(gifts ?? [], c, today);
  if (gift) {
    return { label: gift.kind === "credito" ? "Crédito a usar" : "Vale a usar", detail: expiryNote(gift.expires_at) ?? brl(gift.balance), tone: "ochre", giftId: gift.id };
  }
  const item = paid?.find((i) => i.clientId === c.id);
  if (item) {
    return { label: item.giftId ? "Crédito a usar" : "Pacote a usar", detail: expiryNote(item.expiresAt) ?? item.title, tone: "ochre", giftId: item.giftId ?? undefined, packageId: item.packageId ?? undefined };
  }
  if (birthdayThisMonth(c.birthday)) return { label: "Aniversário no mês", detail: `dia ${fmt(c.birthday!, "dd/MM")}`, tone: "primary", birthday: true };
  if (isLapsed(c)) return { label: "Sumida", tone: "ochre" };
  if (c.has_duplicate) return { label: "Cadastro repetido", tone: "danger" };
  if (!c.visits) return { label: isNew(c) ? "Nova" : "Nunca veio", tone: "muted" };
  return gifts && paid ? { label: "Em dia", tone: "muted" } : null;
}

const SITUATION_TONE = { primary: "text-primary", ochre: "text-ochre", danger: "text-danger", muted: "text-muted-foreground" };

function SituationCell({ situation: s }: { situation: Situation | null }) {
  if (!s) return null;
  return (
    <>
      <span className={cx("block truncate", s.tone !== "muted" && "font-medium", SITUATION_TONE[s.tone])}>{s.label}</span>
      {s.detail && <span className="block truncate text-sm text-muted-foreground">{s.detail}</span>}
    </>
  );
}

function clientSummary(c: ClientRow, showPhone: boolean) {
  if (showPhone) return c.whatsapp ? phone(c.whatsapp) : "Sem WhatsApp";
  return c.visits ? `${plural(c.visits, "visita", "visitas")} · ${brlRound(c.total_spent)}` : "Sem visitas ainda";
}

function MobileRow({ client: c, situation: s, showPhone }: { client: ClientRow; situation: Situation | null; showPhone: boolean }) {
  return (
    <>
      <p className="truncate font-medium">{c.name}</p>
      <p className="truncate text-sm text-muted-foreground">
        {showPhone ? (
          clientSummary(c, true)
        ) : c.next_visit ? (
          <>Próxima <span className="text-primary">{fmt(c.next_visit, "dd/MM 'às' HH:mm")}</span></>
        ) : c.last_visit ? (
          `Veio ${daysAgo(c.days_since_last)}`
        ) : (
          "Sem visitas ainda"
        )}
      </p>
      {s && s.tone !== "muted" && (
        <p className={cx("truncate text-sm", SITUATION_TONE[s.tone])}>{[s.label, s.detail].filter(Boolean).join(" · ")}</p>
      )}
    </>
  );
}

/** WhatsApp e Agendar sem abrir a ficha. No aniversário, a mensagem já vai com os parabéns. */
function RowActions({ client: c, birthday, onSchedule }: { client: ClientRow; birthday: boolean; onSchedule: () => void }) {
  const text = !birthday ? clientMessage(c.name) : birthdayToday(c.birthday) ? birthdayMessage(c.name) : birthdayMonthMessage(c.name, c.birthday!);
  const button = "grid h-11 w-11 place-items-center rounded-full text-primary hover:bg-primary/10";
  return (
    <span className="flex w-full justify-end">
      {c.whatsapp && (
        <a
          href={waLink(c.whatsapp, text)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={birthday ? `Enviar mensagem de aniversário para ${c.name}` : `WhatsApp de ${c.name}`}
          title={birthday ? "Enviar mensagem de aniversário" : "WhatsApp"}
          className={button}
        >
          {birthday ? <Cake className="h-[18px] w-[18px]" /> : <MessageCircle className="h-[18px] w-[18px]" />}
        </a>
      )}
      <button type="button" onClick={onSchedule} aria-label={`Agendar ${c.name}`} title="Agendar" className={button}>
        <CalendarPlus className="h-[18px] w-[18px]" />
      </button>
    </span>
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
          {g.shared ? "Para várias pessoas" : g.recipient_name ?? "Sem nome"} · {g.description}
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
