-- v1.21.0「凜冬熔爐・首領覺醒」發布前的資料庫內備份（唯一會改動的設定列）。資料庫外的完整備份＝VPS oldland-backup.sh pre v1.21.0。
-- 被清除的 Beta 測試裝備另外備份在 public.bak_v1210_testgear（release-forge.sql 建立）。可以重複執行（已存在就不覆蓋）。
create schema if not exists bak_v1210f;
revoke all on schema bak_v1210f from public, anon, authenticated;
create table if not exists bak_v1210f.game_config as select * from public.game_config where k in ('loot', 'loot_beta', 'revive', 'obs_rel');
revoke all on all tables in schema bak_v1210f from public, anon, authenticated;
select k, md5(v::text) from bak_v1210f.game_config order by k;
