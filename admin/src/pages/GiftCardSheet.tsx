import { useEffect, useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import { Sheet } from "../components/Sheet";
import { useConfirm } from "../components/Confirm";
import { useToast } from "../components/Toast";
import { Button, Field, Input, Segmented, Select, Textarea, cx } from "../components/ui";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { brl, fmt, toDateInput } from "../lib/format";
import { run, supabase } from "../lib/supabase";
import { GIFT_VALID_DAYS, PAYMENT_LABEL, type GiftCard, type GiftCardUsage } from "../lib/types";

type Method = GiftCard["payment_method"];
const METHODS: Method[] = ["pix", "credito", "debito", "dinheiro"];
const FREE_VALUE = "Valor livre";

const expiryFrom = (giftDate: string) => format(addDays(parseISO(giftDate), GIFT_VALID_DAYS), "yyyy-MM-dd");

/**
 * Vender (ou editar) um vale-presente. O vale é um saldo em reais: pode ser um ou vários
 * cuidados (o painel soma) ou só um valor. Quem vai receber pode ficar em branco.
 */
export function GiftCardSheet({ open, onClose, onSaved, buyerId, buyerName, gift }: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  buyerId: string;
  buyerName: string;
  gift: GiftCardUsage | null;
}) {
  const { services } = useAppData();
  const toast = useToast();
  const confirm = useConfirm();
  const today = toDateInput(new Date());
  const [recipient, setRecipient] = useState("");
  const [mode, setMode] = useState<"cuidados" | "valor">("cuidados");
  const [picked, setPicked] = useState<string[]>([]);
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [amountTouched, setAmountTouched] = useState(false);
  const [giftDate, setGiftDate] = useState(today);
  const [paidAt, setPaidAt] = useState(today);
  const [method, setMethod] = useState<Method>("pix");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (gift) {
      setRecipient(gift.recipient_name ?? "");
      const free = gift.description === FREE_VALUE;
      setMode(free ? "valor" : "cuidados");
      setPicked([]);
      setDescription(free ? "" : gift.description);
      setAmount(String(gift.amount));
      setAmountTouched(true);
      setGiftDate(gift.gift_date);
      setPaidAt(gift.paid_at);
      setMethod(gift.payment_method);
      setNotes(gift.notes ?? "");
    } else {
      setRecipient("");
      setMode("cuidados");
      setPicked([]);
      setDescription("");
      setAmount("");
      setAmountTouched(false);
      setGiftDate(today);
      setPaidAt(today);
      setMethod("pix");
      setNotes("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, gift?.id]);

  const active = services.filter((s) => s.active);
  const pickedServices = picked.map((id) => services.find((s) => s.id === id)).filter((s) => s !== undefined);
  const amountNum = Number(amount.replace(",", "."));
  const expiresAt = giftDate ? expiryFrom(giftDate) : null;
  const committed = gift ? Number(gift.used) + Number(gift.reserved) : 0;

  function toggle(id: string) {
    const next = picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id];
    setPicked(next);
    const chosen = next.map((x) => services.find((s) => s.id === x)).filter((s) => s !== undefined);
    setDescription(chosen.map((s) => s.name).join(" + "));
    if (!amountTouched) setAmount(chosen.length ? String(chosen.reduce((sum, s) => sum + Number(s.price), 0)) : "");
  }

  async function save() {
    setError(null);
    const finalDescription = mode === "valor" ? FREE_VALUE : description.trim();
    if (finalDescription.length < 2) return setError("Escolha pelo menos um cuidado ou mude para “Um valor”.");
    if (Number.isNaN(amountNum) || amountNum <= 0) return setError("Valor inválido.");
    if (gift && amountNum < committed) return setError(`Esse vale já tem ${brl(committed)} usados ou agendados.`);
    if (!paidAt || paidAt > today) return setError("Data do pagamento inválida.");
    if (!giftDate) return setError("Informe a data do presente.");
    const name = recipient.trim().replace(/\s+/g, " ");
    if (name && name.length < 2) return setError("Nome de quem vai receber muito curto.");

    const payload = {
      buyer_id: buyerId,
      recipient_name: name || null,
      description: finalDescription,
      amount: amountNum,
      paid_at: paidAt,
      payment_method: method,
      gift_date: giftDate,
      expires_at: expiresAt,
      notes: notes.trim() || null,
    };
    setSaving(true);
    try {
      if (gift) await run(supabase.from("gift_cards").update(payload).eq("id", gift.id));
      else await run(supabase.from("gift_cards").insert(payload));
      toast(gift ? "Vale atualizado." : "Vale vendido. O valor entrou no Financeiro.");
      onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!gift) return;
    const ok = await confirm({
      title: "Excluir vale-presente?",
      message: (
        <>
          O valor sai do Financeiro.
          {committed > 0 && " Os atendimentos pagos com ele voltam para “A receber”."} Não dá para desfazer.
        </>
      ),
    });
    if (!ok) return;
    setSaving(true);
    try {
      await run(supabase.from("gift_cards").delete().eq("id", gift.id));
      toast("Vale excluído.");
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
      title={gift ? `Vale ${gift.code}` : "Vender vale-presente"}
      footer={
        <div className="flex items-center gap-2">
          {gift && <Button variant="danger" onClick={remove} disabled={saving}>Excluir</Button>}
          <Button className="ml-auto min-w-28" onClick={save} loading={saving}>{gift ? "Salvar" : "Registrar venda"}</Button>
        </div>
      }
    >
      <p className="mb-4 text-sm text-muted-foreground">Comprado por {buyerName}</p>
      <div className="space-y-4">
        <Field label="Para quem é" hint="Pode deixar em branco e preencher quando a pessoa agendar.">
          <Input value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="Ex.: Beatriz Lima" />
        </Field>

        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground/80">O presente</p>
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: "cuidados", label: "Cuidados" },
              { value: "valor", label: "Um valor" },
            ]}
          />
        </div>

        {mode === "cuidados" && (
          <div>
            {gift && picked.length === 0 && description && (
              <p className="mb-2 rounded-xl bg-muted/70 px-3.5 py-2.5 text-sm">{description}</p>
            )}
            <p className="mb-1.5 text-xs text-muted-foreground">
              {gift ? "Toque para trocar os cuidados:" : "Toque nos cuidados do presente (pode marcar vários):"}
            </p>
            <div className="flex flex-wrap gap-2">
              {active.map((s) => {
                const on = picked.includes(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(s.id)}
                    className={cx(
                      "rounded-full border px-3 py-1.5 text-left text-sm transition-colors",
                      on ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card text-foreground hover:bg-muted",
                    )}
                  >
                    {s.name} <span className={on ? "text-primary-foreground/75" : "text-muted-foreground"}>· {brl(s.price)}</span>
                  </button>
                );
              })}
            </div>
            {pickedServices.length > 1 && (
              <p className="mt-2 text-xs text-muted-foreground">
                Soma: {pickedServices.map((s) => brl(s.price)).join(" + ")} = {brl(pickedServices.reduce((sum, s) => sum + Number(s.price), 0))}
              </p>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label="Valor do vale (R$)" hint="É o saldo que a pessoa vai usar.">
            <Input inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setAmountTouched(true); }} />
          </Field>
          <Field label="Data do presente" hint={expiresAt ? `Vale até ${fmt(`${expiresAt}T00:00:00`, "dd/MM/yyyy")}` : undefined}>
            <Input type="date" value={giftDate} onChange={(e) => setGiftDate(e.target.value)} />
          </Field>
          <Field label="Pago em">
            <Input type="date" value={paidAt} max={today} onChange={(e) => setPaidAt(e.target.value)} />
          </Field>
          <Field label="Forma de pagamento">
            <Select value={method} onChange={(e) => setMethod(e.target.value as Method)}>
              {METHODS.map((m) => <option key={m} value={m}>{PAYMENT_LABEL[m]}</option>)}
            </Select>
          </Field>
        </div>

        <Field label="Observações">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: aniversário da mãe" />
        </Field>

        <p className="rounded-xl bg-muted/70 px-3.5 py-3 text-xs text-muted-foreground">
          O valor entra no Financeiro uma vez, na data do pagamento, em “Vale-presente”. Cada atendimento pago com o vale
          desconta do saldo e não gera nova entrada. Vale por {GIFT_VALID_DAYS} dias a partir da data do presente; se sobrar saldo, o dinheiro continua no caixa.
        </p>
      </div>
      {error && <p className="mt-4 rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
    </Sheet>
  );
}
