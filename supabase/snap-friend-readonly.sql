-- 戰友 v1.21.0 正式發布（release-1210.sql）前後的唯讀快照：玩家存檔與資產的筆數＋內容雜湊、帳號角色、設定、戰友資料。只有 select，不改任何資料。
-- 存檔會因為正常遊玩而改變：比對時看 updated_at 晚於快照時間的存檔才算「有人在玩」，其餘必須完全相同。
with t(k, n, h) as (
  select 'saves', count(*), md5(string_agg(user_id::text || ':' || md5(data::text), ',' order by user_id)) from public.saves
  union all select 'saves_changed_10m', count(*), md5(string_agg(user_id::text, ',' order by user_id)) from public.saves where updated_at > now() - interval '10 minutes'
  union all select 'profiles', count(*), md5(string_agg(id::text || ':' || coalesce(role, '') || ':' || coalesce(name, '') || ':' || banned::text, ',' order by id)) from public.profiles
  union all select 'enh_items', count(*), md5(string_agg(e::text, ',' order by e::text)) from public.enh_items e
  union all select 'mails', count(*), md5(string_agg(m::text, ',' order by m::text)) from public.mails m
  union all select 'stall_items', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.stall_items s
  union all select 'soul_bank', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.soul_bank s
  union all select 'soul_tdia', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.soul_tdia s
  union all select 'raid_week', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.raid_week s
  union all select 'run_firsts', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.run_firsts s
  union all select 'awaken_state', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.awaken_state s
  union all select 'voice_ids', count(*), md5(string_agg(s::text, ',' order by s::text)) from public.voice_ids s
  union all select 'game_config_except_friend', count(*), md5(string_agg(k || '=' || v::text, ',' order by k)) from public.game_config where k <> 'friend'
  union all select 'friend_cfg', 1, (select v::text from public.game_config where k = 'friend')
  union all select 'friends', count(*), string_agg(distinct env, ',') from public.friends
  union all select 'friend_reqs', count(*), string_agg(distinct env || ':' || st, ',') from public.friend_reqs
  union all select 'friend_rl', count(*), null from public.friend_rl
  union all select 'fn_friend_md5', count(*), md5(string_agg(md5(replace(pg_get_functiondef(p.oid), chr(13), '')) || coalesce(array_to_string(p.proacl, ','), ''), ',' order by p.oid::regprocedure::text)) from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and (p.proname like 'friend\_%' or p.proname like '\_fr\_%')
)
select k, n, h, now() at time zone 'utc' as at from t;
