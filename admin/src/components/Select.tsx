import { Children, isValidElement, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover } from "./Popover";
import { cx } from "./ui";

type Option = { value: string; label: string; disabled: boolean };

/** Texto de um nó ({s.name} · {brl(x)} vira "Massagem · R$ 130,00") */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

/** "Escolha o serviço…", "Escolha a cliente": texto de quem ainda não escolheu */
const isPrompt = (label: string) => /^escolha\b/i.test(label.trim());

/** Lê as <option> (também dentro de fragmentos e listas), como o select do navegador */
function readOptions(children: ReactNode, out: Option[] = []): Option[] {
  Children.forEach(children, (child) => {
    if (!isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>(child)) return;
    if (child.type === "option") {
      const label = textOf(child.props.children);
      out.push({ value: child.props.value !== undefined ? String(child.props.value) : label, label, disabled: Boolean(child.props.disabled) });
    } else if (child.props.children) {
      readOptions(child.props.children, out);
    }
  });
  return out;
}

/**
 * Lista de escolha no estilo do painel (no lugar do select do sistema).
 * Usa-se igual ao <select>: filhos <option> e onChange(e) com e.target.value.
 * `trigger`: conteúdo próprio do botão (ex.: link "Adicionar serviço").
 */
export function Select({
  value,
  onChange,
  children,
  className,
  disabled,
  trigger,
  id,
  "aria-label": ariaLabel,
}: {
  value?: string | number;
  onChange?: (e: { target: { value: string } }) => void;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  trigger?: ReactNode;
  id?: string;
  "aria-label"?: string;
}) {
  const options = readOptions(children);
  const current = value === undefined ? undefined : String(value);
  const selected = options.find((o) => o.value === current) ?? options[0];
  const list = useRef<HTMLUListElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const items = () => [...(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
  function move(e: KeyboardEvent, step: number) {
    e.preventDefault();
    const all = items();
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[Math.min(all.length - 1, Math.max(0, i + step))]?.focus();
  }

  return (
    <Popover
      align="start"
      matchWidth
      className="max-h-[min(20rem,60svh)] min-w-44 max-w-[min(28rem,calc(100vw-1rem))] p-1"
      onOpenChange={(open) => {
        if (!open) return;
        // Abriu: leva o foco (e a rolagem) para a opção escolhida
        requestAnimationFrame(() => {
          const el = list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? items()[0];
          el?.scrollIntoView({ block: "nearest" });
          el?.focus({ preventScroll: true });
        });
      }}
      trigger={({ open, toggle }) => (
        <button
          ref={button}
          id={id}
          type="button"
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={ariaLabel}
          onClick={toggle}
          onKeyDown={(e) => {
            if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              toggle();
            }
          }}
          className={
            trigger
              ? cx("text-left", className)
              : cx(
                  "flex h-11 w-full items-center justify-between gap-2 rounded-xl border bg-card pl-3.5 pr-3 text-left text-[16px] text-foreground transition-colors focus:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 disabled:opacity-60",
                  open ? "border-primary ring-2 ring-primary/20" : "border-input",
                  className,
                )
          }
        >
          {trigger ?? (
            <>
              <span className={cx("min-w-0 truncate", !selected?.value && "text-muted-foreground")}>{selected?.label ?? ""}</span>
              <ChevronDown className={cx("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden="true" />
            </>
          )}
        </button>
      )}
    >
      {(close) => (
        <ul
          ref={list}
          role="listbox"
          aria-label={ariaLabel}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") move(e, 1);
            else if (e.key === "ArrowUp") move(e, -1);
            else if (e.key === "Home") move(e, -999);
            else if (e.key === "End") move(e, 999);
            else if (e.key === "Tab") close();
          }}
        >
          {/* Opção vazia que só pede para escolher ("Escolha…", "Adicionar serviço") é rótulo, não entra na lista */}
          {options.filter((o) => o.value || !(trigger || isPrompt(o.label))).map((o) => {
            const isSel = trigger ? o.value === current : o.value === selected?.value;
            return (
              <li key={o.value} role="presentation">
                <button
                  type="button"
                  role="option"
                  aria-selected={isSel}
                  disabled={o.disabled}
                  onClick={() => {
                    close();
                    button.current?.focus({ preventScroll: true });
                    if (o.value !== current) onChange?.({ target: { value: o.value } });
                  }}
                  className={cx(
                    "flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[15px] transition-colors focus:bg-muted focus:outline-none disabled:opacity-40",
                    isSel ? "font-medium text-primary" : "text-foreground hover:bg-muted",
                    !o.value && !isSel && "text-muted-foreground",
                  )}
                >
                  <span className="min-w-0 flex-1">{o.label}</span>
                  {isSel && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Popover>
  );
}
