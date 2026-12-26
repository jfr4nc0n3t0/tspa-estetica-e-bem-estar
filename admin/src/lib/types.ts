import type { CardFees, PaymentDetail } from "./fees";

export type Status = "agendado" | "confirmado" | "concluido" | "faltou" | "cancelado";
export type PaymentMethod = "pix" | "credito" | "debito" | "dinheiro" | "pacote";
/**
 * Forma de pagamento de um atendimento: as do caixa + "vale" (pago todo com vale-presente, sem entrada nova)
 * + "fora" (recebido fora do spa: quitado só na agenda, sem Financeiro nem nota)
 */
export type AppointmentPayment = PaymentMethod | "vale" | "fora";
export type LeadStage = "novo" | "em_contato" | "agendou" | "perdido";
export type LeadSource = "instagram" | "whatsapp" | "indicacao" | "google" | "site" | "outro";
export type Pressure = "leve" | "media" | "firme";

export type Settings = {
  open_time: string; // "08:00:00"
  close_time: string;
  room2_enabled: boolean;
  notify_daily_time: string; // "07:30:00"
  notify_before_min: number;
  /** Meta de atendimentos concluídos por mês (Análises) */
  monthly_goal: number;
  /** Nota fiscal: WhatsApp do contador e a partir de quando o painel acompanha as notas */
  accountant_whatsapp: string | null;
  /** Pedido das notas: escolher a conversa na hora (ex.: grupo com o contador) em vez do número */
  accountant_pick_chat: boolean;
  /** Sinal na nota: uma nota por pagamento (separada) ou uma nota só quando quitar */
  deposit_invoice: "separada" | "quitar";
  invoices_since: string | null; // "2026-12-07"
  /** Em nome de quem sai a nota do mês */
  month_invoice_name: string;
  /** Taxas da maquininha e do link, em % */
  card_fees: CardFees;
};

export type Service = {
  id: string;
  name: string;
  duration_min: number;
  price: number;
  /** Preço quando entra junto com outro serviço (ex.: Ritual dos Pés: 35). Vazio: preço normal. */
  addon_price: number | null;
  needs_professional: boolean;
  active: boolean;
  is_sample: boolean;
};

export type Professional = {
  id: string;
  name: string;
  active: boolean;
};

export type Client = {
  id: string;
  name: string;
  whatsapp: string | null;
  birthday: string | null; // "1990-03-14"
  allergies: string | null;
  pregnant: boolean;
  massage_pressure: Pressure | null;
  preferences: string | null;
  notes: string | null;
  is_sample: boolean;
  created_at: string;
  /** Avaliação no Google: quando pedimos e quando ela avaliou (marcado à mão) */
  review_asked_at: string | null;
  reviewed_at: string | null;
  /** Só os 11 números; o painel mostra 123.456.789-00 */
  cpf: string | null;
} & ClientAddress;

/** Endereço (opcional), para a nota fiscal. CEP só com os 8 números. */
export type ClientAddress = {
  address_cep: string | null;
  address_street: string | null;
  address_number: string | null;
  address_complement: string | null;
  address_district: string | null;
  address_city: string | null;
  address_state: string | null;
};

export type ClientStats = {
  client_id: string;
  visits: number;
  total_spent: number;
  last_visit: string | null;
  next_visit: string | null;
};

/** Linha da lista de clientes (view client_list): cadastro + indicadores */
export type ClientRow = Client & {
  name_key: string;
  birthday_month: number | null;
  visits: number;
  total_spent: number;
  avg_ticket: number;
  to_receive: number;
  no_shows: number;
  first_visit: string | null;
  last_visit: string | null;
  next_visit: string | null;
  days_since_last: number | null;
  has_duplicate: boolean;
};

/** Resumo do topo da tela de clientes (view client_overview) */
export type ClientOverview = {
  total: number;
  new_this_month: number;
  active: number;
  loyal: number;
  lapsed: number;
  recent: number;
  never: number;
  birthdays: number;
  duplicates: number;
  revenue: number;
  to_receive: number;
  avg_ticket: number;
};

