import { and, eq, inArray } from "drizzle-orm";
import type { Tx } from "@/lib/db";
import { activityEntries, entrySkillAllocations } from "@/lib/db/schema";

/**
 * Подтверждение черновиков. Черновик со ссылкой merge_with не создаёт новую запись:
 * его значения переносятся в существующую запись (SPEC 4.2), а сам черновик удаляется.
 */
export async function confirmDrafts(tx: Tx, userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const drafts = await tx
    .select()
    .from(activityEntries)
    .where(
      and(
        eq(activityEntries.userId, userId),
        eq(activityEntries.status, "draft"),
        inArray(activityEntries.id, ids),
      ),
    );
  const now = new Date();
  // сначала обычные, потом уточнения: цель уточнения может быть в этой же пачке
  for (const d of [...drafts].sort((a, b) => Number(Boolean(a.mergeWith)) - Number(Boolean(b.mergeWith)))) {
    const [target] = d.mergeWith
      ? await tx
          .select({ status: activityEntries.status, confirmedAt: activityEntries.confirmedAt })
          .from(activityEntries)
          .where(and(eq(activityEntries.id, d.mergeWith), eq(activityEntries.userId, userId)))
      : [];
    if (!d.mergeWith || !target || target.status === "rejected") {
      await tx
        .update(activityEntries)
        .set({ status: "confirmed", confirmedAt: now, mergeWith: null })
        .where(eq(activityEntries.id, d.id));
      continue;
    }
    // подтверждая уточнение, подтверждаем и саму запись (она могла быть ещё черновиком)
    await tx
      .update(activityEntries)
      .set({
        focusMinutes: d.focusMinutes,
        intensity: d.intensity,
        novelty: d.novelty,
        description: d.description,
        isRest: d.isRest,
        status: "confirmed",
        confirmedAt: target.confirmedAt ?? now,
      })
      .where(and(eq(activityEntries.id, d.mergeWith), eq(activityEntries.userId, userId)));
    const allocs = await tx.select().from(entrySkillAllocations).where(eq(entrySkillAllocations.entryId, d.id));
    if (allocs.length) {
      await tx.delete(entrySkillAllocations).where(eq(entrySkillAllocations.entryId, d.mergeWith));
      await tx
        .update(entrySkillAllocations)
        .set({ entryId: d.mergeWith })
        .where(eq(entrySkillAllocations.entryId, d.id));
    }
    await tx.delete(activityEntries).where(eq(activityEntries.id, d.id));
  }
}
