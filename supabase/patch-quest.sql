-- OLDLAND Survivors 資料庫更新：任務（新手冒險引導）。由 tools/gen-patch-quest.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
-- 新增 quest_log 資料表、game_config 'quest'（正式站 off、Beta 只開放測試玩家）、quest_claim（一次性任務獎勵）、quest_skip（跳過的永久紀錄）；
-- 第二版（2026-12-08）：新手教學改為一次性——既有帳號不補發（since）、跳過後不能再領。已經套用過第一版的資料庫直接再執行這一份。
-- _recall_match／gm_assets 的資產來源清單加入 quest。不改任何存檔、信件或既有設定；正式站玩家在經營者開放前完全不受影響。
-- 回退：執行 supabase/patch-quest-rollback.sql。
begin;
create or replace function public._recall_match(p_f jsonb) returns table (user_id uuid, role text, name text, loc text, pos text, k text, u integer, q integer, e integer, n integer, item jsonb, src text, got_at timestamptz)
language sql stable security definer set search_path = '' as $$
    with c as (select gc.v from public.game_config gc where gc.k = 'loot'),
    pr as (select p.id, p.role, coalesce(p.name, s.data ->> 'name') as name, s.data from public.profiles p left join public.saves s on s.user_id = p.id
           where (p_f ->> 'user' is null or p.id = (p_f ->> 'user')::uuid) and (jsonb_typeof(p_f -> 'roles') is distinct from 'array' or p_f -> 'roles' ? p.role)),
    inv as (
        select pr.id, pr.role, pr.name, l.loc, coalesce(public._ju(l.x)::text, l.pos) as pos, l.x, null::timestamptz as t0 from pr cross join lateral public._inv_loc(coalesce(pr.data, '{}'::jsonb)) l
        union all
        select pr.id, pr.role, pr.name, 'mail', m.id::text, jsonb_build_object('k', me.x ->> 'k', 'n', me.x -> 'n'), m.created_at
            from pr join public.mails m on m.user_id = pr.id and m.claimed_at is null and m.deleted_at is null and (m.expires_at is null or m.expires_at > now()) cross join lateral jsonb_array_elements(m.items) me(x)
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
               where l.user_id = it.id and l.u = it.u and l.k = it.k and l.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return', 'migrate', 'stall_buy', 'quest') order by l.id limit 1) a on true)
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
                where a.user_id = p_user and a.u = public._ju(l.x) and a.k = l.x ->> 'k' and a.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return', 'migrate', 'stall_buy', 'quest') order by a.id limit 1) o on true), '[]'::jsonb),
        'mails', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'title', m.title, 'at', m.created_at, 'items', m.items, 'kind', m.kind, 'exp', m.expires_at) order by m.id) from public.mails m
            where m.user_id = p_user and m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0), '[]'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'dg', r.dungeon, 'diff', r.diff, 'at', r.started_at, 'loot', r.loot, 'stones', r.stones) order by r.started_at) from public.runs r
            where r.user_id = p_user and r.settled_at is null and (jsonb_array_length(r.loot) > 0 or r.stones > 0)), '[]'::jsonb),
        'log', coalesce((select jsonb_agg(to_jsonb(x) order by x.id desc) from (select a.id, a.at, a.ev, a.k, a.u, a.q, a.e, a.env, a.ref from public.asset_log a where a.user_id = p_user order by a.id desc limit 80) x), '[]'::jsonb),
        'flags', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_at desc) from (select f.id, f.at, f.last_at, f.kind, f.sev, f.n, f.detail, f.state, f.note from public.asset_flags f where f.user_id = p_user order by f.last_at desc limit 40) x), '[]'::jsonb),
        'recalls', coalesce((select jsonb_agg(jsonb_build_object('case', i.case_id, 'title', rc.title, 'k', i.k, 'u', i.u, 'e', i.e, 'state', i.state, 'at', i.at, 'comp', i.comp) order by i.id desc)
            from public.recall_items i join public.recall_cases rc on rc.id = i.case_id where i.user_id = p_user), '[]'::jsonb),
        -- 擺攤：這位玩家攤位上由伺服器保管中的商品
        'stall', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'stall', i.stall_id, 'env', i.env, 'k', i.k, 'u', i.u, 'e', i.e, 'q', i.q, 'price', i.price, 'at', i.at) order by i.id)
            from public.stall_items i where i.seller = p_user and i.state = 'on' and i.qty is null), '[]'::jsonb),
        -- v1.4.0：回溯沙漏（全職業 JOB 重置）的紀錄
        'resets', coalesce((select jsonb_agg(jsonb_build_object('at', a.at, 'd', a.detail) order by a.id desc) from public.audit_log a where a.action = 'job_reset' and a.target = p_user), '[]'::jsonb));
