import { useEffect, useMemo, useState } from "react";
import { startOfMonth } from "date-fns";
import { Check, ExternalLink, MessageCircle, Send } from "lucide-react";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/Toast";
import { Button, ErrorBox, Field, Input, Segmented, Spinner, cx } from "../components/ui";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { brl, cap, cpfDigits, fmt, formatAddress, formatCpf, hasFullAddress, isValidCpf, phone, toDateInput } from "../lib/format";
import { useLoad } from "../lib/hooks";
import { run, supabase } from "../lib/supabase";
import { APPOINTMENT_PAYMENT_LABEL, type Appointment, type ClientAddress } from "../lib/types";
import { accountantMessage, cpfRequestMessage, invoiceToClientMessage, waLink } from "../lib/whatsapp";

export type InvoiceRow = Appointment & { clients: ({ name: string; whatsapp: string | null; cpf: string | null } & ClientAddress) | null };

type Tab = "pedir" | "pedidas" | "emitidas";

const SELECT =
  "*, clients(name, whatsapp, cpf, address_cep, address_street, address_number, address_complement, address_district, address_city, address_state)";

/** Atendimentos que entram em "Notas fiscais": concluídos e pagos, a partir da data escolhida */
function invoiceQuery(since: string) {
  return supabase.from("appointments").select(SELECT).eq("status", "concluido").eq("paid", true).gte("starts_at", `${since}T00:00:00`);
}

/** Quantos faltam pedir (para o bloco no Financeiro) */
export async function countInvoicesToRequest(since: string | null) {
  if (!since) return { count: 0, total: 0 };
  const rows = (await run(
    supabase
      .from("appointments")
      .select("price")
      .eq("status", "concluido")
      .eq("paid", true)
      .is("invoice_status", null)
      .gte("starts_at", `${since}T00:00:00`),
  )) as { price: number }[];
  return { count: rows.length, total: rows.reduce((s, r) => s + Number(r.price), 0) };
}

/** Um atendimento no pedido ao contador: nome completo, CPF, endereço com CEP, serviço e valor */
function invoiceLine(a: InvoiceRow) {
  const c = a.clients;
  const address = c ? formatAddress(c) : "";
  return [
    `Nome: ${c?.name ?? "Cliente"}`,
    `CPF: ${c?.cpf ? formatCpf(c.cpf) : "não informado"}`,
    `Endereço: ${address || "não informado"}`,
    `Serviço: ${a.service_name} (${fmt(a.starts_at, "dd/MM/yyyy")})`,
    `Valor: ${brl(a.price)}`,
  ].join("\n");
}

