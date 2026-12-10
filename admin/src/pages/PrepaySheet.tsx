import { useEffect, useState } from "react";
import { addMonths, format, parseISO } from "date-fns";
import { ClientSearch, type ClientSearchOption } from "../components/ClientSearch";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/Toast";
import { Minus, Plus, X } from "lucide-react";
import { Button, Field, Input, Segmented, Select, cx } from "../components/ui";
import { formatServiceCounts } from "../lib/giftCards";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { brl, fmt, toDateInput } from "../lib/format";
import { run, supabase } from "../lib/supabase";
import { PAYMENT_LABEL, comboPrices, type ClientPackage, type Service } from "../lib/types";

type Method = ClientPackage["payment_method"];
const METHODS: Method[] = ["pix", "credito", "debito", "dinheiro"];
const VALIDITY = [
  { months: 3, label: "3 meses" },
  { months: 6, label: "6 meses" },
  { months: 12, label: "1 ano" },
  { months: 0, label: "Sem" },
];

/** Crédito precisa de validade: "Sem" vira uma data bem distante */
const FAR_EXPIRY = "2099-12-31";

const expiryFrom = (paidAt: string, months: number) => (months ? format(addMonths(parseISO(paidAt), months), "yyyy-MM-dd") : null);

/**
 * Receber sem agendar: a cliente pagou e vai marcar depois.
 * Um serviço vira sessões pagas (pacote); um valor vira crédito (vale no nome dela).
 * Os dois entram no Financeiro e em Notas fiscais no dia do pagamento.
 */
