-- 正式站啟用「只有紫裝以上有覺醒」（T-AWQ）。要創辦人決定之後才執行；搭配 AWQ_PUBLIC = true 的頁面，並先更新該站的競技場驗證服務。
-- 不動任何存檔與裝備。退回：把 3 改成 0 再執行一次（頁面也要退回 AWQ_PUBLIC = false）。
begin;
do $g$ begin if to_regprocedure('public._awk_minq()') is null then raise exception '還沒套 patch-awq.sql：停止'; end if; end $g$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '白綠藍裝取消覺醒正式生效（T-AWQ）', true);
update public.game_config set v = jsonb_set(v, '{minq,prod}', '3'), updated_at = now() where k = 'awk';
commit;
select 'ok' as patch, v as awk, md5((select string_agg(p.prosrc, '' order by p.proname) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_awk_minq', '_awk_code', 'awk_show_ok', 'pvp_start'))) as src from public.game_config where k = 'awk';
