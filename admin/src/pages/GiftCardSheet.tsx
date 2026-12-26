import { useEffect, useState } from "react";
import { addDays, parseISO } from "date-fns";
import type { ClientSearchOption } from "../components/ClientSearch";
import { NO_PERSON, PersonPicker, samePerson, type Person } from "../components/PersonPicker";
import { CarePicker, NotesField, PIX, PaymentSection, SaleFooter, careTotals, formatDay, longDay, toNumber, type CareItem, type SalePayment } from "../components/SaleForm";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/Toast";
import { Field, Input, Segmented } from "../components/ui";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { brl, firstName, nameKey, toDateInput } from "../lib/format";
import { CREDIT_VALUE, FREE_VALUE, formatServiceCounts, giftIsValue, giftServiceIds } from "../lib/giftCards";
import { run, supabase } from "../lib/supabase";
import { GIFT_VALID_DAYS, type GiftCardUsage } from "../lib/types";

const MAX_TOTAL = 100; // limite do banco

const expiryFrom = (giftDate: string) => formatDay(addDays(parseISO(giftDate), GIFT_VALID_DAYS), "yyyy-MM-dd");
const cleanName = (name: string) => name.trim().replace(/\s+/g, " ");

/**
 * Vender (ou editar) um vale-presente, em três perguntas: o presente, para quem e o pagamento.
 * O vale é um saldo em reais: um ou vários cuidados (o painel soma) ou só um valor.
 * Quem vai receber pode ficar em branco. Sem buyerId (venda pelo Financeiro ou pela lista de vales): pergunta quem comprou.
 * Também edita o crédito de "Receber sem agendar" (kind "credito"), que é sempre da própria cliente.
 */
