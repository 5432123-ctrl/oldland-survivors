-- 還原 release-xrank.sql：正式站關閉排行榜（玩家看不到、不會鎖榜發獎；已經發出的獎勵與信件不收回）
-- 套用位置：公開測試服 hgtxlzpjnnsxakbiwycr（先套 patch-xrank.sql）。可以重複執行。內測服＋Beta 的資料庫不要套（那邊的正式站＝內測服，不在這次排行榜的範圍）。

begin;
update public.game_config set v = jsonb_set(v, '{rank,on,prod}', '"off"'::jsonb) where k = 'xmas' and v ? 'rank';
commit;
select v -> 'rank' as rank from public.game_config where k = 'xmas';
