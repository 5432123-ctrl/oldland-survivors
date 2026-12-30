-- 復原 10-x1230.sql：把改過的函式換回 33f4ff0 版。新表、新欄位、新函式與玩家資料都留著（不刪資料）。由 tools/gen-patch-x1230.mjs 產生，不要手改。
-- 注意：已經擴充背包的角色，第 49 格以後的道具會留在存檔裡（_asset_keep 以雲端背包長度為準），但舊頁面看不到，退回之後要儘快再更新回來。
begin;
set local lock_timeout = '5s';
set local check_function_bodies = off;
do $guard$ declare r record; begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    for r in select * from (values
        ('_asset_keep(jsonb,jsonb,jsonb)', '0394985c6f2813546d0f74fa89b890f3'),
        ('_bag_add(jsonb,text,integer,jsonb)', '3d52d8b0f20926ca5e20eaf11e06dd94'),
        ('_cbt_grant(uuid,text)', '29210f3fa306a6c2ce97e7525498d1b9'),
        ('_cbt_roster_stat()', 'a1d4f5845ab5f500e2f4cb2f21a73c3c'),
        ('_cbtrw_try(uuid,text)', '85c3a2f628d67f30667374ccc13a1cde'),
        ('_eq_fix(jsonb,jsonb)', '2e0aaf2b64d40385064dad962ec7a8b1'),
        ('_gear_keep(jsonb,jsonb,jsonb)', '2c449fd49d7f6a913e73061a757c81a4'),
        ('_mail_give_loot(jsonb,jsonb,jsonb)', 'cc0f5bd03d9a9a701250861f8a44cbbc'),
        ('_pet_view(uuid,text)', '1c285d90eae67d56ebacbbe8a6f7dc2d'),
        ('_season_scope()', '9cb43cbe9ff420fbd2d557f3bfd91e8f'),
        ('_tr_give(jsonb,jsonb,jsonb,numeric,jsonb)', '6883118c39d51dc774bacd50d241f841'),
        ('awaken_claim(uuid,integer)', '4f63e9ce8eeecc08ff646356716e26e0'),
        ('cbtrw_sync()', 'c34a41b0c090f0135f9b28b4757d1655'),
        ('char_view(text)', 'edbb8776a867b0428573610cd0c8ad69'),
        ('chat_key(text,text)', '251e83f5c70256da505c8b16f09e18ed'),
        ('chat_who(jsonb)', 'fc469afecce025e374f1ada3cf200a47'),
        ('friend_list()', '9fbb3dceec0ea77321827f6e93bb25f6'),
        ('gm_recall_return(bigint,bigint[])', 'b3a94cd6c13312c1d5126dabba2064f5'),
        ('legend_fire(uuid,integer)', '862465e7a01e25067d362816e0364609'),
        ('nbpack_claim(integer,text,integer)', '4c607f1d889b0bc28b7c848eb98b5a2f'),
        ('pet_show_ok(jsonb)', '61e446484185e647691ebbb67b677f66'),
        ('rank_title_ok(jsonb)', '06d6e9b3337b3652e9cdf20c56016079'),
        ('rank_title_tok(text)', '517cfe9dbfe35c250196a071844d4562'),
        ('save_put(jsonb,integer,boolean)', 'a102fa366ff1a9aff3004d803bfe5adc'),
        ('shop_buy(text,integer,integer)', '8ac12fe113854eef54942ab5f639c34e'),
        ('shop_sell(integer[],integer)', '437b13d1c820ff2b39cf9a8814319f16'),
        ('spec_join(uuid)', '05b7778967dbbe13e007314f78c6decb'),
        ('stall_buy(bigint,numeric,integer,text)', '50a0bf4f8547027be589c6397a8caea9'),
        ('title_list()', '5fc77ed05267283c9595a7f34c96953e'),
        ('title_show_ok(jsonb)', 'a745698a8252664250ca7b7b05b1e067'),
        ('title_tok()', 'f2712ce56ab47e833eaa86e25a6bc461'),
        ('wh_move(text,integer[],integer)', 'f82e180a36be60c7a803895959e962a7'),
        ('xmas_test(text,integer)', '7ab301e311bc707d7aab12e1ca9267f6')) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（還沒套用更新檔，或之後又改過）：停止，什麼都沒有改', r.sig; end if;
    end loop;
