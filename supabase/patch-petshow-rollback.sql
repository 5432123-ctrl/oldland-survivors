-- 還原 patch-petshow.sql：_pet_view 回到 v1.25.5、移除兩個函式（用戶端會自動停止顯示別人的寵物，自己的照常）
-- 由 tools/gen-patch-petshow.mjs 從 supabase/schema.sql 產生，請勿手動修改。可以重複執行。不動任何資料表與玩家資料。
begin;
create or replace function public._pet_view(p_uid uuid, p_env text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('own', coalesce((select jsonb_object_agg(t.k, t.n) from public.pets t where t.user_id = p_uid and t.env = p_env), '{}'::jsonb),
        'use', (select u.k from public.pet_use u where u.user_id = p_uid and u.env = p_env),
        'def', coalesce((select gc.v from public.game_config gc where gc.k = 'pets'), '{}'::jsonb))
$$;
revoke all on function public._pet_view(uuid, text) from public, anon, authenticated;
drop function if exists public.pet_show_ok(jsonb);
drop function if exists public._pet_tok(text, text, text);
commit;
notify pgrst, 'reload schema';
