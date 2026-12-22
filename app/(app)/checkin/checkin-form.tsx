"use client";

import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useState, useTransition } from "react";
import { saveReport, submitCheckin } from "@/app/actions/checkin";
import { VoiceInput } from "@/components/game/voice-input";
import { Button, Chip, Panel } from "@/components/ui/primitives";
import { appendTranscript, claudePrompt } from "@/lib/checkin/voice";
import { useStoredText } from "@/lib/ui/use-stored-text";

/**
 * Вечерний отчёт (SPEC 4.2): текст или голос. Если разбор через API подключён — Система
 * разбирает отчёт сама; если нет — текст одной кнопкой уходит Claude, и он записывает день
 * через коннектор Status.
 */
export function CheckinForm({
  available,
  maxChars,
  routineTime,
  userId,
  defaultDay,
}: {
  userId: string;
  /** ночью (до 5 утра) человек обычно рассказывает про прошедший день */
  defaultDay: "today" | "yesterday";
  available: boolean;
  maxChars: number;
  /** когда ИИ-агент разбирает отчёты (настраивается в Claude), null — не настроено */
  routineTime: string | null;
}) {
  const t = useTranslations("checkin");
  const tc = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const [text, setText] = useStoredText(`status.report.${userId}`);
  const [day, setDay] = useState<"today" | "yesterday">(defaultDay);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();

  const onVoice = useCallback(
    (chunk: string) => {
      setSaved(false);
      setText((prev) => appendTranscript(prev, chunk, maxChars));
    },
    [maxChars, setText],
  );
  const ready = text.trim().length >= 10;

  const copyForClaude = async () => {
    try {
      await navigator.clipboard.writeText(claudePrompt(text.trim(), day, locale));
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError(tc("errors.generic"));
    }
  };

  return (
    <Panel className="space-y-3">
      <p className="font-mono text-sm text-accent">{t("prompt")}</p>
      <p className="text-xs text-muted">{t("hint")}</p>
      <VoiceInput lang={locale} onFinal={onVoice} />
      <textarea
        value={text}
        onChange={(e) => {
          setSaved(false);
          setText(e.target.value.slice(0, maxChars));
        }}
        rows={9}
        placeholder={t("placeholder")}
        aria-label={t("label")}
        className="w-full resize-y rounded-xl border border-panel-border bg-black/30 px-3 py-2 text-sm leading-relaxed outline-none focus:border-accent"
      />
      <p className="text-right font-mono text-[10px] text-muted">
        {text.length}/{maxChars}
      </p>
      <div className="flex gap-2">
        <Chip selected={day === "today"} onClick={() => setDay("today")}>
          {t("today")}
        </Chip>
        <Chip selected={day === "yesterday"} onClick={() => setDay("yesterday")}>
          {t("yesterday")}
        </Chip>
      </div>

      {available ? (
        <>
          <Button
            className="w-full"
            disabled={pending || !ready}
            onClick={() =>
              start(async () => {
                setError(null);
                try {
                  const r = await submitCheckin({ day, transcript: text });
                  if (r.error) setError(tc(`errors.${r.error}`));
                  else if (r.checkinId) {
                    setText("");
                    router.push(`/checkin/${r.checkinId}`);
                  }
                } catch {
                  setError(tc("errors.generic"));
                }
              })
            }
          >
            {pending ? t("parsing") : t("submit")}
          </Button>
          {pending && <p className="text-center text-xs text-muted">{t("parsingHint")}</p>}
        </>
      ) : (
        <div className="space-y-2">
          {saved ? (
            <p role="status" className="rounded-xl border border-accent/50 bg-accent/5 p-3 text-sm">
              {routineTime ? t("savedWithRoutine", { time: routineTime }) : t("savedNoRoutine")}
            </p>
          ) : (
            <Button
              className="w-full"
              disabled={pending || !ready}
              onClick={() =>
                start(async () => {
                  setError(null);
                  try {
                    const r = await saveReport({ day, transcript: text });
                    if (r.error) setError(tc(`errors.${r.error}`));
                    else {
                      setSaved(true);
                      setText("");
                      router.refresh();
                    }
                  } catch {
                    setError(tc("errors.generic"));
                  }
                })
              }
            >
              {pending ? t("saving") : t("save")}
            </Button>
          )}
          <p className="text-xs text-muted">{routineTime ? t("routineHint", { time: routineTime }) : t("noRoutineHint")}</p>
          {!saved && (
            <button type="button" disabled={!ready} onClick={copyForClaude} className="text-xs text-muted underline disabled:opacity-50">
              {copied ? t("copiedForClaude") : t("copyForClaude")}
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-hp">
          {error}
        </p>
      )}
    </Panel>
  );
}
