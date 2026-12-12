-- 還原 patch-adv-mage.sql：拿掉測試設定 loot_beta 裡法師二轉的 job.adv 與 job.nodes（測試玩家也不能再轉職或出征成法師二轉）。可重複執行。
-- job.base（loot_beta 與正式 loot）刻意保留：run_start 只在職業出現在 job.adv 或 job.base 時檢查二轉資格，
-- 留著 base 對照、拿掉 adv，伺服器就會拒絕任何人以法師二轉出征（拿掉 base 反而不檢查）。存檔裡的 job.archmage／warlock／cleric 紀錄不動；
-- 仍是法師二轉職業的測試帳號在職業公會換回法師即可。
begin;

update public.game_config set v = v #- '{job,adv,archmage}' #- '{job,nodes,archmage}', updated_at = now() where k = 'loot_beta';
update public.game_config set v = v #- '{job,adv,warlock}' #- '{job,nodes,warlock}', updated_at = now() where k = 'loot_beta';
update public.game_config set v = v #- '{job,adv,cleric}' #- '{job,nodes,cleric}', updated_at = now() where k = 'loot_beta';

commit;
