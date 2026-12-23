import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { cx } from "./ui";

/** Painéis abertos, do primeiro ao que está por cima: Esc fecha só o último */
const openSheets: object[] = [];

/**
 * Painel que sobe de baixo no celular e vira janela central no computador.
 * `wide`: formulário grande. Tela cheia no celular e janela larga no computador, com o conteúdo cuidando das próprias margens.
 */
export function Sheet({ open, onClose, title, children, footer, wide, actions }: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** Ao lado do X (ex.: menu “···”) */
  actions?: ReactNode;
}) {
  const id = useRef({}).current;
  useEffect(() => {
    if (!open) return;
    openSheets.push(id);
    return () => {
      openSheets.splice(openSheets.indexOf(id), 1);
    };
  }, [open, id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && openSheets[openSheets.length - 1] === id && onClose();
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [open, onClose, id]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-6" role="dialog" aria-modal="true">
      <button type="button" aria-label="Fechar" className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
      <div
        className={cx(
          "animate-sheet relative flex w-full flex-col bg-background shadow-2xl md:rounded-[1.75rem]",
          wide ? "h-[100dvh] md:h-auto md:max-h-[92svh] md:max-w-4xl" : "max-h-[92svh] rounded-t-[1.75rem] md:max-w-lg",
        )}
      >
        <div
          className="flex items-center justify-between gap-3 border-b border-border/70 px-5 py-4"
          // Tela cheia no iPhone: o título não fica embaixo do relógio
          style={wide ? { paddingTop: "max(1rem, env(safe-area-inset-top))" } : undefined}
        >
          <h2 className="font-serif text-2xl font-medium leading-tight">{title}</h2>
          <div className="flex shrink-0 items-center gap-1">
            {actions}
            <button type="button" onClick={onClose} aria-label="Fechar" className="grid h-9 w-9 place-items-center rounded-full text-muted-foreground hover:bg-muted">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
        <div className={cx("min-h-0 flex-1 overflow-y-auto", !wide && "px-5 py-5")}>{children}</div>
        {footer && (
          <div
            className="border-t border-border/70 px-5 pt-4"
            // Espaço embaixo igual ao de cima, ou maior no iPhone (área da barra de gestos)
            style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
