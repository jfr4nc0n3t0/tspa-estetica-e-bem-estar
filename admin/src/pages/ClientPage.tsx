import { useState, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, Cake, CalendarClock, CalendarPlus, Check, ChevronDown, Ellipsis, Gift, MessageCircle, Package, Paperclip, Star, Wallet } from "lucide-react";
import { useConfirm } from "../components/Confirm";
import { MenuOption, Popover } from "../components/Popover";
import { useSchedule } from "../components/ScheduleProvider";
import { useToast } from "../components/Toast";
import { Button, Card, Empty, ErrorBox, Segmented, Spinner, cx } from "../components/ui";
import { birthdayToday, daysAgo, expiryNote, expiryText } from "../lib/clients";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { brl, cap, fmt, formatAddress, maskCpf, phone, plural, toDateInput } from "../lib/format";
import { pendingGiftFor } from "../lib/giftCards";
import { useLoad } from "../lib/hooks";
import { INVOICE_FILE_COLS, openInvoiceFile } from "../lib/invoiceFiles";
import { OPEN_STATUSES } from "../lib/pending";
import { run, supabase } from "../lib/supabase";
import { GIFT_STATE_LABEL, PACKAGE_STATE_LABEL, PRESSURE_LABEL, STATUS_LABEL, type Appointment, type ClientRow, type GiftCardUsage, type InvoiceFile, type PackageUsage } from "../lib/types";
import { birthdayMessage, clientMessage, giftCardMessage, reviewMessage, waLink } from "../lib/whatsapp";
import { AppointmentSheet } from "./AppointmentSheet";
import { ClientFormSheet, type ClientSection } from "./ClientFormSheet";
import { GiftCardSheet } from "./GiftCardSheet";
import { GiftDetailsSheet } from "./GiftDetailsSheet";
import { PackageSheet } from "./PackageSheet";
import type { PaidItem } from "./Pagos";
import { PrepaySheet } from "./PrepaySheet";

/** Quantas visitas aparecem antes de "Ver todas" */
const VISITS_SHOWN = 6;

/** Atendimento no histórico da cliente (com o número da nota do mês, se entrou nela) */
type HistoryRow = Appointment & { invoice_months?: { invoice_number: string | null } | null; invoice_files?: InvoiceFile | null };

/** Vales que comprou, que recebeu e os que usou em algum atendimento (vale de várias pessoas) */
async function loadGifts(clientId: string) {
  const usedIn = (await run(
    supabase.from("appointments").select("gift_card_id").eq("client_id", clientId).not("gift_card_id", "is", null),
  )) as { gift_card_id: string }[];
  const ids = [...new Set(usedIn.map((a) => a.gift_card_id))];
  return (await run(
    supabase
      .from("gift_card_usage")
      .select("*")
      .or([`buyer_id.eq.${clientId}`, `recipient_id.eq.${clientId}`, ...(ids.length ? [`id.in.(${ids.join(",")})`] : [])].join(","))
      .order("created_at", { ascending: false }),
  )) as GiftCardUsage[];
}

type ClientPageProps = {
  id: string;
  /** Linha da lista: a página aparece na hora, enquanto os dados atualizam */
  initial?: ClientRow;
  /** Vales e pagamentos em aberto, os mesmos da lista */
  openGifts: GiftCardUsage[] | null;
  paid: PaidItem[] | null;
  onBack: () => void;
  onChanged: () => void;
  onDeleted: () => void;
  onOpenOther: (id: string) => void;
};

