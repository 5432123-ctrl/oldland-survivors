-- 二轉（進階職業）資料庫更新檔：聖騎士／闇騎士。只對測試玩家生效（job.adv 只在 loot_beta）；正式設定只多 job.base。
-- 由 tools/gen-patch-adv.mjs 產生（基準：5a82771），不要手改。可重複執行。
-- 改寫 9 個函式、新增 3 個：_cls_base、_wear_ok、run_start、_job_need、_job_j、_job_can、_job_add、_job_guard、use_jobbook、_job_sum、gm_assets、gm_legend_list
begin;

create or replace function public._cls_base(p_cls text, p_cfg jsonb) returns text
language sql immutable set search_path = '' as $$
    select coalesce(p_cfg -> 'job' -> 'adv' -> p_cls ->> 'base', p_cfg -> 'job' -> 'base' ->> p_cls, p_cls)
$$;

create or replace function public._wear_ok(p_k text, p_cls text, p_cfg jsonb) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(p_cls, '') = '' or (p_cfg -> 'items' -> p_k ->> 'c') is null
        or (p_cfg -> 'items' -> p_k ->> 'c') in (p_cls, public._cls_base(p_cls, p_cfg)) -- 進階職業（二轉）沿用一轉職業的裝備與武器
        or ((p_cfg -> 'items' -> p_k ->> 'c') = (p_cfg -> 'wear' ->> public._cls_base(p_cls, p_cfg)) and coalesce((p_cfg -> 'items' -> p_k ->> 'w')::integer, 0) <> 1)
$$;

create or replace function public.run_start(p_dungeon text, p_diff integer, p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    dg  jsonb;
    rid uuid;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('dungeon', p_dungeon) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    -- 重啟前的最後一段時間（game_config 'restart' 的 lock 秒，預設 720 = 一場正常討伐）不再開新副本
    if public._rs_lock() is not null then return jsonb_build_object('ok', false, 'reason', 'rslock', 'at', public._rs_lock()); end if;
    dg := c -> 'dg' -> p_dungeon;
    if dg is null or p_diff is null or p_diff < 0 or p_diff >= coalesce((dg ->> 'nd')::integer, 1) then return jsonb_build_object('ok', false, 'reason', 'dungeon'); end if;
    -- 解鎖檢查（設定 lock = true 時；GM 不受限）：困難以上要有前一個難度的通關紀錄，有 need 的副本要先通關那個副本的普通難度
    if coalesce((c ->> 'lock')::boolean, false) and p.role <> 'gm' then
        if (p_diff > 0 and not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = p_dungeon and f.diff = p_diff - 1))
           or (dg ? 'need' and not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = dg ->> 'need' and f.diff = 0)) then
            return jsonb_build_object('ok', false, 'reason', 'locked');
        end if;
    end if;
    -- 進階職業（二轉）：這份設定要有開放，而且雲端存檔的一轉職業已達等級上限
    if (c -> 'job' -> 'adv' -> p_cls is not null or c -> 'job' -> 'base' -> p_cls is not null)
       and not public._job_can((select s.data from public.saves s where s.user_id = uid), p_cls, c) then
        return jsonb_build_object('ok', false, 'reason', 'cls');
    end if;
    delete from public.runs where user_id = uid and started_at < now() - interval '3 days';
    insert into public.runs (user_id, dungeon, diff, cls, env, cv, pv) values (uid, p_dungeon, p_diff, left(coalesce(p_cls, ''), 12), coalesce(public._client() ->> 'ch', 'prod'), coalesce((public._client() ->> 'v')::integer, 0), public._pace_pv(dg)) returning id into rid; -- pv（v1.12.0）：這一場的時間軸規則，開場時決定、之後不變 -- env：這一場從哪一站開始（GM 傳奇事件只列出自己這一站的場次）
    return jsonb_build_object('ok', true, 'run', rid, 'sk', public._spec_rs(rid)); -- sk：這一場的觀戰密鑰（v1.4.1，見「觀戰金鑰」）
end $$;

