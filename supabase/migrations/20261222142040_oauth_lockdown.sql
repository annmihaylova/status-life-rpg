-- Токен OAuth-клиента (Claude, ChatGPT) — это JWT с ролью authenticated, поэтому по одним политикам
-- «только свои строки» с ним можно было бы ходить в PostgREST напрямую и читать, менять и удалять всё
-- в обход черновиков. Клиентам нужен только MCP-сервер: у таких токенов есть claim client_id,
-- и ограничивающая политика закрывает им таблицы. Сайт и MCP (withUserTx) client_id не передают.
do $$
declare
  t text;
begin
  foreach t in array array[
    'profiles', 'user_settings', 'onboarding_profiles', 'characters', 'user_titles', 'user_attributes',
    'attribute_xp_tags', 'calibrations', 'attribute_assessment', 'skills', 'skill_measurements',
    'skill_specializations', 'skill_candidates', 'checkins', 'activity_entries', 'entry_skill_allocations',
    'game_decisions', 'xp_events', 'hp_days', 'notification_settings', 'push_subscriptions', 'api_tokens',
    'weekly_chronicles', 'app_usage'
  ]
  loop
    if to_regclass('public.' || t) is null then
      continue;
    end if;
    execute format('drop policy if exists %I on public.%I', t || '_site_only', t);
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated '
      || 'using ((select auth.jwt() ->> ''client_id'') is null) '
      || 'with check ((select auth.jwt() ->> ''client_id'') is null)',
      t || '_site_only', t
    );
  end loop;
end
$$;
--> statement-breakpoint
-- Бакет vrm-user больше не используется (3D-персонаж убран): загружать в него нечего.
-- Чтение и удаление своих файлов оставляем: они нужны при удалении аккаунта.
drop policy if exists "vrm_user_insert_own" on storage.objects;
--> statement-breakpoint
drop policy if exists "vrm_user_update_own" on storage.objects;
