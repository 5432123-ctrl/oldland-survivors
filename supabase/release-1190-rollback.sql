-- v1.19.0 還原：自動狩獵正式站關閉（hunt.on.prod → off）。Beta 的設定（on.beta）不動。可重複執行。
-- 已經開始的自動狩獵場次照一般規則結算；之後 hunt_run_start 回 hunt_off，用戶端會停下並提示「自動狩獵目前沒有開放」。
-- 已經在玩家背包或信箱的月卡、已生效的月卡期限都保留（不刪資料）；用戶端撤回方式：回退合併提交並把 ?v= 加一。
begin;
select set_config('ol.reason', 'v1.19.0 還原：自動狩獵關閉', true);
update public.game_config
   set v = jsonb_set(v, '{on,prod}', '"off"'::jsonb), updated_at = now()
 where k = 'hunt' and v ? 'on' and coalesce(v -> 'on' ->> 'prod', 'off') <> 'off';
commit;
select v as hunt from public.game_config where k = 'hunt';
