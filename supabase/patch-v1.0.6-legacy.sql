-- OLDLAND Survivors 資料庫更新：v1.0.6 舊版訪客進度移植（玩家申請、GM 審核）。由 tools/gen-patch-106-legacy.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號、資產或既有設定：
--   新增資料表 legacy_claims（移植申請；用戶端不能直接讀寫）；新增 legacy_submit（玩家送出申請，只記錄、不寫資產）、
--   gm_legacy_list／gm_legacy_get／gm_legacy_decide（GM 審核；核准時才由伺服器寫入目標帳號，先備份存檔、記資產履歷 migrate）；
--   account_bootstrap 多回傳最近一筆申請的狀態；回收與資產查詢把「舊版訪客資料移植（migrate）」算進來源。
--   遊戲規則、掉落、強化、經濟都不變。
--   變更／新增的函式：account_bootstrap、_recall_match、gm_assets、_legacy_fp、_legacy_review、_legacy_blank、_legacy_slot_ok、_legacy_build、legacy_submit、gm_legacy_list、_legacy_base、gm_legacy_get、gm_legacy_decide
begin;
create table if not exists public.legacy_claims (
    id         bigint generated always as identity primary key,
    user_id    uuid not null,              -- 申請的帳號＝移植目標（沒有外鍵：帳號刪除後紀錄仍保留）
    fp         text not null,              -- 舊存檔指紋：同一份舊存檔不能移植兩次
    name       text,                       -- 舊存檔上的角色名稱
    data       jsonb not null,             -- 瀏覽器送來的舊存檔原文（永久保留，不修改）
    review     jsonb,                      -- 提交時的審核摘要 { sum, items, flags }
    state      text not null default 'pending' check (state in ('pending', 'approved', 'rejected')),
    mode       text,                       -- 核准方式：replace（以舊角色為主，加上新帳號既有的東西）／merge（以新帳號為主，加上舊角色的東西）
    note       text,                       -- GM 的說明（拒絕原因會顯示給玩家）
    gm         uuid,
    env        text,
    created_at timestamptz not null default now(),
    decided_at timestamptz,
    before     jsonb,                      -- 核准前目標帳號的完整存檔與版本 { rev, data }
    result     jsonb                       -- 核准後的摘要
);
create unique index if not exists legacy_claims_fp on public.legacy_claims (fp) where state in ('pending', 'approved');
create unique index if not exists legacy_claims_pending on public.legacy_claims (user_id) where state = 'pending';
create unique index if not exists legacy_claims_done on public.legacy_claims (user_id) where state = 'approved';
alter table public.legacy_claims enable row level security;
revoke all on public.legacy_claims from anon, authenticated;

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
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'guest', gst, 'rev', coalesce(s.rev, 0),
        'legacy', (select jsonb_build_object('id', lc.id, 'state', lc.state, 'note', case when lc.state = 'rejected' then lc.note end, 'at', coalesce(lc.decided_at, lc.created_at))
                   from public.legacy_claims lc where lc.user_id = uid order by lc.id desc limit 1), 'data', s.data, 'updated_at', s.updated_at, 'epoch', public._epoch(false),
        -- strict：這個帳號是否在嚴格模式（掉落、金幣、JOB 由伺服器結算；用戶端據此不提供「轉移訪客進度」）
        'strict', coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false),
        -- firsts：伺服器記錄的通關（'副本@難度'），用戶端據此判斷能不能出征下一個難度（設定 lock = true 時）
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = uid), '[]'::jsonb));
end $$;

