import { addMonths, startOfMonth } from "date-fns";
import { toDateInput } from "./format";
import { run, supabase } from "./supabase";

/** Meta de atendimentos: vale do mês em que foi definida em diante, até a próxima. */
export type MonthlyGoal = { month: string; goal: number };

const keyOf = (month: Date) => toDateInput(startOfMonth(month));

export async function loadGoals() {
  return ((await run(supabase.from("monthly_goals").select("month, goal").order("month"))) ?? []) as MonthlyGoal[];
}

/** Meta de um mês (fallback: a meta única antiga, enquanto o banco não tem a tabela) */
export function goalFor(goals: MonthlyGoal[], month: Date, fallback: number) {
  const key = keyOf(month);
  return goals.filter((g) => g.month <= key).pop()?.goal ?? fallback;
}

/** Próximo mês, depois deste, que já tem meta própria */
export function nextGoal(goals: MonthlyGoal[], month: Date) {
  const key = keyOf(month);
  return goals.find((g) => g.month > key) ?? null;
}

export const isPastMonth = (month: Date) => addMonths(startOfMonth(month), 1) <= new Date();

/** Mês atual ou futuro: vale dele em diante. Mês passado: corrige só ele. */
export async function saveGoal(month: Date, goal: number) {
  await run(supabase.rpc("set_monthly_goal", { p_month: keyOf(month), p_goal: goal }));
}
