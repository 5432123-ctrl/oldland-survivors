// 產生勇者榜改版（五大榜・轉職階段・滿級時間，2026-12-13 Beta）的伺服器修補檔：
//   supabase/patch-rank.sql（＋patch-rank-rollback.sql）
//   內容直接取自 supabase/schema.sql 的 @rank2 段落（逐字相同）；tools/test-patch-rank.mjs 驗證套用後和完整的 schema.sql 相同。
//   node tools/gen-patch-rank.mjs
// 只新增資料表、函式與一個存檔觸發器（記下第一次滿級的時間＋每小時重算），並一次性還原既有的滿級時間；
// 不改任何既有函式、不改玩家存檔、經驗或任何資產；舊的勇者榜（job_rank_get）照常給正式站的舊版用戶端使用。
// Beta 與正式站共用資料庫：套用後兩邊都會開始記錄滿級時間與排名歷史，正式站畫面不變。不重啟、不停止進場、不改 min_v。
import fs from 'node:fs'
const NEW = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/\r/g, '')
const a = NEW.indexOf('-- @rank2 '), b = NEW.indexOf('-- @rank2-end')
if (a < 0 || b < a) throw new Error('找不到 @rank2 段落')
const sec = NEW.slice(a, b + '-- @rank2-end'.length) + '\n'
const up = `-- 勇者榜改版・伺服器修補（由 tools/gen-patch-rank.mjs 產生，請勿手動修改）
-- 內容和 schema.sql 的 @rank2 段落逐字相同。可以重複執行（滿級時間的還原只補還沒有紀錄的）。不重啟、不停止進場、不改 min_v。
-- 新增：job_reach（第一次滿級的時間）、rank_rec／rank_board／rank_hist／rank_meta（每小時快照與名次歷史）、
--       存檔觸發器 saves_job_reach、rank_get（新版勇者榜）、_rank_standing（未來稱號的資格判定）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '勇者榜改版（Beta）', true);
${sec}commit;
`
const down = `-- 勇者榜改版・回復（由 tools/gen-patch-rank.mjs 產生）：移除觸發器、新函式與新資料表（含滿級時間與名次歷史）。可以重複執行。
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
`
fs.writeFileSync(new URL('../supabase/patch-rank.sql', import.meta.url), up)
fs.writeFileSync(new URL('../supabase/patch-rank-rollback.sql', import.meta.url), down)
console.log('patch-rank.sql', up.length, 'patch-rank-rollback.sql', down.length)
