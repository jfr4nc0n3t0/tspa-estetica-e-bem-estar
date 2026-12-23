import { addDays, addMinutes, parseISO } from "date-fns";
import { durationBetween, minutesOfDay, minutesToTime, timeToMinutes, toLocalTimestamp } from "./format";
import { ACTIVE_STATUSES, type Appointment, type Settings } from "./types";

export const SLOT_MINUTES = 30;

/** Horários de início possíveis (blocos de 30 min) entre abertura e fechamento. */
export function slotTimes(settings: Settings) {
  const open = timeToMinutes(settings.open_time);
  const close = timeToMinutes(settings.close_time);
  const list: string[] = [];
  for (let m = open; m < close; m += SLOT_MINUTES) list.push(minutesToTime(m));
  return list;
}

/**
 * Fim da grade da agenda (minutos do dia): o fechamento, ou mais tarde se algum
 * atendimento termina depois dele. Também devolve os horários extras (depois do fechamento).
 */
export function gridEnd(settings: Settings, appointments: Pick<Appointment, "starts_at" | "ends_at" | "status">[]) {
  const close = timeToMinutes(settings.close_time);
  let end = close;
  for (const a of appointments) {
    if (a.status === "cancelado" || a.ends_at.slice(0, 10) !== a.starts_at.slice(0, 10)) continue;
    end = Math.max(end, Number(a.ends_at.slice(11, 13)) * 60 + Number(a.ends_at.slice(14, 16)));
  }
  end = Math.ceil(end / SLOT_MINUTES) * SLOT_MINUTES;
  const extra: string[] = [];
  for (let m = close; m < end; m += SLOT_MINUTES) extra.push(minutesToTime(m));
  return { end, extra };
}

export function buildRange(date: string, time: string, durationMin: number) {
  const start = parseISO(`${date}T${time}:00`);
  const end = addMinutes(start, durationMin);
  return { starts_at: toLocalTimestamp(start), ends_at: toLocalTimestamp(end) };
}

type Candidate = {
  id?: string;
  starts_at: string;
  ends_at: string;
  room: 1 | 2;
  needs_professional: boolean;
  professional_id: string | null;
  status: Appointment["status"];
};

/**
 * Mesmas regras do banco, checadas antes de salvar para dar uma mensagem clara.
 * (O banco confere de novo, então nada passa mesmo se esta checagem falhar.)
 */
export function findConflict(
  candidate: Candidate,
  others: Appointment[],
  settings: Settings,
  professionalName: (id: string | null) => string = () => "",
): string | null {
  if (!ACTIVE_STATUSES.includes(candidate.status)) return null;

  if (candidate.room === 2 && !settings.room2_enabled) {
    return "A Sala 2 está desativada. Ative em Mais → Ajustes para usá-la.";
  }

  const startDay = candidate.starts_at.slice(0, 10);
  const endDay = candidate.ends_at.slice(0, 10);
  const startTime = candidate.starts_at.slice(11, 16);
  const open = settings.open_time.slice(0, 5);
  const close = settings.close_time.slice(0, 5);
  // Começa dentro do horário de funcionamento; pode terminar depois do fechamento (no mesmo dia)
  if (startDay !== endDay || startTime < open || startTime >= close) {
    return `Fora do horário de funcionamento (${open} às ${close}).`;
  }

  for (const other of others) {
    if (other.id === candidate.id || !ACTIVE_STATUSES.includes(other.status)) continue;
    const overlaps = candidate.starts_at < other.ends_at && other.starts_at < candidate.ends_at;
    if (!overlaps) continue;
    const who = other.clients?.name ? ` (${other.clients.name}, ${other.starts_at.slice(11, 16)})` : "";
    if (other.room === candidate.room) return `A Sala ${candidate.room} já está ocupada nesse horário${who}.`;
    if (candidate.professional_id && other.professional_id === candidate.professional_id) {
      const name = professionalName(candidate.professional_id) || "A profissional";
      return `${name} já está atendendo nesse horário${who}.`;
    }
  }
  return null;
}

// ----- Sugestão de horário -----

/** Tempo entre um atendimento e outro nas sugestões: arrumar a sala e absorver atrasos */
export const BUFFER_MINUTES = 15;
/** Quantos dias à frente procurar, contando o dia pedido */
const SEARCH_DAYS = 14;
/** Almoço sem horário fixo: as sugestões evitam esta hora, mas um serviço longo que começa antes pode passar por ela */
const LUNCH_START = 12 * 60;
const LUNCH_END = 13 * 60;
const LONG_SERVICE_MINUTES = 60;

export type Period = "qualquer" | "manha" | "tarde";

export type SlotRequest = {
  date: string;
  time: string;
  durationMin: number;
  needsProfessional: boolean;
  /** Preferida: as outras entram só como alternativa */
  professionalId: string;
  /** Profissionais ativas */
  professionalIds: string[];
  room: 1 | 2;
  /** Remarcando: não conta como ocupado o próprio atendimento */
  appointmentId?: string;
  /** Último dia possível (validade do pacote ou do vale) */
  maxDate?: string | null;
  period?: Period;
};

