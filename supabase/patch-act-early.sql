-- 每週活躍任務提早開始（創辦人 2026-12-31「1/1 提早開放」）：第一個週期的起算日 2027-01-04 → 2026-12-28（那一週的星期一）。
-- **只套公開測試服的資料庫（hgtxlzpjnnsxakbiwycr）**。可重複執行。2027/1/1～1/3 是比較短的第一週，1/4 00:00 照常換週；套用之前已經結算的場次不補算。
-- 還原：patch-act-early-rollback.sql（已經得到的點數與達成的階段仍會照常發放）。
do $$
declare c jsonb := (select v from public.game_config where k = 'act');
begin
    if not exists (select 1 from public.game_config where k = 'site' and v = '"single"'::jsonb) then raise exception '這不是公開測試服的資料庫，沒有變更'; end if;
    if c -> 'from' ->> 'prod' = '2026-12-28' then raise notice '已經套用過'; return; end if;
    if c -> 'on' ->> 'prod' is distinct from 'all' or c -> 'from' ->> 'prod' is distinct from '2027-01-04' then raise exception '目前的設定和預期不同，沒有變更：%', c - 'tasks'; end if;
    if public._act_now() < '2027-01-01 00:00+08' or public._act_now() >= '2027-01-04 00:00+08' then raise exception '只能在 2027/1/1～1/3（台灣時間）套用'; end if;
    update public.game_config set v = jsonb_set(v, '{from,prod}', '"2026-12-28"') where k = 'act';
end $$;
select v -> 'on' as "on", v -> 'from' as "from", public._act_wk() as wk, public._act_open(v, 'prod', 'player', public._act_wk()) as open from public.game_config where k = 'act';
