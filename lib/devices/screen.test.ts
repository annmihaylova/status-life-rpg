import { describe, expect, it } from "vitest";
import { DEFAULT_SCREEN_LIMIT, MAX_SESSION_MINUTES, appKey, dayScreenTotal, formatMinutes, readScreenLimit, screenLinkUrl, sessionMinutes } from "./screen";

describe("экранное время", () => {
  it("общий счётчик «Соцсети» и названные приложения не складываются", () => {
    expect(dayScreenTotal([{ app: "Соцсети", minutes: 120 }, { app: "Instagram", minutes: 90 }])).toBe(120);
    expect(dayScreenTotal([{ app: "Соцсети", minutes: 30 }, { app: "Instagram", minutes: 90 }])).toBe(90);
    expect(dayScreenTotal([{ app: "TikTok", minutes: 40 }, { app: "Instagram", minutes: 20 }])).toBe(60);
    expect(dayScreenTotal([])).toBe(0);
  });

  it("ключ приложения без регистра и лишних пробелов", () => {
    expect(appKey("  Instagram ")).toBe("instagram");
    expect(appKey("ТикТок  Ёлка")).toBe("тикток елка");
  });

  it("сессия: минуты между открытием и закрытием, с потолком", () => {
    const t = new Date("2026-11-28T18:00:00Z");
    expect(sessionMinutes(t, new Date("2026-11-28T18:25:30Z"))).toBe(25.5);
    expect(sessionMinutes(t, new Date("2026-11-28T17:59:00Z"))).toBe(0);
    expect(sessionMinutes(t, new Date("2026-11-29T18:00:00Z"))).toBe(MAX_SESSION_MINUTES);
  });

  it("лимит из настроек: по умолчанию 2 часа, null — без лимита, мусор — по умолчанию", () => {
    expect(readScreenLimit({ push: true })).toBe(DEFAULT_SCREEN_LIMIT);
    expect(readScreenLimit({ screen: { limit_minutes: 90 } })).toBe(90);
    expect(readScreenLimit({ screen: { limit_minutes: null } })).toBeNull();
    expect(readScreenLimit({ screen: { limit_minutes: "много" } })).toBe(DEFAULT_SCREEN_LIMIT);
  });

  it("по-человечески", () => {
    expect(formatMinutes(220, "ru")).toBe("3 ч 40 мин");
    expect(formatMinutes(45, "ru")).toBe("45 мин");
    expect(formatMinutes(120, "en")).toBe("2 h");
  });

  it("ссылка для автоматизации: своё название кодируется, без него — короче", () => {
    expect(screenLinkUrl("https://s.app", "stl_k", "open")).toBe("https://s.app/api/app/open?k=stl_k");
    expect(screenLinkUrl("https://s.app", "stl_k", "close", " Инста ")).toBe(
      "https://s.app/api/app/close?k=stl_k&app=%D0%98%D0%BD%D1%81%D1%82%D0%B0",
    );
  });
});