end $$;

-- ───────────────────────── 任務（新手冒險引導「冒險者的第一步」） ─────────────────────────
-- 任務的流程、對白與教學進度都在用戶端（src/quest.js；進度記在存檔的 q 欄位，跟著帳號走，換裝置、訪客綁定 Google 都還在）。
-- 伺服器只管「一次性獎勵」：quest_claim 驗證條件、發放、記下 quest_log，每個帳號每個任務只發一次（主鍵擋重複）。
-- 新手教學是一次性的：沒有重新體驗。quest_log 是永久紀錄（領過的獎勵、主動跳過 q = 'skip'），換職業、綁定 Google、換裝置、清快取、重新登入、重複呼叫都領不到第二次；
-- 跳過之後不能再領任何任務獎勵；功能開放之前就存在的帳號（since）不補發。
--   設定 game_config 'quest'：
--     on   開放對象，依站別 {"prod": "off", "beta": "tester"}（正式公開時把 prod 改成 "all"）
--     since 各站開放的時間 {"beta": "…"}：帳號建立時間早於它的是既有玩家，不補發（reason old）。沒有設定的站別一律不發——正式公開時要同時寫入 since.prod。
--     q    { 任務代號: { pre 前置任務（要先領過）, need 伺服器驗證的條件（run 有一場已結算且打了 secs 秒以上的副本／enh 身上或背包有強化 +1 以上的裝備）,
--                        gold 金幣, give [[道具, 數量], …]（"@weapon" = 目前職業的白色基礎武器，見 wp） } }
--     wp   各職業的基礎武器
--   獎勵由經營者決定；改數量只改這份設定，不必改程式。背包放不下就不發（reason full），不寄信、不折金幣。
--   quest_log 同時是新手里程碑（營運分析、之後的邀請碼「有效遊玩」判定）：nb3 = 打完第一場副本、nb5 = 完成基礎教學。
create table if not exists public.quest_log (
    user_id uuid not null references auth.users (id) on delete cascade,
    q       text not null,
    env     text not null default 'prod',
    at      timestamptz not null default now(),
    got     jsonb,
    primary key (user_id, q)
);
create index if not exists quest_log_at on public.quest_log (at);
alter table public.quest_log enable row level security;
revoke all on public.quest_log from anon, authenticated;
insert into public.game_config (k, v) values ('quest', '{"on":{"prod":"off","beta":"tester"},"since":{"beta":"2026-12-08T10:47:00+00:00"},"wp":{"knight":"w_sword1","mage":"w_staff1","archer":"w_bow1","swordsman":"w_blade1"},"q":{"nb1":{"give":[["@weapon",1]]},"nb3":{"pre":"nb1","need":"run","secs":20,"gold":300,"give":[["stone",3]]},"nb4":{"pre":"nb3","give":[["jobbook",1]]},"nb5":{"pre":"nb4","need":"enh","gold":500,"give":[["stone",2]]}}}'::jsonb)
    on conflict (k) do nothing;
update public.game_config set v = v || '{"since":{"beta":"2026-12-08T10:47:00+00:00"}}'::jsonb where k = 'quest' and not v ? 'since'; -- 第一版（有重新體驗）已經建立的設定補上 since

-- 這個請求能不能領任務獎勵（角色＋來自哪個站）
create or replace function public._quest_on(p_role text, p_q jsonb) returns boolean
language sql stable set search_path = '' as $$
    with c as (select coalesce(case when jsonb_typeof(p_q -> 'on') = 'object' then p_q -> 'on' ->> (public._client() ->> 'ch') else p_q ->> 'on' end, 'off') as o)
    select coalesce(c.o = 'all' or (c.o = 'tester' and p_role in ('tester', 'gm')), false) from c
$$;

