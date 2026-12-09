import { useEffect, useState } from "react";
import { addMonths, format, parseISO } from "date-fns";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/Toast";
import { Button, Field, Input, Segmented, Select, cx } from "../components/ui";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { brl, fmt, toDateInput } from "../lib/format";
import { run, supabase } from "../lib/supabase";
import { PAYMENT_LABEL, type ClientPackage } from "../lib/types";

type Method = ClientPackage["payment_method"];
const METHODS: Method[] = ["pix", "credito", "debito", "dinheiro"];
const VALIDITY = [
  { months: 3, label: "3 meses" },
  { months: 6, label: "6 meses" },
  { months: 12, label: "1 ano" },
  { months: 0, label: "Sem" },
];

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
  const [clients, setClients] = useState<{ id: string; name: string }[]>([]);
  const [clientId, setClientId] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [sessions, setSessions] = useState("1");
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
    setServiceId("");
    setSessions("1");
    setAmount("");
    setAmountTouched(false);
    setMethod("pix");
    setPaidAt(toDateInput(new Date()));
    setMonths(6);
    setError(null);
    if (!client) {
      run(supabase.from("clients").select("id, name").order("name"))
        .then((rows) => setClients(rows as { id: string; name: string }[]))
        .catch((err) => setError(friendlyError(err)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, client?.id]);

  const service = services.find((s) => s.id === serviceId);
  const sessionsNum = Number(sessions);
  const amountNum = Number(amount.replace(",", "."));
  // Crédito sempre tem validade (o vale precisa de uma data)
  const validity = mode === "valor" ? VALIDITY.filter((v) => v.months > 0) : VALIDITY;
  const effectiveMonths = mode === "valor" && months === 0 ? 12 : months;
  const expiry = expiryFrom(paidAt || today, effectiveMonths);

  // Valor sugerido: preço do serviço × sessões (até a pessoa digitar outro)
  useEffect(() => {
    if (mode === "servico" && !amountTouched && service && sessionsNum > 0) setAmount(String(Number(service.price) * sessionsNum));
  }, [mode, service, sessionsNum, amountTouched]);

  async function save() {
    setError(null);
    const who = client ?? clients.find((c) => c.id === clientId);
    if (!who) return setError("Escolha a cliente.");
    if (mode === "servico" && !service) return setError("Escolha o serviço.");
    if (mode === "servico" && (!Number.isInteger(sessionsNum) || sessionsNum < 1 || sessionsNum > 100)) return setError("Número de sessões inválido.");
    if (Number.isNaN(amountNum) || amountNum <= 0) return setError("Informe o valor pago.");
    if (!paidAt || paidAt > today) return setError("A data do pagamento não pode ser no futuro.");

    setSaving(true);
    try {
      if (mode === "servico") {
        await run(
          supabase.from("client_packages").insert({
            client_id: who.id,
            service_id: service!.id,
            service_name: service!.name,
            sessions: sessionsNum,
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
          <Field label="Cliente">
            <Select value={clientId} onChange={(e) => setClientId(e.target.value)}>
              <option value="">Escolha a cliente</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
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
              { value: "servico", label: "Um serviço" },
              { value: "valor", label: "Um valor (crédito)" },
            ]}
          />
        </div>
        {mode === "servico" && (
          <div className="grid grid-cols-[1fr_6rem] gap-3">
            <Field label="Serviço">
              <Select value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
                <option value="">Escolha o serviço</option>
                {services
                  .filter((s) => s.active)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} · {brl(s.price)}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field label="Sessões">
              <Input inputMode="numeric" value={sessions} onChange={(e) => setSessions(e.target.value.replace(/\D/g, ""))} />
            </Field>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Valor pago (R$)" className="col-span-2 sm:col-span-1">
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
            ? "Entra no Financeiro e em Notas fiscais no dia do pagamento. Quando ela agendar este serviço, o horário já sai pago."
            : "Entra no Financeiro e em Notas fiscais no dia do pagamento. Quando ela agendar, o painel oferece usar o crédito (sem nota nova)."}
        </p>
      </div>
      {error && <p className="mt-4 rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
    </Sheet>
  );
}
