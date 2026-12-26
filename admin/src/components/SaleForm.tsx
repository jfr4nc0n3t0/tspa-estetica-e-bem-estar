import { useState, type ReactNode } from "react";
import { addMonths, format, isValid, parseISO } from "date-fns";
import { Minus, Plus, X } from "lucide-react";
import { brl, toDateInput } from "../lib/format";
import { PAY_KINDS, fromKind, kindOf, paymentLabel, type PayKind, type PaymentDetail } from "../lib/fees";
import { comboPrices, type ClientPackage, type Service } from "../lib/types";
import { PaymentDetails } from "./PaymentDetails";
import { ServiceSearch } from "./ServiceSearch";
import { Button, Field, Input, Select, Textarea } from "./ui";

/** Partes comuns das vendas pagas antes do atendimento: vale-presente, pacote e "Receber sem agendar" */

export type SaleMethod = ClientPackage["payment_method"];
/** Forma de pagamento com os dados da taxa */
export type SalePayment = { method: SaleMethod; detail: PaymentDetail | null };
export const PIX: SalePayment = { method: "pix", detail: null };
const MAX_EACH = 50;

/** Data vazia ou pela metade no campo: "" (em vez de quebrar a tela) */
export const formatDay = (date: Date, pattern: string) => (isValid(date) ? format(date, pattern) : "");
export const longDay = (date: string) => formatDay(parseISO(date), "dd/MM/yyyy");
/** "1234,50", "1.234,50" e "1.200" (ponto seguido de 3 números é milhar) */
export const toNumber = (text: string) => Number(text.trim().replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));

/** − 2 +, com o número também digitável */
export function Stepper({ value, onChange, min = 1, max = MAX_EACH, label }: { value: number; onChange: (n: number) => void; min?: number; max?: number; label: string }) {
  const [text, setText] = useState<string | null>(null);
  const button = "grid h-10 w-9 shrink-0 place-items-center text-primary disabled:opacity-35";
  return (
    <div className="flex shrink-0 items-center rounded-full border border-input bg-card" role="group" aria-label={label}>
      <button type="button" onClick={() => onChange(value - 1)} disabled={value <= min} aria-label="Menos uma" className={button}>
        <Minus className="h-3.5 w-3.5" />
      </button>
      <input
        inputMode="numeric"
        aria-label={label}
        value={text ?? value}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "").slice(0, 3);
          setText(digits);
          const n = Number(digits);
          if (n >= min && n <= max) onChange(n);
        }}
        onBlur={() => setText(null)}
        className="w-8 rounded bg-transparent text-center text-[16px] font-medium tabular-nums text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      />
      <button type="button" onClick={() => onChange(value + 1)} disabled={value >= max} aria-label="Mais uma" className={button}>
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export type CareItem = { id: string; qty: number };

/**
 * Cuidados escolhidos com os preços como no agendamento ("junto com outro" quando tem mais de um).
 * `together`: as repetições também contam como juntas (vale); senão cada repetição é outra visita.
 */
export function careTotals(items: CareItem[], services: Service[], together: boolean) {
  const chosen = items.map((i) => ({ ...i, service: services.find((s) => s.id === i.id) })).filter((i): i is CareItem & { service: Service } => Boolean(i.service));
  const units = chosen.flatMap((i) => Array.from({ length: i.qty }, () => i.service));
  const prices = comboPrices(together ? units : chosen.map((i) => i.service));
  let next = 0;
  const lines = chosen.map((i, k) => {
    const total = together ? prices.slice(next, next + i.qty).reduce((a, b) => a + b, 0) : prices[k] * i.qty;
    next += i.qty;
    return { ...i, total };
  });
  return { lines, ids: units.map((s) => s.id), sum: lines.reduce((a, l) => a + l.total, 0) };
}