export function PrepaySheet({
  open,
  onClose,
  onSaved,
  client,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  /** Sem cliente: escolhe na lista */
  client: { id: string; name: string } | null;
}) {
  const { services } = useAppData();
  const toast = useToast();
  const today = toDateInput(new Date());
  const [mode, setMode] = useState<"servico" | "valor">("servico");
  const [clients, setClients] = useState<ClientSearchOption[]>([]);
  const [clientId, setClientId] = useState("");
  /** Serviços pagos e quantas vezes cada um */
  const [items, setItems] = useState<{ id: string; qty: number }[]>([]);
  const [amount, setAmount] = useState("");
  const [amountTouched, setAmountTouched] = useState(false);
  const [method, setMethod] = useState<Method>("pix");
  const [paidAt, setPaidAt] = useState(today);
  const [months, setMonths] = useState(6);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode("servico");
    setClientId(client?.id ?? "");
    setItems([]);
    setAmount("");
    setAmountTouched(false);
    setMethod("pix");
    setPaidAt(toDateInput(new Date()));
    setMonths(6);
    setError(null);
    if (!client) {
      run(supabase.from("clients").select("id, name, whatsapp").order("name"))
        .then((rows) => setClients(rows as ClientSearchOption[]))
        .catch((err) => setError(friendlyError(err)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, client?.id]);

  const chosen = items.map((i) => ({ ...i, service: services.find((s) => s.id === i.id) })).filter((i): i is typeof i & { service: Service } => Boolean(i.service));
  // Preço de cada um como no agendamento ("junto com outro" quando tem mais de um)
  const unitPrices = comboPrices(chosen.map((i) => i.service));
  const suggested = chosen.reduce((sum, i, k) => sum + unitPrices[k] * i.qty, 0);
  const totalQty = chosen.reduce((sum, i) => sum + i.qty, 0);
  const serviceOptions = services.filter((s) => s.active && !items.some((i) => i.id === s.id));
  const amountNum = Number(amount.replace(",", "."));
  // Crédito sempre tem validade (o vale precisa de uma data)
  const validity = mode === "valor" ? VALIDITY.filter((v) => v.months > 0) : VALIDITY;
  const effectiveMonths = mode === "valor" && months === 0 ? 12 : months;
  const expiry = expiryFrom(paidAt || today, effectiveMonths);

  // Valor sugerido: soma dos serviços (até a pessoa digitar outro)
  useEffect(() => {
    if (mode === "servico" && !amountTouched) setAmount(suggested > 0 ? String(suggested) : "");
  }, [mode, suggested, amountTouched]);

  const setQty = (id: string, qty: number) =>
    setItems((list) => (qty <= 0 ? list.filter((i) => i.id !== id) : list.map((i) => (i.id === id ? { ...i, qty: Math.min(qty, 50) } : i))));

  async function save() {
    setError(null);
    const who = client ?? clients.find((c) => c.id === clientId);
    if (!who) return setError("Escolha a cliente.");
    if (mode === "servico" && chosen.length === 0) return setError("Escolha pelo menos um serviço.");
    if (Number.isNaN(amountNum) || amountNum <= 0) return setError("Informe o valor pago.");
    if (!paidAt || paidAt > today) return setError("A data do pagamento não pode ser no futuro.");

    setSaving(true);
    try {
      if (mode === "servico" && chosen.length > 1) {
        // Serviços diferentes: um crédito com os serviços dentro (um pagamento, uma nota)
        const ids = chosen.flatMap((i) => Array.from({ length: i.qty }, () => i.id));
        await run(
          supabase.from("gift_cards").insert({
            kind: "credito",
            buyer_id: who.id,
            recipient_id: who.id,
            recipient_name: who.name,
            description: formatServiceCounts(ids, services),
            service_ids: ids,
            quantity: ids.length,
            amount: amountNum,
            paid_at: paidAt,
            payment_method: method,
            gift_date: paidAt,
            expires_at: expiry ?? FAR_EXPIRY,
          }),
        );
      } else if (mode === "servico") {
        // Um serviço (uma ou mais vezes): pacote, como hoje
        const only = chosen[0];
        await run(
          supabase.from("client_packages").insert({
            client_id: who.id,
            service_id: only.service.id,
            service_name: only.service.name,
            sessions: only.qty,
            price: amountNum,
            paid_at: paidAt,
            payment_method: method,
            expires_at: expiry,
            notes: "Recebido sem agendar",
          }),
        );
      } else {
        await run(
          supabase.from("gift_cards").insert({
            kind: "credito",
            buyer_id: who.id,
            recipient_id: who.id,
            recipient_name: who.name,
            description: "Crédito",
            amount: amountNum,
            paid_at: paidAt,
            payment_method: method,
            gift_date: paidAt,
            expires_at: expiry,
          }),
        );
      }
      toast(`${brl(amountNum)} recebidos de ${who.name.split(" ")[0]}. Entrou no Financeiro e em Notas fiscais.`);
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
      title="Receber sem agendar"
      footer={
        <Button className="w-full" onClick={save} loading={saving}>
          Registrar pagamento
        </Button>
      }
    >
      <div className="space-y-4">
        {client ? (
          <p className="text-sm text-muted-foreground">{client.name}</p>
        ) : (
          <div>
            <p className="mb-1.5 text-sm font-medium text-foreground/80">Cliente</p>
            <ClientSearch key={String(open)} clients={clients} value={clientId} onChange={setClientId} />
          </div>
        )}
        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground/80">A cliente pagou</p>
          <Segmented
            value={mode}
            onChange={(v) => {
              setMode(v);
              setAmountTouched(false);
              if (v === "valor") setAmount("");
            }}
            options={[
              { value: "servico", label: "Serviços" },
              { value: "valor", label: "Um valor (crédito)" },
            ]}
          />
        </div>
        {mode === "servico" && (
          <div>
            <span className="mb-1.5 block text-sm font-medium text-foreground/80">Serviços</span>
            {chosen.length > 0 && (
              <ul className="mb-2 divide-y divide-border/70 rounded-xl border border-input bg-card">
                {chosen.map((i, k) => (
                  <li key={i.id} className="flex items-center gap-2.5 px-3.5 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{i.service.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {brl(unitPrices[k])}
                        {i.qty > 1 && ` cada · ${brl(unitPrices[k] * i.qty)}`}
                        {unitPrices[k] !== Number(i.service.price) && " (junto com outro)"}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center rounded-full border border-input" role="group" aria-label={`Quantas vezes ${i.service.name}`}>
                      <button type="button" onClick={() => setQty(i.id, i.qty - 1)} className="grid h-8 w-8 place-items-center text-primary" aria-label="Menos uma">
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <span className="w-5 text-center text-sm font-medium tabular-nums">{i.qty}</span>
                      <button type="button" onClick={() => setQty(i.id, i.qty + 1)} className="grid h-8 w-8 place-items-center text-primary" aria-label="Mais uma">
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setQty(i.id, 0)}
                      aria-label={`Tirar ${i.service.name}`}
                      className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground hover:bg-muted"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {chosen.length > 0 ? (
              // Já tem serviço: vira um link discreto que abre a lista
              <Select
                value=""
                onChange={(e) => e.target.value && setItems((list) => [...list, { id: e.target.value, qty: 1 }])}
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
                    {s.name} · {brl(s.addon_price != null ? s.addon_price : s.price)}
                    {s.addon_price != null && " (junto com outro)"}
                  </option>
                ))}
              </Select>
            ) : (
              <Select value="" onChange={(e) => e.target.value && setItems([{ id: e.target.value, qty: 1 }])} aria-label="Adicionar serviço">
                <option value="">Escolha o serviço…</option>
                {serviceOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {brl(s.price)}
                  </option>
                ))}
              </Select>
            )}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field
            label="Valor pago (R$)"
            className="col-span-2 sm:col-span-1"
            hint={mode === "servico" && amountTouched && suggested > 0 && Math.abs(amountNum - suggested) > 0.001 ? `Pelos preços: ${brl(suggested)}` : undefined}
          >
            <Input
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setAmountTouched(true);
              }}
              placeholder="0,00"
            />
          </Field>
          <Field label="Forma">
            <Select value={method} onChange={(e) => setMethod(e.target.value as Method)}>
              {METHODS.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_LABEL[m]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Pago em">
            <Input type="date" value={paidAt} max={today} onChange={(e) => setPaidAt(e.target.value)} />
          </Field>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground/80">Validade</p>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Validade">
            {validity.map((v) => (
              <button
                key={v.months}
                type="button"
                role="radio"
                aria-checked={effectiveMonths === v.months}
                onClick={() => setMonths(v.months)}
                className={cx(
                  "h-9 rounded-full border px-3.5 text-sm font-medium transition-colors",
                  effectiveMonths === v.months ? "border-primary bg-primary/10 text-primary" : "border-input bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {v.label}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {expiry ? `Vale até ${fmt(`${expiry}T00:00:00`, "dd/MM/yyyy")}.` : "Não vence."}
          </p>
        </div>
        <p className="rounded-xl bg-muted/70 px-3.5 py-3 text-xs text-muted-foreground">
          {mode === "servico"
            ? `Entra no Financeiro e em Notas fiscais no dia do pagamento, numa nota só. Quando ela agendar, ${totalQty > 1 ? "os serviços pagos entram sozinhos e saem pagos" : "o horário já sai pago"}.`
            : "Entra no Financeiro e em Notas fiscais no dia do pagamento. Quando ela agendar, o painel oferece usar o crédito (sem nota nova)."}
        </p>
      </div>
      {error && <p className="mt-4 rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
    </Sheet>
  );
}
