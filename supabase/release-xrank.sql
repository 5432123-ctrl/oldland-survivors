-- 聖誕討伐貢獻排行榜：對正式站所有玩家開放（玩家看得到排行榜；第三場黑化聖誕老人結算後自動鎖榜發獎。已經打完三場的話，下一次排程（20 秒內）就會結算）
-- 套用位置：公開測試服 hgtxlzpjnnsxakbiwycr（先套 patch-xrank.sql）。可以重複執行。內測服＋Beta 的資料庫不要套（那邊的正式站＝內測服，不在這次排行榜的範圍）。

begin;
update public.game_config set v = jsonb_set(v, '{rank,on,prod}', '"all"'::jsonb) where k = 'xmas' and v ? 'rank';
commit;
select v -> 'rank' as rank from public.game_config where k = 'xmas';
