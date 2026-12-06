-- OLDLAND Survivors 資料庫更新 v1.1.1。由 tools/gen-patch-111.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何既有存檔、帳號、資產或設定：
--   職業／穿戴：武器不再借用其他職業（弓手不能拿法杖、劍士不能拿劍）；存檔時不合法的穿戴移回背包／倉庫（數量不變）。
--   堆疊：倉庫／背包「整理」合併可堆疊物品（總數不變，超過上限另起一格）。
--   BUG 回報：新增 bug_reports／bug_shots 兩張表與玩家／GM 函式（只有本人與 GM 看得到）。
--   變更／新增的函式：save_put、_wear_ok、_keep_new、_eq_fix、_stack_tidy、wh_move、bug_submit、bug_mine、bug_unseen、bug_shot、gm_bug_list、gm_bug_set
begin;

create table if not exists public.bug_reports (
    id         bigint generated always as identity primary key,
    user_id    uuid not null references auth.users (id) on delete cascade,
    name       text,                        -- 回報當下的角色名稱
    title      text not null,
    body       text not null,
    info       jsonb not null default '{}'::jsonb,
    shots      integer not null default 0,
    state      text not null default 'open' check (state in ('open', 'ack', 'fixed', 'dup', 'invalid')),
    reply      text,
    replied_at timestamptz,
    seen       boolean not null default true, -- 玩家看過最新的回覆了沒
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create index if not exists bug_reports_user on public.bug_reports (user_id, created_at desc);
create index if not exists bug_reports_state on public.bug_reports (state, created_at desc);
create table if not exists public.bug_shots (
    report_id  bigint not null references public.bug_reports (id) on delete cascade,
    idx        smallint not null,
    mime       text not null,
    data       text not null,               -- base64
    bytes      integer not null,
    primary key (report_id, idx)
);
alter table public.bug_reports enable row level security;
alter table public.bug_shots enable row level security;
revoke all on public.bug_reports, public.bug_shots from anon, authenticated;


create or replace function public.save_put(p_data jsonb, p_rev integer, p_force boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    s   public.saves;
    d   jsonb;
    g   jsonb;
    is_strict boolean;
    force  boolean := coalesce(p_force, false);
    diafix boolean := false;
    ep     integer;
    jg     jsonb;
    ef     jsonb;
    eqfix  boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'banned', true); end if;
    -- 資料世代（見檔案後段「資料重置」）：存檔上的 ep 不是目前的世代 = 重置前的舊存檔（舊分頁、舊版用戶端、本機快取、訪客存檔），一律拒收。
    -- _epoch(true) 會鎖住世代設定那一列，和重置互斥：重置進行中送來的存檔會等重置完成，再用新的世代判斷。
    ep := public._epoch(true);
    if p_data is null or jsonb_typeof(p_data) <> 'object' or coalesce(case when jsonb_typeof(p_data -> 'ep') = 'number' then (p_data ->> 'ep')::integer end, 1) <> ep then
        return jsonb_build_object('ok', false, 'epoch', true, 'ep', ep);
    end if;
    -- 嚴格模式（見「副本掉落・討伐獎勵・結算」）：裝備、強化石、金幣不能由用戶端憑空增加
    is_strict := coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false);
    if p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception 'bad save' using errcode = '22023'; end if;
    if octet_length(p_data::text) > 131072 then raise exception 'save too large' using errcode = '22023'; end if;
    if jsonb_typeof(p_data -> 'gold') is distinct from 'number' or (p_data ->> 'gold')::numeric < 0 or (p_data ->> 'gold')::numeric > 1e12 then
        raise exception 'bad save' using errcode = '22023';
    end if;
    d := (p_data - 'tester' - 'role' - 'migrated') || jsonb_build_object('ep', ep);   -- 權限只看 profiles.role
    if p.name is not null then d := jsonb_set(d, '{name}', to_jsonb(p.name)); end if; -- 名稱只能透過 claim_name 改

    select * into s from public.saves where user_id = uid for update;
    if not found then
        if is_strict then -- 嚴格模式：第一份存檔一律是新角色（訪客存檔、改過的本機存檔都不能帶進帳號）
            d := public._fresh_save(d);
            insert into public.saves (user_id, data, rev) values (uid, d, 1);
            return jsonb_build_object('ok', true, 'rev', 1, 'fresh', true, 'data', d);
        end if;
        insert into public.saves (user_id, data, rev) values (uid, public._enh_clamp(d - 'dia' - 'wh', '{}'::jsonb), 1); -- 鑽石只能由伺服器發放；倉庫只能由 wh_move 存取
        return jsonb_build_object('ok', true, 'rev', 1);
    end if;
    if force and is_strict then force := false; end if; -- 嚴格模式不能「用這台裝置的進度覆蓋雲端」（會略過檢查）；照一般存檔處理（版本不符就回傳雲端的進度）
    if s.rev <> p_rev and not force then
        return jsonb_build_object('ok', false, 'conflict', true, 'rev', s.rev, 'data', s.data);
    end if;
    d := public._enh_clamp(d, s.data); -- 強化等級只能由 enhance_item 提高
    -- 倉庫（v1.0.3）只能由 wh_move 存取：存檔上的倉庫一律以雲端為準（不分嚴格模式，覆蓋雲端時也一樣），用戶端送來的內容不採用
    d := case when s.data ? 'wh' then jsonb_set(d, '{wh}', s.data -> 'wh') else d - 'wh' end;
    -- 鑽石只能由伺服器發放（郵件附件）：存檔上的鑽石不能比雲端多（不分嚴格模式，覆蓋雲端時也一樣）
    if coalesce(case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric end, -1) not between 0 and
       coalesce(case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric end, 0) then
        diafix := (d ? 'dia') or (s.data ? 'dia');
        d := case when s.data ? 'dia' then jsonb_set(d, '{dia}', s.data -> 'dia') else d - 'dia' end;
    end if;
    -- v1.1.1：身上不能留著目前職業穿不上的裝備（舊版用戶端轉職時背包滿了會留在身上）。只搬到背包／暫存箱（道具總數不變），回傳修正後的存檔讓用戶端同步
    d := public._keep_new(d, s.data);
    ef := public._eq_fix(d, public._cfg());
    if (ef ->> 'n')::integer > 0 then d := ef -> 'd'; eqfix := true; end if;
    if is_strict and not force then
        g := public._save_guard(d, s.data);
        jg := public._job_guard(g -> 'd', s.data, public._cfg()); -- JOB 等級／經驗以雲端為準
        if (g ->> 'fixed')::boolean or (jg ->> 'fixed')::boolean or diafix then
            d := case when coalesce((g ->> 'reset')::boolean, false) then g -> 'd' else jg -> 'd' end;
            insert into public.audit_log (actor, action, target, detail) values (uid, 'save_fix', uid, jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false)));
            -- 資產監控（v1.0.5）：存檔被伺服器修正記一筆異常；金幣／裝備的變動記進彙總與履歷
            perform public._flag(uid, 'save_fix', case when coalesce((g ->> 'reset')::boolean, false) then 3 else 2 end, public._today(), jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false), 'dia', diafix));
            perform public._save_track(uid, s.data, d);
            update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
            return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d);
        end if;
    end if;
    if force then
        update public.profiles set force_used = true where id = uid;
        perform public._backup_save(uid, 'overwrite');
    elsif not exists (select 1 from public.save_backups where user_id = uid and created_at > now() - interval '20 hours') then
        perform public._backup_save(uid, 'daily');
    end if;
    perform public._save_track(uid, s.data, d); -- 資產監控（v1.0.5）：只有金幣或道具欄有變動時才會寫入
    update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
    if diafix or eqfix then return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d); end if;
    return jsonb_build_object('ok', true, 'rev', s.rev + 1);
