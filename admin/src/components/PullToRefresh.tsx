import { useEffect, useRef, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { useAppData } from "../lib/appData";
import { cx } from "./ui";

/** Quanto puxar (px, já com a resistência) para atualizar ao soltar */
const TRIGGER = 70;
const MAX = 110;

/**
 * Celular: puxar a tela para baixo, no topo, atualiza a página (como nos aplicativos).
 * A tela atual é montada de novo, então busca tudo outra vez; o selo de pendências também.
 * Não age com uma janela (Sheet) aberta nem no computador.
 */
export function PullToRefresh({ children }: { children: ReactNode }) {
  const { refreshPending, refreshServices, refreshProfessionals, refreshSettings } = useAppData();
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [key, setKey] = useState(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  const pullRef = useRef(0);
  const busy = useRef(false);

  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 767px)");

    function onStart(e: TouchEvent) {
      start.current = null;
      if (!mobile.matches || busy.current || e.touches.length !== 1) return;
      if (window.scrollY > 0 || document.body.style.overflow === "hidden") return;
      const target = e.target;
      if (target instanceof Element && target.closest("[role=dialog], input, textarea, select")) return;
      start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }

    function onMove(e: TouchEvent) {
      if (!start.current) return;
      const dy = e.touches[0].clientY - start.current.y;
      const dx = Math.abs(e.touches[0].clientX - start.current.x);
      // Puxão para cima, de lado, ou a página já rolou: não é "puxar para atualizar"
      if (dy <= 0 || dx > dy || window.scrollY > 0) {
        if (pullRef.current) {
          pullRef.current = 0;
          setPull(0);
        }
        if (dy < 0 || dx > dy) start.current = null;
        return;
      }
      const next = Math.min(MAX, dy * 0.45);
      pullRef.current = next;
      setPull(next);
    }

    async function onEnd() {
      if (!start.current) return;
      start.current = null;
      const reached = pullRef.current >= TRIGGER;
      pullRef.current = 0;
      if (!reached) {
        setPull(0);
        return;
      }
      busy.current = true;
      setRefreshing(true);
      setPull(TRIGGER * 0.75);
      navigator.vibrate?.(10);
      const minDelay = new Promise((r) => setTimeout(r, 650));
      setKey((k) => k + 1);
      await Promise.allSettled([refreshPending(), refreshServices(), refreshProfessionals(), refreshSettings(), minDelay]);
      setRefreshing(false);
      setPull(0);
      busy.current = false;
    }

    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: true });
    window.addEventListener("touchend", onEnd);
    window.addEventListener("touchcancel", onEnd);
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", onEnd);
    };
  }, [refreshPending, refreshServices, refreshProfessionals, refreshSettings]);

  const progress = Math.min(1, pull / TRIGGER);
  const dragging = pull > 0 && !refreshing;

  return (
    <>
      <div
        className="pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center md:hidden"
        style={{
          transform: `translateY(${pull - 44}px)`,
          opacity: pull > 4 ? 1 : 0,
          transition: dragging ? "none" : "transform 250ms ease, opacity 200ms ease",
        }}
        aria-hidden={!refreshing}
        role={refreshing ? "status" : undefined}
      >
        <span className="mt-[env(safe-area-inset-top)] grid h-10 w-10 place-items-center rounded-full border border-border bg-card shadow-lg">
          <RefreshCw
            className={cx("h-[18px] w-[18px]", progress >= 1 || refreshing ? "text-primary" : "text-muted-foreground", refreshing && "animate-spin")}
            style={refreshing ? undefined : { transform: `rotate(${progress * 270}deg)` }}
          />
          {refreshing && <span className="sr-only">Atualizando…</span>}
        </span>
      </div>
      <div
        key={key}
        style={{
          transform: pull ? `translateY(${pull * 0.5}px)` : undefined,
          transition: dragging ? "none" : "transform 250ms ease",
        }}
      >
        {children}
      </div>
    </>
  );
}
