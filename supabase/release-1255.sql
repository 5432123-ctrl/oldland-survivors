-- v1.25.5 上線：patch-potsrc.sql 的內容＋正式站停止隨機藥水產出（potdrop.on.prod = off）。兩個資料庫各套一次，可重複執行。
-- 只改 _run_drop、_raid_bag 與開關；不改存檔、玩家持有的藥水、信件、售價、恢復量、其他掉落與機率。
-- 還原：release-1255-rollback.sql（只關開關）；完整還原 patch-potsrc-rollback.sql。
begin;
-- @potdrop-begin
-- 治癒藥水的隨機產出（T-POTSRC，2026-12-25 創辦人）：副本怪物、精英、BOSS、多人團本、世界 BOSS 不再給藥水；藥水只從指定管道取得
--   （莉娜的道具商店 shop_buy、GM 信件、活動兌換 xmas_buy、新手階段禮包 nbpack_claim），讓「狩獵賺金幣 → 買藥水 → 再狩獵」循環。
--   分站開關 game_config 'potdrop'.on = { prod, beta }：'off'＝停止隨機產出；其他值或沒有設定＝照舊規則。
--   檢查點：_run_drop（精英）、_raid_bag（團本通關道具、世界 BOSS 獎勵與狩獵寶箱）。以後新增隨機獎勵一律不放藥水。
insert into public.game_config (k, v) values ('potdrop', '{"on":{"prod":"all","beta":"off"}}'::jsonb) on conflict (k) do nothing;
create or replace function public._pot_drop() returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v -> 'on' ->> coalesce(public._client() ->> 'ch', 'prod') from public.game_config gc where gc.k = 'potdrop'), 'all') <> 'off'
$$;
revoke all on function public._pot_drop() from public, anon, authenticated;
create or replace function public._raid_bag(p_bag jsonb) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
    out jsonb := '[]'::jsonb; e jsonb; o jsonb; tot numeric; r numeric; pick jsonb; lo integer; hi integer;
begin
    if jsonb_typeof(p_bag) is distinct from 'array' then return out; end if;
    for e in select x from jsonb_array_elements(p_bag) t(x) loop
        if jsonb_typeof(e -> 1) is distinct from 'array' or random() * 100 >= coalesce((e ->> 0)::numeric, 0) then continue; end if;
        select sum(greatest(coalesce((y ->> 1)::numeric, 0), 0)) into tot from jsonb_array_elements(e -> 1) t(y);
        if coalesce(tot, 0) <= 0 then continue; end if;
        r := random() * tot; pick := null;
        for o in select y from jsonb_array_elements(e -> 1) t(y) loop
            pick := o; r := r - greatest(coalesce((o ->> 1)::numeric, 0), 0);
            exit when r < 0;
        end loop;
        continue when left(pick ->> 0, 4) = 'pot_' and not public._pot_drop(); -- 藥水隨機產出停用的站：抽到藥水＝這一列沒有東西，不換成別的獎勵
        lo := greatest(coalesce((pick ->> 2)::integer, 1), 1); hi := greatest(coalesce((pick ->> 3)::integer, lo), lo);
        out := out || jsonb_build_array(jsonb_build_array(pick ->> 0, lo + floor(random() * (hi - lo + 1))::integer));
    end loop;
    return out;
