-- v1.18.3 安全稽核：正式服「有沒有被利用過」的唯讀檢查（只讀、不寫入；結果只有數量，不含玩家名稱與帳號編號）
-- 在 Supabase SQL Editor（oldland-survivors 專案）執行。回傳一列 JSON。
with
-- 1. 祝福強化石／破碎精華重複寄信：「代為保管的強化材料」信件，和同一個帳號被拒收的存檔（save_anoms res = reject）
bl as (
    select m.user_id, count(*) as n, sum((x ->> 'n')::numeric) filter (where x ->> 'k' = 'bstone') as bs, sum((x ->> 'n')::numeric) filter (where x ->> 'k' = 'shard') as sh
    from public.mails m cross join lateral jsonb_array_elements(m.items) x
    where m.sender = '鐵匠葛倫' and m.title = '代為保管的強化材料' group by m.user_id),
blr as (select bl.*, (select count(*) from public.save_anoms a where a.user_id = bl.user_id and a.res = 'reject') as rej from bl),
-- 2. 同一個帳號的存檔裡，同一個識別碼出現兩次以上的裝備（識別碼重複；強化複製的跡象）
du as (
    select s.user_id, count(*) as dups, max(z.c) as maxc from public.saves s
    cross join lateral (select t.x ->> 'u' as u, count(*) as c from public._inv_all(s.data) t(x) where jsonb_typeof(t.x -> 'u') = 'number' group by 1 having count(*) > 1) z
    group by s.user_id),
-- 3. 存檔的識別碼計數器比身上任何一件道具的識別碼小（調低過計數器的跡象）
uw as (
    select count(*) as n from public.saves s
    where jsonb_typeof(s.data -> 'uid') = 'number'
      and (s.data ->> 'uid')::numeric < coalesce((select max((t.x ->> 'u')::numeric) from public._inv_all(s.data) t(x) where jsonb_typeof(t.x -> 'u') = 'number'), 0)),
-- 4. 同一個帳號同時進行的副本（開場時間差在 5 分鐘內、兩場都有掉落判定）：最近 3 天（更早的場次已清掉）
ov as (
    select a.user_id, count(*) as pairs from public.runs a join public.runs b on a.user_id = b.user_id and a.id < b.id
        and b.started_at between a.started_at and a.started_at + interval '5 minutes' and a.elites + a.kings + a.lords > 0 and b.elites + b.kings + b.lords > 0
    group by a.user_id),
-- 5. 一般玩家用 Beta 標頭進行的場次與遊玩紀錄（Beta 只給測試帳號）
bp as (select count(*) as runs, count(distinct r.user_id) as users from public.runs r join public.profiles p on p.id = r.user_id where r.env = 'beta' and p.role = 'player')
select jsonb_build_object(
    'at', now(),
    'bless_mail', jsonb_build_object('users', (select count(*) from blr), 'mails', (select coalesce(sum(n), 0) from blr), 'bstone', (select coalesce(sum(bs), 0) from blr), 'shard', (select coalesce(sum(sh), 0) from blr),
        'users_with_reject', (select count(*) from blr where rej > 0), 'max_mails_one_user', (select coalesce(max(n), 0) from blr)),
    'dup_u', jsonb_build_object('users', (select count(*) from du), 'items', (select coalesce(sum(dups), 0) from du), 'max_copies', (select coalesce(max(maxc), 0) from du)),
    'uid_behind', (select n from uw),
    'overlap_runs', jsonb_build_object('users', (select count(*) from ov), 'pairs', (select coalesce(sum(pairs), 0) from ov), 'max_pairs_one_user', (select coalesce(max(pairs), 0) from ov)),
    'beta_by_player', (select to_jsonb(bp) from bp),
    'auth', jsonb_build_object(
        'providers', (select coalesce(jsonb_object_agg(provider, n), '{}'::jsonb) from (select i.provider, count(*) as n from auth.identities i group by 1) z),
        'unconfirmed_nonanon', (select count(*) from auth.users u where not coalesce(u.is_anonymous, false) and u.email_confirmed_at is null),
        'grants_unused', (select count(*) from public.role_grants g where not exists (select 1 from auth.users u where lower(u.email) = lower(g.email)))),
    'bug_shots_mb', (select round(coalesce(sum(bytes), 0) / 1048576.0, 2) from public.bug_shots),
    'db_mb', (select round(pg_database_size(current_database()) / 1048576.0, 1))
) as result;
