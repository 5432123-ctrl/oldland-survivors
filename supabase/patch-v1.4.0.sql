-- OLDLAND Survivors 資料庫更新 v1.4.0：回溯沙漏（全職業 JOB 重置）。在專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
-- 不會改動任何存檔、帳號或資產；只新增函式 _job_sum、_bag_cnt、_jobreset_put、jobreset_preview、use_jobreset，並讓 gm_assets 多回傳 resets（重置紀錄）。
-- 道具本身（jobreset 的品質與堆疊）在 game_config.loot：另外執行 supabase/loot.sql（掉落表仍是 v18，只多了這個道具的設定）。
-- 回退：執行 supabase/patch-v1.4.0-rollback.sql（刪掉新函式、gm_assets 換回舊版）。
begin;
-- ───────────────────────── 回溯沙漏：全職業 JOB 重置（v1.4.0） ─────────────────────────
-- 道具 jobreset（回溯沙漏）：把帳號裡「所有職業」的 JOB 養成重置回 Lv 1，累積的 JOB 經驗換成勇者手記（每本 = job.book 經驗，四捨五入一次）。
--   * 累積經驗 = 每個職業「升到目前等級用掉的經驗（照目前的升級曲線）＋目前這一級的經驗」，四個職業先加總，再 round(總和 ÷ book) 一次。
--   * 重置：每個職業的 lv 1、xp 0、技能樹 n 清空、攜帶 load 清空（用戶端 jobRec 會補回 Lv 1 的三招基礎技能）；洗點次數 rs 保留。
--     職業精通、二轉資格等「依 JOB 等級」的能力都由 lv 即時算出，所以跟著回到 Lv 1，不必另外處理。
--   * 其他資產（裝備、金幣、鑽石、藥水、強化石、背包／倉庫／暫存箱、既有的手記、信件、通關與首通紀錄、名稱、目前職業）一律不動。
--   * 存檔鎖住後在同一個交易裡完成：驗證 → 扣 1 個沙漏 → 放手記（背包放不下的進暫存箱；還放不下就整筆拒絕、不扣沙漏）→ 重置 JOB → rev + 1 → 稽核紀錄。
--     p_rev 必須是目前的存檔版本、p_books 必須和伺服器算出來的返還數量相同（確認視窗顯示的數字），否則不執行，回傳最新的預覽讓玩家重新確認。
--     重送同一個請求、兩個視窗同時按、舊分頁的存檔都會因為 rev 不符而被擋下；舊版用戶端在全服重啟後一律被 _rs_stale 擋下。
--   * 只在城鎮使用：用戶端只在城鎮開放；伺服器另外拒絕「20 分鐘內開始、還沒結算」的副本場次（戰鬥中或結算中）。

-- 內部：帳號裡每個職業的 JOB 等級與累積經驗。回傳 { cls: { 職業: { lv, xp, cum } }, total, books, book }
create or replace function public._job_sum(p_d jsonb, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    j    jsonb := p_cfg -> 'job';
    bk   integer := greatest(coalesce((p_cfg -> 'job' ->> 'book')::integer, 300), 1);
    cls  text;
    s    jsonb;
    lv   integer;
    cum  bigint;
    l    integer;
    tot  bigint := 0;
    o    jsonb := '{}'::jsonb;
begin
    if j is null then return jsonb_build_object('cls', o, 'total', 0, 'books', 0, 'book', bk); end if;
    for cls in select t.k from jsonb_object_keys(coalesce(j -> 'nodes', '{}'::jsonb)) t(k) order by array_position(array['knight', 'mage', 'archer', 'swordsman'], t.k), t.k loop
        s := public._job_lvxp(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' -> cls end, j);
        lv := (s ->> 'lv')::integer; cum := (s ->> 'xp')::bigint;
        for l in 1 .. lv - 1 loop cum := cum + public._job_need(j -> 'curve', l); end loop;
        tot := tot + cum;
        o := o || jsonb_build_object(cls, jsonb_build_object('lv', lv, 'xp', (s ->> 'xp')::bigint, 'cum', cum));
    end loop;
    return jsonb_build_object('cls', o, 'total', tot, 'books', round(tot::numeric / bk)::bigint, 'book', bk);
end $$;

-- 內部：存檔的背包＋暫存箱裡有幾個 p_k
create or replace function public._bag_cnt(p_d jsonb, p_k text) returns bigint
language sql immutable set search_path = '' as $$
    select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0)::bigint from (
        select a.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end) a(x)
        union all
        select b.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'box') = 'array' then p_d -> 'box' else '[]'::jsonb end) b(x)
    ) t(x) where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = p_k
$$;