export type Appointment = {
  id: string;
  client_id: string;
  service_id: string | null;
  service_ids: string[] | null;
  service_name: string;
  starts_at: string; // horário local, "2026-11-26T10:00:00"
  ends_at: string;
  room: 1 | 2;
  needs_professional: boolean;
  professional_id: string | null;
  price: number;
  status: Status;
  payment_method: AppointmentPayment | null;
  payment_detail?: PaymentDetail | null;
  paid: boolean;
  paid_at: string | null; // "2026-11-27": dia em que o pagamento foi feito
  package_id: string | null; // sessão de um pacote (já pago na venda)
  /** Quanto do valor sai do pacote. Vazio: ele cobre tudo; com outros serviços juntos, só a sessão dele */
  package_amount?: number | null;
  gift_card_id: string | null; // pago (todo ou em parte) com um vale-presente
  gift_amount: number; // quanto do valor saiu do vale
  /** Nota fiscal: vazio = a pedir; pedida ao contador; emitida (com número) */
  invoice_status: InvoiceStatus | null;
  invoice_requested_at: string | null;
  invoice_number: string | null;
  invoice_url: string | null;
  invoice_file_id: string | null; // arquivo da nota (PDF ou foto) anexado
  invoice_issued_at: string | null;
  invoice_month: string | null; // nota do mês em que entrou ("2026-11-01")
  /** Cancelado com nota emitida: pediu o cancelamento da nota ou manteve (virou crédito) */
  invoice_cancel: "pedido" | "mantida" | null;
  notes: string | null;
  is_sample: boolean;
  clients?: { name: string; whatsapp: string | null } | null;
};

export type Transaction = {
  id: string;
  kind: "entrada" | "despesa";
  category: string;
  description: string | null;
  amount: number;
  date: string;
  payment_method: PaymentMethod | null;
  payment_detail?: PaymentDetail | null;
  /** Taxa da maquininha ou do link, em reais. null: cartão sem os dados para calcular */
  fee?: number | null;
  appointment_id: string | null;
  deposit_id?: string | null;
  package_id?: string | null;
  gift_card_id?: string | null;
  recurring_id: string | null;
  /** Despesa já paga (entradas são sempre true). As fixas entram todo mês como a pagar. */
  paid: boolean;
  /** Dia em que a despesa foi paga */
  paid_at: string | null;
  is_sample: boolean;
  /** Atendimento ligado (só a data), quando a entrada veio da Agenda */
  appointments?: { starts_at: string; price: number } | null;
};

/** Pacote de sessões vendido para uma cliente (um serviço por pacote) */
export type ClientPackage = {
  id: string;
  client_id: string;
  service_id: string | null;
  service_name: string;
  sessions: number;
  price: number;
  paid_at: string;
  payment_method: Exclude<PaymentMethod, "pacote">;
  payment_detail?: PaymentDetail | null;
  expires_at: string | null;
  notes: string | null;
  is_sample: boolean;
  created_at: string;
  /** Nota fiscal da venda do pacote (pelo valor total) */
  invoice_status: InvoiceStatus | null;
  invoice_requested_at: string | null;
  invoice_number: string | null;
  invoice_url: string | null;
  invoice_file_id: string | null;
  invoice_issued_at: string | null;
  invoice_month: string | null;
};

/** Sinal: parte do atendimento paga antes (entra no Financeiro e na nota no dia do pagamento) */
export type AppointmentDeposit = {
  id: string;
  appointment_id: string;
  amount: number;
  payment_method: Exclude<PaymentMethod, "pacote">;
  payment_detail?: PaymentDetail | null;
  paid_at: string;
  invoice_status: InvoiceStatus | null;
  invoice_requested_at: string | null;
  invoice_number: string | null;
  invoice_url: string | null;
  invoice_file_id: string | null;
  invoice_issued_at: string | null;
  invoice_month: string | null;
  is_sample: boolean;
  created_at: string;
};

/** Pacote com o uso das sessões (view package_usage) */
export type PackageUsage = ClientPackage & {
  used: number; // concluídas + faltas
  reserved: number; // agendadas/confirmadas
  available: number;
  state: "ativo" | "concluido" | "vencido";
  unit_price: number;
};

