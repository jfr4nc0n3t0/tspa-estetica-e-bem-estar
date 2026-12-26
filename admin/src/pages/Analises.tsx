import { useEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Link } from "wouter";
import { ChevronLeft, ChevronRight, MessageCircle, Star } from "lucide-react";
import { GoalSheet } from "../components/GoalSheet";
import { Card, ErrorBox, PageHeader, Segmented, SectionTitle, Spinner, cx } from "../components/ui";
import { useAppData } from "../lib/appData";
import {
  FEES_RATE,
  loadAnalytics,
  periodLabel,
  periodOf,
  shiftPeriod,
  workdaysLeft,
  type Analytics,
  type Kpis,
  type MonthMoney,
  type Opportunities,
  type Period,
  type PeriodKind,
  type Ranked,
} from "../lib/analytics";
import { friendlyError } from "../lib/errors";
import { goalFor, isPastMonth } from "../lib/goals";
import { brlRound, fmt, plural, toDateInput } from "../lib/format";
import { friendlyError as errorText } from "../lib/errors";
import { run, supabase } from "../lib/supabase";
import { useToast } from "../components/Toast";
import { SOURCE_LABEL } from "../lib/types";
import { giftExpiringMessage, missYouMessage, packageExpiringMessage, reviewMessage, waLink } from "../lib/whatsapp";

const TOP = 5;
const DAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const DAYS_LONG = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const SHIFTS = ["Manhã", "Tarde", "Noite"];
const SHIFTS_LONG = ["de manhã", "à tarde", "à noite"];

type Loaded = Awaited<ReturnType<typeof loadAnalytics>>;
type Tab = "resultados" | "fazer";

