import { describe, expect, it } from "vitest";
import { freshEvents } from "./fresh";
import type { GameEvent } from "./types";

const levelUp = (date: string, to: number): GameEvent => ({
  id: `level_up::${to}:${date}`,
  type: "level_up",
  date,
  from: to - 1,
  to,
});

describe("новые события после изменения", () => {
  it("событие, переехавшее на другую дату, не показывается второй раз", () => {
    const before = [levelUp("2026-01-05", 2)];
    const after = [levelUp("2026-01-04", 2), levelUp("2026-01-05", 3)];
    const fresh = freshEvents(before, after);
    expect(fresh.map((e) => e.id)).toEqual(["level_up::3:2026-01-05"]);
  });

  it("то же событие ещё раз (второе предложение после «Позже») — новое", () => {
    const fresh = freshEvents([levelUp("2026-01-05", 2)], [levelUp("2026-01-05", 2), levelUp("2026-01-12", 2)]);
    expect(fresh).toHaveLength(1);
  });
});
