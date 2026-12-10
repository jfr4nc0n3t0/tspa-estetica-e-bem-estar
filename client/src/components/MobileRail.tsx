import { useEffect, useRef, useState, type ReactNode } from "react";

type Breakpoint = "sm" | "md";

// Classes completas (o Tailwind só gera as que aparecem escritas no código)
const RAIL: Record<Breakpoint, string> = {
  sm: "sm:mx-0 sm:grid sm:snap-none sm:overflow-visible sm:px-0 sm:pb-0",
  md: "md:mx-0 md:grid md:snap-none md:overflow-visible md:px-0 md:pb-0",
};
const ITEM: Record<Breakpoint, string> = {
  sm: "sm:order-none sm:shrink sm:basis-auto",
  md: "md:order-none md:shrink md:basis-auto",
};
const DOTS: Record<Breakpoint, string> = { sm: "sm:hidden", md: "md:hidden" };

export type RailItem = {
  key: string;
  node: ReactNode;
  /** Aparece primeiro no celular (o de destaque) */
  first?: boolean;
  /** Classes só deste item (ex.: esconder na grade do computador) */
  className?: string;
};

/**
 * Cartões como na bio (bio.tspa.com.br): no celular ficam lado a lado, passando com o dedo,
 * com pontinhos mostrando em qual está. A partir do `from`, viram a grade de `grid`.
 */
export default function MobileRail({
  items,
  from = "sm",
  grid,
  dark = false,
  className = "",
}: {
  items: RailItem[];
  from?: Breakpoint;
  /** Classes da grade no computador, ex.: "sm:grid-cols-2 sm:gap-8" */
  grid: string;
  /** Pontinhos para fundo escuro */
  dark?: boolean;
  className?: string;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const many = items.length > 1;

  useEffect(() => {
    const el = rail.current;
    if (!el || !many) return;
    const onScroll = () => {
      // Ordem na tela (o destaque pode vir primeiro só no celular)
      const lefts = Array.from(el.children, (c) => (c as HTMLElement).offsetLeft).sort((a, b) => a - b);
      const step = lefts[1] - lefts[0] || 1;
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
      setActive(atEnd ? lefts.length - 1 : Math.round(el.scrollLeft / step));
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [many]);

  return (
    <div className={className}>
      <div
        ref={rail}
        className={`no-scrollbar relative -mx-5 flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain scroll-px-5 px-5 pb-2 ${RAIL[from]} ${grid}`}
      >
        {items.map((item) => (
          <div
            key={item.key}
            // relative: o que for "absolute" lá dentro (ex.: textos só para leitor de tela) fica preso ao cartão,
            // e não à página; senão um cartão fora da tela alarga a página e o celular dá zoom ao rolar
            className={`relative shrink-0 snap-start ${many ? "basis-[82%]" : "basis-full"} ${item.first ? "order-first" : ""} ${ITEM[from]} ${item.className ?? ""}`}
          >
            {item.node}
          </div>
        ))}
      </div>
      {many && (
        <div className={`mt-4 flex justify-center gap-1.5 ${DOTS[from]}`} aria-hidden="true">
          {items.map((item, index) => (
            <i
              key={item.key}
              className={`h-1.5 rounded-full transition-all ${
                index === active ? `w-5 ${dark ? "bg-sand" : "bg-primary"}` : `w-1.5 ${dark ? "bg-white/25" : "bg-sand"}`
              }`}
            />
          ))}
        </div>
      )}
    </div>
  );
}
