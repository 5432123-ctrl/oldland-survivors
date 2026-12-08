-- OLDLAND Survivors 資料庫更新：v1.5.0 玩家市集正式開放（第一步：重啟前）。由 tools/gen-patch-v150.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：patch-stall3.sql 已執行。
-- _stall_on：開放對象 on 可以依站別分開設定 {"prod": "all", "beta": "tester"}（舊的單一字串照舊適用所有站）。
-- 套用後設定仍是 'tester'，行為不變；不改任何資料表、存檔、信件、帳號、攤位。舊版用戶端不受影響。
-- 回退：執行 supabase/patch-v1.5.0-rollback.sql。
begin;
create or replace function public._stall_on(p_role text, p_s jsonb) returns boolean
language sql stable set search_path = '' as $$
    -- v1.5.0：on 可以依站別分開設定 {"prod": "all", "beta": "tester"}（舊的單一字串照舊適用所有站）
    with c as (select coalesce(case when jsonb_typeof(p_s -> 'on') = 'object' then p_s -> 'on' ->> (public._client() ->> 'ch') else p_s ->> 'on' end, 'off') as o)
    select coalesce((c.o = 'all' or (c.o = 'tester' and p_role in ('tester', 'gm')))
        and (jsonb_typeof(p_s -> 'env') is distinct from 'array' or (p_s -> 'env') ? (public._client() ->> 'ch')), false) from c
$$;
commit;
