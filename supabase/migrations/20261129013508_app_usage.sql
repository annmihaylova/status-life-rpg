CREATE TABLE "app_usage" (
	"user_id" uuid NOT NULL,
	"date" date NOT NULL,
	"app_key" text NOT NULL,
	"app_name" text NOT NULL,
	"minutes" real DEFAULT 0 NOT NULL,
	"open_since" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_usage_user_id_date_app_key_pk" PRIMARY KEY("user_id","date","app_key")
);
--> statement-breakpoint
ALTER TABLE "app_usage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "app_usage" ADD CONSTRAINT "app_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "app_usage_select_own" ON "app_usage" AS PERMISSIVE FOR SELECT TO "authenticated" USING ("app_usage"."user_id" = (select auth.uid()));--> statement-breakpoint
CREATE POLICY "app_usage_insert_own" ON "app_usage" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK ("app_usage"."user_id" = (select auth.uid()));--> statement-breakpoint
CREATE POLICY "app_usage_update_own" ON "app_usage" AS PERMISSIVE FOR UPDATE TO "authenticated" USING ("app_usage"."user_id" = (select auth.uid())) WITH CHECK ("app_usage"."user_id" = (select auth.uid()));--> statement-breakpoint
CREATE POLICY "app_usage_delete_own" ON "app_usage" AS PERMISSIVE FOR DELETE TO "authenticated" USING ("app_usage"."user_id" = (select auth.uid()));--> statement-breakpoint
-- облачный Supabase не выдаёт права на новые таблицы сам
REVOKE ALL ON public.app_usage FROM anon;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.app_usage TO authenticated;