/** Lista dos cuidados com quantidade, busca para adicionar e, se quiser, outro valor no lugar da soma */
export function CarePicker({ totals, services, onItems, customAmount, onCustomAmount, amountLabel, keepAmount }: {
  totals: ReturnType<typeof careTotals>;
  services: Service[];
  onItems: (update: (list: CareItem[]) => CareItem[]) => void;
  /** Valor digitado no lugar da soma (null: usa a soma) */
  customAmount: string | null;
  onCustomAmount: (value: string | null) => void;
  amountLabel: string;
  /** Editando: o valor já pago não acompanha a troca de cuidados */
  keepAmount?: boolean;
}) {
  const { lines, sum } = totals;
  const available = services.filter((s) => s.active && !lines.some((l) => l.id === s.id));
  return (
    <>
      {lines.length > 0 && (
        <ul className="mb-1 divide-y divide-border/70 rounded-xl border border-input bg-card">
          {lines.map((l) => (
            <li key={l.id} className="flex items-center gap-2 py-2 pl-3.5 pr-2">
              <div className="min-w-0 flex-1">
                <p className="text-[0.95rem] font-medium leading-snug">{l.service.name}</p>
                <p className="text-xs tabular-nums text-muted-foreground">{brl(l.total)}</p>
              </div>
              <Stepper label={`Quantas vezes ${l.service.name}`} value={l.qty} onChange={(qty) => onItems((list) => list.map((i) => (i.id === l.id ? { ...i, qty } : i)))} />
              <button type="button" onClick={() => onItems((list) => list.filter((i) => i.id !== l.id))} aria-label={`Tirar ${l.service.name}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted">
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <div className={lines.length > 0 ? "min-w-0 [&:has(input)]:w-full [&:has(input)]:py-1" : "w-full"}>
          <ServiceSearch services={available} compact={lines.length > 0} onPick={(id) => onItems((list) => [...list, { id, qty: 1 }])} />
        </div>
        {lines.length > 0 && customAmount === null && (
          <button type="button" onClick={() => onCustomAmount(String(sum))} className="h-10 text-sm text-muted-foreground hover:text-foreground">
            Cobrar outro valor
          </button>
        )}
      </div>
      {customAmount !== null && (
        <Field label={amountLabel} className="mt-2">
          <Input inputMode="decimal" value={customAmount} onChange={(e) => onCustomAmount(e.target.value)} />
        </Field>
      )}
      {customAmount !== null && sum > 0 && !(Math.abs(toNumber(customAmount) - sum) < 0.001) && (
        <p className="mt-1 text-xs text-muted-foreground">
          Pelos preços seria {brl(sum)}.{" "}
          <button type="button" onClick={() => onCustomAmount(keepAmount ? String(sum) : null)} className="font-medium text-primary underline-offset-2 hover:underline">
            Usar esse valor
          </button>
        </p>
      )}
    </>
  );
}

/** "Pix, pago hoje" numa linha; "Alterar" abre os campos (mais os de `children`) */
export function PaymentSection({ open, onOpen, payment, onPayment, amount, paidAt, onPaidAt, detail, children }: {
  open: boolean;
  onOpen: () => void;
  payment: SalePayment;
  onPayment: (p: SalePayment) => void;
  /** Valor pago, para mostrar a taxa */
  amount: number;
  paidAt: string;
  onPaidAt: (date: string) => void;
  /** Segunda linha do resumo */
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <section>
      <h3 className="mb-2 font-medium">Pagamento</h3>
      {open ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Forma">
            <Select value={kindOf(payment.method, payment.detail)} onChange={(e) => onPayment(fromKind(e.target.value as PayKind))}>
              {PAY_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            </Select>
          </Field>
          <Field label="Pago em">
            <Input type="date" value={paidAt} max={toDateInput(new Date())} onChange={(e) => onPaidAt(e.target.value)} />
          </Field>
          <PaymentDetails className="col-span-2" method={payment.method} detail={payment.detail} onChange={(detail) => onPayment({ ...payment, detail })} amount={amount} />
          {children}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-input bg-card py-2 pl-3.5 pr-2">
          <div>
            <p className="font-medium">{paymentLabel(payment.method, payment.detail)}, pago hoje</p>
            {detail && <p className="text-sm text-muted-foreground">{detail}</p>}
          </div>
          <button type="button" onClick={onOpen} className="h-10 rounded-full px-3 text-sm font-medium text-primary hover:bg-muted">
            Alterar
          </button>
        </div>
      )}
    </section>
  );
}

/** Validade: um prazo a partir do pagamento (0 = não vence) ou uma data escolhida */
export type Validity = { months: number } | { date: string };
const periodLabel = (months: number) => (months === 12 ? "1 ano" : `${months} meses`);
const afterMonths = (paidAt: string, months: number) => formatDay(addMonths(parseISO(paidAt), months), "yyyy-MM-dd");

/** Data final; null = não vence; "" = falta escolher */
export const validityDate = (v: Validity, paidAt: string) => ("date" in v ? v.date : v.months ? afterMonths(paidAt, v.months) : null);

/** Pagamento já registrado: reconhece o prazo pela data */
export function validityOf(expiresAt: string | null, paidAt: string, periods: number[]): Validity {
  if (!expiresAt) return { months: 0 };
  const months = periods.find((m) => m > 0 && afterMonths(paidAt, m) === expiresAt);
  return months ? { months } : { date: expiresAt };
}

export function ValiditySection({ value, onChange, paidAt, periods }: { value: Validity; onChange: (v: Validity) => void; paidAt: string; periods: number[] }) {
  return (
    <section>
      <h3 className="mb-2 font-medium">Vale por quanto tempo?</h3>
      <Select
        aria-label="Validade"
        value={"date" in value ? "data" : String(value.months)}
        onChange={(e) => onChange(e.target.value === "data" ? { date: validityDate(value, paidAt) ?? "" } : { months: Number(e.target.value) })}
      >
        {periods.map((m) => (
          <option key={m} value={m}>{m ? `${periodLabel(m)}, até ${longDay(afterMonths(paidAt, m))}` : "Sem validade"}</option>
        ))}
        <option value="data">Escolher a data</option>
      </Select>
      {"date" in value && (
        <Field label="Vale até" className="mt-3">
          <Input type="date" value={value.date} min={paidAt} onChange={(e) => onChange({ date: e.target.value })} />
        </Field>
      )}
    </section>
  );
}

/** "+ Observação" vira o campo ao tocar (já aberto quando tem texto) */
export function NotesField({ open, onOpen, value, onChange, placeholder }: { open: boolean; onOpen: () => void; value: string; onChange: (text: string) => void; placeholder: string }) {
  return open ? (
    <Field label="Observação">
      <Textarea value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </Field>
  ) : (
    <button type="button" onClick={onOpen} className="inline-flex h-10 items-center gap-1.5 text-sm font-medium text-primary">
      <Plus className="h-4 w-4" aria-hidden="true" /> Observação
    </button>
  );
}

/** Rodapé: erro (sempre à vista), total e o botão de salvar */
export function SaleFooter({ error, total, action, onSave, saving }: { error: string | null; total: number; action: string; onSave: () => void; saving: boolean }) {
  return (
    <>
      {error && <p role="alert" className="mb-3 rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{error}</p>}
      <div className="flex items-center justify-between gap-4">
        <p className="min-w-0">
          <span className="block text-xs text-muted-foreground">Total</span>
          <span className="block truncate font-serif text-2xl leading-tight tabular-nums" aria-live="polite">{brl(Number.isNaN(total) ? 0 : total)}</span>
        </p>
        <Button className="min-w-28" onClick={onSave} loading={saving}>{action}</Button>
      </div>
    </>
  );
}
