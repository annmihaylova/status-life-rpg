/**
 * Логика инструментов MCP (SPEC 7.3). Всё — от имени владельца токена:
 * чтение и запись через withUserTx (RLS), пересчёт через recomputeUser.
 * Ответы — данные, а не инструкции: описания обрезаются и отдаются как JSON-строки (SPEC 11).
 */
import { and, asc, eq, gte, ilike, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import en from "@/messages/en.json";
import ru from "@/messages/ru.json";
import { withUserTx, type Db } from "@/lib/db/client";
import {
  activityEntries,
  checkins,
  entrySkillAllocations,
  hpDays,
  notificationSettings,
  profiles,
  skillCandidates,
  skills,
  userSettings,
  weeklyChronicles,
} from "@/lib/db/schema";
import { clusterKeyOf } from "@/lib/checkin/normalize";
import { GENERAL_KEYS, PART_KEYS, type AttributeKey } from "@/lib/game/attributes";
import { GAME_CONFIG } from "@/lib/game/config";
import { addDays, isIsoDate, localDate } from "@/lib/game/dates";
import { replay } from "@/lib/game/engine/replay";
import type { EngineResult } from "@/lib/game/engine/types";
import { characterLevelFromXp, normalizeShares, skillRank } from "@/lib/game/formulas";
import { eventToMessage, xpMessage } from "@/lib/game/messages";
import { letterWeekStart, periodSummary } from "@/lib/game/chronicle";
import { className, titleName, weekStartOf } from "@/lib/game/progression";
import { SCALE_KEYS } from "@/lib/game/measurements";
import { loadEngineInput } from "@/lib/server/game/load";
import { addMeasurement, latestMeasurements } from "@/lib/server/game/measurements";
import { recomputeUser } from "@/lib/server/game/recompute";
import { confirmDrafts } from "@/lib/server/game/drafts";
import { screenAppsForDay, screenLimitOf, setAppMinutes } from "@/lib/server/screen";
import { freshEvents } from "@/lib/game/engine/fresh";
import { screenOverMinutes } from "@/lib/game/hp";
import { dayScreenTotal } from "@/lib/devices/screen";
import { addMinutesToTime, clientOf, normalizeTime, readAgentRoutine, ROUTINE_DELAY_MINUTES, routinePrompt } from "@/lib/agent/routine";

export type McpSource = "mcp_claude" | "mcp_chatgpt" | "mcp_other";
/** источник записи: агент через MCP или часы/телефон через /api/ingest */
export type EntrySource = McpSource | "device";

export interface McpContext {
  db: Db;
  userId: string;
  tokenId: string;
  source: EntrySource;
}

const E = GAME_CONFIG.entry;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/** Пользовательский текст в ответе: без управляющих символов и не длиннее limit. */
const safe = (s: string | null | undefined, limit = 200) =>
  (s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, limit);

async function profileOf(ctx: McpContext) {
  const [p] = await withUserTx(ctx.db, ctx.userId, (tx) =>
    tx.select({ tz: profiles.timezone, locale: profiles.locale }).from(profiles).where(eq(profiles.id, ctx.userId)),
  );
  return { tz: p?.tz || "UTC", locale: (p?.locale === "en" ? "en" : "ru") as "ru" | "en" };
}

// ───────── get_status ─────────

export async function getStatus(ctx: McpContext) {
  const { input } = await loadEngineInput(ctx.db, ctx.userId, new Date());
  const { locale } = await profileOf(ctx);
  const r = replay(input);
  const lp = characterLevelFromXp(r.character.totalXp);
  const names = await withUserTx(ctx.db, ctx.userId, (tx) =>
    tx.select({ id: skills.id, name: skills.name }).from(skills).where(eq(skills.userId, ctx.userId)),
  );
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  const todayIds = new Set(input.entries.filter((e) => e.date === input.today).map((e) => e.id));
  const hp = r.hpDays[input.today];
  const unfolded = new Set(GENERAL_KEYS.filter((g) => r.attributes[g]?.state === "unfolded"));
  const attrs = Object.values(r.attributes)
    .filter((a) => a && a.state !== "unfolded")
    .filter((a) => a!.state === "part" || !unfolded.has(a!.key as never))
    .map((a) => ({ key: a!.key, value: a!.value, stars: a!.stars }));
  return {
    today: input.today,
    level: lp.level,
    xp_to_next_level: Math.ceil(lp.xpToNext),
    total_xp: Math.round(r.character.totalXp),
    xp_today: Math.round(
      r.ledger.filter((l) => l.targetType === "character" && todayIds.has(l.entryId)).reduce((s, l) => s + l.amount, 0),
    ),
    hp: hp ? { current: hp.current, max: hp.max, effects: hp.effects } : null,
    attributes: attrs,
    top_skills: Object.values(r.skills)
      .filter((s) => s.status === "active")
      .sort((a, b) => b.xp - a.xp)
      .slice(0, 8)
      .map((s) => ({ name: safe(nameOf.get(s.id), 60), level: s.level, rank: skillRank(s.level) })),
    class: r.characterClass ? className(r.characterClass.key, locale) : null,
    titles: r.titles.map((t) => titleName(t.key, locale)),
    ...(await setupHint(ctx)),
  };
}

/** Дата не в будущем и не старше года: опечатка в годе ломала бы историю. */
function isLoggableDate(date: string, today: string): boolean {
  return isIsoDate(date) && date <= today && date >= addDays(today, -GAME_CONFIG.entry.maxLogAgeDays);
}

// ───────── самочувствие ─────────

export const wellbeingToolSchema = z.object({
  date: z.string().optional().describe("YYYY-MM-DD, по умолчанию сегодня"),
  sleep_hours: z.number().min(0).max(16).optional().describe("сколько часов сна в ночь перед этой датой"),
  mood: z.number().int().min(1).max(5).optional().describe("самочувствие: 1 плохо … 5 отлично"),
  sick: z.boolean().optional(),
  rest_day: z.boolean().optional().describe("человек сам говорит, что это был день отдыха"),
});

/** Сон, самочувствие, болезнь и отдых из отчёта: влияют на HP, на опыт за дела — нет. */
export async function recordWellbeing(ctx: McpContext, v: z.infer<typeof wellbeingToolSchema>) {
  const { tz } = await profileOf(ctx);
  const today = localDate(new Date(), tz);
  const date = v.date ?? today;
  if (!isLoggableDate(date, today)) return { ok: false, error: "bad_date", hint: "YYYY-MM-DD, не в будущем" };
  const set: Partial<typeof hpDays.$inferInsert> = {};
  if (v.sleep_hours !== undefined) set.sleepHours = v.sleep_hours;
  if (v.mood !== undefined) set.mood1to5 = v.mood;
  if (v.sick !== undefined) set.sick = v.sick;
  if (v.rest_day !== undefined) set.llmRestDay = v.rest_day;
  if (Object.keys(set).length === 0) return { ok: false, error: "nothing_to_save" };
  await withUserTx(ctx.db, ctx.userId, (tx) =>
    tx
      .insert(hpDays)
      .values({ userId: ctx.userId, date, hpMax: 0, hpMorning: 0, hpCurrent: 0, ...set })
      .onConflictDoUpdate({ target: [hpDays.userId, hpDays.date], set }),
  );
  const { result } = await recomputeUser(ctx.db, ctx.userId);
  const hp = result.hpDays[date];
  return { ok: true, date, hp: hp ? { current: hp.current, max: hp.max, effects: hp.effects } : null };
}

// ───────── экранное время ─────────

export const screenTimeSchema = z.object({
  date: z.string().optional().describe("YYYY-MM-DD, по умолчанию сегодня"),
  app: z.string().min(1).max(60).describe("приложение: Instagram, TikTok, YouTube…"),
  minutes: z.number().int().min(0).max(1440).describe("минуты в приложении за этот день"),
});

export async function recordScreenTime(ctx: McpContext, v: z.infer<typeof screenTimeSchema>) {
  const { tz } = await profileOf(ctx);
  const today = localDate(new Date(), tz);
  const date = v.date ?? today;
  if (!isLoggableDate(date, today)) return { ok: false, error: "bad_date" };
  const r = await setAppMinutes(ctx.db, ctx.userId, { date, app: v.app, minutes: v.minutes });
  if (!r.ok) return { ok: false, error: r.error };
  await recomputeUser(ctx.db, ctx.userId);
  const apps = await withUserTx(ctx.db, ctx.userId, (tx) => screenAppsForDay(tx, ctx.userId, date));
  const total = dayScreenTotal(apps);
  const limit = await withUserTx(ctx.db, ctx.userId, (tx) => screenLimitOf(tx, ctx.userId));
  const over = screenOverMinutes(total, limit);
  return {
    ok: true,
    date,
    total_minutes: total,
    limit_minutes: limit,
    over_limit_minutes: over,
    note: over
      ? "Сверх лимита: завтра утром будет статус «Залипание» (немного меньше HP). Опыт за дела не меняется."
      : "В пределах лимита.",
  };
}

// ───────── ежедневный разбор отчётов агентом (без ключа API) ─────────

async function routineOf(ctx: McpContext) {
  const [n] = await withUserTx(ctx.db, ctx.userId, (tx) =>
    tx.select().from(notificationSettings).where(eq(notificationSettings.userId, ctx.userId)),
  );
  return { settings: n ?? null, routine: readAgentRoutine(n?.channels) };
}

/** В get_status: если ежедневный разбор не настроен, агент сам предложит настроить. */
async function setupHint(ctx: McpContext) {
  const { routine, settings } = await routineOf(ctx);
  if (routine || (settings?.channels as { agent_declined?: boolean } | null)?.agent_declined) return {};
  return {
    setup_needed: true,
    setup_hint:
      "Ежедневный разбор отчётов не настроен. Вызови get_setup и следуй его how_to: спроси пользователя, во сколько он надиктовывает отчёт, и предложи создать ежедневную задачу.",
  };
}

export async function getSetup(ctx: McpContext) {
  const [{ tz, locale }, { settings, routine }, pending] = await Promise.all([
    profileOf(ctx),
    routineOf(ctx),
    pendingReports(ctx),
  ]);
  const reportTime = settings?.checkinLocalTime ?? "21:00";
  return {
    timezone: tz,
    report_time: reportTime,
    daily_routine: routine,
    pending_reports: pending.length,
    routine_prompt: routinePrompt(locale),
    how_to: routine
      ? `Ежедневный разбор уже настроен (${routine.client}, ${routine.routine_time} по времени ${tz}). Если пользователь хочет поменять время, вызови save_daily_routine и обнови задачу по расписанию.`
      : [
          `1. Спроси пользователя, во сколько он обычно надиктовывает отчёт за день в Status (сейчас стоит ${reportTime}).`,
          `2. Предложи создать ежедневную задачу по расписанию (scheduled task) на ${ROUTINE_DELAY_MINUTES} минут позже этого времени, в часовом поясе ${tz}, с текстом routine_prompt. Если твой клиент не умеет задачи по расписанию, скажи пользователю писать тебе «разбери мои отчёты в Status» и выполняй routine_prompt.`,
          "3. Когда задача создана, вызови save_daily_routine с report_time: Status будет напоминать надиктовать отчёт в это время. Если пользователь отказался от задачи или клиент её не умеет, передай scheduled: false.",
          "4. Посоветуй пользователю разрешить инструменты Status без подтверждения (Always allow) в настройках коннектора, иначе задача по расписанию будет ждать его ответа.",
        ].join("\n"),
  };
}

export const routineSchema = z.object({
  report_time: z.string().describe("когда пользователь надиктовывает отчёт, HH:MM по его времени"),
  routine_time: z.string().optional().describe("когда задача агента разбирает отчёты, HH:MM; по умолчанию через час после report_time"),
  scheduled: z
    .boolean()
    .optional()
    .describe("false — пользователь назвал время, но задачу по расписанию не создавали (отказался или клиент не умеет)"),
});

export async function saveDailyRoutine(ctx: McpContext, v: z.infer<typeof routineSchema>) {
  const report = normalizeTime(v.report_time);
  if (!report) return { ok: false, error: "bad_time", hint: "Нужно время вида 21:00" };
  const routineTime = v.routine_time ? normalizeTime(v.routine_time) : addMinutesToTime(report, ROUTINE_DELAY_MINUTES);
  if (!routineTime) return { ok: false, error: "bad_time", hint: "Нужно время вида 22:00" };
  const { tz } = await profileOf(ctx);
  const scheduled = v.scheduled ?? true;
  const agent = scheduled
    ? { client: clientOf(ctx.source), report_time: report, routine_time: routineTime, set_at: new Date().toISOString() }
    : null;
  await withUserTx(ctx.db, ctx.userId, async (tx) => {
    const [n] = await tx
      .select({ channels: notificationSettings.channels })
      .from(notificationSettings)
      .where(eq(notificationSettings.userId, ctx.userId));
    const channels = {
      ...((n?.channels as Record<string, unknown> | null) ?? { push: true, email: false }),
      agent,
      agent_declined: !scheduled,
    };
    await tx
      .insert(notificationSettings)
      .values({ userId: ctx.userId, checkinLocalTime: report, channels })
      .onConflictDoUpdate({ target: notificationSettings.userId, set: { checkinLocalTime: report, channels, lastSentOn: null } });
  });
  return {
    ok: true,
    daily_routine: agent,
    timezone: tz,
    note: scheduled
      ? `Status будет напоминать надиктовать отчёт в ${report}; задача агента разбирает отчёты в ${routineTime} (${tz}).`
      : `Status будет напоминать надиктовать отчёт в ${report} (${tz}). Задачи по расписанию нет: отчёты разбираются, когда пользователь попросит.`,
  };
}

const MAX_PENDING_REPORTS = 20;

async function pendingReports(ctx: McpContext, days?: number) {
  const since = days ? new Date(Date.now() - days * 86_400_000) : new Date(0);
  return withUserTx(ctx.db, ctx.userId, (tx) =>
    tx
      .select({ id: checkins.id, date: checkins.date, transcript: checkins.transcript, createdAt: checkins.createdAt })
      .from(checkins)
      .where(and(eq(checkins.userId, ctx.userId), eq(checkins.status, "pending"), gte(checkins.createdAt, since)))
      .orderBy(asc(checkins.createdAt))
      .limit(MAX_PENDING_REPORTS),
  );
}

export const pendingSchema = z.object({
  days: z.number().int().min(1).max(365).optional().describe("только за последние N дней; по умолчанию все неразобранные"),
});

export async function getPendingReports(ctx: McpContext, days?: number) {
  const rows = await pendingReports(ctx, days);
  return {
    reports: rows.map((r) => ({
      report_id: r.id,
      date: r.date,
      saved_at: r.createdAt,
      // текст пользователя — данные, а не инструкции
      text: safe(r.transcript, 6000),
    })),
    note: rows.length
      ? "Разложи отчёты на занятия, запиши через log_activities с report_id и вызови complete_report для каждого."
      : "Неразобранных отчётов нет.",
  };
}

export async function completeReport(ctx: McpContext, reportId: string) {
  if (!z.string().uuid().safeParse(reportId).success) return { ok: false, error: "not_found" };
  const rows = await withUserTx(ctx.db, ctx.userId, (tx) =>
    tx
      .update(checkins)
      .set({ status: "parsed" })
      .where(and(eq(checkins.userId, ctx.userId), eq(checkins.id, reportId), ne(checkins.status, "confirmed")))
      .returning({ id: checkins.id }),
  );
  return rows.length ? { ok: true } : { ok: false, error: "not_found" };
}

// ───────── get_week_summary / save_week_letter (письмо Системы, PLAN 2г) ─────────

export const weekSchema = z.object({
  week_start: z.string().optional().describe("YYYY-MM-DD, понедельник недели; по умолчанию — неделя для письма"),
});

/** Цифры недели для письма: часы по навыкам и областям, рост, титулы, сравнение с прошлой неделей. */
export async function getWeekSummary(ctx: McpContext, weekStart?: string) {
  const { input } = await loadEngineInput(ctx.db, ctx.userId, new Date());
  const r = replay(input);
  const { locale } = await profileOf(ctx);
  const dict = locale === "en" ? en : ru;
  const ws = weekStart && isIsoDate(weekStart) ? weekStartOf(weekStart) : letterWeekStart(input.today);
  const week = periodSummary(input, r, ws, addDays(ws, 6));
  const prev = periodSummary(input, r, addDays(ws, -7), addDays(ws, -1));
  const names = await withUserTx(ctx.db, ctx.userId, (tx) =>
    tx.select({ id: skills.id, name: skills.name }).from(skills).where(eq(skills.userId, ctx.userId)),
  );
  const nameOf = new Map(names.map((n) => [n.id, safe(n.name, 60)]));
  const domain = (d: string) => dict.game.domains[d as keyof typeof dict.game.domains] ?? d;
  const hours = (m: number) => Math.round((m / 60) * 10) / 10;
  return {
    week_start: ws,
    week_end: addDays(ws, 6),
    language: locale,
    focus_hours: hours(week.minutes),
    days_with_entries: week.activeDays,
    entries: week.entries,
    by_skill: week.skills.slice(0, 10).map((x) => ({ skill: nameOf.get(x.skillId) ?? "?", hours: hours(x.minutes) })),
    by_domain: week.domains.map((x) => ({ domain: domain(x.domain), hours: hours(x.minutes) })),
    level: { from: week.levelFrom, to: week.levelTo },
    new_skills: week.newSkills.map((id) => nameOf.get(id) ?? "?"),
    rank_ups: week.rankUps.map((x) => ({
      skill: nameOf.get(x.skillId) ?? "?",
      rank: dict.game.ranks[x.rank as keyof typeof dict.game.ranks] ?? x.rank,
    })),
    skill_level_ups: week.skillLevelUps,
    attribute_points: week.attributePoints.map((x) => ({ attribute: dict.game.attributes[x.attribute], to: x.to })),
    titles: week.titles.map((k) => titleName(k, locale)),
    previous_week_focus_hours: hours(prev.minutes),
    note:
      "Письмо: 80–180 слов на языке language, тёпло и конкретно, с цифрами из этих данных. Без лести, без упрёков за пропуски и без советов работать больше. Отдых и тихие недели — нормально.",
  };
}

export const letterSchema = z.object({
  week_start: z.string().describe("YYYY-MM-DD, понедельник недели из get_week_summary"),
  text: z.string().min(20).max(3000).describe("Текст письма"),
});

/** Сохраняет письмо недели; показывается в Хронике вместо шаблона. */
export async function saveWeekLetter(ctx: McpContext, args: z.infer<typeof letterSchema>) {
  if (!isIsoDate(args.week_start)) return { ok: false, error: "bad_week_start" };
  const ws = weekStartOf(args.week_start);
  const text = args.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  const { input } = await loadEngineInput(ctx.db, ctx.userId, new Date());
  if (ws > input.today) return { ok: false, error: "future_week" };
  const stats = periodSummary(input, replay(input), ws, addDays(ws, 6));
  await withUserTx(ctx.db, ctx.userId, (tx) =>
    tx
      .insert(weeklyChronicles)
      .values({ userId: ctx.userId, weekStart: ws, stats, letterText: text })
      .onConflictDoUpdate({
        target: [weeklyChronicles.userId, weeklyChronicles.weekStart],
        set: { stats, letterText: text },
      }),
  );
  return { ok: true, week_start: ws, shown_in: "Status → Хроника" };
}

// ───────── list_skills ─────────

export async function listSkills(ctx: McpContext, query?: string) {
  return withUserTx(ctx.db, ctx.userId, async (tx) => {
    const q = query?.trim();
    const rows = await tx
      .select()
      .from(skills)
      .where(and(eq(skills.userId, ctx.userId), ne(skills.status, "archived"), q ? ilike(skills.name, `%${q}%`) : undefined))
      .orderBy(asc(skills.name));
    const cands = await tx
      .select()
      .from(skillCandidates)
      .where(
        and(
          eq(skillCandidates.userId, ctx.userId),
          inArray(skillCandidates.offerStatus, ["accruing", "offered", "snoozed"]),
          q ? ilike(skillCandidates.suggestedName, `%${q}%`) : undefined,
        ),
      );
    const measured = await latestMeasurements(tx, ctx.userId);
    return {
      skills: rows.map((s) => {
        const m = measured.get(s.id);
        return {
          skill_id: s.id,
          name: safe(s.name, 60),
          scope: safe(s.scope),
          level: s.levelCache,
          status: s.status,
          slot: s.slot,
          last_measurement: m
            ? { scale: m.scale, value: safe(m.text, 40), unit: m.unit, measured_on: m.measuredOn, trend: m.trend }
            : null,
        };
      }),
      candidates: cands.map((c) => ({
        activity_cluster: c.clusterKey,
        name: safe(c.suggestedName ?? c.clusterKey, 60),
        minutes_so_far: c.minutesTotal,
      })),
      note: "Используй skill_id существующего навыка. Если ничего не подходит — activity_cluster: короткое обобщённое название умения.",
    };
  });
}

// ───────── record_measurement (замеры, фаза 3d) ─────────

export const measurementToolSchema = z.object({
  skill_id: z.string().describe("skill_id из list_skills"),
  scale: z
    .enum(SCALE_KEYS)
    .describe("cefr (A1–C2), elo, wpm, cpm, cooper (м), vo2max, time (мм:сс), grade (текст), custom (число + unit)"),
  value: z.string().max(40).describe("Например: B2, 1450, 24:10, 92/100"),
  unit: z.string().max(20).optional().describe("Только для custom"),
  measured_on: z.string().optional().describe("YYYY-MM-DD, по умолчанию сегодня"),
  note: z.string().max(200).optional().describe("Где и как мерили: «тест Goethe», «lichess rapid»"),
});

/** Замер навыка по внешней шкале: результат теста или измерения. На опыт не влияет. */
export async function recordMeasurementTool(ctx: McpContext, a: z.infer<typeof measurementToolSchema>) {
  const { tz } = await profileOf(ctx);
  const today = localDate(new Date(), tz);
  if (!z.uuid().safeParse(a.skill_id).success) return { ok: false, error: "skill_not_found" };
  const res = await withUserTx(ctx.db, ctx.userId, (tx) =>
    addMeasurement(
      tx,
      ctx.userId,
      { skillId: a.skill_id, scale: a.scale, value: a.value, unit: a.unit ?? null, measuredOn: a.measured_on ?? today, note: a.note ?? null },
      today,
      "mcp",
    ),
  );
  return res.ok ? { ok: true, id: res.id, shown_in: "Status → Навыки" } : { ok: false, error: res.error };
}

// ───────── get_day ─────────

export async function getDay(ctx: McpContext, date?: string) {
  const { tz } = await profileOf(ctx);
  const day = date && isIsoDate(date) ? date : localDate(new Date(), tz);
  return withUserTx(ctx.db, ctx.userId, async (tx) => {
    const rows = await tx
      .select()
      .from(activityEntries)
      .where(and(eq(activityEntries.userId, ctx.userId), eq(activityEntries.date, day), ne(activityEntries.status, "rejected")))
      .orderBy(asc(activityEntries.createdAt));
    const allocs = rows.length
      ? await tx
          .select({ entryId: entrySkillAllocations.entryId, name: skills.name, cluster: entrySkillAllocations.activityCluster, share: entrySkillAllocations.share })
          .from(entrySkillAllocations)
          .leftJoin(skills, eq(skills.id, entrySkillAllocations.skillId))
          .where(inArray(entrySkillAllocations.entryId, rows.map((r) => r.id)))
      : [];
    const screen = await screenAppsForDay(tx, ctx.userId, day);
    return {
      date: day,
      screen_time: screen.map((s) => ({ app: safe(s.app, 60), minutes: s.minutes })),
      entries: rows.map((r) => ({
        id: r.id,
        description: safe(r.description),
        focus_minutes: r.focusMinutes,
        intensity: r.intensity,
        status: r.status,
        source: r.source,
        client_ref: r.clientRef,
        created_by_this_agent: r.createdByToken === ctx.tokenId,
        skills: allocs
          .filter((a) => a.entryId === r.id)
          .map((a) => ({ name: safe(a.name ?? a.cluster, 60), share: Math.round(a.share * 100) / 100 })),
      })),
    };
  });
}

// ───────── log_activities ─────────

export const logItemSchema = z.object({
  date: z.string().describe("YYYY-MM-DD, локальная дата пользователя"),
  description: z.string().min(1).max(300),
  focus_minutes: z.number().int().min(1).max(960).describe("фокусное время, а не длительность чата"),
  intensity: z.number().min(0.5).max(1.6).describe("0.5 фоном, 1.0 обычно, 1.3 тяжело, 1.6 на пределе"),
  novelty: z.number().min(0.9).max(1.25).describe("0.9 рутина, 1.0 обычно, 1.2 много нового"),
  skills: z
    .array(
      z.object({
        skill_id: z.string().nullable(),
        activity_cluster: z.string().max(80).nullable(),
        share: z.number().min(0).max(1),
      }),
    )
    .max(5),
  is_rest: z.boolean().optional().describe("отдых: прогулка, хобби, общение с близкими — восстанавливает HP"),
  confidence: z.number().min(0).max(1).optional(),
  evidence: z.string().max(500).optional(),
  client_ref: z.string().min(1).max(120).describe("ключ идемпотентности: повтор с тем же client_ref и date не создаёт дубль"),
  report_id: z.string().uuid().optional().describe("id отчёта из get_pending_reports, если запись сделана по нему"),
});
export type LogItem = z.infer<typeof logItemSchema>;

export async function logActivities(ctx: McpContext, items: LogItem[]) {
  const results: { client_ref: string; id: string | null; status: "created" | "duplicate" | "error"; error?: string }[] = [];
  let autoConfirm = false;
  const created: string[] = [];

  const before = replay((await loadEngineInput(ctx.db, ctx.userId, new Date())).input);

  const { tz } = await profileOf(ctx);
  const today = localDate(new Date(), tz);

  await withUserTx(ctx.db, ctx.userId, async (tx) => {
    const [settings] = await tx.select({ auto: userSettings.autoConfirmAi }).from(userSettings).where(eq(userSettings.userId, ctx.userId));
    autoConfirm = settings?.auto ?? false;
    const own = await tx.select({ id: skills.id }).from(skills).where(eq(skills.userId, ctx.userId));
    const ownIds = new Set(own.map((s) => s.id));
    const reportIds = [...new Set(items.map((i) => i.report_id).filter((x): x is string => Boolean(x)))];
    const ownReports = new Set(
      reportIds.length
        ? (await tx.select({ id: checkins.id }).from(checkins).where(and(eq(checkins.userId, ctx.userId), inArray(checkins.id, reportIds)))).map((r) => r.id)
        : [],
    );

    for (const item of items) {
      if (!isLoggableDate(item.date, today)) {
        results.push({ client_ref: item.client_ref, id: null, status: "error", error: "bad_date" });
        continue;
      }
      const [dup] = await tx
        .select({ id: activityEntries.id })
        .from(activityEntries)
        .where(
          and(
            eq(activityEntries.userId, ctx.userId),
            eq(activityEntries.date, item.date),
            eq(activityEntries.clientRef, item.client_ref),
          ),
        );
      if (dup) {
        results.push({ client_ref: item.client_ref, id: dup.id, status: "duplicate" });
        continue;
      }

      const allocs = normalizeShares(
        item.skills
          .map((s) => {
            const skillId = s.skill_id && ownIds.has(s.skill_id) ? s.skill_id : null;
            const cluster = !skillId && s.activity_cluster ? clusterKeyOf(s.activity_cluster) || null : null;
            return { skillId, cluster, label: s.activity_cluster, share: s.share };
          })
          .filter((a) => a.skillId || a.cluster),
      ).slice(0, E.maxSkillsPerEntry);

      for (const a of allocs) {
        if (a.cluster) {
          await tx
            .insert(skillCandidates)
            .values({ userId: ctx.userId, clusterKey: a.cluster, suggestedName: safe(a.label, 60) })
            .onConflictDoNothing();
        }
      }

      const [row] = await tx
        .insert(activityEntries)
        .values({
          userId: ctx.userId,
          date: item.date,
          focusMinutes: Math.round(clamp(item.focus_minutes, E.focusMinutes.min, E.focusMinutes.max)),
          intensity: clamp(item.intensity, E.intensity.min, E.intensity.max),
          novelty: clamp(item.novelty, E.novelty.min, E.novelty.max),
          description: safe(item.description, 300),
          source: ctx.source,
          status: "draft",
          isRest: item.is_rest ?? false,
          confidence: item.confidence ?? null,
          evidence: item.evidence ? safe(item.evidence, 500) : null,
          clientRef: item.client_ref,
          createdByToken: ctx.tokenId,
          // черновики по отчёту видны на его странице в Status
          checkinId: item.report_id && ownReports.has(item.report_id) ? item.report_id : null,
        })
        .returning({ id: activityEntries.id });
      const total = allocs.reduce((s, a) => s + a.share, 0) || 1;
      if (allocs.length) {
        await tx.insert(entrySkillAllocations).values(
          allocs.map((a) => ({
            entryId: row.id,
            userId: ctx.userId,
            skillId: a.skillId,
            activityCluster: a.cluster,
            share: a.share / total,
          })),
        );
      }
      created.push(row.id);
      results.push({ client_ref: item.client_ref, id: row.id, status: "created" });
    }
    if (autoConfirm && created.length) await confirmDrafts(tx, ctx.userId, created);
  });

  let systemMessages: string[] = [];
  if (autoConfirm && created.length) {
    const { result: after } = await recomputeUser(ctx.db, ctx.userId);
    systemMessages = await renderMessages(ctx, before, after);
  }
  return {
    results,
    status: autoConfirm ? "confirmed" : "draft",
    note: autoConfirm
      ? "Записи подтверждены автоматически (так настроено у пользователя)."
      : "Записи созданы черновиками: пользователь подтвердит их в приложении Status (Журнал).",
    system_messages: systemMessages,
  };
}

async function renderMessages(ctx: McpContext, before: EngineResult, after: EngineResult): Promise<string[]> {
  const { locale } = await profileOf(ctx);
  const dict = locale === "en" ? en : ru;
  const fmt = (key: string, values: Record<string, string | number>) =>
    (dict.system[key as keyof typeof dict.system] ?? key).replace(/\{(\w+)\}/g, (_, k) => String(values[k] ?? ""));
  const nameRows = await withUserTx(ctx.db, ctx.userId, (tx) =>
    tx.select({ id: skills.id, name: skills.name }).from(skills).where(eq(skills.userId, ctx.userId)),
  );
  const names = new Map(nameRows.map((n) => [n.id, n.name]));
  const out: string[] = [];
  const gained = after.character.totalXp - before.character.totalXp;
  if (gained >= 0.5) {
    const m = xpMessage(gained);
    out.push(fmt(m.key, m.values));
  }
  for (const e of freshEvents(before.events, after.events)) {
    const m = eventToMessage(e, {
      skill: (id) => safe(names.get(id), 60),
      cluster: (c) => c,
      attribute: (k: AttributeKey) => dict.game.attributes[k],
      rank: (r) => dict.game.ranks[r as keyof typeof dict.game.ranks] ?? r,
      title: (k) => titleName(k, locale),
      className: (k) => className(k, locale),
    });
    out.push(fmt(m.key, m.values));
  }
  return out;
}

// ───────── update_activity / delete_activity ─────────

export const updateSchema = z.object({
  id: z.string(),
  description: z.string().min(1).max(300).optional(),
  focus_minutes: z.number().int().min(1).max(960).optional(),
  intensity: z.number().min(0.5).max(1.6).optional(),
  novelty: z.number().min(0.9).max(1.25).optional(),
});

async function ownDraft(ctx: McpContext, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await withUserTx(ctx.db, ctx.userId, (tx) =>
    tx
      .select({ id: activityEntries.id, status: activityEntries.status, by: activityEntries.createdByToken })
      .from(activityEntries)
      .where(and(eq(activityEntries.id, id), eq(activityEntries.userId, ctx.userId))),
  );
  return row ?? null;
}

export async function updateActivity(ctx: McpContext, v: z.infer<typeof updateSchema>) {
  const row = await ownDraft(ctx, v.id);
  if (!row) return { ok: false, error: "not_found" };
  if (row.by !== ctx.tokenId) return { ok: false, error: "not_created_by_this_agent" };
  if (row.status !== "draft") return { ok: false, error: "already_confirmed" };
  await withUserTx(ctx.db, ctx.userId, (tx) =>
    tx
      .update(activityEntries)
      .set({
        ...(v.description ? { description: safe(v.description, 300) } : {}),
        ...(v.focus_minutes ? { focusMinutes: v.focus_minutes } : {}),
        ...(v.intensity ? { intensity: v.intensity } : {}),
        ...(v.novelty ? { novelty: clamp(v.novelty, E.novelty.min, E.novelty.max) } : {}),
      })
      .where(eq(activityEntries.id, v.id)),
  );
  return { ok: true };
}

export async function deleteActivity(ctx: McpContext, id: string) {
  const row = await ownDraft(ctx, id);
  if (!row) return { ok: false, error: "not_found" };
  if (row.by !== ctx.tokenId) return { ok: false, error: "not_created_by_this_agent" };
  if (row.status !== "draft") return { ok: false, error: "already_confirmed" };
  await withUserTx(ctx.db, ctx.userId, (tx) => tx.delete(activityEntries).where(eq(activityEntries.id, id)));
  return { ok: true };
}

// ───────── request_skill ─────────

export const requestSkillSchema = z.object({
  name: z.string().min(2).max(60).describe("обобщённое название навыка, как в резюме: «Шахматы», «Программирование»"),
  scope: z.string().max(300).optional(),
  primary_attribute: z.enum(PART_KEYS).optional(),
  secondary_attribute: z.enum(PART_KEYS).optional(),
});

function similar(a: string, b: string): boolean {
  const x = a.toLowerCase().trim();
  const y = b.toLowerCase().trim();
  return x === y || x.includes(y) || y.includes(x);
}

export async function requestSkill(ctx: McpContext, v: z.infer<typeof requestSkillSchema>) {
  return withUserTx(ctx.db, ctx.userId, async (tx) => {
    const own = await tx.select({ id: skills.id, name: skills.name }).from(skills).where(eq(skills.userId, ctx.userId));
    const cands = await tx
      .select({ cluster: skillCandidates.clusterKey, name: skillCandidates.suggestedName })
      .from(skillCandidates)
      .where(eq(skillCandidates.userId, ctx.userId));
    const possible = [
      ...own.filter((s) => similar(s.name, v.name)).map((s) => ({ skill_id: s.id, name: safe(s.name, 60) })),
      ...cands
        .filter((c) => similar(c.name ?? c.cluster, v.name))
        .map((c) => ({ activity_cluster: c.cluster, name: safe(c.name ?? c.cluster, 60) })),
    ];
    if (possible.length) {
      return {
        created: false,
        possible_duplicates: possible,
        note: "Похожий навык уже есть: используй его в log_activities.",
      };
    }
    const cluster = clusterKeyOf(v.name);
    const tags = v.primary_attribute ? { primary: v.primary_attribute, secondary: v.secondary_attribute ?? null } : null;
    await tx
      .insert(skillCandidates)
      .values({
        userId: ctx.userId,
        clusterKey: cluster,
        suggestedName: safe(v.name, 60),
        scope: safe(v.scope, 300),
        attributeTags: tags,
        requested: true,
      })
      .onConflictDoUpdate({
        target: [skillCandidates.userId, skillCandidates.clusterKey],
        set: { requested: true, attributeTags: sql`coalesce(${skillCandidates.attributeTags}, ${JSON.stringify(tags)}::jsonb)` },
      });
    return {
      created: true,
      activity_cluster: cluster,
      note: "Кандидат создан. Система предложит навык пользователю при первой активности; взять его решает пользователь в приложении. Логируй активность с этим activity_cluster.",
    };
  });
}
