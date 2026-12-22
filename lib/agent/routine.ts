/**
 * Ежедневный разбор отчёта ИИ-агентом пользователя (Claude, ChatGPT) по его подписке, без ключа API.
 * Пользователь надиктовывает отчёт в Status (он сохраняется неразобранным), а задача по расписанию
 * в самом агенте раз в день забирает отчёты через MCP и пишет черновики. Status хранит только
 * договорённость: когда отчёт и когда разбор — в notification_settings.channels.agent.
 */
import { z } from "zod";
import { parseLocalTime } from "@/lib/notifications/schedule";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const agentRoutineSchema = z.object({
  /** кто настроил: claude / chatgpt / other */
  client: z.string().max(20),
  /** когда человек надиктовывает отчёт (по этому же времени приходит напоминание) */
  report_time: hhmm,
  /** когда задача агента разбирает отчёты */
  routine_time: hhmm,
  set_at: z.string(),
});
export type AgentRoutine = z.infer<typeof agentRoutineSchema>;

/** Разбор — через час после отчёта: человек успеет надиктовать. */
export const ROUTINE_DELAY_MINUTES = 60;

export function readAgentRoutine(channels: unknown): AgentRoutine | null {
  const raw = (channels as { agent?: unknown } | null)?.agent;
  const r = agentRoutineSchema.safeParse(raw);
  return r.success ? r.data : null;
}

/** "21:00" + 60 → "22:00"; через полночь — "23:30" + 60 → "00:30". */
export function addMinutesToTime(time: string, minutes: number): string {
  const t = parseLocalTime(time);
  if (t === null) throw new Error("bad_time");
  const m = (((t + minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** «7 вечера», «21.00», «9pm» → "HH:MM"; null, если не похоже на время. */
export function normalizeTime(input: string): string | null {
  const s = input.trim().toLowerCase();
  const m = /^(\d{1,2})(?:[:.\s](\d{2}))?\s*(am|pm)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3] === "pm" && h < 12) h += 12;
  if (m[3] === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

export function clientOf(source: string): string {
  return source === "mcp_claude" ? "claude" : source === "mcp_chatgpt" ? "chatgpt" : "other";
}

/**
 * Текст ежедневной задачи для агента. Самодостаточный: задача по расписанию запускается
 * без истории разговора, поэтому всё нужное — здесь.
 */
export function routinePrompt(locale: "ru" | "en"): string {
  return locale === "en"
    ? [
        "Daily Status review (Status connector).",
        "1. Call get_pending_reports. If there are no reports, also check today's events in connected calendar or other services, if any; if there is nothing at all, finish without logging.",
        "2. Call list_skills and get_day for each report date so you reuse existing skills and don't duplicate entries.",
        "3. Split each report into activities: honest focused minutes (not the whole time span), the matching skill_id or a short general activity_cluster, intensity (0.5 background … 1.6 at the limit), novelty (0.9 routine … 1.2 a lot of new), confidence below 0.5 if time is a guess. client_ref: report-<report_id>-<n>, report_id: the report id.",
        "4. Call log_activities (they stay drafts; walks, hobbies and time with family get is_rest: true), then complete_report for every processed report. If a report mentions sleep, mood, being sick or resting, call record_wellbeing with the report date. If it names time spent in apps like Instagram or TikTok, call record_screen_time with the report date instead of logging it as an activity.",
        "5. Reply with a short summary: what was logged and anything to double-check. The user confirms drafts in Status → Journal.",
      ].join("\n")
    : [
        "Ежедневный разбор Status (коннектор Status).",
        "1. Вызови get_pending_reports. Если отчётов нет — посмотри сегодняшние события в подключённом календаре и других сервисах, если они есть; если нет ничего — закончи, ничего не записывая.",
        "2. Вызови list_skills и get_day на дату каждого отчёта, чтобы использовать существующие навыки и не задвоить записи.",
        "3. Разложи каждый отчёт на занятия: честное фокусное время (не весь промежуток), подходящий skill_id или короткий обобщённый activity_cluster, intensity (0.5 фоном … 1.6 на пределе), novelty (0.9 рутина … 1.2 много нового), confidence ниже 0.5, если время прикинуто. client_ref: report-<report_id>-<n>, report_id: id отчёта.",
        "4. Вызови log_activities (записи останутся черновиками; прогулки, хобби и время с близкими — is_rest: true), затем complete_report для каждого разобранного отчёта. Если в отчёте сказано про сон, самочувствие, болезнь или отдых, вызови record_wellbeing с датой отчёта. Если названо время в приложениях вроде Instagram или TikTok, вызови record_screen_time с датой отчёта, а не записывай это как занятие.",
        "5. Ответь коротко: что записано и что стоит проверить. Пользователь подтвердит черновики в Status → Журнал.",
      ].join("\n");
}
