"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { createScreenLinks, setScreenLimit } from "@/app/actions/notifications";
import { createApiToken } from "@/app/actions/settings";
import { Button, Chip } from "@/components/ui/primitives";
import { SCREEN_LIMIT_OPTIONS, screenLinkUrl } from "@/lib/devices/screen";

const RECIPES = ["sleep", "workout", "walking"] as const;

/**
 * Часы и телефон (фаза 3d): отдельный ключ для автоматизаций и пошаговые рецепты «Команд».
 * Ключ — обычный личный токен; отозвать его можно в списке подключений выше.
 */
export function DevicesPanel({ ingestUrl }: { ingestUrl: string }) {
  const t = useTranslations("devices");
  const tc = useTranslations("common");
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const copy = async (text: string, key: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(null), 1500);
  };

  const code = "block break-all rounded bg-black/40 px-2 py-1.5 font-mono text-xs";

  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted">{t("intro")}</p>

      <div className="space-y-1">
        <p className="text-xs text-muted">{t("url")}</p>
        <div className="flex items-center gap-2">
          <code className={`${code} min-w-0 flex-1`}>{ingestUrl}</code>
          <Button variant="outline" onClick={() => copy(ingestUrl, "url")}>
            {copied === "url" ? t("copied") : t("copy")}
          </Button>
        </div>
      </div>

      {token ? (
        <div className="space-y-2 rounded-xl border border-star/60 bg-star/5 p-3">
          <p className="text-star">{t("tokenOnce")}</p>
          <code className={code}>Bearer {token}</code>
          <Button variant="outline" onClick={() => copy(`Bearer ${token}`, "token")}>
            {copied === "token" ? t("copied") : t("copyHeader")}
          </Button>
        </div>
      ) : (
        <Button
          disabled={pending}
          onClick={() =>
            start(async () => {
              setError(null);
              const r = await createApiToken(t("tokenLabel"));
              if (r.error) setError(tc(`errors.${r.error}`));
              else if (r.token) {
                setToken(r.token);
                router.refresh();
              }
            })
          }
        >
          {t("createToken")}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-hp">
          {error}
        </p>
      )}

      <div className="space-y-2">
        <p className="font-medium">{t("iphoneTitle")}</p>
        <p className="text-xs text-muted">{t("iphoneIntro")}</p>
        {RECIPES.map((key) => (
          <details key={key} className="rounded-xl border border-panel-border p-3">
            <summary className="cursor-pointer">{t(`${key}.title`)}</summary>
            <ol className="mt-2 list-inside list-decimal space-y-1 text-xs text-muted">
              {(t.raw(`${key}.steps`) as string[]).map((s, i) => (
                <li key={i}>{s}</li>
              ))}
              <li>{t("requestStep")}</li>
              <li>{t("showStep")}</li>
            </ol>
            <code className={`${code} mt-2 whitespace-pre-wrap`}>{t(`${key}.body`)}</code>
          </details>
        ))}
        <p className="text-xs text-muted">{t("after")}</p>
      </div>

      <details className="rounded-xl border border-panel-border p-3">
        <summary className="cursor-pointer">{t("androidTitle")}</summary>
        <p className="mt-2 text-xs text-muted">{t("android")}</p>
      </details>
    </div>
  );
}

/** Свой лимит экранного времени: сверх него утром статус «Залипание» (немного меньше HP). */
export function ScreenLimitPanel({ limit }: { limit: number | null }) {
  const t = useTranslations("screen");
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted">{t("intro")}</p>
      <div className="flex flex-wrap gap-2">
        {SCREEN_LIMIT_OPTIONS.map((v) => (
          <Chip
            key={String(v)}
            selected={limit === v}
            disabled={pending}
            onClick={() => start(async () => (await setScreenLimit(v), router.refresh()))}
          >
            {v === null ? t("noLimit") : t("hours", { h: v / 60 })}
          </Chip>
        ))}
      </div>
      <p className="text-xs text-muted">{t("how")}</p>
    </div>
  );
}

/**
 * Экранное время без настройки запросов: две готовые ссылки «Открыто» / «Закрыто»
 * для автоматизации iPhone «Приложение». Ключ в ссылке умеет только это.
 */
export function ScreenLinksPanel({ origin, token: initial }: { origin: string; token: string | null }) {
  const t = useTranslations("screen.links");
  const router = useRouter();
  const [token, setToken] = useState(initial);
  const [app, setApp] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const copy = async (text: string, key: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(null), 1500);
  };
  const create = () =>
    start(async () => {
      const r = await createScreenLinks(t("label"));
      if (r.token) {
        setToken(r.token);
        router.refresh();
      }
    });
  const code = "block min-w-0 flex-1 break-all rounded bg-black/40 px-2 py-1.5 font-mono text-xs";

  return (
    <div className="mt-4 space-y-3 border-t border-panel-border pt-4 text-sm">
      <p className="font-medium">{t("title")}</p>
      <p className="text-xs text-muted">{t("intro")}</p>
      {!token ? (
        <Button disabled={pending} onClick={create}>
          {t("create")}
        </Button>
      ) : (
        <>
          <ol className="list-inside list-decimal space-y-1 text-xs text-muted">
            {(t.raw("steps") as string[]).map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
          {(["open", "close"] as const).map((ev) => {
            const url = screenLinkUrl(origin, token, ev, app);
            return (
              <div key={ev} className="space-y-1">
                <p className="text-xs text-muted">{t(ev)}</p>
                <div className="flex items-center gap-2">
                  <code className={code}>{url}</code>
                  <Button variant="outline" onClick={() => copy(url, ev)}>
                    {copied === ev ? t("copied") : t("copy")}
                  </Button>
                </div>
              </div>
            );
          })}
          <details className="rounded-xl border border-panel-border p-3">
            <summary className="cursor-pointer text-xs">{t("perAppTitle")}</summary>
            <p className="mt-2 text-xs text-muted">{t("perApp")}</p>
            <input
              value={app}
              onChange={(e) => setApp(e.target.value.slice(0, 60))}
              placeholder={t("appPlaceholder")}
              className="mt-2 w-full rounded-lg border border-panel-border bg-black/30 px-3 py-2 text-sm"
            />
          </details>
          <button type="button" disabled={pending} onClick={create} className="text-xs text-muted underline">
            {t("renew")}
          </button>
        </>
      )}
    </div>
  );
}
