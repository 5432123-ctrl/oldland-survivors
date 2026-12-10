// 產生 v1.13.1 勇者榜同分排序的伺服器修補檔：supabase/patch-1131.sql 與 patch-1131-rollback.sql。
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
fs.writeFileSync(new URL('../supabase/patch-1131.sql', import.meta.url), up)
fs.writeFileSync(new URL('../supabase/patch-1131-rollback.sql', import.meta.url), down)
console.log('patch-1131.sql', up.length, 'patch-1131-rollback.sql', down.length)