end $guard$;
CREATE OR REPLACE FUNCTION public._asset_keep(p_new jsonb, p_old jsonb, p_cfg jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
    own   text[] := array['ep', 'best', 'wins', 'dgSel', 'dfSel', 'uid', 'rev'];
    c     jsonb := coalesce(p_cfg, '{}'::jsonb);
    d     jsonb := p_new;
    fix   jsonb := '{}'::jsonb;
    fit   boolean := true;
    tch   boolean := false;
    kg    jsonb;
    uq    jsonb;                 -- 逐件比對的種類 { k: true }
    st    jsonb;                 -- 每種道具一格最多幾個 { k: 上限 }
    bag_n integer;
    box_n integer;
    uid   integer;
    seen  jsonb := '{}'::jsonb;
    bag   jsonb;
    eq    jsonb;
    box   jsonb;
    out   jsonb := '[]'::jsonb;  -- 超出格數、要另外找位置的
    v     jsonb;
    k     text;
    f     text;
    n0    bigint;
    n1    bigint;
    a     integer;
    i     integer;
    j     integer;
    res   jsonb;
    its   jsonb;
    sk    jsonb;
    same  boolean;
begin
    if jsonb_typeof(d) <> 'object' or jsonb_typeof(p_old) <> 'object' then
        return jsonb_build_object('d', p_old, 'fix', '{}'::jsonb, 'touched', true, 'kg', null, 'full', false);
    end if;
    -- 欄位
    foreach f in array array['gold', 'dia', 'gift', 'meta', 'wh', 'mb'] || coalesce((select array_agg(distinct t.k) from (
            select x.k from jsonb_each(p_old) x(k, v) where jsonb_typeof(x.v) = 'number' union select x.k from jsonb_each(d) x(k, v) where jsonb_typeof(x.v) = 'number') t(k)
            where not t.k = any(own || array['gold', 'dia'])), '{}'::text[]) loop
        continue when (d -> f) is not distinct from (p_old -> f);
        if f in ('gold', 'dia') and coalesce(case when jsonb_typeof(d -> f) = 'number' then (d ->> f)::numeric end, 0) <> coalesce(case when jsonb_typeof(p_old -> f) = 'number' then (p_old ->> f)::numeric end, 0) then
            fix := fix || jsonb_build_object(f, jsonb_build_array(d -> f, p_old -> f));
        end if;
        if coalesce(nullif(d -> f, 'null'::jsonb), '{}'::jsonb) is distinct from coalesce(nullif(p_old -> f, 'null'::jsonb), '{}'::jsonb) then tch := true; end if;
        d := case when p_old ? f then d || jsonb_build_object(f, p_old -> f) else d - f end;
    end loop;
    -- 快速路徑（絕大多數的存檔）：格式都正確，每種道具的總數、每件不能堆疊的道具（全部屬性）都和雲端相同 → 只是搬動，直接照收
    if jsonb_typeof(d -> 'bag') = 'array' and jsonb_typeof(d -> 'eq') = 'object' and jsonb_typeof(d -> 'box') = 'array' and jsonb_typeof(d -> 'uid') = 'number'
       and jsonb_array_length(d -> 'bag') <= coalesce((c ->> 'bag')::integer, 48) and jsonb_array_length(d -> 'box') <= coalesce((c ->> 'box')::integer, 60) then
        its := coalesce(c -> 'items', '{}'::jsonb); sk := coalesce(c -> 'stack', '{}'::jsonb);
        with n as (select y.x, y.x ->> 'k' as k, y.s from (
                    select t.x, 'b' as s from jsonb_array_elements(d -> 'bag') t(x) union all select t.x, 'e' from jsonb_each(d -> 'eq') t(j, x) union all select t.x, 'x' from jsonb_array_elements(d -> 'box') t(x)) y
                where y.s = 'x' or jsonb_typeof(y.x) is distinct from 'null'),
             o as (select x, x ->> 'k' as k from public._inv(p_old) x),
             a as (select n.x, n.k, 1 as w, jsonb_typeof(n.x -> 'n') = 'number' and not coalesce(its -> n.k ? 'sell', false) as sn from n
                   union all select o.x, o.k, -1, jsonb_typeof(o.x -> 'n') = 'number' and not coalesce(its -> o.k ? 'sell', false) from o)
        select (select coalesce(bool_and(jsonb_typeof(n.x) = 'object' and jsonb_typeof(n.x -> 'k') = 'string' and jsonb_typeof(n.x -> 'u') = 'number' and n.x ->> 'u' ~ '^[1-9][0-9]{0,9}$' and (n.x ->> 'u')::numeric <= (d ->> 'uid')::numeric
                    and (not n.x ? 'n' or (jsonb_typeof(n.x -> 'n') = 'number' and n.x ->> 'n' ~ '^[1-9][0-9]{0,8}$' and (n.x ->> 'n')::numeric <= coalesce((sk ->> n.k)::numeric, 99)))), true)
                    and count(*) = count(distinct n.x -> 'u') from n)
            and not exists (select 1 from n join public._inv_loc(p_old) l on l.loc = 'wh' and l.x -> 'u' = n.x -> 'u')
            and not exists (select 1 from a where a.sn group by a.k having sum(a.w * (a.x ->> 'n')::numeric) <> 0)
            and not exists (select 1 from a where a.sn is not true group by a.x having sum(a.w) <> 0) into same;
        if same then return jsonb_build_object('d', d, 'fix', fix, 'touched', tch or fix <> '{}'::jsonb, 'kg', '{"miss":[],"dup":[],"fake":[],"attr":[]}'::jsonb, 'full', false); end if;
    end if;
    -- 格式：每一格只能是空的或一件道具
    bag := coalesce((select jsonb_agg(case when jsonb_typeof(t.x) = 'object' and jsonb_typeof(t.x -> 'k') = 'string' then t.x else 'null'::jsonb end order by t.i)
        from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality t(x, i)), '[]'::jsonb);
    eq := coalesce((select jsonb_object_agg(t.s, case when jsonb_typeof(t.x) = 'object' and jsonb_typeof(t.x -> 'k') = 'string' then t.x else 'null'::jsonb end)
        from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}'::jsonb end) t(s, x)), '{}'::jsonb);
    box := coalesce((select jsonb_agg(t.x order by t.i) from jsonb_array_elements(case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end) with ordinality t(x, i)
        where jsonb_typeof(t.x) = 'object' and jsonb_typeof(t.x -> 'k') = 'string'), '[]'::jsonb);
    -- 哪些種類逐件比對：設定裡的裝備，以及雲端上每一件都有識別碼、沒有數量、設定也沒有說可以堆疊的（例如補給箱、設定還不認得的新裝備）
    uq := public._gear_keys(c) || coalesce((select jsonb_object_agg(z.k, true) from (
        select t.x ->> 'k' as k from public._inv(p_old) t(x) where not coalesce((c -> 'stack') ? (t.x ->> 'k'), false)
        group by 1 having bool_and(public._ju(t.x) is not null and not t.x ? 'n')) z), '{}'::jsonb);
    st := coalesce((select jsonb_object_agg(z.k, greatest(coalesce((c -> 'stack' ->> z.k)::integer, 99), z.m)) from (
        select t.x ->> 'k' as k, max(case when t.o then public._an(t.x) else 1 end) as m
        from (select x, true from public._inv(p_old) x union all select x, false from public._inv(jsonb_build_object('bag', bag, 'eq', eq, 'box', box)) x) t(x, o)
        where not uq ? (t.x ->> 'k') group by 1) z), '{}'::jsonb);
    bag_n := greatest(coalesce((c ->> 'bag')::integer, 48), case when jsonb_typeof(p_old -> 'bag') = 'array' then jsonb_array_length(p_old -> 'bag') else 0 end);
    box_n := greatest(coalesce((c ->> 'box')::integer, 60), case when jsonb_typeof(p_old -> 'box') = 'array' then jsonb_array_length(p_old -> 'box') else 0 end);
    uid := coalesce(case when jsonb_typeof(d -> 'uid') = 'number' then least(greatest(floor((d ->> 'uid')::numeric), 0), 2000000000)::integer end, 0);
    -- 逐件比對的識別碼先佔用（雲端的和送來的），下面整理堆疊的識別碼時不會撞到
    select coalesce(jsonb_object_agg(t.x ->> 'u', true), '{}'::jsonb) into seen from (
        select x from public._inv(p_old) x where uq ? (x ->> 'k')
        union all select l.x from public._inv_loc(p_old) l where l.loc = 'wh') t(x) where public._ju(t.x) is not null;
    -- 堆疊：數量是整數且不超過一格上限、識別碼不重複（格式不對的整理好；少掉的數量在下面補回）
    for i in 0 .. jsonb_array_length(bag) - 1 loop
        v := bag -> i; continue when jsonb_typeof(v) <> 'object' or uq ? (v ->> 'k');
        a := least(public._an(v), (st ->> (v ->> 'k'))::integer);
        if (v ? 'n' and v -> 'n' <> to_jsonb(a)) or (not v ? 'n' and a <> 1) then v := v || jsonb_build_object('n', a); tch := true; end if;
        if coalesce(public._ju(v), 0) < 1 or public._ju(v) > uid or seen ? (v ->> 'u') then uid := uid + 1; v := v || jsonb_build_object('u', uid); tch := true; end if;
        seen := seen || jsonb_build_object(v ->> 'u', true); bag := jsonb_set(bag, array[i::text], v);
    end loop;
    for i in 0 .. jsonb_array_length(box) - 1 loop
        v := box -> i; continue when uq ? (v ->> 'k');
        a := least(public._an(v), (st ->> (v ->> 'k'))::integer);
        if (v ? 'n' and v -> 'n' <> to_jsonb(a)) or (not v ? 'n' and a <> 1) then v := v || jsonb_build_object('n', a); tch := true; end if;
        if coalesce(public._ju(v), 0) < 1 or public._ju(v) > uid or seen ? (v ->> 'u') then uid := uid + 1; v := v || jsonb_build_object('u', uid); tch := true; end if;
        seen := seen || jsonb_build_object(v ->> 'u', true); box := jsonb_set(box, array[i::text], v);
    end loop;
    -- 多的拿掉
    for k, n1, n0 in select z.k, sum(z.n) filter (where not z.o), coalesce(sum(z.n) filter (where z.o), 0) from (
            select x ->> 'k', public._an(x)::bigint, true from public._inv(p_old) x union all
            select x ->> 'k', public._an(x)::bigint, false from public._inv(jsonb_build_object('bag', bag, 'eq', eq, 'box', box)) x) z(k, n, o)
            where not uq ? z.k group by z.k having coalesce(sum(z.n) filter (where not z.o), 0) > coalesce(sum(z.n) filter (where z.o), 0) order by z.k loop
        fix := fix || jsonb_build_object(k, jsonb_build_array(n1, n0)); n1 := n1 - n0;
        for i in reverse jsonb_array_length(box) - 1 .. 0 loop
            exit when n1 <= 0; continue when box -> i ->> 'k' is distinct from k;
            a := public._an(box -> i);
            if a <= n1 then box := box - i; n1 := n1 - a; else box := jsonb_set(box, array[i::text, 'n'], to_jsonb(a - n1)); n1 := 0; end if;
        end loop;
        for f in select t.s from jsonb_object_keys(eq) t(s) order by t.s loop
            exit when n1 <= 0; continue when eq -> f ->> 'k' is distinct from k;
            a := public._an(eq -> f);
            if a <= n1 then eq := jsonb_set(eq, array[f], 'null'::jsonb); n1 := n1 - a; else eq := jsonb_set(eq, array[f, 'n'], to_jsonb(a - n1)); n1 := 0; end if;
        end loop;
        for i in reverse jsonb_array_length(bag) - 1 .. 0 loop
            exit when n1 <= 0; continue when bag -> i ->> 'k' is distinct from k;
            a := public._an(bag -> i);
            if a <= n1 then bag := jsonb_set(bag, array[i::text], 'null'::jsonb); n1 := n1 - a; else bag := jsonb_set(bag, array[i::text, 'n'], to_jsonb(a - n1)); n1 := 0; end if;
        end loop;
    end loop;
    -- 超出格數的先拿出來，再找空位
    if jsonb_array_length(bag) > bag_n then
        select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb) into out from jsonb_array_elements(bag) with ordinality t(x, i) where t.i > bag_n and jsonb_typeof(t.x) = 'object';
        select jsonb_agg(t.x order by t.i) into bag from jsonb_array_elements(bag) with ordinality t(x, i) where t.i <= bag_n; tch := true;
    end if;
    if jsonb_array_length(box) > box_n then
        out := out || (select jsonb_agg(t.x order by t.i) from jsonb_array_elements(box) with ordinality t(x, i) where t.i > box_n);
        select jsonb_agg(t.x order by t.i) into box from jsonb_array_elements(box) with ordinality t(x, i) where t.i <= box_n; tch := true;
    end if;
    if jsonb_array_length(out) > 0 then
        while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
        for v in select t.x from jsonb_array_elements(out) with ordinality t(x, i) order by t.i loop
            select min(t.i - 1)::integer into j from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
            if j is not null then bag := jsonb_set(bag, array[j::text], v);
            elsif jsonb_array_length(box) < box_n then box := box || jsonb_build_array(v);
            else fit := false; end if;
        end loop;
    end if;
    -- 沒有任何變動時保留用戶端原本的寫法（不改寫存檔內容）
    if tch or fix - 'gold' - 'dia' <> '{}'::jsonb then d := d || jsonb_build_object('bag', bag, 'eq', eq, 'box', box, 'uid', uid); end if;
    -- 逐件比對的（裝備等）
    kg := public._gear_keep(d, p_old, c || jsonb_build_object('bag', bag_n, 'box', box_n, 'items', coalesce(c -> 'items', '{}'::jsonb) || (
        select coalesce(jsonb_object_agg(t.k, '{"sell":0}'::jsonb), '{}'::jsonb) from jsonb_object_keys(uq) t(k) where not coalesce((c -> 'items' -> t.k) ? 'sell', false))));
    d := kg -> 'd'; kg := kg - 'd';
    if (kg ->> 'full')::boolean then fit := false; end if;
    -- 少的放回去
    for k, n1, n0 in select z.k, coalesce(sum(z.n) filter (where not z.o), 0), sum(z.n) filter (where z.o) from (
            select x ->> 'k', public._an(x)::bigint, true from public._inv(p_old) x union all
            select x ->> 'k', public._an(x)::bigint, false from public._inv(d) x) z(k, n, o)
            where not uq ? z.k group by z.k having coalesce(sum(z.n) filter (where not z.o), 0) < coalesce(sum(z.n) filter (where z.o), 0) order by z.k loop
        fix := fix || jsonb_build_object(k, jsonb_build_array(n1, n0));
        res := public._bag_add(d, k, (n0 - n1)::integer, c || jsonb_build_object('bag', bag_n, 'box', box_n, 'stack', coalesce(c -> 'stack', '{}'::jsonb) || jsonb_build_object(k, (st ->> k)::integer)));
        d := res -> 'd';
        if (res ->> 'left')::integer > 0 then fit := false; end if;
    end loop;
    tch := tch or fix <> '{}'::jsonb or public._gear_dirty(kg);
    return jsonb_build_object('d', d, 'fix', fix, 'touched', tch, 'kg', kg, 'full', not fit);
end $function$;

CREATE OR REPLACE FUNCTION public._bag_add(p_d jsonb, p_k text, p_n integer, p_cfg jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public._cbt_grant(p_uid uuid, p_env text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    em text;
    pk text := (select gc.v ->> 'pet' from public.game_config gc where gc.k = 'cbt' and exists (select 1 from public.game_config d where d.k = 'pets' and d.v ? (gc.v ->> 'pet'))); -- 'pets' 裡還沒有這隻（代碼打錯、寵物還沒上線）＝當作還沒設定，不發也不標記
    r  public.cbt_roster;
    a  boolean := false; aw boolean := false; ps text[] := '{}'; bx integer := 0;
begin
    select lower(u.email) into em from auth.users u where u.id = p_uid and not coalesce(u.is_anonymous, false) and u.email is not null and u.email_confirmed_at is not null;
    if em is null then return jsonb_build_object('ok', false, 'reason', 'guest'); end if;
    if p_env not in ('prod', 'beta') then raise exception 'bad env'; end if;
    for r in select * from public.cbt_roster c where c.email = em and c.google and c.skip is null order by c.frozen_at, c.user_id for update loop
        if r.days > 0 and r.cbt_at is null and not a then
            if pk is null or pk = '' then aw := true;
            else
                insert into public.pets (user_id, env, k, src) values (p_uid, p_env, pk, 'cbt') on conflict do nothing;
                update public.cbt_roster set cbt_at = now(), cbt_to = p_uid where user_id = r.user_id;
                a := true;
            end if;
        end if;
        if r.xmas_at is null and (cardinality(r.pets) > 0 or r.boxes > 0) then
            insert into public.pets (user_id, env, k, src) select p_uid, p_env, k, 'cbt-xmas' from unnest(r.pets) k on conflict do nothing;
            if r.boxes > 0 then
                insert into public.xmas_acct as x (user_id, env, box) values (p_uid, p_env, r.boxes) on conflict (user_id, env) do update set box = x.box + excluded.box, updated_at = now();
            end if;
            update public.cbt_roster set xmas_at = now(), xmas_to = p_uid where user_id = r.user_id;
            ps := ps || r.pets; bx := bx + r.boxes;
        end if;
    end loop;
    if a or cardinality(ps) > 0 or bx > 0 then
        insert into public.audit_log (actor, action, target, detail) values (null, 'cbt_grant', p_uid, jsonb_build_object('a', a, 'pets', ps, 'boxes', bx, 'env', p_env));
    end if;
    return jsonb_build_object('ok', true, 'a', a, 'a_wait', aw and not a, 'pets', to_jsonb(ps), 'boxes', bx);
end $function$;

CREATE OR REPLACE FUNCTION public._cbt_roster_stat()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select jsonb_build_object('ok', true, 'rows', count(*),
        'a_ok', count(*) filter (where google and skip is null and days > 0),
        'b_ok', count(*) filter (where google and skip is null and (cardinality(pets) > 0 or boxes > 0)),
        'b_pets', coalesce(sum(cardinality(pets)) filter (where google and skip is null), 0), 'b_boxes', coalesce(sum(boxes) filter (where google and skip is null), 0),
        'guests', count(*) filter (where not google), 'guest_pets', count(*) filter (where not google and (cardinality(pets) > 0 or boxes > 0)),
        'skipped', count(*) filter (where skip is not null),
        'dup_email', (select count(*) from (select email from public.cbt_roster where google and skip is null group by email having count(*) > 1) d),
        'a_sent', count(*) filter (where cbt_at is not null), 'b_sent', count(*) filter (where xmas_at is not null), 'frozen_at', max(frozen_at))
      from public.cbt_roster
$function$;

CREATE OR REPLACE FUNCTION public._cbtrw_try(p_uid uuid, p_env text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r jsonb; pk text; w boolean;
begin
    if p_env is distinct from 'prod' or not public._cbtrw_live() then return false; end if;
    if not exists (select 1 from public.profiles p where p.id = p_uid and not p.banned and p.name is not null) then return false; end if;
    begin
        perform 1 from public.xmas_acct x where x.user_id = p_uid and x.env = p_env for update; -- 和開寵物箱同樣的上鎖順序（活動錢包 → 寵物）
        r := public._cbt_grant(p_uid, p_env);
        if not coalesce((r ->> 'ok')::boolean, false) then return false; end if;
        w := coalesce((r ->> 'a_wait')::boolean, false) and not exists (select 1 from public.cbt_rw x where x.user_id = p_uid and x.wait);
        if not (coalesce((r ->> 'a')::boolean, false) or jsonb_array_length(r -> 'pets') > 0 or (r ->> 'boxes')::integer > 0 or w) then return false; end if;
        if (r ->> 'a')::boolean then pk := (select gc.v ->> 'pet' from public.game_config gc where gc.k = 'cbt'); end if;
        insert into public.cbt_rw (user_id, pet, wait, pets, boxes) values (p_uid, pk, w, array(select jsonb_array_elements_text(r -> 'pets')), (r ->> 'boxes')::integer);
        return true;
    exception when others then
        begin insert into public.audit_log (actor, action, target, detail) values (null, 'cbt_grant_err', p_uid, jsonb_build_object('err', left(sqlerrm, 300))); exception when others then null; end;
        return false;
    end;
end $function$;

CREATE OR REPLACE FUNCTION public._eq_fix(p_d jsonb, p_cfg jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public._gear_keep(p_new jsonb, p_old jsonb, p_cfg jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
    d     jsonb := p_new;
    bag_n integer := coalesce((p_cfg ->> 'bag')::integer, 48);
    box_n integer := coalesce((p_cfg ->> 'box')::integer, 60);
    gk    jsonb := public._gear_keys(p_cfg);
    old   jsonb := '{}'::jsonb;  -- u → { x: 雲端的道具, at: 雲端的位置 }
    seen  jsonb := '{}'::jsonb;
    bag   jsonb;
    eq    jsonb;
    box   jsonb := '[]'::jsonb;
    v     jsonb;
    o     jsonb;
    key   text;
    u     text;
    i     integer;
    j     integer;
    miss  jsonb := '[]'::jsonb;
    dup   jsonb := '[]'::jsonb;
    fake  jsonb := '[]'::jsonb;
    attr  jsonb := '[]'::jsonb;
    nofit boolean := false;
begin
    if p_cfg is null or jsonb_typeof(d) <> 'object' or jsonb_typeof(p_old) <> 'object' then
        return jsonb_build_object('d', d, 'miss', miss, 'dup', dup, 'fake', fake, 'attr', attr, 'full', false);
    end if;
    -- 快速路徑：兩邊的裝備（識別碼、種類、強化等級）完全一樣（絕大多數的存檔）= 只是搬動位置，不用逐件比對
    if public._gear_sig(d, gk) = public._gear_sig(p_old, gk) then
        return jsonb_build_object('d', d, 'miss', miss, 'dup', dup, 'fake', fake, 'attr', attr, 'full', false);
    end if;
    select coalesce(jsonb_object_agg(z.u, z.o), '{}'::jsonb) into old from (
        select distinct on (l.x ->> 'u') l.x ->> 'u' as u, jsonb_build_object('x', l.x, 'at', l.loc || ':' || l.pos, 'n', count(*) over (partition by l.x ->> 'u')) as o
        from public._inv_loc(p_old) l
        where l.loc <> 'wh' and public._ju(l.x) is not null and gk ? (l.x ->> 'k')
        order by l.x ->> 'u', l.loc, l.pos) z;
    -- 用戶端送來的：背包、身上、暫存箱，逐件看。同一個識別碼最多留到雲端的件數（雲端本來就重複的舊資料不由這裡刪除）
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    for i in 0 .. jsonb_array_length(bag) - 1 loop
        v := bag -> i;
        continue when jsonb_typeof(v) <> 'object' or not gk ? (v ->> 'k');
        u := case when public._ju(v) is null then null else v ->> 'u' end;
        o := case when u is null then null else old -> u end;
        if o is null or o -> 'x' ->> 'k' is distinct from v ->> 'k' then fake := fake || jsonb_build_array(jsonb_build_object('x', v, 'at', 'bag:' || i)); bag := jsonb_set(bag, array[i::text], 'null'::jsonb);
        elsif coalesce((seen ->> u)::integer, 0) >= coalesce((o ->> 'n')::integer, 1) then dup := dup || jsonb_build_array(jsonb_build_object('x', v, 'at', 'bag:' || i)); bag := jsonb_set(bag, array[i::text], 'null'::jsonb);
        else
            seen := seen || jsonb_build_object(u, coalesce((seen ->> u)::integer, 0) + 1);
            if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級或新手綁定（nb，T-I09）不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') or (v ? 'lk') <> ((o -> 'x') ? 'lk') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'bag:' || i)); end if;
                bag := jsonb_set(bag, array[i::text], o -> 'x');
            end if;
        end if;
    end loop;
    eq := case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else null end;
    if eq is not null then
        for key, v in select t.kk, t.x from jsonb_each(d -> 'eq') t(kk, x) order by t.kk loop
            continue when jsonb_typeof(v) <> 'object' or not gk ? (v ->> 'k');
            u := case when public._ju(v) is null then null else v ->> 'u' end;
            o := case when u is null then null else old -> u end;
            if o is null or o -> 'x' ->> 'k' is distinct from v ->> 'k' then fake := fake || jsonb_build_array(jsonb_build_object('x', v, 'at', 'eq:' || key)); eq := jsonb_set(eq, array[key], 'null'::jsonb);
            elsif coalesce((seen ->> u)::integer, 0) >= coalesce((o ->> 'n')::integer, 1) then dup := dup || jsonb_build_array(jsonb_build_object('x', v, 'at', 'eq:' || key)); eq := jsonb_set(eq, array[key], 'null'::jsonb);
            else
                seen := seen || jsonb_build_object(u, coalesce((seen ->> u)::integer, 0) + 1);
                if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級或新手綁定（nb，T-I09）不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') or (v ? 'lk') <> ((o -> 'x') ? 'lk') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'eq:' || key)); end if;
                eq := jsonb_set(eq, array[key], o -> 'x');
            end if;
            end if;
        end loop;
    end if;
    i := 0;
    for v in select t.x from jsonb_array_elements(case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end) with ordinality t(x, n) order by t.n loop
        if jsonb_typeof(v) = 'object' and gk ? (v ->> 'k') then
            u := case when public._ju(v) is null then null else v ->> 'u' end;
            o := case when u is null then null else old -> u end;
            if o is null or o -> 'x' ->> 'k' is distinct from v ->> 'k' then fake := fake || jsonb_build_array(jsonb_build_object('x', v, 'at', 'box:' || i)); i := i + 1; continue; end if;
            if coalesce((seen ->> u)::integer, 0) >= coalesce((o ->> 'n')::integer, 1) then dup := dup || jsonb_build_array(jsonb_build_object('x', v, 'at', 'box:' || i)); i := i + 1; continue; end if;
            seen := seen || jsonb_build_object(u, coalesce((seen ->> u)::integer, 0) + 1);
            if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級或新手綁定（nb，T-I09）不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') or (v ? 'lk') <> ((o -> 'x') ? 'lk') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'box:' || i)); end if;
                v := o -> 'x';
            end if;
        end if;
        box := box || jsonb_build_array(v); i := i + 1;
    end loop;
    -- 雲端有、送來的存檔沒有的：放回去（依雲端的位置排序，結果固定）
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    for u, o in select t.k, t.v from jsonb_each(old) t(k, v) where not seen ? t.k order by t.v ->> 'at', t.k loop
        j := null;
        if o ->> 'at' like 'bag:%' then
            i := substr(o ->> 'at', 5)::integer;
            if i < jsonb_array_length(bag) and jsonb_typeof(bag -> i) = 'null' then j := i; end if;
        end if;
        if j is null then select min(t.n - 1)::integer into j from jsonb_array_elements(bag) with ordinality t(x, n) where jsonb_typeof(t.x) = 'null'; end if;
        if j is not null then
            bag := jsonb_set(bag, array[j::text], o -> 'x');
            miss := miss || jsonb_build_array(jsonb_build_object('x', o -> 'x', 'at', o ->> 'at', 'to', 'bag:' || j));
        elsif jsonb_array_length(box) < box_n then
            box := box || jsonb_build_array(o -> 'x');
            miss := miss || jsonb_build_array(jsonb_build_object('x', o -> 'x', 'at', o ->> 'at', 'to', 'box:' || (jsonb_array_length(box) - 1)));
        else
            nofit := true;
            miss := miss || jsonb_build_array(jsonb_build_object('x', o -> 'x', 'at', o ->> 'at', 'to', null));
        end if;
    end loop;
    if jsonb_array_length(miss) + jsonb_array_length(dup) + jsonb_array_length(fake) + jsonb_array_length(attr) > 0 then
        d := d || jsonb_build_object('bag', bag, 'box', box) || case when eq is not null then jsonb_build_object('eq', eq) else '{}'::jsonb end;
    end if;
    return jsonb_build_object('d', d, 'miss', miss, 'dup', dup, 'fake', fake, 'attr', attr, 'full', nofit);
end $function$;

CREATE OR REPLACE FUNCTION public._mail_give_loot(p_d jsonb, p_items jsonb, p_cfg jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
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
            d := d || jsonb_build_object('bag', jsonb_set(bag, array[i::text], jsonb_build_object('u', (e ->> 'u')::integer, 'k', e ->> 'k')
                || case when jsonb_typeof(e -> 'e') = 'number' and (e ->> 'e')::numeric > 0 then jsonb_build_object('e', least(15, floor((e ->> 'e')::numeric)::integer)) else '{}'::jsonb end), -- 擺攤返還：強化等級照舊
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
end $function$;

CREATE OR REPLACE FUNCTION public._pet_view(p_uid uuid, p_env text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select jsonb_build_object('own', coalesce((select jsonb_object_agg(t.k, t.n) from public.pets t where t.user_id = p_uid and t.env = p_env), '{}'::jsonb),
        'use', (select u.k from public.pet_use u where u.user_id = p_uid and u.env = p_env),
        'def', coalesce((select gc.v from public.game_config gc where gc.k = 'pets'), '{}'::jsonb),
        'tok', coalesce((select public._pet_tok(p_env, p.name, u.k) from public.pet_use u join public.pets t on t.user_id = u.user_id and t.env = u.env and t.k = u.k join public.profiles p on p.id = u.user_id where u.user_id = p_uid and u.env = p_env), ''))
$function$;

CREATE OR REPLACE FUNCTION public._season_scope()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    wipe text[] := array[
        -- 角色與資產
        'saves', 'save_backups', 'mails', 'stall_sales', 'stall_items', 'stalls', 'soul_bank', 'soul_tdia', 'tf_unlocks', 'awaken_state', 'awaken_log',
        'dyes', 'title_owned', 'title_worn', 'pets', 'pet_use', 'hunt_acct', 'hunt_day', 'hunt_runs', 'nbpack_credit', 'nbpack_log', 'quest_log', 'job_reach',
        'wb_tchest', 'wb_memo', 'xmas_acct', 'xmas_tree', 'xmas_boss_log', 'xmas_rank_state', 'xmas_rank_final', 'soul_pity', 'legend_events', 'recall_comps', 'recall_items', 'recall_cases',
        -- 場次、紀錄、排名
        'runs', 'run_firsts', 'clear_records', 'dg_sfirst', 'rank_board', 'rank_hist', 'rank_rec', 'rank_meta', 'job_rank', 'job_rank_meta',
        'raid_invites', 'raid_members', 'raid_rooms', 'raid_week', 'wb_joins', 'wb_rewards', 'wb_events', 'world_bc',
        'pvp_replays', 'pvp_battles', 'pvp_day', 'pvp_wk', 'pvp_ladder', 'pvp_week_rw', 'pvp_weeks',
        -- 社交關係與連線狀態
        'friends', 'friend_reqs', 'friend_rl', 'peek_rl', 'pvp_rl', 'play_seats', 'handoffs', 'voice_rooms',
        -- 由遊戲資料衍生的紀錄（留著會和新世代的資產對不上；分析用的完整內容在備份裡）
        'asset_log', 'asset_flags', 'save_anoms', 'bless_log', 'tf_log', 'soul_ops', 'soul_retire_log', 'title_log', 'mcard_log', 'xmas_log', 'wb_chest_log',
        'run_obs', 'play_day', 'econ_daily',
        'dia_log', -- 鑽石逐筆紀錄（P0-19）
        -- ── 正式開服優化：各開發線的新資料表各自加在自己的標記下面（每行結尾加逗號）
        --
        -- @wipe:asset（asset 開發線的新資料表加在這行下面）
        --
        -- @wipe:act（act 開發線的新資料表加在這行下面）
        'act_weeks', 'act_week', 'act_log',
        --
        -- @wipe:vwheel（vwheel 開發線的新資料表加在這行下面）
        'vw_ops',
        --
        -- @wipe:trade（trade 開發線的新資料表加在這行下面）
        'trades',
        --
        -- @wipe:raidsrv（raidsrv 開發線的新資料表加在這行下面）
        --
        -- @wipe:retain（retain 開發線的新資料表加在這行下面）
        'run_arc', 'res_log', 'res_day', 'res_sum', 'retain_log', -- 場次封存、逐人每日收支、每日依來源彙總、保留與容量紀錄（P0-19）
        --
        -- @wipe:cbtrw（cbtrw 開發線的新資料表加在這行下面）
        'cbt_rw', -- 封測獎勵的領取通知（P0-18）；「發過了沒有」記在保留的 cbt_roster，重置不會讓人再領一次
        --
        'econ_snap'];
    keep text[] := array[
        'profiles', 'role_grants', 'chat_bans', 'voice_bans', 'voice_ids', 'voice_reports', 'chat_keys', 'bug_reports', 'bug_shots', 'banned_words',
        'game_config', 'config_log', 'audit_log', 'mail_batches', 'restarts', 'ops_backups', 'ops_events', 'ops_keys', 'pvp_keys', 'wb_keys', 'raid_keys', 'enh_items',
        'seen_day', 'cbt_roster', 'cbt_rec']; -- cbt_rec：個人封測冒險紀錄的最終版（T-FIN），刪檔後玩家仍然看得到
    al text[];
begin
    select coalesce(array_agg(c.relname::text order by c.relname), '{}') into al from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p');
    return jsonb_build_object('wipe', to_jsonb(wipe), 'keep', to_jsonb(keep),
        'unknown', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(al) x where x <> all (wipe) and x <> all (keep) and x not like 'bak\_%'), -- bak_ 開頭＝歷次發布留下的備份表，一律保留
        'gone', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe || keep) x where x <> all (al)),
        'both', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe) x where x = any (keep)));
end $function$;

CREATE OR REPLACE FUNCTION public._tr_give(p_d jsonb, p_inst jsonb, p_stk jsonb, p_dia numeric, p_c jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
    d     jsonb := p_d;
    bag   jsonb := case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end;
    bag_n integer := coalesce((p_c ->> 'bag')::integer, 48);
    nu    integer := case when jsonb_typeof(p_d -> 'uid') = 'number' then floor((p_d ->> 'uid')::numeric)::integer else 0 end;
    v     jsonb;
    i     integer;
    kk    text;
    n     integer;
    r     jsonb;
    us    jsonb := '[]'::jsonb;
begin
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    -- 配號要比這份存檔裡任何道具的識別碼都大（計數器落後時也不會和現有的道具撞號）
    nu := greatest(nu, coalesce((select max(public._ju(l.x)) from public._inv_loc(p_d) l), 0));
    for v in select t.x from jsonb_array_elements(p_inst) with ordinality t(x, i) order by t.i loop
        select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
        if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        nu := nu + 1; us := us || to_jsonb(nu);
        bag := jsonb_set(bag, array[i::text], (v - 'u' - 'lk') || jsonb_build_object('u', nu));
    end loop;
    d := d || jsonb_build_object('bag', bag, 'uid', nu);
    for kk, n in select t.key, (t.value #>> '{}')::integer from jsonb_each(p_stk) t order by t.key loop
        r := public._bag_add(d, kk, n, p_c || '{"box": 0}'::jsonb);
        if coalesce((r ->> 'left')::integer, 0) > 0 or coalesce((r ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := r -> 'd';
    end loop;
    if p_dia > 0 then d := d || jsonb_build_object('dia', (case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric else 0 end) + p_dia); end if;
    if jsonb_array_length(p_inst) > 0 or p_stk <> '{}'::jsonb then d := d || jsonb_build_object('bagNew', true); end if;
    return jsonb_build_object('ok', true, 'd', d, 'us', us);
end $function$;

CREATE OR REPLACE FUNCTION public.awaken_claim(p_run uuid, p_t integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._aw_cfg();
    env text := coalesce(public._client() ->> 'ch', 'prod');
    r   public.runs;
    l   public.awaken_log;
    el  integer;
    bc  bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._aw_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into l from public.awaken_log where run = p_run and user_id = uid and kind = 'fate' for update;
    if not found then
        perform public._flag(uid, 'aw_forge', 2, public._today(), jsonb_build_object('run', p_run)); -- 沒有資格的場次要求登記覺醒：正常的用戶端不會發生
        return jsonb_build_object('ok', false, 'reason', 'none');
    end if;
    if l.claimed_at is not null then return jsonb_build_object('ok', true, 'bc', null); end if; -- 重送：不重複廣播
    if exists (select 1 from public.legend_events e where e.run = p_run and e.status = 'fired') then return jsonb_build_object('ok', false, 'reason', 'used'); end if; -- 這一場已經有 GM 指定的傳奇變身：一場最多一次
    select * into r from public.runs where id = p_run and user_id = uid;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'late'); end if;
    el := floor(extract(epoch from now() - r.started_at))::integer;
    if el < greatest(coalesce((c ->> 'min')::integer, 40), 0) - 2 then return jsonb_build_object('ok', false, 'reason', 'early'); end if;
    if public._aw_today(env) >= coalesce((c ->> 'day')::integer, 5) then return jsonb_build_object('ok', false, 'reason', 'cap'); end if;
    update public.awaken_log set claimed_at = now(), t = least(greatest(coalesce(p_t, 0), 0), el + 5) where run = p_run;
    update public.awaken_state set last_at = now() where user_id = uid;
    -- 正式站只有一般玩家上廣播（GM 與測試帳號不上）；Beta 站的測試玩家與 GM 也上（Beta 的廣播只有 Beta 看得到）
    if p.role = 'player' or env = 'beta' then
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data)
                values (env, 'aw', 'aw:' || p_run::text, uid, jsonb_build_object('n', coalesce(p.name, '勇者'), 'dg', r.dungeon, 'df', r.diff, 'f', l.form, 's', coalesce((c ->> 'secs')::integer, 90), 'r', p_run::text))
                on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    return jsonb_build_object('ok', true, 'bc', bc);
end $function$;

CREATE OR REPLACE FUNCTION public.cbtrw_sync()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare uid uuid := auth.uid(); p public.profiles; env0 text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    env0 := public._hunt_env(p.role);
    if env0 = 'beta' then
        if not public._hunt_mode((select gc.v from public.game_config gc where gc.k = 'cbtrw'), 'on', p.role, 'beta') then return jsonb_build_object('ok', true, 'on', false); end if;
        return jsonb_build_object('ok', true, 'on', true, 'demo', true, 'list', '[{"id":0,"pet":null,"wait":true,"pets":["xp_ginger","xp_snow"],"boxes":2}]'::jsonb);
    end if;
    if not public._cbtrw_live() then return jsonb_build_object('ok', true, 'on', false); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    perform public._cbtrw_try(uid, env0);
    return jsonb_build_object('ok', true, 'on', true, 'list', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'pet', x.pet, 'wait', x.wait, 'pets', to_jsonb(x.pets), 'boxes', x.boxes) order by x.id)
        from public.cbt_rw x where x.user_id = uid and x.seen_at is null), '[]'::jsonb));
end $function$;

CREATE OR REPLACE FUNCTION public.char_view(p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid uuid := auth.uid();
    me  public.profiles;
    p   public.profiles;
    d   jsonb;
    c   jsonb := public._cfg();
    j   jsonb;
    ev  text := public._soul_env();
    cl  text;
    eq  jsonb := '{}'::jsonb;
    sl  text;
    o   jsonb;
    sp  text;
    jb  jsonb := '{}'::jsonb;
    jk  text;
    jr  jsonb;
    x   jsonb;
    rk  jsonb;
    lc  jsonb := (select g.v from public.game_config g where g.k = 'loot');
    pc  jsonb := (select g.v from public.game_config g where g.k = 'peek');
    k   integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into me from public.profiles where id = uid;
    if not found or me.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    -- 開放範圍（game_config 'peek'：{"on": {"prod": "all"|"tester"|"off", "beta": …}}）；沒有設定＝只有 Beta 站的測試員（公開前）
    if not coalesce(case pc -> 'on' ->> ev when 'all' then true when 'tester' then me.role in ('tester', 'gm') when 'off' then false end,
                    ev = 'beta' and me.role in ('tester', 'gm')) then
        return jsonb_build_object('ok', false, 'reason', 'off');
    end if;
    -- 頻率上限：每個帳號每分鐘 rl 次（預設 20；用戶端同一位 60 秒內不重查，正常點開遠低於此）。超過回傳 slow，不查詢
    insert into public.peek_rl as r (user_id, w, n) values (uid, now(), 1)
        on conflict (user_id) do update set
            w = case when r.w <= now() - interval '1 minute' then now() else r.w end,
            n = case when r.w <= now() - interval '1 minute' then 1 else r.n + 1 end
        returning r.n into k;
    if k > (case when jsonb_typeof(pc -> 'rl') = 'number' then greatest((pc ->> 'rl')::numeric, 1) else 20 end) then return jsonb_build_object('ok', false, 'reason', 'slow'); end if;
    if coalesce(p_name, '') = '' or char_length(p_name) > 20 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into p from public.profiles where lower(name) = lower(p_name);
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select s.data into d from public.saves s where s.user_id = p.id;
    if jsonb_typeof(d) <> 'object' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    j := coalesce(c -> 'job', lc -> 'job');
    cl := case when coalesce(d ->> 'cls', '') ~ '^[a-z_]{1,16}$' then d ->> 'cls' else 'knight' end;
    -- 穿戴中的裝備：固定的 10 格，每格 [道具代碼, 強化等級]
    if jsonb_typeof(d -> 'eq') = 'object' then
        foreach sl in array array['head', 'body', 'belt', 'legs', 'foot', 'neck', 'weapon', 'hand', 'ring1', 'ring2'] loop
            o := d -> 'eq' -> sl;
            continue when jsonb_typeof(o) <> 'object' or coalesce(o ->> 'k', '') !~ '^[a-z0-9_]{1,24}$';
            eq := eq || jsonb_build_object(sl, jsonb_build_array(o ->> 'k',
                case when jsonb_typeof(o -> 'e') = 'number' then least(greatest(floor((o ->> 'e')::numeric)::integer, 0), 20) else 0 end));
        end loop;
    end if;
    -- 各職業的 JOB 等級（玩過的才列：等級 > 1 或目前的職業）：{ 職業: [等級, 滿級 1/0] }
    if j is not null and jsonb_typeof(d -> 'job') = 'object' then
        for jk, jr in select t.k, t.x from jsonb_each(d -> 'job') t(k, x) loop
            continue when not coalesce(j -> 'nodes' ? jk, false) or jsonb_typeof(jr) <> 'object';
            x := public._job_lvxp(jr, public._job_j(j, jk));
            continue when (x ->> 'lv')::integer <= 1 and jk <> cl;
            jb := jb || jsonb_build_object(jk, jsonb_build_array((x ->> 'lv')::integer,
                case when (x ->> 'lv')::integer >= coalesce((public._job_j(j, jk) ->> 'max')::integer, 50) then 1 else 0 end));
        end loop;
    end if;
    -- 魂魄：選擇的出征魂魄要是這一站收服的
    sp := case when jsonb_typeof(d -> 'set') = 'object' then d -> 'set' ->> 'soul' end;
    if coalesce(sp, '') !~ '^[a-z0-9_]{1,16}$' or not exists (select 1 from public.tf_unlocks u where u.user_id = p.id and u.form = sp and u.env = ev) then sp := null; end if;
    -- 勇者榜名次（一般玩家才有）
    select coalesce(jsonb_object_agg(r.b, r.rk), '{}'::jsonb) into rk from public.rank_board r
        where r.user_id = p.id and r.gen = (select m.gen from public.rank_meta m where m.id = 1);
    return jsonb_build_object('ok', true, 'n', p.name, 'c', cl, 'g', case when p.role = 'gm' then 1 else 0 end,
        'sk', case when p.role = 'gm' and d ->> 'skin' = 'royal' and cl = 'knight' then 'royal' else '' end,
        'dy', public._dye_code(p.id, ev, cl), -- 角色染色（T-DYE）：這一站、目前職業的配色代碼
        'eq', eq, 'job', jb, 'soul', sp,
        'sn', (select count(*) from public.tf_unlocks u where u.user_id = p.id and u.env = ev),
        'rk', rk,
        'clr', coalesce((select jsonb_object_agg(f.dungeon, f.df) from (select r.dungeon, max(r.diff) as df from public.run_firsts r where r.user_id = p.id group by r.dungeon) f), '{}'::jsonb),
        'fast', coalesce((select jsonb_agg(jsonb_build_array(t.dungeon, t.diff, t.secs) order by t.dungeon, t.diff) from (
            select distinct on (r.dungeon, r.diff) r.dungeon, r.diff, r.secs, r.user_id
            from public.clear_records r join public.profiles q on q.id = r.user_id
            where q.role = 'player' and not q.banned and r.sv
              and r.pv = case when (lc -> 'dg' -> r.dungeon) ? 'p2' then 2 else 0 end
              and r.secs >= public._clear_min(lc, r.dungeon, r.diff, r.pv)
              and exists (select 1 from public.run_firsts f where f.user_id = r.user_id and f.dungeon = r.dungeon and f.diff = r.diff)
              and exists (select 1 from public.clear_records m where m.user_id = p.id and m.dungeon = r.dungeon and m.diff = r.diff)
            order by r.dungeon, r.diff, r.secs, r.at) t where t.user_id = p.id), '[]'::jsonb));
end $function$;

CREATE OR REPLACE FUNCTION public.chat_key(p_pub text, p_nid text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._chat_env();
    c   jsonb := coalesce((select g.v from public.game_config g where g.k = 'chat'), '{}'::jsonb);
    rl  jsonb;
    b   timestamptz;
    l0  timestamptz;
    nh  integer;
    vd  text;
    ttl integer;
    kd  text;
    ex  timestamptz;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p.name, '') = '' then return jsonb_build_object('ok', false, 'reason', 'noname'); end if;
    if ev = 'beta' and p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('chat', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- v1.18.2：聊天暫停、停機維護、緊急維護（拿不到新的聊天金鑰）
    if coalesce(p_nid, '') !~ '^[a-z0-9]{1,16}$' or not public._chat_pub_ok(p_pub) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    b := public._chat_ban(uid);
    perform pg_advisory_xact_lock(hashtextextended('chatkey:' || uid::text, 0)); -- 同一個帳號同時登記兩次時排隊，限速才準
    rl := case when jsonb_typeof(c -> 'rl') = 'array' then c -> 'rl' else '[2, 40]'::jsonb end;
    select max(k.at), count(*) into l0, nh from public.chat_keys k where k.user_id = uid and k.at > now() - interval '1 hour';
    if l0 > now() - make_interval(secs => (rl ->> 0)::numeric) then return jsonb_build_object('ok', false, 'reason', 'slow'); end if;
    if nh >= (rl ->> 1)::integer then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    if exists (select 1 from public.chat_keys k where k.env = ev and k.nid = p_nid and k.exp > now() and k.user_id <> uid) then return jsonb_build_object('ok', false, 'reason', 'nid'); end if;
    insert into public.voice_ids (user_id, vid) values (uid, 'v' || left(md5(uid::text || ':' || clock_timestamp()::text || ':' || random()::text), 15)) on conflict (user_id) do nothing;
    select i.vid into vd from public.voice_ids i where i.user_id = uid;
    ttl := greatest(600, least(coalesce((c ->> 'ttl')::integer, 10800), 86400));
    kd := 'k' || left(md5(uid::text || ':' || p_pub || ':' || clock_timestamp()::text || ':' || random()::text), 15);
    ex := now() + make_interval(secs => ttl);
    insert into public.chat_keys (kid, user_id, env, nid, pub, exp) values (kd, uid, ev, p_nid, p_pub, ex);
    delete from public.chat_keys k where k.exp < now() - interval '3 days'; -- 順便清掉過期 3 天以上的（檢舉只能附 3 天內的訊息）
    return jsonb_build_object('ok', true, 'kid', kd, 'vid', vd, 'n', p.name, 'g', case when p.role = 'gm' then 1 else 0 end,
        'm', case when b is null then 0 when b = 'infinity'::timestamptz then -1 else floor(extract(epoch from b) * 1000)::bigint end,
        'exp', floor(extract(epoch from ex) * 1000)::bigint, 'now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint);
end $function$;

CREATE OR REPLACE FUNCTION public.chat_who(p_kids jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select case when auth.uid() is null or jsonb_typeof(p_kids) <> 'array' or jsonb_array_length(p_kids) > 24 then '[]'::jsonb
        else coalesce((select jsonb_agg((
                select jsonb_build_object('k', k.kid, 'v', i.vid, 'n', p.name, 'g', case when p.role = 'gm' then 1 else 0 end,
                    'm', case when public._chat_ban(k.user_id) is null and (p.role = 'gm' or not public._ops_off('chat')) then 0 else 1 end, 'p', k.pub, 'i', k.nid, -- v1.18.2：聊天暫停中，GM 以外的人都當成禁言（用戶端不顯示）
                    'x', floor(extract(epoch from k.exp) * 1000)::bigint)
                from public.chat_keys k join public.profiles p on p.id = k.user_id join public.voice_ids i on i.user_id = k.user_id
                where jsonb_typeof(x) = 'string' and k.kid = x #>> '{}' and k.env = public._chat_env() and k.exp > now()
                  and not p.banned and coalesce(p.name, '') <> ''
            ) order by o) from jsonb_array_elements(p_kids) with ordinality t(x, o)), '[]'::jsonb) end
$function$;

CREATE OR REPLACE FUNCTION public.friend_list()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid uuid := auth.uid();
    g   jsonb := public._fr_gate(uid);
    c   jsonb := public._fr_cfg();
    ev  text := public._chat_env();
    ex  interval;
    bl  jsonb;
begin
    if g is not null then return g; end if;
    ex := make_interval(days => public._fr_num(c, 'exp', 14));
    select case when jsonb_typeof(s.data -> 'set' -> 'blk') = 'array' then s.data -> 'set' -> 'blk' end into bl from public.saves s where s.user_id = uid;
    bl := coalesce(bl, '[]'::jsonb);
    return jsonb_build_object('ok', true, 'max', public._fr_num(c, 'max', 50),
        'me', (select i.vid from public.voice_ids i where i.user_id = uid),
        'fr', coalesce((select jsonb_agg(jsonb_build_array(i.vid, p.name, coalesce(sv.cl, 'knight'), coalesce(sv.lv, 1),
                    floor(extract(epoch from date_trunc('minute', greatest(p.last_seen, (select max(k.at) from public.chat_keys k where k.user_id = f.fid and k.env = ev)))) * 1000)::bigint)
                order by p.name)
            from public.friends f join public.profiles p on p.id = f.fid join public.voice_ids i on i.user_id = f.fid
            left join lateral (select case when coalesce(s.data ->> 'cls', '') ~ '^[a-z_]{1,16}$' then s.data ->> 'cls' end as cl,
                    case when jsonb_typeof(s.data -> 'job' -> (s.data ->> 'cls') -> 'lv') = 'number' then least(greatest(floor((s.data -> 'job' -> (s.data ->> 'cls') ->> 'lv')::numeric)::integer, 1), 99) end as lv
                from public.saves s where s.user_id = f.fid) sv on true
            where f.env = ev and f.user_id = uid and not p.banned and coalesce(p.name, '') <> ''), '[]'::jsonb),
        'inc', coalesce((select jsonb_agg(jsonb_build_array(i.vid, p.name, coalesce(sv.cl, 'knight'), coalesce(sv.lv, 1), floor(extract(epoch from r.at) * 1000)::bigint) order by r.at desc)
            from public.friend_reqs r join public.profiles p on p.id = r.from_uid join public.voice_ids i on i.user_id = r.from_uid
            left join lateral (select case when coalesce(s.data ->> 'cls', '') ~ '^[a-z_]{1,16}$' then s.data ->> 'cls' end as cl,
                    case when jsonb_typeof(s.data -> 'job' -> (s.data ->> 'cls') -> 'lv') = 'number' then least(greatest(floor((s.data -> 'job' -> (s.data ->> 'cls') ->> 'lv')::numeric)::integer, 1), 99) end as lv
                from public.saves s where s.user_id = r.from_uid) sv on true
            where r.env = ev and r.to_uid = uid and r.st = 'p' and r.at > now() - ex and not p.banned and coalesce(p.name, '') <> ''
              and not exists (select 1 from jsonb_array_elements(bl) e where jsonb_typeof(e) = 'array' and e ->> 0 = i.vid)), '[]'::jsonb),
        'out', coalesce((select jsonb_agg(jsonb_build_array(i.vid, p.name, floor(extract(epoch from r.at) * 1000)::bigint) order by r.at desc)
            from public.friend_reqs r join public.profiles p on p.id = r.to_uid join public.voice_ids i on i.user_id = r.to_uid
            where r.env = ev and r.from_uid = uid and r.st = 'p' and r.at > now() - ex and not p.banned and coalesce(p.name, '') <> ''), '[]'::jsonb));
end $function$;

CREATE OR REPLACE FUNCTION public.gm_recall_return(p_id bigint, p_items bigint[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    gm   uuid := auth.uid();
    c    jsonb := public._cfg();
    rc   public.recall_cases;
    usr  uuid;
    it   public.recall_items;
    d    jsonb;
    rv   integer;
    bag  jsonb;
    box  jsonb;
    nu   integer;
    bi   integer;
    j    integer;
    v    jsonb;
    logs jsonb;
    n_ok integer := 0;
    n_fl integer := 0;
    n_rv integer := 0;
    n_kp integer := 0;
    cp   public.recall_comps;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into rc from public.recall_cases where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if rc.state <> 'done' then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    if not public._recall_gate(p_id) then return jsonb_build_object('ok', false, 'reason', 'gate'); end if;
    for usr in select distinct ri.user_id from public.recall_items ri where ri.case_id = p_id and ri.state = 'recalled' and (p_items is null or ri.id = any(p_items)) order by 1 loop
        select s.data, s.rev into d, rv from public.saves s where s.user_id = usr for update;
        continue when not found;
        bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
        while jsonb_array_length(bag) < coalesce((c ->> 'bag')::integer, 48) loop bag := bag || 'null'::jsonb; end loop;
        box := case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end;
        nu := case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end;
        logs := '[]'::jsonb;
        for it in select * from public.recall_items ri where ri.case_id = p_id and ri.user_id = usr and ri.state = 'recalled' and (p_items is null or ri.id = any(p_items)) order by ri.id for update loop
            -- 一列可能是好幾件（未領郵件／未結算場次裡的同一種裝備）；全部放得下才返還這一列
            if (select count(*) from jsonb_array_elements(bag) t(x) where jsonb_typeof(t.x) = 'null') + greatest(coalesce((c ->> 'box')::integer, 60) - jsonb_array_length(box), 0) < it.n then n_fl := n_fl + it.n; continue; end if;
            for j in 1 .. it.n loop
                nu := nu + 1;
                v := jsonb_build_object('u', nu, 'k', it.k) || case when it.u is not null and it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end;
                select min(t.i - 1)::integer into bi from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
                if bi is not null then bag := jsonb_set(bag, array[bi::text], v); else box := box || jsonb_build_array(v); end if;
                logs := logs || jsonb_build_array(jsonb_build_object('ev', 'return', 'k', it.k, 'u', nu, 'e', case when it.u is not null then it.e else 0 end, 'ref', jsonb_build_object('case', p_id, 'old_u', it.u, 'item', it.id)));
            end loop;
            update public.recall_items ri set state = 'returned', ret_by = gm, ret_at = now(), ret_u = nu where ri.id = it.id;
            n_ok := n_ok + it.n;
        end loop;
        if jsonb_array_length(logs) > 0 then
            perform public._backup_save(usr, 'recall_return');
            update public.saves s set data = d || jsonb_build_object('bag', bag, 'box', box, 'uid', nu, 'bagNew', true), rev = rv + 1, updated_at = now() where s.user_id = usr;
            perform public._alog(usr, logs);
            -- 這位玩家在這個案件已經沒有「已回收」的裝備：補償信還沒領就收回
            if not exists (select 1 from public.recall_items ri where ri.case_id = p_id and ri.user_id = usr and ri.state = 'recalled') then
                select * into cp from public.recall_comps rq where rq.case_id = p_id and rq.user_id = usr and rq.revoked_at is null for update;
                if found then
                    update public.mails m set deleted_at = now() where m.id = cp.mail_id and m.claimed_at is null and m.deleted_at is null;
                    if found then update public.recall_comps rq set revoked_at = now() where rq.case_id = p_id and rq.user_id = usr; n_rv := n_rv + 1; else n_kp := n_kp + 1; end if;
                end if;
            else
                -- 只返還一部分：補償信還沒領的話，把內容改成「還沒返還的那幾件」的補償，避免裝備拿回去了補償也照領
                select * into cp from public.recall_comps rq where rq.case_id = p_id and rq.user_id = usr and rq.revoked_at is null for update;
                if found then
                    select public._comp_items(sum(coalesce((ri.comp ->> 'dia')::numeric, 0)), sum(coalesce((ri.comp ->> 'gold')::numeric, 0)), sum(coalesce((ri.comp ->> 'stone')::numeric, 0))) into v
                        from public.recall_items ri where ri.case_id = p_id and ri.user_id = usr and ri.state = 'recalled';
                    update public.mails m set items = v where m.id = cp.mail_id and m.claimed_at is null and m.deleted_at is null;
                    if found then update public.recall_comps rq set items = v where rq.case_id = p_id and rq.user_id = usr; else n_kp := n_kp + 1; end if;
                end if;
            end if;
        end if;
    end loop;
    if n_ok = 0 and n_fl = 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    insert into public.audit_log (actor, action, detail) values (gm, 'recall_return', jsonb_build_object('case', p_id, 'items', to_jsonb(p_items), 'returned', n_ok, 'full', n_fl, 'revoked', n_rv, 'kept', n_kp));
    perform public._econ(gm, jsonb_build_object('return_n', n_ok));
    return jsonb_build_object('ok', true, 'returned', n_ok, 'full', n_fl, 'revoked', n_rv, 'kept', n_kp);
end $function$;

CREATE OR REPLACE FUNCTION public.legend_fire(p_run uuid, p_t integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    e   public.legend_events;
    bc  bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into e from public.legend_events where run = p_run and user_id = uid and status = 'pending' for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select * into r from public.runs where id = p_run and user_id = uid;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'late'); end if;
    if exists (select 1 from public.awaken_log l where l.run = p_run and l.claimed_at is not null) then return jsonb_build_object('ok', false, 'reason', 'used'); end if;
    update public.legend_events set status = 'fired', fired_at = now(), t = least(greatest(coalesce(p_t, 0), 0), floor(extract(epoch from now() - r.started_at))::integer + 5) where id = e.id;
    select * into p from public.profiles where id = uid;
    -- 廣播：GM 指定要廣播才發。正式站只有一般玩家上廣播（GM 與測試帳號不上），Beta 都上
    if e.bc and (p.role = 'player' or e.env = 'beta') then
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data)
                values (e.env, 'aw', 'aw:' || p_run::text, uid, jsonb_build_object('n', coalesce(p.name, '勇者'), 'dg', r.dungeon, 'df', r.diff, 'f', e.form, 's', e.secs, 'r', p_run::text, 'm', e.mode)) -- m：觸發情境（now 受到召喚｜fate 絕境），只決定廣播文字；事件來源留在 legend_events 與 audit_log，不寫進廣播
                on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    return jsonb_build_object('ok', true, 'bc', bc);
end $function$;

CREATE OR REPLACE FUNCTION public.nbpack_claim(p_stage integer, p_pick text, p_rev integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    c     jsonb := public._cfg();
    nc    jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'nbpack'), '{}'::jsonb);
    sd    jsonb;
    d     jsonb;
    rv    integer;
    lv    integer;
    lft   jsonb;
    it    jsonb;
    k     text;
    n     integer;
    dd    integer;
    res   jsonb;
    give  jsonb := '[]'::jsonb;
    items jsonb := '[]'::jsonb;
    ded   jsonb := '{}'::jsonb;
    us    jsonb := '[]'::jsonb;
    alog  jsonb := '[]'::jsonb;
    econ  jsonb;
    got   jsonb;
    i     integer;
    sim   jsonb;
    free  integer;
    used  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('quest', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if c is null or not public._nbpack_on(uid, p.role, nc) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    sd := nc -> 'st' -> (p_stage::text);
    if p_stage is null or jsonb_typeof(sd) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'nostage'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select g.got into got from public.nbpack_log g where g.user_id = uid and g.stage = p_stage;
    if found then return jsonb_build_object('ok', false, 'reason', 'done', 'got', got); end if;
    lv := public._nbpack_lv(d);
    if lv < p_stage then return jsonb_build_object('ok', false, 'reason', 'lv', 'lv', lv); end if;
    -- 自選：候選清單內、而且是真的裝備；沒有自選的階段不接受 p_pick
    if jsonb_typeof(sd -> 'pick') = 'array' then
        if p_pick is null or not (sd -> 'pick') ? p_pick or not (c -> 'items' -> p_pick) ? 'sell' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    elsif p_pick is not null then return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    -- 抵扣（舊額度從低階開始用掉）
    lft := public._nbpack_left(uid);
    for it in select t.x from jsonb_array_elements(case when jsonb_typeof(sd -> 'give') = 'array' then sd -> 'give' else '[]'::jsonb end) with ordinality t(x, o) order by t.o loop
        k := it ->> 0; n := greatest(coalesce((it ->> 1)::integer, 0), 0);
        continue when k is null or n <= 0 or not ((c -> 'items') ? k or (c -> 'stack') ? k);
        dd := least(n, coalesce((lft ->> k)::integer, 0));
        if dd > 0 then ded := ded || jsonb_build_object(k, dd); lft := lft || jsonb_build_object(k, (lft ->> k)::integer - dd); n := n - dd; end if;
        if n > 0 then give := give || jsonb_build_array(jsonb_build_array(k, n)); end if;
    end loop;
    if jsonb_typeof(sd -> 'pick') = 'array' then give := give || jsonb_build_array(jsonb_build_array(p_pick, 1)); end if;
    -- 背包：照順序放（先補同類堆疊、再用空格），任何一樣放不下就整份不發，回傳需要幾格
    sim := d;
    for it in select t.x from jsonb_array_elements(give) t(x) loop
        res := public._bag_add(sim, it ->> 0, (it ->> 1)::integer, c || '{"box":0}'::jsonb);
        if (res ->> 'left')::integer > 0 then
            select count(*) into free from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) t(x) where jsonb_typeof(t.x) <> 'object';
            free := free + greatest(coalesce((c ->> 'bag')::integer, 48) - jsonb_array_length(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end), 0);
            sim := d;
            for i in 0 .. jsonb_array_length(give) - 1 loop sim := public._bag_add(sim, give -> i ->> 0, (give -> i ->> 1)::integer, c || '{"box":0,"bag":120}'::jsonb) -> 'd'; end loop;
            select count(*) into used from jsonb_array_elements(sim -> 'bag') t(x) where jsonb_typeof(t.x) = 'object';
            select used - count(*) into used from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) t(x) where jsonb_typeof(t.x) = 'object';
            return jsonb_build_object('ok', false, 'reason', 'full', 'need', used, 'free', free);
        end if;
        sim := res -> 'd';
        if (c -> 'items' -> (it ->> 0)) ? 'sell' then -- 裝備：一次一件，識別碼就是剛配出來的 uid；寫上新手綁定
            select (t.o - 1)::integer into i from jsonb_array_elements(sim -> 'bag') with ordinality t(x, o) where t.x ->> 'u' = sim ->> 'uid' and t.x ->> 'k' = it ->> 0 limit 1;
            sim := jsonb_set(sim, array['bag', i::text, 'nb'], '1'::jsonb);
            us := us || jsonb_build_array((sim ->> 'uid')::integer);
            alog := alog || jsonb_build_array(jsonb_build_object('k', it ->> 0, 'ev', 'nbpack', 'u', (sim ->> 'uid')::integer, 'ref', jsonb_build_object('stage', p_stage)));
        end if;
        if it ->> 0 in ('stone', 'bstone') then sim := public._mat_set(sim, it ->> 0, public._mat_b(sim, it ->> 0) + (it ->> 1)::integer); end if; -- P0-12H：禮包的強化材料是綁定的
        items := items || jsonb_build_array(it);
    end loop;
    d := sim || jsonb_build_object('bagNew', true);
    got := jsonb_build_object('items', items, 'u', us, 'ded', ded);
    insert into public.nbpack_log (user_id, stage, env, lv, pick, got) values (uid, p_stage, coalesce(public._client() ->> 'ch', 'prod'), lv, case when jsonb_typeof(sd -> 'pick') = 'array' then p_pick end, got);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, alog);
    econ := jsonb_build_object('nbpack|' || p_stage, 1);
    for it in select t.x from jsonb_array_elements(items) t(x) loop
        econ := econ || jsonb_build_object(case when it ->> 0 = 'stone' then 'stone_in|nbpack' else 'nbpack_out:' || (it ->> 0) end, (it ->> 1)::integer);
    end loop;
    perform public._econ(uid, econ);
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'stage', p_stage, 'got', got);
end $function$;

CREATE OR REPLACE FUNCTION public.pet_show_ok(p_q jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select case when auth.uid() is null or jsonb_typeof(p_q) is distinct from 'array' or jsonb_array_length(p_q) > 40 then '[]'::jsonb
        else coalesce((select jsonb_agg(coalesce(
                jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and (x ->> 1) ~ '^xp_[a-z0-9_]{1,16}$'
                and x ->> 2 = public._pet_tok(public._soul_env(), x ->> 0, x ->> 1), false) order by i)
            from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$function$;

CREATE OR REPLACE FUNCTION public.rank_title_ok(p_q jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 20 then '[]'::jsonb
        else coalesce((select jsonb_agg((
                select jsonb_agg(r.b order by r.b) from public.rank_board r
                where jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and length(x ->> 1) <= 16
                  and r.gen = (select m.gen from public.rank_meta m where m.id = 1) and r.ord = 1 and r.name = x ->> 0
                  and x ->> 2 in (public._rank_ttok(r.user_id, x ->> 1, floor(extract(epoch from now()) / 600)::bigint),
                                  public._rank_ttok(r.user_id, x ->> 1, floor(extract(epoch from now()) / 600)::bigint - 1))
            ) order by i) from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$function$;

CREATE OR REPLACE FUNCTION public.rank_title_tok(p_nid text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid uuid := auth.uid();
    bs  jsonb;
begin
    if uid is null or coalesce(p_nid, '') !~ '^[a-z0-9]{1,16}$' then return jsonb_build_object('ok', false); end if;
    select jsonb_agg(r.b order by r.b) into bs from public.rank_board r where r.gen = (select m.gen from public.rank_meta m where m.id = 1) and r.ord = 1 and r.user_id = uid;
    if bs is null then return jsonb_build_object('ok', true, 'bs', '[]'::jsonb); end if;
    return jsonb_build_object('ok', true, 'bs', bs, 'tok', public._rank_ttok(uid, p_nid, floor(extract(epoch from now()) / 600)::bigint));
end $function$;

CREATE OR REPLACE FUNCTION public.save_put(p_data jsonb, p_rev integer, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    kg     jsonb;
    kfix   boolean := false;
    keep_on boolean;           -- 這次存檔走「全部資產以雲端為準」（_asset_keep）
    ak     jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'banned', true); end if;
    if public._ops_gate('save', null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護：不接受存檔（丟出錯誤，用戶端照網路錯誤退避重試、保留本機進度）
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
        -- 2026-12-16：停機維護中不建立新角色（第一份存檔）；GM 照常（維護中驗證）。已有存檔的玩家照常存檔（_ops_gate('save') 停機維護不擋）
        if public._ops_gate('newchar', null) is not null then raise exception 'ops maint' using errcode = 'P0001', hint = 'ops'; end if;
        if is_strict then -- 嚴格模式：第一份存檔一律是新角色（訪客存檔、改過的本機存檔都不能帶進帳號）
            d := public._fresh_save(d);
            insert into public.saves (user_id, data, rev) values (uid, d, 1);
            return jsonb_build_object('ok', true, 'rev', 1, 'fresh', true, 'data', d);
        end if;
        insert into public.saves (user_id, data, rev) values (uid, public._enh_clamp(d - 'dia' - 'wh' - 'mb', '{}'::jsonb), 1); -- 鑽石只能由伺服器發放；倉庫只能由 wh_move 存取
        return jsonb_build_object('ok', true, 'rev', 1);
    end if;
    if force and is_strict then force := false; end if; -- 嚴格模式不能「用這台裝置的進度覆蓋雲端」（會略過檢查）；照一般存檔處理（版本不符就回傳雲端的進度）
    if s.rev <> p_rev and not force then
        perform public._econ(uid, jsonb_build_object('save_conflict', 1)); -- 資產守恆（patch-keep）：版本衝突的次數（每日彙總，多分頁／多裝置的線索）
        return jsonb_build_object('ok', false, 'conflict', true, 'rev', s.rev, 'data', s.data);
    end if;
    d := public._enh_clamp(d, s.data); -- 強化等級只能由 enhance_item 提高
    -- v1.18.3：道具識別碼的計數器（uid）只會增加：不能比雲端的計數器或雲端任何一件道具（含倉庫）的識別碼小。
    -- 調低計數器會讓伺服器之後發給的新裝備沿用既有的識別碼，裝備守恆再把舊裝備的屬性（強化等級）套到新裝備上。
    d := jsonb_set(d, '{uid}', to_jsonb(greatest(
        coalesce(case when jsonb_typeof(d -> 'uid') = 'number' and (d ->> 'uid')::numeric between 0 and 2000000000 then floor((d ->> 'uid')::numeric)::integer end, 0),
        coalesce(case when jsonb_typeof(s.data -> 'uid') = 'number' and (s.data ->> 'uid')::numeric between 0 and 2000000000 then floor((s.data ->> 'uid')::numeric)::integer end, 0),
        coalesce((select max(public._ju(t.x)) from public._inv_all(s.data) t(x)), 0))));
    -- 倉庫（v1.0.3）只能由 wh_move 存取：存檔上的倉庫一律以雲端為準（不分嚴格模式，覆蓋雲端時也一樣），用戶端送來的內容不採用
    d := case when s.data ? 'wh' then jsonb_set(d, '{wh}', s.data -> 'wh') else d - 'wh' end;
    keep_on := is_strict and not force and public._keep_on(p.role);
    if keep_on then
        -- P0-14（正式開服）：帳號的全部可計數資產（金幣、鑽石、裝備、所有道具）一律以鎖住的雲端存檔為準，不會變多也不會變少；
        --   搬動位置、合併與拆開堆疊、穿脫裝備照常接受。放不回去（背包與暫存箱都滿）就整份不收，回傳雲端的進度（見 @p0-asset 的 _asset_keep）
        ak := public._asset_keep(d, s.data, public._cfg()); kg := ak -> 'kg';
        if (ak ->> 'full')::boolean then
            if public._gear_dirty(kg) then perform public._gear_anom(uid, s.rev, p_rev, kg, p_data, 'reject'); end if;
            if ak -> 'fix' <> '{}'::jsonb then perform public._flag(uid, 'save_fix', 2, public._today(), jsonb_build_object('rev', s.rev, 'fix', ak -> 'fix', 'res', 'reject')); end if;
            return jsonb_build_object('ok', false, 'conflict', true, 'keep', true, 'rev', s.rev, 'data', s.data);
        end if;
        d := ak -> 'd'; kfix := public._gear_dirty(kg); eqfix := (ak ->> 'touched')::boolean;
        if kfix then perform public._gear_anom(uid, s.rev, p_rev, kg, p_data, 'fixed'); end if;
    else -- 守恆開關關閉、非嚴格模式、覆蓋雲端：原本的規則
    d := case when s.data ? 'mb' then d || jsonb_build_object('mb', s.data -> 'mb') else d - 'mb' end; -- P0-12H：綁定數只能由伺服器改
    -- 鑽石只能由伺服器發放（郵件附件）：存檔上的鑽石不能比雲端多（不分嚴格模式，覆蓋雲端時也一樣）
    if coalesce(case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric end, -1) not between 0 and
       coalesce(case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric end, 0) then
        diafix := (d ? 'dia') or (s.data ? 'dia');
        d := case when s.data ? 'dia' then jsonb_set(d, '{dia}', s.data -> 'dia') else d - 'dia' end;
    end if;
    -- v1.1.1：身上不能留著目前職業穿不上的裝備（舊版用戶端轉職時背包滿了會留在身上）。只搬到背包／暫存箱（道具總數不變），回傳修正後的存檔讓用戶端同步
    d := public._keep_new(d, s.data);
    -- v1.9.0：破碎精華與祝福強化石只能由伺服器減少（強化、合成、擺攤、倉庫）。存檔上少了就放回去（舊版用戶端不認得這兩種道具，載入時會丟掉）
    jg := public._bl_keep(uid, d, s.data);
    if (jg ->> 'fixed')::boolean then d := jg -> 'd'; eqfix := true; end if;
    end if; -- keep_on
    ef := public._eq_fix(d, public._cfg());
    if (ef ->> 'n')::integer > 0 then d := ef -> 'd'; eqfix := true; end if;
    if is_strict and not force then
        -- 守恆開啟時金幣與道具已經全部以雲端為準（_asset_keep）；關閉時照舊檢查「不能憑空變多」（_save_guard）
        g := case when keep_on then jsonb_build_object('d', d, 'fixed', ak -> 'fix' <> '{}'::jsonb) else public._save_guard(d, s.data) end;
        jg := public._job_guard(g -> 'd', s.data, public._cfg()); -- JOB 等級／經驗以雲端為準
        if (g ->> 'fixed')::boolean or (jg ->> 'fixed')::boolean or diafix or kfix then
            d := case when coalesce((g ->> 'reset')::boolean, false) then g -> 'd' else jg -> 'd' end;
            if (g ->> 'fixed')::boolean or (jg ->> 'fixed')::boolean or diafix then -- 裝備守恆的修正另外記在 save_anoms／gear_keep（_gear_anom）
                insert into public.audit_log (actor, action, target, detail) values (uid, 'save_fix', uid, jsonb_strip_nulls(jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false), 'fix', nullif(ak -> 'fix', '{}'::jsonb))));
                -- 資產監控（v1.0.5）：存檔被伺服器修正記一筆異常；金幣／裝備的變動記進彙總與履歷
                perform public._flag(uid, 'save_fix', case when coalesce((g ->> 'reset')::boolean, false) then 3 else 2 end, public._today(), jsonb_strip_nulls(jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false), 'dia', diafix, 'fix', nullif(ak -> 'fix', '{}'::jsonb))));
            end if;
            perform public._save_track(uid, s.data, d);
            perform public._bl_owe(uid, d, s.data); -- v1.18.3：放不回背包的強化材料，存檔確定寫入時才寄信
            perform public._nbpack_live(uid, s.data, d); -- T-I09：舊補給在這次存檔發放 → 記下實際份量（抵扣用）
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
    perform public._bl_owe(uid, d, s.data); -- v1.18.3：放不回背包的強化材料，存檔確定寫入時才寄信
    perform public._nbpack_live(uid, s.data, d); -- T-I09：舊補給在這次存檔發放 → 記下實際份量（抵扣用）
    update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
    if diafix or eqfix then return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d); end if;
    return jsonb_build_object('ok', true, 'rev', s.rev + 1);
end $function$;

CREATE OR REPLACE FUNCTION public.shop_buy(p_k text, p_rev integer, p_n integer DEFAULT 1)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    p     public.profiles;
    d     jsonb;
    rv    integer;
    bag_n integer := coalesce((c ->> 'bag')::integer, 48);
    bag   jsonb;
    price numeric;
    gold  numeric;
    i     integer;
    u     integer;
    n     integer := coalesce(p_n, 1);
    stack integer;
    room  integer;
    dia   numeric;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    -- 治癒藥水
    price := case when p_k is not null and jsonb_typeof(c -> 'pot' -> 'buy' -> p_k) = 'number' then (c -> 'pot' -> 'buy' ->> p_k)::numeric end;
    if price is not null then
        stack := (c -> 'stack' ->> p_k)::integer;
        if price <= 0 or stack is null or not (c -> 'items') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
        if n < 1 or n > coalesce((c -> 'pot' ->> 'max')::integer, 999) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if gold < price * n then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
        select coalesce(sum(case when jsonb_typeof(t.x) = 'null' then stack
                                 when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = p_k then greatest(stack - greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1), 0)
                                 else 0 end), 0)::integer into room from jsonb_array_elements(bag) t(x);
        if room < n then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := public._bag_add(d || jsonb_build_object('bag', bag), p_k, n, c) -> 'd';
        d := d || jsonb_build_object('gold', gold - price * n, 'bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        perform public._econ(uid, jsonb_build_object('gold_out:potion', price * n, 'pot_buy:' || p_k, n)); -- 資產監控：藥水購買量與金幣支出
        return jsonb_build_object('ok', true, 'price', price * n, 'n', n, 'rev', rv + 1, 'data', d);
    end if;
    -- 用鑽石賣的道具（loot 的 shop.dia：道具 → 單價；2026-12-18 起 更名卷軸 ◆ 500）。鑽石只由伺服器扣，用戶端的存檔不能改鑽石
    price := case when p_k is not null and jsonb_typeof(c -> 'shop' -> 'dia' -> p_k) = 'number' then (c -> 'shop' -> 'dia' ->> p_k)::numeric end;
    if price is not null then
        -- 染色劑（T-DYE）：染色功能在這一站對這個帳號開放才賣；Beta 站一律不走這裡（只動 Beta 測試錢包，見 dye_buy）
        if p_k = 'dye' and (public._soul_env() = 'beta' or not public._dye_on(p.role)) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        stack := (c -> 'stack' ->> p_k)::integer;
        if price <= 0 or stack is null or (c -> 'val') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if; -- 有金幣價值（val）的道具用戶端可以自己換，不能同時用鑽石賣
        if n < 1 or n > stack then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        dia := case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric else 0 end;
        if dia < price * n then return jsonb_build_object('ok', false, 'reason', 'dia'); end if;
        select coalesce(sum(case when jsonb_typeof(t.x) = 'null' then stack
                                 when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = p_k then greatest(stack - greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1), 0)
                                 else 0 end), 0)::integer into room from jsonb_array_elements(bag) t(x);
        if room < n then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := public._bag_add(d || jsonb_build_object('bag', bag), p_k, n, c) -> 'd';
        d := d || jsonb_build_object('dia', dia - price * n, 'bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'buy', 'k', p_k, 'ref', jsonb_build_object('dia', price * n, 'n', n))));
        perform public._econ(uid, jsonb_build_object('dia_out:shop_buy', price * n, 'shop_dia|' || p_k, n)); -- 資產監控：鑽石支出與購買量
        return jsonb_build_object('ok', true, 'price', price * n, 'cur', 'dia', 'n', n, 'rev', rv + 1, 'data', d);
    end if;
    -- 裝備
    price := case when p_k is not null and jsonb_typeof(c -> 'shop' -> 'buy' -> p_k) = 'number' then (c -> 'shop' -> 'buy' ->> p_k)::numeric end;
    if price is null or price <= 0 or not (c -> 'items') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if n <> 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if gold < price then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    u := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', u, 'k', p_k));
    d := d || jsonb_build_object('bag', bag, 'uid', u, 'gold', gold - price);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    -- 資產監控（v1.0.5）
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'buy', 'k', p_k, 'u', u, 'ref', jsonb_build_object('gold', price))));
    perform public._econ(uid, jsonb_build_object('gold_out:shop_buy', price, 'shop_buy_n', 1));
    return jsonb_build_object('ok', true, 'u', u, 'price', price, 'n', 1, 'rev', rv + 1, 'data', d);
end $function$;

CREATE OR REPLACE FUNCTION public.shop_sell(p_uids integer[], p_rev integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    p     public.profiles;
    d     jsonb;
    rv    integer;
    bag   jsonb;
    u     integer;
    v     jsonb;
    idx   integer;
    price numeric;
    total numeric := 0;
    n     integer := 0;
    note  jsonb := '[]'::jsonb;
    gold  numeric;
    alog  jsonb := '[]'::jsonb; -- 資產監控（v1.0.5）
    frz   integer := 0;
    lkn   integer := 0;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(array_length(p_uids, 1), 0) not between 1 and 100 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    foreach u in array p_uids loop
        continue when u is null;
        select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
            where jsonb_typeof(t.x) = 'object' and t.x ->> 'u' = u::text order by t.i limit 1;
        continue when idx is null;
        price := case when v ? 'nb' and coalesce((c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric, 0) > 0 then 1 -- T-I09：新手禮包裝備（綁定）只值 ◉1
            when coalesce((c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric, 0) > 0 -- 本來就能賣的裝備，才用班洛的收購價（shop.sell）
            then coalesce((c -> 'shop' -> 'sell' ->> (v ->> 'k'))::numeric, (c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric) else 0 end;
        continue when price <= 0;
        if public._frozen(uid, u) then frz := frz + 1; continue; end if; -- 回收案件凍結中的裝備不能賣（v1.0.5）
        if v ? 'lk' then lkn := lkn + 1; continue; end if; -- 裝備鎖：上鎖的裝備不能賣（見 gear_lock）
        bag := jsonb_set(bag, array[idx::text], 'null'::jsonb);
        total := total + price; n := n + 1;
        alog := alog || jsonb_build_array(jsonb_build_object('ev', 'sell', 'k', v ->> 'k', 'u', u, 'e', coalesce(v -> 'e', '0'::jsonb), 'ref', jsonb_build_object('gold', price)));
        if coalesce((c -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0) >= 3 or v ? 'e' then note := note || jsonb_build_array(v); end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', false, 'reason', case when frz > 0 then 'frozen' when lkn > 0 then 'locked' else 'noitem' end); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    d := d || jsonb_build_object('bag', bag, 'gold', gold + total);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    if jsonb_array_length(note) > 0 then
        insert into public.audit_log (actor, action, target, detail) values (uid, 'shop_sell', uid, jsonb_build_object('rev', rv + 1, 'gold', total, 'items', note));
    end if;
    perform public._alog(uid, alog);
    perform public._econ(uid, jsonb_build_object('gold_in:shop_sell', total, 'shop_sell_n', n));
    return jsonb_build_object('ok', true, 'n', n, 'gold', total, 'rev', rv + 1, 'data', d);
end $function$;

CREATE OR REPLACE FUNCTION public.spec_join(p_run uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    nm  text;
    vu  text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    select * into r from public.runs where id = p_run;
    if not found or r.settled_at is not null or r.started_at < now() - interval '40 minutes' then return jsonb_build_object('ok', false, 'reason', 'end'); end if;
    if r.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    if exists (select 1 from public.saves s where s.user_id = r.user_id and jsonb_typeof(s.data -> 'set') = 'object' and s.data -> 'set' -> 'spec' = 'false'::jsonb) then
        return jsonb_build_object('ok', false, 'reason', 'off');
    end if;
    nm := left(coalesce(p.name, (select s.data ->> 'name' from public.saves s where s.user_id = uid), '勇者'), 20);
    -- v1.18.3：觀眾身分 u 不再是帳號編號（觀眾的報到每 2 秒發在公開頻道上，任何人都收得到）：改成這一場專用的代號（同一場同一人固定、不同場不同，推不回帳號）。格式一樣是 36 字
    vu := (md5(public._spec_rs(p_run) || ':viewer:' || uid::text))::uuid::text;
    return jsonb_build_object('ok', true, 'u', vu, 'n', nm, 'k', encode(sha256(convert_to(public._spec_rs(p_run) || '|' || vu || '|' || nm, 'UTF8')), 'hex'));
end $function$;

CREATE OR REPLACE FUNCTION public.stall_buy(p_item bigint, p_price numeric, p_rev integer, p_cur text DEFAULT 'gold'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    s     jsonb := public._stall_cfg();
    ch    text := public._client() ->> 'ch';
    p     public.profiles;
    d     jsonb;
    rv    integer;
    sid   bigint;
    st    public.stalls;
    it    public.stall_items;
    bag_n integer := coalesce((c ->> 'bag')::integer, 48);
    bag   jsonb;
    cu    text;       -- 這件商品的計價幣別（也是存檔裡的欄位名稱：gold／dia）
    sy    text;       -- 信件裡的貨幣符號
    have  numeric;    -- 買家持有多少
    pay   numeric;    -- 買家實際付出（手續費由付款方負擔時＝售價＋手續費）
    tm    jsonb;      -- 開張時講好的手續費條件
    sp    jsonb;
    i     integer;
    nu    integer;
    v_fee numeric;
    v_net numeric;
    mid   bigint;
    ref   numeric;
    lft   integer;
    stk   integer;
    room  integer;
    sale  bigint;
    r2    jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('market', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._stall_staff(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'staff'); end if; -- 正式市集不開放測試帳號與 GM 交易（見「營運管理中心」）
    -- 鎖的順序固定：買家存檔 → 攤位 → 商品（收攤是 攤位 → 商品，不會互卡）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select i2.stall_id into sid from public.stall_items i2 where i2.id = p_item;
    if sid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into st from public.stalls where id = sid for update;
    if not found or st.env <> ch then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into it from public.stall_items where id = p_item for update;
    if it.state = 'sold' then return jsonb_build_object('ok', false, 'reason', 'sold'); end if;
    if it.state <> 'on' or st.closed_at is not null or st.expires_at <= now() then return jsonb_build_object('ok', false, 'reason', 'closed'); end if; -- 到期但還沒收的攤位也不能成交
    if st.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'own'); end if;
    if p_price is null or p_price <> it.price then return jsonb_build_object('ok', false, 'reason', 'price', 'price', it.price); end if;
    if p_cur is distinct from it.cur then return jsonb_build_object('ok', false, 'reason', 'cur', 'cur', it.cur); end if; -- 買家看到的幣別和這件商品的不同：不成交
    if not (c -> 'items') ? it.k then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    if it.u is not null and it.qty is null and public._frozen(st.user_id, it.u) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if; -- 回收案件凍結中的商品不能成交
    cu := it.cur; sy := case when cu = 'dia' then '◆ ' else '◉ ' end; pay := it.price;
    have := case when jsonb_typeof(d -> cu) = 'number' then (d ->> cu)::numeric else 0 end;
    if cu = 'dia' then perform public._dia_ref(jsonb_build_object('stall', st.id, 'item', it.id, 'k', it.k, 'price', it.price)); end if; -- 鑽石逐筆紀錄的附註
    if st.kind = 'gm' then
        -- GM 供應攤：庫存由伺服器建立（不來自任何玩家）；成交貨幣全額由系統回收，不進 GM 的資產、不寄所得信、沒有手續費
        if coalesce(it.qty, 0) <= 0 then return jsonb_build_object('ok', false, 'reason', 'sold'); end if;
        if have < it.price then return jsonb_build_object('ok', false, 'reason', cu); end if;
        bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
        while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
        stk := (c -> 'stack' ->> it.k)::integer;
        if stk is null then
            select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
            if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
            nu := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
            bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', it.k) || case when it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end);
            d := d || jsonb_build_object('bag', bag, 'uid', nu);
        else
            -- 可堆疊的道具：先確認背包放得下全部數量（不放進暫存箱、不折成金幣），放不下就不成交
            room := coalesce((select sum(greatest(stk - case when jsonb_typeof(t.x -> 'n') = 'number' then (t.x ->> 'n')::integer else 1 end, 0)) from jsonb_array_elements(bag) t(x)
                              where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = it.k), 0)
                  + stk * (select count(*) from jsonb_array_elements(bag) t(x) where jsonb_typeof(t.x) = 'null')::integer;
            if room < it.n then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
            r2 := public._bag_add(d || jsonb_build_object('bag', bag), it.k, it.n, c);
            if coalesce((r2 ->> 'left')::integer, 0) > 0 or coalesce((r2 ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
            d := r2 -> 'd'; nu := null;
        end if;
        d := d || jsonb_build_object(cu, have - it.price, 'bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        update public.stall_items set qty = qty - 1, sold_n = sold_n + 1, sold_at = now(), state = case when qty - 1 <= 0 then 'sold' else 'on' end where id = it.id;
        insert into public.stall_sales (item_id, stall_id, env, cur, buyer, buyer_u, k, e, n, price) values (it.id, st.id, ch, cu, uid, nu, it.k, it.e, it.n, it.price) returning id into sale;
        if it.qty - 1 <= 0 then
            lft := greatest(st.left_n - 1, 0);
            update public.stalls set left_n = lft, closed_at = case when lft = 0 then now() end, close_why = case when lft = 0 then 'sold' end where id = st.id;
        end if;
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'sale', sale, 'price', it.price, 'cur', cu, 'n', it.n, 'gm', true))));
        perform public._econ(uid, jsonb_build_object(cu || '_out:gm_stall', it.price, 'gm_stall_n', 1, 'gm_stall|' || it.k, it.n));
        insert into public.audit_log (actor, action, target, detail) values (uid, 'gm_stall_buy', st.user_id,
            jsonb_build_object('stall', st.id, 'item', it.id, 'sale', sale, 'env', ch, 'k', it.k, 'e', it.e, 'n', it.n, 'to_u', nu, 'price', it.price, 'cur', cu, 'left', it.qty - 1, 'rev', rv + 1));
        return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'n', it.n, 'u', nu, 'cur', cu, 'price', it.price, 'pay', it.price, 'left', it.qty - 1, 'rev', rv + 1, 'data', d);
    end if;
    -- 手續費依開張時講好的條件；pay = v_fee + v_net 恆成立（GM 轉成供應的攤位沒有手續費，付出的全額回收）
    tm := coalesce(st.terms, jsonb_build_object('fee', coalesce((s ->> 'fee')::numeric, 5), 'fee_by', 'seller', 'fee_round', 'floor'));
    sp := public._xfer_split(it.price, tm);
    if not st.sink then pay := (sp ->> 'pay')::numeric; end if;
    v_fee := (sp ->> 'fee')::numeric; v_net := (sp ->> 'net')::numeric;
    if have < pay then return jsonb_build_object('ok', false, 'reason', cu); end if;
    if it.u is null then
        -- 整包的堆疊道具（強化石、破碎精華、祝福強化石）：整包都放得進背包才成交（不放暫存箱、不折金幣）
        if not (c -> 'stack') ? it.k then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
        r2 := public._bag_add(d, it.k, it.n, c || '{"box": 0}'::jsonb);
        if coalesce((r2 ->> 'left')::integer, 0) > 0 or coalesce((r2 ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        nu := null;
        d := (r2 -> 'd') || jsonb_build_object(cu, have - pay, 'bagNew', true);
    else
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if; -- 背包沒有空格：不成交、不扣任何東西
    -- 買家：扣款、裝備進背包（買家自己的新編號，強化等級照舊）
    nu := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', it.k) || case when it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end);
    d := d || jsonb_build_object('bag', bag, 'uid', nu, cu, have - pay, 'bagNew', true);
    end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    if st.sink then
        -- 經營者授權的經濟調控（GM 的一般攤位轉成 GM 供應，見 gm_stall_sink）：成交貨幣全額由系統回收，不寄所得給 GM、沒有手續費；
        -- 商品是 GM 原本保管在這裡的那一件（保留原本的識別碼與履歷，不另外生成），買家拿到自己帳號的新識別碼，兩邊的履歷互相指向
        update public.stall_items set state = 'sold', buyer = uid, buyer_u = nu, sold_at = now(), fee = it.price, net = 0 where id = it.id;
        lft := greatest(st.left_n - 1, 0);
        update public.stalls set left_n = lft, closed_at = case when lft = 0 then now() end, close_why = case when lft = 0 then 'sold' end where id = st.id;
        perform public._alog(st.user_id, jsonb_build_array(jsonb_build_object('ev', 'stall_sold', 'k', it.k, 'u', it.u, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'cur', cu, 'sink', true, 'to', uid, 'to_u', nu))));
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'cur', cu, 'from', st.user_id, 'from_u', it.u, 'gm', true))));
        perform public._econ(uid, jsonb_build_object(cu || '_out:gm_stall', it.price, 'gm_stall_n', 1, 'gm_stall|' || it.k, 1));
        insert into public.audit_log (actor, action, target, detail) values (uid, 'gm_stall_buy', st.user_id,
            jsonb_build_object('stall', st.id, 'item', it.id, 'env', ch, 'k', it.k, 'e', it.e, 'u', it.u, 'to_u', nu, 'price', it.price, 'cur', cu, 'sink', true, 'rev', rv + 1));
        return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'u', nu, 'cur', cu, 'price', it.price, 'pay', pay, 'rev', rv + 1, 'data', d);
    end if;
    -- 賣家：所得用沒有期限的信寄出
    insert into public.mails (user_id, to_name, sender, title, body, items, kind)
        select st.user_id, (select coalesce(pp.name, sv.data ->> 'name') from public.profiles pp left join public.saves sv on sv.user_id = pp.id where pp.id = st.user_id),
            '奧蘭德市集', '攤位成交通知',
            '你的攤位「' || st.name || '」賣出了 {{item:' || it.k || ':' || it.e || '}}' || case when it.u is null and it.n > 1 then ' ×' || it.n else '' end || E'。\n\n售價　　　　' || sy || to_char(it.price, 'FM999,999,999,990')
            || E'\n市集手續費　' || sy || to_char(v_fee, 'FM999,999,999,990') || '（' || coalesce(tm ->> 'fee', '5') || case when tm ->> 'fee_by' = 'buyer' then '%，由買家另外支付' else '%' end || E'）\n實得　　　　' || sy || to_char(v_net, 'FM999,999,999,990')
            || E'\n\n所得隨這封信寄上，沒有領取期限。',
            case when v_net > 0 then jsonb_build_array(jsonb_build_object('k', cu, 'n', v_net)) else '[]'::jsonb end, 'stall'
        returning id into mid;
    update public.stall_items set state = 'sold', buyer = uid, buyer_u = nu, sold_at = now(), fee = v_fee, net = v_net, mail_id = mid where id = it.id;
    lft := greatest(st.left_n - 1, 0);
    update public.stalls set left_n = lft, closed_at = case when lft = 0 then now() end, close_why = case when lft = 0 then 'sold' end where id = st.id; -- 全部賣完就自動收攤，把空地讓出來
    -- 履歷：賣家與買家各一筆，互相指向對方（帳號＋實體編號），GM 可以一路追到最初的取得來源
    perform public._alog(st.user_id, jsonb_build_array(jsonb_build_object('ev', 'stall_sold', 'k', it.k, 'u', it.u, 'e', it.e,
        'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'cur', cu, 'fee', v_fee, 'net', v_net, 'to', uid, 'to_u', nu, 'mail', mid))));
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
        'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'cur', cu, 'from', st.user_id, 'from_u', it.u))));
    perform public._econ(uid, jsonb_build_object(cu || '_out:stall_buy', pay, 'stall_buy_n', 1, case when cu = 'dia' then 'dia_fee:stall' else 'stall_fee' end, v_fee)
        || case when it.u is null then jsonb_build_object('stall_stack|' || it.k, it.n, 'stall_stack_' || cu || '|' || it.k, it.price) else jsonb_build_object('stall_sold|q' || coalesce(it.q, 0), 1) end);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'stall_buy', st.user_id,
        jsonb_build_object('stall', st.id, 'item', it.id, 'env', ch, 'k', it.k, 'e', it.e, 'u', it.u, 'n', it.n, 'to_u', nu, 'price', it.price, 'cur', cu, 'pay', pay, 'fee', v_fee, 'net', v_net, 'mail', mid, 'rev', rv + 1));
    -- 監控（只記錄，不擋交易、不自動處分）：異常高價、高階裝備低價、同一對買賣雙方 24 小時內多次交易。
    --   鑽石成交：高價＝售價 ≥ hi_min；低價＝低於品質／強化等級的門檻（_gear_lo）。金幣成交（舊攤位）沿用商人收購價比較
    if cu = 'dia' then ref := public._gear_lo(it.q, it.e, s); else
    ref := coalesce((c -> 'shop' -> 'sell' ->> it.k)::numeric, (c -> 'items' -> it.k ->> 'sell')::numeric, 0);
    end if;
    if it.price >= (case when cu = 'dia' then coalesce((s ->> 'hi_min')::numeric, 20000) else greatest(100000, ref * coalesce((s ->> 'hi_x')::numeric, 30)) end) then
        perform public._flag(uid, 'stall_price', 2, 'i' || it.id, jsonb_build_object('item', it.id, 'stall', st.id, 'seller', st.user_id, 'buyer', uid, 'k', it.k, 'e', it.e, 'price', it.price, 'cur', cu, 'ref', ref));
    elsif it.u is not null and (coalesce(it.q, 0) >= 3 or it.e >= 7) and it.price < ref then
        perform public._flag(st.user_id, 'stall_cheap', 1, 'i' || it.id, jsonb_build_object('item', it.id, 'stall', st.id, 'seller', st.user_id, 'buyer', uid, 'k', it.k, 'e', it.e, 'price', it.price, 'cur', cu, 'ref', ref));
    end if;
    if (select count(*) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.sold_at > now() - interval '24 hours') >= 5 then
        perform public._flag(uid, 'stall_pair', 1, st.user_id::text || '@' || public._today(), jsonb_build_object('seller', st.user_id, 'buyer', uid,
            'n', (select count(*) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.sold_at > now() - interval '24 hours'),
            'gold', coalesce((select sum(x.price) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.cur = 'gold' and x.sold_at > now() - interval '24 hours'), 0),
            'dia', coalesce((select sum(x.price) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.cur = 'dia' and x.sold_at > now() - interval '24 hours'), 0)));
    end if;
    return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'n', it.n, 'u', nu, 'cur', cu, 'price', it.price, 'pay', pay, 'rev', rv + 1, 'data', d);
end $function$;

CREATE OR REPLACE FUNCTION public.title_list()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._soul_env();
    df  jsonb := coalesce(public._title_cfg() -> 'defs', '{}'::jsonb);
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._title_on(p.role) then return jsonb_build_object('ok', true, 'on', false); end if;
    delete from public.title_worn w where w.user_id = uid and w.env = ev
        and not exists (select 1 from public.title_owned o where o.user_id = uid and o.env = ev and o.code = w.code and (o.exp_at is null or o.exp_at > now()));
    return jsonb_build_object('ok', true, 'on', true, 'now', now(), 'defs', df,
        'own', coalesce((select jsonb_agg(jsonb_build_object('c', o.code, 'got', o.got_at, 'last', o.last_at, 'exp', o.exp_at, 'n', o.n, 'src', o.src,
                'live', o.exp_at is null or o.exp_at > now()) order by coalesce((df -> o.code ->> 't')::numeric, 0) desc, o.code)
            from public.title_owned o where o.user_id = uid and o.env = ev and df ? o.code), '[]'::jsonb),
        'wear', public._title_live(uid, ev));
end $function$;

CREATE OR REPLACE FUNCTION public.title_show_ok(p_q jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 40 then '[]'::jsonb
        else coalesce((select jsonb_agg(coalesce(
                public._title_mode(public._soul_env()) <> 'off'
                and jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and char_length(x ->> 0) between 1 and 20 and (x ->> 1) ~ '^[a-z0-9_]{1,24}$'
                and x ->> 2 in (public._title_tok(public._soul_env(), x ->> 0, x ->> 1, (now() at time zone 'utc')::date),
                                public._title_tok(public._soul_env(), x ->> 0, x ->> 1, (now() at time zone 'utc')::date - 1))
                and exists (select 1 from public.profiles q where lower(q.name) = lower(x ->> 0) and not q.banned and public._title_live(q.id, public._soul_env()) = x ->> 1), false) order by i)
            from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$function$;

CREATE OR REPLACE FUNCTION public.title_tok()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._soul_env();
    cd  text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._title_on(p.role) then return jsonb_build_object('ok', true, 'c', null); end if;
    cd := public._title_live(uid, ev);
    if cd is null then return jsonb_build_object('ok', true, 'c', null); end if;
    return jsonb_build_object('ok', true, 'c', cd, 'tok', public._title_tok(ev, p.name, cd, (now() at time zone 'utc')::date));
end $function$;

CREATE OR REPLACE FUNCTION public.wh_move(p_dir text, p_uids integer[], p_rev integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    if public._ops_gate('wh', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
end $function$;

CREATE OR REPLACE FUNCTION public.xmas_test(p_what text, p_n integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare uid uuid := auth.uid(); p public.profiles; xc jsonb := public._xmas_cfg(); wc jsonb := public._wb_cfg(); e uuid; goal bigint := coalesce((xc ->> 'goal')::bigint, 0); v integer; span integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') or public._raid_env() <> 'beta' or not public._xmas_on(p.role, 'beta') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_what = 'boss' then
        if public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
        if public._wb_mode('beta') = 'off' then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        perform pg_advisory_xact_lock(7742006);
        if public._wb_cur('beta') is not null then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
        v := least(greatest(coalesce(p_n, 60), 20), 900);
        span := v + 30 + 25 + coalesce((public._xmas_sim('beta') ->> 'limit')::integer, 900) + 120;
        if public._wb_next(now(), 'beta') - make_interval(secs => coalesce((wc ->> 'pre')::integer, 3600)) < now() + make_interval(secs => span)
            or coalesce(public._xmas_boss_t(now(), 'beta') - interval '15 minutes' < now() + make_interval(secs => span), false) then
            return jsonb_build_object('ok', false, 'reason', 'soon');
        end if;
        insert into public.wb_events (env, kind, t0, cfg, by) values ('beta', 'test', now() + make_interval(secs => v),
            public._xmas_sim('beta') || jsonb_build_object('gather', 30, 'bots', least(greatest(coalesce((xc -> 'boss' ->> 'testBots')::integer, 0), 0), 45)), uid) returning id into e;
        insert into public.audit_log (actor, action, target, detail) values (uid, 'xmas_test', uid, jsonb_build_object('what', 'boss', 'ev', e, 'in', v));
        return jsonb_build_object('ok', true, 'id', e);
    elsif p_what = 'tree' then
        v := least(greatest(coalesce(p_n, 0), 0), (goal * 2)::integer);
        insert into public.xmas_tree as t (env, total, done_at) values ('beta', v, case when goal > 0 and v >= goal then now() end)
            on conflict (env) do update set total = excluded.total, done_at = case when goal > 0 and excluded.total >= goal then coalesce(t.done_at, now()) end;
    elsif p_what in ('orn', 'pts', 'box') then
        v := least(greatest(coalesce(p_n, 0), 1), case when p_what = 'box' then 20 else 5000 end);
        insert into public.xmas_acct as a (user_id, env, orn, pts, box) values (uid, 'beta', case when p_what = 'orn' then v else 0 end, case when p_what = 'pts' then v else 0 end, case when p_what = 'box' then v else 0 end)
            on conflict (user_id, env) do update set orn = a.orn + excluded.orn, pts = a.pts + excluded.pts, box = a.box + excluded.box, updated_at = now();
    elsif p_what = 'rbox' then -- 聖誕討伐排行榜的測試：自己加紅裝寶箱
        v := least(greatest(coalesce(p_n, 0), 1), 20);
        insert into public.xmas_acct as a (user_id, env, rbox) values (uid, 'beta', v) on conflict (user_id, env) do update set rbox = a.rbox + excluded.rbox, updated_at = now();
    elsif p_what = 'rankev' then -- 模擬「一場黑化聖誕老人剛結算」：一筆已結束的演練場＋自己的貢獻紀錄（隨機貢獻值），然後照正式流程試著鎖榜發獎
        if not public._hunt_mode(xc -> 'rank', 'on', p.role, 'beta') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        insert into public.wb_events (env, kind, t0, state, cfg, res, result, ended_at, by) values ('beta', 'test', clock_timestamp(), 'done', '{"boss":"xmas","fake":true}'::jsonb, 'win', '{"n_rw":1,"t":300,"fake":true}'::jsonb, now(), uid) returning id into e;
        insert into public.xmas_boss_log (ev, user_id, tier, score, pts, box, stat) values (e, uid, 2, round((2 + random() * 5)::numeric, 3), 0, 0, jsonb_build_object('dmg', floor(random() * 2000000), 'fake', true));
        perform public._xmas_rank_try('beta');
    elsif p_what = 'rankreset' then -- 重置 Beta 的排行榜：之前的演練不再計入、解除鎖榜（已經發到 Beta 測試錢包的測試獎勵不收回）
        delete from public.xmas_rank_final f where f.env = 'beta';
        insert into public.xmas_rank_state as s (env, from_at) values ('beta', clock_timestamp()) on conflict (env) do update set from_at = excluded.from_at, final_at = null, evs = null, n = null, held_at = null, note = null;
    elsif p_what = 'reset' then
        delete from public.xmas_acct a where a.user_id = uid and a.env = 'beta';
        delete from public.pet_use a where a.user_id = uid and a.env = 'beta';
        delete from public.pets a where a.user_id = uid and a.env = 'beta';
    else
        return jsonb_build_object('ok', false, 'reason', 'what');
    end if;
    insert into public.xmas_log (user_id, env, ev, n, ref) values (uid, 'beta', 'test', coalesce(v, 0), jsonb_build_object('what', p_what));
    return jsonb_build_object('ok', true);
end $function$;
update public.game_config set v = v - 'bagx', updated_at = now() where k = 'loot';
commit;
select 'ok' as rollback;
