-- v1.19.3 單一操作權：暫停正式站（seat.on.prod → off）並取消正式站的最低版本要求。立即生效；函式、資料表、操作權紀錄保留（再開時接續）。
-- 關閉後正式站回到舊行為（多個裝置都能操作，run_claim／run_sup 用舊規則）。Beta 的設定不動。可重複執行。
-- 完整還原函式：另外執行 patch-seat-rollback.sql（兩站都關閉）。用戶端不需要撤回（沒開的站，新版照舊遊玩）。
begin;
select set_config('ol.reason', 'v1.19.3 單一操作權：暫停正式站', true);
update public.game_config
   set v = jsonb_set(v, '{on,prod}', '"off"'::jsonb) #- '{minv,prod}', updated_at = now()
 where k = 'seat' and v ? 'on';
commit;
select v as seat, public.restart_state('prod') ->> 'min_v' as prod_min_v from public.game_config where k = 'seat';
