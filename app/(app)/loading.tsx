import { getTranslations } from "next-intl/server";

/** Пока сервер пересчитывает и читает данные: без этого нажатие в меню выглядит как зависание. */
export default async function Loading() {
  const t = await getTranslations("common");
  return (
    <div role="status" aria-label={t("loading")} className="space-y-4">
      {[24, 40, 32].map((h) => (
        <div key={h} className="system-panel animate-pulse" style={{ height: `${h * 4}px` }} />
      ))}
    </div>
  );
}
