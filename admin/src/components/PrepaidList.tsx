import { Check, Wallet } from "lucide-react";
import { brl } from "../lib/format";

/** Um pagamento antecipado da cliente: sessões pagas, crédito ou vale-presente */
export type PrepaidRow = {
  key: string;
  title: string;
  detail: string;
  inUse: boolean;
  /** Quanto sai dele neste agendamento */
  discount: number;
  /** Sem ação: não serve para esta data (o motivo está no detalhe) */
  onUse?: () => void;
  onRemove: () => void;
};

/** "O que ela já tem pago": o que a cliente tem para usar, com o desconto a um toque */
export function PrepaidList({ name, rows }: { name: string; rows: PrepaidRow[] }) {
  if (rows.length === 0) return null;
  const using = rows.some((r) => r.inUse);
  const others = rows.some((r) => !r.inUse && r.onUse);
  return (
    <section className="-mt-1 rounded-xl bg-ochre/15 px-3.5 py-3 text-sm" aria-label={`O que ${name} já tem pago`}>
      <h3 className="flex items-center gap-2 font-medium text-ochre">
        <Wallet className="h-4 w-4 shrink-0" aria-hidden="true" /> O que {name} já tem pago
      </h3>
      <ul className="mt-1 divide-y divide-ochre/20">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center gap-3 py-2 last:pb-0">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{r.title}</p>
              <p className="text-xs text-muted-foreground">{r.detail}</p>
            </div>
            {r.inUse ? (
              <div className="shrink-0 text-right">
                <p className="flex items-center justify-end gap-1 font-medium text-primary" role="status">
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  {r.discount > 0 ? <span className="tabular-nums">− {brl(r.discount)}</span> : "Vai descontar"}
                </p>
                <button type="button" onClick={r.onRemove} aria-label={`Não usar ${r.title}`} className="py-1 text-xs text-muted-foreground underline-offset-2 hover:underline">
                  Não usar
                </button>
              </div>
            ) : (
              r.onUse && (
                <button
                  type="button"
                  onClick={r.onUse}
                  aria-label={`Usar ${r.title}`}
                  className="inline-flex h-9 shrink-0 items-center rounded-full bg-primary px-4 font-medium text-primary-foreground hover:bg-primary/90"
                >
                  Usar
                </button>
              )
            )}
          </li>
        ))}
      </ul>
      {using && others && <p className="mt-2 text-xs text-muted-foreground">Cada agendamento desconta de um pagamento. Para usar outro também, faça um agendamento para ele.</p>}
    </section>
  );
}
