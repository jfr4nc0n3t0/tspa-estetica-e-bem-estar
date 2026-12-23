import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, Eye } from "lucide-react";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/Toast";
import { Button, Field, Input, Select, Switch, Textarea, cx } from "../components/ui";
import { useClientDuplicate } from "../lib/clientDuplicate";
import { joinWords, missingForInvoice } from "../lib/clients";
import { friendlyError } from "../lib/errors";
import { cpfDigits, formatAddress, formatCep, formatCpf, isValidCpf, maskCpf, nameKey, phone, phoneKey } from "../lib/format";
import { run, supabase } from "../lib/supabase";
import { PRESSURE_LABEL, type Client, type Pressure } from "../lib/types";

const EMPTY_ADDRESS = {
  address_cep: "",
  address_street: "",
  address_number: "",
  address_complement: "",
  address_district: "",
  address_city: "",
  address_state: "",
};

const LINK_BUTTON = "h-11 shrink-0 rounded-full px-3 text-sm font-medium text-primary hover:bg-primary/10";

/** O que está sendo editado: o cadastro ou os cuidados. Cliente nova preenche os dois. */
export type ClientSection = "cadastro" | "cuidados";

/** Cadastro da cliente (nova ou existente), em janela pequena por cima da tela atual */
export function ClientFormSheet({ client, section, forInvoice, onClose, onSaved, onOpenOther }: {
  client: Client | null;
  /** null: fechada */
  section: ClientSection | null;
  /** Aberto ao pedir a nota: avisa o que falta e já começa no primeiro campo que falta */
  forInvoice?: boolean;
  onClose: () => void;
  onSaved: (id: string) => void;
  onOpenOther: (id: string) => void;
}) {
  const toast = useToast();
  const open = section !== null;
  const [form, setForm] = useState({
    name: "",
    whatsapp: "",
    birthday: "",
    cpf: "",
    ...EMPTY_ADDRESS,
    allergies: "",
    pregnant: false,
    massage_pressure: "" as Pressure | "",
    preferences: "",
    notes: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCpf, setShowCpf] = useState(false);
  /** saved: endereço pronto em uma linha · cep: começa pelo CEP · manual: todos os campos */
  const [addressMode, setAddressMode] = useState<"saved" | "cep" | "manual">("cep");
  const [careOpen, setCareOpen] = useState(false);
  const [cepStatus, setCepStatus] = useState<"idle" | "loading" | "notfound" | "offline">("idle");
  /** CEP do endereço que está no formulário (vazio: ainda não veio de um CEP) */
  const [resolvedCep, setResolvedCep] = useState("");
  /** Cidade com um CEP só: o CEP não traz a rua */
  const [cityOnly, setCityOnly] = useState(false);
  const wantedCep = useRef("");
  const cepInput = useRef<HTMLInputElement>(null);
  const numberInput = useRef<HTMLInputElement>(null);
  const cpfInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setShowCpf(false);
    const missing = forInvoice && client ? missingForInvoice(client) : [];
    const incomplete = missing.some((m) => m !== "CPF" && m !== "endereço");
    setAddressMode(!client || !formatAddress(client) ? "cep" : !incomplete ? "saved" : client.address_cep && client.address_street ? "cep" : "manual");
    if (missing.length) {
      setTimeout(() => (missing[0] === "CPF" ? cpfInput : missing[0] === "número do endereço" ? numberInput : cepInput).current?.focus());
    }
    setCityOnly(false);
    setCareOpen(false);
    setCepStatus("idle");
    setResolvedCep(client?.address_street ? client.address_cep ?? "" : "");
    wantedCep.current = "";
    setError(null);
    setForm({
      name: client?.name ?? "",
      whatsapp: client?.whatsapp ?? "",
      birthday: client?.birthday ?? "",
      cpf: client?.cpf ?? "",
      address_cep: client?.address_cep ?? "",
      address_street: client?.address_street ?? "",
      address_number: client?.address_number ?? "",
      address_complement: client?.address_complement ?? "",
      address_district: client?.address_district ?? "",
      address_city: client?.address_city ?? "",
      address_state: client?.address_state ?? "",
      allergies: client?.allergies ?? "",
      pregnant: client?.pregnant ?? false,
      massage_pressure: client?.massage_pressure ?? "",
      preferences: client?.preferences ?? "",
      notes: client?.notes ?? "",
    });
    // Só ao abrir: recarregar a ficha por trás não apaga o que está sendo digitado
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, client?.id]);

  const editsRecord = section === "cadastro";
  const duplicate = useClientDuplicate(form.name, form.whatsapp, client?.id ?? null, editsRecord);
  // Nome/WhatsApp mudaram? (editar outros campos de uma repetida antiga continua liberado)
  const identityChanged = !client || nameKey(form.name) !== nameKey(client.name) || phoneKey(form.whatsapp) !== phoneKey(client.whatsapp);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));

  const cepDigits = form.address_cep.replace(/\D/g, "");
  /** CEP que não ajudou (não existe ou sem internet): preenche à mão */
  const cepFailed = cepStatus === "notfound" || cepStatus === "offline";
  const manualAddress = addressMode === "manual" || cepFailed;
  const addressFound = addressMode === "cep" && cepStatus === "idle" && cepDigits.length === 8 && cepDigits === resolvedCep;

  /** Digitou à mão: os campos ficam abertos, mesmo que o CEP mude depois */
  const setAddress = (key: keyof typeof EMPTY_ADDRESS, value: string) => {
    if (manualAddress) setAddressMode("manual");
    set(key, value);
  };

  /** CEP com 8 números: busca rua, bairro, cidade e UF (ViaCEP) e preenche */
  async function changeCep(value: string) {
    const cep = value.replace(/\D/g, "").slice(0, 8);
    set("address_cep", cep);
    if (cep === wantedCep.current) return;
    wantedCep.current = cep;
    setCepStatus("idle");
    if (cep.length !== 8 || cep === resolvedCep) return;
    // Trocou de CEP: o endereço do CEP anterior não vale mais
    if (resolvedCep) setForm((f) => ({ ...f, ...EMPTY_ADDRESS, address_cep: cep }));
    setResolvedCep("");
    setCityOnly(false);
    setCepStatus("loading");
    try {
      const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(8000) });
      const data = (await res.json()) as { erro?: boolean | string; logradouro?: string; bairro?: string; localidade?: string; uf?: string };
      if (wantedCep.current !== cep) return;
      if (!res.ok || data.erro) return setCepStatus("notfound");
      setForm((f) => ({
        ...f,
        address_street: data.logradouro || f.address_street,
        address_district: data.bairro || f.address_district,
        address_city: data.localidade || f.address_city,
        address_state: data.uf || f.address_state,
      }));
      setResolvedCep(cep);
      setCityOnly(!data.logradouro);
      setCepStatus("idle");
      if (document.activeElement === cepInput.current) setTimeout(() => numberInput.current?.focus());
    } catch {
      if (wantedCep.current === cep) setCepStatus("offline");
    }
  }

  /** Endereço salvo: com CEP e rua, ajusta a partir do CEP; senão, mostra todos os campos */
  function changeSavedAddress() {
    setAddressMode(form.address_cep && form.address_street ? "cep" : "manual");
  }

  /** Tira o endereço do cadastro (vale ao salvar) */
  function removeAddress() {
    setForm((f) => ({ ...f, ...EMPTY_ADDRESS }));
    setResolvedCep("");
    setCityOnly(false);
    setCepStatus("idle");
    wantedCep.current = "";
    setAddressMode("cep");
  }

  /** Volta ao endereço que está salvo */
  function restoreAddress() {
    if (!client) return;
    const saved = Object.fromEntries(Object.keys(EMPTY_ADDRESS).map((k) => [k, client[k as keyof typeof EMPTY_ADDRESS] ?? ""])) as typeof EMPTY_ADDRESS;
    setForm((f) => ({ ...f, ...saved }));
    setResolvedCep(client.address_street ? client.address_cep ?? "" : "");
    setAddressMode("saved");
  }

  async function save() {
    const cep = cepDigits;
    // Apagou o CEP e não preencheu à mão: fica sem endereço
    const address = addressMode === "cep" && !cep ? EMPTY_ADDRESS : form;
    const uf = address.address_state.trim().toUpperCase();
    if (editsRecord) {
      if (form.name.trim().length < 2) return setError("Digite o nome da cliente.");
      if (duplicate && identityChanged) {
        return setError(duplicate.by === "whatsapp" ? `Já existe uma cliente com esse WhatsApp: ${duplicate.name}.` : `Já existe uma cliente chamada ${duplicate.name}. Se for outra pessoa, inclua o sobrenome.`);
      }
      if (form.cpf && !isValidCpf(form.cpf)) {
        setShowCpf(true);
        return setError("O CPF não confere. Veja se algum número foi digitado errado.");
      }
      if (cep && cep.length !== 8) return setError("O CEP precisa ter 8 números.");
      if (cepStatus === "loading") return setError("Ainda buscando o endereço pelo CEP. Tente de novo em instantes.");
      if (uf && !/^[A-Z]{2}$/.test(uf)) return setError("Estado (UF) com 2 letras, ex.: PB.");
    }
    setSaving(true);
    setError(null);
    const record = {
      name: form.name.trim(),
      whatsapp: form.whatsapp.replace(/\D/g, "") || null,
      birthday: form.birthday || null,
      cpf: cpfDigits(form.cpf) || null,
      address_cep: cep || null,
      address_street: address.address_street.trim() || null,
      address_number: address.address_number.trim() || null,
      address_complement: address.address_complement.trim() || null,
      address_district: address.address_district.trim() || null,
      address_city: address.address_city.trim() || null,
      address_state: uf || null,
      notes: form.notes.trim() || null,
    };
    const care = {
      allergies: form.allergies.trim() || null,
      pregnant: form.pregnant,
      massage_pressure: form.massage_pressure || null,
      preferences: form.preferences.trim() || null,
    };
    try {
      let id = client?.id;
      // Grava só a parte que está na tela
      if (id) await run(supabase.from("clients").update(editsRecord ? record : care).eq("id", id));
      else id = ((await run(supabase.from("clients").insert({ ...record, ...care }).select("id").single())) as { id: string }).id;
      toast(client ? (editsRecord ? "Cadastro salvo." : "Cuidados salvos.") : "Cliente salva.");
      onClose();
      onSaved(id);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  const missingNow = missingForInvoice(form);
  const careFields = (
    <div className="space-y-4">
        <p className="rounded-xl bg-muted/70 px-3.5 py-3 text-xs text-muted-foreground">
          Dados de saúde são sensíveis (LGPD). Registre só o necessário para um atendimento seguro.
        </p>
        <Field label="Alergias">
          <Input value={form.allergies} onChange={(e) => set("allergies", e.target.value)} placeholder="Ex.: lavanda, látex" />
        </Field>
        <div className="rounded-xl bg-muted/60 px-4 py-3">
          <Switch checked={form.pregnant} onChange={(v) => set("pregnant", v)} label="Gestante" />
        </div>
        <Field label="Pressão da massagem">
          <Select value={form.massage_pressure} onChange={(e) => set("massage_pressure", e.target.value as Pressure | "")}>
            <option value="">Não informado</option>
            {(Object.keys(PRESSURE_LABEL) as Pressure[]).map((p) => <option key={p} value={p}>{PRESSURE_LABEL[p]}</option>)}
          </Select>
        </Field>
        <Field label="Preferências e cuidados">
          <Textarea value={form.preferences} onChange={(e) => set("preferences", e.target.value)} placeholder="Ex.: prefere óleo sem perfume, dor lombar" />
        </Field>
    </div>
  );

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={!client ? "Nova cliente" : editsRecord ? "Editar cadastro" : "Editar cuidados"}
      footer={
        <>
          {error && <p role="alert" className="mb-3 rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
          <div className="flex justify-end">
            <Button className="min-w-28" onClick={save} loading={saving}>Salvar</Button>
          </div>
        </>
      }
    >
      {!editsRecord ? (
        careFields
      ) : (
        <div className="space-y-4">
          {forInvoice && missingNow.length > 0 && (
            <p role="status" className="rounded-xl bg-ochre/10 px-3.5 py-3 text-sm">
              Para a nota sair no nome dela, falta: <strong className="font-medium">{joinWords(missingNow)}</strong>.
            </p>
          )}
          <Field label="Nome completo">
            <Input value={form.name} onChange={(e) => set("name", e.target.value)} autoComplete="name" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="WhatsApp" hint={form.whatsapp && phone(form.whatsapp)}>
              <Input inputMode="tel" value={form.whatsapp} onChange={(e) => set("whatsapp", e.target.value)} placeholder="83 99999-0000" />
            </Field>
            <Field label="Aniversário">
              <Input type="date" value={form.birthday} onChange={(e) => set("birthday", e.target.value)} />
            </Field>
          </div>
          {duplicate && (
            <div className="flex items-start gap-2.5 rounded-xl bg-ochre/10 px-3.5 py-3 text-sm text-foreground" role="status">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ochre" />
              <p>
                {duplicate.by === "whatsapp" ? "Esse WhatsApp já é de " : "Já existe uma cliente chamada "}
                <strong>{duplicate.name}</strong>
                {duplicate.whatsapp && duplicate.by === "nome" ? ` (${phone(duplicate.whatsapp)})` : ""}.{" "}
                <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => onOpenOther(duplicate.id)}>
                  Abrir cadastro dela
                </button>
              </p>
            </div>
          )}
          <Field
            label="CPF"
            hint={
              form.cpf.length > 0 && form.cpf.length < 11 ? (
                <span className="text-ochre">Faltam números.</span>
              ) : form.cpf.length === 11 && !isValidCpf(form.cpf) ? (
                <span className="text-ochre">O CPF não confere. Veja se algum número foi digitado errado.</span>
              ) : undefined
            }
          >
            {client?.cpf && !showCpf && form.cpf === client.cpf ? (
              // Já salvo: aparece com parte escondida (LGPD); tocar mostra para conferir ou corrigir
              <button
                type="button"
                onClick={() => setShowCpf(true)}
                aria-label="Mostrar o CPF"
                className="flex h-11 w-full items-center justify-between rounded-xl border border-input bg-card px-3.5 text-left tabular-nums"
              >
                {maskCpf(client.cpf)}
                <Eye className="h-4 w-4 text-muted-foreground" />
              </button>
            ) : (
              <Input
                ref={cpfInput}
                inputMode="numeric"
                autoComplete="off"
                value={formatCpf(form.cpf)}
                onChange={(e) => set("cpf", cpfDigits(e.target.value))}
                placeholder="000.000.000-00"
                className="tabular-nums"
              />
            )}
          </Field>
          {addressMode === "saved" ? (
            <div>
              <p className="mb-1.5 text-sm font-medium text-foreground/80">Endereço</p>
              <div className="flex items-center gap-3 rounded-xl border border-input bg-card py-1.5 pl-3.5 pr-1.5">
                <p className="min-w-0 flex-1 text-[0.95rem]">{formatAddress(form)}</p>
                <button type="button" onClick={changeSavedAddress} aria-label="Alterar o endereço" className={LINK_BUTTON}>Alterar</button>
                <button type="button" onClick={removeAddress} aria-label="Excluir o endereço" className="-ml-3 h-11 shrink-0 rounded-full px-3 text-sm font-medium text-danger hover:bg-danger/10">Excluir</button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-end gap-2">
                <Field label="CEP" className="w-40">
                  <Input
                    ref={cepInput}
                    inputMode="numeric"
                    autoComplete="postal-code"
                    value={formatCep(form.address_cep)}
                    onChange={(e) => changeCep(e.target.value)}
                    placeholder="00000-000"
                    className="tabular-nums"
                  />
                </Field>
                {!manualAddress && !cepDigits && (
                  <button type="button" onClick={() => setAddressMode("manual")} className={LINK_BUTTON}>Não sei o CEP</button>
                )}
              </div>
              <div role="status" className="!mt-1.5 text-sm text-muted-foreground empty:hidden">
                {cepStatus === "loading" && "Buscando o endereço…"}
                {cepStatus === "notfound" && <span className="text-ochre">CEP não encontrado. Confira os números ou preencha o endereço abaixo.</span>}
                {cepStatus === "offline" && <span className="text-ochre">Não deu para buscar agora. Preencha o endereço abaixo.</span>}
                {!manualAddress && !cepDigits && (client && formatAddress(client) ? (
                  <>
                    O endereço será excluído ao salvar.{" "}
                    <button type="button" onClick={restoreAddress} className="font-medium text-primary underline-offset-2 hover:underline">Desfazer</button>
                  </>
                ) : (
                  "Rua, bairro e cidade vêm sozinhos."
                ))}
              </div>
              {addressFound && (
                <div className="!mt-2 flex items-center gap-3 rounded-xl bg-muted/60 py-1.5 pl-3.5 pr-1.5">
                  <p className="min-w-0 flex-1 text-[0.95rem]">
                    {formatAddress({ ...form, address_street: cityOnly ? "" : form.address_street, address_district: cityOnly ? "" : form.address_district, address_number: "", address_complement: "", address_cep: "" })}
                  </p>
                  <button type="button" onClick={() => setAddressMode("manual")} aria-label="Corrigir o endereço" className={LINK_BUTTON}>Corrigir</button>
                </div>
              )}
              {(manualAddress || (addressFound && cityOnly)) && (
                <Field label="Rua">
                  <Input autoComplete="address-line1" value={form.address_street} onChange={(e) => setAddress("address_street", e.target.value)} maxLength={150} />
                </Field>
              )}
              {(manualAddress || addressFound) && (
                <div className="grid grid-cols-[6rem_1fr] gap-3">
                  <Field label="Número">
                    <Input ref={numberInput} value={form.address_number} onChange={(e) => setAddress("address_number", e.target.value)} maxLength={20} />
                  </Field>
                  <Field label="Complemento">
                    <Input value={form.address_complement} onChange={(e) => setAddress("address_complement", e.target.value)} maxLength={80} placeholder="Apto, bloco…" />
                  </Field>
                </div>
              )}
              {(manualAddress || (addressFound && cityOnly)) && (
                <Field label="Bairro">
                  <Input value={form.address_district} onChange={(e) => setAddress("address_district", e.target.value)} maxLength={80} />
                </Field>
              )}
              {manualAddress && (
                <div className="grid grid-cols-[1fr_4.5rem] gap-3">
                  <Field label="Cidade">
                    <Input value={form.address_city} onChange={(e) => setAddress("address_city", e.target.value)} maxLength={80} />
                  </Field>
                  <Field label="UF">
                    <Input value={form.address_state} onChange={(e) => setAddress("address_state", e.target.value.toUpperCase().slice(0, 2))} maxLength={2} placeholder="PB" />
                  </Field>
                </div>
              )}
            </>
          )}
          <Field label="Observações gerais">
            <Textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} />
          </Field>
          {!client && (
            <Fold title="Cuidados" summary="Alergias, gestante, pressão e preferências" open={careOpen} onToggle={() => setCareOpen((v) => !v)}>
              {careFields}
            </Fold>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** Parte do formulário que abre e fecha */
function Fold({ title, summary, open, onToggle, children }: { title: string; summary: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-input bg-card">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left">
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title}</span>
          <span className="block text-sm text-muted-foreground">{summary}</span>
        </span>
        <ChevronDown className={cx("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden="true" />
      </button>
      {open && <div className="border-t border-border/70 px-3.5 py-4">{children}</div>}
    </div>
  );
}
