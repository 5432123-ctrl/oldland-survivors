-- 公開刪檔封測：聖誕活動截止時間提前到 2026-12-27 22:00（台灣時間），和封測一起結束（創辦人 2026-12-24 決定）。
-- **只套公開測試服的資料庫（hgtxlzpjnnsxakbiwycr）**；內測服＋Beta 的共用庫不動（維持 2027/1/1、1/4）。可重複執行。
-- 還原：把 t1 改回 2027-01-01T23:59:59+08:00、t2 改回 2027-01-04T23:59:59+08:00。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '公開刪檔封測 12/27 22:00 結束：聖誕活動同步結束', true);
do $$ begin
    if (select v #>> '{}' from public.game_config where k = 'site') is distinct from 'single' then raise exception '這不是公開測試服的資料庫，不要套'; end if;
end $$;
update public.game_config
   set v = v || '{"t1":"2026-12-27T22:00:00+08:00","t2":"2026-12-27T22:00:00+08:00"}'::jsonb, updated_at = now()
 where k = 'xmas';
commit;
select v -> 'on' as xmas_on, v ->> 't0' as t0, v ->> 't1' as t1, v ->> 't2' as t2, v -> 'boss' as boss, (select total from public.xmas_tree where env = 'prod') as tree_total, v -> 'goal' as goal from public.game_config where k = 'xmas';