end $$;

create or replace function public._wear_ok(p_k text, p_cls text, p_cfg jsonb) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(p_cls, '') = '' or (p_cfg -> 'items' -> p_k ->> 'c') is null
        or (p_cfg -> 'items' -> p_k ->> 'c') = p_cls
        or ((p_cfg -> 'items' -> p_k ->> 'c') = (p_cfg -> 'wear' ->> p_cls) and coalesce((p_cfg -> 'items' -> p_k ->> 'w')::integer, 0) <> 1)
$$;

create or replace function public._keep_new(p_d jsonb, p_old jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    d    jsonb := p_d;
    pub  jsonb := (select g.v -> 'items' from public.game_config g where g.k = 'loot');
    cur  jsonb := public._cfg() -> 'items';
    have jsonb;
    v    jsonb;
    i    integer;
begin
    if pub is null or cur is null or jsonb_typeof(d) <> 'object' then return d; end if;
    select coalesce(jsonb_agg(t.x -> 'u'), '[]'::jsonb) into have from public._inv(d) t(x);
    for v in select t.x from public._inv(p_old) t(x) where cur ? (t.x ->> 'k') and not pub ? (t.x ->> 'k') loop
        continue when have @> jsonb_build_array(v -> 'u');
        if jsonb_array_length(case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end) < coalesce((public._cfg() ->> 'box')::integer, 60) then
            d := jsonb_set(d, '{box}', case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end || jsonb_build_array(v));
        else
            select min(t.i - 1)::integer into i from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
            continue when i is null;
            d := jsonb_set(d, array['bag', i::text], v);
        end if;
    end loop;
    return d;
end $$;

create or replace function public._eq_fix(p_d jsonb, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    d     jsonb := p_d;
    cls   text := coalesce(nullif(p_d ->> 'cls', ''), 'knight');
    bag   jsonb;
    box   jsonb;
    bag_n integer := coalesce((p_cfg ->> 'bag')::integer, 48);
    box_n integer := coalesce((p_cfg ->> 'box')::integer, 60);
    key   text;
    v     jsonb;
    i     integer;
    n     integer := 0;
begin
    if p_cfg is null or jsonb_typeof(d) <> 'object' or jsonb_typeof(d -> 'eq') <> 'object' then return jsonb_build_object('d', d, 'n', 0); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    box := case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end;
    for key, v in select t.kk, t.x from jsonb_each(d -> 'eq') t(kk, x) order by t.kk loop
        continue when jsonb_typeof(v) <> 'object' or public._wear_ok(v ->> 'k', cls, p_cfg);
        while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
        select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
        if i is not null then bag := jsonb_set(bag, array[i::text], v);
        elsif jsonb_array_length(box) < box_n then box := box || jsonb_build_array(v);
        else continue; end if;
        d := jsonb_set(d, array['eq', key], 'null'::jsonb); n := n + 1;
    end loop;
    if n > 0 then d := d || jsonb_build_object('bag', bag, 'box', box); end if;
    return jsonb_build_object('d', d, 'n', n);
end $$;

create or replace function public._stack_tidy(p_list jsonb, p_cfg jsonb, p_uid integer) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    out   jsonb := '[]'::jsonb;
    r     record;
    st    integer;
    n     integer;
    a     integer;
    j     integer;
    uid   integer := coalesce(p_uid, 0);
begin
    select coalesce(jsonb_agg(t.x order by t.x ->> 'k', (t.x ->> 'u')::numeric), '[]'::jsonb) into out
        from jsonb_array_elements(p_list) t(x)
        where jsonb_typeof(t.x) = 'object' and t.x ? 'k' and (p_cfg -> 'stack' ->> (t.x ->> 'k')) is null;
    for r in select t.x ->> 'k' as k,
                    sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1))::integer as tot,
                    array_agg((t.x ->> 'u')::numeric order by (t.x ->> 'u')::numeric) as us,
                    (array_agg(t.x order by (t.x ->> 'u')::numeric))[1] as first
             from jsonb_array_elements(p_list) t(x)
             where jsonb_typeof(t.x) = 'object' and t.x ? 'k' and (p_cfg -> 'stack' ->> (t.x ->> 'k')) is not null
             group by t.x ->> 'k' order by t.x ->> 'k' loop
        st := greatest((p_cfg -> 'stack' ->> r.k)::integer, 1); n := r.tot; j := 1;
        while n > 0 loop
            a := least(n, st); n := n - a;
            -- 原本每格都不超過上限時，拆出來的格數不會比原本多，沿用原本的編號；超過上限的舊資料才需要新編號
            if j > coalesce(array_length(r.us, 1), 0) then uid := uid + 1; end if;
            out := out || jsonb_build_array(r.first || jsonb_build_object('u', case when j <= coalesce(array_length(r.us, 1), 0) then r.us[j] else uid end, 'n', a));
            j := j + 1;
        end loop;
    end loop;
    return jsonb_build_object('l', out, 'uid', uid);
