import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { Input } from "./ui";
import { normalize, phone } from "../lib/format";

export type ClientSearchOption = { id: string; name: string; whatsapp: string | null };

/**
 * Busca de cliente por nome ou WhatsApp (a mesma do agendamento).
 * Escolhida, mostra o cartão com o nome e um X para trocar.
 */
export function ClientSearch({
  clients,
  value,
  onChange,
  onCreate,
  locked = false,
}: {
  clients: ClientSearchOption[];
  value: string;
  onChange: (id: string) => void;
  /** Sem resultado: oferece cadastrar com o nome digitado */
  onCreate?: (name: string) => void;
  /** Não deixa trocar (ex.: editando um agendamento) */
  locked?: boolean;
}) {
  const [query, setQuery] = useState("");
  const selected = clients.find((c) => c.id === value);
  const matches = useMemo(() => {
    const q = normalize(query.trim());
    if (!q) return [];
    return clients.filter((c) => normalize(c.name).includes(q) || (c.whatsapp ?? "").includes(q)).slice(0, 6);
  }, [clients, query]);

  if (selected) {
    return (
      <div className="flex items-center justify-between rounded-xl border border-input bg-card px-3.5 py-2.5">
        <div>
          <p className="font-medium">{selected.name}</p>
          {selected.whatsapp && <p className="text-sm text-muted-foreground">{phone(selected.whatsapp)}</p>}
        </div>
        {!locked && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              onChange("");
            }}
            aria-label="Trocar cliente"
            className="grid h-8 w-8 place-items-center rounded-full hover:bg-muted"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="relative">
      <Input placeholder="Buscar por nome ou WhatsApp" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
      {matches.length > 0 && (
        <ul className="absolute inset-x-0 top-12 z-10 overflow-hidden rounded-xl border border-border bg-card shadow-lg">
          {matches.map((c) => (
            <li key={c.id}>
              <button type="button" className="w-full px-3.5 py-2.5 text-left hover:bg-muted" onClick={() => onChange(c.id)}>
                <span className="font-medium">{c.name}</span>
                {c.whatsapp && <span className="ml-2 text-sm text-muted-foreground">{phone(c.whatsapp)}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.trim() && matches.length === 0 && (
        <p className="mt-1.5 text-sm text-muted-foreground">
          Nenhuma cliente encontrada.{" "}
          {onCreate ? (
            <button type="button" className="font-medium text-primary" onClick={() => onCreate(query.trim())}>
              Cadastrar “{query.trim()}”
            </button>
          ) : (
            "Cadastre em Clientes."
          )}
        </p>
      )}
    </div>
  );
}
