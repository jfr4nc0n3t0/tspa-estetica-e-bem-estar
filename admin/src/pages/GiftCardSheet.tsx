import { useEffect, useMemo, useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import { Sheet } from "../components/Sheet";
import { useConfirm } from "../components/Confirm";
import { useToast } from "../components/Toast";
import { Button, Field, Input, Segmented, Select, Textarea, cx } from "../components/ui";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { UserRound, X } from "lucide-react";
import { useLocation } from "wouter";
import { brl, fmt, nameKey, normalize, phone, phoneKey, toDateInput } from "../lib/format";
import { formatServiceCounts } from "../lib/giftCards";
import { run, supabase } from "../lib/supabase";
import { GIFT_VALID_DAYS, PAYMENT_LABEL, comboTotal, type GiftCard, type GiftCardUsage } from "../lib/types";

type Method = GiftCard["payment_method"];
const METHODS: Method[] = ["pix", "credito", "debito", "dinheiro"];
const FREE_VALUE = "Valor livre";
const MAX_EACH = 50;

type RecipientOption = { id: string; name: string; whatsapp: string | null };

const expiryFrom = (giftDate: string) => format(addDays(parseISO(giftDate), GIFT_VALID_DAYS), "yyyy-MM-dd");

/**
 * Vender (ou editar) um vale-presente. O vale é um saldo em reais: pode ser um ou vários
 * cuidados (o painel soma) ou só um valor. Quem vai receber pode ficar em branco.
 * Sem buyerId (venda pelo Financeiro ou pela lista de vales): pergunta quem comprou.
 */
export function GiftCardSheet({ open, onClose, onSaved, buyerId: fixedBuyerId, buyerName: fixedBuyerName, gift }: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  buyerId?: string | null;
  buyerName?: string | null;
  gift: GiftCardUsage | null;
}) {
  const [, navigate] = useLocation();
  // Quem comprou: já definido (ficha da cliente / vale existente) ou escolhido aqui
  const askBuyer = !gift && !fixedBuyerId;
  const [buyerMode, setBuyerMode] = useState<"existing" | "new">("existing");
  const [buyerPick, setBuyerPick] = useState<string | null>(null);
  const [buyerQuery, setBuyerQuery] = useState("");
  const [buyerNewName, setBuyerNewName] = useState("");
  const [buyerNewWhatsapp, setBuyerNewWhatsapp] = useState("");
  const { services } = useAppData();
  const toast = useToast();
  const confirm = useConfirm();
  const today = toDateInput(new Date());
  // Para quem é: cliente cadastrada (busca) ou nova (cadastra ao salvar), como na Agenda
  const [clients, setClients] = useState<RecipientOption[]>([]);
  const [recipientMode, setRecipientMode] = useState<"existing" | "new">("existing");
  const [recipientId, setRecipientId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [newName, setNewName] = useState("");
  const [newWhatsapp, setNewWhatsapp] = useState("");
  const [mode, setMode] = useState<"cuidados" | "valor">("cuidados");
  const [picked, setPicked] = useState<string[]>([]);
  // Quantidade de cada cuidado (2× Massagem + 3× Head Spa)
  const [counts, setCounts] = useState<Record<string, number>>({});
  // Uma pessoa (presente para alguém) ou para distribuir (sem dono: cada agendamento desconta, de quem for)
  const [shared, setShared] = useState(false);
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
    setRecipientMode("existing");
    setNewName("");
    setNewWhatsapp("");
    setBuyerMode("existing");
    setBuyerPick(null);
    setBuyerQuery("");
    setBuyerNewName("");
    setBuyerNewWhatsapp("");
    run(supabase.from("clients").select("id, name, whatsapp").order("name"))
      .then((rows) => setClients((rows ?? []) as RecipientOption[]))
      .catch(() => setClients([]));
    if (gift) {
      setRecipientId(gift.recipient_id);
      // Vale antigo só com o nome digitado: aparece na busca para escolher a cliente
      setQuery(gift.recipient_id ? "" : gift.recipient_name ?? "");
      const free = gift.description === FREE_VALUE;
      setMode(free ? "valor" : "cuidados");
      // Cuidados guardados no vale: já marcados, com a quantidade de cada
      const stored = (gift.service_ids ?? []).filter((id) => services.some((s) => s.id === id));
      const c: Record<string, number> = {};
      for (const id of stored) c[id] = (c[id] ?? 0) + 1;
      setPicked([...new Set(stored)]);
      setCounts(c);
      setShared(gift.shared ?? false);
      setDescription(free ? "" : gift.description);
      setAmount(String(gift.amount));
      setAmountTouched(true);
      setGiftDate(gift.gift_date);
      setPaidAt(gift.paid_at);
      setMethod(gift.payment_method);
      setNotes(gift.notes ?? "");
    } else {
      setRecipientId(null);
      setQuery("");
      setMode("cuidados");
      setPicked([]);
      setCounts({});
      setShared(false);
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

  const buyerSelected = buyerPick ? clients.find((c) => c.id === buyerPick) : undefined;
  const buyerId = gift?.buyer_id ?? fixedBuyerId ?? buyerSelected?.id ?? null;
  const buyerName = gift?.buyer_name ?? fixedBuyerName ?? buyerSelected?.name ?? (buyerMode === "new" ? buyerNewName.trim() : "");
  const buyerMatches = useMemo(() => {
    const q = normalize(buyerQuery.trim());
    if (!askBuyer || !q) return [];
    return clients.filter((c) => normalize(c.name).includes(q) || (c.whatsapp ?? "").includes(q)).slice(0, 6);
  }, [askBuyer, clients, buyerQuery]);
  const buyerNewMatch = useMemo(() => {
    if (!askBuyer || buyerMode !== "new") return null;
    const pk = phoneKey(buyerNewWhatsapp);
    const nk = nameKey(buyerNewName);
    const byPhone = pk.length >= 10 ? clients.find((c) => c.whatsapp && phoneKey(c.whatsapp) === pk) : undefined;
    const byName = nk.length >= 2 ? clients.find((c) => nameKey(c.name) === nk) : undefined;
    return byPhone ? { client: byPhone, by: "whatsapp" as const } : byName ? { client: byName, by: "nome" as const } : null;
  }, [askBuyer, buyerMode, clients, buyerNewName, buyerNewWhatsapp]);

  const selected = recipientId ? clients.find((c) => c.id === recipientId) : undefined;
  const matches = useMemo(() => {
    const q = normalize(query.trim());
    if (!q) return [];
    return clients.filter((c) => c.id !== buyerId && (normalize(c.name).includes(q) || (c.whatsapp ?? "").includes(q))).slice(0, 6);
  }, [clients, query, buyerId]);
  /** Nova cliente com o mesmo WhatsApp ou nome de uma já cadastrada */
  const newMatch = useMemo(() => {
    if (recipientMode !== "new") return null;
    const pk = phoneKey(newWhatsapp);
    const nk = nameKey(newName);
    const byPhone = pk.length >= 10 ? clients.find((c) => c.whatsapp && phoneKey(c.whatsapp) === pk) : undefined;
    const byName = nk.length >= 2 ? clients.find((c) => nameKey(c.name) === nk) : undefined;
    return byPhone ? { client: byPhone, by: "whatsapp" as const } : byName ? { client: byName, by: "nome" as const } : null;
  }, [recipientMode, clients, newName, newWhatsapp]);

  const active = services.filter((s) => s.active);
  const pickedServices = picked.map((id) => services.find((s) => s.id === id)).filter((s) => s !== undefined);
  /** Cuidados com a repetição (o id uma vez por unidade), como o banco guarda */
  const expandIds = (list: string[], c: Record<string, number>) => list.flatMap((id) => Array.from({ length: c[id] ?? 1 }, () => id));
  const expandedIds = expandIds(picked, counts);
  const expandedServices = expandedIds.map((id) => services.find((s) => s.id === id)).filter((s) => s !== undefined);
  const amountNum = Number(amount.replace(",", "."));
  const expiresAt = giftDate ? expiryFrom(giftDate) : null;
  const committed = gift ? Number(gift.used) + Number(gift.reserved) : 0;

  function refresh(nextPicked: string[], nextCounts: Record<string, number>) {
    const ids = expandIds(nextPicked, nextCounts);
    const chosen = ids.map((x) => services.find((s) => s.id === x)).filter((s) => s !== undefined);
    setDescription(formatServiceCounts(ids, services));
    if (!amountTouched) setAmount(chosen.length ? String(comboTotal(chosen)) : "");
  }

  function toggle(id: string) {
    const next = picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id];
    const nextCounts = { ...counts, [id]: 1 };
    setPicked(next);
    setCounts(nextCounts);
    refresh(next, nextCounts);
  }

  function setCount(id: string, n: number) {
    const nextCounts = { ...counts, [id]: Math.max(1, Math.min(MAX_EACH, n)) };
    setCounts(nextCounts);
    refresh(picked, nextCounts);
  }

  async function save() {
    setError(null);
    if (askBuyer) {
      if (buyerMode === "existing" && !buyerSelected) return setError("Escolha quem comprou ou cadastre uma nova cliente.");
      if (buyerMode === "new" && buyerNewName.trim().length < 2) return setError("Digite o nome de quem comprou.");
      if (buyerNewMatch) return setError(`${buyerNewMatch.client.name} já está cadastrada com esse ${buyerNewMatch.by === "whatsapp" ? "WhatsApp" : "nome"}. Use a cliente existente.`);
    }
    const finalDescription = mode === "valor" ? FREE_VALUE : description.trim();
    if (finalDescription.length < 2) return setError("Escolha pelo menos um cuidado ou mude para “Um valor”.");
    if (Number.isNaN(amountNum) || amountNum <= 0) return setError("Valor inválido.");
    if (gift && amountNum < committed) return setError(`Esse vale já tem ${brl(committed)} usados ou agendados.`);
    if (!paidAt || paidAt > today) return setError("Data do pagamento inválida.");
    if (!giftDate) return setError("Informe a data do presente.");
    const typed = shared ? "" : (recipientMode === "new" ? newName : query).trim().replace(/\s+/g, " ");
    if (shared) {
      // Para distribuir: sem dono
    } else if (recipientMode === "new") {
      if (typed.length < 2) return setError("Digite o nome de quem vai receber.");
      if (newMatch) return setError(`${newMatch.client.name} já está cadastrada com esse ${newMatch.by === "whatsapp" ? "WhatsApp" : "nome"}. Use a cliente existente.`);
    } else if (!selected && typed && typed.length < 2) {
      return setError("Nome de quem vai receber muito curto.");
    }

    if (!shared && askBuyer && buyerMode === "new" && recipientMode === "new" && nameKey(buyerNewName) === nameKey(newName)) {
      return setError("Quem comprou e quem recebe estão com o mesmo nome.");
    }
    const payload = {
      buyer_id: buyerId as string,
      recipient_id: shared ? null : selected?.id ?? null,
      recipient_name: shared ? null : selected?.name ?? (typed || null),
      shared,
      description: finalDescription,
      service_ids: mode === "valor" ? null : expandedIds.length ? expandedIds : gift?.service_ids ?? null,
      quantity: mode === "valor" ? 1 : Math.max(1, expandedIds.length || (gift?.service_ids?.length ?? 1)),
      amount: amountNum,
      paid_at: paidAt,
      payment_method: method,
      gift_date: giftDate,
      expires_at: expiresAt,
      notes: notes.trim() || null,
    };
    setSaving(true);
    let createdId: string | null = null;
    let createdBuyerId: string | null = null;
    try {
      if (askBuyer && buyerMode === "new") {
        const created = (await run(
          supabase
            .from("clients")
            .insert({ name: buyerNewName.trim().replace(/\s+/g, " "), whatsapp: buyerNewWhatsapp.replace(/\D/g, "") || null })
            .select("id")
            .single(),
        )) as { id: string };
        createdBuyerId = created.id;
        payload.buyer_id = created.id;
      }
      if (!shared && recipientMode === "new") {
        const created = (await run(
          supabase.from("clients").insert({ name: typed, whatsapp: newWhatsapp.replace(/\D/g, "") || null }).select("id").single(),
        )) as { id: string };
        createdId = created.id;
        payload.recipient_id = created.id;
      }
      if (gift) await run(supabase.from("gift_cards").update(payload).eq("id", gift.id));
      else await run(supabase.from("gift_cards").insert(payload));
      toast(
        (gift ? "Vale atualizado." : "Vale vendido. O valor entrou no Financeiro.") +
          (createdBuyerId ? ` ${buyerNewName.trim().split(" ")[0]} foi cadastrada.` : "") +
          (createdId ? ` ${typed.split(" ")[0]} foi cadastrada.` : ""),
      );
      onSaved();
      onClose();
    } catch (err) {
      if (createdId) await supabase.from("clients").delete().eq("id", createdId);
      if (createdBuyerId) await supabase.from("clients").delete().eq("id", createdBuyerId);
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
      {askBuyer ? (
        <div className="mb-4">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-sm font-medium text-foreground/80">Quem comprou</span>
            <button
              type="button"
              className="text-sm font-medium text-primary"
              onClick={() => {
                if (buyerMode === "existing") {
                  setBuyerMode("new");
                  setBuyerPick(null);
                  if (buyerQuery.trim()) setBuyerNewName(buyerQuery.trim());
                } else {
                  setBuyerMode("existing");
                }
              }}
            >
              {buyerMode === "existing" ? "+ Nova cliente" : "Escolher existente"}
            </button>
          </div>
          {buyerMode === "new" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Input placeholder="Nome" value={buyerNewName} onChange={(e) => setBuyerNewName(e.target.value)} />
              <Input placeholder="WhatsApp com DDD (opcional)" inputMode="tel" value={buyerNewWhatsapp} onChange={(e) => setBuyerNewWhatsapp(e.target.value)} />
              {buyerNewMatch && (
                <p className="rounded-xl bg-ochre/10 px-3.5 py-2.5 text-sm sm:col-span-2" role="status">
                  {buyerNewMatch.by === "whatsapp" ? "Esse WhatsApp já é de " : "Já existe uma cliente chamada "}
                  <strong>{buyerNewMatch.client.name}</strong>.{" "}
                  <button
                    type="button"
                    className="font-medium text-primary underline-offset-2 hover:underline"
                    onClick={() => { setBuyerMode("existing"); setBuyerPick(buyerNewMatch.client.id); }}
                  >
                    Usar esta cliente
                  </button>
                </p>
              )}
              <p className="text-xs text-muted-foreground sm:col-span-2">Ela é cadastrada em Clientes ao registrar a venda.</p>
            </div>
          ) : buyerSelected ? (
            <div className="flex items-center justify-between rounded-xl border border-input bg-card px-3.5 py-2.5">
              <div>
                <p className="font-medium">{buyerSelected.name}</p>
                {buyerSelected.whatsapp && <p className="text-sm text-muted-foreground">{phone(buyerSelected.whatsapp)}</p>}
              </div>
              <button type="button" onClick={() => { setBuyerPick(null); setBuyerQuery(""); }} aria-label="Trocar quem comprou" className="grid h-8 w-8 place-items-center rounded-full hover:bg-muted">
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="relative">
              <Input placeholder="Buscar por nome ou WhatsApp" value={buyerQuery} onChange={(e) => setBuyerQuery(e.target.value)} autoComplete="off" aria-label="Buscar quem comprou" />
              {buyerMatches.length > 0 && (
                <ul className="absolute inset-x-0 top-12 z-20 overflow-hidden rounded-xl border border-border bg-card shadow-lg">
                  {buyerMatches.map((c) => (
                    <li key={c.id}>
                      <button type="button" className="w-full px-3.5 py-2.5 text-left hover:bg-muted" onClick={() => { setBuyerPick(c.id); setBuyerQuery(""); }}>
                        <span className="font-medium">{c.name}</span>
                        {c.whatsapp && <span className="ml-2 text-sm text-muted-foreground">{phone(c.whatsapp)}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {buyerQuery.trim() && buyerMatches.length === 0 && (
                <p className="mt-1.5 text-sm text-muted-foreground">
                  Nenhuma cliente encontrada.{" "}
                  <button type="button" className="font-medium text-primary" onClick={() => { setBuyerMode("new"); setBuyerNewName(buyerQuery.trim()); }}>
                    Cadastrar “{buyerQuery.trim()}”
                  </button>
                </p>
              )}
            </div>
          )}
        </div>
      ) : (
        <p className="mb-4 text-sm text-muted-foreground">Comprado por {buyerName}</p>
      )}
      {gift && (
        <div className="mb-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => { onClose(); navigate(`/clientes?cliente=${gift.buyer_id}`); }}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-input bg-card px-3.5 text-sm font-medium hover:bg-muted"
          >
            <UserRound className="h-4 w-4" /> Ficha de {gift.buyer_name.split(" ")[0]}
          </button>
          {gift.recipient_id && gift.recipient_id !== gift.buyer_id && (
            <button
              type="button"
              onClick={() => { onClose(); navigate(`/clientes?cliente=${gift.recipient_id}`); }}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-input bg-card px-3.5 text-sm font-medium hover:bg-muted"
            >
              <UserRound className="h-4 w-4" /> Ficha de {(gift.recipient_name ?? "quem recebeu").split(" ")[0]}
            </button>
          )}
        </div>
      )}
      <div className="space-y-4">
        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground/80">Quem vai usar</p>
          <Segmented
            value={shared ? "distribuir" : "pessoa"}
            onChange={(v) => setShared(v === "distribuir")}
            options={[
              { value: "pessoa", label: "Uma pessoa" },
              { value: "distribuir", label: "Para distribuir" },
            ]}
          />
          {shared && (
            <p className="mt-1.5 text-xs text-muted-foreground">
              Compra de cuidados para dar a várias pessoas. No agendamento de qualquer cliente, escolha o vale em “Usar vale”: cada atendimento desconta o que foi feito.
            </p>
          )}
        </div>

        {!shared && (
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-sm font-medium text-foreground/80">Para quem é</span>
            <button
              type="button"
              className="text-sm font-medium text-primary"
              onClick={() => {
                if (recipientMode === "existing") {
                  setRecipientMode("new");
                  setRecipientId(null);
                  if (query.trim()) setNewName(query.trim());
                } else {
                  setRecipientMode("existing");
                }
              }}
            >
              {recipientMode === "existing" ? "+ Nova cliente" : "Escolher existente"}
            </button>
          </div>
          {recipientMode === "new" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Input placeholder="Nome" value={newName} onChange={(e) => setNewName(e.target.value)} />
              <Input placeholder="WhatsApp com DDD (opcional)" inputMode="tel" value={newWhatsapp} onChange={(e) => setNewWhatsapp(e.target.value)} />
              {newMatch && (
                <p className="rounded-xl bg-ochre/10 px-3.5 py-2.5 text-sm sm:col-span-2" role="status">
                  {newMatch.by === "whatsapp" ? "Esse WhatsApp já é de " : "Já existe uma cliente chamada "}
                  <strong>{newMatch.client.name}</strong>.{" "}
                  <button
                    type="button"
                    className="font-medium text-primary underline-offset-2 hover:underline"
                    onClick={() => { setRecipientMode("existing"); setRecipientId(newMatch.client.id); }}
                  >
                    Usar esta cliente
                  </button>
                </p>
              )}
              <p className="text-xs text-muted-foreground sm:col-span-2">Ela é cadastrada em Clientes ao registrar a venda.</p>
            </div>
          ) : selected ? (
            <div className="flex items-center justify-between rounded-xl border border-input bg-card px-3.5 py-2.5">
              <div>
                <p className="font-medium">{selected.name}</p>
                {selected.whatsapp && <p className="text-sm text-muted-foreground">{phone(selected.whatsapp)}</p>}
              </div>
              <button type="button" onClick={() => { setRecipientId(null); setQuery(""); }} aria-label="Trocar quem recebe" className="grid h-8 w-8 place-items-center rounded-full hover:bg-muted">
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="relative">
              <Input placeholder="Buscar por nome ou WhatsApp" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
              {matches.length > 0 && (
                <ul className="absolute inset-x-0 top-12 z-10 overflow-hidden rounded-xl border border-border bg-card shadow-lg">
                  {matches.map((c) => (
                    <li key={c.id}>
                      <button type="button" className="w-full px-3.5 py-2.5 text-left hover:bg-muted" onClick={() => { setRecipientId(c.id); setQuery(""); }}>
                        <span className="font-medium">{c.name}</span>
                        {c.whatsapp && <span className="ml-2 text-sm text-muted-foreground">{phone(c.whatsapp)}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {query.trim() && matches.length === 0 ? (
                <p className="mt-1.5 text-sm text-muted-foreground">
                  Nenhuma cliente encontrada.{" "}
                  <button type="button" className="font-medium text-primary" onClick={() => { setRecipientMode("new"); setNewName(query.trim()); }}>
                    Cadastrar “{query.trim()}”
                  </button>
                </p>
              ) : (
                !query.trim() && <p className="mt-1.5 text-xs text-muted-foreground">Pode deixar em branco e escolher quando a pessoa agendar.</p>
              )}
            </div>
          )}
        </div>
        )}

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
              {gift ? "Toque para trocar os cuidados:" : "Toque nos cuidados do presente (pode marcar vários e escolher a quantidade de cada):"}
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
                    {s.addon_price != null && (
                      <span className={on ? "text-primary-foreground/75" : "text-muted-foreground"}> ({brl(s.addon_price)} junto)</span>
                    )}
                  </button>
                );
              })}
            </div>
            {pickedServices.length > 0 && (
              <ul className="mt-3 divide-y divide-border/70 rounded-2xl border border-border/80 bg-card">
                {pickedServices.map((sv) => {
                  const n = counts[sv.id] ?? 1;
                  return (
                    <li key={sv.id} className="flex items-center gap-3 px-3.5 py-2">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{sv.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {n} × {brl(sv.price)}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center rounded-full border border-input">
                        <button type="button" aria-label={`Menos um: ${sv.name}`} disabled={n <= 1} onClick={() => setCount(sv.id, n - 1)} className="grid h-8 w-9 place-items-center text-lg text-primary disabled:opacity-35">
                          −
                        </button>
                        <span className="w-6 text-center text-sm font-medium tabular-nums" aria-live="polite">{n}</span>
                        <button type="button" aria-label={`Mais um: ${sv.name}`} disabled={n >= MAX_EACH} onClick={() => setCount(sv.id, n + 1)} className="grid h-8 w-9 place-items-center text-lg text-primary disabled:opacity-35">
                          +
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {expandedServices.length > 1 && (
              <p className="mt-2 text-xs text-muted-foreground">
                {formatServiceCounts(expandedIds, services)} = <strong className="font-medium text-foreground">{brl(comboTotal(expandedServices))}</strong>
              </p>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label="Valor do vale (R$)">
            <Input inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setAmountTouched(true); }} />
          </Field>
          <Field label="Forma de pagamento">
            <Select value={method} onChange={(e) => setMethod(e.target.value as Method)}>
              {METHODS.map((m) => <option key={m} value={m}>{PAYMENT_LABEL[m]}</option>)}
            </Select>
          </Field>
          <Field label="Data do presente">
            <Input type="date" value={giftDate} onChange={(e) => setGiftDate(e.target.value)} />
          </Field>
          <Field label="Pago em">
            <Input type="date" value={paidAt} max={today} onChange={(e) => setPaidAt(e.target.value)} />
          </Field>
        </div>
        <p className="-mt-2 text-xs text-muted-foreground">
          O valor é o saldo que a pessoa vai usar.
          {expiresAt && <> Vale até <strong className="font-medium text-foreground">{fmt(`${expiresAt}T00:00:00`, "dd/MM/yyyy")}</strong>.</>}
        </p>

        <Field label="Observações">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex.: aniversário da mãe" />
        </Field>

        <p className="rounded-xl bg-muted/70 px-3.5 py-3 text-xs text-muted-foreground">
          O valor entra no Financeiro uma vez, na data do pagamento, em “Vale-presente”. Cada atendimento pago com o vale
          desconta do saldo e não gera nova entrada. A nota fiscal da venda fica em Financeiro → Notas fiscais, no nome de quem comprou. Vale por {GIFT_VALID_DAYS} dias a partir da data do presente; se sobrar saldo, o dinheiro continua no caixa.
        </p>
      </div>
      {error && <p className="mt-4 rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
    </Sheet>
  );
}
