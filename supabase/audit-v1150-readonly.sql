-- v1.15.0 發布前／後的唯讀檢查（不改任何資料）。
with s as (select s.user_id, s.data, p.role, p.banned from public.saves s left join public.profiles p on p.id = s.user_id),
adv as (select s.user_id, s.role, k, (s.data -> 'job' -> k ->> 'lv')::int lv from s, jsonb_object_keys(coalesce(s.data -> 'job', '{}')) k
        where k in ('paladin','darkknight','archmage','warlock','cleric','sharpshooter','bloodarcher','kensei','asura'))
select jsonb_build_object(
  'now', now(),
  'saves', (select count(*) from public.saves),
  'gold', (select sum((data ->> 'gold')::numeric) from public.saves),
  'loot_v', (select v ->> 'v' from public.game_config where k = 'loot'),
  'loot_adv', (select (v -> 'job' -> 'adv') is not null from public.game_config where k = 'loot'),
  'loot_beta', (select count(*) from public.game_config where k = 'loot_beta'),
  'loot_md5', (select md5(v::text) from public.game_config where k = 'loot'),
  'obs_rel', (select jsonb_object_keys_agg from (select jsonb_agg(x) jsonb_object_keys_agg from public.game_config g, jsonb_object_keys(g.v) x where g.k = 'obs_rel') z),
  'runs_open', (select count(*) from public.runs where settled_at is null and started_at > now() - interval '30 minutes'),
  'cls_now', (select jsonb_object_agg(c, n) from (select data ->> 'cls' c, count(*) n from public.saves group by 1) z),
  'adv_recs', (select coalesce(jsonb_agg(jsonb_build_object('role', role, 'k', k, 'lv', lv) order by role, k), '[]') from adv),
  'adv_users_by_role', (select coalesce(jsonb_object_agg(role, n), '{}') from (select coalesce(role, '?') role, count(distinct user_id) n from adv group by 1) z),
  'restart', (select jsonb_agg(jsonb_build_object('id', id, 'ch', ch, 'st', st, 'at', at, 'min_v', min_v) order by id desc) from (select * from public.restarts order by id desc limit 4) r)
) as audit;
