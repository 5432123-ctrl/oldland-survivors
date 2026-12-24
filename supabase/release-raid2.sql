-- 第二章四人團本「永夜聖所・巫妖王」正式開放（T-RAID2；v1.25.0）。哪個資料庫要開放就套哪個：
--   內測服＋Beta 的共用庫 odnhsczwyzajolgubmgg、公開測試服的庫 hgtxlzpjnnsxakbiwycr。可重複執行。
-- 前提（缺一項這個檔會自己停下來）：
--   1. 已套 patch-raid2.sql（各團本自己的開關 _raid_bon、boss.lichlord 的設定）；
--   2. 第一章團本在這一站已經開放（raid.on.prod = all）；
--   3. 新版用戶端已經部署，rv ＝這次發布的 ?v=。
-- 內容：
--   * boss.lichlord.on.prod → all（入場資格不變：通關亡骨墓穴地獄；每週次數和第一章共用）；
--   * 裝備掉落機率（創辦人 2026-12-24 決定）：藍 80%／紫 10%／紅 3%，金 0。其他獎勵與掉落池不變，哥布林王的設定不動；
--   * 團本最低用戶端版本 cv.prod 提高到 rv（舊頁面沒有巫妖王的戰鬥程式，被邀請或用代碼加入會壞掉）。
-- 還原：release-raid2-rollback.sql（只把這一站的開關關掉；已經拿到的獎勵不動）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '第二章團本「永夜聖所・巫妖王」：正式開放', true);
do $$
declare
    rv constant integer := 349;
    c  jsonb := (select v from public.game_config where k = 'raid');
begin
    if to_regprocedure('public._raid_bon(uuid, text)') is null then raise exception '沒有 _raid_bon：先套 patch-raid2.sql'; end if;
    if c is null or not ((c -> 'boss') ? 'lichlord') then raise exception '沒有 boss.lichlord 的設定：先套 patch-raid2.sql'; end if;
    if coalesce(c -> 'on' ->> 'prod', 'off') <> 'all' then raise exception '團本在這一站還沒開放（raid.on.prod）'; end if;
    update public.game_config
       set v = jsonb_set(jsonb_set(jsonb_set(v,
                 '{boss,lichlord,on}', coalesce(v -> 'boss' -> 'lichlord' -> 'on', '{}'::jsonb) || '{"prod":"all"}'::jsonb, true),
                 '{boss,lichlord,pq}', '[0,0,80,10,3,0]'::jsonb, true),
                 '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || jsonb_build_object('prod', greatest(coalesce((v -> 'cv' ->> 'prod')::integer, 0), rv)), true),
           updated_at = now()
     where k = 'raid';
end $$;
commit;
select jsonb_build_object('on', v -> 'on', 'cv', v -> 'cv', 'lich_on', v -> 'boss' -> 'lichlord' -> 'on', 'lich_pq', v -> 'boss' -> 'lichlord' -> 'pq', 'lich_need', v -> 'boss' -> 'lichlord' -> 'need',
                          'gob_pq', v -> 'boss' -> 'gobking' -> 'pq', 'gob_has_on', (v -> 'boss' -> 'gobking') ? 'on') as raid
  from public.game_config where k = 'raid';