export function GiftCardSheet({ open, onClose, onSaved, buyerId: fixedBuyerId, buyerName: fixedBuyerName, gift }: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  buyerId?: string | null;
  buyerName?: string | null;
  gift: GiftCardUsage | null;
}) {
  const { services } = useAppData();
  const toast = useToast();
  const today = toDateInput(new Date());
  const credit = gift?.kind === "credito";
  const askBuyer = !gift && !fixedBuyerId;

  const [clients, setClients] = useState<ClientSearchOption[]>([]);
  const [buyer, setBuyer] = useState<Person>(NO_PERSON);
  const [recipient, setRecipient] = useState<Person>(NO_PERSON);
  /** Para distribuir: sem dono, cada agendamento desconta, de quem for */
  const [shared, setShared] = useState(false);
  const [mode, setMode] = useState<"cuidados" | "valor">("cuidados");
  /** Cuidados e quantas vezes cada um (2× Massagem + 3× Head Spa) */
  const [items, setItems] = useState<CareItem[]>([]);
  /** Valor digitado no lugar da soma dos cuidados (null: usa a soma) */
  const [customAmount, setCustomAmount] = useState<string | null>(null);
  const [freeAmount, setFreeAmount] = useState("");
  const [payOpen, setPayOpen] = useState(false);
  const [payment, setPayment] = useState<SalePayment>(PIX);
  const [paidAt, setPaidAt] = useState(today);
  const [giftDate, setGiftDate] = useState(today);
  /** Só na edição: a validade muda direto (prorrogar) */
  const [validUntil, setValidUntil] = useState("");
  const [notes, setNotes] = useState("");
  const [notesOpen, setNotesOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setBuyer(NO_PERSON);
    run(supabase.from("clients").select("id, name, whatsapp").order("name"))
      .then((rows) => setClients((rows ?? []) as ClientSearchOption[]))
      .catch(() => setClients([]));

    const counts = new Map<string, number>();
    for (const id of gift ? giftServiceIds(gift, services) : []) counts.set(id, (counts.get(id) ?? 0) + 1);
    setItems([...counts].map(([id, qty]) => ({ id, qty })));
    // Vale antigo só com o nome digitado: aparece na busca para escolher a cliente
    setRecipient({ ...NO_PERSON, id: gift?.recipient_id ?? null, query: gift?.recipient_id ? "" : gift?.recipient_name ?? "" });
    setShared(gift?.shared ?? false);
    setMode(gift && giftIsValue(gift) ? "valor" : "cuidados");
    setCustomAmount(gift ? String(gift.amount) : null);
    setFreeAmount(gift ? String(gift.amount) : "");
    setPayOpen(Boolean(gift));
    setPayment(gift ? { method: gift.payment_method, detail: gift.payment_detail ?? null } : PIX);
    setPaidAt(gift?.paid_at ?? today);
    setGiftDate(gift?.gift_date ?? today);
    setValidUntil(gift?.expires_at ?? "");
    setNotes(gift?.notes ?? "");
    setNotesOpen(Boolean(gift?.notes));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, gift?.id]);

  // Corrigiu alguma coisa: o aviso de erro sai
  useEffect(() => setError(null), [buyer, recipient, shared, mode, items, customAmount, freeAmount, payment, paidAt, giftDate, validUntil]);

  const totals = careTotals(items, services, true);
  const { ids, sum } = totals;
  const amount = mode === "valor" ? toNumber(freeAmount) : customAmount === null ? sum : toNumber(customAmount);
  const committed = gift ? Number(gift.used) + Number(gift.reserved) : 0;
  const expiresAt = gift ? validUntil : expiryFrom(giftDate);

  const buyerClient = buyer.id ? clients.find((c) => c.id === buyer.id) : undefined;
  const buyerId = gift?.buyer_id ?? fixedBuyerId ?? buyerClient?.id ?? null;
  const buyerName = gift?.buyer_name ?? fixedBuyerName ?? "";
  const recipientClient = recipient.id ? clients.find((c) => c.id === recipient.id) : undefined;

  /** Erro em um campo do pagamento: abre a seção para ele ficar à vista */
  function payError(message: string) {
    setPayOpen(true);
    setError(message);
  }

  async function save() {
    setError(null);
    const newBuyer = askBuyer && buyer.mode === "new";
    if (askBuyer) {
      const same = samePerson(buyer, clients);
      if (same) return setError(`${same.client.name} já está cadastrada com esse ${same.by}. Use a cliente existente.`);
      if (newBuyer && cleanName(buyer.newName).length < 2) return setError("Digite o nome de quem está comprando.");
      if (!newBuyer && !buyerClient) return setError("Escolha quem está comprando ou cadastre uma nova cliente.");
    }
    // Vale antigo com cuidado que não existe mais no cadastro: fica a descrição dele
    const oldDescription = gift && !giftIsValue(gift) && !giftServiceIds(gift, services).length ? gift.description : "";
    const description = mode === "valor" ? (credit ? CREDIT_VALUE : FREE_VALUE) : ids.length ? formatServiceCounts(ids, services) : oldDescription;
    if (!description) return setError("Escolha pelo menos um cuidado ou mude para “Um valor”.");
    if (description.length > 300) return setError("São cuidados demais em um vale só. Divida em dois vales.");
    if (ids.length > MAX_TOTAL && mode === "cuidados") return setError(`Um vale pode ter até ${MAX_TOTAL} cuidados.`);
    if (Number.isNaN(amount) || amount <= 0) return setError("Informe o valor do vale.");
    if (gift && amount < committed) return setError(`Esse vale já tem ${brl(committed)} usados ou agendados.`);

    const newRecipient = !credit && !shared && recipient.mode === "new";
    const typed = cleanName(newRecipient ? recipient.newName : recipient.query);
    if (!credit && !shared) {
      const same = samePerson(recipient, clients);
      if (same) return setError(`${same.client.name} já está cadastrada com esse ${same.by}. Use a cliente existente.`);
      if (newRecipient && typed.length < 2) return setError("Digite o nome de quem vai ganhar.");
      if (!recipientClient && typed.length === 1) return setError("Nome de quem vai ganhar muito curto.");
      if (newBuyer && newRecipient && nameKey(buyer.newName) === nameKey(typed)) return setError("Quem compra e quem ganha estão com o mesmo nome.");
    }
    if (!paidAt || paidAt > today) return payError("A data do pagamento não pode ser no futuro.");
    if (!gift && !giftDate) return payError("Informe a data do presente.");
    if (!expiresAt) return payError("Informe até quando vale.");
    if (gift && expiresAt < gift.gift_date) return payError(`A validade não pode ser antes de ${longDay(gift.gift_date)}, a data do presente.`);

    setSaving(true);
    const created: string[] = [];
    const register = async (name: string, whatsapp: string) => {
      const row = (await run(supabase.from("clients").insert({ name, whatsapp: whatsapp.replace(/\D/g, "") || null }).select("id").single())) as { id: string };
      created.push(row.id);
      return row.id;
    };
    try {
      const finalBuyerId = newBuyer ? await register(cleanName(buyer.newName), buyer.newWhatsapp) : buyerId;
      const who = credit
        ? { recipient_id: gift.recipient_id, recipient_name: gift.recipient_name, shared: false }
        : {
            recipient_id: shared ? null : newRecipient ? await register(typed, recipient.newWhatsapp) : recipient.id,
            recipient_name: shared ? null : recipientClient?.name ?? (recipient.id ? gift?.recipient_name ?? null : typed || null),
            shared,
          };
      const payload = {
        ...who,
        buyer_id: finalBuyerId,
        description,
        service_ids: mode === "valor" ? null : ids.length ? ids : gift?.service_ids ?? null,
        quantity: mode === "valor" ? 1 : Math.max(1, ids.length || (gift?.service_ids?.length ?? 1)),
        amount,
        paid_at: paidAt,
        payment_method: payment.method,
        payment_detail: payment.detail,
        gift_date: giftDate,
        expires_at: expiresAt,
        notes: notes.trim() || null,
      };
      if (gift) await run(supabase.from("gift_cards").update(payload).eq("id", gift.id));
      else await run(supabase.from("gift_cards").insert(payload));
      toast(
        [
          gift ? (credit ? "Crédito atualizado." : "Vale atualizado.") : "Vale vendido. O valor entrou no Financeiro.",
          newBuyer && `${firstName(buyer.newName.trim())} foi cadastrada.`,
          newRecipient && `${firstName(typed)} foi cadastrada.`,
        ].filter(Boolean).join(" "),
      );
      onSaved();
      onClose();
    } catch (err) {
      // Não deixa cadastro solto se a venda não entrou
      for (const id of created) await supabase.from("clients").delete().eq("id", id);
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={!gift ? "Vender vale-presente" : credit ? "Editar crédito" : "Editar vale"}
      footer={
        <SaleFooter error={error} total={amount} action={gift ? "Salvar" : "Registrar venda"} onSave={save} saving={saving} />
      }
    >
      <div className="space-y-7">
        {askBuyer ? (
          <PersonPicker title="Quem está comprando?" clients={clients} value={buyer} onChange={setBuyer} />
        ) : (
          <p className="-mb-3 text-sm text-muted-foreground">
            {gift ? (credit ? "Crédito de" : "Comprado por") : "Quem compra:"} <span className="text-foreground">{buyerName}</span>
          </p>
        )}

        <section>
          <h3 className="mb-2 font-medium">{credit ? "Para que é o crédito?" : gift ? "O presente" : "O que ela vai dar?"}</h3>
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: "cuidados", label: "Cuidados" },
              { value: "valor", label: "Um valor" },
            ]}
          />
          {mode === "valor" ? (
            <Field label="Valor (R$)" className="mt-3">
              <Input inputMode="decimal" placeholder="0,00" value={freeAmount} onChange={(e) => setFreeAmount(e.target.value)} />
            </Field>
          ) : (
            <div className="mt-3">
              {gift && ids.length === 0 && !giftIsValue(gift) && <p className="mb-2 rounded-xl bg-muted/70 px-3.5 py-2.5 text-sm">{gift.description}</p>}
              <CarePicker
                totals={totals}
                services={services}
                onItems={setItems}
                customAmount={customAmount}
                onCustomAmount={setCustomAmount}
                amountLabel={credit ? "Valor do crédito (R$)" : "Valor do vale (R$)"}
                keepAmount={Boolean(gift)}
              />
            </div>
          )}
        </section>

        {!credit &&
          (shared ? (
            <section>
              <h3 className="mb-2 font-medium">Para quem?</h3>
              <div className="rounded-xl border border-input bg-card px-3.5 py-2.5">
                <p className="font-medium">Várias pessoas</p>
                <p className="text-sm text-muted-foreground">Cada atendimento desconta do vale, de quem for. No agendamento, escolha “Usar vale”.</p>
              </div>
              <button type="button" onClick={() => setShared(false)} className="mt-1 h-10 text-sm font-medium text-primary">
                É para uma pessoa só
              </button>
            </section>
          ) : (
            <div>
              <PersonPicker
                title="Para quem?"
                clients={clients}
                value={recipient}
                onChange={setRecipient}
                excludeId={buyerId}
                hint="Pode deixar em branco e escolher quando a pessoa agendar."
              />
              <button type="button" onClick={() => setShared(true)} className="mt-1 h-10 text-sm font-medium text-primary">
                É para várias pessoas
              </button>
            </div>
          ))}

        <div className="space-y-2">
          <PaymentSection
            open={payOpen}
            onOpen={() => setPayOpen(true)}
            payment={payment}
            onPayment={setPayment}
            amount={amount}
            paidAt={paidAt}
            onPaidAt={setPaidAt}
            detail={`Vale até ${longDay(expiresAt)}`}
          >
            {gift ? (
              <Field label="Vale até" className="col-span-2">
                <Input type="date" value={validUntil} min={gift.gift_date} onChange={(e) => setValidUntil(e.target.value)} />
              </Field>
            ) : (
              <Field label="Data do presente" className="col-span-2" hint={expiresAt ? `Vale por ${GIFT_VALID_DAYS} dias a partir dela: até ${longDay(expiresAt)}.` : undefined}>
                <Input type="date" value={giftDate} onChange={(e) => setGiftDate(e.target.value)} />
              </Field>
            )}
          </PaymentSection>
          <NotesField open={notesOpen} onOpen={() => setNotesOpen(true)} value={notes} onChange={setNotes} placeholder="Ex.: aniversário da mãe" />
        </div>
      </div>
    </Sheet>
  );
}
