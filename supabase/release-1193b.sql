-- v1.19.3 單一操作權：結算事故（T-A36）修正版 ?v=287 上線後重新開放正式站（2026-12-20，創辦人授權）
-- 和 release-1193.sql 相同，只是最低版本改成 287（286 的用戶端有結算問題，開著單一操作權不能用）。兩個資料庫都跑一次。
-- 暫停：release-1193-rollback.sql
begin;
select set_config('ol.reason', 'v1.19.3 單一操作權重新開放（T-A36 修正版 ?v=287）', true);
update public.game_config
   set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'::jsonb), '{minv}', coalesce(v -> 'minv', '{}'::jsonb) || '{"prod":287,"beta":287}'::jsonb), updated_at = now()
 where k = 'seat' and v ? 'on';
commit;
select v as seat, (select count(*) from public.play_seats) as seats,
       public.restart_state('prod') ->> 'min_v' as prod_min_v, public.restart_state('beta') ->> 'min_v' as beta_min_v
  from public.game_config where k = 'seat';
