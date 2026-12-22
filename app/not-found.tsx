import Link from "next/link";
import { getTranslations } from "next-intl/server";

export default async function NotFound() {
  const t = await getTranslations("errorPage");
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="font-mono text-accent">{t("notFound")}</h1>
      <Link href="/" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
        {t("home")}
      </Link>
    </main>
  );
}
