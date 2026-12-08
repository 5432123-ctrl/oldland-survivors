-- OLDLAND Survivors 資料庫更新 v1.4.6：副本競速紀錄的唯讀查詢。由 tools/gen-patch-146.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
-- 只新增函式 dg_fast_get()（讀 clear_records／run_firsts／profiles），不改任何既有函式、資料表、設定、存檔或資產；正式服用戶端不會呼叫它。
-- 回退：執行 supabase/patch-v1.4.6-rollback.sql。
begin;
-- ───────────────────────── 副本競速紀錄（v1.4.6） ─────────────────────────
-- 討伐委託視窗顯示每個副本・難度的全服最快通關者與時間（獨立紀錄，不發任何獎勵；勇者榜仍只排 JOB）。
-- 資料來源：既有的 clear_records（每個帳號每個副本・難度只留自己最快的一筆，submit_clear 寫入）。只讀、不新增資料表、不改任何既有函式。
-- 只採計合法的紀錄：一般玩家（不含 GM／測試帳號）、沒有停權、伺服器確認過這個副本・難度的通關（run_firsts，由結算時伺服器記錄的終局王判定）、
-- 秒數不早於終局王出現的時間（掉落設定 dg.lt；早於這個時間就是資產監控的「異常快速通關」）。同秒數以先達成的為準。
-- 回傳 { top: { '副本@難度': { n 名稱, s 秒數, c 職業 } }, me: { '副本@難度': 秒數 } }（me 是自己在伺服器上的紀錄，不論是否合法都照實回傳）
create or replace function public.dg_fast_get() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    c   jsonb := (select g.v from public.game_config g where g.k = 'loot');
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    return jsonb_build_object(
        'top', coalesce((select jsonb_object_agg(t.dungeon || '@' || t.diff, jsonb_build_object('n', t.name, 's', t.secs, 'c', t.cls)) from (
            select distinct on (r.dungeon, r.diff) r.dungeon, r.diff, r.secs, r.cls,
                   left(coalesce(p.name, (select s.data ->> 'name' from public.saves s where s.user_id = r.user_id), '勇者'), 20) as name
            from public.clear_records r join public.profiles p on p.id = r.user_id
            where p.role = 'player' and not p.banned
              and r.secs >= coalesce((c -> 'dg' -> r.dungeon ->> 'lt')::numeric, 0)
              and exists (select 1 from public.run_firsts f where f.user_id = r.user_id and f.dungeon = r.dungeon and f.diff = r.diff)
            order by r.dungeon, r.diff, r.secs, r.at) t), '{}'::jsonb),
        'me', coalesce((select jsonb_object_agg(r.dungeon || '@' || r.diff, r.secs) from public.clear_records r where r.user_id = uid), '{}'::jsonb));
end $$;
revoke execute on function public.dg_fast_get() from public, anon;
grant execute on function public.dg_fast_get() to authenticated;
commit;
