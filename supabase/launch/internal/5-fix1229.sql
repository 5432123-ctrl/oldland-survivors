-- 內測服＋Beta 共用資料庫：候選版 ?v=378 上線後的補強（P2-01A 競速紀錄可信下限、P2-03A 重大異常通報與營運快照）。由 tools/gen-patch-fix1229.mjs 產生，不要手改。
-- 不動玩家存檔、不需要維護、頁面不用更新。只能在套過 52449da 版 schema.sql 的內測服資料庫執行一次；公開測試服開服時用整份 schema.sql，不用這一份。
begin;
set local lock_timeout = '5s';
set local check_function_bodies = off;
do $guard$ declare r record; begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    for r in select * from (values
        ('_asset_check()', '275513db452321587c06576ed1236ac3'),
        ('_clear_put(runs)', '6e9d26369dd4ecc8bbcbbd13499e6a2b'),
        ('_ops_notify_push()', '6e5d8de08280c147cc02925ec99f8cf6'),
        ('_retain_tick()', '01bbaf6cb268b010c936831c352e3f93'),
        ('_sfirst(runs,integer)', '5bac1aacfd1aa291db6337a7a5a713a5'),
        ('char_view(text)', '851307327ba7c4ac7fae45899ef30843'),
        ('dg_fast_get()', '5925ee4af5d8cb29213043f2d072e97d'),
        ('ops_snapshot()', '1f98b86c48167dc8c278af4d403e0f5f'),
        ('submit_clear(text,integer,integer,text)', 'f602ae0bad7f3770bc49b5c5724a1f7e')) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（可能已經套過）：停止，什麼都沒有改', r.sig; end if;
    end loop;
end $guard$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '候選版補強：競速可信下限、異常通報', true);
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

revoke execute on function public._clear_min(jsonb,text,integer,integer), public._clear_secs(runs), public._econ_watch(), public._record_void(uuid,text,integer,text) from public, anon, authenticated;
commit;
select count(*) as changed_functions from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_clear_min', '_clear_secs', '_econ_watch', '_record_void', '_asset_check', '_clear_put', '_ops_notify_push', '_retain_tick', '_sfirst', 'char_view', 'dg_fast_get', 'ops_snapshot', 'submit_clear');
