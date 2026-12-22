"use client";

import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { Button, Panel } from "@/components/ui/primitives";

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations("errorPage");
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div className="mx-auto w-full max-w-md px-4 py-8">
      <Panel className="space-y-3">
        <h1 className="font-mono text-accent">{t("title")}</h1>
        <p className="text-sm text-muted">{t("text")}</p>
        <Button onClick={() => retry()}>{t("retry")}</Button>
      </Panel>
    </div>
  );
}