/** Mais → Análises: como o período está indo (Resultados) e o que vale fazer hoje (Para fazer agora). */
export default function Analises() {
  const { services, settings, goals } = useAppData();
  const [period, setPeriod] = useState<Period>(() => periodOf("mes", new Date()));
  const [tab, setTab] = useState<Tab>("resultados");
  const [data, setData] = useState<Loaded | null>(null);
  /** Avaliações pedidas agora (saem da lista sem recarregar) */
  const [asked, setAsked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    loadAnalytics(period, services)
      .then((d) => active && setData(d))
      .catch((err) => active && setError(friendlyError(err)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [period, services, attempt]);

  const o = data?.opportunities;
  const todo = o ? o.lapsed.length + o.reviews.toAsk.filter((c) => !asked.has(c.id)).length + o.expiring.length + o.giftsExpiring.length : 0;

  return (
    <div>
      <Link href="/mais" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronLeft className="h-4 w-4" /> Mais
      </Link>
      <PageHeader title="Análises" subtitle="Como o TSpa está indo e o que vale fazer agora" />

      <Segmented<Tab>
        value={tab}
        onChange={setTab}
        className="mb-4 md:max-w-[26rem]"
        options={[
          { value: "resultados", label: "Resultados" },
          { value: "fazer", label: todo > 0 ? `Para fazer agora (${todo})` : "Para fazer agora" },
        ]}
      />

      {tab === "resultados" && (
        <>
          <Chips<PeriodKind>
            label="Período"
            value={period.kind}
            onChange={(kind) => setPeriod(periodOf(kind, new Date()))}
            options={[["mes", "Mês"], ["ano", "Ano"], ["tudo", "Desde o início"]]}
          />
          <div className="flex items-center justify-between rounded-full bg-muted p-1">
            {period.kind !== "tudo" ? (
              <button type="button" onClick={() => setPeriod(shiftPeriod(period, -1))} aria-label={period.kind === "mes" ? "Mês anterior" : "Ano anterior"} className="grid h-9 w-9 place-items-center rounded-full hover:bg-card">
                <ChevronLeft className="h-5 w-5" />
              </button>
            ) : (
              <span className="h-9 w-9" />
            )}
            <span className="font-medium">{periodLabel(period)}</span>
            {period.kind !== "tudo" ? (
              <button type="button" onClick={() => setPeriod(shiftPeriod(period, 1))} aria-label={period.kind === "mes" ? "Próximo mês" : "Próximo ano"} className="grid h-9 w-9 place-items-center rounded-full hover:bg-card">
                <ChevronRight className="h-5 w-5" />
              </button>
            ) : (
              <span className="h-9 w-9" />
            )}
          </div>
        </>
      )}

      {error && <ErrorBox message={error} onRetry={() => setAttempt((n) => n + 1)} />}
      {!error && !data && loading && <Spinner />}
      {data && !error && (
        <div className={cx("transition-opacity", loading && "opacity-60")}>
          {tab === "resultados" ? (
            <Results period={period} goal={goalFor(goals, period.start, settings.monthly_goal)} {...data} />
          ) : (
            <Todo opportunities={data.opportunities} asked={asked} setAsked={setAsked} />
          )}
        </div>
      )}
    </div>
  );
}

/** "3% dos 67 horários": parte dos horários que já têm desfecho */
const share = (n: number, k: Kpis) => (k.settled ? (n / k.settled) * 100 : null);

function Results({ period, goal, analytics: a, previous, money }: Loaded & { period: Period; goal: number }) {
  const [svcBy, setSvcBy] = useState<"count" | "amount">("count");
  const [cliBy, setCliBy] = useState<"count" | "amount">("count");
  const services = svcBy === "count" ? a.services.filter((s) => s.count > 0) : [...a.services].filter((s) => s.amount > 0).sort((x, y) => y.amount - x.amount);
  const clients = cliBy === "count" ? a.clientsByVisits.filter((c) => c.count > 0) : a.clientsBySpend;
  const empty = a.concluded === 0 && a.revenue === 0;
  const before = previous?.kpis ?? null;
  const missed = share(a.missed, a);
  const cancelled = share(a.cancelled, a);

  return (
    <>
      {period.kind === "mes" && <Goal period={period} counts={a} goal={goal} />}
      {money && <Expenses period={period} income={a.revenue - a.fees} fees={a.fees} money={money} />}
      {period.kind === "mes" && <SectionTitle>Números do mês</SectionTitle>}

      <div className={cx("grid grid-cols-2 gap-2.5 md:grid-cols-4", period.kind !== "mes" && "mt-5")}>
        <Kpi label={period.kind === "mes" ? "entrou no mês" : "entrou no período"} value={brlRound(a.revenue)} now={a.revenue} before={before?.revenue} />
        <Kpi label="valor médio por visita" value={a.concluded ? brlRound(a.ticket) : "—"} now={a.concluded ? a.ticket : null} before={before?.concluded ? before.ticket : null} />
        <Kpi
          label="faltas"
          value={missed === null ? "—" : `${Math.round(missed)}%`}
          hint={a.settled ? `${a.missed} de ${plural(a.settled, "horário", "horários")}` : undefined}
          now={missed}
          before={before && share(before.missed, before)}
          points
          lowerIsBetter
        />
        <Kpi
          label="cancelamentos"
          value={cancelled === null ? "—" : `${Math.round(cancelled)}%`}
          hint={a.settled ? `${a.cancelled} de ${plural(a.settled, "horário", "horários")}` : undefined}
          now={cancelled}
          before={before && share(before.cancelled, before)}
          points
          lowerIsBetter
        />
      </div>
      {(previous || a.noStatus > 0) && (
        <div className="mt-2 space-y-1 text-xs text-muted-foreground">
          {previous && <p>▲▼ comparam com {previous.label}.</p>}
          {a.noStatus > 0 && (
            <p>
              {plural(a.noStatus, "atendimento já passou e está sem status: ainda não conta", "atendimentos já passaram e estão sem status: ainda não contam")} aqui.{" "}
              <Link href="/agenda?pendentes=1" className="font-medium text-primary">Resolver</Link>
            </p>
          )}
        </div>
      )}

      {empty ? (
        <Card className="mt-5 p-5 text-center text-sm text-muted-foreground">Nenhum atendimento concluído nem pagamento neste período.</Card>
      ) : (
        <>
          <SectionTitle>Serviços que mais saíram</SectionTitle>
          <Card className="p-4">
            <Chips value={svcBy} onChange={setSvcBy} options={[["count", "Quantidade"], ["amount", "Faturamento"]]} />
            <RankList
              items={services}
              by={svcBy}
              format={(r) => (svcBy === "count" ? { main: String(r.count), sub: r.amount > 0 ? brlRound(r.amount) : undefined } : { main: brlRound(r.amount), sub: r.count ? plural(r.count, "atendimento", "atendimentos") : undefined })}
            />
            {services[0] && <Tip>{services[0].label} foi o {svcBy === "count" ? "mais procurado" : "que mais faturou"}. Vale destacar no Instagram e no status do WhatsApp.</Tip>}
            {svcBy === "amount" && (
              <p className="mt-2 text-xs text-muted-foreground">
                Faturamento pelos pagamentos do período; pacote e crédito contam na venda.
                {a.otherIncome > 0 && ` Fora da lista: ${brlRound(a.otherIncome)} em outras entradas (produtos e avulsas).`}
              </p>
            )}
          </Card>

          <SectionTitle>Clientes do período</SectionTitle>
          <Card className="p-4">
            <Chips value={cliBy} onChange={setCliBy} options={[["count", "Mais vieram"], ["amount", "Mais gastaram"]]} />
            <RankList
              items={clients}
              by={cliBy}
              numbered
              format={(r) =>
                cliBy === "count"
                  ? { main: plural(r.count, "visita", "visitas"), sub: r.amount > 0 ? brlRound(r.amount) : undefined }
                  : { main: brlRound(r.amount), sub: r.count ? plural(r.count, "visita", "visitas") : undefined }
              }
            />
          </Card>

          <SectionTitle>Clientes que voltam</SectionTitle>
          <Loyalty {...a.loyalty} period={period} />

          <SectionTitle>Dias e horários mais procurados</SectionTitle>
          <Heat heat={a.heat} />
        </>
      )}

      <SectionTitle>De onde vêm as clientes</SectionTitle>
      <Sources leads={a.leads} />

      <SectionTitle>Pacotes e vales vendidos</SectionTitle>
      <div className="grid grid-cols-2 gap-2.5">
        <Count n={a.packagesSold} label={a.packagesSold === 1 ? "pacote no período" : "pacotes no período"} />
        <Count n={a.giftsSold.count} label={<>{a.giftsSold.count === 1 ? "vale no período" : "vales no período"}{a.giftsSold.amount > 0 && <> · {brlRound(a.giftsSold.amount)}</>}</>} />
      </div>

      <p className="mt-8 text-center text-xs text-muted-foreground">
        Atendimentos contam os concluídos. Dinheiro segue o Financeiro (data do pagamento).
      </p>
    </>
  );
}

/** Situação de hoje: não depende do período escolhido em Resultados */
function Todo({ opportunities: o, asked, setAsked }: { opportunities: Opportunities; asked: Set<string>; setAsked: Dispatch<SetStateAction<Set<string>>> }) {
  return (
    <>
      <SectionTitle>Pacotes e vales a usar</SectionTitle>
      <div className="grid grid-cols-2 gap-2.5">
        <Count n={o.sessionsToUse} label={o.sessionsToUse === 1 ? "sessão de pacote a usar" : "sessões de pacote a usar"} />
        <Count n={o.giftsOpen.count} label={<>{o.giftsOpen.count === 1 ? "vale em aberto" : "vales em aberto"}{o.giftsOpen.balance > 0 && <> · {brlRound(o.giftsOpen.balance)} já no caixa, a atender</>}</>} />
      </div>
      {o.expiring.length > 0 && (
        <Card className="mt-2.5 divide-y divide-border/70">
          <p className="px-4 pb-1 pt-3 text-xs text-muted-foreground">Pacotes que vencem nos próximos 30 dias</p>
          {o.expiring.map((x) => (
            <div key={x.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{x.client?.name ?? "Cliente"} · {x.service_name}</p>
                <p className="text-xs text-muted-foreground">
                  {plural(x.available, "sessão", "sessões")} · vence em {x.expires_at!.slice(8, 10)}/{x.expires_at!.slice(5, 7)}
                </p>
              </div>
              {x.client?.whatsapp && (
                <WaButton href={waLink(x.client.whatsapp, packageExpiringMessage(x.client.name, x.service_name, x.available, x.expires_at!))} label={`Lembrar ${x.client.name} do pacote`} />
              )}
            </div>
          ))}
        </Card>
      )}
      {o.giftsExpiring.length > 0 && (
        <Card className="mt-2.5 divide-y divide-border/70">
          <p className="px-4 pb-1 pt-3 text-xs text-muted-foreground">Vales que vencem nos próximos 7 dias (a mensagem vai para quem comprou)</p>
          {o.giftsExpiring.map((g) => (
            <div key={g.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{g.recipient_name ?? "Sem nome"} · {g.description}</p>
                <p className="text-xs text-muted-foreground">
                  saldo {brlRound(g.balance)} · vence em {fmt(`${g.expires_at}T00:00:00`, "dd/MM")} · de {g.buyer?.name.split(" ")[0] ?? "cliente"}
                </p>
              </div>
              {g.buyer?.whatsapp && (
                <WaButton href={waLink(g.buyer.whatsapp, giftExpiringMessage(g.buyer.name, g.recipient_name, Number(g.balance), g.expires_at))} label={`Lembrar ${g.buyer.name} do vale`} />
              )}
            </div>
          ))}
        </Card>
      )}

      <SectionTitle>Vale uma mensagem</SectionTitle>
      <Lapsed items={o.lapsed} />

      <SectionTitle>Avaliações no Google</SectionTitle>
      <Reviews reviews={o.reviews} asked={asked} setAsked={setAsked} />
    </>
  );
}

function Count({ n, label }: { n: number; label: ReactNode }) {
  return (
    <Card className="p-3.5">
      <p className="font-serif text-3xl leading-none">{n}</p>
      <p className="mt-1 text-xs text-muted-foreground">{label}</p>
    </Card>
  );
}

function Goal({ period, counts: c, goal }: { period: Period; counts: Kpis; goal: number }) {
  const [editing, setEditing] = useState<Date | null>(null);
  const over = period.end <= new Date();
  const left = workdaysLeft(period);
  const done = c.concluded;
  /** Tudo que já está na agenda do mês: concluídos, sem status e os que ainda vêm */
  const booked = done + c.noStatus + c.scheduled;
  const max = Math.max(goal, booked);
  const pct = (n: number) => `${Math.min(100, (n / max) * 100)}%`;
  const missing = goal - booked;
  let tip: ReactNode;
  if (done >= goal) tip = "Meta do mês alcançada. 🌿";
  else if (over) {
    const below = `${goal - done} abaixo da meta`;
    tip = c.noStatus > 0
      ? `Fechou ${below}, mas ${plural(c.noStatus, "atendimento ficou", "atendimentos ficaram")} sem status.`
      : `Ficou ${below}.`;
  } else if (missing <= 0) tip = "Já há atendimentos marcados para bater a meta, se todas vierem.";
  else tip = `Falta marcar ${missing} para bater a meta${left ? `: cerca de ${Math.ceil(missing / left)} por dia, em ${plural(left, "dia", "dias")} de atendimento` : ""}.`;
  const parts = [
    { key: "done", label: "Concluídos", n: done, color: "bg-primary" },
    { key: "noStatus", label: "Já passaram, sem status", n: c.noStatus, color: "bg-ochre", action: true },
    { key: "scheduled", label: "Agendados", n: c.scheduled, color: "bg-dusk" },
  ].filter((x) => x.key === "done" || x.n > 0);

  return (
    <>
      <SectionTitle
        action={
          <button type="button" onClick={() => setEditing(period.start)} className="text-xs font-medium text-primary">
            {isPastMonth(period.start) ? "Corrigir meta" : "Mudar meta"}
          </button>
        }
      >
        Meta do mês
      </SectionTitle>
      <GoalSheet month={editing} onClose={() => setEditing(null)} />
      <Card className="p-4">
        <p className="font-serif text-5xl leading-none">
          {over ? done : booked}
          <span className="ml-2 font-sans text-sm text-muted-foreground">de {goal} atendimentos</span>
        </p>
        <div className="mb-1.5 mt-4 h-2.5">
          <div className="flex h-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
            {parts.map((x) => <div key={x.key} className={x.color} style={{ width: pct(x.n) }} />)}
          </div>
        </div>
        <ul className="mt-3 space-y-1 text-sm">
          {parts.map((x) => (
            <li key={x.key} className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-1.5 text-muted-foreground"><span className={cx("h-2 w-2 shrink-0 rounded-full", x.color)} aria-hidden="true" /> {x.label}</span>
              <span className="tabular-nums">
                {x.action && <Link href="/agenda?pendentes=1" className="mr-2.5 text-xs font-medium text-primary">Resolver</Link>}
                <span className="font-medium">{x.n}</span>
              </span>
            </li>
          ))}
        </ul>
        <Tip>{tip}</Tip>
      </Card>
    </>
  );
}

/** O dinheiro que entrou no mês já cobre as despesas dele? (mesma conta do Resultado no Financeiro) */
function Expenses({ period, income, fees, money: m }: { period: Period; income: number; fees: number; money: MonthMoney }) {
  const [how, setHow] = useState(false);
  const over = period.end <= new Date();
  const month = fmt(period.start, "MMMM");
  const title = <SectionTitle action={<Link href="/financeiro" className="text-xs font-medium normal-case tracking-normal text-primary">Ver no Financeiro</Link>}>Despesas do mês</SectionTitle>;
  if (m.expenses <= 0)
    return (
      <>
        {title}
        <Card className="p-4 text-sm text-muted-foreground">Nenhuma despesa lançada em {month}. Cadastre aluguel, água, energia… no Financeiro para ver se o mês está coberto.</Card>
      </>
    );
  const diff = income - m.expenses;
  const covered = diff >= 0;
  const { ticket, productsPer, net } = m.visit;
  const visits = !covered && !over && net > 0 ? Math.ceil(-diff / net) : null;
  return (
    <>
      {title}
      <Card className="p-4">
        <p className="font-serif text-4xl leading-none">{brlRound(income)}</p>
        <p className="mt-1.5 text-sm text-muted-foreground">{over ? "entrou" : "já entrou"}, de {brlRound(m.expenses)} em despesas{fees > 0 && `. Já sem ${brlRound(fees)} de taxas do cartão`}</p>
        <div className="mt-4 h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
          <div className={cx("h-full rounded-full", covered ? "bg-primary" : "bg-ochre")} style={{ width: `${Math.min(100, (income / m.expenses) * 100)}%` }} />
        </div>
        <Tip>
          {covered
            ? `Despesas do mês cobertas${diff >= 1 ? `, com ${brlRound(diff)} de sobra` : ""}.`
            : over
              ? `O mês fechou com ${brlRound(-diff)} a menos que as despesas.`
              : `Faltam ${brlRound(-diff)} para cobrir o mês.`}
        </Tip>
        {(m.toReceive > 0 || m.paidElsewhere > 0 || m.projected > 0) && (
          <dl className="mt-3 space-y-1.5 text-sm">
            {[
              { label: `A receber dos atendimentos de ${month}`, value: m.toReceive },
              { label: `Atendimentos de ${month} pagos em outro mês`, value: m.paidElsewhere },
              { label: "Despesas fixas previstas, ainda não lançadas", value: m.projected },
            ]
              .filter((x) => x.value > 0)
              .map((x) => (
                <div key={x.label} className="flex items-baseline justify-between gap-3">
                  <dt className="text-muted-foreground">{x.label}</dt>
                  <dd className="shrink-0 font-medium tabular-nums">{brlRound(x.value)}</dd>
                </div>
              ))}
          </dl>
        )}
        {m.paidElsewhere > 0 && <p className="mt-2 text-xs text-muted-foreground">O que foi pago em outro mês conta nas entradas daquele mês, não aqui.</p>}
        {visits !== null && (
          <>
            <p className="mt-3 border-t border-border/70 pt-3 text-xs text-muted-foreground">
              Estimativa: {visits === 1 ? "falta cerca de 1 atendimento pago" : `faltam cerca de ${visits} atendimentos pagos`} neste mês.{" "}
              <button type="button" onClick={() => setHow((v) => !v)} className="font-medium text-primary" aria-expanded={how}>
                {how ? "Esconder a conta" : "Ver a conta"}
              </button>
            </p>
            {how && (
              <div className="mt-2 space-y-1 rounded-xl bg-muted/60 px-3 py-2.5 text-xs text-muted-foreground">
                <p className="flex justify-between"><span>Valor médio por visita (últimos 90 dias)</span><span className="font-medium text-foreground">{brlRound(ticket)}</span></p>
                <p className="flex justify-between"><span>− imposto e maquininha ({Math.round(FEES_RATE * 1000) / 10}%)</span><span>{brlRound(ticket * FEES_RATE)}</span></p>
                {productsPer > 0 && <p className="flex justify-between"><span>− produtos por atendimento</span><span>{brlRound(productsPer)}</span></p>}
                <p className="flex justify-between border-t border-border pt-1"><span>Sobra de cada atendimento</span><span className="font-medium text-foreground">{brlRound(net)}</span></p>
                <p className="pt-1">{brlRound(-diff)} ÷ {brlRound(net)} = cerca de {plural(visits, "atendimento", "atendimentos")}.</p>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}

function Kpi({ label, value, hint, now, before, points, lowerIsBetter }: {
  label: string;
  value: string;
  hint?: string;
  now: number | null;
  before: number | null | undefined;
  points?: boolean;
  lowerIsBetter?: boolean;
}) {
  let change: ReactNode = null;
  if (now !== null && before !== null && before !== undefined) {
    const diff = Math.round(points ? now - before : before > 0 ? ((now - before) / before) * 100 : 0);
    if (diff !== 0) {
      const up = diff > 0;
      change = (
        <span className={cx("whitespace-nowrap text-[0.7rem] font-semibold", up !== !!lowerIsBetter ? "text-primary" : "text-terracotta")}>
          {up ? "▲" : "▼"} {Math.abs(diff)}{points ? " p.p." : "%"}
        </span>
      );
    }
  }
  return (
    <Card className="p-3.5">
      <p className="font-serif text-[1.6rem] leading-tight">{value}</p>
      <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        {label} {change}
      </p>
      {hint && <p className="mt-0.5 text-[0.7rem] text-muted-foreground">{hint}</p>}
    </Card>
  );
}

function Chips<T extends string>({ value, onChange, options, label }: { label?: string; value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <div className="mb-3 flex gap-1.5" role="radiogroup" aria-label={label}>
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cx(
            "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
            value === v ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:text-foreground",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function RankList({ items, by, format, numbered = true }: { items: Ranked[]; by: "count" | "amount"; format: (r: Ranked) => { main: string; sub?: string }; numbered?: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, TOP);
  const max = Math.max(1, ...items.map((r) => r[by]));
  if (!items.length) return <p className="py-2 text-sm text-muted-foreground">Nada neste período.</p>;
  return (
    <>
      <ol className="divide-y divide-border/70">
        {shown.map((r, i) => {
          const f = format(r);
          return (
            <li key={r.key} className="flex items-center gap-3 py-2.5 first:pt-0">
              {numbered && <span className="w-4 font-serif text-lg text-muted-foreground/60">{i + 1}</span>}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{r.label}</p>
                {r.detail && <p className="truncate text-xs text-muted-foreground">{r.detail}</p>}
                <div className="mt-1 h-1.5 rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary/80" style={{ width: `${(r[by] / max) * 100}%` }} />
                </div>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-sm font-semibold">{f.main}</p>
                {f.sub && <p className="text-[0.7rem] text-muted-foreground">{f.sub}</p>}
              </div>
            </li>
          );
        })}
      </ol>
      {items.length > TOP && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 text-sm font-medium text-primary">
          {all ? "Mostrar menos" : `Ver todos (${items.length})`}
        </button>
      )}
    </>
  );
}

function Tip({ children }: { children: ReactNode }) {
  return <p className="mt-3 rounded-xl bg-primary/10 px-3 py-2 text-[0.8rem] leading-snug text-primary">{children}</p>;
}

function Loyalty({ seen, cameBack, novas, period }: Analytics["loyalty"] & { period: Period }) {
  if (!seen) return <Card className="p-4 text-sm text-muted-foreground">Nenhuma cliente atendida neste período.</Card>;
  const pct = Math.round((cameBack / seen) * 100);
  return (
    <Card className="p-4">
      <p className="font-serif text-3xl leading-none">
        {cameBack} <span className="font-sans text-sm text-muted-foreground">de {plural(seen, "cliente atendida", "clientes atendidas")}</span>
      </p>
      <div className="my-2.5 h-3 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">
        {pct}% já vieram mais de uma vez.{period.kind !== "tudo" && ` ${novas === 0 ? "Nenhuma é nova" : novas === 1 ? "1 é nova" : `${novas} são novas`} ${period.kind === "mes" ? "neste mês" : "neste ano"}.`}
      </p>
    </Card>
  );
}

function Heat({ heat }: { heat: number[][] }) {
  const days = useMemo(() => [1, 2, 3, 4, 5, 6, ...(heat[0].some((n) => n > 0) ? [0] : [])], [heat]);
  const max = Math.max(1, ...heat.flat());
  const total = heat.flat().reduce((s, n) => s + n, 0);
  const cells = days.flatMap((d) => [0, 1, 2].map((s) => ({ d, s, n: heat[d][s] })));
  const busiest = [...cells].sort((a, b) => b.n - a.n).slice(0, 2).filter((c) => c.n > 0);
  const quiet = cells.filter((c) => c.s < 2 && c.d !== 0).sort((a, b) => a.n - b.n).slice(0, 2);
  const say = (c: { d: number; s: number }) => `${DAYS_LONG[c.d]} ${SHIFTS_LONG[c.s]}`;
  return (
    <Card className="p-4">
      <div className="grid items-center gap-1 text-center text-[0.65rem] text-muted-foreground" style={{ gridTemplateColumns: `2.6rem repeat(${days.length}, 1fr)` }}>
        <span />
        {days.map((d) => <span key={d}>{DAYS[d]}</span>)}
        {SHIFTS.map((label, s) => (
          <Row key={label} label={label}>
            {days.map((d) => (
              <span
                key={d}
                title={`${DAYS[d]} · ${label}: ${heat[d][s]}`}
                className={cx("grid h-7 place-items-center rounded-md text-xs font-medium tabular-nums", heat[d][s] ? "text-foreground" : "text-muted-foreground")}
                style={{ background: heat[d][s] ? `hsl(var(--primary) / ${0.08 + 0.37 * (heat[d][s] / max)})` : "hsl(var(--muted))" }}
              >
                {heat[d][s]}
              </span>
            ))}
          </Row>
        ))}
      </div>
      {total >= 8 && busiest.length > 0 && (
        <Tip>
          Mais cheio: {busiest.map(say).join(" e ")}. Mais vazio: {quiet.map(say).join(" e ")}: bom momento para uma ação ou um convite.
        </Tip>
      )}
    </Card>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <span className="text-left">{label}</span>
      {children}
    </>
  );
}

function Sources({ leads }: { leads: Analytics["leads"] }) {
  if (!leads.length) return <Card className="p-4 text-sm text-muted-foreground">Nenhum lead neste período.</Card>;
  const max = Math.max(1, ...leads.map((l) => l.total));
  const best = leads.filter((l) => l.total >= 3).sort((a, b) => b.converted / b.total - a.converted / a.total)[0];
  return (
    <Card className="p-4">
      <ul className="divide-y divide-border/70">
        {leads.map((l) => (
          <li key={l.source} className="flex items-center gap-3 py-2.5 first:pt-0">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{SOURCE_LABEL[l.source]}</p>
              <div className="mt-1 h-1.5 rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary/80" style={{ width: `${(l.total / max) * 100}%` }} />
              </div>
            </div>
            <div className="text-right">
              <p className="text-sm font-semibold">{plural(l.total, "lead", "leads")}</p>
              <p className="text-[0.7rem] text-muted-foreground">{l.converted} {l.converted === 1 ? "virou cliente" : "viraram clientes"}</p>
            </div>
          </li>
        ))}
      </ul>
      {best && best.converted > 0 && (
        <Tip>
          {SOURCE_LABEL[best.source]} é a origem que mais vira cliente: {best.converted} de {best.total}.
          {best.source === "indicacao" ? " Vale um mimo para quem indica." : ""}
        </Tip>
      )}
    </Card>
  );
}

function Lapsed({ items }: { items: Opportunities["lapsed"] }) {
  const [all, setAll] = useState(false);
  if (!items.length) return <Card className="p-4 text-sm text-muted-foreground">Ninguém sumido há mais de 60 dias. 🌿</Card>;
  const shown = all ? items : items.slice(0, TOP);
  return (
    <Card className="divide-y divide-border/70">
      <p className="px-4 pb-1 pt-3 text-xs text-muted-foreground">Gastavam bem e não vêm há mais de 60 dias</p>
      {shown.map((c) => (
        <div key={c.id} className="flex items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{c.name}</p>
            <p className="text-xs text-muted-foreground">
              {brlRound(c.total_spent)} no total · {c.days} dias sem vir
            </p>
          </div>
          {c.whatsapp && <WaButton href={waLink(c.whatsapp, missYouMessage(c.name))} label={`Mandar mensagem para ${c.name}`} />}
        </div>
      ))}
      {items.length > TOP && (
        <button type="button" onClick={() => setAll((v) => !v)} className="w-full px-4 py-2.5 text-left text-sm font-medium text-primary">
          {all ? "Mostrar menos" : `Ver todas (${items.length})`}
        </button>
      )}
    </Card>
  );
}

/** Pedir avaliação no Google para todas que já vieram (uma vez por cliente) */
function Reviews({ reviews, asked, setAsked }: { reviews: Opportunities["reviews"]; asked: Set<string>; setAsked: Dispatch<SetStateAction<Set<string>>> }) {
  const toast = useToast();
  const [all, setAll] = useState(false);
  const list = reviews.toAsk.filter((c) => !asked.has(c.id));
  const shown = all ? list : list.slice(0, TOP);

  async function markAsked(id: string) {
    setAsked((s) => new Set(s).add(id));
    try {
      await run(supabase.from("clients").update({ review_asked_at: toDateInput(new Date()) }).eq("id", id));
    } catch (err) {
      setAsked((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
      toast(errorText(err), "error");
    }
  }

  return (
    <>
      <div className="grid grid-cols-3 gap-2.5">
        {[
          { n: reviews.done, label: reviews.done === 1 ? "avaliou" : "avaliaram" },
          { n: reviews.waiting + asked.size, label: "pedidos sem resposta" },
          { n: list.length, label: "falta pedir" },
        ].map((k) => (
          <Card key={k.label} className="p-3.5">
            <p className="font-serif text-3xl leading-none">{k.n}</p>
            <p className="mt-1 text-xs text-muted-foreground">{k.label}</p>
          </Card>
        ))}
      </div>
      {list.length > 0 && (
        <Card className="mt-2.5 divide-y divide-border/70">
          <p className="px-4 pb-1 pt-3 text-xs text-muted-foreground">Falta pedir avaliação · das visitas mais recentes para as mais antigas</p>
          {shown.map((c) => (
            <div key={c.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{c.name}</p>
                <p className="text-xs text-muted-foreground">
                  {c.last_visit ? `última visita ${fmt(c.last_visit, "dd/MM")}` : "sem visita"} · {plural(c.visits, "visita", "visitas")}
                </p>
              </div>
              {c.whatsapp ? (
                <a
                  href={waLink(c.whatsapp, reviewMessage(c.name))}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => markAsked(c.id)}
                  aria-label={`Pedir avaliação para ${c.name}`}
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-border text-primary hover:bg-primary/10"
                >
                  <Star className="h-4 w-4" />
                </a>
              ) : (
                <span className="text-xs text-muted-foreground">sem WhatsApp</span>
              )}
            </div>
          ))}
          {list.length > TOP && (
            <button type="button" onClick={() => setAll((v) => !v)} className="w-full px-4 py-2.5 text-left text-sm font-medium text-primary">
              {all ? "Mostrar menos" : `Ver todas (${list.length})`}
            </button>
          )}
        </Card>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Ao tocar, abre o WhatsApp e a cliente sai da lista. Se tocou sem querer, dá para pedir de novo na ficha dela. Quando ela avaliar, marque na ficha dela (o Google não avisa o painel).
        Peça para todas, sem oferecer nada em troca: é a regra do Google.
      </p>
    </>
  );
}

function WaButton({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-border text-primary hover:bg-primary/10"
    >
      <MessageCircle className="h-4 w-4" />
    </a>
  );
}
