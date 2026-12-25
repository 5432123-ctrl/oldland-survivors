-- 別人看得到寵物（T-PETSHOW）：寵物的展示憑證與唯讀核對
-- 由 tools/gen-patch-petshow.mjs 從 supabase/schema.sql 產生，請勿手動修改。可以重複執行。不動任何資料表與玩家資料。
begin;
create or replace function public._pet_tok(p_env text, p_name text, p_k text) returns text
language sql stable security definer set search_path = '' as $$
    select case when coalesce((select g.v ->> 'key' from public.game_config g where g.k = 'spec'), '') = '' or coalesce(p_name, '') = '' or coalesce(p_k, '') = '' then '' else
        left(encode(sha256(convert_to((select g.v ->> 'key' from public.game_config g where g.k = 'spec') || ':pet:' || p_env || '|' || lower(p_name) || '|' || p_k, 'UTF8')), 'hex'), 16) end
$$;
create or replace function public.pet_show_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) is distinct from 'array' or jsonb_array_length(p_q) > 40 then '[]'::jsonb
        else coalesce((select jsonb_agg(coalesce(
                jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and (x ->> 1) ~ '^xp_[a-z0-9_]{1,16}$'
                and x ->> 2 = public._pet_tok(public._soul_env(), x ->> 0, x ->> 1), false) order by i)
            from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;
create or replace function public._pet_view(p_uid uuid, p_env text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('own', coalesce((select jsonb_object_agg(t.k, t.n) from public.pets t where t.user_id = p_uid and t.env = p_env), '{}'::jsonb),
        'use', (select u.k from public.pet_use u where u.user_id = p_uid and u.env = p_env),
        'def', coalesce((select gc.v from public.game_config gc where gc.k = 'pets'), '{}'::jsonb),
        'tok', coalesce((select public._pet_tok(p_env, p.name, u.k) from public.pet_use u join public.pets t on t.user_id = u.user_id and t.env = u.env and t.k = u.k join public.profiles p on p.id = u.user_id where u.user_id = p_uid and u.env = p_env), ''))
$$;
revoke all on function public._pet_view(uuid, text) from public, anon, authenticated;
revoke all on function public._pet_tok(text, text, text), public.pet_show_ok(jsonb) from public, anon, authenticated;
grant execute on function public.pet_show_ok(jsonb) to authenticated;
commit;
notify pgrst, 'reload schema';
