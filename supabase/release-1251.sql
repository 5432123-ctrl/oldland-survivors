-- v1.25.1（T-RAID2b）：團本最低用戶端版本提高到 351。兩個資料庫各套一次；新版用戶端部署完成之後才套。可重複執行。
--   共用庫 odnhsczwyzajolgubmgg（內測服＋Beta）、公開測試服 hgtxlzpjnnsxakbiwycr。
-- 為什麼：王的階段、生命與傷害由主控端（隊員的頁面）計算，新舊頁面在同一隊會用到不同的規則。
-- 只動 raid.cv；巫妖王的最短通關時間要先是 75 秒（config-raid2-tmin.sql），不是就停下來。獎勵、每週次數、開關都不動。
-- 還原：用戶端撤回時 ?v= 照樣遞增；部署之後把 rv 改成那個 ?v= 再套一次（最低版本只升不降，才不會混到不同規則的頁面）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.25.1 團本最低版本 351', true);
do $$
declare
    rv constant integer := 351;
    c  jsonb := (select v from public.game_config where k = 'raid');
begin
    if coalesce((c -> 'boss' -> 'lichlord' ->> 'tmin')::numeric, 0) <> 75 then raise exception '巫妖王最短通關時間不是 75：先套 config-raid2-tmin.sql'; end if;
    update public.game_config
       set v = jsonb_set(v, '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || jsonb_build_object(
               'prod', greatest(coalesce((v -> 'cv' ->> 'prod')::integer, 0), rv),
               'beta', greatest(coalesce((v -> 'cv' ->> 'beta')::integer, 0), rv)), true), updated_at = now()
     where k = 'raid';
end $$;
commit;
select jsonb_build_object('at', now(), 'cv', v -> 'cv', 'on', v -> 'on', 'lich', jsonb_build_object('on', v -> 'boss' -> 'lichlord' -> 'on', 'tmin', v -> 'boss' -> 'lichlord' -> 'tmin', 'pq', v -> 'boss' -> 'lichlord' -> 'pq'),
    'gob_pq', v -> 'boss' -> 'gobking' -> 'pq', 'rest_md5', md5((v - 'cv')::text),
    'live', (select jsonb_object_agg(z.state, z.c) from (select state, count(*) c from public.raid_rooms where state in ('open', 'run') group by 1) z),
    'saves', (select jsonb_build_object('n', count(*), 'md5', md5(string_agg(user_id::text || md5(data::text), ',' order by user_id))) from public.saves)) as r
  from public.game_config where k = 'raid';
