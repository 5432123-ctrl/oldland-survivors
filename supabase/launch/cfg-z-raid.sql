-- 四人團本改由伺服器主持（P0-15）與同版檢查。什麼時候執行：主機的團本服務已經換成這一版的 src/ 並在執行、玩家頁面也已發布之後，立刻執行。可以重複執行。
--   不執行的話，團本仍由隊員的裝置主持，沒有伺服器端結算：正式開服不可以維持這個狀態。
-- 退回：update public.game_config set v = jsonb_set(v, '{srv,on,prod}', '"off"') where k = 'raid';（同時暫停團本入口，不要讓玩家改用裝置主持）
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '開服：四人團本伺服器主持（cfg-z-raid）', true);
do $$
declare
    rv constant integer := 0; -- ★ 填這次發布的 ?v=；0＝還沒填，會停下來
    c jsonb := (select v from public.game_config where k = 'raid');
begin
    if rv <= 0 then raise exception '先把 rv 改成這次發布的 ?v='; end if;
    if jsonb_typeof(c -> 'srv') is distinct from 'object' then raise exception '缺少 raid.srv：先跑 cfg-c.sql'; end if;
    if not exists (select 1 from public.raid_keys k where k.env = 'prod' and k.revoked_at is null and k.last_at > now() - interval '30 seconds') then raise exception '團本服務沒有在線上（30 秒內沒有回報）：先確認主機服務'; end if;
    update public.game_config set v = jsonb_set(jsonb_set(v, '{srv,on}', coalesce(v -> 'srv' -> 'on', '{}'::jsonb) || '{"prod":"all"}'::jsonb), '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || jsonb_build_object('prod', greatest(coalesce((v -> 'cv' ->> 'prod')::integer, 0), rv))), updated_at = now() where k = 'raid';
end $$;
commit;
select v -> 'srv' as srv, v -> 'cv' as cv, v -> 'on' as on_ from public.game_config where k = 'raid';
