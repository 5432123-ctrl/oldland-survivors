-- v1.18.1 新手體驗與初期生存經濟：由 tools/gen-patch-1181.mjs 從 supabase/schema.sql 產生，不要手改。
-- 1. _save_guard：初心者禮包藥水改成 { 藥水: 瓶數 }（舊的數字格式仍相容）　2. submit_clear：死騎降臨資格場次不寫通關秒數　3. 命危・死騎降臨（runs.ng、game_config 'ng'、ng_roll、ng_fire）　4. 初心者藥水價（_pot_nb、shop_buy；設定 pot.nb）
-- 可重複執行；不改玩家資料、存檔與資產。正式站：先跑這個檔，再換 loot 設定，最後換用戶端。還原：patch-1181-rollback.sql
begin;
create or replace function public._pot_nb(p_d jsonb, p_c jsonb) returns numeric
language plpgsql immutable set search_path = '' as $$
declare
    nb jsonb := p_c -> 'pot' -> 'nb';
    lv numeric;
    i  integer;
begin
    if jsonb_typeof(nb) is distinct from 'object' or jsonb_typeof(nb -> 'lv') is distinct from 'array' or jsonb_typeof(nb -> 'k') is distinct from 'array' then return 1; end if;
    select coalesce(max(case when jsonb_typeof(x -> 'lv') = 'number' then (x ->> 'lv')::numeric end), 1) into lv
        from jsonb_each(case when jsonb_typeof(p_d -> 'job') = 'object' then p_d -> 'job' else '{}'::jsonb end) j(k, x);
    for i in 0 .. least(jsonb_array_length(nb -> 'lv'), jsonb_array_length(nb -> 'k')) - 1 loop
        if jsonb_typeof(nb -> 'lv' -> i) = 'number' and jsonb_typeof(nb -> 'k' -> i) = 'number' and lv < (nb -> 'lv' ->> i)::numeric then
            return least(greatest((nb -> 'k' ->> i)::numeric, 0.1), 1);
        end if;
    end loop;
    return 1;
end $$;
revoke execute on function public._pot_nb(jsonb, jsonb) from public, anon, authenticated;

