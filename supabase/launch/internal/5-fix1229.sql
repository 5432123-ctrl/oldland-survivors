-- 內測服＋Beta 共用資料庫：候選版 ?v=378 上線後的補強（P2-01A 競速紀錄可信下限、P2-03A 重大異常通報與營運快照、P0-12H 新手禮包強化材料綁定）。由 tools/gen-patch-fix1229.mjs 產生，不要手改。
-- 不動玩家存檔、不需要維護；綁定數量的畫面在 ?v=379（舊頁面照常能玩，只是不會顯示綁定）。只能在套過 52449da 版 schema.sql 的內測服資料庫執行一次；公開測試服開服時用整份 schema.sql，不用這一份。
begin;
set local lock_timeout = '5s';
set local check_function_bodies = off;
do $guard$ declare r record; begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    for r in select * from (values
        ('_asset_check()', '275513db452321587c06576ed1236ac3'),
        ('_asset_keep(jsonb,jsonb,jsonb)', '9fa4ca68e568d635e0538e63fca05827'),
        ('_clear_put(runs)', '6e9d26369dd4ecc8bbcbbd13499e6a2b'),
        ('_ops_notify_push()', '6e5d8de08280c147cc02925ec99f8cf6'),
        ('_retain_tick()', '01bbaf6cb268b010c936831c352e3f93'),
        ('_sfirst(runs,integer)', '5bac1aacfd1aa291db6337a7a5a713a5'),
        ('_tr_take(uuid,jsonb,jsonb,jsonb)', 'ab3cd151a252e2e5c67819a07e32bea4'),
        ('bless_craft(integer,integer)', 'a77792e04c90bf13e0df1018ed4de2f8'),
        ('char_view(text)', '851307327ba7c4ac7fae45899ef30843'),
        ('dg_fast_get()', '5925ee4af5d8cb29213043f2d072e97d'),
        ('enhance_bless(integer,integer,text)', 'dcc93eea69bc2f8c6bac926d391b5e53'),
        ('enhance_item(integer,integer)', 'b502e60cdb58fb299876e5de8e9baa66'),
        ('nbpack_claim(integer,text,integer)', '8a8561380589f15d88787cfb60342c4b'),
        ('ops_snapshot()', '1f98b86c48167dc8c278af4d403e0f5f'),
        ('save_put(jsonb,integer,boolean)', 'de939b9e797314f833bced70ae2264e8'),
        ('stall_open(text,integer,integer,integer,jsonb,integer,text)', 'a227f211520372f745737b9ce979850a'),
        ('submit_clear(text,integer,integer,text)', 'f602ae0bad7f3770bc49b5c5724a1f7e')) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（可能已經套過）：停止，什麼都沒有改', r.sig; end if;
    end loop;
end $guard$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '候選版補強：競速可信下限、異常通報、強化材料綁定', true);
insert into public.game_config (k, v) values ('clear_min', '{"forge":[30,35,30],"castle":[20,25,25]}'::jsonb) on conflict (k) do nothing;
insert into public.game_config (k, v) values ('econwatch', '{"mul":2,"days":3,"users":20}'::jsonb) on conflict (k) do nothing;

CREATE OR REPLACE FUNCTION public._clear_min(p_c jsonb, p_dg text, p_diff integer, p_pv integer)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select ceil(coalesce((case when p_pv = 2 then p_c -> 'dg' -> p_dg -> 'p2' ->> 'lt' else p_c -> 'dg' -> p_dg ->> 'lt' end)::numeric, 1)
        + coalesce((select public._at(g.v -> p_dg, p_diff) from public.game_config g where g.k = 'clear_min' and jsonb_typeof(g.v -> p_dg) = 'array'), 0))::integer
$function$;

CREATE OR REPLACE FUNCTION public._clear_secs(p_r runs)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select greatest(ceil(extract(epoch from p_r.lord_at - p_r.started_at)),
        coalesce((case when p_r.pv = 2 then public._cfg() -> 'dg' -> p_r.dungeon -> 'p2' ->> 'lt' else public._cfg() -> 'dg' -> p_r.dungeon ->> 'lt' end)::numeric, 1))::integer
        where p_r.lord_at is not null and p_r.started_at is not null
$function$;

CREATE OR REPLACE FUNCTION public._econ_watch()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    c   jsonb := coalesce((select g.v from public.game_config g where g.k = 'econwatch'), '{}'::jsonb);
    mul numeric := greatest(coalesce((c ->> 'mul')::numeric, 2), 1.1);
    d0  date := (now() at time zone 'Asia/Taipei')::date;
    r   record;
    n   integer := 0;
begin
    for r in
        with u as (select p.day, count(distinct p.user_id) as n from public.play_day p where p.env = 'prod' and p.role = 'player' and p.day between d0 - 7 and d0 group by 1),
             e as (select x.day, public._econ_kind(x.m) as kd, sum(x.v) as v from public.econ_daily x where x.env = 'prod' and x.role = 'player' and x.day between d0 - 7 and d0 and public._econ_kind(x.m) in ('faucet', 'dia_faucet')
                      and (x.m like 'gold\_in:%' or x.m like 'dia\_in:%') group by 1, 2),
             a as (select e.kd, u.day, e.v, u.n, e.v / u.n as per from e join u on u.day = e.day where u.n > 0)
        select t.kd, t.v, t.n, t.per, h.mx, h.dn from a t cross join lateral (select max(y.per) as mx, count(*) as dn from a y where y.kd = t.kd and y.day < d0) h
         where t.day = d0 and t.n >= coalesce((c ->> 'users')::integer, 20) and h.dn >= coalesce((c ->> 'days')::integer, 3) and h.mx > 0 and t.per > h.mx * mul
    loop
        continue when exists (select 1 from public.ops_events o where o.dkey = 'econ_hi:' || r.kd || ':' || d0);
        perform public._event('econ', 3, case r.kd when 'faucet' then '金幣' else '鑽石' end || '產出超過平日上限',
            jsonb_build_object('msg', '今天平均每人 ' || round(r.per) || '，前 ' || r.dn || ' 天最高 ' || round(r.mx) || '（超過 ' || mul || ' 倍）；今天合計 ' || round(r.v) || '、出征 ' || r.n || ' 人', 'kind', r.kd, 'sum', r.v, 'users', r.n, 'per', round(r.per, 1), 'max7', round(r.mx, 1)),
            'econ_hi:' || r.kd || ':' || d0, 'urgent', 'prod', 'system');
        n := n + 1;
    end loop;
    return n;
end $function$;

