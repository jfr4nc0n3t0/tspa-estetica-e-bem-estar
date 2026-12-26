import { useAppData } from "../lib/appData";
import { BRAND_LABEL, MAX_INSTALLMENTS, feeSummary, kindOf, type CardBrand, type CashMethod, type PaymentDetail } from "../lib/fees";
import { Field, Segmented, Select, cx } from "./ui";

const INSTALLMENTS = Array.from({ length: MAX_INSTALLMENTS }, (_, i) => i + 1);

/**
 * O que falta saber para descontar a taxa: bandeira, parcelas e quem paga o acréscimo.
 * Não aparece no Pix direto nem no dinheiro. Nada aqui é obrigatório: sem os dados,
 * o Financeiro avisa que a taxa ainda não foi descontada.
 */
export function PaymentDetails({ method, detail, onChange, amount, className }: {
  method: CashMethod;
  detail: PaymentDetail | null;
  onChange: (detail: PaymentDetail) => void;
  /** Valor pago, para mostrar a taxa em reais */
  amount: number;
  className?: string;
}) {
  const { settings } = useAppData();
  const kind = kindOf(method, detail);
  if (kind === "pix" || kind === "dinheiro") return null;

  const askBrand = kind === "credito" || kind === "debito";
  const askInstallments = kind === "credito" || kind === "link";
  const n = detail?.installments ?? 1;
  const set = (patch: Partial<PaymentDetail>) => onChange({ via: "maquininha", ...detail, ...patch });
  const summary = feeSummary(Number.isNaN(amount) ? 0 : amount, method, detail, settings.card_fees);

  return (
    <div className={cx("space-y-3", className)}>
      {(askBrand || askInstallments) && (
        <div className={cx("grid gap-3", askBrand && askInstallments && "grid-cols-2")}>
          {askBrand && (
            <Field label="Bandeira">
              <Select value={detail?.brand ?? ""} onChange={(e) => set({ brand: (e.target.value || undefined) as CardBrand | undefined })}>
                <option value="">Escolha</option>
                {(Object.keys(BRAND_LABEL) as CardBrand[]).map((b) => <option key={b} value={b}>{BRAND_LABEL[b]}</option>)}
              </Select>
            </Field>
          )}
          {askInstallments && (
            <Field label="Parcelas">
              <Select
                value={String(n)}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  set(next === 1 ? { installments: 1, interest: undefined } : { installments: next });
                }}
              >
                {INSTALLMENTS.map((i) => <option key={i} value={i}>{i === 1 ? "À vista" : `${i}x`}</option>)}
              </Select>
            </Field>
          )}
        </div>
      )}
      {askInstallments && n > 1 && (
        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground/80">Quem paga o acréscimo do parcelado?</p>
          <Segmented<"" | "spa" | "cliente">
            value={detail?.interest ?? ""}
            onChange={(v) => v && set({ interest: v })}
            options={[
              { value: "spa", label: "TSpa" },
              { value: "cliente", label: "Cliente" },
            ]}
          />
        </div>
      )}
      <p className="text-xs text-muted-foreground" role="status">
        {summary ?? (askBrand && !detail?.brand ? "Escolha a bandeira para descontar a taxa." : n > 1 && !detail?.interest ? "Diga quem paga o acréscimo para descontar a taxa." : "Sem taxa.")}
      </p>
    </div>
  );
}
