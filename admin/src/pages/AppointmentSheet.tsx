import { useEffect, useMemo, useRef, useState } from "react";
import { addDays, addMinutes, parseISO } from "date-fns";
import { Check, ChevronDown, Clock, Gift, MessageCircle, Package, Plus, Star, Trash2, X } from "lucide-react";
import { ClientSearch } from "../components/ClientSearch";
import { PrepaidList, type PrepaidRow } from "../components/PrepaidList";
import { PaymentDetails } from "../components/PaymentDetails";
import { Sheet } from "../components/Sheet";
import { SlotSuggestions } from "../components/SlotSuggestions";
import { Button, cx, Field, Input, Segmented, Select, Switch, Textarea } from "../components/ui";
import { useConfirm } from "../components/Confirm";
import { useToast } from "../components/Toast";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { PAY_KINDS, fromKind, kindOf, type PayKind, type PaymentDetail } from "../lib/fees";
import { brl, cpfDigits, durationBetween, fmt, formatCpf, isValidCpf, nameKey, phoneKey, toDateInput } from "../lib/format";
import { nowTs, OPEN_STATUSES } from "../lib/pending";
import { buildRange, findConflict, slotTimes, type SlotSuggestion } from "../lib/slots";
import { run, supabase } from "../lib/supabase";
import {
  APPOINTMENT_PAYMENT_LABEL,
  PAYMENT_LABEL,
  PRESSURE_LABEL,
  STATUS_LABEL,
  type Appointment,
  type AppointmentDeposit,
  type Client,
  type PaymentMethod,
  type Service,
  type Status,
  type PackageUsage,
  type GiftCardUsage,
  comboTotal,
  comboPrices,
  packageCovered,
} from "../lib/types";
import { creditPlan, formatServiceCounts, giftBelongsTo, giftRemainingIds, giftServiceIds, pendingGiftFor } from "../lib/giftCards";
import { afterVisitMessage, confirmationMessage, cpfRequestMessage, reviewMessage, waLink } from "../lib/whatsapp";

type DepositMethod = AppointmentDeposit["payment_method"];

const PREPAID_LOAD_ERROR = "Não consegui ver o que ela já pagou antes. Confira a internet, feche e abra de novo.";

/** Pagamento antecipado já vencido continua aparecendo por este tempo (dá para prorrogar) */
const EXPIRED_SHOWN_DAYS = 60;

/** giftId: vale a usar (vindo de "Agendar o presente"); packageId: sessão já paga a usar */
export type AppointmentDefaults = { date?: string; time?: string; room?: 1 | 2; clientId?: string; leadId?: string; giftId?: string; packageId?: string };

type LeadInfo = { id: string; name: string; whatsapp: string; interest: string | null; client_id: string | null };

type ClientOption = Pick<Client, "id" | "name" | "whatsapp" | "allergies" | "pregnant" | "massage_pressure" | "preferences" | "review_asked_at" | "reviewed_at" | "cpf">;

