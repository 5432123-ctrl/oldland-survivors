-- OLDLAND Survivors 資料庫更新 v1.4.6（二）：戰利品寄存信。由 tools/gen-patch-146b.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：patch-v1.4.6.sql 已執行。
-- 副本結算時背包放不下的戰利品不再進暫存箱、不再自動出售，改寄到信箱（寄出後 48 小時內領取，逾期由伺服器清除）。
-- mails 新增 kind／expires_at／expired_at／lost 欄位（既有信件都是 null，規則不變）；變更 10 個函式、新增 4 個內部函式。不改任何存檔、信件或設定。
-- 回退：執行 supabase/patch-v1.4.6b-rollback.sql。
begin;
alter table public.mails add column if not exists kind text;
alter table public.mails add column if not exists expires_at timestamptz;
alter table public.mails add column if not exists expired_at timestamptz;
alter table public.mails add column if not exists lost jsonb;
create index if not exists mails_exp on public.mails (expires_at) where expires_at is not null and claimed_at is null and expired_at is null;

create or replace function public._bag_add(p_d jsonb, p_k text, p_n integer, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    d     jsonb := p_d;
    n     integer := greatest(coalesce(p_n, 0), 0);
    stack integer := (p_cfg -> 'stack' ->> p_k)::integer;
    bag_n integer := coalesce((p_cfg ->> 'bag')::integer, 48);
    box_n integer := coalesce((p_cfg ->> 'box')::integer, 60);
    u     integer := case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end;
    bag   jsonb := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    box   jsonb := case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end;
    v     jsonb;
    i     integer;
    have  integer;
    a     integer;
    boxed integer := 0;
    sold  numeric := 0;
    each  numeric := coalesce((p_cfg -> 'items' -> p_k ->> 'sell')::numeric, 0) + coalesce((p_cfg -> 'val' ->> p_k)::numeric, 0);
begin
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    if stack is not null then
        for i in 0 .. jsonb_array_length(bag) - 1 loop
            exit when n <= 0;
            v := bag -> i;
            continue when jsonb_typeof(v) <> 'object' or v ->> 'k' <> p_k;
            have := case when jsonb_typeof(v -> 'n') = 'number' then (v ->> 'n')::integer else 1 end;
            continue when have >= stack;
            a := least(n, stack - have); n := n - a;
            bag := jsonb_set(bag, array[i::text], v || jsonb_build_object('n', have + a));
        end loop;
    end if;
    while n > 0 loop
        select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
        exit when i is null;
        u := u + 1; a := case when stack is null then 1 else least(n, stack) end; n := n - a;
        bag := jsonb_set(bag, array[i::text], case when stack is null then jsonb_build_object('u', u, 'k', p_k) else jsonb_build_object('u', u, 'k', p_k, 'n', a) end);
    end loop;
    while n > 0 and jsonb_array_length(box) < box_n loop
        u := u + 1; a := case when stack is null then 1 else least(n, stack) end; n := n - a; boxed := boxed + 1;
        box := box || jsonb_build_array(case when stack is null then jsonb_build_object('u', u, 'k', p_k) else jsonb_build_object('u', u, 'k', p_k, 'n', a) end);
    end loop;
    if n > 0 then sold := each * n; end if;
    d := d || jsonb_build_object('bag', bag, 'box', box, 'uid', u);
    return jsonb_build_object('d', d, 'boxed', boxed, 'sold', sold, 'left', n);
end $$;

create or replace function public._loot_put(p_d jsonb, p_k text, p_n integer, p_cfg jsonb, p_mi jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    u0  integer := case when jsonb_typeof(p_d -> 'uid') = 'number' then floor((p_d ->> 'uid')::numeric)::integer else 0 end;
    res jsonb := public._bag_add(p_d, p_k, p_n, p_cfg || '{"box": 0}'::jsonb);
    d   jsonb := res -> 'd';
    lft integer := coalesce((res ->> 'left')::integer, 0);
    mi  jsonb := coalesce(p_mi, '[]'::jsonb);
    u1  integer := case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end;
    us  jsonb := '[]'::jsonb;
    mu  jsonb := '[]'::jsonb;
    i   integer;
    hit integer;
begin
    if (p_cfg -> 'stack' ->> p_k) is null then
        for i in u0 + 1 .. u1 loop us := us || to_jsonb(i); end loop;
        for i in 1 .. lft loop
            u1 := u1 + 1; mu := mu || to_jsonb(u1);
            mi := mi || jsonb_build_array(jsonb_build_object('k', p_k, 'n', 1, 'u', u1));
        end loop;
        d := d || jsonb_build_object('uid', u1);
    elsif lft > 0 then
        hit := null;
        for i in 0 .. jsonb_array_length(mi) - 1 loop if mi -> i ->> 'k' = p_k and not (mi -> i ? 'u') then hit := i; end if; end loop;
        if hit is null then mi := mi || jsonb_build_array(jsonb_build_object('k', p_k, 'n', lft));
        else mi := jsonb_set(mi, array[hit::text, 'n'], to_jsonb((mi -> hit ->> 'n')::integer + lft)); end if;
    end if;
    return jsonb_build_object('d', d, 'mi', mi, 'left', lft, 'us', us, 'mu', mu);
end $$;

create or replace function public._loot_mail(p_uid uuid, p_run uuid, p_dg text, p_diff integer, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    mid bigint;
    ex  timestamptz;
begin
    insert into public.mails (user_id, to_name, sender, title, body, items, kind, expires_at)
        select p_uid, (select coalesce(p.name, s.data ->> 'name') from public.profiles p left join public.saves s on s.user_id = p.id where p.id = p_uid),
            '奧蘭德驛站', '戰利品寄存通知',
            E'勇者，你這趟遠征帶回的戰利品超過了背包能裝下的份量。驛站的信差已把放不下的物品替你收妥，隨這封信寄上。\n\n'
            || E'請在寄出後 48 小時內整理背包並領取附件；背包空間不夠時，領不下的附件會繼續留在信裡。\n'
            || '驛站只能代為保管 48 小時：逾期未領取的附件將會被清除，無法補發。',
            p_items, 'loot', now() + interval '48 hours'
        returning id, expires_at into mid, ex;
    insert into public.audit_log (actor, action, target, detail) values (p_uid, 'loot_mail', p_uid, jsonb_build_object('mail', mid, 'run', p_run, 'dg', p_dg, 'diff', p_diff, 'items', p_items, 'exp', ex));
    return jsonb_build_object('id', mid, 'exp', ex);
end $$;

create or replace function public._run_finish(p_run uuid, p_d jsonb, p_gold integer, p_t integer, p_won boolean, p_first boolean, p_kills integer, p_pots jsonb default null, p_pgot jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r     public.runs;
    c     jsonb := public._cfg();
    dg    jsonb;
    d     jsonb := p_d;
    el    numeric;
    tt    numeric;
    cap   numeric;
    g     numeric;
    clr   numeric := 0;
    fst   numeric := 0;
    st    integer;
    won   boolean;
    isnew integer := 0;
    res   jsonb;
    e     jsonb;
    boxed integer := 0;
    sold  numeric := 0;
    gold  numeric;
    jx    integer;
    jr    jsonb;
    jsum  jsonb := null;
    alog  jsonb := '[]'::jsonb; -- 資產監控（v1.0.5）：這場入帳的裝備
    mobs  integer;
    dim   text;
    pu    jsonb;                -- 治癒藥水：這場要扣的數量
    pk    text;
    pn    integer;
    psum  jsonb := '{}'::jsonb; -- 實際扣掉的 { 藥水: 瓶數 }
    pecon jsonb := '{}'::jsonb;
    pgold numeric := 0;         -- 從背包扣掉的藥水值多少金幣（商店價）
    pg    jsonb;                -- 治癒藥水：這場撿到的（已裁到 pdrop 以內）
    gn    integer;
    pgsum jsonb := '{}'::jsonb; -- 承認撿到的 { 藥水: 瓶數 }
    pkeep jsonb := '{}'::jsonb; -- 撿到沒喝完、放進背包的 { 藥水: 瓶數 }
    ei    bigint;
    bc    bigint;
    mi    jsonb := '[]'::jsonb; -- v1.4.6：背包放不下、寄到信箱的戰利品 [{ k, n, u? }]
    malog jsonb := '[]'::jsonb; -- 寄到信箱的裝備履歷（寄出後補上信件編號）
    mres  jsonb := null;
    eu    jsonb;
begin
    select * into r from public.runs where id = p_run for update;
    dg := c -> 'dg' -> r.dungeon;
    dim := '|' || r.dungeon || '@' || r.diff;
    -- 治癒藥水：先扣掉這一場用掉的（之後戰利品才放進背包）
    pu := public._pots_max(r.pots, p_pots, c);
    pg := public._pots_max(r.pgot, p_pgot, c);
    for pk, pn in select t.key, (t.value #>> '{}')::integer from jsonb_each(pu) t order by t.key loop
        gn := least(coalesce((pg ->> pk)::integer, 0), case when jsonb_typeof(r.pdrop -> pk) = 'number' then (r.pdrop ->> pk)::integer else 0 end);
        if gn > 0 then pgsum := pgsum || jsonb_build_object(pk, gn); pecon := pecon || jsonb_build_object('pot_got:' || pk || dim, gn); end if;
        if gn > pn then -- 撿到的比用掉的多：多的放進背包（放不下的寄到信箱）
            res := public._loot_put(d, pk, gn - pn, c, mi);
            d := res -> 'd'; mi := res -> 'mi';
            pkeep := pkeep || jsonb_build_object(pk, gn - pn);
            continue;
        end if;
        pn := pn - gn;
        continue when pn <= 0;
        res := public._bag_take(d, pk, pn);
        d := res -> 'd'; pn := (res ->> 'n')::integer;
        continue when pn <= 0;
        psum := psum || jsonb_build_object(pk, pn);
        pecon := pecon || jsonb_build_object('pot_use:' || pk || dim, pn);
        pgold := pgold + pn * coalesce((c -> 'pot' -> 'buy' ->> pk)::numeric, 0);
    end loop;
    el := extract(epoch from now() - r.started_at);
    tt := least(greatest(coalesce(p_t, 0), 0), 7200, el + 15);              -- 戰鬥時間不會比實際經過的時間長
    cap := floor(public._at(dg -> 'coin', r.diff) * (100 + 2.0 * tt));      -- 這段時間最多撿得到的金幣
    g := least(greatest(coalesce(p_gold, 0), 0), cap);
    won := coalesce(p_won, false) and r.lords >= 1;
    st := r.stones;
    if won then
        clr := public._at(dg -> 'clear', r.diff);
        insert into public.run_firsts (user_id, dungeon, diff) values (r.user_id, r.dungeon, r.diff) on conflict do nothing;
        get diagnostics isnew = row_count;
        if isnew = 1 and coalesce(p_first, false) then fst := public._at(dg -> 'first', r.diff); st := st + (dg ->> 'sf')::integer; end if;
        st := st + public._at(dg -> 'sc', r.diff)::integer;
    end if;
    for e, ei in select t2.x, t2.i from jsonb_array_elements(r.loot) with ordinality t2(x, i) order by t2.i loop
        -- v1.4.6：放進背包，放不下的寄到信箱（不進暫存箱、不自動出售）
        res := public._loot_put(d, e ->> 0, (e ->> 1)::integer, c, mi);
        d := res -> 'd'; mi := res -> 'mi';
        -- 世界廣播（v1.4.1）：小瑪莉（討伐寶箱與再轉）轉到的藍色以上裝備。放進背包或寄到信箱都算取得，只在結算時公告這一次（領信不公告）
        if (e ->> 2)::integer > 0 and (c -> 'items' -> (e ->> 0)) ? 'sell' and coalesce((c -> 'items' -> (e ->> 0) ->> 'q')::integer, 0) >= 2 then
            bc := coalesce(public._bc_add(r.user_id, 'wheel', 'w:' || r.id || ':' || ei, jsonb_build_object('k', e ->> 0, 'q', (c -> 'items' -> (e ->> 0) ->> 'q')::integer, 'src', 'wheel', 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
        if (c -> 'items' -> (e ->> 0)) ? 'sell' then -- 裝備：記下入帳的識別碼（寄到信箱的另外標 ref.mail = 信件編號）
            for eu in select jsonb_array_elements(res -> 'us') loop
                alog := alog || jsonb_build_array(jsonb_build_object('k', e ->> 0, 'ev', case (e ->> 2)::integer when 0 then 'drop' when 1 then 'wheel' else 'spin' end, 'u', eu,
                    'ref', jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'src', (e ->> 2)::integer)));
            end loop;
            for eu in select jsonb_array_elements(res -> 'mu') loop
                malog := malog || jsonb_build_array(jsonb_build_object('k', e ->> 0, 'ev', case (e ->> 2)::integer when 0 then 'drop' when 1 then 'wheel' else 'spin' end, 'u', eu,
                    'ref', jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'src', (e ->> 2)::integer)));
            end loop;
        end if;
    end loop;
    if st > 0 then
        res := public._loot_put(d, 'stone', st, c, mi);
        d := res -> 'd'; mi := res -> 'mi';
    end if;
    -- v1.4.6：背包放不下的戰利品合併成一封寄存信（48 小時內領取），和結算在同一個交易裡
    if jsonb_array_length(mi) > 0 then
        mres := public._loot_mail(r.user_id, r.id, r.dungeon, r.diff, mi);
        alog := alog || coalesce((select jsonb_agg(x.v || jsonb_build_object('ref', (x.v -> 'ref') || jsonb_build_object('mail', mres -> 'id')) order by x.i)
            from jsonb_array_elements(malog) with ordinality x(v, i)), '[]'::jsonb);
    end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    d := d || jsonb_build_object('gold', gold + g + clr + fst + sold);
    if jsonb_array_length(r.loot) > 0 or st > 0 or pkeep <> '{}'::jsonb then d := d || jsonb_build_object('bagNew', true); end if;
    -- JOB 經驗（見「JOB 經驗（伺服器結算）」）：通關與否以伺服器記錄的終局王為準（won）
    jx := public._job_run(r, coalesce(p_kills, 0) - r.elites - r.kings - r.lords, tt, won, c);
    if jx > 0 then
        jr := public._job_add(d, r.cls, jx, c);
        d := jr -> 'd';
        if jr ->> 'lv1' is not null then jsum := jsonb_build_object('cls', r.cls, 'xp', jr -> 'xp', 'lv0', jr -> 'lv0', 'lv1', jr -> 'lv1'); end if;
    end if;
    update public.runs set settled_at = now() where id = p_run;
    -- 資產監控（v1.0.5）：裝備履歷＋這一場的結算摘要（每日彙總）。寫入失敗不影響結算
    perform public._alog(r.user_id, alog);
    mobs := coalesce(p_kills, 0) - r.elites - r.kings - r.lords;
    perform public._econ(r.user_id, pecon || jsonb_build_object('pot_gold' || dim, pgold, 'runs' || dim, 1, 'clears' || dim, case when won then 1 else 0 end, 'gold_in:pickup' || dim, g, 'gold_in:clear' || dim, clr + fst,
            'loot_mail' || dim, case when mres is null then 0 else 1 end, 'stone_in' || dim, st, 'jobxp' || dim, jx, 'secs' || dim, round(tt))
        || coalesce((select jsonb_object_agg(z.kk, z.amt) from (
            select case when (c -> 'items' -> (x.v ->> 0)) ? 'sell' then 'gear:q' || coalesce(c -> 'items' -> (x.v ->> 0) ->> 'q', '0') || ':' || (x.v ->> 2)
                        else case when (x.v ->> 2)::integer > 0 then 'wheel_out:' else 'drop_out:' end || (x.v ->> 0) end || dim as kk, sum((x.v ->> 1)::numeric) as amt
            from jsonb_array_elements(r.loot) x(v) group by 1) z), '{}'::jsonb));
    if coalesce(p_gold, 0) > cap then perform public._flag(r.user_id, 'gold_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'gold', p_gold, 'cap', cap, 't', tt)); end if;
    if mobs > least(public._at(c -> 'job' -> 'cap', r.diff), floor(tt * public._at(c -> 'job' -> 'mps', r.diff))) then
        perform public._flag(r.user_id, 'kills_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'kills', mobs, 't', tt));
    end if;
    if coalesce(p_gold, 0) > cap or exists (select 1 from jsonb_array_elements(r.loot) x(v) where coalesce((c -> 'items' -> (x.v ->> 0) ->> 'q')::integer, 0) >= 4) then
        insert into public.audit_log (actor, action, target, detail) values (r.user_id, 'run_settle', r.user_id,
            jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 't', tt, 'el', round(el), 'gold', p_gold, 'cap', cap, 'won', won, 'loot', r.loot));
    end if;
    return jsonb_build_object('d', d, 'sum', jsonb_build_object('gold', g, 'clear', clr, 'first', fst, 'stones', st, 'items', r.loot, 'boxed', boxed, 'sold', sold,
        'cut', coalesce(p_gold, 0) > cap, 'won', won, 'job', jsum, 'pots', psum, 'potgold', pgold, 'pgot', pgsum, 'pkeep', pkeep, 'bc', bc,
        'mail', case when mres is null then null else mres || jsonb_build_object('items', mi) end));
end $$;

create or replace function public.run_claim(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    d   jsonb;
    rv  integer;
    r   public.runs;
    res jsonb;
    n   integer := 0;
    ml  integer := 0; -- v1.4.6：放不下、寄到信箱的場次
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for r in select * from public.runs where user_id = uid and settled_at is null order by started_at loop
        if jsonb_array_length(r.loot) = 0 and r.stones = 0 and r.lords = 0 and r.elites = 0 and r.kings = 0 and r.pots is null and r.pgot is null then
            update public.runs set settled_at = now() where id = r.id;
        else
            res := public._run_finish(r.id, d, 0, 0, r.lords >= 1, true, 0, null, null); -- 補領：一般怪的擊殺數不明，只算精英／王／終局王與通關；途中回報過的藥水消耗（runs.pots）與撿到的藥水（runs.pgot）照算
            d := res -> 'd'; n := n + 1;
            if jsonb_typeof(res -> 'sum' -> 'mail') = 'object' then ml := ml + 1; end if;
        end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', true, 'n', 0); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'n', n, 'rev', rv + 1, 'data', d, 'mailed', ml);
end $$;

create or replace function public._mail_row(m public.mails) returns jsonb
language sql immutable set search_path = '' as $$
    select jsonb_build_object('id', m.id, 'sender', m.sender, 'to', m.to_name, 'title', m.title, 'body', m.body, 'items', m.items,
        'at', m.created_at, 'read', m.read_at is not null, 'claimed', m.claimed_at is not null, 'claimed_at', m.claimed_at)
        || case when m.kind is null and m.expires_at is null then '{}'::jsonb -- v1.4.6：戰利品寄存信的種類、領取期限、逾期清除的附件
           else jsonb_build_object('kind', m.kind, 'exp', m.expires_at, 'expired_at', m.expired_at, 'lost', coalesce(m.lost, '[]'::jsonb)) end
$$;

create or replace function public._mail_expire(p_uid uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare
    m public.mails;
    n integer := 0;
    c jsonb;
begin
    for m in select * from public.mails where (p_uid is null or user_id = p_uid) and expires_at is not null and expires_at <= now()
             and claimed_at is null and expired_at is null and deleted_at is null order by id for update skip locked loop
        if c is null then c := public._cfg(); end if;
        update public.mails set lost = items, items = '[]'::jsonb, expired_at = now() where id = m.id;
        perform public._alog(m.user_id, coalesce((select jsonb_agg(jsonb_build_object('ev', 'expire', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'ref', jsonb_build_object('mail', m.id))) from jsonb_array_elements(m.items) t(x)
            where (c -> 'items' -> (t.x ->> 'k')) ? 'sell'), '[]'::jsonb));
        insert into public.audit_log (actor, action, target, detail) values (m.user_id, 'mail_expire', m.user_id, jsonb_build_object('mail', m.id, 'items', m.items, 'exp', m.expires_at));
        perform public._econ(m.user_id, jsonb_build_object('mail_expire', 1));
        n := n + 1;
    end loop;
    return n;
end $$;

create or replace function public._mail_give_loot(p_d jsonb, p_items jsonb, p_cfg jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    d     jsonb := p_d;
    bag_n integer := coalesce((p_cfg ->> 'bag')::integer, 48);
    bag   jsonb;
    e     jsonb;
    res   jsonb;
    i     integer;
    n     integer;
    lft   integer;
    stk   integer;
    got   jsonb := '[]'::jsonb;
    left_ jsonb := '[]'::jsonb;
    need  integer := 0;
begin
    for e in select t.x from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality t(x, i) order by t.i loop
        n := greatest(coalesce(floor((e ->> 'n')::numeric)::integer, 1), 1);
        if e ->> 'k' in ('gold', 'dia') then
            d := jsonb_set(d, array[e ->> 'k'], to_jsonb(coalesce(case when jsonb_typeof(d -> (e ->> 'k')) = 'number' then (d ->> (e ->> 'k'))::numeric end, 0) + n));
            got := got || jsonb_build_array(e);
        elsif jsonb_typeof(e -> 'u') = 'number' then -- 裝備：原樣放回一個空格
            bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
            while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
            select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
            if i is null then left_ := left_ || jsonb_build_array(e); need := need + 1; continue; end if;
            d := d || jsonb_build_object('bag', jsonb_set(bag, array[i::text], jsonb_build_object('u', (e ->> 'u')::integer, 'k', e ->> 'k')),
                'uid', greatest(coalesce(case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer end, 0), (e ->> 'u')::integer));
            got := got || jsonb_build_array(e);
        else -- 可堆疊的：先補滿背包現有的堆疊再放空格，放不下的數量留在信裡
            res := public._bag_add(d, e ->> 'k', n, p_cfg || '{"box": 0}'::jsonb);
            d := res -> 'd'; lft := coalesce((res ->> 'left')::integer, 0);
            if lft < n then got := got || jsonb_build_array(jsonb_build_object('k', e ->> 'k', 'n', n - lft)); end if;
            if lft > 0 then
                left_ := left_ || jsonb_build_array(jsonb_build_object('k', e ->> 'k', 'n', lft));
                stk := greatest(coalesce((p_cfg -> 'stack' ->> (e ->> 'k'))::integer, 1), 1);
                need := need + ceil(lft::numeric / stk)::integer;
            end if;
        end if;
    end loop;
    if exists (select 1 from jsonb_array_elements(got) t(x) where t.x ->> 'k' not in ('gold', 'dia')) then d := d || jsonb_build_object('bagNew', true); end if;
    return jsonb_build_object('d', d, 'got', got, 'left', left_, 'need', need);
end $$;

create or replace function public.mail_count() returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('unread', count(*) filter (where read_at is null), 'unclaimed', count(*) filter (where claimed_at is null and jsonb_array_length(items) > 0 and (expires_at is null or expires_at > now())))
    from public.mails where user_id = auth.uid() and deleted_at is null
$$;

create or replace function public.mail_list() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if auth.uid() is not null then perform public._mail_expire(auth.uid()); end if;
    return (select coalesce(jsonb_agg(public._mail_row(m) order by m.created_at desc, m.id desc), '[]'::jsonb) from (
        select * from public.mails where user_id = auth.uid() and deleted_at is null order by created_at desc, id desc limit 100) m);
end $$;

create or replace function public.mail_claim(p_ids bigint[], p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    c    jsonb := public._cfg();
    d    jsonb;
    rv   integer;
    m    public.mails;
    res  jsonb;
    got  jsonb := '[]'::jsonb;
    need integer := 0;
    tried integer := 0;
    alog  jsonb := '[]'::jsonb;
    mgold numeric := 0;
    mdia  numeric := 0;
    nloot integer := 0;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 先鎖存檔、再鎖信（順序固定，不會互卡）
    if not found then return jsonb_build_object('ok', false, 'reason', 'nosave'); end if;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    perform public._mail_expire(uid); -- v1.4.6：逾期的寄存信附件先清除，不能領
    for m in select * from public.mails where user_id = uid and id = any(coalesce(p_ids, '{}')) and deleted_at is null and claimed_at is null
             and jsonb_array_length(items) > 0 and expired_at is null and (expires_at is null or expires_at > now()) order by created_at, id for update loop
        tried := tried + 1;
        if m.kind = 'loot' then
            -- v1.4.6 寄存信：放得下的先領，放不下的留在信裡（期限不變）；全部領完才算已領取
            res := public._mail_give_loot(d, m.items, c);
            need := greatest(need, (res ->> 'need')::integer);
            continue when jsonb_array_length(res -> 'got') = 0;
            alog := alog || coalesce((select jsonb_agg(jsonb_build_object('ev', 'mail', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'ref', jsonb_build_object('mail', m.id, 'loot', true)))
                from jsonb_array_elements(res -> 'got') t(x) where (c -> 'items' -> (t.x ->> 'k')) ? 'sell'), '[]'::jsonb);
            d := res -> 'd'; nloot := nloot + 1;
            update public.mails set items = res -> 'left', read_at = coalesce(read_at, now()),
                claimed_at = case when jsonb_array_length(res -> 'left') = 0 then now() end where id = m.id;
            got := got || jsonb_build_array(jsonb_build_object('id', m.id, 'items', res -> 'got', 'left', res -> 'left'));
            continue;
        end if;
        res := public._mail_give(d, m.items, c);
        if (res ->> 'ok')::boolean then
            -- 資產監控（v1.0.5）：附件裡的裝備記下入帳的識別碼（比領取前的配號大的就是這封信放進來的）
            alog := alog || coalesce((select jsonb_agg(jsonb_build_object('ev', 'mail', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'ref', jsonb_build_object('mail', m.id, 'batch', m.batch_id))) from public._inv(res -> 'd') t(x)
                where (c -> 'items' -> (t.x ->> 'k')) ? 'sell' and public._ju(t.x) > coalesce(case when jsonb_typeof(d -> 'uid') = 'number' then (d ->> 'uid')::numeric end, 0)), '[]'::jsonb);
            mgold := mgold + coalesce((select sum((t.x ->> 'n')::numeric) from jsonb_array_elements(m.items) t(x) where t.x ->> 'k' = 'gold'), 0);
            mdia := mdia + coalesce((select sum((t.x ->> 'n')::numeric) from jsonb_array_elements(m.items) t(x) where t.x ->> 'k' = 'dia'), 0);
            d := res -> 'd';
            update public.mails set claimed_at = now(), read_at = coalesce(read_at, now()) where id = m.id;
            got := got || jsonb_build_array(jsonb_build_object('id', m.id, 'items', m.items));
        else
            need := greatest(need, (res ->> 'need')::integer);
        end if;
    end loop;
    if tried = 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if jsonb_array_length(got) = 0 then return jsonb_build_object('ok', false, 'reason', 'room', 'need', need); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'mail_claim', uid, jsonb_build_object('rev', rv + 1, 'mails', got));
    perform public._alog(uid, alog);
    perform public._econ(uid, jsonb_build_object('gold_in:mail', mgold, 'dia_in:mail', mdia, 'mail_claims', jsonb_array_length(got) - nloot, 'loot_mail_claims', nloot));
    return jsonb_build_object('ok', true, 'got', got, 'need', need, 'rev', rv + 1, 'data', d);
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
        'mails', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'title', m.title, 'at', m.created_at, 'items', m.items, 'kind', m.kind, 'exp', m.expires_at) order by m.id) from public.mails m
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

create or replace function public.gm_scan() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return public._asset_scan() || jsonb_build_object('ok', true, 'expired', public._mail_expire(null)); -- v1.4.6：順便清除所有玩家逾期的寄存信附件
end $$;

revoke execute on function public._loot_put(jsonb, text, integer, jsonb, jsonb), public._loot_mail(uuid, uuid, text, integer, jsonb), public._mail_expire(uuid), public._mail_give_loot(jsonb, jsonb, jsonb) from public, anon, authenticated; -- v1.4.6 戰利品寄存信（內部）
commit;
