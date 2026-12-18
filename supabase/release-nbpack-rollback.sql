-- OLDLAND Survivors 資料庫還原：新手階段禮包第二步。由 tools/gen-patch-nbpack.mjs 產生，請勿手動修改。可重複執行。
-- 舊補給恢復發放（紅 3000／橙 500／白 200）、新手任務恢復舊獎勵（Beta 站保留 qbeta）、正式站關閉禮包。
-- 已領的禮包紀錄、道具、抵扣額度都保留；之後重新上線時不會重複發放（nbpack_log 主鍵）。
-- 注意：還原期間領到舊補給的帳號，save_put 會即時記下額度（live），重新上線時照樣抵扣。
begin;
select set_config('ol.reason', 'T-I09 新手階段禮包：第二步還原', true);
update public.game_config set v = jsonb_set(v, '{pot,gift}', '{"pot_r":3000,"pot_o":500,"pot_w":200}'::jsonb) where k = 'loot';
update public.game_config set v = jsonb_set(v, '{q}', '{"nb1":{"give":[["@weapon",1]]},"nb3":{"pre":"nb1","need":"run","secs":20,"gold":300,"give":[["stone",3]]},"nb4":{"pre":"nb3","give":[["jobbook",1]]},"nb5":{"pre":"nb4","need":"enh","gold":500,"give":[["stone",2]]}}'::jsonb) || jsonb_build_object('qbeta', '{"nb1":{"gold":200,"nov0":true},"nb3":{"pre":"nb1","need":"run","secs":20,"gold":300},"nb4":{"pre":"nb3","give":[["jobbook",1]]},"nb5":{"pre":"nb4","need":"enh","gold":500}}'::jsonb) where k = 'quest';
update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"'::jsonb) where k = 'nbpack';
commit;
