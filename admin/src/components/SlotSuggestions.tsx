import { useMemo, useState } from "react";
import { addDays, parseISO } from "date-fns";
import { X } from "lucide-react";
import { useAppData } from "../lib/appData";
import { fmt, toDateInput } from "../lib/format";
import { useLoad } from "../lib/hooks";
import { nowTs } from "../lib/pending";
import { BUFFER_MINUTES, suggestSlots, suggestionDays, type Period, type SlotRequest, type SlotSuggestion } from "../lib/slots";
import { run, supabase } from "../lib/supabase";
import type { Appointment } from "../lib/types";
import { Segmented } from "./ui";

/** Horários livres perto do que foi pedido. Tocar em um preenche o agendamento (não salva). */
export function SlotSuggestions({ request, onPick, onClose }: {
  request: Omit<SlotRequest, "period" | "professionalIds">;
  onPick: (slot: SlotSuggestion) => void;
  onClose: () => void;
}) {
  const { settings, professionals, professionalName } = useAppData();
  const [period, setPeriod] = useState<Period>("qualquer");
  const days = suggestionDays(request.date, toDateInput(new Date()));
  const from = days[0];
  const until = toDateInput(addDays(parseISO(days[days.length - 1]), 1));

  const { data, loading, error, reload } = useLoad(
    () =>
      run(supabase.from("appointments").select("*").gte("starts_at", `${from}T00:00:00`).lt("starts_at", `${until}T00:00:00`)) as Promise<Appointment[]>,
    [from, until],
  );

  const activeIds = professionals.filter((p) => p.active).map((p) => p.id);
  const key = JSON.stringify([request, activeIds, period]);
  const slots = useMemo(
    () => (data ? suggestSlots({ ...request, professionalIds: activeIds, period }, data, settings, nowTs()) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, settings, key],
  );

  function reason(s: SlotSuggestion) {
    if (s.takesLunch) return "Pega o horário do almoço";
    if (s.date === request.date && s.time === request.time) {
      return s.professionalId && s.professionalId !== request.professionalId ? "Mesmo horário, outra profissional" : "O horário escolhido está livre";
    }
    if (s.crossesLunch) return "Segue pelo almoço";
    if (s.time === request.time) return "Mesmo horário, outro dia";
    if (s.adjacent) return "Perto de outro atendimento, sem buraco na agenda";
    return null;
  }

  return (
    <section className="rounded-2xl border border-primary/35 bg-primary/[0.06] p-3.5" aria-label="Horários sugeridos">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Horários sugeridos</p>
          <p className="text-xs text-muted-foreground">
            {request.durationMin} min, com {BUFFER_MINUTES} min de margem entre atendimentos
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Fechar sugestões" className="-mr-1 -mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted">
          <X className="h-4 w-4" />
        </button>
      </div>
      <Segmented
        className="mt-3"
        value={period}
        onChange={setPeriod}
        options={[
          { value: "qualquer", label: "Qualquer" },
          { value: "manha", label: "Manhã" },
          { value: "tarde", label: "Tarde" },
        ]}
      />
      <div className="mt-3" aria-live="polite">
        {error ? (
          <p className="text-sm text-danger">
            {error}{" "}
            <button type="button" onClick={reload} className="font-medium underline underline-offset-2">
              Tentar de novo
            </button>
          </p>
        ) : loading ? (
          <p className="text-sm text-muted-foreground">Procurando horários…</p>
        ) : slots.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nenhum horário livre {period === "manha" ? "de manhã " : period === "tarde" ? "à tarde " : ""}
            {request.maxDate && request.maxDate < days[days.length - 1]
              ? `até ${fmt(`${request.maxDate}T00:00:00`, "dd/MM")}, quando vence o pacote ou o vale.`
              : "em duas semanas. Tente outra data."}
          </p>
        ) : (
          <ul className="space-y-2">
            {slots.map((s) => {
              const why = reason(s);
              return (
                <li key={`${s.date}${s.time}`}>
                  <button
                    type="button"
                    onClick={() => onPick(s)}
                    className="flex w-full items-center gap-3 rounded-xl border border-input bg-card px-3.5 py-2.5 text-left hover:border-primary/60"
                  >
                    <span className="w-12 shrink-0 text-lg font-medium tabular-nums">{s.time}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm">
                        {fmt(`${s.date}T00:00:00`, "EEEEEE, dd/MM")}
                        {s.professionalId && ` · ${professionalName(s.professionalId)}`} · Sala {s.room}
                      </span>
                      {why && <span className={s.takesLunch ? "block text-xs text-ochre" : "block text-xs text-muted-foreground"}>{why}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
