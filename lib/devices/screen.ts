/**
 * Экранное время в выбранных приложениях (соцсети и т. п.). «Экранное время» iOS недоступно
 * ни «Командам», ни сайтам, поэтому считаем сами: автоматизация «Приложение открыто / закрыто»
 * шлёт события, сервер склеивает их в минуты по дням. Ещё минуты можно задать числом
 * (из вечернего отчёта через Claude или вручную). Чистые функции.
 */

/** Сессия длиннее — почти наверняка потерялось событие «закрыто»: столько и засчитываем максимум. */
export const MAX_SESSION_MINUTES = 180;
/** Варианты лимита в Настройках; null — без лимита. */
export const SCREEN_LIMIT_OPTIONS = [null, 60, 90, 120, 180, 240] as const;
export const DEFAULT_SCREEN_LIMIT = 120;

/** Ключ приложения: «Instagram», « instagram » → «instagram». */
export function appKey(name: string): string {
  return name.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").slice(0, 60);
}

/** Минуты между открытием и закрытием; отрицательное или нулевое — 0, слишком длинное — потолок. */
export function sessionMinutes(openAt: Date, closeAt: Date): number {
  const m = (closeAt.getTime() - openAt.getTime()) / 60_000;
  if (!Number.isFinite(m) || m <= 0) return 0;
  return Math.min(MAX_SESSION_MINUTES, Math.round(m * 10) / 10);
}

export { screenOverMinutes } from "@/lib/game/hp";

/** Общие названия, под которыми считают ссылки без своего названия приложения. */
const AGGREGATE_KEYS = new Set(["соцсети", "social"]);

/**
 * Всего минут за день. «Соцсети» (посчитано телефоном) и «Instagram» (названо в отчёте) —
 * это, скорее всего, одно и то же время: берём большее из двух, а не сумму.
 */
export function dayScreenTotal(apps: { app: string; minutes: number }[]): number {
  let aggregate = 0;
  let named = 0;
  for (const a of apps) {
    if (AGGREGATE_KEYS.has(appKey(a.app))) aggregate += a.minutes;
    else named += a.minutes;
  }
  return Math.max(aggregate, named);
}

/** Лимит из настроек (notification_settings.channels.screen). Не задан — по умолчанию 2 часа. */
export function readScreenLimit(channels: unknown): number | null {
  const s = (channels as { screen?: { limit_minutes?: unknown } } | null)?.screen;
  if (!s || !("limit_minutes" in s)) return DEFAULT_SCREEN_LIMIT;
  const v = s.limit_minutes;
  return v === null ? null : typeof v === "number" && v > 0 && v <= 24 * 60 ? v : DEFAULT_SCREEN_LIMIT;
}

/** «3 ч 40 мин», «45 мин», «2 h 5 min» */
export function formatMinutes(min: number, locale: "ru" | "en"): string {
  const m = Math.round(min);
  const h = Math.floor(m / 60);
  const rest = m % 60;
  const [hu, mu] = locale === "en" ? ["h", "min"] : ["ч", "мин"];
  if (h === 0) return `${rest} ${mu}`;
  return rest ? `${h} ${hu} ${rest} ${mu}` : `${h} ${hu}`;
}

/** Ссылка для автоматизации «Приложение открыто / закрыто»; название — только если своё. */
export function screenLinkUrl(origin: string, token: string, event: "open" | "close", app?: string): string {
  const name = app?.trim();
  return `${origin}/api/app/${event}?k=${token}${name ? `&app=${encodeURIComponent(name)}` : ""}`;
}