CREATE OR REPLACE FUNCTION public._mat_b(p_d jsonb, p_k text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
    select case when jsonb_typeof(p_d -> 'mb' -> p_k) = 'number' then least(greatest(floor((p_d -> 'mb' ->> p_k)::numeric), 0), public._mat_n(p_d, p_k))::integer else 0 end
$function$;

CREATE OR REPLACE FUNCTION public._mat_free(p_d jsonb, p_k text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$ select public._mat_n(p_d, p_k) - public._mat_b(p_d, p_k) $function$;

CREATE OR REPLACE FUNCTION public._mat_n(p_d jsonb, p_k text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
    select least(coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0), 1000000000)::integer from public._inv_all(p_d) t(x) where t.x ->> 'k' = p_k
$function$;

CREATE OR REPLACE FUNCTION public._mat_set(p_d jsonb, p_k text, p_n integer)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
    select case when m.v = '{}'::jsonb then p_d - 'mb' else p_d || jsonb_build_object('mb', m.v) end
    from (select (case when jsonb_typeof(p_d -> 'mb') = 'object' then p_d -> 'mb' else '{}'::jsonb end) - p_k || case when coalesce(p_n, 0) > 0 then jsonb_build_object(p_k, p_n) else '{}'::jsonb end as v) m
$function$;

CREATE OR REPLACE FUNCTION public._mat_use(p_d jsonb, p_k text, p_n integer)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
    select case when jsonb_typeof(p_d -> 'mb') = 'object' then public._mat_set(p_d, p_k, greatest(public._mat_b(p_d, p_k) - greatest(coalesce(p_n, 0), 0), 0)) else p_d end
$function$;

CREATE OR REPLACE FUNCTION public._record_void(p_user uuid, p_dungeon text, p_diff integer, p_why text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a jsonb; b jsonb;
begin
    if length(btrim(coalesce(p_why, ''))) < 2 then raise exception '要寫原因' using errcode = '22023'; end if;
    with x as (delete from public.clear_records r where r.user_id = p_user and r.dungeon = p_dungeon and r.diff = p_diff returning r.*) select jsonb_agg(to_jsonb(x)) into a from x;
    with x as (delete from public.dg_sfirst s where s.user_id = p_user and s.dungeon = p_dungeon and s.diff = p_diff returning s.*) select jsonb_agg(to_jsonb(x)) into b from x;
    delete from public.world_bc w where w.kind = 'sfirst' and w.user_id = p_user and w.data ->> 'dg' = p_dungeon and (w.data ->> 'df')::integer = p_diff and b is not null;
    if a is not null or b is not null then
        insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'record_void', p_user, jsonb_build_object('dg', p_dungeon, 'diff', p_diff, 'why', p_why, 'fast', a, 'first', b));
    end if;
    return jsonb_build_object('ok', a is not null or b is not null, 'fast', coalesce(jsonb_array_length(a), 0), 'first', coalesce(jsonb_array_length(b), 0));
end $function$;

CREATE OR REPLACE FUNCTION public._asset_check()
 RETURNS TABLE(user_id uuid, kind text, sev integer, dkey text, detail jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    a    jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'assets'), '{}'::jsonb);
    j    jsonb := c -> 'job';
begin
    if c is null then return; end if;
    return query
        with it as (select s.user_id, s.data, l.loc, l.x, l.x ->> 'k' as k, public._ju(l.x) as u,
                           (c -> 'items' -> (l.x ->> 'k') ->> 'q')::integer as q, (c -> 'items' -> (l.x ->> 'k')) ? 'sell' as gear,
                           (c -> 'items' -> (l.x ->> 'k')) is not null or (c -> 'val') ? (l.x ->> 'k') or (c -> 'stack') ? (l.x ->> 'k') as known,
                           greatest(coalesce(case when jsonb_typeof(l.x -> 'n') = 'number' then (l.x ->> 'n')::numeric end, 1), 1) as amt,
                           coalesce(case when jsonb_typeof(l.x -> 'e') = 'number' then (l.x ->> 'e')::numeric end, 0) as e
                    from public.saves s cross join lateral public._inv_loc(s.data) l)
        -- 重複識別碼（同一個存檔裡兩個道具用同一個 u）
        select it.user_id, 'dup_uid' as kind, 3 as sev, 'u' || it.u as dkey, jsonb_build_object('u', it.u, 'items', jsonb_agg(jsonb_build_object('k', it.k, 'loc', it.loc, 'e', it.e))) as detail
            from it where it.u is not null group by it.user_id, it.u having count(*) > 1
        union all -- 識別碼超過存檔的配號計數（不是伺服器配出來的）
        select it.user_id, 'uid_ahead', 2, 'u' || it.u, jsonb_build_object('u', it.u, 'k', it.k, 'loc', it.loc, 'uid', it.data -> 'uid') from it
            where it.u is not null and it.u > coalesce(case when jsonb_typeof(it.data -> 'uid') = 'number' then (it.data ->> 'uid')::numeric end, 0)
        union all -- 不存在的道具
        select it.user_id, 'unknown_item', 2, it.k || '@' || it.loc, jsonb_build_object('k', it.k, 'loc', it.loc, 'n', sum(it.amt)) from it where not it.known group by it.user_id, it.k, it.loc
        union all -- 還沒開放的品質
        select it.user_id, 'locked_q', 3, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'q', it.q) from it where it.gear and it.q > coalesce((c ->> 'qmax')::integer, 5)
        union all -- 強化等級異常：超過 +15、不是整數、或不能強化的裝備有強化值
        select it.user_id, 'enh_bad', 3, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'e', it.e) from it
            where it.e > 15 or it.e <> floor(it.e) or (it.e > 0 and not exists (select 1 from public.enh_items ei where ei.k = it.k))
        union all -- 堆疊數量超過上限
        select it.user_id, 'stack_bad', 2, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'n', it.amt, 'max', coalesce((c -> 'stack' ->> it.k)::numeric, 1)) from it
            where it.amt > coalesce((c -> 'stack' ->> it.k)::numeric, 1)
        union all -- 藍裝以上卻沒有任何履歷（基準之後取得的裝備都應該有）
        select it.user_id, 'no_origin', 2, 'u' || it.u, jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'q', it.q, 'e', it.e) from it
            where it.gear and it.q >= 2 and it.u is not null and not exists (select 1 from public.asset_log l where l.user_id = it.user_id and l.u = it.u and l.k = it.k)
        union all -- 持有件數偏高（統計註記）
        select it.user_id, 'gear_count', 1, 'q' || it.q, jsonb_build_object('q', it.q, 'n', count(*)) from it where it.gear and it.q >= 3 group by it.user_id, it.q
            having count(*) >= coalesce((a ->> (case when it.q = 3 then 'q3_hi' else 'q4_hi' end))::integer, 8)
        union all -- 倉庫格數超過上限
        select s.user_id, 'wh_over', 2, '', jsonb_build_object('n', jsonb_array_length(s.data -> 'wh'), 'max', coalesce((c ->> 'wh')::integer, 96)) from public.saves s
            where jsonb_typeof(s.data -> 'wh') = 'array' and jsonb_array_length(s.data -> 'wh') > coalesce((c ->> 'wh')::integer, 96)
        union all -- 金幣持有偏高（統計註記）
        select s.user_id, 'gold_high', 1, '', jsonb_build_object('gold', s.data -> 'gold') from public.saves s
            where jsonb_typeof(s.data -> 'gold') = 'number' and (s.data ->> 'gold')::numeric >= coalesce((a ->> 'gold_hi')::numeric, 1000000)
        union all -- 已經賣出或交易出去的裝備，還在原本帳號的存檔裡（同一個識別碼不應該同時存在兩邊；從備份還原存檔也會出現，需要人看）
        select it.user_id, 'moved_dup', 3, 'u' || it.u, jsonb_build_object('u', it.u, 'k', it.k, 'loc', it.loc, 'e', it.e, 'ev', o.ev, 'at', o.at, 'to', o.ref -> 'to', 'to_u', o.ref -> 'to_u') from it
            join lateral (select l.ev, l.at, l.ref from public.asset_log l where l.user_id = it.user_id and l.u = it.u and l.k = it.k and l.ev in ('stall_sold', 'trade_out') order by l.id desc limit 1) o on true where it.gear and it.u is not null
        union all -- 攤位保管中的裝備，同時還在攤主的存檔裡
        select it.user_id, 'stall_dup', 3, 'u' || it.u, jsonb_build_object('u', it.u, 'k', it.k, 'loc', it.loc, 'item', i.id, 'stall', i.stall_id) from it
            join public.stall_items i on i.seller = it.user_id and i.u = it.u and i.k = it.k and i.state = 'on' and i.qty is null where it.u is not null
        union all -- 攤位到期超過 1 小時還沒收攤寄回（排程沒有執行或收攤失敗；市場暫停中的不算）
        select st.user_id, 'stall_stuck', 2, 's' || st.id, jsonb_build_object('stall', st.id, 'env', st.env, 'left', st.left_n, 'exp', st.expires_at) from public.stalls st
            where st.closed_at is null and st.expires_at < now() - interval '1 hour' and public._ops_hold('market', st.env) is null
        union all -- 鑽石比所有合法入帳加起來還多。合法入帳＝一般信件＋月卡每日鑽石＋擺攤所得＋其他伺服器函式的入帳（鑽石逐筆紀錄 dia_log；
                  --   存檔上傳與直接改資料庫的變動不算入帳，信件與月卡已經單獨計算）
        select s.user_id, 'dia_mismatch', 3, '', jsonb_build_object('dia', s.data -> 'dia', 'mailed', coalesce(md.d, 0), 'mcard', coalesce((select sum(l.n) from public.mcard_log l where l.user_id = s.user_id and l.ev = 'daily'), 0), 'stall', sd.d, 'other', dl.d) from public.saves s
            cross join lateral (select coalesce(sum(i.net), 0) as d from public.stall_items i join public.mails m on m.id = i.mail_id where i.seller = s.user_id and i.cur = 'dia' and i.state = 'sold' and m.claimed_at is not null) sd
            cross join lateral (select coalesce(sum(g.d), 0) as d from public.dia_log g where g.user_id = s.user_id and g.d > 0 and g.src <> 'sql' and not g.fns && array['save_put', 'mail_claim', 'mcard_daily']) dl
            left join (select ml.user_id, sum((me.x ->> 'n')::numeric) as d from public.mails ml cross join lateral jsonb_array_elements(ml.items) me(x) where ml.claimed_at is not null and me.x ->> 'k' = 'dia' group by 1) md on md.user_id = s.user_id
            where jsonb_typeof(s.data -> 'dia') = 'number' and (s.data ->> 'dia')::numeric > coalesce(md.d, 0) + sd.d + dl.d + coalesce((select sum(l.n) from public.mcard_log l where l.user_id = s.user_id and l.ev = 'daily'), 0)
        union all -- 鑽石因為用戶端存檔而增加（存檔不能帶入鑽石，正常不會發生）
        select l.user_id, 'dia_src', 3, l.id::text, jsonb_build_object('d', l.d, 'b', l.b, 'a', l.a, 'at', l.at) from public.dia_log l where l.src = 'save_put' and l.d > 0 and l.at > now() - interval '7 days'
        union all -- 通關時間比終局王出場還早
        select cr.user_id, 'fast_clear', 2, cr.dungeon || '@' || cr.diff, jsonb_build_object('dg', cr.dungeon, 'diff', cr.diff, 'secs', cr.secs, 'at', cr.at) from public.clear_records cr where cr.sv and cr.secs < public._clear_min(c, cr.dungeon, cr.diff, cr.pv) -- 可信下限（_clear_min）。結算當下就擋掉的由 _clear_put 直接記異常；這裡查的是下限調高之後才不合格的舊紀錄
        union all -- JOB 經驗超過帳號存在時間內可能取得的上限（每小時 2 萬）
        select s.user_id, 'job_fast', 2, t.cls, jsonb_build_object('cls', t.cls, 'lv', t.lv, 'hours', round((extract(epoch from now() - p.created_at) / 3600)::numeric, 1)) from public.saves s
            join public.profiles p on p.id = s.user_id
            cross join lateral (select jj.k as cls, (public._job_lvxp(jj.v, j) ->> 'lv')::integer as lv from jsonb_each(case when jsonb_typeof(s.data -> 'job') = 'object' then s.data -> 'job' else '{}'::jsonb end) jj(k, v)) t
            where j is not null and t.lv > 1
              and (select coalesce(sum(public._job_need(j -> 'curve', g.i)), 0) from generate_series(1, t.lv - 1) g(i)) > 20000 * (extract(epoch from now() - p.created_at) / 3600 + 1)
        union all -- 24 小時內取得紫裝以上的件數偏高（統計註記：運氣好不代表作弊）
        select l.user_id, 'lucky', 1, public._today(), jsonb_build_object('n', count(*), 'items', jsonb_agg(jsonb_build_object('k', l.k, 'ev', l.ev, 'at', l.at))) from public.asset_log l
            where l.at > now() - interval '24 hours' and l.q >= 3 and l.ev in ('drop', 'wheel', 'spin') group by l.user_id
            having count(*) >= coalesce((a ->> 'lucky')::integer, 4);
end $function$;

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

CREATE OR REPLACE FUNCTION public._clear_put(p_r runs)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    sc integer := public._clear_secs(p_r);
    rw numeric;
    mn integer;
begin
    if sc is null then return null; end if;
    if coalesce(p_r.ng, 0) > 0 or coalesce(p_r.is_test, false) then return sc; end if;
    begin
        rw := extract(epoch from p_r.lord_at - p_r.started_at); mn := public._clear_min(public._cfg(), p_r.dungeon, p_r.diff, coalesce(p_r.pv, 0)); -- 用沒有補到終局王時間的原始秒數比
        if rw < mn then
            perform public._flag(p_r.user_id, 'fast_clear', 2, p_r.dungeon || '@' || p_r.diff, jsonb_build_object('run', p_r.id, 'dg', p_r.dungeon, 'diff', p_r.diff, 'secs', round(rw, 1), 'min', mn));
            return sc;
        end if;
        insert into public.clear_records as r (dungeon, diff, user_id, secs, cls, pv, rv, sv) values (p_r.dungeon, p_r.diff, p_r.user_id, sc,
            case when public._cls_base(p_r.cls, public._cfg()) in ('knight', 'mage', 'archer', 'swordsman') then p_r.cls else '' end, -- 只記認得的職業（出征時的職業是用戶端送的文字；二轉在 run_start 已核對資格）
            coalesce(p_r.pv, 0), coalesce(p_r.revives, 0), true) -- rv：這一場的死亡復活次數；sv：伺服器量的
            on conflict (dungeon, diff, user_id, pv) do update set secs = excluded.secs, cls = excluded.cls, rv = excluded.rv, sv = true, at = now() where excluded.secs < r.secs or not r.sv;
    exception when others then null;
    end;
    return sc;
end $function$;

CREATE OR REPLACE FUNCTION public._ops_notify_push()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    e   record;
    msg text;
    req bigint;
    n   integer := 0;
    tw  text;
    sq  integer;
    ids bigint[];
    tot integer;