export function InvoicesSheet({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const { settings, refreshSettings } = useAppData();
  const since = settings.invoices_since ?? toDateInput(new Date());
  const [tab, setTab] = useState<Tab>("pedir");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [issuing, setIssuing] = useState<InvoiceRow | null>(null);
  const [typingCpf, setTypingCpf] = useState<string | null>(null);
  const [cpf, setCpf] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const data = useLoad(async () => {
    if (!open) return null;
    // Emitidas: só as recentes (do mês passado para cá); a pedir e pedidas: todas
    const recent = toDateInput(startOfMonth(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)));
    const [open_, issued] = await Promise.all([
      run(invoiceQuery(since).or("invoice_status.is.null,invoice_status.eq.pedida").order("starts_at")),
      run(invoiceQuery(since > recent ? since : recent).eq("invoice_status", "emitida").order("starts_at", { ascending: false }).limit(150)),
    ]);
    return [...(open_ as InvoiceRow[]), ...(issued as InvoiceRow[])];
  }, [open, since]);

  const rows = data.data ?? [];
  const toRequest = rows.filter((a) => !a.invoice_status);
  const requested = rows.filter((a) => a.invoice_status === "pedida");
  const issued = rows.filter((a) => a.invoice_status === "emitida");

  // Ao abrir: já marca quem tem CPF
  useEffect(() => {
    if (!open || !data.data) return;
    setSelected(new Set(data.data.filter((a) => !a.invoice_status && a.clients?.cpf).map((a) => a.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, data.data]);

  useEffect(() => {
    if (!open) return;
    setTab("pedir");
    setError(null);
    setTypingCpf(null);
  }, [open]);

  // Resumo do mês (pelo dia do atendimento)
  const month = useMemo(() => {
    const from = toDateInput(startOfMonth(new Date()));
    const inMonth = rows.filter((a) => a.starts_at.slice(0, 10) >= from);
    const sum = (list: InvoiceRow[]) => list.reduce((s, a) => s + Number(a.price), 0);
    const emitidas = sum(inMonth.filter((a) => a.invoice_status === "emitida"));
    const pedidas = sum(inMonth.filter((a) => a.invoice_status === "pedida"));
    const pedir = sum(inMonth.filter((a) => !a.invoice_status));
    return { emitidas, pedidas, pedir, total: emitidas + pedidas + pedir };
  }, [rows]);

  const chosen = toRequest.filter((a) => selected.has(a.id));
  const accountant = settings.accountant_whatsapp;
  const message = accountantMessage(chosen.map((a) => ({ line: invoiceLine(a), amount: Number(a.price) })));

  function toggle(id: string) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** O link do WhatsApp abre pelo próprio toque; aqui só marca como pedidas */
  async function markRequested() {
    const ids = chosen.map((a) => a.id);
    if (!ids.length) return;
    setBusy(true);
    try {
      await run(supabase.from("appointments").update({ invoice_status: "pedida", invoice_requested_at: toDateInput(new Date()) }).in("id", ids));
      toast(`${ids.length} nota${ids.length > 1 ? "s" : ""} em “Pedidas”.`);
      await data.reload();
      onChanged();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveCpf(a: InvoiceRow) {
    if (!isValidCpf(cpf)) return setError("O CPF não confere. Veja se algum número foi digitado errado.");
    setBusy(true);
    setError(null);
    try {
      await run(supabase.from("clients").update({ cpf }).eq("id", a.client_id));
      setTypingCpf(null);
      setCpf("");
      await data.reload();
      toast("CPF salvo na ficha da cliente.");
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  const sendDisabled = !accountant || chosen.length === 0 || busy;

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title="Notas fiscais"
        footer={
          tab === "pedir" && toRequest.length > 0 ? (
            sendDisabled ? (
              <Button className="w-full" disabled>
                <Send className="h-4 w-4" />
                {!accountant ? "Falta o WhatsApp do contador" : "Escolha os atendimentos"}
              </Button>
            ) : (
              <a
                href={waLink(accountant, message)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={markRequested}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                <Send className="h-4 w-4" /> Enviar {chosen.length} ao contador
              </a>
            )
          ) : undefined
        }
      >
        {data.error ? (
          <ErrorBox message={data.error} onRetry={data.reload} />
        ) : !data.data ? (
          <Spinner />
        ) : (
          <div className="space-y-4">
            <MonthSummary {...month} />

            <Segmented
              value={tab}
              onChange={setTab}
              options={[
                { value: "pedir", label: `A pedir${toRequest.length ? ` · ${toRequest.length}` : ""}` },
                { value: "pedidas", label: `Pedidas${requested.length ? ` · ${requested.length}` : ""}` },
                { value: "emitidas", label: "Emitidas" },
              ]}
            />

            {tab === "pedir" &&
              (toRequest.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma nota para pedir. Tudo em dia 🌿</p>
              ) : (
                <ul className="divide-y divide-border/70 rounded-2xl border border-border/80">
                  {toRequest.map((a) => {
                    const on = selected.has(a.id);
                    const noCpf = !a.clients?.cpf;
                    const noAddress = a.clients ? !hasFullAddress(a.clients) : true;
                    return (
                      <li key={a.id} className="px-3.5 py-3">
                        <div className="flex items-start gap-3">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={on}
                            aria-label={`Incluir ${a.clients?.name ?? "cliente"}`}
                            onClick={() => toggle(a.id)}
                            className={cx(
                              "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border-[1.5px]",
                              on ? "border-primary bg-primary text-primary-foreground" : "border-sand bg-card",
                            )}
                          >
                            {on && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                          </button>
                          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => toggle(a.id)}>
                            <span className="block truncate font-medium">{a.clients?.name ?? "Cliente"}</span>
                            <span className="block text-sm text-muted-foreground">
                              {a.service_name} · {fmt(a.starts_at, "dd/MM")}
                              {a.payment_method && ` · ${APPOINTMENT_PAYMENT_LABEL[a.payment_method]}`}
                            </span>
                          </button>
                          <span className="shrink-0 tabular-nums">{brl(a.price)}</span>
                        </div>
                        {noAddress && (
                          <p className="ml-8 mt-1 text-xs text-muted-foreground">
                            {a.clients && formatAddress(a.clients) ? "Endereço incompleto" : "Sem endereço"} · complete na ficha da cliente
                          </p>
                        )}
                        {noCpf && (
                          <div className="ml-8 mt-2">
                            {typingCpf === a.id ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <Input
                                  autoFocus
                                  inputMode="numeric"
                                  autoComplete="off"
                                  value={formatCpf(cpf)}
                                  onChange={(e) => setCpf(cpfDigits(e.target.value))}
                                  placeholder="000.000.000-00"
                                  aria-label={`CPF de ${a.clients?.name ?? "cliente"}`}
                                  className="h-9 min-w-0 flex-1 basis-36 tabular-nums"
                                />
                                <Button size="sm" onClick={() => saveCpf(a)} loading={busy} disabled={cpf.length !== 11}>
                                  Salvar
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => setTypingCpf(null)}>
                                  Cancelar
                                </Button>
                              </div>
                            ) : (
                              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                                <span className="text-ochre">Sem CPF</span>
                                <button
                                  type="button"
                                  className="font-medium text-primary hover:underline"
                                  onClick={() => {
                                    setTypingCpf(a.id);
                                    setCpf("");
                                    setError(null);
                                  }}
                                >
                                  Digitar
                                </button>
                                {a.clients?.whatsapp && (
                                  <a
                                    href={waLink(a.clients.whatsapp, cpfRequestMessage(a.clients.name))}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                                  >
                                    <MessageCircle className="h-3.5 w-3.5" /> Pedir no WhatsApp
                                  </a>
                                )}
                              </p>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ))}

            {tab === "pedidas" &&
              (requested.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma nota esperando o contador.</p>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">Quando o contador mandar a nota, toque no atendimento para registrar o número.</p>
                  <InvoiceList rows={requested} onOpen={setIssuing} />
                </>
              ))}

            {tab === "emitidas" &&
              (issued.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma nota emitida nos últimos meses.</p>
              ) : (
                <InvoiceList rows={issued} onOpen={setIssuing} />
              ))}

            {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}

            <InvoiceSettings since={since} accountant={accountant} onSaved={refreshSettings} />
          </div>
        )}
      </Sheet>

      <InvoiceIssueSheet
        row={issuing}
        onClose={() => setIssuing(null)}
        onSaved={async () => {
          await data.reload();
          onChanged();
        }}
      />
    </>
  );
}

function MonthSummary({ emitidas, pedidas, pedir, total }: { emitidas: number; pedidas: number; pedir: number; total: number }) {
  const pct = (v: number) => (total > 0 ? `${(v / total) * 100}%` : "0%");
  return (
    <div className="rounded-2xl border border-border/80 bg-card px-4 py-3.5">
      <div className="flex items-baseline justify-between">
        <span className="font-medium">{cap(fmt(new Date(), "MMMM"))}</span>
        <span className="text-sm text-muted-foreground">faturado {brl(total)}</span>
      </div>
      <div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <i className="block bg-primary" style={{ width: pct(emitidas) }} />
        <i className="block bg-sand" style={{ width: pct(pedidas) }} />
        <i className="block bg-taupe" style={{ width: pct(pedir) }} />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-primary" />emitidas {brl(emitidas)}</span>
        <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-sand" />pedidas {brl(pedidas)}</span>
        <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-taupe" />a pedir {brl(pedir)}</span>
      </div>
    </div>
  );
}

function InvoiceList({ rows, onOpen }: { rows: InvoiceRow[]; onOpen: (a: InvoiceRow) => void }) {
  return (
    <ul className="divide-y divide-border/70 rounded-2xl border border-border/80">
      {rows.map((a) => (
        <li key={a.id}>
          <button type="button" onClick={() => onOpen(a)} className="flex w-full items-center gap-3 px-3.5 py-3 text-left hover:bg-muted/50">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{a.clients?.name ?? "Cliente"}</span>
              <span className="block truncate text-sm text-muted-foreground">
                {a.service_name} · {fmt(a.starts_at, "dd/MM")}
              </span>
              <span className="block text-xs text-muted-foreground">
                {a.invoice_status === "emitida"
                  ? `Nota${a.invoice_number ? ` nº ${a.invoice_number}` : ""}${a.invoice_issued_at ? ` · ${fmt(`${a.invoice_issued_at}T00:00:00`, "dd/MM")}` : ""}`
                  : a.invoice_requested_at
                    ? `Pedida em ${fmt(`${a.invoice_requested_at}T00:00:00`, "dd/MM")}`
                    : "Pedida"}
              </span>
            </span>
            <span className="shrink-0 tabular-nums">{brl(a.price)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Registrar a nota que o contador mandou (ou corrigir uma emitida) */
function InvoiceIssueSheet({ row, onClose, onSaved }: { row: InvoiceRow | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [number, setNumber] = useState("");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!row) return;
    setNumber(row.invoice_number ?? "");
    setUrl(row.invoice_url ?? "");
    setError(null);
  }, [row]);

  const cleanUrl = url.trim();
  const validUrl = !cleanUrl || /^https?:\/\/\S+$/i.test(cleanUrl);
  const ready = number.trim().length > 0 && validUrl;

  async function save(patch: Partial<Appointment>, message: string) {
    if (!row) return;
    setSaving(true);
    setError(null);
    try {
      await run(supabase.from("appointments").update(patch).eq("id", row.id));
      toast(message);
      await onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  const issuePatch = (): Partial<Appointment> => ({
    invoice_status: "emitida",
    invoice_number: number.trim(),
    invoice_url: cleanUrl || null,
    invoice_issued_at: row?.invoice_issued_at ?? toDateInput(new Date()),
  });

  function check() {
    if (!number.trim()) {
      setError("Digite o número da nota.");
      return false;
    }
    if (!validUrl) {
      setError("O link precisa começar com https://");
      return false;
    }
    return true;
  }

  const whatsapp = row?.clients?.whatsapp;
  const firstName = row?.clients?.name.split(" ")[0] ?? "a cliente";

  return (
    <Sheet
      open={row !== null}
      onClose={onClose}
      title={row?.invoice_status === "emitida" ? "Nota emitida" : "Registrar nota"}
      footer={
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" className="flex-1" onClick={() => check() && save(issuePatch(), "Nota registrada.")} loading={saving}>
            Só salvar
          </Button>
          {whatsapp &&
            (ready ? (
              <a
                href={waLink(whatsapp, invoiceToClientMessage(row!.clients!.name, row!.starts_at, cleanUrl || null))}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => save(issuePatch(), `Nota registrada e enviada para ${firstName}.`)}
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                <MessageCircle className="h-4 w-4" /> Salvar e enviar
              </a>
            ) : (
              <Button className="flex-1" onClick={check}>
                <MessageCircle className="h-4 w-4" /> Salvar e enviar
              </Button>
            ))}
        </div>
      }
    >
      {row && (
        <div className="space-y-4">
          <div className="rounded-xl bg-muted/70 px-3.5 py-3 text-sm">
            <p className="font-medium">{row.clients?.name}</p>
            <p className="text-muted-foreground">
              {row.service_name} · {fmt(row.starts_at, "dd/MM/yyyy")} · {brl(row.price)}
            </p>
            <p className="text-muted-foreground">{row.clients?.cpf ? `CPF ${formatCpf(row.clients.cpf)}` : "Sem CPF no cadastro"}</p>
            {row.clients && formatAddress(row.clients) && <p className="text-muted-foreground">{formatAddress(row.clients)}</p>}
          </div>
          <Field label="Número da nota">
            <Input value={number} onChange={(e) => setNumber(e.target.value)} inputMode="numeric" maxLength={40} placeholder="Ex.: 1291" />
          </Field>
          <Field label="Link do PDF (opcional)" hint={!validUrl ? <span className="text-ochre">O link precisa começar com https://</span> : "Cole o link que o contador mandou. Ele vai junto na mensagem para a cliente."}>
            <Input value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" maxLength={500} placeholder="https://…" />
          </Field>
          {row.invoice_url && validUrl && (
            <a href={row.invoice_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
              <ExternalLink className="h-4 w-4" /> Abrir a nota
            </a>
          )}
          {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
          <button
            type="button"
            className="text-sm text-muted-foreground underline-offset-2 hover:underline"
            onClick={() =>
              save({ invoice_status: null, invoice_requested_at: null, invoice_number: null, invoice_url: null, invoice_issued_at: null }, "Voltou para “A pedir”.")
            }
          >
            Voltar para “A pedir”
          </button>
        </div>
      )}
    </Sheet>
  );
}

/** WhatsApp do contador e a partir de quando acompanhar */
function InvoiceSettings({ since, accountant, onSaved }: { since: string; accountant: string | null; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const [openBox, setOpenBox] = useState(!accountant);
  const [whats, setWhats] = useState(accountant ?? "");
  const [from, setFrom] = useState(since);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setWhats(accountant ?? "");
    setFrom(since);
  }, [accountant, since]);

  async function save() {
    const digits = whats.replace(/\D/g, "");
    if (digits && (digits.length < 10 || digits.length > 13)) return setError("WhatsApp inválido. Use DDD + número.");
    if (!from) return setError("Escolha a data.");
    setSaving(true);
    setError(null);
    try {
      await run(supabase.from("settings").update({ accountant_whatsapp: digits || null, invoices_since: from }).eq("id", 1));
      await onSaved();
      toast("Ajustes das notas salvos.");
      if (digits) setOpenBox(false);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  if (!openBox) {
    return (
      <p className="text-center text-xs text-muted-foreground">
        Contador: {accountant ? phone(accountant) : "—"} · desde {fmt(`${since}T00:00:00`, "dd/MM/yyyy")} ·{" "}
        <button type="button" className="font-medium text-primary hover:underline" onClick={() => setOpenBox(true)}>
          Alterar
        </button>
      </p>
    );
  }

  return (
    <div className="space-y-3 rounded-2xl bg-muted/60 px-4 py-3.5">
      <p className="text-sm font-medium">Ajustes das notas</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="WhatsApp do contador" hint={whats && phone(whats)}>
          <Input inputMode="tel" value={whats} onChange={(e) => setWhats(e.target.value)} placeholder="83 99999-0000" />
        </Field>
        <Field label="Acompanhar desde">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">Atendimentos antes dessa data não entram em “A pedir” (as notas antigas já foram pedidas do jeito de antes).</p>
      {error && <p className="text-sm text-danger">{error}</p>}
      <Button size="sm" onClick={save} loading={saving}>
        Salvar ajustes
      </Button>
    </div>
  );
}
