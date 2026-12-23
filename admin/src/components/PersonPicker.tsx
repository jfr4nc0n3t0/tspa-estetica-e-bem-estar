import { useMemo } from "react";
import { X } from "lucide-react";
import { nameKey, normalize, phone, phoneKey } from "../lib/format";
import type { ClientSearchOption } from "./ClientSearch";
import { Input } from "./ui";

/** Pessoa escolhida: cliente cadastrada (id), nova (cadastra ao salvar) ou só o texto digitado na busca */
export type Person = { mode: "existing" | "new"; id: string | null; query: string; newName: string; newWhatsapp: string };

export const NO_PERSON: Person = { mode: "existing", id: null, query: "", newName: "", newWhatsapp: "" };

/** "Nova cliente" com o mesmo WhatsApp ou nome de uma já cadastrada */
export function samePerson(p: Person, clients: ClientSearchOption[]) {
  if (p.mode !== "new") return null;
  const pk = phoneKey(p.newWhatsapp);
  const nk = nameKey(p.newName);
  const byPhone = pk.length >= 10 ? clients.find((c) => c.whatsapp && phoneKey(c.whatsapp) === pk) : undefined;
  if (byPhone) return { client: byPhone, by: "WhatsApp" as const };
  const byName = nk.length >= 2 ? clients.find((c) => nameKey(c.name) === nk) : undefined;
  return byName ? { client: byName, by: "nome" as const } : null;
}

/** Quem compra / quem ganha: busca uma cliente ou cadastra outra ali mesmo */
export function PersonPicker({ title, clients, value, onChange, excludeId, hint }: {
  title: string;
  clients: ClientSearchOption[];
  value: Person;
  onChange: (p: Person) => void;
  /** Não aparece na busca (quem compra, ao escolher quem ganha) */
  excludeId?: string | null;
  hint?: string;
}) {
  const set = (patch: Partial<Person>) => onChange({ ...value, ...patch });
  const typed = value.query.trim();
  const selected = value.id ? clients.find((c) => c.id === value.id) : undefined;
  const matches = useMemo(() => {
    const q = normalize(typed);
    if (!q) return [];
    return clients.filter((c) => c.id !== excludeId && (normalize(c.name).includes(q) || (c.whatsapp ?? "").includes(q))).slice(0, 6);
  }, [clients, typed, excludeId]);
  const same = samePerson(value, clients);
  const createNew = () => set({ mode: "new", id: null, newName: typed || value.newName });

  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="font-medium">{title}</h3>
        {!selected && (
          <button type="button" className="text-sm font-medium text-primary" onClick={() => (value.mode === "existing" ? createNew() : set({ mode: "existing" }))}>
            {value.mode === "existing" ? "+ Nova cliente" : "Escolher existente"}
          </button>
        )}
      </div>
      {value.mode === "new" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Input placeholder="Nome" aria-label={`${title} Nome`} value={value.newName} onChange={(e) => set({ newName: e.target.value })} />
          <Input
            placeholder="WhatsApp (opcional)"
            aria-label={`${title} WhatsApp`}
            inputMode="tel"
            value={value.newWhatsapp}
            onChange={(e) => set({ newWhatsapp: e.target.value })}
          />
          {same && (
            <p className="rounded-xl bg-ochre/10 px-3.5 py-2.5 text-sm sm:col-span-2" role="status">
              {same.by === "WhatsApp" ? "Esse WhatsApp já é de " : "Já existe uma cliente chamada "}
              <strong>{same.client.name}</strong>.{" "}
              <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => onChange({ ...NO_PERSON, id: same.client.id })}>
                Usar esta cliente
              </button>
            </p>
          )}
          <p className="text-xs text-muted-foreground sm:col-span-2">Ela entra em Clientes ao salvar.</p>
        </div>
      ) : selected ? (
        <div className="flex items-center justify-between rounded-xl border border-input bg-card px-3.5 py-2.5">
          <div className="min-w-0">
            <p className="truncate font-medium">{selected.name}</p>
            {selected.whatsapp && <p className="text-sm text-muted-foreground">{phone(selected.whatsapp)}</p>}
          </div>
          <button type="button" onClick={() => onChange(NO_PERSON)} aria-label={`Trocar ${selected.name}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-full hover:bg-muted">
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <div className="relative">
          <Input placeholder="Buscar por nome ou WhatsApp" aria-label={title} value={value.query} onChange={(e) => set({ query: e.target.value })} autoComplete="off" />
          {matches.length > 0 && (
            <ul className="absolute inset-x-0 top-12 z-20 overflow-hidden rounded-xl border border-border bg-card shadow-lg">
              {matches.map((c) => (
                <li key={c.id}>
                  <button type="button" className="w-full px-3.5 py-2.5 text-left hover:bg-muted" onClick={() => onChange({ ...NO_PERSON, id: c.id })}>
                    <span className="font-medium">{c.name}</span>
                    {c.whatsapp && <span className="ml-2 text-sm text-muted-foreground">{phone(c.whatsapp)}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {typed && matches.length === 0 ? (
            <p className="mt-1.5 text-sm text-muted-foreground">
              Nenhuma cliente encontrada.{" "}
              <button type="button" className="font-medium text-primary" onClick={createNew}>
                Cadastrar “{typed}”
              </button>
            </p>
          ) : (
            !typed && hint && <p className="mt-1.5 text-xs text-muted-foreground">{hint}</p>
          )}
        </div>
      )}
    </section>
  );
}