begin
    if to_regclass('net._http_response') is not null then
        execute $q$
            update public.ops_events x set nstate = 'failed',
                   nerr = left(coalesce('HTTP ' || r.status_code, '') || coalesce(' ' || r.error_msg, '') || case when r.timed_out then ' timeout' else '' end, 200)
              from net._http_response r
             where x.nstate = 'sent' and x.nreq = r.id and (r.status_code is null or r.status_code not between 200 and 299)
        $q$;
    end if;
    if public._ops_tg() is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return 0; end if;
    -- v1.18.3：安全異常（kind = 'security'，_sec_event）也推播；只推 urgent，每小時最多 6 則（大量帳號同時觸發時不洗版，其餘留在事件中心，下一輪再送）
    sq := greatest(6 - (select count(*) from public.ops_events x where x.kind = 'security' and x.nsent_at > now() - interval '1 hour')::integer, 0);
    -- P0-19：高嚴重度資產異常（kind = 'asset'，_asset_alert）：同一輪待送的合併成一則（最多列 8 筆），每小時最多 assets.push_h 則（預設 4），超過的下一輪再合併送出
    --   同時只有一個連線在送（搶不到就留給下一輪），上限對同時觸發也成立
    if exists (select 1 from public.ops_events x where x.kind = 'asset' and x.notify = 'urgent' and x.nstate in ('pending', 'failed') and x.state <> 'closed') and pg_try_advisory_xact_lock(7742020)
       and (select count(distinct x.nsent_at) from public.ops_events x where x.kind = 'asset' and x.nsent_at > now() - interval '1 hour')
       < coalesce((select (gc.v ->> 'push_h')::integer from public.game_config gc where gc.k = 'assets'), 4) then
        select array_agg(z.id order by z.id), count(*) into ids, tot from (select x.id from public.ops_events x where x.kind = 'asset' and x.notify = 'urgent' and x.state <> 'closed'
            and (x.nstate = 'pending' or (x.nstate = 'failed' and x.ntries < 8)) order by x.id limit 200 for update skip locked) z;
        if tot > 0 then
            select '🚨 OLDLAND 資產異常 ' || tot || ' 筆（高嚴重度）' || string_agg(E'\n・' || to_char(x.last_at at time zone 'Asia/Taipei', 'MM-DD HH24:MI') || ' ' || x.title
                    || coalesce('｜' || (x.detail ->> 'name'), '') || coalesce('（' || left(x.detail ->> 'uid', 8) || '）', ''), '' order by x.id)
                    || case when tot > 8 then E'\n…另外 ' || (tot - 8) || ' 筆請看事件中心' else '' end
                    || E'\n處理：營運管理 → 資產異常。只是異常紀錄，不代表已確認作弊；處分由經營者決定。' into msg
                from public.ops_events x where x.id = any (ids[1:8]);
            req := public._ops_tg_send(msg);
            update public.ops_events set nstate = 'sent', ntries = ntries + 1, nsent_at = now(), nerr = null, nreq = req where id = any (ids);
            n := n + 1;
        end if;
    end if;
    -- P2-03A（2026-12-29）：系統自己標成緊急的其他事件（活躍獎勵補發失敗、小瑪莉偏差、金幣或鑽石產出異常…）也要送；以前只進事件中心、一直停在待送。
    --   GM 自己的操作（actor_kind = 'gm'）與 Beta 的事件不推播
    for e in select x.id, x.kind, x.dkey, x.title, x.detail, x.n, x.last_at, x.state from public.ops_events x
             where ((x.kind = 'backup' and x.notify <> 'none') or (x.kind = 'security' and x.notify = 'urgent')
                    or (x.kind not in ('backup', 'security', 'asset') and x.notify = 'urgent' and x.actor_kind = 'system' and x.site <> 'beta' and x.last_at > now() - interval '2 days')) and x.state <> 'closed'
               and (x.nstate = 'pending' or (x.nstate = 'failed' and x.ntries < 8)) order by x.id limit 5 loop
        tw := to_char(e.last_at at time zone 'Asia/Taipei', 'MM-DD HH24:MI');
        if e.kind = 'security' then
            if sq <= 0 then continue; end if;
            sq := sq - 1;
            msg := '🚨 OLDLAND 安全警示：' || e.title
                || E'\n時間：' || tw || '（台灣）'
                || case when e.n > 1 then E'\n累計：第 ' || e.n || ' 次（同一帳號同一天合併）' else '' end
                || coalesce(E'\n玩家：' || (e.detail ->> 'name'), '') || coalesce('（' || left(e.detail ->> 'uid', 8) || '）', '')
                || coalesce(E'\n站別：' || (e.detail ->> 'ch'), '')
                || coalesce(E'\n摘要：' || left(e.detail ->> 'msg', 300), '')
                || E'\n處理：營運管理 → 事件中心（安全）。只是異常紀錄，不代表已確認作弊；處分由經營者決定。';
            req := public._ops_tg_send(msg);
            update public.ops_events set nstate = 'sent', ntries = ntries + 1, nsent_at = now(), nerr = null, nreq = req where id = e.id;
            n := n + 1;
            continue;
        end if;
        if e.kind <> 'backup' then
            req := public._ops_tg_send('🚨 OLDLAND 營運異常：' || e.title || E'\n時間：' || tw || '（台灣）' || case when e.n > 1 then E'\n累計：第 ' || e.n || ' 次' else '' end
                || coalesce(E'\n摘要：' || left(e.detail ->> 'msg', 300), '') || E'\n處理：營運管理 → 事件中心。');
            update public.ops_events set nstate = 'sent', ntries = ntries + 1, nsent_at = now(), nerr = null, nreq = req where id = e.id;
            n := n + 1;
            continue;
        end if;
        msg := case when e.dkey like 'backup:ok:%' then '🟢 ' when e.dkey = 'backup:stale' then '🟠 ' else '🔴 ' end || 'OLDLAND ' || e.title
            || E'\n時間：' || tw || '（台灣）'
            || case when e.n > 1 then E'\n累計：第 ' || e.n || ' 次' else '' end
            || coalesce(E'\n步驟：' || (e.detail ->> 'step'), '')
            || coalesce(E'\n原因：' || left(e.detail ->> 'err', 300), '')
            || case when e.dkey = 'backup:stale' then E'\n最後一次成功：' || coalesce(to_char((e.detail ->> 'last_ok')::timestamptz at time zone 'Asia/Taipei', 'MM-DD HH24:MI') || '（台灣）', '沒有紀錄') else '' end
            || case when e.dkey like 'backup:ok:%' then E'\n已自動結案：' || coalesce((select string_agg(case v when 'backup:fail' then '備份失敗' when 'backup:verify' then '完整性驗證失敗' else '逾時' end, '、')
                                                                          from jsonb_array_elements_text(e.detail -> 'resolved') v), '')
                    else E'\n處理：營運管理 → 事件中心；VPS 紀錄 /var/log/oldland-backup.log' end;
        req := public._ops_tg_send(msg);
        update public.ops_events set nstate = 'sent', ntries = ntries + 1, nsent_at = now(), nerr = null, nreq = req where id = e.id;
        n := n + 1;
    end loop;
    return n;
end $function$;

CREATE OR REPLACE FUNCTION public._retain_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare res jsonb := '{}'::jsonb; er jsonb := '{}'::jsonb; sw jsonb;
begin
    begin res := res || jsonb_build_object('roll', public._res_roll()); exception when others then er := er || jsonb_build_object('roll', left(sqlerrm, 200)); end;
    begin sw := public._retain_sweep(); res := res || jsonb_build_object('sweep', sw); exception when others then er := er || jsonb_build_object('sweep', left(sqlerrm, 200)); end;
    begin res := res || jsonb_build_object('econ', public._econ_watch()); exception when others then er := er || jsonb_build_object('econ', left(sqlerrm, 200)); end;
    begin res := res || jsonb_build_object('asset', public._asset_watch()); exception when others then er := er || jsonb_build_object('asset', left(sqlerrm, 200)); end;
    begin res := res || jsonb_build_object('db', public._db_watch(coalesce(sw, '{}'::jsonb) || jsonb_build_object('roll', res -> 'roll'))); exception when others then er := er || jsonb_build_object('db', left(sqlerrm, 200)); end;
    begin perform public._ops_notify_push(); exception when others then er := er || jsonb_build_object('push', left(sqlerrm, 200)); end; -- 上一輪超過則數上限的在這裡送
    if er <> '{}'::jsonb then
        begin perform public._event('incident', 3, '紀錄保存的每小時工作失敗', er, 'retain:err', 'digest', 'all', 'system'); exception when others then null; end;
        res := res || jsonb_build_object('err', er);
    end if;
    return res;
end $function$;

CREATE OR REPLACE FUNCTION public._sfirst(p_run runs, p_min integer)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    pr public.profiles;
    ev text := case when coalesce(p_run.env, 'prod') = 'beta' then 'beta' else 'prod' end;
    sc integer;
    n  integer;
    i  bigint;