export type SlotSuggestion = {
  date: string;
  time: string;
  professionalId: string | null;
  room: 1 | 2;
  /** Começa no almoço, ou é curto e passa por ele */
  takesLunch: boolean;
  /** Serviço longo que começa antes do meio-dia e segue pelo almoço */
  crossesLunch: boolean;
  /** Logo antes ou depois de outro atendimento: não deixa buraco na agenda */
  adjacent: boolean;
};

/** Dias que a busca olha: do dia pedido (ou de hoje, se ele já passou) em diante */
export function suggestionDays(date: string, today: string) {
  const first = date > today ? date : today;
  return Array.from({ length: SEARCH_DAYS }, (_, i) => toLocalTimestamp(addDays(parseISO(first), i)).slice(0, 10));
}

/**
 * Melhores horários livres a partir do dia pedido, em ordem de dia e hora.
 * `now` é o horário local ("2026-12-22T10:00:00").
 */
export function suggestSlots(req: SlotRequest, appointments: Appointment[], settings: Settings, now: string, limit = 5): SlotSuggestion[] {
  const close = timeToMinutes(settings.close_time);
  const wanted = timeToMinutes(req.time);
  const rooms: (1 | 2)[] = settings.room2_enabled ? [1, 2] : [1];
  const people: (string | null)[] = req.needsProfessional ? req.professionalIds : [null];
  const busy = appointments.filter((a) => a.id !== req.appointmentId && ACTIVE_STATUSES.includes(a.status));
  const original = appointments.find((a) => a.id === req.appointmentId);
  const found: (SlotSuggestion & { start: number; score: number })[] = [];

  suggestionDays(req.date, now.slice(0, 10)).forEach((date) => {
    if (req.maxDate && date > req.maxDate) return;
    // Atendimento é de segunda a sábado
    if (parseISO(date).getDay() === 0) return;
    const dayBusy = busy
      .filter((a) => a.starts_at.slice(0, 10) === date)
      .map((a) => ({ room: a.room, professionalId: a.professional_id, start: minutesOfDay(a.starts_at), end: minutesOfDay(a.starts_at) + durationBetween(a.starts_at, a.ends_at) }));
    const dayDistance = Math.abs(Math.round((Date.parse(date) - Date.parse(req.date)) / 86_400_000));
    const day: typeof found = [];

    for (const time of slotTimes(settings)) {
      const start = timeToMinutes(time);
      const end = start + req.durationMin;
      if (end > close || `${date}T${time}:00` <= now || original?.starts_at.slice(0, 16) === `${date}T${time}`) continue;
      if (req.period === "manha" && start >= LUNCH_START) continue;
      if (req.period === "tarde" && start < LUNCH_START) continue;

      const overLunch = req.needsProfessional && start < LUNCH_END && end > LUNCH_START;
      const crossesLunch = overLunch && start < LUNCH_START && req.durationMin > LONG_SERVICE_MINUTES;
      const takesLunch = overLunch && !crossesLunch;

      for (const professionalId of people) {
        for (const room of rooms) {
          const near = dayBusy.filter((b) => b.room === room || (professionalId && b.professionalId === professionalId));
          if (near.some((b) => start < b.end + BUFFER_MINUTES && b.start < end + BUFFER_MINUTES)) continue;
          const adjacent = near.some((b) => {
            const gap = b.end <= start ? start - b.end : b.start - end;
            return gap < BUFFER_MINUTES + SLOT_MINUTES;
          });
          // Quanto menor, melhor: perto do pedido, mesma profissional, sem buraco, fora do almoço
          const score =
            Math.abs(start - wanted) +
            dayDistance * 240 +
            (professionalId && professionalId !== req.professionalId ? 60 : 0) +
            (room !== req.room ? 5 : 0) +
            (crossesLunch ? 15 : 0) -
            (adjacent ? 20 : 0);
          day.push({ date, time, professionalId, room, takesLunch, crossesLunch, adjacent, start, score });
        }
      }
    }
    // Almoço só quando o dia não tem outra vaga
    const free = day.filter((s) => !s.takesLunch);
    const options = free.length ? free : day;
    // Outra profissional só ajuda na hora exata do pedido ou quando a preferida não tem vaga por perto
    const preferred = options.filter((s) => s.professionalId === req.professionalId);
    found.push(
      ...options.filter(
        (s) => !s.professionalId || s.professionalId === req.professionalId || s.start === wanted || !preferred.some((p) => Math.abs(p.start - s.start) < 60),
      ),
    );
  });

  // No mesmo dia, opções com pelo menos 1 hora de diferença (ou outra profissional em outro horário)
  const picked: typeof found = [];
  for (const s of found.sort((a, b) => a.score - b.score || a.date.localeCompare(b.date) || a.start - b.start)) {
    const similar = picked.some(
      (p) => p.date === s.date && (p.start === s.start || (p.professionalId === s.professionalId && Math.abs(p.start - s.start) < 60)),
    );
    const sameDay = picked.filter((p) => p.date === s.date).length;
    if (similar || sameDay >= 3) continue;
    picked.push(s);
    if (picked.length === limit) break;
  }
  // Escolhidas as melhores, mostra em ordem: do dia mais próximo ao mais distante, e por hora
  picked.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
  return picked.map(({ start: _start, score: _score, ...s }) => s);
}
