-- OLDLAND Survivors：v1.5.0 玩家市集退回 Beta 測試狀態。由 tools/gen-patch-v150.mjs 產生，請勿手動修改。可重複執行。
-- 正式站關閉擺攤（設定回到只有 Beta 測試玩家），_stall_on 換回第三版。不動存檔、信件、攤位：
-- 正式站已經營業的攤位不會自動收攤、但不能再成交；要返還商品請 GM 在資產監控的攤位頁收攤（商品隨信寄回）。
begin;
update public.game_config set v = v || '{"on":"tester","env":["beta"]}'::jsonb where k = 'stall';
create or replace function public._stall_on(p_role text, p_s jsonb) returns boolean
language sql stable set search_path = '' as $$
    select coalesce(((p_s ->> 'on') = 'all' or ((p_s ->> 'on') = 'tester' and p_role in ('tester', 'gm')))
        and (jsonb_typeof(p_s -> 'env') is distinct from 'array' or (p_s -> 'env') ? (public._client() ->> 'ch')), false)
$$;
commit;
