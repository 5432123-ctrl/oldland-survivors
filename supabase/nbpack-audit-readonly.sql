-- T-I09 新手階段禮包：實作前的唯讀核對（只有 select，不寫任何東西）。
-- 在 SQL Editor 執行，回傳一格 JSON。三套環境（內測服 odnhsczwyzajolgubmgg、公開測試服 hgtxlzpjnnsxakbiwycr）各跑一次。
-- 內容：現行獎勵設定、舊補給與新手任務的實際領取紀錄、舊補給份量的可信證據（設定變更紀錄＋存檔備份）、JOB 等級與背包空位分布。
with
cfg as (select k, v from public.game_config where k in ('quest', 'loot', 'loot_beta', 'nbpack', 'loot_strict', 'keep')),
acc as (
    select p.id, p.role, p.created_at, s.data,
           coalesce(s.data -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null') as nov,
           greatest(coalesce((s.data -> 'job' -> 'knight' ->> 'lv')::numeric, 1), coalesce((s.data -> 'job' -> 'mage' ->> 'lv')::numeric, 1),
                    coalesce((s.data -> 'job' -> 'archer' ->> 'lv')::numeric, 1), coalesce((s.data -> 'job' -> 'swordsman' ->> 'lv')::numeric, 1)) as lv,
           (select count(*) from jsonb_array_elements(case when jsonb_typeof(s.data -> 'bag') = 'array' then s.data -> 'bag' else '[]'::jsonb end) t(x) where jsonb_typeof(t.x) <> 'object') as free
    from public.profiles p join public.saves s on s.user_id = p.id
),
-- 舊補給的時間窗：最後一份「還沒領」的備份之後、第一份「已領」的備份之前
win as (
    select a.id, a.role, a.created_at,
           greatest(a.created_at, (select max(b.created_at) from public.save_backups b where b.user_id = a.id and coalesce(b.data -> 'gift' ->> 'novice', '') in ('', '0', 'false', 'null'))) as lo,
           (select min(b.created_at) from public.save_backups b where b.user_id = a.id and coalesce(b.data -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null')) as hi
    from acc a where a.nov
),
glog as (select at, k, old_v -> 'pot' -> 'gift' as og, new_v -> 'pot' -> 'gift' as ng from public.config_log where k in ('loot', 'loot_beta')
         and (old_v -> 'pot' -> 'gift') is distinct from (new_v -> 'pot' -> 'gift') order by at)
select jsonb_pretty(jsonb_build_object(
    'project_check', (select current_database()),
    'now', now(),
    'cfg_quest', (select v from cfg where k = 'quest'),
    'cfg_loot_gift', (select jsonb_build_object('gift', v -> 'pot' -> 'gift', 'nb_box', v -> 'val' -> 'nb_box', 'lootv', v -> 'v') from cfg where k = 'loot'),
    'cfg_loot_beta', (select jsonb_build_object('exists', true, 'gift', v -> 'pot' -> 'gift', 'lootv', v -> 'v') from cfg where k = 'loot_beta'),
    'cfg_nbpack_exists', exists (select 1 from cfg where k = 'nbpack'),
    'cfg_strict_keep', (select jsonb_object_agg(k, v) from cfg where k in ('loot_strict', 'keep')),
    'config_log_first', (select min(at) from public.config_log),
    'gift_changes', (select coalesce(jsonb_agg(jsonb_build_object('at', at, 'k', k, 'old', og, 'new', ng) order by at), '[]'::jsonb) from glog),
    'accounts', (select count(*) from acc),
    'accounts_by_role', (select jsonb_object_agg(coalesce(role, 'player'), n) from (select role, count(*) n from acc group by 1) z),
    'novice_yes', (select count(*) from acc where nov),
    'novice_no', (select count(*) from acc where not nov),
    'novice_window', (select jsonb_build_object(
        'has_hi', count(*) filter (where hi is not null),
        'no_hi', count(*) filter (where hi is null),
        'lo_before_1214', count(*) filter (where lo < '2026-12-14T12:00:00Z'),
        'hi_before_1214', count(*) filter (where hi < '2026-12-14T12:00:00Z'),
        'lo_after_1214', count(*) filter (where lo >= '2026-12-14T12:00:00Z'),
        'straddle_1214', count(*) filter (where lo < '2026-12-14T12:00:00Z' and coalesce(hi, now()) >= '2026-12-14T12:00:00Z'),
        'created_before_1214', count(*) filter (where created_at < '2026-12-14T12:00:00Z')) from win),
    'quest_log', (select jsonb_object_agg(q, n) from (select q, count(*) n from public.quest_log group by 1) z),
    'quest_stones', (select jsonb_object_agg(s, n) from (
        select coalesce((select sum((it ->> 1)::integer) from jsonb_array_elements(coalesce(l.got -> 'items', '[]'::jsonb)) it where it ->> 0 = 'stone'), 0) as s, count(*) n
        from (select user_id, jsonb_agg(got) g from public.quest_log where q in ('nb3', 'nb5') group by 1) u
        cross join lateral (select jsonb_build_object('items', (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(u.g) x, jsonb_array_elements(coalesce(x -> 'items', '[]'::jsonb)) e)) as got) l
        group by 1) z),
    'job_max_lv', (select jsonb_object_agg(b, n) from (select case when lv < 5 then '1-4' when lv < 10 then '5-9' when lv < 15 then '10-14' when lv < 20 then '15-19' when lv < 50 then '20-49' else '50' end b, count(*) n from acc group by 1) z),
    'bag_free', (select jsonb_object_agg(b, n) from (select case when free < 7 then '0-6' when free < 15 then '7-14' else '15+' end b, count(*) n from acc group by 1) z),
    'nb_key_in_use', (select count(*) from public.saves s, public._inv_all(s.data) t(x) where t.x ? 'nb'),
    'backups_rows', (select count(*) from public.save_backups)
)) as audit;
