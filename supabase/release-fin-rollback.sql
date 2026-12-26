-- 還原 release-fin.sql：正式站關閉冒險紀念碑（已經保存的紀錄不刪）
-- 套用位置：要開放的那個資料庫（先套 patch-fin.sql）。可以重複執行。內測服＋Beta 共用的資料庫套了＝內測服開放；公開測試服要另外套。

begin;
update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"'::jsonb) where k = 'fin';
commit;
select v from public.game_config where k = 'fin';