end $$;

create or replace function public.wh_move(p_dir text, p_uids integer[], p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    p     public.profiles;
    d     jsonb;
    rv    integer;
    cap   integer := coalesce((c ->> 'wh')::integer, 96);
    bag_n integer := coalesce((c ->> 'bag')::integer, 48);
    bag   jsonb;
    wh    jsonb;
    u     integer;
    v     jsonb;
    w     jsonb;
    k     text;
    stack integer;
    n     integer;
    n0    integer;
    have  integer;
    a     integer;
    i     integer;
    idx   integer;
    moved integer := 0;
    is_full boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_dir is null or p_dir not in ('in', 'out', 'tidy') or (p_dir <> 'tidy' and coalesce(array_length(p_uids, 1), 0) not between 1 and 200) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if p_dir = 'tidy' then
        w := public._stack_tidy(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]'::jsonb end, c,
            case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end);
        d := d || jsonb_build_object('wh', w -> 'l', 'uid', w -> 'uid');
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        return jsonb_build_object('ok', true, 'moved', 0, 'full', false, 'rev', rv + 1, 'data', d);
    end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb) into wh
        from jsonb_array_elements(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]'::jsonb end) with ordinality t(x, i)
        where jsonb_typeof(t.x) = 'object' and t.x ? 'k';
    foreach u in array p_uids loop
        continue when u is null;
        if p_dir = 'in' then
            select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
                where jsonb_typeof(t.x) = 'object' and t.x ? 'k' and t.x ->> 'u' = u::text order by t.i limit 1;
            continue when idx is null;
            k := v ->> 'k'; stack := (c -> 'stack' ->> k)::integer;
            n := case when stack is null then 1 else greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1) end;
            n0 := n;
            if stack is not null then -- 先補滿倉庫裡現有的堆疊
                for i in 0 .. jsonb_array_length(wh) - 1 loop
                    exit when n <= 0;
                    w := wh -> i;
                    continue when w ->> 'k' <> k;
                    have := greatest(case when jsonb_typeof(w -> 'n') = 'number' then floor((w ->> 'n')::numeric)::integer else 1 end, 1);
                    continue when have >= stack;
                    a := least(n, stack - have); n := n - a;
                    wh := jsonb_set(wh, array[i::text], w || jsonb_build_object('n', have + a));
                end loop;
            end if;
            if n > 0 and jsonb_array_length(wh) < cap then
                wh := wh || jsonb_build_array(case when stack is null then v else v || jsonb_build_object('n', n) end); n := 0;
            end if;
            if n > 0 then is_full := true; end if;
            continue when n = n0;
            bag := jsonb_set(bag, array[idx::text], case when n > 0 then v || jsonb_build_object('n', n) else 'null'::jsonb end);
            moved := moved + 1;
        else
            select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(wh) with ordinality t(x, i)
                where t.x ->> 'u' = u::text order by t.i limit 1;
            continue when idx is null;
            k := v ->> 'k'; stack := (c -> 'stack' ->> k)::integer;
            n := case when stack is null then 1 else greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1) end;
            n0 := n;
            if stack is not null then -- 先補滿背包裡現有的堆疊
                for i in 0 .. jsonb_array_length(bag) - 1 loop
                    exit when n <= 0;
                    w := bag -> i;
                    continue when jsonb_typeof(w) <> 'object' or w ->> 'k' <> k;
                    have := greatest(case when jsonb_typeof(w -> 'n') = 'number' then floor((w ->> 'n')::numeric)::integer else 1 end, 1);
                    continue when have >= stack;
                    a := least(n, stack - have); n := n - a;
                    bag := jsonb_set(bag, array[i::text], w || jsonb_build_object('n', have + a));
                end loop;
            end if;
            if n > 0 then
                select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
                if i is not null then
                    bag := jsonb_set(bag, array[i::text], case when stack is null then v else v || jsonb_build_object('n', n) end); n := 0;
                end if;
            end if;
            if n > 0 then is_full := true; end if;
            continue when n = n0;
            if n > 0 then wh := jsonb_set(wh, array[idx::text], v || jsonb_build_object('n', n));
            else wh := wh - idx; end if;
            moved := moved + 1;
        end if;
    end loop;
    if moved = 0 then return jsonb_build_object('ok', false, 'reason', case when is_full then 'full' else 'noitem' end); end if;
    d := d || jsonb_build_object('bag', bag, 'wh', wh);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'moved', moved, 'full', is_full, 'rev', rv + 1, 'data', d);