-- 領取任務獎勵。p_rev = 用戶端手上的存檔版本（先把待上傳的進度送出再呼叫）。
-- 回傳 { ok: true, rev, data, gold, got: [[道具, 數量], …] } 或 { ok: false, reason: banned | restart | ops | off | old | noquest | stale | done | pre | need | full }
create or replace function public.quest_claim(p_q text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    qc   jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'quest'), '{}'::jsonb);
    qd   jsonb;
    d    jsonb;
    rv   integer;
    it   jsonb;
    k    text;
    n    integer;
    res  jsonb;
    gold numeric;
    got  jsonb := '[]'::jsonb;
    alog jsonb := '[]'::jsonb;
    econ jsonb := '{}'::jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if c is null or not public._quest_on(p.role, qc) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    -- 功能開放之前就存在的帳號是既有玩家：不補發新手獎勵（since 沒設定的站別一律不發）
    if p.created_at < coalesce((qc -> 'since' ->> (public._client() ->> 'ch'))::timestamptz, 'infinity'::timestamptz) then return jsonb_build_object('ok', false, 'reason', 'old'); end if;
    qd := qc -> 'q' -> p_q;
    if p_q is null or jsonb_typeof(qd) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'noquest'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if exists (select 1 from public.quest_log l where l.user_id = uid and l.q in (p_q, 'skip')) then return jsonb_build_object('ok', false, 'reason', 'done'); end if; -- 領過了，或已經主動跳過教學（永久結束）
    if qd ? 'pre' and not exists (select 1 from public.quest_log l where l.user_id = uid and l.q = qd ->> 'pre') then return jsonb_build_object('ok', false, 'reason', 'pre'); end if;
    -- 伺服器驗證的條件：run = 真的打過一場（場次紀錄只留幾天，所以每日遊玩摘要也算）；enh = 目前擁有強化過的裝備
    if qd ->> 'need' = 'run' and not exists (select 1 from public.runs r where r.user_id = uid and r.settled_at is not null
            and coalesce(r.play_s, floor(extract(epoch from r.settled_at - r.started_at))::integer) >= coalesce((qd ->> 'secs')::integer, 0))
        and not exists (select 1 from public.play_day pd where pd.user_id = uid and pd.runs > 0 and pd.play_s >= coalesce((qd ->> 'secs')::integer, 0)) then
        return jsonb_build_object('ok', false, 'reason', 'need');
    end if;
    if qd ->> 'need' = 'enh' and not exists (select 1 from public._inv_all(d) t(x) where jsonb_typeof(t.x -> 'e') = 'number' and (t.x ->> 'e')::numeric >= 1) then
        return jsonb_build_object('ok', false, 'reason', 'need');
    end if;
    -- 發放：全部放得進背包才發（不進暫存箱、不寄信、不折金幣）
    for it in select t.x from jsonb_array_elements(case when jsonb_typeof(qd -> 'give') = 'array' then qd -> 'give' else '[]'::jsonb end) with ordinality t(x, i) order by t.i loop
        k := it ->> 0; n := greatest(coalesce((it ->> 1)::integer, 1), 1);
        if k = '@weapon' then k := coalesce(qc -> 'wp' ->> coalesce(d ->> 'cls', 'knight'), qc -> 'wp' ->> 'knight'); end if;
        continue when k is null or not ((c -> 'items') ? k or (c -> 'stack') ? k);
        res := public._bag_add(d, k, n, c || '{"box":0}'::jsonb);
        if (res ->> 'left')::integer > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := res -> 'd';
        got := got || jsonb_build_array(jsonb_build_array(k, n));
        if (c -> 'items' -> k) ? 'sell' then alog := alog || jsonb_build_array(jsonb_build_object('k', k, 'ev', 'quest', 'u', d -> 'uid', 'ref', jsonb_build_object('q', p_q))); end if; -- 裝備一次發一件：識別碼就是剛配出來的 uid
        econ := econ || jsonb_build_object(case when k = 'stone' then 'stone_in|quest' else 'quest_out:' || k || '|' || p_q end, n);
    end loop;
    gold := greatest(coalesce((qd ->> 'gold')::numeric, 0), 0);
    if gold > 0 then
        d := d || jsonb_build_object('gold', (case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end) + gold);
        econ := econ || jsonb_build_object('gold_in:quest|' || p_q, gold);
    end if;
    if jsonb_array_length(got) > 0 then d := d || jsonb_build_object('bagNew', true); end if;
    insert into public.quest_log (user_id, q, env, got) values (uid, p_q, public._client() ->> 'ch', jsonb_build_object('gold', gold, 'items', got));
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, alog);
    perform public._econ(uid, econ || jsonb_build_object('quest|' || p_q, 1));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'gold', gold, 'got', got);
end $$;

-- 主動跳過新手教學：留下永久紀錄，之後不能再領任何新手任務獎勵（已經領到的留著）。不動存檔；可重複呼叫。
create or replace function public.quest_skip() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    qc  jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'quest'), '{}'::jsonb);
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._quest_on(p.role, qc) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    insert into public.quest_log (user_id, q, env) values (uid, 'skip', public._client() ->> 'ch') on conflict (user_id, q) do nothing;
    return jsonb_build_object('ok', true);
end $$;

revoke execute on function public._quest_on(text, jsonb), public.quest_claim(text, integer), public.quest_skip() from public, anon, authenticated;
grant execute on function public.quest_claim(text, integer), public.quest_skip() to authenticated;
commit;