create or replace function public._recall_match(p_f jsonb) returns table (user_id uuid, role text, name text, loc text, pos text, k text, u integer, q integer, e integer, n integer, item jsonb, src text, got_at timestamptz)
language sql stable security definer set search_path = '' as $$
    with c as (select gc.v from public.game_config gc where gc.k = 'loot'),
    pr as (select p.id, p.role, coalesce(p.name, s.data ->> 'name') as name, s.data from public.profiles p left join public.saves s on s.user_id = p.id
           where (p_f ->> 'user' is null or p.id = (p_f ->> 'user')::uuid) and (jsonb_typeof(p_f -> 'roles') is distinct from 'array' or p_f -> 'roles' ? p.role)),
    inv as (
        select pr.id, pr.role, pr.name, l.loc, coalesce(public._ju(l.x)::text, l.pos) as pos, l.x, null::timestamptz as t0 from pr cross join lateral public._inv_loc(coalesce(pr.data, '{}'::jsonb)) l
        union all
        select pr.id, pr.role, pr.name, 'mail', m.id::text, jsonb_build_object('k', me.x ->> 'k', 'n', me.x -> 'n'), m.created_at
            from pr join public.mails m on m.user_id = pr.id and m.claimed_at is null and m.deleted_at is null cross join lateral jsonb_array_elements(m.items) me(x)
        union all
        select pr.id, pr.role, pr.name, 'run', r.id::text, jsonb_build_object('k', re.k, 'n', re.amt), r.started_at
            from pr join public.runs r on r.user_id = pr.id and r.settled_at is null
            cross join lateral (select t.x ->> 0 as k, sum((t.x ->> 1)::integer) as amt from jsonb_array_elements(r.loot) t(x) group by 1) re),
    it as (select inv.id, inv.role, inv.name, inv.loc, inv.pos, inv.x, inv.t0, inv.x ->> 'k' as k, case when inv.loc in ('mail', 'run') then null else public._ju(inv.x) end as u,
                  (c.v -> 'items' -> (inv.x ->> 'k') ->> 'q')::integer as q,
                  coalesce(case when jsonb_typeof(inv.x -> 'e') = 'number' then floor((inv.x ->> 'e')::numeric) end, 0)::integer as e,
                  case when inv.loc in ('mail', 'run') then greatest(coalesce((inv.x ->> 'n')::integer, 1), 1) else 1 end as amt
           from inv cross join c where (c.v -> 'items' -> (inv.x ->> 'k')) ? 'sell'),
    og as (select it.*, case when it.loc in ('mail', 'run') then 'pending' else coalesce(a.ev, 'legacy') end as src, coalesce(a.at, it.t0) as got_at
           from it left join lateral (select l.ev, coalesce((l.ref ->> 'at')::timestamptz, case when l.ev = 'legacy' then null else l.at end) as at from public.asset_log l
               where l.user_id = it.id and l.u = it.u and l.k = it.k and l.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return', 'migrate') order by l.id limit 1) a on true)
    select og.id, og.role, og.name, og.loc, og.pos, og.k, og.u, og.q, og.e, og.amt, og.x, og.src, og.got_at from og
    where (jsonb_typeof(p_f -> 'q') is distinct from 'array' or p_f -> 'q' @> to_jsonb(og.q))
      and (jsonb_typeof(p_f -> 'k') is distinct from 'array' or p_f -> 'k' ? og.k)
      and (jsonb_typeof(p_f -> 'src') is distinct from 'array' or p_f -> 'src' ? og.src)
      and (p_f ->> 'from' is null or og.got_at >= (p_f ->> 'from')::timestamptz)
      and (p_f ->> 'to' is null or og.got_at <= (p_f ->> 'to')::timestamptz)
      and (p_f ->> 'emin' is null or og.e >= (p_f ->> 'emin')::integer)
      and (p_f ->> 'emax' is null or og.e <= (p_f ->> 'emax')::integer)
      and (og.loc in ('mail', 'run') or og.u is not null)
$$;

create or replace function public.gm_assets(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c  jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    pf public.profiles;
    sv public.saves;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into pf from public.profiles where id = p_user;
    if not found then raise exception 'no such player' using errcode = '22023'; end if;
    select * into sv from public.saves where user_id = p_user;
    return jsonb_build_object('id', pf.id, 'name', coalesce(pf.name, sv.data ->> 'name'), 'role', pf.role, 'banned', pf.banned, 'guest', public._is_guest(p_user), 'created', pf.created_at, 'seen', pf.last_seen,
        'rev', sv.rev, 'upd', sv.updated_at, 'gold', coalesce(sv.data -> 'gold', '0'::jsonb), 'dia', coalesce(sv.data -> 'dia', '0'::jsonb), 'wins', sv.data -> 'wins',
        'job', (select jsonb_object_agg(jb.k, public._job_lvxp(jb.v, c -> 'job')) from jsonb_each(case when jsonb_typeof(sv.data -> 'job') = 'object' then sv.data -> 'job' else '{}'::jsonb end) jb(k, v)),
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = p_user), '[]'::jsonb),
        'items', coalesce((select jsonb_agg(jsonb_build_object('loc', l.loc, 'pos', l.pos, 'k', l.x ->> 'k', 'u', l.x -> 'u', 'e', coalesce(l.x -> 'e', '0'::jsonb), 'n', coalesce(l.x -> 'n', '1'::jsonb),
                'q', c -> 'items' -> (l.x ->> 'k') -> 'q', 'gear', (c -> 'items' -> (l.x ->> 'k')) ? 'sell',
                'src', o.ev, 'at', o.at, 'ref', o.ref, 'frozen', public._frozen(p_user, public._ju(l.x))) order by l.loc, l.pos)
            from public._inv_loc(coalesce(sv.data, '{}'::jsonb)) l left join lateral (select a.ev, coalesce((a.ref ->> 'at')::timestamptz, case when a.ev = 'legacy' then null else a.at end) as at, a.ref from public.asset_log a
                where a.user_id = p_user and a.u = public._ju(l.x) and a.k = l.x ->> 'k' and a.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return', 'migrate') order by a.id limit 1) o on true), '[]'::jsonb),
        'mails', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'title', m.title, 'at', m.created_at, 'items', m.items) order by m.id) from public.mails m
            where m.user_id = p_user and m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0), '[]'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'dg', r.dungeon, 'diff', r.diff, 'at', r.started_at, 'loot', r.loot, 'stones', r.stones) order by r.started_at) from public.runs r
            where r.user_id = p_user and r.settled_at is null and (jsonb_array_length(r.loot) > 0 or r.stones > 0)), '[]'::jsonb),
        'log', coalesce((select jsonb_agg(to_jsonb(x) order by x.id desc) from (select a.id, a.at, a.ev, a.k, a.u, a.q, a.e, a.env, a.ref from public.asset_log a where a.user_id = p_user order by a.id desc limit 80) x), '[]'::jsonb),
        'flags', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_at desc) from (select f.id, f.at, f.last_at, f.kind, f.sev, f.n, f.detail, f.state, f.note from public.asset_flags f where f.user_id = p_user order by f.last_at desc limit 40) x), '[]'::jsonb),
        'recalls', coalesce((select jsonb_agg(jsonb_build_object('case', i.case_id, 'title', rc.title, 'k', i.k, 'u', i.u, 'e', i.e, 'state', i.state, 'at', i.at, 'comp', i.comp) order by i.id desc)
            from public.recall_items i join public.recall_cases rc on rc.id = i.case_id where i.user_id = p_user), '[]'::jsonb));
end $$;

