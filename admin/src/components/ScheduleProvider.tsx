import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { useAppData } from "../lib/appData";
import { AppointmentSheet, type AppointmentDefaults } from "../pages/AppointmentSheet";

type Schedule = (defaults: AppointmentDefaults, onSaved?: () => void) => void;

const ScheduleContext = createContext<Schedule | null>(null);

/**
 * Agendar de qualquer tela (ficha da cliente, leads, vales…): o agendamento abre por cima
 * e, ao fechar, a pessoa continua exatamente onde estava.
 */
export function ScheduleProvider({ children }: { children: ReactNode }) {
  const { refreshPending } = useAppData();
  const [request, setRequest] = useState<{ defaults: AppointmentDefaults; onSaved?: () => void } | null>(null);
  const schedule = useCallback<Schedule>((defaults, onSaved) => setRequest({ defaults, onSaved }), []);
  const close = useCallback(() => setRequest(null), []);

  return (
    <ScheduleContext.Provider value={schedule}>
      {children}
      <AppointmentSheet
        open={request !== null}
        onClose={close}
        onSaved={() => {
          request?.onSaved?.();
          refreshPending().catch(() => {});
        }}
        defaults={request?.defaults}
      />
    </ScheduleContext.Provider>
  );
}

export function useSchedule() {
  const schedule = useContext(ScheduleContext);
  if (!schedule) throw new Error("useSchedule precisa estar dentro de ScheduleProvider");
  return schedule;
}