end $$;

create or replace function public.bug_submit(p_title text, p_body text, p_info jsonb, p_shots jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    t     text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
    b     text := btrim(coalesce(p_body, ''));
    inf   jsonb := '{}'::jsonb;
    k     text;
    sh    jsonb;
    i     integer := 0;
    raw   bytea;
    rid   bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if char_length(t) not between 2 and 40 then return jsonb_build_object('ok', false, 'reason', 'title'); end if;
    if char_length(b) not between 5 and 1000 then return jsonb_build_object('ok', false, 'reason', 'body'); end if;
    if p_shots is not null and (jsonb_typeof(p_shots) <> 'array' or jsonb_array_length(p_shots) > 2) then return jsonb_build_object('ok', false, 'reason', 'shot'); end if;
    perform pg_advisory_xact_lock(hashtextextended('bug:' || uid::text, 0)); -- 同一個帳號同時送兩筆時排隊，計數才準
    if (select count(*) from public.bug_reports r where r.user_id = uid and r.created_at > now() - interval '24 hours') >= 3 then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    if (select count(*) from public.bug_reports r where r.user_id = uid and r.state = 'open') >= 5 then return jsonb_build_object('ok', false, 'reason', 'open'); end if;
    if exists (select 1 from public.bug_reports r where r.user_id = uid and lower(r.title) = lower(t) and r.created_at > now() - interval '7 days') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    if jsonb_typeof(p_info) = 'object' then
        foreach k in array array['v', 'cls', 'scene', 'dev'] loop
            if jsonb_typeof(p_info -> k) = 'string' then inf := inf || jsonb_build_object(k, left(p_info ->> k, 80)); end if;
        end loop;
    end if;
    -- 先檢查每一張截圖，全部合格才寫入
    for sh in select t2.x from jsonb_array_elements(coalesce(p_shots, '[]'::jsonb)) t2(x) loop
        if jsonb_typeof(sh) <> 'object' or coalesce(sh ->> 'mime', '') not in ('image/webp', 'image/jpeg', 'image/png') or jsonb_typeof(sh -> 'data') <> 'string' then
            return jsonb_build_object('ok', false, 'reason', 'shot');
        end if;
        begin raw := decode(sh ->> 'data', 'base64'); exception when others then return jsonb_build_object('ok', false, 'reason', 'shot'); end;
        if octet_length(raw) < 100 or octet_length(raw) > 307200 then return jsonb_build_object('ok', false, 'reason', 'shot'); end if;
        -- 檔頭要和格式相符（擋掉改副檔名的其他檔案）
        if not ((sh ->> 'mime' = 'image/jpeg' and substring(raw from 1 for 3) = '\xffd8ff'::bytea)
             or (sh ->> 'mime' = 'image/png' and substring(raw from 1 for 8) = '\x89504e470d0a1a0a'::bytea)
             or (sh ->> 'mime' = 'image/webp' and substring(raw from 1 for 4) = '\x52494646'::bytea and substring(raw from 9 for 4) = '\x57454250'::bytea)) then
            return jsonb_build_object('ok', false, 'reason', 'shot');
        end if;
    end loop;
    insert into public.bug_reports (user_id, name, title, body, info, shots)
        values (uid, p.name, t, b, inf, coalesce(jsonb_array_length(p_shots), 0)) returning id into rid;
    for sh in select t2.x from jsonb_array_elements(coalesce(p_shots, '[]'::jsonb)) t2(x) loop
        insert into public.bug_shots (report_id, idx, mime, data, bytes) values (rid, i, sh ->> 'mime', sh ->> 'data', octet_length(decode(sh ->> 'data', 'base64')));
        i := i + 1;
    end loop;
    return jsonb_build_object('ok', true, 'id', rid);
end $$;

create or replace function public.bug_mine() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'body', r.body, 'info', r.info, 'shots', r.shots, 'state', r.state,
        'reply', r.reply, 'replied_at', r.replied_at, 'new', not r.seen, 'at', r.created_at) order by r.created_at desc), '[]'::jsonb)
        into res from (select * from public.bug_reports b where b.user_id = uid order by b.created_at desc limit 50) r;
    update public.bug_reports set seen = true where user_id = uid and not seen;
    return res;