begin
    begin
        if p_run.lord_at is null or p_run.started_at is null then return null; end if;
        sc := floor(extract(epoch from p_run.lord_at - p_run.started_at))::integer;
        if sc < greatest(coalesce(p_min, 0), public._clear_min(public._cfg(), p_run.dungeon, p_run.diff, coalesce(p_run.pv, 0)), 1) then return null; end if;
        select * into pr from public.profiles where id = p_run.user_id;
        if not found or pr.banned or (pr.role <> 'player' and ev <> 'beta') then return null; end if;
        insert into public.dg_sfirst (env, dungeon, diff, user_id, name, cls, secs, run, rv)
            values (ev, p_run.dungeon, p_run.diff, p_run.user_id, coalesce(pr.name, '勇者'), coalesce(p_run.cls, ''), sc, p_run.id, coalesce(p_run.revives, 0)) -- rv：那一場的死亡復活次數（見 @revive）
            on conflict do nothing;
        get diagnostics n = row_count;
        if n = 0 then return null; end if;
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values (ev, 'sfirst', 'sf:' || ev || ':' || p_run.dungeon || ':' || p_run.diff, p_run.user_id,
                jsonb_build_object('dg', p_run.dungeon, 'df', p_run.diff, 't', sc, 'c', coalesce(p_run.cls, ''), 'n', coalesce(pr.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
        return i;
    exception when others then return null;
    end;
end $function$;

CREATE OR REPLACE FUNCTION public._tr_take(p_uid uuid, p_d jsonb, p_o jsonb, p_s jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    d    jsonb := p_d;
    bag  jsonb := case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end;
    e    jsonb;
    v    jsonb;
    idx  integer;
    kk   text;
    n    integer;
    r    jsonb;
    sp   jsonb := public._xfer_split((p_o ->> 'dia')::numeric, p_s);
    have numeric := case when jsonb_typeof(p_d -> 'dia') = 'number' then (p_d ->> 'dia')::numeric else 0 end;
    inst jsonb := '[]'::jsonb;
begin
    for e in select t.x from jsonb_array_elements(p_o -> 'items') with ordinality t(x, i) order by t.i loop
        idx := null; v := null;
        select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'object' and public._ju(t.x) = (e ->> 'u')::integer order by t.i limit 1; -- 只從背包：穿戴中、倉庫、暫存箱的不能交易
        if idx is null then return jsonb_build_object('ok', false, 'reason', 'noitem', 'k', e ->> 'k'); end if;
        if v ? 'nb' then return jsonb_build_object('ok', false, 'reason', 'bound', 'k', e ->> 'k'); end if;
        if v ? 'lk' then return jsonb_build_object('ok', false, 'reason', 'locked', 'k', e ->> 'k'); end if;
        if public._frozen(p_uid, (e ->> 'u')::integer) then return jsonb_build_object('ok', false, 'reason', 'frozen', 'k', e ->> 'k'); end if;
        if v ->> 'k' is distinct from e ->> 'k' or public._ge(v) <> (e ->> 'e')::integer then return jsonb_build_object('ok', false, 'reason', 'changed', 'k', e ->> 'k'); end if; -- 對方確認時看到的不是現在這一件
        bag := jsonb_set(bag, array[idx::text], 'null'::jsonb); inst := inst || jsonb_build_array(v);
    end loop;
    d := d || jsonb_build_object('bag', bag);
    for kk, n in select t.key, (t.value #>> '{}')::integer from jsonb_each(p_o -> 'stk') t order by t.key loop
        r := public._bag_take(d, kk, n);
        if (r ->> 'n')::integer <> n then return jsonb_build_object('ok', false, 'reason', 'noitem', 'k', kk); end if;
        if n > public._mat_free(d, kk) then return jsonb_build_object('ok', false, 'reason', 'mbound', 'k', kk, 'free', public._mat_free(d, kk)); end if; -- P0-12H：綁定的材料不能交易或贈送
        d := r -> 'd';
    end loop;
    if (sp ->> 'pay')::numeric > have then return jsonb_build_object('ok', false, 'reason', 'dia'); end if;
    if (sp ->> 'pay')::numeric > 0 then d := d || jsonb_build_object('dia', have - (sp ->> 'pay')::numeric); end if;
    return jsonb_build_object('ok', true, 'd', d, 'inst', inst, 'sp', sp);
end $function$;

CREATE OR REPLACE FUNCTION public.bless_craft(p_n integer, p_rev integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    rc   jsonb := c -> 'bless' -> 'craft';
    d    jsonb;
    r    integer;
    nst  integer;
    nsh  integer;
    ng   numeric;
    gold numeric;
    res  jsonb;
    nb   integer; -- 成品裡綁定的顆數
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('enhance', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._bl_real(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_n is null or p_n < 1 or p_n > coalesce((rc ->> 'max')::integer, 99) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    nst := (rc ->> 'st')::integer * p_n; nsh := (rc ->> 'sh')::integer * p_n; ng := (rc ->> 'g')::numeric * p_n;
    select data, rev into d, r from public.saves where user_id = uid for update;
    if not found or r <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', r); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if public._bl_bag(d, 'stone') < nst then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    if public._bl_bag(d, 'shard') < nsh then return jsonb_build_object('ok', false, 'reason', 'shard'); end if;
    if gold < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    -- P0-12H：先用綁定的強化石；一顆成品只要用到任何一顆綁定的強化石，成品就是綁定的（不能靠合成解除綁定）
    nb := ceil(least(public._mat_b(d, 'stone'), nst)::numeric / greatest((rc ->> 'st')::integer, 1))::integer;
    d := public._bag_take(public._mat_use(d, 'stone', nst), 'stone', nst) -> 'd';
    d := public._bag_take(d, 'shard', nsh) -> 'd';
    res := public._bag_add(d, 'bstone', p_n, c || '{"box": 0}'::jsonb);
    if coalesce((res ->> 'left')::integer, 0) > 0 or coalesce((res ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'room'); end if;
    d := (res -> 'd') || jsonb_build_object('gold', gold - ng, 'bagNew', true);
    if nb > 0 then d := public._mat_set(d, 'bstone', public._mat_b(d, 'bstone') + nb); end if;
    update public.saves set data = d, rev = r + 1, updated_at = now() where user_id = uid;
    perform public._econ(uid, jsonb_build_object('gold_out:bless_craft', ng, 'stone_out:craft', nst, 'shard_out:craft', nsh, 'bstone_in:craft', p_n, 'bless_craft_ops', 1));
    perform public._bl_log(uid, 'save', 'craft', null, 'bstone', null, null, null, true, false, -nsh, nst, p_n, ng, p_n);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'bless_craft', uid, jsonb_build_object('n', p_n, 'st', nst, 'sh', nsh, 'gold', ng, 'bound', nb, 'rev', r + 1));
    return jsonb_build_object('ok', true, 'n', p_n, 'nb', nb, 'rev', r + 1, 'data', d);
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

CREATE OR REPLACE FUNCTION public.dg_fast_get()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid uuid := auth.uid();
    c   jsonb := (select g.v from public.game_config g where g.k = 'loot');
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    return jsonb_build_object(
        'top', coalesce((select jsonb_object_agg(t.dungeon || '@' || t.diff, jsonb_build_object('n', t.name, 's', t.secs, 'c', t.cls)) from (
            select distinct on (r.dungeon, r.diff) r.dungeon, r.diff, r.secs, r.cls,
                   left(coalesce(p.name, (select s.data ->> 'name' from public.saves s where s.user_id = r.user_id), '勇者'), 20) as name
            from public.clear_records r join public.profiles p on p.id = r.user_id
            where p.role = 'player' and not p.banned and r.sv -- P2-01A：只排伺服器量的紀錄
              and r.pv = case when (c -> 'dg' -> r.dungeon) ? 'p2' then 2 else 0 end -- v1.12.0：有新節奏的副本只排新節奏的紀錄（舊制 6:00 的紀錄留在資料表裡，不和新制比較）
              and r.secs >= public._clear_min(c, r.dungeon, r.diff, r.pv)
              and exists (select 1 from public.run_firsts f where f.user_id = r.user_id and f.dungeon = r.dungeon and f.diff = r.diff)
            order by r.dungeon, r.diff, r.secs, r.at) t), '{}'::jsonb),
        'me', coalesce((select jsonb_object_agg(r.dungeon || '@' || r.diff, r.secs) from public.clear_records r where r.user_id = uid and r.sv and r.pv = case when (c -> 'dg' -> r.dungeon) ? 'p2' then 2 else 0 end), '{}'::jsonb));
end $function$;

CREATE OR REPLACE FUNCTION public.enhance_bless(p_uid integer, p_rev integer, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    c     jsonb := public._cfg();
    d     jsonb;
    d2    jsonb;
    r     integer;
    path  text[];
    v     jsonb;
    kind  text;
    e     integer;
    cs    jsonb;
    rate  integer;
    ng    integer;
    ns    integer;
    gold  numeric;
    q     integer;
    sh    integer := 0;
    mat   text := case when p_mode = 'b' then 'bstone' else 'stone' end;
    res   jsonb;
    win   boolean;
    bc    bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p_mode is null or p_mode not in ('n', 'b') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('enhance', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._bl_real(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, r from public.saves where user_id = uid for update;
    if not found or r <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', r); end if;
    select array['bag', (x.idx - 1)::text], x.val into path, v
        from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality x(val, idx)
        where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    if path is null then
        select array['eq', x.slot], x.val into path, v
            from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}'::jsonb end) x(slot, val)
            where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    end if;
    if path is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if public._frozen(uid, p_uid) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if;
    if v ? 'lk' then return jsonb_build_object('ok', false, 'reason', 'locked'); end if; -- 裝備鎖：上鎖的裝備不能強化（見 gear_lock）
    select ei.kind into kind from public.enh_items ei where ei.k = v ->> 'k';
    if kind is null then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, floor((v ->> 'e')::numeric)::integer) else 0 end;
    if e >= 15 then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    cs := public._bl_cost(kind, e); rate := (cs ->> 'rate')::integer; ns := (cs ->> 'st')::integer; ng := (cs ->> 'g')::integer;
    if p_mode = 'b' and rate >= 100 then return jsonb_build_object('ok', false, 'reason', 'safe'); end if; -- 安定區不需要（也不能）用祝福強化石
    q := coalesce((c -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0);
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    if public._bl_bag(d, mat) < ns then return jsonb_build_object('ok', false, 'reason', case when p_mode = 'b' then 'bstone' else 'stone' end); end if;
    -- 扣材料與金幣（只扣同一種石頭：一般強化只扣強化石，祝福強化只扣祝福強化石）
    res := public._bag_take(public._mat_use(d, mat, ns), mat, ns); -- P0-12H：先扣綁定的
    if (res ->> 'n')::integer <> ns then return jsonb_build_object('ok', false, 'reason', case when p_mode = 'b' then 'bstone' else 'stone' end); end if;
    d := jsonb_set(res -> 'd', '{gold}', to_jsonb(gold - ng));
    -- 一般強化有破碎風險：先確認破碎時的精華放得下（裝備拿掉之後；不放暫存箱、不折金幣），放不下就整筆不做
    if p_mode = 'n' and rate < 100 then
        sh := case when v ? 'nb' then 0 -- T-I09：新手禮包裝備（綁定）碎裂不留破碎精華（精華可以做成能擺攤的祝福強化石）
                   when coalesce((c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric, 0) > 0 then public._bl_shards(c, q, e) else 0 end; -- v1.13.0：測試裝備（試煉之劍、Beta 測試中的新裝備：賣價 0）碎裂不產生真的破碎精華
        if sh > 0 then
            d2 := public._bag_add(jsonb_set(d, path, 'null'::jsonb), 'shard', sh, c || '{"box": 0}'::jsonb);
            if coalesce((d2 ->> 'left')::integer, 0) > 0 or coalesce((d2 ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'room', 'sh', sh); end if;
        end if;
    end if;
    win := rate >= 100 or random() * 100 < rate;
    if win then
        d := jsonb_set(d, path, jsonb_set(v, '{e}', to_jsonb(e + 1))); sh := 0;
    elsif p_mode = 'n' then
        if sh > 0 then d := d2 -> 'd'; else d := jsonb_set(d, path, 'null'::jsonb); end if;
    end if; -- 祝福強化失敗：裝備原樣（不破碎、不降級）
    update public.saves set data = d, rev = r + 1, updated_at = now() where user_id = uid;
    if rate < 100 then
        insert into public.audit_log (actor, action, target, detail)
            values (uid, 'enhance', uid, jsonb_build_object('k', v ->> 'k', 'u', p_uid, 'from', e, 'rate', rate, 'success', win, 'mode', p_mode, 'sh', sh));
    end if;
    if p_mode = 'b' then
        perform public._econ(uid, jsonb_build_object('gold_out:enhance', ng, 'bstone_out:enhance', ns, case when win then 'benh_ok|q' else 'benh_fail|q' end || q, 1));
    else
        perform public._econ(uid, jsonb_build_object('gold_out:enhance', ng, 'stone_out:enhance', ns, case when win then 'enh_ok|q' else 'enh_fail|q' end || q, 1, 'shard_in|q' || q, sh));
    end if;
    if rate < 100 or q >= 3 then
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', case when p_mode = 'b' then (case when win then 'benh_ok' else 'benh_fail' end) else (case when win then 'enh_ok' else 'enh_fail' end) end,
            'k', v ->> 'k', 'u', p_uid, 'e', case when win then e + 1 else e end, 'ref', jsonb_build_object('from', e, 'rate', rate, 'mode', p_mode, 'sh', sh, 'mat', ns))));
    end if;
    perform public._bl_log(uid, 'save', 'enh', p_mode, v ->> 'k', p_uid, q, e, win, p_mode = 'n' and not win, sh, case when p_mode = 'n' then ns else 0 end, case when p_mode = 'b' then -ns else 0 end, ng, 1);
    if public._bc_enh(e + 1, win) then
        bc := public._bc_add(uid, 'enh', 'e:' || uid || ':' || (r + 1), jsonb_build_object('k', v ->> 'k', 'q', q, 'to', e + 1, 'ok', win, 'gone', p_mode = 'n' and not win, 'bless', p_mode = 'b'));
    end if;
    perform public._act(uid, null, 'enh', 'e:' || (r + 1), jsonb_build_object('ok', win, 'to', e + 1)); -- 每週活躍度（P0-11）
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'mode', p_mode, 'sh', sh, 'rev', r + 1, 'data', d, 'bc', bc);
end $function$;

CREATE OR REPLACE FUNCTION public.enhance_item(p_uid integer, p_rev integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    cs    jsonb; -- 這一階的 { rate, st, g }（_bl_cost，和祝福強化同一份表）
    uid   uuid := auth.uid();
    p     public.profiles;
    d     jsonb;
    r     integer;
    path  text[];
    v     jsonb;
    w     jsonb;
    kind  text;
    e     integer;
    rate  integer;
    ng    integer;
    ns    integer;
    have  integer;
    gold  numeric;
    i     integer;
    c     integer;
    tk    integer;
    win   boolean;
    bc    bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._bl_real(p.role) then return public.enhance_bless(p_uid, p_rev, 'n'); end if; -- v1.9.0：祝福強化開放後，舊版用戶端的一般強化也照新規則（爆裝留下破碎精華）
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('enhance', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    select data, rev into d, r from public.saves where user_id = uid for update;
    if not found or r <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', r); end if;
    -- 找裝備：先找背包，再找身上
    select array['bag', (x.idx - 1)::text], x.val into path, v
        from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality x(val, idx)
        where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    if path is null then
        select array['eq', x.slot], x.val into path, v
            from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}'::jsonb end) x(slot, val)
            where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    end if;
    if path is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if public._frozen(uid, p_uid) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if; -- 回收案件凍結中的裝備不能強化（v1.0.5）
    if v ? 'lk' then return jsonb_build_object('ok', false, 'reason', 'locked'); end if; -- 裝備鎖：上鎖的裝備不能強化（見 gear_lock）
    select ei.kind into kind from public.enh_items ei where ei.k = v ->> 'k';
    if kind is null then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, floor((v ->> 'e')::numeric)::integer) else 0 end;
    if e >= 15 then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    cs := public._bl_cost(kind, e); rate := (cs ->> 'rate')::integer; ng := (cs ->> 'g')::integer; ns := (cs ->> 'st')::integer;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    select coalesce(sum(case when jsonb_typeof(sx.x -> 'n') = 'number' then (sx.x ->> 'n')::integer else 1 end), 0) into have
        from jsonb_array_elements(d -> 'bag') sx(x) where jsonb_typeof(sx.x) = 'object' and sx.x ->> 'k' = 'stone';
    if have < ns then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    -- 扣強化石（從背包前面的堆疊開始扣）與金幣
    d := public._mat_use(d, 'stone', ns); -- P0-12H：先扣綁定的
    c := ns;
    for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
        exit when c <= 0;
        w := d -> 'bag' -> i;
        continue when jsonb_typeof(w) <> 'object' or w ->> 'k' <> 'stone';
        have := case when jsonb_typeof(w -> 'n') = 'number' then (w ->> 'n')::integer else 1 end;
        tk := least(c, have); c := c - tk;
        if have - tk <= 0 then d := jsonb_set(d, array['bag', i::text], 'null'::jsonb);
        else d := jsonb_set(d, array['bag', i::text, 'n'], to_jsonb(have - tk)); end if;
    end loop;
    d := jsonb_set(d, '{gold}', to_jsonb(gold - ng));
    -- 擲骰（安定值內成功率是 100，一定成功）
    win := rate >= 100 or random() * 100 < rate;
    if win then d := jsonb_set(d, path, jsonb_set(v, '{e}', to_jsonb(e + 1)));
    else d := jsonb_set(d, path, 'null'::jsonb); end if;
    update public.saves set data = d, rev = r + 1, updated_at = now() where user_id = uid;
    if rate < 100 then
        insert into public.audit_log (actor, action, target, detail)
            values (uid, 'enhance', uid, jsonb_build_object('k', v ->> 'k', 'u', p_uid, 'from', e, 'rate', rate, 'success', win));
    end if;
    -- 資產監控（v1.0.5）：每日彙總（金幣與強化石消耗、各品質成功／失敗次數）；有風險的強化（或紫裝以上）另外寫裝備履歷
    tk := coalesce(((select gc.v from public.game_config gc where gc.k = 'loot') -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0);
    perform public._econ(uid, jsonb_build_object('gold_out:enhance', ng, 'stone_out:enhance', ns, case when win then 'enh_ok|q' else 'enh_fail|q' end || tk, 1));
    if rate < 100 or tk >= 3 then
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', case when win then 'enh_ok' else 'enh_fail' end, 'k', v ->> 'k', 'u', p_uid, 'e', case when win then e + 1 else e end, 'ref', jsonb_build_object('from', e, 'rate', rate))));
    end if;
    -- 世界廣播：強化成功達到 +10 以上（門檻見 _bc_enh；舊規則是挑戰 +8 以上、不論成敗）
    if public._bc_enh(e + 1, win) then
        bc := public._bc_add(uid, 'enh', 'e:' || uid || ':' || (r + 1), jsonb_build_object('k', v ->> 'k', 'q', tk, 'to', e + 1, 'ok', win, 'gone', not win));
    end if;
    perform public._act(uid, null, 'enh', 'e:' || (r + 1), jsonb_build_object('ok', win, 'to', e + 1)); -- 每週活躍度（P0-11）
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'rev', r + 1, 'data', d, 'bc', bc);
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

CREATE OR REPLACE FUNCTION public.ops_snapshot()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
    -- 同一時間只算一份（營運部同一個交易裡先後呼叫兩個函式可以重入；另一條連線同時呼叫 → busy，稍後重試）
    if not pg_try_advisory_xact_lock(20261215, 1) then raise exception 'ops data busy' using errcode = '55P03'; end if;
    return (
        with d as (select (now() at time zone 'Asia/Taipei')::date as d0),
        vp as (select p.id, p.created_at, p.last_seen, coalesce(p.guest, false) as guest, (p.created_at at time zone 'Asia/Taipei')::date as cday
            from public.profiles p where p.role = 'player' and not p.banned),
        pd as (select x.day, x.user_id, x.runs, x.wins, x.play_s, x.gold, x.kills, x.oc, x.dg, x.cls
            from public.play_day x join vp on vp.id = x.user_id cross join d where x.env = 'prod' and x.day > d.d0 - 60),
        ob as (select o.run, o.user_id, o.at, (o.at at time zone 'Asia/Taipei')::date as day, o.dungeon, o.diff, o.cls, o.outcome, o.play_s, o.gold
            from public.run_obs o join vp on vp.id = o.user_id where o.env = 'prod' and o.role = 'player' and o.at > now() - interval '30 days'),
        days as (select (d.d0 - g.i) as day from d cross join generate_series(0, 29) g(i)),
        -- 新手引導：最近 14 天建立的一般玩家（q = 存檔裡的任務進度；t = 各里程碑的時間）
        nb as (select vp.id, vp.created_at, vp.last_seen, s.data -> 'q' as q, coalesce(s.data -> 'q' -> 't', '{}'::jsonb) as t
            from vp left join public.saves s on s.user_id = vp.id where vp.created_at > now() - interval '14 days'),
        -- 每位玩家最近 3 天的金幣效率（異常候選用；只留有 10 分鐘以上戰鬥時間的人）
        gph as (select pd.user_id, sum(pd.runs) as runs, sum(pd.wins) as wins, sum(pd.play_s) as play_s, sum(pd.gold) as gold, sum(pd.kills) as kills,
                sum(pd.gold) * 3600.0 / nullif(sum(pd.play_s), 0) as g
            from pd cross join d where pd.day > d.d0 - 3 group by pd.user_id having sum(pd.play_s) >= 600),
        -- 各副本難度的通關秒數中位數（最近 30 天、至少 10 場通關）
        dgm as (select ob.dungeon, ob.diff, percentile_cont(0.5) within group (order by ob.play_s) as p50, count(*) as n
            from ob where ob.outcome = 'win' and ob.play_s > 0 group by 1, 2 having count(*) >= 10),
        gold as (select s.user_id, (s.data ->> 'gold')::numeric as g from public.saves s join vp on vp.id = s.user_id where jsonb_typeof(s.data -> 'gold') = 'number'),
        -- 留存用：新帳號（最近 30 天註冊）、副本活動日、戰鬥日（副本＋團本開戰）
        coh as (select vp.id, vp.cday, vp.guest, (vp.last_seen at time zone 'Asia/Taipei')::date as lday from vp cross join d where vp.cday > d.d0 - 30),
        rday as (select distinct rm.user_id, (rr.started_at at time zone 'Asia/Taipei')::date as day
            from public.raid_members rm join public.raid_rooms rr on rr.id = rm.room join coh on coh.id = rm.user_id
            where rr.env = 'prod' and rr.started_at is not null and rm.joined_at <= rr.started_at and (rm.left_at is null or rm.left_at >= rr.started_at)),
        cdg as (select c.id, bool_or(p.day = c.cday) as d0, bool_or(p.day = c.cday + 1) as d1, bool_or(p.day = c.cday + 3) as d3, bool_or(p.day = c.cday + 7) as d7
            from coh c join pd p on p.user_id = c.id group by c.id),
        ccb as (select c.id, bool_or(a.day = c.cday + 1) as c1, bool_or(a.day = c.cday + 3) as c3, bool_or(a.day = c.cday + 7) as c7
            from coh c join (select pd.user_id, pd.day from pd union select rday.user_id, rday.day from rday) a on a.user_id = c.id group by c.id),
        sold as (select si.seller, si.buyer, si.cur, si.price, coalesce(si.fee, 0) as fee, st.kind, st.sink
            from public.stall_items si join public.stalls st on st.id = si.stall_id where si.env = 'prod' and si.state = 'sold' and si.sold_at > now() - interval '7 days')
        select jsonb_build_object(
            'schema', 'oldland.ops.snapshot/1',
            'at', now(), 'day', (select d0 from d), 'tz', 'Asia/Taipei',
            'source', jsonb_build_object('env', 'prod', 'simulated', false),
            -- 1. 帳號
            'accounts', (select jsonb_build_object('total', count(*), 'players', count(*) filter (where pp.role = 'player' and not pp.banned), 'banned', count(*) filter (where pp.banned),
                'guest', count(*) filter (where pp.role = 'player' and not pp.banned and coalesce(pp.guest, false)),
                'seen24', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '24 hours'),
                'seen7d', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '7 days'),
                'seen30d', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '30 days'),
                'roles', (select jsonb_object_agg(z.role, z.n) from (select role, count(*) as n from public.profiles group by 1) z)) from public.profiles pp),
            -- 2. 每日（最近 30 個台灣日期）：活躍人數、場次、通關、戰鬥秒數、金幣、新帳號
            'daily', (select jsonb_agg(jsonb_build_object('day', ds.day, 'dau', coalesce(a.dau, 0), 'runs', coalesce(a.runs, 0), 'wins', coalesce(a.wins, 0), 'play_s', coalesce(a.play_s, 0),
                    'gold', coalesce(a.gold, 0), 'kills', coalesce(a.kills, 0), 'p50_s', a.p50_s, 'new', coalesce(n.n, 0), 'new_guest', coalesce(n.g, 0)) order by ds.day)
                from days ds
                left join (select pd.day, count(*) as dau, sum(pd.runs) as runs, sum(pd.wins) as wins, sum(pd.play_s) as play_s, sum(pd.gold) as gold, sum(pd.kills) as kills,
                    round(percentile_cont(0.5) within group (order by pd.play_s)) as p50_s from pd group by pd.day) a on a.day = ds.day
                left join (select vp.cday, count(*) as n, count(*) filter (where vp.guest) as g from vp group by vp.cday) n on n.cday = ds.day),
            'active', (select jsonb_build_object(
                'wau', count(distinct pd.user_id) filter (where pd.day > d.d0 - 7), 'wau_prev', count(distinct pd.user_id) filter (where pd.day > d.d0 - 14 and pd.day <= d.d0 - 7),
                'mau', count(distinct pd.user_id) filter (where pd.day > d.d0 - 30)) from pd cross join d),
            -- 每人每日戰鬥時間分布（最近 7 天；單位：人日）
            'play_buckets', (select jsonb_build_object('lt5', count(*) filter (where pd.play_s < 300), 'm5_15', count(*) filter (where pd.play_s >= 300 and pd.play_s < 900),
                'm15_30', count(*) filter (where pd.play_s >= 900 and pd.play_s < 1800), 'm30_60', count(*) filter (where pd.play_s >= 1800 and pd.play_s < 3600),
                'm60_120', count(*) filter (where pd.play_s >= 3600 and pd.play_s < 7200), 'gt120', count(*) filter (where pd.play_s >= 7200)) from pd cross join d where pd.day > d.d0 - 7),
            'outcomes_7d', (select jsonb_object_agg(z.k, z.n) from (select o.key as k, sum((o.value #>> '{}')::numeric) as n from pd cross join d cross join lateral jsonb_each(pd.oc) o where pd.day > d.d0 - 7 group by 1) z),
            -- 3. 留存：最近 30 天每個註冊日的新帳號。三種口徑分開，不可互相代替：
            --    d0／d1／d3／d7＝副本活動留存：第 N 個台灣日期有副本結算（play_day）。
            --    c1／c3／c7＝戰鬥留存：第 N 天有副本結算或參加過開戰的團本（團本房間只保留 14 天，更早的世代只算到副本）。
            --    l1／l3／l7＝登入回訪（下限式）：最後登入日（profiles.last_seen）在第 N 天或之後。不是「第 N 天當天有登入」；
            --              逐日登入紀錄要等研發部的 public.seen_day（login 欄位，見 patch-ops-data-v1）。
            'cohorts', (select jsonb_agg(jsonb_build_object('day', z.cday, 'n', z.n, 'guest', z.guest, 'played', z.played, 'd0', z.p0, 'd1', z.p1, 'd3', z.p3, 'd7', z.p7,
                    'c1', z.c1, 'c3', z.c3, 'c7', z.c7, 'l1', z.l1, 'l3', z.l3, 'l7', z.l7) order by z.cday) from (
                select c.cday, count(*) as n, count(*) filter (where c.guest) as guest, count(g.id) as played,
                    count(*) filter (where g.d0) as p0, count(*) filter (where g.d1) as p1, count(*) filter (where g.d3) as p3, count(*) filter (where g.d7) as p7,
                    count(*) filter (where b.c1) as c1, count(*) filter (where b.c3) as c3, count(*) filter (where b.c7) as c7,
                    count(*) filter (where c.lday >= c.cday + 1) as l1, count(*) filter (where c.lday >= c.cday + 3) as l3, count(*) filter (where c.lday >= c.cday + 7) as l7
                from coh c left join cdg g on g.id = c.id left join ccb b on b.id = c.id group by c.cday) z),
            'login_cohorts', (select jsonb_agg(jsonb_build_object('day', z.cday, 'n', z.n, 'd1', z.l1, 'd3', z.l3, 'd7', z.l7) order by z.cday) from (
                select c.cday, count(*) as n, count(*) filter (where s.l1) as l1, count(*) filter (where s.l3) as l3, count(*) filter (where s.l7) as l7
                from coh c left join (select c2.id, bool_or(sd.day = c2.cday + 1) as l1, bool_or(sd.day = c2.cday + 3) as l3, bool_or(sd.day = c2.cday + 7) as l7
                    from coh c2 join public.seen_day sd on sd.user_id = c2.id and sd.env = 'prod' group by c2.id) s on s.id = c.id
                where c.cday >= (select min(s0.day) from public.seen_day s0 where s0.env = 'prod') -- 研發部：開始記錄之前註冊的世代沒有逐日登入資料，不輸出（不當成 0）
                group by c.cday) z),
            -- 4. 新手漏斗（最近 14 天的新帳號走到引導的哪一步；口徑同研發部 ops-daily-readonly.sql）
            'newbie', (select jsonb_build_object('accounts', count(*), 'guided', count(*) filter (where nb.q is not null and nb.q ->> 'old' is null),
                'steps', jsonb_build_object('town', count(*) filter (where nb.t ? 's'), 'nb1', count(*) filter (where nb.t ? 'nb1'), 'eq', count(*) filter (where nb.t ? 'eq'), 'nb2', count(*) filter (where nb.t ? 'nb2'),
                    'run', count(*) filter (where nb.t ? 'run'), 'end', count(*) filter (where nb.t ? 'end'), 'nb3', count(*) filter (where nb.t ? 'nb3'), 'nb4', count(*) filter (where nb.t ? 'nb4'),
                    'enh', count(*) filter (where nb.t ? 'enh'), 'done', count(*) filter (where nb.t ? 'done')),
                'skip', count(*) filter (where nb.t ? 'skip'),
                'idle24', count(*) filter (where nb.q is not null and nb.q ->> 'done' is null and not nb.t ? 'skip' and nb.last_seen < now() - interval '24 hours'),
                'secs', jsonb_build_object(
                    'to_run', percentile_cont(0.5) within group (order by (nb.t ->> 'run')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'run' and nb.t ? 's'),
                    'to_end', percentile_cont(0.5) within group (order by (nb.t ->> 'end')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'end' and nb.t ? 's'),
                    'to_done', percentile_cont(0.5) within group (order by (nb.t ->> 'done')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'done' and nb.t ? 's'))) from nb),
            'newbie_claims', (select jsonb_object_agg(z.q, z.n) from (select ql.q, count(*) as n from public.quest_log ql join vp on vp.id = ql.user_id where ql.env = 'prod' and ql.at > now() - interval '14 days' group by 1
                union all select 'nbpack' || g.stage, count(*) from public.nbpack_log g join vp on vp.id = g.user_id where g.env = 'prod' and g.at > now() - interval '14 days' group by g.stage) z),
            -- 5. 職業：出征場次與人數（play_day.cls；7 天／30 天），以及轉職階段分布（rank_rec 快照：職業、職業系、階段、人數、滿級人數、平均等級）
            'class_runs', (select jsonb_object_agg(z.c, jsonb_build_array(z.r7, z.u7, z.r30, z.u30)) from (
                select e.key as c, coalesce(sum(e.value::numeric) filter (where pd.day > d.d0 - 7), 0) as r7, count(distinct pd.user_id) filter (where pd.day > d.d0 - 7) as u7,
                    sum(e.value::numeric) as r30, count(distinct pd.user_id) as u30
                from pd cross join d cross join lateral jsonb_each_text(pd.cls) e where pd.day > d.d0 - 30 group by 1) z),
            'jobs', (select jsonb_agg(jsonb_build_array(z.cls, z.sys, z.st, z.n, z.mx, z.lv) order by z.st, z.n desc) from (
                select r.cls, r.sys, r.st, count(*) as n, count(*) filter (where r.mx) as mx, round(avg(r.lv), 1) as lv from public.rank_rec r join vp on vp.id = r.user_id group by 1, 2, 3) z),
            'jobs_at', (select m.at from public.rank_meta m where m.id = 1),
            -- 6. 副本：各副本難度的挑戰與通關（run_obs；[副本, 難度, 7天場次, 7天通關, 7天人數, 7天陣亡, 7天撤退, 30天場次, 30天通關, 通關秒數中位數, 最快通關秒數]）
            'dungeons', (select jsonb_agg(jsonb_build_array(z.dungeon, z.diff, z.n7, z.w7, z.u7, z.dead7, z.ret7, z.n30, z.w30, z.p50, z.mn) order by z.n30 desc) from (
                select ob.dungeon, ob.diff, count(*) filter (where ob.at > now() - interval '7 days') as n7, count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'win') as w7,
                    count(distinct ob.user_id) filter (where ob.at > now() - interval '7 days') as u7,
                    count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'dead') as dead7, count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'retreat') as ret7,
                    count(*) as n30, count(*) filter (where ob.outcome = 'win') as w30,
                    round(percentile_cont(0.5) within group (order by ob.play_s) filter (where ob.outcome = 'win')) as p50, min(ob.play_s) filter (where ob.outcome = 'win') as mn
                from ob group by 1, 2) z),
            'first_clears', (select jsonb_agg(jsonb_build_array(z.dungeon, z.diff, z.n) order by z.dungeon, z.diff) from (
                select f.dungeon, f.diff, count(*) as n from public.run_firsts f join vp on vp.id = f.user_id group by 1, 2) z),
            -- 7. 經濟：每日 × 口徑 × 指標（[日期, 口徑, 指標, 數量]；口徑 faucet 產出／sink 回收／xfer 轉移／gm GM 發放／test 測試補給）
            'econ', (select jsonb_agg(jsonb_build_array(z.day, z.kind, z.m, z.v) order by z.day, z.kind, z.m) from (
                select ed.day, public._econ_kind(ed.m) as kind, ed.m, sum(ed.v) as v from public.econ_daily ed cross join d
                where ed.env = 'prod' and ed.role = 'player' and ed.day > d.d0 - 30 and public._econ_kind(ed.m) <> 'other' and public._econ_kind(ed.m) not like 'dia\_%' group by 1, 2, 3) z),
            -- 鑽石口徑（P0-12）：和金幣分開，不混在 econ 裡
            'econ_dia', (select jsonb_agg(jsonb_build_array(z.day, z.kind, z.m, z.v) order by z.day, z.kind, z.m) from (
                select ed.day, public._econ_kind(ed.m) as kind, ed.m, sum(ed.v) as v from public.econ_daily ed cross join d
                where ed.env = 'prod' and ed.role = 'player' and ed.day > d.d0 - 30 and public._econ_kind(ed.m) like 'dia\_%' group by 1, 2, 3) z),
            -- 強化成敗、強化石、帳號建立等非金幣指標（[指標, 細項, 7天, 30天]）
            'econ_misc', (select jsonb_agg(jsonb_build_array(z.m, z.dim, z.v7, z.v30) order by z.m, z.dim) from (
                select ed.m, ed.dim, coalesce(sum(ed.v) filter (where ed.day > d.d0 - 7), 0) as v7, sum(ed.v) as v30 from public.econ_daily ed cross join d
                where ed.env = 'prod' and ed.role = 'player' and ed.day > d.d0 - 30 and ed.m in ('enh_ok', 'enh_fail', 'stone_out:enhance', 'acct_new', 'acct_link', 'job_reset', 'spins') group by 1, 2) z),
            'holdings', (select jsonb_build_object('day', es.day, 'at', es.at, 'player', es.v -> 'player') from public.econ_snap es order by es.day desc limit 1),
            'gold_dist', (select jsonb_build_object('n', count(*), 'sum', coalesce(sum(g.g), 0), 'p50', percentile_cont(0.5) within group (order by g.g), 'p90', percentile_cont(0.9) within group (order by g.g),
                'p99', percentile_cont(0.99) within group (order by g.g), 'max', max(g.g),
                'top10', (select coalesce(sum(t.g), 0) from (select g2.g from gold g2 order by g2.g desc limit 10) t)) from gold g),
            -- 前 10 名的持有量；帳號代碼只附在持有全服 10% 以上的人（集中度異常候選），其他人只給數字
            'gold_top', (select jsonb_agg(jsonb_build_array(case when t.g >= 0.1 * (select sum(g3.g) from gold g3) then left(t.user_id::text, 8) end, t.g) order by t.g desc)
                from (select g.user_id, g.g from gold g order by g.g desc limit 10) t),
            -- 穿在身上的裝備強化等級分布（{ 強化等級: 件數 }）
            'enh_dist', (select jsonb_object_agg(z.e, z.n) from (
                select least(greatest((b.x ->> 'e')::numeric, 0), 30)::int as e, count(*) as n
                from public.saves s join vp on vp.id = s.user_id cross join lateral jsonb_each(case when jsonb_typeof(s.data -> 'eq') = 'object' then s.data -> 'eq' else '{}'::jsonb end) b(kk, x)
                where jsonb_typeof(b.x) = 'object' and b.x ? 'k' and jsonb_typeof(b.x -> 'e') = 'number' group by 1) z),
            -- 8. 市集（最近 7 天成交；玩家之間的成交是轉移，手續費與 GM 供應攤才是回收）
            'market', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(s.price) filter (where s.cur = 'gold'), 0), 'fee', coalesce(sum(s.fee) filter (where not s.sink and s.cur = 'gold'), 0),
                'sink', coalesce(sum(s.price) filter (where s.sink and s.cur = 'gold'), 0),
                'dia', coalesce(sum(s.price) filter (where s.cur = 'dia'), 0), 'dia_fee', coalesce(sum(s.fee) filter (where not s.sink and s.cur = 'dia'), 0), 'dia_sink', coalesce(sum(s.price) filter (where s.sink and s.cur = 'dia'), 0), 'buyers', count(distinct s.buyer), 'sellers', count(distinct s.seller),
                'open', (select count(*) from public.stalls st where st.env = 'prod' and st.closed_at is null)) from sold s),
            'market_pairs', (select jsonb_agg(jsonb_build_array(left(z.seller::text, 8), left(z.buyer::text, 8), z.n, z.gold, z.dia) order by z.dia desc, z.gold desc) from (
                select s.seller, s.buyer, count(*) as n, coalesce(sum(s.price) filter (where s.cur = 'gold'), 0) as gold, coalesce(sum(s.price) filter (where s.cur = 'dia'), 0) as dia
                from sold s where s.kind = 'player' and not s.sink group by 1, 2 having count(*) >= 3 order by 5 desc, 4 desc limit 5) z),
            -- 即時交易與贈送（最近 7 天；只有件數與鑽石總額，不含帳號）
            'trades', (select jsonb_build_object('n', count(*), 'gift', count(*) filter (where x.gift), 'low', count(*) filter (where x.way is not null and not x.gift),
                'dia', coalesce(sum((x.ao ->> 'dia')::numeric + (x.bo ->> 'dia')::numeric), 0), 'fee', coalesce(sum((x.res -> 'a' ->> 'fee')::numeric + (x.res -> 'b' ->> 'fee')::numeric), 0))
                from public.trades x where x.env = 'prod' and x.st = 'done' and x.done_at > now() - interval '7 days'),
            -- P2-03A（2026-12-29）正式開服的新功能，全部只有彙總：
            --   act：最近兩個活躍週 [星期一, 有得分人數, 到 25／50／75／100 點的人數, 已發鑽石]
            --   vwheel：每日 [日期, 人數, 次數, 投入金幣, 發出鑽石, 退回金幣, 單日單人最多次數]（最近 14 天）
            --   hunt：每日 [日期, 人數, 場次, 秒數]（最近 14 天，自動狩獵）
            'act', (select jsonb_agg(jsonb_build_array(z.wk, z.n, z.a, z.b, z.c, z.e, z.dia) order by z.wk) from (
                select w.wk, count(*) filter (where w.pts > 0) as n, count(*) filter (where w.pts >= 25) as a, count(*) filter (where w.pts >= 50) as b, count(*) filter (where w.pts >= 75) as c, count(*) filter (where w.pts >= 100) as e, sum(w.dia) as dia
                from public.act_week w join vp on vp.id = w.user_id cross join d where w.env = 'prod' and w.wk > d.d0 - 14 group by 1) z),
            'vwheel', (select jsonb_agg(jsonb_build_array(z.day, z.u, z.n, z.cost, z.dia, z.gold, z.mx) order by z.day) from (
                select y.day, count(*) as u, sum(y.n) as n, sum(y.cost) as cost, sum(y.dia) as dia, sum(y.gold) as gold, max(y.n) as mx from (
                    select (o.at at time zone 'Asia/Taipei')::date as day, o.user_id, sum(o.n) as n, sum(o.cost) as cost, sum(o.dia) as dia, sum(o.gold) as gold
                    from public.vw_ops o join vp on vp.id = o.user_id where o.env = 'prod' and o.at > now() - interval '14 days' group by 1, 2) y group by 1) z),
            'hunt', (select jsonb_agg(jsonb_build_array(z.day, z.u, z.n, z.s) order by z.day) from (
                select h.day, count(*) as u, sum(h.runs) as n, sum(h.used_s + h.card_s) as s from public.hunt_day h join vp on vp.id = h.user_id cross join d where h.env = 'prod' and h.day > d.d0 - 14 group by 1) z),
            -- 9. 社群：戰友、團隊討伐（公會尚未實裝，沒有資料表）
            -- 研發部：friends 每段戰友關係是雙向兩列，links／new7d 是列數（≈ 關係數 × 2）；pairs／new7d_pairs 才是關係數。pending 只算一般玩家送出、14 天內還有效的邀請
            'friends', (select jsonb_build_object('links', count(*), 'users', count(distinct f.user_id), 'new7d', count(*) filter (where f.at > now() - interval '7 days'),
                'pairs', count(*) filter (where f.user_id < f.fid), 'new7d_pairs', count(*) filter (where f.user_id < f.fid and f.at > now() - interval '7 days'),
                'pending', (select count(*) from public.friend_reqs r join vp on vp.id = r.from_uid where r.env = 'prod' and r.st = 'p' and r.at > now() - interval '14 days')) from public.friends f join vp on vp.id = f.user_id where f.env = 'prod'),
            'raids', (select jsonb_agg(jsonb_build_array(z.boss, z.r7, z.s7, z.w7, z.f7, z.avg_n, z.solo7, z.r30) order by z.r30 desc) from (
                select rr.boss, count(*) filter (where rr.created_at > now() - interval '7 days') as r7,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null) as s7,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.result = 'win') as w7, count(*) filter (where rr.created_at > now() - interval '7 days' and rr.result = 'fail') as f7,
                    round(avg(rr.n) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null), 2) as avg_n,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null and rr.n = 1) as solo7, count(*) as r30
                from public.raid_rooms rr where rr.env = 'prod' and rr.created_at > now() - interval '30 days' group by 1) z),
            'raid_users', (select jsonb_build_object('u7', count(distinct rm.user_id) filter (where rm.joined_at > now() - interval '7 days'), 'u30', count(distinct rm.user_id))
                from public.raid_members rm join vp on vp.id = rm.user_id where rm.env = 'prod' and rm.joined_at > now() - interval '30 days'),
            -- 10. 玩家回報：標題只在資料庫內用關鍵字分類，不輸出任何玩家寫的文字（分類規則同 src/analyze/feedback.js）。每筆只有 [編號, 日期, 狀態, 類別, 截圖數, 已回覆]
            'bugs', (select jsonb_build_object('by_state', (select jsonb_object_agg(z.state, z.n) from (select state, count(*) as n from public.bug_reports group by 1) z),
                'new7d', count(*) filter (where b.created_at > now() - interval '7 days'), 'cat_v', 1,
                'items', (select jsonb_agg(jsonb_build_array(x.id, (x.created_at at time zone 'Asia/Taipei')::date, x.state,
                        case when x.title ~* '卡|當|閃退|黑畫面|白畫面|讀取|登入|登不|進不|斷線|連線|無法' then 'crash'
                            when x.title ~* '搖桿|操作|手機|觸控|按鈕|直向|橫向|iphone|ios|android|音效|聲音' then 'control'
                            when x.title ~* '消失|不見|沒拿到|沒有拿到|扣|金幣|強化|擺攤|上架|信件|補償|裝備' then 'asset'
                            when x.title ~* '太強|太弱|太難|太簡單|平衡|傷害|判定|掉落|掉寶|機率|難度|王' then 'balance'
                            when x.title ~* '希望|建議|可以.*嗎|能不能|增加|新增|開放|公會|交易' then 'wish'
                            when x.title ~* '錯字|說明|顯示|翻譯|文字|名次|更新' then 'text' else 'other' end,
                        x.shots, x.reply is not null) order by x.created_at desc)
                    from (select bb.id, bb.created_at, bb.state, bb.title, bb.shots, bb.reply from public.bug_reports bb where bb.created_at > now() - interval '30 days' order by bb.created_at desc limit 60) x)) from public.bug_reports b),
            -- 11. 異常來源：遊戲端既有的資產異常旗標、存檔異常、營運事件；加上營運部自己的候選（金幣效率、過快通關、帳號暴增）
            'flags_open', (select jsonb_object_agg(z.kk, jsonb_build_array(z.n, z.new24)) from (select f.kind || '|' || f.sev as kk, count(*) as n, count(*) filter (where f.at > now() - interval '24 hours') as new24
                from public.asset_flags f where f.state = 'open' group by 1) z),
            -- 遊戲端已經判定的高風險旗標（風險 3 以上、最多 10 筆）才附帳號代碼，方便 GM 對照
            'flags_top', (select jsonb_agg(jsonb_build_array(f.id, f.kind, f.sev, f.n, left(f.user_id::text, 8), coalesce(p.role, '?'), f.last_at) order by f.sev desc, f.last_at desc)
                from (select * from public.asset_flags where state = 'open' and sev >= 3 order by sev desc, last_at desc limit 10) f left join public.profiles p on p.id = f.user_id),
            'scan_at', (select v -> 'scan_at' from public.game_config where k = 'assets'),
            'save_anoms_7d', (select jsonb_build_object('n', count(*), 'users', count(distinct a.user_id), 'by', (select jsonb_object_agg(z.res, z.n) from (select res, count(*) as n from public.save_anoms where at > now() - interval '7 days' group by 1) z))
                from public.save_anoms a where a.at > now() - interval '7 days'),
            'events_open', (select jsonb_object_agg(z.kk, z.n) from (select e.sev || '|' || e.kind as kk, count(*) as n from public.ops_events e where e.state <> 'closed' group by 1) z),
            'gph_stats', (select jsonb_build_object('n', count(*), 'avg', avg(gph.g), 'sd', stddev_samp(gph.g), 'p50', percentile_cont(0.5) within group (order by gph.g), 'p99', percentile_cont(0.99) within group (order by gph.g)) from gph),
            -- 只附金幣效率達中位數 5 倍以上的帳號（最多 10 個）；其他人只進上面的分布統計
            'gph_top', (select jsonb_agg(jsonb_build_array(left(t.user_id::text, 8), t.runs, t.wins, t.play_s, t.gold, t.kills, round(t.g)) order by t.g desc)
                from (select * from gph where gph.g >= 5 * (select percentile_cont(0.5) within group (order by g2.g) from gph g2) order by g desc limit 10) t),
            'fast_wins', (select jsonb_agg(jsonb_build_array(left(t.user_id::text, 8), t.dungeon, t.diff, t.play_s, round(t.p50), t.day) order by t.play_s::numeric / t.p50) from (
                select ob.user_id, ob.dungeon, ob.diff, ob.play_s, m.p50, ob.day from ob join dgm m on m.dungeon = ob.dungeon and m.diff = ob.diff
                where ob.outcome = 'win' and ob.play_s > 0 and ob.at > now() - interval '7 days' and ob.play_s < m.p50 * 0.35 order by ob.play_s::numeric / m.p50 limit 20) t),
            'new_burst', (select jsonb_agg(jsonb_build_array(z.h, z.n) order by z.n desc) from (
                select to_char(date_trunc('hour', vp.created_at at time zone 'Asia/Taipei'), 'YYYY-MM-DD HH24:00') as h, count(*) as n from vp where vp.created_at > now() - interval '48 hours' group by 1 order by count(*) desc limit 3) z),
            'runs_open', (select jsonb_build_object('n', count(*), 'over60', count(*) filter (where r.started_at < now() - interval '60 minutes' and r.started_at > now() - interval '24 hours' and r.sup is null)) from public.runs r where r.settled_at is null), -- P2-03A：只看最近 24 小時、沒有被新場次取代的；未結算的場次現在保留 180 天，全部算進來會每天誤報
            -- 12. 伺服器狀態與資料涵蓋範圍（判斷哪些指標「資料不足」）
            'ops', (select jsonb_build_object('mode', v -> 'prod' -> 'mode', 'pause', v -> 'prod' -> 'pause') from public.game_config where k = 'ops'),
            'coverage', jsonb_build_object(
                'play_day', (select jsonb_build_array(min(day), max(day), count(*)) from public.play_day where env = 'prod'),
                'econ_daily', (select jsonb_build_array(min(day), max(day), count(*)) from public.econ_daily where env = 'prod'),
                'run_obs', (select jsonb_build_array(min((at at time zone 'Asia/Taipei')::date), max((at at time zone 'Asia/Taipei')::date), count(*)) from public.run_obs where env = 'prod'),
                'profiles', (select jsonb_build_array(min((created_at at time zone 'Asia/Taipei')::date), max((created_at at time zone 'Asia/Taipei')::date), count(*)) from public.profiles),
                'seen_day', (select jsonb_build_array(min(day), max(day), count(*)) from public.seen_day where env = 'prod'),
                'raid_rooms', (select jsonb_build_array(min((created_at at time zone 'Asia/Taipei')::date), max((created_at at time zone 'Asia/Taipei')::date), count(*)) from public.raid_rooms where env = 'prod')),
            'db_bytes', pg_database_size(current_database())
        )
    );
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

