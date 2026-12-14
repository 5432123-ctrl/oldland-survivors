-- v1.18.2 停機維護與緊急營運控制（patch-maint.sql）套用前後的唯讀快照：玩家存檔與資產的筆數＋內容雜湊、設定、重啟紀錄。只有 select，不改任何資料。
-- 存檔會因為正常遊玩而改變：比對時看 updated_at 晚於快照時間的存檔才算「有人在玩」，其餘必須完全相同。
-- patch-maint.sql 只新增欄位與函式：restarts 會多 4 個空欄位（列的內容雜湊只取原本的欄位），設定（game_config）必須完全相同。
with t(k, n, h) as (
  select 'saves', count(*), md5(string_agg(user_id::text || ':' || md5(data::text), ',' order by user_id)) from public.saves
  union all select 'saves_changed_10m', count(*), md5(string_agg(user_id::text, ',' order by user_id)) from public.saves where updated_at > now() - interval '10 minutes'
  union all select 'profiles', count(*), md5(string_agg(id::text || ':' || coalesce(role, '') || ':' || coalesce(name, '') || ':' || banned::text, ',' order by id)) from public.profiles
  union all select 'enh_items', count(*), md5(string_agg(e::text, ',' order by e::text)) from public.enh_items e
  union all select 'mails', count(*), md5(string_agg(m::text, ',' order by m::text)) from public.mails m
  union all select 'stalls', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.stalls s
  union all select 'stall_items', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.stall_items s
  union all select 'soul_bank', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.soul_bank s
  union all select 'raid_week', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.raid_week s
  union all select 'run_firsts', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.run_firsts s
  union all select 'game_config', count(*), md5(string_agg(k || '=' || v::text, ',' order by k)) from public.game_config
  union all select 'restarts', count(*), md5(string_agg(r.id || ':' || r.ch || ':' || r.at || ':' || coalesce(r.cancelled_at::text, '') || ':' || coalesce(r.min_v, 0), ',' order by r.id)) from public.restarts r
  union all select 'voice_rooms', count(*), null from public.voice_rooms
  union all select 'chat_keys', count(*), null from public.chat_keys
  union all select 'restart_cols', count(*), string_agg(column_name, ',' order by column_name) from information_schema.columns where table_schema = 'public' and table_name = 'restarts'
  union all select 'fn_maint', count(*), string_agg(p.proname, ',' order by p.proname) from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in ('gm_maint_set', 'gm_maint_end', '_maint_now', '_ops_hold', '_ops_shift', '_maint_row', '_ops_off')
  union all select 'ops_prod', 1, (select v -> 'prod' ->> 'mode' from public.game_config where k = 'ops')
)
select k, n, h, now() at time zone 'utc' as at from t;