export const PACKAGE_STATE_LABEL: Record<PackageUsage["state"], string> = {
  ativo: "Ativo",
  concluido: "Concluído",
  vencido: "Vencido",
};

/** Vale-presente: um saldo em reais, comprado por uma cliente para dar a alguém */
export type GiftCard = {
  id: string;
  /** presente: vale-presente; credito: a cliente pagou um valor e ainda não agendou */
  kind: "presente" | "credito";
  code: string; // "TSPA-4821"
  buyer_id: string;
  recipient_name: string | null; // pode ficar em branco até a pessoa presenteada aparecer
  recipient_id: string | null; // cliente que recebeu: ligado sozinho no primeiro uso do vale
  description: string; // "Head Spa Imersão + Massagem Relaxante" ou "Valor livre"
  /** Cuidados dados (vales antigos não têm: reconhecidos pelo nome na descrição) */
  service_ids: string[] | null;
  /** Quantos cuidados o vale cobre (2× Massagem + 3× Head Spa = 5; service_ids repete o cuidado) */
  quantity: number;
  /** Para distribuir: sem dono, cada agendamento desconta, de quem for usar */
  shared: boolean;
  amount: number;
  paid_at: string;
  payment_method: Exclude<PaymentMethod, "pacote">;
  payment_detail?: PaymentDetail | null;
  gift_date: string;
  expires_at: string;
  notes: string | null;
  is_sample: boolean;
  created_at: string;
  /** Nota fiscal da venda do vale (no nome de quem comprou) */
  invoice_status: InvoiceStatus | null;
  invoice_requested_at: string | null;
  invoice_number: string | null;
  invoice_url: string | null;
  invoice_file_id: string | null; // arquivo da nota (PDF ou foto) anexado
  invoice_issued_at: string | null;
  invoice_month: string | null;
};

/** Vale com o saldo (view gift_card_usage) */
export type GiftCardUsage = GiftCard & {
  buyer_name: string;
  used: number; // concluídos + faltas
  reserved: number; // agendados/confirmados
  balance: number;
  sessions: number; // atendimentos com o vale (menos os cancelados)
  used_service_ids: string[]; // cuidados já feitos ou agendados com o vale
  used_by: string[]; // quem usou (nomes)
  state: "ativo" | "usado" | "vencido";
};

export const GIFT_STATE_LABEL: Record<GiftCardUsage["state"], string> = {
  ativo: "Em aberto",
  usado: "Usado",
  vencido: "Vencido",
};

/** Validade do vale: 30 dias a partir da data do presente */
export const GIFT_VALID_DAYS = 30;

/** Despesa fixa: modelo que o banco lança sozinho todo mês. */
export type RecurringExpense = {
  id: string;
  description: string;
  category: string;
  amount: number;
  day_of_month: number;
  payment_method: PaymentMethod | null;
  active: boolean;
  start_month: string; // "2026-11-01"
  generated_until: string | null;
  is_sample: boolean;
};

export type Lead = {
  id: string;
  name: string;
  whatsapp: string;
  source: LeadSource;
  interest: string | null;
  notes: string | null;
  stage: LeadStage;
  consent: boolean;
  client_id: string | null;
  is_sample: boolean;
  created_at: string;
  last_contact_at: string | null;
  /** Quantas vezes a pessoa enviou o formulário (envios repetidos são juntados) */
  submissions?: number;
  last_submission_at?: string | null;
};

export const STATUS_LABEL: Record<Status, string> = {
  agendado: "Agendado",
  confirmado: "Confirmado",
  concluido: "Concluído",
  faltou: "Faltou",
  cancelado: "Cancelado",
};

export const PAYMENT_LABEL: Record<PaymentMethod, string> = {
  pix: "Pix",
  credito: "Crédito",
  debito: "Débito",
  dinheiro: "Dinheiro",
  pacote: "Pacote",
};

/** Sinal já pago do atendimento (quando a consulta traz appointment_deposits(amount)) */
export function depositOf(a: object) {
  const d = (a as { appointment_deposits?: { amount: number } | { amount: number }[] | null }).appointment_deposits;
  const row = Array.isArray(d) ? d[0] : d;
  return row ? Number(row.amount) : 0;
}

