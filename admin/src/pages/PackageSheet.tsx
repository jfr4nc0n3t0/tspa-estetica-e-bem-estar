import { useEffect, useState } from "react";
import { Ellipsis, X } from "lucide-react";
import { Popover } from "../components/Popover";
import { NotesField, PIX, PaymentSection, SaleFooter, Stepper, ValiditySection, toNumber, validityDate, validityOf, type SalePayment, type Validity } from "../components/SaleForm";
import { ServiceSearch } from "../components/ServiceSearch";
import { Sheet } from "../components/Sheet";
import { useConfirm } from "../components/Confirm";
import { useToast } from "../components/Toast";
import { Field, Input } from "../components/ui";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { brl, plural, toDateInput } from "../lib/format";
import { run, supabase } from "../lib/supabase";
import type { PackageUsage } from "../lib/types";

const PERIODS = [2, 3, 6, 12, 0]; // 2 meses: pacote Ritmo, 4 sessões a cada 15 dias

/** Vender (ou editar) um pacote de sessões de um serviço para uma cliente. */
export function PackageSheet({ open, onClose, onSaved, clientId, clientName, pkg }: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  clientId: string;
  clientName: string;
  pkg: PackageUsage | null;
}) {
  const { services } = useAppData();
  const toast = useToast();
  const confirm = useConfirm();
  const today = toDateInput(new Date());
  const [serviceId, setServiceId] = useState("");
  const [sessions, setSessions] = useState(5);
  const [price, setPrice] = useState("");
  const [priceTouched, setPriceTouched] = useState(false);
  const [paidAt, setPaidAt] = useState(today);
  const [payment, setPayment] = useState<SalePayment>(PIX);
  const [validity, setValidity] = useState<Validity>({ months: 6 });
  const [payOpen, setPayOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [notesOpen, setNotesOpen] = useState(false);
  /** Pacote antigo sem o cuidado no cadastro: mostra o nome guardado até trocar */
  const [oldName, setOldName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setServiceId(pkg?.service_id ?? "");
    setOldName(pkg && !services.some((s) => s.id === pkg.service_id) ? pkg.service_name : null);
    setSessions(pkg?.sessions ?? 5);
    setPrice(pkg ? String(pkg.price) : "");
    setPriceTouched(Boolean(pkg));
    setPayOpen(Boolean(pkg));
    setPaidAt(pkg?.paid_at ?? today);
    setPayment(pkg ? { method: pkg.payment_method, detail: pkg.payment_detail ?? null } : PIX);
    setValidity(pkg ? validityOf(pkg.expires_at, pkg.paid_at, PERIODS) : { months: 6 });
    setNotes(pkg?.notes ?? "");
    setNotesOpen(Boolean(pkg?.notes));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pkg?.id]);

  const service = services.find((s) => s.id === serviceId);
  const taken = pkg ? pkg.used + pkg.reserved : 0;
  const priceNum = toNumber(price);
  const expiry = validityDate(validity, paidAt || today);

  // Valor sugerido: preço do serviço × sessões (até a pessoa digitar outro)
  useEffect(() => {
    if (!priceTouched) setPrice(service ? String(Number(service.price) * sessions) : "");
  }, [service, sessions, priceTouched]);

  // Corrigiu alguma coisa: o aviso de erro sai
  useEffect(() => setError(null), [serviceId, sessions, price, payment, paidAt, validity]);

  async function save() {
    setError(null);
    if (!service && !oldName) return setError("Escolha o cuidado do pacote.");
    if (sessions < taken) return setError(`Esse pacote já tem ${plural(taken, "sessão usada ou agendada", "sessões usadas ou agendadas")}.`);
    if (!price.trim() || Number.isNaN(priceNum) || priceNum < 0) return setError("Informe o valor do pacote.");
    if (!paidAt || paidAt > today) {
      setPayOpen(true);
      return setError("A data do pagamento não pode ser no futuro.");
    }
    if (expiry === "") return setError("Informe até quando vale.");
    if (expiry && expiry < paidAt) return setError("A validade não pode ser antes do pagamento.");

    const payload = {
      client_id: clientId,
      service_id: service?.id ?? null,
      // Mesmo cuidado: mantém o nome guardado na venda
      service_name: pkg && (oldName || service?.id === pkg.service_id) ? pkg.service_name : service!.name,
      sessions,
      price: priceNum,
      paid_at: paidAt,
      payment_method: payment.method,
      payment_detail: payment.detail,
      expires_at: expiry,
      notes: notes.trim() || null,
    };
    setSaving(true);
    try {
      if (pkg) await run(supabase.from("client_packages").update(payload).eq("id", pkg.id));
      else await run(supabase.from("client_packages").insert(payload));
      toast(pkg ? "Pacote atualizado." : "Pacote vendido. O valor entrou no Financeiro.");
      onSaved();
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!pkg) return;
    const ok = await confirm({
      title: "Excluir pacote?",
      message: (
        <>
          O valor sai do Financeiro.
          {pkg.used + pkg.reserved > 0 && " As sessões já marcadas com ele deixam de estar pagas e passam para “A receber”."} Não dá para desfazer.
        </>
      ),
    });
    if (!ok) return;
    setSaving(true);
    try {
      await run(supabase.from("client_packages").delete().eq("id", pkg.id));
      toast("Pacote excluído.");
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
      title={pkg ? "Editar pacote" : "Vender pacote"}
      actions={
        pkg && (
          <Popover
            trigger={({ open: menu, toggle }) => (
              <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={menu} aria-label="Mais opções do pacote" className="grid h-9 w-9 place-items-center rounded-full text-muted-foreground hover:bg-muted">
                <Ellipsis className="h-5 w-5" />
              </button>
            )}
          >
            {(close) => (
              <button type="button" disabled={saving} onClick={() => { close(); remove(); }} className="w-full rounded-xl px-3 py-2.5 text-left text-sm text-danger hover:bg-danger/10">
                Excluir pacote
              </button>
            )}
          </Popover>
        )
      }
      footer={<SaleFooter error={error} total={priceNum} action={pkg ? "Salvar" : "Registrar venda"} onSave={save} saving={saving} />}
    >
      <div className="space-y-7">
        <div className="-mb-2">
          <p>{clientName}</p>
          {pkg && (
            <p className="text-sm text-muted-foreground">
              {[
                pkg.used > 0 && plural(pkg.used, "sessão usada", "sessões usadas"),
                pkg.reserved > 0 && plural(pkg.reserved, "agendada", "agendadas"),
                pkg.available > 0 && `${plural(pkg.available, "sessão", "sessões")} ${pkg.state === "vencido" ? "sem usar" : "para usar"}`,
              ].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <section>
          <h3 className="mb-2 font-medium">{pkg ? "O pacote" : "Pacote de qual cuidado?"}</h3>
          {service || oldName ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-input bg-card py-2 pl-3.5 pr-2">
              <div className="min-w-0">
                <p className="font-medium leading-snug">{service?.name ?? oldName}</p>
                {service && <p className="text-xs text-muted-foreground">{brl(service.price)} avulso</p>}
              </div>
              <button type="button" onClick={() => { setServiceId(""); setOldName(null); }} aria-label="Trocar o cuidado" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted">
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <ServiceSearch services={services.filter((s) => s.active)} compact={false} onPick={setServiceId} />
          )}
          <div className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-5">
            <div>
              <p className="mb-1.5 text-sm font-medium text-foreground/80">Sessões</p>
              <Stepper label="Sessões" value={sessions} onChange={setSessions} min={Math.max(1, taken)} max={100} />
            </div>
            <Field label="Valor do pacote (R$)">
              <Input inputMode="decimal" placeholder="0,00" value={price} onChange={(e) => { setPrice(e.target.value); setPriceTouched(true); }} />
            </Field>
          </div>
          {priceNum > 0 && (
            <p className="mt-2 text-sm text-muted-foreground">
              Sai a {brl(priceNum / sessions)} por sessão
              {service && Number(service.price) * sessions - priceNum > 0.001 && `, desconto de ${brl(Number(service.price) * sessions - priceNum)}`}.
            </p>
          )}
        </section>
        <PaymentSection open={payOpen} onOpen={() => setPayOpen(true)} payment={payment} onPayment={setPayment} amount={priceNum} paidAt={paidAt} onPaidAt={setPaidAt} />
        <div className="space-y-2">
          <ValiditySection value={validity} onChange={setValidity} paidAt={paidAt || today} periods={PERIODS} />
          <NotesField open={notesOpen} onOpen={() => setNotesOpen(true)} value={notes} onChange={setNotes} placeholder="Ex.: presente de aniversário" />
        </div>
      </div>
    </Sheet>
  );
}
