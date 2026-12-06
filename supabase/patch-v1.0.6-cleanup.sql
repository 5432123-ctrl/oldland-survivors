-- OLDLAND Survivors 資料庫更新：v1.0.6 最終版——舊版訪客移植系統退役。由 tools/gen-patch-106-cleanup.mjs 產生，請勿手動修改。
-- 必須在正式服換成 v1.0.6 最終版用戶端之後，才在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
--   1. 把 legacy_claims 每一筆申請（含舊存檔原文、審核摘要、核准前存檔與結果）完整封存到 audit_log（action = legacy_archive）。
--   2. 移除移植函式：_legacy_base、_legacy_blank、_legacy_build、_legacy_fp、_legacy_review、_legacy_slot_ok、gm_legacy_decide、gm_legacy_get、gm_legacy_list、legacy_submit，以及 legacy_claims 資料表。
--   3. account_bootstrap 不再回傳移植申請狀態。
--   不改動任何存檔、帳號、資產、資產履歷（含來源 migrate 的紀錄）或遊戲規則。
--   變更的函式：account_bootstrap
begin;
do $a$ begin
    if to_regclass('public.legacy_claims') is not null then
        insert into public.audit_log (actor, action, target, detail, at)
            select null, 'legacy_archive', lc.user_id, to_jsonb(lc), coalesce(lc.decided_at, lc.created_at) from public.legacy_claims lc order by lc.id;
    end if;
end $a$;
drop function if exists public._legacy_base(uuid, jsonb);
drop function if exists public._legacy_blank(jsonb);
drop function if exists public._legacy_build(jsonb, jsonb, text, integer);
drop function if exists public._legacy_fp(jsonb);
drop function if exists public._legacy_review(jsonb);
drop function if exists public._legacy_slot_ok(text, text);
drop function if exists public.gm_legacy_decide(bigint, boolean, text, text);
drop function if exists public.gm_legacy_get(bigint);
drop function if exists public.gm_legacy_list(text);
drop function if exists public.legacy_submit(jsonb);
drop table if exists public.legacy_claims;
create or replace function public.account_bootstrap() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    s   public.saves;
    gst boolean := public._is_guest(uid);
    nw  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    insert into public.profiles (id, role, guest)
        select uid, coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid), 'player'), gst
        on conflict (id) do nothing;
    get diagnostics nw = row_count;
    select * into p from public.profiles where id = uid for update;
    -- 帳號數監控（防止匿名帳號被大量建立）：每日新帳號（依登入方式）與訪客綁定 Google 的次數，只在狀態改變時寫一次
    if nw > 0 then perform public._econ(uid, jsonb_build_object(case when gst then 'acct_new|guest' else 'acct_new|google' end, 1));
    elsif p.guest is distinct from gst then
        if p.guest and not gst then
            perform public._econ(uid, jsonb_build_object('acct_link|google', 1));
            insert into public.audit_log (actor, action, target, detail) values (uid, 'link_google', uid, '{}'::jsonb);
            -- 綁定的 Google 信箱在角色名單（role_grants）上：和用 Google 直接登入的人一樣套用
            if p.role = 'player' then
                update public.profiles set role = coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid), 'player') where id = uid;
            end if;
        end if;
    end if;
    update public.profiles set last_seen = now(), guest = gst where id = uid returning * into p;
    select * into s from public.saves where user_id = uid;
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'guest', gst, 'rev', coalesce(s.rev, 0), 'data', s.data, 'updated_at', s.updated_at, 'epoch', public._epoch(false),
        -- strict：這個帳號是否在嚴格模式（掉落、金幣、JOB 由伺服器結算；用戶端據此不提供「轉移訪客進度」）
        'strict', coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false),
        -- firsts：伺服器記錄的通關（'副本@難度'），用戶端據此判斷能不能出征下一個難度（設定 lock = true 時）
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = uid), '[]'::jsonb));
end $$;
commit;
