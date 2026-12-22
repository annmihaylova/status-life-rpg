import type { GameEvent } from "./types";

/**
 * События, которых не было до изменения. Сравниваем без даты: запись задним числом может
 * переместить повышение уровня на вчера — это то же событие, второй раз его не показываем.
 * Считаем по количеству: повторное предложение навыка после «Позже» остаётся новым.
 */
export function freshEvents(before: GameEvent[], after: GameEvent[]): GameEvent[] {
  const key = (e: GameEvent) => e.id.slice(0, e.id.lastIndexOf(":"));
  const seen = new Map<string, number>();
  for (const e of before) seen.set(key(e), (seen.get(key(e)) ?? 0) + 1);
  return after.filter((e) => {
    const left = seen.get(key(e)) ?? 0;
    if (left === 0) return true;
    seen.set(key(e), left - 1);
    return false;
  });
}