create or replace function public._legacy_fp(p_d jsonb) returns text
language sql immutable set search_path = '' as $$
    select md5(coalesce(p_d ->> 'name', '') || '|' || coalesce(p_d ->> 'gold', '') || '|' || coalesce(p_d ->> 'uid', '') || '|' || coalesce(p_d ->> 'wins', '') || '|' ||
        coalesce((select string_agg(t.s, ',' order by t.s) from (select (l.x ->> 'k') || ':' || coalesce(l.x ->> 'u', '') || ':' || coalesce(l.x ->> 'e', '') || ':' || coalesce(l.x ->> 'n', '') s
                  from public._inv_loc(p_d) l) t), ''))
$$;

create or replace function public._legacy_review(p_d jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    its  jsonb;
    fl   jsonb := '[]'::jsonb;
    gold numeric := case when jsonb_typeof(p_d -> 'gold') = 'number' then (p_d ->> 'gold')::numeric else 0 end;
    dia  numeric := case when jsonb_typeof(p_d -> 'dia') = 'number' then (p_d ->> 'dia')::numeric else 0 end;
    meta numeric := 0;
    n    integer;
    jx   integer := coalesce((c -> 'job' ->> 'xv')::integer, 0);
    jm   integer := coalesce((c -> 'job' ->> 'max')::integer, 50);
begin
    select coalesce(jsonb_agg(jsonb_build_object('loc', l.loc, 'pos', l.pos, 'k', l.x ->> 'k', 'u', public._ju(l.x),
               'e', coalesce(case when jsonb_typeof(l.x -> 'e') = 'number' then floor((l.x ->> 'e')::numeric) end, 0),
               'n', greatest(coalesce(case when jsonb_typeof(l.x -> 'n') = 'number' then floor((l.x ->> 'n')::numeric) end, 1), 1),
               'q', (c -> 'items' -> (l.x ->> 'k') ->> 'q')::integer,
               'gear', coalesce((c -> 'items' -> (l.x ->> 'k')) ? 'sell', false),
               'ok', (c -> 'items' -> (l.x ->> 'k')) is not null or coalesce((c -> 'val') ? (l.x ->> 'k'), false) or coalesce((c -> 'stack') ? (l.x ->> 'k'), false))
               order by l.loc, l.pos), '[]'::jsonb)
        into its from public._inv_loc(p_d) l;
    if jsonb_typeof(p_d -> 'meta') = 'object' then
        select coalesce(sum(40 * t.lv * (t.lv + 1) / 2), 0) into meta from (select greatest(coalesce(case when jsonb_typeof(m.x) = 'number' then floor((m.x #>> '{}')::numeric) end, 0), 0) lv from jsonb_each(p_d -> 'meta') m(k, x)) t;
    end if;
    -- 異常提示（只提示，GM 判斷；sev 1 低、2 中、3 高）
    select count(*) into n from jsonb_array_elements(its) x where not (x ->> 'ok')::boolean;
    if n > 0 then fl := fl || jsonb_build_object('k', 'unknown_item', 'sev', 2, 'n', n, 'd', '不明道具（不會移入）'); end if;
    select count(*) into n from jsonb_array_elements(its) x where (x ->> 'gear')::boolean and ((x ->> 'e')::numeric > 15 or (x ->> 'e')::numeric < 0);
    if n > 0 then fl := fl || jsonb_build_object('k', 'enh_bad', 'sev', 3, 'n', n, 'd', '強化等級超出 0～15（會裁切到 +15）'); end if;
    select count(*) into n from jsonb_array_elements(its) x where (x ->> 'gear')::boolean and (x ->> 'e')::numeric between 10 and 15;
    if n > 0 then fl := fl || jsonb_build_object('k', 'enh_high', 'sev', 1, 'n', n, 'd', '+10 以上的裝備'); end if;
    select count(*) into n from jsonb_array_elements(its) x where (x ->> 'gear')::boolean and (x ->> 'q')::integer > coalesce((c ->> 'qmax')::integer, 4);
    if n > 0 then fl := fl || jsonb_build_object('k', 'locked_q', 'sev', 3, 'n', n, 'd', '尚未開放的品質'); end if;
    select count(*) into n from jsonb_array_elements(its) x where (x ->> 'gear')::boolean and (x ->> 'q')::integer between 3 and coalesce((c ->> 'qmax')::integer, 4);
    if n > 0 then fl := fl || jsonb_build_object('k', 'high_q', 'sev', 1, 'n', n, 'd', '紫色以上的裝備（適用全服紫裝回收政策）'); end if;
    select count(*) into n from (select x ->> 'u' from jsonb_array_elements(its) x where x ->> 'u' is not null group by 1 having count(*) > 1) t;
    if n > 0 then fl := fl || jsonb_build_object('k', 'dup_uid', 'sev', 3, 'n', n, 'd', '同一個識別碼出現在兩件道具上（移植時會重新配號）'); end if;
    select count(*) into n from jsonb_array_elements(its) x where (c -> 'stack') ? (x ->> 'k') and (x ->> 'n')::numeric > (c -> 'stack' ->> (x ->> 'k'))::numeric;
    if n > 0 then fl := fl || jsonb_build_object('k', 'stack_bad', 'sev', 2, 'n', n, 'd', '堆疊數量超過上限（會裁切）'); end if;
    select count(*) into n from jsonb_array_elements(its) x where x ->> 'loc' = 'eq' and (x ->> 'ok')::boolean and not public._legacy_slot_ok(x ->> 'k', x ->> 'pos');
    if n > 0 then fl := fl || jsonb_build_object('k', 'eq_slot', 'sev', 1, 'n', n, 'd', '穿戴欄位和道具種類不符（會改放暫存箱）'); end if;
    if gold > 1000000 then fl := fl || jsonb_build_object('k', 'gold_high', 'sev', case when gold > 5000000 then 3 else 2 end, 'n', gold, 'd', '金幣持有偏高'); end if;
    if dia > 0 then fl := fl || jsonb_build_object('k', 'dia', 'sev', 2, 'n', dia, 'd', '舊版訪客拿不到鑽石（鑽石只由伺服器郵件發放）'); end if;
    if meta > 0 then fl := fl || jsonb_build_object('k', 'meta', 'sev', 1, 'n', meta, 'd', '舊版王國強化還沒退款：移植時照遊戲規則換成金幣'); end if;
    select count(*) into n from jsonb_each(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' else '{}'::jsonb end) j(k, x)
        where jsonb_typeof(j.x) = 'object' and (coalesce((j.x ->> 'xv')::integer, 0) <> jx or coalesce((j.x ->> 'lv')::numeric, 1) > jm);
    if n > 0 then fl := fl || jsonb_build_object('k', 'job_old', 'sev', 1, 'n', n, 'd', 'JOB 紀錄是舊格式（保留等級，這一級的經驗歸零）'); end if;
    select count(*) into n from jsonb_array_elements(its) x where x ->> 'loc' = 'wh';
    if n > coalesce((c ->> 'wh')::integer, 96) then fl := fl || jsonb_build_object('k', 'wh_over', 'sev', 2, 'n', n, 'd', '倉庫超過容量'); end if;
    return jsonb_build_object('items', its, 'flags', fl, 'sum', jsonb_build_object(
        'name', p_d ->> 'name', 'cls', p_d ->> 'cls', 'gold', gold, 'dia', dia, 'meta', meta,
        'wins', coalesce(case when jsonb_typeof(p_d -> 'wins') = 'number' then (p_d ->> 'wins')::numeric end, 0),
        'best', coalesce(case when jsonb_typeof(p_d -> 'best') = 'number' then (p_d ->> 'best')::numeric end, 0),
        'items', jsonb_array_length(its),
        'gear', (select coalesce(jsonb_object_agg(t.q, t.c), '{}'::jsonb) from (select coalesce(x ->> 'q', '?') q, count(*) c from jsonb_array_elements(its) x where (x ->> 'gear')::boolean group by 1) t),
        'stone', (select coalesce(sum((x ->> 'n')::numeric), 0) from jsonb_array_elements(its) x where x ->> 'k' = 'stone'),
        'job', (select coalesce(jsonb_object_agg(j.k, coalesce((j.x ->> 'lv')::numeric, 1)), '{}'::jsonb) from jsonb_each(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' else '{}'::jsonb end) j(k, x) where jsonb_typeof(j.x) = 'object'),
        'clears', (select coalesce(jsonb_object_agg(g.k, coalesce((g.x ->> 'clear')::numeric, 0)), '{}'::jsonb) from jsonb_each(case when jsonb_typeof(p_d -> 'dg') = 'object' then p_d -> 'dg' else '{}'::jsonb end) g(k, x) where jsonb_typeof(g.x) = 'object' and coalesce((g.x ->> 'clear')::numeric, 0) > 0)));
end $$;

create or replace function public._legacy_blank(p_d jsonb) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(case when jsonb_typeof(p_d -> 'wins') = 'number' then (p_d ->> 'wins')::numeric end, 0) = 0
       and not exists (select 1 from public._inv_all(coalesce(p_d, '{}'::jsonb)) t(x) where ((select gc.v from public.game_config gc where gc.k = 'loot') -> 'items' -> (t.x ->> 'k')) ? 'sell')
       and not exists (select 1 from jsonb_each(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' else '{}'::jsonb end) j(k, x)
                       where jsonb_typeof(j.x) = 'object' and (coalesce((j.x ->> 'lv')::numeric, 1) > 1 or coalesce((j.x ->> 'xp')::numeric, 0) > 0))
$$;

create or replace function public._legacy_slot_ok(p_k text, p_pos text) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(p_pos in ('head', 'body', 'belt', 'legs', 'foot', 'neck', 'weapon', 'hand', 'ring1', 'ring2') and (
        case when t in ('sword', 'staff', 'bow', 'blade') then 'weapon' else t end = case when p_pos in ('ring1', 'ring2') then 'ring' else p_pos end), false)
    from (select substring(p_k from '^[a-z]+_([a-z]+)[0-9]') t) q
$$;

create or replace function public._legacy_build(p_t jsonb, p_l jsonb, p_mode text, p_base integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c     jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    jx    integer := coalesce((c -> 'job' ->> 'xv')::integer, 0);
    jm    integer := coalesce((c -> 'job' ->> 'max')::integer, 50);
    nb    integer := coalesce((c ->> 'bag')::integer, 48);
    nx    integer := coalesce((c ->> 'box')::integer, 60);
    nw    integer := coalesce((c ->> 'wh')::integer, 96);
    t     jsonb := case when jsonb_typeof(p_t) = 'object' then p_t else '{}'::jsonb end;
    l     jsonb := case when jsonb_typeof(p_l) = 'object' then p_l else '{}'::jsonb end;
    u     integer := coalesce(p_base, 0);
    r     record;
    x     jsonb;
    it    jsonb;
    moved jsonb := '[]'::jsonb;
    drp   jsonb := '[]'::jsonb;
    bag   jsonb;
    eq    jsonb := '{}'::jsonb;
    box   jsonb := '[]'::jsonb;
    wh    jsonb := '[]'::jsonb;
    extra jsonb := '[]'::jsonb;
    over  integer := 0;
    d     jsonb;
    lg    numeric := greatest(coalesce(case when jsonb_typeof(l -> 'gold') = 'number' then floor((l ->> 'gold')::numeric) end, 0), 0);
    ld    numeric := greatest(coalesce(case when jsonb_typeof(l -> 'dia') = 'number' then floor((l ->> 'dia')::numeric) end, 0), 0);
    tg    numeric := greatest(coalesce(case when jsonb_typeof(t -> 'gold') = 'number' then (t ->> 'gold')::numeric end, 0), 0);
    td    numeric := greatest(coalesce(case when jsonb_typeof(t -> 'dia') = 'number' then (t ->> 'dia')::numeric end, 0), 0);
    lw    numeric := coalesce(case when jsonb_typeof(l -> 'wins') = 'number' then floor((l ->> 'wins')::numeric) end, 0);
    tw    numeric := coalesce(case when jsonb_typeof(t -> 'wins') = 'number' then (t ->> 'wins')::numeric end, 0);
    meta  numeric := 0;
    job   jsonb;
    dg    jsonb;
    k     text;
    a     jsonb;
    b     jsonb;
    i     integer;
    gift  jsonb;
begin
    if jsonb_typeof(l -> 'meta') = 'object' then
        select coalesce(sum(40 * t2.lv * (t2.lv + 1) / 2), 0) into meta from (select greatest(coalesce(case when jsonb_typeof(m.x) = 'number' then floor((m.x #>> '{}')::numeric) end, 0), 0) lv from jsonb_each(l -> 'meta') m(k, x)) t2;
    end if;
    select coalesce(jsonb_agg('null'::jsonb), '[]'::jsonb) into bag from generate_series(1, nb);
    -- 舊存檔的每件道具：檢查、裁切、重新配識別碼
    for r in select q.loc, q.pos, q.x from public._inv_loc(l) q
             order by case q.loc when 'eq' then 0 when 'bag' then 1 when 'box' then 2 else 3 end, case when q.pos ~ '^[0-9]{1,6}$' then q.pos::integer end, q.pos loop
        k := r.x ->> 'k';
        if not ((c -> 'items' -> k) is not null or coalesce((c -> 'val') ? k, false) or coalesce((c -> 'stack') ? k, false)) then
            drp := drp || jsonb_build_object('k', k, 'why', 'unknown'); continue;
        end if;
        u := u + 1;
        it := jsonb_build_object('u', u, 'k', k);
        if (c -> 'items' -> k) ? 'sell' then
            i := least(greatest(coalesce(case when jsonb_typeof(r.x -> 'e') = 'number' then floor((r.x ->> 'e')::numeric) end, 0), 0), 15)::integer;
            if i > 0 then it := it || jsonb_build_object('e', i); end if;
        elsif (c -> 'stack') ? k then
            it := it || jsonb_build_object('n', least(greatest(coalesce(case when jsonb_typeof(r.x -> 'n') = 'number' then floor((r.x ->> 'n')::numeric) end, 1), 1), (c -> 'stack' ->> k)::numeric));
        end if;
        moved := moved || (it || jsonb_build_object('from', r.loc, 'old', public._ju(r.x)));
        if p_mode = 'replace' then
            if r.loc = 'eq' and not eq ? r.pos and public._legacy_slot_ok(k, r.pos) then eq := eq || jsonb_build_object(r.pos, it);
            elsif r.loc = 'bag' and r.pos ~ '^[0-9]{1,6}$' and r.pos::integer < nb and bag -> r.pos::integer = 'null'::jsonb then bag := jsonb_set(bag, array[r.pos], it);
            elsif r.loc = 'wh' and jsonb_array_length(wh) < nw then wh := wh || it;
            elsif r.loc = 'box' and jsonb_array_length(box) < nx then box := box || it;
            else extra := extra || it; end if;
        else extra := extra || it; end if;
    end loop;
    -- JOB：每個職業取等級較高（同級取經驗較多）的那一份；舊格式保留等級、經驗歸零
    job := case when jsonb_typeof(t -> 'job') = 'object' then t -> 'job' else '{}'::jsonb end;
    for k, a in select j.k, j.x from jsonb_each(case when jsonb_typeof(l -> 'job') = 'object' then l -> 'job' else '{}'::jsonb end) j(k, x) where jsonb_typeof(j.x) = 'object' loop
        a := a || jsonb_build_object('lv', least(greatest(coalesce(floor(case when jsonb_typeof(a -> 'lv') = 'number' then (a ->> 'lv')::numeric end), 1), 1), jm));
        if coalesce(case when jsonb_typeof(a -> 'xv') = 'number' then (a ->> 'xv')::integer end, 0) <> jx then a := a || jsonb_build_object('xp', 0, 'xv', jx); end if;
        b := job -> k;
        if b is null or jsonb_typeof(b) <> 'object' or (a ->> 'lv')::numeric > coalesce((b ->> 'lv')::numeric, 1)
           or ((a ->> 'lv')::numeric = coalesce((b ->> 'lv')::numeric, 1) and coalesce((a ->> 'xp')::numeric, 0) > coalesce((b ->> 'xp')::numeric, 0)) then
            job := job || jsonb_build_object(k, a);
        end if;
    end loop;
    -- 副本紀錄：每個副本・難度的通關次數、里程碑取較高者，最佳時間取較快者
    dg := case when jsonb_typeof(t -> 'dg') = 'object' then t -> 'dg' else '{}'::jsonb end;
    for k, a in select g.k, g.x from jsonb_each(case when jsonb_typeof(l -> 'dg') = 'object' then l -> 'dg' else '{}'::jsonb end) g(k, x) where jsonb_typeof(g.x) = 'object' loop
        b := case when jsonb_typeof(dg -> k) = 'object' then dg -> k else '{}'::jsonb end;
        dg := dg || jsonb_build_object(k, b || a || jsonb_build_object(
            'clear', greatest(coalesce((a ->> 'clear')::numeric, 0), coalesce((b ->> 'clear')::numeric, 0)),
            'best', (select coalesce(min(v), 0) from unnest(array[(a ->> 'best')::numeric, (b ->> 'best')::numeric]) v where v > 0),
            'm', (select coalesce(jsonb_agg(greatest(coalesce((a -> 'm' ->> (s - 1))::numeric, 0), coalesce((b -> 'm' ->> (s - 1))::numeric, 0)) order by s), '[]'::jsonb)
                  from generate_series(1, greatest(coalesce(jsonb_array_length(case when jsonb_typeof(a -> 'm') = 'array' then a -> 'm' end), 0), coalesce(jsonb_array_length(case when jsonb_typeof(b -> 'm') = 'array' then b -> 'm' end), 0))) s)));
    end loop;
    gift := coalesce(case when jsonb_typeof(l -> 'gift') = 'object' then l -> 'gift' end, '{}'::jsonb) || coalesce(case when jsonb_typeof(t -> 'gift') = 'object' then t -> 'gift' end, '{}'::jsonb);
    if p_mode = 'replace' then
        -- 以舊角色為主；目標帳號原本的道具全部放進暫存箱（重新配號）
        for x in select q.x from public._inv_all(t) q(x) loop
            u := u + 1; extra := extra || ((x - 'u') || jsonb_build_object('u', u)); moved := moved || jsonb_build_object('k', x ->> 'k', 'u', u, 'from', 'target', 'old', public._ju(x));
        end loop;
        d := (select coalesce(jsonb_object_agg(e.k, e.x), '{}'::jsonb) from jsonb_each(l) e(k, x) where e.k in ('name', 'cls', 'best', 'hatShow', 'dgSel', 'dfSel'))
            || (select coalesce(jsonb_object_agg(e.k, e.x), '{}'::jsonb) from jsonb_each(t) e(k, x) where e.k in ('set', 'mute', 'news', 'name'));
        for x in select e.x from jsonb_array_elements(extra) e(x) loop
            if jsonb_array_length(box) < nx then box := box || x; else over := over + 1; end if;
        end loop;
    else
        d := t;
        if jsonb_typeof(t -> 'wh') = 'array' then wh := t -> 'wh'; end if;
        if jsonb_typeof(t -> 'box') = 'array' then box := t -> 'box'; end if;
        for x in select e.x from jsonb_array_elements(extra) e(x) loop
            if jsonb_array_length(wh) < nw then wh := wh || x; elsif jsonb_array_length(box) < nx then box := box || x; else over := over + 1; end if;
        end loop;
        if jsonb_typeof(t -> 'bag') = 'array' then bag := t -> 'bag'; end if;
        eq := case when jsonb_typeof(t -> 'eq') = 'object' then t -> 'eq' else '{}'::jsonb end;
        d := d || jsonb_build_object('best', (select coalesce(min(v), 0) from unnest(array[(t ->> 'best')::numeric, (l ->> 'best')::numeric]) v where v > 0));
    end if;
    d := (d - 'meta' - 'tester' - 'role' - 'migrated' - 'skin') || jsonb_build_object('gold', tg + lg + meta, 'dia', td + ld, 'bag', bag, 'eq', eq, 'box', box, 'wh', wh, 'job', job, 'dg', dg,
        'uid', u, 'wins', tw + lw, 'gift', gift, 'ep', public._epoch(false), 'meta', '{}'::jsonb);
    return jsonb_build_object('d', d, 'moved', moved, 'dropped', drp, 'over', over, 'gold', lg + meta, 'dia', ld, 'base', p_base);
end $$;

create or replace function public.legacy_submit(p_data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    f   text;
    rv  jsonb;
    cid bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p_data is null or jsonb_typeof(p_data) <> 'object' or octet_length(p_data::text) > 131072 then raise exception 'bad save' using errcode = '22023'; end if;
    if coalesce(case when jsonb_typeof(p_data -> 'ep') = 'number' then (p_data ->> 'ep')::integer end, 1) <> public._epoch(false) then return jsonb_build_object('ok', false, 'reason', 'epoch'); end if;
    if coalesce(case when jsonb_typeof(p_data -> 'wins') = 'number' then (p_data ->> 'wins')::numeric end, 0) = 0
       and coalesce(case when jsonb_typeof(p_data -> 'gold') = 'number' then (p_data ->> 'gold')::numeric end, 0) = 0
       and not exists (select 1 from public._inv_loc(p_data)) then return jsonb_build_object('ok', false, 'reason', 'empty'); end if;
    select id into cid from public.legacy_claims where user_id = uid and state = 'pending';
    if found then return jsonb_build_object('ok', false, 'reason', 'pending', 'id', cid); end if;
    if exists (select 1 from public.legacy_claims where user_id = uid and state = 'approved') then return jsonb_build_object('ok', false, 'reason', 'done'); end if;
    if (select count(*) from public.legacy_claims where user_id = uid) >= 5 then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
    f := public._legacy_fp(p_data);
    if exists (select 1 from public.legacy_claims where fp = f and state in ('pending', 'approved')) then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    rv := public._legacy_review(p_data);
    begin
        insert into public.legacy_claims (user_id, fp, name, data, review, env) values (uid, f, left(p_data ->> 'name', 40), p_data, rv, public._client() ->> 'ch') returning id into cid;
    exception when unique_violation then return jsonb_build_object('ok', false, 'reason', 'dup');
    end;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'legacy_submit', uid, jsonb_build_object('claim', cid, 'name', p_data ->> 'name', 'flags', jsonb_array_length(rv -> 'flags')));
    perform public._econ(uid, jsonb_build_object('legacy|submit', 1));
    return jsonb_build_object('ok', true, 'id', cid);
end $$;

create or replace function public.gm_legacy_list(p_state text default 'pending') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'state', c.state, 'name', c.name, 'at', c.created_at, 'done', c.decided_at, 'mode', c.mode, 'note', c.note,
            'user', c.user_id, 'acct', pf.name, 'email', u.email, 'guest', public._is_guest(c.user_id), 'sum', c.review -> 'sum',
            'flags', jsonb_array_length(coalesce(c.review -> 'flags', '[]'::jsonb)), 'sev', (select coalesce(max((f ->> 'sev')::integer), 0) from jsonb_array_elements(coalesce(c.review -> 'flags', '[]'::jsonb)) f))
            order by c.id desc)
        from public.legacy_claims c left join public.profiles pf on pf.id = c.user_id left join auth.users u on u.id = c.user_id
        where coalesce(p_state, 'all') = 'all' or c.state = p_state), '[]'::jsonb);
end $$;

create or replace function public._legacy_base(p_user uuid, p_d jsonb) returns integer
language sql stable security definer set search_path = '' as $$
    select greatest(coalesce(case when jsonb_typeof(p_d -> 'uid') = 'number' then floor((p_d ->> 'uid')::numeric)::integer end, 0),
                    coalesce((select max(public._ju(t.x)) from public._inv_all(coalesce(p_d, '{}'::jsonb)) t(x)), 0),
                    coalesce((select max(a.u) from public.asset_log a where a.user_id = p_user), 0))
$$;

create or replace function public.gm_legacy_get(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c   public.legacy_claims;
    sv  public.saves;
    pf  public.profiles;
    pv  jsonb := '{}'::jsonb;
    b   jsonb;
    m   text;
    bl  boolean;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into c from public.legacy_claims where id = p_id;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into sv from public.saves where user_id = c.user_id;
    select * into pf from public.profiles where id = c.user_id;
    bl := public._legacy_blank(sv.data);
    if c.state = 'pending' then
        foreach m in array array['replace', 'merge'] loop
            b := public._legacy_build(sv.data, c.data, m, public._legacy_base(c.user_id, sv.data));
            pv := pv || jsonb_build_object(m, jsonb_build_object('ok', (m = 'merge' or bl) and (b ->> 'over')::integer = 0,
                'over', b -> 'over', 'gold', b -> 'd' -> 'gold', 'dia', b -> 'd' -> 'dia', 'moved', jsonb_array_length(b -> 'moved'),
                'dropped', b -> 'dropped', 'cls', b -> 'd' ->> 'cls', 'wins', b -> 'd' -> 'wins', 'job', (select coalesce(jsonb_object_agg(j.k, j.x -> 'lv'), '{}'::jsonb) from jsonb_each(b -> 'd' -> 'job') j(k, x)),
                'eq', (select count(*) from jsonb_each(b -> 'd' -> 'eq') e(k, x) where jsonb_typeof(e.x) = 'object'),
                'bag', (select count(*) from jsonb_array_elements(b -> 'd' -> 'bag') e(x) where jsonb_typeof(e.x) = 'object'),
                'box', jsonb_array_length(b -> 'd' -> 'box'), 'wh', jsonb_array_length(b -> 'd' -> 'wh'),
                'clears', (select count(*) from jsonb_each(b -> 'd' -> 'dg') g(k, x) where coalesce((g.x ->> 'clear')::numeric, 0) > 0)));
        end loop;
    end if;
    return jsonb_build_object('ok', true, 'id', c.id, 'state', c.state, 'name', c.name, 'at', c.created_at, 'done', c.decided_at, 'mode', c.mode, 'note', c.note, 'env', c.env,
        'review', c.review, 'result', c.result,
        'target', jsonb_build_object('id', c.user_id, 'name', pf.name, 'role', pf.role, 'banned', pf.banned, 'guest', public._is_guest(c.user_id), 'email', (select u.email from auth.users u where u.id = c.user_id),
            'last', pf.last_seen, 'rev', sv.rev, 'blank', bl, 'gold', coalesce((sv.data ->> 'gold')::numeric, 0), 'dia', coalesce((sv.data ->> 'dia')::numeric, 0),
            'wins', coalesce((sv.data ->> 'wins')::numeric, 0), 'items', (select count(*) from public._inv_all(coalesce(sv.data, '{}'::jsonb)))),
        'similar', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'state', o.state, 'name', o.name, 'acct', (select q.name from public.profiles q where q.id = o.user_id)))
            from public.legacy_claims o where o.id <> c.id and o.state <> 'rejected' and (lower(o.name) = lower(c.name)
                or (select count(*) from public._inv_loc(o.data) a join public._inv_loc(c.data) z on a.x ->> 'k' = z.x ->> 'k' and a.x ->> 'u' = z.x ->> 'u') >= 3)), '[]'::jsonb),
        'preview', pv);
end $$;

create or replace function public.gm_legacy_decide(p_id bigint, p_ok boolean, p_mode text default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    me  uuid := auth.uid();
    c   public.legacy_claims;
    sv  public.saves;
    pf  public.profiles;
    bs  integer;
    b   jsonb;
    d   jsonb;
    nm  text;
    nmr text;
    c0  jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into c from public.legacy_claims where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if c.state <> 'pending' then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    if not coalesce(p_ok, false) then
        update public.legacy_claims set state = 'rejected', note = left(nullif(btrim(coalesce(p_note, '')), ''), 300), gm = me, decided_at = now() where id = p_id;
        insert into public.audit_log (actor, action, target, detail) values (me, 'legacy_reject', c.user_id, jsonb_build_object('claim', p_id, 'note', p_note));
        perform public._econ(me, jsonb_build_object('legacy|reject', 1));
        return jsonb_build_object('ok', true, 'state', 'rejected');
    end if;
    if p_mode is null or p_mode not in ('replace', 'merge') then return jsonb_build_object('ok', false, 'reason', 'mode'); end if;
    select * into pf from public.profiles where id = c.user_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'noacct'); end if;
    if pf.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if exists (select 1 from public.legacy_claims where user_id = c.user_id and state = 'approved') then return jsonb_build_object('ok', false, 'reason', 'done'); end if;
    if exists (select 1 from public.legacy_claims where fp = c.fp and state = 'approved') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    select * into sv from public.saves where user_id = c.user_id for update;
    if not found then
        insert into public.saves (user_id, data, rev) values (c.user_id, jsonb_build_object('ep', public._epoch(false), 'gold', 0), 1) returning * into sv;
    end if;
    if p_mode = 'replace' and not public._legacy_blank(sv.data) then return jsonb_build_object('ok', false, 'reason', 'progress'); end if;
    bs := public._legacy_base(c.user_id, sv.data);
    b := public._legacy_build(sv.data, c.data, p_mode, bs);
    if (b ->> 'over')::integer > 0 then return jsonb_build_object('ok', false, 'reason', 'over', 'over', (b ->> 'over')::integer); end if;
    d := b -> 'd';
    -- 角色名稱：帳號已經有名字就保留（名稱只能由 claim_name／GM 改）；還沒有名字時沿用舊名稱（合規而且沒有人用）
    nm := pf.name;
    if nm is null then
        nmr := normalize(btrim(coalesce(c.data ->> 'name', '')), NFKC);
        if nmr <> '' and public.name_problem(nmr) is null and not exists (select 1 from public.profiles q where lower(q.name) = lower(nmr) and q.id <> c.user_id) then
            update public.profiles set name = nmr where id = c.user_id; nm := nmr;
        end if;
    end if;
    if nm is not null then d := d || jsonb_build_object('name', nm); end if; -- 沒有沿用成功：存檔留著舊名稱，玩家下次開遊戲時會照一般流程確認名稱
    perform public._backup_save(c.user_id, 'legacy_import');
    update public.saves set data = d, rev = sv.rev + 1, updated_at = now() where user_id = c.user_id;
    -- 資產監控：移入的每件裝備記一筆履歷（來源「舊版訪客資料移植」），金幣、鑽石、強化石、裝備件數記進每日彙總
    perform public._alog(c.user_id, (select coalesce(jsonb_agg(jsonb_build_object('ev', 'migrate', 'k', m.x ->> 'k', 'u', (m.x ->> 'u')::integer, 'e', coalesce((m.x ->> 'e')::integer, 0),
            'ref', jsonb_build_object('claim', p_id, 'old', m.x -> 'old', 'from', m.x ->> 'from'))), '[]'::jsonb)
        from jsonb_array_elements(b -> 'moved') m(x) where m.x ->> 'from' <> 'target' and (c0 -> 'items' -> (m.x ->> 'k')) ? 'sell'));
    perform public._econ(c.user_id, jsonb_build_object('legacy|approve', 1, 'legacy_in|gold', (b ->> 'gold')::numeric, 'legacy_in|dia', (b ->> 'dia')::numeric,
        'legacy_in|stone', (select coalesce(sum((m.x ->> 'n')::numeric), 0) from jsonb_array_elements(b -> 'moved') m(x) where m.x ->> 'k' = 'stone' and m.x ->> 'from' <> 'target'),
        'legacy_in|gear', (select count(*) from jsonb_array_elements(b -> 'moved') m(x) where m.x ->> 'from' <> 'target' and (c0 -> 'items' -> (m.x ->> 'k')) ? 'sell')));
    update public.legacy_claims set state = 'approved', mode = p_mode, note = left(nullif(btrim(coalesce(p_note, '')), ''), 300), gm = me, decided_at = now(),
        before = jsonb_build_object('rev', sv.rev, 'data', sv.data),
        result = jsonb_build_object('rev', sv.rev + 1, 'name', nm, 'gold', (b ->> 'gold')::numeric, 'dia', (b ->> 'dia')::numeric, 'moved', b -> 'moved', 'dropped', b -> 'dropped', 'base', bs)
        where id = p_id;
    insert into public.audit_log (actor, action, target, detail) values (me, 'legacy_import', c.user_id, jsonb_build_object('claim', p_id, 'mode', p_mode, 'rev', sv.rev + 1,
        'gold', (b ->> 'gold')::numeric, 'dia', (b ->> 'dia')::numeric, 'items', jsonb_array_length(b -> 'moved'), 'dropped', jsonb_array_length(b -> 'dropped')));
    return jsonb_build_object('ok', true, 'state', 'approved', 'rev', sv.rev + 1, 'name', nm, 'moved', jsonb_array_length(b -> 'moved'), 'dropped', b -> 'dropped');
end $$;

revoke execute on function public._legacy_fp(jsonb), public._legacy_review(jsonb), public._legacy_slot_ok(text, text), public._legacy_blank(jsonb), public._legacy_build(jsonb, jsonb, text, integer), public._legacy_base(uuid, jsonb),
    public.legacy_submit(jsonb), public.gm_legacy_list(text), public.gm_legacy_get(bigint), public.gm_legacy_decide(bigint, boolean, text, text) from public, anon, authenticated;
grant execute on function public.legacy_submit(jsonb), public.gm_legacy_list(text), public.gm_legacy_get(bigint), public.gm_legacy_decide(bigint, boolean, text, text) to authenticated;
commit;