end $$;

create or replace function public.bug_unseen() returns integer
language sql stable security definer set search_path = '' as $$
    select count(*)::integer from public.bug_reports r where r.user_id = auth.uid() and not r.seen
$$;

create or replace function public.bug_shot(p_id bigint, p_idx integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select jsonb_build_object('mime', s.mime, 'data', s.data) into res
        from public.bug_shots s join public.bug_reports r on r.id = s.report_id
        where s.report_id = p_id and s.idx = p_idx and (r.user_id = uid or public.is_gm());
    return res;
end $$;

create or replace function public.gm_bug_list(p_state text default 'open', p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'forbidden' using errcode = '42501'; end if;
    return (select jsonb_build_object(
        'rows', coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'user', r.user_id, 'name', coalesce(pr.name, r.name), 'role', pr.role, 'title', r.title, 'body', r.body, 'info', r.info,
            'shots', r.shots, 'state', r.state, 'reply', r.reply, 'replied_at', r.replied_at, 'at', r.created_at,
            'n7', (select count(*) from public.bug_reports x where x.user_id = r.user_id and x.created_at > now() - interval '7 days')) order by r.created_at desc), '[]'::jsonb),
        'counts', (select coalesce(jsonb_object_agg(c.state, c.n), '{}'::jsonb) from (select b.state, count(*) as n from public.bug_reports b group by b.state) c))
        from (select * from public.bug_reports b where coalesce(p_state, 'all') = 'all' or b.state = p_state
              order by b.created_at desc limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) r
        left join public.profiles pr on pr.id = r.user_id);
