import { useEffect, useState } from "react";
import { ClientSearch, type ClientSearchOption } from "../components/ClientSearch";
import { CarePicker, PIX, PaymentSection, SaleFooter, ValiditySection, careTotals, toNumber, validityDate, type CareItem, type SalePayment, type Validity } from "../components/SaleForm";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/Toast";
import { Field, Input, Segmented } from "../components/ui";
import { formatServiceCounts } from "../lib/giftCards";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { brl, firstName, toDateInput } from "../lib/format";
import { run, supabase } from "../lib/supabase";

const PERIODS = [3, 6, 12];

/** Crédito precisa de validade: "Sem" vira uma data bem distante */
const FAR_EXPIRY = "2099-12-31";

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
  /** Cuidados pagos e quantas vezes cada um */
  const [items, setItems] = useState<CareItem[]>([]);
  /** Valor digitado no lugar da soma dos cuidados (null: usa a soma) */
  const [customAmount, setCustomAmount] = useState<string | null>(null);
  const [freeAmount, setFreeAmount] = useState("");
  const [payOpen, setPayOpen] = useState(false);
  const [payment, setPayment] = useState<SalePayment>(PIX);
  const [paidAt, setPaidAt] = useState(today);
  const [validity, setValidity] = useState<Validity>({ months: 6 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode("servico");
    setClientId(client?.id ?? "");
    setItems([]);
    setCustomAmount(null);
    setFreeAmount("");
    setPayOpen(false);
    setPayment(PIX);
    setPaidAt(toDateInput(new Date()));
    setValidity({ months: 6 });
    setError(null);
    if (!client) {
      run(supabase.from("clients").select("id, name, whatsapp").order("name"))
        .then((rows) => setClients(rows as ClientSearchOption[]))
        .catch((err) => setError(friendlyError(err)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, client?.id]);

  // Corrigiu alguma coisa: o aviso de erro sai
  useEffect(() => setError(null), [clientId, mode, items, customAmount, freeAmount, payment, paidAt, validity]);

  // Cada repetição é outra visita: só cuidados diferentes contam como "junto com outro"
  const totals = careTotals(items, services, false);
  const { lines: chosen, ids } = totals;
  const amount = mode === "valor" ? toNumber(freeAmount) : customAmount === null ? totals.sum : toNumber(customAmount);
  // Crédito sempre tem validade (o vale precisa de uma data)
  const canBeEndless = mode === "servico";
  const effectiveValidity: Validity = !canBeEndless && "months" in validity && validity.months === 0 ? { months: 12 } : validity;
  const expiry = validityDate(effectiveValidity, paidAt || today);

  async function save() {
    setError(null);
    const who = client ?? clients.find((c) => c.id === clientId);
    if (!who) return setError("Escolha a cliente.");
    if (mode === "servico" && chosen.length === 0) return setError("Escolha pelo menos um cuidado ou mude para “Um valor”.");
    if (Number.isNaN(amount) || amount <= 0) return setError("Informe o valor pago.");
    if (ids.length > 100 && mode === "servico") return setError("São muitos cuidados de uma vez: até 100 por pagamento.");
    if (!paidAt || paidAt > today) {
      setPayOpen(true);
      return setError("A data do pagamento não pode ser no futuro.");
    }
    if (expiry === "") return setError("Informe até quando vale.");
    if (expiry && expiry < paidAt) return setError("A validade não pode ser antes do pagamento.");

    setSaving(true);
    try {
      if (mode === "servico" && chosen.length > 1) {
        // Serviços diferentes: um crédito com os serviços dentro (um pagamento, uma nota)
        await run(
          supabase.from("gift_cards").insert({
            kind: "credito",
            buyer_id: who.id,
            recipient_id: who.id,
            recipient_name: who.name,
            description: formatServiceCounts(ids, services),
            service_ids: ids,
            quantity: ids.length,
            amount,
            paid_at: paidAt,
            payment_method: payment.method,
            payment_detail: payment.detail,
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
            price: amount,
            paid_at: paidAt,
            payment_method: payment.method,
            payment_detail: payment.detail,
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
            amount,
            paid_at: paidAt,
            payment_method: payment.method,
            payment_detail: payment.detail,
            gift_date: paidAt,
            expires_at: expiry,
          }),
        );
      }
      toast(`${brl(amount)} recebidos de ${firstName(who.name)}. Entrou no Financeiro e em Notas fiscais.`);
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
      footer={<SaleFooter error={error} total={amount} action="Registrar pagamento" onSave={save} saving={saving} />}
    >
      <div className="space-y-7">
        <p className="-mb-2 text-sm text-muted-foreground">
          {client && <span className="block text-base text-foreground">{client.name}</span>}
          Ela paga agora e marca depois. No agendamento, o painel já usa esse pagamento.
        </p>
        {!client && (
          <section>
            <h3 className="mb-2 font-medium">Quem pagou?</h3>
            <ClientSearch key={String(open)} clients={clients} value={clientId} onChange={setClientId} />
          </section>
        )}
        <section>
          <h3 className="mb-2 font-medium">O que ela pagou?</h3>
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: "servico", label: "Cuidados" },
              { value: "valor", label: "Um valor" },
            ]}
          />
          <div className="mt-3">
            {mode === "valor" ? (
              <Field label="Valor (R$)" hint="Fica como crédito para ela usar em qualquer cuidado.">
                <Input inputMode="decimal" placeholder="0,00" value={freeAmount} onChange={(e) => setFreeAmount(e.target.value)} />
              </Field>
            ) : (
              <CarePicker totals={totals} services={services} onItems={setItems} customAmount={customAmount} onCustomAmount={setCustomAmount} amountLabel="Valor pago (R$)" />
            )}
          </div>
        </section>
        <PaymentSection open={payOpen} onOpen={() => setPayOpen(true)} payment={payment} onPayment={setPayment} amount={amount} paidAt={paidAt} onPaidAt={setPaidAt} />
        <ValiditySection value={effectiveValidity} onChange={setValidity} paidAt={paidAt || today} periods={canBeEndless ? [...PERIODS, 0] : PERIODS} />
      </div>
    </Sheet>
  );
}
