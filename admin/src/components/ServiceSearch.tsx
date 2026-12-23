import { useMemo, useRef, useState } from "react";
import { Plus, Search } from "lucide-react";
import { brl, normalize } from "../lib/format";
import type { Service } from "../lib/types";
import { Input } from "./ui";

/** Busca de cuidado: tocar mostra todos, digitar filtra. Com `compact`, começa como o link "Adicionar cuidado". */
export function ServiceSearch({ services, compact, onPick }: { services: Service[]; compact: boolean; onPick: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const matches = useMemo(() => {
    const q = normalize(query.trim());
    return services.filter((s) => normalize(s.name).includes(q));
  }, [services, query]);

  function close() {
    setOpen(false);
    setSearching(false);
    setQuery("");
  }
  function pick(id: string) {
    close();
    onPick(id);
  }

  if (compact && !searching) {
    if (services.length === 0) return null;
    return (
      <button type="button" onClick={() => { setSearching(true); setOpen(true); }} className="inline-flex h-10 items-center gap-1.5 text-sm font-medium text-primary">
        <Plus className="h-4 w-4" aria-hidden="true" /> Adicionar cuidado
      </button>
    );
  }

  return (
    <div
      ref={box}
      className="relative"
      onBlur={(e) => !box.current?.contains(e.relatedTarget) && close()}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          // Fecha só a lista, não a janela
          e.stopPropagation();
          close();
        } else if (e.key === "Enter" && open && matches[0] && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          pick(matches[0].id);
        }
      }}
    >
      <Search className="pointer-events-none absolute left-3.5 top-[1.375rem] h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input
        autoFocus={compact}
        className="pl-10"
        placeholder="Buscar cuidado"
        aria-label="Buscar cuidado"
        autoComplete="off"
        value={query}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
      />
      {open && (
        <ul className="absolute inset-x-0 top-12 z-20 max-h-64 overflow-y-auto rounded-xl border border-border bg-card shadow-lg">
          {matches.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                // No Safari o botão não recebe o foco: sem isto a lista fecharia antes do toque
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(s.id)}
                className="flex w-full items-baseline justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-muted focus:bg-muted focus:outline-none"
              >
                <span className="min-w-0">{s.name}</span>
                <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{brl(s.price)}</span>
              </button>
            </li>
          ))}
          {matches.length === 0 && <li className="px-3.5 py-2.5 text-sm text-muted-foreground">Nenhum cuidado com esse nome.</li>}
        </ul>
      )}
    </div>
  );
}