/** Ficha da cliente em página própria (/clientes/ID) */
export function ClientPage(props: ClientPageProps) {
  const { id, initial, onBack } = props;
  const load = useLoad(async () => (await run(supabase.from("client_list").select("*").eq("id", id).maybeSingle())) as ClientRow | null, [id]);
  const client = load.data ?? (load.loading ? initial : undefined);

  return (
    <>
      <button type="button" onClick={onBack} className="-ml-2 mb-2 inline-flex h-10 items-center gap-1.5 rounded-full px-2 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Clientes
      </button>
      {client ? (
        <ClientDetails {...props} client={client} reload={load.reload} />
      ) : load.error ? (
        <ErrorBox message={load.error} onRetry={load.reload} />
      ) : load.loading ? (
        <Spinner />
      ) : (
        <Empty title="Cliente não encontrada">Ela pode ter sido excluída.</Empty>
      )}
    </>
  );
}

function ClientDetails({ client, reload, openGifts, paid, onChanged, onDeleted, onOpenOther }: ClientPageProps & { client: ClientRow; reload: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const schedule = useSchedule();
  const { refreshPending } = useAppData();
  const [tab, setTab] = useState<"visitas" | "compras">("visitas");
  const [allVisits, setAllVisits] = useState(false);
  const [editing, setEditing] = useState<ClientSection | null>(null);
  const [editingPackage, setEditingPackage] = useState<PackageUsage | "new" | null>(null);
  const [openGift, setOpenGift] = useState<GiftCardUsage | "new" | null>(null);
  const [prepaying, setPrepaying] = useState(false);
  const [openAppointment, setOpenAppointment] = useState<Appointment | null>(null);

  const visits = useLoad(
    async () =>
      (await run(
        supabase.from("appointments").select(`*, invoice_months(invoice_number), invoice_files(${INVOICE_FILE_COLS})`).eq("client_id", client.id).order("starts_at", { ascending: false }),
      )) as HistoryRow[],
    [client.id],
  );
  const purchases = useLoad(async () => {
    const [packages, gifts] = await Promise.all([
      run(supabase.from("package_usage").select("*").eq("client_id", client.id).order("created_at", { ascending: false })) as Promise<PackageUsage[]>,
      loadGifts(client.id),
    ]);
    return { packages, gifts };
  }, [client.id]);
  const history = visits.data;
  const packages = purchases.data?.packages ?? null;
  const gifts = purchases.data?.gifts ?? null;

  /** Depois de qualquer mudança: atualiza a página e a lista por trás, sem sair do lugar */
  function refresh() {
    reload();
    visits.reload();
    purchases.reload();
    onChanged();
  }

  const scheduleClient = (giftId?: string, packageId?: string) => schedule({ clientId: client.id, giftId, packageId }, refresh);

  /** Avaliação no Google: registra que pedimos (ao abrir o WhatsApp) ou que ela avaliou */
  async function markReview(field: "review_asked_at" | "reviewed_at", value: string | null) {
    try {
      await run(supabase.from("clients").update({ [field]: value }).eq("id", client.id));
      reload();
      onChanged();
    } catch (err) {
      toast(friendlyError(err));
    }
  }

  async function remove() {
    const ok = await confirm({
      title: "Excluir cliente?",
      message: (
        <>
          <strong className="text-foreground">{client.name}</strong> será excluída junto com o histórico de agendamentos e as entradas ligadas a eles. Não dá para desfazer.
        </>
      ),
    });
    if (!ok) return;
    try {
      await run(supabase.from("clients").delete().eq("id", client.id));
      toast("Cliente excluída.");
      onDeleted();
    } catch (err) {
      toast(friendlyError(err));
    }
  }

  const gift = pendingGiftFor(openGifts ?? [], client, toDateInput(new Date()));
  // Pacotes e créditos com saldo (o vale acima não se repete)
  const unused = (paid ?? []).filter((i) => i.clientId === client.id && i.giftId !== gift?.id);
  const nextAppointment = client.next_visit ? history?.find((a) => a.starts_at === client.next_visit && OPEN_STATUSES.includes(a.status)) : undefined;
  const address = formatAddress(client);
  const extras = [
    client.visits > 0 && `Ticket médio ${brl(client.avg_ticket)}`,
    client.no_shows > 0 && plural(client.no_shows, "falta", "faltas"),
  ].filter(Boolean).join(" · ");
  const hasCare = client.allergies || client.pregnant || client.massage_pressure || client.preferences;
  const shownVisits = allVisits ? history : history?.slice(0, VISITS_SHOWN);

  return (
    <>
      <header className="mb-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="font-serif text-[2rem] font-medium leading-tight md:text-4xl">{client.name}</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">{client.first_visit ? `Cliente desde ${fmt(client.first_visit, "MMMM 'de' yyyy")}` : "Ainda não veio"}</p>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          {client.whatsapp && (
            <a href={waLink(client.whatsapp, clientMessage(client.name))} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full border border-input px-5 text-sm font-medium hover:bg-muted">
              <MessageCircle className="h-4 w-4" /> WhatsApp
            </a>
          )}
          <Button className="flex-1" onClick={() => scheduleClient()}>
            <CalendarPlus className="h-4 w-4" /> Agendar
          </Button>
          <Popover
            trigger={({ open, toggle }) => (
              <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label="Mais opções" className="grid h-11 w-11 place-items-center rounded-full border border-input text-muted-foreground hover:bg-muted">
                <Ellipsis className="h-5 w-5" />
              </button>
            )}
          >
            {(close) => (
              <div role="menu">
                <MenuOption selected={false} tone="danger" onSelect={() => { close(); remove(); }}>Excluir cliente</MenuOption>
              </div>
            )}
          </Popover>
        </div>
      </header>

      {/* Celular: avisos, cuidados e cadastro juntos, números e visitas. Computador: quem ela é à esquerda, o que aconteceu à direita. */}
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[20rem_minmax(0,1fr)] lg:items-start lg:gap-5">
        <div className="contents lg:flex lg:flex-col lg:gap-4">
          <Card className="order-2 p-4">
            <CardTitle onEdit={() => setEditing("cuidados")} editLabel="Editar cuidados">Cuidados</CardTitle>
            {hasCare ? (
              <div className="mt-2 space-y-1.5 text-[0.95rem]">
                {client.allergies && (
                  <p className="flex items-start gap-2 font-medium text-ochre">
                    <AlertTriangle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" /> Alergia: {client.allergies}
                  </p>
                )}
                {client.pregnant && <p className="font-medium text-ochre">Gestante</p>}
                {client.massage_pressure && <p>Pressão {PRESSURE_LABEL[client.massage_pressure].toLowerCase()}</p>}
                {client.preferences && <p className="whitespace-pre-line text-muted-foreground">{client.preferences}</p>}
              </div>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">Nada registrado. Pergunte sobre alergias antes do atendimento.</p>
            )}
          </Card>

          <Card className="order-2 p-4">
            <CardTitle onEdit={() => setEditing("cadastro")} editLabel="Editar cadastro">Cadastro</CardTitle>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-[0.95rem]">
              <Info label="WhatsApp">{client.whatsapp && phone(client.whatsapp)}</Info>
              <Info label="Aniversário">{client.birthday && fmt(`${client.birthday}T00:00:00`, "dd/MM/yyyy")}</Info>
              <Info label="CPF" wide>{client.cpf && maskCpf(client.cpf)}</Info>
              <Info label="Endereço" wide>{address}</Info>
              {client.notes && <Info label="Observações" wide><span className="whitespace-pre-line">{client.notes}</span></Info>}
            </dl>
          </Card>

          {(client.visits > 0 || client.review_asked_at || client.reviewed_at) && (
            <div className="order-5">
              <ReviewRow
                whatsapp={client.whatsapp}
                name={client.name}
                asked={client.review_asked_at}
                done={client.reviewed_at}
                onAsked={() => markReview("review_asked_at", toDateInput(new Date()))}
                onDone={(v) => markReview("reviewed_at", v ? toDateInput(new Date()) : null)}
              />
            </div>
          )}
        </div>

        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-4">
          <div className="order-1 space-y-2 empty:hidden">
            {birthdayToday(client.birthday) && (
              <Notice icon={Cake} title="Aniversário hoje">
                {client.whatsapp && (
                  <a href={waLink(client.whatsapp, birthdayMessage(client.name))} target="_blank" rel="noopener noreferrer" className={NOTICE_ACTION}>
                    Enviar parabéns
                  </a>
                )}
              </Notice>
            )}
            {Number(client.to_receive) > 0 && <Notice icon={Wallet} tone="danger" title={`A receber ${brl(client.to_receive)}`} detail="Atendimento concluído sem pagamento" />}
            {client.next_visit && (
              <Notice icon={CalendarClock} title={`Próximo horário: ${fmt(client.next_visit, "dd/MM 'às' HH:mm")}`} detail={nextAppointment?.service_name}>
                {nextAppointment && (
                  <button type="button" onClick={() => setOpenAppointment(nextAppointment)} className={NOTICE_ACTION}>
                    Abrir agendamento
                  </button>
                )}
              </Notice>
            )}
            {gift && (
              <Notice
                icon={Gift}
                tone="ochre"
                title={`${gift.kind === "credito" ? "Tem um crédito" : gift.buyer_id === client.id ? "Tem um vale-presente" : "Ganhou um vale-presente"} de ${brl(gift.balance)}`}
                detail={[
                  gift.description !== "Valor livre" && gift.kind !== "credito" && gift.description,
                  gift.buyer_id !== client.id && `de ${gift.buyer_name}`,
                  `${gift.code}, ${expiryText(gift.expires_at)}`,
                ].filter(Boolean).join(" · ")}
              >
                <button type="button" onClick={() => scheduleClient(gift.id)} className={NOTICE_ACTION}>
                  {gift.kind === "credito" ? "Agendar com ele" : "Agendar o presente"}
                </button>
              </Notice>
            )}
            {unused.map((i) => (
              <Notice
                key={i.key}
                icon={i.giftId ? Wallet : Package}
                tone="ochre"
                title={i.giftId ? `Tem um crédito de ${brl(i.value)}` : "Tem pacote para usar"}
                detail={`${i.title} · ${expiryText(i.expiresAt)}`}
              >
                <button type="button" onClick={() => scheduleClient(i.giftId ?? undefined, i.packageId ?? undefined)} className={NOTICE_ACTION}>
                  Agendar com ele
                </button>
              </Notice>
            ))}
          </div>

          <Card className="order-3 px-2 py-4">
            <div className="grid grid-cols-3 divide-x divide-border/70 text-center">
              <Figure label="visitas" value={String(client.visits)} />
              <Figure label="total gasto" value={brl(client.total_spent)} />
              <Figure label="última visita" value={client.last_visit ? cap(daysAgo(client.days_since_last)) : "—"} />
            </div>
            {extras && <p className="mt-3 text-center text-sm text-muted-foreground">{extras}</p>}
          </Card>

          <section className="order-3 min-w-0">
            <Segmented
              value={tab}
              onChange={setTab}
              className="mb-4"
              options={[
                { value: "visitas", label: "Visitas" },
                { value: "compras", label: "Pacotes e vales" },
              ]}
            />
            {tab === "visitas" &&
              (visits.error ? (
                <ErrorBox message={visits.error} onRetry={visits.reload} />
              ) : !history ? (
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
                  <ul className="divide-y divide-border/70 rounded-2xl border border-border/80 bg-card">
                    {shownVisits!.map((a) => (
                      <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-3">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{a.service_name}</p>
                          <p className="text-sm text-muted-foreground">{fmt(a.starts_at, "dd/MM/yyyy 'às' HH:mm")}</p>
                        </div>
                        <div className="text-right">
                          <p className="tabular-nums">{brl(a.price)}</p>
                          <p className={cx("text-xs", a.status === "concluido" ? "text-primary" : "text-muted-foreground")}>
                            {STATUS_LABEL[a.status]}{a.payment_method === "fora" ? " · pago fora do spa" : a.paid ? " · pago" : ""}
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
                  {history.length > VISITS_SHOWN && !allVisits && (
                    <button type="button" onClick={() => setAllVisits(true)} className="mt-1 h-11 w-full text-sm font-medium text-primary hover:underline">
                      Ver todas ({history.length})
                    </button>
                  )}
                </>
              ))}
            {tab === "compras" &&
              (purchases.error ? (
                <ErrorBox message={purchases.error} onRetry={purchases.reload} />
              ) : (
                <Purchases
                  client={client}
                  packages={packages}
                  gifts={gifts}
                  onPackage={setEditingPackage}
                  onGift={setOpenGift}
                  onPrepay={() => setPrepaying(true)}
                />
              ))}
          </section>
        </div>
      </div>

      <AppointmentSheet
        open={openAppointment !== null}
        onClose={() => setOpenAppointment(null)}
        onSaved={() => {
          refresh();
          refreshPending().catch(() => {});
        }}
        appointment={openAppointment}
      />
      <ClientFormSheet client={client} section={editing} onClose={() => setEditing(null)} onSaved={refresh} onOpenOther={onOpenOther} />
      <PackageSheet
        open={editingPackage !== null}
        onClose={() => setEditingPackage(null)}
        onSaved={refresh}
        clientId={client.id}
        clientName={client.name}
        pkg={editingPackage === "new" ? null : editingPackage}
      />
      <PrepaySheet
        open={prepaying}
        onClose={() => setPrepaying(false)}
        onSaved={refresh}
        client={{ id: client.id, name: client.name }}
      />
      <GiftCardSheet open={openGift === "new"} onClose={() => setOpenGift(null)} onSaved={refresh} buyerId={client.id} buyerName={client.name} gift={null} />
      <GiftDetailsSheet gift={openGift === "new" ? null : openGift} onClose={() => setOpenGift(null)} onChanged={refresh} />
    </>
  );
}

function CardTitle({ children, onEdit, editLabel }: { children: ReactNode; onEdit: () => void; editLabel: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 className="font-medium">{children}</h2>
      <button type="button" onClick={onEdit} aria-label={editLabel} className="-my-2 -mr-2 h-10 rounded-full px-3 text-sm font-medium text-primary hover:bg-primary/10">
        Editar
      </button>
    </div>
  );
}

function Info({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={wide ? "col-span-2" : undefined}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cx("break-words", !children && "text-muted-foreground")}>{children || "Não informado"}</dd>
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-1.5">
      <p className="whitespace-nowrap font-semibold tabular-nums sm:text-lg">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

const NOTICE_ACTION = "inline-flex h-10 shrink-0 items-center justify-center rounded-full border border-current px-4 text-sm font-medium max-sm:w-full";
const NOTICE_TONE = {
  primary: { box: "border-primary/30 bg-primary/10", text: "text-primary" },
  ochre: { box: "border-ochre/40 bg-ochre/10", text: "text-ochre" },
  danger: { box: "border-danger/30 bg-danger/10", text: "text-danger" },
};

/** Aviso no topo da ficha: só aparece quando existe algo a saber ou fazer */
function Notice({ icon: Icon, tone = "primary", title, detail, children }: { icon: typeof Gift; tone?: keyof typeof NOTICE_TONE; title: string; detail?: string; children?: ReactNode }) {
  const t = NOTICE_TONE[tone];
  return (
    <div className={cx("flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border px-4 py-3", t.box)}>
      <div className="flex min-w-0 flex-1 basis-56 items-start gap-3">
        <Icon className={cx("mt-0.5 h-5 w-5 shrink-0", t.text)} aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-medium">{title}</p>
          {detail && <p className="text-sm text-muted-foreground">{detail}</p>}
        </div>
      </div>
      {children && <div className={cx("max-sm:w-full", t.text)}>{children}</div>}
    </div>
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
    <div className="rounded-2xl border border-border/80 bg-card px-4 py-3">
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
          <div className="flex w-full gap-1.5 pl-6">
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

/**
 * Aba Pacotes e vales, na ordem do que importa: o que ela tem para usar, o que deu de presente e o que já acabou.
 * O tipo (pacote, crédito ou vale) aparece em cada linha.
 */
function Purchases({ client, packages, gifts, onPackage, onGift, onPrepay }: {
  client: ClientRow;
  packages: PackageUsage[] | null;
  gifts: GiftCardUsage[] | null;
  onPackage: (p: PackageUsage | "new") => void;
  onGift: (g: GiftCardUsage | "new") => void;
  onPrepay: () => void;
}) {
  const [showClosed, setShowClosed] = useState(false);
  if (!packages || !gifts) return <Spinner />;

  /** Comprou para outra pessoa (crédito é sempre para ela mesma) */
  const gave = (g: GiftCardUsage) => g.kind !== "credito" && g.buyer_id === client.id && g.recipient_id !== client.id;
  const packageRow = (p: PackageUsage) => <PackageItem key={p.id} pkg={p} onOpen={() => onPackage(p)} />;
  const giftRow = (g: GiftCardUsage) => <GiftItem key={g.id} gift={g} gave={gave(g)} buyer={client} onOpen={() => onGift(g)} />;

  const openPackages = packages.filter((p) => p.state === "ativo");
  const openGifts = gifts.filter((g) => g.state === "ativo");
  const toUse = [...openPackages.map(packageRow), ...openGifts.filter((g) => !gave(g)).map(giftRow)];
  const given = openGifts.filter(gave).map(giftRow);
  const closed = [...packages.filter((p) => p.state !== "ativo").map(packageRow), ...gifts.filter((g) => g.state !== "ativo").map(giftRow)];

  return (
    <div className="space-y-6">
      <Group title="Para usar">
        {toUse.length > 0 ? <ItemList>{toUse}</ItemList> : <p className="text-sm text-muted-foreground">Ela não tem pacote, crédito nem vale para usar.</p>}
      </Group>

      {given.length > 0 && (
        <Group title="Deu de presente">
          <ItemList>{given}</ItemList>
        </Group>
      )}

      <Group title="Vender ou receber">
        <ul className="grid gap-2 sm:grid-cols-3">
          <SellOption icon={Package} title="Pacote" hint="Várias sessões, pagas de uma vez" onClick={() => onPackage("new")} />
          <SellOption icon={Gift} title="Vale-presente" hint="Ela compra para outra pessoa" onClick={() => onGift("new")} />
          <SellOption icon={Wallet} title="Receber sem agendar" hint="Ela paga agora e marca depois" onClick={onPrepay} />
        </ul>
      </Group>

      {closed.length > 0 && (
        <div>
          <button type="button" onClick={() => setShowClosed((v) => !v)} aria-expanded={showClosed} className="flex h-11 items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
            Já usados ou vencidos ({closed.length})
            <ChevronDown className={cx("h-4 w-4 transition-transform", showClosed && "rotate-180")} aria-hidden="true" />
          </button>
          {showClosed && <ItemList>{closed}</ItemList>}
        </div>
      )}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 font-medium">{title}</h3>
      {children}
    </section>
  );
}

function ItemList({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-border/70 rounded-2xl border border-border/80 bg-card">{children}</ul>;
}

function SellOption({ icon: Icon, title, hint, onClick }: { icon: typeof Gift; title: string; hint: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick} className="flex h-full w-full items-center gap-3 rounded-2xl border border-input px-4 py-3 text-left transition-colors hover:border-primary/60 hover:bg-muted/50 sm:flex-col sm:items-start sm:gap-2">
        <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <span>
          <span className="block text-[0.95rem] font-medium">{title}</span>
          <span className="block text-sm text-muted-foreground">{hint}</span>
        </span>
      </button>
    </li>
  );
}

/** Linha de pacote, crédito ou vale: o que é, até quando vale e quanto resta. Tocar abre os detalhes. */
function Item({ icon: Icon, title, detail, expiresAt, status, left, leftHint, onOpen, children }: {
  icon: typeof Gift;
  title: string;
  detail: string;
  expiresAt: string | null;
  /** Já usado ou vencido: no lugar da validade */
  status?: string;
  left: string;
  leftHint: string;
  onOpen: () => void;
  children?: ReactNode;
}) {
  return (
    <li className="px-4 py-3">
      <button type="button" onClick={onOpen} className="flex w-full items-start gap-3 text-left">
        <Icon className={cx("mt-0.5 h-5 w-5 shrink-0", status ? "text-muted-foreground" : "text-primary")} aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title}</span>
          {detail && <span className="block text-sm text-muted-foreground">{detail}</span>}
          <span className={cx("block text-sm", !status && expiryNote(expiresAt) ? "font-medium text-ochre" : "text-muted-foreground")}>{status ?? cap(expiryText(expiresAt))}</span>
        </span>
        <span className="shrink-0 text-right">
          <span className={cx("block font-semibold tabular-nums", status && "font-normal text-muted-foreground")}>{left}</span>
          <span className="block text-xs text-muted-foreground">{leftHint}</span>
        </span>
      </button>
      {children}
    </li>
  );
}

function PackageItem({ pkg: p, onOpen }: { pkg: PackageUsage; onOpen: () => void }) {
  const progress = [
    `Pacote de ${plural(p.sessions, "sessão", "sessões")}`,
    p.used > 0 && plural(p.used, "usada", "usadas"),
    p.reserved > 0 && plural(p.reserved, "agendada", "agendadas"),
  ].filter(Boolean).join(" · ");
  return (
    <Item
      icon={Package}
      title={p.service_name}
      detail={progress}
      expiresAt={p.expires_at}
      status={p.state === "ativo" ? undefined : PACKAGE_STATE_LABEL[p.state]}
      left={String(p.available)}
      leftHint={`${p.available === 1 ? "sessão" : "sessões"} ${p.state === "vencido" ? "sem usar" : p.available === 1 ? "restante" : "restantes"}`}
      onOpen={onOpen}
    />
  );
}

function GiftItem({ gift: g, gave, buyer, onOpen }: { gift: GiftCardUsage; gave: boolean; buyer: ClientRow; onOpen: () => void }) {
  const credit = g.kind === "credito";
  const title = credit
    ? "Crédito"
    : gave
      ? g.shared ? "Vale para várias pessoas" : g.recipient_name ? `Vale para ${g.recipient_name}` : "Vale sem nome de quem vai ganhar"
      : g.buyer_id === buyer.id ? "Vale-presente" : `Vale dado por ${g.buyer_name}`;
  // "Crédito" e "Valor livre" não dizem nada além do título e do saldo
  const detail = [!(credit && ["Crédito", "Valor livre"].includes(g.description)) && g.description, Number(g.reserved) > 0 && `${brl(g.reserved)} em horário marcado`, !credit && g.code].filter(Boolean).join(" · ");
  return (
    <Item
      icon={credit ? Wallet : Gift}
      title={title}
      detail={detail}
      expiresAt={g.expires_at}
      status={g.state === "ativo" ? undefined : GIFT_STATE_LABEL[g.state]}
      left={brl(g.balance)}
      leftHint={`de ${brl(g.amount)}`}
      onOpen={onOpen}
    >
      {gave && g.state === "ativo" && buyer.whatsapp && (
        <a
          href={waLink(buyer.whatsapp, giftCardMessage(buyer.name, g))}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-8 mt-1 inline-flex h-10 items-center gap-2 text-sm font-medium text-primary hover:underline"
        >
          <MessageCircle className="h-4 w-4" aria-hidden="true" /> Enviar cartão para {buyer.name.split(" ")[0]}
        </a>
      )}
    </Item>
  );
}