end $$;

create or replace function public.gm_bug_set(p_id bigint, p_state text, p_reply text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r  public.bug_reports;
    rp text := nullif(btrim(coalesce(p_reply, '')), '');
begin
    if not public.is_gm() then raise exception 'forbidden' using errcode = '42501'; end if;
    if p_state not in ('open', 'ack', 'fixed', 'dup', 'invalid') or char_length(coalesce(rp, '')) > 1000 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into r from public.bug_reports where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    update public.bug_reports set state = p_state, reply = rp,
        replied_at = case when rp is distinct from r.reply then now() else r.replied_at end,
        seen = case when rp is distinct from r.reply and rp is not null then false else seen end,
        updated_at = now()
        where id = p_id;
    insert into public.audit_log (actor, action, target, detail)
        values (auth.uid(), 'bug_set', r.user_id, jsonb_build_object('id', p_id, 'state', p_state, 'from', r.state, 'reply', rp is distinct from r.reply));
    return jsonb_build_object('ok', true);
end $$;

revoke execute on function public._cfg(), public._at(jsonb, integer), public._loot_pick(jsonb, integer, jsonb, jsonb), public._gear_pick(jsonb, jsonb, jsonb, jsonb, text), public._wear_ok(text, text, jsonb), public._keep_new(jsonb, jsonb), public._eq_fix(jsonb, jsonb), public._board_make(jsonb, integer, text, jsonb), public._bag_add(jsonb, text, integer, jsonb), public._bag_take(jsonb, text, integer), public._pots_max(jsonb, jsonb, jsonb),
    public._run_drop(uuid, uuid, text), public._run_finish(uuid, jsonb, integer, integer, boolean, boolean, integer, jsonb, jsonb), public._save_guard(jsonb, jsonb), public._inv(jsonb), public._inv_all(jsonb), public._meta_refund(jsonb),
    public.run_start(text, integer, text), public.run_drop(uuid, text, jsonb, jsonb), public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb),
    public.run_claim(integer), public.run_respin(uuid, integer, text), public.tester_supply(integer) from public, anon, authenticated;
grant execute on function public.run_start(text, integer, text), public.run_drop(uuid, text, jsonb, jsonb), public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb),
    public.run_claim(integer), public.run_respin(uuid, integer, text), public.tester_supply(integer) to authenticated;
revoke execute on function public._town_on(text, jsonb), public._stack_tidy(jsonb, jsonb, integer), public.wh_move(text, integer[], integer), public.shop_buy(text, integer, integer), public.shop_sell(integer[], integer) from public, anon, authenticated;
grant execute on function public.wh_move(text, integer[], integer), public.shop_buy(text, integer, integer), public.shop_sell(integer[], integer) to authenticated;
revoke execute on function public.bug_submit(text, text, jsonb, jsonb), public.bug_mine(), public.bug_unseen(), public.bug_shot(bigint, integer),
    public.gm_bug_list(text, integer, integer), public.gm_bug_set(bigint, text, text) from public, anon;
grant execute on function public.bug_submit(text, text, jsonb, jsonb), public.bug_mine(), public.bug_unseen(), public.bug_shot(bigint, integer),
    public.gm_bug_list(text, integer, integer), public.gm_bug_set(bigint, text, text) to authenticated;
commit;
