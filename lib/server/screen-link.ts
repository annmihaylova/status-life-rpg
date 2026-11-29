/**
 * Ссылки для экранного времени: автоматизация iPhone «Приложение открыто / закрыто»
 * делает один GET по готовой ссылке, без метода, заголовков и JSON.
 *
 * Ключ в ссылке отдельный (`stl_…`) и умеет только отмечать открытие и закрытие приложений:
 * в `api_tokens` он лежит с хэшем `screen:<sha256>`, поэтому MCP и /api/ingest его не примут.
 * Сам ключ хранится и в `notification_settings.channels.screen.link_token`, чтобы Настройки
 * могли показать ссылки снова; отзыв строки в `api_tokens` выключает ссылки.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, like, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { withUserTx } from "@/lib/db/client";
import { apiTokens, notificationSettings, profiles } from "@/lib/db/schema";
import { recomputeUser } from "@/lib/server/game/recompute";
import { takeSlot, tooManyRequests } from "@/lib/server/rate-limit";
import { recordAppEvent } from "@/lib/server/screen";

export const SCREEN_LINK_PREFIX = "stl_";

export function generateScreenToken(): string {
  return SCREEN_LINK_PREFIX + randomBytes(24).toString("base64url");
}

export function screenTokenHash(token: string): string {
  return "screen:" + createHash("sha256").update(token).digest("hex");
}

/** Ключ из настроек, если он ещё не отозван. Работает и в транзакции пользователя (RLS: чтение своих). */
export async function activeScreenToken(db: Db, userId: string, channels: unknown): Promise<string | null> {
  const token = (channels as { screen?: { link_token?: unknown } } | null)?.screen?.link_token;
  if (typeof token !== "string" || !token.startsWith(SCREEN_LINK_PREFIX)) return null;
  const [row] = await db
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(and(eq(apiTokens.userId, userId), eq(apiTokens.tokenHash, screenTokenHash(token)), isNull(apiTokens.revokedAt)));
  return row ? token : null;
}

/** Новый ключ для ссылок; прежний отзывается (одновременно действует один). Нужен adminDb. */
export async function createScreenLinkToken(db: Db, userId: string, label: string): Promise<string> {
  const token = generateScreenToken();
  await db.transaction(async (tx) => {
    await tx
      .update(apiTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiTokens.userId, userId), like(apiTokens.tokenHash, "screen:%"), isNull(apiTokens.revokedAt)));
    await tx.insert(apiTokens).values({ userId, label, tokenHash: screenTokenHash(token) });
    const [n] = await tx
      .select({ channels: notificationSettings.channels })
      .from(notificationSettings)
      .where(eq(notificationSettings.userId, userId));
    const old = (n?.channels as Record<string, unknown> | null) ?? { push: true, email: false };
    const screen = { ...((old.screen as Record<string, unknown> | undefined) ?? {}), link_token: token };
    const channels = { ...old, screen };
    await tx
      .insert(notificationSettings)
      .values({ userId, channels })
      .onConflictDoUpdate({ target: notificationSettings.userId, set: { channels } });
  });
  return token;
}

const EVENTS: Record<string, "open" | "close"> = { open: "open", opened: "open", close: "close", closed: "close" };

/** GET/POST /api/app/{open|close}?k=stl_…&app=… */
export async function handleAppLink(db: Db, req: Request, rawEvent: string): Promise<Response> {
  const json = (data: unknown, status = 200) => Response.json(data, { status });
  const event = EVENTS[rawEvent.toLowerCase()];
  if (!event) return json({ error: "bad_event", message: "Use /api/app/open or /api/app/close" }, 404);

  const url = new URL(req.url);
  const token = url.searchParams.get("k")?.trim() ?? "";
  if (!token.startsWith(SCREEN_LINK_PREFIX) || token.length > 100) {
    return json({ error: "unauthorized", message: "Link is incomplete: copy it again from Status → Settings → Screen time" }, 401);
  }
  const [owner] = await db
    .select({ id: apiTokens.id, userId: apiTokens.userId, lastUsedAt: apiTokens.lastUsedAt })
    .from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, screenTokenHash(token)), isNull(apiTokens.revokedAt)));
  if (!owner) return json({ error: "unauthorized", message: "Link was replaced or revoked: copy the new one from Status → Settings → Screen time" }, 401);
  const slot = await takeSlot(db, owner.userId, "ingest");
  if (!slot.ok) return tooManyRequests(slot.retryAfter);
  if (!owner.lastUsedAt || Date.now() - owner.lastUsedAt.getTime() > 60_000) {
    await db.update(apiTokens).set({ lastUsedAt: sql`now()` }).where(eq(apiTokens.id, owner.id));
  }

  const p = await withUserTx(db, owner.userId, async (tx) => {
    const [row] = await tx.select({ tz: profiles.timezone, locale: profiles.locale }).from(profiles).where(eq(profiles.id, owner.userId));
    return row;
  });
  const en = p?.locale === "en";
  const app = (url.searchParams.get("app") ?? "").trim().slice(0, 60) || (en ? "Social" : "Соцсети");
  const r = await recordAppEvent(db, owner.userId, p?.tz || "UTC", { app, event, at: new Date() });
  if (r.status === "closed") await recomputeUser(db, owner.userId);

  const message =
    r.status === "opened"
      ? `${r.app}: ${en ? "opened" : "открыто"}`
      : r.status === "closed"
        ? `${r.app} +${Math.round(r.added)} ${en ? "min" : "мин"}`
        : r.status === "no_open"
          ? `${r.app}: ${en ? "closed without open, skipped" : "закрыто без открытия, пропущено"}`
          : en
            ? "screen time is not enabled on the server yet"
            : "экранное время на сервере ещё не включено";
  return json({ ok: r.status !== "not_ready", message, result: r });
}