/** Quanto do atendimento já foi pago na venda do pacote */
export const packageCovered = (a: Pick<Appointment, "price" | "package_id" | "package_amount">) =>
  a.package_id ? Math.min(Number(a.package_amount ?? a.price), Number(a.price)) : 0;

/** Quanto do atendimento ainda é pago fora do vale-presente, do pacote e do sinal (o que entra no caixa) */
export const amountDue = (a: Pick<Appointment, "price" | "gift_amount" | "package_id" | "package_amount"> & { deposit?: number }) =>
  Math.max(0, Number(a.price) - Number(a.gift_amount ?? 0) - packageCovered(a) - Number(a.deposit ?? 0));

/** O que ainda falta receber da cliente por este atendimento (consulta com appointment_deposits). Mesma conta na Agenda e no Financeiro. */
export const stillToReceive = (a: Appointment) =>
  !a.paid && ACTIVE_STATUSES.includes(a.status) ? amountDue({ ...a, deposit: depositOf(a) }) : 0;

export const APPOINTMENT_PAYMENT_LABEL: Record<AppointmentPayment, string> = { ...PAYMENT_LABEL, vale: "Vale-presente", fora: "Conta pessoal (fora do spa)" };

export const STAGE_LABEL: Record<LeadStage, string> = {
  novo: "Novos",
  em_contato: "Em contato",
  agendou: "Agendou",
  perdido: "Perdido",
};

export const SOURCE_LABEL: Record<LeadSource, string> = {
  instagram: "Instagram",
  whatsapp: "WhatsApp",
  indicacao: "Indicação",
  google: "Google",
  site: "Site",
  outro: "Outro",
};

export const PRESSURE_LABEL: Record<Pressure, string> = {
  leve: "Leve",
  media: "Média",
  firme: "Firme",
};

export const EXPENSE_CATEGORIES = [
  "Produtos",
  "Aluguel",
  "Energia/Água",
  "Internet",
  "Marketing",
  "Lavanderia",
  "Impostos",
  "Outros",
] as const;

export const INCOME_CATEGORIES = ["Atendimentos", "Pacotes", "Vale-presente", "Produtos", "Outros"] as const;

/** Status que ocupam o horário (cancelado e faltou liberam). */
export const ACTIVE_STATUSES: Status[] = ["agendado", "confirmado", "concluido"];

type Priced = Pick<Service, "price" | "addon_price">;

/**
 * Preço de cada serviço dentro de uma combinação: quem tem preço de adicional
 * (ex.: Ritual dos Pés) cobra esse valor quando vem junto com outro serviço.
 * Se todos forem adicionais, o primeiro fica com o preço cheio.
 */
export function comboPrices<T extends Priced>(list: T[]): number[] {
  const isAddon = (s: Priced) => s.addon_price != null;
  const hasMain = list.some((s) => !isAddon(s));
  return list.map((s, i) => {
    if (!isAddon(s) || list.length < 2) return Number(s.price);
    if (!hasMain && i === 0) return Number(s.price);
    return Number(s.addon_price);
  });
}

export function comboTotal(list: Priced[]) {
  return comboPrices(list).reduce((sum, p) => sum + p, 0);
}

/** pedida/emitida: nota individual; mes: entrou na nota do mês (no nome da empresa) */
export type InvoiceStatus = "pedida" | "emitida" | "mes";

/** Nota do mês: um registro por mês fechado */
/** Arquivo da nota fiscal guardado na pasta privada "notas" */
export type InvoiceFile = {
  id: string;
  path: string;
  name: string;
  size: number;
  mime: string;
  created_at: string;
};

export type InvoiceMonth = {
  month: string; // "2026-11-01"
  status: "pedida" | "emitida";
  requested_at: string;
  invoice_number: string | null;
  invoice_url: string | null;
  invoice_file_id: string | null; // arquivo da nota (PDF ou foto) anexado
  invoice_file?: InvoiceFile | null;
  issued_at: string | null;
  total: number;
  appointments: number;
};
