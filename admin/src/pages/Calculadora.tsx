import { useState } from "react";
import { Copy } from "lucide-react";
import { CarePicker, careTotals, toNumber, type CareItem } from "../components/SaleForm";
import { useToast } from "../components/Toast";
import { Button, Card, Field, Input, PageHeader, SectionTitle, Segmented } from "../components/ui";
import { useAppData } from "../lib/appData";
import { BRAND_LABEL, MAX_INSTALLMENTS, feeOf, quote, type CardBrand } from "../lib/fees";
import { brl } from "../lib/format";

/** Parcela mínima aceita pelo PagBank */
const MIN_INSTALLMENT = 5;
/** Acima disso, o PagBank só aceita o cartão Visa dele */
const COMMON_INSTALLMENTS = 12;

/** Para responder "quanto fica?": o que a cliente paga em cada forma e o que o TSpa recebe. Não salva nada. */
export default function Calculadora() {
  const { services, settings } = useAppData();
  const fees = settings.card_fees;
  const toast = useToast();
  const [mode, setMode] = useState<"cuidados" | "valor">("cuidados");
  const [items, setItems] = useState<CareItem[]>([]);
  const [customAmount, setCustomAmount] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [via, setVia] = useState<"maquininha" | "link">("maquininha");
  const [brand, setBrand] = useState<CardBrand>("visa");
  const [interest, setInterest] = useState<"cliente" | "spa">("cliente");
  const [showAll, setShowAll] = useState(false);

  const totals = careTotals(items, services, true);
  const entered = mode === "valor" ? toNumber(typed) : customAmount !== null ? toNumber(customAmount) : totals.sum;
  const amount = Number.isFinite(entered) && entered > 0 ? Math.round(entered * 100) / 100 : 0;

  const plans = Array.from({ length: MAX_INSTALLMENTS }, (_, i) => i + 1)
    .filter((n) => n === 1 || amount / n >= MIN_INSTALLMENT)
    .map((n) => ({ n, ...quote(amount, { via, brand: via === "link" ? undefined : brand, installments: n, interest: n > 1 ? interest : undefined }, fees) }));
  const common = plans.filter((p) => p.n <= COMMON_INSTALLMENTS);
  const visible = showAll ? plans : common;

  const upfront = [
    { label: "Pix direto ou dinheiro", receives: amount },
    ...(via === "maquininha"
      ? [
          { label: "Pix na maquininha", receives: amount - (feeOf(amount, "pix", { via }, fees) ?? 0) },
          { label: `Débito ${brand === "outros" ? "outras bandeiras" : BRAND_LABEL[brand]}`, receives: amount - (feeOf(amount, "debito", { via, brand }, fees) ?? 0) },
        ]
      : []),
  ];

  async function copy() {
    const names = mode === "cuidados" ? totals.lines.map((l) => (l.qty > 1 ? `${l.qty}× ${l.service.name}` : l.service.name)).join(" + ") : "";
    const text = [
      ...(names ? [`*${names}*`] : []),
      `À vista: ${brl(amount)}`,
      ...(common.length > 1 ? ["", "Parcelado no cartão:", ...common.slice(1).map((p) => `${p.n}x de ${brl(p.installment)}${interest === "cliente" ? ` (total ${brl(p.total)})` : ""}`)] : []),
      ...(interest === "cliente" && common.length > 1 ? ["", "Os valores parcelados são uma simulação e são confirmados na hora do pagamento."] : []),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast("Valores copiados.");
    } catch {
      toast("Não foi possível copiar.", "error");
    }
  }

  return (
    <>
      <PageHeader title="Calculadora" subtitle="Quanto fica em cada forma de pagamento" />

      <div className="grid gap-4 md:grid-cols-2 md:items-start">
        <Card className="space-y-5 p-4 sm:p-5">
          <section>
            <Segmented
              value={mode}
              onChange={setMode}
              className="mb-3"
              options={[
                { value: "cuidados", label: "Cuidados" },
                { value: "valor", label: "Um valor" },
              ]}
            />
            {mode === "cuidados" ? (
              <CarePicker
                totals={totals}
                services={services}
                onItems={(update) => {
                  setItems(update);
                  setCustomAmount(null);
                }}
                customAmount={customAmount}
                onCustomAmount={setCustomAmount}
                amountLabel="Valor (R$)"
              />
            ) : (
              <Field label="Valor (R$)">
                <Input inputMode="decimal" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="0,00" />
              </Field>
            )}
          </section>

          <section>
            <p className="mb-1.5 text-sm font-medium text-foreground/80">Pagamento por</p>
            <Segmented
              value={via}
              onChange={setVia}
              options={[
                { value: "maquininha", label: "Maquininha" },
                { value: "link", label: "Link" },
              ]}
            />
          </section>

          {via === "maquininha" && (
            <section>
              <p className="mb-1.5 text-sm font-medium text-foreground/80">Bandeira</p>
              <Segmented value={brand} onChange={setBrand} options={(Object.keys(BRAND_LABEL) as CardBrand[]).map((b) => ({ value: b, label: BRAND_LABEL[b] }))} />
            </section>
          )}

          <section>
            <p className="mb-1.5 text-sm font-medium text-foreground/80">Quem paga o acréscimo do parcelado?</p>
            <Segmented
              value={interest}
              onChange={setInterest}
              options={[
                { value: "cliente", label: "Cliente" },
                { value: "spa", label: "TSpa" },
              ]}
            />
          </section>
        </Card>

        {amount === 0 ? (
          <Card className="px-5 py-10 text-center text-sm text-muted-foreground">
            {mode === "cuidados" ? "Escolha os cuidados para ver os valores." : "Digite o valor para ver as parcelas."}
          </Card>
        ) : (
          <Card className="p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm text-muted-foreground">Valor à vista</p>
                <p className="mt-0.5 text-[2rem] font-semibold leading-tight tabular-nums" aria-live="polite">{brl(amount)}</p>
              </div>
              <Button size="sm" variant="secondary" onClick={copy}>
                <Copy className="h-4 w-4" aria-hidden="true" /> Copiar
              </Button>
            </div>

            <SectionTitle action={<span className="text-xs text-muted-foreground">TSpa recebe</span>}>À vista</SectionTitle>
            <ul className="divide-y divide-border/70 border-y border-border/70">
              {upfront.map((u) => (
                <li key={u.label} className="flex items-baseline justify-between gap-3 py-2.5 text-sm">
                  <span>{u.label}</span>
                  <span className="tabular-nums text-muted-foreground">{brl(u.receives)}</span>
                </li>
              ))}
            </ul>

            <SectionTitle action={<span className="text-xs text-muted-foreground">TSpa recebe</span>}>{via === "link" ? "Link de pagamento" : "Crédito"}</SectionTitle>
            <ul className="divide-y divide-border/70 border-y border-border/70">
              {visible.map((p) => (
                <li key={p.n} className="flex items-baseline justify-between gap-3 py-2.5">
                  <span className="min-w-0">
                    <span className="font-medium tabular-nums">{p.n}x de {brl(p.installment)}</span>
                    {p.n > 1 && interest === "cliente" && <span className="block text-xs tabular-nums text-muted-foreground sm:ml-2 sm:inline">total {brl(p.total)}</span>}
                  </span>
                  <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{brl(p.receives)}</span>
                </li>
              ))}
            </ul>
            {plans.length > common.length && (
              <button type="button" onClick={() => setShowAll((v) => !v)} className="mt-1 h-10 text-sm font-medium text-primary">
                {showAll ? `Mostrar até ${COMMON_INSTALLMENTS}x` : `Ver até ${plans[plans.length - 1].n}x`}
              </button>
            )}
            {showAll && plans.length > common.length && <p className="text-xs text-muted-foreground">Acima de 12x, só com o cartão Visa do PagBank.</p>}
            <p className="mt-2 text-xs text-muted-foreground">
              Simulação com as suas taxas do PagBank. Confirme o valor da parcela {via === "link" ? "no link" : "na maquininha"} antes de cobrar.
            </p>
          </Card>
        )}
      </div>
    </>
  );
}
