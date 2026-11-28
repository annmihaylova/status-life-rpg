import { describe, expect, it } from "vitest";
import { addMinutesToTime, clientOf, normalizeTime, readAgentRoutine, routinePrompt } from "./routine";

describe("ежедневный разбор агентом", () => {
  it("время разбора — через час после отчёта, через полночь тоже", () => {
    expect(addMinutesToTime("21:00", 60)).toBe("22:00");
    expect(addMinutesToTime("23:30", 60)).toBe("00:30");
  });

  it("время пишут по-разному", () => {
    expect(normalizeTime("21:00")).toBe("21:00");
    expect(normalizeTime("9")).toBe("09:00");
    expect(normalizeTime("21.30")).toBe("21:30");
    expect(normalizeTime("9pm")).toBe("21:00");
    expect(normalizeTime("12 am")).toBe("00:00");
    expect(normalizeTime("25:00")).toBeNull();
    expect(normalizeTime("вечером")).toBeNull();
  });

  it("договорённость читается из channels и не ломается на мусоре", () => {
    const agent = { client: "claude", report_time: "21:00", routine_time: "22:00", set_at: "2026-11-28T20:00:00Z" };
    expect(readAgentRoutine({ push: true, agent })).toEqual(agent);
    expect(readAgentRoutine({ push: true })).toBeNull();
    expect(readAgentRoutine({ agent: { client: "claude", report_time: "9 вечера" } })).toBeNull();
    expect(readAgentRoutine(null)).toBeNull();
  });

  it("клиент по источнику MCP", () => {
    expect(clientOf("mcp_claude")).toBe("claude");
    expect(clientOf("mcp_chatgpt")).toBe("chatgpt");
    expect(clientOf("mcp_other")).toBe("other");
  });

  it("текст задачи самодостаточный: называет все нужные инструменты", () => {
    for (const locale of ["ru", "en"] as const) {
      const p = routinePrompt(locale);
      for (const tool of ["get_pending_reports", "list_skills", "get_day", "log_activities", "complete_report"]) expect(p).toContain(tool);
    }
  });
});