end $$;
create or replace function public._run_drop(p_uid uuid, p_run uuid, p_src text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r     public.runs;
    c     jsonb := public._cfg();
    dg    jsonb;
    pq    jsonb;
    wl    jsonb;
    its   jsonb;
    pool  jsonb;
    b     jsonb;
    el    numeric;
    res   jsonb := '[]'::jsonb;
    add   jsonb := '[]'::jsonb;
    k     text;
    st    integer := 0;
    wh    integer;
    i     integer;
    pt    jsonb := null; -- 精英掉落的治癒藥水 [藥水, 瓶數]
    pr    numeric;
    pe    jsonb;
    bc    bigint;
begin
    select * into r from public.runs where id = p_run and user_id = p_uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.sup is not null then -- v1.18.3：已經被同一個帳號的新場次取代（同時開好幾場）。不擲掉落；記異常，一天 3 次以上通知營運
        perform public._flag(p_uid, 'run_sup', 2, public._today(), jsonb_build_object('run', p_run, 'src', left(p_src, 16), 'dg', r.dungeon, 'df', r.diff));
        update public.runs set supq = supq + 1 where id = p_run;
        -- T-A33：舊規則（同一天被拒 3 次就通報）會把「正常換裝置，舊裝置那一場還在打」誤判成多開。單一操作權開啟的站改成：
        --   同一天有 3 場以上「不同的」舊場次被取代後還在要求掉落才通報（換一次裝置只會有一場；被踢下線的裝置本來就會先被操作權擋下）
        if (public._seat_on() and (select count(*) from public.runs x where x.user_id = p_uid and x.sup >= (public._today()::timestamp at time zone 'Asia/Taipei') and (x.supq > 0 or x.id = p_run)) >= 3)
           or (not public._seat_on() and coalesce((select f.n from public.asset_flags f where f.user_id = p_uid and f.kind = 'run_sup' and f.dkey = public._today()), 0) >= 3) then
            perform public._sec_event('run_sup', p_uid, '同時進行多場副本並要求掉落', jsonb_build_object('msg', '已被新場次取代的副本仍在要求掉落（同一帳號同時開多場）；掉落已拒絕', 'dg', r.dungeon, 'df', r.diff), 3);
        end if;
        return jsonb_build_object('ok', false, 'reason', 'sup');
    end if;
    dg := c -> 'dg' -> r.dungeon; its := c -> 'items';
    if r.pv = 2 and jsonb_typeof(dg -> 'p2') = 'object' then dg := dg || (dg -> 'p2'); end if; -- v1.12.0 新節奏的場次：王的出現時間與精英上限用 p2 的時間軸（舊制場次 pv 0 照舊用 6:00 的規則，不放寬）
    dg := public._gear_g2(dg, c); -- v1.13.0 裝備池擴充：新版用戶端（版本 ≥ gn.cv）的場次用新規則的掉落池 g2；舊版用戶端照舊（品質機率、判定次數都不變）
    el := extract(epoch from now() - r.started_at);
    if p_src = 'lord' then
        if r.lords >= 1 then return jsonb_build_object('ok', true, 'items', '[]'::jsonb, 'stones', 0, 'wheel', r.wheel, 'board', r.board); end if; -- 同一場只擲一次
        if el < coalesce((dg ->> 'lt')::numeric, 600) - 10 then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.lt：終局王出現的秒數（v16 起 360；舊設定 600）
        b := dg -> 'lord';
    elsif p_src = 'king' then
        -- 一般王：kmax[難度] 次（普通・困難 1 次，地獄 2 次；沒有 kmax 的舊設定 2 次）。第二隻在終局（10:00）才出現
        if r.kings >= coalesce(public._at(dg -> 'kmax', r.diff)::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
        if el < coalesce((dg ->> 'kt')::numeric, 300) - 10 or (r.kings >= 1 and dg ? 'kmax' and el < coalesce((dg ->> 'lt')::numeric, 600) - 10) then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.kt：一般王出現的秒數
        b := dg -> 'king';
    else
        pool := dg -> 'mobs' -> p_src;
        if pool is null then return jsonb_build_object('ok', false, 'reason', 'src'); end if;
        if el < 60 or r.elites >= public._elite_cap(dg, r.diff, el) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if; -- 依出怪規則驗證精英數
    end if;
    -- 這個難度的掉落機率表（超過長度取最後一列）：精英用 pe，王・終局王用 pq。各擲一次，不保證掉裝備
    pq := case when b is null then coalesce(dg -> 'pe', c -> 'pe', c -> 'pq') when p_src = 'king' then coalesce(dg -> 'pk', c -> 'pk', c -> 'pq') else coalesce(dg -> 'pl', c -> 'pl', c -> 'pq') end; -- 精英 pe、王 pk、終局王 pl（舊設定：王與終局王共用 pq）；第三章起副本可以有自己的表（dg.pe／pk／pl）
    pq := pq -> least(r.diff, jsonb_array_length(pq) - 1);
    -- 還沒開放的品質（> qmax，例如金裝）直接截掉：機率不轉給其他品質，算沒掉
    select jsonb_agg(t.x order by t.i) into pq from jsonb_array_elements(pq) with ordinality t(x, i)
        where t.i <= coalesce((c ->> 'qmax')::integer, 5) + 1;
    if b is not null then pool := b; end if;
    k := public._gear_pick(pool, dg -> 'all', pq, c, r.cls);
    if k is not null then res := res || to_jsonb(k); end if;
    if b is not null then st := public._at(dg -> 'sb', r.diff)::integer;
    elsif random() < public._at(dg -> 'se', r.diff) then st := 1; end if;
    for k in select jsonb_array_elements_text(res) loop add := add || jsonb_build_array(jsonb_build_array(k, 1, 0)); end loop;
    -- 精英：治癒藥水另外擲一次（設定 pot.drop = [[藥水, 機率, 瓶數], …]，剩下的機率不掉），和裝備、強化石互不影響。藥水隨機產出停用的站（_pot_drop，2026-12-25）不擲
    if b is null and jsonb_typeof(c -> 'pot' -> 'drop') = 'array' and public._pot_drop() then
        pr := random();
        for pe in select jsonb_array_elements(c -> 'pot' -> 'drop') loop
            if pr < (pe ->> 1)::numeric then pt := jsonb_build_array(pe ->> 0, (pe ->> 2)::integer); exit; end if;
            pr := pr - (pe ->> 1)::numeric;
        end loop;
    end if;
    if p_src = 'lord' then
        wl := public._board_make(dg, r.diff, r.cls, c); -- 討伐寶箱：每場重新產生盤面，再依每格的機率抽一格
        wh := public._loot_pick(wl, 2, '[]'::jsonb, '{}'::jsonb);
        add := add || jsonb_build_array(jsonb_build_array(wl -> wh ->> 0, (wl -> wh ->> 1)::integer, 1));
    end if;
    update public.runs set loot = loot || add, stones = stones + st, wheel = coalesce(wh, wheel), board = coalesce(wl, board), last_at = now(),
        pdrop = case when pt is null then pdrop else coalesce(pdrop, '{}'::jsonb) || jsonb_build_object(pt ->> 0, coalesce((pdrop ->> (pt ->> 0))::integer, 0) + (pt ->> 1)::integer) end,
        elites = elites + case when b is null then 1 else 0 end,
        kings = kings + case when p_src = 'king' then 1 else 0 end,
        lords = lords + case when p_src = 'lord' then 1 else 0 end
        where id = p_run;
    -- 世界廣播：紫色以上的裝備掉落（門檻見 _bc_q；討伐寶箱的格子等轉盤演出、結算時才公告，見 _run_finish）
    for i in 0 .. jsonb_array_length(res) - 1 loop
        if coalesce((its -> (res ->> i) ->> 'q')::integer, 0) >= public._bc_q(2) then
            bc := coalesce(public._bc_add(p_uid, 'drop', 'd:' || p_run || ':' || (jsonb_array_length(r.loot) + i),
                jsonb_build_object('k', res ->> i, 'q', (its -> (res ->> i) ->> 'q')::integer, 'src', case when p_src in ('king', 'lord') then p_src else 'mob' end, 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
    end loop;
    return jsonb_build_object('ok', true, 'items', res, 'stones', st, 'wheel', wh, 'board', wl, 'pot', pt, 'bc', bc, 'tc', '[]'::jsonb); -- tc：副本不再掉魂魄（2026-12-09 移除），欄位留給還沒更新的用戶端
end $$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.25.5 取消隨機藥水產出上線', true);
update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"'), updated_at = now() where k = 'potdrop';
commit;
select (select v from public.game_config where k = 'potdrop') as potdrop, (select string_agg(p.proname || '=' || left(md5(replace(p.prosrc, chr(13), '')), 8), ' ' order by p.proname) from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in ('_raid_bag', '_run_drop', '_pot_drop')) as fn;
