-- 唯讀快照：自動狩獵（patch-hunt.sql／release-1190.sql）套用前後核對用。只有 select，不改任何資料。
-- 存檔：公開測試服開服中，玩家會持續存檔，所以 md5 只算「快照時間點之前就沒再變過」的存檔（updated_at < p0），前後兩次用同一個 p0 比對。
-- fn：會被 patch-hunt.sql 取代的 5 個既有函式（去掉 \r 後的函式本體 md5 前 8 碼），套用前要和主線版本相同。
with p0 as (select timestamptz '2026-12-19 10:40:00+00' as t)
select (select count(*) from public.saves) as saves,
       (select count(*) from public.saves s, p0 where s.updated_at < p0.t) as saves_old,
       (select md5(string_agg(s.user_id::text || ':' || s.rev || ':' || md5(s.data::text), ',' order by s.user_id)) from public.saves s, p0 where s.updated_at < p0.t) as saves_old_md5,
       (select count(*) from public.profiles) as profiles,
       (select count(*) from public.mails) as mails,
       (select string_agg(p.proname || '=' || left(md5(replace(p.prosrc, chr(13), '')), 8), ' ' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('_asset_check', '_bl_keep', '_bl_owe', 'gm_mail_send', 'gm_ops_get')) as fn,
       (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like 'hunt%' or p.proname like '\_hunt%' or p.proname like 'mcard%' or p.proname like 'gm\_hunt%')) as hunt_fns,
       to_regclass('public.hunt_runs') is not null as hunt_tables,
       (select v from public.game_config where k = 'hunt') as hunt,
       (select jsonb_build_object('mcard', v -> 'items' -> 'mcard', 'mcard7', v -> 'items' -> 'mcard7', 'v', v -> 'v') from public.game_config where k = 'loot') as loot,
       (select count(*) from public.runs r where r.settled_at is null and r.started_at > now() - interval '15 minutes') as live_runs,
       (select count(*) from public.run_firsts) as firsts,
       (select v from public.game_config where k = 'site') as site;
