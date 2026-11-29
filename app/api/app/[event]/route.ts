import { adminDb } from "@/lib/db";
import { handleAppLink } from "@/lib/server/screen-link";

// Экранное время по ссылке: автоматизация iPhone «Приложение открыто / закрыто» (Настройки → Экранное время).
export const runtime = "nodejs";
export const maxDuration = 60;

type Ctx = { params: Promise<{ event: string }> };

export async function GET(req: Request, { params }: Ctx): Promise<Response> {
  return handleAppLink(adminDb(), req, (await params).event);
}

export async function POST(req: Request, { params }: Ctx): Promise<Response> {
  return handleAppLink(adminDb(), req, (await params).event);
}
