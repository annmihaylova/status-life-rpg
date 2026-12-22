import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { publicEnv } from "@/lib/env";

/** Supabase-клиент для Server Components, Server Actions и Route Handlers. */
export async function createClient() {
  const cookieStore = await cookies();
  return createServerClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // Вызов из Server Component: куки обновит proxy.ts
          }
        },
      },
    },
  );
}

/** Текущий пользователь (id из проверенного JWT) или null. */
export async function getUserId(): Promise<string | null> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  // токен OAuth-клиента (есть client_id) не считается входом человека
  if (data?.claims?.client_id) return null;
  return (data?.claims?.sub as string | undefined) ?? null;
}