CREATE OR REPLACE FUNCTION public.stall_open(p_name text, p_x integer, p_y integer, p_tint integer, p_items jsonb, p_rev integer, p_cur text DEFAULT 'gold'::text)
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
    cu    text := public._stall_cur(s);
    p     public.profiles;
    d     jsonb;
    rv    integer;
    nm    text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
    bag   jsonb;
    e     jsonb;
    v     jsonb;
    k     text;
    idx   integer;
    u     integer;
    pr    numeric;
    gold  numeric;
    rent  numeric := greatest(coalesce((s ->> 'rent')::numeric, 500), 0);
    why   text;
    sid   bigint;
    ex    timestamptz;
    seen  integer[] := '{}';
    rows  jsonb := '[]'::jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('market', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._stall_staff(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'staff'); end if; -- 正式市集不開放測試帳號與 GM 交易（見「營運管理中心」）
    if p_cur is distinct from cu then return jsonb_build_object('ok', false, 'reason', 'cur', 'cur', cu); end if; -- 畫面上的幣別和伺服器不同：不能拿來訂價
    if char_length(nm) not between coalesce((s ->> 'name_min')::integer, 2) and coalesce((s ->> 'name_max')::integer, 12) or nm ~ '[[:cntrl:]<>&"\\]' then return jsonb_build_object('ok', false, 'reason', 'name'); end if;
    if exists (select 1 from public.banned_words b where position(b.word in lower(nm)) > 0) then return jsonb_build_object('ok', false, 'reason', 'name_bad'); end if;
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and coalesce((s ->> 'max')::integer, 8) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    why := public._stall_spot(p_x, p_y, s);
    if why is not null then return jsonb_build_object('ok', false, 'reason', 'spot', 'why', why); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    perform public._stall_sweep(uid, 1); -- 自己上一個到期的攤位先收掉
    if exists (select 1 from public.stalls t where t.user_id = uid and t.env = ch and t.closed_at is null and t.kind = 'player') then return jsonb_build_object('ok', false, 'reason', 'have'); end if;
    perform pg_advisory_xact_lock(hashtext('ol_stall_' || ch)); -- 同一個站的開張排隊：兩個人同時搶同一塊空地只有一個成功
    if public._stall_near(p_x, p_y, ch, s) then return jsonb_build_object('ok', false, 'reason', 'near'); end if; -- 第二版：左右 gx、上下 gy 的矩形間距
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < rent then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    for e in select t.x from jsonb_array_elements(p_items) with ordinality t(x, i) order by t.i loop
        -- 堆疊道具整包上架 { k, n: 數量, price: 整包售價 }：設定 stk 裡的強化石、破碎精華、祝福強化石（後兩種要祝福強化系統對這個帳號開放；從背包前面的堆疊開始扣）
        if jsonb_typeof(e) = 'object' and jsonb_typeof(e -> 'k') = 'string' and not e ? 'u' then
            k := e ->> 'k';
            if not coalesce(s -> 'stk', '["shard", "bstone"]'::jsonb) ? k or k not in ('stone', 'shard', 'bstone') or not (c -> 'stack') ? k or (k <> 'stone' and not public._bl_real(p.role)) then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
            if jsonb_typeof(e -> 'n') is distinct from 'number' or (e ->> 'n') !~ '^[0-9]{1,4}$' or (e ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
            if jsonb_typeof(e -> 'price') is distinct from 'number' or (e ->> 'price') !~ '^[0-9]{1,12}$' then return jsonb_build_object('ok', false, 'reason', 'price'); end if;
            pr := (e ->> 'price')::numeric;
            if pr < greatest(coalesce((s ->> 'pmin')::numeric, 1), 1) or pr > coalesce((s ->> 'pmax')::numeric, 99999999) then return jsonb_build_object('ok', false, 'reason', 'price'); end if;
            v := public._bag_take(d || jsonb_build_object('bag', bag), k, (e ->> 'n')::integer);
            if (v ->> 'n')::integer <> (e ->> 'n')::integer then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
            if (e ->> 'n')::integer > public._mat_free(d || jsonb_build_object('bag', bag), k) then return jsonb_build_object('ok', false, 'reason', 'mbound', 'k', k, 'free', public._mat_free(d || jsonb_build_object('bag', bag), k)); end if; -- P0-12H：綁定的材料不能上架
            bag := v -> 'd' -> 'bag';
            rows := rows || jsonb_build_array(jsonb_build_object('k', k, 'u', null, 'n', (e ->> 'n')::integer, 'e', 0, 'q', coalesce((c -> 'items' -> k ->> 'q')::integer, 0), 'price', pr));
            continue;
        end if;
        if jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'u') is distinct from 'number' or (e ->> 'u') !~ '^[0-9]{1,9}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if jsonb_typeof(e -> 'price') is distinct from 'number' or (e ->> 'price') !~ '^[0-9]{1,12}$' then return jsonb_build_object('ok', false, 'reason', 'price'); end if; -- 負數、小數都不收
        u := (e ->> 'u')::integer; pr := (e ->> 'price')::numeric;
        if pr < greatest(coalesce((s ->> 'pmin')::numeric, 1), 1) or pr > coalesce((s ->> 'pmax')::numeric, 99999999) then return jsonb_build_object('ok', false, 'reason', 'price'); end if; -- 零與超過上限的價格不收
        if u = any(seen) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        seen := seen || u;
        idx := null;
        select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
            where jsonb_typeof(t.x) = 'object' and t.x ->> 'u' = u::text order by t.i limit 1; -- 只找背包：穿在身上、放在倉庫的不能直接上架
        if idx is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
        k := v ->> 'k';
        if v ? 'nb' then return jsonb_build_object('ok', false, 'reason', 'bound'); end if; -- T-I09：新手禮包裝備（綁定）不能上架
        if v ? 'lk' then return jsonb_build_object('ok', false, 'reason', 'locked'); end if; -- 裝備鎖：上鎖的裝備不能上架（見 gear_lock）
        -- 第一版只開放裝備（有收購價、不可堆疊、品質已開放）；強化石、手記、藥水、沙漏等道具一律不能上架
        if coalesce((c -> 'items' -> k ->> 'sell')::numeric, 0) <= 0 or (c -> 'stack') ? k or (c -> 'val') ? k
           or coalesce((c -> 'items' -> k ->> 'q')::integer, 0) > coalesce((c ->> 'qmax')::integer, 5) then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
        if public._frozen(uid, u) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if;
        bag := jsonb_set(bag, array[idx::text], 'null'::jsonb);
        rows := rows || jsonb_build_array(jsonb_build_object('k', k, 'u', u, 'e', case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, least(15, floor((v ->> 'e')::numeric)::integer)) else 0 end,
            'q', coalesce((c -> 'items' -> k ->> 'q')::integer, 0), 'price', pr));
    end loop;
    ex := now() + make_interval(mins => round(greatest(coalesce((s ->> 'hours')::numeric, 48), 0.01) * 60)::integer);
    insert into public.stalls (env, user_id, owner, name, x, y, tint, rent, left_n, expires_at, cur, terms)
        values (ch, uid, coalesce(p.name, d ->> 'name', '勇者'), nm, p_x, p_y,
            case when coalesce(p_tint, 0) between 0 and coalesce((s ->> 'tints')::integer, 6) - 1 then coalesce(p_tint, 0) else 0 end, rent, jsonb_array_length(rows), ex, cu,
            jsonb_build_object('fee', coalesce((s ->> 'fee')::numeric, 5), 'fee_by', case when s ->> 'fee_by' = 'buyer' then 'buyer' else 'seller' end, 'fee_round', coalesce(s ->> 'fee_round', 'ceil')))
        returning id into sid;
    insert into public.stall_items (stall_id, env, cur, seller, k, u, e, q, price, n)
        select sid, ch, cu, uid, t.x ->> 'k', (t.x ->> 'u')::integer, (t.x ->> 'e')::smallint, (t.x ->> 'q')::smallint, (t.x ->> 'price')::numeric, coalesce((t.x ->> 'n')::integer, 1)
        from jsonb_array_elements(rows) with ordinality t(x, i) order by t.i;
    d := d || jsonb_build_object('bag', bag, 'gold', gold - rent);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, (select jsonb_agg(jsonb_build_object('ev', 'stall_on', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'e', t.x -> 'e', 'ref', jsonb_build_object('stall', sid, 'price', t.x -> 'price', 'cur', cu, 'n', t.x -> 'n'))) from jsonb_array_elements(rows) t(x)));
    perform public._econ(uid, jsonb_build_object('gold_out:stall_rent', rent, 'stall_open', 1, 'stall_list_n', jsonb_array_length(rows)));
    insert into public.audit_log (actor, action, target, detail) values (uid, 'stall_open', uid, jsonb_build_object('stall', sid, 'env', ch, 'name', nm, 'x', p_x, 'y', p_y, 'rent', rent, 'cur', cu, 'rev', rv + 1, 'items', rows));
    return jsonb_build_object('ok', true, 'stall', sid, 'exp', floor(extract(epoch from ex))::bigint, 'rev', rv + 1, 'data', d);