-- 內部：試算「拿掉 1 個沙漏、放進 n 本手記」：回傳 { d, ok, boxed }（ok = 全部放得下）
create or replace function public._jobreset_put(p_d jsonb, p_n bigint, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    d   jsonb := public._bag_take(p_d, 'jobreset', 1) -> 'd';
    b0  bigint;
    box integer := case when jsonb_typeof(p_d -> 'box') = 'array' then jsonb_array_length(p_d -> 'box') else 0 end;
    res jsonb;
begin
    if p_n <= 0 then return jsonb_build_object('d', d, 'ok', true, 'boxed', 0); end if;
    if p_n > 100000 then return jsonb_build_object('d', p_d, 'ok', false, 'boxed', 0); end if;
    b0 := public._bag_cnt(d, 'jobbook');
    res := public._bag_add(d, 'jobbook', p_n::integer, p_cfg);
    if public._bag_cnt(res -> 'd', 'jobbook') - b0 <> p_n then return jsonb_build_object('d', p_d, 'ok', false, 'boxed', 0); end if;
    return jsonb_build_object('d', (res -> 'd') || jsonb_build_object('bagNew', true), 'ok', true,
        'boxed', (case when jsonb_typeof(res -> 'd' -> 'box') = 'array' then jsonb_array_length(res -> 'd' -> 'box') else 0 end) - box);
end $$;

-- 確認視窗用的預覽（唯讀，伺服器資料）。回傳 { ok: true, rev, have, cls, total, books, book, room, busy } 或 { ok: false, reason }
--   have = 背包裡的沙漏數　room = 手記放得下（背包＋暫存箱）　busy = 有戰鬥進行中或結算中
create or replace function public.jobreset_preview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    c   jsonb := public._cfg();
    d   jsonb;
    rv  integer;
    sm  jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if c -> 'job' is null then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'nosave'); end if;
    sm := public._job_sum(d, c);
    return sm || jsonb_build_object('ok', true, 'rev', rv,
        'have', (select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0)
                 from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) t(x) where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = 'jobreset'),
        'room', (public._jobreset_put(d, (sm ->> 'books')::bigint, c) ->> 'ok')::boolean,
        'busy', exists (select 1 from public.runs r where r.user_id = uid and r.settled_at is null and r.started_at > now() - interval '20 minutes'));
end $$;

-- 使用回溯沙漏。p_rev = 用戶端目前的存檔版本，p_books = 確認視窗上顯示的返還數量。
-- 回傳 { ok: true, rev, data, tx, total, books, boxed, before } 或 { ok: false, reason, …最新預覽 }
--   reason：banned | restart | off | nosave | stale（版本不符）| noitem | nojob（沒有任何 JOB 經驗）| changed（返還數量變了）| room（放不下）| busy（戰鬥中／結算中）
create or replace function public.use_jobreset(p_rev integer, p_books bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    c    jsonb := public._cfg();
    j    jsonb := c -> 'job';
    d    jsonb;
    rv   integer;
    sm   jsonb;
    put  jsonb;
    nj   jsonb := '{}'::jsonb;
    oj   jsonb;
    cls  text;
    tx   uuid := gen_random_uuid();
    bks  bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端
    if j is null then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'nosave'); end if;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if exists (select 1 from public.runs r where r.user_id = uid and r.settled_at is null and r.started_at > now() - interval '20 minutes') then
        return jsonb_build_object('ok', false, 'reason', 'busy');
    end if;
    if not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) t(x)
                   where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = 'jobreset') then
        return jsonb_build_object('ok', false, 'reason', 'noitem');
    end if;
    sm := public._job_sum(d, c); bks := (sm ->> 'books')::bigint;
    if (sm ->> 'total')::bigint <= 0 then return jsonb_build_object('ok', false, 'reason', 'nojob'); end if;
    if p_books is distinct from bks then return sm || jsonb_build_object('ok', false, 'reason', 'changed', 'rev', rv); end if;
    put := public._jobreset_put(d, bks, c);
    if not (put ->> 'ok')::boolean then return sm || jsonb_build_object('ok', false, 'reason', 'room', 'rev', rv); end if;
    d := put -> 'd';
    oj := case when jsonb_typeof(d -> 'job') = 'object' then d -> 'job' else '{}'::jsonb end;
    for cls in select t.k from jsonb_object_keys(sm -> 'cls') t(k) loop
        nj := nj || jsonb_build_object(cls, (case when jsonb_typeof(oj -> cls) = 'object' then oj -> cls else '{}'::jsonb end)
            || jsonb_build_object('lv', 1, 'xp', 0, 'xv', coalesce((j ->> 'xv')::integer, 2), 'n', '{}'::jsonb, 'load', 'null'::jsonb));
    end loop;
    d := d || jsonb_build_object('job', oj || nj);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'job_reset', uid, jsonb_build_object(
        'tx', tx, 'rev', rv + 1, 'env', public._client() ->> 'ch', 'before', sm -> 'cls', 'total', sm -> 'total', 'books', bks, 'book', sm -> 'book',
        'boxed', put -> 'boxed', 'after', (select jsonb_object_agg(t.k, 1) from jsonb_object_keys(nj) t(k))));
    perform public._econ(uid, jsonb_build_object('job_reset', 1, 'jobbook_in:reset', bks));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'tx', tx, 'total', sm -> 'total', 'books', bks, 'boxed', put -> 'boxed', 'before', sm -> 'cls');
end $$;

revoke execute on function public._job_sum(jsonb, jsonb), public._bag_cnt(jsonb, text), public._jobreset_put(jsonb, bigint, jsonb),
    public.jobreset_preview(), public.use_jobreset(integer, bigint) from public, anon, authenticated;
grant execute on function public.jobreset_preview(), public.use_jobreset(integer, bigint) to authenticated;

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
            from public.recall_items i join public.recall_cases rc on rc.id = i.case_id where i.user_id = p_user), '[]'::jsonb),
        -- v1.4.0：回溯沙漏（全職業 JOB 重置）的紀錄
        'resets', coalesce((select jsonb_agg(jsonb_build_object('at', a.at, 'd', a.detail) order by a.id desc) from public.audit_log a where a.action = 'job_reset' and a.target = p_user), '[]'::jsonb));
end $$;

commit;
