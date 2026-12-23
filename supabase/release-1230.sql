-- v1.23.0 上線設定（2026-12-23 創辦人決定）。哪個資料庫要上線就套哪個（內測服＋Beta 的共用庫、公開測試服的庫）；可重複執行。
-- 順序：patch-pvp.sql（公開測試服的庫第一次要套）→ 這個檔 → 新版用戶端部署 → release-pvp.sql（開放競技場）。
--   1. 競技場治療量＝原始治療量的 40%：game_config 'pvp'.bal.healX = 0.4（原本 0.55；兩站都生效，戰鬥核心不用改，開場快照會帶著這個值給驗證服務）。
--   2. 四人團本、世界 BOSS、活動世界王的治療量 40% 寫在新版用戶端（?v=327）；所以團本與世界 BOSS 的最低用戶端版本提高到 327，舊頁面要重新整理才能進場。
--   3. 競技場的最低用戶端版本 327；每日挑戰次數 5 → 100（創辦人：封測期間先不限制次數、讓玩家大量對戰收集數據。100 是伺服器函式接受的上限；
--      另有「10 分鐘最多開 12 場」的保險不變）。要恢復上限：把 'pvp'.day 改回 5。
--   4. 移除競技場 QA 測試資料：8 個 QA 帳號（競測甲～庚、競測主）的名次、每日／每週次數、領獎紀錄、稱號與他們參與的戰鬥（含回放），名次補齊；帳號停用。
--      公開測試服的庫沒有這些帳號，這一段不會動到任何資料。
-- 還原：'pvp'.bal 拿掉 healX（回到 0.55）、cv 改回原值；QA 資料不還原。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.23.0 上線設定：治療量 40%、最低版本 327、移除競技場 QA 資料', true);
do $$
begin
    if not exists (select 1 from public.game_config where k = 'pvp') then raise exception '沒有 pvp 設定：先套 patch-pvp.sql'; end if;
end $$;
update public.game_config
   set v = v || jsonb_build_object('bal', (case when jsonb_typeof(v -> 'bal') = 'object' then v -> 'bal' else '{}'::jsonb end) || '{"healX":0.4}'::jsonb,
                                   'cv', coalesce(v -> 'cv', '{}'::jsonb) || '{"prod":327,"beta":327}'::jsonb, 'day', 100), updated_at = now()
 where k = 'pvp';
update public.game_config
   set v = v || jsonb_build_object('cv', coalesce(v -> 'cv', '{}'::jsonb) || '{"prod":327,"beta":327}'::jsonb), updated_at = now()
 where k in ('raid', 'wb');
create temporary table _qa on commit drop as
    select p.id from public.profiles p where p.name in ('競測甲', '競測乙', '競測丙', '競測丁', '競測戊', '競測己', '競測庚', '競測主');
delete from public.pvp_battles b where b.atk in (select id from _qa) or b.def in (select id from _qa);
delete from public.pvp_ladder l where l.user_id in (select id from _qa);
delete from public.pvp_day d where d.user_id in (select id from _qa);
delete from public.pvp_wk w where w.user_id in (select id from _qa);
delete from public.pvp_week_rw r where r.user_id in (select id from _qa);
delete from public.pvp_rl r where r.user_id in (select id from _qa);
delete from public.title_worn t where t.user_id in (select id from _qa);
delete from public.title_owned t where t.user_id in (select id from _qa);
delete from public.title_log t where t.user_id in (select id from _qa);
update public.pvp_ladder l set rk = z.r
  from (select env, user_id, row_number() over (partition by env order by rk)::integer as r from public.pvp_ladder) z
 where l.env = z.env and l.user_id = z.user_id and l.rk <> z.r;
update public.profiles p set banned = true where p.id in (select id from _qa) and not p.banned;
select (select count(*) from _qa) as qa_accounts, (select count(*) from public.pvp_ladder where env = 'beta') as beta_ladder, (select count(*) from public.pvp_ladder where env = 'prod') as prod_ladder;
commit;
select (select v -> 'bal' -> 'healX' from public.game_config where k = 'pvp') as pvp_healx, (select v -> 'cv' from public.game_config where k = 'pvp') as pvp_cv, (select v -> 'day' from public.game_config where k = 'pvp') as pvp_day,
       (select v -> 'cv' from public.game_config where k = 'raid') as raid_cv, (select v -> 'cv' from public.game_config where k = 'wb') as wb_cv;