create or replace function public._job_need(p_curve jsonb, p_lv integer) returns integer
language sql immutable set search_path = '' as $$
    select ((round(((p_curve ->> 0)::numeric + (p_curve ->> 1)::numeric * (p_lv - 1) + (p_curve ->> 2)::numeric * (p_lv - 1)::numeric ^ 2) / 10) * 10)
        * coalesce((p_curve ->> 3)::numeric, 1))::integer -- 第 4 個數字（沒有 = 1）：整條曲線的倍率（二轉職業，見 _job_j）
$$;

create or replace function public._job_j(p_j jsonb, p_cls text) returns jsonb
language sql immutable set search_path = '' as $$
    select case when p_j -> 'adv' -> p_cls is null then p_j else p_j || jsonb_build_object(
        'max', coalesce((p_j -> 'adv' -> p_cls ->> 'max')::integer, (p_j ->> 'max')::integer, 50),
        'curve', jsonb_build_array(p_j -> 'curve' -> 0, p_j -> 'curve' -> 1, p_j -> 'curve' -> 2, coalesce((p_j -> 'adv' -> p_cls ->> 'mul')::numeric, 1))) end
$$;

create or replace function public._job_can(p_d jsonb, p_cls text, p_cfg jsonb) returns boolean
language sql immutable set search_path = '' as $$
    select case
        when p_cfg -> 'job' -> 'adv' -> p_cls is not null then
            (public._job_lvxp(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' -> (p_cfg -> 'job' -> 'adv' -> p_cls ->> 'base') end, p_cfg -> 'job') ->> 'lv')::integer
                >= coalesce((p_cfg -> 'job' ->> 'max')::integer, 50)
        when p_cfg -> 'job' -> 'base' -> p_cls is not null then false
        else true end
$$;

create or replace function public._job_add(p_d jsonb, p_cls text, p_xp integer, p_cfg jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    j   jsonb := public._job_j(p_cfg -> 'job', p_cls);
    mx  integer := coalesce((j ->> 'max')::integer, 50);
    r   jsonb;
    s   jsonb;
    lv  integer;
    lv0 integer;
    xp  numeric;
    jb  jsonb;
begin
    if j is null or p_cls is null or not coalesce(j -> 'nodes' ? p_cls, false) or coalesce(p_xp, 0) <= 0 or not public._job_can(p_d, p_cls, p_cfg) then
        return jsonb_build_object('d', p_d, 'lv0', null, 'lv1', null, 'xp', 0); -- 進階職業沒有資格（或這份設定沒開放）：不給經驗
    end if;
    jb := case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' else '{}'::jsonb end;
    r := case when jsonb_typeof(jb -> p_cls) = 'object' then jb -> p_cls else '{}'::jsonb end;
    s := public._job_lvxp(r, j);
    lv := (s ->> 'lv')::integer; lv0 := lv; xp := (s ->> 'xp')::numeric;
    if lv < mx then
        xp := xp + p_xp;
        while lv < mx and xp >= public._job_need(j -> 'curve', lv) loop xp := xp - public._job_need(j -> 'curve', lv); lv := lv + 1; end loop;
        if lv >= mx then xp := 0; end if;
        r := r || jsonb_build_object('at', floor(extract(epoch from now()) * 1000)::bigint);
    end if;
    r := r || jsonb_build_object('lv', lv, 'xp', xp, 'xv', s -> 'xv');
    return jsonb_build_object('d', p_d || jsonb_build_object('job', jb || jsonb_build_object(p_cls, r)), 'lv0', lv0, 'lv1', lv, 'xp', case when lv0 < mx then p_xp else 0 end);
end $$;

create or replace function public._job_guard(p_new jsonb, p_old jsonb, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    j     jsonb := p_cfg -> 'job';
    nj    jsonb;
    oj    jsonb;
    cls   text;
    r     jsonb;
    o     jsonb;
    s     jsonb;
    nd    jsonb;
    id    text;
    v     jsonb;
    spent numeric;
    fixed boolean := false;
begin
    if j is null or jsonb_typeof(p_new) <> 'object' then return jsonb_build_object('d', p_new, 'fixed', false); end if;
    oj := case when jsonb_typeof(p_old -> 'job') = 'object' then p_old -> 'job' else '{}'::jsonb end;
    if jsonb_typeof(p_new -> 'job') is distinct from 'object' then
        return jsonb_build_object('d', p_new || jsonb_build_object('job', oj), 'fixed', oj <> '{}'::jsonb);
    end if;
    nj := p_new -> 'job';
    for cls, r in select t.k, t.x from jsonb_each(p_new -> 'job') t(k, x) loop
        if jsonb_typeof(r) <> 'object' then nj := nj - cls; fixed := true; continue; end if;
        o := oj -> cls;
        s := public._job_lvxp(o, public._job_j(j, cls)); -- 雲端的等級與經驗（沒有紀錄 = Lv 1、0 經驗）；進階職業用自己的上限與曲線
        if (r -> 'lv') is distinct from (s -> 'lv') or (r -> 'xp') is distinct from (s -> 'xp') or (r -> 'xv') is distinct from (s -> 'xv') then
            -- 數字寫法不同（1 和 1.0）不算改動
            if not (jsonb_typeof(r -> 'lv') = 'number' and jsonb_typeof(r -> 'xp') = 'number' and jsonb_typeof(r -> 'xv') = 'number'
                    and (r ->> 'lv')::numeric = (s ->> 'lv')::numeric and (r ->> 'xp')::numeric = (s ->> 'xp')::numeric and (r ->> 'xv')::numeric = (s ->> 'xv')::numeric) then
                fixed := true;
            end if;
            r := r || s;
        end if;
        -- v1.13.1：達到目前等級與經驗的時間（at，勇者榜同分排序用）只由伺服器寫入
        if (r -> 'at') is distinct from (o -> 'at') then
            r := case when o -> 'at' is not null then r || jsonb_build_object('at', o -> 'at') else r - 'at' end; fixed := true;
        end if;
        -- 洗點次數只能增加（洗點的收費看次數）
        if jsonb_typeof(o -> 'rs') = 'number' and coalesce(case when jsonb_typeof(r -> 'rs') = 'number' then (r ->> 'rs')::numeric end, -1) < (o ->> 'rs')::numeric then
            r := r || jsonb_build_object('rs', o -> 'rs'); fixed := true;
        end if;
        -- 技能點：花掉的點數（節點等級 × 每級點數，超過最高等級的部分照最高等級算）不能超過等級可得的點數
        nd := j -> 'nodes' -> cls; spent := 0;
        if nd is not null and jsonb_typeof(r -> 'n') = 'object' then
            for id, v in select t.k, t.x from jsonb_each(r -> 'n') t(k, x) loop
                continue when not (nd ? id) or jsonb_typeof(v) <> 'number';
                spent := spent + least(greatest(floor((v #>> '{}')::numeric), 0), (nd -> id ->> 0)::numeric) * (nd -> id ->> 1)::numeric;
            end loop;
            if spent > public._job_sp((s ->> 'lv')::integer) then
                r := r || jsonb_build_object('n', '{}'::jsonb, 'load', 'null'::jsonb); fixed := true;
            end if;
        end if;
        -- 進階職業：沒有資格（一轉未滿級，或這份設定沒開放）時不能配點（資格看雲端的一轉等級，用戶端改不了）
        if spent > 0 and (j -> 'adv' -> cls is not null or j -> 'base' -> cls is not null) and not public._job_can(p_old, cls, p_cfg) then
            r := r || jsonb_build_object('n', '{}'::jsonb, 'load', 'null'::jsonb); fixed := true;
        end if;
        nj := nj || jsonb_build_object(cls, r);
    end loop;
    -- 雲端有、這次沒送來的職業紀錄：保留雲端的
    for cls, o in select t.k, t.x from jsonb_each(oj) t(k, x) loop
        if not (nj ? cls) then nj := nj || jsonb_build_object(cls, o); fixed := true; end if;
    end loop;
    -- 舊的「王國強化」（meta，已停止販售、只會退費歸零）：等級不能比雲端高（改存檔加能力）
    if exists (select 1 from jsonb_each(case when jsonb_typeof(p_new -> 'meta') = 'object' then p_new -> 'meta' else '{}'::jsonb end) m(k, v)
               where jsonb_typeof(m.v) <> 'number' or (m.v #>> '{}')::numeric > coalesce(case when jsonb_typeof(p_old -> 'meta' -> m.k) = 'number' then (p_old -> 'meta' ->> m.k)::numeric end, 0)) then
        return jsonb_build_object('d', p_new || jsonb_build_object('job', nj, 'meta', case when jsonb_typeof(p_old -> 'meta') = 'object' then p_old -> 'meta' else '{}'::jsonb end), 'fixed', true);
    end if;
    return jsonb_build_object('d', p_new || jsonb_build_object('job', nj), 'fixed', fixed);
end $$;

create or replace function public.use_jobbook(p_cls text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    c   jsonb := public._cfg();
    j   jsonb := c -> 'job';
    d   jsonb;
    rv  integer;
    i   integer;
    v   jsonb;
    n   integer;
    slot integer := null;
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if j is null or p_cls is null or not coalesce(j -> 'nodes' ? p_cls, false) then return jsonb_build_object('ok', false, 'reason', 'cls'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if jsonb_typeof(d -> 'bag') = 'array' then
        for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
            v := d -> 'bag' -> i;
            if jsonb_typeof(v) = 'object' and v ->> 'k' = 'jobbook' then slot := i; exit; end if;
        end loop;
    end if;
    if slot is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if not public._job_can(d, p_cls, c) then return jsonb_build_object('ok', false, 'reason', 'cls'); end if; -- 進階職業：要有資格
    if (public._job_lvxp(d -> 'job' -> p_cls, public._job_j(j, p_cls)) ->> 'lv')::integer >= coalesce((public._job_j(j, p_cls) ->> 'max')::integer, 50) then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    n := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
    d := jsonb_set(d, array['bag', slot::text], case when n > 1 then v || jsonb_build_object('n', n - 1) else 'null'::jsonb end);
    res := public._job_add(d, p_cls, floor(coalesce((j ->> 'book')::numeric, 0) * coalesce((j ->> 'rate')::numeric, 1))::integer, c);
    d := res -> 'd';
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'xp', res -> 'xp', 'lv0', res -> 'lv0', 'lv1', res -> 'lv1');
end $$;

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
        s := public._job_lvxp(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' -> cls end, public._job_j(j, cls));
        lv := (s ->> 'lv')::integer; cum := (s ->> 'xp')::bigint;
        for l in 1 .. lv - 1 loop cum := cum + public._job_need(public._job_j(j, cls) -> 'curve', l); end loop; -- 進階職業照自己的曲線算（回溯沙漏返還的手記也照實際累積的經驗）
        tot := tot + cum;
        o := o || jsonb_build_object(cls, jsonb_build_object('lv', lv, 'xp', (s ->> 'xp')::bigint, 'cum', cum));
    end loop;
    return jsonb_build_object('cls', o, 'total', tot, 'books', round(tot::numeric / bk)::bigint, 'book', bk);
end $$;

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
        'job', (select jsonb_object_agg(jb.k, public._job_lvxp(jb.v, public._job_j(c -> 'job', jb.k))) from jsonb_each(case when jsonb_typeof(sv.data -> 'job') = 'object' then sv.data -> 'job' else '{}'::jsonb end) jb(k, v)),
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

create or replace function public.gm_legend_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    ch  text := coalesce(public._client() ->> 'ch', 'prod');
    c   jsonb := public._cfg();
    mv  integer := coalesce((public._aw_cfg() ->> 'gm_v')::integer, 0);
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('on', public._lg_on(), 'env', ch,
        'runs', coalesce((select jsonb_agg(jsonb_build_object('run', x.id, 'uid', x.user_id, 'name', coalesce(x.name, '（未命名）'), 'role', x.role, 'cls', x.cls,
                'jl', coalesce((public._job_lvxp(case when jsonb_typeof(x.data -> 'job') = 'object' then x.data -> 'job' -> x.cls end, public._job_j(c -> 'job', x.cls)) ->> 'lv')::integer, 1),
                'dg', x.dungeon, 'df', x.diff, 's', floor(extract(epoch from now() - x.started_at))::integer, 'ev', x.ev, 'old', coalesce(x.cv, 0) < mv) order by x.started_at desc)
            from (select distinct on (r.user_id) r.id, r.user_id, r.cls, r.dungeon, r.diff, r.started_at, r.settled_at, r.is_test, r.cv, p.name, p.role, s.data,
                         (select e.status || ':' || e.mode from public.legend_events e where e.run = r.id and e.status <> 'cancelled') as ev
                  from public.runs r join public.profiles p on p.id = r.user_id left join public.saves s on s.user_id = r.user_id
                  where r.env = ch and r.started_at > now() - interval '40 minutes' and not p.banned
                  order by r.user_id, r.started_at desc) x
            where x.settled_at is null and not x.is_test), '[]'::jsonb),
        'events', coalesce((select jsonb_agg(jsonb_build_object('id', y.id, 'run', y.run, 'name', coalesce(y.name, '（未命名）'), 'by', coalesce(y.byname, 'GM'), 'mode', y.mode, 'secs', y.secs, 'bc', y.bc,
                'st', y.st, 'at', y.created_at, 'fired', y.fired_at, 'dg', y.dungeon, 'df', y.diff, 't', y.t, 'form', y.form) order by y.id desc)
            from (select e.*, p.name, a.name as byname, case when e.status = 'pending' and r.settled_at is not null then 'expired' when e.status = 'pending' and r.id is null then 'expired' else e.status end as st
                  from public.legend_events e left join public.profiles p on p.id = e.user_id left join public.profiles a on a.id = e.actor left join public.runs r on r.id = e.run
                  where e.env = ch order by e.id desc limit 30) y), '[]'::jsonb));
end $$;

revoke execute on function public._cls_base(text, jsonb), public._job_j(jsonb, text), public._job_can(jsonb, text, jsonb) from public, anon, authenticated;

update public.game_config set v = jsonb_set(v, '{job,base}', '{"paladin":"knight","darkknight":"knight"}'::jsonb, true), updated_at = now() where k = 'loot';
update public.game_config set v = jsonb_set(v, '{job,nodes,paladin}', '{"hsword":[1,0],"hsword_m":[5,1],"hsword_a":[3,1],"hsword_b":[3,1],"hsword_x":[1,3],"aegis":[1,1],"aegis_m":[5,1],"aegis_a":[3,1],"aegis_b":[3,1],"aegis_x":[1,3],"sanct":[1,1],"sanct_m":[5,1],"sanct_a":[3,1],"sanct_b":[3,1],"sanct_x":[1,3],"lance":[1,1],"lance_m":[5,1],"lance_a":[3,1],"lance_b":[3,1],"lance_x":[1,3],"pp_vit":[5,1],"pp_faith":[5,1],"pp_ward":[3,1],"pp_zeal":[3,1],"pp_guardian":[1,3],"pp_avenger":[1,3],"pp_oath":[10,1]}'::jsonb, true), updated_at = now() where k = 'loot_beta';
update public.game_config set v = jsonb_set(v, '{job,nodes,darkknight}', '{"rend":[1,0],"rend_m":[5,1],"rend_a":[3,1],"rend_b":[3,1],"rend_x":[1,3],"grasp":[1,1],"grasp_m":[5,1],"grasp_a":[3,1],"grasp_b":[3,1],"grasp_x":[1,3],"reap":[1,1],"reap_m":[5,1],"reap_a":[3,1],"reap_b":[3,1],"reap_x":[1,3],"doom":[1,1],"doom_m":[5,1],"doom_a":[3,1],"doom_b":[3,1],"doom_x":[1,3],"dp_blood":[5,1],"dp_rage":[5,1],"dp_thirst":[3,1],"dp_cruel":[3,1],"dp_berserk":[1,3],"dp_undead":[1,3],"dp_abyss":[10,1]}'::jsonb, true), updated_at = now() where k = 'loot_beta';
update public.game_config set v = jsonb_set(v, '{job,adv}', '{"paladin":{"base":"knight","max":70,"mul":5},"darkknight":{"base":"knight","max":70,"mul":5}}'::jsonb, true), updated_at = now() where k = 'loot_beta';
update public.game_config set v = jsonb_set(v, '{job,base}', '{"paladin":"knight","darkknight":"knight"}'::jsonb, true), updated_at = now() where k = 'loot_beta';

commit;
