/**
 * Экранное время: открыто/закрыто → минуты, минуты числом, лимит и «Залипание» в HP,
 * приём с телефона и инструмент MCP. Чужие данные не видны.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createDb } from "@/lib/db/client";
import { addDays, localDate } from "@/lib/game/dates";
import { replay } from "@/lib/game/engine/replay";
import { handleIngest } from "@/lib/server/devices";
import { loadEngineInput } from "@/lib/server/game/load";
import { generateToken, hashToken, verifyToken } from "@/lib/server/mcp/tokens";
import { activeScreenToken, createScreenLinkToken, handleAppLink } from "@/lib/server/screen-link";
import { screenLinkUrl } from "@/lib/devices/screen";
import { getDay, recordScreenTime } from "@/lib/server/mcp/tools";
import { recordAppEvent, screenAppsForDay, screenMinutesByDay, setAppMinutes } from "@/lib/server/screen";

const url = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const { db, close } = createDb(url, 3);
const sql = (db as unknown as { $client: import("postgres").Sql }).$client;

const users: string[] = [];
async function user(): Promise<string> {
  const id = randomUUID();
  users.push(id);
  await sql`insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
            values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`${id}@screen.test`}, '{}', '{}', now(), now())`;
  return id;
}

afterAll(async () => {
  if (users.length) await sql`delete from auth.users where id in ${sql(users)}`;
  await close();
});

describe("экранное время", () => {
  it("открыто → закрыто: минуты; закрыто без открытия — пропуск; потерянное «закрыто» не считается", async () => {
    const U = await user();
    const t0 = new Date("2026-11-28T18:00:00Z");
    expect(await recordAppEvent(db, U, "UTC", { app: "Instagram", event: "close", at: t0 })).toMatchObject({ status: "no_open" });
    await recordAppEvent(db, U, "UTC", { app: "Instagram", event: "open", at: t0 });
    // второе открытие без закрытия: первая сессия теряется
    await recordAppEvent(db, U, "UTC", { app: "instagram ", event: "open", at: new Date("2026-11-28T19:00:00Z") });
    const closed = await recordAppEvent(db, U, "UTC", { app: "Instagram", event: "close", at: new Date("2026-11-28T19:25:00Z") });
    expect(closed).toMatchObject({ status: "closed", added: 25, date: "2026-11-28" });
    expect(await screenMinutesByDay(db, U)).toEqual({ "2026-11-28": 25 });
  });

  it("минуты числом заменяют посчитанное за день; чужое не видно", async () => {
    const U = await user();
    const V = await user();
    await setAppMinutes(db, U, { date: "2026-11-27", app: "TikTok", minutes: 240 });
    await setAppMinutes(db, U, { date: "2026-11-27", app: "tiktok", minutes: 200 });
    await setAppMinutes(db, V, { date: "2026-11-27", app: "YouTube", minutes: 90 });
    expect(await screenAppsForDay(db, U, "2026-11-27")).toEqual([{ app: "TikTok", minutes: 200 }]);
    const [row] = await sql`select count(*)::int as n from app_usage where user_id = ${U}`;
    expect(row.n).toBe(1);
  });

  it("вчера сверх лимита → сегодня «Залипание» в HP; лимит из настроек", async () => {
    const U = await user();
    const today = localDate(new Date(), "UTC");
    await setAppMinutes(db, U, { date: addDays(today, -1), app: "Instagram", minutes: 240 });
    await sql`update notification_settings set channels = channels || '{"screen":{"limit_minutes":120}}'::jsonb where user_id = ${U}`;
    const { input } = await loadEngineInput(db, U, new Date());
    expect(input.screenLimitMinutes).toBe(120);
    expect(input.wellbeing[addDays(today, -1)]?.screenMinutes).toBe(240);
    expect(replay(input).hpDays[today].effects).toContain("doomscroll");

    await sql`update notification_settings set channels = channels || '{"screen":{"limit_minutes":null}}'::jsonb where user_id = ${U}`;
    const { input: noLimit } = await loadEngineInput(db, U, new Date());
    expect(replay(noLimit).hpDays[today].effects).not.toContain("doomscroll");
  });

  it("с телефона: события app и минуты screen через /api/ingest", async () => {
    const U = await user();
    const token = generateToken();
    await sql`insert into api_tokens (user_id, token_hash, label) values (${U}, ${hashToken(token)}, 'iPhone')`;
    const post = (body: unknown) =>
      handleIngest(
        db,
        new Request("http://localhost/api/ingest", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    const open = await post({ type: "app", app: "Соцсети", event: "Открыто", at: "2026-11-28T10:00:00Z" });
    expect(open.status).toBe(200);
    const close = await (await post({ type: "app", app: "Соцсети", event: "closed", at: "2026-11-28T10:40:00Z" })).json();
    expect(close.apps[0]).toMatchObject({ status: "closed", added: 40 });
    await post({ type: "screen", app: "YouTube", minutes: 30, date: "2026-11-28" });
    const day = await screenAppsForDay(db, U, "2026-11-28");
    expect(day.map((a) => a.app).sort()).toEqual(["YouTube", "Соцсети"]);
  });

  it("ссылки: открыто/закрыто по GET, ключ только для экранного времени, новые ссылки отменяют старые", async () => {
    const U = await user();
    const token = await createScreenLinkToken(db, U, "Экранное время (ссылки)");
    const get = (url: string) => {
      const ev = new URL(url).pathname.split("/").pop()!;
      return handleAppLink(db, new Request(url), ev);
    };
    const open = await get(screenLinkUrl("http://localhost", token, "open"));
    expect(open.status).toBe(200);
    expect((await open.json()).result).toMatchObject({ status: "opened", app: "Соцсети" });
    const own = await (await get(screenLinkUrl("http://localhost", token, "open", "Instagram"))).json();
    expect(own.result).toMatchObject({ status: "opened", app: "Instagram" });

    // в Настройках ключ виден, а лимит не стирает его
    const [n] = await sql`select channels from notification_settings where user_id = ${U}`;
    expect(await activeScreenToken(db, U, n.channels)).toBe(token);
    await sql`update notification_settings set channels = jsonb_set(channels, '{screen,limit_minutes}', '60') where user_id = ${U}`;
    const [n2] = await sql`select channels from notification_settings where user_id = ${U}`;
    expect(n2.channels.screen).toMatchObject({ limit_minutes: 60, link_token: token });

    // для MCP и /api/ingest этот ключ не годится
    expect(await verifyToken(db, token)).toBeNull();
    const ingest = await handleIngest(
      db,
      new Request("http://localhost/api/ingest", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ type: "app", app: "X", event: "open" }),
      }),
    );
    expect(ingest.status).toBe(401);

    // неверное событие и чужой/старый ключ
    expect((await handleAppLink(db, new Request(`http://localhost/api/app/zzz?k=${token}`), "zzz")).status).toBe(404);
    const fresh = await createScreenLinkToken(db, U, "Экранное время (ссылки)");
    expect((await get(screenLinkUrl("http://localhost", token, "close"))).status).toBe(401);
    const [n3] = await sql`select channels from notification_settings where user_id = ${U}`;
    expect(n3.channels.screen).toMatchObject({ limit_minutes: 60, link_token: fresh });
    expect(await activeScreenToken(db, U, { screen: { link_token: token } })).toBeNull();
    const [cnt] = await sql`select count(*)::int as n from api_tokens where user_id = ${U} and revoked_at is null`;
    expect(cnt.n).toBe(1);
  });

  it("MCP: record_screen_time и get_day с экранным временем", async () => {
    const U = await user();
    const ctx = { db, userId: U, tokenId: randomUUID(), source: "mcp_claude" as const };
    const today = localDate(new Date(), "UTC");
    const r = await recordScreenTime(ctx, { app: "Instagram", minutes: 240 });
    expect(r).toMatchObject({ ok: true, date: today, total_minutes: 240, limit_minutes: 120, over_limit_minutes: 120 });
    const d = await getDay(ctx);
    expect(d.screen_time).toEqual([{ app: "Instagram", minutes: 240 }]);
  });
});
