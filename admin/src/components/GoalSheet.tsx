import { useEffect, useState } from "react";
import { addMonths, isSameMonth, parseISO } from "date-fns";
import { useAppData } from "../lib/appData";
import { friendlyError } from "../lib/errors";
import { fmt } from "../lib/format";
import { goalFor, isPastMonth, nextGoal, saveGoal } from "../lib/goals";
import { Sheet } from "./Sheet";
import { useToast } from "./Toast";
import { Button, Field, Input } from "./ui";

/** Meta de um mês. Mudar não mexe nos meses anteriores. */
export function GoalSheet({ month, onClose }: { month: Date | null; onClose: () => void }) {
  const { goals, settings, refreshGoals } = useAppData();
  const toast = useToast();
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!month) return;
    setValue(String(goalFor(goals, month, settings.monthly_goal)));
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  const name = month ? fmt(month, "MMMM") : "";
  const past = month !== null && isPastMonth(month);
  const next = month && !past ? nextGoal(goals, month) : null;
  /** Último mês antes da próxima meta */
  const last = next && addMonths(parseISO(next.month), -1);

  async function save() {
    if (!month) return;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 999) return setError("Digite uma meta entre 1 e 999 atendimentos.");
    setSaving(true);
    setError(null);
    try {
      await saveGoal(month, n);
      await refreshGoals();
      toast(`Meta de ${name}: ${n} atendimentos.`);
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={month !== null} onClose={onClose} title={month ? `Meta de ${fmt(month, "MMMM 'de' yyyy")}` : ""} footer={<Button className="w-full" onClick={save} loading={saving}>Salvar meta</Button>}>
      <div className="space-y-4">
        <Field label="Atendimentos concluídos no mês">
          <Input inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))} className="max-w-32" />
        </Field>
        <p className="text-sm text-muted-foreground">
          {past
            ? `Corrige só ${name}. Os outros meses ficam com a meta que já têm.`
            : next
              ? `Vale ${isSameMonth(last!, month!) ? `só em ${name}` : `de ${name} a ${fmt(last!, "MMMM")}`}: ${fmt(parseISO(next.month), "MMMM 'de' yyyy")} já tem meta de ${next.goal}. Os meses anteriores não mudam.`
              : `Vale de ${name} em diante, até você mudar de novo. Os meses anteriores não mudam.`}
        </p>
        {error && <p className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm text-danger">{error}</p>}
      </div>
    </Sheet>
  );
}
