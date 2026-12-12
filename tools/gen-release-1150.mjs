// v1.15.0「九誓覺醒」二轉正式發布：產生 supabase/release-1150.sql 與 release-1150-rollback.sql。
//   node tools/gen-release-1150.mjs [發布前的 commit（預設 09b89f1）]
// 發布檔：loot 換成新版（只多了 job.adv 與九個二轉的節點表；其他設定與 v20 完全相同）、刪掉 loot_beta（內容已和 loot 相同）、obs_rel 記錄 v1.15.0。
//   不跑 _qlock（裝備與品質規則沒變），不改函式與資料表（二轉的伺服器函式早已在正式資料庫：patch-adv／adv2／mage／archer／samurai／bc）。
//   前提檢查：正式設定必須等於發布前的 loot（或已經是新版＝重複執行），否則整筆中止。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
const ref = process.argv[2] || '09b89f1'
const js = (s) => s.match(/values \('loot(?:_beta)?', '([\s\S]*?)'::jsonb\)/)[1] // SQL 字串字面值（已跳脫）
const show = (p) => execSync(`git show ${ref}:${p}`, { encoding: 'utf8', maxBuffer: 1 << 26 })
const oldP = js(show('supabase/loot.sql')), oldB = js(show('supabase/loot-beta.sql')), newP = js(fs.readFileSync('supabase/loot.sql', 'utf8'))
const N = JSON.parse(newP.replace(/''/g, "'")), O = JSON.parse(oldP.replace(/''/g, "'"))
if (!N.job.adv || O.job.adv) throw new Error('loot.sql 不是二轉公開版（先把 src/loot.js 的 advTest 改成 false 並重跑 gen-loot-sql.mjs）')
const obs = JSON.stringify({ v: '1.15.0', cv: 183, loot: N.v, adv: Object.keys(N.job.adv), watch: ['二轉轉職率與各職業選擇', '二轉 JOB 經驗與升級速度', '各職業通關率與時間', '能量技與技能配置', '團本二轉組成', '回溯沙漏（保留，不再發放）'] })
const rel = `-- v1.15.0「九誓覺醒」二轉正式發布（由 tools/gen-release-1150.mjs 產生，請勿手動修改）
-- 一個交易：① 確認正式設定是發布前的 loot v${O.v}（已經是新版就不動）② loot 加上 job.adv 與九個二轉的節點表 ③ 刪掉 loot_beta（和新 loot 相同）④ obs_rel 記錄 v1.15.0。
-- 不改函式、資料表、存檔；不跑 _qlock。可以重複執行。還原：release-1150-rollback.sql。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.15.0 九誓覺醒：二轉正式開放', true);
do $$
declare cur jsonb := (select v from public.game_config where k = 'loot');
begin
    if cur = '${newP}'::jsonb then raise notice '正式設定已經是 v1.15.0（重複執行）'; return; end if;
    if cur is distinct from '${oldP}'::jsonb then raise exception '正式設定 loot 和發布前預期的不同，中止（請先比對）'; end if;
    update public.game_config set v = '${newP}'::jsonb, updated_at = now() where k = 'loot';
end $$;
delete from public.game_config where k = 'loot_beta';
insert into public.game_config (k, v) values ('obs_rel', jsonb_build_object('1.15.0', '${obs}'::jsonb || jsonb_build_object('sql_at', now())))
    on conflict (k) do update set v = public.game_config.v || case when public.game_config.v ? '1.15.0' then '{}'::jsonb else excluded.v end, updated_at = now();
commit;
`
const rb = `-- v1.15.0 回復（由 tools/gen-release-1150.mjs 產生）：loot 回到發布前（沒有 job.adv）、loot_beta 回到 Beta 測試版（有二轉）。
-- ⚠ 先把用戶端退回 v1.14.3（ADV_PUBLIC = false）並部署，再執行這個檔。玩家已經取得的二轉進度留在存檔的 job 紀錄裡（伺服器不承認、不刪除），重新開放後就回來。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.15.0 回復', true);
update public.game_config set v = '${oldP}'::jsonb, updated_at = now() where k = 'loot';
insert into public.game_config (k, v) values ('loot_beta', '${oldB}'::jsonb) on conflict (k) do update set v = excluded.v, updated_at = now();
update public.game_config set v = v - '1.15.0', updated_at = now() where k = 'obs_rel';
commit;
`
fs.writeFileSync('supabase/release-1150.sql', rel); fs.writeFileSync('supabase/release-1150-rollback.sql', rb)
console.log('release-1150.sql', rel.length, 'bytes；rollback', rb.length, 'bytes')
