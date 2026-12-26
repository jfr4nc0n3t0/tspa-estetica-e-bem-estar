import { useEffect, useState } from "react";
import { startOfMonth } from "date-fns";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { saveFees, type CardFees } from "../lib/fees";
import { toDateInput } from "../lib/format";
import { Sheet } from "./Sheet";
import { useToast } from "./Toast";
import { Button, Field, Input, Select } from "./ui";

const GROUPS: { title: string; hint?: string; fields: { key: keyof CardFees; label: string }[] }[] = [
  {
    title: "Pix e débito na maquininha",
    fields: [
      { key: "pix_maquininha", label: "Pix" },
      { key: "debito_visa_master", label: "Débito Visa e Mastercard" },
      { key: "debito_outros", label: "Débito outras bandeiras" },
    ],
  },
  {
    title: "Crédito na maquininha",
    hint: "O acréscimo ao mês entra quando a venda é parcelada e o TSpa assume.",
    fields: [
      { key: "credito_visa_vista", label: "Visa à vista" },
      { key: "credito_visa_parcelado", label: "Visa parcelado" },
      { key: "credito_outros_vista", label: "Mastercard e outras à vista" },
      { key: "credito_outros_parcelado", label: "Mastercard e outras parcelado" },
      { key: "credito_mes", label: "Acréscimo ao mês" },
    ],
  },
  {
    title: "Link de pagamento",
    fields: [
      { key: "link_vista", label: "À vista" },
      { key: "link_ate6", label: "2x a 6x" },
      { key: "link_acima6", label: "7x a 18x" },
      { key: "link_mes", label: "Acréscimo ao mês" },
    ],
  },
];

type Scope = "novos" | "mes" | "todos";

/** Taxas da maquininha e do link. Mudar só vale para os próximos pagamentos, a não ser que peça para refazer */
export function FeesSheet({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const { settings, refreshSettings } = useAppData();
  const toast = useToast();
  const [form, setForm] = useState<Record<string, string>>({});
  const [scope, setScope] = useState<Scope>("novos");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(Object.fromEntries(Object.entries(settings.card_fees).map(([k, v]) => [k, String(v).replace(".", ",")])));
    setScope("novos");
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function save() {
    const next = { ...settings.card_fees };
    for (const { title, fields } of GROUPS)
      for (const { key, label } of fields) {
        const text = (form[key] ?? "").trim().replace(",", ".");
        const n = Number(text);
        if (!text || Number.isNaN(n) || n < 0 || n > 30) return setError(`${title}, ${label}: digite uma taxa entre 0 e 30.`);
        next[key] = n;
      }
    setSaving(true);
    setError(null);
    try {
      await saveFees(next, scope === "novos" ? null : scope === "mes" ? toDateInput(startOfMonth(new Date())) : "2000-01-01");
      await refreshSettings();
      toast("Taxas salvas.");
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
      title="Taxas do cartão"
      footer={
        <>
          {error && <p role="alert" className="mb-3 rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{error}</p>}
          <Button className="w-full" onClick={save} loading={saving}>Salvar taxas</Button>
        </>
      }
    >
      <div className="space-y-7">
        <p className="-mb-2 text-sm text-muted-foreground">Em %, como aparecem na sua conta do PagBank. O Financeiro desconta a taxa de cada pagamento.</p>
        {GROUPS.map((g) => (
          <section key={g.title}>
            <h3 className="font-medium">{g.title}</h3>
            {g.hint && <p className="mt-0.5 text-xs text-muted-foreground">{g.hint}</p>}
            <div className="mt-2 grid grid-cols-2 items-end gap-3">
              {g.fields.map((f) => (
                <Field key={f.key} label={f.label}>
                  <Input inputMode="decimal" value={form[f.key] ?? ""} onChange={(e) => setForm((v) => ({ ...v, [f.key]: e.target.value }))} className="tabular-nums" />
                </Field>
              ))}
            </div>
          </section>
        ))}
        <Field label="Aplicar em">
          <Select value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
            <option value="novos">Só nos próximos pagamentos</option>
            <option value="mes">Refazer também os deste mês</option>
            <option value="todos">Refazer todos os já lançados</option>
          </Select>
        </Field>
      </div>
    </Sheet>
  );
}
