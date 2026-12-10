// 產生 v1.13.1 的兩份伺服器修補檔：
//   supabase/patch-1131-fx.sql（＋rollback）：鐵匠鋪強化特效的結果核對 enh_fx_ok（只讀，新函式）。Beta 測試時就套用（Beta 與正式站共用資料庫；舊版用戶端不呼叫它）。
//   supabase/patch-1131.sql（＋rollback）：勇者榜同分排序。正式發布時才套用。
//   函式內容直接從 supabase/schema.sql 逐字取出（回復檔取自 v1.13.0 發布時的版本 b5fe7ac），tools/test-patch-1131.mjs 驗證套用後和完整的 schema.sql 相同。
//   node tools/gen-patch-v1131.mjs
// 內容：_job_add 記下「這個職業最後一次拿到 JOB 經驗的時間」job.<職業>.at（等級與經驗都相同時，先達到的排前面）；
//   _job_guard 不接受用戶端自己改 at（一律保留伺服器記下的值）；_job_rank_build 同等級、同經驗時依 at 由早到晚排，
//   舊紀錄沒有 at 的用 run_obs／runs 的最後一場有經驗的時間補上；run_obs_user 索引讓這個查找夠快。
// 不改經驗、等級與任何資產；不重啟、不停止進場、不改 min_v。勇者榜每個整點重新計算時套用新的排序。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const NEW = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/\r/g, '')
const OLD = execSync('git show b5fe7ac:supabase/schema.sql', { maxBuffer: 1 << 26 }).toString().replace(/\r/g, '')
const fn = (src, name) => { const a = src.indexOf(`create or replace function public.${name}(`); if (a < 0) throw new Error('找不到 ' + name); const end = src.indexOf('\n$$;\n', a), b = src.indexOf('\nend $$;\n', a); const e = b >= 0 && (end < 0 || b < end) ? b + 9 : end + 5; return src.slice(a, e) }
const FNS = ['_job_add', '_job_guard', '_job_rank_build']
const IDX = NEW.match(/^create index if not exists run_obs_user .*$/m)[0]
const up = `-- v1.13.1 勇者榜同分排序・伺服器修補（由 tools/gen-patch-v1131.mjs 產生，請勿手動修改）
-- 內容和 schema.sql 的同名函式逐字相同。可以重複執行。不重啟、不停止進場、不改 min_v。
--   _job_add        拿到 JOB 經驗時記下時間 job.<職業>.at（毫秒）；滿級後不再變
--   _job_guard      存檔上傳不能改 at（保留伺服器記下的值）
--   _job_rank_build 排序：等級高 → 累積經驗多 → 先達到（at 早）的在前；舊紀錄沒有 at 用 run_obs／runs 補
--   run_obs_user    索引（補舊紀錄的時間用）
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.13.1 勇者榜同分排序', true);
${FNS.map((n) => fn(NEW, n)).join('\n')}
${IDX}
commit;
`
const down = `-- v1.13.1 勇者榜同分排序・回復（由 tools/gen-patch-v1131.mjs 產生）：函式回到 v1.13.0 的版本、拿掉索引。可以重複執行。
-- 存檔裡已經記下的 job.<職業>.at 留著無害（舊版函式不讀也不擋）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.13.1 勇者榜同分排序回復', true);
${FNS.map((n) => fn(OLD, n)).join('\n')}
drop index if exists public.run_obs_user;
commit;
`
const FX = fn(NEW, 'enh_fx_ok') + 'revoke execute on function public.enh_fx_ok(jsonb) from public, anon, authenticated;\ngrant execute on function public.enh_fx_ok(jsonb) to authenticated;\n'
if (!NEW.includes(FX)) throw new Error('enh_fx_ok 的授權敘述和 schema.sql 不同')
const fxUp = `-- v1.13.1 鐵匠鋪強化特效・結果核對（由 tools/gen-patch-v1131.mjs 產生，請勿手動修改）
-- 新增一個只讀函式 enh_fx_ok：別的玩家在村莊看到你的強化成功／失敗特效之前，先用它核對最近 12 秒的強化紀錄（bless_log；舊路徑 audit_log）。
-- 不改任何既有函式、資料表或資料。可以重複執行。不重啟、不停止進場、不改 min_v。舊版用戶端不會呼叫它。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.13.1 鐵匠鋪強化特效：結果核對', true);
${FX}commit;
`
const fxDown = `-- v1.13.1 鐵匠鋪強化特效・回復（由 tools/gen-patch-v1131.mjs 產生）：移除 enh_fx_ok。可以重複執行。
-- 回復後新版用戶端仍可使用：別人的強化結果特效不再顯示（只剩敲打動畫），自己的特效不受影響。
begin;
drop function if exists public.enh_fx_ok(jsonb);
commit;
`
fs.writeFileSync(new URL('../supabase/patch-1131-fx.sql', import.meta.url), fxUp)
fs.writeFileSync(new URL('../supabase/patch-1131-fx-rollback.sql', import.meta.url), fxDown)
fs.writeFileSync(new URL('../supabase/patch-1131.sql', import.meta.url), up)
fs.writeFileSync(new URL('../supabase/patch-1131-rollback.sql', import.meta.url), down)
console.log('patch-1131-fx.sql', fxUp.length, 'patch-1131.sql', up.length, 'patch-1131-rollback.sql', down.length)
