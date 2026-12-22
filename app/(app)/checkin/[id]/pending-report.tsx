"use client";

import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { deleteReport } from "@/app/actions/checkin";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Button, Panel } from "@/components/ui/primitives";
import { claudePrompt } from "@/lib/checkin/voice";

/** Отчёт сохранён, но ещё не разобран: говорим, что будет дальше, а не «черновиков нет». */
export function PendingReport({
  id,
  transcript,
  day,
  routineTime,
}: {
  id: string;
  transcript: string;
  day: "today" | "yesterday" | null;
  routineTime: string | null;
}) {
  const t = useTranslations("checkin");
  const locale = useLocale();
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  return (
    <Panel className="space-y-3">
      <p className="font-mono text-sm text-accent">{t("pendingTitle")}</p>
      <p className="text-sm">{routineTime ? t("routineHint", { time: routineTime }) : t("noRoutineHint")}</p>
      <div className="flex flex-wrap gap-2">
        {day && (
          <Button
            variant="outline"
            onClick={async () => {
              await navigator.clipboard.writeText(claudePrompt(transcript, day, locale));
              setCopied(true);
              setTimeout(() => setCopied(false), 2500);
            }}
          >
            {copied ? t("copiedForClaude") : t("copyForClaude")}
          </Button>
        )}
        <ConfirmButton
          variant="ghost"
          disabled={pending}
          confirmLabel={t("deleteReportConfirm")}
          onConfirm={() =>
            start(async () => {
              await deleteReport(id);
              router.push("/checkin");
            })
          }
        >
          {t("deleteReport")}
        </ConfirmButton>
      </div>
    </Panel>
  );
}
