-- 勇者榜改版・回復（由 tools/gen-patch-rank.mjs 產生）：移除觸發器、新函式與新資料表（含滿級時間與名次歷史）。可以重複執行。
-- 舊的勇者榜（job_rank_get）不受影響。注意：回復會刪掉 job_reach 裡伺服器即時記下的滿級時間；需要保留時先備份
--   create table backup.job_reach_<日期> as select * from public.job_reach;
begin;
drop trigger if exists saves_job_reach on public.saves;
drop function if exists public.rank_title_ok(jsonb);
drop function if exists public.rank_title_tok(text);
drop function if exists public._rank_ttok(uuid, text, bigint);
drop function if exists public.rank_get(text, text);
drop function if exists public._rank_standing(uuid);
drop function if exists public._rank_tick();
drop function if exists public._rank_build();
drop function if exists public._job_reach_restore();
drop function if exists public._job_reach_trg();
drop function if exists public._job_stage(jsonb, text);
drop table if exists public.rank_meta;
drop table if exists public.rank_hist;
drop table if exists public.rank_board;
drop table if exists public.rank_rec;
drop table if exists public.job_reach;
commit;