export function AppointmentSheet({ open, onClose, onSaved, appointment, defaults }: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  appointment?: Appointment | null;
  defaults?: AppointmentDefaults;
}) {
  const { settings, services, professionals, professionalName } = useAppData();
  const toast = useToast();
  const confirm = useConfirm();
  const editing = Boolean(appointment);

  const [clients, setClients] = useState<ClientOption[]>([]);
  // Agendamento vindo de um lead: ao salvar, o lead passa para "Agendou"
  const [lead, setLead] = useState<LeadInfo | null>(null);
  const [clientMode, setClientMode] = useState<"existing" | "new">("existing");
  const [clientId, setClientId] = useState<string>("");
  const [newName, setNewName] = useState("");
  const [newWhatsapp, setNewWhatsapp] = useState("");
  /** CPF para a nota fiscal, quando a cliente ainda não tem (aparece ao marcar como pago) */
  const [cpf, setCpf] = useState("");
  const [serviceIds, setServiceIds] = useState<string[]>([]);
  const [professionalId, setProfessionalId] = useState("");
  const [servicesTouched, setServicesTouched] = useState(false);
  const [durationMin, setDurationMin] = useState(60);
  const [date, setDate] = useState(toDateInput(new Date()));
  const [time, setTime] = useState("09:00");
  const [room, setRoom] = useState<1 | 2>(1);
  const [price, setPrice] = useState("0");
  const [status, setStatus] = useState<Status>("agendado");
  const [payment, setPayment] = useState<PaymentMethod | "fora" | "">("");
  /** Maquininha ou link, bandeira e parcelas (para descontar a taxa) */
  const [payDetail, setPayDetail] = useState<PaymentDetail | null>(null);
  const [depositDetail, setDepositDetail] = useState<PaymentDetail | null>(null);
  const [review, setReview] = useState<{ asked: string | null; done: string | null }>({ asked: null, done: null });
  const [paid, setPaid] = useState(false);
  const [paidAt, setPaidAt] = useState("");
  // Pacotes da cliente e o que está sendo usado neste atendimento
  const [clientPackages, setClientPackages] = useState<PackageUsage[]>([]);
  const [packageId, setPackageId] = useState<string | null>(null);
  const [packageTouched, setPackageTouched] = useState(false);
  /** O pacote pedido por quem abriu ("Agendar" em Pagou, falta agendar) já foi colocado */
  const packageDefaulted = useRef(false);
  // Vale-presente: qual vale e quanto dele usar neste atendimento
  const [giftCards, setGiftCards] = useState<GiftCardUsage[]>([]);
  const [giftId, setGiftId] = useState<string | null>(null);
  const [giftAmount, setGiftAmount] = useState("");
  const [pickingGift, setPickingGift] = useState(false);
  const [giftCardsLoaded, setGiftCardsLoaded] = useState(false);
  // Vale da cliente colocado sozinho (cuidados + desconto); o valor do vale acompanha o do atendimento
  const [giftAuto, setGiftAuto] = useState(false);
  /** Cliente para quem já procuramos um vale (não coloca de novo depois de "Não usar") */
  const [giftCheckedFor, setGiftCheckedFor] = useState<string | null>(null);
  const today = toDateInput(new Date());
  // Sinal: parte paga antes do atendimento (com nota e entrada no Financeiro próprias)
  const [deposit, setDeposit] = useState<AppointmentDeposit | null>(null);
  const [depositOn, setDepositOn] = useState(false);
  const [depositAmount, setDepositAmount] = useState("");
  const [depositMethod, setDepositMethod] = useState<DepositMethod>("pix");
  const [depositPaidAt, setDepositPaidAt] = useState(today);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** O erro é de horário ocupado: oferece as sugestões junto dele */
  const [timeTaken, setTimeTaken] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const suggestRef = useRef<HTMLDivElement>(null);
  /** Seção de pagamento aberta (só faz diferença no celular) */
  const [payOpen, setPayOpen] = useState(false);
  const payRef = useRef<HTMLElement>(null);
  const [notesOpen, setNotesOpen] = useState(false);

  // Preenche o formulário toda vez que abre
  useEffect(() => {
    if (!open) {
      setGiftCardsLoaded(false);
      return;
    }
    let cancelled = false;
    packageDefaulted.current = false;
    setError(null);
    setTimeTaken(false);
    setSuggesting(false);
    setPayOpen(appointment?.status === "concluido");
    setNotesOpen(Boolean(appointment?.notes));
    setNewName("");
    setNewWhatsapp("");
    if (appointment) {
      setClientMode("existing");
      setClientId(appointment.client_id);
      setServiceIds(appointment.service_ids?.length ? appointment.service_ids : appointment.service_id ? [appointment.service_id] : []);
      setServicesTouched(false);
      setProfessionalId(appointment.professional_id ?? professionals.find((p) => p.active)?.id ?? "");
      setDurationMin(durationBetween(appointment.starts_at, appointment.ends_at));
      setDate(appointment.starts_at.slice(0, 10));
      setTime(appointment.starts_at.slice(11, 16));
      setRoom(appointment.room);
      setPrice(String(appointment.price));
      setStatus(appointment.status);
      // Todo pago no pacote ou no vale: se depois sobrar um resto, ele começa "a receber"
      const prepaid = appointment.payment_method === "vale" || (Boolean(appointment.package_id) && packageCovered(appointment) >= Number(appointment.price));
      setPayment(prepaid || appointment.payment_method === "vale" ? "" : appointment.payment_method ?? "");
      setPayDetail(prepaid ? null : appointment.payment_detail ?? null);
      setPaid(appointment.paid && !prepaid && appointment.payment_method !== "fora");
      setPaidAt(prepaid ? "" : appointment.paid_at ?? "");
      setPackageId(appointment.package_id ?? null);
      setPackageTouched(true);
      setGiftId(appointment.gift_card_id ?? null);
      setGiftAmount(appointment.gift_card_id ? String(appointment.gift_amount) : "");
      setNotes(appointment.notes ?? "");
    } else {
      setClientMode("existing");
      setClientId(defaults?.clientId ?? "");
      setServiceIds([]);
      setServicesTouched(false);
      setProfessionalId(professionals.find((p) => p.active)?.id ?? "");
      setDurationMin(60);
      setPrice("0");
      setDate(defaults?.date ?? toDateInput(new Date()));
      setTime(defaults?.time ?? settings.open_time.slice(0, 5));
      setRoom(defaults?.room ?? 1);
      setStatus("agendado");
      setPayment("");
      setPayDetail(null);
      setPaid(false);
      setPaidAt("");
      setPackageId(null);
      setPackageTouched(false);
      setGiftId(null);
      setGiftAmount("");
      setNotes("");
    }
    setDeposit(null);
    setDepositOn(false);
    setDepositAmount("");
    setDepositMethod("pix");
    setDepositDetail(null);
    setDepositPaidAt(toDateInput(new Date()));
    if (appointment) {
      run(supabase.from("appointment_deposits").select("*").eq("appointment_id", appointment.id).maybeSingle())
        .then((row) => {
          const d = row as AppointmentDeposit | null;
          if (!d) return;
          setDeposit(d);
          setDepositOn(true);
          setDepositAmount(String(d.amount));
          setDepositMethod(d.payment_method);
          setDepositDetail(d.payment_detail ?? null);
          setDepositPaidAt(d.paid_at);
        })
        .catch(() => undefined);
    }
    setCpf("");
    setLead(null);
    setPickingGift(false);
    setGiftAuto(false);
    setGiftCheckedFor(null);
    setGiftCardsLoaded(false);
    // Vales com saldo, inclusive os já vencidos: um atendimento antigo, dentro da validade, ainda pode usar
    // (a lista abaixo mostra só os válidos na data do atendimento). E o deste atendimento, mesmo que já usado.
    run(supabase.from("gift_card_usage").select("*").order("expires_at"))
      .then((rows) => !cancelled && setGiftCards(((rows ?? []) as GiftCardUsage[]).filter((g) => g.state !== "usado" || g.id === appointment?.gift_card_id)))
      .catch(() => {
        if (cancelled) return;
        setGiftCards([]);
        setError(PREPAID_LOAD_ERROR);
      })
      .finally(() => !cancelled && setGiftCardsLoaded(true));
    const leadId = !appointment ? defaults?.leadId : undefined;
    Promise.all([
      run(supabase.from("clients").select("id, name, whatsapp, allergies, pregnant, massage_pressure, preferences, review_asked_at, reviewed_at, cpf").order("name")),
      leadId ? run(supabase.from("leads").select("id, name, whatsapp, interest, client_id").eq("id", leadId).maybeSingle()) : null,
    ])
      .then(([rows, leadRow]) => {
        const list = (rows ?? []) as ClientOption[];
        setClients(list);
        const info = leadRow as LeadInfo | null;
        if (!info) return;
        setLead(info);
        // Cliente: a ligada ao lead, ou uma já cadastrada com o mesmo WhatsApp, ou uma nova com os dados do lead
        const match = info.client_id ?? list.find((c) => c.whatsapp && phoneKey(c.whatsapp) === phoneKey(info.whatsapp))?.id;
        if (match) {
          setClientMode("existing");
          setClientId(match);
        } else {
          setClientMode("new");
          setNewName(info.name);
          setNewWhatsapp(info.whatsapp);
        }
        // Serviços: os que o lead marcou no formulário, quando existem no cadastro
        const wanted = (info.interest ?? "").split(",").map((i) => i.trim().toLowerCase()).filter(Boolean);
        const ids = services.filter((s) => s.active && wanted.includes(s.name.toLowerCase())).map((s) => s.id);
        if (ids.length) applyServices(ids);
      })
      .catch((err) => setError(friendlyError(err)));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, appointment?.id]);

  const selectedClient = clients.find((c) => c.id === clientId);

  // Avaliação no Google da cliente (aparece no atendimento concluído)
  useEffect(() => {
    setReview({ asked: selectedClient?.review_asked_at ?? null, done: selectedClient?.reviewed_at ?? null });
  }, [selectedClient?.id, selectedClient?.review_asked_at, selectedClient?.reviewed_at]);

  async function markReview(field: "review_asked_at" | "reviewed_at", value: string | null) {
    if (!selectedClient) return;
    setReview((r) => (field === "review_asked_at" ? { ...r, asked: value } : { ...r, done: value }));
    setClients((list) => list.map((c) => (c.id === selectedClient.id ? { ...c, [field]: value } : c)));
    const { error: reviewError } = await supabase.from("clients").update({ [field]: value }).eq("id", selectedClient.id);
    if (reviewError) setError(friendlyError(reviewError));
  }
  const selectedServices = serviceIds.map((id) => services.find((s) => s.id === id)).filter((s): s is Service => Boolean(s));
  const selectedPrices = comboPrices(selectedServices);
  const serviceOptions = services.filter((s) => s.active && !serviceIds.includes(s.id));
  // Atendimento antigo cujo serviço foi apagado do cadastro: mantém nome e duração que já tinha
  const keepsOldServices = Boolean(appointment) && !servicesTouched && selectedServices.length === 0;
  const serviceLabel = selectedServices.length ? selectedServices.map((s) => s.name).join(" + ") : appointment?.service_name ?? "";
  const needsProfessional = selectedServices.length
    ? selectedServices.some((s) => s.needs_professional)
    : appointment?.needs_professional ?? true;
  // Lista de profissionais: as ativas, mais a do atendimento (se ela tiver sido desativada depois)
  const professionalOptions = professionals.filter((p) => p.active || p.id === professionalId);
  // Sem Sala 2 não há o que escolher
  const showRoom = settings.room2_enabled || room === 2;
  // Agendamento novo começa como "Agendado"; o status só aparece ao registrar um horário que já passou
  const showStatus = editing || status !== "agendado" || (Boolean(serviceLabel) && buildRange(date, time, durationMin).ends_at <= nowTs());
  const showProfessional = needsProfessional && (professionalOptions.length > 1 || !professionalOptions.some((p) => p.id === professionalId));

  const times = useMemo(() => {
    const list = slotTimes(settings);
    if (time && !list.includes(time)) list.push(time);
    return list.sort();
  }, [settings, time]);

  const endTime = fmt(addMinutes(parseISO(`${date}T${time}:00`), durationMin), "HH:mm");


  // O aviso fica sempre à vista no rodapé: some quando a pessoa muda o formulário
  useEffect(() => {
    setError(null);
    setTimeTaken(false);
  }, [clientId, clientMode, newName, newWhatsapp, serviceIds, professionalId, date, time, room, status, price, payment, paid, paidAt, giftId, giftAmount, depositOn, depositAmount, depositPaidAt, cpf]);

  /** Nova cliente com o mesmo WhatsApp ou nome de uma já cadastrada */
  const newClientMatch = useMemo(() => {
    if (clientMode !== "new") return null;
    const pk = phoneKey(newWhatsapp);
    const nk = nameKey(newName);
    const byPhone = pk.length >= 10 ? clients.find((c) => c.whatsapp && phoneKey(c.whatsapp) === pk) : undefined;
    const byName = nk.length >= 2 ? clients.find((c) => nameKey(c.name) === nk) : undefined;
    return byPhone ? { client: byPhone, by: "whatsapp" as const } : byName ? { client: byName, by: "nome" as const } : null;
  }, [clientMode, clients, newName, newWhatsapp]);

  // Pacotes da cliente escolhida
  useEffect(() => {
    if (!open || clientMode !== "existing" || !clientId) {
      setClientPackages([]);
      return;
    }
    let cancelled = false;
    run(supabase.from("package_usage").select("*").eq("client_id", clientId).order("paid_at"))
      .then((rows) => !cancelled && setClientPackages(rows as PackageUsage[]))
      .catch(() => {
        if (cancelled) return;
        setClientPackages([]);
        setError(PREPAID_LOAD_ERROR);
      });
    return () => {
      cancelled = true;
    };
  }, [open, clientMode, clientId]);

  /** Tem sessão livre (ou é a deste atendimento) e vale na data */
  const packageUsable = (p: PackageUsage) =>
    (p.id === appointment?.package_id || (p.state === "ativo" && p.available > 0)) && (!p.expires_at || p.expires_at >= date);
  /** Pacote que serve para este atendimento: de um dos serviços escolhidos (os outros são cobrados à parte) */
  const eligiblePackage = (() => {
    const fits = clientPackages.filter((p) => p.service_id && serviceIds.includes(p.service_id) && packageUsable(p));
    return fits.find((p) => p.id === packageId) ?? fits[0];
  })();
  const usingPackage = packageId ? clientPackages.find((p) => p.id === packageId) : undefined;

  // Novo atendimento: já usa o pacote quando existe um que serve (até a pessoa desligar)
  useEffect(() => {
    if (packageTouched) return;
    setPackageId(eligiblePackage?.id ?? null);
  }, [eligiblePackage, packageTouched]);

  /** Valor do atendimento com o pacote: a sessão pelo valor pago nele + os outros serviços */
  function priceWithPackage(p: PackageUsage, list: Service[]) {
    const prices = comboPrices(list);
    const sum = list.reduce((acc, s, i) => (s.id === p.service_id ? acc : acc + prices[i]), Number(p.unit_price));
    return Math.round(sum * 100) / 100;
  }

  // Usando pacote: o valor acompanha a sessão e os outros serviços (o de um agendamento salvo só muda se mexerem nos serviços)
  useEffect(() => {
    if (!usingPackage || (appointment?.package_id === usingPackage.id && !servicesTouched)) return;
    setPrice(String(priceWithPackage(usingPackage, selectedServices)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usingPackage, serviceIds]);

  /** Usar uma sessão já paga: coloca o serviço dela, se faltar, e o desconto */
  function applyPackage(p: PackageUsage) {
    const service = services.find((s) => s.id === p.service_id);
    if (!service) return;
    if (giftId) removeGift();
    // Trocando de pacote, o serviço do anterior dá lugar ao deste
    const list = serviceIds.includes(service.id) ? selectedServices : [...selectedServices.filter((s) => s.id !== usingPackage?.service_id), service];
    if (list !== selectedServices) applyServices(list.map((s) => s.id));
    setPackageTouched(true);
    setPackageId(p.id);
    setPrice(String(priceWithPackage(p, list)));
  }

  // Veio de "Agendar" de uma sessão paga: já coloca o serviço e o desconto
  useEffect(() => {
    if (!open || appointment || !defaults?.packageId || packageDefaulted.current) return;
    const p = clientPackages.find((x) => x.id === defaults.packageId);
    if (!p) return;
    packageDefaulted.current = true;
    if (packageUsable(p) && serviceIds.length === 0) applyPackage(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, clientPackages, defaults?.packageId]);

  /** Outra cliente: a sessão paga da anterior sai do agendamento */
  function changeClient(mode: "existing" | "new", id = clientId) {
    if (packageId) togglePackage(false);
    setPackageTouched(false);
    setClientMode(mode);
    setClientId(id);
  }

  function togglePackage(on: boolean) {
    if (on && eligiblePackage) {
      applyPackage(eligiblePackage);
    } else {
      setPackageTouched(true);
      setPackageId(null);
      setPaid(false);
      setPaidAt("");
      setPayment("");
      setPrice(String(comboTotal(selectedServices)));
    }
  }

  // ----- Vale-presente -----
  const usingGift = !usingPackage && giftId ? giftCards.find((g) => g.id === giftId) : undefined;
  /** Saldo disponível para este atendimento (inclui o que ele mesmo já reservava do vale) */
  const giftRoom = (g: GiftCardUsage) =>
    Number(g.balance) + (appointment?.gift_card_id === g.id && appointment.status !== "cancelado" ? Number(appointment.gift_amount) : 0);
  const priceNum = Number(price.replace(",", ".")) || 0;
  const giftNum = usingGift ? Math.min(Number(giftAmount.replace(",", ".")) || 0, priceNum) : 0;
  /** Com outros serviços juntos, o pacote cobre só a sessão dele */
  const packageNum = !usingPackage
    ? 0
    : keepsOldServices && appointment?.package_id === usingPackage.id
      ? packageCovered(appointment)
      : selectedServices.length > 1
        ? Math.min(Number(usingPackage.unit_price), priceNum)
        : priceNum;
  const packageCoversAll = Boolean(usingPackage) && packageNum >= priceNum;
  /** Só a sessão do pacote: o valor é o dela, sem editar */
  const packageFixed = Boolean(usingPackage) && selectedServices.length <= 1;
  const dueNow = Math.max(0, Math.round((priceNum - giftNum - packageNum) * 100) / 100);
  const giftCoversAll = Boolean(usingGift) && giftNum > 0 && dueNow === 0;
  const hasDeposit = depositOn && !packageCoversAll && !giftCoversAll;
  const depositNum = hasDeposit ? Number(depositAmount.replace(",", ".")) || 0 : 0;
  /** O que falta receber depois do vale e do sinal */
  const restDue = Math.max(0, dueNow - depositNum);
  /** Recebido fora do spa (conta pessoal): quitado só na agenda */
  const outside = payment === "fora" && !packageCoversAll && !giftCoversAll;
  /** Forma que passa pelo caixa do spa (null: a definir, conta pessoal ou pacote antigo) */
  const cashPayment = payment === "" || payment === "fora" || payment === "pacote" ? null : payment;

  /** O que mostrar no rodapé e na linha "Pagamento" */
  const total = packageCoversAll
    ? { label: "Pago no pacote", value: priceNum }
    : giftCoversAll
      ? { label: usingGift?.kind === "credito" ? "Pago com crédito" : "Pago com vale", value: priceNum }
      : status === "cancelado" || status === "faltou"
        ? { label: "Valor", value: priceNum }
        : paid
          ? { label: "Pago", value: dueNow }
          : outside
          ? { label: "Recebido fora do spa", value: restDue }
          : { label: hasDeposit || giftNum > 0 || packageNum > 0 ? "Falta receber" : "A receber", value: restDue };

  // Nota fiscal: concluído e pago, mas a cliente não tem CPF no cadastro
  const askCpf =
    status === "concluido" &&
    (packageCoversAll || giftCoversAll || paid) &&
    (clientMode === "new" ? newName.trim().length >= 2 : Boolean(selectedClient) && !selectedClient?.cpf);
  const cpfWhatsapp = clientMode === "new" ? newWhatsapp.replace(/\D/g, "") : selectedClient?.whatsapp;
  // Vales que servem: com saldo e válidos na data. Os do nome da cliente aparecem primeiro.
  const giftOptions = useMemo(() => {
    const who = nameKey(clientMode === "existing" ? selectedClient?.name ?? "" : newName);
    const first = who.split(" ")[0];
    const score = (g: GiftCardUsage) => {
      if (clientMode === "existing" && g.recipient_id && g.recipient_id === clientId) return 0;
      const r = nameKey(g.recipient_name ?? "");
      return r && (r === who || (first && r.split(" ")[0] === first)) ? 0 : r ? 2 : 1;
    };
    return giftCards
      .filter((g) => g.id === appointment?.gift_card_id || (giftRoom(g) > 0 && g.expires_at >= date))
      .sort((a, b) => score(a) - score(b) || a.expires_at.localeCompare(b.expires_at));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [giftCards, clientMode, clientId, selectedClient?.name, newName, date, appointment?.gift_card_id]);

  const paymentSummary = `${brl(total.value)} · ${total.label.toLowerCase()}`;

  function chooseGift(g: GiftCardUsage) {
    if (packageId) togglePackage(false);
    let list = selectedServices;
    if (list.length === 0 && !keepsOldServices) {
      // Nada escolhido ainda: coloca os cuidados do vale (ou do crédito)
      const ids = [...new Set(giftRemainingIds(g) ?? giftServiceIds(g, services))];
      list = ids.map((id) => services.find((s) => s.id === id)).filter((s): s is Service => Boolean(s));
      if (list.length) applyServices(list.map((s) => s.id));
    }
    const base = list === selectedServices && !packageId ? priceNum : comboTotal(list);
    const plan = creditPlan(g, giftRoom(g), list, services);
    const value = plan?.price ?? base;
    const covered = Math.min(plan?.amount ?? giftRoom(g), value);
    if (plan) setPrice(String(value));
    setGiftId(g.id);
    setGiftAmount(String(covered));
    // Crédito dela: o desconto acompanha se os serviços mudarem
    setGiftAuto(g.kind === "credito");
    setPickingGift(false);
    // O que o vale não cobre continua com a forma de pagamento escolhida
    if (covered >= value) {
      setPaid(false);
      setPaidAt("");
      setPayment("");
    }
  }

  function removeGift() {
    // Os cuidados do crédito voltam ao preço normal
    if (usingGift && giftAuto && creditPlan(usingGift, giftRoom(usingGift), selectedServices, services)) setPrice(String(comboTotal(selectedServices)));
    setGiftId(null);
    setGiftAmount("");
    setPickingGift(false);
    setGiftAuto(false);
  }

  // Novo agendamento: a cliente ganhou um vale e ainda não agendou → já coloca os cuidados do presente e o desconto
  useEffect(() => {
    if (!open || appointment || !giftCardsLoaded) return;
    const key = clientMode === "existing" ? selectedClient?.id ?? null : null;
    if (key === giftCheckedFor) return;
    setGiftCheckedFor(key);
    // Trocou de cliente: o vale colocado sozinho era da anterior
    if (giftAuto) removeGift();
    if (!selectedClient || clientMode !== "existing" || (giftId && !giftAuto)) return;
    const chosen = defaults?.giftId ? giftCards.find((g) => g.id === defaults.giftId) : undefined;
    const g = chosen && chosen.state === "ativo" ? chosen : defaults?.packageId ? undefined : pendingGiftFor(giftCards, selectedClient, date);
    if (!g) return;
    // O que falta do vale (sem repetir: um de cada cuidado neste atendimento)
    const left = giftRemainingIds(g);
    const ids = [...new Set(left ?? giftServiceIds(g, services))].filter((id) => services.some((x) => x.id === id));
    let total = priceNum;
    if (ids.length && (serviceIds.length === 0 || !servicesTouched)) {
      applyServices(ids);
      total = comboTotal(ids.map((id) => services.find((x) => x.id === id)).filter((x): x is Service => Boolean(x)));
    }
    setGiftId(g.id);
    setGiftAmount(String(Math.min(giftRoom(g), total)));
    setGiftAuto(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, appointment, giftCardsLoaded, clientMode, selectedClient?.id, giftCheckedFor]);

  // Crédito de cuidados já pagos: eles entram pelo que ela pagou, não pelo preço de hoje
  const plan = giftAuto && usingGift ? creditPlan(usingGift, giftRoom(usingGift), selectedServices, services) : null;
  useEffect(() => {
    if (plan) setPrice(String(plan.price));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [giftAuto, usingGift?.id, serviceIds]);

  // Vale colocado sozinho: usa do vale o que couber no valor do atendimento (até alguém mudar à mão)
  useEffect(() => {
    if (!giftAuto || !usingGift) return;
    setGiftAmount(String(Math.min(plan?.amount ?? giftRoom(usingGift), priceNum)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [giftAuto, usingGift?.id, priceNum, plan?.amount]);

  // ----- O que ela já pagou antes (logo abaixo da cliente) -----
  const prepaidRows: PrepaidRow[] = (() => {
    if (!open || clientMode !== "existing" || !selectedClient || status === "cancelado" || status === "faltou") return [];
    // Agendamento já pago de outro jeito: não oferece
    if (appointment?.paid) return [];
    const day = (d: string) => fmt(`${d}T00:00:00`, "dd/MM/yy");
    const oldest = toDateInput(addDays(new Date(), -EXPIRED_SHOWN_DAYS));
    const validity = (expires: string | null) =>
      !expires || expires >= "2099"
        ? { ok: true, text: "" }
        : expires < today
          ? { ok: false, text: ` · venceu em ${day(expires)}. Para usar, mude a validade na ficha dela` }
          : expires < date
            ? { ok: false, text: ` · vence em ${day(expires)}, antes deste horário` }
            : { ok: true, text: ` · vale até ${day(expires)}` };
    const rows: PrepaidRow[] = [];
    for (const p of clientPackages) {
      const inUse = usingPackage?.id === p.id;
      if (!inUse && (p.available <= 0 || (p.expires_at && p.expires_at < oldest))) continue;
      const v = validity(p.expires_at);
      rows.push({
        key: p.id,
        title: `${p.available || 1}× ${p.service_name}`,
        detail: `pago em ${day(p.paid_at)}${v.text}`,
        inUse,
        discount: packageNum,
        onUse: v.ok && services.some((s) => s.id === p.service_id) ? () => applyPackage(p) : undefined,
        onRemove: () => togglePackage(false),
      });
    }
    for (const g of giftCards) {
      const inUse = usingGift?.id === g.id;
      if (!inUse && (!giftBelongsTo(g, selectedClient) || giftRoom(g) <= 0 || g.expires_at < oldest)) continue;
      const left = giftRemainingIds(g);
      if (!inUse && left?.length === 0) continue;
      const v = validity(g.expires_at);
      const cares = left?.length ? formatServiceCounts(left, services) : "";
      rows.push({
        key: g.id,
        title: g.kind === "credito" ? cares || `${brl(giftRoom(g))} de crédito` : `Vale-presente ${g.code} · ${cares || brl(giftRoom(g))}`,
        detail:
          `${g.kind === "credito" ? "pago" : "comprado"} em ${day(g.paid_at)}${cares ? ` · saldo ${brl(giftRoom(g))}` : ""}${v.text}` +
          (inUse && (left?.length ?? 0) > 1 ? ". Se for marcar só uma parte, tire o que não for agora" : ""),
        inUse,
        discount: giftNum,
        onUse: v.ok ? () => chooseGift(g) : undefined,
        onRemove: removeGift,
      });
    }
    return rows.sort((a, b) => Number(b.inUse) - Number(a.inUse));
  })();

  /** Troca a lista de serviços e soma duração e valor. */
  function applyServices(ids: string[]) {
    // Tirou o serviço do pacote: a sessão volta para ela e o painel procura de novo o que serve
    if (usingPackage && !ids.includes(usingPackage.service_id ?? "")) {
      setPackageId(null);
      setPackageTouched(false);
      setPaid(false);
      setPaidAt("");
      setPayment("");
    }
    setServiceIds(ids);
    setServicesTouched(true);
    const list = ids.map((id) => services.find((s) => s.id === id)).filter((s): s is Service => Boolean(s));
    setDurationMin(list.reduce((sum, s) => sum + s.duration_min, 0) || 60);
    setPrice(String(comboTotal(list)));
  }

  function openSuggestions() {
    if (selectedServices.length === 0 && !keepsOldServices) {
      setTimeTaken(false);
      return setError("Escolha o serviço primeiro: a sugestão depende da duração dele.");
    }
    setError(null);
    setTimeTaken(false);
    setSuggesting(true);
    // Vindo do aviso no fim do formulário, a lista fica mais acima
    requestAnimationFrame(() => suggestRef.current?.scrollIntoView({ block: "center" }));
  }

  function pickSlot(slot: SlotSuggestion) {
    setDate(slot.date);
    setTime(slot.time);
    setRoom(slot.room);
    if (slot.professionalId) setProfessionalId(slot.professionalId);
    setSuggesting(false);
    setError(null);
    setTimeTaken(false);
  }

  /** Erro em um campo de pagamento: abre a seção para ele ficar à vista */
  function payError(message: string) {
    setPayOpen(true);
    setError(message);
  }

  async function save() {
    setError(null);
    setTimeTaken(false);
    const priceValue = Number(price.replace(",", "."));
    if (clientMode === "existing" && !clientId) return setError("Escolha a cliente ou cadastre uma nova.");
    if (clientMode === "new" && newName.trim().length < 2) return setError("Digite o nome da nova cliente.");
    if (newClientMatch) {
      return setError(`${newClientMatch.client.name} já está cadastrada com esse ${newClientMatch.by === "whatsapp" ? "WhatsApp" : "nome"}. Use a cliente existente.`);
    }
    if (selectedServices.length === 0 && !keepsOldServices) return setError("Escolha pelo menos um serviço.");
    if (needsProfessional && !professionalId) {
      return setError(professionals.some((p) => p.active) ? "Escolha a profissional." : "Cadastre uma profissional em Mais → Profissionais.");
    }
    if (Number.isNaN(priceValue) || priceValue < 0) return payError("Valor inválido.");
    // Sem a lista de pacotes e vales, salvar tiraria o que já foi pago deste agendamento
    if (appointment && ((packageId && !usingPackage) || (giftId && !usingPackage && !usingGift))) return setError(PREPAID_LOAD_ERROR);
    if (usingGift) {
      if (giftNum <= 0) return payError("Informe quanto do vale usar.");
      if (giftNum > giftRoom(usingGift) + 0.001) return payError(`O vale ${usingGift.code} só tem ${brl(giftRoom(usingGift))} de saldo.`);
      if (date > usingGift.expires_at) return payError(`O vale ${usingGift.code} vence em ${fmt(`${usingGift.expires_at}T00:00:00`, "dd/MM/yyyy")}.`);
    }
    if (hasDeposit) {
      if (depositNum <= 0) return payError("Informe o valor do sinal.");
      if (depositNum >= dueNow) return payError("O sinal precisa ser menor que o valor. Se ela pagou tudo, desligue o sinal e marque como pago.");
      if (!depositPaidAt || depositPaidAt > today) return payError("A data do sinal não pode ser no futuro.");
    }
    if (deposit && !hasDeposit && deposit.invoice_status) return payError("O sinal já tem nota pedida ou emitida. Para tirar, volte a nota dele para “A pedir” em Notas fiscais.");
    if (!packageCoversAll && !giftCoversAll && paid && !payment) return payError("Escolha a forma de pagamento para marcar como pago.");
    if (paid && paidAt > today) return payError("A data do pagamento não pode ser no futuro.");
    if (askCpf && cpf && !isValidCpf(cpf)) return setError("O CPF não confere. Veja se algum número foi digitado errado.");

    const range = buildRange(date, time, durationMin);

    setSaving(true);
    let createdClientId: string | null = null;
    try {
      const nextDay = toDateInput(addDays(parseISO(date), 1));
      const sameDay = (await run(
        supabase
          .from("appointments")
          .select("*, clients(name, whatsapp)")
          .gte("starts_at", `${date}T00:00:00`)
          .lt("starts_at", `${nextDay}T00:00:00`),
      )) as Appointment[];
      const conflict = findConflict(
        { id: appointment?.id, ...range, room, needs_professional: needsProfessional, professional_id: needsProfessional ? professionalId : null, status },
        sameDay,
        settings,
        professionalName,
      );
      if (conflict) {
        setError(conflict);
        setTimeTaken(true);
        return;
      }

      let finalClientId = clientId;
      if (clientMode === "new") {
        const created = await run(
          supabase
            .from("clients")
            .insert({ name: newName.trim(), whatsapp: newWhatsapp.replace(/\D/g, "") || null, cpf: askCpf && cpf ? cpf : null })
            .select("id")
            .single(),
        );
        createdClientId = (created as { id: string }).id;
        finalClientId = createdClientId;
      }

      const payload = {
        client_id: finalClientId,
        service_id: selectedServices[0]?.id ?? appointment?.service_id ?? null,
        service_ids: selectedServices.length ? selectedServices.map((s) => s.id) : appointment?.service_ids ?? [],
        service_name: serviceLabel,
        ...range,
        room,
        needs_professional: needsProfessional,
        professional_id: needsProfessional ? professionalId : null,
        price: priceValue,
        status,
        // Sessão de pacote: o banco marca como paga (na data da venda) e não cria nova entrada
        package_id: usingPackage ? usingPackage.id : null,
        // Com outros serviços juntos: o pacote cobre só a sessão dele e o resto fica a receber
        ...(usingPackage && !packageCoversAll ? { package_amount: packageNum } : appointment?.package_amount != null ? { package_amount: null } : {}),
        // Vale-presente: o banco desconta do saldo; se cobre tudo, marca pago sem nova entrada
        gift_card_id: usingGift ? usingGift.id : null,
        gift_amount: usingGift ? giftNum : 0,
        payment_method: packageCoversAll ? "pacote" : giftCoversAll ? "vale" : payment || null,
        payment_detail: packageCoversAll || giftCoversAll || !cashPayment ? null : payDetail,
        paid: packageCoversAll || giftCoversAll || outside ? true : paid,
        paid_at: packageCoversAll || giftCoversAll ? null : paid ? paidAt || null : null,
        notes: notes.trim() || null,
      };

      let savedId = appointment?.id ?? null;
      if (appointment) await run(supabase.from("appointments").update(payload).eq("id", appointment.id));
      else savedId = ((await run(supabase.from("appointments").insert(payload).select("id").single())) as { id: string }).id;

      // Sinal: grava junto (o banco lança no Financeiro no dia do pagamento)
      if (savedId && hasDeposit) {
        await run(
          supabase
            .from("appointment_deposits")
            .upsert({ appointment_id: savedId, amount: depositNum, payment_method: depositMethod, payment_detail: depositDetail, paid_at: depositPaidAt }, { onConflict: "appointment_id" }),
        );
      } else if (deposit && !hasDeposit) {
        await run(supabase.from("appointment_deposits").delete().eq("id", deposit.id));
      }

      // CPF digitado aqui vai para o cadastro da cliente (para as próximas notas)
      if (askCpf && cpf && clientMode === "existing" && finalClientId) {
        const { error: cpfError } = await supabase.from("clients").update({ cpf }).eq("id", finalClientId);
        if (cpfError) toast("Atendimento salvo, mas não consegui guardar o CPF. Coloque na ficha da cliente.", "error");
        else setClients((list) => list.map((c) => (c.id === finalClientId ? { ...c, cpf } : c)));
      }

      // Só agora, com o agendamento salvo, o lead vira "Agendou"
      if (lead && !appointment) {
        const { error: leadError } = await supabase
          .from("leads")
          .update({ stage: "agendou", client_id: finalClientId, last_contact_at: new Date().toISOString() })
          .eq("id", lead.id);
        if (leadError) toast("Agendamento salvo, mas não consegui mover o lead para Agendou. Faça isso em Leads.", "error");
      }

      toast(editing ? "Agendamento atualizado." : lead ? "Agendamento criado. O lead foi para Agendou." : "Agendamento criado.");
      onSaved();
      onClose();
    } catch (err) {
      if (createdClientId) await supabase.from("clients").delete().eq("id", createdClientId);
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!appointment) return;
    const ok = await confirm({
      title: "Excluir agendamento?",
      message: appointment.paid
        ? "Ele estava pago: a entrada correspondente também sai do Financeiro. Não dá para desfazer."
        : "Não dá para desfazer. Se a cliente só desmarcou, prefira mudar o status para Cancelado.",
    });
    if (!ok) return;
    setSaving(true);
    try {
      await run(supabase.from("appointments").delete().eq("id", appointment.id));
      toast("Agendamento excluído.");
      onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  const whatsappNumber = clientMode === "existing" ? selectedClient?.whatsapp : newWhatsapp;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={editing ? "Agendamento" : "Novo agendamento"}
      wide
      footer={
        <>
          {error && (
            <div className="mb-3 rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger" role="alert">
              <p>{error}</p>
              {timeTaken && OPEN_STATUSES.includes(status) && (
                <button type="button" onClick={openSuggestions} className="mt-1 inline-flex items-center gap-1.5 font-medium underline underline-offset-2">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" /> Sugerir horário
                </button>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2.5">
            {serviceLabel && (
              // Editando no celular há mais botões: o total fica em uma linha própria
              <p className={cx("flex items-baseline gap-1.5 text-sm", editing && "w-full justify-between md:order-1 md:ml-auto md:w-auto")}>
                <span className="text-muted-foreground">{total.label}</span>
                <strong className="text-base font-semibold tabular-nums">{brl(total.value)}</strong>
              </p>
            )}
            {editing && (
              <Button variant="danger" size="icon" className="h-11 w-11" onClick={remove} aria-label="Excluir agendamento" disabled={saving}>
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
            {editing && whatsappNumber && (
              <a
                href={waLink(
                  whatsappNumber,
                  appointment?.status === "concluido"
                    ? afterVisitMessage(selectedClient?.name ?? "", serviceLabel)
                    : confirmationMessage(selectedClient?.name ?? "", serviceLabel, `${date}T${time}:00`),
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-11 items-center gap-2 rounded-full border border-input px-4 text-sm font-medium hover:bg-muted"
              >
                <MessageCircle className="h-4 w-4" /> {appointment?.status === "concluido" ? "Como foi?" : "Confirmar"}
              </a>
            )}
            <Button className={cx("ml-auto min-w-28", editing && "md:order-2 md:ml-2")} onClick={save} loading={saving}>
              {editing || status !== "agendado" ? "Salvar" : "Agendar"}
            </Button>
          </div>
        </>
      }
    >
      <div className="md:grid md:min-h-full md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* O agendamento: quem, o quê e quando */}
        <div className="space-y-4 px-5 pb-4 pt-5 md:pb-5">
          {editing && appointment?.status === "concluido" && selectedClient && (
            <ReviewBox
              name={selectedClient.name}
              whatsapp={selectedClient.whatsapp}
              asked={review.asked}
              done={review.done}
              onAsked={() => markReview("review_asked_at", toDateInput(new Date()))}
              onDone={(v) => markReview("reviewed_at", v ? toDateInput(new Date()) : null)}
            />
          )}
          {lead && (
            <p className="rounded-xl bg-primary/10 px-3.5 py-2.5 text-sm text-primary">
              Agendamento do lead <strong className="font-semibold">{lead.name}</strong>. Ele só vai para “Agendou” quando você salvar.
            </p>
          )}
          {/* Cliente */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-sm font-medium text-foreground/80">Cliente</span>
              {!editing && (
                <button
                  type="button"
                  className="text-sm font-medium text-primary"
                  onClick={() => changeClient(clientMode === "existing" ? "new" : "existing")}
                >
                  {clientMode === "existing" ? "+ Nova cliente" : "Escolher existente"}
                </button>
              )}
            </div>
            {clientMode === "new" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Input placeholder="Nome" value={newName} onChange={(e) => setNewName(e.target.value)} />
                <Input placeholder="WhatsApp com DDD" inputMode="tel" value={newWhatsapp} onChange={(e) => setNewWhatsapp(e.target.value)} />
                {newClientMatch && (
                  <p className="rounded-xl bg-ochre/10 px-3.5 py-2.5 text-sm sm:col-span-2" role="status">
                    {newClientMatch.by === "whatsapp" ? "Esse WhatsApp já é de " : "Já existe uma cliente chamada "}
                    <strong>{newClientMatch.client.name}</strong>.{" "}
                    <button
                      type="button"
                      className="font-medium text-primary underline-offset-2 hover:underline"
                      onClick={() => changeClient("existing", newClientMatch.client.id)}
                    >
                      Usar esta cliente
                    </button>
                  </p>
                )}
              </div>
            ) : (
              <ClientSearch
                key={String(open)}
                clients={clients}
                value={clientId}
                onChange={(id) => changeClient("existing", id)}
                locked={editing}
                onCreate={(name) => {
                  changeClient("new");
                  setNewName(name);
                }}
              />
            )}
          </div>

          {clientMode === "existing" && selectedClient && (selectedClient.allergies || selectedClient.pregnant || selectedClient.massage_pressure || selectedClient.preferences) && (
            <div className="-mt-1 rounded-xl bg-taupe/10 px-3.5 py-2.5 text-sm text-taupe dark:text-accent-foreground">
              <p className="flex flex-wrap gap-x-3 gap-y-1 font-medium">
                {selectedClient.pregnant && <span>Gestante</span>}
                {selectedClient.allergies && <span>Alergias: {selectedClient.allergies}</span>}
                {selectedClient.massage_pressure && <span>Pressão {PRESSURE_LABEL[selectedClient.massage_pressure].toLowerCase()}</span>}
              </p>
              {selectedClient.preferences && <p className="mt-0.5 opacity-90">{selectedClient.preferences}</p>}
            </div>
          )}

          {selectedClient && <PrepaidList name={selectedClient.name.split(" ")[0]} rows={prepaidRows} />}

          <div>
            <span className="mb-1.5 block text-sm font-medium text-foreground/80">Serviços</span>
            {selectedServices.length > 0 && (
              <ul className="mb-2 divide-y divide-border/70 rounded-xl border border-input bg-card">
                {selectedServices.map((s, i) => (
                  <li key={s.id} className="flex items-center gap-3 px-3.5 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{s.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {s.duration_min} min · {brl(selectedPrices[i])}
                        {selectedPrices[i] !== Number(s.price) && " (junto com outro)"}
                        {!s.needs_professional && " · sem profissional"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => applyServices(serviceIds.filter((id) => id !== s.id))}
                      aria-label={`Tirar ${s.name}`}
                      className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground hover:bg-muted"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {keepsOldServices && (
              <p className="mb-2 rounded-xl border border-input bg-card px-3.5 py-2.5 font-medium">{appointment?.service_name}</p>
            )}
            {selectedServices.length || keepsOldServices ? (
              // Já tem serviço: vira um link discreto que abre a lista
              <Select
                value=""
                onChange={(e) => e.target.value && applyServices([...(keepsOldServices ? [] : serviceIds), e.target.value])}
                aria-label="Adicionar serviço"
                className="inline-flex items-center gap-1 rounded-full px-1 py-1 text-sm text-muted-foreground hover:text-primary"
                trigger={
                  <>
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Adicionar serviço
                  </>
                }
              >
                <option value="">Adicionar serviço</option>
                {serviceOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.duration_min} min · {brl(s.addon_price != null ? s.addon_price : s.price)}
                    {s.addon_price != null && " (junto com outro)"}
                  </option>
                ))}
              </Select>
            ) : (
              <Select value="" onChange={(e) => e.target.value && applyServices([e.target.value])} aria-label="Adicionar serviço">
                <option value="">Escolha o serviço…</option>
                {serviceOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.duration_min} min · {brl(s.price)}
                  </option>
                ))}
              </Select>
            )}
            {selectedServices.length > 1 && (
              <p className="mt-1.5 text-sm font-medium text-primary">
                Total: {durationMin} min · {brl(usingPackage || plan ? priceNum : comboTotal(selectedServices))}
              </p>
            )}
            {selectedServices.length > 1 && needsProfessional && selectedServices.some((s) => !s.needs_professional) && (
              <p className="mt-1 text-xs text-muted-foreground">
                O atendimento todo fica com a profissional escolhida. Para o serviço sem profissional acontecer na Sala 2 ao mesmo tempo, agende-o separado.
              </p>
            )}
          </div>

          <div>
            <div className="mb-1.5 flex min-h-9 items-center justify-between gap-3">
              <span className="text-sm font-medium text-foreground/80">Quando</span>
              {OPEN_STATUSES.includes(status) && !suggesting && (
                <button
                  type="button"
                  onClick={openSuggestions}
                  className="inline-flex h-9 items-center gap-2 rounded-full border border-primary/50 bg-primary/10 px-3.5 text-sm font-medium text-primary hover:bg-primary/20"
                >
                  <Clock className="h-4 w-4" aria-hidden="true" /> Sugerir horário
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input type="date" aria-label="Data" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
              <Select value={time} onChange={(e) => setTime(e.target.value)} aria-label="Hora">
                {times.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </div>
            <p className="mt-1 text-right text-xs text-muted-foreground">
              {endTime > settings.close_time.slice(0, 5) || endTime < time ? (
                <span className="text-taupe">
                  Termina às {endTime}, depois do fechamento ({settings.close_time.slice(0, 5)})
                </span>
              ) : (
                `Termina às ${endTime}`
              )}
            </p>
          </div>

          {suggesting && OPEN_STATUSES.includes(status) && (
            <div ref={suggestRef}>
              <SlotSuggestions
                request={{
                  date,
                  time,
                  durationMin,
                  needsProfessional,
                  professionalId,
                  room,
                  appointmentId: appointment?.id,
                  maxDate: usingPackage?.expires_at ?? usingGift?.expires_at ?? null,
                }}
                onPick={pickSlot}
                onClose={() => setSuggesting(false)}
              />
            </div>
          )}

          {(showProfessional || showRoom) && (
            <div className={showProfessional && showRoom ? "grid grid-cols-2 gap-3" : undefined}>
              {showProfessional && (
                <Field label="Profissional">
                  <Select value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
                    {!professionalId && <option value="">Escolha…</option>}
                    {professionalOptions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {!p.active ? " (desativada)" : ""}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {showRoom && (
                <Field label="Sala" hint={!settings.room2_enabled ? "A Sala 2 está desativada (Mais → Ajustes)." : undefined}>
                  <Segmented
                    value={room}
                    onChange={setRoom}
                    options={[
                      { value: 1, label: "Sala 1" },
                      { value: 2, label: "Sala 2", disabled: !settings.room2_enabled && appointment?.room !== 2 },
                    ]}
                  />
                </Field>
              )}
            </div>
          )}
        </div>
        {/* Resumo, status, pagamento e observações */}
        <div className="flex flex-col gap-4 px-5 pb-5 md:border-l md:border-border/70 md:bg-muted/30 md:pt-5">
          {/* Resumo: só no computador, onde fica ao lado do formulário */}
          {serviceLabel && (
            <div className="hidden md:block">
              <p className="font-serif text-xl leading-tight">{fmt(`${date}T${time}:00`, "EEEEEE, dd/MM 'às' HH:mm")}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {[serviceLabel, needsProfessional ? professionalName(professionalId) : "", showRoom ? `Sala ${room}` : ""].filter(Boolean).join(" · ")}
              </p>
            </div>
          )}

          {showStatus && (
            <Field label="Status">
              <Select
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value as Status);
                  // Concluiu: a próxima coisa a fazer é receber
                  if (e.target.value === "concluido") {
                    setPayOpen(true);
                    requestAnimationFrame(() => payRef.current?.scrollIntoView({ block: "start" }));
                  }
                }}
              >
                {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          <section ref={payRef} className="scroll-mt-28">
            {/* No celular a seção abre e fecha; no computador há espaço para ela ficar sempre aberta */}
            <button
              type="button"
              onClick={() => setPayOpen((v) => !v)}
              aria-expanded={payOpen}
              aria-controls="appointment-payment"
              className="flex w-full items-center gap-3 rounded-xl border border-input bg-card px-3.5 py-2.5 text-left md:hidden"
            >
              <span className="min-w-0 flex-1">
                <span className="block font-medium">Pagamento</span>
                <span className="block text-sm text-muted-foreground">{paymentSummary}</span>
              </span>
              <ChevronDown className={cx("h-4 w-4 shrink-0 text-muted-foreground transition-transform", payOpen && "rotate-180")} aria-hidden="true" />
            </button>
            <h3 className="hidden border-t border-border/70 pt-4 font-medium md:block">Pagamento</h3>
            <div id="appointment-payment" className={cx("mt-3 space-y-3 md:block", !payOpen && "hidden")}>
              {(eligiblePackage || usingPackage) && (
                <div className="flex items-center gap-3 rounded-2xl border border-primary/35 bg-primary/10 px-4 py-3">
                  <Package className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <Switch
                      checked={Boolean(usingPackage)}
                      onChange={togglePackage}
                      label={
                        usingPackage && appointment?.package_id === usingPackage.id
                          ? `Sessão do pacote de ${usingPackage.sessions}`
                          : `Usar o pacote · sessão ${(eligiblePackage ?? usingPackage)!.used + (eligiblePackage ?? usingPackage)!.reserved + 1} de ${(eligiblePackage ?? usingPackage)!.sessions}`
                      }
                      description={packageCoversAll ? "Já pago na venda do pacote. Não gera nova entrada no Financeiro." : usingPackage ? `Cobre ${services.find((s) => s.id === usingPackage.service_id)?.name ?? usingPackage.service_name}. O resto é cobrado à parte.` : `${(eligiblePackage ?? usingPackage)!.available} sessão(ões) disponível(is) no pacote.`}
                    />
                  </div>
                </div>
              )}
              <div className={!packageCoversAll && !giftCoversAll ? "grid grid-cols-2 gap-3" : undefined}>
                <Field label="Valor (R$)" hint={usingPackage && !packageFixed ? "sessão do pacote + outros" : usingPackage ? "valor por sessão do pacote" : undefined}>
                  <Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} readOnly={packageFixed} className={packageFixed ? "text-muted-foreground" : undefined} />
                </Field>
                {!packageCoversAll && !giftCoversAll && (
                  <Field label={usingPackage || usingGift || hasDeposit ? "Forma do restante" : "Forma"} hint={usingPackage || usingGift || hasDeposit ? `Restante: ${brl(restDue)}` : undefined}>
                    <Select
                      value={cashPayment ? kindOf(cashPayment, payDetail) : payment}
                      onChange={(e) => {
                        const v = e.target.value;
                        const next = v === "" || v === "fora" || v === "pacote" ? { method: v as "" | "fora" | "pacote", detail: null } : fromKind(v as PayKind);
                        setPayment(next.method);
                        setPayDetail(next.detail);
                        if (v === "fora") {
                          setPaid(false);
                          setPaidAt("");
                        }
                      }}
                    >
                      <option value="">A definir</option>
                      {/* "Pacote" só aparece em atendimentos antigos que já usavam; os novos usam o controle de pacotes */}
                      {PAY_KINDS.map((k) => (
                        <option key={k.value} value={k.value}>
                          {k.label}
                        </option>
                      ))}
                      {payment === "pacote" && <option value="pacote">{PAYMENT_LABEL.pacote}</option>}
                      <option value="fora">{APPOINTMENT_PAYMENT_LABEL.fora}</option>
                    </Select>
                  </Field>
                )}
                {!packageCoversAll && !giftCoversAll && cashPayment && (
                  <PaymentDetails className="col-span-2" method={cashPayment} detail={payDetail} onChange={setPayDetail} amount={restDue} />
                )}
              </div>
              {!usingPackage && (usingGift || giftOptions.length > 0) && (
                <GiftBlock
                  gift={usingGift}
                  options={giftOptions}
                  picking={pickingGift}
                  onPick={() => setPickingGift(true)}
                  onCancelPick={() => setPickingGift(false)}
                  onChoose={chooseGift}
                  onRemove={removeGift}
                  room={giftRoom}
                  amount={giftAmount}
                  onAmount={(v) => {
                    setGiftAuto(false);
                    setGiftAmount(v);
                  }}
                  price={priceNum}
                  giftNum={giftNum}
                  dueNow={dueNow}
                />
              )}
              {!packageCoversAll && !giftCoversAll && (
                <div className="rounded-xl bg-muted/60 px-4 py-3">
                  <Switch
                    checked={depositOn}
                    onChange={(v) => {
                      setDepositOn(v);
                      if (v && !depositAmount) setDepositPaidAt(today);
                    }}
                    label="Sinal"
                    description={
                      depositOn
                        ? "Parte paga antes do atendimento. Entra no Financeiro e em Notas fiscais no dia do pagamento."
                        : "A cliente pagou uma parte antes?"
                    }
                  />
                  {depositOn && (
                    <div className="mt-3 grid grid-cols-[1.2fr_1fr] gap-2 border-t border-border/70 pt-3 sm:grid-cols-3">
                      <Field label="Valor do sinal">
                        <Input inputMode="decimal" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} placeholder="0,00" className="h-10" />
                      </Field>
                      <Field label="Forma">
                        <Select
                          value={kindOf(depositMethod, depositDetail)}
                          onChange={(e) => {
                            const next = fromKind(e.target.value as PayKind);
                            setDepositMethod(next.method);
                            setDepositDetail(next.detail);
                          }}
                          className="h-10"
                        >
                          {PAY_KINDS.map((k) => (
                            <option key={k.value} value={k.value}>
                              {k.label}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="Pago em" className="col-span-2 sm:col-span-1">
                        <Input type="date" value={depositPaidAt} max={today} onChange={(e) => setDepositPaidAt(e.target.value)} className="h-10" />
                      </Field>
                      <PaymentDetails className="col-span-2 sm:col-span-3" method={depositMethod} detail={depositDetail} onChange={setDepositDetail} amount={depositNum} />
                      {depositNum > 0 && (
                        <p className="col-span-2 flex justify-between text-sm sm:col-span-3">
                          <span className="text-muted-foreground">Restante a receber</span>
                          <strong className="font-semibold tabular-nums">{brl(restDue)}</strong>
                        </p>
                      )}
                      {deposit?.invoice_status && (
                        <p className="col-span-2 text-xs text-muted-foreground sm:col-span-3">
                          Nota do sinal {deposit.invoice_status === "emitida" ? `emitida${deposit.invoice_number ? ` (nº ${deposit.invoice_number})` : ""}` : "já pedida"}.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
              {outside && (
                <p className="rounded-xl bg-muted/60 px-4 py-3 text-sm" role="status">
                  <strong className="font-medium">{brl(restDue)} recebidos fora do spa.</strong>{" "}
                  <span className="text-muted-foreground">Fica quitado só na agenda: não entra no Financeiro nem em Notas fiscais.</span>
                </p>
              )}
              {!packageCoversAll && !giftCoversAll && !outside && (
                <div className="rounded-xl bg-muted/60 px-4 py-3">
                  <Switch
                    checked={paid}
                    onChange={(v) => {
                      setPaid(v);
                      // Padrão: hoje se o atendimento ainda vai acontecer (pagou adiantado); senão, o dia do atendimento
                      if (v && !paidAt) setPaidAt(date > today ? today : date);
                    }}
                    label={hasDeposit || usingPackage ? "Restante pago" : "Pago"}
                    description={
                      paid
                        ? "Entra no Financeiro na data do pagamento."
                        : hasDeposit
                          ? "Marque no dia, quando a cliente pagar o resto."
                          : status === "concluido"
                            ? "Fica em “A receber” até marcar como pago."
                            : undefined
                    }
                  />
                  {paid && (
                    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/70 pt-3">
                      <label htmlFor="paid-at" className="text-sm font-medium text-foreground/80">Pago em</label>
                      <Input id="paid-at" type="date" value={paidAt} max={today} onChange={(e) => setPaidAt(e.target.value)} className="h-10 w-auto" />
                      {paidAt && paidAt !== date && (
                        <span className="text-xs text-muted-foreground">
                          Atendimento em {fmt(`${date}T00:00:00`, "dd/MM/yy")} · o valor entra no Financeiro em {fmt(`${paidAt}T00:00:00`, "dd/MM/yy")}.
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {askCpf && (
            <div className="space-y-2.5 rounded-xl bg-ochre/10 px-3.5 py-3" role="status">
              <p className="text-sm">
                {clientMode === "new" ? "A nova cliente" : <strong>{selectedClient?.name}</strong>} não tem CPF no cadastro. Sem ele, a nota fiscal deste
                atendimento não pode ser pedida.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  inputMode="numeric"
                  autoComplete="off"
                  value={formatCpf(cpf)}
                  onChange={(e) => setCpf(cpfDigits(e.target.value))}
                  placeholder="CPF: 000.000.000-00"
                  aria-label="CPF da cliente"
                  className="h-10 min-w-0 flex-1 basis-40 tabular-nums"
                />
                {cpfWhatsapp && (
                  <a
                    href={waLink(cpfWhatsapp, cpfRequestMessage(clientMode === "new" ? newName : selectedClient?.name ?? ""))}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-3.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                  >
                    <MessageCircle className="h-4 w-4" /> Pedir no WhatsApp
                  </a>
                )}
              </div>
              {cpf.length === 11 && !isValidCpf(cpf) && <p className="text-xs text-ochre">O CPF não confere. Veja se algum número foi digitado errado.</p>}
            </div>
          )}

          {notesOpen ? (
            <Field label="Observações">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: prefere música baixa" />
            </Field>
          ) : (
            <button
              type="button"
              onClick={() => setNotesOpen(true)}
              className="inline-flex items-center gap-1 self-start rounded-full px-1 py-1 text-sm text-muted-foreground hover:text-primary"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Adicionar observação
            </button>
          )}

          {editing && appointment?.paid && appointment.payment_method !== "fora" && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Check className="h-3.5 w-3.5" /> Pagamento registrado no Financeiro.
            </p>
          )}
        </div>
      </div>
    </Sheet>
  );
}

/** Atendimento concluído: pedir avaliação no Google (dá para pedir de novo, caso o WhatsApp tenha aberto sem querer) */
function ReviewBox({ name, whatsapp, asked, done, onAsked, onDone }: {
  name: string;
  whatsapp: string | null;
  asked: string | null;
  done: string | null;
  onAsked: () => void;
  onDone: (done: boolean) => void;
}) {
  const day = (d: string) => fmt(`${d}T00:00:00`, "dd/MM");
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-border/80 px-4 py-3">
      <Star className={done ? "h-5 w-5 shrink-0 fill-primary text-primary" : "h-5 w-5 shrink-0 text-muted-foreground"} aria-hidden="true" />
      <p className="min-w-0 flex-1 text-sm">
        <span className="font-medium">Avaliação no Google</span>
        <span className="block text-xs text-muted-foreground">
          {done ? `Avaliou em ${day(done)}` : asked ? `Pedimos em ${day(asked)} · aguardando` : "Ainda não pedimos para ela"}
        </span>
      </p>
      {done ? (
        <button type="button" onClick={() => onDone(false)} className="text-xs text-muted-foreground underline-offset-2 hover:underline">
          Desfazer
        </button>
      ) : (
        <div className={asked ? "flex w-full gap-2 pl-8 sm:w-auto sm:pl-0" : "flex shrink-0 gap-2"}>
          {whatsapp && (
            <a
              href={waLink(whatsapp, reviewMessage(name))}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onAsked}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-primary px-3.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
            >
              <Star className="h-3.5 w-3.5" /> {asked ? "Pedir de novo" : "Pedir avaliação"}
            </a>
          )}
          {asked && (
            <button
              type="button"
              onClick={() => onDone(true)}
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-primary/50 px-3.5 text-sm font-medium text-primary hover:bg-primary/10"
            >
              <Check className="h-3.5 w-3.5" /> Ela avaliou
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Pagar (todo ou em parte) com um vale-presente: escolher o vale e quanto usar */
function GiftBlock({ gift, options, picking, onPick, onCancelPick, onChoose, onRemove, room, amount, onAmount, price, giftNum, dueNow }: {
  gift: GiftCardUsage | undefined;
  options: GiftCardUsage[];
  picking: boolean;
  onPick: () => void;
  onCancelPick: () => void;
  onChoose: (g: GiftCardUsage) => void;
  onRemove: () => void;
  room: (g: GiftCardUsage) => number;
  amount: string;
  onAmount: (v: string) => void;
  price: number;
  giftNum: number;
  dueNow: number;
}) {
  const day = (d: string) => fmt(`${d}T00:00:00`, "dd/MM");

  if (!gift && !picking) {
    return (
      <button
        type="button"
        onClick={onPick}
        className="flex w-full items-center gap-3 rounded-2xl border border-dashed border-input px-4 py-3 text-left text-sm hover:bg-muted/50"
      >
        <Gift className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <span className="flex-1">
          <span className="font-medium">Pagar com vale-presente</span>
          <span className="block text-xs text-muted-foreground">{options.length} {options.length === 1 ? "vale em aberto" : "vales em aberto"}</span>
        </span>
      </button>
    );
  }

  if (!gift) {
    return (
      <div className="rounded-2xl border border-primary/35 bg-primary/5 p-3">
        <div className="mb-2 flex items-center justify-between px-1">
          <p className="text-sm font-medium">Qual vale?</p>
          <button type="button" onClick={onCancelPick} className="text-xs text-muted-foreground hover:text-foreground">Cancelar</button>
        </div>
        <ul className="space-y-1.5">
          {options.map((g) => (
            <li key={g.id}>
              <button
                type="button"
                onClick={() => onChoose(g)}
                className="flex w-full items-center gap-3 rounded-xl border border-border/80 bg-card px-3 py-2.5 text-left hover:border-primary/50"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{g.recipient_name ?? "Sem nome"} · {g.description}</span>
                  <span className="block text-xs text-muted-foreground">
                    {g.kind === "credito" ? "crédito pago" : `presente de ${g.buyer_name.split(" ")[0]}`} · vale até {day(g.expires_at)}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block text-sm font-semibold tabular-nums">{brl(room(g))}</span>
                  <span className="block font-mono text-[0.68rem] text-muted-foreground">{g.code}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-primary/35 bg-primary/10 px-4 py-3">
      <div className="flex items-start gap-3">
        <Gift className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            {gift.kind === "credito" ? "Crédito da cliente" : "Vale-presente"} <span className="font-mono text-xs text-muted-foreground">{gift.code}</span>
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {gift.kind === "credito" ? `pago em ${day(gift.paid_at)}` : `${gift.description} · presente de ${gift.buyer_name.split(" ")[0]}`} · saldo {brl(room(gift))}
          </p>
        </div>
        <button type="button" onClick={onRemove} className="rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Não usar o vale">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-3 space-y-1.5 border-t border-primary/20 pt-3 text-sm">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="gift-amount" className="whitespace-nowrap">{gift.kind === "credito" ? "Usar do crédito" : "Usar do vale"} (R$)</label>
          <Input id="gift-amount" inputMode="decimal" value={amount} onChange={(e) => onAmount(e.target.value)} className="h-9 w-28 text-right tabular-nums" />
        </div>
        <div className="flex justify-between text-muted-foreground">
          <span>Valor do atendimento</span>
          <span className="tabular-nums">{brl(price)}</span>
        </div>
        <div className="flex justify-between text-muted-foreground">
          <span>{gift.kind === "credito" ? "Pago com o crédito" : "Pago com o vale"}</span>
          <span className="tabular-nums">− {brl(giftNum)}</span>
        </div>
        <div className="flex justify-between font-medium">
          <span>{dueNow > 0 ? "A cobrar à parte" : "A receber agora"}</span>
          <span className="tabular-nums">{brl(dueNow)}</span>
        </div>
        <p className="text-xs text-muted-foreground">
          {dueNow > 0
            ? "A diferença entra no Financeiro quando marcar como pago, abaixo."
            : gift.kind === "credito"
              ? "Já pago antes (com nota). Não gera nova entrada nem nota."
              : "Já pago na venda do vale. Não gera nova entrada no Financeiro."}
        </p>
      </div>
    </div>
  );
}