end $function$;

CREATE OR REPLACE FUNCTION public.submit_clear(p_dungeon text, p_diff integer, p_secs integer, p_cls text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    rid uuid;
    n   integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if p.id is null or p.banned then raise exception 'not allowed' using errcode = '42501'; end if;
    if public._ops_gate('settle', null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護
    if coalesce(p_dungeon, '') !~ '^[a-z0-9_]{1,24}$' or p_diff is null or p_diff not between 0 and 9 then
        raise exception 'bad record' using errcode = '22023';
    end if;
    select x.id, coalesce(x.ng, 0) into rid, n from public.runs x where x.user_id = uid and x.dungeon = p_dungeon and x.diff = p_diff and x.lord_at is not null and x.lords >= 1 and x.settled_at is not null
        order by x.started_at desc limit 1; -- 這個副本・難度最近一場已結算的通關
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    -- v1.18.1：有「命危・死騎降臨」資格的場次（新手的第一次普通通關，runs.ng > 0）不進通關秒數紀錄（見 @ng 段落）
    if n > 0 then return jsonb_build_object('ok', true, 'ng', true); end if;
    return jsonb_build_object('ok', true, 'secs', (select public._clear_secs(x) from public.runs x where x.id = rid));
end $function$;

revoke execute on function public._clear_min(jsonb,text,integer,integer), public._clear_secs(runs), public._econ_watch(), public._mat_b(jsonb,text), public._mat_free(jsonb,text), public._mat_n(jsonb,text), public._mat_set(jsonb,text,integer), public._mat_use(jsonb,text,integer), public._record_void(uuid,text,integer,text) from public, anon, authenticated;
commit;
select count(*) as changed_functions from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_clear_min', '_clear_secs', '_econ_watch', '_mat_b', '_mat_free', '_mat_n', '_mat_set', '_mat_use', '_record_void', '_asset_check', '_asset_keep', '_clear_put', '_ops_notify_push', '_retain_tick', '_sfirst', '_tr_take', 'bless_craft', 'char_view', 'dg_fast_get', 'enhance_bless', 'enhance_item', 'nbpack_claim', 'ops_snapshot', 'save_put', 'stall_open', 'submit_clear');
