-- 內測服＋Beta 共用資料庫：村莊小瑪莉的設定檢查改回原本的寫法。由 tools/gen-patch-vwperf.mjs 產生，不要手改。
-- 不停機、不動玩家存檔、不改獎池、機率與開放對象。公開測試服開服時用整份 schema.sql，不用這一份。
begin;
set local lock_timeout = '5s';
do $guard$ begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public._vw_gear(jsonb,integer,jsonb)')) is distinct from 'be4d5f5f8e811679a09a51a049e83776' then raise exception '函式和預期的版本不同（可能已經套過）：停止，什麼都沒有改'; end if;
end $guard$;
create temp table _vwp on commit drop as select q, public._vw_gear(w.v, q, l.v) g from public.game_config w, public.game_config l, generate_series(1, 5) q where w.k = 'vwheel' and l.k = 'loot';
CREATE OR REPLACE FUNCTION public._vw_gear(p_c jsonb, p_q integer, p_l jsonb)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
    with g as (select p_l -> 'dg' -> (d.v #>> '{}') as v from jsonb_array_elements(case when jsonb_typeof(p_c -> 'dg') = 'array' then p_c -> 'dg' else '[]'::jsonb end) d(v)),
    s as (select g.v from g where jsonb_typeof(g.v) = 'object' union all select g.v -> 'g2' from g where jsonb_typeof(g.v -> 'g2') = 'object'),
    l as (select s.v -> 'king' as v from s union all select s.v -> 'lord' from s union all select m.value from s, jsonb_each(case when jsonb_typeof(s.v -> 'mobs') = 'object' then s.v -> 'mobs' else '{}'::jsonb end) m)
    select array_agg(distinct x.v ->> 0 order by x.v ->> 0) from l, jsonb_array_elements(case when jsonb_typeof(l.v) = 'array' then l.v else '[]'::jsonb end) x(v)
     where p_l -> 'items' -> (x.v ->> 0) ? 'sell' and (p_l -> 'items' -> (x.v ->> 0) ->> 'q')::integer = p_q and not coalesce(p_c -> 'x' ? (x.v ->> 0), false)
$function$;
do $same$ begin
    if exists (select 1 from _vwp t, public.game_config w, public.game_config l where w.k = 'vwheel' and l.k = 'loot' and public._vw_gear(w.v, t.q, l.v) is distinct from t.g) then raise exception '裝備名單和原本不同：停止，什麼都沒有改'; end if;
end $same$;
commit;
select v -> 'on' as on_, jsonb_array_length(v -> 'pool') as n, public._vw_bad(v) as bad from public.game_config where k = 'vwheel';
