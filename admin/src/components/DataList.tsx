import type { CSSProperties, ReactNode } from "react";
import { Card, cx } from "./ui";

export type DataColumn<T> = {
  key: string;
  header: ReactNode;
  /** Largura no grid do computador (ex.: "5rem", "minmax(0,1fr)") */
  width: string;
  cell: (row: T) => ReactNode;
};

type DataListProps<T> = {
  rows: T[];
  rowKey: (row: T) => string;
  /** Colunas da tabela (computador, a partir de md) */
  columns: DataColumn<T>[];
  /** Conteúdo da linha no celular */
  mobile: (row: T) => ReactNode;
  /** A partir de qual largura vira tabela (padrão md; use lg quando as colunas não cabem no tablet) */
  tableFrom?: "md" | "lg";
  onRowClick?: (row: T) => void;
  /** Ação fora da área clicável da linha (ex.: botão de WhatsApp), com largura fixa para alinhar */
  trailing?: (row: T) => ReactNode;
  /** Largura do espaço de `trailing` (padrão: um botão) */
  trailingClassName?: string;
  rowClassName?: (row: T) => string | false | undefined;
  /** Esmaece a lista enquanto a próxima página carrega */
  busy?: boolean;
  footer?: ReactNode;
};

/**
 * Lista responsiva: tabela com cabeçalho no computador e linhas compactas no celular.
 * Cada linha é um botão (abre o item); `trailing` fica fora do botão.
 */
export function DataList<T>({ rows, rowKey, columns, mobile, tableFrom = "md", onRowClick, trailing, trailingClassName = "w-12", rowClassName, busy, footer }: DataListProps<T>) {
  const lg = tableFrom === "lg";
  const grid: CSSProperties = { gridTemplateColumns: columns.map((c) => c.width).join(" ") };

  return (
    <Card className={cx("overflow-hidden transition-opacity", busy && "opacity-60")} aria-busy={busy || undefined}>
      <div className={cx("hidden items-center border-b border-border/70", lg ? "lg:flex" : "md:flex")} aria-hidden="true">
        <div className="grid flex-1 gap-3 py-2.5 pl-4 pr-3 text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground" style={grid}>
          {columns.map((c) => <span key={c.key}>{c.header}</span>)}
        </div>
        {trailing && <span className={cx("shrink-0", trailingClassName)} />}
      </div>

      <ul className="divide-y divide-border/70">
        {rows.map((row) => (
          <li key={rowKey(row)} className={cx("flex items-center transition-colors hover:bg-muted/50", rowClassName?.(row))}>
            <button type="button" onClick={() => onRowClick?.(row)} className="min-w-0 flex-1 py-3 pl-4 pr-3 text-left">
              <div className={lg ? "lg:hidden" : "md:hidden"}>{mobile(row)}</div>
              <div className={cx("hidden items-center gap-3", lg ? "lg:grid" : "md:grid")} style={grid}>
                {columns.map((c) => <div key={c.key} className="min-w-0">{c.cell(row)}</div>)}
              </div>
            </button>
            {trailing && <span className={cx("flex shrink-0 justify-center pr-3 max-md:empty:hidden", trailingClassName)}>{trailing(row)}</span>}
          </li>
        ))}
      </ul>

      {footer && <div className="border-t border-border/70">{footer}</div>}
    </Card>
  );
}
