/**
 * Экранное время: запись событий «приложение открыто / закрыто», минут числом и чтение по дням.
 * Принимает подключение параметром (сервер, MCP, тесты). Если таблицы app_usage ещё нет
 * (миграция не применена в облаке), чтение возвращает пусто, а запись — ошибку `not_ready`.
 */
import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { withUserTx, type Db, type DbOrTx } from "@/lib/db/client";
import { appUsage, notificationSettings } from "@/lib/db/schema";
import { appKey, dayScreenTotal, readScreenLimit, sessionMinutes } from "@/lib/devices/screen";
import { localDate, type IsoDate } from "@/lib/game/dates";

let tableSeen = false;
/**
 * Есть ли таблица app_usage. Проверяем заранее, а не ловим ошибку: внутри транзакции
 * пересчёта ошибка запроса обрывает всю транзакцию, даже если её перехватить.
 */
async function hasTable(db: DbOrTx): Promise<boolean> {
  if (tableSeen) return true;
  const rows = await db.execute<{ t: string | null }>(sql`select to_regclass('public.app_usage')::text as t`);
  tableSeen = Boolean((rows as unknown as { t: string | null }[])[0]?.t);
  return tableSeen;
}

function missingTable(e: unknown): boolean {
  const code = (e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
  return code === "42P01";
}

export type AppEventResult =
  | { status: "opened"; app: string }
  | { status: "closed"; app: string; added: number; date: IsoDate }
  | { status: "no_open"; app: string }
  | { status: "not_ready" };

/** Открытие или закрытие приложения. Закрытие без открытия игнорируется. */
export async function recordAppEvent(
  db: Db,
  userId: string,
  timeZone: string,
  ev: { app: string; event: "open" | "close"; at: Date },
): Promise<AppEventResult> {
  const key = appKey(ev.app);
  const name = ev.app.trim().slice(0, 60);
  try {
    return await withUserTx(db, userId, async (tx) => {
      if (ev.event === "open") {
        // незакрытая прошлая сессия (потерялось «закрыто») не засчитывается
        await tx
          .update(appUsage)
          .set({ openSince: null })
          .where(and(eq(appUsage.userId, userId), eq(appUsage.appKey, key), isNotNull(appUsage.openSince)));
        await tx
          .insert(appUsage)
          .values({ userId, date: localDate(ev.at, timeZone), appKey: key, appName: name, openSince: ev.at })
          .onConflictDoUpdate({
            target: [appUsage.userId, appUsage.date, appUsage.appKey],
            set: { openSince: ev.at, appName: name, updatedAt: new Date() },
          });
        return { status: "opened", app: name } as const;
      }
      const [open] = await tx
        .select()
        .from(appUsage)
        .where(and(eq(appUsage.userId, userId), eq(appUsage.appKey, key), isNotNull(appUsage.openSince)))
        .orderBy(desc(appUsage.openSince))
        .limit(1);
      if (!open?.openSince) return { status: "no_open", app: name } as const;
      const added = sessionMinutes(open.openSince, ev.at);
      await tx
        .update(appUsage)
        .set({ minutes: sql`${appUsage.minutes} + ${added}`, openSince: null, updatedAt: new Date() })
        .where(and(eq(appUsage.userId, userId), eq(appUsage.date, open.date), eq(appUsage.appKey, key)));
      return { status: "closed", app: name, added, date: open.date } as const;
    });
  } catch (e) {
    if (missingTable(e)) return { status: "not_ready" };
    throw e;
  }
}

/** Минуты числом за день (из отчёта или вручную): заменяют посчитанное по событиям. */
export async function setAppMinutes(
  db: Db,
  userId: string,
  v: { date: IsoDate; app: string; minutes: number },
): Promise<{ ok: boolean; error?: "not_ready" }> {
  const minutes = Math.max(0, Math.min(24 * 60, Math.round(v.minutes)));
  try {
    await withUserTx(db, userId, (tx) =>
      tx
        .insert(appUsage)
        .values({ userId, date: v.date, appKey: appKey(v.app), appName: v.app.trim().slice(0, 60), minutes })
        .onConflictDoUpdate({
          target: [appUsage.userId, appUsage.date, appUsage.appKey],
          set: { minutes, updatedAt: new Date() },
        }),
    );
    return { ok: true };
  } catch (e) {
    if (missingTable(e)) return { ok: false, error: "not_ready" };
    throw e;
  }
}

/** Сумма минут по дням (для движка и Хроники). */
export async function screenMinutesByDay(db: DbOrTx, userId: string, from?: IsoDate): Promise<Record<IsoDate, number>> {
  if (!(await hasTable(db))) return {};
  try {
    const rows = await db
      .select({ date: appUsage.date, app: appUsage.appName, minutes: appUsage.minutes })
      .from(appUsage)
      .where(from ? and(eq(appUsage.userId, userId), gte(appUsage.date, from)) : eq(appUsage.userId, userId));
    const byDay = new Map<IsoDate, { app: string; minutes: number }[]>();
    for (const r of rows) byDay.set(r.date, [...(byDay.get(r.date) ?? []), r]);
    return Object.fromEntries(
      [...byDay].map(([date, apps]) => [date, Math.round(dayScreenTotal(apps))] as const).filter(([, m]) => m > 0),
    );
  } catch (e) {
    if (missingTable(e)) return {};
    throw e;
  }
}

/** Приложения за день: для «Статуса» и get_day. */
export async function screenAppsForDay(db: DbOrTx, userId: string, date: IsoDate) {
  if (!(await hasTable(db))) return [];
  try {
    const rows = await db
      .select({ app: appUsage.appName, minutes: appUsage.minutes })
      .from(appUsage)
      .where(and(eq(appUsage.userId, userId), eq(appUsage.date, date)));
    return rows.filter((r) => r.minutes > 0).sort((a, b) => b.minutes - a.minutes).map((r) => ({ app: r.app, minutes: Math.round(r.minutes) }));
  } catch (e) {
    if (missingTable(e)) return [];
    throw e;
  }
}

/** Свой лимит экранного времени (notification_settings.channels.screen). */
export async function screenLimitOf(db: DbOrTx, userId: string): Promise<number | null> {
  const [n] = await db
    .select({ channels: notificationSettings.channels })
    .from(notificationSettings)
    .where(eq(notificationSettings.userId, userId));
  return readScreenLimit(n?.channels);
}
