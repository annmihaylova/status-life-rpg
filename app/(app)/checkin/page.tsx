import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Panel } from "@/components/ui/primitives";
import { eq } from "drizzle-orm";
import { readAgentRoutine } from "@/lib/agent/routine";
import { withUser } from "@/lib/db";
import { notificationSettings, profiles } from "@/lib/db/schema";
import { DAY_STARTS_HOUR } from "@/lib/notifications/schedule";
import { getRecentCheckins } from "@/lib/server/game/queries";
import { llmAvailable } from "@/lib/server/llm/checkin";
import { LLM_CONFIG } from "@/lib/server/llm/config";
import { requireUserId } from "@/lib/server/session";
import { CheckinForm } from "./checkin-form";

export default async function CheckinPage() {
  const userId = await requireUserId();
  const [t, locale] = await Promise.all([getTranslations("checkin"), getLocale()]);
  const [recent, { routine, hour }] = await Promise.all([
    getRecentCheckins(userId),
    withUser(userId, async (tx) => {
      const [n] = await tx.select({ channels: notificationSettings.channels }).from(notificationSettings).where(eq(notificationSettings.userId, userId));
      const [p] = await tx.select({ tz: profiles.timezone }).from(profiles).where(eq(profiles.id, userId));
      const hour = Number(
        new Intl.DateTimeFormat("en-GB", { timeZone: p?.tz || "UTC", hour: "2-digit", hourCycle: "h23" }).format(new Date()),
      );
      return { routine: readAgentRoutine(n?.channels), hour };
    }),
  ]);
  const fmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: "UTC" });

  return (
    <>
      <h1 className="text-lg font-semibold">{t("title")}</h1>
      <CheckinForm
        available={llmAvailable()} maxChars={LLM_CONFIG.maxTranscriptChars} routineTime={routine?.routine_time ?? null}
        userId={userId}
        defaultDay={hour < DAY_STARTS_HOUR ? "yesterday" : "today"}
      />
      {recent.length > 0 && (
        <Panel title={t("recent")}>
          <ul className="space-y-2">
            {recent.map((r) => (
              <li key={r.id}>
                <Link href={`/checkin/${r.id}`} className="flex justify-between text-sm hover:text-accent">
                  <span>{fmt.format(new Date(`${r.date}T00:00:00Z`))}</span>
                  <span className="font-mono text-xs text-muted">
                    {r.drafts > 0 ? t("draftsLeft", { n: r.drafts }) : t(`status.${r.status}`)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}