create or replace function public._save_guard(p_new jsonb, p_old jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c      jsonb := public._cfg();
    its    jsonb;
    val    jsonb;
    d      jsonb := p_new;
    rem    jsonb := '{}'::jsonb;   -- 受管制道具還能放幾個（= 雲端的數量）
    fixed  boolean := false;
    v      jsonb;
    k      text;
    key    text;
    i      integer;
    n      integer;
    have   integer;
    box    jsonb := '[]'::jsonb;
    v_old  numeric;
    v_new  numeric;
    allow  numeric := 0;
    gold   numeric;
    ex     numeric;
    nov0   boolean := coalesce(p_old -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null'); -- 雲端：已經領過初心者禮包
    nov1   boolean;
begin
    if c is null or jsonb_typeof(d) <> 'object' then return jsonb_build_object('d', d, 'fixed', false); end if;
    its := c -> 'items'; val := c -> 'val';
    if nov0 and coalesce(d -> 'gift' ->> 'novice', '') in ('', '0', 'false', 'null') then -- 領過的標記不能清掉
        d := d || jsonb_build_object('gift', case when jsonb_typeof(d -> 'gift') = 'object' then d -> 'gift' else '{}'::jsonb end || jsonb_build_object('novice', p_old -> 'gift' -> 'novice'));
        fixed := true;
    end if;
    nov1 := not nov0 and coalesce(d -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null'); -- 這次存檔才領
    for v in select t.x from public._inv(p_old) t(x) loop
        k := v ->> 'k';
        rem := rem || jsonb_build_object(k, coalesce((rem ->> k)::integer, 0) + greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1));
    end loop;
    if nov1 and jsonb_typeof(c -> 'pot' -> 'gift') = 'number' then -- 初心者禮包的紅水（舊格式：數字＝紅水瓶數）
        rem := rem || jsonb_build_object('pot_r', coalesce((rem ->> 'pot_r')::integer, 0) + least(greatest((c -> 'pot' ->> 'gift')::integer, 0), 999));
    elsif nov1 and jsonb_typeof(c -> 'pot' -> 'gift') = 'object' then -- v1.18.1：{ 藥水: 瓶數 }，只認設定裡的治癒藥水
        for key in select x from jsonb_array_elements_text(coalesce(c -> 'pot' -> 'list', '[]'::jsonb)) t(x) loop
            continue when jsonb_typeof(c -> 'pot' -> 'gift' -> key) <> 'number';
            rem := rem || jsonb_build_object(key, coalesce((rem ->> key)::integer, 0) + least(greatest((c -> 'pot' -> 'gift' ->> key)::integer, 0), 999));
        end loop;
    end if;
    if jsonb_typeof(d -> 'bag') = 'array' then
        for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
            v := d -> 'bag' -> i;
            continue when jsonb_typeof(v) <> 'object';
            k := coalesce(v ->> 'k', '');
            continue when val ? k;
            n := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
            have := coalesce((rem ->> k)::integer, 0);
            if have >= n then rem := rem || jsonb_build_object(k, have - n);
            elsif have > 0 then rem := rem || jsonb_build_object(k, 0); d := jsonb_set(d, array['bag', i::text, 'n'], to_jsonb(have)); fixed := true;
            else d := jsonb_set(d, array['bag', i::text], 'null'::jsonb); fixed := true; end if;
        end loop;
    end if;
    if jsonb_typeof(d -> 'eq') = 'object' then
        for key, v in select t.kk, t.x from jsonb_each(d -> 'eq') t(kk, x) loop
            continue when jsonb_typeof(v) <> 'object';
            k := coalesce(v ->> 'k', '');
            continue when val ? k;
            have := coalesce((rem ->> k)::integer, 0);
            if have >= 1 then rem := rem || jsonb_build_object(k, have - 1);
            else d := jsonb_set(d, array['eq', key], 'null'::jsonb); fixed := true; end if;
        end loop;
    end if;
    if jsonb_typeof(d -> 'box') = 'array' then
        for v in select t.x from jsonb_array_elements(d -> 'box') with ordinality t(x, i) order by t.i loop
            if jsonb_typeof(v) <> 'object' then fixed := true; continue; end if;
            k := coalesce(v ->> 'k', '');
            if val ? k then box := box || jsonb_build_array(v); continue; end if;
            n := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
            have := coalesce((rem ->> k)::integer, 0);
            if have >= n then rem := rem || jsonb_build_object(k, have - n); box := box || jsonb_build_array(v);
            elsif have > 0 then rem := rem || jsonb_build_object(k, 0); box := box || jsonb_build_array(v || jsonb_build_object('n', have)); fixed := true;
            else fixed := true; end if;
        end loop;
        d := jsonb_set(d, '{box}', box);
    end if;
    -- 總值
    select coalesce(sum((coalesce((val ->> (t.x ->> 'k'))::numeric, 0) + coalesce((its -> (t.x ->> 'k') ->> 'sell')::numeric, 0))
        * greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0) into v_old from public._inv(p_old) t(x);
    select coalesce(sum((coalesce((val ->> (t.x ->> 'k'))::numeric, 0) + coalesce((its -> (t.x ->> 'k') ->> 'sell')::numeric, 0))
        * greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0) into v_new from public._inv(d) t(x);
    v_old := v_old + case when jsonb_typeof(p_old -> 'gold') = 'number' then (p_old ->> 'gold')::numeric else 0 end;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    v_new := v_new + gold;
    if nov1 then
        allow := allow + coalesce((val ->> 'nb_box')::numeric, 0);
    end if;
    allow := allow + greatest(0, public._meta_refund(p_old -> 'meta') - public._meta_refund(d -> 'meta'));
    ex := v_new - v_old - allow;
    if ex > 0 then
        fixed := true;
        if gold >= ex then d := jsonb_set(d, '{gold}', to_jsonb(gold - ex));
        else return jsonb_build_object('d', p_old, 'fixed', true, 'reset', true); end if;
    end if;
    return jsonb_build_object('d', d, 'fixed', fixed);
end $$;

create or replace function public.submit_clear(p_dungeon text, p_diff integer, p_secs integer, p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if p.id is null or p.banned then raise exception 'not allowed' using errcode = '42501'; end if;
    if public._ops_gate(null, null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護
    if coalesce(p_dungeon, '') !~ '^[a-z0-9_]{1,24}$' or p_diff is null or p_diff not between 0 and 9 or p_secs is null or p_secs not between 60 and 7200 then
        raise exception 'bad record' using errcode = '22023';
    end if;
    -- v1.18.1：有「命危・死騎降臨」資格的場次（新手的第一次普通通關，runs.ng > 0）不進通關秒數紀錄（見 @ng 段落）
    if coalesce((select x.ng from public.runs x where x.user_id = uid and x.dungeon = p_dungeon and x.diff = p_diff and x.started_at > now() - make_interval(secs => p_secs + 900) order by x.started_at desc limit 1), 0) > 0 then -- 這個副本・難度最近的一場
        return jsonb_build_object('ok', true, 'ng', true);
    end if;
    -- v1.12.0：紀錄依場次規則分開（pv：0 舊制／2 新節奏，和 run_start 同一個判斷），新舊時間軸的秒數不互相覆蓋
    insert into public.clear_records as r (dungeon, diff, user_id, secs, cls, pv) values (p_dungeon, p_diff, uid, p_secs, left(coalesce(p_cls, ''), 12), public._pace_pv((select g.v from public.game_config g where g.k = 'loot') -> 'dg' -> p_dungeon))
        on conflict (dungeon, diff, user_id, pv) do update set secs = excluded.secs, cls = excluded.cls, at = now() where excluded.secs < r.secs;
    return jsonb_build_object('ok', true);
end $$;

create or replace function public.shop_buy(p_k text, p_rev integer, p_n integer default 1) returns jsonb
language plpgsql security definer set search_path = '' as $$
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
        price := round(price * public._pot_nb(d, c)); -- 初心者藥水價（v1.18.1）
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
end $$;

-- @ng-begin
-- ───────────────────────── 命危・死騎降臨（v1.18.1：新手第一次普通通關的保護） ─────────────────────────
-- 帳號還沒有任何普通難度的首次通關時，出征普通副本的那一場有「死騎降臨」的資格：角色快倒下時，死亡騎士的力量降臨救下他（用戶端演出，見 game.js 的 ngGo）。
--   * 資格只由伺服器在開場時決定（ng_roll）：帳號沒有普通難度的首次通關（run_firsts diff 0，或存檔裡的通關數）、這一場是普通難度、不是測試場次、開場 2 分鐘內才問。
--     以帳號為單位：換職業、換裝置、訪客綁定 Google 都是同一個帳號，不會重新拿到資格；通關後（run_firsts 有紀錄）永久結束。
--   * 濫用上限：真的降臨過（ng = 2）的場次每個帳號最多 max 場（預設 3），之後的場次沒有資格——反覆半途離開不能無限拿到保護。
--   * 這一場的戰利品、金幣、JOB 經驗照一般規則結算（保護只是不讓角色倒下，不加任何收益）；
--     有資格的場次不寫通關秒數紀錄（submit_clear 跳過，最快通關與資產監控不受影響）。
--   * 降臨時用戶端登記一次（ng_fire，不等回覆、不擋戰鬥、沒有全服廣播）。戰鬥在用戶端執行，伺服器只保證資格與次數。
--   * 設定 game_config 'ng'：on（正式站／Beta 各自 off／tester／all）、max、form（變身）、secs（第一次降臨的秒數）、re（之後每次再臨的秒數）。
alter table public.runs add column if not exists ng smallint not null default 0; -- 0 沒有資格／1 有資格／2 死騎降臨過
insert into public.game_config (k, v) values ('ng', '{"on":{"prod":"off","beta":"all"},"max":3,"form":"dk","secs":90,"re":30}'::jsonb) on conflict (k) do nothing;
create or replace function public._ng_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select g.v from public.game_config g where g.k = 'ng'), '{}'::jsonb)
$$;

-- 出征後呼叫一次。回傳 { ok: true, ng: { f 變身, secs, re } | null } 或 { ok: false, reason: banned | off | norun }
create or replace function public.ng_roll(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._ng_cfg();
    r   public.runs;
    sv  jsonb;
    f   text := coalesce(nullif(c ->> 'form', ''), 'dk');
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._aw_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    res := jsonb_build_object('ok', true, 'ng', jsonb_build_object('f', f, 'secs', least(greatest(coalesce((c ->> 'secs')::integer, 90), 30), 180), 're', least(greatest(coalesce((c ->> 're')::integer, 30), 10), 90)));
    if r.ng > 0 then return res; end if; -- 同一場重問（網路重送）：同樣的答案
    if r.diff <> 0 or r.started_at < now() - interval '2 minutes' then return jsonb_build_object('ok', true, 'ng', null); end if;
    if exists (select 1 from public.run_firsts x where x.user_id = uid and x.diff = 0) then return jsonb_build_object('ok', true, 'ng', null); end if;
    select s.data into sv from public.saves s where s.user_id = uid;
    if exists (select 1 from jsonb_each(case when jsonb_typeof(sv -> 'dg') = 'object' then sv -> 'dg' else '{}'::jsonb end) e
               where jsonb_typeof(e.value) = 'object' and jsonb_typeof(e.value -> 'clear') = 'number' and (e.value ->> 'clear')::numeric > 0) then
        return jsonb_build_object('ok', true, 'ng', null); -- 存檔裡已經有通關（首次通關紀錄之前的老玩家）
    end if;
    if (select count(*) from public.runs x where x.user_id = uid and x.ng = 2) >= greatest(coalesce((c ->> 'max')::integer, 3), 0) then return jsonb_build_object('ok', true, 'ng', null); end if;
    update public.runs set ng = 1 where id = p_run;
    return res;
end $$;

-- 降臨的當下登記一次（重送無害）。回傳 { ok: true } 或 { ok: false, reason: none }
create or replace function public.ng_fire(p_run uuid, p_t integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   public.runs;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found or r.ng = 0 then
        if found then perform public._flag(uid, 'ng_forge', 2, public._today(), jsonb_build_object('run', p_run)); end if; -- 沒有資格的場次要求登記：正常的用戶端不會發生
        return jsonb_build_object('ok', false, 'reason', 'none');
    end if;
    if r.ng = 1 then update public.runs set ng = 2 where id = p_run; end if;
    return jsonb_build_object('ok', true);
end $$;

revoke execute on function public._ng_cfg() from public, anon, authenticated;
revoke execute on function public.ng_roll(uuid), public.ng_fire(uuid, integer) from public, anon;
grant execute on function public.ng_roll(uuid), public.ng_fire(uuid, integer) to authenticated;
-- @ng-end
commit;
notify pgrst, 'reload schema';
