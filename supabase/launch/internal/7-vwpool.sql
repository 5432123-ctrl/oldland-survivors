-- 內測服＋Beta 共用資料庫：村莊小瑪莉換成 16 種獎項的獎池（P0-11O）。由 tools/gen-patch-vwpool.mjs 產生，不要手改。
-- 不停機、不動玩家存檔、不改開放對象。公開測試服開服時用整份 schema.sql，不用這一份。
begin;
set local lock_timeout = '5s';
do $guard$ begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    if (select md5((g.v -> 'pool')::text) from public.game_config g where g.k = 'vwheel' for update) is distinct from '7423fa082bfa731d091559a82fc3f3ff' or (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public._vw_bad(jsonb)')) is distinct from 'b8a97c2adc27d9dc9129070462576610' then raise exception '獎池或檢查函式和預期的版本不同（可能已經套過）：停止，什麼都沒有改'; end if;
end $guard$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '村莊小瑪莉換成 16 種獎項的獎池（P0-11O）', true);
CREATE OR REPLACE FUNCTION public._vw_bad(p jsonb)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare x record; e jsonb; th jsonb; lc jsonb; its jsonb;
begin
    if jsonb_typeof(p) is distinct from 'object' then return '不是物件'; end if;
    for x in select j.key, j.value from jsonb_each(case when jsonb_typeof(p -> 'on') = 'object' then p -> 'on' else '{}'::jsonb end) j loop
        if x.key not in ('prod', 'beta') or x.value not in ('"off"'::jsonb, '"tester"'::jsonb, '"all"'::jsonb) then return 'on 的寫法不對：' || x.key; end if;
    end loop;
    if jsonb_typeof(p -> 'cost') is distinct from 'number' or (p ->> 'cost')::numeric < 1 or (p ->> 'cost')::numeric % 1 <> 0 then return 'cost 不對'; end if;
    if jsonb_typeof(p -> 'ns') is distinct from 'array' or jsonb_array_length(p -> 'ns') = 0
       or exists (select 1 from jsonb_array_elements(p -> 'ns') q(v) where case when jsonb_typeof(q.v) = 'number' then (q.v #>> '{}')::numeric not between 1 and 50 or (q.v #>> '{}')::numeric % 1 <> 0 else true end) then return 'ns 不對'; end if;
    if p -> 'pool' is null or p -> 'pool' = 'null'::jsonb then return null; end if; -- 沒有獎池＝不開放，設定本身沒有問題
    if jsonb_typeof(p -> 'pool') <> 'array' or jsonb_array_length(p -> 'pool') not between 2 and 16 then return '獎池要有 2～16 種獎項（盤面只有 16 格）'; end if;
    lc := (select g.v from public.game_config g where g.k = 'loot'); its := lc -> 'items';
    for e in select q.v from jsonb_array_elements(p -> 'pool') q(v) loop
        if jsonb_typeof(e) <> 'object' or coalesce(e ->> 'k', '') = '' then return '獎池的格子不對'; end if;
        if jsonb_typeof(e -> 'p') is distinct from 'number' or (e ->> 'p')::numeric <= 0 or (e ->> 'p')::numeric > 1 then return '機率不對：' || (e ->> 'k'); end if;
        if e ->> 'k' = 'none' then
            if coalesce(e ->> 'n', '0') <> '0' then return '沒中獎的格子不能有數量'; end if;
        else
            if jsonb_typeof(e -> 'n') is distinct from 'number' or (e ->> 'n')::numeric < 1 or (e ->> 'n')::numeric % 1 <> 0 or (e ->> 'n')::numeric > 100000000 then return '數量不對：' || (e ->> 'k'); end if;
            if e ->> 'k' = 'gear' then
                if jsonb_typeof(e -> 'q') is distinct from 'number' or (e ->> 'q')::numeric not in (1, 2, 3, 4, 5) or (e ->> 'n')::numeric <> 1 then return '裝備獎項要寫品質 q（1～5）、數量 1'; end if;
                if its is not null and public._vw_gear(p, (e ->> 'q')::integer, lc) is null then return '這些副本沒有品質 ' || (e ->> 'q') || ' 的裝備'; end if;
            elsif e ->> 'k' not in ('dia', 'gold') and its is not null and not its ? (e ->> 'k') then return '沒有這個道具：' || (e ->> 'k'); end if;
        end if;
    end loop;
    th := public._vw_theory(p -> 'pool');
    if (th ->> 'sum')::numeric <> 1 then return '機率合計要等於 1（現在是 ' || (th ->> 'sum') || '）'; end if;
    if (th ->> 'dia')::numeric <> public._vw_ev() then return '單次鑽石期望值要等於 ' || public._vw_ev() || '（現在是 ' || (th ->> 'dia') || '）'; end if;
    return null;
end $function$;
update public.game_config set v = jsonb_set(v, '{pool}', '[{"k":"dia","n":1000,"p":0.0005},{"k":"dia","n":200,"p":0.004},{"k":"dia","n":50,"p":0.02},{"k":"dia","n":20,"p":0.05},{"k":"dia","n":10,"p":0.07},{"k":"gear","n":1,"p":0.0001,"q":4},{"k":"gear","n":1,"p":0.001,"q":3},{"k":"gear","n":1,"p":0.005,"q":2},{"k":"stone","n":10,"p":0.01},{"k":"stone","n":3,"p":0.06},{"k":"stone","n":1,"p":0.15},{"k":"gold","n":100000,"p":0.001},{"k":"gold","n":20000,"p":0.009},{"k":"gold","n":10000,"p":0.02},{"k":"gold","n":2000,"p":0.22},{"k":"gold","n":1000,"p":0.3794}]'::jsonb), updated_at = now() where k = 'vwheel';
commit;
select v -> 'on' as on_, jsonb_array_length(v -> 'pool') as n, public._vw_bad(v) as bad, public._vw_theory(v -> 'pool') as theory from public.game_config where k = 'vwheel';
